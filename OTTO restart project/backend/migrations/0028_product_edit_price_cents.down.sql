DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM restart_product_edits WHERE price_cents IS NOT NULL) THEN
        RAISE EXCEPTION 'Refusing to drop saved operator manual prices';
    END IF;
END $$;

ALTER TABLE restart_product_edits
    DROP CONSTRAINT IF EXISTS ck_restart_product_edits_price_positive;

ALTER TABLE restart_product_edits
    DROP COLUMN IF EXISTS price_cents;
