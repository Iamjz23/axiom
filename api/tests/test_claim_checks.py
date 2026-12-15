from dataclasses import replace
from datetime import UTC, datetime, timedelta

from axiom import claim_checks as cc, retrieval_discovery as rd


S = ("H8", "week", "invoice", "AP", "inbound")
T = datetime(2026, 1, 1, 12, tzinfo=UTC)


def anchor(key):
    return rd.Candidate(key, 1, "a"*64, 0, 9, "record "+key, key, S, "week", "unresolved",
                        known_at=T, origin=key)


def scope(*rows):
    return rd.ResolvedScope("e1", S, frozenset(r.identity for r in rows), "as_known", T)


def test_original_footer_refutes_omission_not_a_cause_or_permission():
    a, b, c, d = map(anchor, ["e1", "e2", "e3", "e4"])
    s = scope(a, b, c, d)
    flag = cc.Proposition("H8", "missing_po", True, "invoice", modality="reported")
    omitted = replace(flag, modality="observed")
    blank = replace(omitted, predicate="extracted_blank")
    original_lookup = replace(omitted, predicate="lookup_found")
    later = replace(d, known_at=T+timedelta(minutes=1))
    evidence = (cc.Observation(a, flag), cc.Observation(b, replace(omitted, polarity=False)),
                cc.Observation(c, blank), cc.Observation(later, original_lookup))
    assert cc.check_claim(s, flag, evidence).support == "supports"
    result = cc.check_claim(s, omitted, evidence)
    assert result.support == "contradicts" and result.references == (b.identity,)
    assert result.authority == "unresolved" and result.causality == "unresolved"
    assert cc.check_claim(s, omitted, evidence[:1]).support == "insufficient"
    assert cc.check_claim(s, blank, evidence).support == "supports"
    assert cc.check_claim(s, original_lookup, evidence).support == "insufficient"
    assert cc.check_claim(s, replace(blank, modality="causal"), evidence).support == "insufficient"


def test_provenance_scope_qualifications_contradictions_and_copies():
    a, b = anchor("e1"), anchor("e2")
    s = scope(a, b)
    p = cc.Proposition("H8", "approved", True, "invoice", conditions=("revised",))
    current = cc.Observation(a, p)
    for invalid in [replace(current, unique_anchor=False), replace(current, explicit=False),
                    replace(current, fact=replace(p, conditions=())),
                    replace(current, ref=replace(a, complete=False))]:
        assert cc.check_claim(s, p, (invalid,)).support == "insufficient"
    for wrong in [replace(p, subject="H80"), replace(p, unit="minute")]:
        assert cc.check_claim(s, wrong, (current,)).support == "out_of_scope"
    opposite = cc.Observation(b, replace(p, polarity=False))
    for pair in [(current, opposite), (opposite, current)]:
        assert cc.check_claim(s, p, pair).support == "disputed"
    copy = replace(current, ref=replace(b, origin=a.origin))
    assert cc.check_claim(s, p, (current, copy)).independent_origins == 1
    assert cc.check_claim(s, p, (replace(current, ref=replace(a, origin=None)),)).independent_origins == 0
    assert cc.check_claim(s, p, ()).support == "insufficient"


def test_two_approval_records_do_not_establish_authority():
    a, b = anchor("e1"), anchor("e2")
    p = cc.Proposition("H8", "approved", True, "invoice")
    result = cc.check_claim(scope(a,b), p, (cc.Observation(a,p), cc.Observation(b,p)))
    assert result.support == "supports" and result.authority == "unresolved"


def test_inspection_reports_one_diagnostic_check_not_universal_authority_or_inferred_absence():
    def inspect(question, roles=(), rows=None):
        return cc.inspect_scope(question_code=question, target_id="step", private_roles=roles, candidates=rows)
    assert inspect("cause").check == "find_original"
    assert inspect("authority", ("approval",)).check == "verify_authority"
    assert inspect("timing", ("submitted",)).check == "check_receipt"
    assert inspect("timing", ("submitted",)).stop_reason == "missing_record"
    assert inspect("contents", ("requirements",)).check == "check_package"
    assert inspect("cause", ("approval",)).check == "compare_original"
    a, b = anchor("e1"), replace(anchor("e2"), review="contradicted")
    rows = rd.select_candidates(scope(a,b), (a,b), "record")
    result = inspect("cause", rows=rows)
    assert result.evidence_status == "disputed" and result.check == "resolve_conflict"
    assert inspect("authority", rows=rows).check == "verify_authority"
    assert inspect("cause", rows=replace(rows, complete=False)).check == "narrow_scope"

def test_empty_authorized_set_does_not_claim_a_material_overflow():
    rows = rd.select_candidates(rd.ResolvedScope("x", S, frozenset()), (), "AP")
    missing = cc.inspect_scope(question_code="cause", target_id="node", candidates=rows)
    assert missing.evidence_status == "missing" and missing.check == "find_original"


def test_retains_material_disagreement_even_when_all_conditions_do_not_fit():
    a, b = anchor("e1"), replace(anchor("e2"), review="contradicted")
    rows = rd.select_candidates(scope(a,b), (a,b), "record")
    result = cc.inspect_scope(question_code="cause", target_id="node", candidates=replace(rows, complete=False))
    assert result.stop_reason == "incomplete" and result.evidence_status == "disputed"


def test_new_relevant_receipt_changes_check_without_claiming_delivery_or_authority():
    def timing(*roles):
        return cc.inspect_scope(question_code="timing", target_id="node", private_roles=roles)
    assert timing("submitted", "deadline").check == "check_receipt"
    assert timing("submitted", "receipt", "deadline").check == "match_identity"


def test_no_unqualified_support_from_restricted_records():
    a = anchor("e1")
    p = cc.Proposition("H8", "approved", True, "invoice")
    for restriction in ({"operation": "release"}, {"jurisdiction": "ON"}):
        restricted = replace(a, **restriction)
        requested = replace(scope(a), **restriction)
        assert cc.check_claim(scope(a), p, (cc.Observation(restricted, p),)).support == "insufficient"
        assert cc.check_claim(requested, p, (cc.Observation(a, p),)).support == "insufficient"
        assert cc.check_claim(requested, p, (cc.Observation(restricted, p),)).support == "supports"


def test_empty_typed_values_are_not_observations_but_zero_and_false_are():
    a = anchor("e1")
    for value in ("", " \t ", None, 0, False):
        p = cc.Proposition("H8", "count", value, "invoice")
        expected = "supports" if type(value) in (int, bool) else "insufficient"
        assert cc.check_claim(scope(a), p, (cc.Observation(a, p),)).support == expected


def test_short_scope_cannot_support_a_claim():
    a = anchor("e1")
    p = cc.Proposition("H8", "approved", True, "invoice")
    for malformed in (S[:1], S[:4], (*S[:4], "  ")):
        result = cc.check_claim(replace(scope(a), scope=malformed), p, (cc.Observation(a, p),))
        assert result.support == "insufficient" and not result.references
