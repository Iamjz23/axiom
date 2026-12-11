"""One authorized live call, measured (handbook 9, item 8).

A fixture-mode test proves the contract, not the provider. This command spends
real money on one bounded request and reports what actually happened: which
provider and model answered, how long it took, what it reported as usage, and
whether the text it returned still satisfies the action schema.

It refuses to run unless live mode and a key are both present, and it never
prints the key. Run it deliberately:

    AXIOM_LIVE_MODEL=1 OPENCODE_API_KEY=... python -m axiom smoke

`--check` reports the resolved configuration and exits without a request.
"""

from __future__ import annotations

import json
import time
from typing import Any, Callable

from . import __version__, actions, prompts
from .config import Settings
from .llm import (
    FixtureProvider,
    GeminiProvider,
    OpenAICompatibleProvider,
    provider_for,
    unpack_response,
)

# A small, clearly synthetic packet: one demand, two steps, one constraint, one
# economics card and one permitted span. Nothing here comes from a real record.
PACKET: dict[str, Any] = {
    "blueprint": "smoke-notebook",
    "branch_id": "smoke-baseline",
    "base_rev": 0,
    "request_id": "smoke-request",
    "nodes": [
        {
            "id": "demand",
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {
                "family": "demand",
                "title": "Invoice exceptions",
                "requestedUnits": 20,
                "unitLabel": "exception",
                "actor": "Supplier",
                "decisionOwner": "AP lead",
            },
        },
        {
            "id": "match",
            "type": "card",
            "position": {"x": 320, "y": 0},
            "data": {
                "family": "process",
                "title": "Match receipt",
                "actor": "AP clerk",
                "owner": "AP clerk",
                "tag": "Rule Check",
                "artifactIn": "Invoice",
                "artifactOut": "Matched packet",
                "gates": [{"id": "duplicate_checked", "state": "pass"}],
            },
        },
        {
            "id": "release",
            "type": "card",
            "position": {"x": 640, "y": 0},
            "data": {
                "family": "process",
                "title": "Release exception",
                "actor": "AP lead",
                "owner": "AP lead",
                "tag": "Human Liability",
                "artifactIn": "Matched packet",
                "artifactOut": "Disposition memo",
                "gates": [
                    {
                        "id": "authorized_release",
                        "state": "pass",
                        "reviewer": "AP lead",
                        "condition": "the reviewer signs the disposition",
                    }
                ],
            },
        },
        {
            "id": "score",
            "type": "card",
            "position": {"x": 960, "y": 0},
            "data": {"family": "economics", "title": "Exceptions released", "currency": "CAD"},
        },
    ],
    "spans": [
        {
            "source_id": "src_smoke",
            "quote": "The reviewer signs the disposition before the exception can be released.",
            "start": 0,
            "end": 84,
            "sha256": "0" * 64,
        }
    ],
    "args": {"topic": "invoice exception", "mode": "workflow"},
    "retrieval": {"query": "invoice exception", "nodes": [], "spans": []},
    "target": "release",
}


def describe(settings: Settings) -> dict[str, Any]:
    """What is configured, with no secret in it."""
    if settings.provider_name == "opencode":
        model, base_url = settings.provider_model, settings.provider_base_url
    elif settings.provider_name == "gemini":
        model, base_url = settings.gemini_model, "https://generativelanguage.googleapis.com"
    else:
        model, base_url = None, None
    return {
        "mode": settings.mode,
        "provider": settings.provider_name,
        "model": model,
        "base_url": base_url,
        "key_present": settings.provider_ready,
        "reasoning_effort": settings.reasoning_effort,
        "max_output_tokens": settings.max_output_tokens,
        "provider_timeout_seconds": settings.provider_timeout_seconds,
        "version": __version__,
        "request_budget_microusd": settings.request_budget_microusd,
        "daily_budget_microusd": settings.daily_budget_microusd,
    }


def run(settings: Settings, action: str = "deconstruct") -> dict[str, Any]:
    provider = provider_for(settings)
    if isinstance(provider, FixtureProvider):
        raise SystemExit(
            "The provider is not live. Set both:\n"
            "  AXIOM_LIVE_MODEL=1\n"
            "  OPENCODE_API_KEY=<your OpenCode Go key>\n"
            "(optionally AXIOM_PROVIDER=opencode, AXIOM_PROVIDER_MODEL, "
            "AXIOM_PROVIDER_BASE_URL)."
        )
    if action not in actions.MODELS:
        raise SystemExit(f"Unknown action {action!r}; choose one of {', '.join(actions.MODELS)}.")

    _, response_model = actions.MODELS[action]
    started = time.perf_counter()
    try:
        raw, usage = unpack_response(
            provider.generate(action, PACKET, prompts.schema_for(action))
        )
    except Exception as error:  # noqa: BLE001 - the smoke reports the failure
        return {
            "ok": False,
            "configuration": describe(settings),
            "action": action,
            "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
            # A truncated call still cost money; its usage rides on the error.
            "usage": getattr(error, "usage", None),
            "error": f"{type(error).__name__}: {error}",
        }
    elapsed = round((time.perf_counter() - started) * 1000, 1)

    try:
        payload = response_model.model_validate_json(raw)
        valid = True
        detail = payload.model_dump(mode="json")
    except Exception as error:  # noqa: BLE001 - schema rejection is a result
        valid = False
        detail = {"raw_head": raw[:400], "error": f"{type(error).__name__}: {error}"}

    return {
        "ok": valid,
        "configuration": describe(settings),
        "action": action,
        "elapsed_ms": elapsed,
        "schema_valid": valid,
        "usage": usage,
        "payload": detail,
    }


SmokeRunner = Callable[[Settings, str], dict[str, Any]]


def report(result: dict[str, Any]) -> str:
    return json.dumps(result, indent=2, ensure_ascii=False)
