package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func (p *PostgresStore) SearchTranscriptsRich(ctx context.Context, f SearchFilter) (SearchResult, error) {
	q := strings.TrimSpace(f.Query)
	variants := collectSearchVariants(q, f.ExpandedQueries)
	if len(variants) == 0 && strings.TrimSpace(f.SpeakerID) == "" {
		return SearchResult{Hits: []SearchHit{}}, nil
	}

	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	var filters []string
	var baseArgs []any
	argN := 1
	if len(variants) > 0 {
		baseArgs = append(baseArgs, variants)
		argN = 2
	}

	if f.StationID != "" {
		filters = append(filters, fmt.Sprintf("s.station_id = $%d", argN))
		baseArgs = append(baseArgs, f.StationID)
		argN++
	}
	if f.ShowID != "" {
		filters = append(filters, fmt.Sprintf("s.show_id = $%d", argN))
		baseArgs = append(baseArgs, f.ShowID)
		argN++
	}
	if strings.TrimSpace(f.SpeakerID) != "" {
		filters = append(filters, fmt.Sprintf("s.speaker_id = $%d", argN))
		baseArgs = append(baseArgs, strings.TrimSpace(f.SpeakerID))
		argN++
	}
	if f.FromUTC != nil {
		filters = append(filters, fmt.Sprintf("s.started_at_utc >= $%d", argN))
		baseArgs = append(baseArgs, f.FromUTC.UTC())
		argN++
	}
	if f.ToUTC != nil {
		filters = append(filters, fmt.Sprintf("s.started_at_utc < $%d", argN))
		baseArgs = append(baseArgs, f.ToUTC.UTC())
		argN++
	}

	extraWhere := ""
	if len(filters) > 0 {
		extraWhere = "WHERE " + strings.Join(filters, " AND ")
	}

	var matchedCTE string
	if len(variants) > 0 {
		matchedCTE = fmt.Sprintf(`
		WITH variants AS (
			SELECT
				lower(immutable_unaccent(v)) AS norm,
				websearch_to_tsquery('french', immutable_unaccent(v)) AS tsq
			FROM unnest($1::text[]) AS v
			WHERE btrim(v) <> ''
		),
		matched AS (
			SELECT
				s.id, s.chunk_id, s.station_id, s.show_id, s.show_name,
				s.started_at_utc, s.ended_at_utc, s.text, s.avg_logprob,
				COALESCE(s.speaker_id, '') AS speaker_id, s.speaker_confidence,
				MAX(
					COALESCE(ts_rank_cd(s.tsv, v.tsq), 0) * 2.0
					+ CASE WHEN length(v.norm) >= 3 AND s.text_norm LIKE '%%' || v.norm || '%%' THEN 1.5 ELSE 0 END
					+ CASE WHEN length(v.norm) >= 4 THEN COALESCE(word_similarity(v.norm, s.text_norm), 0) ELSE 0 END
				) AS rank_score
			FROM transcript_segments s
			JOIN variants v ON (
				(v.tsq <> ''::tsquery AND s.tsv @@ v.tsq)
				OR (length(v.norm) >= 3 AND s.text_norm LIKE '%%' || v.norm || '%%')
				OR (length(v.norm) >= 4 AND word_similarity(v.norm, s.text_norm) >= 0.50)
			)
			%s
			GROUP BY s.id, s.chunk_id, s.station_id, s.show_id, s.show_name,
			         s.started_at_utc, s.ended_at_utc, s.text, s.avg_logprob,
			         s.speaker_id, s.speaker_confidence
		)
	`, extraWhere)
	} else {
		matchedCTE = fmt.Sprintf(`
		WITH matched AS (
			SELECT
				s.id, s.chunk_id, s.station_id, s.show_id, s.show_name,
				s.started_at_utc, s.ended_at_utc, s.text, s.avg_logprob,
				COALESCE(s.speaker_id, '') AS speaker_id, s.speaker_confidence,
				1.0::DOUBLE PRECISION AS rank_score
			FROM transcript_segments s
			%s
		)
	`, extraWhere)
	}

	pageSQL := matchedCTE + fmt.Sprintf(`,
		paged AS (
			SELECT *, COUNT(*) OVER()::INTEGER AS total_count
			FROM matched
			ORDER BY rank_score DESC, started_at_utc DESC
			LIMIT $%d OFFSET $%d
		)
		SELECT
			p.id, p.chunk_id, p.station_id, p.show_id, p.show_name,
			p.started_at_utc, p.ended_at_utc, p.text, p.avg_logprob,
			p.speaker_id, COALESCE(sp.display_name, ''), COALESCE(sp.seq_num, 0), p.speaker_confidence,
			p.rank_score, p.total_count,
			prev_seg.id, prev_seg.started_at_utc, prev_seg.ended_at_utc, prev_seg.text,
			next_seg.id, next_seg.started_at_utc, next_seg.ended_at_utc, next_seg.text
		FROM paged p
		LEFT JOIN speakers sp ON sp.id = p.speaker_id
		LEFT JOIN LATERAL (
			SELECT ps.id, ps.started_at_utc, ps.ended_at_utc, ps.text
			FROM transcript_segments ps
			WHERE ps.station_id = p.station_id
			  AND ps.started_at_utc >= p.started_at_utc - INTERVAL '5 minutes'
			  AND (ps.started_at_utc < p.started_at_utc OR (ps.started_at_utc = p.started_at_utc AND ps.id < p.id))
			ORDER BY ps.started_at_utc DESC, ps.id DESC
			LIMIT 1
		) prev_seg ON TRUE
		LEFT JOIN LATERAL (
			SELECT ns.id, ns.started_at_utc, ns.ended_at_utc, ns.text
			FROM transcript_segments ns
			WHERE ns.station_id = p.station_id
			  AND ns.started_at_utc <= p.started_at_utc + INTERVAL '5 minutes'
			  AND (ns.started_at_utc > p.started_at_utc OR (ns.started_at_utc = p.started_at_utc AND ns.id > p.id))
			ORDER BY ns.started_at_utc ASC, ns.id ASC
			LIMIT 1
		) next_seg ON TRUE
		ORDER BY p.rank_score DESC, p.started_at_utc DESC
	`, argN, argN+1)

	pageArgs := append(append([]any(nil), baseArgs...), limit, offset)
	rows, err := p.pool.Query(ctx, pageSQL, pageArgs...)
	if err != nil {
		return SearchResult{}, err
	}
	defer rows.Close()

	tokens := collectHighlightTokens(variants)
	hits := make([]SearchHit, 0)
	total := 0
	for rows.Next() {
		var h SearchHit
		var rowTotal int
		var spDisplay string
		var spSeq int64
		var prevID, nextID *int64
		var prevStart, prevEnd, nextStart, nextEnd *time.Time
		var prevText, nextText *string
		if err := rows.Scan(
			&h.ID, &h.ChunkID, &h.StationID, &h.ShowID, &h.ShowName,
			&h.StartedAtUTC, &h.EndedAtUTC, &h.Text, &h.AvgLogProb,
			&h.SpeakerID, &spDisplay, &spSeq, &h.SpeakerConfidence,
			&h.Rank, &rowTotal,
			&prevID, &prevStart, &prevEnd, &prevText,
			&nextID, &nextStart, &nextEnd, &nextText,
		); err != nil {
			return SearchResult{}, err
		}
		if h.SpeakerID != "" {
			h.SpeakerName = FormatSpeakerLabel(spDisplay, spSeq)
		}
		if rowTotal > total {
			total = rowTotal
		}
		if prevID != nil && prevStart != nil && prevEnd != nil && prevText != nil {
			h.PrevSegment = &ContextSegment{
				ID:           *prevID,
				StartedAtUTC: *prevStart,
				EndedAtUTC:   *prevEnd,
				Text:         *prevText,
			}
		}
		if nextID != nil && nextStart != nil && nextEnd != nil && nextText != nil {
			h.NextSegment = &ContextSegment{
				ID:           *nextID,
				StartedAtUTC: *nextStart,
				EndedAtUTC:   *nextEnd,
				Text:         *nextText,
			}
		}
		h.Headline = highlightMatch(h.Text, tokens)
		hits = append(hits, h)
	}
	if err := rows.Err(); err != nil {
		return SearchResult{}, err
	}

	res := SearchResult{
		Total: total,
		Hits:  hits,
	}

	// Optional timeline hit distribution buckets (hour or day in local timezone).
	interval := strings.ToLower(strings.TrimSpace(f.BucketInterval))
	if interval == "hour" || interval == "day" {
		tzName := strings.TrimSpace(f.Timezone)
		loc := time.UTC
		if tzName != "" {
			if parsedLoc, lErr := time.LoadLocation(tzName); lErr == nil {
				loc = parsedLoc
			} else {
				tzName = "UTC"
			}
		} else {
			tzName = "UTC"
		}

		bucketSQL := matchedCTE + fmt.Sprintf(`
			SELECT
				(date_trunc('%s', started_at_utc AT TIME ZONE $%d) AT TIME ZONE $%d) AS bucket_start,
				COUNT(*)::INTEGER AS cnt
			FROM matched
			GROUP BY bucket_start
			ORDER BY bucket_start ASC
		`, interval, argN, argN)

		bucketArgs := append(append([]any(nil), baseArgs...), tzName)
		bRows, bErr := p.pool.Query(ctx, bucketSQL, bucketArgs...)
		if bErr != nil {
			return SearchResult{}, bErr
		}
		defer bRows.Close()

		bucketTotal := 0
		for bRows.Next() {
			var startUTC time.Time
			var cnt int
			if err := bRows.Scan(&startUTC, &cnt); err != nil {
				return SearchResult{}, err
			}
			var endUTC time.Time
			if interval == "hour" {
				endUTC = startUTC.In(loc).Add(time.Hour).UTC()
			} else {
				endUTC = startUTC.In(loc).AddDate(0, 0, 1).UTC()
			}
			res.Buckets = append(res.Buckets, SearchTimelineBucket{
				StartUTC: startUTC.UTC(),
				EndUTC:   endUTC,
				Count:    cnt,
			})
			bucketTotal += cnt
		}
		if err := bRows.Err(); err != nil {
			return SearchResult{}, err
		}
		if bucketTotal > res.Total {
			res.Total = bucketTotal
		}
	}

	return res, nil
}

