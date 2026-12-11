CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Immutable unaccent wrapper required for generated columns and GIN indexes.
CREATE OR REPLACE FUNCTION immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
STRICT
AS $$
    SELECT public.unaccent('public.unaccent', $1);
$$;

CREATE TABLE IF NOT EXISTS app_stations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    stream_url TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    recording_mode TEXT NOT NULL DEFAULT 'scheduled_shows_only',
    bitrate_kbps INTEGER NOT NULL DEFAULT 0,
    channels INTEGER NOT NULL DEFAULT 0,
    headers_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    shows_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    transcribe BOOLEAN NOT NULL DEFAULT TRUE,
    transcribe_priority INTEGER NOT NULL DEFAULT 5,
    language TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS glossary_terms (
    term TEXT PRIMARY KEY,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audio_chunks (
    id TEXT PRIMARY KEY,
    station_id TEXT NOT NULL,
    show_id TEXT NOT NULL DEFAULT '',
    show_name TEXT NOT NULL DEFAULT '',
    object_key TEXT NOT NULL UNIQUE,
    storage_backend TEXT NOT NULL DEFAULT 'local',
    started_at_utc TIMESTAMPTZ NOT NULL,
    ended_at_utc TIMESTAMPTZ NOT NULL,
    duration_sec DOUBLE PRECISION NOT NULL,
    size_bytes BIGINT NOT NULL,
    sha256 TEXT NOT NULL,
    is_partial BOOLEAN NOT NULL DEFAULT FALSE,
    transcript_status TEXT NOT NULL DEFAULT 'pending',
    claimed_by TEXT NOT NULL DEFAULT '',
    lease_expires_at_utc TIMESTAMPTZ,
    transcript_attempts INTEGER NOT NULL DEFAULT 0,
    transcript_error TEXT NOT NULL DEFAULT '',
    deleted_at_utc TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_audio_chunks_station_started
    ON audio_chunks (station_id, started_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_audio_chunks_active_fifo
    ON audio_chunks (started_at_utc ASC)
    WHERE deleted_at_utc IS NULL;

CREATE INDEX IF NOT EXISTS idx_audio_chunks_queue
    ON audio_chunks (transcript_status, started_at_utc DESC)
    WHERE deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS transcript_segments (
    id BIGSERIAL PRIMARY KEY,
    chunk_id TEXT NOT NULL REFERENCES audio_chunks(id) ON DELETE CASCADE,
    station_id TEXT NOT NULL,
    show_id TEXT NOT NULL DEFAULT '',
    show_name TEXT NOT NULL DEFAULT '',
    started_at_utc TIMESTAMPTZ NOT NULL,
    ended_at_utc TIMESTAMPTZ NOT NULL,
    text TEXT NOT NULL,
    avg_logprob DOUBLE PRECISION NOT NULL DEFAULT 0,
    text_norm TEXT GENERATED ALWAYS AS (lower(immutable_unaccent(text))) STORED,
    tsv tsvector GENERATED ALWAYS AS (to_tsvector('french', immutable_unaccent(text))) STORED
);

CREATE INDEX IF NOT EXISTS idx_transcript_segments_chunk
    ON transcript_segments (chunk_id, started_at_utc ASC);

CREATE INDEX IF NOT EXISTS idx_transcript_segments_station_time
    ON transcript_segments (station_id, started_at_utc ASC);

CREATE INDEX IF NOT EXISTS idx_transcript_segments_tsv
    ON transcript_segments USING GIN (tsv);

CREATE INDEX IF NOT EXISTS idx_transcript_segments_trgm
    ON transcript_segments USING GIN (text_norm gin_trgm_ops);

CREATE TABLE IF NOT EXISTS station_state (
    station_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    current_show_name TEXT NOT NULL DEFAULT '',
    last_chunk_at_utc TIMESTAMPTZ,
    downtime_started_at_utc TIMESTAMPTZ,
    reconnect_count BIGINT NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS alert_state (
    alert_key TEXT PRIMARY KEY,
    active BOOLEAN NOT NULL DEFAULT FALSE,
    triggered_at_utc TIMESTAMPTZ,
    last_notified_at_utc TIMESTAMPTZ,
    resolved_at_utc TIMESTAMPTZ
);
