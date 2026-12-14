"""Provider-bound drafts must be safe at dispatch, delivery and cache replay."""

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest

from axiom import actions, envelope
from tests.corpus_harness import CapturingFixture
from tests.test_skills import STRESS_ARGS, _source, branch_with_source, client_with_skills, request_body


def _runs(client):
    with client.app.state.database.connection() as tx:
        return [tuple(r) for r in tx.execute("SELECT status, charged_microusd FROM ai_runs")]


def _share(client, context, scope):
    response = client.patch(f"/api/sources/{context['source']['id']}/share", json={"share_scope": scope})
    assert response.status_code == 200


def _save(client, context, graph):
    response = client.put(f"/api/branches/{context['branch_id']}", json={"base_rev": 0, "graph": graph})
    assert response.status_code == 200, response.text


class _Queue:
    """Hold the real generation slot until the first validation is complete."""

    def __init__(self):
        self.slot = threading.Lock()
        self.queued = threading.Event()

    def __enter__(self):
        self.queued.set()
        self.slot.acquire()

    def __exit__(self, *_):
        self.slot.release()


@pytest.mark.parametrize("change", ["private", "revision", "expiry", "provider", "unchanged"])
def test_queue_checks_current_authority_before_capturing_or_reserving(tmp_path, monkeypatch, change):
    fixture = CapturingFixture()
    client = client_with_skills(tmp_path, provider=fixture)
    ctx = branch_with_source(client)
    request = request_body(ctx, "deconstruct")
    queue = _Queue()
    monkeypatch.setattr(actions, "_GENERATION_LOCK", queue)
    with ThreadPoolExecutor(max_workers=1) as pool:
        with queue.slot:
            response = pool.submit(client.post, "/api/deconstruct", json=request)
            assert queue.queued.wait(timeout=8)
            if change == "private":
                _share(client, ctx, "private")
            elif change == "revision":
                graph = client.get(f"/api/branches/{ctx['branch_id']}").json()["graph"]
                graph["nodes"][0]["data"]["title"] = "New version"
                _save(client, ctx, graph)
            elif change == "expiry":
                expired = envelope._now() + envelope.ENVELOPE_TTL + timedelta(seconds=1)
                monkeypatch.setattr(envelope, "_now", lambda: expired)
            elif change == "provider":
                client.app.state.provider = CapturingFixture()
            reserved_early = _runs(client)
        result = response.result(timeout=10)
    if change == "unchanged":
        assert result.status_code == 200 and fixture.packets[0]["spans"]
        assert len(_runs(client)) == 1
    else:
        assert result.status_code in (409, 422)
        assert not fixture.packets and not client.app.state.provider.packets
        assert not _runs(client) and not client.app.state.preview_cache.get(request["request_id"])
        assert "The reviewer signs" not in result.text
    assert not reserved_early


@pytest.mark.parametrize("bad_output", [True, False])
def test_changed_policy_after_call_drops_draft_even_on_fallback_but_keeps_accounting(tmp_path, bad_output):
    class RevokeDuringCall(CapturingFixture):
        def generate(self, action, packet, response_schema=None, settings=None):
            raw = super().generate(action, packet, response_schema, settings)
            _share(client, ctx, "private")
            return "bad-json" if bad_output else raw

    client = client_with_skills(tmp_path, provider=RevokeDuringCall())
    ctx = branch_with_source(client)
    request = request_body(ctx, "deconstruct")
    result = client.post("/api/deconstruct", json=request)
    assert result.status_code in (409, 422)
    assert "The reviewer signs" not in result.text and "payload" not in result.json()
    assert not client.app.state.preview_cache.get(request["request_id"])
    assert _runs(client) == [("settled", 0 if bad_output else actions.FIXTURE_MICROUSD)]


@pytest.mark.parametrize("change", ["provider", "fingerprint", "expiry", "none"])
def test_preview_cache_requires_the_same_live_permission_and_destination(tmp_path, monkeypatch, change):
    fixture = CapturingFixture()
    client = client_with_skills(tmp_path, provider=fixture)
    ctx = branch_with_source(client)
    request = request_body(ctx, "deconstruct")
    first = client.post("/api/deconstruct", json=request)
    assert first.status_code == 200
    headers = {}
    if change == "provider":
        headers = {"X-AXIOM-Expected-Provider": "wrong-destination"}
    elif change == "fingerprint":
        current = actions.read_envelope
        monkeypatch.setattr(actions, "read_envelope", lambda *a, **kw: {
            **current(*a, **kw), "permitted_fingerprint": "0" * 64,
        })
    elif change == "expiry":
        expired = envelope._now() + envelope.ENVELOPE_TTL + timedelta(seconds=1)
        monkeypatch.setattr(envelope, "_now", lambda: expired)
    response = client.post("/api/deconstruct", json=request, headers=headers)
    if change == "none":
        assert response.status_code == 200 and response.json() == first.json()
    else:
        assert response.status_code == 409 and "payload" not in response.json()
    assert len(fixture.packets) == len(_runs(client)) == 1


