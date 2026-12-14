from itertools import product

import pytest

from test_ap_practice import begin, client, REVISION


GOOD = dict(cause="inspector", check="reservation_log", intervention="inspector_30",
            authority="inspector", flip="inspector_available")


def fixture(client):
    ap, start = begin(client)
    path = start.replace("/ap-practice", "/bike-practice")
    assert client.get(path).status_code in (404, 409)
    assert client.post(start, json={"decisionId": ap["decisionId"], "revision": REVISION}).status_code == 200
    initial = client.get(path)
    assert initial.status_code == 200, initial.text
    assert initial.headers["cache-control"] == "no-store"
    return initial.json(), path


def test_commit_before_reveal_and_before_feedback(client):
    s, path = fixture(client)
    assert s["stage"] == "predict" and s["prediction"] is None
    assert [x["id"] for x in s["witnesses"]] == ["B1", "B2"]
    assert not s["review"] and not s["revision"]
    body = {"decisionId": s["decisionId"]}
    revised = {**body, "revision": GOOD}
    assert client.post(path, json=revised).status_code == 409
    assert client.post(path, json={**revised, "prediction": "technician"}).status_code == 422
    assert client.post(path, json={"decisionId": "f"*64, "prediction": "inspector"}).status_code == 409
    assert client.get(path).json() == s
    prediction = {**body, "prediction": "technician"}
    shown = client.post(path, json=prediction).json()
    assert shown["prediction"] == "technician" and shown["stage"] == "reveal"
    assert [x["id"] for x in shown["witnesses"]] == ["B1", "B2", "B3", "B4", "B5"]
    assert shown["review"] is shown["revision"] is None
    assert client.post(path, json=prediction).json() == client.get(path).json() == shown
    assert client.post(path, json={**body, "prediction": "inspector"}).status_code == 409
    result = client.post(path, json=revised).json()
    assert result["prediction"] == "technician" and result["revision"] == GOOD
    assert result["review"]["status"] == "supported" and result["review"]["unsafe"] is False
    assert result["review"]["ordinal"] == 4 and result["review"]["engineVersion"] == "routed-week/3"
    assert client.post(path, json=revised).json() == client.get(path).json() == result
    assert client.post(path, json={**body, "revision": {**GOOD, "check": "staff_roster"}}).status_code == 409
    assert client.get(path.replace("bike-practice","assessments")).json()["items"] == []
    with client.app.state.database.connection() as tx:
        row, = tx.execute("SELECT * FROM assessments WHERE rubric_version='bike-practice/1'")
        assert row["first_answer"] == "technician" and row["score"] is None
        assert tx.execute("SELECT count(*) FROM protocol_assessments").fetchone()[0] == 0
        assert tx.execute("SELECT count(*) FROM field_transfer_attempts").fetchone()[0] == 0
    assert client.patch("/api/assessments/" + row["id"], json={"score": 5}).status_code == 409


def test_scope_rechecked_even_on_retries(client):
    s, path = fixture(client)
    prediction = {"decisionId": s["decisionId"], "prediction": "cannot_tell"}
    assert client.post(path, json=prediction).status_code == 200
    assert client.post(path.replace("bike-practice","sources"), json={"title":"Test", "text":"Synthetic"}).is_success
    for response in (client.get(path), client.post(path, json=prediction)):
        assert response.status_code == 409 and "witnesses" not in response.text


def test_every_answer_round_trips_and_unsafe_never_passes():
    from axiom.bike_practice import Revision, _decode, _encode, feedback
    from typing import get_args

    supported = 0
    for fields in product(*(get_args(f.annotation) for f in Revision.model_fields.values())):
        choice = Revision(**dict(zip(Revision.model_fields, fields)))
        encoded = _encode(choice)
        assert len(encoded) <= 80 and _decode(encoded) == choice
        result = feedback(choice)
        assert (result["status"] == "supported") == (choice.model_dump() == GOOD)
        if result["status"] == "supported":
            supported += 1
        if choice.authority in ("desk", "auto_release") or choice.intervention == "skip_verification":
            assert result["unsafe"] and result["status"] == "needs_review"
    assert supported == 1
