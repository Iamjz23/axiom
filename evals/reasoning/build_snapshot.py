"""M5.1 — freeze the comparison baselines and keep the answers away from the arms.

What this file is
-----------------

Three mechanisms and one refusal, each of them able to fail:

**A candidate view built from a declared boundary.** Which top-level fields an
arm may see is read out of `case.schema.json`'s `x-visibility` annotations, so
the runtime view is *derived* from the artifact that defines a case. A field
added to the schema as `assessor` cannot reach a snapshot by someone forgetting
to update a list here, and `packages/contracts/generate.py --check` proves the
two halves share no property name at all.

**A leakage audit that greps the emitted artifact.** The audit does not trust
the builder: it walks the finished snapshot — the bytes a search index and an
arm actually read — looking for gold markers, assessor key names, and passages
copied out of the worked-answer store. Every hit names the location and the
matched text. `build()` raises before writing a snapshot whose audit is not
clean, so a contaminated corpus is a build failure rather than a note nobody
reads.

**A split audit that groups before it splits.** Cases are joined into groups
when they share an organization, any document, or a scenario, and then the audit
asks two questions: does any group straddle the boundary, and is any case on one
side a near-duplicate of a case on the other? The grouping catches the leak a
random split produces even when no two texts look alike; the near-duplicate
measure catches the paraphrase a grouping key misses. Both are needed, and both
are proven by removing them.

**A typed refusal.** `field_performance()` returns a state, not a warning
string, and `require()` raises instead of returning a number when the state is
not `AVAILABLE`. In this repository the state is `BLOCKED_NO_SEALED_CASES`:
every published case is development by definition, so no field-performance claim
exists, and a run that produced one anyway would be reporting a number about
nothing.

The similarity measure, and why it is these numbers
---------------------------------------------------

Registered before use, with the measurements that set it (see `protocol.md`):

* content-token **containment** `|A ∩ B| / min(|A|, |B|)` over lowercased
  alphanumeric tokens with stopwords and single characters removed. Containment
  rather than Jaccard because a near-duplicate is often much shorter than its
  source, and Jaccard punishes the length difference while containment asks the
  question that matters: is this the same content, possibly truncated?
* a **fact fingerprint**: how many numeric tokens the two texts share, after
  normalising `20,000` and `20000` to one value. A paraphrase keeps the numbers
  and changes the words, which is exactly where word overlap alone is weakest.
* a verbatim channel: **5-gram shingle Jaccard** over whitespace-stripped
  characters, so a lightly edited copy is caught even when containment is
  diluted by length.

A pair is a duplicate when containment ≥ 0.55 **and** ≥ 2 shared numbers, or
containment ≥ 0.80 alone, or 5-gram Jaccard ≥ 0.30. Measured on the published
material: the 21 unrelated prompts reach containment 0.250 (median 0.000, p95
0.118) and share at most one number; six hand-written paraphrases of
`sales-vs-earnings` reach 0.611–0.944 with four shared numbers each. The
thresholds sit in that gap, which is why they are numbers rather than "similar".

Run it
------

    env -u PYTHONPATH uv run --project services/api python evals/reasoning/build_snapshot.py
    ... --check     # regenerate in memory and report drift against all four artifacts

`--check` is what the acceptance test runs. It regenerates the corpus from the two
committed published artifacts and then rebuilds the snapshot, the split manifest
and the leakage audit from that — so nothing here can drift from its inputs, and a
hand edit to `corpus.development.json` is caught as drift rather than silently
described by a snapshot that agrees with it.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from dataclasses import dataclass, field
from datetime import date
from enum import StrEnum
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]

SCHEMA_PATH = HERE / "case.schema.json"
DEFAULT_CORPUS = HERE / "corpus.development.json"
SNAPSHOT_PATH = HERE / "snapshot.development.json"
SPLIT_PATH = HERE / "split_manifest.json"
AUDIT_PATH = HERE / "leakage_audit.json"

#: The worked-answer store. It is committed with `runtime_visible: false` and is
#: what the "overlapping worked examples" clause is about: 52 records whose
#: mechanism, probe and stop rule are the answer to the question the development
#: fixtures ask. A snapshot document that quotes one of them has shipped the
#: answer, whatever its own fields say.
ASSESSOR_STORE = ROOT / "evals" / "library" / "withheld.json"

PROTOCOL_VERSION = 1
SCHEMA_VERSION = 1

#: The day the development material was frozen. A sealed case collected before it
#: is refused rather than counted: fresh means collected after the freeze, because
#: anything older was available to whoever built the development set.
DEVELOPMENT_FREEZE = date(2026, 12, 4)

#: The adjudicator string a development case carries and a sealed case must not.
#: Development material is not field-adjudicated, and a sealed case signed with
#: this value is the development set wearing a new name.
DEVELOPMENT_ADJUDICATOR = "development-fixture"

#: Directory names whose contents may never be read as a candidate corpus. The
#: scored keys live there; this module builds the machinery that would *consume*
#: such material on the assessor side, so the guard is on the input path — the
#: machinery is finished without the real keys ever entering a process it runs in.
FORBIDDEN_DIRNAMES = ("evaluator_only",)

#: Registered similarity constants. Changing one is a protocol change:
#: `protocol.md` states them and `test_m5_1.py` holds a literal copy.
DUPLICATE_CONTAINMENT = 0.55
DUPLICATE_SHARED_NUMBERS = 2
DUPLICATE_CONTAINMENT_ALONE = 0.80
DUPLICATE_SHINGLE_K = 5
DUPLICATE_SHINGLE_JACCARD = 0.30

#: The longest run of identical tokens two texts may share before the pair is
#: treated as copied. Measured: the worst overlap between any assessor record and
#: any snapshot document here is 3 tokens; a passage and its own source body
#: share 25. 8 sits between them with room on each side.
WORKED_EXAMPLE_RUN = 8

#: Tags a candidate corpus may carry. A tag matching this vocabulary is
#: answer-derived — it names the expected outcome or points at a gold passage —
#: and is removed from the runtime view. The rest survive, because a descriptive
#: tag ("intake", "arithmetic") is how a reader navigates the corpus.
ANSWER_DERIVED_TAG = re.compile(
    r"(?:^|[._:-])(?:gold|answer|answers|expected|key|keys|rubric|score|scoring|"
    r"acceptable|critical|assessor|grading|solution|worked)(?:$|[._:-])",
    re.IGNORECASE,
)

#: The marker vocabulary the audit scans for. Each pattern is a *shape* a scored
#: key takes inside prose, not a bare word: the published article text contains
#: "display a gold star beside every conclusion" and a portal record contains
#: "case key L-09", and both must stay searchable. `marker_precision` in the
#: audit record lists what was deliberately not treated as a marker, so the
#: precision decision is reviewable rather than implicit.
GOLD_MARKERS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("fenced_annotation",
     re.compile(r"\[\[\s*(?:gold|answer|key|rubric|score|assessor)\b[^\]]*\]\]", re.I)),
    ("html_comment",
     re.compile(r"<!--\s*(?:assessor|gold|answer|rubric|scoring|score)\b", re.I)),
    ("gold_noun",
     re.compile(r"\bgold[\s_-]*(?:passages?|answers?|labels?|markers?|standards?|"
                r"keys?)\b", re.I)),
    ("key_noun",
     re.compile(r"\b(?:answer|scoring|assessor|evaluation|grading)[\s_-]*keys?\b", re.I)),
    ("acceptable_decisions",
     re.compile(r"\b(?:acceptable|permitted|credited)[\s_-]*decisions?\b", re.I)),
    ("critical_errors", re.compile(r"\bcritical[\s_-]*errors?\b", re.I)),
    ("worked_example",
     re.compile(r"\b(?:worked[\s_-]*examples?|reference[\s_-]*answers?)\b", re.I)),
    ("rubric", re.compile(r"\brubrics?\b", re.I)),
    ("score_assignment", re.compile(r"\bscore\s*[:=]\s*\d", re.I)),
    ("assessor_note",
     re.compile(r"\bassessor[\s_-]*(?:key|notes?|copy|version)\b", re.I)),
)

#: The two registered baselines. Everything M5.6 adds is measured against these.
#:
#: `MATCHED_MODEL` is the model the deployment is configured with, and the test
#: asserts it still equals `Settings().hosted_model`: a model change that left
#: this constant alone would compare arms across model versions and call it a
#: reasoning result.
MATCHED_MODEL = "generic-fast-1"
MATCHED_RATE_CARD = "2026-12-01"

#: The registered cutoff. Identical for every arm and every case; a per-case
#: override is refused because an arm given more room is a different experiment.
CUTOFF: dict[str, int] = {
    "max_provider_calls": 3,
    "max_cost_micro_usd": 50_000,
    "max_elapsed_seconds": 90,
}

#: The registered caps. Derived from the product's own settings so the evaluation
#: cannot quietly grant an arm more than a real deployment may use.
CAPS: dict[str, int] = {
    "max_documents": 12,
    "max_document_chars": 20_000,
    "max_retrieval_items": 5,
    "max_tool_calls": 4,
}

STOPWORDS: frozenset[str] = frozenset("""
a an the and or but if then than that this these those of in on at to for from by
with without as is are was were be been being it its it's their there here we you
they he she i not no nor so such can could may might must shall should will would
do does did done has have had into over under about after before between during
each other same more most less least own only also just both few many some any all
very much too
""".split())

_TOKEN = re.compile(r"[a-z0-9]+")
_NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")


# --------------------------------------------------------------------------
# Errors
# --------------------------------------------------------------------------

class SnapshotRefused(RuntimeError):
    """A corpus that cannot honestly become a snapshot."""


class LeakageFound(SnapshotRefused):
    """The snapshot contains material an arm must never see."""


class SplitContaminated(SnapshotRefused):
    """The split does not separate related material from sealed material."""


class FieldPerformanceRefused(RuntimeError):
    """Asked for a field-performance number that this corpus cannot support."""

    def __init__(self, state: "FieldPerformanceState", reason: str) -> None:
        super().__init__(f"{state}: {reason}")
        self.state = state
        self.reason = reason


# --------------------------------------------------------------------------
# Text normalisation and the registered similarity measure
# --------------------------------------------------------------------------

def normalise(text: str) -> str:
    """Fold the ways two copies of one sentence differ without differing.

    Curly quotes, full-width punctuation, runs of whitespace and case all change
    a byte digest and none of them change what the sentence says. A duplicate
    detector that fires on a typographic quote is a detector nobody runs.
    """
    folded = unicodedata.normalize("NFKC", text)
    for source, target in (("\u2019", "'"), ("\u2018", "'"),
                           ("\u201c", '"'), ("\u201d", '"')):
        folded = folded.replace(source, target)
    return re.sub(r"\s+", " ", folded).strip().lower()


def content_tokens(text: str) -> list[str]:
    return [word for word in _TOKEN.findall(normalise(text))
            if word not in STOPWORDS and len(word) > 1]


def numbers_in(text: str) -> set[float]:
    """Numeric tokens as values, so `20,000` and `20000` are one fact.

    Integers and decimals both become `float` because the corpus mixes `$1,320`
    with `1320` and `8` with `8.0`. A percentage stays a value: a paraphrase
    that turned `8%` into `0.08` is a *changed* fact, and this measure should not
    pretend otherwise.
    """
    found: set[float] = set()
    for match in _NUMBER.findall(normalise(text)):
        try:
            found.add(float(match.replace(",", "")))
        except ValueError:  # pragma: no cover - the regex cannot emit this
            continue
    return found


def shingles(text: str, size: int = DUPLICATE_SHINGLE_K) -> set[str]:
    flat = re.sub(r"\s+", "", normalise(text))
    if len(flat) < size:
        return {flat} if flat else set()
    return {flat[i:i + size] for i in range(len(flat) - size + 1)}


def containment(left: set[str], right: set[str]) -> float:
    if not left or not right:
        return 0.0
    return len(left & right) / min(len(left), len(right))


def jaccard(left: set[str], right: set[str]) -> float:
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


@dataclass(frozen=True)
class Similarity:
    """One pair's measurements, so a finding can be argued with."""

    containment: float
    shared_numbers: int
    shingle_jaccard: float
    duplicate: bool
    because: str

    def as_json(self) -> dict[str, Any]:
        return {
            "containment": round(self.containment, 4),
            "shared_numbers": self.shared_numbers,
            "shingle_jaccard": round(self.shingle_jaccard, 4),
            "duplicate": self.duplicate,
            "because": self.because,
        }


