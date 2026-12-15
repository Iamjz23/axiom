"""Read-only inspection of attached evidence on one saved process.

The server checks attribution and compares recorded human reviews. Neither
the exact quote nor the ranker judges truth. There is no generation, export,
private-text fallback or branch mutation on this path.
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Request, Response
from pydantic import Field

from . import actions, envelope, grounding, retrieval
from .errors import ApiProblem
from .schemas import StrictModel

router = APIRouter(prefix="/api")
_VERSION = "evidence-check/1"
_REVIEW_POLICY = "scope-conflicts/2"
_ID = r"^[A-Za-z0-9_-]{1,64}$"
_SCOPE = ("subject", "period", "units", "eligibility", "direction")
_LIMIT = "Reviews are recorded opinions. Up to three permitted references, not proof or authorization."
_CHECKS = {
    "counterevidence": ("Which original record led the reviewer to dispute this claim?",
                         "If the same cases and period are involved, recheck the claim. Otherwise narrow its scope."),
    "reviewed_only": ("Can you show one eligible case from this period where the claim failed?",
                       "A contrary record for the same scope would reopen the claim."),
    "insufficient": ("Which recorded case would distinguish the claim from its opposite?",
                      "A named review of that record with matching scope would change the assessment."),
    "out_of_scope": ("Can you find a record for the same period, units and eligible cases?",
                      "A matching record would permit a comparison."),
    "missing": ("Can you attach the original passage that describes this step?",
                 "A located passage enables review. It does not prove the claim."),
}


class Check(StrictModel):
    base_rev: int = Field(ge=0)
    target_id: str = Field(pattern=_ID)
    claim_id: str = Field(pattern=_ID)
    expected_receipt: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class Reference(StrictModel):
    claim_id: str
    anchor: Literal["located", "missing"]
    basis: Literal["recorded_review", "unreviewed"]
    relation: Literal["supports", "contradicts", "insufficient", "out_of_scope"]
    reason_code: Literal[
        "review_supports", "review_contradicts", "unreviewed", "scope_missing",
        "scope_differs", "anchor_missing", "review_conflict",
    ]


class NextCheck(StrictModel):
    question: str
    answerable_by: str
    answer_that_changes: str


class EvidenceCheck(StrictModel):
    version: Literal["evidence-check/1"]
    receipt: str
    status: Literal["counterevidence", "reviewed_only", "insufficient", "out_of_scope", "missing"]
    items: list[Reference] = Field(min_length=1, max_length=3)
    next_check: NextCheck
    limits: list[str]


def _unavailable():
    return ApiProblem(409, "evidence_check_unavailable", "Reopen the saved step and check its permitted sources.")


@dataclass(frozen=True)
class _Anchor:
    key: str
    quote: str
    scope: tuple[str, ...]
    period: str
    review: str
    identity: tuple
    complete: bool = True


def _complete_range(text: str, start: int, end: int) -> bool:
    """v1 still verifies literal excerpts; discovery also checks boundaries."""
    qualification = r"\s*(?:unless|except|provided that|but)\b"
    return (0 <= start < end <= len(text)
            and (not start or text[start-1] in "\r\n")
            and (end == len(text) or text[end] in "\r\n")
            and not (start and re.match(qualification, text[start:end], re.I))
            and not re.match(qualification, text[end:], re.I))


def _anchor(tx, bp: str, key: str, data: dict, allowed: dict) -> _Anchor | None:
    source_id = data.get("sourceId")
    if not source_id or source_id not in allowed:
        return None
    # A withdrawn or superseded source is not a substitute for its successor,
    # even if an old card can still locate text in the old version.
    source = tx.execute(
        """SELECT s.version,s.sha256,s.source_text,s.applicable_period FROM sources s
           WHERE s.blueprint_id=? AND s.id=? AND s.share_scope='shareable'
             AND NOT EXISTS (SELECT 1 FROM sources n WHERE n.blueprint_id=s.blueprint_id
                               AND n.source_key=s.source_key AND n.version>s.version)""",
        (bp, source_id),
    ).fetchone()
    if not source or source["version"] != allowed[source_id] or source["sha256"] != data.get("sourceSha256"):
        return None
    start, end = data.get("sourceStart"), data.get("sourceEnd")
    if type(start) is not int or type(end) is not int:
        return None
    permitted = {(source_id, key): grounding.Excerpt(source["source_text"], start, end)}
    quote = data.get("quote") or ""
    status, bound = grounding.verify_candidate(permitted, source_id, key, quote)
    if status != "matched" or not bound or (bound.start, bound.end, bound.source_hash) != (start, end, source["sha256"]):
        return None
    scope = tuple((data.get(field) or "").strip() for field in _SCOPE)
    review = data.get("review") if (data.get("reviewer") or "").strip() else None
    complete = _complete_range(source["source_text"], start, end)
    return _Anchor(key, quote, scope, (source["applicable_period"] or "").strip(),
                   review or "unresolved", (source_id, source["version"], bound.source_hash, start, end), complete)


def _reference(row: _Anchor, selected: _Anchor, conflict: bool) -> Reference:
    recorded = row.review in ("supported", "contradicted")
    if not all(selected.scope) or not all(row.scope):
        relation, code = "insufficient", "scope_missing"
    elif (row.scope != selected.scope or row.period and row.period != row.scope[1]
          or selected.period and selected.period != selected.scope[1]):
        relation, code = "out_of_scope", "scope_differs"
    elif conflict:
        relation, code = "insufficient", "review_conflict"
    elif not recorded:
        relation, code = "insufficient", "unreviewed"
    elif row.review == "contradicted":
        relation, code = "contradicts", "review_contradicts"
    else:
        relation, code = "supports", "review_supports"
    return Reference(claim_id=row.key, anchor="located", relation=relation, reason_code=code,
                     basis="recorded_review" if recorded else "unreviewed")


def _select(anchors: list[_Anchor], selected: _Anchor) -> tuple[str, list[Reference]]:
    # Only approved, exact passages enter this local lexical tie-breaker.
    # Scope and recorded contrary reviews outrank any number of shared words.
    ranked = retrieval.rank_spans(
        [{"excerpt_id": r.key, "quote": r.quote} for r in anchors], selected.quote
    )
    rank = {item["excerpt_id"]: pos for pos, item in enumerate(ranked)}
    judgments: dict[tuple, set[str]] = {}
    for row in anchors:
        if row.review in ("supported", "contradicted") and (not row.period or row.period == row.scope[1]):
            judgments.setdefault((row.quote, row.scope), set()).add(row.review)
    ordered = []
    priority = {"contradicts": 0, "supports": 2, "insufficient": 3, "out_of_scope": 4}
    for row in anchors:
        conflict = len(judgments.get((row.quote, row.scope), set())) > 1
        item = _reference(row, selected, conflict)
        # Repeated lexical support must not displace a permitted disagreement.
        tier = 1 if item.reason_code == "review_conflict" else priority[item.relation]
        ordered.append((row.key != selected.key, tier, rank[row.key], row.quote, item))
    items: list[Reference] = []
    seen: set[str] = set()
    for _, _, _, quote, item in sorted(ordered):
        if quote not in seen:
            seen.add(quote)
            items.append(item)
            if len(items) == 3:
                break
    if any(item.relation == "contradicts" for item in items):
        return "counterevidence", items
    if items[0].relation == "out_of_scope":
        return "out_of_scope", items
    if any(item.reason_code == "review_conflict" for item in items):
        return "insufficient", items
    if items[0].relation == "supports":
        return "reviewed_only", items
    return "insufficient", items


@dataclass(frozen=True)
class Resolution:
    receipt: str
    policy: dict
    allowed: dict
    anchors: tuple[_Anchor, ...]
    selected: _Anchor | None


def _resolve(tx, branch_id: str, body: Check) -> Resolution:
    """Authorize and bind all eligible anchors before either ranking policy."""
    row = tx.execute(
        """SELECT b.blueprint_id, b.graph_json, b.rev FROM branches b
           LEFT JOIN studio_imports s ON s.blueprint_id=b.blueprint_id
           WHERE b.id=? AND json_extract(s.metadata_json,'$.practice') IS NULL""", (branch_id,)
    ).fetchone()
    if not row or row["rev"] != body.base_rev:
        raise _unavailable()
    bp = row["blueprint_id"]
    graph = json.loads(row["graph_json"])
    nodes = {node["id"]: node["data"] for node in graph["nodes"]}
    if nodes.get(body.target_id, {}).get("family") != "process":
        raise _unavailable()
    attached = {edge["source"] for edge in graph["edges"]
                if edge["relation"] == "attaches_evidence" and edge["target"] == body.target_id}
    policy = envelope.read_envelope(envelope._Pinned(tx), bp, "provider", branch_id)
    expires = datetime.fromisoformat(policy["expires_at"])
    now = envelope._now()
    if (policy["blueprint_id"] != bp or policy["branch_id"] != branch_id
            or type(policy["branch_revision"]) is not int or policy["branch_revision"] != body.base_rev
            or policy["destination"] != "provider" or not now < expires <= now + envelope.ENVELOPE_TTL
            or not re.fullmatch("[0-9a-f]{64}", policy["policy_revision"])
            or not re.fullmatch("[0-9a-f]{64}", policy["permitted_fingerprint"])
            or any(not isinstance(policy[k], list) for k in ("sources", "withdrawn", "blocked",
                                                             "permitted_claim_ids", "permitted_fact_ids"))
            or "claims" in policy["withheld_fact_ids"] or "claims" not in policy["permitted_fact_ids"]):
        raise _unavailable()
    blocked = set(actions._blocked_cards(graph["nodes"], policy))
    withdrawn = {entry["subject_id"] for entry in policy["withdrawn"]}
    denied = blocked | withdrawn | {entry.partition(":")[2] for entry in policy["blocked"]}
    eligible = (attached & set(policy["permitted_claim_ids"])) - denied
    if body.target_id in denied or body.claim_id not in eligible:
        raise _unavailable()
    allowed = {s["id"]: s["version"] for s in policy["sources"]
               if s["scope"] == "shareable" and s["id"] not in denied}
    anchors = []
    selected = None
    for key in sorted(eligible):
        current = _anchor(tx, bp, key, nodes[key], allowed)
        if current:
            anchors.append(current)
            if key == body.claim_id:
                selected = current
    if not selected and nodes[body.claim_id].get("sourceId"):
        raise _unavailable()
    receipt = hashlib.sha256(json.dumps([
        _VERSION, _REVIEW_POLICY, bp, branch_id, body.base_rev, body.target_id, body.claim_id,
        policy["policy_revision"], policy["permitted_fingerprint"],
        [(a.key, a.identity) for a in anchors],
    ], separators=(",", ":")).encode()).hexdigest()
    if body.expected_receipt is not None and body.expected_receipt != receipt:
        raise _unavailable()
    return Resolution(receipt, policy, allowed, tuple(anchors), selected)


def _run(tx, branch_id: str, body: Check) -> EvidenceCheck:
    resolution = _resolve(tx, branch_id, body)
    receipt, selected = resolution.receipt, resolution.selected
    if selected:
        status, items = _select(list(resolution.anchors), selected)
    else:
        status, items = "missing", [Reference(claim_id=body.claim_id, anchor="missing", basis="unreviewed",
                                            relation="insufficient", reason_code="anchor_missing")]
    question, reversal = _CHECKS[status]
    return EvidenceCheck(version=_VERSION, receipt=receipt, status=status, items=items, limits=[_LIMIT],
                         next_check=NextCheck(question=question, answerable_by="Process owner",
                                              answer_that_changes=reversal))


@router.post("/branches/{branch_id}/evidence-check")
def check_evidence(branch_id: str, body: Check, request: Request, response: Response) -> EvidenceCheck:
    response.headers["Cache-Control"] = "no-store"
    with request.app.state.database.connection() as tx:
        tx.execute("BEGIN")
        try:
            return _run(tx, branch_id, body)
        except (ApiProblem, sqlite3.Error, KeyError, TypeError, ValueError, AttributeError):
            # Never echo a blocked ID, stale title, quote, exception or denial path.
            raise _unavailable() from None
        finally:
            tx.execute("ROLLBACK")
