"""M5.5 — resolve objections, or stop with a reason; and retain the dissent.

The clause that makes this a state machine
------------------------------------------

    Continue only when a new check can alter the outcome within budget.

Read as a chat loop, that sentence is unimplementable: somebody always has another
objection. Read as a termination condition it is precise, and it is the whole
ticket — so it is computed in one place (`continuation`) and every stopping case
is a typed reason rather than a dropped turn. Six conjuncts, in a fixed order,
each naming itself in a sentence a reader can argue with:

1. **a resolvable target** — a rebuttal aims at evidence, an assumption, the
   decision metric or an earlier objection. A rebuttal that aims at nothing is a
   restatement and stops the debate (`no_resolvable_target`);
2. **new content** — the registered M5.2 similarity measure, reused rather than a
   second one, decides whether this is the same objection again
   (`restated_objection`). Two personas repeating one objection is one objection;
3. **a check exists at all** — no check means nothing could alter the outcome
   (`cannot_alter_outcome`);
4. **the check has not already run** (`check_already_run`);
5. **the check could move the outcome** — `check.alters` minus the outcome already
   reached must be non-empty (`cannot_alter_outcome`). This is the clause that
   lets a sound premise survive an unsupported critic: the critic's check alters
   nothing, so it does not continue;
6. **budget remains**, in two independent dimensions — checks and money — for
   `budget.FrontierBudget`'s reason: a count lets one expensive check eat the
   allowance and a cost lets a hundred free ones run (`budget_exhausted`).

The four rebuttal targets, and what each resolves to
----------------------------------------------------

They are not four spellings of "disagree". Each has its own resolution semantics
and its own way of *failing* to resolve, which is why the target is a typed object
and not a string:

* **evidence** → `verified` / `refuted` / `unverifiable`. Resolution reads the
  stored citation (`claim_evidence_view`): a resolved `contradicts` passage
  *refutes* the premise, a resolved `supports` passage *verifies* it, and an
  unavailable one is `unverifiable` **with `sources.passage_refusal`'s typed
  reason** (`rights_revoked`, `source_deleted`, `source_unavailable`,
  `passage_deleted`, `unknown_passage`, `anchor_drift`). A claim of "unavailable"
  that cannot say which of those it is, is not a finding.
* **assumption** → `confirmed` / `failed` / `untestable`. This is the one target
  that needs an observation from outside the record: the rebuttal declares the
  finding its test produced, and a test whose finding has not arrived is a
  **bounded test**, not a continuation — see below.
* **the decision metric** → `redefined`. Deliberately *not* a rebuttal win: a
  metric redefinition is a **decision** made by a named person, so
  `MetricRedefinition.rebuttal_win` is a constant `False` and the debate stops
  (`outcome_redefined`) because the space the outcomes were defined in has moved.
  Resuming requires a new debate under the new metric, which the record says.
* **an earlier objection** → `answered` / `restated` / `unanswered`. `answered`
  needs a check that produced something new; `restated` is caught by the measure
  at conjunct 2 and never reaches resolution.

Missing evidence produces a bounded test
----------------------------------------

A `Check` **cannot be constructed without a `Bound`** — `max_attempts`, a cost
ceiling, a time ceiling and a `stop_condition` sentence. That is the structural
half of "missing evidence produces a bounded test rather than an open-ended
search": an unbounded check is refused by name (`unbounded_check`), so no caller
can express one. The behavioural half is that a check whose finding has not
arrived ends the run in state `awaiting_observation` with that bound published as
`next_observation` — the debate does not keep looking, it says exactly what single
test would settle it and stops.

Declining preserves
-------------------

`accept` and `decline` are decisions about the same written proposal, and both go
through `storage/writer.py`'s `commit_command` — `ProposeRevision` to write it,
`AcceptProposal` / `RejectProposal` to close it. Nothing here issues an UPDATE.
Declining therefore leaves the claim's head revision untouched, appends a
`rejected` proposal revision to the object's own history, and leaves every
unresolved objection in `DissentSet` — the same discipline as M5.4's
conflicting-testimony clause, applied to a decision instead of a display.

`DissentSet` has no field naming a preferred side and no way to be smaller than
the objection set: `entries` is built from every objection by construction and
`dropped` is a declared zero. An objection that was not resolved is *retained*,
which is a different fact from "the objection was answered".

An objection is not evidence
----------------------------

`status_with_challenges` and `evidence_ceiling` are imported from
`challenge.py`, not re-derived, so a debate cannot raise a claim's standing:
`DebateRecord.epistemic()` is computed from the claim's verified refs alone, and
a proposed revision whose epistemic status stands above that ceiling is refused.
The order itself is `domain/commands.EPISTEMIC`, imported and re-exported rather
than restated.
"""

from __future__ import annotations

import hashlib
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence
from uuid import UUID

from ..domain.commands import EPISTEMIC
from ..domain.errors import invalid_operation
from ..reasoning import frontier as F
from .challenge import (
    EPISTEMIC_ORDER as _CHALLENGE_ORDER,
    EvidenceRef,
    Objection,
    evidence_ceiling,
    is_evidence,
    status_with_challenges,
)

SCHEMA_VERSION = 1

#: The four things a rebuttal may aim at. Closed: a fifth target would be a new
#: kind of disagreement and deserves its own clause, not a free string.
TARGET_KINDS: tuple[str, ...] = ("evidence", "assumption", "metric", "objection")

#: What a debate can conclude about the claim. `retain` is the default and the
#: safe answer: a claim is not revised because somebody objected, only because a
#: check moved the outcome and a replacement was supplied.
OUTCOMES: tuple[str, ...] = ("retain", "revise")

#: Where a run ends. There is no `running`: `run()` returns only when it stops,
#: and the two ways it can stop are "the decision is in" and "one bounded test is
#: outstanding". A third value would be a run nobody finished.
STATES: tuple[str, ...] = ("awaiting_check", "concluded")

#: Which check a target kind resolves through. Stated once so a rebuttal whose
#: target and check disagree is refused rather than quietly resolved as something
#: else.
CHECK_FOR_TARGET: dict[str, str] = {
    "evidence": "verify_evidence",
    "assumption": "test_assumption",
    "metric": "redefine_metric",
    "objection": "answer_objection",
}

CHECK_KINDS: tuple[str, ...] = tuple(CHECK_FOR_TARGET.values())

#: Every disposition a check can reach, per target kind. `restated` is listed for
#: completeness even though conjunct 2 stops the debate before resolution: the
#: vocabulary must be able to describe the case it refuses to reach.
DISPOSITIONS: dict[str, tuple[str, ...]] = {
    "verify_evidence": ("verified", "refuted", "unverifiable"),
    "test_assumption": ("confirmed", "failed", "untestable"),
    "redefine_metric": ("redefined",),
    "answer_objection": ("answered", "restated", "unanswered"),
}

#: The dispositions that leave the claim where it was and the objection standing.
#: Read by `DissentSet.unresolved()`; kept as data so a new disposition has to
#: declare which side it falls on.
UNRESOLVED_DISPOSITIONS: frozenset[str] = frozenset({
    "unverifiable", "untestable", "unanswered", "restated",
})

#: The typed reasons a debate stops. The contract restates this list as an enum
#: and `packages/contracts/generate.py --check` compares the two, so adding a
#: reason takes a coordinated edit rather than a silent new string.
STOP_REASONS: tuple[str, ...] = (
    "nothing_to_resolve",
    "no_resolvable_target",
    "restated_objection",
    "check_already_run",
    "cannot_alter_outcome",
    "budget_exhausted",
    "no_revision_supplied",
    "awaiting_observation",
    "outcome_redefined",
    "resolved",
)

