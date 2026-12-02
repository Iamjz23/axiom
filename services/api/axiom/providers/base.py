"""Provider interface: one call signature, typed output, explicit usage.

`complete(context, schema, limits, cancellation) -> draft + usage`

A provider never writes. It returns typed operations, the IDs it proposes
against, an optional request ID for reconciliation and a stop reason. Secrets
and raw private records stay out of diagnostics.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol

from ..domain.errors import AxiomError


@dataclass(frozen=True)
class ProviderContext:
    run_id: str
    objective: str
    action: str
    scope_kind: str
    selected_node_ids: list[str]
    user_text: str | None
    budget: dict[str, int]
    model: str | None
    allowed_passage_ids: list[str] = field(default_factory=list)
    target_revisions: dict[str, int] = field(default_factory=dict)
    scope_summary: str | None = None
    # Fixture/passage key -> exact authorized (source_version_id, passage_id).
    # A provider may cite only from this map; anything else is unresolvable.
    citation_refs: dict[str, dict[str, str]] = field(default_factory=dict)


@dataclass
class ProviderDraft:
    operations: list[dict[str, Any]]
    proposal_ids: list[str] = field(default_factory=list)
    stop_reason: str | None = None
    notes: list[str] = field(default_factory=list)
    charged_microusd: int | None = 0
    provider_request_id: str | None = None
    provider: str = "replay"
    model: str | None = None
    confidence: str = "draft"
    evidence_ids: list[str] = field(default_factory=list)
    asks_for_field_evidence: bool = False
    raw_usage: dict[str, Any] = field(default_factory=dict)

    def repaired(self, error: AxiomError) -> "ProviderDraft":
        """At most one schema-guided repair attempt inside the same budget."""
        return ProviderDraft(
            operations=self.operations,
            proposal_ids=self.proposal_ids,
            stop_reason=self.stop_reason,
            notes=self.notes + [f"repair requested: {error.message}"],
            charged_microusd=self.charged_microusd,
            provider_request_id=self.provider_request_id,
            provider=self.provider,
            model=self.model,
            confidence=self.confidence,
            evidence_ids=self.evidence_ids,
            asks_for_field_evidence=self.asks_for_field_evidence,
            raw_usage=self.raw_usage,
        )


class Provider(Protocol):
    name: str

    def complete(self, context: ProviderContext) -> ProviderDraft: ...


@dataclass(frozen=True)
class RateCard:
    """Versioned unit rates. Billed units round up; rates are dated."""

    version: str
    input_microusd_per_ktok: int
    output_microusd_per_ktok: int
    effective_from: str

    def estimate(self, input_tokens: int, output_tokens: int) -> int:
        input_units = (input_tokens + 999) // 1000
        output_units = (output_tokens + 999) // 1000
        return input_units * self.input_microusd_per_ktok + output_units * self.output_microusd_per_ktok


DEFAULT_RATE_CARD = RateCard(
    version="2026-12-01",
    input_microusd_per_ktok=120,
    output_microusd_per_ktok=480,
    effective_from="2026-12-01",
)