func (p *PostgresStore) CreateSavedClip(ctx context.Context, clip SavedClip) (SavedClip, error) {
	now := time.Now().UTC()
	if clip.CreatedAtUTC.IsZero() {
		clip.CreatedAtUTC = now
	}
	clip.UpdatedAtUTC = clip.CreatedAtUTC
	clip.Tags = NormalizeTags(clip.Tags)
	tagsRaw, _ := json.Marshal(clip.Tags)
	if len(tagsRaw) == 0 || string(tagsRaw) == "null" {
		tagsRaw = []byte("[]")
	}

	_, err := p.pool.Exec(ctx, `
		INSERT INTO saved_clips (
			id, station_id, station_name, show_id, show_name,
			started_at_utc, ended_at_utc, duration_sec,
			title, notes, tags_json, transcript_excerpt,
			created_at_utc, updated_at_utc
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14)
	`,
		clip.ID, clip.StationID, clip.StationName, clip.ShowID, clip.ShowName,
		clip.StartedAtUTC.UTC(), clip.EndedAtUTC.UTC(), clip.DurationSec,
		clip.Title, clip.Notes, string(tagsRaw), clip.TranscriptExcerpt,
		clip.CreatedAtUTC.UTC(), clip.UpdatedAtUTC.UTC(),
	)
	if err != nil {
		return SavedClip{}, err
	}
	return clip, nil
}