#: The repository's epistemic order, imported from the one place it is defined.
#: `test_m5_5.py` asserts this object *is* that tuple — a local redefinition is
#: how two vocabularies start.
EPISTEMIC_ORDER: tuple[str, ...] = EPISTEMIC

#: How a proposal is closed. `open` is the state between the write and the
#: decision; the other two are terminal and are what the claim's history reads.
PROPOSAL_STATES: tuple[str, ...] = ("open", "accepted", "rejected")

assert _CHALLENGE_ORDER is EPISTEMIC  # one order, imported, never restated


def normalise(text: str) -> str:
    folded = unicodedata.normalize("NFKC", text)
    return " ".join(folded.split()).lower()


def digest_of(value: Any) -> str:
    return hashlib.sha256(repr(value).encode("utf-8")).hexdigest()


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise invalid_operation(message)


def rank(status: str) -> int:
    """Strength of an epistemic status, from the repository's own order."""
    if status not in EPISTEMIC_ORDER:
        raise invalid_operation(f"unknown epistemic status {status!r}")
    return len(EPISTEMIC_ORDER) - 1 - EPISTEMIC_ORDER.index(status)


# --------------------------------------------------------------------------
# The bound: why an open-ended search cannot be expressed
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Bound:
    """What makes a check a bounded test rather than an open-ended search.

    All four fields are required and each is checked, because a bound with a
    missing dimension is not a bound: `max_attempts` alone allows one attempt that
    runs forever, and a cost ceiling alone allows ten thousand free attempts.

    `stop_condition` is the sentence that says when the test is *over* regardless
    of what it found. Without it a re-check of an unreachable source is an
    infinite loop with a budget attached.
    """

    max_attempts: int
    max_hours: float
    max_cost_microusd: int
    stop_condition: str

    def __post_init__(self) -> None:
        _require(isinstance(self.max_attempts, int) and self.max_attempts >= 1,
                 f"a bounded check needs max_attempts >= 1; got "
                 f"{self.max_attempts!r}. An attempt count below one is a check "
                 "nobody may run.")
        _require(float(self.max_hours) > 0,
                 f"a bounded check needs max_hours > 0; got {self.max_hours!r}. An "
                 "unbounded duration is the open-ended search this field exists to "
                 "prevent.")
        _require(int(self.max_cost_microusd) >= 0,
                 f"a bounded check needs max_cost_microusd >= 0; got "
                 f"{self.max_cost_microusd!r}")
        _require(len(normalise(self.stop_condition)) >= 12,
                 f"a bounded check needs a stop_condition; "
                 f"{self.stop_condition!r} is a placeholder. 'Try the portal again' "
                 "is a search, not a test.")

    def as_json(self) -> dict[str, Any]:
        return {
            "max_attempts": int(self.max_attempts),
            "max_hours": float(self.max_hours),
            "max_cost_microusd": int(self.max_cost_microusd),
            "stop_condition": self.stop_condition,
        }


# --------------------------------------------------------------------------
# Targets: what a rebuttal aims at
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Target:
    """One thing a rebuttal aims at, typed.

    `kind` is what makes the resolution semantics decidable, and `ref` is what
    makes it checkable: evidence is a passage address, an assumption is an
    assumption id, the metric is a metric id, an earlier objection is an
    objection id. A target with no address cannot be resolved against anything,
    which is why it is refused here rather than treated as a soft restatement.
    """

    kind: str
    ref: str
    statement: str

    def __post_init__(self) -> None:
        _require(self.kind in TARGET_KINDS,
                 f"a rebuttal target must be one of {TARGET_KINDS}; got "
                 f"{self.kind!r}. A rebuttal aimed at something outside that "
                 "vocabulary has no resolution rule, so it could only be argued "
                 "about forever.")
        _require(bool(self.ref.strip()),
                 f"a {self.kind} target needs an address; a rebuttal aimed at "
                 "nothing in particular is a restatement wearing a target")
        _require(len(normalise(self.statement)) >= 8,
                 f"target {self.ref!r} states nothing about what is wrong with it")

    @property
    def check_kind(self) -> str:
        return CHECK_FOR_TARGET[self.kind]

    def as_json(self) -> dict[str, Any]:
        return {"kind": self.kind, "ref": self.ref, "statement": self.statement}


@dataclass(frozen=True)
class Check:
    """One thing that could be run, and the outcomes it could move.

    `alters` is the whole of `continuation`'s conjunct 5: it is the set of
    outcomes running this check could produce. A check that lists the outcome the
    debate has *already* reached alters nothing and does not continue — which is
    exactly how "a sound premise survives an unsupported critic" falls out of the
    same rule as everything else instead of needing a special case.
    """

    check_id: str
    kind: str
    statement: str
    alters: tuple[str, ...]
    bound: Bound
    cost_microusd: int = 0

    def __post_init__(self) -> None:
        _require(self.kind in CHECK_KINDS,
                 f"check kind must be one of {CHECK_KINDS}; got {self.kind!r}")
        _require(len(normalise(self.statement)) >= 12,
                 f"check {self.check_id!r} states nothing it would establish; a "
                 "check nobody can describe is a hope")
        _require(bool(self.alters),
                 f"check {self.check_id!r} declares no outcome it could alter, so "
                 "it cannot justify continuing the debate")
        unknown = sorted(set(self.alters) - set(OUTCOMES))
        _require(not unknown,
                 f"check {self.check_id!r} alters {unknown}, which are not debate "
                 f"outcomes ({OUTCOMES})")
        _require(isinstance(self.bound, Bound),
                 f"check {self.check_id!r} has no bound. Every check is a bounded "
                 "test: an unbounded one is an open-ended search, and a debate "
                 "that continues into one has no termination condition.")
        _require(int(self.cost_microusd) >= 0,
                 "a check cannot declare a negative cost")

    def as_json(self) -> dict[str, Any]:
        return {
            "check_id": self.check_id,
            "kind": self.kind,
            "statement": self.statement,
            "alters": list(self.alters),
            "bound": self.bound.as_json(),
            "cost_microusd": int(self.cost_microusd),
        }


# --------------------------------------------------------------------------
# What a rebuttal brings: a replacement, or a metric decision
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ProposedRevision:
    """The replacement text, with the two sentences that make it falsifiable.

    Nothing here is derived from an objection. A debate can establish that a
    premise is wrong; it cannot write the correction, so the correction is
    supplied and then checked for three things: that it says under what condition
    it is right (`condition`), what observation would confirm it
    (`next_observation`), and which references it rests on (`basis_refs`).

    `basis` is the one place a stance is re-read, and it is *declared* rather than
    inferred. A passage that contradicted the old premise is very often evidence
    for the correction — but flipping its stance because the claim moved is how the
    same paragraph ends up supporting whatever was last written. So the revision
    names the references it stands on, as `BasisRef` objects that carry both
    relations, and the status it claims is capped by what those references can
    support (see `_conditional`). No basis means a correction nobody supports,
    which is `unknown` and says so.
    """

    title: str
    body: str
    condition: str
    next_observation: str
    basis: tuple[BasisRef, ...] = ()
    status: str = "hypothesis"

    def __post_init__(self) -> None:
        _require(bool(self.title.strip()) and bool(self.body.strip()),
                 "a proposed revision needs a title and a body")
        for name in ("condition", "next_observation"):
            value = str(getattr(self, name))
            _require(len(normalise(value)) >= 12,
                     f"a proposed revision needs a {name}; {value!r} is a "
                     "placeholder. A revision with no condition is a replacement "
                     "assertion, and one with no next observation cannot be "
                     "confirmed or withdrawn.")
        _require(self.status in EPISTEMIC_ORDER,
                 f"proposed status must be one of {EPISTEMIC_ORDER}; got "
                 f"{self.status!r}")
        for ref in self.basis:
            _require(isinstance(ref, BasisRef),
                     "a revision's basis is a tuple of BasisRef: a bare string "
                     "would lose the stance the store holds toward the old claim")

    def as_json(self) -> dict[str, Any]:
        return {
            "patch": {"title": self.title, "body": self.body,
                      "epistemic_status": self.status},
            "condition": self.condition,
            "next_observation": self.next_observation,
            "basis": [ref.as_json() for ref in self.basis],
        }


