-- Accelerate cross-station Story Radar window scans ordered chronologically
-- across all stations for the active embedding model.
CREATE INDEX IF NOT EXISTS idx_transcript_windows_model_started
    ON transcript_windows (embedding_model, started_at_utc ASC, id ASC);
