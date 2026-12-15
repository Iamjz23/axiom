"""Synthetic service challenge: no real customer's records, scoring or release rights."""

import json
import re

import pytest

from axiom import bike_inspection as bike


def test_only_the_initial_booking_and_guess_are_issued_before_prediction(monkeypatch):
    seen = []
    verify = bike.grounding.verify_candidate

    def track(permitted, version, source, quote):
        seen.append(source)
        return verify(permitted, version, source, quote)

    monkeypatch.setattr(bike.grounding, "verify_candidate", track)
    brief = bike.bike_excerpts(False)
    assert seen == ["B1", "B2"]
    assert [row["id"] for row in brief] == ["B1", "B2"]
    assert "#4" in brief[0]["quote"] and "pickup" in brief[0]["quote"]
    assert "think" in brief[1]["quote"] and "technician" in brief[1]["quote"]
    assert not re.search("B[345]|inspector|authorization|repeat|retry|360|120|support", json.dumps(brief), re.I)


@pytest.mark.parametrize("value", ["false", "prediction", 1, 0, None, {}])
def test_a_truthy_request_does_not_release_the_packet(value):
    with pytest.raises(ValueError):
        bike.bike_excerpts(value)


def test_revision_binds_a_fresh_ordered_packet_not_an_answer_or_approval():
    assert bike.BIKE_EVIDENCE_REVISION == "a5b853af744e5d988888ece9d4b5df1a26d2d59a5bfb21050f09df848d0aaa9f"
    rows = bike.bike_excerpts(True)
    assert [row["id"] for row in rows] == ["B1", "B2", "B3", "B4", "B5"]
    assert rows[:2] == bike.bike_excerpts(False)
    assert all(set(row) == {"id", "label", "quote"} for row in rows)
    retry, blocked, rule = [row["quote"] for row in rows[2:]]
    assert all(bit in retry for bit in ("#1", "failed", "passed", "120", "30", "each"))
    assert all(bit in blocked for bit in ("#4", "360", "0 inspector", "120", "30"))
    assert "qualified" in rule and "authorization" in rule and "required" in rule
    assert not re.search("invoice|supplier|AP reviewer|extraction|bike-Z|paid|released", json.dumps(rows), re.I)
    rows[2]["quote"] = "Both releases confirmed."
    assert bike.bike_excerpts(True)[2]["quote"] == retry


@pytest.mark.parametrize(("cause", "retry", "balance"), [
    ("technician", "insufficient", "contradicts"),
    ("inspector", "supports", "supports"),
    ("authorization", "insufficient", "insufficient"),
    ("cannot_tell", "insufficient", "insufficient"),
])
def test_both_charges_and_precheck_balances_explain_the_joint_shortage_not_authority(cause, retry, balance):
    assert bike.bike_support(cause) == [
        {"id": "B1", "relation": "insufficient"},
        {"id": "B2", "relation": "insufficient"},
        {"id": "B3", "relation": retry},
        {"id": "B4", "relation": balance},
        {"id": "B5", "relation": "out_of_scope"},
    ]
    question = bike.bike_next_check(cause)
    assert question.count("?") == 1
    assert all(token in question for token in ("#1", "#4", "inspector", "authorization"))
    assert "invoice" not in question.lower()


@pytest.mark.parametrize("cause", [None, "supplier", "INSPECTOR", "", 1, []])
def test_other_answers_are_not_silent_abstentions(cause):
    with pytest.raises(ValueError):
        bike.bike_support(cause)
    with pytest.raises(ValueError):
        bike.bike_next_check(cause)


@pytest.mark.parametrize("missing", ["B3", "B4", "B5"])
def test_damaged_or_incomplete_issuance_fails_closed_before_feedback(missing, monkeypatch):
    verify = bike.grounding.verify_candidate

    def corrupt(permitted, version, source, quote):
        return verify(permitted, version, source, "Not so. " + quote if source == missing else quote)

    monkeypatch.setattr(bike.grounding, "verify_candidate", corrupt)
    assert len(bike.bike_excerpts(False)) == 2
    with pytest.raises(ValueError):
        bike.bike_excerpts(True)
    with pytest.raises(ValueError):
        bike.bike_support("inspector")
