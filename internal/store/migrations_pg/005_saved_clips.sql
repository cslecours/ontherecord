CREATE TABLE IF NOT EXISTS saved_clips (
    id TEXT PRIMARY KEY,
    station_id TEXT NOT NULL,
    station_name TEXT NOT NULL DEFAULT '',
    show_id TEXT NOT NULL DEFAULT '',
    show_name TEXT NOT NULL DEFAULT '',
    started_at_utc TIMESTAMPTZ NOT NULL,
    ended_at_utc TIMESTAMPTZ NOT NULL,
    duration_sec DOUBLE PRECISION NOT NULL,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    transcript_excerpt TEXT NOT NULL DEFAULT '',
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_saved_clips_created
    ON saved_clips (created_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_saved_clips_station_range
    ON saved_clips (station_id, started_at_utc, ended_at_utc);

CREATE INDEX IF NOT EXISTS idx_saved_clips_tags_gin
    ON saved_clips USING GIN (tags_json);