def _observation(client, ctx, *, node="review", field="activeSeconds", scope="shareable"):
    result = client.post(f"/api/branches/{ctx['branch_id']}/logs", json={
        "base_rev": 0, "node_id": node, "input_key": field, "observed_at": "2026-12-01",
        "source_type": "synthetic", "sample_scope": "one case", "observation": "Timing marker.",
        "value_text": "1080", "unit": "seconds", "verdict": "unresolved", "share_scope": scope,
    })
    assert result.status_code == 201, result.text
    return result.json()["id"]


@pytest.mark.parametrize("origin", ["exact", "sibling_step", "different_field", "fork", "other_project"])
def test_observation_must_name_this_branch_card_and_input_for_numeric_use(tmp_path, origin):
    fixture = CapturingFixture()
    client = client_with_skills(tmp_path, provider=fixture)
    ctx = branch_with_source(client)
    claim = _observation(
        client, branch_with_source(client) if origin == "other_project" else ctx,
        node="identify" if origin == "sibling_step" else "review",
        field="setupSeconds" if origin == "different_field" else "activeSeconds",
    )
    path = f"/api/branches/{ctx['branch_id']}"
    graph = client.get(path).json()["graph"]
    card = next(n["data"] for n in graph["nodes"] if n["id"] == "review")
    card["activeSeconds"] = 1080
    card["fieldMeta"] = {"activeSeconds": {"claimId": claim}}
    _save(client, ctx, graph)
    revision = 1
    if origin == "fork":
        child = client.post(path + "/fork", json={"child_id": "variant", "base_rev": 1, "name": "Variant"})
        assert child.status_code == 201
        ctx = {**ctx, "branch_id": "variant"}
        revision = 0
    response = client.post("/api/deconstruct", json={**request_body(ctx, "deconstruct"), "base_rev": revision})
    assert response.status_code == 200
    review = next(n["data"] for n in fixture.packets[0]["nodes"] if n["id"] == "review")
    assert ("activeSeconds" in review) == (origin == "exact")
    request = {**request_body(ctx, "stress"), "base_rev": revision, "args": STRESS_ARGS}
    numeric = client.post("/api/stress", json=request)
    assert numeric.status_code == (200 if origin == "exact" else 422)
    assert len(fixture.packets) == len(_runs(client)) == (2 if origin == "exact" else 1)


@pytest.mark.parametrize("restriction", ["source", "log", "clear"])
def test_private_quantity_cannot_reenter_via_prefilled_stress_contract(tmp_path, restriction):
    fixture = CapturingFixture()
    client = client_with_skills(tmp_path, provider=fixture)
    ctx = branch_with_source(client)
    if restriction == "source":
        _source(client, ctx, "Private", "Timing marker.", "private")
    elif restriction == "log":
        _observation(client, ctx, scope="private")
    request = request_body(ctx, "stress")
    contract = {"demand_units": 11, "capacity_units": 4}
    denied = client.post("/api/stress", json={**request, "args": {**STRESS_ARGS, "contract": contract}})
    if restriction == "clear":
        assert denied.status_code == 200 and fixture.packets[0]["args"]["contract"] == contract
        assert len(_runs(client)) == 1
    else:
        assert denied.status_code == 422 and denied.json()["code"] == "provider_blocked"
        assert not fixture.packets and not _runs(client)
        # An explicitly requested nonnumeric question still works.
        assert client.post("/api/stress", json=request).status_code == 200
        assert fixture.packets[0]["args"]["contract"] is None
        assert not any("activeSeconds" in n["data"] for n in fixture.packets[0]["nodes"])


@pytest.mark.parametrize("skill", ["stress", "audit"])
def test_superseded_span_cannot_authenticate_a_current_decision(tmp_path, skill):
    fixture = CapturingFixture()
    client = client_with_skills(tmp_path, provider=fixture)
    ctx = branch_with_source(client)
    result = client.post(f"/api/blueprints/{ctx['blueprint_id']}/sources", json={
        "title": "Correction", "text": "This no longer applies.", "source_key": ctx["source"]["source_key"],
        "share_scope": "shareable",
    })
    assert result.status_code == 201
    request = request_body(ctx, skill)
    response = client.post("/api/" + skill, json=request)
    assert response.status_code in (409, 422) and not _runs(client) and not fixture.packets
    request["source_spans"] = [{"source_id": result.json()["id"], "start": 0, "end": 20}]
    assert client.post("/api/" + skill, json=request).status_code == 200


