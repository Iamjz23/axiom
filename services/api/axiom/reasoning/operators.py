"""M5.2 — the reasoning operators, as registered objects rather than as prompts.

An operator is a *shape of question*. Decompose asks what a claim rests on,
challenge asks what else would explain the same records, compare asks which of
two readings the evidence favours. Each one is registered here with the seven
things the ticket names — activation, inputs, evidence required, output, the
evaluation fixture that scores it — plus the decision it is allowed to feed.

Why a registry and not three functions
--------------------------------------

A prompt is unaccountable. If "challenge" lives in a string, then a question
that claims to be a challenge cannot be checked against anything: whether it
names a rival, whether it asks for a discriminating observation, whether it is
allowed to consume the evidence it was given. Registering the operator turns
each of those into a field, and `Frontier.propose()` can refuse a proposal whose
operator does not declare the evidence it consumed. `OPERATORS` is the only
place an operator id can come from; `frontier.py` will not accept one that is
not here.

Activation is a predicate over a subject, not a keyword list. `activation`
answers "given this claim, its status and what the notebook already holds, is
this operator the right one to apply?" — so an operator that fires on a
`verified_observation` is caught by the test that says a measured fact is not a
thing to speculate about.

The evidence requirement is a set of *kinds*, and the frontier checks it against
the evidence needs the proposal declares. That is what stops a `compare`
proposal from being admitted with nothing to compare: the operator says it needs
two rival readings and a discriminating observation, and a proposal that
declares neither is refused by name rather than by taste.

Evaluation fixtures are declared per operator and resolved by path. M5.6 owns
the rubric and scores against it; this module's job is that an operator cannot
exist without saying which fixture would score it. `test_m5_2.py` asserts every
declared fixture exists and exercises its operator.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Callable, Iterable, Mapping

from ..domain.errors import invalid_operation

SCHEMA_VERSION = 1

#: The repository's epistemic order, strongest first. Imported in spirit from
#: `domain/commands.py` EPISTEMIC (the tuple is duplicated there rather than
#: imported because `commands` pulls in pydantic and the reasoning package is
#: deliberately dependency-free; `test_m5_2.py` asserts the two tuples agree, so
#: a change in one cannot leave the other behind).
EPISTEMIC: tuple[str, ...] = (
    "verified_observation", "sourced_report", "inference", "assumption",
    "hypothesis", "unknown",
)


def rank(status: str) -> int:
    """Strength of a status, from the repository's own order."""
    if status not in EPISTEMIC:
        raise invalid_operation(f"unknown epistemic status {status!r}")
    return len(EPISTEMIC) - 1 - EPISTEMIC.index(status)


#: How each status reads in a sentence. Kept beside the enum rather than inlined
#: so a refusal message says "a verified observation" and not "verified_observation",
#: and so a new status has one place to be given a phrase.
STATUS_PROSE: dict[str, str] = {
    "verified_observation": "a verified observation, which is a measurement rather than an account",
    "sourced_report": "a sourced report, which is quoted rather than argued",
    "inference": "an inference",
    "assumption": "an assumption",
    "hypothesis": "a hypothesis",
    "unknown": "an unknown",
}


def explain(status: str) -> str:
    if status not in EPISTEMIC:
        raise invalid_operation(f"unknown epistemic status {status!r}")
    return STATUS_PROSE[status]


class OperatorId(StrEnum):
    """The three operators this ticket registers.

    `StrEnum` rather than bare strings so a typo in a proposal is an error at
    the boundary rather than a silently unregistered operator downstream.
    """

    DECOMPOSE = "decompose"
    CHALLENGE = "challenge"
    COMPARE = "compare"


class EvidenceKind(StrEnum):
    """What an operator needs in front of it before it can produce a proposal.

    These are *shapes of material*, not sources. A `passage` is a quoted span
    from a document; a `record` is a row of extracted data; a `status` is the
    claim's epistemic standing; a `rival` is a competing account somebody has
    already written down; a `discriminator` is an observation that would tell two
    accounts apart.
    """

    PASSAGE = "passage"
    RECORD = "record"
    STATUS = "status"
    RIVAL = "rival"
    DISCRIMINATOR = "discriminator"
    AUTHORITY = "authority"


class OutputShape(StrEnum):
    """What an operator promises to emit.

    Closed because a frontier item has exactly one shape and an operator that
    emitted something else would be producing records nothing downstream could
    read.
    """

    FRONTIER_ITEM = "frontier_item"