func (p *PostgresStore) GetSavedClip(ctx context.Context, id string) (SavedClip, error) {
	row := p.pool.QueryRow(ctx, `
		SELECT id, station_id, station_name, show_id, show_name,
		       started_at_utc, ended_at_utc, duration_sec,
		       title, notes, tags_json, transcript_excerpt,
		       created_at_utc, updated_at_utc
		FROM saved_clips
		WHERE id = $1
	`, id)
	clip, err := scanPGSavedClip(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return SavedClip{}, ErrNotFound
	}
	return clip, err
}

func (p *PostgresStore) ListSavedClips(ctx context.Context, f ClipFilter) ([]SavedClip, error) {
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	var where []string
	var args []any
	argN := 1

	if strings.TrimSpace(f.StationID) != "" {
		where = append(where, fmt.Sprintf("station_id = $%d", argN))
		args = append(args, strings.TrimSpace(f.StationID))
		argN++
	}
	if strings.TrimSpace(f.Tag) != "" {
		where = append(where, fmt.Sprintf(`
			EXISTS (
				SELECT 1 FROM jsonb_array_elements_text(tags_json) AS tg
				WHERE lower(immutable_unaccent(tg)) = lower(immutable_unaccent($%d))
			)
		`, argN))
		args = append(args, strings.TrimSpace(f.Tag))
		argN++
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		where = append(where, fmt.Sprintf(`(
			lower(immutable_unaccent(title)) LIKE '%%' || lower(immutable_unaccent($%d)) || '%%'
			OR lower(immutable_unaccent(notes)) LIKE '%%' || lower(immutable_unaccent($%d)) || '%%'
			OR lower(immutable_unaccent(transcript_excerpt)) LIKE '%%' || lower(immutable_unaccent($%d)) || '%%'
			OR lower(immutable_unaccent(show_name)) LIKE '%%' || lower(immutable_unaccent($%d)) || '%%'
			OR lower(immutable_unaccent(tags_json::text)) LIKE '%%' || lower(immutable_unaccent($%d)) || '%%'
		)`, argN, argN, argN, argN, argN))
		args = append(args, q)
		argN++
	}

	sqlQuery := `
		SELECT id, station_id, station_name, show_id, show_name,
		       started_at_utc, ended_at_utc, duration_sec,
		       title, notes, tags_json, transcript_excerpt,
		       created_at_utc, updated_at_utc
		FROM saved_clips
	`
	if len(where) > 0 {
		sqlQuery += " WHERE " + strings.Join(where, " AND ")
	}
	sqlQuery += fmt.Sprintf(" ORDER BY created_at_utc DESC, id DESC LIMIT $%d OFFSET $%d", argN, argN+1)
	args = append(args, limit, offset)

	rows, err := p.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []SavedClip
	for rows.Next() {
		clip, err := scanPGSavedClip(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, clip)
	}
	return out, rows.Err()
}