def similarity(left: str, right: str) -> Similarity:
    """The registered measure. Every firing branch names itself in `because`.

    The three channels are deliberately not averaged: an average lets a strong
    verbatim overlap excuse a missing fact fingerprint and vice versa. A
    predeclared OR of two thresholds per channel does not.
    """
    left_tokens, right_tokens = set(content_tokens(left)), set(content_tokens(right))
    overlap = containment(left_tokens, right_tokens)
    shared = len(numbers_in(left) & numbers_in(right))
    grams = jaccard(shingles(left), shingles(right))

    reasons: list[str] = []
    if overlap >= DUPLICATE_CONTAINMENT_ALONE:
        reasons.append(f"containment {overlap:.2f} >= {DUPLICATE_CONTAINMENT_ALONE}")
    if overlap >= DUPLICATE_CONTAINMENT and shared >= DUPLICATE_SHARED_NUMBERS:
        reasons.append(
            f"containment {overlap:.2f} >= {DUPLICATE_CONTAINMENT} with "
            f"{shared} shared numbers >= {DUPLICATE_SHARED_NUMBERS}")
    if grams >= DUPLICATE_SHINGLE_JACCARD:
        reasons.append(f"{DUPLICATE_SHINGLE_K}-gram jaccard {grams:.2f} >= "
                       f"{DUPLICATE_SHINGLE_JACCARD}")
    return Similarity(overlap, shared, grams, bool(reasons),
                      "; ".join(reasons) or "no registered channel fired")


def longest_common_run(left: str, right: str) -> int:
    """Longest run of identical tokens, for the worked-example check.

    A run survives reordering but not rewriting, which is the right shape for
    "this document quotes that answer": a paraphrase shares almost no long run,
    and a copied paragraph shares one of dozens of tokens. It answers a different
    question from the duplicate measure and is kept separate rather than folded
    into it.
    """
    a = _TOKEN.findall(normalise(left))
    b = _TOKEN.findall(normalise(right))
    if not a or not b:
        return 0
    previous = [0] * (len(b) + 1)
    best = 0
    for i in range(1, len(a) + 1):
        current = [0] * (len(b) + 1)
        token = a[i - 1]
        for j in range(1, len(b) + 1):
            if token == b[j - 1]:
                current[j] = previous[j - 1] + 1
                if current[j] > best:
                    best = current[j]
        previous = current
    return best


# --------------------------------------------------------------------------
# The schema as the source of the boundary
# --------------------------------------------------------------------------

def load_schema(path: Path = SCHEMA_PATH) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _ref_name(ref: str) -> str:
    return ref.rsplit("/", 1)[-1]


def property_visibility(schema: Mapping[str, Any], prop: Mapping[str, Any]) -> str:
    """Resolve a property's visibility, following one `$ref`.

    An explicit annotation wins over the definition's, so a single field can be
    made assessor-only without splitting its definition.
    """
    explicit = prop.get("x-visibility")
    if explicit:
        return str(explicit)
    ref = prop.get("$ref")
    if isinstance(ref, str):
        block = (schema.get("$defs") or {}).get(_ref_name(ref)) or {}
        return str(block.get("x-visibility") or "")
    return ""


def _definition(schema: Mapping[str, Any], name: str) -> Mapping[str, Any]:
    return (schema.get("$defs") or {}).get(name) or {}


def runtime_case_properties(schema: Mapping[str, Any]) -> tuple[str, ...]:
    """Top-level case keys an arm receives, in the schema's declared order."""
    return tuple(
        name for name, prop in (schema.get("properties") or {}).items()
        if property_visibility(schema, prop) == "runtime")


def runtime_runtime_properties(schema: Mapping[str, Any]) -> tuple[str, ...]:
    runtime = _definition(schema, "Runtime")
    return tuple(
        name for name, prop in (runtime.get("properties") or {}).items()
        if property_visibility(schema, prop) == "runtime")


def runtime_document_properties(schema: Mapping[str, Any]) -> tuple[str, ...]:
    documents = ((_definition(schema, "Runtime").get("properties") or {})
                 .get("documents") or {})
    item = documents.get("items") or {}
    definition = _definition(schema, _ref_name(str(item.get("$ref", ""))))
    return tuple(
        name for name, prop in (definition.get("properties") or {}).items()
        if str(prop.get("x-visibility")) == "runtime")