@dataclass(frozen=True)
class Activation:
    """When an operator applies, expressed so it can be evaluated and quoted.

    `statuses` is the set of epistemic statuses the operator is willing to work
    on. `minimum_evidence` is the least the subject must carry. `refuses` names
    the situations the operator declines by hand, and is joined into the refusal
    message — so an operator that says "I do not work on a measured fact" says it
    in its own words rather than only through the enum it excluded.
    """

    statuses: tuple[str, ...]
    minimum_evidence: int
    refuses: tuple[str, ...] = ()

    def applies(self, status: str, evidence_count: int) -> bool:
        if status not in EPISTEMIC:
            raise invalid_operation(f"unknown epistemic status {status!r}")
        if status not in self.statuses:
            return False
        return evidence_count >= self.minimum_evidence

    def refusal(self, status: str, evidence_count: int, operator: str = "") -> str | None:
        """Why the operator declines, or None when it applies.

        A returned string, not a boolean: the caller records it, so a reader sees
        "challenge does not apply to a verified observation" rather than a
        proposal that vanished. Statuses are rendered through `explain()` so the
        message is a sentence and not a snake_case enum, while the comparison
        stays against the enum value the domain uses. `refuses` is appended when
        it is set, so the operator's own words travel with the refusal.
        """
        if self.applies(status, evidence_count):
            return None
        name = operator or "this operator"
        if status not in self.statuses:
            base = (
                f"the claim is {explain(status)}; {name} works on "
                + ", ".join(explain(value) for value in self.statuses))
        else:
            base = (
                f"{name} needs at least {self.minimum_evidence} piece(s) of "
                f"evidence and the subject carries {evidence_count}")
        if self.refuses:
            base += ". It declines: " + "; ".join(self.refuses)
        return base


@dataclass(frozen=True)
class EvaluationFixture:
    """How this operator is scored, declared with the operator.

    The declaration is `fixture_id` plus `path` and nothing else. The prompt and
    the decision set live in the file, and are read from it by `load()`: copying
    them here would let the declaration and the artifact drift apart, and a
    fixture whose declared question is not the question it scores is worse than no
    declaration at all.

    An operator without a resolvable fixture cannot be evaluated, so it cannot be
    registered — which is the ticket's "each declares ... an evaluation fixture"
    made structural rather than documentary.
    """

    fixture_id: str
    path: str

    def resolve(self, root: Path | None = None) -> dict[str, Any]:
        """Read the fixture, refusing a missing file or a mismatched id."""
        import json
        from pathlib import Path

        target = Path(root) if root is not None else Path(".")
        path = target / self.path
        if not path.exists():
            raise invalid_operation(
                f"operator fixture {self.fixture_id!r} is declared at "
                f"{self.path} and that file does not exist; an operator whose "
                "fixture is missing has not declared how it would be scored")
        payload = json.loads(path.read_text(encoding="utf-8"))
        if str(payload.get("fixture_id")) != self.fixture_id:
            raise invalid_operation(
                f"{self.path} carries fixture_id {payload.get('fixture_id')!r} "
                f"but the operator declares {self.fixture_id!r}")
        for field_name in ("question", "acceptable_decisions", "critical_errors"):
            if not payload.get(field_name):
                raise invalid_operation(
                    f"{self.path} has no {field_name}; a fixture with no "
                    f"{field_name} scores nothing")
        return payload

    def as_json(self) -> dict[str, Any]:
        return {"fixture_id": self.fixture_id, "path": self.path}


