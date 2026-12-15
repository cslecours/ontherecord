-- Voice-indexed speakers and multi-exemplar pgvector voiceprints.
CREATE TABLE IF NOT EXISTS speakers (
    id TEXT PRIMARY KEY,
    seq_num BIGSERIAL UNIQUE NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    verified BOOLEAN NOT NULL DEFAULT FALSE,
    embedding_model TEXT NOT NULL DEFAULT '',
    embedding_dim INTEGER NOT NULL DEFAULT 0,
    sample_count INTEGER NOT NULL DEFAULT 0,
    total_speech_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
    first_seen_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_speakers_last_seen
    ON speakers (last_seen_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_speakers_name_trgm
    ON speakers USING GIN (lower(immutable_unaccent(display_name)) gin_trgm_ops)
    WHERE display_name <> '';

CREATE TABLE IF NOT EXISTS speaker_embeddings (
    id BIGSERIAL PRIMARY KEY,
    speaker_id TEXT NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
    chunk_id TEXT NOT NULL REFERENCES audio_chunks(id) ON DELETE CASCADE,
    station_id TEXT NOT NULL,
    show_id TEXT NOT NULL DEFAULT '',
    speech_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
    embedding_model TEXT NOT NULL DEFAULT '',
    embedding_dim INTEGER NOT NULL DEFAULT 0,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_speaker_embeddings_speaker
    ON speaker_embeddings (speaker_id);

CREATE INDEX IF NOT EXISTS idx_speaker_embeddings_chunk
    ON speaker_embeddings (chunk_id);

CREATE INDEX IF NOT EXISTS idx_speaker_embeddings_model_dim
    ON speaker_embeddings (embedding_model, embedding_dim);

ALTER TABLE transcript_segments
    ADD COLUMN IF NOT EXISTS speaker_id TEXT REFERENCES speakers(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS speaker_confidence DOUBLE PRECISION NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_transcript_segments_speaker
    ON transcript_segments (speaker_id, started_at_utc DESC)
    WHERE speaker_id IS NOT NULL;

ALTER TABLE audio_chunks
    ADD COLUMN IF NOT EXISTS speaker_status TEXT NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS speaker_claimed_by TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS speaker_lease_expires_at_utc TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS speaker_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS speaker_error TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_audio_chunks_speaker_queue
    ON audio_chunks (speaker_status, started_at_utc DESC)
    WHERE deleted_at_utc IS NULL AND transcript_status = 'done';

-- Conditionally add pgvector columns when the extension is available
-- (matches the graceful degradation pattern in 006_pgvector_embeddings.sql).
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
        CREATE EXTENSION IF NOT EXISTS vector;
        ALTER TABLE speakers ADD COLUMN IF NOT EXISTS centroid vector;
        ALTER TABLE speaker_embeddings ADD COLUMN IF NOT EXISTS embedding vector;
    END IF;
END
$$;
