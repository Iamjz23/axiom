"""The AP practice packet is a synthetic exercise, never a customer evidence search."""

import json
import re

import pytest

from axiom import inspection
from axiom.grounding import Excerpt


def test_prediction_does_not_even_rank_unreleased_material(monkeypatch):
    ranked = []
    original = inspection.retrieval.rank_spans

    def record(rows, query):
        ranked.extend(rows)
        return original(rows, query)

    monkeypatch.setattr(inspection.retrieval, "rank_spans", record)
    brief = inspection.ap_excerpts(revealed=False)
    assert [row["id"] for row in brief] == ["E1", "E2"]
    assert [row["excerpt_id"] for row in ranked] == ["E1", "E2"]
    assert "Friday" in brief[0]["quote"] and "match" in brief[0]["quote"]
    assert "I think" in brief[1]["quote"] and "supplier" in brief[1]["quote"]
    assert all(set(row) == {"id", "label", "quote"} for row in brief)
    assert not re.search(r"footer|extract|manual|contradict|supports|E[345]", json.dumps(brief), re.I)


@pytest.mark.parametrize("bad", ["false", "true", 1, None, {}])
def test_truthy_request_data_is_not_a_release_decision(bad):
    with pytest.raises(ValueError):
        inspection.ap_excerpts(bad)


def test_exact_issue_is_replayable_and_cannot_be_edited_by_a_consumer():
    # Changing the exercise intentionally invalidates prior session receipts.
    assert inspection.AP_EVIDENCE_REVISION == "15db4e060e279b4f18c76d8541336467e5041ba5800e4131450cec57cf624548"
    rows = inspection.ap_excerpts(True)
    assert rows[:2] == inspection.ap_excerpts(False)
    assert [item["id"] for item in rows] == ["E1", "E2", "E3", "E4", "E5"]
    assert "footer" in rows[2]["quote"].lower()
    assert "blank" in rows[3]["quote"].lower()
    assert "later" in rows[4]["quote"].lower()
    assert all(set(row) == {"id", "label", "quote"} for row in rows)
    rows[2]["quote"] = "The supplier omitted the PO."
    assert inspection.ap_excerpts(True)[2] != rows[2]
    relations = inspection.ap_support("supplier")
    relations[2]["relation"] = "supports"
    assert inspection.ap_support("supplier")[2]["relation"] == "contradicts"


@pytest.mark.parametrize(("cause", "footer", "extraction"), [
    ("supplier", "contradicts", "insufficient"),
    ("extraction", "supports", "supports"),
    ("lookup", "insufficient", "insufficient"),
    ("cannot_tell", "insufficient", "insufficient"),
])
def test_relations_are_to_the_specific_claim_at_intake(cause, footer, extraction):
    assert inspection.ap_support(cause) == [
        {"id": "E1", "relation": "insufficient"},
        {"id": "E2", "relation": "insufficient"},
        {"id": "E3", "relation": footer},
        {"id": "E4", "relation": extraction},
        {"id": "E5", "relation": "out_of_scope"},
    ]
    check = inspection.ap_next_check(cause)
    assert check.count("?") == 1 and "known-good" in check and "lookup" in check
    assert "PO" in check and "reviewer" in check


@pytest.mark.parametrize("bad", [None, "", "release", "EXTRACTION"])
def test_missing_or_unknown_answer_is_not_an_explicit_abstention(bad):
    with pytest.raises(ValueError):
        inspection.ap_support(bad)
    with pytest.raises(ValueError):
        inspection.ap_next_check(bad)


def _permit(item, text=None, version=None):
    value = item["quote"] if text is None else text
    key = (version or inspection.AP_EVIDENCE_REVISION, item["id"])
    return {key: Excerpt(value, 0, len(value))}


@pytest.mark.parametrize("id_index", [2, 3])
def test_extraction_hypothesis_needs_both_facts_not_one_or_the_other(id_index):
    selected = inspection.ap_excerpts(True)[id_index]
    available = inspection._retrieve(_permit(selected), "PO")
    assert inspection._relations("extraction", available) == [
        {"id": selected["id"], "relation": "insufficient"}
    ]
    assert not inspection._retrieve({}, "PO")  # No issued or still-permitted excerpts.


def test_forged_or_withdrawn_wrong_version_or_negative_quote_never_enters_ranking(monkeypatch):
    footer, extraction, lookup = inspection.ap_excerpts(True)[2:]
    original = inspection.retrieval.rank_spans

    def only_issued(rows, query):
        assert all(row["excerpt_id"] == "E4" for row in rows)
        return original(rows, query)

    monkeypatch.setattr(inspection.retrieval, "rank_spans", only_issued)
    for invalid in (
        {},  # withdrawn or private: not in the permitted set
        _permit(footer, version="previous"),
        _permit(footer, "The footer does not contain a PO."),
        _permit(footer, "The buyer paid cash for a PO."),
        _permit(footer, "Incorrect: " + footer["quote"]),
        _permit(footer, footer["quote"] * 2),
        _permit(footer, lookup["quote"]),
    ):
        rows = inspection._retrieve(invalid | _permit(extraction), "PO")
        assert [item.id for item in rows] == ["E4"]
        assert inspection._relations("extraction", rows)[0]["relation"] == "insufficient"


def test_retrieval_obeys_budget_and_exact_short_terms_not_unrelated_substrings():
    allowed = {}
    for row in reversed(inspection.ap_excerpts(True)):
        allowed.update(_permit(row))
    for query in ("PO", "po", "采购订单 / ＰＯ"):
        assert [row.id for row in inspection._retrieve(allowed, query)] == ["E1", "E2", "E3"]
    assert not inspection._retrieve(allowed, "postcard")
    assert not inspection._retrieve(allowed, "approval cash")


def test_missing_contrary_evidence_cannot_yield_a_partial_reveal_or_verdict(monkeypatch):
    original = inspection.retrieval.rank_spans

    def missing(rows, query):
        return [row for row in original(rows, query) if row["excerpt_id"] != "E3"]

    monkeypatch.setattr(inspection.retrieval, "rank_spans", missing)
    assert [item["id"] for item in inspection.ap_excerpts(False)] == ["E1", "E2"]
    with pytest.raises(ValueError, match="incomplete"):
        inspection.ap_excerpts(True)
    with pytest.raises(ValueError, match="incomplete"):
        inspection.ap_support("extraction")
