"""The scenario route: declare, fork, read, compare — and write only through commands.

Four endpoints and the split between them is the ticket's:

* `POST /scenarios` creates one scenario node from the committed case file. The
  observation block comes from the fixture, not from the request: a caller who could
  type the observations would be declaring the figures the comparison is *about*, and
  the fork would then be measured against its own numbers.
* `POST /scenarios/{node_id}/fork` forks the branch and writes the fork's overrides in
  **two commands inside one transaction**. It has to be two: a command is applied
  against the branch it names, so an `edit_node` batched with the `fork_branch` would
  write the override into the PARENT — the exact leak this ticket forbids, and it
  happened here before the split. Sharing the caller's transaction means no reader ever
  observes a fork without its overrides.
* `POST /scenarios/{node_id}/override` overrides one input on one branch. It is an
  `edit_node` guarded by `expected_revision`, so a stale concurrent edit is refused by
  the writer's own `revision_conflict` rather than by a second versioning scheme.
* `GET /scenarios/compare` prices two branches and reports what differs.

Every write goes through `writer.commit_command`. Nothing here inserts a row of its
own, so a scenario forks, conflicts and replays exactly like a node does — because it
*is* one.
"""

from __future__ import annotations

import hashlib
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter
from psycopg import Connection

from ..domain import commands as C
from ..domain.errors import forbidden, invalid_operation, not_found
from ..simulation import dependencies as D
from ..simulation import scenarios as S
from ..storage import writer
from ..storage.access import require_notebook
from .auth import Context, MutationPrincipal, PrincipalDep
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1/notebooks/{notebook_id}/scenarios")


def _branch(conn: Connection, notebook_id: UUID, raw: str | None) -> UUID:
    """One branch of this notebook, resolved or refused."""
    if not raw:
        return S.root_branch_id(conn, notebook_id)
    branch = S.parse_branch(raw)
    row = conn.execute(
        "SELECT branch_id FROM branches WHERE notebook_id = %s AND branch_id = %s",
        (notebook_id, branch),
    ).fetchone()
    if row is None:
        raise not_found("this notebook has no such branch")
    return branch


def _command(operations: list[dict[str, Any]], branch_id: UUID
             ) -> C.CommandEnvelope:
    return C.parse_envelope({
        "schema_version": 1,
        "command_id": str(uuid4()),
        "branch_id": str(branch_id),
        "operations": operations,
    })


def _receipt(conn: Connection, notebook_id: UUID, principal: MutationPrincipal,
             envelope: C.CommandEnvelope) -> dict[str, Any]:
    return writer.commit_command(conn, notebook_id=notebook_id,
                                 principal_id=principal.user_id,
                                 actor_kind="owner", envelope=envelope)


@router.get("")
def list_scenarios(notebook_id: str, principal: PrincipalDep, ctx: Context,
                   branch: str | None = None):
    """Every scenario this branch holds, with each input's origin."""
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        bid = _branch(conn, nid, branch)
        rows = S.live_scenarios(conn, nid, bid)
        items = []
        for row in rows:
            try:
                _, resolved = S.view(conn, nid, bid, row.node_id)
            except S.ScenarioRefused as refused:
                # A scenario whose observations moved out from under a branch's
                # override is reported, not hidden: the branch needs re-deciding.
                items.append({"node_id": row.node_id, "case_id": row.case_id,
                              "revision": row.revision, "usable": False,
                              "refused": str(refused)})
                continue
            items.append({"node_id": row.node_id, "case_id": row.case_id,
                          "revision": row.revision, "usable": True,
                          "view": resolved.as_json()})
    return {"schema_version": 1, "notebook_id": str(nid),
            "branch_id": str(bid), "items": items}


@router.post("", status_code=201)
def create_scenario(notebook_id: str, payload: dict[str, Any],
                     principal: MutationPrincipal, ctx: Context):
    """Declare the scenario from the committed case file. Observations from it too."""
    nid = _notebook_uuid(notebook_id)
    case_id = str(payload.get("case_id") or S.FORK_CASE_ID)
    node_id = str(payload.get("node_id") or S.new_node_id())
    try:
        fixture = S.load_batch(case_id)
    except S.ScenarioRefused as refused:
        raise invalid_operation(str(refused)) from refused
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        bid = _branch(conn, nid, payload.get("branch_id"))
        receipt = _receipt(conn, nid, principal, _command([{
            "kind": "create_node",
            "node_id": node_id,
            "node_type": S.SCENARIO_NODE_TYPE,
            "title": f"{fixture.scenario_id}: {fixture.case_id}",
            "body": _body_json(S.initial_body(fixture)),
            "epistemic_status": "assumption",
        }], bid))
    return {"schema_version": 1, **receipt, "node_id": node_id,
            "case_id": fixture.case_id}


