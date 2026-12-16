-- Chunk-level embedding job state machine (mirrors speaker_* columns from 007_speakers.sql).
ALTER TABLE audio_chunks
    ADD COLUMN IF NOT EXISTS embed_status TEXT NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS embed_claimed_by TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS embed_lease_expires_at_utc TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS embed_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS embed_error TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS embed_model TEXT NOT NULL DEFAULT '';

-- Backfill already-embedded chunks as done (guarded for DBs without pgvector).
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'transcript_windows'
          AND column_name = 'embedding'
    ) THEN
        UPDATE audio_chunks c
        SET embed_status = 'done',
            embed_model = COALESCE((
                SELECT tw.embedding_model
                FROM transcript_windows tw
                WHERE tw.chunk_id = c.id AND tw.embedding IS NOT NULL
                ORDER BY tw.id DESC
                LIMIT 1
            ), '')
        WHERE c.embed_status = 'none'
          AND EXISTS (
              SELECT 1 FROM transcript_windows tw
              WHERE tw.chunk_id = c.id AND tw.embedding IS NOT NULL
          );
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_audio_chunks_embed_queue
    ON audio_chunks (embed_status, started_at_utc DESC)
    WHERE deleted_at_utc IS NULL AND transcript_status = 'done';
