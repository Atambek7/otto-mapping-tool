"""Explicit AI suggestions plus a deterministic, no-truncation fallback."""

from __future__ import annotations

import os
from typing import Mapping

from integrations.openai_client import is_reasoning_model
from services.ai_service import (
    PREMIUM_OTTO_TITLE_COPYWRITER_RULES,
    PROHIBITED_ENVIRONMENTAL_CLAIM_RULE,
    contains_duplicated_title_word,
    contains_prohibited_environmental_claim,
)
from services.title_policy import MAX_PREPARED_TITLE_CODEPOINTS, prepare_title

MAX_TITLE_LENGTH = MAX_PREPARED_TITLE_CODEPOINTS


def generate_optimized_title(
    original_title: str,
    category: str = "",
    brand: str = "",
    *,
    environment: Mapping[str, str] | None = None,
    model_override: str | None = None,
    reasoning_effort_override: str | None = None,
) -> str:
    env = os.environ if environment is None else environment
    openai_key = env.get("OTTORESTART_OPENAI_API_KEY", "").strip()
    openai_model = (model_override or env.get("OTTORESTART_OPENAI_MODEL", "gpt-4o-mini")).strip()
    reasoning_effort = (
        reasoning_effort_override
        if reasoning_effort_override is not None
        else env.get("OTTORESTART_OPENAI_REASONING_EFFORT", "").strip() or None
    )
    openai_enabled = env.get("OTTORESTART_OPENAI_ENABLED", "true").strip().lower() in {"true", "1", "yes"}

    if openai_enabled and openai_key:
        try:
            import json
            import urllib.request

            prompt = (
                f"{PREMIUM_OTTO_TITLE_COPYWRITER_RULES}\n\n"
                f"Additional mandatory rules:\n"
                f"- STRICT HARD MAXIMUM: 70 characters (<= 70 characters).\n"
                f"- {PROHIBITED_ENVIRONMENTAL_CLAIM_RULE}\n"
                f"- Return ONLY the final German product title as a single plain-text line. No explanations, no quotes, no markdown.\n\n"
                f"Input: Category={category} | Old=\"{original_title}\" | SourceBrandNote={brand}"
            )
            payload: dict[str, object] = {
                "model": openai_model,
                "messages": [
                    {
                        "role": "system",
                        "content": "You propose refined German OTTO productLine titles strictly <= 70 characters. Return ONLY the single plain-text line.",
                    },
                    {"role": "user", "content": prompt},
                ],
            }
            if is_reasoning_model(openai_model):
                if reasoning_effort:
                    payload["reasoning_effort"] = reasoning_effort
                payload["max_completion_tokens"] = 1000
                if reasoning_effort == "none":
                    payload["temperature"] = 0.3
            else:
                payload["max_tokens"] = 100
                payload["temperature"] = 0.3
            req_data = json.dumps(payload).encode("utf-8")

            req = urllib.request.Request(
                "https://api.openai.com/v1/chat/completions",
                data=req_data,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {openai_key}",
                },
                method="POST",
            )
            timeout = 30 if is_reasoning_model(openai_model) else 10
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                resp_json = json.loads(resp.read().decode("utf-8"))
                choice = resp_json["choices"][0]["message"]["content"].strip().strip('"\'')
                if (
                    1 <= len(choice) <= MAX_TITLE_LENGTH
                    and choice.casefold() != original_title.casefold()
                    and not contains_prohibited_environmental_claim(choice)
                    and not contains_duplicated_title_word(choice, category=category)
                ):
                    return choice
        except Exception:
            # The deterministic path below is local-only. Never cut a title to
            # a length that could remove a model or variant identifier.
            pass

    return prepare_title(original_title or "")["title"]
