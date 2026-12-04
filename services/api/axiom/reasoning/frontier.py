"""M5.2 — turn a reasoning operator into a frontier proposal, or refuse it by name.

What a frontier item is
-----------------------

Not a topic. A frontier item says four things and refuses to exist without them:

* **which claim revision** it is about (`Target`), because a question about a
  claim is a question about *that* revision — an answer that arrives after the
  claim moved is answering an older question;
* **which decision** learning could change (`Decision`), with the actions
  actually on the table;
* **the rival outcomes** that decision is between, each naming the finding that
  would produce it and the observation that would establish the finding;
* **whether the evidence can be had**, and separately **whether we are allowed to
  get it** (`EvidenceNeed`).

If a proposal cannot say "if we learn X we do A, if we learn Y we do B", it is
not a frontier item and `Frontier.propose()` rejects it with a typed reason.

The three decisions this module makes, in order
-----------------------------------------------

1. **Does it change a decision, or teach anything?** Every rival must select an
   option, and at least two rivals must select *different* options — otherwise
   no finding could flip the choice and the proposal is `rejected_no_decision_value`.
   At least two rivals must also predict *different observations* — otherwise no
   evidence could separate them and it is `rejected_no_learning_value`. Both are
   terminal states with the reason recorded; neither is a low rank.
2. **Is it a restatement of something already open?** A registered three-channel
   measure compares the question against every open item. A hit is
   `duplicate`, with the measurement attached so a reader can argue with it.
3. **Can it be pursued?** Evidence declared unobtainable blocks it on evidence;
   authority declared missing blocks it on authority. The two are different
   fields and different states, because "we cannot get this" and "we are not
   permitted to get this" have different remedies. Either one is recorded and
   visible, never dropped.

Only `active` is in the active queue. `active_queue()` filters on the state and
`inactive()` returns everything else *with its reason*, so a rejected or blocked
proposal cannot be mistaken for one that merely ranked low.

Pins
----

A pin is a person saying "keep this", and it outranks every automatic rule:

* a **frontier pin** keeps a question in the queue. A pinned proposal is never
  demoted for being a duplicate — the duplicate finding is recorded next to it
  instead (`duplicate_of` plus `similarity`), because deleting a question
  somebody pinned is the one thing a pin exists to prevent;
* a **node pin** holds a node fixed. A proposal whose decision would rewrite a
  pinned node is `rejected_pinned_target`: the person has said that claim is not
  on the table, so a question aimed at changing it is out of the active queue.

Pins are recorded objects (`Pin`), carried on the item and held by the frontier,
and `propose()` never removes one. Nothing in this repository represented pins
before M5.2; this is the minimum that makes "preserve user pins" testable, and
it is honest about being a representation rather than a UI.

The similarity measure, and why it is these numbers
---------------------------------------------------

M5.1 registered a three-channel measure for *case* text: content-token
containment, a shared-number fingerprint, and 5-gram shingle Jaccard. Reused
verbatim on questions it fails, and that is measured rather than assumed: a real
paraphrase of the Accounting open question ("Who has the authority to declare a
client packet complete, and what proof establishes that the missing signed
schedule was uploaded?") scores containment 0.69 and 5-gram Jaccard 0.30 — under
every M5.1 threshold — because a question is short, carries almost no numbers,
and a paraphrase replaces the words that carry the overlap. The number
fingerprint is not merely weak here, it is empty: a question about a claim
carries no figures at all, so that channel contributes nothing.

So this module registers a measure for question scale, with the same discipline
(three channels, ORed, predeclared thresholds, every firing branch naming
itself):

* **word containment** — `|A ∩ B| / min(|A|,|B|)` over stemmed content tokens.
  Stemming is the one addition to M5.1's tokeniser: "uploaded"/"upload",
  "declares"/"declare" are one word for this purpose, and without it a
  paraphrase loses overlap it should keep. Threshold **0.85**: this is a
  *near-copy* channel, not the paraphrase channel. Measured, nine paraphrases
  reach 0.455–0.700 and the worst unrelated pair reaches 0.500, so nothing else
  could be true of it at this scale.
* **concept containment** — containment over a *registered concept lexicon*.
  This is the channel that sees synonymy: "who decides", "whose call" and
  "authorised to sign off" are one concept, so a paraphrase that swaps them keeps
  its overlap where a word channel loses it. Threshold **0.85 with at least 3
  shared concepts AND word containment ≥ 0.30**. All three conditions are
  needed and each is measured: two questions that merely share a topic reach
  concept containment 1.00 with 3 shared concepts (the lexicon is coarse by
  design, because it is a synonym list and not an ontology), and the word floor
  is what separates them — the closest such pair sits at word 0.25 while the
  worst paraphrase sits at 0.455.
* **4-character shingle Jaccard** over the normalised question. 4 rather than 5
  because a question is ~100 characters and a 5-gram set is too sparse to
  register a reworded sentence. Threshold **0.30**: measured, the nine
  paraphrases reach 0.171–0.393 and no unrelated pair exceeds 0.174, so this is
  the other near-copy channel — it catches the restatement the word channel
  misses, and it is why the OR matters.

The channels are ORed and deliberately not averaged, for M5.1's reason: an
average lets a strong verbatim overlap excuse a missing concept match.

Measured separation, reproducible from `test_m5_2.py`'s probe over 9 paraphrases
and 250 negative pairs (5 distinct in-packet questions, 19 unrelated questions,
and all pairs among them):

| channel | paraphrase range | worst negative |
| --- | --- | --- |
| word containment | 0.455 – 0.700 | 0.500 |
| concept containment | 1.00 | 1.00 |
| shared concepts | 4 | 2 |
| 4-character Jaccard | 0.171 – 0.393 | 0.174 |

Nine of nine paraphrases are caught and none of the 250 negatives fires, and that
result depends on the conjunction, not on any single column: concept containment
alone is 1.00 on both sides of the table.

Proof by reversion
------------------

Each mechanism below was edited out of this module and the named test re-run. The
message is the real assertion failure from that run, not a paraphrase.

| mechanism removed | test that must fail | the failure it produced |
| --- | --- | --- |
| `similarity()` always returns `duplicate=False` | `test_a_paraphrase_of_the_open_question_is_deduplicated` | `the paraphrase did not register as a duplicate of the open question: {... 'duplicate': False, 'because': 'reversion: measure disabled'}` |
| the concept channel is emptied (`frozenset()`) | `test_the_duplicate_survives_when_the_concept_channel_is_removed` | `the registered measure did not catch this paraphrase. Its word containment is 0.50 and its 4-character jaccard 0.19, both under their thresholds, so only the concept channel can be responsible` |
| the concept channel's word floor is removed | `test_the_word_floor_stops_the_concept_channel_overfiring` | `a shared topic was treated as a shared question` |
| `decision_value()` always reports a fork | `test_a_question_that_cannot_flip_a_decision_is_rejected` | `1 options are reachable: retrospective -> Cite the note as a retrospective recollection.` |
| `learning_value()` always reports discriminable rivals | `test_a_question_that_cannot_teach_anything_is_rejected` | `1 distinct observations would discriminate the rivals` |
| the evidence gate is removed | `test_missing_evidence_is_recorded_and_visible` | `2 options are reachable: chase -> ...; close -> ...` (the item went active) |
| the authority gate is removed | `test_missing_authority_is_recorded_and_visible` | `2 options are reachable: real_check -> ...; unverified_link -> ...` (the item went active) |
| pins are ignored on admission | `test_a_pinned_duplicate_is_kept_and_the_finding_is_recorded` | `restates challenge.9d3e6a1c.r2...: concept containment 1.00 >= 0.85 ...` (the pinned item was deleted as a duplicate) |
| the node-pin gate is removed | `test_a_pinned_node_takes_its_claim_off_the_table` | `3 options are reachable: keep_checks -> ...; replace_now -> ...; reversible_trial -> ...` |
| the operator activation is never checked | `test_a_proposal_from_an_operator_that_does_not_apply_is_refused` | `Failed: DID NOT RAISE <class 'Exception'>` |
| the operator's evidence requirement is not enforced | `test_an_operator_whose_evidence_requirement_is_skipped_is_refused` | `Failed: DID NOT RAISE <class 'Exception'>` |
| a registered operator's fixture path is broken | `test_every_operator_declares_a_fixture_that_exists_and_scores_it` | `decompose: evals/cases/accounting/operators/absent.json is missing` |

The converse is proven for the dedupe channel and matters most:
`test_removing_the_concept_channel_loses_five_of_nine_paraphrases` requires that
exactly five of the nine paraphrases stop being duplicates when that channel is
emptied — so the channel is neither dead weight (it would catch none) nor
redundant (it would catch only what another channel already caught).
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, Iterable, Sequence

from ..domain.errors import invalid_operation
from . import operators
from .operators import EPISTEMIC, EvidenceKind

SCHEMA_VERSION = 1

#: Registered similarity constants. Changing one is a protocol change: they are
#: restated in `test_m5_2.py` as literals, so moving a threshold to make a
#: duplicate pass takes three coordinated edits.
DUPLICATE_WORD_CONTAINMENT = 0.85
DUPLICATE_CONCEPT_CONTAINMENT = 0.85
DUPLICATE_SHARED_CONCEPTS = 3
DUPLICATE_CONCEPT_WORD_FLOOR = 0.30
DUPLICATE_SHINGLE_K = 4
DUPLICATE_SHINGLE_JACCARD = 0.30

#: The registered measure, as a record. Emitted and asserted so a result can be
#: tied to the thresholds that produced it.
SIMILARITY: dict[str, Any] = {
    "word_containment": DUPLICATE_WORD_CONTAINMENT,
    "concept_containment": DUPLICATE_CONCEPT_CONTAINMENT,
    "shared_concepts": DUPLICATE_SHARED_CONCEPTS,
    "concept_word_floor": DUPLICATE_CONCEPT_WORD_FLOOR,
    "shingle_k": DUPLICATE_SHINGLE_K,
    "shingle_jaccard": DUPLICATE_SHINGLE_JACCARD,
}

STOPWORDS: frozenset[str] = frozenset("""
a an the and or but if then than that this these those of in on at to for from by
with without as is are was were be been being it its it's their there here we you
they he she i not no nor so such can could may might must shall should will would
do does did done has have had into over under about after before between during
each other same more most less least own only also just both few many some any all
very much too which who whom whose what when where why how
""".split())

_TOKEN = re.compile(r"[a-z0-9]+")

#: Suffixes folded before the word channel compares. Ordered longest first so
#: "ations" is tried before "s". Only applied when at least three characters
#: survive, so "cases" folds to "case" and "is" is left alone.
_SUFFIXES: tuple[str, ...] = (
    "ations", "ation", "ings", "ing", "ers", "er", "ies", "ied", "es", "ed", "s",
)

#: The concept lexicon. One bin per concept; members are surface forms a
#: paraphrase substitutes for one another. Scoped to questions about evidence,
#: decisions and the material in this repository, deliberately small, and
#: reviewed as data: a bin that is too broad makes unrelated questions look
#: alike (measured — "decision" in a "who decides" bin put a pricing question and
#: a completeness question in the same class), and a bin that is too narrow
#: cannot catch the substitution it exists for.
#:
#: Matching is on word boundaries over the normalised, apostrophe-stripped
#: question, so "complete" does not fire inside "completed" by accident and
#: "sign off" does not fire inside "sign offers".
CONCEPTS: dict[str, tuple[str, ...]] = {
    "decision_authority": (
        "who decides", "who decided", "decides", "decide", "whose call",
        "whose decision", "who determines", "determines", "who says so",
        "who signs off", "signs off", "sign off", "authorised", "authorized",
        "authorises", "authorizes", "authority", "allowed to", "permitted",
        "entitled", "may mark", "may declare", "responsible", "accountable",
        "empowered", "has the power",
    ),
    "completeness": (
        "packet complete", "packet is complete", "completeness", "complete",
        "completed", "finished", "done", "closed", "signed off",
    ),
    "signed_schedule": (
        "signed schedule", "schedule", "signed", "signature", "attachment",
        "signed document",
    ),
    "arrival": (
        "uploaded", "upload", "arrived", "arrive", "received", "receive",
        "sent", "send", "supplied", "supply", "came in", "came through",
        "delivered", "submitted", "on file", "ever came", "ever sent",
        "ever uploaded", "ever arrived", "ever supplied", "ever received",
    ),
    "exception_time": (
        "rescue", "rescues", "reviewer minutes", "exception handling",
        "extra minutes", "handling time", "rework", "rework time", "exception",
        "exceptions",
    ),
    "labor_minutes": (
        "labor", "labour", "minutes", "desk minutes", "time recorded",
        "recorded time", "hours",
    ),
    "demand": (
        "demand", "commercial demand", "customer volume", "market demand",
        "real demand",
    ),
    "pricing_economics": (
        "price", "priced", "fee", "fees", "paid", "pay", "cost", "costs",
        "charge", "unit cost", "break-even", "contribution", "margin",
        "revenue", "amount left", "profit",
    ),
    "batch_units": ("batch", "units", "batch size", "quantity"),
    "replace_checks": (
        "replace", "replacement", "remove", "drop", "automate", "eliminate",
        "retire", "withdraw",
    ),
    "checklist_form": ("checklist", "label", "form", "template"),
    "packet_count": (
        "how many packets", "count", "counted", "recount", "number of packets",
    ),
    "rival_explanation": (
        "competing explanation", "rival", "alternative account",
        "other explanation", "distinguish", "differentiate", "tell apart",
        "two explanations", "second explanation",
    ),
}

_CONCEPT_PATTERNS: dict[str, tuple[re.Pattern[str], ...]] = {
    name: tuple(re.compile(r"(?<![a-z0-9])" + re.escape(form) + r"(?![a-z0-9])")
                for form in forms)
    for name, forms in CONCEPTS.items()
}


# --------------------------------------------------------------------------
# Errors and states
# --------------------------------------------------------------------------

class FrontierRefused(RuntimeError):
    """A proposal that cannot honestly become a frontier item."""


class FrontierState(StrEnum):
    """The only states a proposal can be in.

    `ACTIVE` is the only one the active queue carries. The rest are recorded with
    a reason: a blocked item is waiting on something nameable, a rejected item is
    out on purpose, and a duplicate is a restatement of something already open.
    """

    ACTIVE = "active"
    BLOCKED_MISSING_EVIDENCE = "blocked_missing_evidence"
    BLOCKED_MISSING_AUTHORITY = "blocked_missing_authority"
    REJECTED_NO_DECISION_VALUE = "rejected_no_decision_value"
    REJECTED_NO_LEARNING_VALUE = "rejected_no_learning_value"
    REJECTED_PINNED_TARGET = "rejected_pinned_target"
    DUPLICATE = "duplicate"


#: The states the active queue carries. One value, and the queue filters on it.
ACTIVE_STATES: frozenset[FrontierState] = frozenset({FrontierState.ACTIVE})

#: Everything else, in the order `inactive()` sorts by: out-of-scope first, then
#: duplicates, then the two blocked states.
INACTIVE_STATES: tuple[FrontierState, ...] = (
    FrontierState.REJECTED_NO_DECISION_VALUE,
    FrontierState.REJECTED_NO_LEARNING_VALUE,
    FrontierState.REJECTED_PINNED_TARGET,
    FrontierState.DUPLICATE,
    FrontierState.BLOCKED_MISSING_AUTHORITY,
    FrontierState.BLOCKED_MISSING_EVIDENCE,
)

#: Why each inactive state is inactive. A reader gets a sentence, not an enum.
STATE_EXPLANATION: dict[FrontierState, str] = {
    FrontierState.ACTIVE: "in the active queue",
    FrontierState.BLOCKED_MISSING_EVIDENCE:
        "waiting on evidence that is unobtainable or not yet known to exist",
    FrontierState.BLOCKED_MISSING_AUTHORITY:
        "waiting on permission: the evidence may exist and we may not be allowed it",
    FrontierState.REJECTED_NO_DECISION_VALUE:
        "every rival selects the same action, so no finding could flip a decision",
    FrontierState.REJECTED_NO_LEARNING_VALUE:
        "every rival predicts the same observation, so no evidence could tell them apart",
    FrontierState.REJECTED_PINNED_TARGET:
        "the target node is pinned, so its claim is not on the table",
    FrontierState.DUPLICATE: "restates an open question",
}


# --------------------------------------------------------------------------
# Text normalisation and the registered measure
# --------------------------------------------------------------------------

def normalise(text: str) -> str:
    """Fold typographic differences that change bytes and not meaning."""
    folded = unicodedata.normalize("NFKC", text)
    for source, target in (("\u2019", "'"), ("\u2018", "'"),
                           ("\u201c", '"'), ("\u201d", '"')):
        folded = folded.replace(source, target)
    folded = re.sub(r"\s+", " ", folded).strip().lower()
    return re.sub(r"['\u2019]", "", folded)


def content_tokens(text: str) -> list[str]:
    return [word for word in _TOKEN.findall(normalise(text))
            if word not in STOPWORDS and len(word) > 1]


def stem(word: str) -> str:
    for suffix in _SUFFIXES:
        if len(word) > len(suffix) + 3 and word.endswith(suffix):
            return word[:-len(suffix)]
    return word


def stemmed_tokens(text: str) -> list[str]:
    return [stem(word) for word in content_tokens(text)]


def concepts_in(text: str) -> frozenset[str]:
    """Concept bins a question mentions. The channel that sees synonymy."""
    padded = " " + normalise(text) + " "
    return frozenset(
        name for name, patterns in _CONCEPT_PATTERNS.items()
        if any(pattern.search(padded) for pattern in patterns))


def shingles(text: str, size: int = DUPLICATE_SHINGLE_K) -> set[str]:
    flat = re.sub(r"[^a-z0-9]", "", normalise(text))
    if len(flat) < size:
        return {flat} if flat else set()
    return {flat[index:index + size] for index in range(len(flat) - size + 1)}


def containment(left: Iterable[str] | set[str],
                right: Iterable[str] | set[str]) -> float:
    a, b = set(left), set(right)
    if not a or not b:
        return 0.0
    return len(a & b) / min(len(a), len(b))


def jaccard(left: set[str], right: set[str]) -> float:
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


@dataclass(frozen=True)
class Similarity:
    """One pair's measurements, so a duplicate finding can be argued with."""

    word_containment: float
    concept_containment: float
    shared_concepts: int
    shingle_jaccard: float
    duplicate: bool
    because: str

    def as_json(self) -> dict[str, Any]:
        return {
            "word_containment": round(self.word_containment, 4),
            "concept_containment": round(self.concept_containment, 4),
            "shared_concepts": self.shared_concepts,
            "shingle_jaccard": round(self.shingle_jaccard, 4),
            "duplicate": self.duplicate,
            "because": self.because,
        }


