from dataclasses import replace
from datetime import UTC, datetime, timedelta
from itertools import permutations

import pytest
from axiom import retrieval_discovery as rd


ORIGINAL = ("H8", "2026-W02", "invoice", "AP", "inbound")
AT = datetime(2026, 1, 12, 12, tzinfo=UTC)


def candidate(key, text="PO on the invoice", **fields):
    row = rd.Candidate(key, 1, "a" * 64, 0, len(text), text, key, ORIGINAL, ORIGINAL[1], "supported")
    return replace(row, **fields)


def resolve(*candidates):
    return rd.ResolvedScope("selected", ORIGINAL, frozenset(c.identity for c in candidates))


def test_c17_all_permutations_keep_an_adverse_record_and_never_rank_denied_or_future_text(monkeypatch):
    mirrors = [candidate(k, origin="copy") for k in ("selected", "b", "c", "d")]
    adverse = candidate("other", "Intake field was blank.", review="contradicted")
    denied = candidate("secret", "DENIED")
    later = candidate("later", "LATER", known_at=AT + timedelta(seconds=1))
    permitted = [replace(c, known_at=AT) for c in [*mirrors, adverse]]
    scope = replace(resolve(*permitted, later), layer="as_known", decision_at=AT)
    seen = set()
    score = rd._score
    def spy(item, query):
        seen.add(item.quote)
        return score(item, query)
    monkeypatch.setattr(rd, "_score", spy)
    baseline = rd.select_candidates(scope, tuple(permitted), "PO")
    assert baseline.complete and baseline.adverse
    assert [c.claim_id for c in baseline.items] == ["selected", "other"]
    for rows in permutations(permitted):
        assert rd.select_candidates(scope, rows + (denied, later), "PO") == baseline
    assert seen == {"PO on the invoice", "Intake field was blank."}
    assert not rd.select_candidates(replace(scope, permitted=frozenset()), tuple(permitted), "PO").items


@pytest.mark.parametrize("wrong", ["H80", "H08", "h8", "Ｈ８"])
def test_exact_identifiers_before_lexical_normalization(wrong):
    first = candidate("selected")
    other = candidate("x", "H8 PO invoice", review="contradicted", scope=(wrong, *ORIGINAL[1:]))
    result = rd.select_candidates(resolve(first, other), (first, other), "H8 PO")
    assert result.items == (first,) and not result.adverse


def test_only_exact_permitted_offsets_version_and_hash_are_considered():
    a = candidate("selected")
    for changed in [replace(a, start=1), replace(a, end=1), replace(a, version=2), replace(a, sha256="f"*64)]:
        assert not rd.select_candidates(resolve(a), (changed,), "PO").items


def test_identity_period_and_effectivity_are_not_repaired_by_rank():
    first = candidate("selected", known_at=AT)
    scope = replace(resolve(first), layer="as_known", decision_at=AT)
    for wrong in [replace(first, known_at=None), replace(first, basis="unknown"),
                  replace(first, effective_from=AT + timedelta(seconds=1)),
                  replace(first, effective_until=AT), replace(first, period="other")]:
        result = rd.select_candidates(scope, (wrong,), "PO")
        assert not result.items
    assert rd.select_candidates(scope, (replace(first, effective_from=AT),), "PO").items
    assert rd.select_candidates(resolve(first), (replace(first, period="other"),), "PO").out_of_scope


def test_mirrors_cannot_add_support_or_hide_opposed_opinions():
    first = candidate("selected")
    same = candidate("copy")
    other = candidate("other", review="contradicted")
    result = rd.select_candidates(resolve(first, same, other), (first, same, other), "invoice")
    assert result.conflict and result.adverse and result.items == (first, other)
    independent = (replace(first, origin="one"), replace(same, origin="two"))
    assert len(rd.select_candidates(resolve(*independent), independent, "PO").items) == 2


