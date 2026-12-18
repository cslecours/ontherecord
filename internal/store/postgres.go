package store

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/cslecours/ontherecord/internal/config"
)

//go:embed migrations_pg/*.sql
var pgMigrationsFS embed.FS

// PostgresStore implements Store on PostgreSQL 17 with unaccent, French FTS,
// pg_trgm fuzzy name search, and SKIP LOCKED transcription job claiming.
type PostgresStore struct {
	pool            *pgxpool.Pool
	vectorReady     bool
	hnswDims        sync.Map // int -> bool
	speakerHnswDims sync.Map // int -> bool
}

// OpenPostgres connects to PostgreSQL using dsn and applies embedded migrations.
func OpenPostgres(ctx context.Context, dsn string) (*PostgresStore, error) {
	poolCfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse postgres dsn: %w", err)
	}
	poolCfg.MaxConns = 12
	poolCfg.MinConns = 1

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("connect postgres: %w", err)
	}

	pingCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping postgres: %w", err)
	}

	ps := &PostgresStore{pool: pool}
	if err := ps.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return ps, nil
}

const (
	pgMigrationLockKey       int64  = 7935814211
	pgStationsChangedChannel string = "ontherecord_stations_changed"
)

func (p *PostgresStore) migrate(ctx context.Context) error {
	conn, err := p.pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("acquire postgres migration connection: %w", err)
	}
	defer conn.Release()

	// Serialize migrations when web and recorder containers boot concurrently.
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, pgMigrationLockKey); err != nil {
		return fmt.Errorf("acquire postgres migration lock: %w", err)
	}
	defer func() {
		unlockCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = conn.Exec(unlockCtx, `SELECT pg_advisory_unlock($1)`, pgMigrationLockKey)
	}()

	if _, err := conn.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)
	`); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	migrations := []struct {
		version int
		file    string
	}{
		{1, "migrations_pg/001_init.sql"},
		{2, "migrations_pg/002_job_metrics.sql"},
		{3, "migrations_pg/003_milestone3_intel.sql"},
		{4, "migrations_pg/004_worker_presence.sql"},
		{5, "migrations_pg/005_saved_clips.sql"},
		{6, "migrations_pg/006_pgvector_embeddings.sql"},
		{7, "migrations_pg/007_speakers.sql"},
		{8, "migrations_pg/008_embed_jobs.sql"},
		{9, "migrations_pg/009_people_graph.sql"},
		{10, "migrations_pg/010_watchlist_v2.sql"},
		{11, "migrations_pg/011_people_graph_index.sql"},
		{12, "migrations_pg/012_stories_window_index.sql"},
	}

	for _, m := range migrations {
		var applied int
		if err := conn.QueryRow(ctx, `SELECT COUNT(1) FROM schema_migrations WHERE version = $1`, m.version).Scan(&applied); err != nil {
			return fmt.Errorf("check postgres migration %d: %w", m.version, err)
		}
		if applied > 0 {
			continue
		}

		sqlBytes, err := pgMigrationsFS.ReadFile(m.file)
		if err != nil {
			return fmt.Errorf("read postgres migration %d: %w", m.version, err)
		}

		tx, err := conn.Begin(ctx)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, string(sqlBytes)); err != nil {
			_ = tx.Rollback(ctx)
			return fmt.Errorf("apply postgres migration %d: %w", m.version, err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO schema_migrations (version) VALUES ($1)`, m.version); err != nil {
			_ = tx.Rollback(ctx)
			return fmt.Errorf("record postgres migration %d: %w", m.version, err)
		}
		if err := tx.Commit(ctx); err != nil {
			return err
		}
	}

	p.vectorReady = p.ensureVectorExtension(ctx, conn)
	return nil
}

func (p *PostgresStore) Ping(ctx context.Context) error {
	return p.pool.Ping(ctx)
}

func (p *PostgresStore) Close() error {
	p.pool.Close()
	return nil
}

func (p *PostgresStore) InsertChunk(ctx context.Context, c AudioChunk) error {
	if c.TranscriptStatus == "" {
		c.TranscriptStatus = "pending"
	}
	if c.StorageBackend == "" {
		c.StorageBackend = "local"
	}
	_, err := p.pool.Exec(ctx, `
		INSERT INTO audio_chunks (
			id, station_id, show_id, show_name, object_key, storage_backend,
			started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
			is_partial, transcript_status, deleted_at_utc
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
		ON CONFLICT (object_key) DO NOTHING
	`,
		c.ID, c.StationID, c.ShowID, c.ShowName, c.ObjectKey, c.StorageBackend,
		c.StartedAtUTC.UTC(), c.EndedAtUTC.UTC(), c.DurationSec, c.SizeBytes, c.SHA256,
		c.IsPartial, c.TranscriptStatus, c.DeletedAtUTC,
	)
	return err
}

