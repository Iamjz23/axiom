"""Provider seam: fixture first, hosted adapters behind the same interface.

The fixture provider is the release path. A hosted adapter is deliberately
thin: it is selected only when a key and live mode are both present, and the
caller has already reserved a bounded budget before `generate` is reached.

Two hosted adapters exist:

* `OpenAICompatibleProvider` — OpenCode Go (default) or any OpenAI-compatible
  chat-completions endpoint. OpenCode Go requires a stable
  `x-opencode-session` header per conversation and a client user agent; without
  the session header the gateway answers 400 `MissingSessionID` before it ever
  looks at the key.
* `GeminiProvider` — the original Generative Language adapter.

Neither adapter writes anything: they take a packet and return one `ProviderResponse`
(text plus that call's own usage; no per-call state lives on the adapter), and the
caller validates it against the action schema.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

import httpx

from . import __version__, fixtures, prompts
from .config import Settings

AXIOM_USER_AGENT = f"axiom/{__version__}"

_TYPES = {
    "OBJECT": "object",
    "ARRAY": "array",
    "STRING": "string",
    "INTEGER": "integer",
    "NUMBER": "number",
    "BOOLEAN": "boolean",
}


@dataclass(frozen=True)
class ProviderResponse:
    """What ONE generate call returned: its text and ITS usage (D-58, EVAL-1).

    Usage used to be left on the adapter (`last_usage`) and read by the action
    after the generation lock was released, so a second request could overwrite
    it and the first would settle the second's cost. The envelope travels with
    the call instead; no adapter keeps per-call state.
    """

    text: str
    usage: dict[str, Any] | None = None


class ProviderCallError(RuntimeError):
    """A failure AFTER the gateway answered; it carries that call's usage.

    A truncated or refused response may still have been billed, so the usage
    rides on the exception instead of being parked on the shared adapter.
    """

    def __init__(self, message: str, usage: dict[str, Any] | None = None):
        super().__init__(message)
        self.usage = usage


def unpack_response(result: Any) -> tuple[str, dict[str, Any] | None]:
    """Text and usage from an envelope; a bare string (the fixture, a simple
    test double) reports no usage rather than borrowing anyone else's."""
    if isinstance(result, ProviderResponse):
        return result.text, result.usage
    return result, None


def tokens_from_usage(usage: Any) -> dict[str, int | None]:
    """Token counts from one call's own usage envelope (EVAL-2).

    Two dialects are in use: OpenAI-compatible (`prompt_tokens`,
    `completion_tokens`, `completion_tokens_details.reasoning_tokens`) and the
    Gemini metadata (`promptTokenCount`, `candidatesTokenCount`,
    `thoughtsTokenCount`). An unreported count stays None, never zero: a missing
    invoice line is not a free call.
    """

    def number(value: Any) -> int | None:
        return int(value) if isinstance(value, (int, float)) and value >= 0 else None

    counts: dict[str, int | None] = {
        "prompt": None,
        "completion": None,
        "reasoning": None,
        "total": None,
    }
    if not isinstance(usage, dict):
        return counts
    details = usage.get("completion_tokens_details")
    counts["prompt"] = number(usage.get("prompt_tokens", usage.get("promptTokenCount")))
    counts["completion"] = number(
        usage.get("completion_tokens", usage.get("candidatesTokenCount"))
    )
    counts["reasoning"] = number(
        (details or {}).get("reasoning_tokens")
        if isinstance(details, dict)
        else None
    ) or number(usage.get("thoughtsTokenCount"))
    total = number(usage.get("total_tokens", usage.get("totalTokenCount")))
    if total is None and counts["prompt"] is not None and counts["completion"] is not None:
        total = counts["prompt"] + counts["completion"]
    counts["total"] = total
    return counts


def model_schema(action: str) -> dict[str, Any] | None:
    """The strict response model's own JSON Schema, when the app can supply it.

    A hand-written subset drifted from the contract (the rewire schema had no
    top-level target_id and no value field for three of its five operators), so
    the adapter prefers the model that actually validates the answer.
    """
    try:
        from .actions import MODELS  # local: actions imports this module

        model = MODELS[action][1]
        return inline_refs(model.model_json_schema())
    except Exception:  # noqa: BLE001 - a provider must still work without it
        return None


def inline_refs(schema: Any) -> Any:
    """Resolve $defs/$ref, so the model receives one self-contained schema."""
    root = schema if isinstance(schema, dict) else {}
    defs = root.get("$defs") or {}

    def walk(node: Any, seen: frozenset[str] = frozenset()) -> Any:
        if isinstance(node, list):
            return [walk(item, seen) for item in node]
        if not isinstance(node, dict):
            return node
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/$defs/"):
            name = ref[len("#/$defs/") :]
            if name in defs and name not in seen:
                return walk(defs[name], seen | {name})
        return {
            key: walk(value, seen) for key, value in node.items() if key not in {"$defs", "$id"}
        }

    return walk(root)


def to_json_schema(node: Any) -> Any:
    """Rewrite the Gemini-dialect schema as plain JSON Schema.

    The gateway has no response-schema parameter for this route, so the schema
    travels as text. It has to be valid JSON Schema for a model to follow it.
    """
    if isinstance(node, list):
        return [to_json_schema(item) for item in node]
    if not isinstance(node, dict):
        return node
    result: dict[str, Any] = {}
    for key, value in node.items():
        if key == "propertyOrdering":
            continue
        if key == "type" and isinstance(value, str):
            result["type"] = _TYPES.get(value, value.lower())
        elif key == "properties" and isinstance(value, dict):
            result["properties"] = {name: to_json_schema(child) for name, child in value.items()}
        else:
            result[key] = to_json_schema(value)
    return result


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


