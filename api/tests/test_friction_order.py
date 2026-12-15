"""Order questions by whether the listed answers separate actions, not dollar magnitude."""

from pathlib import Path

import pytest

from test_friction_records import create_blueprint, create_record, make_client, record_payload


def _question(name, actions, minutes=5, weights=None, swing=1):
    answers = []
    for index, action in enumerate(actions):
        row = {"outcome": f"Answer {index + 1}", "changes_next_action": action}
        if weights is not None:
            row.update(probability_bps=weights[index], decision_swing_cents=swing)
        answers.append(row)
    return {
        "question": name,
        "answerer": "Shift lead",
        "evidence_cost_minutes": minutes,
        "loaded_rate_cents_per_hour": 6_000,
        "candidate_outcomes": answers,
        "next_action": "Check the record.",
    }


def test_compliance_first_then_action_split_without_priors_survives_reopen(tmp_path: Path):
    client = make_client(tmp_path)
    blueprint = create_blueprint(client)
    unchanged = _question("Volume?", ["Check log", "CHECK  LOG."], 1, [5000, 5000], 500_000)
    changes = _question("Intake or filing?", ["Check intake", "Check filing"], 30)
    packet = create_record(client, blueprint, record_payload(
        cost_category="compliance_hold", purchases=[unchanged, changes],
    ))
    legacy = packet["information_purchases"]
    assert [row["expected_value_cents"] for row in legacy] == [499_900, None]
    assert packet["decision_order"] == {
        "version": "decision-order/1",
        "authority_first": True,
        "entries": [
            {"legacy_rank": 2, "reason": "different_actions"},
            {"legacy_rank": 1, "reason": "same_action"},
        ],
    }
    assert legacy[1]["probability_status"] == "deferred"
    assert all(o["probability_bps"] is None for o in legacy[1]["candidate_outcomes"])
    url = f"/api/blueprints/{blueprint}/friction-records"
    for stored in (client.get(url).json()["items"][0], client.get(url + "/" + packet["id"]).json()):
        assert stored["decision_order"] == packet["decision_order"]
        assert stored["information_purchases"] == legacy


@pytest.mark.parametrize(("actions", "weights", "reason"), [
    (["Ask owner"], None, "not_enough_outcomes"),
    (["Accept", "Reject"], [10_000, 0], "not_enough_outcomes"),
    (["Accept", "Accept", "Reject"], [5_000, 5_000, 0], "same_action"),
    ([" Hold", "hold "], None, "same_action"),
    (["Accept", None, "Reject"], None, "incomplete_actions"),
    (["Accept", "Reject", None], [9_999, 1, 0], "different_actions"),
    (["Accept", "Reject"], None, "different_actions"),
])
def test_do_not_infer_permission_or_counterfactuals_from_prose(tmp_path, actions, weights, reason):
    client = make_client(tmp_path)
    blueprint = create_blueprint(client)
    row = _question("Mandatory safety approval? Urgent compliance hold!", actions, weights=weights)
    packet = create_record(client, blueprint, record_payload(purchases=[row]))
    assert packet["decision_order"]["authority_first"] is False
    assert packet["decision_order"]["entries"] == [{"legacy_rank": 1, "reason": reason}]


def test_only_cost_and_stable_text_break_ties_not_money_or_presence_of_priors(tmp_path):
    client = make_client(tmp_path)
    blueprint = create_blueprint(client)
    purchases = [
        _question("B", ["Accept", "Reject"], 3, [5000, 5000], 100_000),
        _question("A", ["Accept", "Reject"], 3),
        _question("C", ["Accept", "Reject"], 1),
        _question("D", ["Reject", None], 1),
    ]
    for rows in (purchases, list(reversed(purchases))):
        result = create_record(client, blueprint, record_payload(purchases=rows))
        questions = {r["rank"]: r["question"] for r in result["information_purchases"]}
        assert [questions[r["legacy_rank"]] for r in result["decision_order"]["entries"]] == ["C", "A", "B", "D"]


def test_a_compliance_hold_needs_a_check_even_without_a_purchase(tmp_path):
    client = make_client(tmp_path)
    blueprint = create_blueprint(client)
    result = create_record(client, blueprint, record_payload(cost_category="compliance_hold", purchases=[]))
    assert result["decision_order"]["authority_first"] is True
    assert result["decision_order"]["entries"] == []


# V2 takes typed rival predictions, not prose or a dollar swing.
def test_v2_requires_delegation_only_for_an_operation():
    from axiom.friction import ActionQuestion, RivalAnswer, decision_order_v2

    answers = (RivalAnswer("present", "seen", "check_extraction", "reviewer", "intake"),
               RivalAnswer("absent", "missing", "check_applicability", "reviewer", "intake"))
    cause = ActionQuestion("compare_original", "reviewer", answers, 5)
    auth = ActionQuestion("verify_authority", "owner", (), None)
    assert decision_order_v2([cause, auth], authority_required=True) == ("verify_authority",)
    assert decision_order_v2([cause], authority_required=True) == ()
    assert decision_order_v2([auth, cause], authority_required=False) == ("compare_original",)


def test_v2_pairs_require_known_observations_and_different_action_role_or_target():
    from dataclasses import replace
    from axiom.friction import ActionQuestion, RivalAnswer, decision_order_v2

    a = RivalAnswer("one", "missing", "review", "reviewer", "intake", None)
    b = RivalAnswer("two", "seen", "review", "reviewer", "intake", 5000)
    c = RivalAnswer("three", "blank", "review", "owner", "intake")
    def q(key, *values, minutes=2):
        return ActionQuestion(key, "reviewer", values, minutes)
    rows = [q("same", a, b, minutes=0), q("impossible", a, replace(c, probability_bps=0)),
            q("unknown", a, replace(c, observation=None)), q("switch", a, replace(b, target="extraction")),
            q("more", a, b, c, minutes=20), q("second", a, c), q("uncosted", a, c, minutes=None),
            q("cheap", a, c, minutes=0), q("infeasible", a, replace(c, action=None))]
    ranked = ("more", "cheap", "second", "switch", "uncosted")
    assert decision_order_v2(rows, authority_required=False) == ranked
    assert decision_order_v2(reversed(rows), authority_required=False) == ranked
    with pytest.raises(ValueError):
        decision_order_v2([q("duplicate", a, replace(c, rival="one"))], authority_required=False)


@pytest.mark.parametrize("change", [{"action": "request_supplier"}, {"role": "owner"}, {"target": "other"}])
def test_v2_one_observation_must_have_one_next_action_for_every_possible_rival(change):
    from dataclasses import replace
    from axiom.friction import ActionQuestion, RivalAnswer, decision_order_v2

    a = RivalAnswer("one", "A", "check_extraction", "reviewer", "intake")
    b = RivalAnswer("two", "B", "check_lookup", "reviewer", "intake")
    third = replace(a, rival="three", **change)
    valid = ActionQuestion("cheap", "reviewer", (a, b), 1)
    ambiguous = ActionQuestion("ambiguous", "reviewer", (a, third, b), 2)
    for answers in (ambiguous.answers, tuple(reversed(ambiguous.answers))):
        assert decision_order_v2([replace(ambiguous, answers=answers), valid], authority_required=False) == ("cheap",)
    impossible = replace(ambiguous, answers=(a, replace(third, probability_bps=0), b))
    repeated = replace(ambiguous, answers=(a, replace(a, rival="three"), b))
    assert decision_order_v2([valid, impossible], authority_required=False) == ("cheap", "ambiguous")
    assert decision_order_v2([valid, repeated], authority_required=False) == ("ambiguous", "cheap")
