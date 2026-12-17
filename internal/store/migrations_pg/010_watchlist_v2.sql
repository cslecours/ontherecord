-- Phase 3: Semantic & Speaker-Aware Watchlists.
ALTER TABLE watchlist_rules
    ADD COLUMN IF NOT EXISTS speaker_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS semantic_query TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS semantic_threshold DOUBLE PRECISION NOT NULL DEFAULT 0.62,
    ADD COLUMN IF NOT EXISTS semantic_model TEXT NOT NULL DEFAULT '';

ALTER TABLE watchlist_hits
    ADD COLUMN IF NOT EXISTS match_kind TEXT NOT NULL DEFAULT 'term',
    ADD COLUMN IF NOT EXISTS match_score DOUBLE PRECISION NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS speaker_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_watchlist_hits_chunk_kind
    ON watchlist_hits (chunk_id, match_kind);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
        CREATE EXTENSION IF NOT EXISTS vector;
        ALTER TABLE watchlist_rules ADD COLUMN IF NOT EXISTS semantic_embedding vector;
    END IF;
END
$$;
