-- Allow hiding/restoring factories in the OttoRestart Factories workspace without losing history.

ALTER TABLE restart_factories
    ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;