@pytest.mark.parametrize("change", [
    "challenge", "stress", "counts", "duplicate", "unknown_gate", "no_gate", "audit_scope", "unchanged",
])
def test_typed_draft_must_answer_the_issued_target_and_actual_review(tmp_path, change):
    class Incorrect(CapturingFixture):
        edited = False

        def generate(self, action, packet, response_schema=None, settings=None):
            result = json.loads(super().generate(action, packet, response_schema, settings))
            if change in ("stress", "challenge"):
                assert result["target_id"] == "review" and "identify" in {n["id"] for n in packet["nodes"]}
                result["target_id"] = "identify"
            elif change == "counts":
                result.update(release_count=5, hold_count=5)
            elif change == "duplicate":
                first = result["findings"][0]
                held = 5 if first["decision"] == "hold" else 0
                result.update(findings=[first] * 5, hold_count=held, release_count=5 - held)
            elif change in ("unknown_gate", "no_gate"):
                record = next(x for x in result["findings"] if x["node_id"] == "review")
                assert record["decision"] == "hold"
                record.update(decision="release", finding="Recorded gate passed.", missing_fact="")
                result["hold_count"] -= 1
                result["release_count"] += 1
            elif change == "audit_scope":
                result["scope"] = "ownership"
            self.edited = True
            return json.dumps(result)

    fixture = Incorrect()
    client = client_with_skills(tmp_path, provider=fixture)
    ctx = branch_with_source(client)
    skill = change if change in ("challenge", "stress") else "audit"
    request = request_body(ctx, skill)
    if change in ("unknown_gate", "no_gate"):
        graph = client.get(f"/api/branches/{ctx['branch_id']}").json()["graph"]
        card = next(n["data"] for n in graph["nodes"] if n["id"] == "review")
        if change == "no_gate":
            card["gates"] = []
        else:
            card["gates"][0]["state"] = "unknown"
        _save(client, ctx, graph)
        request["base_rev"] = 1
    response = client.post("/api/" + skill, json=request)
    assert response.status_code == 200 and fixture.edited
    result = response.json()
    assert result["measures"]["fallback"] == (change != "unchanged")
    assert result["measures"]["reference_failures"] == int(change != "unchanged")
    if skill == "audit":
        rows = result["payload"]["findings"]
        assert result["payload"]["scope"] == "evidence"
        assert len({r["node_id"] for r in rows}) == len(rows)
        assert result["payload"]["release_count"] == sum(r["decision"] == "release" for r in rows)
    else:
        assert result["payload"]["target_id"] == "review"


@pytest.mark.parametrize("action", ["queue", "cache"])
def test_withdraw_reinstate_cannot_renew_an_old_provider_request(tmp_path, monkeypatch, action):
    fixture = CapturingFixture()
    client = client_with_skills(tmp_path, provider=fixture)
    ctx = branch_with_source(client)
    request = request_body(ctx, "deconstruct")

    def renew():
        path = f"/api/blueprints/{ctx['blueprint_id']}/withdrawals"
        details = {"reason": "Synthetic boundary change", "actor": "Reviewer"}
        first = client.post(path, json={**details, "subject_kind": "source", "subject_id": ctx["source"]["id"]})
        assert first.status_code == 201
        assert client.post(f"{path}/{first.json()['id']}/reinstate", json=details).status_code == 201
        _share(client, ctx, "shareable")

    if action == "queue":
        queue = _Queue()
        monkeypatch.setattr(actions, "_GENERATION_LOCK", queue)
        with ThreadPoolExecutor(max_workers=1) as pool:
            with queue.slot:
                response = pool.submit(client.post, "/api/deconstruct", json=request)
                assert queue.queued.wait(timeout=8)
                renew()
            result = response.result(timeout=10)
        assert result.status_code == 409 and not _runs(client) and not fixture.packets
    else:
        assert client.post("/api/deconstruct", json=request).status_code == 200
        renew()
        result = client.post("/api/deconstruct", json=request)
        assert result.status_code == 409 and len(_runs(client)) == len(fixture.packets) == 1
    assert client.post("/api/deconstruct", json={**request, "request_id": "fresh"}).status_code == 200
