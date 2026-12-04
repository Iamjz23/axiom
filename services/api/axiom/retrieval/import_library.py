"""M4.5 — import the supplied business-mechanism library as a namespaced corpus.

The library is a supplied document (`seed/reference_cards.json`, 34 business
models, 57 sources, seven decision practices, two countercases, five field
studies and four benchmarks). This module turns it into records a notebook can
cite, and it does four things that are easy to get wrong:

**It reads the copy inside the repository.** The seed is committed at
`data/library/seed/`, byte for byte as supplied, and the import proves it consumed
the intended document: `original_sha256` (the digest the supplier's own manifest
declares), `seed_sha256` / `seed_sha256_lf` (the two byte forms a CRLF or LF
checkout can hold) and `document_sha256` (the canonical content identity, which is
invariant to both). A test that depended on a path in someone's Downloads folder
could not run in CI, and a digest that only matched one checkout's line endings
would fail on the other.

**It namespaces every reference.** Three business-model ids are *also* source ids
(`farm-share`, `event-catering`, `restaurant-channel`), and a card id like
`migration` is a plausible notebook node id too. So no record is ever addressed by
its bare id: the reference is `<namespace>/<id>` (`axiom.library.business_model/
shared-setup`) and the row identity is a UUID derived from that reference. A
collision is therefore not a naming convention anyone has to remember — it cannot
be expressed.

**The reference is derived from keys, never from insertion order.** The UUID is
`uuid5(NAMESPACE, "ref:<namespace>/<id>")`, so reordering the JSON, re-running the
import or importing into another database yields the same ids. Content is tracked
separately by a per-record digest: prose can be corrected without breaking a
citation, and the correction is still visible as a changed digest.

**The runtime corpus receives only source and reference fields.** The library's own
`evidence_rule` draws the line: *"Source observations describe the original
setting. Mechanisms, target conditions, probes and stop rules are AXIOM research
hypotheses. Grade an entry decision using local evidence."* What a source says, and
who said it, is reference material. The mechanism to adopt, the conditions to check,
the probe to run and the rule to stop on are the worked answer to a research
question — and the development evaluation asks exactly that question of 15
scenarios. Those fields are withheld from every runtime record and stored instead in
`evals/library/withheld.json`, under the evaluation namespace. Each runtime record
names the fields withheld from it (`withheld_fields`), so the omission is
reviewable rather than silent.

`python -m axiom.retrieval.import_library --check` re-derives every artifact and
reports drift, the same contract-drift pattern `packages/contracts/generate.py`
uses; `--write` regenerates them.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence
from uuid import UUID, uuid5

from ..domain.errors import invalid_operation

SCHEMA_VERSION = 1

#: The namespace every reference is derived from. A literal rather than
#: `NAMESPACE_URL`, so a Python release changing that constant cannot silently
#: renumber citations that are already stored in someone's notebook.
LIBRARY_NAMESPACE = UUID("0d5b7f2e-6c4a-4b31-9d0e-8a41c2f7b6d3")

REPO_ROOT = Path(__file__).resolve().parents[4]
LIBRARY_DIR = REPO_ROOT / "data" / "library"
SEED_DIR = LIBRARY_DIR / "seed"
CARDS_PATH = SEED_DIR / "reference_cards.json"
SEED_MANIFEST_PATH = SEED_DIR / "manifest.json"
CORPUS_DIR = LIBRARY_DIR / "reference_only"
CORPUS_PATH = CORPUS_DIR / "corpus.json"
MANIFEST_PATH = LIBRARY_DIR / "manifest.json"
EVALS_DIR = REPO_ROOT / "evals" / "library"
DEV_INPUTS_PATH = EVALS_DIR / "development_inputs.json"
DEV_MANIFEST_PATH = EVALS_DIR / "dev_manifest.json"
WITHHELD_PATH = EVALS_DIR / "withheld.json"

#: The counts the ticket names and the supplier's manifest declares. Kept as a
#: constant as well as read from the manifest: a manifest edited to match a
#: damaged seed must not be able to vouch for itself.
EXPECTED_COUNTS = {
    "sources": 57,
    "business_models": 34,
    "decision_practices": 7,
    "countercases": 2,
    "field_studies": 5,
    "industry_benchmarks": 4,
}

DEV_FIXTURE_COUNT = 15

#: The bytes of the supplied `seed/reference_cards.json`, as the handoff's own
#: file inventory records them. Pinned in code rather than read from the file it
#: checks. The supplier's `seed/manifest.json` also declares
#: `original_sha256 = c70d6f75…`, which is the digest of the *upstream*
#: `AXIOM Research Library.json` before it was re-serialised into this seed; the
#: import records that claim and states that it does not describe these bytes.
SUPPLIED_SHA256 = \
    "sha256:cc2ff9fd1c4943674831777b97fbac2da4dfe43d83300066f2e192956657c498"

DEV_NAMESPACE = "axiom.dev_eval.fixture"
WITHHELD_NAMESPACE = "axiom.eval.withheld"

#: Keys a record may never carry, whatever the family. These are the shapes an
#: answer takes when it leaks into a corpus: a worked example, an expected output,
#: a scoring key, a label that gives the case away. The seed is checked for them
#: before anything is mapped, so a later revision of the library that gains one
#: fails the import instead of shipping it.
FORBIDDEN_KEYS = frozenset({
    "answer", "answers", "expected", "expected_output", "outputs", "solution",
    "worked_example", "workings", "scoring_key", "public_key", "critical_error",
    "acceptance_fixtures", "label", "labels", "correct", "grading", "rubric",
    "reference_answer",
})

#: Fields whose value is a list of slugs rather than prose, so the string check
#: does not demand they be non-empty strings.
LIST_FIELDS = frozenset({"sources", "triggers", "challenged_models"})

_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_]*$")
_HTTP_RE = re.compile(r"^https?://", re.IGNORECASE)


# --------------------------------------------------------------------------
# The field policy: what a family requires, and what stays in the eval store
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Family:
    """One family of library record and the boundary that applies to it."""

    key: str                      # the JSON section, plural
    family: str                   # the singular name used in references
    namespace: str
    required: tuple[str, ...]
    optional: tuple[str, ...]
    withheld: tuple[str, ...]     # worked material: never in the runtime corpus
    precedent: bool               # can this family be transferred to a target?

    @property
    def allowed(self) -> tuple[str, ...]:
        return self.required + self.optional

    @property
    def text_fields(self) -> tuple[str, ...]:
        """The required fields whose value is prose, not a list."""
        return tuple(name for name in self.required
                     if name not in LIST_FIELDS)

    @property
    def source_fields(self) -> tuple[str, ...]:
        """The fields of this family that describe the original setting."""
        return tuple(name for name in self.allowed
                     if name not in self.withheld
                     and name not in {"id", "title", "sources", "triggers"})


FAMILIES: tuple[Family, ...] = (
    Family(
        key="business_models",
        family="business_model",
        namespace="axiom.library.business_model",
        required=("id", "title", "triggers", "source_observation",
                  "proposed_mechanism", "transfer_conditions", "field_test",
                  "reject_if", "sources"),
        optional=("workflow", "entry_point", "collection"),
        withheld=("proposed_mechanism", "transfer_conditions", "field_test",
                  "reject_if", "workflow", "entry_point", "collection"),
        precedent=True,
    ),
    Family(
        key="decision_practices",
        family="decision_practice",
        namespace="axiom.library.decision_practice",
        required=("id", "title", "person", "documented_example",
                  "decision_question", "field_action", "limit", "sources",
                  "triggers"),
        # `person` is attribution and stays; the practice itself is withheld.
        optional=(),
        withheld=("documented_example", "decision_question", "field_action",
                  "limit"),
        precedent=True,
    ),
    Family(
        key="countercases",
        family="countercase",
        namespace="axiom.library.countercase",
        required=("id", "title", "source_observation", "challenged_models",
                  "diagnostic", "field_test", "sources"),
        optional=(),
        # `challenged_models` is a revealing label: it names which models a case
        # invalidates, which is the conclusion, not the evidence for it.
        withheld=("challenged_models", "diagnostic", "field_test"),
        precedent=True,
    ),
    Family(
        key="field_studies",
        family="field_study",
        namespace="axiom.library.field_study",
        required=("id", "title", "source_observation", "application", "limit",
                  "sources"),
        optional=(),
        withheld=("application", "limit"),
        precedent=True,
    ),
    Family(
        key="industry_benchmarks",
        family="industry_benchmark",
        namespace="axiom.library.industry_benchmark",
        required=("id", "sources", "scope", "observation", "use"),
        optional=(),
        # A benchmark is a measured ratio in a named scope, not a mechanism with
        # conditions to satisfy, so it is reference material rather than a
        # precedent a transfer can be credited from.
        withheld=("use",),
        precedent=False,
    ),
)

FAMILY_BY_KEY: dict[str, Family] = {spec.key: spec for spec in FAMILIES}
FAMILY_BY_NAME: dict[str, Family] = {spec.family: spec for spec in FAMILIES}
SOURCE_NAMESPACE = "axiom.library.source"

#: Every key a runtime record may carry. The corpus is built key by key from this
#: list rather than by filtering the seed, so a new field in the supplied JSON
#: cannot flow into the runtime corpus by default.
RUNTIME_KEYS: tuple[str, ...] = (
    "kind", "ref", "record_id", "namespace", "family", "card_id", "title",
    "triggers", "source_observation", "person", "scope", "observation",
    "precedent", "source_ids", "sources", "withheld_fields", "content_digest",
)

SOURCE_KEYS: tuple[str, ...] = ("kind", "ref", "record_id", "namespace",
                                "family", "card_id", "title", "url", "locator",
                                "evidence_type", "content_digest")


# --------------------------------------------------------------------------
# Canonical forms
# --------------------------------------------------------------------------

def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":"))


def digest_of_bytes(raw: bytes) -> str:
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def digest_of_text(text: str) -> str:
    return digest_of_bytes(text.encode("utf-8"))


def document_digest(value: Any) -> str:
    """A content identity that survives reindentation and line endings.

    `digest_of_bytes` answers "are these the same bytes". That is the right
    question for proving the supplier's file was consumed, and the wrong one for
    a git checkout: `core.autocrlf` rewrites every line ending on Windows and
    back on Linux. This is the same document after parsing, so it is the identity
    that means the same thing on both.
    """
    return digest_of_text(canonical_json(value))


def ref_for(namespace: str, key: str) -> str:
    return f"{namespace}/{key}"


def record_uuid(ref: str) -> UUID:
    """The row identity of a reference: content-free, stable and local.

    Derived from the reference and the fixed namespace, so it does not change
    when the prose does and does not depend on the order the JSON lists records.
    """
    return uuid5(LIBRARY_NAMESPACE, f"ref:{ref}")


def _text(value: Any) -> str:
    return value if isinstance(value, str) else ""


# --------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------

def _fail(message: str, **field_errors: str) -> None:
    raise invalid_operation(
        message,
        field_errors=[{"path": path, "message": detail}
                      for path, detail in sorted(field_errors.items())],
    )


def _check_strings(section: str, identifier: str, record: Mapping[str, Any],
                   names: Iterable[str]) -> dict[str, str]:
    problems: dict[str, str] = {}
    for name in names:
        if name not in record:
            problems[f"{section}[{identifier}].{name}"] = "missing"
        elif not isinstance(record[name], str) or not record[name].strip():
            problems[f"{section}[{identifier}].{name}"] = \
                "must be a non-empty string"
    return problems


def _check_triggers(section: str, identifier: str,
                    record: Mapping[str, Any]) -> dict[str, str]:
    triggers = record.get("triggers")
    if not isinstance(triggers, list) or not triggers:
        return {f"{section}[{identifier}].triggers": "must be a non-empty list"}
    problems: dict[str, str] = {}
    for trigger in triggers:
        if not isinstance(trigger, str) or not _SLUG_RE.match(trigger):
            problems[f"{section}[{identifier}].triggers"] = \
                f"{trigger!r} is not a lowercase slug"
            break
    return problems


def validate_seed(seed: Mapping[str, Any], declared: Mapping[str, Any]) -> dict[str, int]:
    """Refuse a library that is not the document it claims to be.

    Returns the counts it verified. Every refusal is `invalid_operation` with a
    `field_errors` entry naming the JSON path, because "the library failed to
    import" with no address is a support ticket, not a diagnosis.
    """
    problems: dict[str, str] = {}
    for key in ("format_version", "title", "as_of", "evidence_rule", "sources",
                *FAMILY_BY_KEY):
        if key not in seed:
            problems[key] = "missing top-level section"

    counts = {key: len(seed[key]) for key in FAMILY_BY_KEY
              if isinstance(seed.get(key), list)}
    counts["sources"] = len(seed.get("sources") or {})
    if problems:
        _fail("the supplied library is missing a section the import maps",
              **problems)

    # The declared counts, checked against the file and against the ticket.
    declared_counts = dict(declared.get("counts") or {})
    for name, expected in EXPECTED_COUNTS.items():
        actual = counts[name]
        if actual != expected:
            problems[f"counts.{name}"] = \
                f"expected {expected} records, found {actual}"
        if declared_counts.get(name) != expected:
            problems[f"seed_manifest.counts.{name}"] = (
                f"the supplier's manifest declares {declared_counts.get(name)!r}, "
                f"which does not match the {expected} this import validates")
    if problems:
        _fail("the supplied library does not hold the counts the ticket names",
              **problems)

    sources = seed["sources"]
    if not isinstance(sources, dict):
        _fail("the source table must be an object keyed by source id")
    for source_id, source in sources.items():
        if not isinstance(source_id, str) or not _ID_RE.match(source_id):
            problems[f"sources.{source_id}"] = "source id is not a lowercase slug"
        if not isinstance(source, dict):
            problems[f"sources.{source_id}"] = "source must be an object"
            continue
        problems.update(_check_strings(
            "sources", source_id, source,
            ("title", "url", "locator", "evidence_type")))
        if isinstance(source.get("url"), str) and \
                not _HTTP_RE.match(source["url"]):
            problems[f"sources[{source_id}].url"] = "must be an http(s) address"
        unexpected = set(source) - {"title", "url", "locator", "evidence_type"}
        if unexpected:
            problems[f"sources[{source_id}]"] = \
                f"unexpected field(s): {sorted(unexpected)}"

    known_sources = set(sources)
    seen: dict[str, str] = {}
    for spec in FAMILIES:
        records = seed.get(spec.key) or []
        if not isinstance(records, list):
            problems[spec.key] = "must be a list"
            continue
        for position, record in enumerate(records):
            if not isinstance(record, dict):
                problems[f"{spec.key}[{position}]"] = "record must be an object"
                continue
            identifier = record.get("id")
            label = identifier if isinstance(identifier, str) else f"#{position}"
            if not isinstance(identifier, str) or not _ID_RE.match(identifier):
                problems[f"{spec.key}[{label}].id"] = \
                    "id must be a lowercase slug"
                continue
            if identifier in seen:
                problems[f"{spec.key}[{label}].id"] = (
                    f"duplicate id, already used by {seen[identifier]}")
            seen[identifier] = spec.key
            problems.update(_check_strings(spec.key, label, record,
                                           spec.text_fields))
            unexpected = set(record) - set(spec.allowed)
            if unexpected:
                problems[f"{spec.key}[{label}]"] = (
                    f"unexpected field(s) {sorted(unexpected)}; a field this "
                    "import does not know cannot be classified as source or "
                    "worked answer, so it is refused rather than guessed")
            forbidden = set(record) & FORBIDDEN_KEYS
            if forbidden:
                problems[f"{spec.key}[{label}]"] = (
                    f"evaluation content in the runtime seed: {sorted(forbidden)}")
            if "triggers" in spec.allowed:
                problems.update(_check_triggers(spec.key, label, record))
            source_ids = record.get("sources")
            if not isinstance(source_ids, list) or not source_ids:
                problems[f"{spec.key}[{label}].sources"] = \
                    "a card must cite at least one source"
                continue
            for source_id in source_ids:
                if source_id not in known_sources:
                    # The VERIFY clause: an unknown source ID fails validation.
                    problems[f"{spec.key}[{label}].sources"] = (
                        f"unknown source id {source_id!r}; the library declares "
                        f"{len(known_sources)} sources and this is not one of them")
            duplicates = [item for item in set(source_ids)
                          if source_ids.count(item) > 1]
            if duplicates:
                problems[f"{spec.key}[{label}].sources"] = \
                    f"cites {sorted(duplicates)} twice"

    # A countercase that challenges a model the library does not hold is a
    # dangling reference: the reader cannot follow it and the import cannot
    # resolve it.
    model_ids = {record["id"] for record in seed.get("business_models") or []
                 if isinstance(record, dict) and isinstance(record.get("id"), str)}
    for record in seed.get("countercases") or []:
        if not isinstance(record, dict):
            continue
        for model in record.get("challenged_models") or []:
            if model not in model_ids:
                problems[f"countercases[{record.get('id')}].challenged_models"] = (
                    f"unknown business model {model!r}")

    if problems:
        _fail("the supplied library failed validation", **problems)
    return counts


# --------------------------------------------------------------------------
# Mapping
# --------------------------------------------------------------------------

def _seal(record: dict[str, Any]) -> dict[str, Any]:
    """Attach the record's content digest, over its own fields only.

    The identity of a record is its reference; the digest tracks the content so a
    corrected sentence is visible as a changed digest while every citation to the
    reference still resolves.
    """
    record["content_digest"] = digest_of_text(canonical_json(
        {key: value for key, value in record.items()
         if key not in {"record_id", "content_digest"}}))
    return record


def _source_record(source_id: str, source: Mapping[str, Any]) -> dict[str, Any]:
    ref = ref_for(SOURCE_NAMESPACE, source_id)
    return _seal({
        "kind": "source",
        "ref": ref,
        "record_id": str(record_uuid(ref)),
        "namespace": SOURCE_NAMESPACE,
        "family": "source",
        "card_id": source_id,
        "title": source["title"],
        "url": source["url"],
        "locator": source["locator"],
        "evidence_type": source["evidence_type"],
    })


def _display_title(card: Mapping[str, Any]) -> str:
    """A benchmark has no title; its scope is the closest thing to one."""
    title = card.get("title") or card.get("scope")
    return str(title)


def _card_record(spec: Family, card: Mapping[str, Any],
                 sources: Mapping[str, Any]) -> dict[str, Any]:
    """One runtime precedent. Built field by field, never by copying the card.

    Only the source half survives: what the card says the source observed, who
    said it, and the trigger vocabulary that makes it findable. The mechanism,
    the target conditions, the probe, the stop rule and the operational playbook
    are the answer to a research question and stay in the evaluation store.
    """
    ref = ref_for(spec.namespace, card["id"])
    record: dict[str, Any] = {
        "kind": "precedent" if spec.precedent else "reference",
        "ref": ref,
        "record_id": str(record_uuid(ref)),
        "namespace": spec.namespace,
        "family": spec.family,
        "card_id": card["id"],
        "title": _display_title(card),
        "precedent": spec.precedent,
        "withheld_fields": [name for name in spec.withheld if name in card],
    }
    if "triggers" in card:
        record["triggers"] = list(card["triggers"])
    for name in spec.source_fields:
        if name in card:
            record[name] = card[name]
    source_ids = list(card["sources"])
    record["source_ids"] = source_ids
    # The source's own record travels with the precedent so a reader never has
    # to resolve an id against a table it cannot see. Source fields only.
    record["sources"] = [
        {
            "ref": ref_for(SOURCE_NAMESPACE, source_id),
            "title": sources[source_id]["title"],
            "url": sources[source_id]["url"],
            "locator": sources[source_id]["locator"],
            "evidence_type": sources[source_id]["evidence_type"],
        }
        for source_id in source_ids
    ]
    return _seal(record)


def build_corpus(seed: Mapping[str, Any], *, seed_digests: Mapping[str, str],
                 declared: Mapping[str, Any]) -> dict[str, Any]:
    """The runtime corpus: sources first, then one record per card, by reference."""
    counts = validate_seed(seed, declared)
    sources = seed["sources"]
    records: list[dict[str, Any]] = [
        _source_record(source_id, sources[source_id])
        for source_id in sorted(sources)
    ]
    for spec in FAMILIES:
        for card in sorted(seed[spec.key], key=lambda item: item["id"]):
            records.append(_card_record(spec, card, sources))
    precedents = sum(1 for record in records if record["kind"] == "precedent")
    return {
        "schema_version": SCHEMA_VERSION,
        "library": "axiom-research-library",
        "namespace_root": "axiom.library",
        "seed": {
            "original_name": declared.get("original_name"),
            "format_version": seed["format_version"],
            "as_of": seed["as_of"],
            "evidence_rule": seed["evidence_rule"],
            **seed_digests,
        },
        "counts": {
            **{key: counts[key] for key in EXPECTED_COUNTS},
            "precedents": precedents,
            "records": len(records),
        },
        "records": records,
    }


def build_withheld(seed: Mapping[str, Any]) -> dict[str, Any]:
    """The worked material, filed under the evaluation namespace.

    Withheld is not dropped: the ticket says it *remains in the evaluation
    store*, and a reviewer needs to see what was hidden from the runtime to
    judge whether hiding it was right.
    """
    records: list[dict[str, Any]] = []
    for spec in FAMILIES:
        for card in sorted(seed[spec.key], key=lambda item: item["id"]):
            fields = {name: card[name] for name in spec.withheld if name in card}
            if not fields:
                continue
            records.append({
                "ref": ref_for(spec.namespace, card["id"]),
                "family": spec.family,
                "card_id": card["id"],
                "withheld": fields,
            })
    return {
        "schema_version": SCHEMA_VERSION,
        "namespace": WITHHELD_NAMESPACE,
        "runtime_visible": False,
        "count": len(records),
        "fields_by_family": {
            spec.family: list(spec.withheld) for spec in FAMILIES
        },
        "records": records,
    }


# --------------------------------------------------------------------------
# The development evaluation namespace
# --------------------------------------------------------------------------

def load_development_inputs() -> list[dict[str, Any]]:
    return json.loads(DEV_INPUTS_PATH.read_text(encoding="utf-8"))


def build_dev_records(fixtures: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """The 15 acceptance fixtures, addresses inside the evaluation namespace."""
    if len(fixtures) != DEV_FIXTURE_COUNT:
        _fail("the development evaluation namespace must hold exactly "
              f"{DEV_FIXTURE_COUNT} fixtures, found {len(fixtures)}")
    problems: dict[str, str] = {}
    seen: set[str] = set()
    records: list[dict[str, Any]] = []
    for position, fixture in enumerate(fixtures):
        if not isinstance(fixture, dict) or set(fixture) != {"id", "input"}:
            # Bare `{id, input}` is the whole contract: a third key would be a
            # key, a label or an expected answer arriving with the input.
            problems[f"fixtures[{position}]"] = (
                "a development fixture is exactly {id, input}; found "
                f"{sorted(fixture) if isinstance(fixture, dict) else type(fixture).__name__}")
            continue
        identifier = fixture["id"]
        if not isinstance(identifier, str) or not _ID_RE.match(identifier):
            problems[f"fixtures[{position}].id"] = "id must be a lowercase slug"
            continue
        if identifier in seen:
            problems[f"fixtures[{identifier}]"] = "duplicate fixture id"
        seen.add(identifier)
        if not isinstance(fixture["input"], str) or not fixture["input"].strip():
            problems[f"fixtures[{identifier}].input"] = "input must be text"
            continue
        ref = ref_for(DEV_NAMESPACE, identifier)
        records.append(_seal({
            "kind": "fixture",
            "ref": ref,
            "record_id": str(record_uuid(ref)),
            "namespace": DEV_NAMESPACE,
            "family": "fixture",
            "card_id": identifier,
            "input": fixture["input"],
            "runtime_visible": False,
        }))
    if problems:
        _fail("the development fixture file does not meet its contract", **problems)
    return sorted(records, key=lambda record: record["ref"])


def build_dev_manifest(*, fixtures: Sequence[Mapping[str, Any]],
                       library_seed_digest: str,
                       withheld_digest: str) -> dict[str, Any]:
    records = build_dev_records(fixtures)
    return {
        "schema_version": SCHEMA_VERSION,
        "namespace": DEV_NAMESPACE,
        "runtime_visible": False,
        "fixture_count": len(records),
        "fixture_ids": [record["card_id"] for record in records],
        "fixtures_path": DEV_INPUTS_PATH.relative_to(REPO_ROOT).as_posix(),
        "fixtures_sha256": digest_of_bytes(DEV_INPUTS_PATH.read_bytes()),
        "fixtures_digest": document_digest(list(fixtures)),
        "records_digest": digest_of_text(
            canonical_json([{key: record[key]
                             for key in ("ref", "content_digest")}
                            for record in records])),
        "paired_library": {
            "seed_digest": library_seed_digest,
            "withheld_path": WITHHELD_PATH.relative_to(REPO_ROOT).as_posix(),
            "withheld_sha256": withheld_digest,
        },
        "notes": [
            "Inputs only. The development scoring keys are not in this "
            "repository and were never read by the import.",
            "No fixture reference is addressable from the runtime library "
            "namespace; the two stores share no prefix.",
        ],
    }


# --------------------------------------------------------------------------
# Reading the seed, with the byte provenance the ticket asks for
# --------------------------------------------------------------------------

def _crlf_form(raw: bytes) -> bytes:
    """The document's original byte form, rebuilt from either checkout form.

    The supplied file is purely CRLF-terminated (verified: no lone `\\n` and no
    lone `\\r`), so folding to LF and re-expanding is lossless. That lets one
    check prove the bytes on a Windows checkout (already CRLF) and on a Linux
    one (`core.autocrlf` converted them on checkout) without keeping a second
    copy of a 76 KB file in the tree.
    """
    return raw.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")


def read_seed() -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Load the committed seed, its declared manifest, and prove the bytes.

    Three digests, each answering a different question, and one finding that the
    manifest records rather than hides:

    * `supplied_sha256` — the bytes of the committed copy. This is the value the
      handoff's own file inventory records for `seed/reference_cards.json`, and
      it is pinned as a constant here so a corrupted import cannot vouch for
      itself by rewriting the file it is checking.
    * `document_sha256` — the parsed content, canonically serialised. Invariant
      to indentation, key order and line endings, so `--check` gives the same
      answer on a CRLF and an LF checkout.
    * `declared_original_sha256` — what `seed/manifest.json` says the *upstream*
      `AXIOM Research Library.json` was.

    The last is not equal to the second, and the import says so instead of
    quietly asserting an identity that does not hold: the shipped seed is a
    re-serialisation of the upstream original (its 57/34/7/2/5/4 records parse
    and validate), so no arrangement of these bytes can hash to the upstream
    file's digest. Provenance is therefore carried by the two digests that do
    describe what is on disk, and the upstream claim is recorded as a claim.
    """
    raw = CARDS_PATH.read_bytes()
    declared = json.loads(SEED_MANIFEST_PATH.read_text(encoding="utf-8"))
    supplied = digest_of_bytes(_crlf_form(raw))
    if supplied != SUPPLIED_SHA256:
        _fail(
            "the committed seed is not the supplied document: expected "
            f"{SUPPLIED_SHA256}, the file is {supplied} in its original CRLF "
            "form. Re-copy it from the handoff rather than editing it.")
    seed = json.loads(raw.decode("utf-8-sig"))
    digests = {
        "supplied_sha256": supplied,
        "supplied_sha256_lf": digest_of_bytes(raw.replace(b"\r\n", b"\n")),
        "document_sha256": document_digest(seed),
        "declared_original_sha256": declared.get("original_sha256"),
        "declared_original_verified": (
            "sha256:" + str(declared.get("original_sha256")) == supplied),
    }
    return seed, declared, digests


