"""Hosted-model smoke for the Accounting demo — reported separately, never merged.

The M2 gate is explicit: "replay and real-provider smoke reported separately". So
this harness reports one of exactly three outcomes and never dresses one up as
another:

  PASSED   a real provider answered, its operations validated, and usage was recorded
  BLOCKED  no credential is configured — the smoke did not run and proves nothing
  FAILED   a credential exists but the provider or validation failed

A `BLOCKED` result is not a soft pass. The replay path's determinism says nothing
about whether a live model produces valid operations, and conflating the two is the
specific mistake this file exists to prevent.

Run:
    uv run --project services/api python evals/smoke/hosted_accounting.py

Environment:
    AXIOM_HOSTED_API_KEY   required for a real run; absent means BLOCKED
    AXIOM_HOSTED_BASE_URL  optional; defaults to the provider's own default
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "services" / "api"))

PASSED = "passed"
BLOCKED = "blocked"
FAILED = "failed"


def _load_settings() -> Any:
    from axiom.config import Settings

    return Settings.from_env()


def _require_operations(draft: Any) -> list[dict[str, Any]]:
    """The provider must return typed operations, not prose.

    The backend owns writes; a model that returns a paragraph has not produced a
    usable result, so an empty operation list is a failure rather than a pass.
    """
    operations = list(getattr(draft, "operations", []) or [])
    if not operations:
        raise AssertionError("provider returned no operations")
    for op in operations:
        kind = op.get("kind") if isinstance(op, dict) else getattr(op, "kind", None)
        if not kind:
            raise AssertionError(f"operation without a kind: {op!r}")
    return operations


def run() -> dict[str, Any]:
    key = os.environ.get("AXIOM_HOSTED_API_KEY", "").strip()
    if not key:
        # Deliberately checked before importing the provider: the honest answer is
        # that nothing was attempted.
        return {
            "status": BLOCKED,
            "reason": "AXIOM_HOSTED_API_KEY is not set; no provider call was made",
            "proves": "nothing about live model behaviour",
            "replay_separate": True,
        }

    try:
        from axiom.providers.base import ProviderContext
        from axiom.providers.hosted import HostedProvider

        settings = _load_settings()
        provider = HostedProvider(settings)
        context = ProviderContext(
            run_id="hosted-accounting-smoke-0001",
            objective='Draft the starting outline for "Accounting"',
            action="blueprint",
            scope_kind="system",
            selected_node_ids=[],
            user_text="",
            allowed_passage_ids=[],
            target_revisions={},
            scope_summary="whole system",
            budget={"max_cost_microusd": 50_000, "max_elapsed_seconds": 60},
        )
        draft = provider.complete(context)
        operations = _require_operations(draft)
        charged = getattr(draft, "charged_microusd", None)
        return {
            "status": PASSED,
            "provider": getattr(provider, "name", "hosted"),
            "model": settings.hosted_model,
            "operation_count": len(operations),
            "operation_kinds": sorted({
                op.get("kind") for op in operations if isinstance(op, dict)
            }),
            "charged_microusd": charged,
            "usage_evidence": charged is not None,
            "replay_separate": True,
        }
    except AssertionError as exc:
        return {"status": FAILED, "reason": str(exc), "replay_separate": True}
    except Exception as exc:  # noqa: BLE001 - the point is to report, not to raise
        return {
            "status": FAILED,
            "reason": f"{exc.__class__.__name__}: {exc}",
            "replay_separate": True,
        }


def main() -> int:
    result = run()
    print(json.dumps(result, indent=1))
    # Exit 0 only on a real pass. BLOCKED must not look like success to CI.
    return 0 if result["status"] == PASSED else (2 if result["status"] == BLOCKED else 1)


if __name__ == "__main__":
    raise SystemExit(main())