@router.post("/{node_id}/fork", status_code=201)
def fork_scenario(notebook_id: str, node_id: str, payload: dict[str, Any],
                  principal: MutationPrincipal, ctx: Context):
    """Fork the branch and write the fork's overrides in one atomic command.

    The override is refused before anything is written (`StaleOverride`, an unknown
    input, a missing rationale), so a fork cannot exist in a half-decided state.
    """
    nid = _notebook_uuid(notebook_id)
    name = str(payload.get("name") or "").strip()
    if not name:
        raise invalid_operation("a fork needs a name")
    new_branch_id = str(payload.get("new_branch_id") or S.new_branch_id())
    overrides = payload.get("overrides") or {}
    if not isinstance(overrides, dict):
        raise invalid_operation(
            "overrides must be an object keyed by input; a list cannot say which "
            "input each value replaces")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        parent = _branch(conn, nid, payload.get("branch_id"))
        head = conn.execute(
            "SELECT head_seq FROM notebooks WHERE notebook_id = %s", (nid,)
        ).fetchone()["head_seq"]
        row = S.load_scenario(conn, nid, parent, node_id)
        body = row.body
        # Build the fork's body *first*: if an override cannot be applied, the
        # command must not fork at all. `with_override` refuses a stale or
        # no-op override, and doing it here keeps the refusal free of side effects.
        raw = dict(body.raw)
        raw["overrides"] = {}
        draft = S.ScenarioBody(case_id=body.case_id, observed=body.observed,
                                overrides=(), raw=raw)
        for input_id, payload_for_input in overrides.items():
            if not isinstance(payload_for_input, dict):
                raise invalid_operation(
                    f"override of {input_id!r} must be an object with value, "
                    "based_on_revision and rationale")
            draft = S.decode_body(
                S.with_override(draft, branch_id=new_branch_id,
                                input_id=str(input_id),
                                payload=payload_for_input,
                                node_revision=row.revision + 1),
                branch_id=new_branch_id)
        operations: list[dict[str, Any]] = [{
            "kind": "fork_branch",
            "new_branch_id": new_branch_id,
            "name": name,
            "base_seq": int(head),
        }]
        # TWO commands, ONE transaction. A single command cannot do both: it is
        # applied against the branch it names, so an `edit_node` batched with the
        # fork would write the override into the PARENT — which is precisely the
        # leak this ticket forbids, and it happened here before this comment. Fork
        # first (parent branch), then edit on the new branch, all inside the
        # caller's transaction so no reader observes a fork without its overrides.
        _receipt(conn, nid, principal, _command(operations, parent))
        receipt = _receipt(conn, nid, principal, _command([{
            "kind": "edit_node",
            "node_id": node_id,
            "expected_revision": row.revision,
            "patch": {"body": _body_json(draft.raw)},
        }], UUID(new_branch_id)))
    return {"schema_version": 1, **receipt, "new_branch_id": new_branch_id,
            "overrides": [item.as_json() for item in draft.overrides]}


@router.post("/{node_id}/override")
def override_input(notebook_id: str, node_id: str, payload: dict[str, Any],
                   principal: MutationPrincipal, ctx: Context):
    """Override one input on one branch. `expected_revision` is the store's guard."""
    nid = _notebook_uuid(notebook_id)
    input_id = str(payload.get("input_id") or "")
    if not input_id:
        raise invalid_operation("an override names the input it replaces")
    expected = payload.get("expected_revision")
    if not isinstance(expected, int):
        raise invalid_operation(
            "an override needs expected_revision: the revision of the scenario it "
            "was written against. Without it a stale edit overwrites a newer one")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        bid = _branch(conn, nid, payload.get("branch_id"))
        if bid == S.root_branch_id(conn, nid) and not payload.get("allow_root"):
            # An override on the root is an observation edit wearing an override's
            # clothes: it would change what EVERY branch inherits while claiming to
            # be one branch's hypothesis. The observation route is the honest one.
            raise invalid_operation(
                "an override belongs to a fork. On the root branch the honest write "
                "is an observation correction (POST /scenarios/{id}/observe), because "
                "a root override would silently change every branch's inherited value")
        row = S.load_scenario(conn, nid, bid, node_id)
        body = S.decode_body(
            S.with_override(row.body, branch_id=str(bid), input_id=input_id,
                            payload=payload, node_revision=row.revision + 1),
            branch_id=str(bid))
        receipt = _receipt(conn, nid, principal, _command([{
            "kind": "edit_node",
            "node_id": node_id,
            "expected_revision": expected,
            "patch": {"body": _body_json(body.raw)},
        }], bid))
    return {"schema_version": 1, **receipt,
            "overrides": [item.as_json() for item in body.overrides]}


