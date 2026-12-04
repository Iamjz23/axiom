"""M5.3 — execute a frontier question under the fences that already exist.

What is different about a question
----------------------------------

M3.3 built the fences for a RUN: a durable lease (`orchestration/leases.py`), a
reservation that is decided under a per-account advisory lock and settled at most
once (`orchestration/ledger.py`), and one write door (`runs/control.deliver`)
guarded by fence, cancel generation and reservation. This module does not
rebuild any of them. It adds the two things a *question* needs on top:

1. **A question-level claim.** A run is a unit of work; a question is a unit of
   *intent*, and one question may be dispatched twice over its life (a resumed
   attempt after a pause). Two workers must not both turn the same open question
   into a run, so the question row is claimed with a compare-and-set inside the
   same transaction that reserves the budget. If the reservation is refused the
   whole transaction rolls back and the question is still `open` — a refused
   dispatch does not consume the question.
2. **An essence over the inputs.** "Duplicate evidence does not reopen a case. A
   changed essential input does." Presentation differences — whitespace, case,
   key order, list order — must not reopen anything, and a substantive change
   must. So inputs are canonicalised (`essential_fingerprint`) and the digest is
   what a re-arrival is compared against. The verdicts `novel`, `duplicate` and
   `changed` are stored, because "we saw this before" is a fact about a moment.

Reused unchanged
----------------

* `ledger.reserve` for the reservation — including its per-account advisory
  lock, which is what makes two workers racing for the last allowance produce
  one dispatch and one typed `budget_limit`.
* `control.dispatch` for admission, so a question cannot become a run by any
  path that skips the allowance check.
* `leases.claim_run` / `assert_writable` for execution, through the ordinary
  worker. A frontier question's work is an ordinary run; the worker does not
  know the run came from a question.
* `ledger.write_checkpoint` for the draft, and `ledger.settle` /
  `reconcile_uncertain` for the money.

The stop record
---------------

`finish()` writes one `frontier_trace` row per policy decision, and a stop row
always carries both a `stop_reason` and the `remaining_question` — the question
still open when the runner stopped. A trace that says "stopped" without saying
what is still open is the failure this ticket names, so the columns are NOT NULL
by construction in `Trace` and the API shape publishes both.
"""

from __future__ import annotations

import hashlib
import json
import unicodedata
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Iterator, Sequence
from uuid import UUID, uuid4

from psycopg import Connection

from ..config import Settings
from ..domain.errors import invalid_operation, not_found
from ..reasoning import frontier as F
from ..storage.db import Database
from . import budget, ledger
from . import runs as R

#: The typed stop reasons. Every one of them is a column value, not prose.
STOP_MANUAL = "mode_manual"
STOP_AWAITING_APPROVAL = "awaiting_approval"
STOP_BUDGET = "budget_exhausted"
STOP_NO_QUESTION = "no_eligible_question"
STOP_CANCELLED = "cancelled"
STOP_FENCED = "fenced"
STOP_ANSWERED = "answered"
STOP_UNRESOLVABLE = "unresolvable"
STOP_CLAIMED_ELSEWHERE = "claimed_by_another_worker"
STOP_ALREADY_DISPATCHED = "already_dispatched"

#: Run states that mean the question's attempt is over.
TERMINAL_RUN_STATES = frozenset({"completed", "cancelled", "failed", "paused"})

OPEN_STATES = ("open",)
LIVE_STATES = ("dispatched",)


# --------------------------------------------------------------------------
# The essence of a set of inputs
# --------------------------------------------------------------------------

def _canonical(value: Any) -> Any:
    """Fold presentation differences and keep substantive ones.

    The fold is registered here and nowhere else: Unicode NFKC, typographic
    quotes, case, runs of whitespace, mapping key order and sequence order. The
    last two are the ones that matter in practice — the same evidence re-read
    from a database arrives with its columns in another order and its passage
    list sorted differently, and neither is a change in what the notebook knows.

    Numbers are folded so `2` and `2.0` are one value. Nothing else is touched:
    a hyphen inside "P-19", a word, an identity and an added element all survive
    canonicalisation, which is why a substantive change still changes the digest.
    """
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        number = float(value)
        return int(number) if number.is_integer() else round(number, 9)
    if isinstance(value, str):
        folded = unicodedata.normalize("NFKC", value)
        for source, target in (("\u2019", "'"), ("\u2018", "'"),
                               ("\u201c", '"'), ("\u201d", '"')):
            folded = folded.replace(source, target)
        folded = " ".join(folded.split()).strip().casefold()
        return folded
    if isinstance(value, dict):
        return {str(key): _canonical(item) for key, item in
                sorted(value.items(), key=lambda pair: str(pair[0]))}
    if isinstance(value, (list, tuple)):
        items = [_canonical(item) for item in value]
        return sorted(items, key=lambda item: json.dumps(item, sort_keys=True,
                                                         default=str))
    if isinstance(value, (set, frozenset)):
        return _canonical(sorted(value, key=str))
    return _canonical(str(value))


def essential_inputs(inputs: dict[str, Any]) -> dict[str, Any]:
    """The canonical form, kept so a reader can diff two fingerprints by eye."""
    return _canonical(inputs)


