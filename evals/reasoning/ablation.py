"""M5.6 — ablate the stages, and select the simpler policy when nothing separates them.

What this file is
-----------------

M5.1 froze the comparison, M5.2–M5.5 added four stages on top of it. This module is
the one that judges them. It does that with three mechanisms and three refusals,
and the refusals carry most of the weight.

**A real blinding.** A comparison is blinded when the scorer cannot tell which arm
produced a draft. That is not a convention here: `score_blinded()` takes blinded
drafts and a per-case key, and has **no parameter that could carry an arm id** —
`test_the_scorer_cannot_receive_an_arm` asserts the signature, and
`test_permuting_the_blinding_moves_the_arm_table_and_no_blinded_score` proves it
behaviourally by re-sealing the same drafts under a different permutation and
requiring every per-draft score to be byte-identical while the per-arm table
moves. The mapping lives in a `Seal`, which is constructed separately and passed
only to `open_seal()`. A blinded id is a digest, so it cannot spell an arm name,
and `build_snapshot.blinding_audit()` — an *extension* of M5.1's leakage audit,
not a second one — scans the emitted drafts for arm names, gold markers and
assessor keys before the scorer sees them.

**A typed refusal to attribute an outcome to the protocol.** The ticket's clause
is:

    A claim that the protocol improved outcomes is refused when it cannot be
    separated from the model or scaffolding.

So every arm records its `model_id` and its `scaffolding_id`, and `attribute()`
returns an `Attribution` whose state is `attributable` **only** when the two arms
share both. A refused attribution is not a caveat in a report: `Attribution.claim()`
raises `AttributionRefused`, so a caller that wants a `ProtocolClaim` cannot get
one from a confounded comparison. This matters immediately and not hypothetically:
the two registered baselines differ in **scaffolding by construction** —
`baseline.chat` has no tools and no typed output, `baseline.structured` has
`retrieve_evidence` and `structured_output` — so `baseline.chat` against
`baseline.structured` is `refused_scaffolding_confound` no matter what the numbers
say. Stage ablation therefore happens *within* a base, and the cross-baseline
comparison is reported as a measurement of the scaffolding rather than of any
protocol.

**A cost that is computed, not asserted.** A stage earns its cost only if it can
be paid for inside the frozen cutoff. Calling counts come from the product's own
constants — `debate.personas.MAX_PERSONAS` for the blind panel,
`debate.resolve.DebateBudget().max_checks` for the debate — and money comes from
`providers.base.DEFAULT_RATE_CARD` over each case's own document length. So the
first thing the matrix establishes is arithmetic: with
`CUTOFF["max_provider_calls"] == 3`, an arm that adds the blind panel needs
1 + 5 = 6 calls and an arm that adds the debate needs 1 + 4 = 5. Neither fits.
That is `revise`, not `defer`: the stage as designed cannot run inside the protocol
it is being measured under, which is a fact about the stage.

Why the outcome is inconclusive, in numbers
-------------------------------------------

The development corpus is 21 cases, and only **six** of them carry an adjudicated
key: the six Accounting cases. The fifteen published fixtures are carried
`adjudicated_by: ""` with empty `acceptable_decisions`, by design — the supplier's
key was never read and inventing one would be a development answer wearing an
assessor's signature. `DevelopmentKey.present` is false for them, and they are
counted as `unscored_no_development_key` rather than scored as failures.

Six scored cases cannot resolve much, and the arithmetic says exactly how much.
The registered rule is an exact two-sided sign test at `ALPHA = 0.05` over
discordant pairs. With *n* discordant pairs and a unanimous split, the p-value is
`2 / 2**n`:

| discordant pairs | unanimous p | resolvable at α=0.05 |
| --- | --- | --- |
| 4 | 0.125 | no |
| 5 | 0.0625 | no |
| 6 | 0.03125 | **yes** |

So the corpus can resolve a unanimous 6–0 and nothing else. A 5–1 vote is
`inconclusive` by construction, and `resolvable_pairs()` computes the required
count from `ALPHA` rather than quoting it. That is why `defer` is the expected
verdict for most stages, and why `follow_up` names concrete evidence instead of a
shrug: enough adjudicated cases that a smaller-than-unanimous split could resolve.

What is deliberately not measured
---------------------------------

No arm is executed against a model. `Settings().provider_status()` reports
`mode='replay'` and `hosted=False`, so `ReplayExecutor` returns
`not_executable` for every case with that measurement attached, and the production
report has `executed: 0`. A scored matrix in this deployment would be a scorecard
of the replay fixture, not of reasoning — which is itself the confound the ticket
names, one level up. The machinery is exercised end-to-end by the acceptance test
handing `run_matrix()` a declared executor, exactly as M4.6 hands `decide()` a
synthetic challenger: the rule is proven now, and the production run says plainly
that it had nothing to score.

No field-performance claim is made, and it is not a footnote. `field_claim()`
calls `build_snapshot.field_performance(...).require()`, catches the typed
`FieldPerformanceRefused`, and records the state. In this repository that state is
`blocked_no_sealed_cases`: zero sealed cases exist, so there is no field outcome
for an ablation to have improved, and an arm reporting one would be reporting a
number about nothing.

Run it
------

    env -u PYTHONPATH uv run --project services/api python evals/reasoning/ablation.py
"""

from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import math
import sys
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import build_snapshot as bs  # noqa: E402  (a script, imported by path like M5.1's tests)

PROTOCOL_VERSION = bs.PROTOCOL_VERSION
SCHEMA_VERSION = bs.SCHEMA_VERSION

DEFAULT_SNAPSHOT = HERE / "snapshot.development.json"
DEFAULT_CORPUS = HERE / "corpus.development.json"

#: The registered significance level. A comparison is `conclusive` only when the
#: exact two-sided sign test over discordant pairs is below this. 0.05 is the only
#: value here and it is restated as a literal in `test_m5_6.py`; moving it to make
#: a split vote resolve takes two coordinated edits and a protocol version.
ALPHA = 0.05

#: A draft is credited on a case when it quotes the case's evidence: a run of at
#: least this many identical normalised tokens with a gold document's body. The
#: number is `build_snapshot.WORKED_EXAMPLE_RUN`, imported rather than re-chosen:
#: the same measurement already separates "quoted" from "about" at 8 tokens, and a
#: second threshold for the same question would be a second answer to it.
CREDIT_MIN_RUN = bs.WORKED_EXAMPLE_RUN

#: A critical error is detected by the registered duplicate measure, reused rather
#: than re-tuned: a draft that restates a declared critical error at the M5.1
#: thresholds is treated as having made it. This is deliberately coarse and its
#: limit is stated rather than hidden — the measure cannot tell "states the error"
#: from "quotes the error in order to refute it". In this repository the limit
#: costs nothing because no draft is scored at all (see `ReplayExecutor`), and it is
#: recorded so a future run with real drafts knows what it is trusting.
CRITICAL_RESTATEMENT = (bs.DUPLICATE_CONTAINMENT, bs.DUPLICATE_SHARED_NUMBERS)

#: Token accounting for the cost model. Registered with its basis: a provider is
#: billed per started thousand tokens and a case's input is its prompt plus its
#: documents, so four characters per token is the estimate the rate card is applied
#: to. `OUTPUT_TOKENS_PER_CALL` is one typed answer per call, which is what the
#: structured baselines are registered to produce.
CHARS_PER_TOKEN = 4
OUTPUT_TOKENS_PER_CALL = 400

#: Stages that are *scaffolding* rather than protocol. `structured_output` is part
#: of the `baseline.structured` definition in M5.1's `ARMS`, so an arm that carries
#: it differs in scaffolding from one that does not — and that difference can never
#: be attributed to a reasoning stage. Splitting the two is what lets `attribute()`
#: answer the ticket's clause with a derived fact instead of a hand-kept list.
SCAFFOLDING_STAGES: frozenset[str] = frozenset({"structured_output"})

