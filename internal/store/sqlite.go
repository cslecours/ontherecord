package store

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// ErrNotFound is returned when a requested record does not exist.
var ErrNotFound = errors.New("not found")

// SQLiteStore implements Store using pure-Go modernc.org/sqlite in WAL mode.
type SQLiteStore struct {
	db *sql.DB
}

// OpenSQLite opens (or creates) a SQLite database at path, configures WAL mode,
// and applies embedded schema migrations.
func OpenSQLite(path string) (*SQLiteStore, error) {
	if path != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return nil, fmt.Errorf("create db dir: %w", err)
		}
	}

	dsn := path
	if path != ":memory:" {
		dsn = fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)&_pragma=synchronous(NORMAL)", path)
	}

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite %q: %w", path, err)
	}
	// SQLite allows one writer at a time; capping connections prevents SQLITE_BUSY contention.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	s := &SQLiteStore{db: db}
	if err := s.migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *SQLiteStore) migrate(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at_utc TEXT NOT NULL
		)
	`); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	migrations := []struct {
		version int
		file    string
	}{
		{1, "migrations/001_init.sql"},
		{2, "migrations/002_milestone2.sql"},
		{3, "migrations/003_job_metrics.sql"},
	}

	for _, m := range migrations {
		var applied int
		err := s.db.QueryRowContext(ctx, `SELECT COUNT(1) FROM schema_migrations WHERE version = ?`, m.version).Scan(&applied)
		if err != nil {
			return fmt.Errorf("check migration %d: %w", m.version, err)
		}
		if applied > 0 {
			continue
		}

		sqlBytes, err := migrationsFS.ReadFile(m.file)
		if err != nil {
			return fmt.Errorf("read migration %d: %w", m.version, err)
		}

		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, string(sqlBytes)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("apply migration %d: %w", m.version, err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations (version, applied_at_utc) VALUES (?, ?)`,
			m.version, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("record migration %d: %w", m.version, err)
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

func (s *SQLiteStore) Ping(ctx context.Context) error {
	return s.db.PingContext(ctx)
}

func (s *SQLiteStore) Close() error {
	return s.db.Close()
}