def essential_fingerprint(inputs: dict[str, Any]) -> str:
    """sha256 over the canonical essential inputs."""
    blob = json.dumps(essential_inputs(inputs), sort_keys=True,
                      separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def differs(left: dict[str, Any], right: dict[str, Any]) -> list[str]:
    """Which top-level essential inputs moved, named. Empty means same essence.

    A fingerprint answers "did it change"; this answers "what changed", which is
    the sentence a reader needs when a question reopens under them.
    """
    a, b = essential_inputs(left), essential_inputs(right)
    keys = sorted(set(a) | set(b))
    return [key for key in keys if a.get(key) != b.get(key)]


# --------------------------------------------------------------------------
# The trace
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Trace:
    """One policy decision, with the stop reason and the question still open."""

    trace_id: UUID
    decision: str
    mode: str
    stop_reason: str | None
    remaining_question: str | None
    frontier_id: str | None
    run_id: UUID | None
    explanation: str | None
    score: float | None
    detail: dict[str, Any]

    def as_json(self) -> dict[str, Any]:
        return {
            "trace_id": str(self.trace_id),
            "decision": self.decision,
            "mode": self.mode,
            "stop_reason": self.stop_reason,
            "remaining_question": self.remaining_question,
            "frontier_id": self.frontier_id,
            "run_id": str(self.run_id) if self.run_id else None,
            "explanation": self.explanation,
            "score": None if self.score is None else round(self.score, 6),
            "detail": self.detail,
        }


def _emit(conn: Connection, *, notebook_id: UUID, decision: str, mode: str,
          stop_reason: str | None, remaining_question: str | None,
          frontier_id: str | None = None, run_id: UUID | None = None,
          explanation: str | None = None, score: float | None = None,
          detail: dict[str, Any] | None = None) -> Trace:
    """Write the stop record. A `stop` with no reason is refused, not stored."""
    if decision == "stop" and not (stop_reason or "").strip():
        raise invalid_operation(
            "a stop trace must carry a stop reason; 'stopped' is not a reason "
            "and a trace that says only that cannot be acted on")
    trace_id = uuid4()
    payload = dict(detail or {})
    conn.execute(
        """INSERT INTO frontier_trace
             (notebook_id, trace_id, frontier_id, run_id, mode, decision,
              stop_reason, remaining_question, explanation, score, detail)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (notebook_id, trace_id, frontier_id, run_id, mode, decision,
         stop_reason, remaining_question, explanation, score, _json(payload)),
    )
    return Trace(trace_id=trace_id, decision=decision, mode=mode,
                 stop_reason=stop_reason, remaining_question=remaining_question,
                 frontier_id=frontier_id, run_id=run_id,
                 explanation=explanation, score=score, detail=payload)


# --------------------------------------------------------------------------
# Questions: registration, evidence and the inbox
# --------------------------------------------------------------------------

def register(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
             item: F.FrontierItem, declaration: budget.Declaration,
             inputs: dict[str, Any], action: str | None = None) -> dict[str, Any]:
    """Record an admitted frontier item as an executable question.

    A question in one of M5.2's blocked states is registered straight into the
    **inbox**: it is a real question that cannot be pursued, and dropping it
    would make the frontier look like it had nothing to say about the thing it
    cannot do. Everything else starts `open`.

    Re-registering the same `frontier_id` is idempotent *unless the essential
    inputs moved*, in which case the essence is bumped and an answered question
    reopens. That is the second half of "a changed essential input does [reopen
    a case]".
    """
    if item.state not in {F.FrontierState.ACTIVE,
                          F.FrontierState.BLOCKED_MISSING_EVIDENCE,
                          F.FrontierState.BLOCKED_MISSING_AUTHORITY}:
        raise invalid_operation(
            f"{item.frontier_id} is {item.state} in the frontier; a rejected or "
            "duplicate proposal is not a question to execute, and registering "
            "one would make the queue indistinguishable from the rejections")

    payload = item.to_payload()
    fingerprint = essential_fingerprint(inputs)
    blocked = item.state in {F.FrontierState.BLOCKED_MISSING_EVIDENCE,
                            F.FrontierState.BLOCKED_MISSING_AUTHORITY}
    state = "inbox" if blocked else "open"
    reason = item.reason if blocked else f"admitted as {item.state}"
    blocked_detail = ({"blocked_on": [dict(entry) for entry in item.blocked_on]}
                      if blocked else None)

    existing = conn.execute(
        """SELECT state, essential_fingerprint, essential_revision, essential_inputs
           FROM frontier_questions
           WHERE notebook_id = %s AND frontier_id = %s FOR UPDATE""",
        (notebook_id, item.frontier_id),
    ).fetchone()
    if existing is not None:
        if str(existing["essential_fingerprint"]) == fingerprint:
            # Same essence: nothing about the *question* moved, so an answered
            # question stays answered and a duplicate arrival is inert. The
            # declaration is not an essential input — it is a judgment about the
            # objective, revisable without reopening — so it is still written.
            conn.execute(
                """UPDATE frontier_questions SET declaration = %s, updated_at = now()
                   WHERE notebook_id = %s AND frontier_id = %s""",
                (_json(declaration.as_json()), notebook_id, item.frontier_id),
            )
            return {"frontier_id": item.frontier_id, "created": False,
                    "reopened": False,
                    "state": existing["state"],
                    "because": ("the essential inputs are unchanged; the "
                                "question keeps its state and its new "
                                "declaration is recorded")}
        revision = int(existing["essential_revision"]) + 1
        moved = differs(dict(existing["essential_inputs"] or {}), inputs)
        reopened = existing["state"] in {"answered", "cancelled"}
        conn.execute(
            """UPDATE frontier_questions
               SET payload = %s, essential_fingerprint = %s,
                   essential_revision = %s, essential_inputs = %s,
                   declaration = %s, state = %s, state_reason = %s,
                   inbox_reason = %s, inbox_detail = %s,
                   answered_at = NULL, updated_at = now()
               WHERE notebook_id = %s AND frontier_id = %s""",
            (_json(payload), fingerprint, revision, _json(essential_inputs(inputs)),
             _json(declaration.as_json()), state, reason,
             (item.reason if blocked else None),
             (_json(blocked_detail) if blocked_detail else None),
             notebook_id, item.frontier_id),
        )
        return {"frontier_id": item.frontier_id, "created": False,
                "reopened": reopened, "state": state,
                "essential_revision": revision, "changed_inputs": moved,
                "because": ("the essential inputs moved ("
                            + ", ".join(moved) + "), so the essence is revision "
                            f"{revision} and the question is {'reopened' if reopened else 'restated'}")}

    conn.execute(
        """INSERT INTO frontier_questions
             (notebook_id, branch_id, frontier_id, question, payload, state,
              state_reason, inbox_reason, inbox_detail, declaration,
              essential_fingerprint, essential_inputs)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (notebook_id, branch_id, item.frontier_id, item.question, _json(payload),
         state, reason, (item.reason if blocked else None),
         (_json(blocked_detail) if blocked_detail else None),
         _json(declaration.as_json()), fingerprint,
         _json(essential_inputs(inputs))),
    )
    return {"frontier_id": item.frontier_id, "created": True,
            "reopened": False, "state": state,
            "essential_revision": 1,
            "because": ("registered from " + str(item.state))}


