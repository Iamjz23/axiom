"""One local PUT command has at most one accepted result, even after a lost response."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from axiom import db as dbmod, store
from axiom.graph import GraphIn
from test_migration_atomicity import v1_database
from test_studio import branch, client, observed_packet, packet, post

TOKEN = "0123456789abcdef" * 2
OTHER = "ba" * 16


def command():
    graph = packet()["graph"]
    graph["nodes"][0]["data"]["title"] = "Private synthetic input"
    return {"base_rev": 0, "command_id": TOKEN, "graph": graph}


def save(client, root, payload):
    return client.put(f"/api/branches/{root}", json=payload)


def conflict(response):
    assert response.status_code == 409 and response.json()["code"] == "save_command_conflict", response.text
    assert "details" not in response.json() and TOKEN not in response.text and "Private" not in response.text


def test_exact_redelivery_acknowledges_input_not_the_normalized_board(client):
    _, root = post(client, packet())
    payload = command()
    first = save(client, root, payload)
    assert first.status_code == 200 and first.json() == {"id": root, "rev": 1}, first.text
    before = branch(client, root)
    assert before["graph"] != payload["graph"]
    replay = save(client, root, payload)
    assert replay.status_code == 200 and replay.json() == {**first.json(), "replayed": True}
    assert replay.headers["cache-control"] == "no-store"
    assert branch(client, root) == before


@pytest.mark.parametrize("field", ["graph", "geometry", "order", "revision", "foreign"])
def test_token_rebinding_refuses_without_scope_or_graph_echo(client, field):
    _, root = post(client, packet())
    _, other = post(client, packet())
    payload = command()
    assert save(client, root, payload).status_code == 200
    if field == "geometry":
        payload["graph"]["nodes"][0]["position"]["x"] += 1
    elif field == "order":
        payload["graph"]["edges"].reverse()
    elif field == "graph":
        payload["graph"]["nodes"][0]["data"]["title"] += "."
    elif field == "revision":
        payload["base_rev"] = 1
    conflict(save(client, other if field == "foreign" else root, payload))
    assert branch(client, root)["rev"] == 1 and branch(client, other)["rev"] == 0


@pytest.mark.parametrize("token", [None, "", "a" * 31, "b" * 33, "G" * 32, "A" * 32, "bad-no-echo", True, 1])
def test_only_opaque_128_bit_lower_hex_is_accepted_when_supplied(client, token):
    _, root = post(client, packet())
    result = save(client, root, {**command(), "command_id": token})
    assert result.status_code == 422 and result.json()["code"] == "invalid_save_command", result.text
    assert "Private" not in result.text and "bad-no-echo" not in result.text
    assert result.headers["cache-control"] == "no-store"
    assert branch(client, root)["rev"] == 0


def test_ambiguity_is_not_an_overwrite_and_legacy_cas_still_works(client):
    _, root = post(client, packet())
    payload = command()
    assert save(client, root, payload).status_code == 200
    legacy = {"base_rev": 1, "graph": packet()["graph"]}
    assert save(client, root, legacy).json() == {"id": root, "rev": 2}
    for stale in (payload, legacy, {**legacy, "command_id": OTHER}):
        result = save(client, root, stale)
        assert result.status_code == 409 and result.json()["code"] == "revision_conflict"
        assert result.json()["details"] == {"current_rev": 2}
    assert branch(client, root)["rev"] == 2
    # Choosing Replace is a new command only at the exact revision the user saw.
    assert save(client, root, {**legacy, "base_rev": 2, "command_id": OTHER}).json() == {"id": root, "rev": 3}


def test_exact_confirmation_can_be_recovered_after_it_locks_the_root(client):
    _, root = post(client, packet())
    observed = observed_packet()["graph"]
    observed["nodes"][2]["data"]["provenance"] = {"observedCases": "observed"}
    payload = {**command(), "graph": observed}
    first = save(client, root, payload)
    assert first.json() == {"id": root, "rev": 1, "ground_truth_branch_id": root}
    assert save(client, root, payload).json() == {**first.json(), "replayed": True}
    for rev in (0, 1):
        denied = save(client, root, {**payload, "base_rev": rev, "command_id": OTHER})
        assert denied.status_code == 409 and denied.json()["code"] == "ground_truth_locked"
        assert "details" not in denied.json()
    assert branch(client, root)["rev"] == 1


def test_policy_changes_cancel_the_ack_even_if_reinstated(client):
    bp, root = post(client, packet())
    db = client.app.state.database
    source = store.add_source(db, bp, title="Local owner", text="Private test source.")
    payload = command()
    assert save(client, root, payload).status_code == 200
    url = f"/api/blueprints/{bp}/withdrawals"
    receipt = client.post(url, json={"subject_kind": "source", "subject_id": source["id"],
                                    "reason": "Changed policy", "actor": "Owner"})
    assert receipt.status_code == 201, receipt.text
    conflict(save(client, root, payload))
    lift = client.post(url + "/" + receipt.json()["id"] + "/reinstate",
                       json={"reason": "Restored", "actor": "Owner"})
    assert lift.status_code == 201, lift.text
    conflict(save(client, root, payload))
    assert branch(client, root)["rev"] == 1


def test_changed_input_scope_with_same_revision_does_not_acknowledge(client):
    bp, root = post(client, packet())
    assert save(client, root, command()).status_code == 200
    store.add_source(client.app.state.database, bp, title="Another local note", text="Private test text")
    conflict(save(client, root, command()))


def test_permission_drift_during_save_rolls_back_both_edits(client):
    bp, root = post(client, packet())
    db = client.app.state.database
    store.add_source(db, bp, title="Synthetic", text="Not for export", source_id="sample")
    before = branch(client, root)
    with db.write() as tx:
        tx.execute("""CREATE TRIGGER policy_shift AFTER UPDATE OF rev ON branches
                      BEGIN UPDATE sources SET share_scope='shareable' WHERE id='sample'; END""")
    conflict(save(client, root, command()))
    assert branch(client, root) == before
    with db.connection() as tx:
        assert tx.execute("SELECT share_scope FROM sources WHERE id='sample'").fetchone()[0] == "private"
        assert not tx.execute("SELECT 1 FROM branch_save_commands").fetchone()


def test_simultaneous_retry_writes_exactly_once(client):
    _, root = post(client, packet())
    ready = Barrier(2)

    def send(_):
        ready.wait(timeout=5)
        return save(client, root, command())

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(send, [1, 2]))
    assert all(r.status_code == 200 and r.json()["rev"] == 1 for r in results)
    assert sum(r.json().get("replayed", False) for r in results) == 1
    assert branch(client, root)["rev"] == 1


def test_failed_receipt_insert_rolls_back_the_board_and_lock(client):
    _, root = post(client, packet())
    db = client.app.state.database
    before = branch(client, root)
    observed = observed_packet()["graph"]
    observed["nodes"][2]["data"]["provenance"] = {"observedCases": "observed"}
    with db.write() as tx:
        tx.execute("""CREATE TRIGGER fail_receipt BEFORE INSERT ON branch_save_commands
                      BEGIN SELECT RAISE(ABORT, 'receipt write failed'); END""")
    with pytest.raises(sqlite3.IntegrityError, match="receipt write failed"):
        store.save_branch(db, root, 0, GraphIn.model_validate(observed), command_id=TOKEN)
    assert branch(client, root) == before
    with db.write() as tx:
        assert not tx.execute("SELECT 1 FROM studio_ground_truth WHERE branch_id=?", (root,)).fetchone()
        assert not tx.execute("SELECT 1 FROM branch_save_commands").fetchone()
        tx.execute("DROP TRIGGER fail_receipt")
    assert save(client, root, command()).status_code == 200


def test_receipt_is_only_immutable_metadata_and_simple_variant_can_be_deleted(client):
    bp, root = post(client, packet())
    child = "what-if"
    result = client.post(f"/api/branches/{root}/fork", json={"base_rev": 0, "child_id": child, "name": "Try"})
    assert result.status_code == 201
    assert save(client, child, command()).status_code == 200
    assert save(client, root, {**command(), "command_id": OTHER}).status_code == 200
    db = client.app.state.database
    with db.write() as tx:
        receipt = dict(tx.execute("SELECT * FROM branch_save_commands WHERE command_id=?", (TOKEN,)).fetchone())
        checksum = receipt.pop("request_digest")
        assert len(checksum) == 64 and int(checksum, 16)
        assert receipt.pop("actor_kind") == "local"
        assert receipt.pop("policy_version") == "branch-save/1"
        assert receipt.pop("recorded_at").endswith("Z")
        assert receipt == {"command_id": TOKEN, "branch_id": child, "base_rev": 0, "result_rev": 1}
        for statement in ("UPDATE branch_save_commands SET request_digest=request_digest",
                          "DELETE FROM branch_save_commands"):
            with pytest.raises(sqlite3.IntegrityError):
                tx.execute(statement)
    assert client.delete(f"/api/branches/{child}?base_rev=1").status_code == 200
    with db.connection() as tx:
        assert [r[0] for r in tx.execute("SELECT branch_id FROM branch_save_commands")] == [root]
    assert client.delete(f"/api/blueprints/{bp}").status_code == 200
    with db.connection() as tx:
        assert not tx.execute("SELECT 1 FROM branch_save_commands").fetchone()
        assert not tx.execute("PRAGMA foreign_key_check").fetchall()


def test_forward_upgrade_does_not_rewrite_old_snapshots(tmp_path):
    path = v1_database(tmp_path / "synthetic.sqlite")
    db = dbmod.Database(path)
    with db.connection() as tx:
        for version in range(2, 44):
            dbmod.apply_migration(tx, version, dbmod.migration_script(version).read_text(encoding="utf-8"))
        assert tx.execute("PRAGMA user_version").fetchone()[0] == 43
    graph = GraphIn.model_validate(packet()["graph"])
    store.create_blueprint(db, title="Synthetic", mode="business", graph=graph, branch_id="old")
    with db.connection() as tx:
        before = tuple(tx.execute("SELECT * FROM branches WHERE id='old'").fetchone())
    db.initialize()
    with db.connection() as tx:
        assert tx.execute("PRAGMA user_version").fetchone()[0] >= 44
        assert tuple(tx.execute("SELECT * FROM branches WHERE id='old'").fetchone()) == before
        assert not tx.execute("SELECT 1 FROM branch_save_commands").fetchall()
        assert not tx.execute("PRAGMA foreign_key_check").fetchall()
    assert store.save_branch(db, "old", 0, graph, command_id=TOKEN)["rev"] == 1
    assert store.save_branch(db, "old", 0, graph, command_id=TOKEN)["replayed"] is True
