"""Hosted provider adapter: an opt-in, cost-capped live call.

Contract with the worker:
* send only authorized, caller-scoped context assembled for this run;
* request a JSON array of typed operations, validate before publishing;
* never retry a paid call blindly; if the request may have been accepted and no
  idempotency or usage lookup exists, the cost is reported as uncertain.

Failure is a failure. The worker marks the run failed and never substitutes
replay output.
"""

from __future__ import annotations

import json
from typing import Any

import httpx

from ..config import Settings
from ..domain.errors import unavailable
from .base import DEFAULT_RATE_CARD, ProviderContext, ProviderDraft

SYSTEM_PROMPT = (
    "You are a proposal engine inside a notebook. Return only JSON matching "
    '{"operations": [...], "stop_reason": string, "notes": [string]}. '
    "Operations may be create_node, propose_revision or connect_nodes. "
    "Never invent a citation id that was not supplied in allowed_passage_ids. "
    "Never claim a cause is verified when the supplied evidence only supports a hypothesis. "
    "If the decisive observation is missing, set stop_reason to needs_evidence and return no "
    "operation that asserts the cause."
)


class HostedProvider:
    name = "hosted"

    def __init__(self, settings: Settings) -> None:
        if not settings.hosted_api_key:
            raise unavailable("hosted provider has no credential")
        self.settings = settings

    def complete(self, context: ProviderContext) -> ProviderDraft:
        max_cost = int(context.budget.get("max_cost_microusd", 0))
        request = {
            "model": context.model or self.settings.hosted_model,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": json.dumps({
                    "objective": context.objective,
                    "action": context.action,
                    "scope_kind": context.scope_kind,
                    "selected_node_ids": context.selected_node_ids,
                    "user_text": context.user_text,
                    "allowed_passage_ids": context.allowed_passage_ids,
                    "target_revisions": context.target_revisions,
                    "scope_summary": context.scope_summary,
                })},
            ],
            "response_format": {"type": "json_object"},
            "max_tokens": 2000,
        }
        headers = {
            "Authorization": f"Bearer {self.settings.hosted_api_key}",
            "Content-Type": "application/json",
            "Idempotency-Key": context.run_id,
        }
        url = f"{self.settings.hosted_base_url.rstrip('/')}/chat/completions"
        try:
            with httpx.Client(timeout=min(context.budget.get("max_elapsed_seconds", 60), 120)) as client:
                response = client.post(url, json=request, headers=headers)
        except httpx.RequestError as exc:
            # The request may or may not have reached the provider: say so.
            raise unavailable(
                f"hosted provider call did not complete ({exc.__class__.__name__}); "
                "cost is uncertain and the call must not be retried blindly") from exc
        if response.status_code >= 400:
            raise unavailable(f"hosted provider returned {response.status_code}")
        usage = response.json().get("usage") or {}
        input_tokens = int(usage.get("prompt_tokens") or 0)
        output_tokens = int(usage.get("completion_tokens") or 0)
        charged = DEFAULT_RATE_CARD.estimate(input_tokens, output_tokens)
        if max_cost and charged > max_cost:
            raise unavailable("provider response exceeded the reserved cost; refusing to settle")
        body = response.json()
        content = (body.get("choices") or [{}])[0].get("message", {}).get("content", "")
        try:
            parsed = json.loads(content)
            operations = list(parsed.get("operations") or [])
        except (ValueError, TypeError) as exc:
            raise unavailable("hosted provider returned content that is not typed JSON") from exc
        for operation in operations:
            for citation in operation.get("citations") or []:
                if citation.get("passage_id") not in context.allowed_passage_ids:
                    raise unavailable(
                        "hosted provider proposed a citation outside the authorized manifest")
        return ProviderDraft(
            operations=operations,
            proposal_ids=[op["proposal_id"] for op in operations
                          if op.get("kind") == "propose_revision" and op.get("proposal_id")],
            stop_reason=parsed.get("stop_reason"),
            notes=list(parsed.get("notes") or []),
            charged_microusd=charged,
            provider_request_id=body.get("id"),
            provider="hosted",
            model=body.get("model") or request["model"],
            confidence="draft",
            evidence_ids=[c["passage_id"] for op in operations
                          for c in (op.get("citations") or [])],
            asks_for_field_evidence=parsed.get("stop_reason") == "needs_evidence",
            raw_usage={"input_tokens": input_tokens, "output_tokens": output_tokens,
                       "rate_card": DEFAULT_RATE_CARD.version},
        )
