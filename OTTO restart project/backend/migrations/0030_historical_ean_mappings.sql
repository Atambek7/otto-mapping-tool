-- Account-scoped historical old->new EAN relaunch registry (e.g. Timur Nov 2025).
-- Rows stay hidden from ean_links until a matching new_ean appears as a 3M/12M product.

CREATE TABLE IF NOT EXISTS historical_ean_mappings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account TEXT NOT NULL CHECK (account IN ('JV', 'XL')),
    data_scope TEXT NOT NULL DEFAULT 'PRODUCTION' CHECK (data_scope IN ('LEGACY_UNVERIFIED', 'PRODUCTION')),
    old_ean TEXT NOT NULL,
    new_ean TEXT NOT NULL,
    source_label TEXT NOT NULL DEFAULT 'TIMUR_NOV_2025_RELAUNCH',
    source_file TEXT,
    is_ambiguous_old_ean BOOLEAN NOT NULL DEFAULT FALSE,
    linked_ean_link_id UUID REFERENCES ean_links(id) ON DELETE SET NULL,
    linked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_historical_ean_mappings_scope_new_ean
    ON historical_ean_mappings (account, data_scope, new_ean);

CREATE INDEX IF NOT EXISTS ix_historical_ean_mappings_scope_old_ean
    ON historical_ean_mappings (account, data_scope, old_ean);

CREATE INDEX IF NOT EXISTS ix_historical_ean_mappings_linked_link
    ON historical_ean_mappings (linked_ean_link_id)
    WHERE linked_ean_link_id IS NOT NULL;