class OpenAICompatibleProvider:
    """Chat completions against an OpenAI-compatible gateway (OpenCode Go).

    `transport` exists so a test can drive the adapter without the network; the
    production path leaves it `None` and httpx builds its own client.
    """

    name = "opencode"

    def __init__(
        self,
        api_key: str,
        base_url: str,
        model: str,
        max_output_tokens: int,
        *,
        reasoning_effort: str | None = "max",
        session_id: str | None = None,
        # Max effort on a structured draft took 96 s in a measured run.
        timeout: float = 300.0,
        transport: httpx.BaseTransport | None = None,
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.max_output_tokens = max_output_tokens
        self.reasoning_effort = reasoning_effort
        # One stable id per process conversation, as the gateway asks for.
        self.session_id = session_id or f"axiom-{uuid4().hex[:16]}"
        self.timeout = timeout
        self.transport = transport

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "x-opencode-session": self.session_id,
            "User-Agent": AXIOM_USER_AGENT,
            "Content-Type": "application/json",
        }

    def generate(
        self,
        action: str,
        packet: dict[str, Any],
        response_schema: dict[str, Any] | None = None,
        settings: Settings | None = None,
    ) -> ProviderResponse:
        if not self.api_key:
            raise RuntimeError("No provider key is configured.")
        instruction = f"{prompts.SYSTEM_PROMPT}\n\n{prompts.PROMPTS.get(action, '')}".strip()
        # A JSON-object response format carries no field list. The schema has to
        # be in the instruction, or a reasoning model invents its own keys.
        schema = model_schema(action) or (
            to_json_schema(response_schema) if response_schema else None
        )
        if schema:
            instruction = (
                f"{instruction}\n\nReturn one JSON object that matches this JSON Schema exactly. "
                "Include every required field with the stated type; add no other keys.\n"
                f"{json.dumps(schema, ensure_ascii=False)}"
            )
        body: dict[str, Any] = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": instruction},
                {"role": "user", "content": json.dumps(packet, ensure_ascii=False)},
            ],
            "max_tokens": self.max_output_tokens,
            "temperature": 0,
            "response_format": {"type": "json_object"},
        }
        # DeepSeek V4.1 Flash advertises reasoning effort low | high | max. The
        # field is part of the request, not the session: effort_updates is false.
        if self.reasoning_effort:
            body["reasoning_effort"] = self.reasoning_effort
        with httpx.Client(timeout=self.timeout, transport=self.transport) as client:
            response = client.post(
                f"{self.base_url}/chat/completions",
                headers=self._headers(),
                json=body,
            )
            response.raise_for_status()
            data = response.json()
        usage = data.get("usage") if isinstance(data, dict) else None
        if isinstance(data, dict) and data.get("error"):
            raise ProviderCallError(f"The provider returned an error ({data['error']}).", usage)
        choices = data.get("choices") or []
        if not choices:
            raise ProviderCallError("The provider returned no choice.", usage)
        choice = choices[0]
        finish = choice.get("finish_reason")
        if finish == "length":
            raise ProviderCallError(
                "The provider stopped at the token limit before one JSON object.", usage
            )
        message = choice.get("message") or {}
        if message.get("refusal"):
            raise ProviderCallError(
                f"The provider refused the request ({message['refusal']}).", usage
            )
        content = message.get("content")
        if isinstance(content, list):
            text = "".join(
                part.get("text", "")
                for part in content
                if isinstance(part, dict) and part.get("type", "text") == "text"
            )
        else:
            text = content or ""
        if not text.strip():
            raise ProviderCallError("The provider returned no text.", usage)
        return ProviderResponse(text, usage)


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
    ) -> ProviderResponse:
        if not self.api_key:
            raise RuntimeError("No provider key is configured.")
        prompt = f"{prompts.SYSTEM_PROMPT}\n\n{prompts.PROMPTS.get(action, '')}".strip()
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
        blocked = (data.get("promptFeedback") or {}).get("blockReason")
        if blocked:
            raise RuntimeError(f"The provider blocked the request ({blocked}).")
        candidate = candidates[0]
        finish = candidate.get("finishReason")
        if finish and finish != "STOP":
            raise RuntimeError(f"The provider stopped before one JSON object ({finish}).")
        parts = candidate.get("content", {}).get("parts", [])
        text = "".join(part.get("text", "") for part in parts if not part.get("thought"))
        if not text.strip():
            raise RuntimeError("The provider returned no text.")
        return ProviderResponse(text, data.get("usageMetadata"))


def provider_for(settings: Settings):
    if settings.mode != "live":
        return FixtureProvider()
    if settings.provider_name == "opencode":
        return OpenAICompatibleProvider(
            api_key=settings.provider_api_key or "",
            base_url=settings.provider_base_url,
            model=settings.provider_model,
            max_output_tokens=settings.max_output_tokens,
            reasoning_effort=settings.reasoning_effort,
            timeout=float(settings.provider_timeout_seconds),
        )
    if settings.provider_name == "gemini":
        return GeminiProvider(
            settings.gemini_api_key or "", settings.gemini_model, settings.max_output_tokens
        )
    return FixtureProvider()