@dataclass(frozen=True)
class BasisRef:
    """One reference a revision stands on, with both of its relations kept.

    `stance_toward_previous` is the store's stance on the **old** premise and is
    never rewritten: a passage that contradicted the claim stays a contradicting
    passage of that claim. `declared_support` is the author's declaration that the
    same reference backs the **correction**, recorded as a declaration because
    that is what it is — a new claim needs a new link, and until one exists the
    most the record can honestly say is "offered as support for the revision".

    Keeping both is why a reader can see the flip. Collapsing them would produce
    the paragraph that supports whatever was last written.
    """

    ref: str
    stance_toward_previous: str
    observation_kind: str
    status: str
    declared_support: bool = True

    def __post_init__(self) -> None:
        _require(bool(self.ref.strip()), "a basis reference needs an address")
        _require(self.status in ("resolved", "unavailable"),
                 f"a basis reference is resolved or unavailable; got {self.status!r}")
        _require(self.observation_kind in ("reported", "verified_local"),
                 f"observation kind must be reported or verified_local; got "
                 f"{self.observation_kind!r}")

    def as_evidence(self) -> EvidenceRef:
        """The reference as support for the *revision*, capped by its kind.

        `declared_support` is what makes this a `supports` ref, and the
        observation kind is what decides how far that support reaches: a
        `reported` source reaches `sourced_report`, a `verified_local` check
        reaches `verified_observation`. An unavailable reference is passed through
        as `context` so it cannot lift anything.
        """
        return EvidenceRef(
            ref=self.ref,
            stance=("supports" if self.status == "resolved" else "context"),
            origin=("local_check" if self.observation_kind == "verified_local"
                    else "source"),
            statement=f"offered as support for the revision ({self.ref})",
            observation_kind=self.observation_kind,
        )

    def as_json(self) -> dict[str, Any]:
        return {
            "ref": self.ref,
            "stance_toward_previous": self.stance_toward_previous,
            "observation_kind": self.observation_kind,
            "status": self.status,
            "declared_support": self.declared_support,
        }


@dataclass(frozen=True)
class MetricRedefinition:
    """A new decision metric, decided by a person.

    `rebuttal_win` is a property returning `False`, not a field: redefining the
    metric does not mean the objection was right, it means the question changed.
    Keeping it unsettable is what stops a display from scoring it as a victory.
    """

    metric_id: str
    previous: str
    definition: str
    decided_by: str
    reason: str

    def __post_init__(self) -> None:
        for name in ("metric_id", "decided_by"):
            _require(bool(str(getattr(self, name)).strip()),
                     f"a metric redefinition needs a {name}")
        for name in ("definition", "reason"):
            value = str(getattr(self, name))
            _require(len(normalise(value)) >= 12,
                     f"a metric redefinition needs a {name}; {value!r} is a "
                     "placeholder, and a criterion nobody explained cannot be "
                     "argued with")

    @property
    def rebuttal_win(self) -> bool:
        return False

    def as_json(self) -> dict[str, Any]:
        return {
            "metric_id": self.metric_id,
            "previous": self.previous,
            "definition": self.definition,
            "decided_by": self.decided_by,
            "reason": self.reason,
            "rebuttal_win": self.rebuttal_win,
        }


@dataclass(frozen=True)
class Rebuttal:
    """One reply to a named objection, with the target it aims at and the check it offers.

    `objection_id` is required, and that is the whole of "repeating the objection
    stops": a rebuttal is a reply *to* an objection, so the objection's statement
    is what the registered measure can compare against the objections already
    taken up. A free-floating rebuttal has no antecedent, and a debate made of
    those is a chat loop with a budget.

    `finding` is the observation a test produced, when one has arrived. Its
    absence is meaningful: the check is available and unanswered, which makes the
    run `awaiting_observation` rather than a continuation. The machine never
    invents a finding — a simulated voice producing the observation that settles
    its own objection is the failure mode `challenge.py` exists to prevent.
    """

    rebuttal_id: str
    persona_id: str
    objection_id: str
    statement: str
    target: Target | None = None
    check: Check | None = None
    finding: str | None = None
    revision: ProposedRevision | None = None
    redefinition: MetricRedefinition | None = None

    def __post_init__(self) -> None:
        _require(bool(self.objection_id.strip()),
                 f"rebuttal {self.rebuttal_id!r} answers no objection. A reply "
                 "with no antecedent cannot be checked for being a repetition, "
                 "which is how an unbounded debate starts.")
        _require(len(normalise(self.statement)) >= 12,
                 f"rebuttal {self.rebuttal_id!r} is {self.statement!r}; a "
                 "rebuttal shorter than a sentence is a reaction")
        if self.target is not None and self.check is not None:
            _require(self.check.kind == self.target.check_kind,
                     f"rebuttal {self.rebuttal_id!r} aims at {self.target.kind} and "
                     f"offers a {self.check.kind} check. A {self.target.kind} "
                     f"target resolves through {self.target.check_kind}; a "
                     "mismatch would resolve as something nobody asked about.")

    @property
    def resolvable(self) -> bool:
        return self.target is not None

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "rebuttal_id": self.rebuttal_id,
            "persona_id": self.persona_id,
            "objection_id": self.objection_id,
            "statement": self.statement,
        }
        if self.target is not None:
            payload["target"] = self.target.as_json()
        if self.check is not None:
            payload["check"] = self.check.as_json()
        if self.finding is not None:
            payload["finding"] = self.finding
        return payload


# --------------------------------------------------------------------------
# Evidence as the record holds it
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class VerifiedRef:
    """One citation, with the status the store gave it.

    `status` is `resolved` or `unavailable` and `reason` carries
    `sources.passage_refusal`'s code when it is unavailable. This is the object
    that makes "verify evidence" a read rather than an opinion.
    """

    ref: str
    stance: str
    status: str
    observation_kind: str
    quote: str | None = None
    reason: str | None = None

    def __post_init__(self) -> None:
        _require(bool(self.ref.strip()),
                 "a verified reference needs an address")
        _require(self.stance in ("supports", "contradicts", "context"),
                 f"stance must be supports, contradicts or context; got "
                 f"{self.stance!r}")
        _require(self.status in ("resolved", "unavailable"),
                 f"a citation is resolved or unavailable; got {self.status!r}")
        if self.status == "unavailable":
            _require(bool((self.reason or "").strip()),
                     f"{self.ref} is unavailable with no reason. An anonymous "
                     "'unavailable' destroys the one thing a reader needs: which "
                     "of rights, deletion, reachability or offsets went wrong.")

    def as_ref(self) -> EvidenceRef:
        """This citation as M5.4's `EvidenceRef`, for the shared arithmetic.

        The origin is read from the observation kind rather than assumed: a
        `verified_local` citation is this system's own check and a `reported` one
        is a source's account, and `challenge.evidence_ceiling` gives the two
        different ceilings. An *unavailable* citation is passed through as
        `context`, which supports nothing — the words cannot be read, so they
        cannot lift a claim.
        """
        return EvidenceRef(
            ref=self.ref,
            stance=("context" if self.status == "unavailable" else self.stance),
            origin=("local_check" if self.observation_kind == "verified_local"
                    else "source"),
            statement=(self.quote or self.reason or "a citation that cannot be read"),
            observation_kind=self.observation_kind,
        )

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "ref": self.ref, "stance": self.stance, "status": self.status,
            "observation_kind": self.observation_kind,
        }
        if self.quote:
            payload["quote"] = self.quote
        if self.reason:
            payload["reason"] = self.reason
        return payload


