package store

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

func (p *PostgresStore) ListChunkTranscriptSegments(ctx context.Context, chunkID string) ([]TranscriptSegment, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT s.id, s.chunk_id, s.station_id, s.show_id, s.show_name,
		       s.started_at_utc, s.ended_at_utc, s.text, s.avg_logprob,
		       COALESCE(s.speaker_id, ''), COALESCE(sp.display_name, ''), COALESCE(sp.seq_num, 0), s.speaker_confidence
		FROM transcript_segments s
		LEFT JOIN speakers sp ON sp.id = s.speaker_id
		WHERE s.chunk_id = $1
		ORDER BY s.started_at_utc ASC, s.id ASC
	`, chunkID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TranscriptSegment
	for rows.Next() {
		var seg TranscriptSegment
		var spDisplay string
		var spSeq int64
		if err := rows.Scan(
			&seg.ID, &seg.ChunkID, &seg.StationID, &seg.ShowID, &seg.ShowName,
			&seg.StartedAtUTC, &seg.EndedAtUTC, &seg.Text, &seg.AvgLogProb,
			&seg.SpeakerID, &spDisplay, &spSeq, &seg.SpeakerConfidence,
		); err != nil {
			return nil, err
		}
		if seg.SpeakerID != "" {
			seg.SpeakerName = FormatSpeakerLabel(spDisplay, spSeq)
		}
		out = append(out, seg)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ListTranscribedChunks(ctx context.Context, fromUTC *time.Time, limit int) ([]AudioChunk, error) {
	if limit <= 0 || limit > 5000 {
		limit = 500
	}
	var (
		query string
		args  []any
	)
	if fromUTC != nil {
		query = `
			SELECT id, station_id, show_id, show_name, object_key, storage_backend,
			       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
			       is_partial, transcript_status, deleted_at_utc
			FROM audio_chunks
			WHERE transcript_status = 'done' AND started_at_utc >= $1
			ORDER BY started_at_utc DESC
			LIMIT $2
		`
		args = []any{fromUTC.UTC(), limit}
	} else {
		query = `
			SELECT id, station_id, show_id, show_name, object_key, storage_backend,
			       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
			       is_partial, transcript_status, deleted_at_utc
			FROM audio_chunks
			WHERE transcript_status = 'done'
			ORDER BY started_at_utc DESC
			LIMIT $1
		`
		args = []any{limit}
	}

	rows, err := p.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []AudioChunk
	for rows.Next() {
		c, err := scanPGChunk(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ListSearchAliases(ctx context.Context) ([]SearchAlias, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT canonical, entity_type, aliases_json
		FROM search_aliases
		ORDER BY sort_order ASC, canonical ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []SearchAlias
	for rows.Next() {
		var a SearchAlias
		var aliasesJSON []byte
		if err := rows.Scan(&a.Canonical, &a.EntityType, &aliasesJSON); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(aliasesJSON, &a.Aliases)
		if a.Aliases == nil {
			a.Aliases = []string{}
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ReplaceSearchAliases(ctx context.Context, aliases []SearchAlias) error {
	clean := NormalizeSearchAliases(aliases)
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `DELETE FROM search_aliases`); err != nil {
		return err
	}
	for i, a := range clean {
		raw, _ := json.Marshal(a.Aliases)
		if len(raw) == 0 || string(raw) == "null" {
			raw = []byte("[]")
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO search_aliases (canonical, entity_type, aliases_json, sort_order, updated_at_utc)
			VALUES ($1, $2, $3::jsonb, $4, NOW())
		`, a.Canonical, a.EntityType, string(raw), i); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (p *PostgresStore) ListWatchlistRules(ctx context.Context) ([]WatchlistRule, error) {
	embExpr := "''"
	if p.vectorReady {
		embExpr = "COALESCE(semantic_embedding::text, '')"
	}
	query := fmt.Sprintf(`
		SELECT id, name, terms_json, speaker_ids_json, semantic_query, semantic_threshold,
		       semantic_model, %s, station_ids_json, enabled, email_enabled, cooldown_minutes
		FROM watchlist_rules
		ORDER BY sort_order ASC, id ASC
	`, embExpr)
	rows, err := p.pool.Query(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []WatchlistRule
	for rows.Next() {
		var r WatchlistRule
		var termsJSON, speakersJSON, stationsJSON []byte
		var embText string
		if err := rows.Scan(
			&r.ID, &r.Name, &termsJSON, &speakersJSON, &r.SemanticQuery, &r.SemanticThreshold,
			&r.SemanticModel, &embText, &stationsJSON, &r.Enabled, &r.EmailEnabled, &r.CooldownMinutes,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(termsJSON, &r.Terms)
		_ = json.Unmarshal(speakersJSON, &r.SpeakerIDs)
		_ = json.Unmarshal(stationsJSON, &r.StationIDs)
		if r.Terms == nil {
			r.Terms = []string{}
		}
		if r.SpeakerIDs == nil {
			r.SpeakerIDs = []string{}
		}
		if r.StationIDs == nil {
			r.StationIDs = []string{}
		}
		if embText != "" {
			r.SemanticEmbedding = parseVectorText(embText)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ReplaceWatchlistRules(ctx context.Context, rules []WatchlistRule) error {
	clean := NormalizeWatchlistRules(rules)
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	keepIDs := make([]string, 0, len(clean))
	for _, r := range clean {
		keepIDs = append(keepIDs, r.ID)
	}
	if len(keepIDs) == 0 {
		if _, err := tx.Exec(ctx, `DELETE FROM watchlist_rules`); err != nil {
			return err
		}
	} else {
		if _, err := tx.Exec(ctx, `DELETE FROM watchlist_rules WHERE NOT (id = ANY($1::text[]))`, keepIDs); err != nil {
			return err
		}
	}

	for i, r := range clean {
		termsRaw, _ := json.Marshal(r.Terms)
		if len(termsRaw) == 0 || string(termsRaw) == "null" {
			termsRaw = []byte("[]")
		}
		spkRaw, _ := json.Marshal(r.SpeakerIDs)
		if len(spkRaw) == 0 || string(spkRaw) == "null" {
			spkRaw = []byte("[]")
		}
		stRaw, _ := json.Marshal(r.StationIDs)
		if len(stRaw) == 0 || string(stRaw) == "null" {
			stRaw = []byte("[]")
		}
		if p.vectorReady {
			var vecArg any
			if len(r.SemanticEmbedding) > 0 {
				vecArg = formatVector(r.SemanticEmbedding)
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO watchlist_rules (
					id, name, terms_json, speaker_ids_json, semantic_query, semantic_threshold,
					semantic_model, semantic_embedding, station_ids_json, enabled, email_enabled,
					cooldown_minutes, sort_order, updated_at_utc
				) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8::vector, $9::jsonb, $10, $11, $12, $13, NOW())
				ON CONFLICT (id) DO UPDATE SET
					name = EXCLUDED.name,
					terms_json = EXCLUDED.terms_json,
					speaker_ids_json = EXCLUDED.speaker_ids_json,
					semantic_query = EXCLUDED.semantic_query,
					semantic_threshold = EXCLUDED.semantic_threshold,
					semantic_model = EXCLUDED.semantic_model,
					semantic_embedding = EXCLUDED.semantic_embedding,
					station_ids_json = EXCLUDED.station_ids_json,
					enabled = EXCLUDED.enabled,
					email_enabled = EXCLUDED.email_enabled,
					cooldown_minutes = EXCLUDED.cooldown_minutes,
					sort_order = EXCLUDED.sort_order,
					updated_at_utc = NOW()
			`, r.ID, r.Name, string(termsRaw), string(spkRaw), r.SemanticQuery, r.SemanticThreshold,
				r.SemanticModel, vecArg, string(stRaw), r.Enabled, r.EmailEnabled, r.CooldownMinutes, i); err != nil {
				return err
			}
		} else {
			if _, err := tx.Exec(ctx, `
				INSERT INTO watchlist_rules (
					id, name, terms_json, speaker_ids_json, semantic_query, semantic_threshold,
					semantic_model, station_ids_json, enabled, email_enabled, cooldown_minutes,
					sort_order, updated_at_utc
				) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, NOW())
				ON CONFLICT (id) DO UPDATE SET
					name = EXCLUDED.name,
					terms_json = EXCLUDED.terms_json,
					speaker_ids_json = EXCLUDED.speaker_ids_json,
					semantic_query = EXCLUDED.semantic_query,
					semantic_threshold = EXCLUDED.semantic_threshold,
					semantic_model = EXCLUDED.semantic_model,
					station_ids_json = EXCLUDED.station_ids_json,
					enabled = EXCLUDED.enabled,
					email_enabled = EXCLUDED.email_enabled,
					cooldown_minutes = EXCLUDED.cooldown_minutes,
					sort_order = EXCLUDED.sort_order,
					updated_at_utc = NOW()
			`, r.ID, r.Name, string(termsRaw), string(spkRaw), r.SemanticQuery, r.SemanticThreshold,
				r.SemanticModel, string(stRaw), r.Enabled, r.EmailEnabled, r.CooldownMinutes, i); err != nil {
				return err
			}
		}
	}
	return tx.Commit(ctx)
}

func (p *PostgresStore) UpdateWatchlistRuleEmbedding(ctx context.Context, ruleID, model string, embedding []float32) error {
	if !p.vectorReady || len(embedding) == 0 {
		return nil
	}
	_, err := p.pool.Exec(ctx, `
		UPDATE watchlist_rules
		SET semantic_model = $1,
		    semantic_embedding = $2::vector,
		    updated_at_utc = NOW()
		WHERE id = $3
	`, strings.TrimSpace(model), formatVector(embedding), strings.TrimSpace(ruleID))
	return err
}

func (p *PostgresStore) ReplaceChunkEntities(ctx context.Context, chunkID string, entities []TranscriptEntity) error {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `DELETE FROM transcript_entities WHERE chunk_id = $1`, chunkID); err != nil {
		return err
	}
	for _, e := range entities {
		if strings.TrimSpace(e.EntityText) == "" || strings.TrimSpace(e.EntityNorm) == "" {
			continue
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO transcript_entities (
				chunk_id, segment_id, station_id, show_id, show_name,
				started_at_utc, ended_at_utc, entity_text, entity_norm, entity_type, source, snippet
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
		`,
			chunkID, e.SegmentID, e.StationID, e.ShowID, e.ShowName,
			e.StartedAtUTC.UTC(), e.EndedAtUTC.UTC(),
			e.EntityText, e.EntityNorm, e.EntityType, e.Source, e.Snippet,
		); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (p *PostgresStore) CountTranscriptEntities(ctx context.Context) (int64, error) {
	var n int64
	err := p.pool.QueryRow(ctx, `SELECT COUNT(1) FROM transcript_entities`).Scan(&n)
	return n, err
}

func (p *PostgresStore) ListMentionSummaries(ctx context.Context, f MentionFilter) ([]EntitySummary, error) {
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	var where []string
	var args []any
	argN := 1

	if f.StationID != "" {
		where = append(where, fmt.Sprintf("station_id = $%d", argN))
		args = append(args, f.StationID)
		argN++
	}
	if f.EntityType != "" {
		where = append(where, fmt.Sprintf("entity_type = $%d", argN))
		args = append(args, strings.ToUpper(strings.TrimSpace(f.EntityType)))
		argN++
	}
	if f.FromUTC != nil {
		where = append(where, fmt.Sprintf("started_at_utc >= $%d", argN))
		args = append(args, f.FromUTC.UTC())
		argN++
	}
	if f.ToUTC != nil {
		where = append(where, fmt.Sprintf("started_at_utc < $%d", argN))
		args = append(args, f.ToUTC.UTC())
		argN++
	}

	whereClause := ""
	if len(where) > 0 {
		whereClause = "WHERE " + strings.Join(where, " AND ")
	}

	sqlQuery := fmt.Sprintf(`
		SELECT
			(ARRAY_AGG(entity_text ORDER BY started_at_utc DESC, id DESC))[1] AS entity_text,
			entity_norm,
			entity_type,
			COUNT(*)::BIGINT AS mention_count,
			COUNT(DISTINCT station_id)::INTEGER AS station_count,
			ARRAY_AGG(DISTINCT station_id ORDER BY station_id) AS stations,
			COALESCE(ARRAY_AGG(DISTINCT show_name ORDER BY show_name) FILTER (WHERE show_name <> ''), ARRAY[]::TEXT[]) AS shows,
			MIN(started_at_utc) AS first_seen_utc,
			MAX(started_at_utc) AS last_seen_utc,
			(ARRAY_AGG(snippet ORDER BY started_at_utc DESC, id DESC))[1] AS sample_snippet
		FROM transcript_entities
		%s
		GROUP BY entity_norm, entity_type
		ORDER BY mention_count DESC, station_count DESC, last_seen_utc DESC
		LIMIT $%d OFFSET $%d
	`, whereClause, argN, argN+1)

	args = append(args, limit, offset)

	rows, err := p.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []EntitySummary
	for rows.Next() {
		var s EntitySummary
		if err := rows.Scan(
			&s.EntityText, &s.EntityNorm, &s.EntityType,
			&s.MentionCount, &s.StationCount, &s.Stations, &s.Shows,
			&s.FirstSeenUTC, &s.LastSeenUTC, &s.SampleSnippet,
		); err != nil {
			return nil, err
		}
		if s.Stations == nil {
			s.Stations = []string{}
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if len(out) > 0 {
		spRows, spErr := p.pool.Query(ctx, `
			SELECT id, seq_num, display_name, linked_entity_norm, verified, total_speech_sec
			FROM speakers
			WHERE display_name <> '' OR linked_entity_norm <> ''
		`)
		if spErr == nil {
			defer spRows.Close()
			var namedSpeakers []Speaker
			for spRows.Next() {
				var sp Speaker
				if err := spRows.Scan(&sp.ID, &sp.SeqNum, &sp.DisplayName, &sp.LinkedEntityNorm, &sp.Verified, &sp.TotalSpeechSec); err == nil {
					sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)
					namedSpeakers = append(namedSpeakers, sp)
				}
			}
			if len(namedSpeakers) > 0 {
				aliases, _ := p.ListSearchAliases(ctx)
				idx := buildEntitySpeakerIndex(namedSpeakers, aliases)
				for i := range out {
					if out[i].EntityType != "PERSON" {
						continue
					}
					if sp, ok := idx[out[i].EntityNorm]; ok {
						out[i].LinkedSpeakerID = sp.ID
						out[i].LinkedSpeakerLabel = sp.Label
					}
				}
			}
		}
	}
	return out, nil
}

func (p *PostgresStore) ListEntityOccurrences(ctx context.Context, f OccurrenceFilter) ([]TranscriptEntity, error) {
	normKey := foldAccentsLower(strings.TrimSpace(f.EntityNorm))
	if normKey == "" {
		return []TranscriptEntity{}, nil
	}
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	where := []string{"entity_norm = $1"}
	args := []any{normKey}
	argN := 2

	if f.EntityType != "" {
		where = append(where, fmt.Sprintf("entity_type = $%d", argN))
		args = append(args, strings.ToUpper(strings.TrimSpace(f.EntityType)))
		argN++
	}
	if f.StationID != "" {
		where = append(where, fmt.Sprintf("station_id = $%d", argN))
		args = append(args, f.StationID)
		argN++
	}
	if f.FromUTC != nil {
		where = append(where, fmt.Sprintf("started_at_utc >= $%d", argN))
		args = append(args, f.FromUTC.UTC())
		argN++
	}
	if f.ToUTC != nil {
		where = append(where, fmt.Sprintf("started_at_utc < $%d", argN))
		args = append(args, f.ToUTC.UTC())
		argN++
	}

	sqlQuery := fmt.Sprintf(`
		SELECT id, chunk_id, segment_id, station_id, show_id, show_name,
		       started_at_utc, ended_at_utc, entity_text, entity_norm, entity_type, source, snippet
		FROM transcript_entities
		WHERE %s
		ORDER BY started_at_utc DESC, id DESC
		LIMIT $%d OFFSET $%d
	`, strings.Join(where, " AND "), argN, argN+1)

	args = append(args, limit, offset)

	rows, err := p.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TranscriptEntity
	for rows.Next() {
		var e TranscriptEntity
		if err := rows.Scan(
			&e.ID, &e.ChunkID, &e.SegmentID, &e.StationID, &e.ShowID, &e.ShowName,
			&e.StartedAtUTC, &e.EndedAtUTC, &e.EntityText, &e.EntityNorm, &e.EntityType, &e.Source, &e.Snippet,
		); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ListEntitiesInRange(ctx context.Context, fromUTC, toUTC time.Time, stationID string, limit int) ([]TranscriptEntity, error) {
	if limit <= 0 {
		limit = 25000
	} else if limit > 100000 {
		limit = 100000
	}
	conds := []string{
		"started_at_utc >= $1",
		"started_at_utc < $2",
	}
	args := []any{fromUTC.UTC(), toUTC.UTC()}
	nextArg := 3
	if st := strings.TrimSpace(stationID); st != "" {
		conds = append(conds, fmt.Sprintf("station_id = $%d", nextArg))
		args = append(args, st)
		nextArg++
	}
	whereClause := strings.Join(conds, " AND ")

	var total int64
	if err := p.pool.QueryRow(ctx, "SELECT COUNT(*) FROM transcript_entities WHERE "+whereClause, args...).Scan(&total); err != nil {
		return nil, err
	}
	if total == 0 {
		return nil, nil
	}

	var (
		sqlQuery  string
		queryArgs []any
	)
	if total <= int64(limit) {
		queryArgs = append(append([]any(nil), args...), limit)
		sqlQuery = fmt.Sprintf(`
			SELECT id, chunk_id, segment_id, station_id, show_id, show_name,
			       started_at_utc, ended_at_utc, entity_text, entity_norm, entity_type, source, snippet
			FROM transcript_entities
			WHERE %s
			ORDER BY started_at_utc ASC, id ASC
			LIMIT $%d
		`, whereClause, nextArg)
	} else {
		limitArg := nextArg
		totalArg := nextArg + 1
		queryArgs = append(append([]any(nil), args...), int64(limit), total)
		sqlQuery = fmt.Sprintf(`
			WITH ranked AS (
				SELECT id, chunk_id, segment_id, station_id, show_id, show_name,
				       started_at_utc, ended_at_utc, entity_text, entity_norm, entity_type, source, snippet,
				       ROW_NUMBER() OVER (PARTITION BY station_id ORDER BY started_at_utc ASC, id ASC) AS rn,
				       COUNT(*) OVER (PARTITION BY station_id) AS st_total
				FROM transcript_entities
				WHERE %s
			),
			sampled AS (
				SELECT *,
				       GREATEST(1::bigint, (st_total * $%d::bigint) / $%d::bigint) AS st_limit
				FROM ranked
			)
			SELECT id, chunk_id, segment_id, station_id, show_id, show_name,
			       started_at_utc, ended_at_utc, entity_text, entity_norm, entity_type, source, snippet
			FROM sampled
			WHERE st_limit >= st_total
			   OR rn = 1
			   OR (((rn - 1) * st_limit) / st_total) > (((rn - 2) * st_limit) / st_total)
			ORDER BY started_at_utc ASC, id ASC
			LIMIT $%d
		`, whereClause, limitArg, totalArg, limitArg)
	}

	rows, err := p.pool.Query(ctx, sqlQuery, queryArgs...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TranscriptEntity
	for rows.Next() {
		var e TranscriptEntity
		if err := rows.Scan(
			&e.ID, &e.ChunkID, &e.SegmentID, &e.StationID, &e.ShowID, &e.ShowName,
			&e.StartedAtUTC, &e.EndedAtUTC, &e.EntityText, &e.EntityNorm, &e.EntityType, &e.Source, &e.Snippet,
		); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ReplaceChunkWatchlistHits(ctx context.Context, chunkID string, hits []WatchlistHit) error {
	return p.replaceChunkWatchlistHitsInternal(ctx, chunkID, "", hits)
}

func (p *PostgresStore) ReplaceChunkWatchlistHitsByKind(ctx context.Context, chunkID, matchKind string, hits []WatchlistHit) error {
	return p.replaceChunkWatchlistHitsInternal(ctx, chunkID, normalizeMatchKind(matchKind), hits)
}

func (p *PostgresStore) replaceChunkWatchlistHitsInternal(ctx context.Context, chunkID, matchKind string, hits []WatchlistHit) error {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if matchKind == "" {
		if _, err := tx.Exec(ctx, `DELETE FROM watchlist_hits WHERE chunk_id = $1`, chunkID); err != nil {
			return err
		}
	} else {
		if _, err := tx.Exec(ctx, `DELETE FROM watchlist_hits WHERE chunk_id = $1 AND match_kind = $2`, chunkID, matchKind); err != nil {
			return err
		}
	}
	for _, h := range hits {
		kind := matchKind
		if kind == "" {
			kind = normalizeMatchKind(h.MatchKind)
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO watchlist_hits (
				rule_id, rule_name, match_kind, match_score, speaker_id, matched_term, chunk_id, segment_id,
				station_id, show_id, show_name, started_at_utc, ended_at_utc,
				snippet, notified, created_at_utc
			)
			SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW()
			WHERE EXISTS (SELECT 1 FROM watchlist_rules WHERE id = $1)
		`,
			h.RuleID, h.RuleName, kind, h.MatchScore, strings.TrimSpace(h.SpeakerID), h.MatchedTerm, chunkID, h.SegmentID,
			h.StationID, h.ShowID, h.ShowName, h.StartedAtUTC.UTC(), h.EndedAtUTC.UTC(),
			h.Snippet, h.Notified,
		); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (p *PostgresStore) ListWatchlistHits(ctx context.Context, f WatchlistHitFilter) ([]WatchlistHit, error) {
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	var where []string
	var args []any
	argN := 1

	if f.RuleID != "" {
		where = append(where, fmt.Sprintf("rule_id = $%d", argN))
		args = append(args, f.RuleID)
		argN++
	}
	if f.StationID != "" {
		where = append(where, fmt.Sprintf("station_id = $%d", argN))
		args = append(args, f.StationID)
		argN++
	}
	if strings.TrimSpace(f.MatchKind) != "" {
		where = append(where, fmt.Sprintf("match_kind = $%d", argN))
		args = append(args, normalizeMatchKind(f.MatchKind))
		argN++
	}
	if f.FromUTC != nil {
		where = append(where, fmt.Sprintf("started_at_utc >= $%d", argN))
		args = append(args, f.FromUTC.UTC())
		argN++
	}
	if f.ToUTC != nil {
		where = append(where, fmt.Sprintf("started_at_utc < $%d", argN))
		args = append(args, f.ToUTC.UTC())
		argN++
	}

	whereClause := ""
	if len(where) > 0 {
		whereClause = "WHERE " + strings.Join(where, " AND ")
	}

	sqlQuery := fmt.Sprintf(`
		SELECT id, rule_id, rule_name, match_kind, match_score, speaker_id, matched_term, chunk_id, segment_id,
		       station_id, show_id, show_name, started_at_utc, ended_at_utc,
		       snippet, notified, created_at_utc
		FROM watchlist_hits
		%s
		ORDER BY started_at_utc DESC, id DESC
		LIMIT $%d OFFSET $%d
	`, whereClause, argN, argN+1)

	args = append(args, limit, offset)

	rows, err := p.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []WatchlistHit
	for rows.Next() {
		var h WatchlistHit
		if err := rows.Scan(
			&h.ID, &h.RuleID, &h.RuleName, &h.MatchKind, &h.MatchScore, &h.SpeakerID, &h.MatchedTerm, &h.ChunkID, &h.SegmentID,
			&h.StationID, &h.ShowID, &h.ShowName, &h.StartedAtUTC, &h.EndedAtUTC,
			&h.Snippet, &h.Notified, &h.CreatedAtUTC,
		); err != nil {
			return nil, err
		}
		if h.MatchKind == "" {
			h.MatchKind = "term"
		}
		out = append(out, h)
	}
	return out, rows.Err()
}
