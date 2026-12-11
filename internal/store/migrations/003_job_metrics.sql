ALTER TABLE audio_chunks ADD COLUMN claimed_at_utc TEXT;
ALTER TABLE audio_chunks ADD COLUMN transcribed_at_utc TEXT;
ALTER TABLE audio_chunks ADD COLUMN transcribe_duration_sec REAL NOT NULL DEFAULT 0;
ALTER TABLE audio_chunks ADD COLUMN transcript_progress_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE audio_chunks ADD COLUMN transcript_stage TEXT NOT NULL DEFAULT '';
ALTER TABLE audio_chunks ADD COLUMN transcript_segments_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_chunks_transcribed_at
    ON audio_chunks (transcribed_at_utc DESC);
