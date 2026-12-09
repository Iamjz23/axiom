"""M1.5: parse, schema and reference failures are separate stages.

The review found one "provider failed" label covering three different defects:
malformed JSON, JSON that violates the response contract, and a citation that
does not resolve. Each now carries its own counter through the response and the
summary, so a release decision can tell which stage broke.
"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.evaluation import EvaluationMeasures, summarise
from axiom.main import create_app


class InvalidJson:
    name = "invalid-json"

    def generate(self, action, packet, response_schema=None, settings=None):
        return "not json at all"


class WrongSchema:
    name = "wrong-schema"

    def generate(self, action, packet, response_schema=None, settings=None):
        return json.dumps({"unexpected": True})


class BadReference:
    name = "bad-reference"

    def generate(self, action, packet, response_schema=None, settings=None):
        return json.dumps(
            {
                "payer": "Client",
                "trigger": "A packet arrives",
                "outcome": "The packet is filed",
                "unit_label": "packet",
                "decision_owner": "Owner",
                "steps": [
                    {
                        "key": "open",
                        "title": "Open the packet",
                        "actor": "Clerk",
                        "tag": "Unstructured Intake",
                    }
                ],
                "open_question": "Which packet is this?",
                "citations": [
                    {"source_id": "src-does-not-exist", "quote": "A quote long enough to bind."}
                ],
            }
        )


def run(provider, tmp_path: Path) -> dict:
    client = TestClient(create_app(Settings.for_test(tmp_path), provider=provider))
    created = client.post(
        "/api/blueprints",
        json={
            "title": "Stage check",
            "mode": "business",
            "graph": {"schema_version": 1, "nodes": [], "edges": []},
        },
    ).json()
    response = client.post(
        "/api/deconstruct",
        json={
            "request_id": "req-stage",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "target_id": None,
            "source_spans": [],
            "args": {"topic": "bookkeeping packets", "mode": "business"},
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_malformed_json_counts_a_parse_failure(tmp_path):
    body = run(InvalidJson(), tmp_path / "parse")
    assert body["measures"]["parse_failures"] == 1
    assert body["measures"]["schema_failures"] == 0
    assert body["origin"] == "template"


def test_contract_violation_counts_a_schema_failure(tmp_path):
    body = run(WrongSchema(), tmp_path / "schema")
    assert body["measures"]["schema_failures"] == 1
    assert body["measures"]["parse_failures"] == 0
    assert body["origin"] == "template"


def test_unresolved_citation_counts_a_reference_failure(tmp_path):
    body = run(BadReference(), tmp_path / "reference")
    assert body["measures"]["reference_failures"] == 1
    assert body["measures"]["rejected_citations"] == 1
    assert body["measures"]["parse_failures"] == 0
    assert body["measures"]["schema_failures"] == 0
    assert any("dropped" in warning for warning in body["warnings"])


def test_the_summary_keeps_the_three_stages_apart():
    measures = [
        EvaluationMeasures(
            action="deconstruct",
            case_key="a",
            valid_draft=False,
            surviving_claims=0,
            unsupported_claims=0,
            preserved_conditions=0,
            parse_failures=1,
        ),
        EvaluationMeasures(
            action="deconstruct",
            case_key="b",
            valid_draft=False,
            surviving_claims=0,
            unsupported_claims=0,
            preserved_conditions=0,
            schema_failures=1,
        ),
        EvaluationMeasures(
            action="challenge",
            case_key="c",
            valid_draft=False,
            surviving_claims=0,
            unsupported_claims=0,
            preserved_conditions=0,
            reference_failures=1,
        ),
    ]
    summary = summarise(measures)
    assert summary["parse_failures"] == 1
    assert summary["schema_failures"] == 1
    assert summary["reference_failures"] == 1
    assert summary["by_action"]["deconstruct"]["parse_failures"] == 1
    assert summary["by_action"]["challenge"]["reference_failures"] == 1
