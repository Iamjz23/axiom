"""M0.2 — frozen shared API and event vocabulary.

Proves both consumers agree with the contract: every example body is valid
against its JSON schema, the Python wire models accept it, generated types are
current (drift fails CI), and the documented failures behave as specified.
"""

from __future__ import annotations

import json
from pathlib import Path
from uuid import uuid4

import pytest

from axiom.domain import commands as C
from conftest import db_rows
from repo import ROOT

CONTRACT = ROOT / "packages" / "contracts" / "openapi.json"
EXAMPLES = ROOT / "packages" / "contracts" / "examples"


@pytest.fixture(scope="module")
def contract() -> dict:
    return json.loads(CONTRACT.read_text(encoding="utf-8"))


def _schema(contract: dict, name: str) -> dict:
    return contract["components"]["schemas"][name]


def _inline(contract: dict, node, seen: tuple[str, ...] = ()):
    """Resolve local $refs into a standalone schema for jsonschema."""
    if isinstance(node, list):
        return [_inline(contract, item, seen) for item in node]
    if not isinstance(node, dict):
        return node
    if "$ref" in node:
        ref = node["$ref"]
        target = ref.split("/")[-1]
        if ref in seen:
            return {}
        resolved = _inline(contract, contract["components"]["schemas"][target],
                           seen + (ref,))
        extra = {k: v for k, v in node.items() if k != "$ref"}
        if extra:
            return {**resolved, **{k: _inline(contract, v, seen)
                                   for k, v in extra.items()}}
        return resolved
    return {key: _inline(contract, value, seen) for key, value in node.items()}


def _validate(contract: dict, example_body: dict, schema_name: str) -> None:
    import jsonschema

    jsonschema.validate(example_body, _inline(contract, _schema(contract, schema_name)))


def test_every_example_validates_against_its_schema(contract):
    index = json.loads((EXAMPLES / "index.json").read_text(encoding="utf-8"))
    assert index["contract_version"] == contract["info"]["version"]
    checked = 0
    for name in index["examples"]:
        payload = json.loads((EXAMPLES / f"{name}.json").read_text(encoding="utf-8"))
        if "schema" in payload:
            _validate(contract, payload["body"], payload["schema"])
            checked += 1
    assert checked == 5, "the contract must ship its documented schema examples"
    # Request bodies carry their own schemas on the path; check those too.
    requests = 0
    for path, ops in contract["paths"].items():
        for method, op in ops.items():
            if method == "parameters":
                continue
            body = (op.get("requestBody") or {}).get("content", {}).get("application/json", {})
            if "example" not in body:
                continue
            schema = body.get("schema") or {}
            target = schema.get("$ref", "").split("/")[-1]
            if target:
                _validate(contract, body["example"], target)
                requests += 1
    assert requests == 4, "notebook create, command, run create and run cancel"


def test_python_models_accept_contract_examples(contract):
    command = json.loads(
        (EXAMPLES / "schema_Command_0.json").read_text(encoding="utf-8"))["body"]
    envelope = C.parse_envelope(command)
    assert envelope.command_id == command["command_id"]
    for operation in command["operations"]:
        parsed = C.parse_operation(operation)
        assert parsed.model_dump(mode="json")["kind"] == operation["kind"]
    create = json.loads(
        (EXAMPLES / "request_post_v1_notebooks.json").read_text(encoding="utf-8"))["body"]
    assert create["schema_version"] == 1


def test_round_trip_operation_kinds_are_closed():
    known = {member.__name__ for member in
             C._OPERATION_ADAPTER._type.__args__[0].__args__}  # type: ignore[attr-defined]
    assert known == {
        "CreateNode", "EditNode", "ConnectNodes", "ProposeRevision",
        "AcceptProposal", "RejectProposal", "ForkBranch", "SetLayout",
        "UndoCommand", "RemoveEdge", "MoveOutline",
    }
    with pytest.raises(Exception):
        C.parse_operation({"kind": "delete_everything", "node_id": str(uuid4())})


def test_bad_uuid_stale_revision_and_unknown_command_fail(owner):
    created = owner.create_notebook("Contract failures")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]

    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "create_node", "node_id": "not-a-uuid", "node_type": "concept",
         "title": "Broken id", "epistemic_status": "unknown"}])
    assert status == 422 and body["code"] in {"invalid_operation", "invalid_request"}

    node_id = str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        C.CreateNode(kind="create_node", node_id=node_id, node_type="claim",
                     title="Cutoff acceptance hides a rescue", epistemic_status="inference"
                     ).model_dump(mode="json")])
    assert status == 200, body

    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "edit_node", "node_id": node_id, "expected_revision": 7,
         "patch": {"title": "stale write"}}])
    assert status == 409 and body["code"] == "revision_conflict"
    assert body["current_revision"] == 1

    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "frobnicate", "node_id": node_id}])
    assert status == 422 and body["code"] == "invalid_operation"

    snapshot = owner.snapshot(notebook_id)
    titles = [n["title"] for b in snapshot["branches"] for n in b["nodes"]]
    assert titles == ["Cutoff acceptance hides a rescue"], "no half-valid batch may commit"
    assert snapshot["seq"] == 2


def test_generated_client_matches_contract():
    """CI drift check: committed generated files equal fresh generation."""
    sys_path = ROOT / "packages" / "contracts"
    import subprocess
    import sys

    result = subprocess.run([sys.executable, str(sys_path / "generate.py"), "--check"],
                            capture_output=True, text=True, cwd=str(ROOT))
    assert result.returncode == 0, result.stdout + result.stderr


def test_event_envelope_requires_one_snapshot_refresh_at_most(contract):
    event = _schema(contract, "Event")
    change_kinds = [s["$ref"].split("/")[-1] for s in event["properties"]["changes"]["items"]["oneOf"]]
    assert "RefreshSnapshot" in change_kinds
    # The contract states the rule; the writer enforces it, and M3 tests replay.
    assert "at most one refresh_snapshot" in event["description"].lower()