def similarity(left: str, right: str) -> Similarity:
    """The registered measure. Every firing branch names itself in `because`.

    The channels are ORed and not averaged: an average lets a near-verbatim word
    overlap excuse a missing concept match, which is exactly the pair the measure
    exists to catch (a copy and a paraphrase are both duplicates, for different
    reasons).
    """
    words = containment(stemmed_tokens(left), stemmed_tokens(right))
    left_concepts, right_concepts = concepts_in(left), concepts_in(right)
    concept_score = containment(left_concepts, right_concepts)
    shared = len(left_concepts & right_concepts)
    grams = jaccard(shingles(left), shingles(right))

    reasons: list[str] = []
    if words >= DUPLICATE_WORD_CONTAINMENT:
        reasons.append(f"word containment {words:.2f} >= {DUPLICATE_WORD_CONTAINMENT}")
    if (concept_score >= DUPLICATE_CONCEPT_CONTAINMENT
            and shared >= DUPLICATE_SHARED_CONCEPTS
            and words >= DUPLICATE_CONCEPT_WORD_FLOOR):
        reasons.append(
            f"concept containment {concept_score:.2f} >= "
            f"{DUPLICATE_CONCEPT_CONTAINMENT} with {shared} shared concepts >= "
            f"{DUPLICATE_SHARED_CONCEPTS} and word containment {words:.2f} >= "
            f"{DUPLICATE_CONCEPT_WORD_FLOOR}")
    if grams >= DUPLICATE_SHINGLE_JACCARD:
        reasons.append(
            f"{DUPLICATE_SHINGLE_K}-character jaccard {grams:.2f} >= "
            f"{DUPLICATE_SHINGLE_JACCARD}")
    return Similarity(words, concept_score, shared, grams, bool(reasons),
                      "; ".join(reasons) or "no registered channel fired")


