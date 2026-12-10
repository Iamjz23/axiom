"""Handbook 6.6 item 6: "The evaluation set should measure valid drafts, surviving
claims, preserved conditions, actionable questions and latency and charge per task."

These score a response against its packet, so the numbers mean something for a
hosted provider as well as the fixture one.
"""

from __future__ import annotations

from axiom.evaluation import score_response, summarise


def packet() -> dict:
    return {
        "sources": [{"id": "src-1"}, {"id": "src-2"}],
        "nodes": [
            {
                "id": "demand",
                "data": {"requested_units": 6, "unit_of_work": "order"},
            }
        ],
        "open_fields": ["selling price", "buyer deadline"],
    }


def good_payload() -> dict:
    return {
        "steps": [{"title": "Match the load", "actor": "Coordinator", "tag": "Rule Check"}],
        "citations": [{"source_id": "src-1"}],
        "unit_label": "order",
        "questions": ["What is the selling price?", "Who agrees the buyer deadline?"],
    }


def test_a_grounded_response_earns_every_measure():
    measures = score_response(
        case_key="case-1", payload=good_payload(), packet=packet(), latency_ms=12, charge_microusd=400
    )
    assert measures.valid_draft is True
    assert measures.surviving_claims == 1
    assert measures.unsupported_claims == 0
    assert measures.preserved_conditions == 1
    assert measures.dropped_conditions == []
    assert measures.actionable_questions == 2
    assert measures.usable is True


def test_a_claim_the_packet_never_sent_does_not_survive():
    payload = good_payload()
    payload["citations"] = [{"source_id": "src-1"}, {"source_id": "src-999"}]
    measures = score_response(case_key="case-2", payload=payload, packet=packet())
    assert measures.surviving_claims == 1
    assert measures.unsupported_claims == 1
    assert measures.usable is False


def test_a_dropped_condition_is_named_not_ignored():
    payload = good_payload()
    payload["unit_label"] = "pallet"
    measures = score_response(case_key="case-3", payload=payload, packet=packet())
    # A different echoed value is contradicted; omitting it is dropped. The two
    # are not the same failure and are no longer collapsed.
    assert measures.dropped_conditions == []
    assert measures.contradicted_conditions == ["demand.unit_of_work=order"]
    assert measures.preserved_conditions == 0
    assert measures.usable is False


def test_an_omitted_condition_is_dropped_not_contradicted():
    payload = good_payload()
    payload.pop("unit_label", None)
    measures = score_response(case_key="case-omitted", payload=payload, packet=packet())
    assert measures.dropped_conditions == ["unit_of_work"]
    assert measures.contradicted_conditions == []
    assert measures.usable is False


def test_a_placeholder_step_is_not_a_valid_draft():
    payload = good_payload()
    payload["steps"] = [{"title": "TBD", "actor": "Coordinator", "tag": "Rule Check"}]
    measures = score_response(case_key="case-4", payload=payload, packet=packet())
    assert measures.valid_draft is False


def test_a_vague_question_does_not_count_as_actionable():
    payload = good_payload()
    payload["questions"] = ["Tell me more about this?"]
    payload["open_question"] = ""
    measures = score_response(case_key="case-5", payload=payload, packet=packet())
    # Ending in a question mark is not the same as naming what is missing.
    assert measures.actionable_questions == 0
    assert measures.unactionable_questions == ["Tell me more about this?"]
    assert measures.usable is False


def test_the_summary_carries_every_number_a_release_reads():
    measures = [
        score_response(case_key="a", payload=good_payload(), packet=packet(), latency_ms=10, charge_microusd=100),
        score_response(case_key="b", payload=good_payload(), packet=packet(), latency_ms=30, charge_microusd=250),
    ]
    row = summarise(measures)
    assert row["cases"] == 2
    assert row["valid_drafts"] == 2
    assert row["usable"] == 2
    assert row["surviving_claims"] == 2
    assert row["unsupported_claims"] == 0
    assert row["actionable_questions"] == 4
    assert row["latency_ms_max"] == 30
    assert row["charge_microusd_total"] == 350


def test_no_cost_reported_stays_unknown_not_zero():
    measures = [score_response(case_key="a", payload=good_payload(), packet=packet())]
    assert summarise(measures)["charge_microusd_total"] is None


def test_a_real_action_reports_the_measures(tmp_path):
    """The measures are not a library nobody calls: every action response carries
    them, so a release decision reads one shape for a live or local provider."""
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={
            "title": "Measures",
            "mode": "business",
            "graph": {
                "schema_version": 1,
                "nodes": [
                    {
                        "id": "demand",
                        "type": "card",
                        "position": {"x": 0, "y": 0},
                        "data": {"family": "demand", "title": "Loads", "requestedUnits": 6},
                    }
                ],
                "edges": [],
            },
        },
    ).json()
    response = client.post(
        "/api/deconstruct",
        json={
            "request_id": "req-measures",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "target_id": None,
            "source_spans": [],
            "args": {"topic": "supplier intake"},
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert "measures" in body
    measures = body["measures"]
    for key in (
        "valid_draft",
        "surviving_claims",
        "unsupported_claims",
        "preserved_conditions",
        "dropped_conditions",
        "actionable_questions",
        "latency_ms",
        "charge_microusd",
    ):
        assert key in measures, key
    assert isinstance(measures["latency_ms"], int)
