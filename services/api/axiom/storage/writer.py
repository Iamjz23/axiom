"""The canonical command writer.

Every semantic change in AXIOM passes through `commit_command`. In one
PostgreSQL transaction it:

1. locks the notebook sequence row (serialising writers for this notebook),
2. resolves a prior receipt for the same actor-scoped idempotency key,
3. validates each operation against the branch state at head,
4. writes immutable version rows, heads, events, outbox and a receipt,
5. advances the notebook head exactly once.

Nothing is visible unless the whole batch commits.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

from psycopg import Connection

from ..domain import commands as C
from ..domain.errors import (
    AxiomError,
    history_unavailable,
    idempotency_mismatch,
    invalid_operation,
    revision_conflict,
    undo_conflict,
)
from .projection import edge_row, layout_row, node_row, proposal_row

MAX_OUTLINE_ORDER = 1_000_000


@dataclass
class WriteContext:
    notebook_id: UUID
    branch_id: UUID
    actor_id: UUID
    actor_kind: str
    command_id: UUID
    run_id: UUID | None = None
    seq: int = 0
    changes: list[dict[str, Any]] = field(default_factory=list)
    affected: list[dict[str, Any]] = field(default_factory=list)


class BranchState:
    """Mutable in-transaction view of one branch, loaded once and updated as
    operations are applied so later operations in the same batch see them."""

    def __init__(self, conn: Connection, notebook_id: UUID, branch_id: UUID) -> None:
        self.conn = conn
        self.notebook_id = notebook_id
        self.branch_id = branch_id
        self.heads: dict[UUID, dict[str, Any]] = {}
        self.versions: dict[UUID, dict[str, Any]] = {}
        row = conn.execute(
            "SELECT branch_id, name, parent_branch_id, fork_seq FROM branches "
            "WHERE notebook_id = %s AND branch_id = %s",
            (notebook_id, branch_id),
        ).fetchone()
        if row is None:
            raise invalid_operation("target branch does not exist in this notebook")
        self.branch = row
        for head in conn.execute(
            "SELECT * FROM object_heads WHERE notebook_id = %s AND branch_id = %s",
            (notebook_id, branch_id),
        ).fetchall():
            self.heads[head["object_id"]] = dict(head)
        for version in conn.execute(
            """SELECT DISTINCT ON (object_id) *
               FROM object_versions
               WHERE notebook_id = %s AND branch_id = %s
               ORDER BY object_id, revision DESC""",
            (notebook_id, branch_id),
        ).fetchall():
            self.versions[version["object_id"]] = dict(version)

    # -- lookups ---------------------------------------------------------
    def live(self, object_id: UUID, kind: str) -> dict[str, Any]:
        head = self.heads.get(object_id)
        version = self.versions.get(object_id)
        if head is None or version is None or head["tombstoned"] or head["object_kind"] != kind:
            label = {"node": "node", "edge": "edge", "proposal": "proposal"}[kind]
            raise revision_conflict(str(object_id), None,
                                    f"{label} {object_id} is not live in this branch")
        return version

    def node(self, node_id: UUID) -> dict[str, Any]:
        return self.live(node_id, "node")

    def edge(self, edge_id: UUID) -> dict[str, Any]:
        return self.live(edge_id, "edge")

    def proposal(self, proposal_id: UUID) -> dict[str, Any]:
        return self.live(proposal_id, "proposal")

    def require_revision(self, version: dict[str, Any], expected: int) -> None:
        if version["revision"] != expected:
            raise revision_conflict(str(version["object_id"]), version["revision"],
                                    "target revision changed; refresh and reapply")

    def children(self, parent_id: UUID | None) -> list[dict[str, Any]]:
        out = [h for h in self.heads.values()
               if not h["tombstoned"] and h["object_kind"] == "node"
               and h.get("parent_id") == parent_id]
        out.sort(key=lambda h: (h.get("outline_order") or 0, str(h["object_id"])))
        return out

    def is_ancestor(self, candidate: UUID, node_id: UUID) -> bool:
        """True when `candidate` is `node_id` or sits above it in containment."""
        seen: set[UUID] = set()
        current: UUID | None = node_id
        while current is not None and current not in seen:
            if current == candidate:
                return True
            seen.add(current)
            head = self.heads.get(current)
            current = head.get("parent_id") if head else None
        return False

    # -- writes ----------------------------------------------------------
    def write_version(self, ctx: WriteContext, object_id: UUID, kind: str,
                      data: dict[str, Any], epistemic_status: str | None,
                      reason: str, *, revision: int | None = None) -> dict[str, Any]:
        head = self.heads.get(object_id)
        new_revision = revision if revision is not None else (
            1 if head is None else head["head_revision"] + 1)
        row = self.conn.execute(
            """INSERT INTO object_versions
                 (notebook_id, branch_id, object_id, revision, object_kind, data,
                  epistemic_status, actor_id, actor_kind, origin, reason, command_id,
                  run_id, committed_seq)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               RETURNING *""",
            (self.notebook_id, self.branch_id, object_id, new_revision, kind,
             json.dumps(data), epistemic_status, ctx.actor_id, ctx.actor_kind,
             "human" if ctx.actor_kind == "owner" else "worker", reason,
             ctx.command_id, ctx.run_id, ctx.seq),
        ).fetchone()
        version = dict(row)
        self.versions[object_id] = version
        return version

    def set_head(self, ctx: WriteContext, object_id: UUID, kind: str, revision: int,
                 *, tombstoned: bool | None = None, parent_id: UUID | None = None,
                 outline_order: int | None = None, clear_parent: bool = False) -> None:
        head = self.heads.get(object_id)
        values = {
            "head_revision": revision,
            "tombstoned": head["tombstoned"] if tombstoned is None and head else bool(tombstoned),
            "parent_id": head["parent_id"] if head else None,
            "outline_order": head["outline_order"] if head else None,
        }
        if tombstoned is not None:
            values["tombstoned"] = tombstoned
        if parent_id is not None:
            values["parent_id"] = parent_id
        if clear_parent:
            values["parent_id"] = None
        if outline_order is not None:
            values["outline_order"] = outline_order
        placement_changed = head is None or (
            head["parent_id"] != values["parent_id"]
            or head["outline_order"] != values["outline_order"]
            or head["tombstoned"] != values["tombstoned"])
        self.conn.execute(
            """INSERT INTO object_heads
                 (notebook_id, branch_id, object_id, object_kind, head_revision,
                  tombstoned, parent_id, outline_order, updated_seq)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (notebook_id, branch_id, object_id) DO UPDATE SET
                 head_revision = EXCLUDED.head_revision,
                 tombstoned = EXCLUDED.tombstoned,
                 parent_id = EXCLUDED.parent_id,
                 outline_order = EXCLUDED.outline_order,
                 updated_seq = EXCLUDED.updated_seq""",
            (self.notebook_id, self.branch_id, object_id, kind, values["head_revision"],
             values["tombstoned"], values["parent_id"], values["outline_order"], ctx.seq),
        )
        self.heads[object_id] = {
            "notebook_id": self.notebook_id, "branch_id": self.branch_id,
            "object_id": object_id, "object_kind": kind,
            "head_revision": values["head_revision"], "tombstoned": values["tombstoned"],
            "parent_id": values["parent_id"], "outline_order": values["outline_order"],
            "updated_seq": ctx.seq,
        }
        if placement_changed:
            self.record_placement(ctx, object_id, values["parent_id"],
                                  values["outline_order"], values["tombstoned"])

    def record_placement(self, ctx: WriteContext, object_id: UUID,
                         parent_id: UUID | None, outline_order: int | None,
                         tombstoned: bool) -> None:
        """Append this write's placement, stamped with the sequence that made it.

        `object_heads` answers "where is it now"; a snapshot cut at an earlier
        sequence and a fork at an earlier sequence both need "where was it then",
        and the head cannot answer that. Writing the row in the same transaction
        as the change is what makes the answer exact rather than approximate.

        A write that leaves placement untouched adds no row: the newest earlier
        row already states the same placement at an earlier sequence, which is
        the truth for every cut in between. Repeated writes inside one command
        (create, then move) land on the same sequence and the later one wins,
        which is what a cut at that sequence should see.
        """
        self.conn.execute(
            """INSERT INTO object_placements
                 (notebook_id, branch_id, object_id, placement_seq, parent_id,
                  outline_order, tombstoned)
               VALUES (%s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (notebook_id, branch_id, object_id, placement_seq)
               DO UPDATE SET parent_id = EXCLUDED.parent_id,
                             outline_order = EXCLUDED.outline_order,
                             tombstoned = EXCLUDED.tombstoned""",
            (self.notebook_id, self.branch_id, object_id, ctx.seq, parent_id,
             outline_order, tombstoned),
        )

    def renumber_sibling(self, ctx: WriteContext, sibling: dict[str, Any],
                         order: int) -> None:
        """Place one displaced sibling and emit it as a change of its own.

        A drag-reorder renumbers the siblings it displaced, not only the node that
        moved. Those rows change, so they must go through the same path as every
        other change: head, placement history, `updated_seq`, and an event the
        replaying client applies. Writing the head with a bare UPDATE left the
        client holding pre-reorder orders while the database held new ones, and
        both `childrenOf` and the outline sort by `outline_order`, so the notebook
        rendered in the wrong order until a full snapshot.
        """
        self.set_head(ctx, sibling["object_id"], "node", sibling["head_revision"],
                      outline_order=order)
        version = self.versions.get(sibling["object_id"])
        if version is not None:
            _emit(self, ctx, version)


def _merge_patch(version: dict[str, Any], patch: C.NodePatch) -> dict[str, Any]:
    data = dict(version["data"])
    if patch.title is not None:
        data["title"] = patch.title
    if patch.body is not None:
        data["body"] = patch.body
    if patch.citations is not None:
        data["citations"] = [c.model_dump(mode="json") for c in patch.citations]
    status = patch.epistemic_status or version["epistemic_status"]
    return {"data": data, "status": status}


def _emit(state: BranchState, ctx: WriteContext, version: dict[str, Any]) -> None:
    kind = version["object_kind"]
    if kind == "node":
        # A version row holds content, not placement. Containment and outline
        # order live on the head, so an edit emitted without them would tell a
        # replaying client that the node became a root at no particular position
        # — diverging from every snapshot until a refresh. Merge the head row in
        # so the event is a complete projection, exactly like `node_row` output.
        head = state.heads.get(version["object_id"])
        projected = version if head is None else {
            **version,
            "parent_id": head.get("parent_id"),
            "outline_order": head.get("outline_order"),
        }
        ctx.changes.append({"kind": "node_upsert", "value": node_row(projected)})
    elif kind == "edge":
        ctx.changes.append({"kind": "edge_upsert", "value": edge_row(version)})
    else:
        ctx.changes.append({"kind": "proposal_upsert", "value": proposal_row(version)})


def _next_outline_order(state: BranchState, parent_id: UUID | None) -> int:
    siblings = state.children(parent_id)
    if not siblings:
        return 0
    return max(int(s.get("outline_order") or 0) for s in siblings) + 1


def _verify_citations(conn: Connection, notebook_id: UUID,
                      citations: list[dict[str, Any]]) -> None:
    """Every citation must name an existing, readable passage in that version.

    The model and the human both pass through here; a citation is never taken on
    trust because it arrived from a worker or a parser.
    """
    if not citations:
        return
    from ..research.sources import verify_citation

    seen: set[tuple[str, str, str]] = set()
    for citation in citations:
        key = (str(citation.get("source_version_id")), str(citation.get("passage_id")),
               str(citation.get("stance")))
        if key in seen:
            raise invalid_operation("a revision cannot repeat the same citation")
        seen.add(key)
        verify_citation(conn, notebook_id=notebook_id,
                        source_version_id=key[0], passage_id=key[1])


def apply_operation(state: BranchState, ctx: WriteContext, op: Any) -> None:
    if isinstance(op, C.CreateNode):
        node_uuid = UUID(op.node_id)
        existing = state.heads.get(node_uuid)
        if existing is not None:
            raise invalid_operation(f"node {op.node_id} already exists in this branch")
        _verify_citations(state.conn, state.notebook_id,
                          [c.model_dump(mode="json") for c in op.citations])
        data = {
            "node_type": op.node_type,
            "title": op.title,
            "body": op.body or "",
            "citations": [c.model_dump(mode="json") for c in op.citations],
        }
        version = state.write_version(ctx, node_uuid, "node", data, op.epistemic_status,
                                     "create_node")
        state.set_head(ctx, node_uuid, "node", version["revision"],
                       tombstoned=False, outline_order=_next_outline_order(state, None))
        _emit(state, ctx, version)
        ctx.affected.append({"object_id": str(node_uuid), "object_kind": "node",
                             "before": None, "after": version["revision"]})

    elif isinstance(op, C.EditNode):
        node_uuid = UUID(op.node_id)
        version = state.node(node_uuid)
        state.require_revision(version, op.expected_revision)
        if ctx.actor_kind != "owner":
            # Workers may create provisional nodes but must propose changes to
            # an existing node; the writer enforces that boundary.
            raise invalid_operation("workers must propose revisions, not edit nodes directly")
        if op.patch.citations is not None:
            _verify_citations(state.conn, state.notebook_id,
                              [c.model_dump(mode="json") for c in op.patch.citations])
        merged = _merge_patch(version, op.patch)
        new_version = state.write_version(ctx, node_uuid, "node", merged["data"],
                                          merged["status"], "edit_node")
        state.set_head(ctx, node_uuid, "node", new_version["revision"])
        _emit(state, ctx, new_version)
        ctx.affected.append({"object_id": str(node_uuid), "object_kind": "node",
                             "before": version["revision"],
                             "after": new_version["revision"]})

    elif isinstance(op, C.ConnectNodes):
        edge_uuid = UUID(op.edge_id)
        if edge_uuid in state.heads:
            raise invalid_operation(f"edge {op.edge_id} already exists in this branch")
        from_id, to_id = UUID(op.from_node_id), UUID(op.to_node_id)
        for endpoint in (from_id, to_id):
            head = state.heads.get(endpoint)
            if head is None or head["tombstoned"] or head["object_kind"] != "node":
                raise invalid_operation(
                    f"edge endpoint {endpoint} does not exist in this branch")
        state.node(from_id)
        state.node(to_id)
        if op.relation == "contains":
            # Containment is the canonical outline parent relation; it may only
            # be changed via move_outline so one parent stays authoritative.
            raise invalid_operation(
                "containment is owned by the outline; use move_outline to reparent")
        data = {
            "from_node_id": op.from_node_id, "to_node_id": op.to_node_id,
            "relation": op.relation,
            "citations": [c.model_dump(mode="json") for c in op.citations],
        }
        version = state.write_version(ctx, edge_uuid, "edge", data,
                                      op.epistemic_status, "connect_nodes")
        state.set_head(ctx, edge_uuid, "edge", version["revision"],
                       tombstoned=False, outline_order=_next_outline_order(state, None))
        _emit(state, ctx, version)
        ctx.affected.append({"object_id": str(edge_uuid), "object_kind": "edge",
                             "before": None, "after": version["revision"]})

    elif isinstance(op, C.RemoveEdge):
        edge_uuid = UUID(op.edge_id)
        version = state.edge(edge_uuid)
        state.require_revision(version, op.expected_revision)
        tomb = state.write_version(ctx, edge_uuid, "edge", version["data"],
                                   version["epistemic_status"], "remove_edge")
        state.set_head(ctx, edge_uuid, "edge", tomb["revision"], tombstoned=True)
        ctx.changes.append({"kind": "remove_object", "object_type": "edge",
                            "object_id": str(edge_uuid), "revision": tomb["revision"]})
        ctx.affected.append({"object_id": str(edge_uuid), "object_kind": "edge",
                             "before": version["revision"],
                             "after": tomb["revision"]})

    elif isinstance(op, C.ProposeRevision):
        proposal_uuid = UUID(op.proposal_id)
        node_uuid = UUID(op.node_id)
        version = state.node(node_uuid)
        state.require_revision(version, op.expected_revision)
        if proposal_uuid in state.heads:
            raise invalid_operation(f"proposal {op.proposal_id} already exists")
        data = {
            "node_id": op.node_id,
            "target_revision": op.expected_revision,
            "patch": op.patch.model_dump(mode="json", exclude_none=True),
            "rationale": op.rationale,
            "status": "open",
        }
        created = state.write_version(ctx, proposal_uuid, "proposal", data, None,
                                      "propose_revision")
        state.set_head(ctx, proposal_uuid, "proposal", created["revision"],
                       tombstoned=False, outline_order=_next_outline_order(state, None))
        _emit(state, ctx, created)
        ctx.affected.append({"object_id": str(proposal_uuid), "object_kind": "proposal",
                             "before": None, "after": created["revision"]})

    elif isinstance(op, (C.AcceptProposal, C.RejectProposal)):
        proposal_uuid = UUID(op.proposal_id)
        proposal = state.proposal(proposal_uuid)
        state.require_revision(proposal, op.expected_revision)
        if ctx.actor_kind != "owner":
            raise invalid_operation("only the owner may accept or reject a proposal")
        if proposal["data"]["status"] != "open":
            raise invalid_operation("proposal is already closed")
        node_uuid = UUID(proposal["data"]["node_id"])
        accept = isinstance(op, C.AcceptProposal)
        if accept:
            node_version = state.node(node_uuid)
            if node_version["revision"] != proposal["data"]["target_revision"]:
                raise revision_conflict(
                    str(node_uuid), node_version["revision"],
                    "the target changed after this proposal was written; compare and re-propose")
            patch = C.NodePatch.model_validate(proposal["data"]["patch"])
            merged = _merge_patch(node_version, patch)
            new_node = state.write_version(ctx, node_uuid, "node", merged["data"],
                                           merged["status"], "accept_proposal")
            state.set_head(ctx, node_uuid, "node", new_node["revision"])
            _emit(state, ctx, new_node)
            ctx.affected.append({"object_id": str(node_uuid), "object_kind": "node",
                                 "before": node_version["revision"],
                                 "after": new_node["revision"]})
        new_data = dict(proposal["data"])
        new_data["status"] = "accepted" if accept else "rejected"
        closed = state.write_version(ctx, proposal_uuid, "proposal", new_data, None,
                                     "accept_proposal" if accept else "reject_proposal")
        state.set_head(ctx, proposal_uuid, "proposal", closed["revision"])
        _emit(state, ctx, closed)
        ctx.affected.append({"object_id": str(proposal_uuid), "object_kind": "proposal",
                             "before": proposal["revision"],
                             "after": closed["revision"]})

    elif isinstance(op, C.MoveOutline):
        node_uuid = UUID(op.node_id)
        version = state.node(node_uuid)
        state.require_revision(version, op.expected_revision)
        parent_uuid = UUID(op.parent_id) if op.parent_id else None
        before_uuid = UUID(op.before_node_id) if op.before_node_id else None
        if parent_uuid is not None:
            state.node(parent_uuid)
            if state.is_ancestor(node_uuid, parent_uuid):
                raise invalid_operation("cannot place a node inside its own subtree")
        if before_uuid is not None and (state.heads.get(before_uuid) or {}).get("parent_id") != parent_uuid:
            raise invalid_operation("before_node_id must be a sibling under the target parent")
        siblings = [s for s in state.children(parent_uuid) if s["object_id"] != node_uuid]
        if before_uuid is None:
            position = len(siblings)
        else:
            position = next(i for i, s in enumerate(siblings) if s["object_id"] == before_uuid)
        for index, sibling in enumerate(siblings[:position] + [None] + siblings[position:]):
            if sibling is None:
                continue
            new_order = index * 10
            if sibling.get("outline_order") != new_order:
                # A displaced sibling changed, so it is a change: same head, same
                # placement history and same event path as the node that moved.
                # Silently rewriting the row left every replayed client holding
                # the pre-reorder order until it fetched a whole new snapshot.
                state.renumber_sibling(ctx, sibling, new_order)
        new_order = position * 10
        moved = state.write_version(ctx, node_uuid, "node", version["data"],
                                    version["epistemic_status"], "move_outline")
        state.set_head(ctx, node_uuid, "node", moved["revision"],
                       parent_id=parent_uuid, outline_order=new_order,
                       clear_parent=parent_uuid is None)
        # One projection path: the head now carries the placement, so `_emit`
        # produces the same complete node row a snapshot would.
        _emit(state, ctx, moved)
        ctx.affected.append({"object_id": str(node_uuid), "object_kind": "node",
                             "before": version["revision"], "after": moved["revision"]})

    elif isinstance(op, C.ForkBranch):
        _fork(state, ctx, op)

    elif isinstance(op, C.SetLayout):
        _set_layout(state, ctx, op)

    elif isinstance(op, C.UndoCommand):
        raise invalid_operation("undo must be the only operation in a command")

    else:  # pragma: no cover - parse layer rejects unknown kinds first
        raise invalid_operation(f"unsupported operation {type(op).__name__}")


def _set_layout(state: BranchState, ctx: WriteContext, op: C.SetLayout) -> None:
    node_uuid = UUID(op.node_id)
    state.node(node_uuid)
    device_uuid, view_uuid = UUID(op.device_id), UUID(op.view_id)
    registered = state.conn.execute(
        "SELECT 1 FROM devices WHERE user_id = %s AND device_id = %s",
        (ctx.actor_id, device_uuid),
    ).fetchone()
    if registered is None:
        state.conn.execute(
            "INSERT INTO devices (user_id, device_id, label) VALUES (%s, %s, %s) "
            "ON CONFLICT DO NOTHING",
            (ctx.actor_id, device_uuid, "auto-registered"),
        )
    current = state.conn.execute(
        """SELECT * FROM layouts
           WHERE notebook_id = %s AND branch_id = %s AND user_id = %s
             AND device_id = %s AND view_id = %s AND node_id = %s""",
        (state.notebook_id, state.branch_id, ctx.actor_id, device_uuid, view_uuid, node_uuid),
    ).fetchone()
    current_revision = 0 if current is None else current["revision"]
    if current_revision != op.expected_revision:
        raise revision_conflict(str(node_uuid), current_revision or None,
                                "layout row changed on another device; refresh")
    new_revision = current_revision + 1
    row = state.conn.execute(
        """INSERT INTO layouts
             (notebook_id, branch_id, user_id, device_id, view_id, node_id,
              x, y, pinned, revision, updated_seq)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
           ON CONFLICT (notebook_id, branch_id, user_id, device_id, view_id, node_id)
           DO UPDATE SET x = EXCLUDED.x, y = EXCLUDED.y, pinned = EXCLUDED.pinned,
                         revision = EXCLUDED.revision, updated_seq = EXCLUDED.updated_seq
           RETURNING *""",
        (state.notebook_id, state.branch_id, ctx.actor_id, device_uuid, view_uuid,
         node_uuid, op.x, op.y, op.pinned, new_revision, ctx.seq),
    ).fetchone()
    ctx.changes.append({"kind": "layout_upsert", "value": layout_row(row)})
    ctx.affected.append({"object_id": str(node_uuid), "object_kind": "layout",
                         "before": current_revision, "after": new_revision})


def _fork(state: BranchState, ctx: WriteContext, op: C.ForkBranch) -> None:
    base_seq = op.base_seq
    parent = state.branch
    earliest = parent["fork_seq"] or 0
    if base_seq < earliest:
        raise history_unavailable(
            "the requested fork point predates the retained history of this branch")
    new_branch = UUID(op.new_branch_id)
    if new_branch == state.branch_id:
        raise invalid_operation("a fork needs a new branch id")
    notebook_head = state.conn.execute(
        "SELECT head_seq FROM notebooks WHERE notebook_id = %s", (state.notebook_id,)
    ).fetchone()["head_seq"]
    if base_seq > notebook_head:
        raise invalid_operation("fork point is beyond the notebook head")
    # Materialise the pinned projection into the new branch, preserving IDs,
    # revisions and provenance exactly.
    state.conn.execute(
        """INSERT INTO branches (notebook_id, branch_id, parent_branch_id, fork_seq,
                                 name, created_seq)
           VALUES (%s, %s, %s, %s, %s, %s)""",
        (state.notebook_id, new_branch, state.branch_id, base_seq, op.name, ctx.seq),
    )
    state.conn.execute(
        """INSERT INTO object_versions
             (notebook_id, branch_id, object_id, revision, object_kind, data,
              epistemic_status, actor_id, actor_kind, origin, reason, command_id,
              run_id, committed_seq, recorded_at)
           SELECT DISTINCT ON (object_id)
                  notebook_id, %s, object_id, revision, object_kind, data,
                  epistemic_status, actor_id, actor_kind, origin, reason, command_id,
                  run_id, committed_seq, recorded_at
           FROM object_versions
           WHERE notebook_id = %s AND branch_id = %s AND committed_seq <= %s
           ORDER BY object_id, revision DESC""",
        (new_branch, state.notebook_id, state.branch_id, base_seq),
    )
    # Placement is pinned the same way content is: copy the parent's placement
    # history up to the fork point, so the fork can answer "where was this at
    # base_seq" instead of inheriting a parent row that has since moved on.
    state.conn.execute(
        """INSERT INTO object_placements
             (notebook_id, branch_id, object_id, placement_seq, parent_id,
              outline_order, tombstoned)
           SELECT notebook_id, %s, object_id, placement_seq, parent_id,
                  outline_order, tombstoned
           FROM object_placements
           WHERE notebook_id = %s AND branch_id = %s AND placement_seq <= %s""",
        (new_branch, state.notebook_id, state.branch_id, base_seq),
    )
    # Placement written before migration 005 has no history: its only row is
    # stamped at the sequence its head last changed. Pin such an object at the
    # fork point from the earliest row we can attest rather than dropping it from
    # the fork — losing an object is worse than reporting its first known
    # placement. Post-migration commits never take this path.
    state.conn.execute(
        """INSERT INTO object_placements
             (notebook_id, branch_id, object_id, placement_seq, parent_id,
              outline_order, tombstoned)
           SELECT DISTINCT ON (v.object_id)
                  %s, %s, v.object_id, %s, e.parent_id, e.outline_order, e.tombstoned
           FROM object_versions v
           JOIN LATERAL (
               SELECT pp.parent_id, pp.outline_order, pp.tombstoned
               FROM object_placements pp
               WHERE pp.notebook_id = %s AND pp.branch_id = %s
                 AND pp.object_id = v.object_id
               ORDER BY pp.placement_seq LIMIT 1
           ) e ON true
           WHERE v.notebook_id = %s AND v.branch_id = %s
             AND v.committed_seq <= %s
             AND NOT EXISTS (
                 SELECT 1 FROM object_placements q
                 WHERE q.notebook_id = %s AND q.branch_id = %s
                   AND q.object_id = v.object_id AND q.placement_seq <= %s)
           ORDER BY v.object_id, v.revision DESC""",
        (state.notebook_id, new_branch, base_seq, state.notebook_id, state.branch_id,
         state.notebook_id, new_branch, base_seq, state.notebook_id, new_branch,
         base_seq),
    )
    # The fork's heads are exactly the objects present at the fork point, each
    # carrying the placement recorded at that sequence. A head is the *current*
    # row of the fork, not of the parent, so the parent moving a node afterwards
    # cannot reach into the fork.
    state.conn.execute(
        """INSERT INTO object_heads
             (notebook_id, branch_id, object_id, object_kind, head_revision,
              tombstoned, parent_id, outline_order, updated_seq)
           SELECT DISTINCT ON (v.object_id)
                  %s, %s, v.object_id, v.object_kind, v.revision,
                  false, p.parent_id, p.outline_order, p.placement_seq
           FROM object_versions v
           JOIN LATERAL (
               SELECT pp.parent_id, pp.outline_order, pp.tombstoned, pp.placement_seq
               FROM object_placements pp
               WHERE pp.notebook_id = %s AND pp.branch_id = %s
                 AND pp.object_id = v.object_id
                 AND pp.placement_seq <= %s
               ORDER BY pp.placement_seq DESC LIMIT 1
           ) p ON true
           WHERE v.notebook_id = %s AND v.branch_id = %s AND NOT p.tombstoned
           ORDER BY v.object_id, v.revision DESC""",
        (state.notebook_id, new_branch, state.notebook_id, new_branch, base_seq,
         state.notebook_id, new_branch),
    )
    # Carry the device/view placements into the fork.
    #
    # Layout rows are branch-scoped (branch_id is part of the primary key), so
    # without this a fork starts with zero coordinates: every node re-lays-out and
    # a pinned object arrives unpinned and somewhere else. The M1.4 gate explicitly
    # requires that "a new branch does not ... displace the pinned object", so the
    # copy is what makes that true rather than merely untested.
    state.conn.execute(
        """INSERT INTO layouts
             (notebook_id, branch_id, user_id, device_id, view_id, node_id,
              x, y, pinned, revision, updated_seq)
           SELECT notebook_id, %s, user_id, device_id, view_id, node_id,
                  x, y, pinned, revision, %s
           FROM layouts
           WHERE notebook_id = %s AND branch_id = %s AND updated_seq <= %s""",
        (new_branch, ctx.seq, state.notebook_id, state.branch_id, base_seq),
    )
    ctx.changes.append({"kind": "refresh_snapshot", "reason": "branch_forked"})
    ctx.affected.append({"object_id": str(new_branch), "object_kind": "branch",
                         "before": None, "after": base_seq})


def _undo(state: BranchState, ctx: WriteContext, op: C.UndoCommand) -> None:
    target = UUID(op.target_command_id)
    receipt = state.conn.execute(
        "SELECT * FROM commands WHERE notebook_id = %s AND actor_id = %s AND command_id = %s",
        (state.notebook_id, ctx.actor_id, target),
    ).fetchone()
    if receipt is None:
        raise undo_conflict("command not found for this owner")
    if receipt["undone_by"] is not None:
        raise undo_conflict("command was already undone")
    if receipt["branch_id"] != state.branch_id:
        raise undo_conflict("undo must happen on the branch that holds the command")
    affected = receipt["affected"] or []
    if any(item["object_kind"] in {"branch", "run"} for item in affected):
        raise undo_conflict("branch creation and run transitions are not undoable")
    # Refuse when a later edit moved any affected object past the command.
    for item in affected:
        if item["object_kind"] == "layout":
            row = state.conn.execute(
                """SELECT revision FROM layouts WHERE notebook_id = %s AND branch_id = %s
                   AND user_id = %s AND node_id = %s""",
                (state.notebook_id, state.branch_id, ctx.actor_id, UUID(item["object_id"])),
            ).fetchone()
            current = 0 if row is None else row["revision"]
        else:
            head = state.heads.get(UUID(item["object_id"]))
            current = 0 if head is None else head["head_revision"]
        if current != item["after"]:
            raise undo_conflict(
                "a later edit or dependency makes this inversion unsafe; keep both and fork instead")
    for item in reversed(affected):
        object_uuid = UUID(item["object_id"])
        kind = item["object_kind"]
        if kind == "layout":
            continue
        head = state.heads.get(object_uuid)
        version = state.versions.get(object_uuid)
        if version is None:
            continue
        if item["before"] is None:
            tomb = state.write_version(ctx, object_uuid, kind, version["data"],
                                       version["epistemic_status"], "undo_create")
            state.set_head(ctx, object_uuid, kind, tomb["revision"], tombstoned=True)
            ctx.changes.append({"kind": "remove_object", "object_type": kind,
                                "object_id": str(object_uuid), "revision": tomb["revision"]})
        else:
            prior = state.conn.execute(
                """SELECT * FROM object_versions WHERE notebook_id = %s AND branch_id = %s
                   AND object_id = %s AND revision = %s""",
                (state.notebook_id, state.branch_id, object_uuid, item["before"]),
            ).fetchone()
            if prior is None:  # pragma: no cover - guarded by the branch check above
                raise undo_conflict("the prior revision is no longer retained")
            restored = state.write_version(ctx, object_uuid, kind, prior["data"],
                                           prior["epistemic_status"], "undo_restore",
                                           revision=((head["head_revision"] if head else 0) + 1))
            was_tombstoned = item.get("tombstoned_before", False)
            state.set_head(ctx, object_uuid, kind, restored["revision"],
                           tombstoned=was_tombstoned)
            if was_tombstoned:
                ctx.changes.append({"kind": "remove_object", "object_type": kind,
                                    "object_id": str(object_uuid),
                                    "revision": restored["revision"]})
            else:
                _emit(state, ctx, restored)


def commit_command(conn: Connection, *, notebook_id: UUID, principal_id: UUID,
                   actor_kind: str, envelope: C.CommandEnvelope,
                   run_id: UUID | None = None) -> dict[str, Any]:
    """Apply one atomic batch. Caller owns the transaction."""
    branch_id = UUID(envelope.branch_id)
    command_id = UUID(envelope.command_id)
    payload_hash = C.canonical_payload_hash(envelope)

    # Serialise this notebook's writers. Every subsequent read sees head + 1.
    head = conn.execute(
        "SELECT head_seq, deletion_state FROM notebooks WHERE notebook_id = %s FOR UPDATE",
        (notebook_id,),
    ).fetchone()
    if head is None:
        raise revision_conflict(str(notebook_id), None, "notebook missing")
    if head["deletion_state"] != "active":
        raise invalid_operation("notebook is not accepting writes")

    prior = conn.execute(
        "SELECT payload_hash, receipt FROM commands "
        "WHERE notebook_id = %s AND actor_id = %s AND command_id = %s",
        (notebook_id, principal_id, command_id),
    ).fetchone()
    if prior is not None:
        if prior["payload_hash"] != payload_hash:
            raise idempotency_mismatch()
        return {**prior["receipt"], "replayed": True}

    if not envelope.operations:
        raise invalid_operation("a command needs at least one operation")
    undo_ops = [op for op in envelope.operations if isinstance(op, C.UndoCommand)]
    if undo_ops and len(envelope.operations) != 1:
        raise invalid_operation("undo must be the only operation in a command")

    seq = int(head["head_seq"]) + 1
    ctx = WriteContext(notebook_id=notebook_id, branch_id=branch_id,
                       actor_id=principal_id, actor_kind=actor_kind,
                       command_id=command_id, run_id=run_id, seq=seq)
    state = BranchState(conn, notebook_id, branch_id)
    for op in envelope.operations:
        if isinstance(op, C.UndoCommand):
            _undo(state, ctx, op)
        else:
            apply_operation(state, ctx, op)

    # One durable event per committed sequence.
    event_kind = "command_committed"
    conn.execute(
        """INSERT INTO notebook_events
             (notebook_id, seq, branch_id, actor_id, actor_kind, command_id, run_id,
              event_kind, schema_version, changes)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 1, %s)""",
        (notebook_id, seq, branch_id, principal_id, actor_kind, command_id, run_id,
         event_kind, json.dumps(ctx.changes)),
    )
    conn.execute(
        "INSERT INTO outbox (outbox_id, notebook_id, seq) VALUES (%s, %s, %s)",
        (uuid4(), notebook_id, seq),
    )
    receipt = {
        "schema_version": 1,
        "notebook_id": str(notebook_id),
        "branch_id": str(branch_id),
        "command_id": str(command_id),
        "seq": seq,
    }
    conn.execute(
        """INSERT INTO commands
             (notebook_id, actor_id, command_id, branch_id, payload_hash, receipt,
              affected, inverse, committed_seq)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (notebook_id, principal_id, command_id, branch_id, payload_hash,
         json.dumps(receipt), json.dumps(ctx.affected), None, seq),
    )
    if undo_ops:
        conn.execute(
            "UPDATE commands SET undone_by = %s WHERE notebook_id = %s AND actor_id = %s "
            "AND command_id = %s",
            (command_id, notebook_id, principal_id, UUID(undo_ops[0].target_command_id)),
        )
    conn.execute(
        "UPDATE notebooks SET head_seq = %s, updated_at = now() WHERE notebook_id = %s",
        (seq, notebook_id),
    )
    return {**receipt, "replayed": False}