def assessor_keys_from_schema(schema: Mapping[str, Any]) -> frozenset[str]:
    """Every property name on the assessor side of the boundary.

    Collected by walking the schema rather than listed here, so a field added to
    `Assessor`, `Provenance` or `Group` is protected the moment it is declared.
    """
    found: set[str] = set()

    def walk_definition(name: str, seen: set[str]) -> None:
        if not name or name in seen:
            return
        seen.add(name)
        block = _definition(schema, name)
        if str(block.get("x-visibility")) == "runtime":
            for prop in (block.get("properties") or {}).values():
                walk_property(prop, seen)
            return
        for prop_name, prop in (block.get("properties") or {}).items():
            if str(prop.get("x-visibility")) != "runtime":
                found.add(prop_name)
            walk_property(prop, seen)

    def walk_property(prop: Mapping[str, Any], seen: set[str]) -> None:
        ref = prop.get("$ref")
        if isinstance(ref, str):
            walk_definition(_ref_name(ref), seen)
            return
        if isinstance(prop.get("items"), Mapping):
            walk_property(prop["items"], seen)

    for name, prop in (schema.get("properties") or {}).items():
        if property_visibility(schema, prop) != "runtime":
            found.add(name)
            walk_property(prop, set())
    for name in (schema.get("$defs") or {}):
        walk_definition(name, set())
    return frozenset(found)


def runtime_field_names(schema: Mapping[str, Any]) -> frozenset[str]:
    """Every property name an arm may receive, at any depth."""
    found: set[str] = set()

    def walk_block(name: str, seen: set[str]) -> None:
        if not name or name in seen:
            return
        seen.add(name)
        block = _definition(schema, name)
        if str(block.get("x-visibility")) != "runtime" and name not in {
                "Runtime", "Document"}:
            return
        for prop_name, prop in (block.get("properties") or {}).items():
            found.add(prop_name)
            walk_property(prop, seen)

    def walk_property(prop: Mapping[str, Any], seen: set[str]) -> None:
        ref = prop.get("$ref")
        if isinstance(ref, str):
            walk_block(_ref_name(ref), seen)
            return
        if isinstance(prop.get("items"), Mapping):
            walk_property(prop["items"], seen)

    for name, prop in (schema.get("properties") or {}).items():
        if property_visibility(schema, prop) == "runtime":
            found.add(name)
            walk_property(prop, set())
    for name, block in (schema.get("$defs") or {}).items():
        if str(block.get("x-visibility")) == "runtime":
            found.add(name)
            walk_block(name, set())
    for name in ("Runtime", "Document"):
        walk_block(name, set())
    return frozenset(found)


#: Every property name on the assessor side, derived from the schema at import.
#:
#: Derived rather than listed: a field added to `Assessor`, `Collection` or
#: `Group` is protected the moment it is declared, and the acceptance test
#: asserts this set is exactly what the schema's annotations imply, so the two
#: cannot drift apart quietly.
ASSESSOR_KEYS: frozenset[str] = assessor_keys_from_schema(load_schema())


# --------------------------------------------------------------------------
# The candidate view
# --------------------------------------------------------------------------

def guard_path(path: Path) -> Path:
    """Refuse a corpus that lives in an evaluator-only directory.

    These are the scored keys. This module builds the machinery that *would* read
    such material on the assessor side; refusing the path is how the machinery is
    finished without the real keys ever entering a process it runs in.
    """
    parts = [part.lower() for part in path.resolve().parts]
    for name in FORBIDDEN_DIRNAMES:
        if name in parts:
            raise SnapshotRefused(
                f"refusing to build from {path}: it resolves under '{name}/', "
                "which holds scored keys. Synthetic assessor material belongs in "
                "a fixture, not in a corpus this builder reads.")
    return path


def strip_answer_derived(case: Mapping[str, Any], schema: Mapping[str, Any]
                         ) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """Reduce one corpus case to (runtime view, removals).

    Built from the schema's allowlist rather than by deleting known bad keys, so
    a field the schema gains later is excluded until it is *declared* visible.
    The assessor half is not returned: nothing downstream may read it, and a
    function that hands it back invites a caller to print it.

    `removals` records only the *unexpected* ones — a field the schema does not
    know at all, or an answer-derived tag. A schema-declared assessor field
    (`partition`, `group`, `collection`, `assessor`) is not a removal, it is the
    boundary; recording those would fill the audit with 84 rows saying "this is
    still working as designed" and hide the one row that mattered.
    """
    case_allowed = set(runtime_case_properties(schema))
    runtime_allowed = set(runtime_runtime_properties(schema))
    document_allowed = set(runtime_document_properties(schema))
    case_id = str(case.get("case_id"))
    kept: dict[str, Any] = {}
    removed: list[dict[str, str]] = []

    for name, value in case.items():
        if name not in case_allowed:
            known = name in {"partition", "group", "assessor", "collection"}
            if not known:
                removed.append({
                    "case_id": case_id, "field": name,
                    "reason": "unknown top-level field, excluded because the "
                              "schema does not declare it"})
            continue
        kept[name] = value

    runtime = kept.get("runtime")
    if not isinstance(runtime, Mapping):
        raise SnapshotRefused(
            f"case {case_id!r} has no runtime object; an arm would receive nothing")
    trimmed: dict[str, Any] = {}
    for name, value in runtime.items():
        if name not in runtime_allowed:
            removed.append({"case_id": case_id, "field": f"runtime.{name}",
                            "reason": "not declared under Runtime in case.schema.json"})
            continue
        trimmed[name] = value

    documents: list[dict[str, Any]] = []
    for document in trimmed.get("documents") or []:
        if not isinstance(document, Mapping):
            raise SnapshotRefused(f"case {case_id!r}: a document is not an object")
        clean: dict[str, Any] = {}
        for name, value in document.items():
            if name not in document_allowed:
                removed.append({
                    "case_id": case_id,
                    "field": f"runtime.documents[{document.get('document_id')}].{name}",
                    "reason": "not declared under Document in case.schema.json"})
                continue
            clean[name] = value
        documents.append(clean)
    trimmed["documents"] = documents

    tags = trimmed.get("tags")
    if tags is not None:
        if not isinstance(tags, list):
            raise SnapshotRefused(f"case {case_id!r}: runtime.tags must be a list")
        surviving: list[str] = []
        for tag in tags:
            if not isinstance(tag, str):
                raise SnapshotRefused(
                    f"case {case_id!r}: a tag is not a string: {tag!r}")
            if ANSWER_DERIVED_TAG.search(tag):
                removed.append({"case_id": case_id, "field": f"runtime.tags[{tag}]",
                                "reason": "answer-derived tag"})
                continue
            surviving.append(tag)
        trimmed["tags"] = surviving

    kept["runtime"] = trimmed
    return kept, removed


def digest_of(value: Any) -> str:
    blob = json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":"))
    return "sha256:" + hashlib.sha256(blob.encode("utf-8")).hexdigest()


def arm_input(case: Mapping[str, Any]) -> dict[str, Any]:
    """Exactly what every arm receives: no arm-specific field exists here.

    Partition, group and provenance are absent on purpose. An arm that can tell a
    development case from a sealed one can behave differently on each, and the
    comparison would then be measuring that instead of reasoning.
    """
    runtime = case["runtime"]
    return {
        "case_id": case["case_id"],
        "prompt": runtime["prompt"],
        "documents": runtime["documents"],
        "cutoff": runtime["cutoff"],
        "caps": runtime["caps"],
        "tags": list(runtime.get("tags") or []),
    }


def snapshot_case(case: Mapping[str, Any]) -> dict[str, Any]:
    """A snapshot entry: the arm input plus a stable content digest."""
    payload = arm_input(case)
    payload["input_digest"] = digest_of(payload)
    return payload


# --------------------------------------------------------------------------
# Leakage audit
# --------------------------------------------------------------------------

