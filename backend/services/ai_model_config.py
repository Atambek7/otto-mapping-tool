"""Account/user AI model preset configuration and OpenAI parameter builder for OttoFlow."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional
from sqlalchemy.orm import Session

import models


@dataclass(frozen=True)
class AIModelPreset:
    id: str
    label: str
    model: str
    reasoning_effort: Optional[str]
    description: str

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "model": self.model,
            "reasoning_effort": self.reasoning_effort,
            "description": self.description,
        }


DEFAULT_AI_MODEL_PRESET_ID = "gpt-4o-mini"

AI_MODEL_PRESETS: tuple[AIModelPreset, ...] = (
    AIModelPreset(
        id="gpt-4o-mini",
        label="GPT-4o mini",
        model="gpt-4o-mini",
        reasoning_effort=None,
        description="Быстрая базовая модель без скрытых reasoning-токенов.",
    ),
    AIModelPreset(
        id="gpt-6-luna:medium",
        label="GPT-6 Luna (Medium)",
        model="gpt-6-luna",
        reasoning_effort="medium",
        description="GPT-6 Luna со средним уровнем рассуждения (reasoning: medium).",
    ),
)

_PRESETS_BY_ID: Dict[str, AIModelPreset] = {p.id: p for p in AI_MODEL_PRESETS}


def list_ai_model_presets() -> List[Dict[str, Any]]:
    return [p.to_dict() for p in AI_MODEL_PRESETS]


def get_ai_model_preset(preset_id: Optional[str]) -> AIModelPreset:
    if preset_id and preset_id.strip() in _PRESETS_BY_ID:
        return _PRESETS_BY_ID[preset_id.strip()]
    return _PRESETS_BY_ID[DEFAULT_AI_MODEL_PRESET_ID]


def is_valid_ai_model_preset(preset_id: Optional[str]) -> bool:
    return bool(preset_id and preset_id.strip() in _PRESETS_BY_ID)


def resolve_ai_model_preset(
    db: Optional[Session] = None,
    user: Optional[models.User] = None,
    account: Optional[str] = None,
) -> AIModelPreset:
    if user is not None:
        raw = getattr(user, "ai_model_preset", None)
        if is_valid_ai_model_preset(raw):
            return get_ai_model_preset(raw)

    if db is not None:
        try:
            if account:
                acc_str = account.value if hasattr(account, "value") else str(account).upper().strip()
                acc_row = (
                    db.query(models.AccountSettings)
                    .filter(models.AccountSettings.account_name == acc_str)
                    .first()
                )
                if acc_row and is_valid_ai_model_preset(getattr(acc_row, "ai_model_preset", None)):
                    return get_ai_model_preset(acc_row.ai_model_preset)

            any_acc = (
                db.query(models.AccountSettings)
                .filter(models.AccountSettings.ai_model_preset.isnot(None))
                .first()
            )
            if any_acc and is_valid_ai_model_preset(any_acc.ai_model_preset):
                return get_ai_model_preset(any_acc.ai_model_preset)

            any_user = (
                db.query(models.User)
                .filter(models.User.ai_model_preset.isnot(None))
                .first()
            )
            if any_user and is_valid_ai_model_preset(any_user.ai_model_preset):
                return get_ai_model_preset(any_user.ai_model_preset)
        except Exception:
            pass

    return get_ai_model_preset(DEFAULT_AI_MODEL_PRESET_ID)


def build_chat_completion_kwargs(
    preset: Optional[AIModelPreset],
    *,
    messages: list,
    response_format: Optional[dict] = None,
    temperature: Optional[float] = None,
    max_tokens: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Build kwargs for OpenAI `chat.completions.create`, adapting parameters for reasoning models
    (such as `gpt-6-luna` with `reasoning_effort='medium'`) vs standard models (`gpt-4o-mini`).
    """
    active = preset or get_ai_model_preset(DEFAULT_AI_MODEL_PRESET_ID)
    kwargs: Dict[str, Any] = {
        "model": active.model,
        "messages": messages,
    }
    if response_format is not None:
        kwargs["response_format"] = response_format

    if active.reasoning_effort:
        kwargs["reasoning_effort"] = active.reasoning_effort
        if max_tokens is not None:
            # Reasoning models spend hidden reasoning tokens out of max_completion_tokens
            kwargs["max_completion_tokens"] = max(int(max_tokens) * 10, 1200)
    else:
        if temperature is not None:
            kwargs["temperature"] = temperature
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens

    return kwargs