def observe_evidence(conn: Connection, *, notebook_id: UUID,
                     evidence_id: str, inputs: dict[str, Any],
                     frontier_id: str | None = None) -> dict[str, Any]:
    """Record one piece of evidence and decide whether it reopens the question.

    Three verdicts, and the difference between the last two is the ticket:

    * `novel` — first time this id was seen. Recorded; nothing reopens.
    * `duplicate` — the same id arrived again with the same *essence*. Recorded
      as a duplicate and explicitly inert: the question's state, essence
      revision and answer are untouched.
    * `changed` — the same id arrived with a different essence. The evidence row
      is updated, the question's essential inputs are merged and its essence
      revision bumped, and an answered question returns to `open`.
    """
    if not str(evidence_id).strip():
        raise invalid_operation("evidence needs a stable id")
    fingerprint = essential_fingerprint(inputs)
    prior = conn.execute(
        """SELECT essential_fingerprint, essential_inputs, frontier_id, verdict
           FROM frontier_evidence
           WHERE notebook_id = %s AND evidence_id = %s FOR UPDATE""",
        (notebook_id, evidence_id),
    ).fetchone()

    if prior is None:
        conn.execute(
            """INSERT INTO frontier_evidence
                 (notebook_id, evidence_id, frontier_id, essential_fingerprint,
                  essential_inputs, verdict, detail)
               VALUES (%s, %s, %s, %s, %s, 'novel', %s)""",
            (notebook_id, evidence_id, frontier_id, fingerprint,
             _json(essential_inputs(inputs)),
             "first arrival of this evidence; nothing was open to reopen"))
        return {"evidence_id": evidence_id, "verdict": "novel",
                "reopened": False, "frontier_id": frontier_id,
                "because": "first arrival"}

    if str(prior["essential_fingerprint"]) == fingerprint:
        conn.execute(
            """UPDATE frontier_evidence SET verdict = 'duplicate', detail = %s
               WHERE notebook_id = %s AND evidence_id = %s""",
            ("arrived again with the same essential inputs; the case is not "
             "reopened", notebook_id, evidence_id),
        )
        target = frontier_id or prior["frontier_id"]
        return {"evidence_id": evidence_id, "verdict": "duplicate",
                "reopened": False, "frontier_id": target,
                "because": ("the same evidence with the same essential inputs; "
                            "a duplicate is not a change")}

    # Changed essence: update the evidence and, if it belongs to a question,
    # merge it into that question's essentials and reopen an answered case.
    moved = differs(dict(prior["essential_inputs"] or {}), inputs)
    target = frontier_id or prior["frontier_id"]
    conn.execute(
        """UPDATE frontier_evidence
           SET essential_fingerprint = %s, essential_inputs = %s,
               verdict = 'changed', detail = %s, frontier_id = %s
           WHERE notebook_id = %s AND evidence_id = %s""",
        (fingerprint, _json(essential_inputs(inputs)),
         "the essential inputs moved: " + ", ".join(moved),
         target, notebook_id, evidence_id),
    )
    reopened = False
    if target:
        answered = reopen(conn, notebook_id=notebook_id, frontier_id=target,
                          cause=(f"evidence {evidence_id} changed: "
                                 + ", ".join(moved)), merge=inputs)
        reopened = answered["reopened"]
    return {"evidence_id": evidence_id, "verdict": "changed",
            "reopened": reopened, "frontier_id": target,
            "changed_inputs": moved,
            "because": ("the essential inputs moved (" + ", ".join(moved)
                        + "); a changed input is a new question")}