def digest_of(value: Any) -> str:
    blob = repr(value).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()


# --------------------------------------------------------------------------
# Inputs: the proposal an operator produces
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Target:
    """The claim revision a proposal is about.

    `revision` is a real object revision, not a label: the frontier never targets
    a node in general, because "the claim" changes meaning when the node moves.
    """

    notebook_id: str
    branch_id: str
    node_id: str
    revision: int
    claim: str
    epistemic_status: str = "unknown"

    def __post_init__(self) -> None:
        for name in ("notebook_id", "branch_id", "node_id"):
            if not str(getattr(self, name)).strip():
                raise invalid_operation(
                    f"a frontier target needs a {name}; a question about no "
                    "notebook, branch or node is a question about nothing")
        if not isinstance(self.revision, int) or self.revision < 1:
            raise invalid_operation(
                f"a frontier target needs a revision >= 1; got {self.revision!r}. "
                "A claim is targeted at the revision it was read at, so an answer "
                "that arrives after the claim moved is visibly an answer to an "
                "older question.")
        if not self.claim.strip():
            raise invalid_operation("a frontier target needs the claim's text")
        if self.epistemic_status not in EPISTEMIC:
            raise invalid_operation(
                f"unknown epistemic status {self.epistemic_status!r}")

    def as_json(self) -> dict[str, Any]:
        return {
            "notebook_id": self.notebook_id,
            "branch_id": self.branch_id,
            "node_id": self.node_id,
            "revision": self.revision,
            "claim": self.claim,
            "epistemic_status": self.epistemic_status,
        }


