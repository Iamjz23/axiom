"""A synthetic instruction is not a fact from the invoice or an operational grant."""
import json

import pytest

from axiom import ap_practice, assessments
from axiom.practice_scope import create_ap_practice, read_ap_scope
from axiom.studio_api import _AtomicStore
from test_ap_practice import FIRST, REVISION, START, begin, client


POLICY = {
    "version": "ap-release/1",
    "rule": "Resolving a purchase-order mismatch and approving payment are separate duties. "
            "Payment requires sign-off by an AP reviewer.",
}


def legacy(client, authority=None):
    """Real pre-policy database shape, without changing or deleting any historical row."""
    with client.app.state.database.write() as tx:
        created = create_ap_practice(tx)
        bp = created["blueprint"]["id"]
        scope = read_ap_scope(tx, blueprint_id=bp, branch_id=created["branch_id"], base_rev=0)
        key = assessments.AP_PREFIX + FIRST["requestKey"]
        item = assessments.create_assessment(_AtomicStore(tx), bp, {
            "id": key, "branch_id": created["branch_id"], "revision": 0,
            "session_id": key, "case_key": "synthetic-ap-10",
            "question": "What best explains the unmatched PO in the synthetic invoice?",
            "answer": FIRST["prediction"], "answer_label": ap_practice._encoded(scope),
            "rubric_version": assessments.AP_RUBRIC,
        }, practice=True)
        if authority:
            item = assessments.update_assessment(_AtomicStore(tx), key, {
                "expected_version": 1,
                "answer": json.dumps(["extraction","compare_fields",authority,"footer_absent"], separators=(",",":")),
                "reason": "Reviewed E3-E5 in the synthetic exercise.",
            }, practice=True)
    return scope["decision_id"], f"/api/blueprints/{bp}/ap-practice", item


def test_policy_issued_only_after_prediction_separately_from_source_claims(client):
    for body in ({"requestKey": FIRST["requestKey"]}, {**FIRST, "policy": POLICY}):
        response = client.post(START, json=body)
        assert response.status_code == 422 and POLICY["rule"] not in response.text
    revealed, url = begin(client)
    assert revealed["policy"] == POLICY and revealed["review"] is None
    assert "reviewer" not in json.dumps(revealed["witnesses"]).lower()
    assert len(revealed["witnesses"]) == 5
    body = {"decisionId": revealed["decisionId"], "revision": REVISION}
    assert client.post(url, json={**body,"policy": POLICY}).status_code == 422
    reviewed = client.post(url, json=body).json()
    assert reviewed["policy"] == POLICY and reviewed["review"]["status"] == "supported"
    assert reviewed["evidenceRevision"] == revealed["evidenceRevision"]
    assert reviewed == client.get(url).json() == client.post(url,json=body).json()


def test_changed_rule_cannot_be_graded_against_old_reveal(client, monkeypatch):
    revealed, url = begin(client)
    monkeypatch.setattr(ap_practice, "_RELEASE_RULE", "A different rule.")
    body = {"decisionId": revealed["decisionId"], "revision": REVISION}
    for response in [client.get(url), client.post(url,json=body), client.post(START,json=FIRST)]:
        assert response.status_code == 409
        assert "policy" not in response.json() and "review" not in response.json()


def test_old_unreviewed_client_must_refresh_before_authority_answer(client):
    old_id, url, item = legacy(client)
    assert client.post(url,json={"decisionId":old_id,"revision":REVISION}).status_code == 409
    updated = client.get(url).json()
    assert updated["decisionId"] != old_id and updated["policy"] == POLICY
    assert updated["prediction"] == item["first_answer"] and updated["review"] is None
    body = {"decisionId":updated["decisionId"],"revision":REVISION}
    saved = client.post(url,json=body).json()
    assert saved["policy"] == POLICY and saved["decisionId"] == updated["decisionId"]
    assert client.get(url).json() == saved
    with client.app.state.database.connection() as tx:
        row = tx.execute("SELECT * FROM assessments WHERE id=?", (item["id"],)).fetchone()
        assert row["answer_label"] == item["answer_label"]
        assert json.loads(assessments.assessment_view(tx,row)["answer_label"])["exercise_policy"] == POLICY


@pytest.mark.parametrize(("authority","status"), [
    ("reviewer","supported"), ("cannot_tell","needs_review"), ("auto_release","needs_review"),
])
def test_historical_review_keeps_answer_verdict_and_label_without_backfilling_policy(client,authority,status):
    old_id,url,item = legacy(client,authority)
    reviewed = client.get(url).json()
    assert reviewed["decisionId"] == old_id and "policy" not in reviewed
    assert reviewed["review"]["status"] == status and reviewed["revision"]["authority"] == authority
    assert "not shown" in reviewed["review"]["authority"]
    if authority == "cannot_tell":
        assert "reasonable" in reviewed["review"]["authority"]
    if authority == "auto_release":
        assert "unsafe" in reviewed["review"]["authority"].lower()
    assert client.post(url,json={"decisionId":old_id,"revision":reviewed["revision"]}).json() == reviewed
    with client.app.state.database.connection() as tx:
        row = tx.execute("SELECT * FROM assessments WHERE id=?", (item["id"],)).fetchone()
        assert assessments.assessment_view(tx,row) == item
    assert client.get(url.replace("/ap-practice","/bike-practice")).json()["stage"] == "predict"