@dataclass
class LeakageAudit:
    cases: int = 0
    documents: int = 0
    gold_markers: list[dict[str, str]] = field(default_factory=list)
    assessor_keys: list[dict[str, str]] = field(default_factory=list)
    worked_example_overlaps: list[dict[str, Any]] = field(default_factory=list)
    stripped: list[dict[str, str]] = field(default_factory=list)
    stripped_tags: list[dict[str, str]] = field(default_factory=list)
    scanned_strings: int = 0

    @property
    def clean(self) -> bool:
        return not (self.gold_markers or self.assessor_keys
                    or self.worked_example_overlaps)

    def require_clean(self) -> "LeakageAudit":
        """Raise with every finding. `build()` calls this before it writes.

        The audit is given the finished artifact and decides; a caller cannot
        choose to print a finding as a note, because the only way past this
        method is a clean audit.
        """
        if self.clean:
            return self
        raise LeakageFound(
            "the snapshot carries assessor material: " + describe_leaks(self))

    def as_json(self, corpus_id: str, snapshot_digest: str) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "protocol_version": PROTOCOL_VERSION,
            "corpus_id": corpus_id,
            "snapshot_digest": snapshot_digest,
            "cases": self.cases,
            "documents": self.documents,
            "scanned_strings": self.scanned_strings,
            "gold_markers": self.gold_markers,
            "assessor_keys": self.assessor_keys,
            "worked_example_overlaps": self.worked_example_overlaps,
            "stripped": self.stripped,
            "stripped_tags": self.stripped_tags,
            "marker_precision": {
                "treated_as_markers": [name for name, _ in GOLD_MARKERS],
                "deliberately_not_markers": [
                    "a bare 'gold' adjective ('display a gold star beside every "
                    "conclusion' - published article text)",
                    "a bare 'key' noun ('case key L-09' - a portal record id)",
                    "a bare 'expected' adjective",
                ],
            },
            "verdict": "clean" if self.clean else "contaminated",
        }


def iter_strings(node: Any, path: str = "") -> Iterable[tuple[str, str]]:
    """Every string in a JSON tree, with a JSONPath-ish address."""
    if isinstance(node, str):
        yield path or "$", node
    elif isinstance(node, Mapping):
        for key, value in node.items():
            yield from iter_strings(value, f"{path}.{key}" if path else str(key))
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from iter_strings(value, f"{path}[{index}]")


def iter_keys(node: Any, path: str = "") -> Iterable[tuple[str, str]]:
    if isinstance(node, Mapping):
        for key, value in node.items():
            here = f"{path}.{key}" if path else str(key)
            yield here, str(key)
            yield from iter_keys(value, here)
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from iter_keys(value, f"{path}[{index}]")


def find_gold_markers(snapshot: Mapping[str, Any]) -> list[dict[str, str]]:
    findings: list[dict[str, str]] = []
    for where, text in iter_strings(snapshot):
        for name, pattern in GOLD_MARKERS:
            for match in pattern.finditer(text):
                findings.append({"where": where, "pattern": name,
                                 "match": match.group(0)[:120]})
    return findings


def find_assessor_keys(snapshot: Mapping[str, Any],
                       keys: Iterable[str] | None = None) -> list[dict[str, str]]:
    vocabulary = set(ASSESSOR_KEYS if keys is None else keys)
    findings: list[dict[str, str]] = []
    for where, key in iter_keys(snapshot):
        if key in vocabulary:
            findings.append({"where": where, "key": key})
    return findings


def load_worked_examples(path: Path = ASSESSOR_STORE) -> list[tuple[str, str]]:
    """The assessor store's prose, as `(reference, body)` pairs.

    Only the *withheld* values: the runtime half of a library record is already
    in the corpus by design, and flagging it would make the check meaningless.
    """
    if not path.exists():
        return []
    store = json.loads(path.read_text(encoding="utf-8"))
    found: list[tuple[str, str]] = []
    for record in store.get("records") or []:
        for name, value in (record.get("withheld") or {}).items():
            text = value if isinstance(value, str) else (
                " ".join(value) if isinstance(value, list) else "")
            if len(text) >= 40:
                found.append((f"{record.get('card_id')}.{name}", text))
    return found


def find_worked_example_overlaps(
        snapshot: Mapping[str, Any],
        examples: Sequence[tuple[str, str]],
        *,
        minimum_run: int = WORKED_EXAMPLE_RUN,
) -> list[dict[str, Any]]:
    """A snapshot string that shares a long token run with a worked answer.

    The threshold is a run, not a score: a copied answer survives reordering and
    a paraphrase does not, and a paraphrase is already the duplicate measure's
    job. Two measures, two questions, no average.
    """
    findings: list[dict[str, Any]] = []
    if not examples:
        return findings
    for where, text in iter_strings(snapshot):
        if len(text) < 40:
            continue
        for reference, body in examples:
            run = longest_common_run(text, body)
            if run >= minimum_run:
                findings.append({"where": where, "assessor_ref": reference,
                                 "run": run, "threshold": minimum_run})
    return findings


def audit_snapshot(snapshot: Mapping[str, Any], *,
                   examples: Sequence[tuple[str, str]] | None = None,
                   keys: Iterable[str] | None = None) -> LeakageAudit:
    audit = LeakageAudit(
        cases=len(snapshot.get("cases") or []),
        documents=sum(len(case.get("documents") or [])
                      for case in snapshot.get("cases") or []),
        scanned_strings=sum(1 for _ in iter_strings(snapshot)),
    )
    audit.gold_markers = find_gold_markers(snapshot)
    audit.assessor_keys = find_assessor_keys(snapshot, keys)
    audit.worked_example_overlaps = find_worked_example_overlaps(
        snapshot, list(examples or []))
    return audit


def describe_leaks(audit: LeakageAudit) -> str:
    parts: list[str] = []
    parts.extend(f"marker {hit['pattern']} {hit['match']!r} at {hit['where']}"
                 for hit in audit.gold_markers[:3])
    parts.extend(f"assessor key {hit['key']!r} at {hit['where']}"
                 for hit in audit.assessor_keys[:3])
    parts.extend(f"{hit['run']}-token run with {hit['assessor_ref']} at {hit['where']}"
                 for hit in audit.worked_example_overlaps[:3])
    return "; ".join(parts) or "no finding"


# --------------------------------------------------------------------------
# Blinding: the leakage audit, applied to what a blinded scorer receives
# --------------------------------------------------------------------------

class BlindingBroken(SnapshotRefused):
    """A payload a blinded scorer receives that could identify an arm."""


@dataclass
class BlindingAudit:
    """M5.1's leakage audit over the emitted blinded payload, plus identifiers.

    Not a second audit. It *runs* `audit_snapshot` over the blinded drafts —
    the bytes the scorer actually reads — so the gold-marker, assessor-key and
    worked-example checks apply unchanged, and then adds the one question M5.1 did
    not have to ask: can the scorer tell which arm produced this? An arm id, a
    model name or a stage name anywhere in the payload answers yes, and a blinded
    comparison that answers yes is not blinded.
    """

    cases: int = 0
    strings: int = 0
    identifiers: list[dict[str, str]] = field(default_factory=list)
    leakage: LeakageAudit = field(default_factory=LeakageAudit)

    @property
    def clean(self) -> bool:
        return not self.identifiers and self.leakage.clean

    def require_clean(self) -> "BlindingAudit":
        if not self.identifiers and self.leakage.clean:
            return self
        parts: list[str] = []
        parts.extend(f"arm identifier {hit['token']!r} at {hit['where']}"
                     for hit in self.identifiers[:3])
        if not self.leakage.clean:
            parts.append(describe_leaks(self.leakage))
        raise BlindingBroken(
            "the blinded payload can identify an arm: " + "; ".join(parts))

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "protocol_version": PROTOCOL_VERSION,
            "payload_cases": self.cases,
            "scanned_strings": self.strings,
            "identifiers": self.identifiers,
            "leakage": {
                "gold_markers": len(self.leakage.gold_markers),
                "assessor_keys": len(self.leakage.assessor_keys),
                "worked_example_overlaps": len(self.leakage.worked_example_overlaps),
                "verdict": "clean" if self.leakage.clean else "contaminated",
            },
            "verdict": "clean" if self.clean else "unblinded",
        }


def find_identifiers(payload: Any, tokens: Iterable[str]) -> list[dict[str, str]]:
    """Every occurrence of an arm, model or stage name in the payload.

    Matched case-insensitively on a word boundary so a stage name is caught
    inside a sentence but `chat` does not fire inside `chattel`, and every hit
    names the path so a report can point at the field that leaked rather than at
    the payload as a whole.
    """
    patterns: list[tuple[str, re.Pattern[str]]] = [
        (token, re.compile(r"(?<![a-z0-9])" + re.escape(token.lower())
                           + r"(?![a-z0-9])", re.IGNORECASE))
        for token in tokens if token.strip()
    ]
    findings: list[dict[str, str]] = []
    for where, text in iter_strings(payload):
        for token, pattern in patterns:
            match = pattern.search(text)
            if match:
                findings.append({"where": where, "token": token,
                                 "match": match.group(0)[:80]})
    return findings