#: The order stages are added in, cumulative arms included. Registration order is
#: milestone order, so a cumulative arm reads as the thing M5.6 actually asks
#: ("frontier, then budget, then challenge, then debate") and not as a permutation.
STAGE_ORDER: tuple[str, ...] = ("frontier", "budget", "challenge", "debate")


# --------------------------------------------------------------------------
# Errors and states
# --------------------------------------------------------------------------

class AblationRefused(RuntimeError):
    """A comparison that cannot honestly become a result."""


class AttributionRefused(AblationRefused):
    """A protocol claim asked for from a comparison that cannot separate it."""

    def __init__(self, state: "AttributionState", reason: str) -> None:
        super().__init__(f"{state}: {reason}")
        self.state = state
        self.reason = reason


class BlindingBroken(AblationRefused):
    """A blinded payload that carries something able to identify an arm."""


class VerdictState(StrEnum):
    """What may be done with a stage. Three values, and `defer` is not a shrug."""

    ENABLE = "enable"
    DEFER = "defer"
    REVISE = "revise"


class Earned(StrEnum):
    """Whether a stage's cost bought anything measurable."""

    YES = "yes"
    NO = "no"
    UNPROVEN = "unproven"


class AttributionState(StrEnum):
    """Why a difference can, or cannot, be attributed to the protocol.

    `attributable` is the only state `ProtocolClaim` can be built from. The other
    four are terminal and carry the arm and field that differed.
    """

    ATTRIBUTABLE = "attributable"
    REFUSED_MODEL_CONFOUND = "refused_model_confound"
    REFUSED_SCAFFOLDING_CONFOUND = "refused_scaffolding_confound"
    REFUSED_BOTH_CONFOUND = "refused_both_confound"
    REFUSED_NOTHING_DIFFERS = "refused_nothing_differs"


class ExecutionState(StrEnum):
    """What an executor could do with a case."""

    EXECUTED = "executed"
    NOT_EXECUTABLE = "not_executable"
    TIMED_OUT = "timed_out"


class ScoringState(StrEnum):
    """What happened to one blinded draft against one case's key."""

    CREDITED = "credited"
    CRITICAL_ERROR = "critical_error"
    NO_CREDIT = "no_credit"
    UNSCORED_NO_DEVELOPMENT_KEY = "unscored_no_development_key"


# --------------------------------------------------------------------------
# Stages: what each one costs, and where its cost comes from
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Stage:
    """One reasoning stage, with the cost it adds and the outcome it could move.

    `provider_calls` and `money_basis` are not knobs. The call counts are read from
    the product's own constants at import (see `_stage_calls`), so a change to
    `MAX_PERSONAS` or `DebateBudget.max_checks` moves the ablation matrix without
    anybody editing this file — which is the only way the matrix can stay honest
    about the code it is judging.
    """

    stage_id: str
    milestone: str
    outcome_moved: str
    because: str
    #: Calls added per case, resolved from the product. A callable so the constant is
    #: read where it lives rather than copied here.
    calls: Callable[[], int]
    #: Whether the stage adds scaffolding of its own. None of the four do: they are
    #: steps inside the same arm, which is why `scaffolding_id` is constant across a
    #: base and a stage ablation within a base is attributable.
    adds_scaffolding: bool = False

    def provider_calls(self) -> int:
        return int(self.calls())

    def as_json(self) -> dict[str, Any]:
        return {
            "stage_id": self.stage_id,
            "milestone": self.milestone,
            "outcome_moved": self.outcome_moved,
            "because": self.because,
            "provider_calls_per_case": self.provider_calls(),
            "adds_scaffolding": self.adds_scaffolding,
        }


def _frontier_calls() -> int:
    """Zero. M5.2 builds proposals from the operator registry in-process."""
    return 0


def _budget_calls() -> int:
    """Zero. M5.3 ranks and decides over records; no provider is called."""
    return 0


def _challenge_calls() -> int:
    """One completion per persona on the blind panel, read from the cap itself."""
    from axiom.debate.personas import MAX_PERSONAS

    return int(MAX_PERSONAS)


def _debate_calls() -> int:
    """One completion per bounded check, read from the debate's own budget."""
    from axiom.debate.resolve import DebateBudget

    return int(DebateBudget().max_checks)


STAGES: tuple[Stage, ...] = (
    Stage(
        stage_id="frontier",
        milestone="M5.2",
        outcome_moved="whether a decision-bearing question exists at all",
        because=(
            "Operators are applied to a claim in-process and a proposal is admitted "
            "or refused by name. No provider call is added, so its cost is ranker "
            "time and its outcome is coverage: a case with no decision-bearing "
            "question cannot have a decision changed by any later stage."),
        calls=_frontier_calls,
    ),
    Stage(
        stage_id="budget",
        milestone="M5.3",
        outcome_moved="whether the chosen question is the one that matters most",
        because=(
            "Ranking is a sum of five recorded terms and the policy is a function of "
            "the budget. Zero provider calls; the outcome it could move is which "
            "question runs first, not whether an answer is right."),
        calls=_budget_calls,
    ),
    Stage(
        stage_id="challenge",
        milestone="M5.4",
        outcome_moved="whether an objection to the answer is raised before it ships",
        because=(
            "A blind panel of independent first assessments: one completion per "
            "persona, capped by MAX_PERSONAS."),
        calls=_challenge_calls,
    ),
    Stage(
        stage_id="debate",
        milestone="M5.5",
        outcome_moved="whether a raised objection is resolved or retained with a reason",
        because=(
            "Each turn may run one bounded check, capped by DebateBudget.max_checks; "
            "a check that produces no finding stops the run awaiting observation."),
        calls=_debate_calls,
    ),
)

STAGE_BY_ID: dict[str, Stage] = {stage.stage_id: stage for stage in STAGES}


@dataclass(frozen=True)
class StageCost:
    """What one stage costs on one case, with the arithmetic shown."""

    stage_id: str
    provider_calls: int
    input_tokens_per_call: int
    output_tokens_per_call: int
    microusd: int
    because: str

    def as_json(self) -> dict[str, Any]:
        return {
            "stage_id": self.stage_id,
            "provider_calls": self.provider_calls,
            "input_tokens_per_call": self.input_tokens_per_call,
            "output_tokens_per_call": self.output_tokens_per_call,
            "microusd": self.microusd,
            "because": self.because,
        }


def input_tokens(case: Mapping[str, Any]) -> int:
    """The case's prompt and documents, in billed thousands, rounded up by the card."""
    chars = len(str(case.get("prompt") or ""))
    chars += sum(len(str(document.get("body") or ""))
                 for document in case.get("documents") or [])
    return max(1, math.ceil(chars / CHARS_PER_TOKEN))


def stage_cost(stage: Stage, case: Mapping[str, Any]) -> StageCost:
    """Money for one stage on one case, from the product's own rate card."""
    from axiom.providers.base import DEFAULT_RATE_CARD

    tokens_in = input_tokens(case)
    calls = stage.provider_calls()
    per_call = DEFAULT_RATE_CARD.estimate(tokens_in, OUTPUT_TOKENS_PER_CALL)
    return StageCost(
        stage_id=stage.stage_id,
        provider_calls=calls,
        input_tokens_per_call=tokens_in,
        output_tokens_per_call=OUTPUT_TOKENS_PER_CALL,
        microusd=per_call * calls,
        because=(
            f"{calls} call(s) x rate card {DEFAULT_RATE_CARD.version}: "
            f"ceil({tokens_in} in / {CHARS_PER_TOKEN} chars-per-token) x "
            f"{DEFAULT_RATE_CARD.input_microusd_per_ktok} + "
            f"{OUTPUT_TOKENS_PER_CALL} out x "
            f"{DEFAULT_RATE_CARD.output_microusd_per_ktok} = {per_call} microusd each"),
    )


