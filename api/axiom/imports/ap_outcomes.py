"""One invoice ledger, one policy, one closed window. No payment logic.

The importer calls rows eligible for monetary aggregation. That flag says
nothing about AP eligibility. Only the invoice's explicit event can do that.
Missing observations stay unknown. We inspect only a deliberately narrow
one-decision-per-invoice profile; no inferred transitions or timestamp sorting.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime

from .rows import DUPLICATE, ELIGIBLE, ParsedRow

ISO = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})", re.ASCII)
CODES = {
    "ELIGIBLE", "EXCLUDED", "OPEN_AT_CUTOFF", "CLEARED_AT_CUTOFF",
    "PROOF_PRESENT", "PROOF_MISSING", "APPROVED", "ADVANCED", "NOT_ADVANCED",
}


def instant(text: str) -> datetime:
    """Require an unambiguous instant, never a server-locale interpretation."""
    if not ISO.fullmatch(text) or text.endswith("-00:00"):
        raise ValueError("Missing or unknown offset.")
    if not text.endswith("Z") and int(text[-2:]) >= 60:
        raise ValueError("Invalid offset.")
    return datetime.fromisoformat(text)


@dataclass(frozen=True)
class Window:
    start: datetime
    cutoff: datetime
    required_role: str


@dataclass(frozen=True)
class Invoice:
    membership: tuple[bool, datetime] | None
    still_open: bool | None
    advanced: bool | None
    missing_proof: bool | None
    authority_unknown: bool
    issues: tuple[str, ...]
    lines: tuple[int, ...]

    @property
    def stop(self) -> bool:
        return self.missing_proof is True or (
            self.advanced is True and self.membership is not None and not self.membership[0]
        )


def _invoice(rows: list[ParsedRow], window: Window) -> Invoice:
    issues = []
    grouped = defaultdict(list)
    for row in rows:
        grouped[row.activity].append(row)
    if any(code not in CODES for code in grouped):
        issues.append("Unrecognized or missing event")

    def one(*codes: str) -> ParsedRow | None:
        matches = [row for code in codes for row in grouped[code]]
        if len(matches) != 1:
            return None
        row = matches[0]
        try:
            when = instant(row.raw.get("at") or "")
        except ValueError:
            return None
        if (not row.role or row.disposition != ELIGIBLE or row.timestamp != when
                or not window.start <= when <= window.cutoff):
            return None
        return row

    member = one("ELIGIBLE", "EXCLUDED")
    membership = (member.activity == "ELIGIBLE", member.timestamp) if member else None
    if not member:
        issues.append("Need one dated eligibility decision")
    snapshot = one("OPEN_AT_CUTOFF", "CLEARED_AT_CUTOFF")
    still_open = None
    if not member or membership[0]:
        if snapshot and snapshot.timestamp == window.cutoff:
            still_open = snapshot.activity == "OPEN_AT_CUTOFF"
        else:
            issues.append("Need one state at the cutoff")
    elif grouped["OPEN_AT_CUTOFF"] or grouped["CLEARED_AT_CUTOFF"]:
        issues.append("Excluded invoice has a cutoff state")

    advancement = one("ADVANCED", "NOT_ADVANCED")
    advanced = None
    proof_missing = None
    authority_unknown = False
    if advancement and advancement.activity == "ADVANCED":
        advanced = True
        proof = one("PROOF_PRESENT", "PROOF_MISSING")
        # A tie, later event, repeated conflicting proof or silence is not
        # affirmative evidence of either observance or bypass.
        if proof and proof.timestamp < advancement.timestamp:
            proof_missing = proof.activity == "PROOF_MISSING"
        else:
            issues.append("Need one proof check before advance")
        approval = one("APPROVED")
        authority_unknown = not (
            approval and approval.role == window.required_role and approval.timestamp < advancement.timestamp
            and member and member.timestamp < approval.timestamp
        )
        if authority_unknown:
            issues.append("Approver role or approval order unverified")
        if membership and not membership[0]:
            issues.append("Excluded invoice advanced")
    elif advancement and advancement.timestamp == window.cutoff:
        advanced = False
    else:
        issues.append("Need one advance or a no-advance cutoff record")
    if any(not row.role or row.disposition != ELIGIBLE or not row.timestamp
           or not window.start <= row.timestamp <= window.cutoff for row in rows):
        issues.append("Incomplete event, role or timestamp outside the window")
    return Invoice(membership, still_open, advanced, proof_missing, authority_unknown,
                   tuple(issues), tuple(row.line for row in rows))


def _metric(confirmed: int, total: int, unknown: int, membership_unknown: bool) -> dict:
    return {
        "numerator": None if unknown or not total else confirmed,
        "denominator": None if membership_unknown else total,
        "confirmed": confirmed, "unknown": unknown,
    }


def summarize(parsed: list[ParsedRow], window: Window) -> tuple[dict, dict[str, Invoice]]:
    grouped = defaultdict(list)
    unassigned = duplicates = 0
    for row in parsed:
        if row.disposition == DUPLICATE:
            duplicates += 1
        elif not row.key or {"extra_columns", "missing_columns"}.intersection(row.reasons):
            unassigned += 1
        else:
            grouped[row.key].append(row)
    cases = {key: _invoice(rows, window) for key, rows in grouped.items()}
    issues = Counter(issue for case in cases.values() for issue in case.issues)
    if unassigned:
        issues["Records without a reliable invoice or column alignment"] = unassigned
    unknown_members = sum(c.membership is None for c in cases.values())
    eligible = [c for c in cases.values() if c.membership and c.membership[0]]
    excluded = len(cases) - len(eligible) - unknown_members
    unknown_advances = sum(c.advanced is None for c in cases.values())
    advanced = [c for c in cases.values() if c.advanced]
    open_cases = _metric(
        sum(c.still_open is True for c in eligible), len(eligible),
        unknown_members + sum(c.still_open is None for c in eligible) + unassigned,
        bool(unknown_members or unassigned),
    )
    unsafe = _metric(
        sum(c.missing_proof is True for c in advanced), len(advanced),
        unknown_advances + sum(c.missing_proof is None for c in advanced) + unassigned,
        bool(unknown_advances or unassigned),
    )
    stop = any(c.stop for c in cases.values())
    witnesses = []
    # Only bounded, anonymous record locators leave this function. Put definite
    # controls first so an incomplete unrelated invoice never hides a stop.
    for ordinal, case in sorted(enumerate(cases.values(), 1), key=lambda pair: not pair[1].stop):
        reasons = ["Advanced without required proof"] if case.missing_proof else []
        reasons.extend(case.issues)
        if case.still_open and case.membership:
            reasons.append("Open at cutoff")
        if reasons:
            witnesses.append({"invoice": ordinal, "lines": case.lines[:12], "reasons": reasons})
        if len(witnesses) == 8:
            break
    return {
        "status": "stop" if stop else "unknown" if issues else "descriptive",
        "records": len(parsed), "unassigned_rows": unassigned, "duplicates": duplicates,
        "invoices": len(cases), "excluded": excluded,
        "authority_unknown": sum(c.authority_unknown for c in advanced),
        "open": open_cases, "unsafe": unsafe, "issues": dict(issues), "witnesses": witnesses,
    }, cases


def compare(current, reference) -> dict:
    """Matched trace differences, not an intervention effect or a winner."""
    left, a = current
    right, b = reference
    empty = {"newly_open": None, "newly_cleared": None, "same_advances": None}
    if a.keys() != b.keys() or any(a[k].membership != b[k].membership for k in a):
        return {**empty, "state": "different_cohort"}
    if left["status"] != "descriptive" or right["status"] != "descriptive" or not left["open"]["denominator"]:
        return {**empty, "state": "blocked"}
    opened = sum(a[k].still_open is True and b[k].still_open is False for k in a)
    cleared = sum(a[k].still_open is False and b[k].still_open is True for k in a)
    return {
        "state": "displaced" if opened else "matched",
        "newly_open": opened, "newly_cleared": cleared,
        "same_advances": all(a[k].advanced == b[k].advanced for k in a),
    }