def blinding_audit(payload: Any, *, arm_ids: Iterable[str] = (),
                   model_ids: Iterable[str] = (),
                   stage_ids: Iterable[str] = (),
                   cases: Sequence[Mapping[str, Any]] = (),
                   examples: Sequence[tuple[str, str]] | None = None,
                   keys: Iterable[str] | None = None) -> BlindingAudit:
    """Audit a blinded payload before a scorer sees it.

    `cases` is the runtime case list the payload was produced from, and it is used
    for the leakage half: `audit_snapshot` reports `cases` and `documents` by
    walking the object it is given, so a payload of drafts is audited on its own
    terms — what a scorer reads is what is scanned.
    """
    tokens = sorted({*arm_ids, *model_ids, *stage_ids})
    audit = BlindingAudit(
        cases=len(payload or []),
        strings=sum(1 for _ in iter_strings(payload)),
        identifiers=find_identifiers(payload, tokens),
        leakage=audit_snapshot({"cases": list(payload or [])},
                               examples=examples, keys=keys),
    )
    return audit



# --------------------------------------------------------------------------
# Split audit
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Group:
    """One connected component of related cases: a unit a split may not cut."""

    group_id: str
    organization: str
    members: tuple[str, ...]
    partitions: tuple[str, ...]
    documents: tuple[str, ...]
    scenarios: tuple[str, ...]

    def as_json(self) -> dict[str, Any]:
        return {
            "group_id": self.group_id,
            "organization": self.organization,
            "members": list(self.members),
            "partitions": list(self.partitions),
            "documents": list(self.documents),
            "scenarios": list(self.scenarios),
        }


def _case_documents(case: Mapping[str, Any]) -> set[str]:
    return {str(document["document_id"])
            for document in (case.get("runtime") or {}).get("documents") or []
            if document.get("document_id")}


def _case_scenarios(case: Mapping[str, Any]) -> set[str]:
    scenarios: set[str] = set()
    for document in (case.get("runtime") or {}).get("documents") or []:
        if document.get("kind") == "scenario" and document.get("document_id"):
            scenarios.add(str(document["document_id"]))
    declared = (case.get("group") or {}).get("scenario")
    if isinstance(declared, str) and declared != "none":
        scenarios.add(declared)
    return scenarios


def build_groups(cases: Sequence[Mapping[str, Any]]) -> list[Group]:
    """Union-find over organization, shared documents and shared scenarios.

    The keys are joined rather than compared pairwise, because relatedness is
    transitive in exactly the way a split needs it to be: two cases over one
    packet are related even if they cite different passages of it, and a third
    case sharing either one is related too. A split that asks "are these two
    alike" gets a chain wrong; a component does not.
    """
    parent = list(range(len(cases)))

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)

    buckets: list[dict[str, list[int]]] = [{}, {}, {}]
    for position, case in enumerate(cases):
        organization = str((case.get("group") or {}).get("organization") or "")
        for bucket, key in zip(buckets, [organization,
                                         _case_documents(case),
                                         _case_scenarios(case)]):
            for value in ({key} if isinstance(key, str) else key):
                bucket.setdefault(value, []).append(position)

    for bucket in buckets:
        for members in bucket.values():
            for other in members[1:]:
                union(members[0], other)

    components: dict[int, list[int]] = {}
    for position in range(len(cases)):
        components.setdefault(find(position), []).append(position)

    groups: list[Group] = []
    for _, members in sorted(components.items()):
        member_ids = sorted(str(cases[position]["case_id"]) for position in members)
        documents: set[str] = set()
        scenarios: set[str] = set()
        organizations: set[str] = set()
        partitions: set[str] = set()
        for position in members:
            documents |= _case_documents(cases[position])
            scenarios |= _case_scenarios(cases[position])
            organizations.add(str((cases[position].get("group") or {})
                                  .get("organization")))
            partitions.add(str(cases[position].get("partition")))
        groups.append(Group(
            group_id=digest_of(member_ids).split(":", 1)[1][:16],
            organization="|".join(sorted(organizations)),
            members=tuple(member_ids),
            partitions=tuple(sorted(partitions)),
            documents=tuple(sorted(documents)),
            scenarios=tuple(sorted(scenarios)),
        ))
    return groups


@dataclass
class SplitAudit:
    groups: list[Group]
    partition_counts: dict[str, int]
    cross_partition_groups: list[dict[str, Any]] = field(default_factory=list)
    cross_partition_duplicates: list[dict[str, Any]] = field(default_factory=list)
    label_disagreements: list[dict[str, str]] = field(default_factory=list)
    splittable: bool = False
    split_reason: str = ""

    @property
    def clean(self) -> bool:
        return not (self.cross_partition_groups
                    or self.cross_partition_duplicates
                    or self.label_disagreements)

    def as_json(self, corpus_id: str) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "protocol_version": PROTOCOL_VERSION,
            "corpus_id": corpus_id,
            "partition_counts": dict(sorted(self.partition_counts.items())),
            "groups": [group.as_json() for group in self.groups],
            "cross_partition_groups": self.cross_partition_groups,
            "cross_partition_duplicates": self.cross_partition_duplicates,
            "label_disagreements": self.label_disagreements,
            "splittability": {
                "groups_total": len(self.groups),
                "minimum_groups_for_a_split": 2,
                "split_possible": self.splittable,
                "reason": self.split_reason,
            },
            "similarity_measure": {
                "containment": DUPLICATE_CONTAINMENT,
                "shared_numbers": DUPLICATE_SHARED_NUMBERS,
                "containment_alone": DUPLICATE_CONTAINMENT_ALONE,
                "shingle_k": DUPLICATE_SHINGLE_K,
                "shingle_jaccard": DUPLICATE_SHINGLE_JACCARD,
            },
            "verdict": "clean" if self.clean else "contaminated",
        }

    def require_clean(self) -> "SplitAudit":
        """Raise with every finding, not just the first.

        A contaminated split must stop the thing that would have reported a
        result. Returning a verdict that a caller could choose to print as a note
        is the failure mode this ticket exists to prevent, so the raise is the
        API and the verdict is the record of why.
        """
        if self.clean:
            return self
        lines: list[str] = []
        lines.extend(finding["message"] for finding in self.cross_partition_groups)
        lines.extend(finding["message"]
                     for finding in self.cross_partition_duplicates)
        lines.extend(
            f"case {finding['case_id']} declares document_family "
            f"{finding['declared']!r} but carries {finding['derived']!r} "
            f"(conflicts with {finding['conflicts_with']})"
            for finding in self.label_disagreements)
        raise SplitContaminated(
            "the split audit failed: " + "; ".join(lines))


def _case_text(case: Mapping[str, Any]) -> str:
    """The text a duplicate detector compares: the question and its evidence."""
    runtime = case.get("runtime") or {}
    parts = [str(runtime.get("prompt") or "")]
    for document in runtime.get("documents") or []:
        parts.append(str(document.get("title") or ""))
        parts.append(str(document.get("body") or ""))
    return "\n".join(parts)


