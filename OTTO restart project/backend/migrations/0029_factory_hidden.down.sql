DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM restart_factories WHERE is_hidden = TRUE) THEN
        RAISE EXCEPTION 'Refusing to drop restart_factories.is_hidden while hidden factories exist';
    END IF;
END $$;

ALTER TABLE restart_factories
    DROP COLUMN IF EXISTS is_hidden;
