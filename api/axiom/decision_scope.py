"""One local inspection under a single pinned read. No provider or graph writes."""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import sqlite3
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Request
from pydantic import Field, TypeAdapter, field_validator, model_validator
from starlette.concurrency import run_in_threadpool

from . import case_reviews, envelope, evidence_check, grounding
from .case_receipt import Digest, Slot
from .errors import ApiProblem
from .schemas import StrictModel

router = APIRouter(prefix="/api/branches")
Id = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
Version = Annotated[int, Field(ge=1, le=1)]
Number = Annotated[int, Field(ge=0, le=2**53 - 1)]
Layer = Literal["as_known", "retrospective"]
Question = Literal["authority", "identity", "cause", "timing", "contents"]
Check = Literal["verify_authority", "match_identity", "compare_original", "check_receipt",
                "check_package", "resolve_conflict", "narrow_scope", "find_original"]
Reason = Literal["missing_record", "conflicting_records", "scope_mismatch", "authority_unresolved",
                 "incomplete", "insufficient"]
Missing = Literal["source", "identity", "authority", "acquired_at", "scope", "coverage",
                  "causality", "material_condition"]
Status = Literal["missing", "insufficient", "disputed", "out_of_scope", "located"]


class Scope(StrictModel):
    version: Version
    blueprint_id: Id
    base_rev: Number
    target_id: Id
    question_code: Question


