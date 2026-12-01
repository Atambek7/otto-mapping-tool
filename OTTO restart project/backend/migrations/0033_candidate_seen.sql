-- Track when an operator has seen or acted on a newly detected candidate episode.

ALTER TABLE candidate_episodes
    ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS seen_by TEXT;

CREATE INDEX IF NOT EXISTS idx_candidate_episodes_new_unseen
    ON candidate_episodes (account, first_detected_at DESC)
    WHERE data_scope = 'PRODUCTION'
      AND episode_state = 'OPEN'
      AND origin = 'NEW'
      AND seen_at IS NULL;
