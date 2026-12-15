"""Atomic, typed checks. A located quotation is not a fact or authority."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from . import retrieval_discovery as rd
from .friction import ActionQuestion, RivalAnswer, decision_order_v2


@dataclass(frozen=True)
class Proposition:
    subject: str
    predicate: str
    value: str | bool | int | None
    unit: str
    polarity: bool = True
    modality: Literal["reported", "observed", "measured", "causal", "authority"] = "observed"
    conditions: tuple[str, ...] = ()


@dataclass(frozen=True)
class Observation:
    ref: rd.Candidate
    fact: Proposition
    explicit: bool = True
    unique_anchor: bool = True


@dataclass(frozen=True)
class AtomicResult:
    support: str
    references: tuple[rd.Identity, ...]
    independent_origins: int
    reason: str
    authority: str = "unresolved"
    causality: str = "unresolved"


def check_claim(scope: rd.ResolvedScope, proposition: Proposition,
                evidence: tuple[Observation, ...]) -> AtomicResult:
    """Check one literal assertion, not a diagnosis extracted from prose.

    Version 1 has neither a delegation verifier nor a causal identification
    contract. Even a matching review does not supply either one.
    """
    p = proposition
    if (not rd._complete_scope(scope.scope) or
            not all(isinstance(v, str) and v.strip() for v in (p.subject, p.unit, p.predicate, *p.conditions)) or
            type(p.value) not in (str, int, bool) or isinstance(p.value, str) and not p.value.strip()):
        return AtomicResult("insufficient", (), 0, "missing_dimension")
    if (p.subject, p.unit) != (scope.scope[0], scope.scope[2]):
        return AtomicResult("out_of_scope", (), 0, "scope_mismatch")
    if p.modality not in ("observed", "measured", "reported"):
        return AtomicResult("insufficient", (), 0, "unsupported_implication")
    supporting, opposing, origins = set(), set(), set()
    for observation in evidence:
        ref, fact = observation.ref, observation.fact
        if (not rd._eligible(scope, ref) or rd._scope_state(scope, ref) != "applies" or
                not observation.explicit or not observation.unique_anchor or not ref.complete or
                not ref.quote.strip() or ref.end - ref.start != len(ref.quote)):
            continue
        if ((fact.subject, fact.unit, fact.predicate, fact.modality, fact.conditions) !=
                (p.subject, p.unit, p.predicate, p.modality, p.conditions) or
                type(fact.value) is not type(p.value)):
            continue
        if fact.value != p.value:
            # A different non-Boolean value need not be mutually exclusive.
            if type(p.value) is not bool:
                continue
            agrees = fact.polarity != p.polarity
        else:
            agrees = fact.polarity == p.polarity
        (supporting if agrees else opposing).add(ref.identity)
        if agrees and ref.origin:
            origins.add(ref.origin)
    refs = tuple(sorted(supporting | opposing))
    if opposing:
        return AtomicResult("disputed" if supporting else "contradicts", refs, len(origins), "opposed_literal")
    if supporting:
        return AtomicResult("supports", refs, len(origins), "literal_only")
    return AtomicResult("insufficient", (), 0, "no_applicable_observation")


@dataclass(frozen=True)
class CheckResult:
    evidence_status: str
    missing_fields: tuple[str, ...]
    check: str
    stop_reason: str


# The UI presents the matching closed templates. No outcome assigns a right
# to operate or predicts savings. No evidence cost has been measured here.
_CHECKS = {
    "verify_authority": ("owner", "check_scope", "hold_for_delegation"),
    "match_identity": ("operator", "review_revision", "request_current_record"),
    "compare_original": ("reviewer", "check_lookup_input", "check_original_requirement"),
    "check_receipt": ("operator", "compare_cutoff", "request_receipt"),
    "check_package": ("operator", "compare_lines", "request_manifest"),
    "resolve_conflict": ("reviewer", "reconcile_records", "separate_scopes"),
    "narrow_scope": ("reviewer", "recheck_conditions", "withhold_recommendation"),
    "find_original": ("operator", "verify_origin", "record_gap"),
}


def _question(key: str, target: str) -> ActionQuestion:
    role, yes, no = _CHECKS[key]
    return ActionQuestion(key, role, (RivalAnswer("present", "yes", yes, role, target),
                                     RivalAnswer("absent", "no", no, role, target)))


def inspect_scope(*, question_code: str, target_id: str,
                  candidates: rd.CandidateSet | None = None, private_roles: tuple[str, ...] = ()) -> CheckResult:
    """Classify permission-checked references. A private pick is testimony;
    an attached review is an opinion. Neither alone admits an atomic fact."""
    if not target_id or (candidates is not None and private_roles):
        raise ValueError("Expected one inspection basis.")
    check, field = {
        "authority": ("verify_authority", "authority"),
        "cause": ("compare_original", "causality"),
        "timing": ("check_receipt", "acquired_at"),
        "contents": ("check_package", "coverage"),
        "identity": ("match_identity", "identity"),
    }[question_code]
    status, stop = "insufficient", "insufficient"
    if candidates is not None:
        if candidates.out_of_scope and not candidates.items:
            check, field, status, stop = "match_identity", "scope", "out_of_scope", "scope_mismatch"
        elif not candidates.complete:
            check, field, stop = "narrow_scope", "material_condition", "incomplete"
            if candidates.conflict or candidates.adverse:
                status = "disputed"
        elif not candidates.items:
            check, field, status, stop = "find_original", "source", "missing", "missing_record"
        elif candidates.conflict or candidates.adverse:
            check, status, stop = "resolve_conflict", "disputed", "conflicting_records"
        elif candidates.scope_missing:
            check, field, stop = "match_identity", "scope", "scope_mismatch"
        else:
            status = "located"
    elif not private_roles:
        check, field, status, stop = "find_original", "source", "missing", "missing_record"
    elif (question_code == "timing" and not {"receipt", "deadline"} <= set(private_roles) or
          question_code == "contents" and not {"requirements", "contents"} <= set(private_roles)):
        field, stop = "source", "missing_record"
    elif question_code == "timing":
        # Both links now exist; ask about identity instead of requesting the receipt again.
        check, field = "match_identity", "identity"

    operational = question_code == "authority"
    questions = [_question(k, target_id) for k in dict.fromkeys((check, "verify_authority"))]
    chosen = decision_order_v2(questions, authority_required=operational)[0]
    if operational:
        return CheckResult(status, tuple(dict.fromkeys(("authority", field))), chosen, "authority_unresolved")
    return CheckResult(status, (field,), chosen, stop)