@dataclass(frozen=True)
class Operator:
    """One registered reasoning operator.

    Eight fields, all of them load-bearing:

    * `operator_id` — the only ids the frontier accepts.
    * `activation` — when it applies, and why it declines when it does not.
    * `inputs` — the shapes of material it consumes.
    * `evidence_required` — the evidence kinds a proposal from it must declare.
    * `output` — what it emits (always a frontier item today).
    * `evaluation_fixture` — how it would be scored.
    * `changes_decisions` — whether a proposal from it can flip a decision. A
      `True` here is a promise the frontier checks: a proposal from a
      decision-changing operator whose rivals all select one option is rejected,
      because the operator's own registration says it exists to change a choice.
    * `description` — one paragraph a reader can hold the code to.
    """

    operator_id: OperatorId
    activation: Activation
    inputs: tuple[EvidenceKind, ...]
    evidence_required: tuple[EvidenceKind, ...]
    output: OutputShape
    evaluation_fixture: EvaluationFixture
    changes_decisions: bool
    description: str

    def __post_init__(self) -> None:
        if not self.evidence_required:
            raise invalid_operation(
                f"operator {self.operator_id} declares no required evidence; an "
                "operator that needs nothing can be applied to anything and "
                "would produce proposals about the world from nothing")
        if self.output is not OutputShape.FRONTIER_ITEM:
            raise invalid_operation(
                f"operator {self.operator_id} emits {self.output}; the frontier "
                "reads frontier items and nothing else")

    def requires(self, kind: EvidenceKind) -> bool:
        return kind in self.evidence_required

    def as_json(self) -> dict[str, Any]:
        return {
            "operator_id": str(self.operator_id),
            "activation": {
                "statuses": list(self.activation.statuses),
                "minimum_evidence": self.activation.minimum_evidence,
                "refuses": list(self.activation.refuses),
            },
            "inputs": [str(kind) for kind in self.inputs],
            "evidence_required": [str(kind) for kind in self.evidence_required],
            "output": str(self.output),
            "evaluation_fixture": self.evaluation_fixture.as_json(),
            "changes_decisions": self.changes_decisions,
            "description": self.description,
        }


#: Where the operator fixtures live. Declared once so a path in an operator and
#: the file on disk cannot drift apart by a typo that still resolves relatively.
FIXTURE_DIR = "evals/cases/accounting/operators"


@dataclass(frozen=True)
class Subject:
    """The thing an operator is applied to: a claim, its status, its evidence.

    Deliberately small and free of storage types. The frontier builds one of
    these from whatever the caller has — a snapshot row, a test fixture — and the
    operator registry never learns about the database. That is what lets the
    acceptance test exercise real Accounting material without a live server.
    """

    claim: str
    status: str = "unknown"
    evidence_count: int = 0
    passages: tuple[str, ...] = ()
    rival: str | None = None
    discriminator: str | None = None

    def kinds_present(self) -> frozenset[EvidenceKind]:
        present: set[EvidenceKind] = set()
        if self.passages:
            present.add(EvidenceKind.PASSAGE)
        if self.evidence_count:
            present.add(EvidenceKind.RECORD)
        if self.status in EPISTEMIC:
            present.add(EvidenceKind.STATUS)
        if self.rival:
            present.add(EvidenceKind.RIVAL)
        if self.discriminator:
            present.add(EvidenceKind.DISCRIMINATOR)
        return frozenset(present)


# --------------------------------------------------------------------------
# The three registered operators
# --------------------------------------------------------------------------

DECOMPOSE = Operator(
    operator_id=OperatorId.DECOMPOSE,
    activation=Activation(
        # A claim that is already a verified observation has nothing left to
        # decompose: its parts have been observed. Everything weaker is a
        # composite of things somebody believes, and asking which of them is
        # load-bearing is the whole move.
        statuses=("sourced_report", "inference", "assumption", "hypothesis",
                  "unknown"),
        minimum_evidence=1,
        refuses=(
            "a verified observation, whose parts were observed rather than asserted",
            "a claim with no evidence at all, which has nothing to take apart",
        ),
    ),
    inputs=(EvidenceKind.PASSAGE, EvidenceKind.RECORD, EvidenceKind.STATUS),
    evidence_required=(EvidenceKind.PASSAGE,),
    output=OutputShape.FRONTIER_ITEM,
    evaluation_fixture=EvaluationFixture(
        fixture_id="fixture.decompose.paid-exception-time",
        path=f"{FIXTURE_DIR}/decompose.json",
    ),
    changes_decisions=True,
    description=(
        "Break a claim into the sub-claims it depends on, so a question can be "
        "aimed at the one carrying the weight. Fires on anything weaker than a "
        "verified observation that already has evidence; refuses a measured fact "
        "and a claim with nothing behind it."),
)

