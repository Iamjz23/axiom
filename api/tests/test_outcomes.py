"""M6.3: the private outcomes lookup.

A reviewed abstraction is indexed by mechanism, sector, cohort, unit, scale,
constraint and proof level; failed, inconclusive and favourable results are all
findable; only a reviewed pattern can seed a hypothesis; and what travels to
another company is the pattern and its local questions, never a price, a name,
a worker identity or a claim of achieved savings.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from axiom import outcomes, store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn


def make_db(tmp_path: Path) -> tuple[Database, str, str]:
    database = Database(tmp_path / "outcomes.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="AP outcomes", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    return database, created["blueprint"]["id"], created["branch_id"]


def trial(database, blueprint_id: str):
    return store.create_trial(
        database,
        blueprint_id,
        {
            "basis": "operator_replay",
            "owner_role": "AP lead",
            "question": "Does earlier receipt matching release more exceptions?",
            "eligible": "Duplicate-flag exceptions before the cutoff",
            "excluded": "",
            "sample_rule": "Next consecutive eligible cases",
            "prediction": "Clerk minutes fall; reviewer minutes rise.",
            "rival": "The supplier reply arrives after the cutoff.",
            "measures": ["released per week"],
            "stop_if": "Any unapproved release",
            "data_custodian": "AP systems owner",
        },
    )


def pattern_payload(**overrides):
    return {
        "title": "Prefilled evidence before the queue",
        "mechanism": "collect_earlier",
        "sector": "finance operations",
        "cohort": "duplicate-flag exceptions",
        "unit": "invoice exception",
        "scale": "ten cases per week",
        "constraint": "reviewer minutes",
        "proof_level": "observed",
        "outcome": "failed",
        "pattern": "Moving the receipt check before the queue saves reviewer time only when the receipt already exists.",
        "applicability_questions": [
            "Does the receipt exist before the exception is opened here?",
            "Is the reviewer pool the binding constraint?",
        ],
        "transferable": False,
        "limitations": "The trial ran on ten synthetic exceptions; it cannot show a saving at another scale.",
        **overrides,
    }


def test_patterns_are_indexed_and_retrievable_by_every_axis(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    source = trial(database, blueprint_id)
    failed = outcomes.create_pattern(
        database, blueprint_id, {**pattern_payload(), "trial_id": source["id"]}
    )
    favorable = outcomes.create_pattern(
        database,
        blueprint_id,
        {
            **pattern_payload(),
            "title": "Prefilled evidence with a matched receipt",
            "outcome": "favorable",
            "mechanism": "standardize_artifact",
            "constraint": "duplicate checks",
        },
    )
    inconclusive = outcomes.create_pattern(
        database,
        blueprint_id,
        {
            **pattern_payload(),
            "title": "Partial prefill",
            "outcome": "inconclusive",
            "proof_level": "inferred",
        },
    )
    listed = outcomes.list_patterns(database, blueprint_id, {})
    assert listed["counts"] == {
        "failed": 1,
        "inconclusive": 1,
        "favorable": 1,
        "transferable": 0,
    }
    by_mechanism = outcomes.list_patterns(database, blueprint_id, {"mechanism": "collect_earlier"})
    assert {item["id"] for item in by_mechanism["items"]} == {failed["id"], inconclusive["id"]}
    by_constraint = outcomes.list_patterns(
        database, blueprint_id, {"constraint": "duplicate checks"}
    )
    assert [item["id"] for item in by_constraint["items"]] == [favorable["id"]]
    by_proof = outcomes.list_patterns(database, blueprint_id, {"proof_level": "inferred"})
    assert [item["id"] for item in by_proof["items"]] == [inconclusive["id"]]
    # A learner finds the non-transferable case and its reason.
    assert failed["transferable"] is False
    transfer = outcomes.transfer_view(database, failed["id"])
    assert transfer["transferable"] is False
    assert "cannot show a saving" in transfer["limitations"]


def test_the_travel_view_carries_no_amounts_names_or_savings_claim(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    source = trial(database, blueprint_id)
    pattern = outcomes.create_pattern(
        database, blueprint_id, {**pattern_payload(), "trial_id": source["id"]}
    )
    view = outcomes.transfer_view(database, pattern["id"])
    encoded = str(view)
    assert "CAD" not in encoded
    assert "AP lead" not in encoded
    assert "AP systems owner" not in encoded
    assert "blueprint_id" not in view and "trial_id" not in view
    assert view["redacted"] == [
        "amounts",
        "buyer names",
        "worker identities",
        "achieved savings",
    ]
    assert view["applicability_questions"][0].startswith("Does the receipt exist")


def test_amounts_and_recorded_names_are_refused_in_a_pattern(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    source = trial(database, blueprint_id)
    with pytest.raises(ApiProblem) as money:
        outcomes.create_pattern(
            database,
            blueprint_id,
            {**pattern_payload(), "trial_id": source["id"], "pattern": "It saved CAD 500 per week."},
        )
    assert money.value.code == "redaction_required"
    assert "CAD" in money.value.message

    with pytest.raises(ApiProblem) as name:
        outcomes.create_pattern(
            database,
            blueprint_id,
            {
                **pattern_payload(),
                "trial_id": source["id"],
                "limitations": "The AP systems owner chose the sample.",
            },
        )
    assert name.value.code == "redaction_required"


def test_only_a_reviewed_pattern_can_seed_a_hypothesis(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    second = store.create_blueprint(
        database, title="Other company", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    pattern = outcomes.create_pattern(database, blueprint_id, pattern_payload())
    with pytest.raises(ApiProblem) as draft:
        outcomes.create_hypothesis(database, second["blueprint"]["id"], pattern["id"])
    assert draft.value.code == "pattern_not_reviewed"

    reviewed = outcomes.review_pattern(database, pattern["id"], "Independent reviewer")
    assert reviewed["review_status"] == "reviewed"
    hypothesis = outcomes.create_hypothesis(
        database, second["blueprint"]["id"], pattern["id"]
    )
    assert hypothesis["question"].startswith("Does the receipt exist")
    assert hypothesis["status"] == "proposed"
    listed = outcomes.list_hypotheses(database, second["blueprint"]["id"])
    assert [item["id"] for item in listed["items"]] == [hypothesis["id"]]


def test_a_pattern_from_another_notebook_cannot_name_this_trial(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    other = store.create_blueprint(
        database, title="Other", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    source = trial(database, blueprint_id)
    with pytest.raises(ApiProblem) as wrong:
        outcomes.create_pattern(
            database,
            other["blueprint"]["id"],
            {**pattern_payload(), "trial_id": source["id"]},
        )
    assert wrong.value.code == "invalid_reference"

def test_redaction_checks_every_travelling_field_and_drops_the_reviewer_name(tmp_path):
    """M6.3: every string that travels is checked, and a reviewer's name is not one."""
    database, blueprint_id, _ = make_db(tmp_path)
    source = trial(database, blueprint_id)
    for field, value in (
        ("cohort", "exceptions worth CAD 500"),
        ("constraint", "the reviewer saves 12% of the queue"),
        ("mechanism", "collect earlier, saving 40 minutes"),
        ("applicability_questions", ["Did the AP systems owner approve this?"]),
    ):
        with pytest.raises(ApiProblem) as refused:
            outcomes.create_pattern(
                database,
                blueprint_id,
                {**pattern_payload(), "trial_id": source["id"], field: value},
            )
        assert refused.value.code == "redaction_required", field

    pattern = outcomes.create_pattern(database, blueprint_id, pattern_payload())
    outcomes.review_pattern(database, pattern["id"], "Jane Reviewer")
    view = outcomes.transfer_view(database, pattern["id"])
    assert "Jane Reviewer" not in str(view)
    assert "reviewer" not in view
    assert view["review_status"] == "reviewed"