def read_declared() -> dict[str, Any]:
    return json.loads(SEED_MANIFEST_PATH.read_text(encoding="utf-8"))


def load_library() -> dict[str, Any]:
    seed, declared, digests = read_seed()
    return build_corpus(seed, seed_digests=digests, declared=declared)


def load_corpus() -> dict[str, Any]:
    """Read the committed runtime corpus. The notebook path never re-reads the seed."""
    return json.loads(CORPUS_PATH.read_text(encoding="utf-8"))


def precedents(corpus: Mapping[str, Any] | None = None) -> list[dict[str, Any]]:
    payload = corpus if corpus is not None else load_corpus()
    return [record for record in payload["records"]
            if record["kind"] == "precedent"]


def find_precedent(ref: str, corpus: Mapping[str, Any] | None = None) -> dict[str, Any]:
    """Resolve one reference, refusing anything the corpus does not hold.

    A transfer is checked against a record the corpus actually contains: an
    invented precedent is not a weaker source, it is not a source at all.
    """
    for record in precedents(corpus):
        if record["ref"] == ref:
            return record
    raise invalid_operation(
        f"unknown precedent {ref!r}: no record in {CORPUS_PATH.name} carries "
        "that reference")


# --------------------------------------------------------------------------
# Writing the artifacts
# --------------------------------------------------------------------------

