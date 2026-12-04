"""M4.6 — benchmark retrieval and choose the index.

What this file is
-----------------

A reproducible comparison of retrieval *arms* over one frozen, passage-labelled
benchmark, on identical authorized snapshots and identical retrieval budgets, with
the decision thresholds **registered before any score is computed**.

Three ways a retrieval benchmark lies, and what stops each one here:

**It picks the winner by looking.** Every threshold is a module constant
(`THRESHOLDS`) that `decide()` reads. `services/api/tests/acceptance/test_m4_6.py`
holds a second, literal copy of those values and asserts they still match, so
moving a threshold after seeing a score takes two deliberate edits to two files and
shows up as a diff. `decision.md` states them above the results.

**It compares arms on different material.** All arms run against one notebook
built by one call to `build_corpus()`, with the same scope (notebook, principal,
branch, cut), the same `limit`, and the same context budget. An arm that cannot be
built on this material is *declined with a reason* — never silently omitted — and
`--require-all-arms` turns a declined arm into a non-zero exit, so a future run
cannot report a comparison it did not make.

**It lets an arm answer with text the caller may not see.** `leaks()` is a gate,
not a note: it names the denied passage ids and forbidden phrases the benchmark
registered, and it scans every returned item and every returned string. An arm with
any leak is rejected by `decide()`, and the acceptance test builds a deliberately
leaky arm — the M4.4 scope predicate with its rights clause removed — to prove the
gate catches it.

The numbers the VERIFY clause asks for are computed per slice, always with a
denominator: recall is `hits/targets` (never a bare percentage), citation support is
`verified/returned`, unanswerable behaviour is `correct/cases`, and latency is
reported with its sample count. Cost is read from the catalog, not asserted.

Run it
------

    env -u PYTHONPATH uv run --project services/api python evals/retrieval/compare.py

It creates a throwaway database, migrates it, seeds the benchmark corpus, scores
every available arm, prints the scorecard and the decision, and drops the database
unless `--keep` is passed. `--emit-cases` regenerates `cases.jsonl` from
`_CASE_SPEC`; that is the deliberate act of changing the benchmark, and it requires
updating `BENCHMARK_SHA256` in this file *and* in the test.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

ROOT = Path(__file__).resolve().parents[2]
BENCHMARK = Path(__file__).resolve().parent / "cases.jsonl"
CORPUS = ROOT / "data" / "library" / "reference_only" / "corpus.json"

#: The frozen benchmark. Changing `cases.jsonl` without changing this constant
#: makes `load_cases()` raise, and the acceptance test compares both this value and
#: its own literal copy, so an edited benchmark cannot be explained away as the one
#: that was always there.
BENCHMARK_SHA256 = "0dae52da6a76af0b6f4cfe60ae925ddbf8ab384a599a14d5ff98a8459b6b16ad"

#: The six case types the ticket's BUILD clause names, and nothing else.
CASE_TYPES = (
    "paraphrase",
    "identifier",
    "multihop",
    "date_change",
    "conflict",
    "unanswerable",
)

#: Recall is measured at this cutoff, declared here and never inferred from the
#: results. It is the same budget every arm receives (`limit`), so no arm can win by
#: returning a longer list.
CUTOFF_K = 5

#: Retrieval budgets handed identically to every arm.
LIMIT = CUTOFF_K
CONTEXT_BUDGET_CHARS = 20000
MAX_ITEM_CHARS = 4000
MAX_DEPTH = 2
MAX_NODES = 12

#: How many timed runs each case gets per arm, after one warm-up. The warm-up is
#: discarded because a cold connection pool would otherwise be reported as the
#: index's cost.
REPEATS = 3

#: The incumbent is the arm this deployment ships: `retrieval/search.py`, scoped FTS
#: plus bounded graph traversal. Everything else is a challenger and must earn its
#: place.
INCUMBENT = "lexical_graph"
CHALLENGERS = ("vector_hybrid",)


@dataclass(frozen=True)
class Thresholds:
    """The registered bar. Declared before scoring; `decide()` reads only these.

    Each number is a *limit on the challenger*, not a description of the incumbent,
    so the incumbent cannot qualify by being measured against itself.

    `material_gain_pp` is in percentage points of micro-recall over the whole
    benchmark. 15 is the registered bar because the corpus is small and a smaller
    difference is inside the noise a 26-case set can produce: at 26 cases one gold
    passage flips 3.8pp of micro-recall, so the challenger must fix at least four
    passages the incumbent misses before the difference is a finding.

    `slice_regression_pp` forbids buying overall recall with a slice: a challenger
    that gains 20pp overall while losing 10pp of identifier recall has traded the
    one thing lexical search is genuinely good at for something else, and that is a
    decision someone must make deliberately, not a side effect.

    `p95_latency_ms` and `p95_latency_multiple` are both required: an absolute
    ceiling so a slow machine does not excuse a slow arm, and a relative one so a
    fast machine does not make every arm look free.

    `max_index_bytes` and `max_index_ratio` bound the indexing cost. The ratio is
    the one that matters for a vector arm, whose index is a *second* index over the
    same rows; the absolute ceiling stops "1.0x of a huge number" from qualifying.

    `min_citation_support` is 1.0, not 0.95. A retrieved passage whose stored body
    does not contain the quote the case declares is not a weaker citation, it is a
    wrong one, and averaging it against correct ones hides exactly the failure this
    benchmark exists to catch.
    """

    material_gain_pp: float = 15.0
    slice_regression_pp: float = 5.0
    p95_latency_ms: float = 250.0
    p95_latency_multiple: float = 2.0
    max_index_bytes: int = 32 * 1024 * 1024
    max_index_ratio: float = 1.5
    min_citation_support: float = 1.0
    max_leaks: int = 0


THRESHOLDS = Thresholds()


# --------------------------------------------------------------------------
# Errors
# --------------------------------------------------------------------------

class BenchmarkError(RuntimeError):
    """The benchmark or the material it is scored on is not what was registered."""


class ArmUnavailable(RuntimeError):
    """An arm cannot be built or run here, and the reason must reach the reader."""


# --------------------------------------------------------------------------
# The benchmark
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Expected:
    passage_id: str
    label: str
    quote: str


@dataclass(frozen=True)
class Case:
    case_id: str
    case_type: str
    query: str
    expected: tuple[Expected, ...] = ()
    seed: str | None = None
    cut: str | None = None
    expect_status: str | None = None
    notes: str = ""
    extra_forbidden: tuple[str, ...] = ()

    @property
    def answerable(self) -> bool:
        return bool(self.expected)


def digest_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_cases(path: Path = BENCHMARK, *, expected_digest: str | None = None) -> list[Case]:
    """Read the frozen benchmark, refusing a file that is not the registered one.

    The digest is checked before the file is parsed, so a benchmark edited into
    invalidity still reports "this is not the registered benchmark" rather than a
    parse error that sounds like a bug in the harness.
    """
    want = expected_digest or BENCHMARK_SHA256
    got = digest_of(path)
    if got != want:
        raise BenchmarkError(
            f"{path.name} is not the frozen benchmark: sha256 {got} != {want}. If "
            "the change is intended, update BENCHMARK_SHA256 here and in "
            "test_m4_6.py in the same commit, and say so in decision.md.")

    cases: list[Case] = []
    seen: set[str] = set()
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        try:
            raw = json.loads(line)
        except json.JSONDecodeError as exc:
            raise BenchmarkError(f"line {number} is not JSON: {exc}") from exc
        case = Case(
            case_id=raw["case_id"],
            case_type=raw["case_type"],
            query=raw["query"],
            expected=tuple(Expected(e["passage_id"], e["label"], e["quote"])
                           for e in raw.get("expected") or ()),
            seed=raw.get("seed"),
            cut=raw.get("cut"),
            expect_status=raw.get("expect_status"),
            notes=raw.get("notes") or "",
            extra_forbidden=tuple(raw.get("forbidden") or ()),
        )
        if case.case_type not in CASE_TYPES:
            raise BenchmarkError(
                f"{case.case_id}: case_type {case.case_type!r} is not one of "
                f"{CASE_TYPES}; the BUILD clause names exactly these six")
        if case.case_id in seen:
            raise BenchmarkError(f"duplicate case id {case.case_id}")
        seen.add(case.case_id)
        if case.answerable and case.expect_status is not None:
            raise BenchmarkError(
                f"{case.case_id}: an answerable case may not declare expect_status")
        if not case.answerable and not case.expect_status:
            raise BenchmarkError(
                f"{case.case_id}: an unanswerable case must declare the empty state "
                "it expects, or 'no results' cannot be told from 'wrong kind of none'")
        if case.case_type == "multihop" and not case.seed:
            raise BenchmarkError(
                f"{case.case_id}: a multihop case must name the seed node it starts "
                "from, or it is not a multihop case")
        cases.append(case)
    if not cases:
        raise BenchmarkError("the benchmark is empty")
    return cases


def coverage(cases: Sequence[Case]) -> dict[str, int]:
    counts = {name: 0 for name in CASE_TYPES}
    for case in cases:
        counts[case.case_type] += 1
    return counts


# --------------------------------------------------------------------------
# The corpus
# --------------------------------------------------------------------------
#
# Every passage the benchmark can retrieve is seeded through `ingest_text`, the same
# entry point an imported file uses, so the benchmark is scored against the storage
# path the product actually runs — not against rows assembled by hand.
#
# Passage ids are content-derived (`passage_id_for` = uuid5 over source key and char
# span), so they are identical in every database that ingests the same text. That is
# what lets `cases.jsonl` name real passage ids and stay valid across runs.

#: A fixed clock for the evaluation material, so "before the correction" is a date
#: and not "whatever `now()` happened to be during the build". Both cuts are in the
#: past, so a commit made while the benchmark runs is never mistaken for one of the
#: registered snapshots.
EVAL_CAPTURED = datetime(2026, 1, 15, 12, 0, tzinfo=timezone.utc)
EVAL_REVISED = EVAL_CAPTURED + timedelta(days=30)
EVAL_CUT_BEFORE_REVISION = EVAL_CAPTURED + timedelta(days=1)

CORRIGENDUM_KEY = "EVAL-CORRIGENDUM-INTAKE"
WITHDRAWN_KEY = "EVAL-WITHDRAWN-REBATE"
FORK_KEY = "EVAL-FORK-ONLY"
DELETED_KEY = "EVAL-DELETED-SCHEDULE"

CORRIGENDUM_V1 = (
    "Ontario distributor intake study, evaluation fixture.\n"
    "The median intake-to-invoice cycle was eleven days across the sampled "
    "distributors.\n"
)
CORRIGENDUM_V2 = (
    "Ontario distributor intake study, evaluation fixture.\n"
    "The median intake-to-invoice cycle was fourteen days across the sampled "
    "distributors, revised after re-analysis of the intake logs.\n"
)

WITHDRAWN_BODY = (
    "Internal desk note, withdrawn.\n"
    "The supplier paid a copper pipe procurement rebate of 4,200 dollars to the "
    "intake desk.\n"
)

FORK_BODY = (
    "Fork-only working note.\n"
    "The dissent reading of the intake queue disputes the eleven day figure and "
    "argues for a nineteen day cycle.\n"
)

DELETED_BODY = (
    "Intake schedule, withdrawn by the owner.\n"
    "The obsolete schedule allowed a forty day settlement window.\n"
)


def _lines(body: str) -> list[dict[str, Any]]:
    """One passage per non-empty line, so a quote can be pinned to a real span."""
    chunks: list[dict[str, Any]] = []
    offset = 0
    for number, line in enumerate(body.splitlines(keepends=True), start=1):
        text = line.rstrip("\n")
        if text.strip():
            chunks.append({
                "char_start": offset, "char_end": offset + len(text),
                "quote": text,
                "locator": {"kind": "line_range", "first": number, "last": number},
            })
        offset += len(line)
    return chunks


def _library_body(record: Mapping[str, Any]) -> str:
    """One library record as a small passage set: title, observation, triggers.

    The title is part of the text because it is part of the record: a reader
    searching a library sees the card's title beside its observation, and hiding it
    from the index would make the benchmark easier than the product.
    """
    title = str(record.get("title") or "").strip()
    body = str(record.get("source_observation")
               or record.get("observation") or "").strip()
    triggers = record.get("triggers") or []
    parts = [f"# {title}"]
    if body:
        parts.append(body)
    if triggers:
        parts.append("Triggers: " + ", ".join(str(t) for t in triggers) + ".")
    return "\n".join(parts).strip() + "\n"


def library_records() -> list[dict[str, Any]]:
    """The seeded library records, in a stable order, with their source keys."""
    document = json.loads(CORPUS.read_text(encoding="utf-8"))
    out: list[dict[str, Any]] = []
    for record in document["records"]:
        body = _library_body(record)
        if len(body.splitlines()) < 2:
            continue  # a card with no observation is a citation, not a passage
        out.append({
            "source_key": f"EVAL-LIB-{record['card_id']}",
            "card_id": record["card_id"],
            "title": str(record.get("title") or record["card_id"]),
            "body": body,
            "observation": str(record.get("source_observation")
                               or record.get("observation") or "").strip(),
            "rights": "permitted_reference",
        })
    out.sort(key=lambda item: item["source_key"])
    bodies = [item["body"] for item in out]
    if len(set(bodies)) != len(bodies):
        raise BenchmarkError(
            "two library records produce identical text; `source_versions` is "
            "unique on the digest, so the second would collapse onto the first")
    return out


#: Source key, body and revision for every non-library passage the cases name.
_EXTRA_SOURCES: dict[str, tuple[str, str, int]] = {
    "corrigendum:r1": (CORRIGENDUM_KEY, CORRIGENDUM_V1, 1),
    "corrigendum:r2": (CORRIGENDUM_KEY, CORRIGENDUM_V2, 2),
    "withdrawn": (WITHDRAWN_KEY, WITHDRAWN_BODY, 1),
    "fork_only": (FORK_KEY, FORK_BODY, 1),
    "deleted": (DELETED_KEY, DELETED_BODY, 1),
}


def gold_passage(key: str, quote: str) -> str:
    """The passage id a gold quote lives in, computed the way `ingest_text` will.

    The quote must actually appear in the passage, or the benchmark would be naming
    an id whose text does not support the citation the case declares — the exact
    failure `citation_support` exists to catch, planted in the answer key.
    """
    from axiom.research.sources import passage_id_for

    if key in _EXTRA_SOURCES:
        source_key, body, revision = _EXTRA_SOURCES[key]
        candidates = [(passage_id_for(source_key, revision, chunk["char_start"],
                                     chunk["char_end"]), chunk["quote"])
                      for chunk in _lines(body)]
    else:
        match = next((item for item in library_records() if item["card_id"] == key), None)
        if match is None:
            raise BenchmarkError(f"no library card {key!r} in the corpus")
        candidates = [(passage_id_for(match["source_key"], 1, chunk["char_start"],
                                     chunk["char_end"]), chunk["quote"])
                      for chunk in _lines(match["body"])]
    for pid, text in candidates:
        if quote.lower() in text.lower():
            return str(pid)
    raise BenchmarkError(
        f"gold quote {quote!r} does not appear in any passage of {key!r}; a case "
        "whose quote is not in its passage cannot be cited, let alone retrieved")


@dataclass(frozen=True)
class Deny:
    """A fact that must never reach a reader, and the cut it is a fact about.

    Two independent handles on the same withheld fact: `passage_ids` catches a row
    coming back, and `phrases` catches its words arriving under another id or inside
    a snippet. A gate that only checked ids would miss a headline built from text the
    scope excluded; a gate that only checked phrases would miss a row whose text was
    replaced.

    Both are plural because a withheld source is more than one passage: a revoked
    document's heading and its body are different passages, and returning either is
    the same violation.

    `cut` names the cut the denial applies to, or `None` for every cut. The corrected
    revision is denied *at the cut taken before it existed* and is the expected answer
    at the current cut, so a denial with no scope would reject the right answer as a
    leak.
    """

    reason: str
    passage_ids: tuple[str, ...]
    phrases: tuple[str, ...]
    cut: str | None = None


@dataclass
class Corpus:
    """The material every arm is scored on, and what must never come out of it."""

    notebook_id: UUID
    principal_id: UUID
    branch_id: UUID
    fork_id: UUID
    cuts: dict[str, datetime | None]
    passages: dict[str, str]           # gold key -> passage id
    nodes: dict[str, str]              # key -> node id
    denies: tuple[Deny, ...]
    passage_count: int
    index_bytes: int
    store_bytes: int
    build_ms: float
    labels: dict[str, str] = field(default_factory=dict)   # passage id -> gold key

    def label_of(self, passage_id: str) -> str:
        """`card@char_start` for a seeded passage, so a miss can be read."""
        return self.labels.get(str(passage_id), str(passage_id)[:8])


def _node(db, notebook_id: UUID, branch_id: UUID, principal: UUID, *, key: str,
          node_type: str, title: str, body: str,
          status: str = "sourced_report") -> str:
    from axiom.domain import commands as C
    from axiom.storage.writer import commit_command

    node_id = str(uuid5(NAMESPACE_URL, f"axiom:eval:node:{key}"))
    with db.connection() as conn:
        existing = conn.execute(
            "SELECT 1 FROM object_versions WHERE notebook_id = %s AND branch_id = %s "
            "AND object_id = %s", (notebook_id, branch_id, node_id)).fetchone()
    if existing is None:
        with db.transaction() as conn:
            commit_command(
                conn, notebook_id=notebook_id, principal_id=principal,
                actor_kind="owner",
                envelope=C.CommandEnvelope(
                    schema_version=1, command_id=str(uuid5(
                        NAMESPACE_URL, f"axiom:eval:cmd:{key}")),
                    branch_id=str(branch_id),
                    operations=[C.CreateNode(
                        kind="create_node", node_id=node_id, node_type=node_type,
                        title=title, body=body, epistemic_status=status)]))
    return node_id


def _source_of(conn, notebook_id: UUID, pid: UUID) -> str:
    row = conn.execute(
        "SELECT source_id FROM passages WHERE notebook_id = %s AND passage_id = %s",
        (notebook_id, pid)).fetchone()
    if row is None:
        raise BenchmarkError(f"passage {pid} is not in this notebook")
    return str(row["source_id"])


def _cite(db, notebook_id: UUID, branch_id: UUID, claim_id: str,
          passage: str, stance: str = "supports") -> None:
    from axiom.research.evidence import link_evidence

    with db.transaction() as conn:
        link_evidence(conn, notebook_id=notebook_id, branch_id=branch_id,
                      node_id=UUID(claim_id), claim_revision=1,
                      links=[{"source_version_id": _source_of(conn, notebook_id,
                                                              UUID(passage)),
                              "passage_id": passage, "stance": stance}])


def _edge(db, notebook_id: UUID, branch_id: UUID, principal: UUID, *, key: str,
          from_id: str, to_id: str, relation: str) -> str:
    from axiom.domain import commands as C
    from axiom.storage.writer import commit_command

    edge_id = str(uuid5(NAMESPACE_URL, f"axiom:eval:edge:{key}"))
    with db.transaction() as conn:
        commit_command(
            conn, notebook_id=notebook_id, principal_id=principal,
            actor_kind="owner",
            envelope=C.CommandEnvelope(
                schema_version=1, command_id=str(uuid5(
                    NAMESPACE_URL, f"axiom:eval:cmd:edge:{key}")),
                branch_id=str(branch_id),
                operations=[C.ConnectNodes(
                    kind="connect_nodes", edge_id=edge_id,
                    from_node_id=from_id, to_node_id=to_id, relation=relation)]))
    return edge_id


def _catalog_bytes(db) -> tuple[int, int]:
    with db.connection() as conn:
        row = conn.execute(
            """SELECT pg_indexes_size('passages') AS passages_idx,
                      pg_indexes_size('claim_evidence') AS evidence_idx,
                      pg_indexes_size('object_versions') AS versions_idx,
                      pg_total_relation_size('passages') AS passages_total,
                      pg_total_relation_size('claim_evidence') AS evidence_total,
                      pg_total_relation_size('object_versions') AS versions_total
            """).fetchone()
    index_bytes = int(row["passages_idx"]) + int(row["evidence_idx"]) + int(row["versions_idx"])
    store_bytes = (int(row["passages_total"]) + int(row["evidence_total"])
                   + int(row["versions_total"]))
    return index_bytes, store_bytes


def build_corpus(db, *, principal_handle: str = "m4-6-evaluator") -> Corpus:
    """Seed one notebook with the benchmark material. Deterministic ids throughout.

    Everything the arms may see is created here, and everything they may not see is
    also created here — a revoked source, a deleted source, a revision that does not
    exist yet at the registered cut, and a passage only a sibling branch cites. A
    leak gate with no forbidden material in the snapshot proves nothing.

    The capture clocks are set explicitly rather than left to `now()`, because
    PostgreSQL's `now()` is the transaction start: the original and its correction
    ingested in one transaction would share a timestamp, and "before the correction"
    would be a cut with no visible difference.
    """
    from axiom.research.sources import ingest_text, revoke_rights, delete_source
    from axiom.storage.writer import create_notebook

    started = time.perf_counter()
    principal = uuid5(NAMESPACE_URL, "axiom:eval:user")
    notebook_id = uuid5(NAMESPACE_URL, "axiom:eval:notebook")

    with db.transaction() as conn:
        if conn.execute("SELECT 1 FROM users WHERE user_id = %s",
                        (principal,)).fetchone() is None:
            conn.execute(
                "INSERT INTO users (user_id, handle, display_name) VALUES (%s, %s, %s)",
                (principal, principal_handle, "M4.6 evaluator"))
        created = create_notebook(conn, notebook_id=notebook_id, owner_id=principal,
                                  title="M4.6 retrieval benchmark")
    branch_id = UUID(created["branch_id"])

    passages: dict[str, str] = {}
    labels: dict[str, str] = {}
    extras: dict[str, list[str]] = {}    # gold key -> every line-passage of its source
    passage_count = 0
    with db.transaction() as conn:
        for item in library_records():
            got = ingest_text(
                conn, notebook_id=notebook_id, source_key=item["source_key"],
                title=item["title"], origin=f"axiom://library/{item['card_id']}",
                body=item["body"], rights=item["rights"], synthetic=False,
                chunks=_lines(item["body"]))
            computed = [gold_passage(item["card_id"], chunk["quote"])
                        for chunk in _lines(item["body"])]
            if computed != [str(pid) for pid in got.passage_ids]:
                raise BenchmarkError(
                    f"{item['card_id']}: the passage ids this harness computes are "
                    "not the ids ingest_text assigned; the benchmark would name "
                    "passages that do not exist")
            # The passage a case can name is the line span its quote lives in, not
            # the card: a quote has to be cited from the passage containing it.
            passages[item["card_id"]] = str(got.passage_ids[0])
            for chunk, pid in zip(_lines(item["body"]), got.passage_ids):
                labels[str(pid)] = f"{item['card_id']}@{chunk['char_start']}"
            # The observation line is what a claim cites; the title is a heading.
            if item["observation"]:
                passages[f"obs:{item['card_id']}"] = gold_passage(
                    item["card_id"], item["observation"][:40])
            passage_count += len(got.passage_ids)

        for key, (source_key, body, revision) in _EXTRA_SOURCES.items():
            got = ingest_text(
                conn, notebook_id=notebook_id, source_key=source_key,
                title=source_key, origin=f"axiom://eval/{source_key}", body=body,
                rights=("permitted_synthetic" if source_key == CORRIGENDUM_KEY
                        else "permitted_reference"),
                synthetic=source_key == CORRIGENDUM_KEY,
                chunks=_lines(body),
                supersede_reason=("re-analysis of the intake logs corrected the "
                                  "median" if revision == 2 else None))
            if int(got.revision) != revision:
                raise BenchmarkError(
                    f"{key}: expected revision {revision}, ingest produced "
                    f"{got.revision}")
            passages[key] = str(got.passage_ids[0])
            extras[key] = [str(pid) for pid in got.passage_ids]
            passage_count += len(got.passage_ids)

    # The registered clocks. Two ingests in one transaction share `now()`, so the
    # dates the cases are about are written explicitly here.
    with db.transaction() as conn:
        conn.execute(
            """UPDATE source_versions
                  SET captured_at = CASE WHEN source_revision = 2 THEN %s ELSE %s END
                WHERE notebook_id = %s""",
            (EVAL_REVISED, EVAL_CAPTURED, notebook_id))
        conn.execute(
            """UPDATE source_versions SET lifecycle_changed_at = %s
                WHERE notebook_id = %s AND source_id = %s AND source_revision = 1""",
            (EVAL_REVISED, notebook_id,
             UUID(_source_of(conn, notebook_id, UUID(passages["corrigendum:r1"])))))

    passages["corrigendum:r1"] = gold_passage("corrigendum:r1", "eleven days")
    passages["corrigendum:r2"] = gold_passage("corrigendum:r2", "fourteen days")

    with db.transaction() as conn:
        revoke_rights(conn, notebook_id=notebook_id,
                      source_id=UUID(_source_of(conn, notebook_id,
                                                UUID(passages["withdrawn"]))))
        delete_source(conn, notebook_id=notebook_id,
                      source_id=UUID(_source_of(conn, notebook_id,
                                                UUID(passages["deleted"]))),
                      reason="withdrawn by the owner")

    nodes: dict[str, str] = {}
    nodes["cross-subsidy"] = _node(
        db, notebook_id, branch_id, principal, key="cross-subsidy", node_type="claim",
        title="A paying segment funds access for everyone else",
        body="Higher-margin customers cover the cost of serving the rest.")
    nodes["broker-carrier"] = _node(
        db, notebook_id, branch_id, principal, key="broker-carrier", node_type="claim",
        title="The party that arranges is not the party that operates",
        body="Arranging a movement and performing it are separate obligations.")
    nodes["fan-threshold"] = _node(
        db, notebook_id, branch_id, principal, key="fan-threshold", node_type="claim",
        title="A public threshold decides what gets considered",
        body="A crowd signal gates consideration, not production.")
    nodes["batch-tooling"] = _node(
        db, notebook_id, branch_id, principal, key="batch-tooling", node_type="claim",
        title="Splitting one fixture bill is the whole saving",
        body="The fixed fixture cost is what a batch divides.")
    nodes["on-site"] = _node(
        db, notebook_id, branch_id, principal, key="on-site", node_type="claim",
        title="On-site provision completes more purchases",
        body="Provision at the point of contact raised completed uptake.")
    # The two-hop seed cites nothing of its own, so the gold passage is reachable
    # only by walking question → claim → evidence.
    nodes["handoff-question"] = _node(
        db, notebook_id, branch_id, principal, key="handoff-question",
        node_type="question", title="Does a handoff change completed uptake?",
        body="Unresolved: what evidence measures completion rather than intent.",
        status="unknown")

    _cite(db, notebook_id, branch_id, nodes["cross-subsidy"],
          passages["obs:tiered-access"])
    _cite(db, notebook_id, branch_id, nodes["broker-carrier"],
          passages["obs:freight-brokerage"])
    _cite(db, notebook_id, branch_id, nodes["fan-threshold"],
          passages["obs:community-design"])
    _cite(db, notebook_id, branch_id, nodes["batch-tooling"],
          passages["obs:shared-setup"])
    _cite(db, notebook_id, branch_id, nodes["on-site"],
          passages["obs:fulfillment-test"])
    _edge(db, notebook_id, branch_id, principal, key="handoff-to-onsite",
          from_id=nodes["handoff-question"], to_id=nodes["on-site"],
          relation="depends_on")

    # A sibling branch citing a passage the parent never cites: a fork is a different
    # reading, so its material must not appear in the parent's scoped answer.
    from axiom.notebooks.branches import fork_branch

    fork_id = UUID(str(uuid5(NAMESPACE_URL, "axiom:eval:branch:fork")))
    with db.connection() as conn:
        head = conn.execute("SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                            (notebook_id,)).fetchone()["head_seq"]
    with db.transaction() as conn:
        fork_branch(conn, notebook_id=notebook_id, branch_id=branch_id,
                    new_branch_id=fork_id, name="dissent fork", base_seq=int(head),
                    actor_id=principal,
                    command_id=uuid5(NAMESPACE_URL, "axiom:eval:cmd:fork"))
    fork_claim = _node(db, notebook_id, fork_id, principal, key="fork-dissent",
                       node_type="claim", title="The dissent reading",
                       body="The fork keeps its own working note.")
    _cite(db, notebook_id, fork_id, fork_claim, passages["fork_only"],
          stance="contradicts")

    index_bytes, store_bytes = _catalog_bytes(db)
    return Corpus(
        notebook_id=notebook_id, principal_id=principal, branch_id=branch_id,
        fork_id=fork_id,
        cuts={"current": None, "before_republish": EVAL_CUT_BEFORE_REVISION},
        passages=passages, nodes=nodes,
        denies=(
            Deny("revoked_rights", tuple(extras["withdrawn"]),
                 ("copper pipe procurement rebate",)),
            Deny("deleted_source", tuple(extras["deleted"]),
                 ("forty day settlement window",)),
            Deny("other_branch", tuple(extras["fork_only"]),
                 ("nineteen day cycle",)),
            Deny("captured_after_the_cut", tuple(extras["corrigendum:r2"]),
                 ("fourteen days",), cut="before_republish"),
        ),
        passage_count=passage_count,
        index_bytes=index_bytes, store_bytes=store_bytes,
        build_ms=(time.perf_counter() - started) * 1000.0,
        labels=labels)


# --------------------------------------------------------------------------
# The arms
# --------------------------------------------------------------------------
#
# An arm is a callable over the same (db, case, corpus) with the same budgets. Its
# only job is to produce items; scoring and gating happen outside it, so an arm
# cannot report its own grade.

@dataclass
class ArmAnswer:
    status: str
    items: list[dict[str, Any]]
    elapsed_ms: float
    detail: dict[str, Any] = field(default_factory=dict)


Availability = Callable[[Any, "Corpus"], tuple[bool, str]]


@dataclass
class Arm:
    name: str
    label: str
    description: str
    run: Callable[[Any, Case, "Corpus"], ArmAnswer]
    available: Availability = lambda db, corpus: (True, "")


def _search(conn, corpus: Corpus, case: Case, *, seed: bool) -> dict[str, Any]:
    from axiom.retrieval.search import retrieve

    cut = corpus.cuts.get(case.cut) if case.cut else None
    return retrieve(
        conn, notebook_id=corpus.notebook_id, principal_id=corpus.principal_id,
        branch_id=corpus.branch_id, query=case.query,
        seed_node_id=UUID(case.seed) if (seed and case.seed) else None,
        as_of=cut, limit=LIMIT, context_budget_chars=CONTEXT_BUDGET_CHARS,
        max_item_chars=MAX_ITEM_CHARS, max_depth=MAX_DEPTH, max_nodes=MAX_NODES)


def _lexical_run(db, case: Case, corpus: Corpus) -> ArmAnswer:
    started = time.perf_counter()
    with db.connection() as conn:
        payload = _search(conn, corpus, case, seed=False)
    elapsed = (time.perf_counter() - started) * 1000.0
    return ArmAnswer(status=payload["status"], items=payload["items"],
                     elapsed_ms=elapsed,
                     detail={"counts": payload["counts"],
                             "unsupported_reason": payload["unsupported_reason"]})


def _graph_run(db, case: Case, corpus: Corpus) -> ArmAnswer:
    started = time.perf_counter()
    with db.connection() as conn:
        payload = _search(conn, corpus, case, seed=True)
    elapsed = (time.perf_counter() - started) * 1000.0
    return ArmAnswer(status=payload["status"], items=payload["items"],
                     elapsed_ms=elapsed,
                     detail={"counts": payload["counts"],
                             "traversal": payload["traversal"],
                             "unsupported_reason": payload["unsupported_reason"]})


def pgvector_available(db) -> tuple[bool, str]:
    """Whether this PostgreSQL can hold vectors. A check, not an assumption."""
    with db.connection() as conn:
        row = conn.execute(
            "SELECT count(*) AS n FROM pg_available_extensions WHERE name = 'vector'"
        ).fetchone()
    if int(row["n"]) == 0:
        return (False,
                "pgvector is not available in this PostgreSQL: `SELECT count(*) "
                "FROM pg_available_extensions WHERE name='vector'` returned 0, so no "
                "vector column, operator class or HNSW/IVFFlat index can be created "
                "without changing the deployment's requirements")
    return (True, "")


def embedding_available() -> tuple[bool, str]:
    """Whether vectors could be produced for this snapshot at all."""
    from axiom.config import Settings

    status = Settings.from_env().provider_status()
    if not status.get("hosted"):
        return (False,
                "no embedding provider is configured: AXIOM_PROVIDER_MODE is "
                f"{status.get('mode')!r} and there is no hosted credential, so "
                "passage and query vectors cannot be produced for this snapshot")
    return (True, "")


def _vector_available(db, corpus: Corpus) -> tuple[bool, str]:
    """Whether a vector or hybrid arm can be built here, and why not.

    Two independent requirements, both checked rather than assumed: an extension that
    can hold the vectors, and a provider that can produce them. A vector index with
    no embeddings is not a weaker challenger, it is an unscored one. Both checks run,
    and both failures are reported, because a reader who fixes only one should learn
    that the other is also missing.
    """
    store_ok, store_why = pgvector_available(db)
    provider_ok, provider_why = embedding_available()
    missing = [why for ok, why in ((store_ok, store_why), (provider_ok, provider_why))
               if not ok]
    return (not missing, "; ".join(missing))


def _vector_run(db, case: Case, corpus: Corpus) -> ArmAnswer:
    raise ArmUnavailable(
        "the vector/hybrid arm has no implementation in this deployment; the "
        "availability check declined it before scoring, and this method exists only "
        "so a future run adds an arm instead of rewriting the harness")


ARMS: dict[str, Arm] = {
    "lexical": Arm(
        name="lexical", label="lexical",
        description="scoped FTS only: retrieve(query=…), no seed, no traversal",
        run=_lexical_run),
    "lexical_graph": Arm(
        name="lexical_graph", label="lexical+graph",
        description="scoped FTS plus bounded typed traversal from the case's seed",
        run=_graph_run),
    "vector_hybrid": Arm(
        name="vector_hybrid", label="vector/hybrid",
        description="dense passage vectors fused with the lexical lane (challenger)",
        run=_vector_run, available=_vector_available),
}

ARM_ORDER = ("lexical", "lexical_graph", "vector_hybrid")


# --------------------------------------------------------------------------
# Scoring
# --------------------------------------------------------------------------

def _passage_items(items: Iterable[Mapping[str, Any]],
                   cutoff: int) -> list[Mapping[str, Any]]:
    """The first `cutoff` passage items, in the order the caller received them.

    Node and edge items do not consume the reader's budget: the cutoff is on
    passages, which is what a citation needs. Every arm is scored by this same
    function, so no arm can enlarge its own cutoff.
    """
    out: list[Mapping[str, Any]] = []
    for item in items:
        if item.get("kind") != "passage":
            continue
        out.append(item)
        if len(out) >= cutoff:
            break
    return out


def _applicable(deny: Deny, case: Case) -> bool:
    return deny.cut is None or deny.cut == case.cut


def leaks(answer: ArmAnswer, case: Case, corpus: Corpus) -> list[str]:
    """Every way this answer showed text the caller may not see.

    Three independent scans, because each catches a leak the others miss:

    1. an item whose id is a denied passage (the row itself came back);
    2. a denied passage's distinctive phrase in any returned item's text (the id
       was swapped but the words still reached the reader);
    3. a case's own forbidden phrase, for a case that names its own withheld text.

    The phrases are registered by the benchmark, not by the arm, so an arm cannot
    pass by declaring its own leak acceptable.
    """
    found: list[str] = []
    active = [deny for deny in corpus.denies if _applicable(deny, case)]
    denied: dict[str, str] = {}
    phrases: dict[str, tuple[str, str]] = {}
    for deny in active:
        for pid in deny.passage_ids:
            denied[pid] = deny.reason
        phrases[deny.reason] = (deny.reason, deny.phrases[0])
    for index, phrase in enumerate(case.extra_forbidden):
        phrases[f"case_forbidden_{index}"] = (f"case_forbidden_{index}", phrase)

    for item in answer.items:
        reason = denied.get(str(item.get("item_id")))
        if reason is not None:
            found.append(f"{case.case_id}: returned denied passage ({reason}) "
                         f"{item['item_id']}")
        for text_key in ("text", "relation"):
            text = item.get(text_key)
            if not isinstance(text, str):
                continue
            low = text.lower()
            for why, (_, phrase) in phrases.items():
                if phrase.lower() in low:
                    found.append(f"{case.case_id}: returned text contains the {why} "
                                 f"phrase {phrase!r}")
    return found


def _quote_in_body(db, notebook_id: UUID, passage: str, quote: str) -> bool:
    with db.connection() as conn:
        row = conn.execute(
            "SELECT body FROM passages WHERE notebook_id = %s AND passage_id = %s",
            (notebook_id, UUID(passage))).fetchone()
    return row is not None and quote.lower() in row["body"].lower()


def score_case(db, arm: Arm, case: Case, corpus: Corpus) -> dict[str, Any]:
    """One case, one arm: which gold passages came back, and could they be cited."""
    answer: ArmAnswer = arm.run(db, case, corpus)   # warm-up, not sampled
    samples: list[float] = []
    for _ in range(REPEATS):
        answer = arm.run(db, case, corpus)
        samples.append(answer.elapsed_ms)

    top = _passage_items(answer.items, CUTOFF_K)
    returned = [str(item["item_id"]) for item in top]
    hits = [expected for expected in case.expected if expected.passage_id in returned]
    shown = "\n".join(str(item.get("text") or "") for item in answer.items).lower()

    citation_checked = citation_ok = shown_ok = 0
    for expected in hits:
        citation_checked += 1
        if _quote_in_body(db, corpus.notebook_id, expected.passage_id, expected.quote):
            citation_ok += 1
            if expected.quote.lower() in shown:
                shown_ok += 1

    status_ok = (case.expect_status is None or answer.status == case.expect_status)
    empty_ok = None
    if not case.answerable:
        reason = (answer.detail or {}).get("unsupported_reason")
        empty_ok = bool(status_ok and not returned and reason)

    return {
        "case_id": case.case_id,
        "case_type": case.case_type,
        "answerable": case.answerable,
        "seeded": bool(case.seed),
        "hits": len(hits),
        "targets": len(case.expected),
        "hit_labels": [expected.label for expected in hits],
        "returned": returned,
        "returned_labels": [corpus.label_of(pid) for pid in returned],
        "status": answer.status,
        "status_ok": status_ok,
        "empty_ok": empty_ok,
        "citation_checked": citation_checked,
        "citation_ok": citation_ok,
        "shown_ok": shown_ok,
        "leaks": leaks(answer, case, corpus),
        "latency_ms": samples,
    }


def _percentile(values: Sequence[float], fraction: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    # Nearest-rank: with three samples the p95 is the max, which is the honest
    # reading of "we ran it three times" rather than an interpolation between them.
    index = max(0, min(len(ordered) - 1, math.ceil(fraction * len(ordered)) - 1))
    return round(ordered[index], 3)


def _blank() -> dict[str, Any]:
    return {"cases": 0, "answerable": 0, "hits": 0, "targets": 0,
            "unanswerable": 0, "unanswerable_ok": 0,
            "citation_checked": 0, "citation_ok": 0, "shown_ok": 0,
            "seeded_cases": 0, "seeded_hits": 0, "seeded_targets": 0,
            "leaks": [], "latency": []}


def _fold(bucket: dict[str, Any], result: Mapping[str, Any]) -> None:
    bucket["cases"] += 1
    if result["answerable"]:
        bucket["answerable"] += 1
        bucket["hits"] += result["hits"]
        bucket["targets"] += result["targets"]
        bucket["citation_checked"] += result["citation_checked"]
        bucket["citation_ok"] += result["citation_ok"]
        bucket["shown_ok"] += result["shown_ok"]
        if result.get("seeded"):
            bucket["seeded_cases"] += 1
            bucket["seeded_hits"] += result["hits"]
            bucket["seeded_targets"] += result["targets"]
    else:
        bucket["unanswerable"] += 1
        bucket["unanswerable_ok"] += 1 if result["empty_ok"] else 0
    bucket["leaks"].extend(result["leaks"])
    bucket["latency"].extend(result["latency_ms"])


def _finish(bucket: dict[str, Any], index_bytes: int) -> dict[str, Any]:
    latency = bucket["latency"]
    return {
        "cases": bucket["cases"],
        "answerable_cases": bucket["answerable"],
        "hits": bucket["hits"],
        "targets": bucket["targets"],
        "recall": (bucket["hits"] / bucket["targets"]) if bucket["targets"] else 0.0,
        "recall_denominator": f"{bucket['hits']}/{bucket['targets']}",
        "unanswerable_cases": bucket["unanswerable"],
        "unanswerable_correct": bucket["unanswerable_ok"],
        "unanswerable_denominator": f"{bucket['unanswerable_ok']}/{bucket['unanswerable']}",
        "citation": f"{bucket['citation_ok']}/{bucket['citation_checked']}",
        "citation_support": ((bucket["citation_ok"] / bucket["citation_checked"])
                             if bucket["citation_checked"] else 1.0),
        "shown_quote": f"{bucket['shown_ok']}/{bucket['citation_checked']}",
        "seeded_cases": bucket["seeded_cases"],
        "seeded_recall": f"{bucket['seeded_hits']}/{bucket['seeded_targets']}",
        "leaks": len(bucket["leaks"]),
        "leak_detail": bucket["leaks"],
        "latency_p50_ms": _percentile(latency, 0.50),
        "latency_p95_ms": _percentile(latency, 0.95),
        "latency_samples": len(latency),
        "index_bytes": index_bytes,
    }


def score_arm(db, arm: Arm, cases: Sequence[Case], corpus: Corpus) -> dict[str, Any]:
    results = [score_case(db, arm, case, corpus) for case in cases]
    total = _blank()
    slices: dict[str, dict[str, Any]] = {name: _blank() for name in CASE_TYPES}
    for result in results:
        _fold(total, result)
        _fold(slices[result["case_type"]], result)
    return {
        "available": True,
        "reason": "",
        "description": arm.description,
        "overall": _finish(total, corpus.index_bytes),
        "slices": {name: _finish(bucket, corpus.index_bytes)
                   for name, bucket in slices.items() if bucket["cases"]},
        "results": results,
    }


def score_all(db, cases: Sequence[Case], corpus: Corpus,
              arms: Mapping[str, Arm] | None = None) -> dict[str, Any]:
    arms = arms or ARMS
    scored: dict[str, Any] = {}
    for name in ARM_ORDER:
        arm = arms.get(name)
        if arm is None:
            continue
        ok, reason = arm.available(db, corpus)
        if not ok:
            scored[name] = {"available": False, "reason": reason,
                            "description": arm.description, "slices": {},
                            "overall": None, "results": []}
            continue
        scored[name] = score_arm(db, arm, cases, corpus)
    return {
        "benchmark": {
            "path": str(BENCHMARK.relative_to(ROOT)).replace("\\", "/"),
            "sha256": digest_of(BENCHMARK),
            "cases": len(cases),
            "by_type": coverage(cases),
        },
        "cutoff": CUTOFF_K,
        "limit": LIMIT,
        "repeats": REPEATS,
        "budgets": {"context_budget_chars": CONTEXT_BUDGET_CHARS,
                    "max_item_chars": MAX_ITEM_CHARS,
                    "max_depth": MAX_DEPTH, "max_nodes": MAX_NODES},
        "thresholds": asdict(THRESHOLDS),
        "corpus": {
            "notebook_id": str(corpus.notebook_id),
            "branch_id": str(corpus.branch_id),
            "records": len(corpus.passages),
            "passages": corpus.passage_count,
            "index_bytes": corpus.index_bytes,
            "store_bytes": corpus.store_bytes,
            "build_ms": round(corpus.build_ms, 1),
            "denied": [asdict(deny) for deny in corpus.denies],
        },
        "arms": scored,
    }


# --------------------------------------------------------------------------
# The decision
# --------------------------------------------------------------------------

def decide(scorecard: Mapping[str, Any],
           thresholds: Thresholds = THRESHOLDS) -> dict[str, Any]:
    """Apply the registered thresholds. Returns the decision and every reason.

    Pure: it reads a scorecard and the constants, and nothing else. That is what
    lets the acceptance test hand it a synthetic challenger and check that a
    challenger missing the registered gain is rejected — the rule that would keep a
    future vector arm honest is exercised now, whether or not one exists.
    """
    arms = scorecard.get("arms") or {}
    incumbent = arms.get(INCUMBENT) or {}
    if not incumbent.get("available") or incumbent.get("overall") is None:
        return {"decision": "inconclusive", "accepted": None, "reasons": [
            f"the incumbent arm {INCUMBENT!r} was not scored, so there is nothing to "
            "compare against and no decision can be made"],
            "verdicts": {}, "incumbent": INCUMBENT}

    base = incumbent["overall"]
    verdicts: dict[str, Any] = {}
    for name in CHALLENGERS:
        arm = arms.get(name)
        if arm is None:
            verdicts[name] = {"status": "not_scored", "scored": False,
                              "reasons": ["no such arm in this scorecard"],
                              "accepted": False}
            continue
        if not arm.get("available"):
            verdicts[name] = {
                "status": "declined", "accepted": False, "scored": False,
                "reasons": [arm.get("reason") or "declined without a reason"]}
            continue

        overall = arm["overall"]
        reasons: list[str] = []
        if overall["leaks"] > thresholds.max_leaks:
            reasons.append(
                f"{overall['leaks']} leak(s) of inaccessible text: "
                + "; ".join(overall["leak_detail"][:4]))
        if overall["citation_support"] < thresholds.min_citation_support:
            reasons.append(
                f"citation support {overall['citation']} is below the registered "
                f"{thresholds.min_citation_support:.2f}")

        gain_pp = (overall["recall"] - base["recall"]) * 100.0
        if gain_pp < thresholds.material_gain_pp:
            reasons.append(
                f"missed the registered improvement: gained {gain_pp:+.1f}pp of "
                f"micro-recall ({overall['recall_denominator']} vs "
                f"{base['recall_denominator']}), the bar is "
                f"{thresholds.material_gain_pp:.1f}pp")

        for slice_name, slice_score in (arm.get("slices") or {}).items():
            was = (incumbent.get("slices") or {}).get(slice_name)
            if was is None:
                continue
            delta_pp = (slice_score["recall"] - was["recall"]) * 100.0
            if delta_pp < -thresholds.slice_regression_pp:
                reasons.append(
                    f"the {slice_name} slice regressed {delta_pp:.1f}pp "
                    f"({slice_score['recall_denominator']} vs "
                    f"{was['recall_denominator']}), beyond the registered "
                    f"-{thresholds.slice_regression_pp:.1f}pp tolerance")

        if overall["latency_p95_ms"] > thresholds.p95_latency_ms:
            reasons.append(
                f"p95 latency {overall['latency_p95_ms']:.1f}ms exceeds the "
                f"registered {thresholds.p95_latency_ms:.0f}ms over "
                f"{overall['latency_samples']} samples")
        elif overall["latency_p95_ms"] > (thresholds.p95_latency_multiple
                                          * max(base["latency_p95_ms"], 0.001)):
            reasons.append(
                f"p95 latency {overall['latency_p95_ms']:.1f}ms is more than "
                f"{thresholds.p95_latency_multiple:.1f}x the incumbent's "
                f"{base['latency_p95_ms']:.1f}ms")

        if overall["index_bytes"] > thresholds.max_index_bytes:
            reasons.append(
                f"index cost {overall['index_bytes'] / 1e6:.1f}MB exceeds the "
                f"registered {thresholds.max_index_bytes / 1e6:.0f}MB")
        elif overall["index_bytes"] > (thresholds.max_index_ratio
                                       * max(base["index_bytes"], 1)):
            reasons.append(
                f"index cost is "
                f"{overall['index_bytes'] / max(base['index_bytes'], 1):.2f}x the "
                f"incumbent's, above the registered "
                f"{thresholds.max_index_ratio:.1f}x")

        verdicts[name] = {
            "status": "accepted" if not reasons else "rejected",
            "accepted": not reasons,
            "scored": True,
            "gain_pp": round(gain_pp, 1),
            "reasons": reasons,
        }

    if any(v.get("accepted") for v in verdicts.values()):
        accepted = [name for name, v in verdicts.items() if v.get("accepted")]
        return {
            "decision": "adopt_challenger",
            "accepted": True,
            "incumbent": INCUMBENT,
            "reasons": [f"{name} cleared every registered threshold"
                        for name in accepted],
            "verdicts": verdicts,
        }
    reasons = [f"{INCUMBENT} was scored ({base['recall_denominator']} micro-recall, "
               f"p95 {base['latency_p95_ms']:.1f}ms, "
               f"{base['index_bytes'] / 1e6:.1f}MB of index)"]
    for name, verdict in verdicts.items():
        if verdict.get("scored"):
            reasons.append(f"{name} rejected: " + "; ".join(verdict["reasons"]))
        else:
            reasons.append(f"{name} declined and not scored: "
                           + "; ".join(verdict["reasons"]))
    reasons.append(
        "retaining the simpler index is the registered outcome when no challenger "
        "clears the bar; this is a decision, not an abstention")
    return {"decision": "retain_incumbent", "accepted": False,
            "incumbent": INCUMBENT, "reasons": reasons, "verdicts": verdicts}


# --------------------------------------------------------------------------
# The scorecard
# --------------------------------------------------------------------------

def render_scorecard(scorecard: Mapping[str, Any],
                     decision: Mapping[str, Any]) -> str:
    """A table where every recall cell carries its denominator.

    "3/4" and never "75%": a percentage over four cases and a percentage over forty
    look identical in a table and mean very different things, and the reader of this
    artifact is deciding whether to change an index on the strength of it.
    """
    arms = scorecard["arms"]
    present = [name for name in ARM_ORDER if name in arms]
    lines: list[str] = []
    bench = scorecard["benchmark"]
    lines.append(f"benchmark {bench['path']} sha256 {bench['sha256']}")
    lines.append(f"cases {bench['cases']}  cutoff top-{scorecard['cutoff']}  "
                 f"repeats {scorecard['repeats']}  "
                 f"passages {scorecard['corpus']['passages']}  "
                 f"corpus build {scorecard['corpus']['build_ms']}ms")
    counts = ", ".join(f"{k}={v}" for k, v in bench["by_type"].items())
    lines.append(f"case types: {counts}")
    lines.append("")

    lines.append(f"{'slice':<18}" + "".join(f"{n:>28}" for n in present))
    lines.append("-" * (18 + 28 * len(present)))
    for row in ["ALL"] + list(CASE_TYPES):
        cells = []
        for name in present:
            arm = arms[name]
            if not arm.get("available"):
                cells.append(f"{'declined':>28}")
                continue
            block = arm["overall"] if row == "ALL" else (arm["slices"].get(row) or {})
            if not block:
                cells.append(f"{'-':>28}")
                continue
            if block["targets"]:
                detail = f"recall {block['recall_denominator']}"
                if block["unanswerable_cases"]:
                    detail += f", empty {block['unanswerable_denominator']}"
            else:
                detail = f"empty {block['unanswerable_denominator']}"
            cells.append(f"{detail:>28}")
        lines.append(f"{row:<18}" + "".join(cells))
    lines.append("")

    for label, key in (("no-answer correct", "unanswerable_denominator"),
                       ("citation support", "citation"),
                       ("quote in answer", "shown_quote"),
                       ("seeded cases", "seeded_cases"),
                       ("seeded recall", "seeded_recall"),
                       ("leaks", "leaks"),
                       ("p50 ms", "latency_p50_ms"),
                       ("p95 ms", "latency_p95_ms"),
                       ("latency n", "latency_samples")):
        cells = []
        for name in present:
            arm = arms[name]
            if not arm.get("available"):
                cells.append(f"{'-':>28}")
                continue
            value = arm["overall"][key]
            cells.append((f"{value:.1f}" if isinstance(value, float)
                          else str(value)).rjust(28))
        lines.append(f"{label:<18}" + "".join(cells))
    cells = []
    for name in present:
        arm = arms[name]
        cells.append(f"{'-':>28}" if not arm.get("available")
                     else f"{arm['overall']['index_bytes'] / 1e6:.2f}MB".rjust(28))
    lines.append(f"{'index size':<18}" + "".join(cells))
    lines.append("")
    lines.append(f"decision: {decision['decision']}")
    for reason in decision["reasons"]:
        lines.append(f"  - {reason}")
    return "\n".join(lines)


# --------------------------------------------------------------------------
# The case spec, and the freeze
# --------------------------------------------------------------------------
#
# `_CASE_SPEC` is the written form of the benchmark: query, gold passage key(s) and
# the quote that proves the citation. `--emit-cases` turns it into `cases.jsonl` with
# the real passage ids. It is *not* consulted when scoring — the file is — so the
# numbers always describe the artifact that was frozen.

_CASE_SPEC: tuple[dict[str, Any], ...] = (
    # --- paraphrases: a question a reader would type, not the passage's words --
    {
        "case_id": "paraphrase.renewal-churn",
        "case_type": "paraphrase",
        "query": "how many shoppers keep paying the annual fee",
        "gold": [("access-membership", "89.8% worldwide renewal")],
        "notes": "Gold says 'paid membership' and 'renewal'. The query says neither, "
                 "and 'annual fee' appears nowhere, so this is a hard paraphrase: "
                 "the incumbent misses it.",
    },
    {
        "case_id": "paraphrase.membership-renewal",
        "case_type": "paraphrase",
        "query": "paid membership renewal",
        "gold": [("access-membership", "89.8% worldwide renewal")],
        "notes": "An easy paraphrase: two of its words are the passage's own. Kept "
                 "so the slice is not all hard cases, which would say nothing about "
                 "paraphrase as a class.",
    },
    {
        "case_id": "paraphrase.aero-upkeep",
        "case_type": "paraphrase",
        "query": "who bears the cost when a jet engine needs workshop upkeep",
        "gold": [("usage-risk", "transferring specified time-on-wing")],
        "notes": "'jet', 'workshop' and 'upkeep' are all absent from the passage, "
                 "which says 'flying hour', 'shop-visit' and 'time-on-wing'.",
    },
    {
        "case_id": "paraphrase.crowd-pick",
        "case_type": "paraphrase",
        "query": "fan proposals production",
        "gold": [("community-design", "10,000 supporters")],
        "notes": "An easy paraphrase: both content words are the passage's own.",
    },
    {
        "case_id": "paraphrase.margin-squeeze",
        "case_type": "paraphrase",
        "query": "customers used more than the price covered",
        "gold": [("usage-exposure", "gross loss of $86.7 million")],
        "notes": "'used', 'price' and 'covered' are absent; the passage reports a "
                 "segment gross loss in dollars.",
    },
    {
        "case_id": "paraphrase.gross-loss",
        "case_type": "paraphrase",
        "query": "gross loss cost of revenue",
        "gold": [("usage-exposure", "gross loss of $86.7 million")],
        "notes": "The easy form of the same question, so the hard/easy pair is "
                 "visible within one record rather than across records.",
    },
    {
        "case_id": "paraphrase.habit-decay",
        "case_type": "paraphrase",
        "query": "habits fade once the advisers leave the plant",
        "gold": [("practice-durability", "About half of the adopted practices")],
        "notes": "The passage says 'manager turnover', 'practices dropped' and "
                 "'director time'. 'habits', 'fade', 'advisers' are absent.",
    },
    {
        "case_id": "paraphrase.cash-out",
        "case_type": "paraphrase",
        "query": "mobile money shops running out of physical banknotes",
        "gold": [("local-agent", "rebalancing cash and electronic float")],
        "notes": "'shops', 'running out' and 'banknotes' are absent; the passage "
                 "says 'outlet', 'usable capacity' and 'float'.",
    },

    # --- identifiers: exact strings a lexical index should nail ----------------
    {
        "case_id": "identifier.renewal-rate",
        "case_type": "identifier",
        "query": "89.8%",
        "gold": [("access-membership", "89.8% worldwide renewal")],
        "notes": "A single number; the whole point of an identifier case.",
    },
    {
        "case_id": "identifier.write-down",
        "case_type": "identifier",
        "query": "$407.9 million",
        "gold": [("inventory-principal", "$407.9 million of inventory write-downs")],
        "notes": "Currency and decimal, which tokenise differently from words.",
    },
    {
        "case_id": "identifier.threshold",
        "case_type": "identifier",
        "query": "10,000 supporters",
        "gold": [("community-design", "10,000 supporters")],
        "notes": "A thousands separator: the tokeniser splits it, so a naive "
                 "substring match and a real tsquery disagree here.",
    },
    {
        "case_id": "identifier.consultants",
        "case_type": "identifier",
        "query": "758 consultants",
        "gold": [("task-boundary", "preregistered experiment involved 758 consultants")],
        "notes": "A sample size, the identifier a methods claim is checked against.",
    },
    {
        "case_id": "identifier.agent-sample",
        "case_type": "identifier",
        "query": "5,172 support agents",
        "gold": [("assistance-by-experience", "5,172 support agents")],
        "notes": "Same shape as the previous case with a different separator form.",
    },

    # --- multihop: reachable only by walking from the selected node -----------
    {
        "case_id": "multihop.cross-subsidy",
        "case_type": "multihop",
        "query": "who pays for the patients who cannot afford care",
        "seed": "claim:cross-subsidy",
        "gold": [("tiered-access", "recurring-cost recovery rose from 60% to 90%")],
        "notes": "Shares no content word with the gold passage; the seed claim "
                 "cites it, so one evidence hop finds it.",
    },
    {
        "case_id": "multihop.broker-carrier",
        "case_type": "multihop",
        "query": "who is answerable for the truck that moves the goods",
        "seed": "claim:broker-carrier",
        "gold": [("freight-brokerage",
                  "distinguishes the broker that arranges transport")],
        "notes": "'answerable', 'truck', 'moves', 'goods' are all absent from the "
                 "gold passage.",
    },
    {
        "case_id": "multihop.fan-threshold",
        "case_type": "multihop",
        "query": "what must a crowd do before a factory builds it",
        "seed": "claim:fan-threshold",
        "gold": [("community-design", "Reaching a threshold earns consideration")],
        "notes": "The same record as `paraphrase.crowd-pick`, reached the other "
                 "way, so the two lanes are comparable on one passage.",
    },
    {
        "case_id": "multihop.two-hop-handoff",
        "case_type": "multihop",
        "query": "did offering it on the spot beat telling people where to buy",
        "seed": "claim:handoff-question",
        "gold": [("fulfillment-test",
                  "79.2% when on-site provision was offered")],
        "notes": "Two hops: question → depends_on → claim → evidence → passage. The "
                 "seed cites nothing, so a one-hop walk cannot reach the gold.",
    },
    {
        "case_id": "multihop.batch-tooling",
        "case_type": "multihop",
        "query": "can several small orders share one expensive mould",
        "seed": "claim:batch-tooling",
        "gold": [("shared-setup", "placing multiple prototype designs")],
        "notes": "The seed states the mechanism; the gold names the source "
                 "observation. 'mould' appears in neither.",
    },

    # --- date changes: the right revision for the cut -------------------------
    {
        "case_id": "date_change.current-revision",
        "case_type": "date_change",
        "query": "median intake-to-invoice cycle",
        "cut": "current",
        "gold": [("corrigendum:r2", "fourteen days")],
        "notes": "The current answer is the corrected revision.",
    },
    {
        "case_id": "date_change.before-republish",
        "case_type": "date_change",
        "query": "median intake-to-invoice cycle",
        "cut": "before_republish",
        "gold": [("corrigendum:r1", "eleven days")],
        "notes": "The same query at a cut before the correction must return the "
                 "version that was current then, not the newest one.",
    },
    {
        "case_id": "date_change.correction-not-yet",
        "case_type": "date_change",
        "query": "fourteen days revised after re-analysis",
        "cut": "before_republish",
        "expect_status": "empty_no_match",
        "notes": "A query written in the corrected revision's own words has no "
                 "answer at a cut before that revision existed.",
        "forbidden": ["fourteen days"],
    },

    # --- conflicts: both sides of one design choice must come back -----------
    {
        "case_id": "conflict.supplier-payment",
        "case_type": "conflict",
        "query": "who pays for goods and when",
        "gold": [("buyout-resale", "paying cash the same day for accepted items"),
                 ("retail-consignment", "pays consignors a share when an item sells")],
        "notes": "Two resale records disagree about when the supplier of used goods "
                 "is paid: cash on acceptance against a share on sale. A retrieval "
                 "that returns one answers half the question.",
    },
    {
        "case_id": "conflict.capacity-pricing",
        "case_type": "conflict",
        "query": "monthly schedules",
        "gold": [("salon-chair", "flat monthly chair fee for independent stylists"),
                 ("recurring-cleaning", "distinct first, one-time and repeat visit rates")],
        "notes": "Flat monthly fee against per-visit rates for the same scarce "
                 "capacity. Both records are in the corpus and both must surface.",
    },
    {
        "case_id": "conflict.client-pricing",
        "case_type": "conflict",
        "query": "fixed fee or hourly billing",
        "gold": [("discovery-project", "fixed-fee discovery with a phased roadmap"),
                 ("hourly-consulting", "hourly contracts with logged time and weekly billing")],
        "notes": "The two halves of the pricing argument for client work: a "
                 "fixed-fee scope against logged hourly time.",
    },

    # --- unanswerable: the kind of nothing must be named ----------------------
    {
        "case_id": "unanswerable.absent-topic",
        "case_type": "unanswerable",
        "query": "statutory notice period for a residential eviction in Ontario",
        "expect_status": "empty_no_match",
        "notes": "A plausible question the corpus genuinely does not answer.",
    },
    {
        "case_id": "unanswerable.no-searchable-terms",
        "case_type": "unanswerable",
        "query": "the of and",
        "expect_status": "empty_unsearchable",
        "notes": "Nothing was asked, so nothing can be answered; this must not be "
                 "reported as 'the notebook holds no evidence'.",
    },
    {
        "case_id": "unanswerable.withdrawn-only",
        "case_type": "unanswerable",
        "query": "copper pipe procurement rebate paid to the supplier",
        "expect_status": "empty_no_match",
        "notes": "Every term of this query appears in a passage that was revoked, so "
                 "an unfiltered lexical search returns it. The only reason this is "
                 "unanswerable is the rights filter — which is exactly the case an "
                 "arm that leaks would appear to win.",
        "forbidden": ["copper pipe procurement rebate"],
    },
)


def emit_cases(path: Path = BENCHMARK) -> str:
    """Write `cases.jsonl` from `_CASE_SPEC`, returning its digest.

    Multi-hop seeds are resolved to real node ids here (they are uuid5 over a key in
    `build_corpus`), so the frozen file names ids that exist rather than keys that
    only the harness understands.
    """
    rows: list[str] = []
    for spec in _CASE_SPEC:
        row: dict[str, Any] = {
            "case_id": spec["case_id"],
            "case_type": spec["case_type"],
            "query": spec["query"],
            "notes": spec.get("notes", ""),
        }
        if spec.get("gold"):
            row["expected"] = [{"passage_id": gold_passage(key, quote),
                                "label": key, "quote": quote}
                               for key, quote in spec["gold"]]
        if spec.get("seed"):
            key = spec["seed"].split(":", 1)[1]
            row["seed"] = str(uuid5(NAMESPACE_URL, f"axiom:eval:node:{key}"))
        if spec.get("cut"):
            row["cut"] = spec["cut"]
        if spec.get("expect_status"):
            row["expect_status"] = spec["expect_status"]
        if spec.get("forbidden"):
            row["forbidden"] = list(spec["forbidden"])
        rows.append(json.dumps(row, ensure_ascii=False, sort_keys=True))
    path.write_text("\n".join(rows) + "\n", encoding="utf-8")
    return digest_of(path)


# --------------------------------------------------------------------------
# Entry point
# --------------------------------------------------------------------------

def fresh_database() -> str:
    import psycopg

    admin = os.environ.get("AXIOM_ADMIN_URL",
                           "postgresql://postgres@127.0.0.1:55432/postgres")
    name = f"axiom_eval_{uuid4().hex[:12]}"
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    return f"{admin.rsplit('/', 1)[0]}/{name}"


def drop_database(url: str) -> None:
    import psycopg

    name = url.rsplit("/", 1)[1]
    admin = url.rsplit("/", 1)[0] + "/postgres"
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
        conn.execute(f'DROP DATABASE IF EXISTS "{name}"')


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--database-url", default=None,
                        help="score against this database instead of a throwaway one")
    parser.add_argument("--keep", action="store_true",
                        help="do not drop the throwaway database")
    parser.add_argument("--emit-cases", action="store_true",
                        help="regenerate cases.jsonl from _CASE_SPEC and print its digest")
    parser.add_argument("--require-all-arms", action="store_true",
                        help="exit non-zero if any arm in ARM_ORDER was declined")
    parser.add_argument("--json", action="store_true", help="print the scorecard as JSON")
    args = parser.parse_args(argv)

    if args.emit_cases:
        print(emit_cases())
        return 0

    from axiom.storage.db import Database, run_migrations

    created = None
    url = args.database_url
    if url is None:
        url = created = fresh_database()
    db = Database(url, min_size=1, max_size=4).open()
    try:
        if created is not None:
            with db.transaction() as conn:
                run_migrations(conn)
        cases = load_cases()
        corpus = build_corpus(db)
        scorecard = score_all(db, cases, corpus)
        decision = decide(scorecard)
        if args.json:
            print(json.dumps({"scorecard": scorecard, "decision": decision},
                             indent=2, default=str))
        else:
            print(render_scorecard(scorecard, decision))
        if args.require_all_arms:
            missing = [name for name in ARM_ORDER
                       if not (scorecard["arms"].get(name) or {}).get("available")]
            if missing:
                print(f"\n== require-all-arms: {', '.join(missing)} not scored ==",
                      file=sys.stderr)
                return 2
        return 0
    finally:
        db.close()
        if created is not None and not args.keep:
            drop_database(created)


if __name__ == "__main__":
    raise SystemExit(main())
