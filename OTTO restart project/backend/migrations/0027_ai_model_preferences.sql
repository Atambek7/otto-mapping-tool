-- Store operator-selected AI model and reasoning effort overrides per account.
CREATE TABLE IF NOT EXISTS account_ai_settings (
    account TEXT NOT NULL CHECK (account IN ('JV', 'XL')),
    data_scope TEXT NOT NULL DEFAULT 'PRODUCTION' CHECK (data_scope = 'PRODUCTION'),
    model TEXT NOT NULL CHECK (length(trim(model)) BETWEEN 1 AND 100),
    reasoning_effort TEXT NULL CHECK (
        reasoning_effort IS NULL OR reasoning_effort IN ('none', 'low', 'medium', 'high', 'xhigh', 'max')
    ),
    updated_by TEXT NOT NULL CHECK (length(trim(updated_by)) BETWEEN 1 AND 128),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (account, data_scope)
);
