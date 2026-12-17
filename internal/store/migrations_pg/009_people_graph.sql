-- Unified People Graph: optional explicit link from a voice-indexed speaker
-- to a canonical mention entity_norm (auto-falls back to normalized display_name).
ALTER TABLE speakers
    ADD COLUMN IF NOT EXISTS linked_entity_norm TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_speakers_linked_entity_norm
    ON speakers (linked_entity_norm)
    WHERE linked_entity_norm <> '';
