-- Sliding-window transcript passages for pgvector semantic search & related coverage.
CREATE TABLE IF NOT EXISTS transcript_windows (
    id BIGSERIAL PRIMARY KEY,
    chunk_id TEXT NOT NULL REFERENCES audio_chunks(id) ON DELETE CASCADE,
    station_id TEXT NOT NULL,
    show_id TEXT NOT NULL DEFAULT '',
    show_name TEXT NOT NULL DEFAULT '',
    started_at_utc TIMESTAMPTZ NOT NULL,
    ended_at_utc TIMESTAMPTZ NOT NULL,
    first_segment_id BIGINT NOT NULL DEFAULT 0,
    last_segment_id BIGINT NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    embedding_model TEXT NOT NULL DEFAULT '',
    embedding_dim INTEGER NOT NULL DEFAULT 0,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transcript_windows_chunk_model
    ON transcript_windows (chunk_id, embedding_model);

CREATE INDEX IF NOT EXISTS idx_transcript_windows_station_time
    ON transcript_windows (station_id, started_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_transcript_windows_model_dim
    ON transcript_windows (embedding_model, embedding_dim);

-- Enable pgvector and add the vector column automatically when the extension is available
-- (e.g. pgvector/pgvector:pg18). Plain postgres:18 installs remain functional without crashing.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
        CREATE EXTENSION IF NOT EXISTS vector;
        ALTER TABLE transcript_windows ADD COLUMN IF NOT EXISTS embedding vector;
    END IF;
END
$$;