func (p *PostgresStore) UpdateSavedClip(ctx context.Context, id, title, notes string, tags []string, transcriptExcerpt *string) (SavedClip, error) {
	cleanTags := NormalizeTags(tags)
	tagsRaw, _ := json.Marshal(cleanTags)
	if len(tagsRaw) == 0 || string(tagsRaw) == "null" {
		tagsRaw = []byte("[]")
	}

	var row pgx.Row
	if transcriptExcerpt != nil {
		row = p.pool.QueryRow(ctx, `
			UPDATE saved_clips
			SET title = $2,
			    notes = $3,
			    tags_json = $4::jsonb,
			    transcript_excerpt = $5,
			    updated_at_utc = NOW()
			WHERE id = $1
			RETURNING id, station_id, station_name, show_id, show_name,
			          started_at_utc, ended_at_utc, duration_sec,
			          title, notes, tags_json, transcript_excerpt,
			          created_at_utc, updated_at_utc
		`, id, title, notes, string(tagsRaw), *transcriptExcerpt)
	} else {
		row = p.pool.QueryRow(ctx, `
			UPDATE saved_clips
			SET title = $2,
			    notes = $3,
			    tags_json = $4::jsonb,
			    updated_at_utc = NOW()
			WHERE id = $1
			RETURNING id, station_id, station_name, show_id, show_name,
			          started_at_utc, ended_at_utc, duration_sec,
			          title, notes, tags_json, transcript_excerpt,
			          created_at_utc, updated_at_utc
		`, id, title, notes, string(tagsRaw))
	}

	clip, err := scanPGSavedClip(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return SavedClip{}, ErrNotFound
	}
	return clip, err
}

func (p *PostgresStore) DeleteSavedClip(ctx context.Context, id string) error {
	tag, err := p.pool.Exec(ctx, `DELETE FROM saved_clips WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func scanPGSavedClip(r pgRowScanner) (SavedClip, error) {
	var c SavedClip
	var tagsJSON []byte
	err := r.Scan(
		&c.ID, &c.StationID, &c.StationName, &c.ShowID, &c.ShowName,
		&c.StartedAtUTC, &c.EndedAtUTC, &c.DurationSec,
		&c.Title, &c.Notes, &tagsJSON, &c.TranscriptExcerpt,
		&c.CreatedAtUTC, &c.UpdatedAtUTC,
	)
	if err != nil {
		return SavedClip{}, err
	}
	_ = json.Unmarshal(tagsJSON, &c.Tags)
	if c.Tags == nil {
		c.Tags = []string{}
	}
	return c, nil
}