@dataclass(frozen=True)
class DecisionOption:
    option_id: str
    action: str


@dataclass(frozen=True)
class Decision:
    """The decision learning could change.

    `options` is the set of actions available. A decision with one option is not
    a decision, and is refused rather than recorded as one.
    """

    decision_id: str
    statement: str
    options: tuple[DecisionOption, ...]
    reversible: bool

    def __post_init__(self) -> None:
        if len(self.options) < 2:
            raise invalid_operation(
                f"decision {self.decision_id!r} offers {len(self.options)} "
                "option(s); a decision is a choice between at least two actions, "
                "and a question that could change nothing is not a frontier item")
        ids = [option.option_id for option in self.options]
        if len(set(ids)) != len(ids):
            raise invalid_operation(
                f"decision {self.decision_id!r} repeats an option id: {ids}")
        for option in self.options:
            if not option.action.strip():
                raise invalid_operation(
                    f"option {option.option_id!r} states no action; an option "
                    "nobody can do cannot be selected by evidence")

    def option_ids(self) -> frozenset[str]:
        return frozenset(option.option_id for option in self.options)

    def as_json(self) -> dict[str, Any]:
        return {
            "decision_id": self.decision_id,
            "statement": self.statement,
            "options": [{"option_id": option.option_id, "action": option.action}
                        for option in self.options],
            "reversible": self.reversible,
        }


@dataclass(frozen=True)
class RivalOutcome:
    """One side of the fork: what we would learn, and what we would then do."""

    outcome_id: str
    if_learned: str
    then_option: str
    observation: str

    def __post_init__(self) -> None:
        for name in ("if_learned", "observation"):
            if len(str(getattr(self, name)).strip()) < 8:
                raise invalid_operation(
                    f"rival {self.outcome_id!r} has a {name} short enough to be "
                    "a placeholder; a rival must state a finding and the "
                    "observation that would produce it")

    def as_json(self) -> dict[str, Any]:
        return {
            "outcome_id": self.outcome_id,
            "if_learned": self.if_learned,
            "then_option": self.then_option,
            "observation": self.observation,
        }


@dataclass(frozen=True)
class Prerequisite:
    statement: str
    satisfied: bool
    ref: str | None = None

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"statement": self.statement,
                                  "satisfied": self.satisfied}
        if self.ref:
            payload["ref"] = self.ref
        return payload


