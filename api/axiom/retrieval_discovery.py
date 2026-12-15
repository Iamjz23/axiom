"""Local retrieval over an already-authorized snapshot, never a source resolver.

The controller constructs the allowed ranges in a pinned read transaction. No
private timeline text, user query, provider envelope or database enters here.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
import hashlib
import json
import re
import unicodedata

Scope5 = tuple[str, str, str, str, str]  # subject, period, units, eligibility, direction
Identity = tuple[str, int, str, int, int]


@dataclass(frozen=True)
class ResolvedScope:
    selected_claim: str
    scope: Scope5
    permitted: frozenset[Identity]
    layer: str = "retrospective"
    decision_at: datetime | None = None
    operation: str | None = None
    jurisdiction: str | None = None


@dataclass(frozen=True)
class Candidate:
    source_id: str
    version: int
    sha256: str
    start: int
    end: int
    quote: str = field(repr=False)
    claim_id: str | None
    scope: Scope5
    period: str
    review: str
    origin: str | None = None
    complete: bool = True
    material: bool = True
    known_at: datetime | None = None
    basis: str = "utc"
    effective_from: datetime | None = None
    effective_until: datetime | None = None
    operation: str | None = None
    jurisdiction: str | None = None

    @property
    def identity(self) -> Identity:
        return self.source_id, self.version, self.sha256, self.start, self.end


@dataclass(frozen=True)
class CandidateSet:
    items: tuple[Candidate, ...]
    digest: str
    complete: bool
    conflict: bool
    adverse: bool
    scope_missing: bool
    out_of_scope: bool


def _tokens(text: str) -> set[str]:
    # Whole words / intact Han runs only. Lexical folding never changes an ID.
    normalized = unicodedata.normalize("NFKC", text).casefold()
    return set(re.findall(r"[\u3400-\u4dbf\u4e00-\u9fff]+|[^\W_\u3400-\u4dbf\u4e00-\u9fff]+", normalized))


def _score(item: Candidate, query: str) -> int:
    words, wanted = _tokens(item.quote), _tokens(query)
    if item.scope[3] == "AP":
        for group in (words, wanted):
            if {"product", "owner"} <= group:
                group.discard("po")
            elif {"purchase", "order"} <= group:
                group.add("po")
            if {"accounts", "payable"} <= group:
                group.add("ap")
    return len(words & wanted)


def _utc(t: datetime | None) -> bool:
    return isinstance(t, datetime) and t.utcoffset() == timedelta(0)


def _eligible(scope: ResolvedScope, item: Candidate) -> bool:
    if item.identity not in scope.permitted or scope.layer not in ("as_known", "retrospective"):
        return False
    at = scope.decision_at
    if scope.layer == "as_known" and not (
        item.basis == "utc" and _utc(at) and _utc(item.known_at) and item.known_at <= at
    ):
        return False
    for t in (item.effective_from, item.effective_until):
        if t is not None and (not _utc(at) or not _utc(t)):
            return False
    return ((item.effective_from is None or item.effective_from <= at) and
            (item.effective_until is None or at < item.effective_until))


def _complete_scope(fields: Scope5) -> bool:
    return len(fields) == 5 and all(isinstance(v, str) and v.strip() for v in fields)


def _scope_state(scope: ResolvedScope, item: Candidate) -> str:
    if len(scope.scope) != 5 or len(item.scope) != 5:
        return "missing"
    dimensions: list[tuple[str | None, str | None]] = list(zip(scope.scope, item.scope))
    if item.period:
        dimensions.append((scope.scope[1], item.period))
    for expected, actual in ((scope.operation, item.operation), (scope.jurisdiction, item.jurisdiction)):
        # A qualifier on only one side cannot support the broader assertion.
        if expected is not None or actual is not None:
            dimensions.append((expected, actual))
    missing = False
    for expected, actual in dimensions:
        if not expected or not expected.strip() or not actual or not actual.strip():
            missing = True
        elif expected != actual:
            return "different"  # A known mismatch outranks an unrelated gap.
    return "missing" if missing else "applies"


def _fingerprint(c: Candidate) -> tuple:
    return (c.identity, c.claim_id, hashlib.sha256(c.quote.encode()).hexdigest(),
            c.scope, c.period, c.review, c.origin, c.complete, c.material, c.basis, c.operation, c.jurisdiction,
            *(t.isoformat() if t else None for t in (c.known_at, c.effective_from, c.effective_until)))


def select_candidates(scope: ResolvedScope, allowed_ranges: tuple[Candidate, ...], query: str) -> CandidateSet:
    # Stale, denied and too-late observations affect neither rank nor diagnostics.
    rows = sorted((c for c in allowed_ranges if _eligible(scope, c)),
                  key=lambda c: (c.identity, c.claim_id or "", c.review))
    states = [_scope_state(scope, c) for c in rows]
    selected = [c for c in rows if c.claim_id == scope.selected_claim]
    missing = "missing" in states
    different = "different" in states
    digest = hashlib.sha256(json.dumps([
        "discovery/1", "aliases/ap-1", scope.selected_claim, scope.scope, scope.layer, scope.operation, scope.jurisdiction,
        scope.decision_at.isoformat() if scope.decision_at else None,
        hashlib.sha256(query.encode()).hexdigest(), [_fingerprint(c) for c in rows],
    ], separators=(",", ":")).encode()).hexdigest()
    if not selected:
        # Empty allowlist or no eligible original is missing, not a clipped packet.
        return CandidateSet((), digest, True, False, False, False, False)
    if len(selected) != 1 or _scope_state(scope, selected[0]) == "different":
        return CandidateSet((), digest, False, False, False, missing, different)

    ranked = []
    judgments: dict[tuple, set[str]] = {}
    essential = set()
    for row, status in zip(rows, states):
        if status == "different":
            continue
        if (row.complete is not True or not row.quote.strip() or len(row.quote) > 12_000 or
                row.end - row.start != len(row.quote) or row.start < 0):
            return CandidateSet((), digest, False, False, False, missing, different)
        # Same-origin copies of the same condition do not add votes. Preserve
        # opposing reviews of the very same quotation as distinct records.
        group = ((row.origin, row.version) if row.origin else None, row.scope, row.quote)
        opinion = row.review if status == "applies" else "unresolved"
        if opinion in ("supported", "contradicted"):
            judgments.setdefault(group, set()).add(opinion)
        signature = (group, opinion)
        if row.material:
            essential.add(signature)
        score = _score(row, query) if status == "applies" else 0
        priority = (row is not selected[0], opinion != "contradicted", not row.material,
                    status != "applies", -score, row.identity, row.claim_id or "")
        ranked.append((priority, signature, row))

    issued: list[Candidate] = []
    seen = set()
    for _, signature, row in sorted(ranked, key=lambda r: r[0]):
        if signature not in seen and len(issued) < 3:
            issued.append(row)
            seen.add(signature)
    if sum(len(row.quote) for row in issued) > 12_000:
        return CandidateSet((), digest, False, False, False, missing, different)
    conflict = any(len(v) > 1 for v in judgments.values())
    adverse = any("contradicted" in v for v in judgments.values())
    return CandidateSet(tuple(issued), digest, essential <= seen, conflict, adverse, missing, different)
