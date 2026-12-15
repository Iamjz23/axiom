"""Dual exports: one current, minimized snapshot; explicit release or no download."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from axiom import envelope, store
from axiom.graph import GraphIn
from axiom.main import create_app
from test_envelope import link, share_source
from test_studio import branch, client, observed_packet, packet, post

CANARY = "NEVER_PRIVATE_456"


def prepare(client, key, rev=0, fmt="bundle", **other):
    return client.post(f"/api/branches/{key}/studio-export/prepare",
                       json={"base_rev": rev, "format": fmt, **other})


def ready(client, key, *args):
    response = prepare(client, key, *args)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert CANARY not in response.text
    return response.json()


def release(client, key, data, **changes):
    body = {k: data[k] for k in ("format", "base_rev", "token", "generation_id")}
    return client.post(f"/api/branches/{key}/studio-export/release", json={**body, **changes})


def refused(response, code, target=None):
    assert response.status_code == 409, response.text
    data = response.json()
    assert data["code"] == code and CANARY not in response.text
    assert not {"snapshot", "token", "released"}.intersection(data)
    if target:
        assert target in data["details"]["targets"]


def save(client, key, graph):
    r = client.put(f"/api/branches/{key}", json={"base_rev": 0, "graph": graph})
    assert r.status_code == 200, r.text


def fork(client, key):
    graph = branch(client, key)["graph"]
    graph["nodes"][4]["data"]["activeSeconds"] = 150
    response = client.post(f"/api/branches/{key}/fork", json={
        "base_rev": 0, "graph": graph, "name": CANARY, "child_id": "variant",
    })
    assert response.status_code == 201, response.text
    return "variant"


def test_one_snapshot_across_formats_no_free_text_or_ids(client):
    body = packet()
    body["title"] = CANARY
    body["domain_kpis"][0]["label"] = CANARY
    body["shadow_work"][0]["label"] = CANARY
    bp, key = post(client, body)
    raw = branch(client, key)["graph"]
    original = raw["nodes"]
    pool = original[7]["data"]
    for index in (3, 4, 7):
        original[index]["data"]["resourceId"] = CANARY
    pool["resourceLabel"] = CANARY
    original[0]["data"].update(title=CANARY, actor=CANARY, detail=CANARY, unitLabel=CANARY)
    original[1]["position"] = {"x": 988888, "y": 5678}
    original[1]["data"]["queueWaitSeconds"] = 300
    original[1]["data"]["provenance"][CANARY] = "observed"
    split = original[2]["data"]
    split.update(order="observed", observedCases=[
        {"id": CANARY+str(i), "route": ("standard" if i < 8 else "exception"), "source": CANARY}
        for i in range(10)
    ], holdGate=CANARY, holdPlacement="after_exception")
    split["provenance"]["observedCases"] = "observed"
    source = share_source(client.app.state.database, bp, title=CANARY)
    raw["nodes"].append({"id": CANARY, "position": {"x": 0, "y": 0}, "data": {
        "family": "evidence", "title": CANARY, "sourceId": source, "quote": CANARY,
        "gates": [{"id": CANARY, "state": "fail", "condition": CANARY, "reviewer": CANARY,
                   "sourceId": source}, {"id": "delivery_window", "state": "pass", "reviewer": CANARY}],
    }})
    save(client, key, raw)
    rows = [ready(client, key, 1, fmt) for fmt in ("bundle", "battle_card", "simulator")]
    assert len({r["token"] for r in rows}) == 3
    assert len({r["generation_id"] for r in rows}) == 1
    for data in rows:
        snap = data["snapshot"]
        assert data["base_rev"] == 1 and snap == rows[0]["snapshot"]
        assert snap["version"] == 1 and snap["comparison"] == "unpaired" and snap["before"] is None
        for secret in (bp, key, source, "ap-demand", "ap-exception", "988888", "'sourceId':", "'claimId':"):
            assert secret not in str(snap)
        assert data["expires_at"].endswith("Z")
        response = release(client, key, data)
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        assert response.json() == {"base_rev": 1, "format": data["format"], "released": True}
        refused(release(client, key, data), "export_stale")
    current = rows[0]["snapshot"]["current"]
    safe = current["graph"]
    GraphIn.model_validate(safe)
    nodes = safe["nodes"]
    assert nodes[0]["data"]["title"] == "Demand 1"
    assert nodes[1]["data"]["title"] == "Check invoice details"
    assert nodes[1]["data"]["queueWaitSeconds"] == 300
    # The uppercase sentinel sorts ahead of clerk by JS code-unit order.
    assert nodes[3]["data"]["resourceId"] == nodes[7]["data"]["resourceId"] == "p1"
    assert nodes[1]["data"]["resourceId"] == nodes[6]["data"]["resourceId"] == "p2"
    assert nodes[2]["data"]["observedCases"] == [
        {"id": "c"+str(i+1), "route": "standard" if i < 8 else "exception"} for i in range(10)]
    assert nodes[2]["data"]["holdGate"] == nodes[-1]["data"]["gates"][0]["id"] == "g1"
    assert nodes[-1]["data"]["gates"][1]["id"] == "delivery_window"
    assert [g["reviewer"] for g in nodes[-1]["data"]["gates"]] == ["Reviewer 1"] * 2
    assert len(current["meta"]["shadow_work"]) == 2
    assert current["meta"]["confidence"] == {} and current["meta"]["node_context"] == {}
    assert current["meta"]["staffing"]["constraint_id"] == "n8"
    assert branch(client, key)["graph"]["nodes"][0]["data"]["title"] == CANARY


@pytest.mark.parametrize(("family", "term", "value"), [
    ("demand", "buyerMaxDays", 3),
    ("demand", "committedLoad", "PRIVATE_COMMITTED_LOAD"),
    ("economics", "perspective", "PRIVATE_PAYER"),
])
def test_changed_service_contract_never_exports_a_matched_pair(client, family, term, value):
    _, parent = post(client, packet())
    graph = branch(client, parent)["graph"]
    data = next(node["data"] for node in graph["nodes"] if node["data"]["family"] == family)
    assert data.get(term) != value
    data[term] = value
    result = client.post(f"/api/branches/{parent}/fork", json={
        "base_rev": 0, "graph": graph, "name": CANARY, "child_id": "changed-terms",
    })
    assert result.status_code == 201, result.text
    prepared = ready(client, "changed-terms")
    snapshot = prepared["snapshot"]
    assert snapshot["comparison"] == "unpaired" and snapshot["before"] is None
    assert "PRIVATE_COMMITTED_LOAD" not in str(snapshot) and "PRIVATE_PAYER" not in str(snapshot)
    assert release(client, "changed-terms", prepared).status_code == 200


def test_parent_movement_invalidates_release_and_next_export_is_unpaired(client):
    bp, key = post(client, packet())
    child = fork(client, key)
    ticket = ready(client, child)
    snap = ticket["snapshot"]
    assert snap["comparison"] == "matched"
    old = snap["before"]["graph"]["nodes"][4]
    new = snap["current"]["graph"]["nodes"][4]
    assert old["id"] == new["id"] and old["data"]["activeSeconds"] == 360 and new["data"]["activeSeconds"] == 150
    save(client, key, branch(client, key)["graph"])
    refused(release(client, child, ticket), "export_stale")
    fresh = ready(client, child)
    assert fresh["snapshot"]["comparison"] == "stale" and fresh["snapshot"]["before"] is None
    save(client, child, branch(client, child)["graph"])
    refused(release(client, child, fresh), "revision_conflict")
    refused(prepare(client, child, 0), "revision_conflict")


def test_private_quote_even_if_only_on_parent_blocks_all_formats(client):
    bp, key = post(client, observed_packet())
    child = fork(client, key)
    for fmt in ("bundle", "battle_card", "simulator"):
        refused(prepare(client, child, 0, fmt), "export_blocked", "sources")


@pytest.mark.parametrize("problem", ["private", "withdrawn", "private_log", "policy", "dependency"])
def test_scope_changes_invalidate_prepared_bundle(client, problem):
    bp, key = post(client, packet())
    db = client.app.state.database
    source = share_source(db, bp)
    ticket = ready(client, key)
    if problem == "private":
        store.set_source_share(db, source, "private")
    elif problem == "withdrawn":
        r = client.post(f"/api/blueprints/{bp}/withdrawals", json={
            "subject_kind": "source", "subject_id": source, "reason": CANARY, "actor": CANARY})
        assert r.status_code == 201
    elif problem == "private_log":
        store.add_field_log(db, key, {
            "node_id": "ap-intake", "input_key": "activeSeconds", "observed_at": "2026-12-01",
            "source_type": "operator_report", "sample_scope": CANARY, "observation": CANARY,
            "value_text": "1", "unit": "minutes", "verdict": "unresolved",
            "share_scope": "private", "base_rev": 0,
        })
    elif problem == "dependency":
        link(db, bp, ("calculation", "ap-standard"), ("field", "missing-card"), branch_id=key)
    else:
        share_source(db, bp, title=CANARY)
        refused(release(client, key, ticket), "export_stale")
        assert ready(client, key)["generation_id"] != ticket["generation_id"]
        return
    panel = {"private": "sources", "withdrawn": "review", "private_log": "field",
             "dependency": "claims"}[problem]
    refused(release(client, key, ticket), "export_blocked", panel)
    refused(prepare(client, key), "export_blocked", panel)
    refused(release(client, key, ticket), "export_stale")


@pytest.mark.parametrize("field", ["activeSeconds", "queueWaitSeconds", "gate_legacy", "claim"])
def test_missing_scope_is_not_permission(client, field):
    bp, key = post(client, packet())
    graph = branch(client, key)["graph"]
    target = graph["nodes"][1]["data"]
    if field == "gate_legacy":
        target.update(gates=[{"id": "gate", "state": "pass", "measured": "source "+CANARY+" \u00b7 secret"}])
    elif field == "claim":
        graph["nodes"].append({"id": "evidence", "position": {"x": 0, "y": 0},
                               "data": {"family": "evidence", "title": "example", "sourceId": CANARY}})
    else:
        target[field] = 55
        target["fieldMeta"][field] = {"claimId": CANARY}
    save(client, key, graph)
    refused(prepare(client, key, 1), "export_blocked", "sources" if field in ("gate_legacy", "claim") else "field")


def test_strict_request_binding_expiry_and_restart(client, monkeypatch):
    bp, key = post(client, packet())
    child = fork(client, key)
    for invalid in ({"snapshot": CANARY}, {"format": CANARY}, {"base_rev": True}):
        response = prepare(client, key, **invalid)
        assert response.status_code == 422 and CANARY not in response.text
    for change in ({"format": "simulator"}, {"generation_id": "a" * 64}, {"base_rev": 1}):
        ticket = ready(client, key)
        refused(release(client, key, ticket, **change), "export_stale")
        refused(release(client, key, ticket), "export_stale")
    refused(release(client, child, ready(client, key)), "export_stale")
    ticket = ready(client, key)
    with TestClient(create_app(client.app.state.settings)) as restarted:
        refused(release(restarted, key, ticket), "export_stale")
    expires = datetime.fromisoformat(ticket["expires_at"].replace("Z", "+00:00"))
    monkeypatch.setattr(envelope, "_now", lambda: expires+timedelta(seconds=1))
    refused(release(client, key, ticket), "export_expired")


def test_simultaneous_release_grants_only_one_download(client):
    _, key = post(client, packet())
    ticket = ready(client, key)
    start = Barrier(2)

    def race(_):
        start.wait(timeout=5)
        return release(client, key, ticket).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(race, range(2))) == [200, 409]


def test_failure_reading_envelope_never_releases_or_preserves_token(client, monkeypatch):
    _, key = post(client, packet())
    receipt = ready(client, key)
    with monkeypatch.context() as patch:
        def fail(*args):
            raise RuntimeError(CANARY)
        patch.setattr(envelope, "read_envelope", fail)
        with TestClient(client.app, raise_server_exceptions=False) as guarded:
            response = release(guarded, key, receipt)
        assert response.status_code >= 500 and CANARY not in response.text
    refused(release(client, key, receipt), "export_stale")
    assert release(client, key, ready(client, key)).status_code == 200


@pytest.mark.parametrize("fault", ["volume", "currency", "unit", "cohort", "outcome", "split"])
def test_changed_contract_is_never_described_as_matched(client, fault):
    _, key = post(client, packet())
    child = fork(client, key)
    graph = branch(client, child)["graph"]
    cards = graph["nodes"]
    if fault == "volume":
        cards[0]["data"]["requestedUnits"] = 9
        cards[2]["data"]["standardCases"] = 7
    elif fault == "currency":
        cards[5]["data"]["currency"] = "USD"
    elif fault == "split":
        cards[2]["data"]["order"] = "exception_first"
    else:
        cards[0]["data"][{"unit":"unitOfWork", "outcome":"outcomeDefinition", "cohort":"cohort"}[fault]] = CANARY
    save(client, child, graph)
    snap = ready(client, child, 1)["snapshot"]
    assert snap["before"] is None and snap["comparison"] == "unpaired"


def test_alias_cannot_turn_a_malformed_release_gate_into_a_valid_approval(client):
    _, key = post(client, packet())
    graph = branch(client, key)["graph"]
    graph["nodes"][1]["data"]["gates"] = [{"id": "   ", "state": "pass"}]
    save(client, key, graph)
    refused(prepare(client, key, 1), "export_blocked", "review")


def test_exact_quantity_mask_and_partial_permission_are_fatal(client, monkeypatch):
    _, key = post(client, packet())
    saved = envelope.read_envelope

    def changed(*args):
        policy = saved(*args)
        policy["permitted_fact_ids"].remove("capacity")
        return policy

    monkeypatch.setattr(envelope, "read_envelope", changed)
    refused(prepare(client, key), "export_blocked", "review")


def test_expiry_at_end_of_recheck_is_still_refused(client, monkeypatch):
    _, key = post(client, packet())
    saved = envelope.read_envelope
    ticket = ready(client, key)
    expires = datetime.fromisoformat(ticket["expires_at"].replace("Z", "+00:00"))

    def slow(*args):
        policy = saved(*args)
        monkeypatch.setattr(envelope, "_now", lambda: expires)
        return policy

    monkeypatch.setattr(envelope, "read_envelope", slow)
    refused(release(client, key, ticket), "export_expired")


def test_one_transaction_for_both_reads_then_recheck_catches_competing_change(client, monkeypatch):
    bp, key = post(client, packet())
    child = fork(client, key)
    db = client.app.state.database
    source = share_source(db, bp)
    saved = envelope.read_envelope
    scopes = []
    # Use WAL for this temporary DB so a concurrent write can actually
    # commit between the current and parent reads, not wait for this reader.
    with db.connection() as tx:
        assert tx.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"

    def race(*args):
        policy = saved(*args)
        scopes.append(policy["sources"][0]["scope"])
        if len(scopes) == 1:
            store.set_source_share(db, source, "private")
        return policy

    with monkeypatch.context() as patch:
        patch.setattr(envelope, "read_envelope", race)
        ticket = ready(client, child)
    assert scopes == ["shareable", "shareable"]
    refused(release(client, child, ticket), "export_blocked", "sources")


def test_withdraw_reinstate_requires_new_consent(client):
    bp, key = post(client, packet())
    source = share_source(client.app.state.database, bp)
    ticket = ready(client, key)
    path = f"/api/blueprints/{bp}/withdrawals"
    withheld = client.post(path, json={"subject_kind": "source", "subject_id": source,
                                      "reason": CANARY, "actor": CANARY})
    assert withheld.status_code == 201
    restored = client.post(path+"/"+withheld.json()["id"]+"/reinstate", json={"reason": CANARY, "actor": CANARY})
    assert restored.status_code == 201
    # Reinstatement permits re-sharing, not automatic re-publication.
    refused(prepare(client, key), "export_blocked", "sources")
    store.set_source_share(client.app.state.database, source, "shareable")
    refused(release(client, key, ticket), "export_stale")
    assert ready(client, key)["generation_id"] != ticket["generation_id"]


@pytest.mark.parametrize("change", [
    "removed", "state", "reviewer", "condition", "measured", "source", "scope", "placement",
    "missing", "attribute", "predicate", "owner", "same", "timing", "capacity", "price",
])
def test_legacy_bundle_compares_the_actual_release_contract_before_aliasing(client, change):
    bp, key = post(client, packet())
    source = share_source(client.app.state.database, bp)
    graph = branch(client, key)["graph"]
    data = {n["id"]: n["data"] for n in graph["nodes"]}
    gate = {"id": "approval", "state": "fail", "reviewer": CANARY, "measured": "Unchecked",
            "condition": "Only reviewed payments", "sourceId": source}
    data["ap-intake"]["gates"] = [gate]
    data["ap-split"].update(holdGate="approval", holdPlacement="before_exception")
    save(client, key, graph)
    if change == "removed":
        data["ap-intake"]["gates"] = []
        data["ap-split"].update(holdGate=None, holdPlacement=None)
    elif change == "scope":
        data["ap-split"].update(holdGate=None, holdPlacement=None)
    elif change == "placement":
        data["ap-split"]["holdPlacement"] = "after_exception"
    elif change == "state":
        gate["state"] = "pass"
    elif change in ("reviewer", "condition", "measured"):
        gate[change] = "Changed"
    elif change == "source":
        gate["sourceId"] = None
    elif change == "missing":
        data["ap-split"]["missing"] = "exception"
    elif change == "attribute":
        data["ap-split"]["attribute"] = "receipt"
    elif change == "predicate":
        data["ap-split"]["standardWhen"] = "cleared"
    elif change == "owner":
        data["ap-demand"]["decisionOwner"] = "Controller"
    elif change == "timing":
        data["ap-exception"]["activeSeconds"] = 150
    elif change == "capacity":
        next(d for d in data.values() if d["family"] == "constraint")["availableSeconds"] = 1800
    elif change == "price":
        data["ap-demand"]["unitPriceCents"] = 1200

    created = client.post(f"/api/branches/{key}/fork", json={
        "base_rev": 1, "graph": graph, "name": CANARY, "child_id": "variant",
    })
    assert created.status_code == 201, created.text
    ticket = ready(client, "variant")
    snapshot = ticket["snapshot"]
    matched = change in {"same", "timing", "capacity", "price"}
    assert snapshot["comparison"] == ("matched" if matched else "unpaired")
    assert (snapshot["before"] is not None) == matched
    assert snapshot["current"]["graph"]["nodes"]
    assert release(client, "variant", ticket).status_code == 200


@pytest.mark.parametrize("change", ["owner", "owner_removed", "title", "quality", "cohort", "order", "case_source"])
def test_owner_and_observed_evidence_precede_ordinary_aliases(client, change):
    _, key = post(client, packet())
    graph = branch(client, key)["graph"]
    data = {n["id"]: n["data"] for n in graph["nodes"]}
    demand = data["ap-demand"]
    assert demand["decisionOwner"] == "AP lead"
    if change == "case_source":
        split = data["ap-split"]
        split.update(order="observed", observedCases=[
            {"id": f"exact-{i}", "route": "standard" if i < 8 else "exception"} for i in range(10)
        ])
        split["provenance"]["observedCases"] = "observed"
        save(client, key, graph)
        split["observedCases"][0]["source"] = CANARY
    elif change == "order":
        data["ap-split"]["order"] = "exception_first"
    else:
        field, value = {
            "owner": ("decisionOwner", "Procurement lead"),
            "owner_removed": ("decisionOwner", None), "title": ("title", CANARY),
            "quality": ("qualityFloor", CANARY), "cohort": ("cohort", CANARY),
        }[change]
        demand[field] = value
    response = client.post(f"/api/branches/{key}/fork", json={
        "base_rev": int(change == "case_source"), "graph": graph, "name": CANARY, "child_id": "variant",
    })
    assert response.status_code == 201, response.text
    ticket = ready(client, "variant")
    snap = ticket["snapshot"]
    assert snap["comparison"] == ("matched" if change == "title" else "unpaired")
    assert (snap["before"] is not None) is (change == "title")
    assert snap["current"]["graph"]["schema_version"] == 2
    assert not any(x in str(snap) for x in ("AP lead", "Procurement lead", "decisionOwner", CANARY))
    assert release(client, "variant", ticket).status_code == 200
