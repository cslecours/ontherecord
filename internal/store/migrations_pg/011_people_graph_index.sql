-- Accelerate People Graph speaker mention lookups and entity occurrence queries
-- keyed by entity_norm ordered by most recent mention.
CREATE INDEX IF NOT EXISTS idx_transcript_entities_norm_started
    ON transcript_entities (entity_norm, started_at_utc DESC, id DESC);