def test_four_essential_conditions_or_clipped_unless_never_issue_complete_success():
    rows = tuple(candidate(i, "Condition "+i, material=True) for i in ("selected","A","B","C"))
    result = rd.select_candidates(resolve(*rows), rows, "condition")
    assert len(result.items) <= 3 and not result.complete
    for unfit in [candidate("selected","x"*12000+" unless approved"),
                  candidate("selected","Short excerpt", complete=False)]:
        result = rd.select_candidates(resolve(unfit), (unfit,), "unless")
        assert not result.complete and result.items == ()


def test_lexical_aliases_do_not_turn_longer_han_runs_or_product_owner_into_purchase_orders():
    assert rd._score(candidate("x","ＰＯ · ＡＰ"), "po ap") > 0
    assert rd._score(candidate("x","采购订单"), "采购订单") > 0
    assert rd._score(candidate("x","采购订单编号"), "采购订单") == 0
    assert rd._score(candidate("x","Product owner"), "PO") == 0
    assert rd._score(candidate("x","purchase order"), "PO") > 0
    assert rd._score(candidate("x","reçu"), "REÇU") > 0

def test_each_distinct_attachment_is_material_until_explicitly_released():
    rows = tuple(candidate(i, "Requirement "+i) for i in ("selected","A","B","C"))
    assert not rd.select_candidates(resolve(*rows), rows, "PO").complete
    optional = (*rows[:-1], replace(rows[-1], material=False))
    assert rd.select_candidates(resolve(*optional), optional, "PO").complete


def test_ambiguous_po_alias_and_explicitly_different_operation_cannot_control():
    assert rd._score(candidate("x", "PO (Product Owner)"), "PO") == 0
    first = candidate("selected", operation="release", jurisdiction="ON")
    second = candidate("other", operation="routing", jurisdiction="ON", review="contradicted")
    third = candidate("third", operation="release", jurisdiction="QC", review="contradicted")
    s = replace(resolve(first,second,third), operation="release", jurisdiction="ON")
    r = rd.select_candidates(s, (first, second, third), "PO")
    assert not r.adverse and r.items == (first,)
    missing = rd.select_candidates(s, (replace(first, jurisdiction=None),), "PO")
    assert missing.scope_missing


def test_an_invalid_or_out_of_scope_query_never_masks_applicable_conflicts():
    a, b, c = candidate("selected"), candidate("b"), candidate("c", review="contradicted")
    rows = (replace(a,scope=tuple([""]*5)), b, c)
    sparse = replace(resolve(*rows),scope=rows[0].scope)
    result = rd.select_candidates(sparse, rows, "PO")
    assert result.scope_missing and not result.adverse
    # Same case, not an opportunity to change the preceding question silently.
    assert rd.select_candidates(resolve(a), (a,), "PO").digest != rd.select_candidates(resolve(a), (a,), "AP").digest


def test_missing_qualifier_or_short_scope_never_scores_as_applicable(monkeypatch):
    first = candidate("selected", review="contradicted")
    monkeypatch.setattr(rd, "_score", lambda *_: pytest.fail("ranked a record with unresolved scope"))
    for row in (replace(first, jurisdiction="ON"), replace(first, operation="release"),
                replace(first, scope=ORIGINAL[:1]), replace(first, scope=(*ORIGINAL[:4], " "))):
        result = rd.select_candidates(resolve(first), (row,), "PO")
        assert result.scope_missing and not result.adverse
    assert rd.select_candidates(replace(resolve(first), scope=ORIGINAL[:1]), (first,), "PO").scope_missing


def test_known_mismatch_still_excludes_a_record_with_another_dimension_missing():
    first = candidate("selected")
    wrong_id = candidate("id", scope=("H80", *ORIGINAL[1:4], ""))
    wrong_region = candidate("region", jurisdiction="QC")
    scope = replace(resolve(first, wrong_id, wrong_region), jurisdiction="ON", operation="release")
    first = replace(first, jurisdiction="ON", operation="release")
    result = rd.select_candidates(scope, (first, wrong_id, wrong_region), "PO")
    assert result.items == (first,) and result.out_of_scope and not result.scope_missing