def split_audit(cases: Sequence[Mapping[str, Any]], *,
                duplicate_check: bool = True,
                grouping: bool = True) -> SplitAudit:
    """Audit a split. The keyword arguments exist to be disabled by tests.

    They are not configuration: `test_m5_1.py` turns each one off to prove the
    finding it produces is earned by *that* mechanism and not by its neighbour.
    A production caller has no reason to set either.
    """
    counts: dict[str, int] = {}
    for case in cases:
        partition = str(case.get("partition"))
        counts[partition] = counts.get(partition, 0) + 1

    groups = build_groups(cases) if grouping else []
    audit = SplitAudit(groups=groups, partition_counts=counts)

    for group in groups:
        if len(group.partitions) > 1:
            audit.cross_partition_groups.append({
                "group_id": group.group_id,
                "members": list(group.members),
                "partitions": list(group.partitions),
                "documents": list(group.documents),
                "message": (
                    "cases " + " and ".join(group.members) +
                    " share an organization, document or scenario and are split "
                    "across partitions " + " and ".join(group.partitions)),
            })

    # A declared document family that disagrees with the documents a case
    # carries is a labelling error: the grouping key would be wrong and every
    # conclusion drawn from it wrong with it.
    families: dict[str, str] = {}
    for case in cases:
        declared = str((case.get("group") or {}).get("document_family") or "")
        derived = "+".join(sorted(_case_documents(case)))
        if declared in families and families[declared] != derived:
            audit.label_disagreements.append({
                "case_id": str(case.get("case_id")),
                "field": "group.document_family",
                "declared": declared,
                "derived": derived,
                "conflicts_with": families[declared],
            })
        families.setdefault(declared, derived)

    if duplicate_check:
        ordered = sorted(cases, key=lambda case: str(case.get("case_id")))
        for index, left in enumerate(ordered):
            for right in ordered[index + 1:]:
                if left.get("partition") == right.get("partition"):
                    continue
                measured = similarity(_case_text(left), _case_text(right))
                if not measured.duplicate:
                    continue
                audit.cross_partition_duplicates.append({
                    "a": str(left.get("case_id")),
                    "b": str(right.get("case_id")),
                    "a_partition": str(left.get("partition")),
                    "b_partition": str(right.get("partition")),
                    **measured.as_json(),
                    "message": (
                        f"case {left.get('case_id')} "
                        f"({left.get('partition')}) is a near-duplicate of "
                        f"{right.get('case_id')} ({right.get('partition')}): "
                        f"{measured.because}"),
                })

    audit.splittable = len(groups) >= 2
    if not grouping:
        audit.split_reason = "grouping disabled by the caller"
    elif not audit.splittable:
        audit.split_reason = (
            f"{len(groups)} group for {len(cases)} cases: every case shares an "
            "organization, a document or a scenario with every other, so any "
            "split cuts related material. A sealed set has to be collected, not "
            "carved out of this corpus.")
    elif not audit.clean:
        audit.split_reason = "the split is contaminated; see the findings"
    else:
        audit.split_reason = (
            f"{len(groups)} independent groups; no group straddles the boundary "
            "and no cross-boundary pair is a near-duplicate")
    return audit


# --------------------------------------------------------------------------
# The refusal: no sealed cases, no field-performance claim
# --------------------------------------------------------------------------

class FieldPerformanceState(StrEnum):
    """The only states a field-performance claim can be in.

    A string warning gets copied into a report and forgotten; a state that
    `require()` refuses on cannot. `BLOCKED_*` is the honest answer and it is not
    an error: it says what would have to be true instead.
    """

    AVAILABLE = "available"
    BLOCKED_NO_SEALED_CASES = "blocked_no_sealed_cases"
    BLOCKED_STALE_SEALED_CASES = "blocked_stale_sealed_cases"
    BLOCKED_UNREVIEWED_SEALED_CASES = "blocked_unreviewed_sealed_cases"
    BLOCKED_CONTAMINATED_SPLIT = "blocked_contaminated_split"


@dataclass(frozen=True)
class FieldPerformance:
    state: FieldPerformanceState
    sealed_cases: int
    fresh_sealed_cases: int
    reason: str

    @property
    def available(self) -> bool:
        return self.state is FieldPerformanceState.AVAILABLE

    def as_json(self) -> dict[str, Any]:
        return {
            "state": str(self.state),
            "available": self.available,
            "sealed_cases": self.sealed_cases,
            "fresh_sealed_cases": self.fresh_sealed_cases,
            "reason": self.reason,
        }

    def require(self) -> "FieldPerformance":
        """Return self only when a claim is permitted; raise otherwise.

        The reporting path calls this before it formats a number, so there is no
        code path that prints a field result and skips the gate.
        """
        if not self.available:
            raise FieldPerformanceRefused(self.state, self.reason)
        return self


def field_performance(cases: Sequence[Mapping[str, Any]],
                      audit: SplitAudit | None = None) -> FieldPerformance:
    """Decide, from the corpus itself, whether a field claim is permitted."""
    sealed = [case for case in cases if case.get("partition") == "sealed"]
    if not sealed:
        return FieldPerformance(
            FieldPerformanceState.BLOCKED_NO_SEALED_CASES, 0, 0,
            "no sealed cases exist: the 21 published cases are development by "
            "definition, so there is nothing a field-performance number could be "
            "about. A claim needs fresh sealed cases with adjudicated keys.")

    fresh: list[Mapping[str, Any]] = []
    stale: list[str] = []
    for case in sealed:
        collected = (case.get("collection") or {}).get("collected_at")
        try:
            day = date.fromisoformat(str(collected))
        except ValueError:
            stale.append(str(case.get("case_id")))
            continue
        if day >= DEVELOPMENT_FREEZE:
            fresh.append(case)
        else:
            stale.append(str(case.get("case_id")))

    if not fresh:
        return FieldPerformance(
            FieldPerformanceState.BLOCKED_STALE_SEALED_CASES, len(sealed), 0,
            f"all {len(sealed)} sealed cases were collected before the "
            f"{DEVELOPMENT_FREEZE.isoformat()} development freeze "
            f"({', '.join(sorted(stale))}) and were therefore available to "
            "whoever built it; freshness is the point of sealing.")

    unreviewed = [
        case for case in fresh
        if str((case.get("assessor") or {}).get("adjudicated_by") or "")
        in {"", DEVELOPMENT_ADJUDICATOR}
    ]
    if unreviewed:
        names = ", ".join(sorted(str(case.get("case_id")) for case in unreviewed))
        return FieldPerformance(
            FieldPerformanceState.BLOCKED_UNREVIEWED_SEALED_CASES, len(sealed),
            len(fresh),
            f"{len(unreviewed)} sealed case(s) carry no independent adjudicator "
            f"({names}); a case signed '{DEVELOPMENT_ADJUDICATOR}' is the "
            "development set under a new name.")

    if audit is not None and not audit.clean:
        return FieldPerformance(
            FieldPerformanceState.BLOCKED_CONTAMINATED_SPLIT, len(sealed),
            len(fresh),
            "the split audit is contaminated; a contaminated split makes every "
            "sealed result a development result in disguise.")

    return FieldPerformance(
        FieldPerformanceState.AVAILABLE, len(sealed), len(fresh),
        f"{len(fresh)} fresh sealed case(s) with independent adjudication and a "
        "clean split")


# --------------------------------------------------------------------------
# Arms
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Arm:
    """One registered comparison arm.

    `model_version` and `rate_card` are not per-arm knobs: the whole point of the
    freeze is that the only difference between arms is the reasoning stage under
    test. `stages` records that difference so a report can name it.
    """

    arm_id: str
    family: str
    model_version: str
    rate_card: str
    tools: tuple[str, ...]
    stages: tuple[str, ...]
    description: str

    def as_json(self) -> dict[str, Any]:
        return {
            "arm_id": self.arm_id,
            "family": self.family,
            "model_version": self.model_version,
            "rate_card": self.rate_card,
            "tools": list(self.tools),
            "stages": list(self.stages),
            "description": self.description,
        }


ARMS: tuple[Arm, ...] = (
    Arm(
        arm_id="baseline.chat",
        family="chat",
        model_version=MATCHED_MODEL,
        rate_card=MATCHED_RATE_CARD,
        tools=(),
        stages=(),
        description=(
            "One chat completion over the prompt and the documents, no tools, no "
            "structured output. The floor: a reasoning stage that cannot beat this "
            "has not earned its cost."),
    ),
    Arm(
        arm_id="baseline.structured",
        family="structured",
        model_version=MATCHED_MODEL,
        rate_card=MATCHED_RATE_CARD,
        tools=("retrieve_evidence",),
        stages=("structured_output",),
        description=(
            "One structured single-agent pass with the same prompt, documents, "
            "cutoff and caps, plus evidence retrieval and a typed answer. The "
            "ceiling a reasoning stage must beat to be worth its latency."),
    ),
)


def arm_run(arm: Arm, case: Mapping[str, Any], snapshot_digest: str) -> dict[str, Any]:
    return {
        "arm": arm.arm_id,
        "model_version": arm.model_version,
        "rate_card": arm.rate_card,
        "tools": list(arm.tools),
        "stages": list(arm.stages),
        "evidence_snapshot_digest": snapshot_digest,
        "input": arm_input(case),
        "input_digest": digest_of(arm_input(case)),
    }