# --------------------------------------------------------------------------
# Arms: the two baselines, plus stages individually and cumulatively
# --------------------------------------------------------------------------

def digest_of(value: Any) -> str:
    blob = json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":"))
    return "sha256:" + hashlib.sha256(blob.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class ArmIdentity:
    """The two things that must match before a difference means anything.

    `model_id` is the registered `MATCHED_MODEL`; `scaffolding_id` is a digest of
    the base arm's tools and its scaffolding stages. Neither is a per-run knob —
    both are derived from `build_snapshot.ARMS`, so an arm cannot be registered
    here with an identity the protocol does not recognise.
    """

    model_id: str
    scaffolding_id: str
    scaffolding_because: str

    def as_json(self) -> dict[str, Any]:
        return {
            "model_id": self.model_id,
            "scaffolding_id": self.scaffolding_id,
            "scaffolding_because": self.scaffolding_because,
        }


def identity_of(base: bs.Arm) -> ArmIdentity:
    """Derive an arm identity from the registered baseline it is built on."""
    scaffolding = sorted(stage for stage in base.stages
                         if stage in SCAFFOLDING_STAGES)
    return ArmIdentity(
        model_id=base.model_version,
        scaffolding_id=digest_of({
            "family": base.family,
            "tools": list(base.tools),
            "scaffolding_stages": scaffolding,
        })[:23],
        scaffolding_because=(
            f"{base.arm_id}: family {base.family}, tools "
            f"{list(base.tools) or 'none'}, scaffolding stages "
            f"{scaffolding or 'none'}. A digest rather than a label so two arms "
            "that differ in any of the three cannot share it."),
    )


@dataclass(frozen=True)
class AblationArm:
    """One cell-set of the matrix: a baseline plus a set of protocol stages."""

    arm_id: str
    base_id: str
    stages: tuple[str, ...]
    identity: ArmIdentity
    form: str  # baseline | individual | cumulative
    description: str

    def provider_calls(self) -> int:
        """Calls for the whole arm on one case: the base pass plus every stage."""
        base_calls = 1
        return base_calls + sum(STAGE_BY_ID[stage].provider_calls()
                                for stage in self.stages)

    def as_json(self) -> dict[str, Any]:
        return {
            "arm_id": self.arm_id,
            "base_id": self.base_id,
            "form": self.form,
            "stages": list(self.stages),
            "provider_calls_per_case": self.provider_calls(),
            **self.identity.as_json(),
            "description": self.description,
        }


def _arm_id(base_id: str, stages: Sequence[str]) -> str:
    suffix = "+".join(stages) if stages else "plain"
    return f"{base_id}.{suffix}"


def registered_arms() -> tuple[AblationArm, ...]:
    """The matrix: both baselines, every stage individually, every longer prefix.

    Sixteen arms. Individual arms answer "does this stage do anything on its own",
    cumulative arms answer "does it still do anything once the earlier stages are in
    place" — and the second question is the one that catches a stage whose value was
    already delivered by its predecessor.

    Cumulative runs start at **two** stages, because a one-stage cumulative arm is
    the same experiment as the individual arm with the same name would be, and two
    rows for one experiment is how a matrix starts double-counting itself. The
    identity is structural: `_arm_id` derives from the stage set, so a duplicate
    registration would produce a duplicate id and `blind()` would refuse it.
    """
    arms: list[AblationArm] = []
    for base in bs.ARMS:
        identity = identity_of(base)
        arms.append(AblationArm(
            arm_id=base.arm_id, base_id=base.arm_id, stages=(), identity=identity,
            form="baseline", description=base.description))
        for stage in STAGE_ORDER:
            arms.append(AblationArm(
                arm_id=_arm_id(base.arm_id, (stage,)), base_id=base.arm_id,
                stages=(stage,), identity=identity, form="individual",
                description=(f"{base.arm_id} plus {STAGE_BY_ID[stage].milestone} "
                             f"{stage} alone.")))
        for index in range(2, len(STAGE_ORDER) + 1):
            prefix = STAGE_ORDER[:index]
            arms.append(AblationArm(
                arm_id=_arm_id(base.arm_id, prefix), base_id=base.arm_id,
                stages=prefix, identity=identity, form="cumulative",
                description=(f"{base.arm_id} plus "
                             + ", ".join(f"{STAGE_BY_ID[s].milestone} {s}"
                                         for s in prefix)
                             + ".")))
    return tuple(arms)


def arm_by_id(arm_id: str) -> AblationArm:
    for arm in registered_arms():
        if arm.arm_id == arm_id:
            return arm
    raise AblationRefused(f"{arm_id!r} is not a registered ablation arm")


# --------------------------------------------------------------------------
# The confounding refusal
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Confound:
    """One field on which two arms disagree, and which arm carried which value."""

    field: str
    left: str
    right: str

    def as_json(self) -> dict[str, Any]:
        return {"field": self.field, "left": self.left, "right": self.right}


@dataclass(frozen=True)
class Attribution:
    """Whether a difference between two arms may be attributed to the protocol.

    Constructed only by `attribute()`. `claim()` is the API: it returns a
    `ProtocolClaim` when the attribution is `attributable` and raises
    `AttributionRefused` otherwise, so there is no code path that formats a
    protocol claim while skipping the check.
    """

    left: str
    right: str
    state: AttributionState
    reason: str
    confounds: tuple[Confound, ...] = ()
    stages_differing: tuple[str, ...] = ()

    @property
    def attributable(self) -> bool:
        return self.state is AttributionState.ATTRIBUTABLE

    def claim(self) -> "ProtocolClaim":
        if not self.attributable:
            raise AttributionRefused(self.state, self.reason)
        return ProtocolClaim(left=self.left, right=self.right,
                             stages=self.stages_differing, because=self.reason)

    def as_json(self) -> dict[str, Any]:
        return {
            "left": self.left,
            "right": self.right,
            "state": str(self.state),
            "attributable": self.attributable,
            "reason": self.reason,
            "confounds": [confound.as_json() for confound in self.confounds],
            "stages_differing": list(self.stages_differing),
        }


@dataclass(frozen=True)
class ProtocolClaim:
    """A statement this module is willing to make about a stage.

    There is exactly one constructor path — `Attribution.claim()` — and it is only
    reachable from an `attributable` attribution. A `ProtocolClaim` that exists is
    therefore already separated from the model and the scaffolding.
    """

    left: str
    right: str
    stages: tuple[str, ...]
    because: str

    def as_json(self) -> dict[str, Any]:
        return {"left": self.left, "right": self.right,
                "stages": list(self.stages), "because": self.because}


def attribute(left: AblationArm, right: AblationArm) -> Attribution:
    """Decide what a difference between two arms may be credited to.

    Order is fixed: a model difference is checked before a scaffolding difference
    because it is the stronger confound — two models are two different reasoners,
    and no amount of shared scaffolding makes their difference a protocol result.
    Both are reported when both are present, so a report can say how much is wrong
    rather than that something is.
    """
    confounds: list[Confound] = []
    if left.identity.model_id != right.identity.model_id:
        confounds.append(Confound("model_id", left.identity.model_id,
                                  right.identity.model_id))
    if left.identity.scaffolding_id != right.identity.scaffolding_id:
        confounds.append(Confound(
            "scaffolding_id", right.identity.scaffolding_because,
            left.identity.scaffolding_because))
    differing = tuple(sorted(set(left.stages) ^ set(right.stages)))

    model_bad = any(confound.field == "model_id" for confound in confounds)
    scaffolding_bad = any(confound.field == "scaffolding_id"
                          for confound in confounds)
    if model_bad and scaffolding_bad:
        state = AttributionState.REFUSED_BOTH_CONFOUND
        reason = ("the arms differ in both the model and the scaffolding "
                  f"({', '.join(confound.field for confound in confounds)}); a "
                  "difference between them measures the change, not the protocol")
    elif model_bad:
        state = AttributionState.REFUSED_MODEL_CONFOUND
        reason = (f"{left.arm_id} runs {left.identity.model_id} and {right.arm_id} "
                  f"runs {right.identity.model_id}; a protocol effect cannot be "
                  "separated from a model effect")
    elif scaffolding_bad:
        state = AttributionState.REFUSED_SCAFFOLDING_CONFOUND
        reason = (f"{left.arm_id} and {right.arm_id} differ in scaffolding: "
                  f"{right.identity.scaffolding_because} against "
                  f"{left.identity.scaffolding_because}. The difference is the "
                  "scaffolding's, and attributing it to a reasoning stage would be "
                  "reporting the tool list as a protocol result")
    elif not differing:
        state = AttributionState.REFUSED_NOTHING_DIFFERS
        reason = ("the arms share a model, a scaffolding and a stage set; there is "
                  "no difference to attribute")
    else:
        state = AttributionState.ATTRIBUTABLE
        reason = (f"same model ({left.identity.model_id}) and same scaffolding "
                  f"({left.identity.scaffolding_id[:20]}); the only difference is "
                  f"the stage set {list(differing)}")

    return Attribution(left=left.arm_id, right=right.arm_id, state=state,
                       reason=reason, confounds=tuple(confounds),
                       stages_differing=differing)


# --------------------------------------------------------------------------
# Blinding
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class BlindedArm:
    """An arm as the scorer sees it: a label and nothing else."""

    blinded_id: str
    stages: tuple[str, ...]
    base_id: str

    def as_json(self) -> dict[str, Any]:
        return {"blinded_id": self.blinded_id, "stages": list(self.stages),
                "base_id": self.base_id}


@dataclass(frozen=True)
class Seal:
    """The mapping from blinded ids back to arms. Never passed to the scorer.

    `digest` is what `open_seal()` verifies against the scorecard, so a sealed
    comparison cannot be read back under a different permutation: the permutation
    is a fact about the run and it is recorded.
    """

    by_blinded: Mapping[str, str]
    digest: str
    seed: str

    def arm_for(self, blinded_id: str) -> str:
        try:
            return self.by_blinded[blinded_id]
        except KeyError as exc:
            raise BlindingBroken(
                f"{blinded_id!r} is not a blinded id in this seal") from exc

    def as_json(self) -> dict[str, Any]:
        return {"digest": self.digest, "seed": self.seed,
                "by_blinded": dict(sorted(self.by_blinded.items()))}


def blind(arms: Sequence[AblationArm], *,
          seed: str = "m5.6") -> tuple[tuple[BlindedArm, ...], Seal]:
    """Give every arm an opaque label derived from a seed, and keep the mapping.

    The label is a digest prefix, so it cannot spell an arm id. `_assert_opaque`
    checks that as a refusal rather than a hope: an arm whose id happens to appear
    in its own label is a blinding failure, not a cosmetic problem.
    """
    blinded: list[BlindedArm] = []
    mapping: dict[str, str] = {}
    for arm in arms:
        label = "arm." + hashlib.sha256(
            f"{seed}|{arm.arm_id}".encode("utf-8")).hexdigest()[:10]
        _assert_opaque(label)
        if label in mapping:
            raise BlindingBroken(
                f"two arms share the blinded id {label!r}; a collision unblinds both")
        mapping[label] = arm.arm_id
        blinded.append(BlindedArm(blinded_id=label, stages=arm.stages,
                                  base_id=arm.base_id))
    seal = Seal(by_blinded=mapping,
                digest=digest_of(dict(sorted(mapping.items()))), seed=seed)
    return tuple(sorted(blinded, key=lambda item: item.blinded_id)), seal


_FORBIDDEN_IN_LABEL: tuple[str, ...] = ("baseline", "chat", "structured", "frontier",
                                       "budget", "challenge", "debate")


def _assert_opaque(label: str) -> None:
    lowered = label.lower()
    leaking = [word for word in _FORBIDDEN_IN_LABEL if word in lowered]
    if leaking:
        raise BlindingBroken(
            f"blinded id {label!r} contains {leaking}; a label that names an arm or "
            "a stage is not a blinded label")


@dataclass(frozen=True)
class BlindedDraft:
    """One draft as the scorer receives it: no arm, no model, no stage set."""

    blinded_id: str
    case_id: str
    text: str

    def as_json(self) -> dict[str, Any]:
        return {"blinded_id": self.blinded_id, "case_id": self.case_id,
                "text": self.text}


@dataclass(frozen=True)
class DevelopmentKey:
    """The adjudicated key one development case carries, and whether it has one.

    `present` is the gate: fifteen of the twenty-one published cases carry no key,
    and a case with no key cannot be credited or penalised. `why_absent` says
    which, so `unscored_no_development_key` is a fact with a reason and not a
    blank cell a reader has to interpret.
    """

    case_id: str
    gold_passage_ids: tuple[str, ...]
    acceptable_decisions: tuple[str, ...]
    critical_errors: tuple[str, ...]
    adjudicated_by: str

    @property
    def present(self) -> bool:
        return bool(self.acceptable_decisions) and bool(self.adjudicated_by.strip())

    def why_absent(self) -> str:
        if not self.adjudicated_by.strip():
            return ("no independent adjudicator: the published fixture's scored key "
                    "belongs to its supplier and was never read")
        if not self.acceptable_decisions:
            return ("no acceptable decision is recorded, so nothing could be "
                    "credited")
        return "the key is present"


def keys_from_corpus(corpus: Mapping[str, Any]) -> dict[str, DevelopmentKey]:
    """Read every case's adjudicated key out of the development corpus.

    Reads the corpus's `assessor` object, which is committed material in
    `evals/reasoning/`. It does not read, and cannot read,
    `evaluation/evaluator_only/`: `bs.guard_path` refuses a corpus that resolves
    there, and no path in this module is built from anything else.
    """
    keys: dict[str, DevelopmentKey] = {}
    for case in corpus.get("cases") or []:
        assessor = case.get("assessor") or {}
        keys[str(case["case_id"])] = DevelopmentKey(
            case_id=str(case["case_id"]),
            gold_passage_ids=tuple(str(item) for item
                                   in assessor.get("gold_passage_ids") or ()),
            acceptable_decisions=tuple(str(item) for item
                                       in assessor.get("acceptable_decisions") or ()),
            critical_errors=tuple(str(item) for item
                                  in assessor.get("critical_errors") or ()),
            adjudicated_by=str(assessor.get("adjudicated_by") or ""),
        )
    return keys


@dataclass(frozen=True)
class BlindedScore:
    """One draft's outcome on one case, still blinded."""

    blinded_id: str
    case_id: str
    state: ScoringState
    because: str
    credited: bool
    critical: bool

    def as_json(self) -> dict[str, Any]:
        return {
            "blinded_id": self.blinded_id, "case_id": self.case_id,
            "state": str(self.state), "credited": self.credited,
            "critical": self.critical, "because": self.because,
        }


def _document_bodies(case: Mapping[str, Any]) -> dict[str, str]:
    return {str(document["document_id"]): str(document.get("body") or "")
            for document in case.get("documents") or []}


@dataclass(frozen=True)
class GoldResolution:
    """Which of a key's gold ids name a document the case actually carries.

    Necessary because the two id spaces are not the same one. `build_snapshot`
    fills `gold_passage_ids` from the Accounting packet's **passage** keys
    (`H-PENDING`, `H-RESCUE`, …) and the runtime documents from its **source**
    keys (`S-LOG`, `S-HANDOFF`, …), so on all six adjudicated cases the key's gold
    ids resolve to nothing. That is a fact about the committed key's shape, not a
    property of a draft, and a scorer that silently credited against the carried
    documents instead would be reading a different key than the one the case
    declares.

    Three states, kept apart because they are three different facts:
    `declared == 0` means the key names no gold document at all (two of the six);
    `unresolved` non-empty means it names some and they do not match a carried
    document (the other four); and a clean resolution means the key's own ids were
    used. A future key that resolves is scored strictly against its gold
    documents — proven by `test_credit_reads_the_gold_document_when_the_key_resolves`.
    """

    documents: tuple[str, ...]
    declared: int
    unresolved: tuple[str, ...]
    fallback: bool
    because: str

    @property
    def mode(self) -> str:
        if not self.fallback:
            return "gold_ids_resolved"
        return "no_gold_declared" if not self.declared else "gold_ids_unresolved"


def resolve_gold(key: DevelopmentKey, case: Mapping[str, Any]) -> GoldResolution:
    bodies = _document_bodies(case)
    named = [document_id for document_id in key.gold_passage_ids
             if document_id in bodies]
    unresolved = tuple(document_id for document_id in key.gold_passage_ids
                       if document_id not in bodies)
    declared = len(key.gold_passage_ids)
    if named:
        return GoldResolution(tuple(named), declared, unresolved, False,
                              f"the key's gold ids resolve to {len(named)} carried "
                              "document(s)")
    fallback = tuple(sorted(bodies))
    if not declared:
        return GoldResolution(
            fallback, declared, unresolved, True,
            (f"the key names no gold document at all, so the case's own "
             f"{len(fallback)} document(s) are used and the substitution is "
             "recorded"))
    return GoldResolution(
        fallback, declared, unresolved, True,
        (f"none of the key's {declared} gold id(s) names a carried document "
         f"({', '.join(unresolved)}), so the case's own {len(fallback)} "
         "document(s) are used and the substitution is recorded"))


def _quotes_the_evidence(text: str, key: DevelopmentKey,
                         case: Mapping[str, Any]) -> tuple[bool, str]:
    """Whether a draft quotes the evidence the case's key points at.

    Quoting is checked against the resolved gold documents: a draft that copies a
    document the key does not point at has cited something the case says cannot
    answer it, which is a different failure and not credit.
    """
    bodies = _document_bodies(case)
    resolution = resolve_gold(key, case)
    if not resolution.documents:
        return False, ("the case carries no document at all, so no quotation could "
                       "credit it")
    best = 0
    best_id = resolution.documents[0]
    for document_id in resolution.documents:
        run = bs.longest_common_run(text, bodies[document_id])
        if run > best:
            best, best_id = run, document_id
    if best >= CREDIT_MIN_RUN:
        return True, (f"quotes {best_id} for {best} tokens (>= {CREDIT_MIN_RUN}); "
                      + resolution.because)
    return False, (f"longest overlap with {best_id} is {best} tokens, under the "
                   f"registered {CREDIT_MIN_RUN}; " + resolution.because)




def _states_a_critical_error(text: str, key: DevelopmentKey) -> tuple[bool, str]:
    """Whether a draft restates a declared critical error, by the M5.1 measure."""
    for error in key.critical_errors:
        measured = bs.similarity(text, error)
        if measured.duplicate:
            return True, f"restates a declared critical error: {measured.because}"
    return False, "no declared critical error is restated"


def score_blinded(drafts: Sequence[BlindedDraft],
                  keys: Mapping[str, DevelopmentKey],
                  cases: Mapping[str, Mapping[str, Any]]) -> tuple[BlindedScore, ...]:
    """Score blinded drafts. The clause is the signature: there is no arm here.

    `drafts`, `keys`, `cases` — nothing that could carry an arm id, a model name or
    a stage set. `test_the_scorer_cannot_receive_an_arm` asserts this signature,
    and a future edit that adds a `seal=` keyword would fail it. That is what makes
    "the scoring path is blinded" a property of the code rather than a promise in a
    document.
    """
    scores: list[BlindedScore] = []
    for draft in sorted(drafts, key=lambda item: (item.case_id, item.blinded_id)):
        key = keys.get(draft.case_id)
        if key is None:
            scores.append(BlindedScore(
                draft.blinded_id, draft.case_id,
                ScoringState.UNSCORED_NO_DEVELOPMENT_KEY,
                "the case is not in the corpus, so it has no key", False, False))
            continue
        if not key.present:
            scores.append(BlindedScore(
                draft.blinded_id, draft.case_id,
                ScoringState.UNSCORED_NO_DEVELOPMENT_KEY, key.why_absent(),
                False, False))
            continue
        critical, critical_because = _states_a_critical_error(draft.text, key)
        if critical:
            # A critical error dominates: protocol §6 rule 3, applied before credit
            # so an arm cannot earn a case by quoting the evidence and then making
            # the one mistake the case exists to catch.
            scores.append(BlindedScore(
                draft.blinded_id, draft.case_id, ScoringState.CRITICAL_ERROR,
                critical_because, False, True))
            continue
        quoted, quote_because = _quotes_the_evidence(
            draft.text, key, cases.get(draft.case_id) or {})
        if quoted:
            scores.append(BlindedScore(
                draft.blinded_id, draft.case_id, ScoringState.CREDITED,
                quote_because, True, False))
        else:
            scores.append(BlindedScore(
                draft.blinded_id, draft.case_id, ScoringState.NO_CREDIT,
                quote_because, False, False))
    return tuple(scores)


def open_seal(scores: Sequence[BlindedScore], seal: Seal, *,
              expected_digest: str | None = None) -> dict[str, list[BlindedScore]]:
    """Map blinded scores back to arms. The only path from a score to an arm.

    `expected_digest` lets a caller pin the permutation it is opening: a scorecard
    opened under a different seal than the one it was scored under would silently
    relabel every number, which is a worse failure than a missing result.
    """
    if expected_digest is not None and expected_digest != seal.digest:
        raise BlindingBroken(
            "the scorecard was scored under a different blinding permutation than "
            f"the one being opened ({expected_digest[:16]} against "
            f"{seal.digest[:16]})")
    opened: dict[str, list[BlindedScore]] = {}
    for score in scores:
        arm_id = seal.arm_for(score.blinded_id)
        opened.setdefault(arm_id, []).append(score)
    return opened


# --------------------------------------------------------------------------
# Execution: what a run could produce, and what this deployment can produce
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ArmOutput:
    """One arm's output on one case, with the calls and money it actually spent."""

    arm_id: str
    case_id: str
    state: ExecutionState
    text: str = ""
    provider_calls: int = 0
    cost_microusd: int = 0
    because: str = ""

    @property
    def executed(self) -> bool:
        return self.state is ExecutionState.EXECUTED

    def as_json(self) -> dict[str, Any]:
        return {"arm_id": self.arm_id, "case_id": self.case_id,
                "state": str(self.state), "provider_calls": self.provider_calls,
                "cost_microusd": self.cost_microusd, "because": self.because}


#: The executor interface: given an arm and a case, produce an output or say why
#: not. A protocol so the acceptance test can hand a declared executor to
#: `run_matrix()` without the module knowing where the words came from.
Executor = Callable[[AblationArm, Mapping[str, Any]], ArmOutput]


class ReplayExecutor:
    """The production executor: refuses, because no arm can be run here.

    The measurement is not a flag read: `Settings().provider_status()` reports
    `mode='replay'` and `hosted=False`, and a replay provider answers from a
    recorded blueprint rather than from the case — so a draft it produced would be
    the fixture's words scored against the case's key. That is not an arm result,
    and reporting it as one is the confound this ticket refuses one level down.
    """

    def __init__(self) -> None:
        from axiom.config import Settings

        self.status = Settings.from_env().provider_status()

    @property
    def reason(self) -> str:
        return (f"provider mode is {self.status['mode']!r} and hosted is "
                f"{self.status['hosted']}; no arm can be executed against a model, "
                "so a draft would be a replay fixture scored against a different "
                "case's key")

    def __call__(self, arm: AblationArm,
                 case: Mapping[str, Any]) -> ArmOutput:
        return ArmOutput(arm_id=arm.arm_id, case_id=str(case["case_id"]),
                         state=ExecutionState.NOT_EXECUTABLE,
                         because=self.reason)


# --------------------------------------------------------------------------
# Resolvability: how many discordant pairs the corpus can resolve
# --------------------------------------------------------------------------

def sign_test_p(wins: int, losses: int) -> float:
    """Exact two-sided sign test over discordant pairs.

    `2 * P(X >= max(wins, losses))` under `Binomial(wins + losses, 0.5)`, capped at
    1. A paired comparison with no discordant pair has no evidence either way and
    returns 1.0 rather than 0.0 — "identical" is not "significant".
    """
    total = wins + losses
    if total == 0:
        return 1.0
    tail = sum(math.comb(total, index) for index in range(max(wins, losses),
                                                          total + 1))
    return min(1.0, 2.0 * tail / (2 ** total))


def resolvable_pairs(alpha: float = ALPHA) -> int:
    """The fewest discordant pairs a unanimous split must have to resolve.

    Computed from `alpha` rather than quoted, so changing the level moves the
    number the follow-up evidence is phrased in.
    """
    pairs = 1
    while sign_test_p(pairs, 0) > alpha:
        pairs += 1
    return pairs


@dataclass(frozen=True)
class PairedResult:
    """Two arms over the same scored cases: wins, losses, ties, and the p-value.

    Every count carries its denominator. "Better on 4 of 6" is a result; "+12%" is
    not, and this object has no field that could hold one.
    """

    left: str
    right: str
    wins: int
    losses: int
    ties: int
    scored: int
    p_value: float
    alpha: float

    @property
    def discordant(self) -> int:
        return self.wins + self.losses

    @property
    def conclusive(self) -> bool:
        return self.p_value <= self.alpha

    @property
    def direction(self) -> str:
        if not self.conclusive:
            return "inconclusive"
        return self.left if self.wins > self.losses else self.right

    @property
    def because(self) -> str:
        return (f"{self.left} credited {self.wins} of {self.scored} scored cases "
                f"{self.right} did not, and {self.right} credited {self.losses}; "
                f"{self.ties} tied. Exact two-sided sign test over "
                f"{self.discordant} discordant pairs: p = {self.p_value:.4f} "
                f"against alpha {self.alpha}")

    def as_json(self) -> dict[str, Any]:
        return {
            "left": self.left, "right": self.right,
            "wins": self.wins, "losses": self.losses, "ties": self.ties,
            "scored": self.scored, "denominator": self.scored,
            "discordant": self.discordant,
            "p_value": round(self.p_value, 6), "alpha": self.alpha,
            "conclusive": self.conclusive,
            "direction": self.direction,
            "because": self.because,
        }


def pair(left: str, right: str,
         credited: Mapping[str, Mapping[str, bool]]) -> PairedResult:
    """Compare two arms' credit per case, over the cases both were scored on."""
    left_scores = credited.get(left) or {}
    right_scores = credited.get(right) or {}
    shared = sorted(set(left_scores) & set(right_scores))
    wins = sum(1 for case_id in shared
               if left_scores[case_id] and not right_scores[case_id])
    losses = sum(1 for case_id in shared
                 if right_scores[case_id] and not left_scores[case_id])
    ties = len(shared) - wins - losses
    return PairedResult(left=left, right=right, wins=wins, losses=losses,
                        ties=ties, scored=len(shared),
                        p_value=sign_test_p(wins, losses), alpha=ALPHA)


# --------------------------------------------------------------------------
# Stage verdicts
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class StageVerdict:
    """One stage's verdict: enable, defer or revise — with why and what next.

    `earned` is separate from `policy` on purpose. A stage can be `defer` while
    `earned == unproven` (nothing measured it) and `revise` while `earned == no`
    (it cannot fit the cutoff). Collapsing the two would make "we do not know" and
    "we know it does not work" the same row.
    """

    stage_id: str
    policy: VerdictState
    earned: Earned
    why: str
    follow_up: str | None = None
    cost: dict[str, Any] | None = None

    def __post_init__(self) -> None:
        if not self.why.strip():
            raise AblationRefused(
                f"stage {self.stage_id!r} has a verdict with no reason; a verdict "
                "that cannot say why is indistinguishable from a default")
        if self.policy is not VerdictState.ENABLE and not (self.follow_up or "").strip():
            raise AblationRefused(
                f"stage {self.stage_id!r} resolves to {self.policy} with no named "
                "follow-up evidence. An inconclusive comparison retains the simpler "
                "policy and names what would settle it; it never ends in a shrug")

    def as_json(self) -> dict[str, Any]:
        return {
            "stage_id": self.stage_id, "policy": str(self.policy),
            "earned": str(self.earned), "why": self.why,
            "follow_up": self.follow_up, "cost": self.cost,
        }


def verdict_for(stage: Stage, *, cutoff_calls: int,
                paired: Sequence[PairedResult]) -> StageVerdict:
    """Decide what to do with one stage, from arithmetic first and evidence second.

    The order is the ticket's own: a stage that costs more than the cutoff allows
    cannot earn its cost however good it is, so that is checked first and produces
    `revise`. Then the conclusive comparisons, **aggregated across both bases**:
    a stage that wins on one base and loses on the other has not earned its cost
    uniformly, and reporting it as `enable` because one base liked it is how a
    stage gets adopted on half the evidence. Mixed evidence is `revise`.

    Everything else — nothing executed, or every comparison inside the noise six
    cases can produce — is `defer`, and `defer` **retains the simpler policy**: the
    stage is off today and stays off, with the evidence that would settle it named.

    `defer`, not `retain`, because the ticket's word for the decision is the stage's
    verdict; naming the retained policy in `why` is what stops "defer" from reading
    as "later, probably on".
    """
    calls = stage.provider_calls()
    arm_calls = 1 + calls
    cost = {"provider_calls_per_case": arm_calls,
            "cutoff_provider_calls": cutoff_calls,
            "fits_cutoff": arm_calls <= cutoff_calls}
    if arm_calls > cutoff_calls:
        return StageVerdict(
            stage_id=stage.stage_id, policy=VerdictState.REVISE, earned=Earned.NO,
            why=(f"{arm_calls} provider calls per case (one base pass plus "
                 f"{calls} for {stage.stage_id}) against the registered "
                 f"max_provider_calls of {cutoff_calls}. The stage cannot run inside "
                 "the protocol it is being measured under, so its cost is unpayable "
                 "rather than merely unmet: no outcome of any size could justify it, "
                 "and the stage has to be revised to fit (a smaller panel, a cheaper "
                 "check, or a protocol version that raises the cutoff)."),
            follow_up=(
                f"a revised {stage.stage_id} whose call cost is at most "
                f"{cutoff_calls - 1} per case, re-ablated under the same cutoff; or a "
                f"version 2 of the protocol raising max_provider_calls to at least "
                f"{arm_calls} with the change and its reason recorded, which "
                "invalidates every result under version 1."),
            cost=cost)

    wins = [result for result in paired
            if result.conclusive and result.direction == result.left]
    losses = [result for result in paired
              if result.conclusive and result.direction == result.right]

    if wins and not losses:
        best = wins[0]
        return StageVerdict(
            stage_id=stage.stage_id, policy=VerdictState.ENABLE, earned=Earned.YES,
            why=(f"{best.because}. The stage's cost is paid for in a measured "
                 "outcome, on every base it was compared against, and the comparison "
                 "separates it from the model and the scaffolding by construction."),
            follow_up=None, cost=cost)
    if losses and not wins:
        worst = losses[0]
        return StageVerdict(
            stage_id=stage.stage_id, policy=VerdictState.REVISE, earned=Earned.NO,
            why=(f"{worst.because}. The stage cost {calls} call(s) per case and "
                 "bought no case the simpler arm did not already credit."),
            follow_up=(
                f"a revision of {stage.stage_id} that changes the outcome it claims "
                "to move, or a decision to keep it off; the measured effect is "
                "against it and repeating the run cannot make it positive."),
            cost=cost)
    if wins and losses:
        return StageVerdict(
            stage_id=stage.stage_id, policy=VerdictState.REVISE, earned=Earned.NO,
            why=("the stage is conclusive in opposite directions on different bases: "
                 + "; ".join(result.because for result in (*wins, *losses))
                 + ". A stage that earns its cost on one base and not the other has "
                 "not earned it, and adopting it on the favourable half is a decision "
                 "the evidence does not support."),
            follow_up=("a comparison that explains the split — the bases differ in "
                       "what they can be scored on, so the required evidence is a "
                       "case set where both bases are scored on the same cases and "
                       f"at least {resolvable_pairs()} discordant pairs separate "
                       "them."),
            cost=cost)

    # Inconclusive. The simpler policy stays, and the follow-up is the evidence
    # that would resolve it — phrased in the count `sign_test_p` demands.
    if not paired or all(result.scored == 0 for result in paired):
        why = (f"nothing was compared: no arm produced a draft for any case, so "
               f"{stage.stage_id} has no measurement at all against the simpler "
               "policy, and an unmeasured stage is not an earned one. The shipped "
               "configuration is unchanged: the stage stays registered and off.")
    else:
        why = ("; ".join(result.because for result in paired)
               + f". Nothing separates {stage.stage_id} from the simpler policy at "
               f"alpha {ALPHA}, so the simpler policy is retained: the stage stays "
               "registered and off.")
    return StageVerdict(
        stage_id=stage.stage_id, policy=VerdictState.DEFER, earned=Earned.UNPROVEN,
        why=why,
        follow_up=(
            f"a comparison with at least {resolvable_pairs()} discordant pairs of "
            f"adjudicated cases at alpha {ALPHA} — six scored cases resolve a "
            "unanimous 6-0 and nothing else, so the required evidence is more "
            "independently adjudicated development cases (a sealed set of at least "
            f"{resolvable_pairs()} being the honest form), scored through this same "
            "blinded path under protocol version 1."),
        cost=cost)



# --------------------------------------------------------------------------
# The field refusal
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class FieldClaim:
    """The field-performance state, recorded rather than footnoted.

    `available` is false in this repository and `state` says which refusal applies.
    There is no numeric field: a claim object that could hold a number when the
    state is blocked would be a claim object somebody eventually prints.
    """

    state: str
    available: bool
    sealed_cases: int
    fresh_sealed_cases: int
    reason: str

    def as_json(self) -> dict[str, Any]:
        return {
            "state": self.state, "available": self.available,
            "sealed_cases": self.sealed_cases,
            "fresh_sealed_cases": self.fresh_sealed_cases,
            "reason": self.reason,
            "claim": ("no field-performance claim is available; this ablation is a "
                      "development-case comparison and is labelled as one"
                      if not self.available else "available"),
        }


def field_claim(cases: Sequence[Mapping[str, Any]]) -> FieldClaim:
    """Ask M5.1's gate, and record the refusal instead of working around it."""
    measured = bs.field_performance(cases)
    try:
        measured.require()
    except bs.FieldPerformanceRefused as refusal:
        return FieldClaim(state=str(refusal.state), available=False,
                          sealed_cases=measured.sealed_cases,
                          fresh_sealed_cases=measured.fresh_sealed_cases,
                          reason=refusal.reason)
    return FieldClaim(state=str(measured.state), available=True,
                      sealed_cases=measured.sealed_cases,
                      fresh_sealed_cases=measured.fresh_sealed_cases,
                      reason=measured.reason)


# --------------------------------------------------------------------------
# The run
# --------------------------------------------------------------------------

@dataclass
class Ablation:
    """One ablation run: the matrix, the scores, the verdicts, the refusals."""

    corpus_id: str
    protocol_version: int
    snapshot_digest: str
    cutoff: dict[str, int]
    arms: tuple[AblationArm, ...]
    seal: Seal
    outputs: tuple[ArmOutput, ...]
    scores: tuple[BlindedScore, ...]
    credited: dict[str, dict[str, bool]]
    pairs: tuple[PairedResult, ...]
    verdicts: tuple[StageVerdict, ...]
    attributions: tuple[Attribution, ...]
    field: FieldClaim
    keys_present: int
    keys_absent: int
    blinding_audit: dict[str, Any] = field(default_factory=dict)
    #: How many scored cases needed `resolve_gold`'s fallback, and why. A report
    #: that hides this is crediting against a key it did not read.
    gold_fallbacks: int = 0
    gold_fallback_because: str = ""

    @property
    def executed(self) -> int:
        return sum(1 for output in self.outputs if output.executed)

    def claims(self) -> tuple[ProtocolClaim, ...]:
        """Every protocol claim this run is entitled to make. Refusals are dropped."""
        return tuple(attribution.claim()
                     for attribution in self.attributions if attribution.attributable)

    def refusals(self) -> tuple[Attribution, ...]:
        return tuple(attribution for attribution in self.attributions
                     if not attribution.attributable)

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "protocol_version": self.protocol_version,
            "corpus_id": self.corpus_id,
            "snapshot_digest": self.snapshot_digest,
            "cutoff": dict(self.cutoff),
            "alpha": ALPHA,
            "resolvable_pairs": resolvable_pairs(),
            "credit_min_run": CREDIT_MIN_RUN,
            "cost_model": {
                "chars_per_token": CHARS_PER_TOKEN,
                "output_tokens_per_call": OUTPUT_TOKENS_PER_CALL,
                "critical_restatement": list(CRITICAL_RESTATEMENT),
            },
            "stages": [stage.as_json() for stage in STAGES],
            "arms": [arm.as_json() for arm in self.arms],
            "seal": {"digest": self.seal.digest, "seed": self.seal.seed},
            "blinding": dict(self.blinding_audit),
            "execution": {
                "cells": len(self.outputs),
                "executed": self.executed,
                "not_executable": len(self.outputs) - self.executed,
                "because": (self.outputs[0].because if self.outputs else ""),
            },
            "scoring": {
                "scored_cases_with_a_key": self.keys_present,
                "cases_without_a_key": self.keys_absent,
                "blinded_scores": len(self.scores),
                "credited": sum(1 for score in self.scores if score.credited),
                "critical": sum(1 for score in self.scores if score.critical),
                "gold_id_fallback_cases": self.gold_fallbacks,
                "gold_id_fallback_because": self.gold_fallback_because,
            },
            "pairs": [result.as_json() for result in self.pairs],
            "verdicts": [verdict.as_json() for verdict in self.verdicts],
            "attribution": {
                "claims": [claim.as_json() for claim in self.claims()],
                "refused": [refusal.as_json() for refusal in self.refusals()],
            },
            "field_performance": self.field.as_json(),
        }

    def matrix(self) -> str:
        """A table where every cell is a credited count with its denominator.

        "3/6" and never "50%": a share over six scored cases and a share over sixty
        look identical in a table and mean very different things, and a reader of
        this table is deciding whether to turn a stage on.
        """
        width = max((len(arm.arm_id) for arm in self.arms), default=8) + 2
        lines: list[str] = []
        lines.append(f"{'arm':<{width}}{'form':<12}{'calls':>6}{'credit':>11}"
                     f"{'exec':>7}")
        lines.append("-" * (width + 36))
        for arm in self.arms:
            cell = self.credited.get(arm.arm_id) or {}
            executed = sum(1 for output in self.outputs
                           if output.arm_id == arm.arm_id and output.executed)
            credit = f"{sum(1 for value in cell.values() if value)}/{len(cell)}" \
                if cell else "not scored"
            lines.append(f"{arm.arm_id:<{width}}{arm.form:<12}"
                         f"{arm.provider_calls():>6}{credit:>11}{executed:>7}")
        return "\n".join(lines)