def facts_from_view(view: dict[str, Any]) -> tuple[VerifiedRef, ...]:
    """Read a `claim_evidence_view` payload into verified references.

    The bridge between the database and this module, mirroring M5.4's
    `testimony_from_evidence_view`. An unresolved citation becomes a
    `VerifiedRef` too, with its typed reason: an account that cannot currently be
    shown is still the account the claim rests on, and dropping it here would let
    an objection die because the store lost a file.
    """
    facts: list[VerifiedRef] = []
    for citation in view.get("citations") or []:
        ref = str(citation.get("passage_id") or "")
        if not ref:
            ref = f"{citation.get('reason') or 'unavailable'}:{len(facts)}"
        observation = citation.get("observation") or {}
        facts.append(VerifiedRef(
            ref=ref,
            stance=str(citation.get("stance") or "context"),
            status=("resolved" if citation.get("status") == "resolved"
                    else "unavailable"),
            observation_kind=str(observation.get("kind") or "reported"),
            quote=citation.get("quote"),
            reason=citation.get("reason"),
        ))
    return tuple(facts)


# --------------------------------------------------------------------------
# Objections, with the target this module needs
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class DebateObjection:
    """An M5.4 `Objection` plus the typed target the debate resolves against.

    It *wraps* the objection rather than restating it, so `basis` and `backed` are
    the same measurements M5.4 published — the evidence gate cannot fork, because
    there is only one implementation of it.
    """

    objection: Objection
    target: Target

    @property
    def objection_id(self) -> str:
        return self.objection.objection_id

    @property
    def persona_id(self) -> str:
        return self.objection.persona_id

    @property
    def statement(self) -> str:
        return self.objection.statement

    @property
    def refs(self) -> tuple[EvidenceRef, ...]:
        return self.objection.refs

    @property
    def admitted_refs(self) -> tuple[EvidenceRef, ...]:
        return self.objection.admitted_refs

    @property
    def basis(self) -> str:
        return self.objection.basis

    @property
    def backed(self) -> bool:
        return self.objection.backed

    def as_json(self) -> dict[str, Any]:
        return {
            "objection_id": self.objection_id,
            "persona_id": self.persona_id,
            "statement": self.statement,
            "target": self.target.as_json(),
            "basis": self.basis,
            "backed": self.backed,
            "admitted_refs": [ref.ref for ref in self.admitted_refs],
        }


# --------------------------------------------------------------------------
# The budget, in two dimensions
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class DebateBudget:
    """What may be spent on checks, following `budget.FrontierBudget`'s shape.

    Two independent dimensions for the same reason M5.3 gives: a count alone lets
    one expensive check eat the allowance, and a cost alone lets a hundred free
    ones run. Both are checked before every check.
    """

    max_checks: int = 4
    max_cost_microusd: int = 50_000

    def __post_init__(self) -> None:
        _require(isinstance(self.max_checks, int) and self.max_checks >= 0,
                 "a debate budget cannot allow a negative number of checks")
        _require(int(self.max_cost_microusd) >= 0,
                 "a debate budget cannot allow a negative cost")

    def permits(self, *, checks_run: int, spent_microusd: int,
                check: Check) -> tuple[bool, str]:
        if checks_run >= self.max_checks:
            return False, (
                f"budget exhausted: {checks_run} of {self.max_checks} checks "
                "already run")
        if spent_microusd + int(check.cost_microusd) > int(self.max_cost_microusd):
            return False, (
                f"budget exhausted: {spent_microusd} microusd spent and "
                f"{check.cost_microusd} more would exceed the declared "
                f"{self.max_cost_microusd}")
        return True, (
            f"{checks_run} of {self.max_checks} checks used and "
            f"{spent_microusd + int(check.cost_microusd)} of "
            f"{self.max_cost_microusd} microusd would be committed")

    def as_json(self) -> dict[str, int]:
        return {"max_checks": int(self.max_checks),
                "max_cost_microusd": int(self.max_cost_microusd)}


# --------------------------------------------------------------------------
# The termination condition
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Progress:
    """What the debate has established so far, as `continuation` reads it."""

    outcome: str
    checks_run: int
    spent_microusd: int
    #: Check ids already run, and the statements already made (objections and
    #: rebuttals). Both are what conjuncts 2 and 4 compare against.
    ran: tuple[str, ...] = ()
    statements: tuple[str, ...] = ()

    def as_json(self) -> dict[str, Any]:
        return {"outcome": self.outcome, "checks_run": self.checks_run,
                "spent_microusd": self.spent_microusd,
                "ran": list(self.ran), "statements": list(self.statements)}


@dataclass(frozen=True)
class Continuation:
    """Whether the debate continues, and if not, which conjunct refused it."""

    go: bool
    because: str
    stop_reason: str | None = None
    check_id: str | None = None

    def as_json(self) -> dict[str, Any]:
        return {"go": self.go, "because": self.because,
                "stop_reason": self.stop_reason, "check_id": self.check_id}


def _restatement(statement: str, earlier: Iterable[str]) -> tuple[bool, str]:
    """Whether this statement repeats one already made, by the registered measure.

    The M5.2 measure is reused rather than a second, weaker one: an objection is
    short prose about the same material a frontier question is, the concept
    lexicon already covers this case's vocabulary, and one registered measure
    means one thing to explain to a reader. `because` carries the measurement so
    the finding can be argued with.
    """
    for previous in earlier:
        measured = F.similarity(statement, previous)
        if measured.duplicate:
            return True, (f"restates {previous[:60]!r}: {measured.because}")
    return False, ""


def continuation(rebuttal: Rebuttal, objection: DebateObjection,
                 progress: Progress, budget: DebateBudget) -> Continuation:
    """The ticket's clause, computed. Order is fixed and stated once.

    A *turn* is an objection plus the rebuttal answering it, so the objection is a
    parameter rather than something read off the rebuttal: novelty is a property
    of the objection being raised ("the same objection again"), not of the reply
    ("a reply that mentions the objection").

    A resolvable target is checked first because "aimed at nothing" is a stronger
    statement than "repeats something"; novelty before the check's reach, because
    a repetition is not evidence about what the check could do; the budget last,
    because a repetition with an empty budget is a repetition, not an exhaustion.
    """
    if not rebuttal.resolvable:
        return Continuation(
            go=False,
            because=("the rebuttal targets nothing: no evidence, assumption, "
                     "metric or earlier objection. A rebuttal with no resolvable "
                     "target is a restatement, and a restatement offers no check "
                     "that could alter the outcome."),
            stop_reason="no_resolvable_target")

    restated, measured = _restatement(objection.statement, progress.statements)
    if restated:
        return Continuation(
            go=False,
            because=(f"the objection is repeated, so there is no new check in it: "
                     f"{measured}"),
            stop_reason="restated_objection")

    check = rebuttal.check
    if check is None:
        return Continuation(
            go=False,
            because=("the rebuttal offers no check, so nothing it proposes could "
                     "change the outcome. An objection nobody can test is "
                     "recorded and retained, not debated."),
            stop_reason="cannot_alter_outcome")

    if check.check_id in progress.ran:
        return Continuation(
            go=False,
            because=(f"check {check.check_id} has already run; running it again "
                     "would return the same finding and cost the same budget"),
            stop_reason="check_already_run")

    alterable = set(check.alters) - {progress.outcome}
    if not alterable:
        return Continuation(
            go=False,
            because=(f"check {check.check_id} could only produce "
                     f"{sorted(check.alters)}, and the debate has already reached "
                     f"{progress.outcome!r}. The outcome under consideration is "
                     "not one this check can move, so it does not continue."),
            stop_reason="cannot_alter_outcome")

    permitted, why = budget.permits(checks_run=progress.checks_run,
                                    spent_microusd=progress.spent_microusd,
                                    check=check)
    if not permitted:
        return Continuation(go=False, because=why, stop_reason="budget_exhausted")

    return Continuation(go=True, because=why, check_id=check.check_id)