@dataclass(frozen=True)
class EvidenceNeed:
    """One thing the question needs, and the two independent reasons it may fail.

    `obtainable` is about the world; `authority` is about permission. They are
    kept apart because a proposal can be blocked by either, or both, and the
    queue says which.
    """

    need_id: str
    kind: EvidenceKind
    statement: str
    source: str
    obtainable: str = "unknown"
    authority: str = "unknown"
    authority_ref: str | None = None
    note: str | None = None

    OBTAINABLE: tuple[str, ...] = ("yes", "no", "unknown")
    AUTHORITY: tuple[str, ...] = ("held", "missing", "unknown")

    def __post_init__(self) -> None:
        if self.obtainable not in self.OBTAINABLE:
            raise invalid_operation(
                f"evidence need {self.need_id!r}: obtainable must be one of "
                f"{self.OBTAINABLE}; got {self.obtainable!r}")
        if self.authority not in self.AUTHORITY:
            raise invalid_operation(
                f"evidence need {self.need_id!r}: authority must be one of "
                f"{self.AUTHORITY}; got {self.authority!r}")
        if not str(self.source).strip():
            raise invalid_operation(
                f"evidence need {self.need_id!r} names no source; the ticket's "
                "word is a *feasible* evidence source, and a need with nowhere "
                "to get it from is a wish")

    @property
    def evidence_blocked(self) -> bool:
        return self.obtainable != "yes"

    @property
    def authority_blocked(self) -> bool:
        return self.authority != "held"

    def blockages(self) -> list[dict[str, str]]:
        """Every specific failure this need carries, as named blockages.

        Both failures can be present at once, and both are emitted: collapsing
        them into one flag is the mistake this ticket exists to prevent.
        """
        found: list[dict[str, str]] = []
        if self.obtainable == "no":
            found.append({
                "need_id": self.need_id, "failure": "evidence_unobtainable",
                "detail": (f"{self.statement} cannot be got from {self.source}; "
                           "the question has to route around it or wait for the "
                           "record to exist")})
        elif self.obtainable == "unknown":
            found.append({
                "need_id": self.need_id, "failure": "evidence_unverified",
                "detail": (f"whether {self.statement} can be got from "
                           f"{self.source} is not established")})
        if self.authority == "missing":
            found.append({
                "need_id": self.need_id, "failure": "authority_missing",
                "detail": (f"permission to obtain {self.statement} from "
                           f"{self.source} is not held"
                           + (f"; {self.authority_ref}" if self.authority_ref
                              else ""))})
        elif self.authority == "unknown":
            found.append({
                "need_id": self.need_id, "failure": "authority_unknown",
                "detail": (f"whether we may obtain {self.statement} from "
                           f"{self.source} has not been established")})
        return found

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "need_id": self.need_id,
            "kind": str(self.kind),
            "statement": self.statement,
            "source": self.source,
            "obtainable": self.obtainable,
            "authority": self.authority,
        }
        if self.authority_ref:
            payload["authority_ref"] = self.authority_ref
        if self.note:
            payload["note"] = self.note
        return payload


@dataclass(frozen=True)
class Effort:
    estimate_hours: float
    basis: str
    cheapest_first_step: str

    def __post_init__(self) -> None:
        if not 0 <= self.estimate_hours <= 400:
            raise invalid_operation(
                f"effort estimate {self.estimate_hours} is outside 0..400 hours")
        if len(self.basis.strip()) < 8:
            raise invalid_operation(
                "an effort estimate needs a basis; a number with no basis is a "
                "number somebody liked")
        if len(self.cheapest_first_step.strip()) < 8:
            raise invalid_operation(
                "an effort estimate needs a cheapest first step; a question "
                "whose only first step costs the whole estimate will not be "
                "started")

    def as_json(self) -> dict[str, Any]:
        return {
            "estimate_hours": self.estimate_hours,
            "basis": self.basis,
            "cheapest_first_step": self.cheapest_first_step,
        }


@dataclass(frozen=True)
class Pin:
    """A person saying "keep this".

    `target_kind` distinguishes a question kept in the queue from a node held
    fixed; the two pin different things and have different consequences.
    """

    target_kind: str
    target_id: str
    pinned_by: str
    reason: str

    KINDS: tuple[str, ...] = ("frontier", "node")

    def __post_init__(self) -> None:
        if self.target_kind not in self.KINDS:
            raise invalid_operation(
                f"pin target_kind must be one of {self.KINDS}; got "
                f"{self.target_kind!r}")
        if not self.target_id.strip() or not self.pinned_by.strip() \
                or not self.reason.strip():
            raise invalid_operation(
                "a pin needs a target, a name and a reason; a pin with no name "
                "is an automatic rule wearing a person's authority")

    def as_json(self) -> dict[str, Any]:
        return {
            "target_kind": self.target_kind,
            "target_id": self.target_id,
            "pinned_by": self.pinned_by,
            "reason": self.reason,
        }


@dataclass(frozen=True)
class Proposal:
    """What an operator hands the frontier, before any decision is made about it.

    Structurally complete by construction: every field a frontier item needs is
    required here, so a proposal that reaches `Frontier.propose()` is at least a
    well-formed question. Whether it earns a place in the queue is the frontier's
    decision, not the builder's.
    """

    question: str
    operator_id: str
    target: Target
    objective: str
    decision: Decision
    rival_outcomes: tuple[RivalOutcome, ...]
    evidence_needs: tuple[EvidenceNeed, ...]
    effort: Effort
    reopen_condition: str
    prerequisites: tuple[Prerequisite, ...] = ()
    pins: tuple[Pin, ...] = ()

    def __post_init__(self) -> None:
        if len(self.question.strip()) < 12:
            raise invalid_operation(
                "a frontier question must be a question; "
                f"{self.question!r} is a topic")
        if len(self.objective.strip()) < 12:
            raise invalid_operation(
                "a frontier proposal must state its objective; a question aimed "
                "at nothing is still nothing")
        if len(self.reopen_condition.strip()) < 12:
            raise invalid_operation(
                "a frontier proposal must state what would reopen it; a settled "
                "answer with no reopen condition is a decision nobody revisits")
        if len(self.rival_outcomes) < 2:
            raise invalid_operation(
                f"a frontier proposal needs at least two rival outcomes; got "
                f"{len(self.rival_outcomes)}. One rival is a statement, not a fork.")
        if not self.evidence_needs:
            raise invalid_operation(
                "a frontier proposal must declare the evidence it needs; a "
                "question that needs nothing can be answered from the question")
        # An unregistered operator is refused here rather than downstream: the
        # registry is the only source of ids and every id it holds declares the
        # evidence a proposal from it must carry.
        operator = operators.get(self.operator_id)
        offered = {str(need.kind) for need in self.evidence_needs}
        missing = sorted(str(kind) for kind in operator.evidence_required
                         if str(kind) not in offered)
        if missing:
            raise invalid_operation(
                f"operator {self.operator_id} requires {missing} and the proposal "
                "declares no evidence need of that kind; an operator's evidence "
                "requirement is part of its registration, so a proposal that "
                "skips it is not a proposal from that operator")
        for rival in self.rival_outcomes:
            if rival.then_option not in self.decision.option_ids():
                raise invalid_operation(
                    f"rival {rival.outcome_id!r} selects option "
                    f"{rival.then_option!r}, which decision "
                    f"{self.decision.decision_id!r} does not offer "
                    f"({sorted(self.decision.option_ids())}); a finding that "
                    "selects no available action changes no decision")


