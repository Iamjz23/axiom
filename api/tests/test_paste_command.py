"""Project saved, paste acknowledgement missing: recover only the original live command."""
import pytest

from tests.test_case_intake import client

PRIVATE = "SYNTH-PRIVATE-room"
BODY = {
    "title": "Private note", "source_type": "pasted", "text": PRIVATE + "🧾\r\nsecond",
    "source_id": "src_1234567890abcdef", "source_key": "key_1234567890abcdef",
    "share_scope": "private", "base_rev": 0,
}


def project(c):
    item = c.post("/api/blueprints", json={"title": "A test board"}).json()
    return "/api/blueprints/" + item["blueprint"]["id"], item["branch_id"]


def failed(r, status=409):
    assert r.status_code == status and r.headers.get("cache-control") == "no-store"
    assert PRIVATE not in r.text and BODY["source_id"] not in r.text


def test_exact_live_paste_retry_with_scoped_consent_and_same_project(client):
    url, branch = project(client)
    other, foreign = project(client)
    data = {**BODY, "branch_id": branch}
    post = lambda **other: client.post(url + "/sources", json={**data, **other})
    first = post()
    assert first.status_code == 201 and first.headers.get("cache-control") == "no-store"
    assert post().json() == first.json()
    assert client.get("/api/sources/" + BODY["source_id"]).json()["text"] == data["text"]
    for patch in [
        {"branch_id": foreign}, {"base_rev": 1}, {"source_id": "other"}, {"title": PRIVATE},
        {"text": data["text"].rstrip("d")}, {"source_key": "other"},
        {"share_scope": "shareable"}, {"author": PRIVATE}, {"source_type": "public_document"},
    ]:
        failed(post(**patch))
    failed(client.post(other + "/sources", json={**data, "branch_id": foreign}))
    assert len(client.get(url + "/sources").json()["items"]) == 1
    assert not client.get(other + "/sources").json()["items"]
    path = url + "/withdrawals"
    why = {"actor": "Synthetic", "reason": "Test"}
    r = client.post(path, json={**why, "subject_kind":"source", "subject_id":data["source_id"]})
    assert r.status_code == 201
    failed(post())
    assert client.post(path + "/" + r.json()["id"] + "/reinstate", json=why).status_code == 201
    failed(post())


def test_invalid_scope_does_not_reflect_private_input_or_create_a_version(client):
    url, branch = project(client)
    data = {**BODY, "branch_id": branch}
    for patch in [{"base_rev":False}, {"branch_id":None}, {"base_rev":None},
                  {"source_id":None}, {"source_key":None}, {"extra":PRIVATE}]:
        failed(client.post(url + "/sources", json={**data, **patch}),422)
    assert not client.get(url + "/sources").json()["items"]


@pytest.mark.parametrize("initial", [False, True])
def test_paste_cannot_follow_a_new_graph_revision(client, initial):
    url, branch = project(client)
    data = {**BODY, "branch_id": branch}
    if initial:
        assert client.post(url + "/sources",json=data).status_code == 201
    path = "/api/branches/" + branch
    graph = client.get(path).json()["graph"]
    assert client.put(path,json={"graph":graph, "base_rev":0}).status_code == 200
    failed(client.post(url + "/sources",json=data))
    assert len(client.get(url + "/sources").json()["items"]) == int(initial)
