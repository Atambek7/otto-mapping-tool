-- Track shared operator bulk-action checkmarks on open production candidate episodes.

ALTER TABLE candidate_episodes
    ADD COLUMN IF NOT EXISTS operator_actions_json JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Backfill verifiable historical actions from existing production state.
UPDATE candidate_episodes ce
SET operator_actions_json = COALESCE(ce.operator_actions_json, '{}'::jsonb)
    || CASE
         WHEN EXISTS (
           SELECT 1
           FROM restart_operations op
           WHERE op.account = ce.account
             AND op.data_scope = 'PRODUCTION'
             AND op.candidate_episode_id = ce.id
             AND (NULLIF(op.new_ean, '') IS NOT NULL OR NULLIF(op.target_sku, '') IS NOT NULL)
         )
         THEN jsonb_build_object(
           'assign-ean',
           jsonb_build_object('at', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'by', 'system-backfill')
         )
         ELSE '{}'::jsonb
       END
    || CASE
         WHEN EXISTS (
           SELECT 1
           FROM restart_operations op
           JOIN restart_items i
             ON i.operation_id = op.id
            AND i.account = op.account
            AND i.data_scope = 'PRODUCTION'
           WHERE op.account = ce.account
             AND op.data_scope = 'PRODUCTION'
             AND op.candidate_episode_id = ce.id
             AND i.status <> 'CANCELLED'
         )
         THEN jsonb_build_object(
           'drip',
           jsonb_build_object('at', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'by', 'system-backfill')
         )
         ELSE '{}'::jsonb
       END
    || CASE
         WHEN EXISTS (
           SELECT 1
           FROM source_products sp
           WHERE sp.id = ce.source_product_id
             AND sp.account = ce.account
             AND sp.data_scope = ce.data_scope
             AND jsonb_typeof(sp.attributes_json->'syncSnapshot') = 'object'
         )
         THEN jsonb_build_object(
           'sync',
           jsonb_build_object('at', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'by', 'system-backfill')
         )
         ELSE '{}'::jsonb
       END
    || CASE
         WHEN EXISTS (
           SELECT 1
           FROM source_products sp
           WHERE sp.id = ce.source_product_id
             AND sp.account = ce.account
             AND sp.data_scope = ce.data_scope
             AND jsonb_typeof(sp.attributes_json->'portalMediaGallery') = 'array'
             AND jsonb_array_length(sp.attributes_json->'portalMediaGallery') > 0
         )
         THEN jsonb_build_object(
           'portal-media',
           jsonb_build_object('at', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'by', 'system-backfill')
         )
         ELSE '{}'::jsonb
       END
WHERE ce.data_scope = 'PRODUCTION'
  AND ce.episode_state = 'OPEN';