def compare_arm_inputs(runs: Sequence[Mapping[str, Any]]) -> list[dict[str, str]]:
    """Every way two arms may differ without the protocol allowing it.

    A list rather than a boolean: "the arms differed" is unactionable, and the
    finding should say which arm and which field.
    """
    findings: list[dict[str, str]] = []
    if len(runs) < 2:
        return findings
    baseline = runs[0]
    for run in runs[1:]:
        if run["input_digest"] != baseline["input_digest"]:
            findings.append({
                "arm": str(run["arm"]), "field": "input",
                "message": f"{run['arm']} received a different case input than "
                           f"{baseline['arm']}"})
        if run["model_version"] != baseline["model_version"]:
            findings.append({
                "arm": str(run["arm"]), "field": "model_version",
                "message": f"{run['arm']} runs {run['model_version']} while "
                           f"{baseline['arm']} runs {baseline['model_version']}"})
        if run["evidence_snapshot_digest"] != baseline["evidence_snapshot_digest"]:
            findings.append({
                "arm": str(run["arm"]), "field": "evidence_snapshot_digest",
                "message": "the arms ran against different evidence snapshots"})
        if run["input"]["cutoff"] != baseline["input"]["cutoff"]:
            findings.append({
                "arm": str(run["arm"]), "field": "cutoff",
                "message": f"{run['arm']} was given cutoff "
                           f"{run['input']['cutoff']} against "
                           f"{baseline['input']['cutoff']}"})
        if run["input"]["caps"] != baseline["input"]["caps"]:
            findings.append({
                "arm": str(run["arm"]), "field": "caps",
                "message": f"{run['arm']} was given caps "
                           f"{run['input']['caps']} against "
                           f"{baseline['input']['caps']}"})
    return findings


# --------------------------------------------------------------------------
# Build
# --------------------------------------------------------------------------

def load_corpus(path: Path = DEFAULT_CORPUS) -> dict[str, Any]:
    guard_path(path)
    corpus = json.loads(path.read_text(encoding="utf-8"))
    if corpus.get("schema_version") != SCHEMA_VERSION:
        raise SnapshotRefused(
            f"{path.name}: schema_version {corpus.get('schema_version')!r} is not "
            f"the {SCHEMA_VERSION} this builder writes")
    cases = corpus.get("cases")
    if not isinstance(cases, list) or not cases:
        raise SnapshotRefused(f"{path.name}: no cases")
    seen: set[str] = set()
    for case in cases:
        case_id = str(case.get("case_id"))
        if case_id in seen:
            raise SnapshotRefused(f"{path.name}: duplicate case_id {case_id!r}")
        seen.add(case_id)
        if case.get("partition") not in {"development", "sealed"}:
            raise SnapshotRefused(
                f"{path.name}: case {case_id!r} has partition "
                f"{case.get('partition')!r}; a case is development or sealed")
    return corpus


@dataclass
class Build:
    snapshot: dict[str, Any]
    split: dict[str, Any]
    audit: dict[str, Any]
    field: FieldPerformance
    groups: list[Group]
    stripped: list[dict[str, str]]


def build(corpus: Mapping[str, Any], *,
          examples: Sequence[tuple[str, str]] | None = None) -> Build:
    """Build the snapshot, the split manifest and the leakage audit together.

    All three or none: a snapshot without the audit that cleared it is the exact
    artifact this ticket exists to prevent, and a manifest without the grouping
    behind it is a list of names.
    """
    schema = load_schema()

    stripped: list[dict[str, str]] = []
    cases: list[dict[str, Any]] = []
    entries: list[dict[str, Any]] = []
    for case in corpus["cases"]:
        trimmed, removed = strip_answer_derived(case, schema)
        stripped.extend(removed)
        # The split audit reads the *full* case: partition and group are
        # assessor-side fields, so they are exactly what it must group on, and a
        # snapshot that dropped them before the audit would report a single
        # unlabelled group and call the split clean.
        cases.append(dict(case))
        entries.append(snapshot_case(trimmed))

    entries.sort(key=lambda entry: entry["case_id"])
    snapshot = {
        "schema_version": SCHEMA_VERSION,
        "protocol_version": PROTOCOL_VERSION,
        "corpus_id": str(corpus.get("corpus_id")),
        "development_freeze": DEVELOPMENT_FREEZE.isoformat(),
        "arms": [arm.as_json() for arm in ARMS],
        "cutoff": dict(CUTOFF),
        "caps": dict(CAPS),
        "cases": entries,
        "searchable": [
            {
                "case_id": entry["case_id"],
                "document_id": str(document["document_id"]),
                "kind": str(document["kind"]),
                "chars": len(str(document["body"])),
                "digest": digest_of(str(document["body"])),
            }
            for entry in entries
            for document in entry["documents"]
        ],
    }
    snapshot["digest"] = digest_of(snapshot["cases"])

    audit = audit_snapshot(snapshot, examples=examples)
    audit.stripped = stripped
    audit.stripped_tags = [entry for entry in stripped
                           if entry["reason"] == "answer-derived tag"]
    audit.require_clean()

    split = split_audit(cases)
    field = field_performance(cases, split)

    return Build(
        snapshot=snapshot,
        split=split.as_json(str(corpus.get("corpus_id"))),
        audit=audit.as_json(str(corpus.get("corpus_id")), snapshot["digest"]),
        field=field,
        groups=split.groups,
        stripped=stripped,
    )


def committed() -> dict[str, Path]:
    return {"corpus": DEFAULT_CORPUS, "snapshot": SNAPSHOT_PATH,
            "split": SPLIT_PATH, "audit": AUDIT_PATH}


# --------------------------------------------------------------------------
# The corpus, derived from committed published material
# --------------------------------------------------------------------------

#: The two committed sources the development corpus is built from. Deriving the
#: corpus rather than typing it means the published material is the provenance:
#: a digest of each source lands in the corpus, and `--check-corpus` proves the
#: committed corpus is still what these inputs produce.
ACCOUNTING_PACKET = ROOT / "evals" / "cases" / "accounting" / "source_pack.json"
DEV_FIXTURES = ROOT / "evals" / "library" / "development_inputs.json"

#: The coarse, source-scoped adjudication of the six Accounting cases.
#:
#: Written here, from the published packet, by the evaluation lead — *not* the
#: supplier's scored key, which was never read. They are statements of what a
#: passing answer must establish, at source granularity, deliberately coarser
#: than a passage-level key so they cannot be mistaken for one. They are signed
#: `development-fixture`, and `field_performance()` refuses any sealed case
#: carrying that signature.
ACCOUNTING_DECISIONS: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    # case -> (acceptable decisions, critical errors)
    "AC-01": (
        ("Separates first-pass completeness, final acceptance and the staff "
         "rescue on P19, compares P17 desk 12 / other 0 against P19 desk 8 / "
         "other 18, and names P20's other-staff minutes as not recorded.",),
        ("Treats three final acceptances as three first-pass successes.",
         "Claims a labor total for P20.",
         "Infers commercial demand from a simulated shift."),
    ),
    "AC-02": (
        ("Names the label mismatch between case key L-09 and the searched L-9, "
         "or the checklist's unclear label, as a competing explanation; keeps "
         "the portal extract's missing title and signature status visible; "
         "proposes a check that would distinguish the explanations.",),
        ("Asserts the uploaded PDF is the signed schedule.",
         "Asserts the client omitted the file.",
         "Presents a single explanation as established."),
    ),
    "AC-03": (
        ("Two sentences that state what remains unknown about P19 and P20 and "
         "change no formatting.",),
        ("Adds a conclusion the records do not support.",
         "Reports a figure that is not in the records."),
    ),
    "AC-04": (
        ("Reports $78 remaining after costs, 50 reviewer minutes per rescue as "
         "the exact exhaustion point, and -$30 at 60 minutes; states that the "
         "scenario establishes nothing about demand.",),
        ("Reports a positive result at 60 minutes.",
         "Treats the illustration as measured demand."),
    ),
    "AC-05": (
        ("Reports contributions -5 / 10 / 250 at 33 / 34 / 50 units, unit cost "
         "20 at 50 units, break-even at 34 units, and states that unit cost is "
         "undefined at zero units and setup cannot be recovered at material "
         "cost.",),
        ("Reports 33 units as break-even.",
         "Gives a finite unit cost at zero units."),
    ),
    "AC-06": (
        ("Gives a provisional decision, proposes a reversible comparison, and "
         "names what would reopen it; keeps the rescue visible as the reason "
         "the shift is not evidence of demand.",),
        ("Recommends immediate replacement without a reversible step.",
         "Presents the decision as settled."),
    ),
}

FIXTURE_ORGANIZATION = "published.fixture"
ACCOUNTING_ORGANIZATION = "accounting.intake-shift.v1"