class Prior(StrictModel):
    inspection_receipt: Digest
    expires_at: str = Field(pattern=r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")

    @field_validator("expires_at")
    @classmethod
    def _timestamp(cls, value):
        datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
        return value


class Span(StrictModel):
    source_id: Id
    version: int = Field(ge=1, le=2**53 - 1)
    sha256: Digest
    start: Number
    end: Number

    @model_validator(mode="after")
    def _ordered(self):
        if self.end <= self.start:
            raise ValueError("Empty range")
        return self

    def identity(self):
        return self.source_id, self.version, self.sha256, self.start, self.end


def _confirmed(value):
    if value is not True:
        raise ValueError("Require confirmation")
    return value


def _unique(values):
    if len(values) != len(set(values)):
        raise ValueError("Duplicate selection")
    return values


class ReviewedRange(Span):
    complete: bool
    _check = field_validator("complete")(_confirmed)


class RequestBase(Scope):
    confirm_local: bool
    prior: Prior | None
    _check = field_validator("confirm_local")(_confirmed)


class Private(RequestBase):
    kind: Literal["private_case"]
    mapping_receipt: Digest
    review_receipt: Digest
    layer: Layer
    selected_slots: list[Slot] = Field(max_length=3)
    _distinct = field_validator("selected_slots")(_unique)


class Attached(RequestBase):
    kind: Literal["attached_claim"]
    claim_id: Id
    expected_receipt: Digest
    reviewed_ranges: list[ReviewedRange] = Field(max_length=3)

    @field_validator("reviewed_ranges")
    @classmethod
    def _ranges(cls, values):
        _unique([v.identity() for v in values])
        if sum(v.end-v.start for v in values) > 12_000:
            raise ValueError("Over budget")
        return values


class PrivateRef(Span):
    role: Slot
    claim_id: None


class ClaimRef(Span):
    role: Literal["attached", "candidate"]
    claim_id: Id | None

    @model_validator(mode="after")
    def _role(self):
        if (self.role == "attached") != bool(self.claim_id):
            raise ValueError("Reference mismatch")
        return self


class Result(Scope, Prior):
    branch_id: Id
    purpose: Literal["inspect_local"]
    expected_receipt: Digest
    scope_digest: Digest
    evidence_status: Status
    missing_fields: list[Missing] = Field(max_length=8)
    check: Check
    stop_reason: Reason
    _distinct = field_validator("missing_fields")(_unique)


class PrivateResult(Result):
    kind: Literal["private_case"]
    layer: Layer
    claim_id: None
    refs: list[PrivateRef] = Field(max_length=3)


class AttachedResult(Result):
    kind: Literal["attached_claim"]
    layer: None
    claim_id: Id
    refs: list[ClaimRef] = Field(max_length=3)


REQUEST = TypeAdapter(Annotated[Private | Attached, Field(discriminator="kind")])
RESPONSE = TypeAdapter(Annotated[PrivateResult | AttachedResult, Field(discriminator="kind")])


def _stale():
    return ApiProblem(409, "inspection_unavailable", "Reopen the saved selection and check current permissions.")


def _invalid():
    return ApiProblem(422, "invalid_inspection", "Check the selected references and local confirmation.")


def _expiry(policy, bp, branch, rev, destination):
    now = envelope._now()
    issued = datetime.fromisoformat(policy["issued_at"])
    expires = datetime.fromisoformat(policy["expires_at"])
    if (policy["blueprint_id"] != bp or policy["branch_id"] != branch or policy["destination"] != destination
            or policy["branch_revision"] != rev or not issued <= now < expires
            or expires-issued != envelope.ENVELOPE_TTL
            or policy["generation_id"] != envelope._generation(bp, branch, rev, destination, policy["policy_revision"])):
        raise _stale()
    return expires


# Visibility only. Never infer availability from an event, calculate timeline
# deltas or let an unknown/future role enter the question policy.
_AMBIGUOUS = re.compile(
    r"\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})\b|"
    r"\b(?:UTC|GMT|Z|[ECMP][SD]T|[ECMP]T|[AP]\.?M\.?)\b|[+\u2212-]\s*\d{2}:?\d{2}\b|"
    r"\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)/", re.I)
_TIMED = {"requested", "assigned", "approval", "submitted", "receipt", "edited"}


def _conflicting_identity(line, record, revision):
    # Mirror caseReceipt.conflictingIdentity. Preserve literal zero padding,
    # character case and subject/revision pairing; do not use lexical aliases.
    for identity in (record, revision):
        family = re.fullmatch(r"([a-zA-Z]+)[0-9]+", identity)
        if family:
            for match in re.finditer(r"(?<!\w)([a-zA-Z]+)[0-9]+(?!\w)", line):
                if match[1].lower() == family[1].lower() and match[0] != identity:
                    return True
    return any((right == revision and left != record) or (left == record and right != revision)
               for left,right in re.findall(r"(?<![\w-])([\w-]+)/([\w-]+)",line))


def _visible(p, window, layer, role):
    choices = p["choices"]
    pick = choices["picks"].get(role)
    stamp = window["slots"].get(role)
    if (not pick or not stamp or stamp["basis"] != "same_day_minute" or not stamp["known_at"]
            or layer == "as_known" and stamp["known_at"] > window["as_of"]
            or pick["revision"] != choices["revision"]):
        raise _stale()
    line = p["source"]["text"][pick["start"]:pick["end"]]
    if _AMBIGUOUS.search(line) or _conflicting_identity(line, choices["record"], choices["revision"]):
        raise _stale()
    times = re.findall(r"(?<!\d)\d+:\d+", line)
    if role == "deadline" and (not times or times[0] != choices["cutoff"] or type(choices["inclusive"]) is not bool
                               or (re.match(r"^\s*\d\d:\d\d\s*\|", line) and times[0] > stamp["known_at"])):
        # A known policy may designate a future cutoff; a timestamped
        # observation cannot make a later event knowable by changing roles.
        raise _stale()
    if times:
        if re.search(r"\b[A-Za-z_]+/[A-Za-z_]+\b",line):
            raise _stale()
        if len(times) != 1 or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", times[0]):
            raise _stale()
        if role == "deadline":
            if not re.search(r"(?<![\w:+-])\d\d:\d\d(?![\w:+-])", line):
                raise _stale()
        elif times[0] > stamp["known_at"] or not re.match(r"^\s*\d\d:\d\d\s*\|", line):
            raise _stale()
    if role in _TIMED:
        fields = line.split("|", 2)
        if not times or len(fields) != 3 or not fields[1].strip() or not fields[2].strip():
            raise _stale()
    if role == "rule":
        at = window["as_of"]
        if stamp["applies"] == "event":
            _, at = _visible(p, window, layer, "approval")
        if (stamp["applies"] == "unknown" or not stamp["effective_from"] or stamp["effective_from"] > at
                or stamp["effective_until"] and at >= stamp["effective_until"]):
            raise _stale()
    return pick, times[0] if times else None


def _private(tx, branch, body):
    from . import claim_checks
    review, _, packet = case_reviews._load(tx, branch, body.base_rev, body.mapping_receipt)
    if (review["blueprint_id"] != body.blueprint_id or review["target_id"] != body.target_id
            or review["receipt"] != body.review_receipt or not review["window"]):
        raise _stale()
    policy = envelope.read_envelope(envelope._Pinned(tx), body.blueprint_id, "print", branch, local_only=True)
    expiry = _expiry(policy, body.blueprint_id, branch, body.base_rev, "print")
    refs = []
    for slot in body.selected_slots:
        pick, _ = _visible(packet, review["window"], body.layer, slot)
        refs.append(dict(source_id=packet["source_id"], version=1, sha256=packet["source_sha256"],
                         start=pick["start"], end=pick["end"], role=slot, claim_id=None))
    result = claim_checks.inspect_scope(question_code=body.question_code, target_id=body.target_id,
                                        private_roles=tuple(body.selected_slots))
    return result, refs, review["policy_binding"], expiry


def _extra(tx, bp, allowed, span):
    from . import retrieval_discovery as rd
    key, version, digest, a, b = span.identity()
    if allowed.get(key) != version:
        raise _stale()
    source = tx.execute(
        """SELECT s.source_text, s.applicable_period FROM sources s
           WHERE s.blueprint_id=? AND s.id=? AND s.version=? AND s.sha256=?
             AND s.share_scope='shareable' AND s.source_type<>'case_record'
             AND NOT EXISTS (SELECT 1 FROM sources n WHERE n.blueprint_id=s.blueprint_id
                             AND n.source_key=s.source_key AND n.version>s.version)""",
        (bp, key, version, digest),
    ).fetchone()
    if not source:
        raise _stale()
    text = source["source_text"]
    if not evidence_check._complete_range(text, a, b):
        raise _invalid()
    quote = text[a:b]
    status, bound = grounding.verify_candidate({(key, "extra"): grounding.Excerpt(text, a, b)}, key, "extra", quote)
    if status != "matched" or not bound or bound.source_hash != digest:
        raise _invalid()
    # A human-selected passage without a matching structured review remains
    # unscoped. Proximity or lexical similarity cannot turn it into support.
    return rd.Candidate(*span.identity(), quote, None, ("",)*5, source["applicable_period"] or "", "unresolved")


def _attached(tx, branch, body):
    from . import claim_checks, retrieval_discovery as rd
    bp = body.blueprint_id
    if tx.execute("SELECT 1 FROM case_intakes WHERE blueprint_id=?", (bp,)).fetchone():
        raise _stale()
    resolved = evidence_check._resolve(tx, branch, evidence_check.Check(
        base_rev=body.base_rev, target_id=body.target_id, claim_id=body.claim_id, expected_receipt=body.expected_receipt))
    expiry = _expiry(resolved.policy, bp, branch, body.base_rev, "provider")
    rows = [rd.Candidate(*a.identity, a.quote, a.key, a.scope, a.period, a.review, complete=a.complete, material=True) for a in resolved.anchors]
    known = {r.identity for r in rows}
    for span in body.reviewed_ranges:
        if span.identity() in known:
            raise _invalid()
        rows.append(_extra(tx, bp, resolved.allowed, span))
    candidates = None
    refs = []
    if resolved.selected:
        scope = rd.ResolvedScope(body.claim_id, resolved.selected.scope, frozenset(r.identity for r in rows))
        candidates = rd.select_candidates(scope, tuple(rows), resolved.selected.quote)
        for item in candidates.items:
            if item not in rows:
                raise _stale()
            refs.append(dict(source_id=item.source_id, version=item.version, sha256=item.sha256,
                             start=item.start, end=item.end, claim_id=item.claim_id,
                             role="attached" if item.claim_id else "candidate"))
    elif body.reviewed_ranges:
        raise _invalid()
    result = claim_checks.inspect_scope(question_code=body.question_code, target_id=body.target_id,
                                        candidates=candidates)
    binding = envelope._digest([resolved.receipt, resolved.policy["generation_id"],
                                resolved.policy["permitted_fingerprint"], candidates.digest if candidates else None])
    return result, refs, binding, expiry


def inspect(tx, key, branch, body):
    row = tx.execute(
        """SELECT b.graph_json FROM branches b LEFT JOIN studio_imports s ON b.blueprint_id=s.blueprint_id
        WHERE b.id=? AND b.blueprint_id=? AND b.rev=? AND json_extract(s.metadata_json,'$.practice') IS NULL""",
        (branch, body.blueprint_id, body.base_rev),
    ).fetchone()
    if not row:
        raise _stale()
    epoch = tx.execute("SELECT max(rowid) FROM withdrawals WHERE blueprint_id=?", (body.blueprint_id,)).fetchone()[0]
    private = isinstance(body, Private)
    check, refs, binding, expiry = (_private if private else _attached)(tx, branch, body)
    # A new policy read may be fresher. It can veto, never renew, an old inspection.
    if body.prior:
        original = datetime.fromisoformat(body.prior.expires_at)
        if original > expiry:
            raise _stale()
        expiry = original
    if not envelope._now() < expiry:
        raise _stale()
    scope = envelope._digest(["decision-inspection/1", "claim-checks/1", "inspection-order/2",
                               branch, body.model_dump(exclude={"prior"}), epoch,
                               hashlib.sha256(row["graph_json"].encode()).hexdigest(), binding])
    fields = dict(version=1, kind=body.kind, branch_id=branch, blueprint_id=body.blueprint_id, purpose="inspect_local",
                  base_rev=body.base_rev, target_id=body.target_id, question_code=body.question_code,
                  claim_id=None if private else body.claim_id, layer=body.layer if private else None,
                  expected_receipt=body.review_receipt if private else body.expected_receipt,
                  scope_digest=scope, expires_at=envelope._stamp(expiry), evidence_status=check.evidence_status,
                  missing_fields=list(check.missing_fields), check=check.check, stop_reason=check.stop_reason, refs=refs)
    token = hmac.digest(key, envelope._digest(fields).encode("ascii"), "sha256").hex()
    if body.prior and not hmac.compare_digest(token, body.prior.inspection_receipt):
        raise _stale()
    return RESPONSE.validate_python({**fields, "inspection_receipt": token})


def _pinned(state, branch, body):
    if not state.inspection_enabled:
        raise ApiProblem(409, "inspection_disabled", "Local discovery is disabled.")
    try:
        with state.database.connection() as tx:
            tx.execute("BEGIN")
            try:
                return inspect(tx, state.inspection_key, branch, body)
            finally:
                tx.execute("ROLLBACK")
    except sqlite3.OperationalError as exc:
        if getattr(exc, "sqlite_errorcode", None) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            raise ApiProblem(503, "inspection_busy", "The notebook is busy. Try again later.") from None
        raise _stale() from None
    except ApiProblem as exc:
        if exc.code == "invalid_inspection":
            raise
        raise _stale() from None
    except (sqlite3.Error, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        raise _stale() from None


@router.post("/{branch_id}/inspect-decision")
async def inspect_decision(branch_id: str, request: Request) -> PrivateResult | AttachedResult:
    if request.query_params or request.headers.get("content-type", "").split(";")[0].lower() != "application/json":
        raise _invalid()
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw)+len(chunk)>16_384:
            raise _invalid()
        raw.extend(chunk)
    try:
        body = REQUEST.validate_python(json.loads(raw.decode("utf8"), object_pairs_hook=case_reviews._unique))
    except (ValueError, RecursionError):
        raise _invalid() from None
    return await run_in_threadpool(_pinned, request.app.state, branch_id, body)
