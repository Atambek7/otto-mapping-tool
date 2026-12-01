DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM historical_ean_mappings) THEN
        RAISE EXCEPTION 'Refusing to drop historical_ean_mappings while historical records exist';
    END IF;
END $$;

DROP INDEX IF EXISTS ix_historical_ean_mappings_linked_link;
DROP INDEX IF EXISTS ix_historical_ean_mappings_scope_old_ean;
DROP INDEX IF EXISTS uq_historical_ean_mappings_scope_new_ean;
DROP TABLE IF EXISTS historical_ean_mappings;
