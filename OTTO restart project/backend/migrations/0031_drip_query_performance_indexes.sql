CREATE INDEX IF NOT EXISTS ix_otto_observations_scope_sku_latest
    ON otto_status_observations (
        account,
        data_scope,
        requested_sku,
        COALESCE(last_modified, observed_at) DESC,
        observed_at DESC,
        id DESC
    );

CREATE INDEX IF NOT EXISTS ix_restart_items_operation_latest
    ON restart_items (account, data_scope, operation_id, id DESC);

CREATE INDEX IF NOT EXISTS ix_restart_plan_items_req_op
    ON restart_plan_request_items (request_id, account, data_scope, operation_id);

CREATE INDEX IF NOT EXISTS ix_restart_events_entity_lookup
    ON restart_events (account, data_scope, entity_type, entity_id, event_type, created_at DESC);