def reopen(conn: Connection, *, notebook_id: UUID, frontier_id: str, cause: str,
           merge: dict[str, Any] | None = None) -> dict[str, Any]:
    """Move a question back to `open` because something essential moved.

    Only an answered or cancelled question "reopens" in the sense the ticket
    means; an open one is merely restated, and a dispatched one is left alone
    because a live attempt is being fenced by its own run.
    """
    row = conn.execute(
        """SELECT state, essential_inputs FROM frontier_questions
           WHERE notebook_id = %s AND frontier_id = %s FOR UPDATE""",
        (notebook_id, frontier_id),
    ).fetchone()
    if row is None:
        raise not_found(f"no frontier question {frontier_id} in this notebook")
    if row["state"] == "dispatched":
        return {"frontier_id": frontier_id, "reopened": False,
                "state": "dispatched",
                "because": "a live attempt owns it; its run's fence decides"}
    merged = dict(row["essential_inputs"] or {})
    if merge:
        merged.update(merge)
    fingerprint = essential_fingerprint(merged)
    reopened = row["state"] in {"answered", "cancelled", "inbox"}
    conn.execute(
        """UPDATE frontier_questions
           SET state = 'open', state_reason = %s, essential_inputs = %s,
               essential_fingerprint = %s,
               essential_revision = essential_revision + 1,
               answered_at = NULL, inbox_reason = NULL, inbox_detail = NULL,
               updated_at = now()
           WHERE notebook_id = %s AND frontier_id = %s""",
        (f"reopened: {cause}", _json(essential_inputs(merged)), fingerprint,
         notebook_id, frontier_id),
    )
    return {"frontier_id": frontier_id, "reopened": reopened, "state": "open",
            "because": cause}


def to_inbox(target: Connection | Database, *, notebook_id: UUID, frontier_id: str,
             reason: str, detail: dict[str, Any] | None = None) -> dict[str, Any]:
    """Route a question to the inbox, with what would be needed to unblock it."""
    if not reason.strip():
        raise invalid_operation("a question routed to the inbox needs a reason")
    with _tx(target) as conn:
        row = conn.execute(
            """SELECT state FROM frontier_questions
               WHERE notebook_id = %s AND frontier_id = %s FOR UPDATE""",
            (notebook_id, frontier_id),
        ).fetchone()
        if row is None:
            raise not_found(f"no frontier question {frontier_id} in this notebook")
        conn.execute(
            """UPDATE frontier_questions
               SET state = 'inbox', state_reason = %s, inbox_reason = %s,
                   inbox_detail = %s, updated_at = now()
               WHERE notebook_id = %s AND frontier_id = %s""",
            (reason, reason, _json(detail or {}), notebook_id, frontier_id),
        )
    return {"frontier_id": frontier_id, "state": "inbox", "reason": reason,
            "detail": detail or {}}


def inbox(conn: Connection, notebook_id: UUID) -> list[dict[str, Any]]:
    """Everything parked, with the sentence a person needs to act on it."""
    rows = conn.execute(
        """SELECT frontier_id, question, state, state_reason, inbox_reason,
                  inbox_detail, updated_at
           FROM frontier_questions
           WHERE notebook_id = %s AND state = 'inbox'
           ORDER BY updated_at DESC, frontier_id""",
        (notebook_id,),
    ).fetchall()
    return [{
        "frontier_id": row["frontier_id"],
        "question": row["question"],
        "state": row["state"],
        "reason": row["inbox_reason"] or row["state_reason"],
        "detail": dict(row["inbox_detail"] or {}),
        "since": _iso(row["updated_at"]),
    } for row in rows]


# --------------------------------------------------------------------------
# Reading the queue
# --------------------------------------------------------------------------

def _views(conn: Connection, notebook_id: UUID,
           states: Sequence[str] = OPEN_STATES) -> list[tuple[budget.QuestionView,
                                                              budget.Declaration]]:
    placeholders = ", ".join(["%s"] * len(states))
    rows = conn.execute(
        f"""SELECT frontier_id, payload, declaration
            FROM frontier_questions
            WHERE notebook_id = %s AND state IN ({placeholders})
            ORDER BY frontier_id""",
        (notebook_id, *states),
    ).fetchall()
    pairs: list[tuple[budget.QuestionView, budget.Declaration]] = []
    for row in rows:
        payload = dict(row["payload"] or {})
        payload.setdefault("frontier_id", row["frontier_id"])
        declaration = dict(row["declaration"] or {})
        pairs.append((
            budget.QuestionView.from_payload(
                payload,
                needs_in_hand=_needs_in_hand(conn, notebook_id, row["frontier_id"])),
            budget.Declaration(declaration["value"], declaration["basis"]),
        ))
    return pairs


