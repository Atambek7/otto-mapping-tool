-- Roll back operator seen tracking on candidate_episodes.

DROP INDEX IF EXISTS idx_candidate_episodes_new_unseen;

ALTER TABLE candidate_episodes
    DROP COLUMN IF EXISTS seen_by,
    DROP COLUMN IF EXISTS seen_at;