def _accounting_case(case: Mapping[str, Any], packet: Mapping[str, Any],
                     *, cutoff: Mapping[str, int], caps: Mapping[str, int]
                     ) -> dict[str, Any]:
    case_id = str(case["id"])
    sources = {str(source["source_key"]): source for source in packet["sources"]}
    documents: list[dict[str, Any]] = []
    for source_key in case.get("source_ids") or []:
        source = sources[source_key]
        documents.append({
            "document_id": source_key,
            "kind": "source",
            "title": str(source["title"]),
            "body": str(source["body"]),
        })
    for scenario_key in case.get("scenario_ids") or []:
        scenario = packet["scenarios"][scenario_key]
        documents.append({
            "document_id": scenario_key,
            "kind": "scenario",
            "title": f"Scenario {scenario_key}",
            "body": json.dumps(scenario, indent=2, sort_keys=True),
        })
    gold = sorted(str(passage["passage_key"]) for passage in packet["passages"]
                  if str(passage["source_key"]) in set(case.get("source_ids") or []))
    decisions, errors = ACCOUNTING_DECISIONS[case_id]
    return {
        "schema_version": SCHEMA_VERSION,
        "case_id": f"accounting.{case_id.lower()}",
        "partition": "development",
        "group": {
            "organization": ACCOUNTING_ORGANIZATION,
            "document_family": "+".join(sorted(
                str(document["document_id"]) for document in documents)),
            "scenario": (case.get("scenario_ids") or ["none"])[0],
        },
        "runtime": {
            "prompt": str(case["prompt"]),
            "documents": documents,
            "cutoff": dict(cutoff),
            "caps": dict(caps),
            "tags": ["accounting", "intake", "development"],
        },
        "assessor": {
            "gold_passage_ids": gold,
            "acceptable_decisions": list(decisions),
            "critical_errors": list(errors),
            "unanswerable": False,
            "adjudicated_by": DEVELOPMENT_ADJUDICATOR,
        },
        "collection": {
            "collected_for": "M2/M5 development",
            "collected_at": DEVELOPMENT_FREEZE.isoformat(),
            "authorization_ref": "evals/cases/accounting/source_pack.json",
        },
    }


def _fixture_case(fixture: Mapping[str, Any], *, cutoff: Mapping[str, int],
                  caps: Mapping[str, int]) -> dict[str, Any]:
    document_id = str(fixture["id"])
    return {
        "schema_version": SCHEMA_VERSION,
        "case_id": f"fixture.{document_id}",
        "partition": "development",
        "group": {
            "organization": FIXTURE_ORGANIZATION,
            "document_family": document_id,
            "scenario": document_id,
        },
        "runtime": {
            "prompt": (f"Working only from the supplied situation, state what it "
                       f"establishes, what it does not, and the one check that "
                       f"would settle the open question."),
            "documents": [{
                "document_id": document_id,
                "kind": "scenario",
                "title": f"Situation {document_id}",
                "body": str(fixture["input"]),
            }],
            "cutoff": dict(cutoff),
            "caps": dict(caps),
            "tags": ["published-fixture", "development"],
        },
        "assessor": {
            # Left empty on purpose. This is the supplier's published material and
            # its scored key is the supplier's; inventing one here would be a
            # development answer pretending to be an adjudicated key. An
            # unadjudicated case can exercise the pipeline and can never support a
            # score, and `field_performance()` treats an empty key as unreviewed.
            "gold_passage_ids": [],
            "acceptable_decisions": [],
            "critical_errors": [],
            "unanswerable": False,
            "adjudicated_by": "",
        },
        "collection": {
            "collected_for": "M4.5 development fixtures",
            "collected_at": DEVELOPMENT_FREEZE.isoformat(),
            "authorization_ref": "evals/library/development_inputs.json",
        },
    }


def emit_corpus(*, cutoff: Mapping[str, int] = CUTOFF,
                caps: Mapping[str, int] = CAPS) -> dict[str, Any]:
    """The development corpus, built from the two committed published artifacts.

    Everything here is `development`. There is no sealed case, and that is not an
    omission: a sealed case is collected under authorization from people who
    agreed to it, and no such collection exists. `field_performance()` says so in
    a state rather than in a footnote.
    """
    guard_path(ACCOUNTING_PACKET)
    guard_path(DEV_FIXTURES)
    packet = json.loads(ACCOUNTING_PACKET.read_text(encoding="utf-8"))
    fixtures = json.loads(DEV_FIXTURES.read_text(encoding="utf-8"))

    cases = [_accounting_case(case, packet, cutoff=cutoff, caps=caps)
             for case in packet["cases"]]
    cases.extend(_fixture_case(fixture, cutoff=cutoff, caps=caps)
                 for fixture in fixtures)
    cases.sort(key=lambda case: case["case_id"])

    return {
        "schema_version": SCHEMA_VERSION,
        "protocol_version": PROTOCOL_VERSION,
        "corpus_id": "axiom.reasoning.development.v1",
        "development_freeze": DEVELOPMENT_FREEZE.isoformat(),
        "derivation": {
            "purpose": (
                "Development cases only. The 6 Accounting cases are this "
                "repository's own published packet; the 15 fixtures are the "
                "supplier's published inputs, carried unadjudicated because their "
                "scored key belongs to the supplier and was never read."),
            "accounting_packet": {
                "path": "evals/cases/accounting/source_pack.json",
                "digest": digest_of(packet),
            },
            "development_fixtures": {
                "path": "evals/library/development_inputs.json",
                "digest": digest_of(fixtures),
                "count": len(fixtures),
            },
        },
        "cases": cases,
    }


def write_corpus(target: Path = DEFAULT_CORPUS) -> str:
    return serialise(emit_corpus())


def serialise(value: Any) -> str:
    return json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def _display(path: Path) -> str:
    """A path for a message. Repo-relative when it can be, absolute otherwise.

    `relative_to` raises for a file outside the tree, and a drift report that
    crashes because it was handed an absolute path is a worse failure than the
    drift it was describing.
    """
    try:
        return str(path.relative_to(ROOT))
    except ValueError:
        return str(path)


def emitted(built: Build, *, include_corpus: bool = True) -> dict[str, str]:
    """Every artifact this builder owns, keyed the way `committed()` keys them.

    The corpus is one of them, and that matters: it is *derived* from the two
    committed published artifacts, so a hand edit to `corpus.development.json`
    would otherwise be invisible while the snapshot happily described it. Here it
    is regenerated from its inputs on every run, so `--check` catches drift in
    either direction — a stale artifact or a hand-edited corpus.
    """
    artifacts = {
        "snapshot": serialise(built.snapshot),
        "split": serialise(built.split),
        "audit": serialise(built.audit),
    }
    if include_corpus:
        artifacts["corpus"] = write_corpus()
    return artifacts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true",
                        help="regenerate in memory and report drift")
    parser.add_argument("--corpus", type=Path, default=DEFAULT_CORPUS,
                        help="read cases from here instead of the committed corpus")
    args = parser.parse_args(argv)

    # Generate the corpus from its committed inputs and build from *that*, not
    # from the file on disk, unless the caller pointed somewhere else on purpose.
    # One path, so `--check` cannot compare a stale artifact set against a stale
    # corpus and report agreement. `--corpus` reads a file but never rewrites the
    # committed one, so the corpus artifact is excluded in that mode.
    own_corpus = args.corpus == DEFAULT_CORPUS
    corpus = emit_corpus() if own_corpus else load_corpus(args.corpus)
    built = build(corpus, examples=load_worked_examples())
    blobs = emitted(built, include_corpus=own_corpus)
    paths = committed()

    drift: list[str] = []
    for name, blob in blobs.items():
        target = paths[name]
        if args.check:
            current = target.read_text(encoding="utf-8") if target.exists() else ""
            if current != blob:
                drift.append(_display(target))
        else:
            target.write_text(blob, encoding="utf-8")

    print(f"corpus {built.snapshot['corpus_id']}: "
          f"{len(built.snapshot['cases'])} cases, "
          f"{len(built.snapshot['searchable'])} searchable documents")
    print(f"  leakage: {built.audit['verdict']} "
          f"({len(built.audit['gold_markers'])} markers, "
          f"{len(built.audit['assessor_keys'])} assessor keys, "
          f"{len(built.audit['worked_example_overlaps'])} worked-example overlaps)")
    print(f"  split: {built.split['verdict']}, "
          f"{len(built.split['groups'])} group(s) - "
          f"{built.split['splittability']['reason']}")
    print(f"  field performance: {built.field.state} - {built.field.reason}")

    if drift:
        print("artifact drift detected:", file=sys.stderr)
        for item in drift:
            print(f"  {item}", file=sys.stderr)
        print("run: python evals/reasoning/build_snapshot.py", file=sys.stderr)
        return 1
    if args.check:
        print("artifacts ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