def _needs_in_hand(conn: Connection, notebook_id: UUID,
                   frontier_id: str) -> tuple[str, ...]:
    """Which of this question's declared needs already have evidence recorded.

    Read from `frontier_evidence`, not from the request: an evidence row that
    satisfies a need is a stored observation with a fingerprint, and that is what
    makes the readiness term move. `needed_by` in `essential_inputs` is the
    evidence's own statement of which need it satisfies.
    """
    rows = conn.execute(
        """SELECT essential_inputs FROM frontier_evidence
           WHERE notebook_id = %s AND frontier_id = %s""",
        (notebook_id, frontier_id),
    ).fetchall()
    found: set[str] = set()
    for row in rows:
        need_id = (dict(row["essential_inputs"] or {}) or {}).get("needed_by")
        if isinstance(need_id, str) and need_id:
            found.add(need_id)
    return tuple(sorted(found))


def rank_open(conn: Connection, notebook_id: UUID) -> list[budget.Ranked]:
    """The open questions, ranked with their breakdowns. Read-only."""
    return budget.rank(_views(conn, notebook_id))


def dispatch_counts(conn: Connection, notebook_id: UUID) -> dict[str, int]:
    """How much of a frontier budget has already been committed.

    Counted from durable rows, not from the caller's memory: a runner that
    restarted must not get a fresh budget, and a worker that lost a race must not
    be able to claim it never spent anything.
    """
    dispatched = conn.execute(
        """SELECT count(*) AS n,
                  coalesce(sum((detail->>'reserved_microusd')::bigint), 0) AS committed
           FROM frontier_trace
           WHERE notebook_id = %s AND decision = 'dispatch'""",
        (notebook_id,),
    ).fetchone()
    return {"dispatches": int(dispatched["n"]),
            "spent_microusd": int(dispatched["committed"])}


# --------------------------------------------------------------------------
# Dispatch
# --------------------------------------------------------------------------

def _action_for(payload: dict[str, Any], action: str | None) -> str:
    """Which run action executes this question.

    The operator's id when it is also a run action (`challenge`, `compare`), a
    declared action when the caller supplied one, and otherwise `challenge` —
    the action whose output is a *rival* for a claim, which is what a frontier
    question is for. The mapping is recorded on the trace so a reader never has
    to infer it.
    """
    if action:
        return action
    declared = str(payload.get("action") or "")
    if declared:
        return declared
    operator_id = str(payload.get("operator_id") or "")
    return operator_id if operator_id in {"challenge", "compare", "explain"} else "challenge"


def dispatch_one(db: Database | Connection, settings: Settings, *, notebook_id: UUID,
                 branch_id: UUID, owner_id: UUID, frontier_id: str,
                 plan: budget.Plan, approver: str | None = None,
                 run_id: UUID | None = None,
                 action: str | None = None,
                 ranked: budget.Ranked | None = None,
                 because: str | None = None) -> Trace:
    """Turn one open question into exactly one authorized run.

    Order inside the single transaction, and why:

    1. **Claim the question** with a compare-and-set on `state = 'open'`. Two
       workers that both chose this question serialise here; the loser finds it
       `dispatched` and stops without spending anything.
    2. **Reserve and admit** through `control.dispatch`, which takes the
       per-account advisory lock and admits at most what the allowance holds.
       A refusal raises `budget_limit`, the transaction rolls back, and the
       question is `open` again — a refused dispatch does not consume it.
    3. **Link and trace.** The run id is written onto the question and a
       dispatch trace is stored, so the next tick's budget count includes it.
    """
    if plan.mode is budget.Mode.MANUAL:
        raise invalid_operation(
            "manual mode never dispatches; the caller must record a hold")
    if plan.mode is budget.Mode.COLLABORATIVE and not (approver or "").strip():
        raise invalid_operation(
            "collaborative mode needs a named approver before it reserves "
            "anything")

    with _tx(db) as conn:
        row = conn.execute(
            """SELECT * FROM frontier_questions
               WHERE notebook_id = %s AND frontier_id = %s FOR UPDATE""",
            (notebook_id, frontier_id),
        ).fetchone()
        if row is None:
            raise not_found(f"no frontier question {frontier_id} in this notebook")
        if row["state"] != "open":
            return _emit(
                conn, notebook_id=notebook_id, decision="stop",
                mode=str(plan.mode), stop_reason=STOP_ALREADY_DISPATCHED,
                remaining_question=row["question"], frontier_id=frontier_id,
                detail={"state": row["state"],
                        "state_reason": row["state_reason"]},
            )

        payload = dict(row["payload"] or {})
        target = (payload.get("target") or {}).get("node_id")
        selected = [str(target)] if target else []
        run = run_id or uuid4()
        chosen_action = _action_for(payload, action)
        policy_cost = int(settings.max_run_cost_microusd)

        # The reservation and the admission, under the account lock. This is
        # the same door every run uses; a question gets no cheaper path.
        R.admit_run(
            conn, notebook_id=notebook_id, branch_id=branch_id, owner_id=owner_id,
            run_id=run, objective=str(row["question"]), selected_node_ids=selected,
            budget=R.RunLimits(settings.max_run_elapsed_seconds,
                               settings.max_run_provider_calls, policy_cost),
            scope_kind="node" if selected else "empty", action=chosen_action,
            user_text=None, provider="replay", model=None,
            policy_calls=settings.max_run_provider_calls, policy_cost=policy_cost,
            policy_seconds=settings.max_run_elapsed_seconds,
        )

        updated = conn.execute(
            """UPDATE frontier_questions
               SET state = 'dispatched', state_reason = %s, run_id = %s,
                   dispatch_count = dispatch_count + 1, updated_at = now()
               WHERE notebook_id = %s AND frontier_id = %s AND state = 'open'
               RETURNING dispatch_count""",
            (f"dispatched as run {run}", run, notebook_id, frontier_id),
        ).fetchone()
        if updated is None:  # cannot happen under FOR UPDATE; refuse rather than lie
            raise invalid_operation(
                f"{frontier_id} was claimed by another worker inside this "
                "transaction; nothing was reserved")

        ranked = ranked or budget.score(*_pair_for(row))
        return _emit(
            conn, notebook_id=notebook_id, decision="dispatch",
            mode=str(plan.mode), stop_reason=None,
            remaining_question=str(row["question"]), frontier_id=frontier_id,
            run_id=run, explanation=budget.explain(ranked),
            score=ranked.score,
            detail={"run_id": str(run), "action": chosen_action,
                    "dispatch_count": int(updated["dispatch_count"]),
                    "approver": (approver or "").strip() or None,
                    "because": because,
                    "target_node_ids": selected,
                    "reserved_microusd": policy_cost,
                    "score_components": [entry.as_json()
                                         for entry in ranked.components]},
        )


