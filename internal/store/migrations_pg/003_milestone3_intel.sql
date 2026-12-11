CREATE TABLE IF NOT EXISTS search_aliases (
    canonical TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL DEFAULT '',
    aliases_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS watchlist_rules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    terms_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    station_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    cooldown_minutes INTEGER NOT NULL DEFAULT 30,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS watchlist_hits (
    id BIGSERIAL PRIMARY KEY,
    rule_id TEXT NOT NULL REFERENCES watchlist_rules(id) ON DELETE CASCADE,
    rule_name TEXT NOT NULL,
    matched_term TEXT NOT NULL,
    chunk_id TEXT NOT NULL REFERENCES audio_chunks(id) ON DELETE CASCADE,
    segment_id BIGINT NOT NULL DEFAULT 0,
    station_id TEXT NOT NULL,
    show_id TEXT NOT NULL DEFAULT '',
    show_name TEXT NOT NULL DEFAULT '',
    started_at_utc TIMESTAMPTZ NOT NULL,
    ended_at_utc TIMESTAMPTZ NOT NULL,
    snippet TEXT NOT NULL,
    notified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_watchlist_hits_started
    ON watchlist_hits (started_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_watchlist_hits_rule_started
    ON watchlist_hits (rule_id, started_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_watchlist_hits_chunk
    ON watchlist_hits (chunk_id);

CREATE TABLE IF NOT EXISTS transcript_entities (
    id BIGSERIAL PRIMARY KEY,
    chunk_id TEXT NOT NULL REFERENCES audio_chunks(id) ON DELETE CASCADE,
    segment_id BIGINT NOT NULL DEFAULT 0,
    station_id TEXT NOT NULL,
    show_id TEXT NOT NULL DEFAULT '',
    show_name TEXT NOT NULL DEFAULT '',
    started_at_utc TIMESTAMPTZ NOT NULL,
    ended_at_utc TIMESTAMPTZ NOT NULL,
    entity_text TEXT NOT NULL,
    entity_norm TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'heuristic',
    snippet TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_transcript_entities_time_norm
    ON transcript_entities (started_at_utc DESC, entity_norm);

CREATE INDEX IF NOT EXISTS idx_transcript_entities_station_time
    ON transcript_entities (station_id, started_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_transcript_entities_chunk
    ON transcript_entities (chunk_id);