# --------------------------------------------------------------------------
# The item
# --------------------------------------------------------------------------

@dataclass
class FrontierItem:
    """A proposal plus the frontier's decision about it."""

    proposal: Proposal
    frontier_id: str
    state: FrontierState
    reason: str
    blocked_on: tuple[dict[str, str], ...] = ()
    duplicate_of: str | None = None
    matched: Similarity | None = None
    pins: tuple[Pin, ...] = ()

    @property
    def question(self) -> str:
        return self.proposal.question

    @property
    def active(self) -> bool:
        return self.state in ACTIVE_STATES

    def pin_targets(self) -> frozenset[tuple[str, str]]:
        return frozenset((pin.target_kind, pin.target_id) for pin in self.pins)

    def to_payload(self) -> dict[str, Any]:
        """The record, shaped exactly as `frontier-item.schema.json` requires."""
        payload: dict[str, Any] = {
            "schema_version": SCHEMA_VERSION,
            "frontier_id": self.frontier_id,
            "question": self.proposal.question,
            "operator_id": str(self.proposal.operator_id),
            "target": self.proposal.target.as_json(),
            "objective": self.proposal.objective,
            "decision": self.proposal.decision.as_json(),
            "rival_outcomes": [rival.as_json()
                               for rival in self.proposal.rival_outcomes],
            "prerequisites": [item.as_json()
                              for item in self.proposal.prerequisites],
            "evidence_needs": [need.as_json()
                               for need in self.proposal.evidence_needs],
            "effort": self.proposal.effort.as_json(),
            "reopen_condition": self.proposal.reopen_condition,
            "pins": [pin.as_json() for pin in self.pins],
            "state": {"value": str(self.state), "reason": self.reason},
        }
        if self.blocked_on:
            payload["blocked_on"] = [dict(entry) for entry in self.blocked_on]
        if self.duplicate_of:
            payload["duplicate_of"] = self.duplicate_of
        if self.matched is not None:
            payload["similarity"] = self.matched.as_json()
        return payload


def derive_id(proposal: Proposal) -> str:
    """A stable id from the operator, the target revision and the question.

    Derived rather than assigned so the same question asked twice about the same
    revision lands on one id — which is what makes "did this proposal already
    exist" answerable without a lookup table. A *paraphrase* gets a different id,
    which is precisely why the similarity measure has to exist.
    """
    basis = "|".join((
        str(proposal.operator_id),
        proposal.target.node_id,
        str(proposal.target.revision),
        normalise(proposal.question),
    ))
    return f"{proposal.operator_id}.{proposal.target.node_id[:8]}.r{proposal.target.revision}.{digest_of(basis)[:10]}"


def _same(left: str, right: str) -> bool:
    return normalise(left) == normalise(right)


def decision_value(proposal: Proposal) -> tuple[bool, str]:
    """Whether any finding could flip the decision, and why not when it could not.

    The test is the ticket's own sentence: "if we learn X we do A, if we learn Y
    we do B". If every rival sends the reader to the same action, then A == B and
    nothing was ever at stake.
    """
    selected = {rival.then_option for rival in proposal.rival_outcomes}
    if len(selected) >= 2:
        actions = {option.option_id: option.action
                   for option in proposal.decision.options}
        detail = "; ".join(f"{option_id} -> {actions[option_id]}"
                           for option_id in sorted(selected))
        return True, f"{len(selected)} options are reachable: {detail}"
    only = sorted(selected)[0] if selected else "none"
    return False, (
        f"all {len(proposal.rival_outcomes)} rival outcomes select option {only!r}; "
        "learning any of them leads to the same action, so the question cannot "
        "change what we do")


def learning_value(proposal: Proposal) -> tuple[bool, str]:
    """Whether the question could teach anything, and why not when it could not.

    Two rivals that predict the same observation cannot be separated by any
    evidence: the question would cost effort and return a confirmation of what
    is already believed.
    """
    observations = {normalise(rival.observation)
                    for rival in proposal.rival_outcomes}
    if len(observations) >= 2:
        return True, (f"{len(observations)} distinct observations would "
                      "discriminate the rivals")
    return False, (
        "every rival predicts the same observation, so no evidence could tell "
        "them apart; answering the question would confirm what is already "
        "believed and teach nothing")


# --------------------------------------------------------------------------
# The frontier
# --------------------------------------------------------------------------

