"""DATA-2: a mixed-scope raw file stays private and only its reviewed columns leave.

"A shareable projection contains only explicitly reviewed columns, chosen rows and a
source-version link. Require header-wide coverage for any whole-file clearance and
invalidate the clearance when the header or source version changes. ... In the
mock-provider capture and final export, only the approved projection appears."
"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from axiom import envelope, fixtures, store
from axiom.config import Settings
from axiom.graph import GraphIn
from axiom.imports import projection as projection_module
from axiom.imports.mapping import Mapping
from axiom.main import create_app

SECRET = "ACME-PRIVATE-SUPPLIER-7741"
PRICE_SECRET = "9876.54"
TEXT = (
    "case_key,quantity,unit_price,supplier\n"
    f"CASE-1,2,{PRICE_SECRET},{SECRET}\n"
    f"CASE-2,3,12.50,{SECRET}\n"
)
MIXED = {
    "case_key": "shareable",
    "quantity": "shareable",
    "unit_price": "private",
    "supplier": "private",
}


class CaptureProvider:
    name = "capture"

    def __init__(self):
        self.packets = []

    def generate(self, action, packet, response_schema=None, settings=None):
        self.packets.append(packet)
        return json.dumps(fixtures.payload(action, packet))


def world(tmp_path: Path):
    provider = CaptureProvider()
    client = TestClient(create_app(Settings.for_test(tmp_path), provider=provider))
    created = client.post(
        "/api/blueprints",
        json={
            "title": "Projection",
            "mode": "business",
            "graph": {"schema_version": 1, "nodes": [], "edges": []},
        },
    ).json()
    return client, provider, created["blueprint"]["id"], created["branch_id"]


def commit(client, blueprint_id, text=TEXT, scopes=None, extra=None):
    mapping = {
        "case_key": "case_key",
        "currency": "CAD",
        "quantity": "quantity",
        "unit_price": "unit_price",
        "column_scopes": MIXED if scopes is None else scopes,
        **(extra or {}),
    }
    preview = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview", json={"text": text, "mapping": mapping}
    ).json()
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports",
        json={"text": text, "mapping": mapping, "preview_fingerprint": preview["preview_fingerprint"]},
    )
    assert response.status_code == 201, response.text
    return response.json()


def sources_by_id(client, blueprint_id):
    return {
        item["id"]: item
        for item in client.get(f"/api/blueprints/{blueprint_id}/sources").json()["items"]
    }


def envelope_scopes(client, blueprint_id, branch_id, destination="provider"):
    body = client.get(
        f"/api/blueprints/{blueprint_id}/outward-envelope",
        params={"destination": destination, "branch_id": branch_id},
    ).json()
    return {item["id"]: item["scope"] for item in body["sources"]}, body


def deconstruct(client, blueprint_id, branch_id, source_id, end, request_id):
    return client.post(
        "/api/deconstruct",
        json={
            "request_id": request_id,
            "blueprint_id": blueprint_id,
            "branch_id": branch_id,
            "base_rev": 0,
            "source_spans": [{"source_id": source_id, "start": 0, "end": end}],
            "args": {"topic": "Imported packets", "mode": "business"},
        },
    )


def test_a_mixed_scope_file_stays_private_and_its_projection_holds_only_reviewed_columns(tmp_path):
    client, _, blueprint_id, _ = world(tmp_path)
    receipt = commit(client, blueprint_id)
    assert receipt["share_scope"] == "private"
    projection = receipt["projection"]
    assert projection["columns"] == ["case_key", "quantity"]
    assert projection["current"] is True and projection["share_scope"] == "shareable"
    sources = sources_by_id(client, blueprint_id)
    assert sources[receipt["source_id"]]["share_scope"] == "private"
    projected = client.get(f"/api/sources/{projection['source_id']}").json()
    # Only reviewed columns, every row, nothing else; and a link to the exact raw version.
    assert projected["text"] == "case_key,quantity\nCASE-1,2\nCASE-2,3\n"
    assert SECRET not in projected["text"] and PRICE_SECRET not in projected["text"]
    raw = sources[receipt["source_id"]]
    link = projection_module.parse_link(projected["url"])
    assert link == {
        "raw_source_id": receipt["source_id"],
        "version": raw["version"],
        "sha256": raw["sha256"],
        "header_digest": projection_module.header_digest(
            ["case_key", "quantity", "unit_price", "supplier"]
        ),
    }
    # The same confirmation again is the same receipt and the same single projection.
    again = commit(client, blueprint_id)
    assert again["replayed"] is True and again["projection"]["source_id"] == projection["source_id"]
    kinds = [item["source_type"] for item in sources_by_id(client, blueprint_id).values()]
    assert kinds.count("csv_projection") == 1


def test_only_the_approved_projection_reaches_the_provider_packet(tmp_path):
    client, provider, blueprint_id, branch_id = world(tmp_path)
    receipt = commit(client, blueprint_id)
    raw_id = receipt["source_id"]
    projection_id = receipt["projection"]["source_id"]
    projected_text = client.get(f"/api/sources/{projection_id}").json()["text"]
    # The raw file cannot be sent, whatever span is asked for.
    refused = deconstruct(client, blueprint_id, branch_id, raw_id, len(TEXT), "req-raw")
    assert refused.status_code == 422 and refused.json()["code"] == "private_source"
    assert provider.packets == []
    # Positive control: the reviewed projection is sent, and it is the whole packet text.
    sent = deconstruct(client, blueprint_id, branch_id, projection_id, len(projected_text), "req-projection")
    assert sent.status_code == 200, sent.text
    quote = provider.packets[0]["spans"][0]["quote"]
    assert quote == projected_text
    packet = json.dumps(provider.packets[0])
    assert "CASE-1" in packet and "quantity" in packet
    assert SECRET not in packet and PRICE_SECRET not in packet and "unit_price" not in packet


def test_only_the_approved_projection_supports_a_claim_in_the_final_export(tmp_path):
    client, _, blueprint_id, branch_id = world(tmp_path)
    database = client.app.state.database  # type: ignore[attr-defined]
    receipt = commit(client, blueprint_id)
    graph = store.get_branch(database, branch_id)["graph"]

    def claim(node_id, source_id):
        return {
            "id": node_id,
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {"family": "evidence", "title": node_id, "sourceId": source_id, "review": "supported"},
        }

    graph["nodes"] += [
        claim("claim-from-raw", receipt["source_id"]),
        claim("claim-from-projection", receipt["projection"]["source_id"]),
    ]
    # A committed CSV freezes the baseline. Put annotations on a What-If
    # fork and enforce exactly the same privacy policy on every destination.
    locked = client.put(f"/api/branches/{branch_id}", json={"base_rev":0, "graph":graph})
    assert locked.status_code == 409 and locked.json()["code"] == "ground_truth_locked"
    variant = store.fork_branch(database, branch_id, child_id="review", name="Review", base_rev=0)
    store.save_branch(database, variant["id"], 0, GraphIn(**graph))
    original = store.get_branch(database, branch_id)
    assert original["rev"] == 0 and original["graph"]["nodes"] == []
    for destination in ("markdown", "print", "provider"):
        scopes, body = envelope_scopes(client, blueprint_id, variant["id"], destination)
        assert scopes[receipt["source_id"]] == "private"
        assert scopes[receipt["projection"]["source_id"]] == "shareable"
        assert body["permitted_claim_ids"] == ["claim-from-projection"], destination


def test_whole_file_clearance_needs_every_header_column_and_a_new_column_starts_private(tmp_path):
    client, _, blueprint_id, _ = world(tmp_path)
    receipt = commit(client, blueprint_id)
    refused = client.patch(f"/api/sources/{receipt['source_id']}/share", json={"share_scope": "shareable"})
    assert refused.status_code == 409 and refused.json()["code"] == "columns_not_reviewed"
    assert refused.json()["details"]["unreviewed_columns"] == ["unit_price", "supplier"]
    # Every column reviewed: no projection is needed and the whole file ships.
    cleared = commit(client, blueprint_id, scopes={name: "shareable" for name in MIXED})
    assert cleared["share_scope"] == "shareable" and cleared["projection"] is None
    # A refreshed export adds a column nobody classified: it is not in the projection and
    # the file as a whole is private again.
    refreshed = TEXT.replace("supplier", "supplier,shipment").replace(
        f",{SECRET}\n", f",{SECRET},SHIP-SECRET-55\n"
    )
    after = commit(client, blueprint_id, text=refreshed, scopes={name: "shareable" for name in MIXED})
    assert after["share_scope"] == "private"
    assert after["projection"]["columns"] == ["case_key", "quantity", "unit_price", "supplier"]
    projected = client.get(f"/api/sources/{after['projection']['source_id']}").json()["text"]
    assert "shipment" not in projected and "SHIP-SECRET-55" not in projected
    # Mapping level: the clearance covers the header it was given.
    mapping = Mapping(case_key="case_key", currency="CAD", column_scopes=dict(MIXED, supplier="shareable", unit_price="shareable"))
    assert mapping.share_scope(["case_key", "quantity", "unit_price", "supplier"]) == "shareable"
    assert projection_module.needs_projection(mapping, ["case_key", "quantity", "unit_price", "supplier", "shipment"])
    assert projection_module.reviewed_columns(
        mapping, ["case_key", "quantity", "unit_price", "supplier", "shipment"]
    ) == ["case_key", "quantity", "unit_price", "supplier"]


def test_a_changed_source_version_or_header_invalidates_the_projection(tmp_path):
    client, provider, blueprint_id, branch_id = world(tmp_path)
    database = client.app.state.database  # type: ignore[attr-defined]
    receipt = commit(client, blueprint_id)
    raw = sources_by_id(client, blueprint_id)[receipt["source_id"]]
    projection_id = receipt["projection"]["source_id"]
    assert envelope_scopes(client, blueprint_id, branch_id)[0][projection_id] == "shareable"
    # A new version of the raw source with an extra column (header changed).
    store.add_source(
        database, blueprint_id, title="Refreshed export", source_key=raw["source_key"],
        text=TEXT.replace("supplier", "supplier,shipment").replace(f",{SECRET}\n", f",{SECRET},S\n"),
        source_type="csv",
    )
    scopes, _ = envelope_scopes(client, blueprint_id, branch_id)
    assert scopes[projection_id] == "private"
    detail = client.get(f"/api/blueprints/{blueprint_id}/imports/{receipt['id']}").json()
    assert detail["projection"]["current"] is False
    assert "newer version" in detail["projection"]["stale_reason"]
    again = client.patch(f"/api/sources/{projection_id}/share", json={"share_scope": "shareable"})
    assert again.status_code == 409 and again.json()["code"] == "projection_stale"
    blocked = deconstruct(client, blueprint_id, branch_id, projection_id, 10, "req-stale")
    assert blocked.status_code == 422 and blocked.json()["code"] == "private_source"
    assert provider.packets == []