func (s *SQLiteStore) InsertChunk(ctx context.Context, c AudioChunk) error {
	if c.TranscriptStatus == "" {
		c.TranscriptStatus = "pending"
	}
	if c.StorageBackend == "" {
		c.StorageBackend = "local"
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO audio_chunks (
			id, station_id, show_id, show_name, object_key, storage_backend,
			started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
			is_partial, transcript_status, deleted_at_utc
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		c.ID, c.StationID, c.ShowID, c.ShowName, c.ObjectKey, c.StorageBackend,
		formatTime(c.StartedAtUTC), formatTime(c.EndedAtUTC),
		c.DurationSec, c.SizeBytes, c.SHA256,
		boolToInt(c.IsPartial), c.TranscriptStatus, formatNullableTime(c.DeletedAtUTC),
	)
	return err
}

func (s *SQLiteStore) GetChunk(ctx context.Context, id string) (AudioChunk, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
		WHERE id = ?
	`, id)
	c, err := scanChunk(row)
	if errors.Is(err, sql.ErrNoRows) {
		return AudioChunk{}, ErrNotFound
	}
	return c, err
}

func (s *SQLiteStore) ListChunks(ctx context.Context, f ChunkFilter) ([]AudioChunk, error) {
	var where []string
	var args []any

	if !f.IncludeDeleted {
		where = append(where, "deleted_at_utc IS NULL")
	}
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
	query += " ORDER BY started_at_utc DESC LIMIT ? OFFSET ?"
	args = append(args, limit, offset)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []AudioChunk
	for rows.Next() {
		c, err := scanChunk(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) ListChunksOverlapping(ctx context.Context, stationID string, startUTC, endUTC time.Time) ([]AudioChunk, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
		  AND station_id = ?
		  AND started_at_utc < ?
		  AND ended_at_utc > ?
		ORDER BY started_at_utc ASC
	`, stationID, formatTime(endUTC), formatTime(startUTC))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []AudioChunk
	for rows.Next() {
		c, err := scanChunk(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) ListAvailableDates(ctx context.Context, stationID string, loc *time.Location) ([]string, error) {
	if loc == nil {
		loc = time.UTC
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT started_at_utc
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL AND station_id = ?
		ORDER BY started_at_utc DESC
	`, stationID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	seen := make(map[string]struct{})
	var dates []string
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		d := parseTime(raw).In(loc).Format("2006-01-02")
		if _, ok := seen[d]; !ok {
			seen[d] = struct{}{}
			dates = append(dates, d)
		}
	}
	return dates, rows.Err()
}

func (s *SQLiteStore) OldestActiveChunks(ctx context.Context, limit int) ([]AudioChunk, error) {
	if limit <= 0 {
		limit = 100
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
		ORDER BY started_at_utc ASC
		LIMIT ?
	`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []AudioChunk
	for rows.Next() {
		c, err := scanChunk(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) MarkChunkDeleted(ctx context.Context, id string, deletedAt time.Time) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE audio_chunks SET deleted_at_utc = ? WHERE id = ?
	`, formatTime(deletedAt), id)
	return err
}

func (s *SQLiteStore) StorageStats(ctx context.Context) (StorageStats, error) {
	var stats StorageStats
	var oldestStr, newestStr sql.NullString

	err := s.db.QueryRowContext(ctx, `
		SELECT
			COALESCE(SUM(CASE WHEN deleted_at_utc IS NULL THEN size_bytes ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN deleted_at_utc IS NULL THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN deleted_at_utc IS NOT NULL THEN 1 ELSE 0 END), 0),
			MIN(CASE WHEN deleted_at_utc IS NULL THEN started_at_utc END),
			MAX(CASE WHEN deleted_at_utc IS NULL THEN started_at_utc END)
		FROM audio_chunks
	`).Scan(&stats.TotalBytes, &stats.ActiveChunks, &stats.DeletedChunks, &oldestStr, &newestStr)
	if err != nil {
		return stats, err
	}
	stats.OldestChunkUTC = parseNullableTime(oldestStr)
	stats.NewestChunkUTC = parseNullableTime(newestStr)

	cutoff24h := formatTime(time.Now().UTC().Add(-24 * time.Hour))
	if err := s.db.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(size_bytes), 0)
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL AND started_at_utc >= ?
	`, cutoff24h).Scan(&stats.BytesLast24h); err != nil {
		return stats, err
	}

	rows, err := s.db.QueryContext(ctx, `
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

func (s *SQLiteStore) UpsertStationState(ctx context.Context, st StationState) error {
	if st.UpdatedAtUTC.IsZero() {
		st.UpdatedAtUTC = time.Now().UTC()
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO station_state (
			station_id, status, current_show_name, last_chunk_at_utc,
			downtime_started_at_utc, reconnect_count, last_error, updated_at_utc
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(station_id) DO UPDATE SET
			status = excluded.status,
			current_show_name = excluded.current_show_name,
			last_chunk_at_utc = COALESCE(excluded.last_chunk_at_utc, station_state.last_chunk_at_utc),
			downtime_started_at_utc = excluded.downtime_started_at_utc,
			reconnect_count = excluded.reconnect_count,
			last_error = excluded.last_error,
			updated_at_utc = excluded.updated_at_utc
	`,
		st.StationID, st.Status, st.CurrentShowName,
		formatNullableTime(st.LastChunkAtUTC),
		formatNullableTime(st.DowntimeStartedAt),
		st.ReconnectCount, st.LastError, formatTime(st.UpdatedAtUTC),
	)
	return err
}

func (s *SQLiteStore) ListStationStates(ctx context.Context) ([]StationState, error) {
	rows, err := s.db.QueryContext(ctx, `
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
		var lastChunk, downSince sql.NullString
		var updated string
		if err := rows.Scan(
			&st.StationID, &st.Status, &st.CurrentShowName,
			&lastChunk, &downSince, &st.ReconnectCount, &st.LastError, &updated,
		); err != nil {
			return nil, err
		}
		st.LastChunkAtUTC = parseNullableTime(lastChunk)
		st.DowntimeStartedAt = parseNullableTime(downSince)
		st.UpdatedAtUTC = parseTime(updated)
		out = append(out, st)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) GetAlertState(ctx context.Context, alertKey string) (AlertState, bool, error) {
	var st AlertState
	var active int
	var trig, notif, res sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT alert_key, active, triggered_at_utc, last_notified_at_utc, resolved_at_utc
		FROM alert_state
		WHERE alert_key = ?
	`, alertKey).Scan(&st.AlertKey, &active, &trig, &notif, &res)
	if errors.Is(err, sql.ErrNoRows) {
		return AlertState{}, false, nil
	}
	if err != nil {
		return AlertState{}, false, err
	}
	st.Active = active != 0
	st.TriggeredAtUTC = parseNullableTime(trig)
	st.LastNotifiedUTC = parseNullableTime(notif)
	st.ResolvedAtUTC = parseNullableTime(res)
	return st, true, nil
}

func (s *SQLiteStore) UpsertAlertState(ctx context.Context, st AlertState) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO alert_state (
			alert_key, active, triggered_at_utc, last_notified_at_utc, resolved_at_utc
		) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(alert_key) DO UPDATE SET
			active = excluded.active,
			triggered_at_utc = excluded.triggered_at_utc,
			last_notified_at_utc = excluded.last_notified_at_utc,
			resolved_at_utc = excluded.resolved_at_utc
	`,
		st.AlertKey, boolToInt(st.Active),
		formatNullableTime(st.TriggeredAtUTC),
		formatNullableTime(st.LastNotifiedUTC),
		formatNullableTime(st.ResolvedAtUTC),
	)
	return err
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanChunk(r rowScanner) (AudioChunk, error) {
	var c AudioChunk
	var started, ended string
	var deleted sql.NullString
	var partial int
	err := r.Scan(
		&c.ID, &c.StationID, &c.ShowID, &c.ShowName, &c.ObjectKey, &c.StorageBackend,
		&started, &ended, &c.DurationSec, &c.SizeBytes, &c.SHA256,
		&partial, &c.TranscriptStatus, &deleted,
	)
	if err != nil {
		return AudioChunk{}, err
	}
	c.StartedAtUTC = parseTime(started)
	c.EndedAtUTC = parseTime(ended)
	c.IsPartial = partial != 0
	c.DeletedAtUTC = parseNullableTime(deleted)
	return c, nil
}

func formatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339Nano)
}

func formatNullableTime(t *time.Time) sql.NullString {
	if t == nil || t.IsZero() {
		return sql.NullString{}
	}
	return sql.NullString{String: formatTime(*t), Valid: true}
}

func parseTime(s string) time.Time {
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		t, _ = time.Parse(time.RFC3339, s)
	}
	return t.UTC()
}

func parseNullableTime(ns sql.NullString) *time.Time {
	if !ns.Valid || ns.String == "" {
		return nil
	}
	t := parseTime(ns.String)
	return &t
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