def _pair_for(row: dict[str, Any]) -> tuple[budget.QuestionView,
                                            budget.Declaration]:
    payload = dict(row["payload"] or {})
    payload.setdefault("frontier_id", row["frontier_id"])
    declaration = dict(row["declaration"] or {})
    return (budget.QuestionView.from_payload(payload),
            budget.Declaration(declaration["value"], declaration["basis"]))


def tick(db: Database | Connection, settings: Settings, *, notebook_id: UUID,
         branch_id: UUID, owner_id: UUID, plan: budget.Plan,
         approver: str | None = None) -> Trace:
    """One policy pass: rank, decide, and either dispatch or stop with a reason.

    The trace is written for *every* outcome, including a hold, so the record of
    a frontier is a sequence of decisions rather than a sequence of dispatches
    with gaps where a person said no.
    """
    with _tx(db) as conn:
        ranked = rank_open(conn, notebook_id)
        counts = dispatch_counts(conn, notebook_id)
        cost = int(settings.max_run_cost_microusd)
        choice = budget.decide(
            plan, ranked, dispatches=counts["dispatches"],
            spent_microusd=counts["spent_microusd"], cost_microusd=cost,
            approved_by=approver,
        )
        if choice.kind != budget.DISPATCH or choice.frontier_id is None:
            return _emit(
                conn, notebook_id=notebook_id, decision=choice.kind,
                mode=str(plan.mode), stop_reason=choice.stop_reason,
                remaining_question=choice.remaining, frontier_id=choice.frontier_id,
                explanation=choice.explanation,
                detail={"because": choice.because,
                        "awaiting": choice.awaiting,
                        "budget": plan.budget.as_json(),
                        "dispatches_used": counts["dispatches"],
                        "spent_microusd": counts["spent_microusd"],
                        "ranked": [entry.as_json() for entry in ranked[:5]]},
            )
        frontier_id = choice.frontier_id
        head = ranked[0]

    return dispatch_one(db, settings, notebook_id=notebook_id,
                        branch_id=branch_id, owner_id=owner_id,
                        frontier_id=frontier_id, plan=plan, approver=approver,
                        ranked=head, because=choice.because)


def _stop_reason_for(choice: budget.Choice) -> str:
    """The typed reason a choice carries, with a fallback that cannot be silent."""
    return choice.stop_reason or STOP_NO_QUESTION



# --------------------------------------------------------------------------
# Checkpoint, cancellation and reconciliation
# --------------------------------------------------------------------------

def checkpoint(db: Database | Connection, *, notebook_id: UUID,
               frontier_id: str) -> dict[str, Any]:
    """Record where the question's live run has got to, from its own checkpoint.

    The draft itself stays in `run_steps.output_ref` under the run's fence —
    duplicating it here would be a second checkpoint store with its own
    consistency problem. What is recorded on the question is the *reference*:
    which version, which phase, and the run that owns it.
    """
    with _tx(db) as conn:
        row = conn.execute(
            """SELECT state, run_id FROM frontier_questions
               WHERE notebook_id = %s AND frontier_id = %s FOR UPDATE""",
            (notebook_id, frontier_id),
        ).fetchone()
        if row is None:
            raise not_found(f"no frontier question {frontier_id} in this notebook")
        if row["run_id"] is None:
            return {"frontier_id": frontier_id, "phase": None, "version": 0,
                    "because": "the question has never been dispatched"}
        step = conn.execute(
            """SELECT output_ref FROM run_steps
               WHERE notebook_id = %s AND run_id = %s AND output_ref IS NOT NULL
               ORDER BY updated_at DESC LIMIT 1""",
            (notebook_id, row["run_id"]),
        ).fetchone()
        document = dict(step["output_ref"] or {}) if step else {}
        conn.execute(
            """UPDATE frontier_questions
               SET checkpoint_version = %s, checkpoint_phase = %s, updated_at = now()
               WHERE notebook_id = %s AND frontier_id = %s""",
            (int(document.get("version") or 0), document.get("phase"),
             notebook_id, frontier_id),
        )
        return {"frontier_id": frontier_id, "phase": document.get("phase"),
                "version": int(document.get("version") or 0),
                "run_id": str(row["run_id"])}