@router.post("/{node_id}/observe")
def correct_observation(notebook_id: str, node_id: str, payload: dict[str, Any],
                        principal: MutationPrincipal, ctx: Context):
    """Correct one observation on the root branch. Invalidates forks' overrides."""
    nid = _notebook_uuid(notebook_id)
    input_id = str(payload.get("input_id") or "")
    expected = payload.get("expected_revision")
    if not input_id:
        raise invalid_operation("a correction names the input it corrects")
    if not isinstance(expected, int):
        raise invalid_operation("a correction needs expected_revision")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        root = S.root_branch_id(conn, nid)
        row = S.load_scenario(conn, nid, root, node_id)
        body = S.decode_body(
            S.with_observation(row.body, input_id=input_id, payload=payload),
            branch_id=str(root))
        receipt = _receipt(conn, nid, principal, _command([{
            "kind": "edit_node",
            "node_id": node_id,
            "expected_revision": expected,
            "patch": {"body": _body_json(body.raw)},
        }], root))
    return {"schema_version": 1, **receipt,
            "observed": [item.as_json() for item in body.observed]}


@router.get("/compare")
def compare_scenarios(notebook_id: str, principal: PrincipalDep, ctx: Context,
                      left: str = "", right: str = "", node: str | None = None):
    """Price two branches of one scenario and report exactly what differs."""
    nid = _notebook_uuid(notebook_id)
    if not left or not right:
        raise invalid_operation(
            "compare needs both branches: left (the parent) and right (the fork)")
    try:
        left_id, right_id = S.parse_branch(left), S.parse_branch(right)
    except S.UnknownBranch as refused:
        raise not_found(str(refused)) from refused
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        try:
            comparison = S.compare(conn, nid, left_id, right_id, node_id=node)
        except S.UnknownScenario as refused:
            raise not_found(str(refused)) from refused
        except S.ScenarioRefused as refused:
            # A stale override is a 409-shaped condition: the branch cannot be read
            # until somebody decides again, and retrying will not help.
            raise invalid_operation(str(refused)) from refused
        fingerprints = _fingerprints(conn, nid, (left_id, right_id))
    payload = comparison.as_json()
    # "Dates": each branch's own head sequence and the recorded time of the scenario
    # revisions the comparison used, so a reader can tell which side is newer.
    payload["branches"] = fingerprints
    return payload


def _fingerprints(conn: Connection, notebook_id: UUID,
                  branches: tuple[UUID, ...]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for branch in branches:
        row = conn.execute(
            """SELECT b.branch_id, b.name, b.parent_branch_id, b.fork_seq,
                      b.created_at,
                      (SELECT max(seq) FROM notebook_events e
                        WHERE e.notebook_id = b.notebook_id
                          AND e.branch_id = b.branch_id) AS branch_seq
               FROM branches b
               WHERE b.notebook_id = %s AND b.branch_id = %s""",
            (notebook_id, branch),
        ).fetchone()
        if row is None:
            continue
        out.append({
            "branch_id": str(row["branch_id"]),
            "name": row["name"],
            "parent_branch_id": (str(row["parent_branch_id"])
                                 if row["parent_branch_id"] else None),
            "fork_seq": row["fork_seq"],
            "created_at": row["created_at"].isoformat().replace("+00:00", "Z"),
            "last_seq": int(row["branch_seq"] or 0),
        })
    return out


def _body_json(body: dict[str, Any]) -> str:
    """The node body as the writer stores it: a JSON *string*.

    `writer._merge_patch` copies `body` through unchanged, and `projection.node_row`
    hands it to a client verbatim, so it must be a string here — an object would
    arrive as an object and a client would have to guess.
    """
    import json

    return json.dumps(body, sort_keys=True, separators=(",", ":"))


def content_hash(body: dict[str, Any]) -> str:
    """A stable digest of a scenario body, so a diff of two forks is one comparison."""
    return hashlib.sha256(_body_json(body).encode("utf-8")).hexdigest()


@router.get("/{node_id}")
def read_scenario(notebook_id: str, node_id: str, principal: PrincipalDep,
                  ctx: Context, branch: str | None = None):
    """One scenario as this branch sees it: the values, their origin, its figures."""
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        bid = _branch(conn, nid, branch)
        priced = S.priced(conn, nid, bid, node_id)
    return {"schema_version": 1, **priced.as_json()}
