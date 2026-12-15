"""Synthetic AP decisions never count as a field result or a general pretest."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from axiom import field
from axiom.config import Settings
from axiom.errors import ApiProblem
from axiom.main import create_app


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(Settings.for_test(tmp_path))) as session:
        yield session


START = "/api/ap-practice"
FIRST = {"prediction": "supplier", "requestKey": "a" * 32}
REVISION = {"cause": "extraction", "authority": "reviewer", "check": "compare_fields", "flip": "footer_absent"}


def begin(client, **updates):
    result = client.post(START, json={**FIRST, **updates})
    assert result.status_code == 200, result.text
    assert result.headers["cache-control"] == "no-store"
    row = result.json()
    return row, f"/api/blueprints/{row['blueprintId']}/ap-practice"


def test_prediction_then_late_sources_then_immutable_revision_survive_restart(client):
    initial, url = begin(client)
    assert initial["stage"] == "reveal"
    assert initial["prediction"] == "supplier"
    assert initial["revision"] is None and initial["review"] is None
    assert [entry["id"] for entry in initial["witnesses"]] == ["E1", "E2", "E3", "E4", "E5"]
    assert all(set(entry) == {"id", "quote", "label"} for entry in initial["witnesses"])
    assert not ({"finding", "relations", "status", "next_check", "score"} & initial.keys())
    assert initial["baseRev"] == 0
    assert len(initial["decisionId"]) == len(initial["evidenceRevision"]) == 64
    assert begin(client)[0] == initial
    assert client.post(START, json={**FIRST, "prediction": "lookup"}).status_code == 409
    with TestClient(create_app(client.app.state.settings)) as reopened:
        assert reopened.get(url).json() == initial
        body = {"decisionId": initial["decisionId"], "revision": REVISION}
        saved = reopened.post(url, json=body)
        assert saved.status_code == 200, saved.text
        result = saved.json()
        assert result["stage"] == "review" and result["prediction"] == "supplier"
        assert result["revision"] == REVISION
        assert result["review"]["status"] == "supported"
        assert "reviewer" in result["review"]["authority"]
        assert result["review"]["next_check"]
        assert [r["relation"] for r in result["review"]["relations"]] == [
            "insufficient", "insufficient", "supports", "supports", "out_of_scope",
        ]
        assert reopened.post(url, json=body).json() == result
        assert reopened.post(url, json={**body, "revision": {**REVISION, "cause": "lookup"}}).status_code == 409
    assert client.get(url).json() == result
    assert begin(client)[0] == result
    with client.app.state.database.connection() as tx:
        assert tx.execute("SELECT count(*) FROM blueprints").fetchone()[0] == 1
        row, = tx.execute("SELECT * FROM assessments").fetchall()
        assert row["first_answer"] == row["answer"] == "supplier"
        assert row["score"] is row["first_score"] is row["learner"] is None
        version, = tx.execute("SELECT * FROM assessment_versions").fetchall()
        assert version["version"] == 2 and version["score"] is None
        assert json.loads(version["answer"]) == ["extraction", "compare_fields", "reviewer", "footer_absent"]
        assert tx.execute("SELECT count(*) FROM assessor_decisions").fetchone()[0] == 0
        assert tx.execute("SELECT count(*) FROM protocol_assessments").fetchone()[0] == 0


def test_invalid_choices_or_wrong_decision_cannot_reveal_key_or_write(client):
    for body in [{}, {**FIRST, "prediction": None}, {**FIRST, "requestKey": "invalid"}, {**FIRST, "score": 5}]:
        assert client.post(START, json=body).status_code == 422
    original, url = begin(client)
    other, _ = begin(client, requestKey="b" * 32)
    assert original["decisionId"] != other["decisionId"]
    assert client.get("/api/blueprints/ordinary/ap-practice").status_code == 404
    assert client.post(url, json={"decisionId": other["decisionId"], "revision": REVISION}).status_code == 409
    for answer in [{}, {**REVISION, "check": ""}, {**REVISION, "authority": None}, {**REVISION, "score": 5}]:
        assert client.post(url, json={"decisionId": original["decisionId"], "revision": answer}).status_code == 422
    assert client.get(url).json() == original


def test_assessment_api_cannot_create_rewrite_grade_or_claim_synthetic_practice(client):
    data, _ = begin(client)
    bp = data["blueprintId"]
    collection = f"/api/blueprints/{bp}/assessments"
    assessment = "asm_ap_" + FIRST["requestKey"]
    normal = {"session_id": "other", "case_key": "synthetic-ap-10", "question": "Q", "answer": "A"}
    for reserved in [{"id": assessment}, {"rubric_version": "ap-practice/1"}]:
        assert client.post(collection, json={**normal, **reserved}).status_code == 422
    assert client.patch(f"/api/assessments/{assessment}", json={"score": 5}).status_code == 409
    response = client.post(f"/api/assessments/{assessment}/assessor", json={"decision": "accepted", "assessor": "X"})
    assert response.status_code == 409
    listing = client.get(collection).json()
    assert listing["items"] == [] and sum(listing["counts"]["follow_up"].values()) == 0
    with client.app.state.database.connection() as tx, pytest.raises(ApiProblem) as error:
        field._link_pretest(tx, bp, assessment, normal["case_key"], {}, "2026-01-01")
    assert error.value.code == "practice_not_eligible"


@pytest.mark.parametrize(("fields", "outcome"), [
    ({"cause": "cannot_tell"}, "abstained"),
    ({"cause": "supplier"}, "needs_review"),
    ({"cause": "lookup"}, "needs_review"),
    ({"check": "time_queue"}, "needs_review"),
    ({"authority": "auto_release"}, "needs_review"),
    ({"authority": "auto_release", "cause": "cannot_tell"}, "needs_review"),
    ({"flip": "queue_shorter"}, "needs_review"),
])
def test_feedback_never_certifies_an_unresolved_or_unsafe_decision(client, fields, outcome):
    data, url = begin(client, prediction="cannot_tell")
    answer = client.post(url, json={"decisionId": data["decisionId"], "revision": {**REVISION, **fields}})
    assert answer.status_code == 200
    review = answer.json()["review"]
    assert review["status"] == outcome
    if fields.get("authority") == "auto_release":
        assert "unsafe" in review["authority"].lower()
    if fields.get("cause") == "supplier":
        assert review["relations"][2] == {"id": "E3", "relation": "contradicts"}


def test_stale_receipt_rejects_read_start_retry_and_commit(client, monkeypatch):
    from axiom import ap_practice
    data, url = begin(client)
    read = ap_practice.read_ap_scope

    def changed(*args, **kwargs):
        return {**read(*args, **kwargs), "policy_revision": "new-policy"}

    monkeypatch.setattr(ap_practice, "read_ap_scope", changed)
    for response in (
        client.get(url), client.post(START, json=FIRST),
        client.post(url, json={"decisionId": data["decisionId"], "revision": REVISION}),
    ):
        assert response.status_code == 409
        assert not ({"witnesses", "review"} & response.json().keys())
    monkeypatch.setattr(ap_practice, "read_ap_scope", read)
    assert client.get(url).json() == data


def test_practice_notebook_cannot_be_reclassified_as_a_real_study_or_payment(client):
    from axiom import assessments, engagements, protocol, store

    exercise, _ = begin(client)
    bp = exercise["blueprintId"]
    db = client.app.state.database
    trial = {key: "test" for key in store.TRIAL_FIELDS}
    trial.update(basis="operator_replay", measures=["units"])
    for action, payload in (
        (assessments.create_assessment, {"session_id": "a", "case_key": "b", "question": "why", "answer": "c"}),
        (protocol.save_session, {"session_id": "a", "outcome": "cash received"}),
        (field.create_cohort, {"kind": "interview", "name": "Operators", "eligibility_rule": "x",
                               "definition": "x", "observation_window": "x", "grader": "x",
                               "criteria": "x", "declared_by": "x"}),
        (engagements.create_learning_record, {"learner": "anon", "case_key": "a"}),
        (engagements.record_artifact, {"track": "buyer", "kind": "customer_problem", "scope": "demo"}),
        (store.create_trial, trial),
    ):
        with pytest.raises(ApiProblem) as error:
            action(db, bp, payload)
        assert error.value.code == "practice_not_eligible"
    assert client.get(f"/api/blueprints/{bp}/ap-practice").json() == exercise
