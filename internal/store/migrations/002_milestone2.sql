-- Milestone 2 additions for SQLite (mirrors PostgreSQL schema for local dev & unit tests).

ALTER TABLE audio_chunks ADD COLUMN claimed_by TEXT NOT NULL DEFAULT '';
ALTER TABLE audio_chunks ADD COLUMN lease_expires_at_utc TEXT;
ALTER TABLE audio_chunks ADD COLUMN transcript_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE audio_chunks ADD COLUMN transcript_error TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS app_stations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    stream_url TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    recording_mode TEXT NOT NULL DEFAULT 'scheduled_shows_only',
    bitrate_kbps INTEGER NOT NULL DEFAULT 0,
    channels INTEGER NOT NULL DEFAULT 0,
    headers_json TEXT NOT NULL DEFAULT '{}',
    shows_json TEXT NOT NULL DEFAULT '[]',
    transcribe INTEGER NOT NULL DEFAULT 1,
    transcribe_priority INTEGER NOT NULL DEFAULT 5,
    language TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS glossary_terms (
    term TEXT PRIMARY KEY,
    created_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transcript_segments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chunk_id TEXT NOT NULL REFERENCES audio_chunks(id) ON DELETE CASCADE,
    station_id TEXT NOT NULL,
    show_id TEXT NOT NULL DEFAULT '',
    show_name TEXT NOT NULL DEFAULT '',
    started_at_utc TEXT NOT NULL,
    ended_at_utc TEXT NOT NULL,
    text TEXT NOT NULL,
    avg_logprob REAL NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_transcript_segments_chunk
    ON transcript_segments (chunk_id, started_at_utc ASC);

CREATE INDEX IF NOT EXISTS idx_transcript_segments_station_time
    ON transcript_segments (station_id, started_at_utc ASC);