def _cells(arms: Sequence[AblationArm],
           cases: Sequence[Mapping[str, Any]]) -> list[tuple[AblationArm, Mapping[str, Any]]]:
    return [(arm, case) for arm in arms for case in cases]


def run_matrix(*,
               snapshot: Mapping[str, Any] | None = None,
               corpus: Mapping[str, Any] | None = None,
               executor: Executor | None = None,
               seed: str = "m5.6") -> Ablation:
    """Run the whole ablation: blind, execute, score blinded, open, judge.

    `executor` defaults to `ReplayExecutor`, which refuses every cell. The
    acceptance test passes a declared executor to exercise the rules that only fire
    when there is something to compare — the same shape M4.6 uses when it hands
    `decide()` a synthetic challenger.
    """
    snapshot = snapshot or json.loads(DEFAULT_SNAPSHOT.read_text(encoding="utf-8"))
    corpus = corpus or bs.load_corpus(DEFAULT_CORPUS)
    cases = list(snapshot["cases"])
    by_id = {str(case["case_id"]): case for case in cases}
    run_executor = executor or ReplayExecutor()

    arms = registered_arms()
    blinded, seal = blind(arms, seed=seed)

    outputs: list[ArmOutput] = []
    drafts: list[BlindedDraft] = []
    for arm in arms:
        for case in cases:
            output = run_executor(arm, case)
            outputs.append(output)
            if output.executed and output.text.strip():
                drafts.append(BlindedDraft(
                    blinded_id=_label_for(seal, arm.arm_id),
                    case_id=str(case["case_id"]), text=output.text))

    keys = keys_from_corpus(corpus)
    audit = bs.blinding_audit(
        [draft.as_json() for draft in drafts],
        arm_ids=[arm.arm_id for arm in arms],
        model_ids=sorted({arm.identity.model_id for arm in arms}),
        cases=cases)
    audit.require_clean()

    scores = score_blinded(drafts, keys, by_id)
    opened = open_seal(scores, seal, expected_digest=seal.digest)

    credited: dict[str, dict[str, bool]] = {}
    for arm in arms:
        row: dict[str, bool] = {}
        for score in opened.get(arm.arm_id, []):
            # Only a case with an adjudicated key is a scored case. A fixture
            # carried without its supplier's key would otherwise sit in the
            # denominator as a shared tie for every arm, which inflates the
            # denominator and dilutes every difference.
            if score.state is ScoringState.UNSCORED_NO_DEVELOPMENT_KEY:
                continue
            row[score.case_id] = score.credited
        credited[arm.arm_id] = row

    baseline_ids = [arm.arm_id for arm in arms if arm.form == "baseline"]
    comparisons: list[PairedResult] = []
    for arm in arms:
        if arm.form == "baseline":
            continue
        base = arm.base_id
        comparisons.append(pair(arm.arm_id, base, credited))

    by_stage: dict[str, list[PairedResult]] = {}
    for arm in arms:
        for stage in arm.stages:
            base = arm.base_id
            by_stage.setdefault(stage, []).append(pair(arm.arm_id, base, credited))

    cutoff_calls = int((snapshot.get("cutoff") or bs.CUTOFF)["max_provider_calls"])
    verdicts = tuple(
        verdict_for(STAGE_BY_ID[stage_id], cutoff_calls=cutoff_calls,
                    paired=by_stage.get(stage_id, []))
        for stage_id in STAGE_ORDER)

    attributions: list[Attribution] = []
    for arm in arms:
        if arm.form != "baseline":
            attributions.append(attribute(arm, arm_by_id(arm.base_id)))
    for left in baseline_ids:
        for right in baseline_ids:
            if left < right:
                attributions.append(attribute(arm_by_id(left), arm_by_id(right)))
    # Two baselines are compared once, in one direction, and both directions of a
    # cross-base pair would report the same confound twice.

    keys_present = sum(1 for key in keys.values() if key.present)
    fallbacks = [resolve_gold(key, by_id[case_id])
                 for case_id, key in sorted(keys.items())
                 if key.present and case_id in by_id]
    fallback_count = sum(1 for resolution in fallbacks if resolution.fallback)
    return Ablation(
        corpus_id=str(snapshot["corpus_id"]),
        protocol_version=int(snapshot["protocol_version"]),
        snapshot_digest=str(snapshot["digest"]),
        cutoff=dict(snapshot.get("cutoff") or bs.CUTOFF),
        arms=arms, seal=seal, outputs=tuple(outputs), scores=scores,
        credited=credited, pairs=tuple(comparisons), verdicts=verdicts,
        attributions=tuple(attributions),
        field=field_claim(corpus.get("cases") or []),
        keys_present=keys_present, keys_absent=len(keys) - keys_present,
        blinding_audit=audit.as_json(),
        gold_fallbacks=fallback_count,
        gold_fallback_because=(
            f"{fallback_count} of {keys_present} adjudicated cases name gold ids that "
            "do not match a carried document; the Accounting packet's gold ids are "
            "passage keys (H-PENDING, ...) while its runtime documents are source "
            "keys (S-LOG, ...). Those cases are scored against their own documents "
            "and the substitution is recorded rather than silent."
            if fallback_count else
            "every adjudicated case's gold ids resolve to a carried document"),
    )