# --------------------------------------------------------------------------
# Resolution: what each target kind resolves to
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Resolution:
    disposition: str
    because: str
    reason: str | None = None


def resolve(target: Target, check: Check, *, facts: tuple[VerifiedRef, ...],
            finding: str | None,
            redefinition: MetricRedefinition | None) -> Resolution:
    """Resolve one check against the record, per its target kind.

    Every branch is the target's own semantics, and no branch can return a
    disposition outside `DISPOSITIONS[check.kind]` — a test asserts that over
    every branch, because a resolution whose vocabulary is open is a resolution
    nobody can read.
    """
    by_ref = {fact.ref: fact for fact in facts}

    if check.kind == "verify_evidence":
        fact = by_ref.get(target.ref)
        if fact is None:
            return Resolution(
                "unverifiable",
                f"{target.ref} is not among the claim's citations, so there is "
                "nothing to verify against; the objection stands unresolved.",
                reason="not_cited_by_the_claim")
        if fact.status == "unavailable":
            return Resolution(
                "unverifiable",
                f"{target.ref} cannot currently be shown ({fact.reason}); the "
                "objection is retained rather than counted either way.",
                reason=fact.reason)
        if fact.stance == "contradicts":
            return Resolution(
                "refuted",
                f"{target.ref} is a verified contradicting source: "
                f"{(fact.quote or '')[:160]!r}")
        if fact.stance == "supports":
            return Resolution(
                "verified",
                f"{target.ref} is a verified supporting source: "
                f"{(fact.quote or '')[:160]!r}")
        return Resolution(
            "unverifiable",
            f"{target.ref} is background material ({fact.stance}), which bears "
            "on neither side of the claim.",
            reason="context_is_not_evidence")

    if check.kind == "test_assumption":
        if finding is None:
            return Resolution(
                "untestable",
                f"the test of {target.ref} has not returned a finding; it is "
                "outstanding as a bounded test rather than resolved.",
                reason="awaiting_observation")
        value = normalise(finding)
        if value in ("holds", "held", "true", "confirmed"):
            return Resolution("confirmed", f"{target.ref} held: {finding}")
        if value in ("fails", "failed", "false", "refuted"):
            return Resolution("failed", f"{target.ref} failed its test: {finding}")
        return Resolution(
            "untestable",
            f"the test of {target.ref} returned {finding!r}, which is not one of "
            "holds/fails; an unreadable result is not a confirmation.",
            reason="finding_not_interpretable")

    if check.kind == "redefine_metric":
        if redefinition is None:
            return Resolution(
                "redefined",
                f"the metric {target.ref} was named as wrong but no replacement "
                "was decided. A criterion change is a decision, and a debate "
                "cannot make one for the person who owns it.",
                reason="redefinition_not_decided")
        return Resolution(
            "redefined",
            f"{redefinition.decided_by} redefined {target.ref}: "
            f"{redefinition.definition}")

    # answer_objection
    if finding is not None:
        return Resolution(
            "answered",
            f"a new check answered {target.ref}: {finding}")
    return Resolution(
        "unanswered",
        f"nothing new was offered against {target.ref}, so the objection stands.",
        reason="no_new_check")


# --------------------------------------------------------------------------
# Dissent: retained, not resolved away
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class DissentEntry:
    """One objection's standing at the end of the debate, whatever that is."""

    objection_id: str
    persona_id: str
    statement: str
    target_kind: str
    target_ref: str
    basis: str
    backed: bool
    disposition: str
    reason: str

    def __post_init__(self) -> None:
        _require(bool(self.statement.strip()),
                 f"dissent {self.objection_id!r} has no statement")
        _require(bool(self.reason.strip()),
                 f"dissent {self.objection_id!r} carries no reason. An objection "
                 "recorded without why it stands is indistinguishable from one "
                 "that was dropped.")

    @property
    def unresolved(self) -> bool:
        return self.disposition in UNRESOLVED_DISPOSITIONS

    def as_json(self) -> dict[str, Any]:
        return {
            "objection_id": self.objection_id,
            "persona_id": self.persona_id,
            "statement": self.statement,
            "target_kind": self.target_kind,
            "target_ref": self.target_ref,
            "basis": self.basis,
            "backed": self.backed,
            "disposition": self.disposition,
            "reason": self.reason,
            "unresolved": self.unresolved,
        }


@dataclass(frozen=True)
class DissentSet:
    """Every objection, with no field naming a preferred side and no way to shrink.

    `entries` is built from the objection list by construction — there is no
    constructor path that takes a filtered subset — and `dropped` is a declared
    zero so a future filter has to change this class rather than a number. A
    resolved objection is *retained with its disposition*: "we answered this" and
    "we never saw this" must stay different facts.
    """

    entries: tuple[DissentEntry, ...]

    def __post_init__(self) -> None:
        ids = [entry.objection_id for entry in self.entries]
        _require(len(set(ids)) == len(ids),
                 f"the dissent set repeats an id: {ids}. Two records under one id "
                 "would let a merge hide one of them.")

    def retained(self) -> tuple[DissentEntry, ...]:
        return tuple(sorted(self.entries, key=lambda entry: entry.objection_id))

    def unresolved(self) -> tuple[DissentEntry, ...]:
        return tuple(entry for entry in self.retained() if entry.unresolved)

    def resolved(self) -> tuple[DissentEntry, ...]:
        return tuple(entry for entry in self.retained() if not entry.unresolved)

    @property
    def retained_count(self) -> int:
        return len(self.entries)

    @property
    def dropped(self) -> int:
        """Always zero, and a property rather than a field so `DissentSet` has no
        constructor argument that could make it anything else.

        A caller reading `dropped == 0` off the object and off the payload gets the
        same answer, which is the point: the declared zero lives in one place.
        """
        return 0

    def as_json(self) -> dict[str, Any]:
        return {
            "retained": [entry.as_json() for entry in self.retained()],
            "unresolved": [entry.objection_id for entry in self.unresolved()],
            "dropped": 0,
            "retained_count": len(self.entries),
        }


