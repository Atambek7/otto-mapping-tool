"""Account-scoped AI model preference storage and runtime resolution."""

from __future__ import annotations

from dataclasses import dataclass, is_dataclass, replace
import json
from types import SimpleNamespace
from typing import Any, Mapping
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.engine import Connection

from integrations.openai_client import (
    OpenAISettings,
    configuration_status,
    get_ai_model_preset,
    match_ai_model_preset_id,
    serialized_ai_model_presets,
)


class AIModelSettingsError(RuntimeError):
    """Domain error for invalid account AI model configuration changes."""

    def __init__(self, code: str, message: str, *, status_code: int = 422) -> None:
        self.code = code
        self.status_code = status_code
        super().__init__(message)


@dataclass(frozen=True)
class AccountAIPreference:
    model: str
    reasoning_effort: str | None = None


def get_account_ai_preference(
    connection: Connection | None,
    *,
    account: str,
) -> AccountAIPreference | None:
    """Return saved model override for an account when configured in Postgres."""
    if connection is None:
        return None
    row = connection.execute(
        text(
            "SELECT model, reasoning_effort FROM account_ai_settings "
            "WHERE account=:account AND data_scope='PRODUCTION'"
        ),
        {"account": account},
    ).mappings().first()
    if row is None:
        return None
    return AccountAIPreference(
        model=str(row["model"]).strip(),
        reasoning_effort=str(row["reasoning_effort"]).strip() if row["reasoning_effort"] else None,
    )


def apply_ai_preference(base_settings: Any, preference: AccountAIPreference | None) -> Any:
    """Overlay DB model selection onto environment-derived OpenAI settings cleanly."""
    if preference is None:
        return base_settings
    if is_dataclass(base_settings) and not isinstance(base_settings, type):
        return replace(
            base_settings,
            model=preference.model,
            reasoning_effort=preference.reasoning_effort,
        )
    attrs = dict(vars(base_settings)) if hasattr(base_settings, "__dict__") else {}
    attrs["model"] = preference.model
    attrs["reasoning_effort"] = preference.reasoning_effort
    return SimpleNamespace(**attrs)


def resolve_openai_settings(
    connection: Connection | None,
    *,
    account: str,
    environment: Mapping[str, str],
) -> Any:
    """Load validated OpenAISettings and overlay any saved account preset."""
    base_settings = OpenAISettings.from_environment(environment)
    preference = get_account_ai_preference(connection, account=account)
    return apply_ai_preference(base_settings, preference)


def resolve_account_ai_status(
    connection: Connection | None,
    *,
    account: str,
    environment: Mapping[str, str],
    enabled: bool,
) -> dict[str, Any]:
    """Return safe AI configuration status including active preset and model options."""
    base_status = dict(configuration_status(environment, enabled=enabled))
    preference = get_account_ai_preference(connection, account=account)
    env_effort = environment.get("OTTORESTART_OPENAI_REASONING_EFFORT", "").strip().lower() or None
    if preference is not None:
        selected_model = preference.model
        selected_effort = preference.reasoning_effort
    else:
        selected_model = base_status.get("model") if isinstance(base_status.get("model"), str) else None
        selected_effort = env_effort if selected_model else None

    if base_status.get("configured"):
        base_status["model"] = selected_model
    elif preference is not None:
        base_status["model"] = selected_model

    return {
        **base_status,
        "reasoningEffort": selected_effort,
        "presetId": match_ai_model_preset_id(selected_model, selected_effort),
        "availableModels": serialized_ai_model_presets(),
    }


def set_account_ai_preference(
    connection: Connection,
    *,
    account: str,
    preset_id: str,
    actor: str,
) -> AccountAIPreference:
    """Validate and persist an operator-chosen AI model preset for one account."""
    if account not in {"JV", "XL"}:
        raise AIModelSettingsError("INVALID_ACCOUNT", "Account must be JV or XL.", status_code=422)
    clean_actor = str(actor or "").strip()
    if not clean_actor:
        raise AIModelSettingsError("INVALID_ACTOR", "An authenticated operator identifier is required.", status_code=422)
    preset = get_ai_model_preset(preset_id)
    if preset is None:
        raise AIModelSettingsError(
            "INVALID_AI_MODEL_PRESET",
            f"Unsupported AI model preset: {preset_id}",
            status_code=422,
        )

    connection.execute(
        text(
            "INSERT INTO account_ai_settings (account, data_scope, model, reasoning_effort, updated_by, updated_at) "
            "VALUES (:account, 'PRODUCTION', :model, :reasoning_effort, :updated_by, CURRENT_TIMESTAMP) "
            "ON CONFLICT (account, data_scope) DO UPDATE SET "
            "model=EXCLUDED.model, reasoning_effort=EXCLUDED.reasoning_effort, "
            "updated_by=EXCLUDED.updated_by, updated_at=CURRENT_TIMESTAMP"
        ),
        {
            "account": account,
            "model": preset.model,
            "reasoning_effort": preset.reasoning_effort,
            "updated_by": clean_actor[:128],
        },
    )
    connection.execute(
        text(
            "INSERT INTO restart_events (id, account, data_scope, event_type, entity_type, entity_id, summary, metadata_json) "
            "VALUES (:id, :account, 'PRODUCTION', 'AI_MODEL_UPDATED', 'AI_SETTINGS', :entity_id, :summary, CAST(:metadata AS jsonb))"
        ),
        {
            "id": str(uuid4()),
            "account": account,
            "entity_id": f"{account}:{preset.id}",
            "summary": f"Оператор выбрал AI-модель {preset.label} для аккаунта {account}",
            "metadata": json.dumps(
                {
                    "actor": clean_actor[:128],
                    "presetId": preset.id,
                    "model": preset.model,
                    "reasoningEffort": preset.reasoning_effort,
                },
                separators=(",", ":"),
            ),
        },
    )
    return AccountAIPreference(model=preset.model, reasoning_effort=preset.reasoning_effort)