@dataclass
class Frontier:
    """The open proposals, and the rules for admitting one.

    A frontier is constructed empty or from committed records, and every rule
    lives on `propose()`: the queue is a *view* of the items, so there is no way
    to hold a proposal that skipped a check.
    """

    items: list[FrontierItem] = field(default_factory=list)
    #: Node pins live here as well as on the items, because a pin can be placed
    #: before the question it affects arrives, and it has to outlive the item it
    #: was placed on. Keyed `(node_id, revision)` — a pin on revision 3 says
    #: nothing about revision 4, which is a different claim.
    node_pins: dict[tuple[str, int], Pin] = field(default_factory=dict)

    # -- pins ------------------------------------------------------------

    def pin_node(self, node_id: str, revision: int, *, pinned_by: str,
                 reason: str) -> Pin:
        """Hold one revision of one node fixed.

        Keyed by `(node_id, revision)` because a pin on revision 3 says nothing
        about revision 4 — that is a different claim, and a person who pinned the
        old wording has not pinned the new one.
        """
        pin = Pin("node", node_id, pinned_by, reason)
        self.node_pins[(node_id, revision)] = pin
        return pin

    def node_is_pinned(self, node_id: str, revision: int) -> Pin | None:
        """The pin covering this revision, if any.

        A pin placed on revision 4 says nothing about revision 5 — a different
        claim — so this is an exact lookup, not a prefix match.
        """
        return self.node_pins.get((node_id, revision))

    def apply_node_pins(self) -> list[FrontierItem]:
        """Re-evaluate admitted items against the node pins now held.

        A pin placed *after* a question was admitted must still take its claim off
        the table, otherwise a person's hold only works if they placed it first.
        Returns the items whose state changed, and only moves items from `active`
        to `rejected_pinned_target`: a pin is a refusal, never a promotion, so it
        cannot admit a proposal the rules rejected for another reason.
        """
        changed: list[FrontierItem] = []
        for item in self.items:
            if item.state is not FrontierState.ACTIVE:
                continue
            if any(pin.target_kind == "frontier" for pin in item.pins):
                continue
            pin = self.node_is_pinned(item.proposal.target.node_id,
                                      item.proposal.target.revision)
            if pin is None:
                continue
            item.state = FrontierState.REJECTED_PINNED_TARGET
            item.reason = (
                f"the target node is pinned by {pin.pinned_by} ({pin.reason}), so "
                f"revision {item.proposal.target.revision} of this claim is not on "
                "the table")
            changed.append(item)
        return changed

    def pin_node_and_apply(self, node_id: str, revision: int, *, pinned_by: str,
                           reason: str) -> tuple[Pin, list[FrontierItem]]:
        """Place a node pin and re-evaluate what is already admitted."""
        pin = self.pin_node(node_id, revision, pinned_by=pinned_by, reason=reason)
        return pin, self.apply_node_pins()

    def revoke_pin(self, pin: Pin) -> bool:
        """Remove a pin, and report whether one was there.

        Only the exact pin is removed, so a revocation cannot silently drop a
        different person's hold on the same node.
        """
        for key, held in list(self.node_pins.items()):
            if held == pin:
                del self.node_pins[key]
                return True
        for item in self.items:
            if pin in item.pins:
                item.pins = tuple(other for other in item.pins if other != pin)
                return True
        return False

    # -- admission -------------------------------------------------------

    def propose(self, proposal: Proposal, *, pins: Sequence[Pin] = ()) -> FrontierItem:
        """Admit a proposal, or record why it is not in the active queue.

        The order matters and is stated once, here: a question with no value is
        rejected whatever else is true of it; a restatement of an open question
        is a duplicate; a question that cannot be pursued is blocked on the
        specific failure; only then is it active.
        """
        operator = operators.get(proposal.operator_id)
        refusal = operator.activation.refusal(
            proposal.target.epistemic_status, len(proposal.evidence_needs),
            str(proposal.operator_id))
        if refusal is not None:
            raise invalid_operation(
                f"{proposal.operator_id} does not apply to this subject: {refusal}. "
                "The registry declares what each operator works on; a proposal "
                "from an operator that does not apply is a mistake at the call "
                "site, not a frontier item.")

        item_pins = tuple(proposal.pins) + tuple(pins)
        frontier_id = derive_id(proposal)
        pinned_question = any(pin.target_kind == "frontier"
                              and pin.target_id == frontier_id for pin in item_pins)

        # 1. Value. Both are computed every time so the reason can report the
        #    measurement rather than a verdict: a reader has to be able to see
        #    why a question was thrown out.
        has_decision, decision_because = decision_value(proposal)
        has_learning, learning_because = learning_value(proposal)
        if not has_decision:
            return self._record(FrontierItem(
                proposal=proposal, frontier_id=frontier_id,
                state=FrontierState.REJECTED_NO_DECISION_VALUE,
                reason=f"no decision value: {decision_because}", pins=item_pins))
        if not has_learning:
            return self._record(FrontierItem(
                proposal=proposal, frontier_id=frontier_id,
                state=FrontierState.REJECTED_NO_LEARNING_VALUE,
                reason=f"no learning value: {learning_because}", pins=item_pins))

        # 2. Pins on the target. A person who pinned the node has taken its
        #    claim off the table; a question aimed at rewriting it is out, and
        #    the pin is named in the reason so the reader knows who.
        node_pin = self.node_is_pinned(proposal.target.node_id,
                                       proposal.target.revision)
        if node_pin is not None and not pinned_question:
            return self._record(FrontierItem(
                proposal=proposal, frontier_id=frontier_id,
                state=FrontierState.REJECTED_PINNED_TARGET,
                reason=(f"the target node is pinned by {node_pin.pinned_by} "
                        f"({node_pin.reason}), so revision "
                        f"{proposal.target.revision} of this claim is not on the "
                        "table"), pins=item_pins))

        # 3. Duplication. Compared against every open item, pinned or not: a
        #    pinned question is still the question a paraphrase restates. A pin
        #    on the *new* question does not delete the duplicate finding — it
        #    keeps the question. The finding is then recorded with the pin in
        #    place, which is the whole point of a pin: a person overrode the rule
        #    and the reader can see that happened.
        match = self._nearest_open(proposal)
        if match is not None:
            rival, measured = match
            state = (FrontierState.DUPLICATE if not pinned_question
                     else FrontierState.ACTIVE)
            reason = (f"restates {rival.frontier_id}: {measured.because}")
            if pinned_question:
                reason = (
                    f"pinned by a user despite restating {rival.frontier_id} "
                    f"({measured.because}); the pin keeps it in the queue and the "
                    "duplicate finding is recorded beside it")
            return self._record(FrontierItem(
                proposal=proposal, frontier_id=frontier_id, state=state,
                reason=reason, duplicate_of=rival.frontier_id, matched=measured,
                pins=item_pins))

        # 4. Can it be pursued? Authority is checked before evidence because an
        #    authority problem cannot be solved by finding another source, so it
        #    is the harder gate; both failures are still listed in `blocked_on`
        #    when both are present.
        blockages: list[dict[str, str]] = []
        for need in proposal.evidence_needs:
            blockages.extend(need.blockages())
        authority_blocked = any(entry["failure"].startswith("authority")
                                for entry in blockages)
        evidence_blocked = any(entry["failure"].startswith("evidence")
                               for entry in blockages)
        if authority_blocked:
            return self._record(FrontierItem(
                proposal=proposal, frontier_id=frontier_id,
                state=FrontierState.BLOCKED_MISSING_AUTHORITY,
                reason=("blocked on authority: " + "; ".join(
                    entry["detail"] for entry in blockages
                    if entry["failure"].startswith("authority"))),
                blocked_on=tuple(blockages), pins=item_pins))
        if evidence_blocked:
            return self._record(FrontierItem(
                proposal=proposal, frontier_id=frontier_id,
                state=FrontierState.BLOCKED_MISSING_EVIDENCE,
                reason=("blocked on evidence: " + "; ".join(
                    entry["detail"] for entry in blockages
                    if entry["failure"].startswith("evidence"))),
                blocked_on=tuple(blockages), pins=item_pins))

        return self._record(FrontierItem(
            proposal=proposal, frontier_id=frontier_id,
            state=FrontierState.ACTIVE,
            reason=(f"{decision_because}; {learning_because}"), pins=item_pins))

    def _record(self, item: FrontierItem) -> FrontierItem:
        self.items.append(item)
        return item

    def _nearest_open(self, proposal: Proposal) -> tuple[FrontierItem, Similarity] | None:
        """The open item this proposal most closely restates, if any is a duplicate.

        Compared against every item that is not itself a duplicate and not
        rejected: a rejected question is not "open", so restating it is a fresh
        proposal rather than a duplicate of a dead one.
        """
        best: tuple[FrontierItem, Similarity] | None = None
        for item in self.items:
            if item.state in {FrontierState.DUPLICATE,
                              FrontierState.REJECTED_NO_DECISION_VALUE,
                              FrontierState.REJECTED_NO_LEARNING_VALUE,
                              FrontierState.REJECTED_PINNED_TARGET}:
                continue
            measured = similarity(proposal.question, item.question)
            if not measured.duplicate:
                continue
            if best is None or measured.word_containment > best[1].word_containment:
                best = (item, measured)
        return best

    # -- views -----------------------------------------------------------

    def active_queue(self) -> list[FrontierItem]:
        """Only items whose state is `active`, pinned first then cheapest.

        Sorting is a convenience; membership is the state. A blocked or rejected
        proposal is not "last in the queue", it is not in it.
        """
        active = [item for item in self.items if item.state in ACTIVE_STATES]
        return sorted(active, key=lambda item: (
            0 if any(pin.target_kind == "frontier" for pin in item.pins) else 1,
            item.proposal.effort.estimate_hours,
            item.frontier_id,
        ))

    def inactive(self) -> list[FrontierItem]:
        """Everything out of the queue, with its state and reason, in a stable order.

        The order is by state (rejections before blocks) and then by id, so a
        report is reproducible. Every entry carries a reason by construction;
        `queue()` asserts it.
        """
        order = {state: index for index, state in enumerate(INACTIVE_STATES)}
        items = [item for item in self.items if item.state not in ACTIVE_STATES]
        return sorted(items, key=lambda item: (order[item.state], item.frontier_id))

    def by_id(self, frontier_id: str) -> FrontierItem | None:
        for item in self.items:
            if item.frontier_id == frontier_id:
                return item
        return None

    def queue(self) -> dict[str, Any]:
        """The whole frontier as a report: active, inactive, and the measure.

        A reporting path calls this rather than formatting `items`, so the
        active/inactive split cannot be forgotten by a caller that only wanted a
        list.
        """
        active, inactive = self.active_queue(), self.inactive()
        for item in inactive:
            if not item.reason.strip():
                raise FrontierRefused(
                    f"{item.frontier_id} is out of the active queue with no "
                    "reason; an inactive proposal that cannot say why is "
                    "indistinguishable from one that ranked last")
        return {
            "schema_version": SCHEMA_VERSION,
            "similarity_measure": dict(SIMILARITY),
            "active": [item.to_payload() for item in active],
            "inactive": [item.to_payload() for item in inactive],
            "counts": {
                "active": len(active),
                "inactive": len(inactive),
                "total": len(self.items),
                "by_state": {
                    str(state): sum(1 for item in self.items
                                    if item.state is state)
                    for state in FrontierState
                },
            },
        }

    def records(self) -> list[dict[str, Any]]:
        return [item.to_payload() for item in self.items]