def test_cohort_and_scale_are_index_filters(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    cohort = outcomes.create_pattern(
        database, blueprint_id, {**pattern_payload(), "cohort": "rush orders"}
    )
    outcomes.create_pattern(database, blueprint_id, pattern_payload())
    found = outcomes.list_patterns(database, blueprint_id, {"cohort": "rush orders"})
    assert [item["id"] for item in found["items"]] == [cohort["id"]]
    scale = outcomes.list_patterns(database, blueprint_id, {"scale": "ten cases per week"})
    assert len(scale["items"]) == 2


def test_a_pattern_says_when_its_trial_controls_moved_after_data(tmp_path):
    """R3-2: a boolean only; the pattern still carries no trial id and no name."""
    database, blueprint_id, _ = make_db(tmp_path)
    source = trial(database, blueprint_id)
    pattern = outcomes.create_pattern(
        database, blueprint_id, {**pattern_payload(), "trial_id": source["id"]}
    )
    assert pattern["trial_controls_amended_after_data"] is False
    store.update_trial(database, source["id"], {"observed": "week 1"})
    store.update_trial(
        database,
        source["id"],
        {
            "amendments": [
                {
                    "field": "data_custodian",
                    "value": "A different custodian",
                    "reason": "Handover",
                    "amended_by": "Ops lead",
                }
            ]
        },
    )
    listed = outcomes.list_patterns(database, blueprint_id, {})["items"][0]
    assert listed["trial_controls_amended_after_data"] is True
    assert outcomes.transfer_view(database, pattern["id"])["trial_controls_amended_after_data"] is True
    found = outcomes.search_patterns(database, {}, blueprint_id)["items"][0]
    assert found["trial_controls_amended_after_data"] is True
    assert "A different custodian" not in str(found)


def test_names_on_amendments_and_observations_stay_out_of_a_pattern(tmp_path):
    """R4-2: `amended_by`, `recorded_by` and `reviewer` are private tokens too."""
    database, blueprint_id, _ = make_db(tmp_path)
    source = trial(database, blueprint_id)
    store.update_trial(
        database,
        source["id"],
        {
            "observed": "9 of 12 released.",
            "recorded_by": "Priya Natarajan",
            "measurements": [{"name": "released", "value": 9, "unit": "cases", "denominator": "12"}],
            "amendments": [
                {
                    "field": "approver",
                    "value": "Deputy",
                    "reason": "cover",
                    "amended_by": "Tobias Wren",
                }
            ],
        },
    )
    recorded = store.trial_observations(database, source["id"])[0]
    store.review_observation(
        database, source["id"], recorded["id"], {"reviewer": "Marguerite Oyelaran", "decision": "verified"}
    )
    for name in ("Priya Natarajan", "Tobias Wren", "Marguerite Oyelaran"):
        with pytest.raises(ApiProblem) as refused:
            outcomes.create_pattern(
                database,
                blueprint_id,
                {
                    **pattern_payload(),
                    "trial_id": source["id"],
                    "limitations": f"{name} chose the sample.",
                },
            )
        assert refused.value.code == "redaction_required", name