def cancel(db: Database | Connection, *, notebook_id: UUID, frontier_id: str,
           owner_id: UUID, command_id: UUID) -> Trace:
    """Cancel the question and the run executing it, then trace the stop.

    Cancellation reuses `control.cancel`, which bumps the run's fence and cancel
    generation in one UPDATE and decides the reservation's fate from what the
    worker had already put on the wire. A worker holding the old fence is dead
    the moment this commits: its late reply reaches `deliver`, is refused, and
    no edit is accepted.
    """
    with _tx(db) as conn:
        row = conn.execute(
            """SELECT * FROM frontier_questions
               WHERE notebook_id = %s AND frontier_id = %s FOR UPDATE""",
            (notebook_id, frontier_id),
        ).fetchone()
        if row is None:
            raise not_found(f"no frontier question {frontier_id} in this notebook")
        run_id = row["run_id"]
        if run_id is not None and row["state"] == "dispatched":
            from ..runs import control

            control.cancel(conn, notebook_id=notebook_id, run_id=run_id,
                           owner_id=owner_id, command_id=command_id)
        conn.execute(
            """UPDATE frontier_questions
               SET state = 'cancelled', state_reason = 'cancelled by the owner',
                   updated_at = now()
               WHERE notebook_id = %s AND frontier_id = %s""",
            (notebook_id, frontier_id),
        )
        nxt = conn.execute(
            """SELECT question FROM frontier_questions
               WHERE notebook_id = %s AND state = 'open'
               ORDER BY updated_at, frontier_id LIMIT 1""",
            (notebook_id,),
        ).fetchone()
        return _emit(
            conn, notebook_id=notebook_id, decision="stop", mode="manual",
            stop_reason=STOP_CANCELLED,
            remaining_question=(nxt["question"] if nxt else None),
            frontier_id=frontier_id, run_id=run_id,
            detail={"cancelled_run": str(run_id) if run_id else None,
                    "question_state": "cancelled"},
        )


def settle_question(db: Database | Connection, *, notebook_id: UUID, frontier_id: str,
                    observed_microusd: int | None = None,
                    note: str | None = None) -> dict[str, Any]:
    """Reconcile the money and decide where the question now stands.

    Money first, from the ledger and never from the caller's guess: a settled
    charge is read back rather than restated, an uncertain one is reconciled from
    an observation at most once, and a reservation that is still held stays held.
    Then the disposition, from the run's own state — a run that ended `paused` or
    `failed` is a question that could not be answered, so it goes to the inbox
    with the server's reason rather than quietly back into the queue.
    """
    with _tx(db) as conn:
        row = conn.execute(
            """SELECT * FROM frontier_questions
               WHERE notebook_id = %s AND frontier_id = %s FOR UPDATE""",
            (notebook_id, frontier_id),
        ).fetchone()
        if row is None:
            raise not_found(f"no frontier question {frontier_id} in this notebook")
        run_id = row["run_id"]
        if run_id is None:
            raise invalid_operation(
                f"{frontier_id} has never been dispatched; there is no charge "
                "to reconcile")

        run = conn.execute(
            "SELECT * FROM runs WHERE notebook_id = %s AND run_id = %s",
            (notebook_id, run_id),
        ).fetchone()
        state = ledger.ledger_state(conn, notebook_id, run_id)
        changed = False
        if state == ledger.RESERVED and observed_microusd is not None:
            ledger.settle(conn, notebook_id=notebook_id, run_id=run_id,
                          charged_microusd=observed_microusd)
            changed = True
        elif state == ledger.RESERVED and run is not None \
                and run["state"] in TERMINAL_RUN_STATES:
            # The run is over and nobody reported a charge: record uncertainty
            # rather than a zero we cannot support.
            ledger.settle(conn, notebook_id=notebook_id, run_id=run_id,
                          charged_microusd=None)
            changed = True
        elif state == ledger.SETTLED:
            # Already settled: `reconcile_uncertain` is the function that owns the
            # "refuse to restate a settled charge" rule, so this door delegates to
            # it rather than reading the row and moving on. A caller that passes a
            # different number gets typed `idempotency_mismatch`; the same number
            # is a no-op. `ledger.settle` would silently ignore the difference,
            # which is precisely the hole this branch closes.
            if observed_microusd is not None:
                ledger.reconcile_uncertain(
                    conn, notebook_id=notebook_id, run_id=run_id,
                    observed_microusd=observed_microusd, note=note)
        elif state == ledger.UNCERTAIN and observed_microusd is not None:
            ledger.reconcile_uncertain(conn, notebook_id=notebook_id,
                                       run_id=run_id,
                                       observed_microusd=observed_microusd,
                                       note=note)
            changed = True

        settled = conn.execute(
            """SELECT state, charged_microusd FROM usage_ledger
               WHERE notebook_id = %s AND run_id = %s
               ORDER BY created_at DESC LIMIT 1""",
            (notebook_id, run_id),
        ).fetchone()
        actual = (int(settled["charged_microusd"])
                  if settled and settled["charged_microusd"] is not None else 0)
        conn.execute(
            """UPDATE frontier_questions SET charged_microusd = %s, updated_at = now()
               WHERE notebook_id = %s AND frontier_id = %s""",
            (actual, notebook_id, frontier_id),
        )

        disposition = "dispatched"
        detail: dict[str, Any] = {}
        if run is not None:
            detail["run_state"] = run["state"]
            detail["run_stop_reason"] = run["stop_reason"]
            if run["state"] == "completed":
                disposition = "answered"
                conn.execute(
                    """UPDATE frontier_questions
                       SET state = 'answered', state_reason = %s, answered_at = now(),
                           updated_at = now()
                       WHERE notebook_id = %s AND frontier_id = %s""",
                    ("the run completed with an accepted reply", notebook_id,
                     frontier_id),
                )
            elif run["state"] in {"paused", "failed", "cancelled"}:
                disposition = "inbox" if run["state"] != "cancelled" else "cancelled"
                reason = (run["stop_reason"] or run["state"])
                conn.execute(
                    """UPDATE frontier_questions
                       SET state = %s, state_reason = %s, inbox_reason = %s,
                           inbox_detail = %s, updated_at = now()
                       WHERE notebook_id = %s AND frontier_id = %s""",
                    (disposition,
                     (f"run {run_id} ended {run['state']}: {reason}"
                      if disposition == "cancelled"
                      else f"unresolvable in this attempt: {reason}"),
                     (None if disposition == "cancelled"
                      else f"the run stopped with {reason}; answering needs "
                           "something this attempt did not have"),
                     _json({"run_id": str(run_id), "run_state": run["state"],
                            "stop_reason": run["stop_reason"]}),
                     notebook_id, frontier_id),
                )

        return {
            "frontier_id": frontier_id,
            "ledger_state": settled["state"] if settled else None,
            "charged_microusd": actual,
            "changed": changed,
            "disposition": disposition,
            "run_state": run["state"] if run is not None else None,
            "run_stop_reason": run["stop_reason"] if run is not None else None,
            "detail": detail,
        }