func (p *PostgresStore) GetChunk(ctx context.Context, id string) (AudioChunk, error) {
	row := p.pool.QueryRow(ctx, `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
		WHERE id = $1
	`, id)
	c, err := scanPGChunk(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return AudioChunk{}, ErrNotFound
	}
	return c, err
}

func (p *PostgresStore) ListChunks(ctx context.Context, f ChunkFilter) ([]AudioChunk, error) {
	var where []string
	var args []any
	argN := 1

	if !f.IncludeDeleted {
		where = append(where, "deleted_at_utc IS NULL")
	}
	if f.StationID != "" {
		where = append(where, fmt.Sprintf("station_id = $%d", argN))
		args = append(args, f.StationID)
		argN++
	}
	if f.ShowID != "" {
		where = append(where, fmt.Sprintf("show_id = $%d", argN))
		args = append(args, f.ShowID)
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

	limit := f.Limit
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	query := `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
	`
	if len(where) > 0 {
		query += " WHERE " + strings.Join(where, " AND ")
	}
	query += fmt.Sprintf(" ORDER BY started_at_utc DESC LIMIT $%d OFFSET $%d", argN, argN+1)
	args = append(args, limit, offset)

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

func (p *PostgresStore) ListChunksOverlapping(ctx context.Context, stationID string, startUTC, endUTC time.Time) ([]AudioChunk, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
		  AND station_id = $1
		  AND started_at_utc < $2
		  AND ended_at_utc > $3
		ORDER BY started_at_utc ASC
	`, stationID, endUTC.UTC(), startUTC.UTC())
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

func (p *PostgresStore) ListAvailableDates(ctx context.Context, stationID string, loc *time.Location) ([]string, error) {
	if loc == nil {
		loc = time.UTC
	}
	rows, err := p.pool.Query(ctx, `
		SELECT DISTINCT to_char(started_at_utc AT TIME ZONE $2, 'YYYY-MM-DD') AS d
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL AND station_id = $1
		ORDER BY d DESC
	`, stationID, loc.String())
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var dates []string
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			return nil, err
		}
		dates = append(dates, d)
	}
	return dates, rows.Err()
}

func (p *PostgresStore) ListShowEpisodes(ctx context.Context, f EpisodeFilter, loc *time.Location) ([]ShowEpisode, error) {
	if loc == nil {
		loc = time.UTC
	}
	tz := loc.String()

	rows, err := p.pool.Query(ctx, `
		WITH ordered AS (
			SELECT
				id,
				station_id,
				show_id,
				show_name,
				started_at_utc,
				ended_at_utc,
				duration_sec,
				size_bytes,
				transcript_status,
				LAG(started_at_utc) OVER (
					PARTITION BY station_id, show_id, show_name
					ORDER BY started_at_utc ASC
				) AS prev_start,
				LAG(ended_at_utc) OVER (
					PARTITION BY station_id, show_id, show_name
					ORDER BY started_at_utc ASC
				) AS prev_end
			FROM audio_chunks
			WHERE deleted_at_utc IS NULL
			  AND ($1 = '' OR station_id = $1)
			  AND (
			      $2 = FALSE
			      OR (
			          show_id = $3
			          AND ($3 <> '' OR show_name = $4)
			      )
			  )
		),
		flagged AS (
			SELECT
				*,
				CASE
					WHEN prev_end IS NULL
					  OR started_at_utc - prev_end > INTERVAL '20 minutes'
					  OR (
					      show_id = '' AND show_name = ''
					      AND (started_at_utc AT TIME ZONE $5)::date <> (prev_start AT TIME ZONE $5)::date
					  )
					THEN 1 ELSE 0
				END AS is_new_ep
			FROM ordered
		),
		grouped AS (
			SELECT
				*,
				SUM(is_new_ep) OVER (
					PARTITION BY station_id, show_id, show_name
					ORDER BY started_at_utc ASC
					ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
				) AS ep_group
			FROM flagged
		)
		SELECT
			station_id,
			show_id,
			show_name,
			MIN(started_at_utc) AS started_at_utc,
			MAX(ended_at_utc) AS ended_at_utc,
			SUM(duration_sec) AS duration_sec,
			SUM(size_bytes) AS size_bytes,
			COUNT(*) AS chunk_count,
			COUNT(*) FILTER (WHERE transcript_status = 'done') AS transcribed_chunks,
			(ARRAY_AGG(id ORDER BY started_at_utc ASC))[1] AS first_chunk_id
		FROM grouped
		GROUP BY station_id, show_id, show_name, ep_group
		ORDER BY MIN(started_at_utc) DESC
	`, f.StationID, f.FilterByShow, f.ShowID, f.ShowName, tz)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ShowEpisode, 0)
	for rows.Next() {
		var ep ShowEpisode
		if err := rows.Scan(
			&ep.StationID, &ep.ShowID, &ep.ShowName,
			&ep.StartedAtUTC, &ep.EndedAtUTC,
			&ep.DurationSec, &ep.SizeBytes,
			&ep.ChunkCount, &ep.TranscribedChunks,
			&ep.FirstChunkID,
		); err != nil {
			return nil, err
		}
		ep.StartedAtUTC = ep.StartedAtUTC.UTC()
		ep.EndedAtUTC = ep.EndedAtUTC.UTC()
		out = append(out, ep)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ListChunkPreviewTexts(ctx context.Context, chunkIDs []string, maxChars int) (map[string]string, error) {
	out := make(map[string]string)
	if len(chunkIDs) == 0 {
		return out, nil
	}
	rows, err := p.pool.Query(ctx, `
		WITH ranked AS (
			SELECT
				chunk_id,
				text,
				ROW_NUMBER() OVER (PARTITION BY chunk_id ORDER BY started_at_utc ASC, id ASC) AS rn
			FROM transcript_segments
			WHERE chunk_id = ANY($1)
		)
		SELECT chunk_id, text
		FROM ranked
		WHERE rn <= 8
		ORDER BY chunk_id, rn ASC
	`, chunkIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	grouped := make(map[string][]string, len(chunkIDs))
	for rows.Next() {
		var cid, txt string
		if err := rows.Scan(&cid, &txt); err != nil {
			return nil, err
		}
		grouped[cid] = append(grouped[cid], txt)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for cid, parts := range grouped {
		if preview := truncatePreviewText(parts, maxChars); preview != "" {
			out[cid] = preview
		}
	}
	return out, nil
}

func (p *PostgresStore) OldestActiveChunks(ctx context.Context, limit int) ([]AudioChunk, error) {
	if limit <= 0 {
		limit = 100
	}
	rows, err := p.pool.Query(ctx, `
		SELECT c.id, c.station_id, c.show_id, c.show_name, c.object_key, c.storage_backend,
		       c.started_at_utc, c.ended_at_utc, c.duration_sec, c.size_bytes, c.sha256,
		       c.is_partial, c.transcript_status, c.deleted_at_utc
		FROM audio_chunks c
		WHERE c.deleted_at_utc IS NULL
		  AND NOT EXISTS (
		      SELECT 1 FROM saved_clips sc
		      WHERE sc.station_id = c.station_id
		        AND c.started_at_utc < sc.ended_at_utc
		        AND c.ended_at_utc > sc.started_at_utc
		  )
		ORDER BY c.started_at_utc ASC
		LIMIT $1
	`, limit)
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

func (p *PostgresStore) MarkChunkDeleted(ctx context.Context, id string, deletedAt time.Time) error {
	_, err := p.pool.Exec(ctx, `UPDATE audio_chunks SET deleted_at_utc = $1 WHERE id = $2`, deletedAt.UTC(), id)
	return err
}

func (p *PostgresStore) StorageStats(ctx context.Context) (StorageStats, error) {
	var stats StorageStats
	err := p.pool.QueryRow(ctx, `
		SELECT
			COALESCE(SUM(CASE WHEN deleted_at_utc IS NULL THEN size_bytes ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN deleted_at_utc IS NULL THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN deleted_at_utc IS NOT NULL THEN 1 ELSE 0 END), 0),
			MIN(CASE WHEN deleted_at_utc IS NULL THEN started_at_utc END),
			MAX(CASE WHEN deleted_at_utc IS NULL THEN started_at_utc END)
		FROM audio_chunks
	`).Scan(&stats.TotalBytes, &stats.ActiveChunks, &stats.DeletedChunks, &stats.OldestChunkUTC, &stats.NewestChunkUTC)
	if err != nil {
		return stats, err
	}

	if err := p.pool.QueryRow(ctx, `
		SELECT COALESCE(SUM(size_bytes), 0)
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL AND started_at_utc >= $1
	`, time.Now().UTC().Add(-24*time.Hour)).Scan(&stats.BytesLast24h); err != nil {
		return stats, err
	}

	rows, err := p.pool.Query(ctx, `
		SELECT station_id, COUNT(1), COALESCE(SUM(size_bytes), 0)
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
		GROUP BY station_id
		ORDER BY SUM(size_bytes) DESC, station_id ASC
	`)
	if err != nil {
		return stats, err
	}
	defer rows.Close()

	for rows.Next() {
		var su StationUsage
		if err := rows.Scan(&su.StationID, &su.ChunkCount, &su.TotalBytes); err != nil {
			return stats, err
		}
		stats.ByStation = append(stats.ByStation, su)
	}
	return stats, rows.Err()
}

func (p *PostgresStore) UpsertStationState(ctx context.Context, st StationState) error {
	if st.UpdatedAtUTC.IsZero() {
		st.UpdatedAtUTC = time.Now().UTC()
	}
	_, err := p.pool.Exec(ctx, `
		INSERT INTO station_state (
			station_id, status, current_show_name, last_chunk_at_utc,
			downtime_started_at_utc, reconnect_count, last_error, updated_at_utc
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		ON CONFLICT (station_id) DO UPDATE SET
			status = EXCLUDED.status,
			current_show_name = EXCLUDED.current_show_name,
			last_chunk_at_utc = COALESCE(EXCLUDED.last_chunk_at_utc, station_state.last_chunk_at_utc),
			downtime_started_at_utc = EXCLUDED.downtime_started_at_utc,
			reconnect_count = EXCLUDED.reconnect_count,
			last_error = EXCLUDED.last_error,
			updated_at_utc = EXCLUDED.updated_at_utc
	`,
		st.StationID, st.Status, st.CurrentShowName, st.LastChunkAtUTC,
		st.DowntimeStartedAt, st.ReconnectCount, st.LastError, st.UpdatedAtUTC.UTC(),
	)
	return err
}

func (p *PostgresStore) ListStationStates(ctx context.Context) ([]StationState, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT station_id, status, current_show_name, last_chunk_at_utc,
		       downtime_started_at_utc, reconnect_count, last_error, updated_at_utc
		FROM station_state
		ORDER BY station_id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []StationState
	for rows.Next() {
		var st StationState
		if err := rows.Scan(
			&st.StationID, &st.Status, &st.CurrentShowName,
			&st.LastChunkAtUTC, &st.DowntimeStartedAt,
			&st.ReconnectCount, &st.LastError, &st.UpdatedAtUTC,
		); err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	return out, rows.Err()
}

func (p *PostgresStore) GetAlertState(ctx context.Context, alertKey string) (AlertState, bool, error) {
	var st AlertState
	err := p.pool.QueryRow(ctx, `
		SELECT alert_key, active, triggered_at_utc, last_notified_at_utc, resolved_at_utc
		FROM alert_state
		WHERE alert_key = $1
	`, alertKey).Scan(&st.AlertKey, &st.Active, &st.TriggeredAtUTC, &st.LastNotifiedUTC, &st.ResolvedAtUTC)
	if errors.Is(err, pgx.ErrNoRows) {
		return AlertState{}, false, nil
	}
	return st, err == nil, err
}

func (p *PostgresStore) UpsertAlertState(ctx context.Context, st AlertState) error {
	_, err := p.pool.Exec(ctx, `
		INSERT INTO alert_state (
			alert_key, active, triggered_at_utc, last_notified_at_utc, resolved_at_utc
		) VALUES ($1,$2,$3,$4,$5)
		ON CONFLICT (alert_key) DO UPDATE SET
			active = EXCLUDED.active,
			triggered_at_utc = EXCLUDED.triggered_at_utc,
			last_notified_at_utc = EXCLUDED.last_notified_at_utc,
			resolved_at_utc = EXCLUDED.resolved_at_utc
	`, st.AlertKey, st.Active, st.TriggeredAtUTC, st.LastNotifiedUTC, st.ResolvedAtUTC)
	return err
}

func (p *PostgresStore) ListStations(ctx context.Context) ([]config.Station, error) {
	rows, err := p.pool.Query(ctx, `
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
		var enabled, transcribe bool
		var headersJSON, showsJSON []byte
		if err := rows.Scan(
			&st.ID, &st.Name, &st.StreamURL, &enabled, &st.RecordingMode,
			&st.BitrateKbps, &st.Channels, &headersJSON, &showsJSON,
			&transcribe, &st.TranscribePriority, &st.Language,
		); err != nil {
			return nil, err
		}
		en := enabled
		tr := transcribe
		st.Enabled = &en
		st.Transcribe = &tr
		_ = json.Unmarshal(headersJSON, &st.Headers)
		_ = json.Unmarshal(showsJSON, &st.Shows)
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

func (p *PostgresStore) ReplaceStations(ctx context.Context, stations []config.Station) error {
	if err := config.ValidateStations(stations); err != nil {
		return err
	}
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `DELETE FROM app_stations`); err != nil {
		return err
	}
	for i, st := range stations {
		hdrBytes, _ := json.Marshal(st.Headers)
		if len(hdrBytes) == 0 || string(hdrBytes) == "null" {
			hdrBytes = []byte("{}")
		}
		showsBytes, _ := json.Marshal(st.Shows)
		if len(showsBytes) == 0 || string(showsBytes) == "null" {
			showsBytes = []byte("[]")
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO app_stations (
				id, name, stream_url, enabled, recording_mode, bitrate_kbps, channels,
				headers_json, shows_json, transcribe, transcribe_priority, language, sort_order, updated_at_utc
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
		`,
			st.ID, st.Name, st.StreamURL, st.IsEnabled(), st.RecordingMode,
			st.BitrateKbps, st.Channels, hdrBytes, showsBytes,
			st.ShouldTranscribe(), st.TranscribePriority, st.Language, i,
		); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `SELECT pg_notify($1, '')`, pgStationsChangedChannel); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// WatchStationChanges listens for PostgreSQL NOTIFY events emitted by ReplaceStations
// and invokes onChange whenever app_stations is updated (including across separate containers).
func (p *PostgresStore) WatchStationChanges(ctx context.Context, onChange func()) error {
	backoff := 2 * time.Second
	const maxBackoff = 15 * time.Second
	reconnecting := false

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		conn, err := p.pool.Acquire(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(backoff):
			}
			backoff = min(backoff*2, maxBackoff)
			reconnecting = true
			continue
		}

		if _, err := conn.Exec(ctx, "LISTEN "+pgStationsChangedChannel); err != nil {
			conn.Release()
			if ctx.Err() != nil {
				return ctx.Err()
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(backoff):
			}
			backoff = min(backoff*2, maxBackoff)
			reconnecting = true
			continue
		}

		backoff = 2 * time.Second
		if reconnecting && onChange != nil {
			onChange()
		}
		reconnecting = true

		for {
			if _, err := conn.Conn().WaitForNotification(ctx); err != nil {
				conn.Release()
				if ctx.Err() != nil {
					return ctx.Err()
				}
				break
			}
			if onChange != nil {
				onChange()
			}
		}

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, maxBackoff)
	}
}

func (p *PostgresStore) ListGlossary(ctx context.Context) ([]string, error) {
	rows, err := p.pool.Query(ctx, `SELECT term FROM glossary_terms ORDER BY term ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []string
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ReplaceGlossary(ctx context.Context, terms []string) error {
	clean := normalizeGlossary(terms)
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `DELETE FROM glossary_terms`); err != nil {
		return err
	}
	for _, t := range clean {
		if _, err := tx.Exec(ctx, `INSERT INTO glossary_terms (term) VALUES ($1) ON CONFLICT DO NOTHING`, t); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (p *PostgresStore) ClaimNextTranscriptionJob(ctx context.Context, workerID string, lease time.Duration, defaultLang string) (*ClaimedJob, error) {
	if lease <= 0 {
		lease = 30 * time.Minute
	}
	now := time.Now().UTC()
	leaseUntil := now.Add(lease)

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	// Reclaim expired leases cleanly.
	if _, err := tx.Exec(ctx, `
		UPDATE audio_chunks
		SET transcript_status = 'pending',
		    claimed_by = '',
		    claimed_at_utc = NULL,
		    lease_expires_at_utc = NULL,
		    transcript_progress_pct = 0,
		    transcript_stage = ''
		WHERE transcript_status = 'processing' AND lease_expires_at_utc < $1
	`, now); err != nil {
		return nil, err
	}

	var c AudioChunk
	var lang string
	err = tx.QueryRow(ctx, `
		WITH candidate AS (
			SELECT c.id, COALESCE(st.language, '') AS lang
			FROM audio_chunks c
			LEFT JOIN app_stations st ON st.id = c.station_id
			WHERE c.deleted_at_utc IS NULL
			  AND c.transcript_status = 'pending'
			  AND COALESCE(st.transcribe, TRUE) = TRUE
			ORDER BY COALESCE(st.transcribe_priority, 5) DESC, c.started_at_utc DESC
			LIMIT 1
			FOR UPDATE OF c SKIP LOCKED
		)
		UPDATE audio_chunks c
		SET transcript_status = 'processing',
		    claimed_by = $1,
		    claimed_at_utc = $3,
		    lease_expires_at_utc = $2,
		    transcript_attempts = c.transcript_attempts + 1,
		    transcript_progress_pct = 0,
		    transcript_stage = 'claimed'
		FROM candidate
		WHERE c.id = candidate.id
		RETURNING c.id, c.station_id, c.show_id, c.show_name, c.object_key, c.storage_backend,
		          c.started_at_utc, c.ended_at_utc, c.duration_sec, c.size_bytes, c.sha256,
		          c.is_partial, c.transcript_status, c.deleted_at_utc, candidate.lang
	`, workerID, leaseUntil, now).Scan(
		&c.ID, &c.StationID, &c.ShowID, &c.ShowName, &c.ObjectKey, &c.StorageBackend,
		&c.StartedAtUTC, &c.EndedAtUTC, &c.DurationSec, &c.SizeBytes, &c.SHA256,
		&c.IsPartial, &c.TranscriptStatus, &c.DeletedAtUTC, &lang,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	var prev *AudioChunk
	prevRow := tx.QueryRow(ctx, `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
		  AND station_id = $1
		  AND id != $2
		  AND ended_at_utc BETWEEN $3 AND $4
		ORDER BY ended_at_utc DESC
		LIMIT 1
	`, c.StationID, c.ID, c.StartedAtUTC.Add(-15*time.Second), c.StartedAtUTC.Add(5*time.Second))
	if pc, pErr := scanPGChunk(prevRow); pErr == nil {
		prev = &pc
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	glossary, _ := p.ListGlossary(ctx)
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

func (p *PostgresStore) HeartbeatTranscriptionJob(ctx context.Context, chunkID, workerID string, extend time.Duration, progressPct float64, stage string) error {
	if extend <= 0 {
		extend = 30 * time.Minute
	}
	if progressPct > 100 {
		progressPct = 100
	}
	tag, err := p.pool.Exec(ctx, `
		UPDATE audio_chunks
		SET lease_expires_at_utc = $1,
		    transcript_progress_pct = CASE WHEN $4 >= 0 THEN $4 ELSE transcript_progress_pct END,
		    transcript_stage = CASE WHEN $5 <> '' THEN $5 ELSE transcript_stage END
		WHERE id = $2 AND transcript_status = 'processing' AND (claimed_by = $3 OR claimed_by = '')
	`, time.Now().UTC().Add(extend), chunkID, workerID, progressPct, strings.TrimSpace(stage))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (p *PostgresStore) SaveTranscript(ctx context.Context, chunkID, workerID string, wallSec float64, segments []TranscriptSegment) error {
	chunk, err := p.GetChunk(ctx, chunkID)
	if err != nil {
		return err
	}

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `DELETE FROM transcript_segments WHERE chunk_id = $1`, chunkID); err != nil {
		return err
	}
	savedCount := 0
	for _, seg := range segments {
		txt := strings.TrimSpace(seg.Text)
		if txt == "" {
			continue
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO transcript_segments (
				chunk_id, station_id, show_id, show_name, started_at_utc, ended_at_utc, text, avg_logprob
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		`,
			chunkID, chunk.StationID, chunk.ShowID, chunk.ShowName,
			seg.StartedAtUTC.UTC(), seg.EndedAtUTC.UTC(), txt, seg.AvgLogProb,
		); err != nil {
			return err
		}
		savedCount++
	}
	now := time.Now().UTC()
	if _, err := tx.Exec(ctx, `
		UPDATE audio_chunks
		SET transcript_status = 'done',
		    claimed_by = $1,
		    lease_expires_at_utc = NULL,
		    transcribed_at_utc = $2,
		    transcribe_duration_sec = CASE
		        WHEN $3 > 0 THEN $3
		        WHEN claimed_at_utc IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM ($2 - claimed_at_utc)))
		        ELSE 0
		    END,
		    transcript_progress_pct = 100,
		    transcript_stage = 'done',
		    transcript_segments_count = $4,
		    transcript_error = '',
		    embed_status = 'pending',
		    embed_claimed_by = '',
		    embed_lease_expires_at_utc = NULL,
		    embed_attempts = 0,
		    embed_error = ''
		WHERE id = $5
	`, workerID, now, wallSec, savedCount, chunkID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (p *PostgresStore) FailTranscriptionJob(ctx context.Context, chunkID, workerID, errMsg string, retryable bool) error {
	status := "failed"
	if retryable {
		var attempts int
		_ = p.pool.QueryRow(ctx, `SELECT transcript_attempts FROM audio_chunks WHERE id = $1`, chunkID).Scan(&attempts)
		if attempts < 3 {
			status = "pending"
		}
	}
	_, err := p.pool.Exec(ctx, `
		UPDATE audio_chunks
		SET transcript_status = $1,
		    claimed_by = '',
		    claimed_at_utc = NULL,
		    lease_expires_at_utc = NULL,
		    transcript_progress_pct = 0,
		    transcript_stage = '',
		    transcript_error = $2
		WHERE id = $3
	`, status, fmt.Sprintf("[%s] %s", workerID, errMsg), chunkID)
	return err
}

func (p *PostgresStore) TranscriptionStats(ctx context.Context) (TranscriptionStats, error) {
	var st TranscriptionStats
	err := p.pool.QueryRow(ctx, `
		SELECT
			COALESCE(SUM(CASE WHEN transcript_status = 'pending' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'processing' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'done' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'failed' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status IN ('pending', 'processing') THEN duration_sec ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'done' THEN duration_sec ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN transcript_status = 'done' AND transcribed_at_utc >= NOW() - INTERVAL '1 hour' THEN 1 ELSE 0 END), 0)
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
	`).Scan(&st.Pending, &st.Processing, &st.Done, &st.Failed, &st.PendingAudioSec, &st.DoneAudioSec, &st.ChunksLastHour)
	if err != nil {
		return st, err
	}
	_ = p.pool.QueryRow(ctx, `SELECT COUNT(1) FROM transcript_segments`).Scan(&st.Segments)

	var sumAudio, sumWall float64
	_ = p.pool.QueryRow(ctx, `
		SELECT COALESCE(SUM(duration_sec), 0), COALESCE(SUM(transcribe_duration_sec), 0)
		FROM (
			SELECT duration_sec, transcribe_duration_sec
			FROM audio_chunks
			WHERE transcript_status = 'done' AND transcribe_duration_sec > 0
			ORDER BY transcribed_at_utc DESC NULLS LAST
			LIMIT 30
		) recent
	`).Scan(&sumAudio, &sumWall)
	if sumWall > 0 && sumAudio > 0 {
		st.AvgSpeedRT = sumAudio / sumWall
		if st.PendingAudioSec > 0 {
			st.ETASec = st.PendingAudioSec / st.AvgSpeedRT
		}
	}
	return st, nil
}

func (p *PostgresStore) ListStationTranscriptionStats(ctx context.Context) ([]StationTranscriptionStats, error) {
	rows, err := p.pool.Query(ctx, `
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
		var s StationTranscriptionStats
		if err := rows.Scan(
			&s.StationID, &s.Pending, &s.Processing, &s.Done, &s.Failed,
			&s.PendingAudioSec, &s.DoneAudioSec, &s.Segments,
		); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ListTranscriptionJobs(ctx context.Context, f JobFilter) ([]TranscriptionJob, error) {
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	var where []string
	where = append(where, "deleted_at_utc IS NULL")
	var args []any
	argN := 1

	status := strings.ToLower(strings.TrimSpace(f.Status))
	if status != "" && status != "all" {
		where = append(where, fmt.Sprintf("transcript_status = $%d", argN))
		args = append(args, status)
		argN++
	}
	if strings.TrimSpace(f.StationID) != "" {
		where = append(where, fmt.Sprintf("station_id = $%d", argN))
		args = append(args, strings.TrimSpace(f.StationID))
		argN++
	}

	orderBy := "COALESCE(transcribed_at_utc, claimed_at_utc, started_at_utc) DESC, started_at_utc DESC"
	switch status {
	case "processing":
		orderBy = "claimed_at_utc ASC NULLS LAST"
	case "pending":
		orderBy = "started_at_utc DESC"
	case "done":
		orderBy = "transcribed_at_utc DESC NULLS LAST, started_at_utc DESC"
	case "failed":
		orderBy = "started_at_utc DESC"
	}

	sqlQuery := fmt.Sprintf(`
		SELECT id, station_id, show_id, show_name, started_at_utc, ended_at_utc, duration_sec,
		       transcript_status, claimed_by, claimed_at_utc, lease_expires_at_utc,
		       transcribed_at_utc, transcribe_duration_sec, transcript_segments_count,
		       transcript_attempts, transcript_progress_pct, transcript_stage, transcript_error,
		       embed_status, embed_error, speaker_status, speaker_error
		FROM audio_chunks
		WHERE %s
		ORDER BY %s
		LIMIT $%d OFFSET $%d
	`, strings.Join(where, " AND "), orderBy, argN, argN+1)
	args = append(args, limit, offset)

	rows, err := p.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TranscriptionJob
	for rows.Next() {
		var j TranscriptionJob
		if err := rows.Scan(
			&j.ID, &j.StationID, &j.ShowID, &j.ShowName, &j.StartedAtUTC, &j.EndedAtUTC, &j.DurationSec,
			&j.TranscriptStatus, &j.ClaimedBy, &j.ClaimedAtUTC, &j.LeaseExpiresAtUTC,
			&j.TranscribedAtUTC, &j.TranscribeDurationSec, &j.SegmentsCount,
			&j.Attempts, &j.ProgressPct, &j.Stage, &j.Error,
			&j.EmbedStatus, &j.EmbedError, &j.SpeakerStatus, &j.SpeakerError,
		); err != nil {
			return nil, err
		}
		if j.TranscribeDurationSec > 0 && j.DurationSec > 0 {
			j.SpeedRT = j.DurationSec / j.TranscribeDurationSec
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

func (p *PostgresStore) RetryTranscriptionJob(ctx context.Context, chunkID string) error {
	tag, err := p.pool.Exec(ctx, `
		UPDATE audio_chunks
		SET transcript_status = 'pending',
		    claimed_by = '',
		    claimed_at_utc = NULL,
		    lease_expires_at_utc = NULL,
		    transcript_attempts = 0,
		    transcript_progress_pct = 0,
		    transcript_stage = '',
		    transcript_error = ''
		WHERE id = $1 AND deleted_at_utc IS NULL
	`, chunkID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (p *PostgresStore) RetryFailedTranscriptionJobs(ctx context.Context) (int64, error) {
	tag, err := p.pool.Exec(ctx, `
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
	return tag.RowsAffected(), nil
}

func (p *PostgresStore) ListTranscriptSegments(ctx context.Context, stationID string, startUTC, endUTC time.Time) ([]TranscriptSegment, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT s.id, s.chunk_id, s.station_id, s.show_id, s.show_name,
		       s.started_at_utc, s.ended_at_utc, s.text, s.avg_logprob,
		       COALESCE(s.speaker_id, ''), COALESCE(sp.display_name, ''), COALESCE(sp.seq_num, 0), s.speaker_confidence
		FROM transcript_segments s
		LEFT JOIN speakers sp ON sp.id = s.speaker_id
		WHERE s.station_id = $1 AND s.started_at_utc < $2 AND s.ended_at_utc > $3
		ORDER BY s.started_at_utc ASC, s.id ASC
	`, stationID, endUTC.UTC(), startUTC.UTC())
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

func (p *PostgresStore) SearchTranscripts(ctx context.Context, f SearchFilter) ([]SearchHit, error) {
	res, err := p.SearchTranscriptsRich(ctx, f)
	if err != nil {
		return nil, err
	}
	return res.Hits, nil
}

type pgRowScanner interface {
	Scan(dest ...any) error
}

func scanPGChunk(r pgRowScanner) (AudioChunk, error) {
	var c AudioChunk
	err := r.Scan(
		&c.ID, &c.StationID, &c.ShowID, &c.ShowName, &c.ObjectKey, &c.StorageBackend,
		&c.StartedAtUTC, &c.EndedAtUTC, &c.DurationSec, &c.SizeBytes, &c.SHA256,
		&c.IsPartial, &c.TranscriptStatus, &c.DeletedAtUTC,
	)
	return c, err
}

func (p *PostgresStore) UpsertWorkerPresence(ctx context.Context, w WorkerNode, completedDelta int64) error {
	workerID := strings.TrimSpace(w.WorkerID)
	if workerID == "" {
		return nil
	}
	now := w.LastSeenAtUTC.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	started := w.StartedAtUTC.UTC()
	if started.IsZero() {
		started = now
	}
	state := strings.TrimSpace(w.State)
	if state == "" {
		state = "idle"
	}
	initLoad := w.HostLoad
	if initLoad < 0 {
		initLoad = 0
	}
	if completedDelta < 0 {
		completedDelta = 0
	}
	_, err := p.pool.Exec(ctx, `
		INSERT INTO transcription_workers (
			worker_id, backend, model_id, device, state, state_detail,
			current_chunk_id, host_load, drain_only, chunks_completed,
			last_speed_rt, started_at_utc, last_seen_at_utc
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
		ON CONFLICT (worker_id) DO UPDATE SET
			backend = CASE WHEN EXCLUDED.backend <> '' THEN EXCLUDED.backend ELSE transcription_workers.backend END,
			model_id = CASE WHEN EXCLUDED.model_id <> '' THEN EXCLUDED.model_id ELSE transcription_workers.model_id END,
			device = CASE WHEN EXCLUDED.device <> '' THEN EXCLUDED.device ELSE transcription_workers.device END,
			state = EXCLUDED.state,
			state_detail = EXCLUDED.state_detail,
			current_chunk_id = CASE WHEN EXCLUDED.state = 'working' THEN EXCLUDED.current_chunk_id ELSE '' END,
			host_load = CASE WHEN $14 >= 0 THEN $14 ELSE transcription_workers.host_load END,
			drain_only = CASE WHEN EXCLUDED.backend <> '' THEN EXCLUDED.drain_only ELSE transcription_workers.drain_only END,
			chunks_completed = transcription_workers.chunks_completed + $10,
			last_speed_rt = CASE WHEN EXCLUDED.last_speed_rt > 0 THEN EXCLUDED.last_speed_rt ELSE transcription_workers.last_speed_rt END,
			started_at_utc = CASE WHEN EXCLUDED.state = 'starting' THEN EXCLUDED.started_at_utc ELSE transcription_workers.started_at_utc END,
			last_seen_at_utc = EXCLUDED.last_seen_at_utc
	`,
		workerID,
		strings.TrimSpace(w.Backend),
		strings.TrimSpace(w.ModelID),
		strings.TrimSpace(w.Device),
		state,
		strings.TrimSpace(w.StateDetail),
		strings.TrimSpace(w.CurrentChunkID),
		initLoad,
		w.DrainOnly,
		completedDelta,
		w.LastSpeedRT,
		started,
		now,
		w.HostLoad,
	)
	return err
}

func (p *PostgresStore) ListWorkers(ctx context.Context) ([]WorkerNode, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT worker_id, backend, model_id, device, state, state_detail,
		       current_chunk_id, host_load, drain_only, chunks_completed,
		       last_speed_rt, started_at_utc, last_seen_at_utc
		FROM transcription_workers
		ORDER BY last_seen_at_utc DESC, worker_id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	now := time.Now().UTC()
	var out []WorkerNode
	for rows.Next() {
		var w WorkerNode
		if err := rows.Scan(
			&w.WorkerID, &w.Backend, &w.ModelID, &w.Device, &w.State, &w.StateDetail,
			&w.CurrentChunkID, &w.HostLoad, &w.DrainOnly, &w.ChunksCompleted,
			&w.LastSpeedRT, &w.StartedAtUTC, &w.LastSeenAtUTC,
		); err != nil {
			return nil, err
		}
		w.Online = w.State != "stopped" && now.Sub(w.LastSeenAtUTC) <= WorkerOnlineTTL
		out = append(out, w)
	}
	return out, rows.Err()
}