# --------------------------------------------------------------------------
# The claim, and the revision offered for acceptance
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ClaimView:
    """The claim revision under debate, with the premise the debate is about.

    `premise` is required because it is what an evidence rebuttal is *about*: an
    objection to "the client never uploaded the schedule" is resolvable against a
    passage about uploads, and one aimed at the claim as a whole is not. Naming it
    is what lets the record show which sentence moved.
    """

    notebook_id: str
    branch_id: str
    node_id: str
    revision: int
    title: str
    body: str
    premise: str
    epistemic_status: str = "unknown"

    def __post_init__(self) -> None:
        for name in ("notebook_id", "branch_id", "node_id"):
            _require(bool(str(getattr(self, name)).strip()),
                     f"a debated claim needs a {name}")
        _require(isinstance(self.revision, int) and self.revision >= 1,
                 f"a debated claim needs a revision >= 1; got {self.revision!r}. "
                 "A debate about 'the claim' in general cannot be checked against "
                 "the revision it read.")
        _require(len(normalise(self.premise)) >= 12,
                 f"a debated claim needs a premise; {self.premise!r} is a "
                 "placeholder. A rebuttal aimed at a claim with no stated premise "
                 "has nothing to resolve against.")
        _require(self.epistemic_status in EPISTEMIC_ORDER,
                 f"unknown epistemic status {self.epistemic_status!r}")

    def as_json(self) -> dict[str, Any]:
        return {
            "node_id": self.node_id, "revision": self.revision,
            "title": self.title, "body": self.body, "premise": self.premise,
            "epistemic_status": self.epistemic_status,
        }


@dataclass(frozen=True)
class ConditionalRevision:
    """The four things a person is asked to accept, and the write that offers them.

    `proposal_id` and `expected_revision` are carried so the accept/decline
    operations are built from the record rather than re-derived at the call site —
    two derivations of a concurrency token is how one of them goes stale.
    """

    proposal_id: str
    claim: ClaimView
    revision: ProposedRevision
    because_objection: str
    supporting_refs: tuple[str, ...]
    epistemic: dict[str, Any]

    def propose_operation(self) -> dict[str, Any]:
        """The `propose_revision` operation, for `commit_command` to write.

        The rationale carries the objection and the condition, because the
        proposal row is what the claim's history shows: a proposal whose rationale
        is "revised" tells a later reader nothing about why.
        """
        return {
            "kind": "propose_revision",
            "proposal_id": self.proposal_id,
            "node_id": self.claim.node_id,
            "expected_revision": self.claim.revision,
            "patch": {"title": self.revision.title,
                      "body": self.revision.body,
                      "epistemic_status": self.revision.status},
            "rationale": (
                f"{self.because_objection} Condition: {self.revision.condition} "
                f"Next observation: {self.revision.next_observation}"),
        }

    def accept_operation(self) -> dict[str, Any]:
        return {"kind": "accept_proposal", "proposal_id": self.proposal_id,
                "expected_revision": 1}

    def decline_operation(self) -> dict[str, Any]:
        """Declining is a write, not a no-op: it closes the proposal as rejected.

        The claim is untouched by it, which is the clause — and the proposal row
        stays in the object's history, so "we considered revising this and did
        not" survives rather than being erased by an absence.
        """
        return {"kind": "reject_proposal", "proposal_id": self.proposal_id,
                "expected_revision": 1}

    def as_json(self) -> dict[str, Any]:
        return {
            "proposal_id": self.proposal_id,
            "node_id": self.claim.node_id,
            "expected_revision": self.claim.revision,
            "patch": {"title": self.revision.title, "body": self.revision.body,
                      "epistemic_status": self.revision.status},
            "condition": self.revision.condition,
            "next_observation": self.revision.next_observation,
            "because_objection": self.because_objection,
            "supporting_refs": list(self.supporting_refs),
            "epistemic": dict(self.epistemic),
        }


# --------------------------------------------------------------------------
# Turns: the record of what the machine did, and why it stopped
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Turn:
    """One rebuttal considered, with the disposition or the reason it stopped."""

    index: int
    rebuttal_id: str
    persona_id: str
    objection_id: str
    target_kind: str | None
    target_ref: str | None
    check_id: str | None
    status: str
    because: str
    disposition: str | None = None
    stop_reason: str | None = None
    check: dict[str, Any] | None = None

    STATUSES: tuple[str, ...] = ("resolved", "awaiting", "stopped")

    def __post_init__(self) -> None:
        _require(self.status in self.STATUSES,
                 f"turn status must be one of {self.STATUSES}; got {self.status!r}")
        _require(bool(self.because.strip()),
                 f"turn {self.index} gives no reason; a turn that cannot say why "
                 "is indistinguishable from one that did nothing")
        if self.status == "resolved":
            _require(self.disposition is not None and self.stop_reason is None,
                     f"resolved turn {self.index} must carry a disposition and no "
                     "stop reason")
        else:
            _require(self.stop_reason in STOP_REASONS,
                     f"turn {self.index} stopped with {self.stop_reason!r}, which "
                     f"is not one of {STOP_REASONS}. A stop without a typed reason "
                     "is exactly the artefact this ticket forbids.")

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "index": self.index,
            "rebuttal_id": self.rebuttal_id,
            "persona_id": self.persona_id,
            "objection_id": self.objection_id,
            "target_kind": self.target_kind,
            "target_ref": self.target_ref,
            "check_id": self.check_id,
            "status": self.status,
            "because": self.because,
        }
        if self.disposition is not None:
            payload["disposition"] = self.disposition
        if self.stop_reason is not None:
            payload["stop_reason"] = self.stop_reason
        if self.check is not None:
            payload["check"] = dict(self.check)
        return payload


# --------------------------------------------------------------------------
# The run
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class DebateRecord:
    """One debate, concluded or waiting on exactly one bounded test."""

    debate_id: str
    case_id: str
    claim: ClaimView
    objections: tuple[DebateObjection, ...]
    rebuttals: tuple[Rebuttal, ...]
    turns: tuple[Turn, ...]
    outcome: str
    state: str
    stop_reason: str
    budget: DebateBudget
    checks_run: int
    spent_microusd: int
    revision: ConditionalRevision | None
    dissent: DissentSet
    epistemic: dict[str, Any]
    measure: dict[str, Any]
    unconsidered: tuple[str, ...] = ()
    #: A metric redefinition, when one was decided. Carried beside the outcome
    #: rather than folded into it: the claim is neither revised nor rebutted.
    metric: MetricRedefinition | None = None

    def __post_init__(self) -> None:
        _require(self.outcome in OUTCOMES,
                 f"outcome must be one of {OUTCOMES}; got {self.outcome!r}")
        _require(self.state in STATES,
                 f"state must be one of {STATES}; got {self.state!r}")
        _require(self.stop_reason in STOP_REASONS,
                 f"stop reason must be one of {STOP_REASONS}; got "
                 f"{self.stop_reason!r}")
        _require(self.outcome != "revise" or self.revision is not None,
                 "a debate concluded `revise` with no revision attached. The "
                 "outcome and the thing a person accepts must not be able to "
                 "disagree.")
        _require(len(self.dissent.entries) == len(self.objections),
                 f"the dissent set carries {len(self.dissent.entries)} entries for "
                 f"{len(self.objections)} objections. An objection that is not "
                 "resolved is retained, never deleted.")

    # -- the history ----------------------------------------------------

    def history(self, *, revisions: Sequence[dict[str, Any]] = (),
                decision: str | None = None) -> dict[str, Any]:
        """The claim's own record: what was accepted, what was proposed, what stands.

        `revisions` is read from the writer (`object_versions`), not invented
        here. The proposal appears in `proposals` with its state, so declining
        leaves `revisions` byte-identical and adds a `rejected` proposal — the
        shape "preserves the original claim and its history" names.
        """
        proposals: list[dict[str, Any]] = []
        if self.revision is not None:
            proposals.append({
                "proposal_id": self.revision.proposal_id,
                "state": decision or "open",
                "condition": self.revision.revision.condition,
                "objection": self.revision.because_objection,
            })
        return {
            "revisions": [dict(item) for item in revisions],
            "proposals": proposals,
            "dissent": self.dissent.as_json(),
        }

    # -- the record -----------------------------------------------------

    def as_json(self, *, revisions: Sequence[dict[str, Any]] = (),
                decision: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "schema_version": SCHEMA_VERSION,
            "debate_id": self.debate_id,
            "case_id": self.case_id,
            "claim": self.claim.as_json(),
            "objections": [objection.as_json() for objection in self.objections],
            "evidence": [fact.as_json() for fact in sorted(
                self.facts, key=lambda fact: fact.ref)],
            "rebuttals": [rebuttal.as_json() for rebuttal in self.rebuttals],
            "turns": [turn.as_json() for turn in self.turns],
            "unconsidered": list(self.unconsidered),
            "outcome": self.outcome,
            "state": self.state,
            "stop_reason": self.stop_reason,
            "budget": {**self.budget.as_json(), "checks_run": self.checks_run,
                       "spent_microusd": self.spent_microusd},
            "dissent": self.dissent.as_json(),
            "epistemic": dict(self.epistemic),
            "measure": dict(self.measure),
            "history": self.history(revisions=revisions, decision=decision),
        }
        if self.revision is not None:
            payload["revision"] = self.revision.as_json()
        if self.metric is not None:
            payload["metric"] = self.metric.as_json()
        return payload

    #: The verified references the run was computed from, serialised once under
    #: `evidence` rather than repeated beside every turn.
    facts: tuple[VerifiedRef, ...] = ()


