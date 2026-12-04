"""The frontier route: rank, explain, dispatch, park — and the trace.

Four endpoints, and the split is the ticket's:

* `GET /frontier` is the screen's one read. It returns the ranked open
  questions with their score breakdowns, the inbox of questions that cannot be
  pursued, and the decision trace. One call rather than three so a reader cannot
  be shown a ranking with the parked questions omitted.
* `POST /frontier/questions` is how a question gets here: an operator's proposal
  (the shape `frontier-item.schema.json` declares) goes through M5.2's
  `Frontier.propose()` first, so a proposal that cannot flip a decision, has no
  learning value, restates an open question or is blocked never becomes an
  executable row — it becomes an inbox row with a reason, or is refused.
* `POST /frontier/run` runs one policy pass in the requested mode. Manual holds,
  collaborative waits for a named approver, bounded autonomous dispatches inside
  the declared budget and stops at the edge.
* `POST /frontier/{id}/cancel`, `/settle` and `/evidence` are the three things a
  person or a monitor does to a question after it is open.

Nothing here is a second scheduler: `frontier_runner.dispatch_one` calls
`runs.admit_run`, which reserves under the account lock. A dispatch from this
route and a dispatch from a run are the same decision.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter

from ..domain.errors import invalid_operation, not_found
from ..orchestration import budget as B
from ..orchestration import frontier_runner as FR
from ..reasoning import frontier as F
from ..storage.access import require_notebook
from .auth import Context, MutationPrincipal, PrincipalDep
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1/notebooks/{notebook_id}/frontier")


def _plan(payload: dict[str, Any]) -> B.Plan:
    raw_mode = str(payload.get("mode") or "manual")
    try:
        mode = B.Mode(raw_mode)
    except ValueError as exc:
        raise invalid_operation(
            f"unknown frontier mode {raw_mode!r}; the three modes are "
            + ", ".join(str(member) for member in B.Mode)) from exc
    raw = payload.get("budget") or {}
    if raw and not isinstance(raw, dict):
        raise invalid_operation("budget must be an object")
    limit = B.FrontierBudget(
        max_dispatches=int(raw.get("max_dispatches", 1)),
        max_cost_microusd=int(raw.get("max_cost_microusd", 50_000)),
    )
    return B.Plan(mode=mode, budget=limit)


def _declaration(payload: dict[str, Any]) -> B.Declaration:
    raw = payload.get("declaration") or {}
    if not isinstance(raw, dict) or "value" not in raw or "basis" not in raw:
        raise invalid_operation(
            "a question needs a declaration: {value: 0..1, basis: why}. The "
            "relevance is the one ranking input a person supplies, so it is "
            "supplied on purpose and with a reason")
    return B.Declaration(float(raw["value"]), str(raw["basis"]))


def _proposal(payload: dict[str, Any], notebook_id: UUID, branch_id: UUID) -> F.Proposal:
    """Build a proposal from the wire, with the notebook's own ids authoritative.

    The caller may send `target.notebook_id`/`branch_id`, but they are replaced:
    a question asked of this notebook is about this notebook, and a body that
    named another one would be a cross-notebook write dressed as a proposal.
    """
    body = dict(payload)
    target = dict(body.get("target") or {})
    target["notebook_id"] = str(notebook_id)
    target["branch_id"] = str(branch_id)
    body["target"] = target
    return F.Proposal(
        question=str(body.get("question") or ""),
        operator_id=str(body.get("operator_id") or ""),
        target=F.Target(**target),
        objective=str(body.get("objective") or ""),
        decision=F.Decision(
            decision_id=str((body.get("decision") or {}).get("decision_id") or ""),
            statement=str((body.get("decision") or {}).get("statement") or ""),
            options=tuple(F.DecisionOption(str(option["option_id"]),
                                           str(option["action"]))
                          for option in (body.get("decision") or {}).get("options") or ()),
            reversible=bool((body.get("decision") or {}).get("reversible")),
        ),
        rival_outcomes=tuple(F.RivalOutcome(
            outcome_id=str(rival["outcome_id"]),
            if_learned=str(rival["if_learned"]),
            then_option=str(rival["then_option"]),
            observation=str(rival["observation"]),
        ) for rival in body.get("rival_outcomes") or ()),
        evidence_needs=tuple(F.EvidenceNeed(
            need_id=str(need["need_id"]),
            kind=need["kind"],
            statement=str(need["statement"]),
            source=str(need["source"]),
            obtainable=str(need.get("obtainable") or "unknown"),
            authority=str(need.get("authority") or "unknown"),
            authority_ref=need.get("authority_ref"),
            note=need.get("note"),
        ) for need in body.get("evidence_needs") or ()),
        effort=F.Effort(
            estimate_hours=float((body.get("effort") or {}).get("estimate_hours") or 0),
            basis=str((body.get("effort") or {}).get("basis") or ""),
            cheapest_first_step=str((body.get("effort") or {}).get("cheapest_first_step") or ""),
        ),
        reopen_condition=str(body.get("reopen_condition") or ""),
        prerequisites=tuple(F.Prerequisite(str(item["statement"]),
                                           bool(item.get("satisfied")),
                                           item.get("ref"))
                            for item in body.get("prerequisites") or ()),
    )


def _default_inputs(proposal: F.Proposal) -> dict[str, Any]:
    """What the question rests on, when the caller declares nothing else.

    The claim revision, the evidence it needs and the decision it would move.
    If any of those changes, the question is a different question — which is the
    definition of an essential input and the reason re-asking is not inert.
    """
    return {
        "claim": {"node_id": proposal.target.node_id,
                  "revision": proposal.target.revision},
        "evidence_needs": [need.need_id for need in proposal.evidence_needs],
        "decision": proposal.decision.decision_id,
    }


@router.get("")
def read_frontier(notebook_id: str, principal: PrincipalDep, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        return FR.frontier_report(conn, nid)


@router.post("/questions", status_code=201)
def propose_question(notebook_id: str, payload: dict[str, Any],
                     principal: MutationPrincipal, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    branch_id = payload.get("branch_id")
    if not branch_id:
        raise invalid_operation("a question needs the branch it is about")
    try:
        bid = UUID(str(branch_id))
    except ValueError as exc:
        raise not_found() from exc
    declaration = _declaration(payload)
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        proposal = _proposal(payload, nid, bid)
        item = F.Frontier().propose(proposal)
        if item.state in {F.FrontierState.DUPLICATE,
                          F.FrontierState.REJECTED_NO_DECISION_VALUE,
                          F.FrontierState.REJECTED_NO_LEARNING_VALUE,
                          F.FrontierState.REJECTED_PINNED_TARGET}:
            # Not executable and not parked either: the frontier decided the
            # proposal is not a question, so it is reported and nothing is stored.
            return {
                "schema_version": 1, "frontier_id": item.frontier_id,
                "state": str(item.state), "reason": item.reason,
                "stored": False,
            }
        inputs = payload.get("essential_inputs") or _default_inputs(proposal)
        if not isinstance(inputs, dict):
            raise invalid_operation("essential_inputs must be an object")
        registered = FR.register(conn, notebook_id=nid, branch_id=bid, item=item,
                                 declaration=declaration, inputs=inputs)
    return {
        "schema_version": 1,
        "frontier_id": registered["frontier_id"],
        # Two states, both named: where the *frontier* put the proposal (M5.2's
        # seven-value vocabulary) and where the *executor* put it (open, inbox,
        # dispatched, ...). Collapsing them would lose the reason a question is
        # parked, which is the whole content of the inbox.
        "state": str(item.state),
        "queue_state": registered["state"],
        "stored": True,
        "created": registered["created"],
        "reopened": registered["reopened"],
        "because": registered["because"],
        "essential_revision": registered.get("essential_revision", 1),
        "state_reason": item.reason,
    }


@router.post("/run")
def run_pass(notebook_id: str, payload: dict[str, Any],
             principal: MutationPrincipal, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    branch_id = payload.get("branch_id")
    if not branch_id:
        raise invalid_operation("a frontier pass needs the branch it runs against")
    try:
        bid = UUID(str(branch_id))
    except ValueError as exc:
        raise not_found() from exc
    plan = _plan(payload)
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        trace = FR.tick(conn, ctx.settings, notebook_id=nid, branch_id=bid,
                        owner_id=principal.user_id, plan=plan,
                        approver=payload.get("approver"))
    return {"schema_version": 1, "notebook_id": str(nid), "trace": trace.as_json(),
            "plan": plan.as_json()}


@router.post("/{frontier_id}/cancel")
def cancel_question(notebook_id: str, frontier_id: str, payload: dict[str, Any],
                    principal: MutationPrincipal, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    command_id = payload.get("command_id") or str(uuid4())
    try:
        cid = UUID(str(command_id))
    except ValueError as exc:
        raise not_found() from exc
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        trace = FR.cancel(conn, notebook_id=nid, frontier_id=frontier_id,
                          owner_id=principal.user_id, command_id=cid)
    return {"schema_version": 1, "trace": trace.as_json()}


@router.post("/{frontier_id}/settle")
def settle_question(notebook_id: str, frontier_id: str, payload: dict[str, Any],
                    principal: MutationPrincipal, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    observed = payload.get("observed_microusd")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        return FR.settle_question(conn, notebook_id=nid, frontier_id=frontier_id,
                                  observed_microusd=(None if observed is None
                                                     else int(observed)),
                                  note=payload.get("note"))


@router.post("/evidence")
def record_evidence(notebook_id: str, payload: dict[str, Any],
                    principal: MutationPrincipal, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    evidence_id = str(payload.get("evidence_id") or "").strip()
    inputs = payload.get("essential_inputs")
    if not isinstance(inputs, dict):
        raise invalid_operation(
            "evidence needs essential_inputs: the values it carries that, if "
            "changed, would change what the notebook knows")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        verdict = FR.observe_evidence(
            conn, notebook_id=nid, evidence_id=evidence_id, inputs=inputs,
            frontier_id=payload.get("frontier_id"))
    return {"schema_version": 1, **verdict}
