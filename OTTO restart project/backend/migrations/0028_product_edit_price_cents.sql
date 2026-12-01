-- Allow operator-saved manual target prices on restart_product_edits.
-- NULL preserves the standard OTTO/Aftercool source-price calculation.

ALTER TABLE restart_product_edits
    ADD COLUMN IF NOT EXISTS price_cents INTEGER;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'ck_restart_product_edits_price_positive'
    ) THEN
        ALTER TABLE restart_product_edits
            ADD CONSTRAINT ck_restart_product_edits_price_positive
            CHECK (price_cents IS NULL OR price_cents > 0);
    END IF;
END $$;