def _moves_the_premise(resolution: Resolution) -> bool:
    """Whether a disposition refutes or fails the premise.

    The one place that vocabulary is decided, so the loop's outcome rule and the
    dissent's "unresolved" reading cannot drift apart.
    """
    return resolution.disposition in ("refuted", "failed")


def _dissent_for(objections: tuple[DebateObjection, ...],
                 turns: tuple[Turn, ...]) -> DissentSet:
    """Every objection's standing, taken from the turns that considered it.

    Matched on the objection the turn answered, not on the target the rebuttal
    aimed at: a rebuttal that aims at a passage is still an answer to *an
    objection*, and reading the target instead would leave every resolved
    objection looking unanswered.

    An objection no turn reached is `unanswered` with a reason — never absent.
    That is the whole clause: a debate that stopped early leaves the objections it
    did not reach standing, and the record says so.
    """
    by_objection = {turn.objection_id: turn for turn in turns}
    entries: list[DissentEntry] = []
    for objection in objections:
        turn = by_objection.get(objection.objection_id)
        if turn is None:
            disposition = "unanswered"
            reason = "the debate stopped before this objection was reached"
        elif turn.disposition is None:
            disposition = "unanswered"
            reason = turn.because
        else:
            disposition = turn.disposition
            reason = turn.because
        entries.append(DissentEntry(
            objection_id=objection.objection_id,
            persona_id=objection.persona_id,
            statement=objection.statement,
            target_kind=objection.target.kind,
            target_ref=objection.target.ref,
            basis=objection.basis,
            backed=objection.backed,
            disposition=disposition,
            reason=reason,
        ))
    return DissentSet(tuple(entries))


def derive_debate_id(claim: ClaimView, objections: Sequence[DebateObjection],
                     budget: DebateBudget) -> str:
    """A stable id from the claim revision, the objections and the budget.

    Derived rather than assigned so the same debate asked twice about the same
    revision lands on one row — which is what makes a replayed request idempotent
    instead of a second record of the same argument.
    """
    basis = "|".join((
        claim.notebook_id, claim.branch_id, claim.node_id, str(claim.revision),
        ",".join(sorted(objection.objection_id for objection in objections)),
        str(budget.max_checks), str(budget.max_cost_microusd),
    ))
    return (f"debate.{claim.node_id[:8]}.r{claim.revision}."
            f"{digest_of(basis)[:10]}")