def _dump(value: Any) -> str:
    return json.dumps(value, indent=2, ensure_ascii=False, sort_keys=True) + "\n"


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Explicit LF: the digest of a generated artifact must not depend on the
    # machine that generated it.
    path.write_text(text, encoding="utf-8", newline="\n")


def _records_digest(records: Sequence[Mapping[str, Any]]) -> str:
    return digest_of_text(canonical_json(
        [{"ref": record["ref"], "record_id": record["record_id"],
          "content_digest": record["content_digest"]}
         for record in sorted(records, key=lambda item: item["ref"])]))


def build_manifest(*, corpus: Mapping[str, Any], corpus_text: str,
                   withheld: Mapping[str, Any], withheld_text: str,
                   seed, declared, digests: Mapping[str, str],
                   fixtures: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    dev = build_dev_manifest(
        fixtures=fixtures,
        library_seed_digest=digests["document_sha256"],
        withheld_digest=digest_of_text(withheld_text),
    )
    cards = [record for record in corpus["records"]
             if record["kind"] in {"precedent", "reference"}]
    return {
        "schema_version": SCHEMA_VERSION,
        "library": "axiom-research-library",
        "import": {
            "name": "axiom-library-import",
            "version": f"{seed['format_version']}+m4.5",
            "seed_path": CARDS_PATH.relative_to(REPO_ROOT).as_posix(),
            "original_name": declared.get("original_name"),
            "supplied_sha256": digests["supplied_sha256"],
            "supplied_sha256_lf": digests["supplied_sha256_lf"],
            "document_sha256": digests["document_sha256"],
            "declared_original_sha256": digests["declared_original_sha256"],
            "declared_original_verified": digests["declared_original_verified"],
            "declared_original_note": (
                "The supplier's manifest names `original_sha256` for the "
                "upstream `AXIOM Research Library.json`. The shipped seed is a "
                "re-serialisation of that document, so its bytes hash "
                "differently; this import proves what it actually consumed with "
                "`supplied_sha256`, and records the upstream claim as a claim "
                "rather than as a verified identity."
            ),
            "declared_manifest_path": SEED_MANIFEST_PATH.relative_to(REPO_ROOT).as_posix(),
            "declared_manifest_sha256": digest_of_bytes(
                SEED_MANIFEST_PATH.read_bytes()),
            "format_version": seed["format_version"],
            "as_of": seed["as_of"],
            "evidence_rule": seed["evidence_rule"],
        },
        "counts": corpus["counts"],
        "namespaces": {
            **{spec.family: spec.namespace for spec in FAMILIES},
            "source": SOURCE_NAMESPACE,
            "root": "axiom.library",
            "development_fixture": DEV_NAMESPACE,
        },
        "corpus": {
            "path": CORPUS_PATH.relative_to(REPO_ROOT).as_posix(),
            "sha256": digest_of_text(corpus_text),
            "document_sha256": document_digest(corpus),
            "records_digest": _records_digest(corpus["records"]),
            "cards_digest": _records_digest(cards),
            "runtime_keys": list(RUNTIME_KEYS),
            "source_keys": list(SOURCE_KEYS),
        },
        "withheld": {
            "path": WITHHELD_PATH.relative_to(REPO_ROOT).as_posix(),
            "sha256": digest_of_text(withheld_text),
            "count": withheld["count"],
            "fields_by_family": withheld["fields_by_family"],
            "namespace": WITHHELD_NAMESPACE,
        },
        "evaluation": {
            "dev_manifest": DEV_MANIFEST_PATH.relative_to(REPO_ROOT).as_posix(),
            "dev_inputs": DEV_INPUTS_PATH.relative_to(REPO_ROOT).as_posix(),
            "dev_fixtures": dev["fixture_count"],
            "dev_inputs_sha256": dev["fixtures_sha256"],
            "dev_records_digest": dev["records_digest"],
        },
        "runtime_scope": [
            "Every runtime record carries source and reference fields only.",
            "Worked answers, revealing labels and scoring keys are filed under "
            "the evaluation namespace and are not addressable from "
            "axiom.library.*.",
            "A precedent is evidence that a mechanism worked in the original "
            "setting. It is not evidence about a target, so it cannot raise a "
            "target claim's epistemic status; reasoning/transfer.py enforces "
            "that.",
        ],
    }


def _artifacts() -> tuple[dict[str, str], dict[str, Any]]:
    """Every generated artifact, as text, plus the manifest object."""
    seed, declared, digests = read_seed()
    corpus = build_corpus(seed, seed_digests=digests, declared=declared)
    corpus_text = _dump(corpus)
    withheld_text = _dump(build_withheld(seed))
    withheld = json.loads(withheld_text)
    fixtures = load_development_inputs()
    manifest = build_manifest(
        corpus=corpus, corpus_text=corpus_text, withheld=withheld,
        withheld_text=withheld_text, seed=seed, declared=declared,
        digests=digests, fixtures=fixtures)
    manifest_text = _dump(manifest)
    dev = build_dev_manifest(
        fixtures=fixtures,
        library_seed_digest=digests["document_sha256"],
        withheld_digest=digest_of_text(withheld_text))
    texts = {
        CORPUS_PATH.as_posix(): corpus_text,
        WITHHELD_PATH.as_posix(): withheld_text,
        DEV_MANIFEST_PATH.as_posix(): _dump(dev),
        MANIFEST_PATH.as_posix(): manifest_text,
    }
    return texts, manifest


def verify_artifacts() -> list[str]:
    """Regenerate everything and name what differs. Empty means current."""
    texts, _ = _artifacts()
    drift: list[str] = []
    for path, expected in texts.items():
        target = Path(path)
        if not target.exists():
            drift.append(f"{target.relative_to(REPO_ROOT).as_posix()} (missing)")
            continue
        actual = target.read_text(encoding="utf-8")
        if actual != expected:
            drift.append(f"{target.relative_to(REPO_ROOT).as_posix()} (stale)")
    return drift


def write_artifacts() -> list[str]:
    texts, _ = _artifacts()
    written: list[str] = []
    for path, text in texts.items():
        _write(Path(path), text)
        written.append(Path(path).relative_to(REPO_ROOT).as_posix())
    return sorted(written)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true",
                        help="fail when the committed artifacts are stale")
    parser.add_argument("--write", action="store_true",
                        help="regenerate the corpus, manifest and dev store")
    args = parser.parse_args(argv)
    if not args.check and not args.write:
        parser.error("choose --check or --write")
    if args.write:
        for path in write_artifacts():
            print(f"wrote {path}")
        return 0
    drift = verify_artifacts()
    if drift:
        print("library artifacts are stale:", file=sys.stderr)
        for item in drift:
            print(f"  - {item}", file=sys.stderr)
        return 1
    corpus = load_corpus()
    print("library artifacts OK — "
          f"{corpus['counts']['records']} records, "
          f"{corpus['counts']['precedents']} precedents, "
          f"{corpus['counts']['sources']} sources")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
