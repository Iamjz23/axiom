"""Deterministic replay provider: the CI path and the honest local default.

It reads a versioned fixture and emits typed operations. Given the same context
it always produces the same bytes, so a run can be replayed and compared. It
refuses to invent values: a missing target becomes a pause, not a guess.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid5

from ..domain.errors import invalid_operation, unavailable
from ..research import citation_index
from ..research.sources import load_blueprint_fixture
from .base import ProviderContext, ProviderDraft

# Fixture keys map to deterministic UUIDs so replay is byte-stable.
NODE_NAMESPACE = UUID("0d6b5a8a-4f2f-4a59-9a6c-2f8f4b7c1d11")


def fixture_node_id(key: str) -> str:
    return str(uuid5(NODE_NAMESPACE, f"node:{key}"))


def fixture_edge_id(key: str) -> str:
    return str(uuid5(NODE_NAMESPACE, f"edge:{key}"))


def fixture_proposal_id(key: str) -> str:
    return str(uuid5(NODE_NAMESPACE, f"proposal:{key}"))


def _with_citations(node: dict[str, Any], context: ProviderContext) -> dict[str, Any]:
    """Attach only citations this notebook can resolve.

    A provider names passages by stable key; `citation_refs` holds the exact
    authorized (source_version_id, passage_id) for each key. An unresolvable key
    means the run was never allowed to read it, so it is dropped rather than
    committed as a dead reference that would look like support. The result always
    contains a well-formed `citations` list, never the fixture's raw keys.
    """
    cites = node.get("citations")
    resolved = citation_index.resolve_citations(context.citation_refs, cites) if cites else []
    return {**node, "citations": resolved}


class ReplayProvider:
    name = "replay"

    def __init__(self, fixture: dict[str, Any] | None = None) -> None:
        self.fixture = fixture or load_blueprint_fixture()

    def complete(self, context: ProviderContext) -> ProviderDraft:
        action = context.action
        if action in {"explain", "ask", "system", "blueprint"}:
            return self._blueprint(context)
        if action == "challenge":
            return self._challenge(context)
        if action == "compare":
            return self._compare(context)
        if action == "connect":
            raise invalid_operation("connect is a human-directed edit, not a replay output")
        raise unavailable(f"replay has no recorded behaviour for action {action!r}")

    # -- fixture-backed outputs -------------------------------------------
    def _blueprint(self, context: ProviderContext) -> ProviderDraft:
        if context.scope_kind == "system" and context.selected_node_ids:
            return ProviderDraft(
                operations=[],
                stop_reason="needs_evidence",
                notes=["System scope needs a versioned branch index before reasoning."],
                asks_for_field_evidence=True,
                charged_microusd=0,
            )
        operations: list[dict[str, Any]] = []
        ids: dict[str, str] = {}
        root = self.fixture["root"]
        ids["root"] = fixture_node_id(root["key"])
        operations.append({
            "kind": "create_node",
            "node_id": ids["root"],
            "node_type": root["node_type"],
            "title": root["title"],
            "body": root["body"],
            "epistemic_status": root["epistemic_status"],
        })
        children = sorted(self.fixture["nodes"], key=lambda n: (n.get("parent", ""), n["key"]))
        pending: list[dict[str, Any]] = list(children)
        moved: set[str] = set()
        while pending:
            progressed = False
            for item in list(pending):
                parent = item.get("parent")
                if parent and parent not in ids:
                    continue
                ids[item["key"]] = fixture_node_id(item["key"])
                operations.append(_with_citations({
                    "kind": "create_node",
                    "node_id": ids[item["key"]],
                    "node_type": item["node_type"],
                    "title": item["title"],
                    "body": item.get("body", ""),
                    "epistemic_status": item["epistemic_status"],
                    "citations": item.get("citations") or [],
                }, context))
                if parent:
                    operations.append({
                        "kind": "move_outline",
                        "node_id": ids[item["key"]],
                        "expected_revision": 1,
                        "parent_id": ids[parent],
                        "before_node_id": None,
                    })
                    moved.add(item["key"])
                pending.remove(item)
                progressed = True
            if not progressed:  # pragma: no cover - fixture is acyclic
                raise invalid_operation("fixture contains an unplaceable node")
        for edge in self.fixture["edges"]:
            operations.append(_with_citations({
                "kind": "connect_nodes",
                "edge_id": fixture_edge_id(edge["key"]),
                "from_node_id": ids[edge["from"]],
                "to_node_id": ids[edge["to"]],
                "relation": edge["relation"],
                "epistemic_status": edge["epistemic_status"],
                "citations": edge.get("citations") or [],
            }, context))
        return ProviderDraft(
            operations=operations,
            stop_reason="scaffold_complete",
            notes=[
                "Deterministic replay fixture: an editable scaffold, not a source observation.",
                "Two rival explanations remain hypotheses pending a file-to-packet check.",
            ],
            charged_microusd=0,
            provider="replay",
            model=None,
            confidence="draft",
            evidence_ids=[c["passage"] for n in self.fixture["nodes"]
                          for c in (n.get("citations") or [])],
        )

    def _challenge(self, context: ProviderContext) -> ProviderDraft:
        if not context.selected_node_ids:
            return ProviderDraft(operations=[], stop_reason="needs_target",
                                 asks_for_field_evidence=False, charged_microusd=0)
        target = context.selected_node_ids[0]
        revision = context.target_revisions.get(target, 1)
        proposal_id = fixture_proposal_id(f"challenge:{target}")
        patch = {
            "body": (
                "Two mechanisms fit the recorded observation. (1) The client never supplied "
                "the signed schedule. (2) The item arrived under a differently formatted key "
                "and the check missed it. The portal extract shows L-09 versus L-9 for P19 but "
                "records no file title or signature status, so the extract cannot identify the "
                "PDF as the signed schedule. The cause stays open until an authorized "
                "file-to-packet check confirms identity, version, signature and arrival time."
            ),
            "epistemic_status": "hypothesis",
        }
        return ProviderDraft(
            operations=[{
                "kind": "propose_revision",
                "proposal_id": proposal_id,
                "node_id": target,
                "expected_revision": revision,
                "patch": patch,
                "rationale": (
                    "Rival explanation retained as a hypothesis: the key mismatch is recorded, "
                    "but the uploaded file's identity is not established. Distinguishing test: "
                    "an authorized file-to-packet audit with arrival time."
                ),
            }],
            proposal_ids=[proposal_id],
            stop_reason="needs_discriminating_observation",
            notes=["Challenge remains conditional; the reviewer safeguard is untouched."],
            charged_microusd=0,
            confidence="draft",
            evidence_ids=["L-19", "H-THEORY", "P-KEY", "P-LIMIT"],
            asks_for_field_evidence=True,
        )

    def _compare(self, context: ProviderContext) -> ProviderDraft:
        if len(context.selected_node_ids) < 2:
            return ProviderDraft(operations=[], stop_reason="needs_two_targets",
                                 charged_microusd=0)
        return ProviderDraft(
            operations=[],
            stop_reason="comparison_requires_registered_dimensions",
            notes=[
                "A comparison needs comparable dimensions (owner, input, cost, failure). "
                "Replay has no recorded comparison for these ids, so no numbers were invented."
            ],
            charged_microusd=0,
            asks_for_field_evidence=False,
        )