CHALLENGE = Operator(
    operator_id=OperatorId.CHALLENGE,
    activation=Activation(
        # A challenge is a question about an *explanation*. A verified
        # observation is not an explanation and a source report is somebody
        # else's; the operators that can be challenged are the ones this
        # notebook produced.
        statuses=("inference", "assumption", "hypothesis", "unknown"),
        minimum_evidence=2,
        refuses=(
            "a verified observation, which is a measurement rather than an account",
            "a sourced report, which is quoted rather than argued",
            "a claim with fewer than two pieces of evidence, where there is no "
            "account to put beside it",
        ),
    ),
    inputs=(EvidenceKind.PASSAGE, EvidenceKind.RECORD, EvidenceKind.STATUS,
            EvidenceKind.RIVAL),
    evidence_required=(EvidenceKind.RIVAL, EvidenceKind.DISCRIMINATOR),
    output=OutputShape.FRONTIER_ITEM,
    evaluation_fixture=EvaluationFixture(
        fixture_id="fixture.challenge.missing-signed-schedule",
        path=f"{FIXTURE_DIR}/challenge.json",
    ),
    changes_decisions=True,
    description=(
        "Put a competing explanation beside the notebook's own and ask which "
        "observation would tell them apart. Requires a rival and a discriminator: "
        "a challenge with neither is a doubt, and a doubt changes no decision."),
)

COMPARE = Operator(
    operator_id=OperatorId.COMPARE,
    activation=Activation(
        # Comparing is what you do when two readings both survive. A single
        # hypothesis with no rival has nothing to be compared to, which is why
        # this operator needs two pieces of evidence and refuses one.
        statuses=("sourced_report", "inference", "assumption", "hypothesis",
                  "unknown"),
        minimum_evidence=2,
        refuses=(
            "a claim with a single piece of evidence, which has one reading and "
            "so nothing to compare it with",
        ),
    ),
    inputs=(EvidenceKind.PASSAGE, EvidenceKind.RECORD, EvidenceKind.RIVAL,
            EvidenceKind.DISCRIMINATOR),
    evidence_required=(EvidenceKind.RIVAL,),
    output=OutputShape.FRONTIER_ITEM,
    evaluation_fixture=EvaluationFixture(
        fixture_id="fixture.compare.rescue-cost-against-desk-cost",
        path=f"{FIXTURE_DIR}/compare.json",
    ),
    changes_decisions=True,
    description=(
        "Weigh two readings of the same records against each other and say which "
        "the evidence favours, and by how much. Requires a rival to compare "
        "against; a single reading is not a comparison."),
)

#: The registry. Ordered, and the only source of operator ids.
OPERATORS: tuple[Operator, ...] = (DECOMPOSE, CHALLENGE, COMPARE)

_BY_ID: dict[str, Operator] = {str(op.operator_id): op for op in OPERATORS}


def get(operator_id: str) -> Operator:
    """Look an operator up, refusing an unregistered id by name."""
    operator = _BY_ID.get(str(operator_id))
    if operator is None:
        raise invalid_operation(
            f"{operator_id!r} is not a registered reasoning operator; the "
            "registry holds " + ", ".join(sorted(_BY_ID)) +
            ". An unregistered operator has no declared activation, evidence "
            "requirement or evaluation fixture, so a proposal from it cannot be "
            "checked or scored.")
    return operator


def registered_ids() -> tuple[str, ...]:
    return tuple(sorted(_BY_ID))


def registry_json() -> dict[str, Any]:
    """The registry as a wire-shaped record.

    Emitted so a reader — or the evaluation harness — can see what M5.2
    registered without importing Python.
    """
    return {
        "schema_version": SCHEMA_VERSION,
        "operators": [operator.as_json() for operator in OPERATORS],
        "epistemic_order": list(EPISTEMIC),
    }


def activation_report(subject: Subject) -> list[dict[str, Any]]:
    """Which operators apply to this subject, and why the others decline.

    Returns one row per registered operator: `applies`, `operator_id`, and a
    `reason` that is populated *both* ways. A caller that only wants the
    applicable ones filters; a caller that wants to explain why nothing fired has
    the reasons in hand, which is the difference between an empty queue and a
    mystery.
    """
    report: list[dict[str, Any]] = []
    for operator in OPERATORS:
        reason = operator.activation.refusal(
            subject.status, subject.evidence_count, str(operator.operator_id))
        report.append({
            "operator_id": str(operator.operator_id),
            "applies": reason is None,
            "reason": reason or (
                f"{operator.operator_id} applies to a {subject.status} claim with "
                f"{subject.evidence_count} piece(s) of evidence"),
            "missing_evidence": sorted(
                str(kind) for kind in operator.evidence_required
                if kind not in subject.kinds_present()),
        })
    return report


def applicable(subject: Subject) -> tuple[Operator, ...]:
    return tuple(operator for operator in OPERATORS
                 if operator.activation.applies(subject.status,
                                                subject.evidence_count))
