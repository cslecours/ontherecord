CREATE TABLE IF NOT EXISTS transcription_workers (
    worker_id TEXT PRIMARY KEY,
    backend TEXT NOT NULL DEFAULT '',
    model_id TEXT NOT NULL DEFAULT '',
    device TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'idle',
    state_detail TEXT NOT NULL DEFAULT '',
    current_chunk_id TEXT NOT NULL DEFAULT '',
    host_load DOUBLE PRECISION NOT NULL DEFAULT 0,
    drain_only BOOLEAN NOT NULL DEFAULT FALSE,
    chunks_completed BIGINT NOT NULL DEFAULT 0,
    last_speed_rt DOUBLE PRECISION NOT NULL DEFAULT 0,
    started_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transcription_workers_last_seen
    ON transcription_workers (last_seen_at_utc DESC);
