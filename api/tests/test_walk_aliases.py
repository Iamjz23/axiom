"""V6.4: exported authority order retains the original reserved gate boundary."""

import pytest

from test_plan_export import bike
from test_plan_replay import setup_plan
from test_studio import branch, client, packet, post
from test_studio_export import prepare, release, save
from test_vector_replay import joint


@pytest.mark.parametrize("schema", [2, 3, 4])
def test_global_aliases_straddle_reserved_delivery_without_relabeling(schema, client):
    """These two authorities rank on opposite sides of delivery_window."""
    if schema == 2:
        _, key = post(client, packet())
        raw = branch(client, key)["graph"]
    elif schema == 3:
        setup_plan(client)
        key = "plan"
        raw = branch(client, key)["graph"]
    else:
        raw = bike()
    demand = next(n["data"] for n in raw["nodes"] if n["data"]["family"] == "demand")
    demand["gates"] = [
        {"id": "z_PRIVATE_ORDER_7", "state": "fail"},
        {"id": "delivery_window", "state": "fail"},
        {"id": "alpha_PRIVATE_ORDER_7", "state": "fail"},
    ]
    raw["nodes"].reverse()
    raw["edges"].reverse()
    version = 1 if schema == 2 else 2
    if schema == 4:
        joint(client, raw)
        key, rev = "joint", 0
    else:
        save(client, key, raw)
        rev = 1
    prepared = prepare(client, key, rev, snapshot_version=version)
    assert prepared.status_code == 200
    ticket = prepared.json()
    nodes = ticket["snapshot"]["current"]["graph"]["nodes"]
    safe = next(n["data"]["gates"] for n in nodes if n["data"]["family"] == "demand")
    after, reserved, before = [g["id"] for g in safe]
    assert reserved == "delivery_window"
    assert before < reserved < after
    assert {g["state"] for g in safe} == {"fail"}
    assert "PRIVATE_ORDER_7" not in str(ticket["snapshot"])
    assert release(client, key, ticket, snapshot_version=version).status_code == 200
