CREATE TABLE IF NOT EXISTS audio_chunks (
    id TEXT PRIMARY KEY,
    station_id TEXT NOT NULL,
    show_id TEXT NOT NULL DEFAULT '',
    show_name TEXT NOT NULL DEFAULT '',
    object_key TEXT NOT NULL UNIQUE,
    storage_backend TEXT NOT NULL DEFAULT 'local',
    started_at_utc TEXT NOT NULL,
    ended_at_utc TEXT NOT NULL,
    duration_sec REAL NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    is_partial INTEGER NOT NULL DEFAULT 0,
    transcript_status TEXT NOT NULL DEFAULT 'pending',
    deleted_at_utc TEXT
);

CREATE INDEX IF NOT EXISTS idx_audio_chunks_station_started
    ON audio_chunks (station_id, started_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_audio_chunks_active_fifo
    ON audio_chunks (deleted_at_utc, started_at_utc ASC);

CREATE INDEX IF NOT EXISTS idx_audio_chunks_show
    ON audio_chunks (show_id, started_at_utc DESC);

CREATE TABLE IF NOT EXISTS station_state (
    station_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    current_show_name TEXT NOT NULL DEFAULT '',
    last_chunk_at_utc TEXT,
    downtime_started_at_utc TEXT,
    reconnect_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_state (
    alert_key TEXT PRIMARY KEY,
    active INTEGER NOT NULL DEFAULT 0,
    triggered_at_utc TEXT,
    last_notified_at_utc TEXT,
    resolved_at_utc TEXT
);