def run(*, claim: ClaimView, objections: Sequence[DebateObjection],
        rebuttals: Sequence[Rebuttal], facts: Sequence[VerifiedRef] = (),
        budget: DebateBudget | None = None,
        case_id: str | None = None) -> DebateRecord:
    """Resolve the rebuttals in order, and stop the first time a conjunct fails.

    The loop is deliberately not "for each rebuttal, try to continue": the first
    refusal ends the debate, and every rebuttal after it is recorded in
    `unconsidered` rather than silently skipped. A machine that kept considering
    later rebuttals after a stop would be the unbounded debate this ticket exists
    to prevent, wearing a trace.
    """
    budget = budget or DebateBudget()
    objections = tuple(objections)
    rebuttals = tuple(rebuttals)
    verified = tuple(facts)
    known = {objection.objection_id for objection in objections}
    for rebuttal in rebuttals:
        _require(rebuttal.objection_id in known,
                 f"rebuttal {rebuttal.rebuttal_id!r} answers "
                 f"{rebuttal.objection_id!r}, which is not an objection in this "
                 f"debate ({sorted(known)}). A reply to nothing is a new remark, "
                 "not a rebuttal, and accepting one would let the argument run "
                 "past the objections it was convened to settle.")

    epistemic = status_with_challenges(
        claim.epistemic_status, [fact.as_ref() for fact in verified])

    turns: list[Turn] = []
    outcome = "retain"
    stop_reason = "nothing_to_resolve"
    state = "concluded"
    revision: ConditionalRevision | None = None
    metric: MetricRedefinition | None = None
    unconsidered: tuple[str, ...] = ()
    checks_run = 0
    spent = 0
    #: Objections a completed turn has taken up. This — not the whole objection
    #: list — is what "repeating the objection" is measured against: restating an
    #: objection nobody has answered is the case the clause names, while a reply
    #: that quotes the objection it answers to is the ordinary shape of a reply.
    taken_up: list[str] = []

    if not rebuttals:
        stop_reason = "nothing_to_resolve"
    else:
        for index, rebuttal in enumerate(rebuttals):
            raised = next(objection for objection in objections
                          if objection.objection_id == rebuttal.objection_id)
            progress = Progress(
                outcome=outcome, checks_run=checks_run, spent_microusd=spent,
                ran=tuple(turn.check_id for turn in turns
                          if turn.check_id and turn.status == "resolved"),
                statements=tuple(taken_up),
            )
            verdict = continuation(rebuttal, raised, progress, budget)
            if not verdict.go:
                turns.append(Turn(
                    index=index, rebuttal_id=rebuttal.rebuttal_id,
                    persona_id=rebuttal.persona_id,
                    objection_id=rebuttal.objection_id,
                    target_kind=(rebuttal.target.kind if rebuttal.target else None),
                    target_ref=(rebuttal.target.ref if rebuttal.target else None),
                    check_id=(rebuttal.check.check_id if rebuttal.check else None),
                    status="stopped", because=verdict.because,
                    stop_reason=verdict.stop_reason,
                    check=(rebuttal.check.as_json() if rebuttal.check else None),
                ))
                stop_reason = str(verdict.stop_reason)
                state = "concluded"
                unconsidered = tuple(item.rebuttal_id for item in rebuttals[index + 1:])
                break

            check = rebuttal.check
            target = rebuttal.target
            # `continuation` returns `go=True` only for a rebuttal with both a
            # resolvable target and a check, so these are narrowings for the type
            # checker and assertions for a future edit that loosens that rule.
            assert check is not None
            assert target is not None
            resolution = resolve(target, check, facts=verified,
                                 finding=rebuttal.finding,
                                 redefinition=rebuttal.redefinition)

            # An outstanding finding is a bounded test, not a continuation: the
            # run stops here and publishes exactly what single test would settle
            # it. This is the difference between a debate and a search.
            if resolution.disposition == "untestable" and rebuttal.finding is None:
                turns.append(Turn(
                    index=index, rebuttal_id=rebuttal.rebuttal_id,
                    persona_id=rebuttal.persona_id,
                    objection_id=rebuttal.objection_id,
                    target_kind=target.kind,
                    target_ref=target.ref,
                    check_id=check.check_id, status="awaiting",
                    because=(f"{resolution.because} The bounded test is the next "
                             f"observation: {check.bound.stop_condition}"),
                    stop_reason="awaiting_observation",
                    check=check.as_json(),
                ))
                stop_reason = "awaiting_observation"
                state = "awaiting_check"
                unconsidered = tuple(item.rebuttal_id for item in rebuttals[index + 1:])
                break

            checks_run += 1
            spent += int(check.cost_microusd)
            turns.append(Turn(
                index=index, rebuttal_id=rebuttal.rebuttal_id,
                persona_id=rebuttal.persona_id,
                objection_id=rebuttal.objection_id,
                target_kind=target.kind,
                target_ref=target.ref,
                check_id=check.check_id, status="resolved",
                because=resolution.because, disposition=resolution.disposition,
                check=check.as_json(),
            ))
            answered = next((objection for objection in objections
                             if objection.objection_id == rebuttal.objection_id),
                            None)
            if answered is not None:
                taken_up.append(answered.statement)

            moved = _moves_the_premise(resolution)
            if moved and rebuttal.revision is None:
                # The premise moved but nobody wrote the replacement. The outcome
                # stays `retain` because `outcome` names what is on the table and
                # an unwritten correction is not on it — which is what keeps the
                # outcome and the revision from being able to disagree.
                stop_reason = "no_revision_supplied"
                state = "concluded"
                unconsidered = tuple(item.rebuttal_id for item in rebuttals[index + 1:])
                break
            if moved:
                outcome = "revise"

            if resolution.disposition == "redefined":
                # A metric redefinition is a decision, not a rebuttal win: the
                # space the outcomes are defined in has moved, so no further check
                # can be said to alter *this* outcome.
                metric = rebuttal.redefinition
                stop_reason = "outcome_redefined"
                state = "concluded"
                unconsidered = tuple(item.rebuttal_id for item in rebuttals[index + 1:])
                break

            if resolution.disposition in ("refuted", "failed"):
                if rebuttal.revision is not None:
                    revision = _conditional(claim, rebuttal, resolution, epistemic,
                                            verified)
                    stop_reason = "resolved"
                    state = "concluded"
                    unconsidered = tuple(
                        item.rebuttal_id for item in rebuttals[index + 1:])
                    break
                # No revision and no outcome moved: handled above, where the
                # outcome is decided, so this branch is only reachable if a future
                # edit reorders the two. It stops rather than continuing.
                stop_reason = "no_revision_supplied"
                state = "concluded"
                unconsidered = tuple(item.rebuttal_id for item in rebuttals[index + 1:])
                break
        else:
            stop_reason = "resolved"
            state = "concluded"

    turns_tuple = tuple(turns)
    return DebateRecord(
        debate_id=derive_debate_id(claim, objections, budget),
        case_id=case_id or claim.notebook_id,
        claim=claim,
        objections=objections,
        rebuttals=rebuttals,
        turns=turns_tuple,
        outcome=outcome,
        state=state,
        stop_reason=stop_reason,
        budget=budget,
        checks_run=checks_run,
        spent_microusd=spent,
        revision=revision,
        dissent=_dissent_for(objections, turns_tuple),
        epistemic=epistemic,
        measure=dict(F.SIMILARITY),
        unconsidered=unconsidered,
        metric=metric,
        facts=verified,
    )


def _conditional(claim: ClaimView, rebuttal: Rebuttal, resolution: Resolution,
                 epistemic: dict[str, Any], facts: tuple[VerifiedRef, ...]
                 ) -> ConditionalRevision:
    """The revision offered for acceptance, or a refusal naming what is missing.

    One cap, on the **material the revision cites**, and the reason it is that cap
    rather than the old claim's ceiling is worth stating because the wrong choice
    is the plausible one.

    The old claim's ceiling (`status_with_challenges`) measures how well the
    *old wording* is supported. A revision is new wording: quoting it back as a cap
    would say "the corrected claim may be no better supported than the claim we
    just refuted", which is false whenever the refuting passage is also the
    evidence for the correction — the ordinary case, and the whole point of
    revising. What must not happen is a revision claiming strength from the *fact
    of the objection*, so the cap is computed from the declared `BasisRef`s alone:

    * no resolved basis → `evidence_ceiling` returns `unknown`, and a revision
      claiming `hypothesis` or better is refused. This is the guard that makes
      "an objection is not evidence" bite: to claim anything, name a passage;
    * a `reported` basis reaches `sourced_report` and no further; a
      `verified_local` basis reaches `verified_observation`;
    * an unavailable basis is passed as `context` and lifts nothing.

    `epistemic` is still published beside the revision, so a reader sees the old
    claim's standing and the new one's basis side by side rather than having to
    reconstruct either.

    `proposal_id` is a **UUID derived from the content**, not a readable label.
    The writer's `propose_revision` and `accept_proposal` operate on an object id
    and validate it as a UUID, and a readable id would work in this module's own
    record while being refused at the write door — so the derivation lives here,
    where both the proposal and the record read it, and the label is kept in the
    rationale where a reader can still see what produced it.
    """
    assert rebuttal.revision is not None
    proposed = rebuttal.revision
    basis_ceiling = evidence_ceiling([ref.as_evidence() for ref in proposed.basis])
    _require(rank(proposed.status) <= rank(basis_ceiling),
             f"the proposed revision claims {proposed.status!r} and the "
             f"references it declares support at most {basis_ceiling!r}. The "
             "objection contributes nothing to this: a revision that names no "
             "resolved supporting passage is `unknown` however confident its prose "
             "is, which is what stops a debate laundering an objection into an "
             "observation.")
    digest = digest_of((claim.notebook_id, claim.branch_id, claim.node_id,
                        claim.revision, proposed.body))
    proposal_id = str(UUID(bytes=bytes.fromhex(digest[:32])))
    target = rebuttal.target
    assert target is not None
    return ConditionalRevision(
        proposal_id=proposal_id,
        claim=claim,
        revision=proposed,
        because_objection=(f"{rebuttal.persona_id} objected that "
                           f"{target.statement}. {resolution.because} "
                           f"Proposal {digest[:10]} on {target.ref}."),
        supporting_refs=tuple(ref.ref for ref in proposed.basis),
        epistemic=dict(epistemic),
    )


__all__ = [
    "Bound", "CHECK_FOR_TARGET", "CHECK_KINDS", "Check", "ClaimView",
    "ConditionalRevision", "Continuation", "DebateBudget", "DebateObjection",
    "DebateRecord", "DissentEntry", "DissentSet", "EPISTEMIC_ORDER", "MetricRedefinition",
    "OUTCOMES", "Progress", "ProposedRevision", "Rebuttal", "Resolution", "STATES",
    "STOP_REASONS", "TARGET_KINDS", "Target", "Turn", "UNRESOLVED_DISPOSITIONS",
    "VerifiedRef", "continuation", "derive_debate_id", "facts_from_view", "resolve",
    "run",
]
