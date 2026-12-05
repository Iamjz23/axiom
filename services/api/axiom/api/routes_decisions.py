"""The decision route: the release gate's chain, and the person's accept or decline.

Three endpoints, and the split is the ticket's:

* `GET /decisions` is the whole release: the five cases, each with the Accounting
  baseline, the alternatives, the challenge, the experiment, the dated observation,
  the revised decision and the two verdicts. One call rather than six, so a reader
  cannot be shown a launch recommendation without the blockers beside it.
* `GET /decisions/{case_id}` is one case, for a reader following a single decision.
* `POST /notebooks/{notebook_id}/decisions/{case_id}` is the **person's** act:
  accept the proposed revision or decline it. It writes `create_node` then
  `propose_revision` + `accept_proposal` / `reject_proposal` through
  `writer.commit_command`, exactly as M5.5's debate route does — same operations,
  same writer, same guarantee that the head does not move until the second one.

**Why this writes at all.** The clause is that a protected conclusion changes only
after acceptance, and an accept that did not move a stored head would be a rendering,
not a decision. So the conclusion is an ordinary notebook node, its history is the
store's own `object_versions`, and the only way it moves is a person's command. There
is no route here that writes a status with SQL and no path that skips the writer.

**Why the gate itself still writes nothing.** The release is a pure function of the
committed case file and the five modules it chains; calling it twice returns the same
bytes. Only the acceptance is a write, and it is a write about one notebook, not about
the release.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter

from ..domain import commands as C
from ..domain.errors import invalid_operation, not_found
from ..reasoning import decision_gate as G
from ..simulation import scenarios as S
from ..storage import writer
from ..storage.access import require_notebook
from .auth import Context, MutationPrincipal, PrincipalDep
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1")

DECISION_NODE_TYPE = "claim"


@router.get("/decisions")
def list_decisions(principal: PrincipalDep, ctx: Context):
    """The whole release: every case, the two verdicts, and the blockers."""
    built = G.release(G.load_cases())
    return {
        "schema_version": 1,
        "counts": {
            "cases": len(built.cases),
            "launch_recommendations": built.launch_recommendations,
            "launch_blockers": len(built.launch_blockers),
            "reopened": sum(1 for case in built.cases
                            if case.reopening is not None
                            and case.reopening.reopened),
            "awaiting_acceptance": sum(1 for case in built.cases
                                       if case.decision.awaiting_acceptance),
        },
        **built.as_json(),
    }


@router.get("/decisions/{case_id}")
def read_decision(case_id: str, principal: PrincipalDep, ctx: Context):
    """One case: its chain, its verdicts and its blockers."""
    for case in G.load_cases():
        if str(case.get("case_id")) == case_id:
            return {"schema_version": 1, **G.gate(case).as_json()}
    raise not_found(f"no committed decision case {case_id!r}")


def _decision_node(case_id: str) -> tuple[G.Case, str]:
    """The built case, and the body the decision node carries."""
    for case in G.load_cases():
        if str(case.get("case_id")) == case_id:
            built = G.gate(case)
            return built, json.dumps(built.decision.as_json(), sort_keys=True,
                                     separators=(",", ":"))
    raise not_found(f"no committed decision case {case_id!r}")


@router.post("/notebooks/{notebook_id}/decisions/{case_id}")
def decide(notebook_id: str, case_id: str, payload: dict[str, Any],
           principal: MutationPrincipal, ctx: Context):
    """Accept or decline the proposed revision, as one command.

    The proposal and the decision travel together because the writer applies them in
    one transaction: a crash between two commands would leave a proposal nobody
    decided, and the object's history would show a decision that was never accepted.
    """
    choice = str(payload.get("decision") or "").strip().lower()
    if choice not in {"accept", "reject"}:
        raise invalid_operation(
            f"a decision is 'accept' or 'reject'; got {choice!r}. A route that "
            "guessed the direction would record a decision nobody made")
    by = str(payload.get("by") or "").strip()
    if not by:
        raise invalid_operation(
            "a decision names who made it: an anonymous acceptance is the "
            "automated write the clause forbids")
    built, body = _decision_node(case_id)
    if not built.decision.awaiting_acceptance:
        raise invalid_operation(
            f"decision {case_id!r} offers no revision: it is "
            f"{built.decision.state!r}. There is nothing to "
            f"{'accept' if choice == 'accept' else 'decline'}, and recording one "
            "would write a decision about a proposal that does not exist")
    reason = str(payload.get("because") or built.decision.because)
    decided = (built.decision.accept(by=by, because=reason) if choice == "accept"
               else built.decision.reject(by=by, because=reason))

    nid = _notebook_uuid(notebook_id)
    node_id = str(payload.get("node_id") or uuid4())
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        branch_id = S.root_branch_id(conn, nid)
        # Two commands, one transaction — M6.3's documented shape. A single command
        # could create the node and propose against it, but the proposal's
        # `expected_revision` would then depend on the create landing first inside
        # the same operation list, and a reader of the receipt could not tell the
        # two writes apart.
        created = writer.commit_command(
            conn, notebook_id=nid, principal_id=principal.user_id,
            actor_kind="owner",
            envelope=C.parse_envelope({
                "schema_version": 1,
                "command_id": str(payload.get("create_command_id") or uuid4()),
                "branch_id": str(branch_id),
                "operations": [{
                    "kind": "create_node",
                    "node_id": node_id,
                    "node_type": DECISION_NODE_TYPE,
                    "title": f"Decision: {built.label}",
                    "body": body,
                    "epistemic_status": "inference",
                }],
            }))
        proposal_id = str(uuid4())
        operation: dict[str, Any] = {
            "kind": "propose_revision",
            "proposal_id": proposal_id,
            "node_id": node_id,
            "expected_revision": 1,
            "patch": {
                "title": f"Decision: {built.label}",
                "body": json.dumps(decided.as_json(), sort_keys=True,
                                   separators=(",", ":")),
                "epistemic_status": (
                    "inference" if choice == "accept" else "hypothesis"),
            },
            "rationale": f"{by}: {reason}",
        }
        closing = ({"kind": "accept_proposal", "proposal_id": proposal_id,
                    "expected_revision": 1} if choice == "accept"
                   else {"kind": "reject_proposal", "proposal_id": proposal_id,
                         "expected_revision": 1})
        receipt = writer.commit_command(
            conn, notebook_id=nid, principal_id=principal.user_id,
            actor_kind="owner",
            envelope=C.parse_envelope({
                "schema_version": 1,
                "command_id": str(payload.get("command_id") or uuid4()),
                "branch_id": str(branch_id),
                "operations": [operation, closing],
            }))
        head = conn.execute(
            """SELECT head_revision FROM object_heads
               WHERE notebook_id = %s AND branch_id = %s AND object_id = %s""",
            (nid, branch_id, UUID(node_id)),
        ).fetchone()
        proposal = conn.execute(
            """SELECT revision, data FROM object_versions
               WHERE notebook_id = %s AND object_id = %s
               ORDER BY revision DESC LIMIT 1""",
            (nid, UUID(proposal_id)),
        ).fetchone()
    return {
        "schema_version": 1,
        "case_id": case_id,
        "notebook_id": str(nid),
        "branch_id": str(branch_id),
        "node_id": node_id,
        "proposal_id": proposal_id,
        "decision": choice,
        "head_revision": (int(head["head_revision"])
                          if head is not None else None),
        "proposal_state": (proposal["data"]["status"]
                           if proposal is not None else None),
        "record": decided.as_json(),
        "receipt": {key: receipt[key] for key in
                    ("schema_version", "notebook_id", "branch_id",
                     "command_id", "seq")},
        "create_receipt": {key: created[key] for key in
                           ("schema_version", "command_id", "seq")},
    }