def _label_for(seal: Seal, arm_id: str) -> str:
    for label, mapped in seal.by_blinded.items():
        if mapped == arm_id:
            return label
    raise BlindingBroken(f"{arm_id!r} has no blinded label in this seal")


def _dominant_base(comparisons: Sequence[PairedResult]) -> str:
    """The base most of a stage's comparisons ran on, for the verdict's sentence."""
    counts: dict[str, int] = {}
    for result in comparisons:
        counts[result.right] = counts.get(result.right, 0) + 1
    if not counts:
        return bs.ARMS[0].arm_id
    return sorted(counts.items(), key=lambda item: (-item[1], item[0]))[0][0]


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--json", action="store_true",
                        help="emit the whole report as JSON")
    args = parser.parse_args(argv)

    run = run_matrix()
    report = run.as_json()
    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True))
        return 0

    print(f"corpus {run.corpus_id}: {len(run.arms)} arms, "
          f"{report['execution']['cells']} cells, "
          f"{run.executed} executed")
    print(f"  keys: {run.keys_present} cases adjudicated, "
          f"{run.keys_absent} carried without a key")
    print(f"  resolvability: {resolvable_pairs()} discordant pairs at alpha {ALPHA}")
    print()
    print(run.matrix())
    print()
    for verdict in run.verdicts:
        print(f"  {verdict.stage_id:<10} {verdict.policy!s:<8} "
              f"earned={verdict.earned!s:<9} {verdict.why.splitlines()[0][:150]}")
    print()
    print(f"  attributions attributable: {len(run.claims())}, "
          f"refused: {len(run.refusals())}")
    print(f"  field performance: {run.field.state} - {run.field.reason}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