def create_notebook(conn: Connection, *, notebook_id: UUID, owner_id: UUID,
                    title: str) -> dict[str, Any]:
    """Create an owned notebook, its root branch and the creation event."""
    existing = conn.execute(
        "SELECT notebook_id, owner_id, title FROM notebooks WHERE notebook_id = %s",
        (notebook_id,),
    ).fetchone()
    if existing is not None:
        if existing["owner_id"] != owner_id:
            raise idempotency_mismatch("notebook id already used by another owner")
        row = conn.execute(
            "SELECT branch_id, seq FROM notebook_events WHERE notebook_id = %s "
            "ORDER BY seq LIMIT 1", (notebook_id,),
        ).fetchone()
        return {"schema_version": 1, "notebook_id": str(notebook_id),
                "branch_id": str(row["branch_id"]), "seq": int(row["seq"]),
                "replayed": True}
    root_branch = uuid4()
    conn.execute(
        "INSERT INTO notebooks (notebook_id, owner_id, title, head_seq) VALUES (%s, %s, %s, 1)",
        (notebook_id, owner_id, title),
    )
    conn.execute(
        "INSERT INTO notebook_access (notebook_id, user_id, role) VALUES (%s, %s, 'owner')",
        (notebook_id, owner_id),
    )
    conn.execute(
        """INSERT INTO branches (notebook_id, branch_id, parent_branch_id, fork_seq,
                                 name, created_seq)
           VALUES (%s, %s, NULL, NULL, 'main', 1)""",
        (notebook_id, root_branch),
    )
    conn.execute(
        """INSERT INTO notebook_events
             (notebook_id, seq, branch_id, actor_id, actor_kind, command_id, run_id,
              event_kind, schema_version, changes)
           VALUES (%s, 1, %s, %s, 'owner', NULL, NULL, 'notebook_created', 1, %s)""",
        (notebook_id, root_branch, owner_id,
         json.dumps([{"kind": "refresh_snapshot", "reason": "notebook_created"}])),
    )
    conn.execute("INSERT INTO outbox (outbox_id, notebook_id, seq) VALUES (%s, %s, 1)",
                 (uuid4(), notebook_id))
    return {"schema_version": 1, "notebook_id": str(notebook_id),
            "branch_id": str(root_branch), "seq": 1, "replayed": False}