# --------------------------------------------------------------------------
# Builders, so a caller does not hand-assemble ten dataclasses
# --------------------------------------------------------------------------

def rival(outcome_id: str, if_learned: str, then_option: str,
          observation: str) -> RivalOutcome:
    return RivalOutcome(outcome_id, if_learned, then_option, observation)


def option(option_id: str, action: str) -> DecisionOption:
    return DecisionOption(option_id, action)


def need(need_id: str, kind: EvidenceKind | str, statement: str, source: str,
         *, obtainable: str = "unknown", authority: str = "unknown",
         authority_ref: str | None = None, note: str | None = None) -> EvidenceNeed:
    return EvidenceNeed(need_id=need_id, kind=EvidenceKind(kind),
                        statement=statement, source=source, obtainable=obtainable,
                        authority=authority, authority_ref=authority_ref,
                        note=note)


def effort(hours: float, basis: str, first_step: str) -> Effort:
    return Effort(hours, basis, first_step)


def prerequisite(statement: str, satisfied: bool, ref: str | None = None
                 ) -> Prerequisite:
    return Prerequisite(statement, satisfied, ref)


def pin_frontier(frontier_id: str, pinned_by: str, reason: str) -> Pin:
    return Pin("frontier", frontier_id, pinned_by, reason)


def pin_node(node_id: str, pinned_by: str, reason: str) -> Pin:
    return Pin("node", node_id, pinned_by, reason)


# --------------------------------------------------------------------------
# The Accounting decision fixture, loaded from committed data
# --------------------------------------------------------------------------

#: Where the Accounting frontier records live. The records are committed data, not
#: test literals: the same file a reader can inspect is the one the acceptance
#: test admits, rejects, blocks and deduplicates. This constant is the module's
#: statement of where it is; `tests/accounting_frontier.py` is the loader.
FIXTURE = "evals/cases/accounting/frontier.json"
