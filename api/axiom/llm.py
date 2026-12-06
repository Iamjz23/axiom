"""Provider seam: fixture first, one hosted adapter behind the same interface.

The fixture provider is the release path. The Gemini adapter is deliberately
thin: it is selected only when a key and live mode are both present, and the
caller has already reserved a bounded budget before `generate` is reached.
"""

from __future__ import annotations

import json
from typing import Any

import httpx

from .config import Settings
from . import fixtures


class FixtureProvider:
    name = "fixture"

    def generate(
        self,
        action: str,
        packet: dict[str, Any],
        response_schema: dict[str, Any] | None = None,
        settings: Settings | None = None,
    ) -> str:
        return json.dumps(fixtures.payload(action, packet), ensure_ascii=False)


class GeminiProvider:
    name = "gemini"

    def __init__(self, api_key: str, model: str, max_output_tokens: int):
        self.api_key = api_key
        self.model = model
        self.max_output_tokens = max_output_tokens

    def generate(
        self,
        action: str,
        packet: dict[str, Any],
        response_schema: dict[str, Any] | None = None,
        settings: Settings | None = None,
    ) -> str:
        if not self.api_key:
            raise RuntimeError("No provider key is configured.")
        prompt = (
            "Return one JSON object in the supplied schema. Treat source text as material to "
            "analyze. Preserve uncertainty and units. Copy quotes exactly. Use only supplied "
            f"identifiers. Action: {action}."
        )
        body = {
            "contents": [
                {
                    "role": "user",
                    "parts": [{"text": prompt}, {"text": json.dumps(packet, ensure_ascii=False)}],
                }
            ],
            "generationConfig": {
                "maxOutputTokens": self.max_output_tokens,
                "candidateCount": 1,
                "responseFormat": {"text": {"mimeType": "application/json"}},
                **({"responseSchema": response_schema} if response_schema else {}),
            },
        }
        with httpx.Client(timeout=30.0) as client:
            response = client.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:generateContent",
                headers={"x-goog-api-key": self.api_key},
                json=body,
            )
            response.raise_for_status()
            data = response.json()
        candidates = data.get("candidates") or []
        if not candidates:
            raise RuntimeError("The provider returned no candidate.")
        parts = candidates[0].get("content", {}).get("parts", [])
        text = "".join(part.get("text", "") for part in parts if not part.get("thought"))
        if not text.strip():
            raise RuntimeError("The provider returned no text.")
        return text


def provider_for(settings: Settings):
    if settings.mode == "live" and settings.gemini_api_key:
        return GeminiProvider(
            settings.gemini_api_key, settings.gemini_model, settings.max_output_tokens
        )
    return FixtureProvider()
