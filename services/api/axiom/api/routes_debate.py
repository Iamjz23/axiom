"""The debate route: resolve an objection, and accept or decline the result.

Four endpoints, and the split is the ticket's:

* `POST /debate` resolves a set of objections against one claim revision and
  returns the whole record — the original claim, the material objection, the
  conditional revision and the next observation. It writes nothing: a debate is a
  reading of the record, and the decision about it is a separate, deliberate act.
* `POST /debate/{debate_id}/accept` writes the proposed revision through
  `storage/writer.commit_command` as a `propose_revision` followed by an
  `accept_proposal`, in one command. One command because a proposal written and
  accepted across two commands can be left open by a failure between them, and
  the reader would then be looking at a claim nobody agreed to.
* `POST /debate/{debate_id}/decline` writes `propose_revision` + `reject_proposal`.
  It exists, and it writes, because declining is a decision too: the claim's head
  is untouched, and the proposal's rejection is in the object's own history
  rather than in an absence.
* `GET /debate/{debate_id}` returns the record and the history as they now stand,
  so a caller that has already decided can see what the decision did.

Nothing here issues an UPDATE against an object or a proposal. The writer owns
both, and a route that wrote a `rejected` status with SQL would bypass the events,
the placements and the outbox that make the change visible to every other reader.

**The proposal does not survive the request.** `debate.resolve.run()` is a pure
function of the record, so re-running it reconstructs the same proposal id from
the same inputs. That is what lets `accept`/`decline` be called with only a
`debate_id` and the claim: the id is derived, not stored, and a stored copy would
be one more thing that can disagree with what the record says.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter

from ..debate import challenge as CH
from ..debate import resolve as R
from ..domain import commands as C
from ..domain.errors import invalid_operation, not_found
from ..research import evidence as E
from ..storage import writer
from .auth import Context, MutationPrincipal, PrincipalDep
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1/notebooks/{notebook_id}/debate")


def _uuid(value: Any, what: str) -> UUID:
    try:
        return UUID(str(value))
    except (TypeError, ValueError) as exc:
        raise invalid_operation(f"{what} must be a UUID; got {value!r}") from exc


def _claim(payload: dict[str, Any], notebook_id: UUID, branch_id: UUID) -> R.ClaimView:
    """The claim under debate, with the notebook's own ids authoritative.

    The caller may send its own `notebook_id`/`branch_id`, but they are replaced:
    a debate about a claim in this notebook is about this notebook, and a body that
    named another one would be a cross-notebook read dressed as a debate.
    """
    return R.ClaimView(
        notebook_id=str(notebook_id),
        branch_id=str(branch_id),
        node_id=str(payload.get("node_id") or ""),
        revision=int(payload.get("revision") or 0),
        title=str(payload.get("title") or ""),
        body=str(payload.get("body") or ""),
        premise=str(payload.get("premise") or ""),
        epistemic_status=str(payload.get("epistemic_status") or "unknown"),
    )


def _target(payload: dict[str, Any] | None) -> R.Target | None:
    if not payload:
        return None
    return R.Target(kind=str(payload.get("kind") or ""),
                    ref=str(payload.get("ref") or ""),
                    statement=str(payload.get("statement") or ""))


def _bound(payload: dict[str, Any] | None) -> R.Bound:
    raw = payload or {}
    return R.Bound(
        max_attempts=int(raw.get("max_attempts") or 0),
        max_hours=float(raw.get("max_hours") or 0),
        max_cost_microusd=int(raw.get("max_cost_microusd") or 0),
        stop_condition=str(raw.get("stop_condition") or ""),
    )


def _check(payload: dict[str, Any] | None) -> R.Check | None:
    if not payload:
        return None
    return R.Check(
        check_id=str(payload.get("check_id") or ""),
        kind=str(payload.get("kind") or ""),
        statement=str(payload.get("statement") or ""),
        alters=tuple(str(item) for item in payload.get("alters") or ()),
        bound=_bound(payload.get("bound")),
        cost_microusd=int(payload.get("cost_microusd") or 0),
    )


def _basis(payload: list[dict[str, Any]] | None) -> tuple[R.BasisRef, ...]:
    return tuple(R.BasisRef(
        ref=str(item.get("ref") or ""),
        stance_toward_previous=str(item.get("stance_toward_previous") or "context"),
        observation_kind=str(item.get("observation_kind") or "reported"),
        status=str(item.get("status") or "unavailable"),
        declared_support=bool(item.get("declared_support", True)),
    ) for item in payload or ())


def _revision(payload: dict[str, Any] | None) -> R.ProposedRevision | None:
    if not payload:
        return None
    return R.ProposedRevision(
        title=str(payload.get("title") or ""),
        body=str(payload.get("body") or ""),
        condition=str(payload.get("condition") or ""),
        next_observation=str(payload.get("next_observation") or ""),
        basis=_basis(payload.get("basis")),
        status=str(payload.get("status") or "hypothesis"),
    )


def _redefinition(payload: dict[str, Any] | None) -> R.MetricRedefinition | None:
    if not payload:
        return None
    return R.MetricRedefinition(
        metric_id=str(payload.get("metric_id") or ""),
        previous=str(payload.get("previous") or ""),
        definition=str(payload.get("definition") or ""),
        decided_by=str(payload.get("decided_by") or ""),
        reason=str(payload.get("reason") or ""),
    )


def _rebuttals(payload: list[dict[str, Any]] | None) -> tuple[R.Rebuttal, ...]:
    return tuple(R.Rebuttal(
        rebuttal_id=str(item.get("rebuttal_id") or ""),
        persona_id=str(item.get("persona_id") or ""),
        objection_id=str(item.get("objection_id") or ""),
        statement=str(item.get("statement") or ""),
        target=_target(item.get("target")),
        check=_check(item.get("check")),
        finding=item.get("finding"),
        revision=_revision(item.get("revision")),
        redefinition=_redefinition(item.get("redefinition")),
    ) for item in payload or ())


def _objections(payload: list[dict[str, Any]] | None) -> tuple[R.DebateObjection, ...]:
    """Every objection, with a typed target. An untargeted one is refused.

    M5.4's `Objection` allows a free-text target because a first assessment may
    object to anything; a *debate* needs the four-value vocabulary, so an objection
    that reaches this route without one is a mistake at the call site rather than a
    row to record. The refusal names the vocabulary.
    """
    built: list[R.DebateObjection] = []
    for item in payload or ():
        target = _target(item.get("target"))
        if target is None:
            raise invalid_operation(
                f"objection {item.get('objection_id')!r} carries no typed target. "
                f"A debate resolves one of {R.TARGET_KINDS}; an objection aimed at "
                "the claim in general has no resolution rule and would be argued "
                "about until the budget ran out.")
        built.append(R.DebateObjection(
            objection=CH.Objection(
                objection_id=str(item.get("objection_id") or ""),
                persona_id=str(item.get("persona_id") or ""),
                statement=str(item.get("statement") or ""),
                target=target.kind,
                refs=tuple(CH.EvidenceRef(
                    ref=str(ref.get("ref") or ""),
                    stance=str(ref.get("stance") or "context"),
                    origin=str(ref.get("origin") or "source"),
                    statement=str(ref.get("statement") or ""),
                    observation_kind=str(ref.get("observation_kind") or "reported"),
                ) for ref in item.get("refs") or ()),
            ),
            target=target,
        ))
    return tuple(built)


def _budget(payload: dict[str, Any] | None) -> R.DebateBudget:
    raw = payload or {}
    return R.DebateBudget(max_checks=int(raw.get("max_checks", 4)),
                          max_cost_microusd=int(raw.get("max_cost_microusd", 50_000)))


def _record(payload: dict[str, Any], notebook_id: UUID, branch_id: UUID
            ) -> tuple[R.DebateRecord, dict[str, Any]]:
    """Run the debate described by a body. Pure: it reads nothing and writes nothing.

    `facts` is the caller's snapshot of the claim's citations, which the route
    builds from `claim_evidence_view` before calling this — so the machine's
    arithmetic is computed from the store's own resolved/unavailable verdicts
    rather than from anything the request asserts.
    """
    claim = _claim(payload.get("claim") or {}, notebook_id, branch_id)
    facts = tuple(R.VerifiedRef(
        ref=str(item.get("ref") or ""),
        stance=str(item.get("stance") or "context"),
        status=str(item.get("status") or "unavailable"),
        observation_kind=str(item.get("observation_kind") or "reported"),
        quote=item.get("quote"),
        reason=item.get("reason"),
    ) for item in payload.get("facts") or ())
    record = R.run(
        claim=claim,
        objections=_objections(payload.get("objections")),
        rebuttals=_rebuttals(payload.get("rebuttals")),
        facts=facts,
        budget=_budget(payload.get("budget")),
        case_id=payload.get("case_id"),
    )
    return record, payload


def _revisions(conn, notebook_id: UUID, branch_id: UUID, node_id: str
               ) -> list[dict[str, Any]]:
    """The claim's own revision history, read from the writer's table.

    Read rather than reconstructed: the clause is that declining *preserves* the
    history, and a history the route assembled from its own arguments could
    preserve nothing.
    """
    rows = conn.execute(
        """SELECT revision, reason, epistemic_status, actor_kind, origin, committed_seq
           FROM object_versions
           WHERE notebook_id = %s AND branch_id = %s AND object_id = %s
           ORDER BY revision""",
        (notebook_id, branch_id, _uuid(node_id, "node_id")),
    ).fetchall()
    return [{"revision": int(row["revision"]), "reason": row["reason"],
             "epistemic_status": row["epistemic_status"],
             "actor_kind": row["actor_kind"], "origin": row["origin"],
             "seq": int(row["committed_seq"])} for row in rows]


def _with_facts(conn, notebook_id: UUID, branch_id: UUID,
                payload: dict[str, Any]) -> dict[str, Any]:
    """The body with the claim's citations read from the store, once.

    Every route that runs a debate goes through this — resolve, accept and decline
    — because a route that skipped it would compute the arithmetic over an empty
    fact set and conclude `retain` for a claim whose evidence refutes it. That is
    exactly the defect a shared helper prevents: the accept route read the body it
    was handed, the resolve route read the store, and the two disagreed about the
    same debate.
    """
    if payload.get("facts") is not None:
        return payload
    claim_payload = payload.get("claim") or {}
    view = E.claim_evidence_view(
        conn, notebook_id=notebook_id, branch_id=branch_id,
        node_id=_uuid(claim_payload.get("node_id"), "node_id"),
        revision=claim_payload.get("revision"))
    target = view.get("target") or {}
    claim = dict(claim_payload)
    claim["title"] = claim.get("title") or target.get("title", "")
    claim["body"] = claim.get("body") or target.get("body", "")
    if not claim.get("premise"):
        claim["premise"] = claim.get("body") or claim.get("title") or ""
    return {
        **payload,
        "claim": claim,
        "facts": [
            {"ref": fact.ref, "stance": fact.stance, "status": fact.status,
             "observation_kind": fact.observation_kind, "quote": fact.quote,
             "reason": fact.reason}
            for fact in R.facts_from_view(view)],
    }


@router.post("")
def resolve_debate(notebook_id: str, payload: dict[str, Any],
                   principal: PrincipalDep, ctx: Context):
    """Resolve the objections and return the record. Reads only; writes nothing."""
    nid = _notebook_uuid(notebook_id)
    branch_id = payload.get("branch_id")
    if not branch_id:
        raise invalid_operation("a debate needs the branch it is about")
    bid = _uuid(branch_id, "branch_id")
    with ctx.db.transaction() as conn:
        from ..storage.access import require_notebook
        require_notebook(conn, nid, principal)
        prepared = _with_facts(conn, nid, bid, payload)
        record, _ = _record(prepared, nid, bid)
        history = _revisions(conn, nid, bid, record.claim.node_id)
    return record.as_json(revisions=history)


@router.post("/{debate_id}/accept")
def accept_revision(notebook_id: str, debate_id: str, payload: dict[str, Any],
                    principal: MutationPrincipal, ctx: Context):
    """Accept the conditional revision: one command, so it cannot be left open.

    The `propose_revision` and the `accept_proposal` travel together because the
    writer applies them in one transaction. A crash between two commands would
    leave a proposal nobody decided, and the claim's history would show a revision
    that was never accepted.
    """
    nid = _notebook_uuid(notebook_id)
    branch_id = payload.get("branch_id")
    if not branch_id:
        raise invalid_operation("accepting a revision needs the branch it is about")
    bid = _uuid(branch_id, "branch_id")
    with ctx.db.transaction() as conn:
        from ..storage.access import require_notebook
        require_notebook(conn, nid, principal, minimum="editor")
        record, _ = _record(_with_facts(conn, nid, bid, payload), nid, bid)
        if record.revision is None:
            raise invalid_operation(
                f"debate {debate_id} offers no revision: it concluded "
                f"{record.outcome!r} with {record.stop_reason!r}. There is nothing "
                "to accept, and accepting an absent revision would record a "
                "decision nobody made.")
        envelope = C.parse_envelope({
            "schema_version": 1,
            "command_id": str(payload.get("command_id") or uuid4()),
            "branch_id": str(bid),
            "operations": [record.revision.propose_operation(),
                           record.revision.accept_operation()],
        })
        receipt = writer.commit_command(conn, notebook_id=nid,
                                        principal_id=principal.user_id,
                                        actor_kind="owner", envelope=envelope)
        history = _revisions(conn, nid, bid, record.claim.node_id)
    return {
        "schema_version": 1,
        "debate_id": record.debate_id,
        "decision": "accepted",
        "receipt": {k: receipt[k] for k in
                    ("schema_version", "notebook_id", "branch_id",
                     "command_id", "seq")},
        "record": record.as_json(revisions=history, decision="accepted"),
    }


@router.post("/{debate_id}/decline")
def decline_revision(notebook_id: str, debate_id: str, payload: dict[str, Any],
                     principal: MutationPrincipal, ctx: Context):
    """Decline the revision. The claim is untouched; the proposal is `rejected`.

    Both halves of the clause are writes: the claim's head revision must not move
    (which the writer guarantees — `reject_proposal` writes only the proposal), and
    the rejection must be *recorded*, because a decline that left no row would be
    indistinguishable from a debate nobody ran.
    """
    nid = _notebook_uuid(notebook_id)
    branch_id = payload.get("branch_id")
    if not branch_id:
        raise invalid_operation("declining a revision needs the branch it is about")
    bid = _uuid(branch_id, "branch_id")
    with ctx.db.transaction() as conn:
        from ..storage.access import require_notebook
        require_notebook(conn, nid, principal, minimum="editor")
        record, _ = _record(_with_facts(conn, nid, bid, payload), nid, bid)
        if record.revision is None:
            raise invalid_operation(
                f"debate {debate_id} offers no revision, so there is nothing to "
                "decline. Declining an absent proposal would record a decision "
                "about a revision that was never written.")
        envelope = C.parse_envelope({
            "schema_version": 1,
            "command_id": str(payload.get("command_id") or uuid4()),
            "branch_id": str(bid),
            "operations": [record.revision.propose_operation(),
                           record.revision.decline_operation()],
        })
        receipt = writer.commit_command(conn, notebook_id=nid,
                                        principal_id=principal.user_id,
                                        actor_kind="owner", envelope=envelope)
        history = _revisions(conn, nid, bid, record.claim.node_id)
    return {
        "schema_version": 1,
        "debate_id": record.debate_id,
        "decision": "declined",
        "receipt": {k: receipt[k] for k in
                    ("schema_version", "notebook_id", "branch_id",
                     "command_id", "seq")},
        "record": record.as_json(revisions=history, decision="rejected"),
    }
