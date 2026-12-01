-- Allow Drip Feed schedules up to 90 days (previously capped at 30 days).

ALTER TABLE restart_batches
    DROP CONSTRAINT IF EXISTS ck_restart_batches_production_schedule,
    ADD CONSTRAINT ck_restart_batches_production_schedule CHECK (
        data_scope <> 'PRODUCTION' OR (
            status IN ('DRAFT', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED')
            AND local_start_date IS NOT NULL
            AND daily_time IS NOT NULL
            AND timezone_name IS NOT NULL
            AND length(btrim(timezone_name)) BETWEEN 1 AND 100
            AND scheduled_start_at IS NOT NULL
            AND total_days BETWEEN 1 AND 90
            AND created_by IS NOT NULL
            AND length(btrim(created_by)) BETWEEN 1 AND 200
        )
    ) NOT VALID;

ALTER TABLE restart_plan_requests
    DROP CONSTRAINT IF EXISTS restart_plan_requests_total_days_check,
    ADD CONSTRAINT restart_plan_requests_total_days_check CHECK (total_days BETWEEN 1 AND 90);
