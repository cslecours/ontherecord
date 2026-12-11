package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/runes"
	"golang.org/x/text/transform"
	"golang.org/x/text/unicode/norm"

	"github.com/cslecours/ontherecord/internal/config"
)

func (s *SQLiteStore) ListStations(ctx context.Context) ([]config.Station, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, name, stream_url, enabled, recording_mode, bitrate_kbps, channels,
		       headers_json, shows_json, transcribe, transcribe_priority, language
		FROM app_stations
		ORDER BY sort_order ASC, id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []config.Station
	for rows.Next() {
		var st config.Station
		var enabledInt, transInt int
		var headersJSON, showsJSON string
		if err := rows.Scan(
			&st.ID, &st.Name, &st.StreamURL, &enabledInt, &st.RecordingMode,
			&st.BitrateKbps, &st.Channels, &headersJSON, &showsJSON,
			&transInt, &st.TranscribePriority, &st.Language,
		); err != nil {
			return nil, err
		}
		en := enabledInt != 0
		tr := transInt != 0
		st.Enabled = &en
		st.Transcribe = &tr
		_ = json.Unmarshal([]byte(headersJSON), &st.Headers)
		_ = json.Unmarshal([]byte(showsJSON), &st.Shows)
		out = append(out, st)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) > 0 {
		if err := config.ValidateStations(out); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *SQLiteStore) ReplaceStations(ctx context.Context, stations []config.Station) error {
	if err := config.ValidateStations(stations); err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM app_stations`); err != nil {
		_ = tx.Rollback()
		return err
	}
	now := formatTime(time.Now().UTC())
	for i, st := range stations {
		hdrBytes, _ := json.Marshal(st.Headers)
		if len(hdrBytes) == 0 || string(hdrBytes) == "null" {
			hdrBytes = []byte("{}")
		}
		showsBytes, _ := json.Marshal(st.Shows)
		if len(showsBytes) == 0 || string(showsBytes) == "null" {
			showsBytes = []byte("[]")
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_stations (
				id, name, stream_url, enabled, recording_mode, bitrate_kbps, channels,
				headers_json, shows_json, transcribe, transcribe_priority, language, sort_order, updated_at_utc
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			st.ID, st.Name, st.StreamURL, boolToInt(st.IsEnabled()), st.RecordingMode,
			st.BitrateKbps, st.Channels, string(hdrBytes), string(showsBytes),
			boolToInt(st.ShouldTranscribe()), st.TranscribePriority, st.Language, i, now,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}

func (s *SQLiteStore) ListGlossary(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT term FROM glossary_terms ORDER BY term ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var terms []string
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		terms = append(terms, t)
	}
	return terms, rows.Err()
}

func (s *SQLiteStore) ReplaceGlossary(ctx context.Context, terms []string) error {
	clean := normalizeGlossary(terms)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM glossary_terms`); err != nil {
		_ = tx.Rollback()
		return err
	}
	now := formatTime(time.Now().UTC())
	for _, t := range clean {
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO glossary_terms (term, created_at_utc) VALUES (?, ?)`, t, now); err != nil {
			_ = tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}

func (s *SQLiteStore) ClaimNextTranscriptionJob(ctx context.Context, workerID string, lease time.Duration, defaultLang string) (*ClaimedJob, error) {
	if lease <= 0 {
		lease = 30 * time.Minute
	}
	now := time.Now().UTC()
	nowStr := formatTime(now)
	leaseStr := formatTime(now.Add(lease))

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	// Reclaim expired processing leases.
	if _, err := tx.ExecContext(ctx, `
		UPDATE audio_chunks
		SET transcript_status = 'pending',
		    claimed_by = '',
		    claimed_at_utc = NULL,
		    lease_expires_at_utc = NULL,
		    transcript_progress_pct = 0,
		    transcript_stage = ''
		WHERE transcript_status = 'processing' AND lease_expires_at_utc IS NOT NULL AND lease_expires_at_utc < ?
	`, nowStr); err != nil {
		return nil, err
	}

	row := tx.QueryRowContext(ctx, `
		SELECT c.id, c.station_id, c.show_id, c.show_name, c.object_key, c.storage_backend,
		       c.started_at_utc, c.ended_at_utc, c.duration_sec, c.size_bytes, c.sha256,
		       c.is_partial, c.transcript_status, c.deleted_at_utc,
		       COALESCE(st.language, '')
		FROM audio_chunks c
		LEFT JOIN app_stations st ON st.id = c.station_id
		WHERE c.deleted_at_utc IS NULL
		  AND c.transcript_status = 'pending'
		  AND COALESCE(st.transcribe, 1) = 1
		ORDER BY COALESCE(st.transcribe_priority, 5) DESC, c.started_at_utc DESC
		LIMIT 1
	`)

	var c AudioChunk
	var started, ended, lang string
	var deleted sql.NullString
	var partial int
	err = row.Scan(
		&c.ID, &c.StationID, &c.ShowID, &c.ShowName, &c.ObjectKey, &c.StorageBackend,
		&started, &ended, &c.DurationSec, &c.SizeBytes, &c.SHA256,
		&partial, &c.TranscriptStatus, &deleted, &lang,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	c.StartedAtUTC = parseTime(started)
	c.EndedAtUTC = parseTime(ended)
	c.IsPartial = partial != 0
	c.DeletedAtUTC = parseNullableTime(deleted)
	c.TranscriptStatus = "processing"

	if _, err := tx.ExecContext(ctx, `
		UPDATE audio_chunks
		SET transcript_status = 'processing',
		    claimed_by = ?,
		    claimed_at_utc = ?,
		    lease_expires_at_utc = ?,
		    transcript_attempts = transcript_attempts + 1,
		    transcript_progress_pct = 0,
		    transcript_stage = 'claimed'
		WHERE id = ?
	`, workerID, nowStr, leaseStr, c.ID); err != nil {
		return nil, err
	}

	// Look up contiguous previous chunk (ended within 15s of chunk start) for boundary overlap.
	var prev *AudioChunk
	prevMin := formatTime(c.StartedAtUTC.Add(-15 * time.Second))
	prevMax := formatTime(c.StartedAtUTC.Add(5 * time.Second))
	prevRow := tx.QueryRowContext(ctx, `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
		  AND station_id = ?
		  AND id != ?
		  AND ended_at_utc >= ?
		  AND ended_at_utc <= ?
		ORDER BY ended_at_utc DESC
		LIMIT 1
	`, c.StationID, c.ID, prevMin, prevMax)
	if pc, pErr := scanChunk(prevRow); pErr == nil {
		prev = &pc
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	glossary, _ := s.ListGlossary(ctx)
	if strings.TrimSpace(lang) == "" {
		lang = defaultLang
	}
	return &ClaimedJob{
		Chunk:     c,
		PrevChunk: prev,
		Glossary:  glossary,
		Language:  lang,
	}, nil
}

func (s *SQLiteStore) HeartbeatTranscriptionJob(ctx context.Context, chunkID, workerID string, extend time.Duration, progressPct float64, stage string) error {
	if extend <= 0 {
		extend = 30 * time.Minute
	}
	if progressPct > 100 {
		progressPct = 100
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE audio_chunks
		SET lease_expires_at_utc = ?,
		    transcript_progress_pct = CASE WHEN ? >= 0 THEN ? ELSE transcript_progress_pct END,
		    transcript_stage = CASE WHEN ? <> '' THEN ? ELSE transcript_stage END
		WHERE id = ? AND transcript_status = 'processing' AND (claimed_by = ? OR claimed_by = '')
	`, formatTime(time.Now().UTC().Add(extend)), progressPct, progressPct, strings.TrimSpace(stage), strings.TrimSpace(stage), chunkID, workerID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *SQLiteStore) SaveTranscript(ctx context.Context, chunkID, workerID string, wallSec float64, segments []TranscriptSegment) error {
	chunk, err := s.GetChunk(ctx, chunkID)
	if err != nil {
		return err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM transcript_segments WHERE chunk_id = ?`, chunkID); err != nil {
		_ = tx.Rollback()
		return err
	}
	savedCount := 0
	for _, seg := range segments {
		txt := strings.TrimSpace(seg.Text)
		if txt == "" {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO transcript_segments (
				chunk_id, station_id, show_id, show_name, started_at_utc, ended_at_utc, text, avg_logprob
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`,
			chunkID, chunk.StationID, chunk.ShowID, chunk.ShowName,
			formatTime(seg.StartedAtUTC), formatTime(seg.EndedAtUTC), txt, seg.AvgLogProb,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
		savedCount++
	}
	now := time.Now().UTC()
	if wallSec <= 0 {
		var claimedRaw sql.NullString
		_ = tx.QueryRowContext(ctx, `SELECT claimed_at_utc FROM audio_chunks WHERE id = ?`, chunkID).Scan(&claimedRaw)
		if claimedRaw.Valid && claimedRaw.String != "" {
			if diff := now.Sub(parseTime(claimedRaw.String)).Seconds(); diff > 0 {
				wallSec = diff
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE audio_chunks
		SET transcript_status = 'done',
		    claimed_by = ?,
		    lease_expires_at_utc = NULL,
		    transcribed_at_utc = ?,
		    transcribe_duration_sec = ?,
		    transcript_progress_pct = 100,
		    transcript_stage = 'done',
		    transcript_segments_count = ?,
		    transcript_error = ''
		WHERE id = ?
	`, workerID, formatTime(now), wallSec, savedCount, chunkID); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

func (s *SQLiteStore) FailTranscriptionJob(ctx context.Context, chunkID, workerID, errMsg string, retryable bool) error {
	status := "failed"
	if retryable {
		var attempts int
		_ = s.db.QueryRowContext(ctx, `SELECT transcript_attempts FROM audio_chunks WHERE id = ?`, chunkID).Scan(&attempts)
		if attempts < 3 {
			status = "pending"
		}
	}
	_, err := s.db.ExecContext(ctx, `
		UPDATE audio_chunks
		SET transcript_status = ?,
		    claimed_by = '',
		    claimed_at_utc = NULL,
		    lease_expires_at_utc = NULL,
		    transcript_progress_pct = 0,
		    transcript_stage = '',
		    transcript_error = ?
		WHERE id = ?
	`, status, fmt.Sprintf("[%s] %s", workerID, errMsg), chunkID)
	return err
}

func (s *SQLiteStore) TranscriptionStats(ctx context.Context) (TranscriptionStats, error) {
	var st TranscriptionStats
	hourAgo := formatTime(time.Now().UTC().Add(-time.Hour))
	err := s.db.QueryRowContext(ctx, `
		SELECT
			COALESCE(SUM(CASE WHEN transcript_status = 'pending' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'processing' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'done' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'failed' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status IN ('pending', 'processing') THEN duration_sec ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'done' THEN duration_sec ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'done' AND transcribed_at_utc >= ? THEN 1 ELSE 0 END), 0)
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
	`, hourAgo).Scan(&st.Pending, &st.Processing, &st.Done, &st.Failed, &st.PendingAudioSec, &st.DoneAudioSec, &st.ChunksLastHour)
	if err != nil {
		return st, err
	}
	_ = s.db.QueryRowContext(ctx, `SELECT COUNT(1) FROM transcript_segments`).Scan(&st.Segments)

	var sumAudio, sumWall float64
	_ = s.db.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(duration_sec), 0), COALESCE(SUM(transcribe_duration_sec), 0)
		FROM (
			SELECT duration_sec, transcribe_duration_sec
			FROM audio_chunks
			WHERE transcript_status = 'done' AND transcribe_duration_sec > 0
			ORDER BY transcribed_at_utc DESC
			LIMIT 30
		)
	`).Scan(&sumAudio, &sumWall)
	if sumWall > 0 && sumAudio > 0 {
		st.AvgSpeedRT = sumAudio / sumWall
		if st.PendingAudioSec > 0 {
			st.ETASec = st.PendingAudioSec / st.AvgSpeedRT
		}
	}
	return st, nil
}

func (s *SQLiteStore) ListStationTranscriptionStats(ctx context.Context) ([]StationTranscriptionStats, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT
			station_id,
			COALESCE(SUM(CASE WHEN transcript_status = 'pending' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'processing' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'done' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'failed' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status IN ('pending', 'processing') THEN duration_sec ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'done' THEN duration_sec ELSE 0 END), 0),
			COALESCE(SUM(transcript_segments_count), 0)
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
		GROUP BY station_id
		ORDER BY station_id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []StationTranscriptionStats
	for rows.Next() {
		var st StationTranscriptionStats
		if err := rows.Scan(
			&st.StationID, &st.Pending, &st.Processing, &st.Done, &st.Failed,
			&st.PendingAudioSec, &st.DoneAudioSec, &st.Segments,
		); err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) ListTranscriptionJobs(ctx context.Context, f JobFilter) ([]TranscriptionJob, error) {
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	where := []string{"deleted_at_utc IS NULL"}
	var args []any

	status := strings.ToLower(strings.TrimSpace(f.Status))
	if status != "" && status != "all" {
		where = append(where, "transcript_status = ?")
		args = append(args, status)
	}
	if strings.TrimSpace(f.StationID) != "" {
		where = append(where, "station_id = ?")
		args = append(args, strings.TrimSpace(f.StationID))
	}

	orderBy := "COALESCE(transcribed_at_utc, claimed_at_utc, started_at_utc) DESC, started_at_utc DESC"
	switch status {
	case "processing":
		orderBy = "claimed_at_utc ASC"
	case "pending", "failed":
		orderBy = "started_at_utc DESC"
	case "done":
		orderBy = "transcribed_at_utc DESC, started_at_utc DESC"
	}

	query := fmt.Sprintf(`
		SELECT id, station_id, show_id, show_name, started_at_utc, ended_at_utc, duration_sec,
		       transcript_status, claimed_by, claimed_at_utc, lease_expires_at_utc,
		       transcribed_at_utc, transcribe_duration_sec, transcript_segments_count,
		       transcript_attempts, transcript_progress_pct, transcript_stage, transcript_error
		FROM audio_chunks
		WHERE %s
		ORDER BY %s
		LIMIT ? OFFSET ?
	`, strings.Join(where, " AND "), orderBy)
	args = append(args, limit, offset)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TranscriptionJob
	for rows.Next() {
		var j TranscriptionJob
		var started, ended string
		var claimedAt, leaseExp, transcribedAt sql.NullString
		if err := rows.Scan(
			&j.ID, &j.StationID, &j.ShowID, &j.ShowName, &started, &ended, &j.DurationSec,
			&j.TranscriptStatus, &j.ClaimedBy, &claimedAt, &leaseExp,
			&transcribedAt, &j.TranscribeDurationSec, &j.SegmentsCount,
			&j.Attempts, &j.ProgressPct, &j.Stage, &j.Error,
		); err != nil {
			return nil, err
		}
		j.StartedAtUTC = parseTime(started)
		j.EndedAtUTC = parseTime(ended)
		j.ClaimedAtUTC = parseNullableTime(claimedAt)
		j.LeaseExpiresAtUTC = parseNullableTime(leaseExp)
		j.TranscribedAtUTC = parseNullableTime(transcribedAt)
		if j.TranscribeDurationSec > 0 && j.DurationSec > 0 {
			j.SpeedRT = j.DurationSec / j.TranscribeDurationSec
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) RetryTranscriptionJob(ctx context.Context, chunkID string) error {
	res, err := s.db.ExecContext(ctx, `
		UPDATE audio_chunks
		SET transcript_status = 'pending',
		    claimed_by = '',
		    claimed_at_utc = NULL,
		    lease_expires_at_utc = NULL,
		    transcript_attempts = 0,
		    transcript_progress_pct = 0,
		    transcript_stage = '',
		    transcript_error = ''
		WHERE id = ? AND deleted_at_utc IS NULL
	`, chunkID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *SQLiteStore) RetryFailedTranscriptionJobs(ctx context.Context) (int64, error) {
	res, err := s.db.ExecContext(ctx, `
		UPDATE audio_chunks
		SET transcript_status = 'pending',
		    claimed_by = '',
		    claimed_at_utc = NULL,
		    lease_expires_at_utc = NULL,
		    transcript_attempts = 0,
		    transcript_progress_pct = 0,
		    transcript_stage = '',
		    transcript_error = ''
		WHERE transcript_status = 'failed' AND deleted_at_utc IS NULL
	`)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func (s *SQLiteStore) ListTranscriptSegments(ctx context.Context, stationID string, startUTC, endUTC time.Time) ([]TranscriptSegment, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, chunk_id, station_id, show_id, show_name, started_at_utc, ended_at_utc, text, avg_logprob
		FROM transcript_segments
		WHERE station_id = ? AND started_at_utc < ? AND ended_at_utc > ?
		ORDER BY started_at_utc ASC, id ASC
	`, stationID, formatTime(endUTC), formatTime(startUTC))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TranscriptSegment
	for rows.Next() {
		var seg TranscriptSegment
		var stStr, enStr string
		if err := rows.Scan(&seg.ID, &seg.ChunkID, &seg.StationID, &seg.ShowID, &seg.ShowName, &stStr, &enStr, &seg.Text, &seg.AvgLogProb); err != nil {
			return nil, err
		}
		seg.StartedAtUTC = parseTime(stStr)
		seg.EndedAtUTC = parseTime(enStr)
		out = append(out, seg)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) SearchTranscripts(ctx context.Context, f SearchFilter) ([]SearchHit, error) {
	qNorm := foldAccentsLower(strings.TrimSpace(f.Query))
	if qNorm == "" {
		return []SearchHit{}, nil
	}

	var where []string
	var args []any
	if f.StationID != "" {
		where = append(where, "station_id = ?")
		args = append(args, f.StationID)
	}
	if f.ShowID != "" {
		where = append(where, "show_id = ?")
		args = append(args, f.ShowID)
	}
	if f.FromUTC != nil {
		where = append(where, "started_at_utc >= ?")
		args = append(args, formatTime(*f.FromUTC))
	}
	if f.ToUTC != nil {
		where = append(where, "started_at_utc < ?")
		args = append(args, formatTime(*f.ToUTC))
	}

	query := `SELECT id, chunk_id, station_id, show_id, show_name, started_at_utc, ended_at_utc, text, avg_logprob FROM transcript_segments`
	if len(where) > 0 {
		query += " WHERE " + strings.Join(where, " AND ")
	}
	query += " ORDER BY started_at_utc DESC"

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	tokens := strings.Fields(qNorm)
	var hits []SearchHit
	matched := 0
	for rows.Next() {
		var seg TranscriptSegment
		var stStr, enStr string
		if err := rows.Scan(&seg.ID, &seg.ChunkID, &seg.StationID, &seg.ShowID, &seg.ShowName, &stStr, &enStr, &seg.Text, &seg.AvgLogProb); err != nil {
			return nil, err
		}
		seg.StartedAtUTC = parseTime(stStr)
		seg.EndedAtUTC = parseTime(enStr)

		hay := foldAccentsLower(seg.Text)
		allMatch := true
		for _, tok := range tokens {
			if !strings.Contains(hay, tok) {
				allMatch = false
				break
			}
		}
		if !allMatch {
			continue
		}
		if matched < offset {
			matched++
			continue
		}
		hits = append(hits, SearchHit{
			TranscriptSegment: seg,
			Headline:          highlightMatch(seg.Text, tokens),
			Rank:              1.0,
		})
		matched++
		if len(hits) >= limit {
			break
		}
	}
	return hits, rows.Err()
}

func normalizeGlossary(terms []string) []string {
	seen := make(map[string]struct{}, len(terms))
	var out []string
	for _, raw := range terms {
		t := strings.TrimSpace(raw)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	return out
}

func foldAccentsLower(s string) string {
	t := transform.Chain(norm.NFD, runes.Remove(runes.In(unicode.Mn)), norm.NFC)
	res, _, err := transform.String(t, s)
	if err != nil {
		return strings.ToLower(s)
	}
	return strings.ToLower(res)
}

func highlightMatch(text string, foldedTokens []string) string {
	words := strings.Fields(text)
	for i, w := range words {
		fw := foldAccentsLower(w)
		matched := false
		for _, tok := range foldedTokens {
			if tok != "" && strings.Contains(fw, tok) {
				matched = true
				break
			}
		}
		if matched {
			words[i] = "<mark>" + html.EscapeString(w) + "</mark>"
		} else {
			words[i] = html.EscapeString(w)
		}
	}
	return strings.Join(words, " ")
}
