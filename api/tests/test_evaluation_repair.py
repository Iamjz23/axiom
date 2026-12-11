"""M1.5: the measuring instrument reads the real packet and each action's rubric.

The handbook's finding F08: "Real node field `unitOfWork` differs from scorer key
`unit_of_work`. Binding filters invalid citations before scoring. Step/question-
based usability rewards deconstruction shape. Two rewire fixtures fall back on
invalid pool references after generation."
"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from axiom import fixtures
from axiom.config import Settings
from axiom.evaluation import score_response, summarise
from axiom.main import create_app

GOOD_STEPS = [{"key": "a", "title": "Match the load", "actor": "Coordinator", "tag": "Rule Check"}]


def branch_graph() -> dict:
    return {
        "schema_version": 1,
        "nodes": [
            {
                "id": "demand",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "demand", "title": "Packets", "requestedUnits": 4},
            },
            {
                "id": "review",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "process",
                    "title": "Reviewer sign-off",
                    "resourceId": "reviewer",
                    "batchSize": 1,
                    "activeSeconds": 1080,
                },
            },
            {
                "id": "pool",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "constraint",
                    "title": "Reviewer minutes",
                    "resourceId": "reviewer",
                    "availableSeconds": 7200,
                },
            },
            {
                "id": "score",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "economics", "title": "Packets released", "currency": "CAD"},
            },
        ],
        "edges": [],
    }


def setup(tmp_path: Path, provider=None):
    client = TestClient(create_app(Settings.for_test(tmp_path), provider=provider))
    created = client.post(
        "/api/blueprints",
        json={"title": "Measures", "mode": "business", "graph": branch_graph()},
    ).json()
    return client, created


def rewire_body(created: dict) -> dict:
    return {
        "request_id": "req-rewire-measure",
        "blueprint_id": created["blueprint"]["id"],
        "branch_id": created["branch_id"],
        "base_rev": 0,
        "target_id": "review",
        "source_spans": [],
        "args": {"option": "default", "desired_outcome": "Fewer late packets"},
    }


class RaisingProvider:
    name = "raising"

    def generate(self, action, packet, response_schema=None, settings=None):
        raise TimeoutError("provider deadline exceeded")


class CaptureProvider:
    name = "capture"

    def generate(self, action, packet, response_schema=None, settings=None):
        return json.dumps(fixtures.payload(action, packet))


def test_the_real_camel_case_condition_is_measured():
    packet = {
        "nodes": [{"id": "demand", "data": {"unitOfWork": "invoice"}}],
        "spans": [],
    }
    right_payload = {
        "steps": GOOD_STEPS,
        "unit_label": "invoice",
        "open_question": "Which invoice arrived after the cutoff?",
    }
    correct = score_response(case_key="a", payload=right_payload, packet=packet)
    assert correct.conditions_offered == 1
    assert correct.preserved_conditions == 1
    assert correct.dropped_conditions == []

    wrong = score_response(
        case_key="b", payload={**right_payload, "unit_label": "order"}, packet=packet
    )
    assert wrong.conditions_offered == 1
    assert wrong.preserved_conditions == 0
    assert wrong.dropped_conditions == []
    # A different echoed value is contradicted, not silently omitted.
    assert wrong.contradicted_conditions == ["demand.unitOfWork=invoice"]


def test_two_nodes_with_different_conditions_are_two_conditions():
    packet = {
        "nodes": [
            {"id": "first", "data": {"unitOfWork": "invoice"}},
            {"id": "second", "data": {"unitOfWork": "order"}},
        ],
        "spans": [],
    }
    measures = score_response(
        case_key="two",
        payload={
            "steps": GOOD_STEPS,
            "unit_label": "invoice",
            "open_question": "Which invoice arrived after the cutoff?",
        },
        packet=packet,
    )
    assert measures.conditions_offered == 2
    assert measures.preserved_conditions == 1
    assert measures.contradicted_conditions == ["second.unitOfWork=order"]
    assert measures.dropped_conditions == []


def test_a_legacy_snake_case_packet_is_still_measured():
    packet = {
        "nodes": [{"id": "demand", "data": {"unit_of_work": "invoice"}}],
        "spans": [],
    }
    measures = score_response(
        case_key="a",
        payload={
            "steps": GOOD_STEPS,
            "unit_label": "invoice",
            "open_question": "Which invoice arrived after the cutoff?",
        },
        packet=packet,
    )
    assert measures.conditions_offered == 1
    assert measures.preserved_conditions == 1


def test_attempted_and_delivered_references_are_separate_denominators():
    measures = score_response(
        case_key="a",
        payload={
            "steps": GOOD_STEPS,
            "open_question": "Which invoice arrived after the cutoff?",
            "citations": [{"source_id": "src-1"}],
        },
        packet={"spans": [{"source_id": "src-1"}], "nodes": []},
        attempted_citations=2,
        rejected_citations=1,
        delivered_citations=1,
    )
    assert measures.surviving_claims == 1
    # One delivered citation survives; the rejected attempt still counts.
    assert measures.unsupported_claims == 1
    assert measures.attempted_citations == 2
    assert measures.rejected_citations == 1
    assert measures.usable is False
    row = summarise([measures])
    assert row["attempted_citations"] == 2
    assert row["delivered_citations"] == 1
    assert row["rejected_citations"] == 1


def test_each_action_is_judged_by_its_own_criteria():
    question = "Which order missed the cutoff?"
    challenge = {
        "target_id": "review",
        "rival": "Late upstream releases may explain the queue.",
        "prediction": "Late releases cluster after the cutoff.",
        "question": question,
        "answerable_by": "The dispatcher who closed the last late order.",
        "answer_that_changes": "If the file arrived before the cutoff, checking is not the blocker.",
        "failure_if_ignored": "Faster review may not change dispatch.",
    }
    complete = score_response(
        action="challenge", case_key="a", payload=challenge, packet={"nodes": []}
    )
    assert complete.usable is True
    assert complete.criteria_met == [
        "named rival",
        "discriminating question",
        "who can answer",
        "answer that would change the decision",
    ]
    assert "named rival" in complete.criteria_met

    vague = score_response(
        action="challenge",
        case_key="b",
        payload={**challenge, "question": "Tell me more about this?"},
        packet={"nodes": []},
    )
    assert vague.usable is False
    assert "discriminating question" in vague.criteria_missing

    # Negative control: the published rubric requires both D-57 fields even when
    # an older response shape would let them vanish. Missing fields are reported,
    # never silently omitted, and the response cannot be useful.
    no_answer = score_response(
        action="challenge",
        case_key="b2",
        payload={**challenge, "answerable_by": ""},
        packet={"nodes": []},
    )
    assert no_answer.usable is False
    assert "who can answer" in no_answer.criteria_missing
    no_change = score_response(
        action="challenge",
        case_key="b3",
        payload={**challenge, "answer_that_changes": ""},
        packet={"nodes": []},
    )
    assert no_change.usable is False
    assert "answer that would change the decision" in no_change.criteria_missing

    rewire = {
        "name": "Structured intake",
        "target_id": "review",
        "edits": [{"op": "set_batch_size", "target_id": "review", "batch_size": 2}],
        "owner": "The intake lead",
        "new_burden": "One extra minute per order.",
        "rollback": "Remove the inserted step.",
        "falsifier": "Measure reviewer minutes per order.",
    }
    applicable = score_response(action="rewire", case_key="c", payload=rewire, packet={"nodes": []})
    assert applicable.usable is True
    assert applicable.criteria_met == ["applicable patch", "owner", "burden", "rollback"]
    # Negative control: no owner means the published rubric is not complete and
    # the patch cannot be useful, even when every other field is present.
    no_owner = score_response(
        action="rewire",
        case_key="d",
        payload={**rewire, "owner": ""},
        packet={"nodes": []},
    )
    assert no_owner.usable is False
    assert "owner" in no_owner.criteria_missing
    no_rollback = score_response(
        action="rewire",
        case_key="e",
        payload={**rewire, "rollback": ""},
        packet={"nodes": []},
    )
    assert no_rollback.usable is False
    assert "rollback" in no_rollback.criteria_missing

    card = score_response(
        action="battle-card",
        case_key="e",
        payload={"format": "interview", "claim_ids": ["claim-1"]},
        packet={"nodes": []},
    )
    assert card.usable is True
    empty_card = score_response(
        action="battle-card",
        case_key="f",
        payload={"format": "interview", "claim_ids": []},
        packet={"nodes": []},
    )
    assert empty_card.usable is False

    drill = score_response(
        action="drill",
        case_key="g",
        payload={"family": "capacity_and_bottleneck", "phase": "mechanism", "lead_in": "A queue."},
        packet={"nodes": [], "args": {"families": ["capacity_and_bottleneck"], "phase": "mechanism"}},
    )
    assert drill.usable is True
    wrong_phase = score_response(
        action="drill",
        case_key="h",
        payload={"family": "capacity_and_bottleneck", "phase": "transfer", "lead_in": "A queue."},
        packet={
            "nodes": [],
            "args": {"families": ["capacity_and_bottleneck"], "phase": "mechanism"},
        },
    )
    assert wrong_phase.usable is False


def test_a_valid_domain_pool_reference_keeps_the_fixture_origin(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    response = client.post("/api/rewire", json=rewire_body(created))
    assert response.status_code == 200, response.text
    result = response.json()
    # The fixture names the process's domain pool ("reviewer"); that is a real
    # pool identifier even though it is not the constraint card's node id.
    assert result["origin"] == "fixture"
    assert not any("template" in warning.lower() for warning in result["warnings"])


def test_a_fallback_that_cannot_reference_the_branch_is_refused(tmp_path, monkeypatch):
    client, created = setup(tmp_path, provider=RaisingProvider())
    original = fixtures.payload

    def invalid(action: str, packet: dict):
        payload = original(action, packet)
        if action == "rewire":
            payload = {
                **payload,
                "edits": [
                    {
                        "op": "insert_step",
                        "target_id": payload["target_id"],
                        "title": "Unknown pool",
                        "seconds": 60,
                        "resource_id": "no-such-pool",
                    }
                ],
            }
        return payload

    monkeypatch.setattr(fixtures, "payload", invalid)
    response = client.post("/api/rewire", json=rewire_body(created))
    assert response.status_code == 503
    assert response.json()["code"] == "fallback_unavailable"
    # The refusal is a preview: no branch write, and the manual path is named.
    branch = client.get(f"/api/branches/{created['branch_id']}").json()
    assert branch["rev"] == 0
