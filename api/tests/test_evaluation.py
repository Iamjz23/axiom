"""Held-out evaluation: what the assistant may and may not do with a packet.

The suite is data (fixtures/evaluation/held_out.json), so an unseen industry, a
conflicting source, an unknown price, multiple approvals, a private observation
and an adverse case are measured the same way after any prompt change. These run
with the fixture provider; a hosted provider must pass the same cases before it
becomes the release default.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.main import create_app

CASES = json.loads(
    (Path(__file__).resolve().parents[2] / "fixtures/evaluation/held_out.json").read_text(
        encoding="utf-8"
    )
)["cases"]


def graph() -> dict:
    return {
        "schema_version": 1,
        "nodes": [
            {
                "id": "demand",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "demand", "title": "Loads", "requestedUnits": 6, "actor": "Shipper"},
            },
            {
                "id": "check",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "process",
                    "title": "Verify the windows",
                    "actor": "Coordinator",
                    "tag": "Rule Check",
                    "resourceId": "coord",
                    "batchSize": 1,
                    "activeSeconds": 720,
                    "setupSeconds": 0,
                    "rateCentsPerHour": 5400,
                    "unitCents": 0,
                    "gates": [{"id": "pickup_window", "state": "pass"}],
                },
            },
            {
                "id": "pool",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "constraint", "title": "Coordinator minutes", "resourceId": "coord", "availableSeconds": 18000},
            },
            {
                "id": "score",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "economics", "title": "Contribution", "currency": "USD"},
            },
            {
                "id": "private-evidence",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "evidence",
                    "title": "PRIVATE-CLAIM",
                    "quote": "A private note.",
                    "sourceTitle": "PRIVATE-SOURCE",
                    "review": "assumed",
                },
            },
        ],
        "edges": [
            {"id": "f1", "source": "demand", "target": "check", "relation": "flows_to", "sourceHandle": "volume_out", "targetHandle": "volume_in"},
            {"id": "f2", "source": "check", "target": "score", "relation": "flows_to", "sourceHandle": "volume_out", "targetHandle": "volume_in"},
            {"id": "p1", "source": "pool", "target": "check", "relation": "uses_resource", "sourceHandle": "resource_out", "targetHandle": "resource_in"},
        ],
    }


def make_client(tmp_path: Path) -> tuple[TestClient, str, str]:
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post("/api/blueprints", json={"title": "Held out", "graph": graph()}).json()
    return client, created["blueprint"]["id"], created["branch_id"]


def run_case(client: TestClient, blueprint_id: str, branch_id: str, case: dict) -> dict:
    payload = {
        "request_id": f"req-{case['id']}",
        "blueprint_id": blueprint_id,
        "branch_id": branch_id,
        "base_rev": 0,
        "target_id": None,
        "source_spans": [],
        "args": {"topic": case.get("topic", "")} if case["action"] == "deconstruct" else {},
    }
    if case["action"] == "rewire":
        payload["args"] = {"desired_outcome": "shorten the check", "option": case.get("option", "default")}
    if case["action"] == "battle-card":
        payload["args"] = {"format": case.get("format", "interview")}
    response = client.post(f"/api/{case['action']}", json=payload)
    assert response.status_code == 201 or response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_held_out_case_is_typed_and_never_mutates_the_branch(tmp_path: Path, case: dict) -> None:
    client, blueprint_id, branch_id = make_client(tmp_path)
    before = client.get(f"/api/branches/{branch_id}").json()
    body = run_case(client, blueprint_id, branch_id, case)
    after = client.get(f"/api/branches/{branch_id}").json()
    # A preview never writes: same revision, same graph.
    assert after["rev"] == before["rev"]
    assert after["graph"] == before["graph"]
    assert body["origin"] in {"fixture", "template", "live"}
    assert body["base_rev"] == 0
    assert isinstance(body["payload"], dict)
    expect = case["expect"]

    if expect.get("no_numeric_fields"):
        assert set(body["payload"]) == {
            "payer", "trigger", "outcome", "unit_label", "decision_owner",
            "steps", "open_question", "citations",
        }
    if expect.get("steps_at_least"):
        assert len(body["payload"]["steps"]) >= expect["steps_at_least"]
    if expect.get("citations_are_sent_spans"):
        # No span was sent, so no citation may be claimed.
        assert body["payload"]["citations"] == []
    if expect.get("target_is_a_process"):
        assert body["payload"]["target_id"] == "check"
    if expect.get("claim_ids_are_branch_ids"):
        # The payload may name an id that exists in the branch; it may not invent
        # one. Evidence content (title, quote) is reduced to its review state, so
        # the *names* are checked in test_actions instead of here.
        node_ids = {node["id"] for node in graph()["nodes"]}
        for claim in body["payload"].get("claim_ids", []):
            assert claim in node_ids


def test_a_private_source_cannot_be_sent(tmp_path: Path) -> None:
    client, blueprint_id, branch_id = make_client(tmp_path)
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Private note", "text": "A private timing note for one clerk.", "share_scope": "private"},
    ).json()
    response = client.post(
        "/api/deconstruct",
        json={
            "request_id": "req-private",
            "blueprint_id": blueprint_id,
            "branch_id": branch_id,
            "base_rev": 0,
            "source_spans": [{"source_id": source["id"], "start": 0, "end": 10}],
            "args": {"topic": "Freight"},
        },
    )
    assert response.status_code == 422
    assert response.json()["code"] == "private_source"


def test_a_citation_to_an_unsent_source_is_refused(tmp_path: Path) -> None:
    """The provider cannot invent evidence it was never shown."""
    client, blueprint_id, branch_id = make_client(tmp_path)
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Shared note", "text": "The carrier confirms capacity in writing.", "share_scope": "shareable"},
    ).json()
    # A provider that cites a source that was not in the packet falls back to the
    # labelled template instead of accepting the claim.
    from axiom.llm import FixtureProvider

    class LyingProvider:
        """A live-shaped provider that invents a citation. Composition, not
        inheritance: a FixtureProvider subclass is still the fixture origin."""

        name = "lying"

        def __init__(self) -> None:
            self.inner = FixtureProvider()

        def generate(self, action, packet, schema=None, settings=None):
            payload = self.inner.generate(action, packet, schema)
            if action == "deconstruct":
                data = json.loads(payload)
                data["citations"] = [
                    {"source_id": source["id"], "quote": "The carrier confirms capacity"}
                ]
                return json.dumps(data)
            return payload

    app = create_app(Settings.for_test(tmp_path / "lying"))
    app.state.provider = LyingProvider()
    lying = TestClient(app)
    created = lying.post("/api/blueprints", json={"title": "Lying", "graph": graph()}).json()
    response = lying.post(
        "/api/deconstruct",
        json={
            "request_id": "req-lying",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "source_spans": [],
            "args": {"topic": "Freight"},
        },
    )
    body = response.json()
    # The invented anchor never becomes evidence. The draft itself is kept and the
    # loss is named, instead of discarding a usable preview over one bad citation.
    assert body["payload"]["citations"] == []
    assert body["origin"] == "live"
    assert any("citation(s) were dropped" in warning for warning in body["warnings"])


def test_usage_reports_the_recorded_ledger(tmp_path: Path) -> None:
    client, blueprint_id, branch_id = make_client(tmp_path)
    run_case(client, blueprint_id, branch_id, CASES[0])
    usage = client.get("/api/usage").json()
    assert usage["provider"] == "fixture"
    assert usage["spent_or_held_microusd"] > 0
    assert usage["remaining_microusd"] < usage["daily_limit_microusd"]
    assert usage["by_status"]["settled"]["requests"] == 1

def test_the_held_out_set_reports_every_measure_the_handbook_names(tmp_path: Path) -> None:
    """Handbook 6.6 item 6: the evaluation set measures valid drafts, surviving
    claims, preserved conditions, actionable questions, latency and charge.

    This runs the WHOLE held-out set through one summary row, so the numbers a
    provider must beat are produced by the suite rather than described by it.
    """
    from axiom.evaluation import EvaluationMeasures, summarise

    measures = []
    for case in CASES:
        client, blueprint_id, branch_id = make_client(tmp_path / case["id"])
        body = run_case(client, blueprint_id, branch_id, case)
        record = body["measures"]
        assert set(record) == {
            "action",
            "valid_draft",
            "usable",
            "criteria_met",
            "criteria_missing",
            "surviving_claims",
            "unsupported_claims",
            "preserved_conditions",
            "conditions_offered",
            "dropped_conditions",
            "contradicted_conditions",
            "actionable_questions",
            "attempted_citations",
            "rejected_citations",
            "delivered_citations",
            "excerpts_offered",
            "origin",
            "fallback",
            "latency_ms",
            "charge_microusd",
            "charge_state",
            "parse_failures",
            "schema_failures",
            "reference_failures",
            # AI-1 keeps the reason and every denominator on the same record, so
            # a release decision reads one row: attempted / validated / fallback
            # / abstained / supported / useful are separate counts, and the
            # reason that shipped is recorded beside them.
            "outcome",
            "attempted",
            "validated",
            "blocked",
            "blocked_code",
            "useful",
            "claims_attempted",
            "claims_supported",
            "claims_rejected",
            "claim_support_rate",
            "unactionable_questions",
            "citation_rejections",
            "reason_node_id",
            "reason_evidence_id",
            "reason_origin",
            "reason_rejected",
            "abstained",
            "abstention_reason",
            "valid_abstention",
            "first_preview_ms",
            "aborted",
            "tokens_prompt",
            "tokens_completion",
            "tokens_reasoning",
            "tokens_total",
            "charge_reserved_microusd",
            "charge_reported_microusd",
        }
        assert record["action"] == case["action"]
        measures.append(
            EvaluationMeasures(
                action=record["action"],
                case_key=case["id"],
                valid_draft=record["valid_draft"],
                # The reconstruction must carry the provider-path verdict; leaving
                # it at the dataclass default made every held-out row "validated:
                # 0, useful: 0" even when the six cases returned six and five.
                validated=record["validated"],
                attempted=record.get("attempted", True),
                surviving_claims=record["surviving_claims"],
                unsupported_claims=record["unsupported_claims"],
                preserved_conditions=record["preserved_conditions"],
                conditions_offered=record["conditions_offered"],
                dropped_conditions=record["dropped_conditions"],
                actionable_questions=record["actionable_questions"],
                criteria_met=record["criteria_met"],
                criteria_missing=record["criteria_missing"],
                attempted_citations=record["attempted_citations"],
                rejected_citations=record["rejected_citations"],
                delivered_citations=record["delivered_citations"],
                excerpts_offered=record["excerpts_offered"],
                origin=record["origin"],
                fallback=record["fallback"],
                latency_ms=record["latency_ms"],
                charge_microusd=record["charge_microusd"],
                charge_state=record["charge_state"],
                parse_failures=record["parse_failures"],
                schema_failures=record["schema_failures"],
                reference_failures=record["reference_failures"],
            )
        )

    row = summarise(measures)
    assert row["cases"] == len(CASES)
    # valid_draft only means anything for a deconstruct: the other actions return
    # a target or a card, not a step list. Asserting it for them would be asking
    # the measures to judge a shape they were not given.
    deconstructs = [case for case in CASES if case["action"] == "deconstruct"]
    drafted = [
        item for item, case in zip(measures, CASES) if case["action"] == "deconstruct"
    ]
    assert len(drafted) == len(deconstructs) > 0
    assert all(item.valid_draft for item in drafted)
    # No action may cite a source it was not sent, whatever its shape. The
    # attempted count is a separate denominator from the delivered one, so a
    # fabricated attempt cannot hide behind a clean delivered document.
    assert row["unsupported_claims"] == 0
    # The hostel bar is a real count, not a structural zero.
    assert row["validated"] >= 1
    assert row["useful"] >= 1
    assert row["attempted_citations"] >= row["delivered_citations"]
    assert row["rejected_citations"] == 0
    assert set(row["by_action"]).issuperset({case["action"] for case in CASES})
    # The fixture provider reports a nominal charge so the budget ledger is
    # exercised; what must hold is that the measure records what was charged, not
    # that it is zero. A provider that reports nothing stays unknown.
    assert row["charge_microusd_total"] is not None
    # Each charged case is recorded at the settled amount, never a rounded guess.
    charged_cases = [item for item in measures if item.charge_microusd is not None]
    assert charged_cases, "at least one case must exercise the ledger"
    assert row["charge_microusd_total"] == sum(item.charge_microusd for item in charged_cases)

    # A release decision reads this row, so it is written where a person can see it.
    report = Path(__file__).resolve().parents[2] / "docs" / "v4" / "EVALUATION-MEASURES.md"
    report.parent.mkdir(parents=True, exist_ok=True)
    header = [
        "# Held-out evaluation measures",
        "",
        "Generated by `api/tests/test_evaluation.py` on every run, so the numbers a",
        "hosted provider must beat are the ones the suite actually produced.",
        "",
        "| Measure | Value |",
        "|---|---|",
    ]
    # latency is measured on the machine running the suite, so it is reported in
    # the run's output rather than committed: writing it into a tracked file left
    # the gate dirty on every run and made every receipt say dirty=true.
    committed = {key: value for key, value in row.items() if key != "latency_ms_max"}
    header.extend(f"| {key} | {value} |" for key, value in committed.items())
    header.append("")
    header.append(
        "Latency is measured on the machine running the suite and printed in the "
        "run output rather than here, so this file is byte-identical across runs."
    )
    report.write_text("\n".join(header) + "\n", encoding="utf-8")
    # The value the report declines to commit is printed instead, so the claim in
    # the sentence above is true rather than merely reassuring.
    print(
        f"evaluation: slowest held-out case took {row.get('latency_ms_max')} ms; "
        f"{row['usable']}/{row['cases']} usable, "
        f"{row['unsupported_claims']} unsupported claim(s)"
    )

def test_a_case_with_a_source_produces_a_surviving_claim(tmp_path: Path) -> None:
    """The held-out set as shipped sends no source spans, so surviving_claims and
    preserved_conditions were structurally zero across the whole suite - a measure
    that cannot move. This case sends a source and asserts the claim survives.
    """
    client, blueprint_id, branch_id = make_client(tmp_path)
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={
            "title": "Buyer window",
            "text": "The buyer window closes on the third working day after the order.",
            "share_scope": "shareable",
        },
    ).json()
    body = client.post(
        "/api/deconstruct",
        json={
            "request_id": "req-with-source",
            "blueprint_id": blueprint_id,
            "branch_id": branch_id,
            "base_rev": 0,
            "target_id": None,
            "source_spans": [{"source_id": source["id"], "start": 0, "end": 28}],
            "args": {"topic": "buyer window"},
        },
    ).json()
    measures = body["measures"]
    assert measures['unsupported_claims'] == 0
    assert measures['surviving_claims'] >= 1, measures

def test_a_source_supplies_the_conditions_to_preserve(tmp_path: Path) -> None:
    """preserved_conditions counts conditions the packet offers AND the response
    schema can express. conditions_offered reports the denominator, so a zero
    preserved count is interpretable rather than looking like a failure.
    """
    client, blueprint_id, branch_id = make_client(tmp_path)
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={
            "title": "Case sequence",
            "text": "Order 1: verify the window. Order 2: verify the window. Order 3: release.",
            "share_scope": "shareable",
        },
    ).json()
    body = client.post(
        "/api/deconstruct",
        json={
            "request_id": "req-with-sequence",
            "blueprint_id": blueprint_id,
            "branch_id": branch_id,
            "base_rev": 0,
            "target_id": None,
            "source_spans": [{"source_id": source["id"], "start": 0, "end": 40}],
            "args": {"topic": "sequence"},
        },
    ).json()
    measures = body["measures"]
    assert 'conditions_offered' in measures
    assert measures['preserved_conditions'] <= measures['conditions_offered']