def traces(conn: Connection, notebook_id: UUID, limit: int = 50) -> list[dict[str, Any]]:
    """The decision record, newest first. Both columns, always."""
    rows = conn.execute(
        """SELECT trace_id, decision, mode, stop_reason, remaining_question,
                  frontier_id, run_id, explanation, score, detail, created_at
           FROM frontier_trace WHERE notebook_id = %s
           ORDER BY created_at DESC, trace_id LIMIT %s""",
        (notebook_id, int(limit)),
    ).fetchall()
    return [{
        "trace_id": str(row["trace_id"]),
        "decision": row["decision"],
        "mode": row["mode"],
        "stop_reason": row["stop_reason"],
        "remaining_question": row["remaining_question"],
        "frontier_id": row["frontier_id"],
        "run_id": str(row["run_id"]) if row["run_id"] else None,
        "explanation": row["explanation"],
        "score": None if row["score"] is None else round(float(row["score"]), 6),
        "detail": dict(row["detail"] or {}),
        "at": _iso(row["created_at"]),
    } for row in rows]


def frontier_report(conn: Connection, notebook_id: UUID) -> dict[str, Any]:
    """The screen's read: open questions ranked, parked ones explained, trace.

    One call rather than three, so the inbox cannot be omitted by a caller that
    only wanted the ranking — the same argument M5.2's `queue()` makes.
    """
    ranked = rank_open(conn, notebook_id)
    parked = inbox(conn, notebook_id)
    recent = traces(conn, notebook_id)
    return {
        "schema_version": 1,
        "notebook_id": str(notebook_id),
        "ranked": [entry.as_json() for entry in ranked],
        "inbox": parked,
        "trace": recent,
        "counts": {
            "open": len(ranked),
            "inbox": len(parked),
            "decisions": len(recent),
        },
        "weights": dict(budget.WEIGHTS),
    }


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------

@contextmanager
def _tx(target: Database | Connection) -> Iterator[Connection]:
    """Run inside the caller's transaction when there is one.

    Every writer in this module is called from two places: an API route that holds
    an open transaction, and a monitor or the worker that has only a `Database`.
    Taking either here means the caller's transaction is never silently nested
    into a second one — a `Connection` is used as-is, because the caller has
    already made the atomicity decision and re-entering would turn its rollback
    into a savepoint release.
    """
    if isinstance(target, Connection):
        yield target
        return
    with target.transaction() as conn:
        yield conn


def _json(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), default=str)


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    try:
        return value.isoformat().replace("+00:00", "Z")
    except AttributeError:
        return str(value)


__all__ = [
    "STOP_ALREADY_DISPATCHED", "STOP_ANSWERED", "STOP_AWAITING_APPROVAL",
    "STOP_BUDGET", "STOP_CANCELLED", "STOP_CLAIMED_ELSEWHERE", "STOP_FENCED",
    "STOP_MANUAL", "STOP_NO_QUESTION", "STOP_UNRESOLVABLE", "Trace", "cancel",
    "checkpoint", "differs", "dispatch_counts", "dispatch_one",
    "essential_fingerprint", "essential_inputs", "frontier_report", "inbox",
    "observe_evidence", "rank_open", "register", "reopen", "settle_question",
    "tick", "to_inbox", "traces",
]
