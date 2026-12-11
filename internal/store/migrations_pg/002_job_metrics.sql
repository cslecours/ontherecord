ALTER TABLE audio_chunks ADD COLUMN IF NOT EXISTS claimed_at_utc TIMESTAMPTZ;
ALTER TABLE audio_chunks ADD COLUMN IF NOT EXISTS transcribed_at_utc TIMESTAMPTZ;
ALTER TABLE audio_chunks ADD COLUMN IF NOT EXISTS transcribe_duration_sec DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE audio_chunks ADD COLUMN IF NOT EXISTS transcript_progress_pct DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE audio_chunks ADD COLUMN IF NOT EXISTS transcript_stage TEXT NOT NULL DEFAULT '';
ALTER TABLE audio_chunks ADD COLUMN IF NOT EXISTS transcript_segments_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_chunks_transcribed_at
    ON audio_chunks (transcribed_at_utc DESC)
    WHERE transcribed_at_utc IS NOT NULL;

UPDATE audio_chunks c
SET transcript_segments_count = sub.cnt
FROM (
    SELECT chunk_id, COUNT(*)::INTEGER AS cnt
    FROM transcript_segments
    GROUP BY chunk_id
) sub
WHERE c.id = sub.chunk_id AND c.transcript_segments_count = 0;
