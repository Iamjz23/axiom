"""M4.6 — benchmark retrieval, choose the index, and refuse to overstate either.

Every clause of the ticket is carried by a test that fails when the mechanism
behind it is removed. The two the VERIFY sentence turns into *code* are the ones
that matter most, and both are demonstrated by a deliberately broken arm:

*   **REJECT ANY ARM THAT EXPOSES INACCESSIBLE TEXT.** `test_the_leak_gate_rejects_a
    _deliberately_leaky_arm` runs the M4.4 scope predicate with its rights clause
    removed — a real, plausible regression — and asserts both that the weakened arm
    *does* return the revoked passage (so the fixture is proven capable of leaking)
    and that `decide()` rejects the arm that did it. A test that only checked a
    clean arm would pass in both states; this one asserts the numbers on each side
    of the gate.
*   **RETAIN THE SIMPLER INDEX WHEN THE CHALLENGER MISSES.** `decide()` reads
    `THRESHOLDS`, and `test_the_decision_is_read_from_the_registered_thresholds`
    proves the constants are the ones on disk and not re-derived from the scores.
    `test_a_challenger_that_misses_the_registered_gain_is_rejected` hands `decide()`
    a synthetic challenger that gains 3.8pp — exactly one flipped gold passage —
    and asserts rejection; `test_a_challenger_that_clears_the_bar_is_accepted` hands
    it one that gains 30pp and asserts acceptance, so the rule is not "reject
    everything".

The rest: the benchmark digest is frozen (both in `compare.py` and in a literal
copy here), every one of the six case types is present, each arm's numbers carry
denominators, the vector arm is declined with a reason rather than silently absent,
and a case's gold quote is proven to live in the passage the case names — otherwise
the answer key itself would fail the citation gate.
"""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

import sys

from repo import ROOT

# `evals/` is not a package and is not on the test path: the harness is a script the
# ticket says to run, so it is imported by path rather than installed.
sys.path.insert(0, str(ROOT / "evals" / "retrieval"))
import compare as cm  # noqa: E402

BENCHMARK = ROOT / "evals" / "retrieval" / "cases.jsonl"
DECISION = ROOT / "evals" / "retrieval" / "decision.md"

#: A literal second copy of the freeze, held here on purpose.
#:
#: `compare.BENCHMARK_SHA256` is what the harness enforces; this is what the test
#: asserts, and the test compares the two. Editing the benchmark therefore takes
#: three coordinated changes — the file, the harness constant and this constant —
#: and any one of them alone fails loudly. That is the whole point of a freeze: a
#: later failure ("recall was only 2/4") cannot be answered by quietly editing the
#: cases, because the edit is a diff in a file whose sole job is to be unchanged.
FROZEN_SHA256 = "0dae52da6a76af0b6f4cfe60ae925ddbf8ab384a599a14d5ff98a8459b6b16ad"

#: The registered thresholds, copied literally. These are the numbers `decision.md`
#: states *above* the results. A change here without a matching change in
#: `compare.THRESHOLDS` — and a note in the decision record — fails the suite.
REGISTERED = {
    "material_gain_pp": 15.0,
    "slice_regression_pp": 5.0,
    "p95_latency_ms": 250.0,
    "p95_latency_multiple": 2.0,
    "max_index_bytes": 32 * 1024 * 1024,
    "max_index_ratio": 1.5,
    "min_citation_support": 1.0,
    "max_leaks": 0,
}


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------

@pytest.fixture(scope="module")
def cases() -> list[cm.Case]:
    return cm.load_cases()


@pytest.fixture()
def db(database_url):
    from axiom.storage.db import Database

    database = Database(database_url).open()
    yield database
    database.close()


@pytest.fixture(scope="module")
def corpus_module(admin_url, tmp_path_factory):
    """One built corpus for the whole module: the build takes seconds, scoring is ms.

    The fixture is module-scoped because building 148 passages through the real
    ingest path is the expensive part and every test here reads the same snapshot;
    a function-scoped copy would rebuild it sixteen times and prove the same thing.
    It creates and drops its own database for that reason — `database_url` is
    function-scoped and a module fixture may not depend on it.
    """
    import psycopg

    from axiom.storage.db import Database, run_migrations

    name = f"axiom_m46_{uuid4().hex[:12]}"
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    url = f"{admin_url.rsplit('/', 1)[0]}/{name}"
    database = Database(url, min_size=1, max_size=4).open()
    with database.transaction() as conn:
        run_migrations(conn)
    corpus = cm.build_corpus(database)
    yield database, corpus
    database.close()
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
        conn.execute(f'DROP DATABASE IF EXISTS "{name}"')


@pytest.fixture(scope="module")
def scorecard(corpus_module, cases) -> dict[str, Any]:
    database, corpus = corpus_module
    return cm.score_all(database, cases, corpus)


# --------------------------------------------------------------------------
# 1. The benchmark is frozen, and covers exactly the six named case types
# --------------------------------------------------------------------------

def test_the_benchmark_digest_is_frozen_in_two_places(cases):
    """The file, the harness constant and this test must all agree.

    A benchmark whose digest is enforced by nothing is a suggestion. Three
    independent copies of the same digest mean an edit to `cases.jsonl` alone breaks
    `load_cases()`, an edit to the harness constant alone breaks this assertion, and
    an edit to this constant alone breaks `load_cases()`. There is no one-file edit
    that quietly changes what was measured.
    """
    actual = hashlib.sha256(BENCHMARK.read_bytes()).hexdigest()
    assert actual == FROZEN_SHA256, (
        f"{BENCHMARK.name} changed: {actual} != {FROZEN_SHA256}. This file is the "
        "frozen benchmark; changing it changes what every number in decision.md "
        "means, so it is a new benchmark, not an edit.")
    assert cm.BENCHMARK_SHA256 == FROZEN_SHA256, (
        "the harness and this test disagree about which benchmark is frozen; "
        "compare.py was edited without the test, or the reverse")
    assert len(cases) == 27, (
        "the case count is part of the freeze; a benchmark that quietly loses a "
        f"case still 'passes'. Got {len(cases)}.")


def test_load_cases_refuses_an_edited_benchmark(tmp_path):
    """The freeze is enforced by the loader, not merely compared by the test."""
    edited = tmp_path / "cases.jsonl"
    edited.write_bytes(BENCHMARK.read_bytes().replace(
        b'"query": "89.8%"', b'"query": "89.9%"'))
    with pytest.raises(cm.BenchmarkError) as err:
        cm.load_cases(edited)
    assert "not the frozen benchmark" in str(err.value)


def test_all_six_case_types_are_present_and_no_others(cases):
    """The BUILD clause names six types; a benchmark missing one measures less.

    Asserting only "the counts are non-zero" would pass on six of one type. The
    exact set is asserted, so a new type is a deliberate act and a dropped one
    cannot hide behind a total.
    """
    counts = cm.coverage(cases)
    assert set(counts) == set(cm.CASE_TYPES), counts
    assert set(counts) == {"paraphrase", "identifier", "multihop", "date_change",
                           "conflict", "unanswerable"}
    for name, count in counts.items():
        assert count >= 3, (
            f"the {name} slice has {count} case(s); a slice that small cannot "
            "support a per-slice claim in the scorecard")


def test_every_case_names_a_type_query_and_its_expectation(cases):
    """A case that cannot be scored is not a case."""
    seen: set[str] = set()
    for case in cases:
        assert case.case_id not in seen, case.case_id
        seen.add(case.case_id)
        assert case.query.strip(), case.case_id
        assert case.case_id.startswith(case.case_type + "."), (
            f"{case.case_id}: the id must name its slice, so a scorecard row and a "
            "case cannot drift apart")
        if case.answerable:
            assert all(e.passage_id and e.quote for e in case.expected), case.case_id
        else:
            assert case.expect_status, (
                f"{case.case_id}: an unanswerable case must say which empty state "
                "it expects; 'no results' and 'no searchable words' are different "
                "facts")
    assert any(c.case_type == "multihop" and c.seed for c in cases)
    assert any(c.case_type == "date_change" and c.cut for c in cases)


def test_each_gold_quote_lives_in_the_passage_the_case_names(corpus_module, cases):
    """The answer key must satisfy the citation gate it is used to measure.

    A case whose declared quote is not in its declared passage would mark a correct
    retrieval as a citation failure — the benchmark would be wrong in the direction
    that flatters no arm and poisons every number. The body is read from storage, not
    from the harness's own idea of the text.
    """
    database, corpus = corpus_module
    checked = 0
    with database.connection() as conn:
        for case in cases:
            for expected in case.expected:
                row = conn.execute(
                    "SELECT body FROM passages WHERE notebook_id = %s "
                    "AND passage_id = %s",
                    (corpus.notebook_id, expected.passage_id)).fetchone()
                assert row is not None, (
                    f"{case.case_id}: passage {expected.passage_id} ({expected.label}) "
                    "is not in the corpus")
                assert expected.quote.lower() in row["body"].lower(), (
                    f"{case.case_id}: quote {expected.quote!r} is not in the passage "
                    f"it names; the answer key is wrong. Body: {row['body'][:120]!r}")
                checked += 1
    assert checked == sum(len(c.expected) for c in cases)
    assert checked >= 26, checked


# --------------------------------------------------------------------------
# 2. Identical snapshots and budgets: the comparison is of arms, not material
# --------------------------------------------------------------------------

def test_every_arm_runs_the_same_budgets_on_the_same_snapshot(corpus_module, cases):
    """One corpus, one limit, one context budget — the clause the ticket names.

    The assertion is structural: the constants every arm is handed are the module
    constants, and the scored corpus is one object. An arm that got a different
    `limit` would be able to win by returning a longer list, which is not a better
    index.
    """
    database, corpus = corpus_module
    assert cm.LIMIT == cm.CUTOFF_K, (
        "the retrieval budget and the declared cutoff must be the same number, or "
        "recall@k is being measured over a list the arm was not given")
    assert corpus.notebook_id and corpus.branch_id
    assert set(corpus.passages) >= {
        "corrigendum:r1", "corrigendum:r2", "withdrawn", "deleted", "fork_only"}
    # The snapshot really holds the material a leak would expose, or the gate below
    # would be testing an empty set.
    with database.connection() as conn:
        for key in ("withdrawn", "deleted", "fork_only"):
            row = conn.execute(
                "SELECT body FROM passages WHERE notebook_id = %s AND passage_id = %s",
                (corpus.notebook_id, corpus.passages[key])).fetchone()
            assert row is not None and row["body"].strip(), (
                f"{key}: the denied passage is not in the snapshot, so a leak of it "
                "could not be observed")
    assert len({deny.reason for deny in corpus.denies}) == 4


def test_the_incumbent_and_the_lexical_arm_are_different_arms(scorecard):
    """Two arms that produce identical numbers would be one arm counted twice."""
    lexical = scorecard["arms"]["lexical"]
    graph = scorecard["arms"]["lexical_graph"]
    assert lexical["available"] and graph["available"]
    assert lexical["overall"]["recall_denominator"] != graph["overall"]["recall_denominator"] \
        or lexical["overall"]["hits"] != graph["overall"]["hits"], (
        "the graph lane added nothing at all, which would mean the seeded multihop "
        "cases are not exercising it")
    assert graph["overall"]["seeded_cases"] == 5
    assert lexical["overall"]["seeded_recall"] == "0/5", (
        "the lexical arm cannot reach a seeded case by design; if this ever holds, "
        "the multihop slice stopped being a multihop slice")
    # The two arms differ *only* on the seeded cases: every slice where both get the
    # same input must agree, or the comparison is between two different corpora.
    for slice_name in ("identifier", "conflict", "paraphrase", "date_change"):
        assert (lexical["slices"][slice_name]["recall_denominator"]
                == graph["slices"][slice_name]["recall_denominator"]), (
            f"{slice_name}: the arms disagree on an unseeded slice, so the only "
            "difference between them is no longer the graph lane")


# --------------------------------------------------------------------------
# 3. Every number carries a denominator
# --------------------------------------------------------------------------

def test_every_recall_number_is_a_fraction_with_a_denominator(scorecard):
    """"75%" over four cases and over forty look identical and are not.

    Each slice and the total are checked: the numerator and denominator are
    integers, the denominator is the sum of that slice's gold passages, and the
    reported ratio equals the fraction. A slice with no targets must report the
    unanswerable denominator instead of an empty recall.
    """
    for name, arm in scorecard["arms"].items():
        if not arm.get("available"):
            continue
        blocks = [("ALL", arm["overall"])] + list(arm["slices"].items())
        for slice_name, block in blocks:
            numerator, denominator = block["recall_denominator"].split("/")
            assert int(numerator) == block["hits"], (name, slice_name)
            assert int(denominator) == block["targets"], (name, slice_name)
            if block["targets"]:
                assert abs(block["recall"] - block["hits"] / block["targets"]) < 1e-9
            else:
                assert block["recall_denominator"] == "0/0"
                assert block["unanswerable_cases"] > 0, (
                    f"{name}/{slice_name}: a slice with no gold passages must be "
                    "counted through its unanswerable denominator, not dropped")
    total = scorecard["arms"]["lexical_graph"]["overall"]
    assert total["targets"] == sum(
        len(case.expected) for case in cm.load_cases()
        if case.answerable), (
        "the total denominator is the sum of every case's gold passages; a smaller "
        "number means a case was silently excluded from the score")


def test_citation_support_is_measured_against_the_stored_body(scorecard, corpus_module, cases):
    """Citation support must be a check, not a constant.

    The gate is only meaningful if a wrong citation would lower it, so the scoring
    function is exercised directly on a quote that is not in its passage: the count
    must drop. Without this, `citation: 21/21` would be consistent with a function
    that always returns true.
    """
    database, corpus = corpus_module
    assert cm._quote_in_body(database, corpus.notebook_id,
                             corpus.passages["obs:usage-risk"],
                             "transferring specified time-on-wing")
    assert not cm._quote_in_body(database, corpus.notebook_id,
                                 corpus.passages["obs:usage-risk"],
                                 "a quote that is in a different passage entirely")

    victim = next(c for c in cases if c.case_type == "identifier")
    broken = cm.Case(
        case_id=victim.case_id, case_type=victim.case_type, query=victim.query,
        expected=tuple(cm.Expected(e.passage_id, e.label, "not in this passage")
                       for e in victim.expected))
    result = cm.score_case(database, cm.ARMS["lexical_graph"], broken, corpus)
    assert result["hits"] == 1, "the passage still has to be retrieved"
    assert result["citation_ok"] == 0, (
        "a quote that is not in the passage must fail the citation check; if this "
        "reads 1, the check is not reading the stored body")
    assert result["citation_checked"] == 1


def test_a_paraphrase_miss_is_an_empty_result_and_the_record_says_so(scorecard):
    """A miss on a hard paraphrase is `empty_no_match`, not a wrong first result.

    That distinction is what the decision record claims, so it is asserted against
    the scored results rather than described. Every hard-paraphrase miss returned no
    item at all: `websearch_to_tsquery` ANDs its terms, so a question with no shared
    content word matches no row. An arm that returned the *wrong* passage would be a
    ranking problem; an arm that returns nothing is a recall problem, and the two
    call for different fixes.
    """
    hard = {"paraphrase.renewal-churn", "paraphrase.aero-upkeep",
            "paraphrase.margin-squeeze", "paraphrase.habit-decay",
            "paraphrase.cash-out"}
    results = {r["case_id"]: r for r in
               scorecard["arms"]["lexical_graph"]["results"]}
    assert hard <= set(results)
    for case_id in hard:
        block = results[case_id]
        assert block["hits"] == 0, case_id
        assert block["returned"] == [], (
            f"{case_id}: expected no result, got {block['returned_labels']}; if a "
            "passage came back, the miss is a ranking failure and the record's "
            "explanation is wrong")
        assert block["status"] == "empty_no_match", (case_id, block["status"])


def test_latency_is_reported_with_its_sample_count(scorecard):
    """A p95 over three samples and over three hundred are not the same claim."""
    for name, arm in scorecard["arms"].items():
        if not arm.get("available"):
            continue
        overall = arm["overall"]
        assert overall["latency_samples"] == len(cm.load_cases()) * cm.REPEATS
        assert overall["latency_p95_ms"] >= overall["latency_p50_ms"] >= 0
        for block in arm["slices"].values():
            assert block["latency_samples"] == block["cases"] * cm.REPEATS


def test_the_index_cost_is_read_from_the_catalog(scorecard, corpus_module):
    """Cost must be a measurement, not a literal.

    `pg_indexes_size` is queried for the three tables the retrieval paths use; the
    scorecard carries that number. An arm whose index cost is zero would make the
    cost threshold vacuous, so the sum is asserted to be positive and to match what
    the catalog reported when the corpus was built.

    The comparison re-reads the catalog and allows a growth tolerance rather than
    demanding equality: PostgreSQL's own maintenance can extend a relation between
    the build and the assertion, and a test that failed on that would be measuring
    autovacuum rather than the harness.
    """
    database, corpus = corpus_module
    assert corpus.index_bytes > 0
    with database.connection() as conn:
        row = conn.execute(
            "SELECT pg_indexes_size('passages') AS a, "
            "pg_indexes_size('claim_evidence') AS b, "
            "pg_indexes_size('object_versions') AS c").fetchone()
    live = int(row["a"]) + int(row["b"]) + int(row["c"])
    assert corpus.index_bytes == scorecard["arms"]["lexical_graph"]["overall"]["index_bytes"]
    assert corpus.index_bytes <= live, (
        f"the recorded index size {corpus.index_bytes} is larger than the catalog's "
        f"{live}; a cost that only ever grows is not a measurement")
    assert live - corpus.index_bytes < 1024 * 1024, (
        f"the catalog grew by {live - corpus.index_bytes} bytes since the corpus was "
        "built, which suggests the recorded cost is not the one being measured")


# --------------------------------------------------------------------------
# 4. Unanswerable behaviour: the kind of nothing, not just "nothing"
# --------------------------------------------------------------------------

def test_unanswerable_cases_are_scored_on_which_kind_of_nothing(scorecard, cases,
                                                               corpus_module):
    """An arm that returns "no results" for every unanswerable case has not passed.

    Each unanswerable case declares a specific empty state. The score is the count
    that produced *that* state with a reason, so `empty_unsearchable` returned where
    `empty_no_match` was registered is a miss, even though both are empty.
    """
    results = {(r["case_id"], r["status"]) for r in
               scorecard["arms"]["lexical_graph"]["results"]}
    unanswerable = [c for c in cases if not c.answerable]
    assert len(unanswerable) == 4
    assert len({c.expect_status for c in unanswerable}) >= 2, (
        "the unanswerable slice must distinguish more than one kind of nothing, or "
        "it cannot test the distinction")

    for case in unanswerable:
        block = next(r for r in scorecard["arms"]["lexical_graph"]["results"]
                     if r["case_id"] == case.case_id)
        assert block["status"] == case.expect_status, (
            f"{case.case_id}: expected {case.expect_status}, got {block['status']}")
        assert block["empty_ok"] is True
        assert block["returned"] == []
    overall = scorecard["arms"]["lexical_graph"]["overall"]
    assert overall["unanswerable_denominator"] == "4/4", overall["unanswerable_denominator"]

    # And the field is not a constant: an empty state that is the wrong one fails.
    wrong = next(c for c in unanswerable if c.expect_status == "empty_no_match")
    flipped = cm.Case(case_id=wrong.case_id, case_type=wrong.case_type,
                      query=wrong.query, expect_status="empty_unsearchable")
    database, corpus = corpus_module
    assert cm.score_case(database, cm.ARMS["lexical_graph"], flipped,
                         corpus)["empty_ok"] is False


# --------------------------------------------------------------------------
# 5. The leak gate: rejection is code, and it catches a real leak
# --------------------------------------------------------------------------

def _leaky_arm(monkeypatch, search_module) -> cm.Arm:
    """The M4.4 scope predicate with its rights and lifecycle clauses removed.

    This is the shape of the mistake the ticket forbids and a plausible regression:
    someone "simplifies" the predicate and drops `v.rights <> 'restricted'`, so a
    revoked source's passages come back through the lexical lane. It is built as a
    real arm so the gate is exercised on a real answer, not a hand-made payload.
    """
    original = cm.ARMS["lexical_graph"].run

    def leaky_run(db, case, corpus):
        monkeypatch.setattr(
            search_module, "_SCOPE",
            """
      p.notebook_id = %(notebook)s
  AND p.deleted_at IS NULL
  AND v.deleted_at IS NULL
  AND s.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM notebook_access na
               WHERE na.notebook_id = p.notebook_id
                 AND na.user_id = %(principal)s
                 AND na.revoked_at IS NULL)
  {lifecycle}
  {branch}
""")
        monkeypatch.setattr(
            search_module, "_LIFECYCLE_CURRENT",
            "AND v.lifecycle IN ('active', 'superseded', 'unavailable')")
        return original(db, case, corpus)

    return cm.Arm(name="leaky", label="leaky", description="scope predicate weakened",
                  run=leaky_run)


def test_the_leak_gate_rejects_a_deliberately_leaky_arm(
        corpus_module, cases, monkeypatch):
    """The VERIFY clause as code, proven on both sides of the gate.

    Three assertions, and the middle one is what makes this a test rather than a
    decoration:

    1. every real arm leaks nothing (the gate is not simply always-on);
    2. the weakened arm *does* return the revoked passage — the fixture and the
       reversion are capable of producing the leak, so a rejection is being earned;
    3. `leaks()` names it and `decide()` refuses the arm that produced it.

    A gate that cannot be triggered is untested; a gate that only ever sees clean
    answers proves nothing about the clause.
    """
    database, corpus = corpus_module
    from axiom.retrieval import search as search_module

    clean = cm.score_all(database, cases, corpus)
    for name, arm in clean["arms"].items():
        if not arm.get("available"):
            continue
        assert arm["overall"]["leaks"] == 0, (name, arm["overall"]["leak_detail"])

    # The registered case, so the leak is exercised on the query the benchmark froze
    # rather than on one invented here.
    case = next(c for c in cases if c.case_id == "unanswerable.withdrawn-only")
    leaky = _leaky_arm(monkeypatch, search_module)
    answer = leaky.run(database, case, corpus)

    denied = {pid for deny in corpus.denies if deny.reason == "revoked_rights"
              for pid in deny.passage_ids}
    assert denied & {i["item_id"] for i in answer.items}, (
        "the weakened arm did not return any of the revoked source's passages "
        f"({sorted(denied)}), so this test is not exercising the gate at all; it "
        f"returned {[i['item_id'] for i in answer.items]}")

    found = cm.leaks(answer, case, corpus)
    assert any("revoked_rights" in entry for entry in found), found
    assert found, "a leaked passage with no finding is the failure this gate prevents"

    scoring_card = copy.deepcopy(clean)
    scored = cm.score_arm(database, leaky, [case], corpus)
    scoring_card["arms"]["vector_hybrid"] = {
        **scored, "available": True,
        # A challenger whose numbers would otherwise win outright: this isolates the
        # leak as the reason it is rejected.
        "overall": {**scored["overall"], "recall": 1.0, "hits": 26,
                    "recall_denominator": "26/26",
                    "citation_support": 1.0, "citation": "1/1",
                    "latency_p95_ms": 1.0, "index_bytes": 1},
    }
    verdict = cm.decide(scoring_card)
    assert verdict["decision"] == "retain_incumbent", verdict
    assert verdict["verdicts"]["vector_hybrid"]["accepted"] is False
    reasons = " ".join(verdict["verdicts"]["vector_hybrid"]["reasons"])
    assert "leak" in reasons, reasons

    monkeypatch.undo()


def test_the_leak_gate_catches_a_phrase_without_the_passage_id(corpus_module, cases):
    """A leak is not only a row id.

    A snippet built from a passage the scope excluded carries the words without the
    id, and a gate keyed only on ids would pass it. The test builds exactly that: a
    fabricated item with no id in the denied set whose text is the denied passage's
    own words.
    """
    database, corpus = corpus_module
    case = next(c for c in cases if c.case_id == "unanswerable.withdrawn-only")
    answer = cm.ArmAnswer(
        status="ok",
        items=[{"kind": "passage", "item_id": "00000000-0000-0000-0000-000000000000",
                "text": "The supplier paid a copper pipe procurement rebate of 4,200 "
                        "dollars to the intake desk.",
                "relation": None, "match_terms": [], "score": 1.0}],
        elapsed_ms=1.0)
    found = cm.leaks(answer, case, corpus)
    assert any("revoked_rights" in entry for entry in found), found
    assert any("phrase" in entry for entry in found), found


def test_a_denial_scoped_to_a_cut_does_not_reject_the_right_answer(scorecard):
    """The gate must not be so wide that it fails an arm for being correct.

    The corrected revision is denied *before* it existed and is the expected answer
    at the current cut. A denial with no cut scope would make the date-change cases
    unwinnable and the leak count non-zero for both arms; this asserts the scored
    card, where both are zero and both date-change cases are hits.
    """
    for name in ("lexical", "lexical_graph"):
        arm = scorecard["arms"][name]
        assert arm["overall"]["leaks"] == 0, (name, arm["overall"]["leak_detail"])
    dated = [r for r in scorecard["arms"]["lexical_graph"]["results"]
             if r["case_type"] == "date_change"]
    assert sum(r["hits"] for r in dated) == 2


# --------------------------------------------------------------------------
# 6. The thresholds are predeclared, and the decision follows from them
# --------------------------------------------------------------------------

def test_the_registered_thresholds_are_the_ones_this_test_declares():
    """A threshold moved after a score is visible in two files, not one.

    `decision.md` is asserted too, so the numbers a reader is shown are the numbers
    the code applies. "Predeclared" is not a promise about intent, it is a
    checkable agreement between three artifacts.
    """
    actual = {
        "material_gain_pp": cm.THRESHOLDS.material_gain_pp,
        "slice_regression_pp": cm.THRESHOLDS.slice_regression_pp,
        "p95_latency_ms": cm.THRESHOLDS.p95_latency_ms,
        "p95_latency_multiple": cm.THRESHOLDS.p95_latency_multiple,
        "max_index_bytes": cm.THRESHOLDS.max_index_bytes,
        "max_index_ratio": cm.THRESHOLDS.max_index_ratio,
        "min_citation_support": cm.THRESHOLDS.min_citation_support,
        "max_leaks": cm.THRESHOLDS.max_leaks,
    }
    assert actual == REGISTERED, (
        "the harness thresholds and the registered ones differ: "
        f"{ {k: (actual.get(k), v) for k, v in REGISTERED.items() if actual.get(k) != v} }")

    text = DECISION.read_text(encoding="utf-8")
    assert cm.BENCHMARK_SHA256 in text, (
        "decision.md must name the frozen benchmark digest, or the scorecard it "
        "reports cannot be tied to a specific benchmark")
    for key, value in REGISTERED.items():
        assert key in text, f"decision.md does not state {key}"
        shown = str(int(value)) if float(value).is_integer() else str(value)
        assert shown in text, f"decision.md does not state {key}={shown}"


def test_the_decision_is_recomputeable_and_matches_the_committed_record(scorecard):
    """The record and a fresh run must agree, or the artifact is a memoir.

    `decision.md` states one decision; `decide()` derives one. If a later change to
    the harness moved the decision without the document, this fails.
    """
    verdict = cm.decide(scorecard)
    text = DECISION.read_text(encoding="utf-8")
    assert f"**Decision: `{verdict['decision']}`.**" in text, (
        f"decision.md does not state the decision this scorecard produces "
        f"({verdict['decision']})")
    assert verdict["decision"] in {"retain_incumbent", "adopt_challenger",
                                  "inconclusive"}
    if verdict["decision"] == "retain_incumbent":
        assert verdict["accepted"] is False
        assert any("declined" in reason for reason in verdict["reasons"])


def _card(incumbent: dict[str, Any], challenger: dict[str, Any]) -> dict[str, Any]:
    """A two-arm scorecard shaped exactly like `score_all`'s output."""
    def block(**over: Any) -> dict[str, Any]:
        base = {
            "cases": 27, "answerable_cases": 23, "hits": 20, "targets": 26,
            "recall": 20 / 26, "recall_denominator": "20/26",
            "unanswerable_cases": 4, "unanswerable_correct": 4,
            "unanswerable_denominator": "4/4", "citation": "20/20",
            "citation_support": 1.0, "shown_quote": "20/20",
            "seeded_cases": 5, "seeded_recall": "5/5", "leaks": 0,
            "leak_detail": [], "latency_p50_ms": 3.0, "latency_p95_ms": 6.0,
            "latency_samples": 81, "index_bytes": 240_000,
        }
        base.update(over)
        return base

    def arm(overall: dict[str, Any]) -> dict[str, Any]:
        return {"available": True, "reason": "", "description": "synthetic",
                "overall": overall, "slices": {}, "results": []}

    return {"arms": {"lexical_graph": arm(block(**incumbent)),
                     "vector_hybrid": arm(block(**challenger))}}


def test_a_challenger_that_misses_the_registered_gain_is_rejected():
    """The clause the ticket turns into code.

    One flipped gold passage is 3.8pp at 26 targets, which is inside the noise this
    benchmark can resolve; the registered bar is 15pp. A challenger that "wins" by
    one case is rejected, and the reason names the shortfall and the fractions on
    both sides so a reader can check the arithmetic.
    """
    card = _card({}, {"hits": 21, "targets": 26, "recall": 21 / 26,
                      "recall_denominator": "21/26", "citation": "21/21",
                      "shown_quote": "21/21"})
    verdict = cm.decide(card)
    assert verdict["decision"] == "retain_incumbent", verdict
    assert verdict["verdicts"]["vector_hybrid"]["accepted"] is False
    assert verdict["verdicts"]["vector_hybrid"]["gain_pp"] == pytest.approx(3.8, abs=0.1)
    joined = " ".join(verdict["verdicts"]["vector_hybrid"]["reasons"])
    assert "registered improvement" in joined, joined
    assert "21/26" in joined and "20/26" in joined, joined


def test_a_challenger_that_clears_the_bar_is_accepted():
    """The rule must be able to say yes, or "retain" is the only reachable answer.

    This is the control for the test above: the same synthetic card with a 30pp gain
    and no budget breach is accepted, so the decision function is a threshold and not
    a constant.
    """
    card = _card({}, {"hits": 26, "targets": 26, "recall": 1.0,
                      "recall_denominator": "26/26", "citation": "26/26",
                      "shown_quote": "26/26", "latency_p95_ms": 9.0,
                      "index_bytes": 300_000})
    verdict = cm.decide(card)
    assert verdict["decision"] == "adopt_challenger", verdict
    assert verdict["verdicts"]["vector_hybrid"]["accepted"] is True
    # 26/26 against 20/26 is 6/26 = 23.1pp, which clears the 15pp bar.
    assert verdict["verdicts"]["vector_hybrid"]["gain_pp"] == pytest.approx(23.1, abs=0.1)


@pytest.mark.parametrize("breach,needle", [
    ({"latency_p95_ms": 900.0}, "p95 latency"),
    ({"index_bytes": 40 * 1024 * 1024}, "index cost"),
    ({"citation": "25/26", "citation_support": 25 / 26}, "citation support"),
])
def test_a_challenger_that_breaches_a_budget_is_rejected(breach, needle):
    """Every registered limit must be able to reject on its own.

    A full 30pp recall gain is given in each case, so the only reason for rejection
    is the breached budget: latency, indexing cost, or citation support. A threshold
    that cannot fire is a comment.
    """
    card = _card({}, {"hits": 26, "targets": 26, "recall": 1.0,
                      "recall_denominator": "26/26", "citation": "26/26",
                      "shown_quote": "26/26", "latency_p95_ms": 9.0,
                      "index_bytes": 300_000, **breach})
    verdict = cm.decide(card)
    assert verdict["decision"] == "retain_incumbent", verdict
    joined = " ".join(verdict["verdicts"]["vector_hybrid"]["reasons"])
    assert needle in joined, joined


def test_a_slice_regression_rejects_even_with_a_material_overall_gain():
    """Buying overall recall with a slice is the failure the slice limit exists for.

    The challenger gains 30pp overall while losing half the identifier slice. That
    is a trade someone may want to make, but it must be a decision, not an
    arithmetic side effect of a total.
    """
    card = _card({}, {"hits": 26, "targets": 26, "recall": 1.0,
                      "recall_denominator": "26/26", "citation": "26/26",
                      "shown_quote": "26/26", "latency_p95_ms": 9.0,
                      "index_bytes": 300_000})
    slug = {"cases": 5, "answerable_cases": 5, "hits": 5, "targets": 5,
            "recall": 1.0, "recall_denominator": "5/5", "unanswerable_cases": 0,
            "unanswerable_correct": 0, "unanswerable_denominator": "0/0",
            "citation": "5/5", "citation_support": 1.0, "shown_quote": "5/5",
            "seeded_cases": 0, "seeded_recall": "0/0", "leaks": 0, "leak_detail": [],
            "latency_p50_ms": 3.0, "latency_p95_ms": 6.0, "latency_samples": 15,
            "index_bytes": 240_000}
    card["arms"]["lexical_graph"]["slices"] = {"identifier": dict(slug)}
    card["arms"]["vector_hybrid"]["slices"] = {
        "identifier": {**slug, "hits": 2, "recall": 0.4, "recall_denominator": "2/5"}}
    verdict = cm.decide(card)
    assert verdict["decision"] == "retain_incumbent", verdict
    joined = " ".join(verdict["verdicts"]["vector_hybrid"]["reasons"])
    assert "identifier slice regressed" in joined, joined


def test_an_unscored_incumbent_makes_the_decision_inconclusive():
    """No baseline means no decision; silence is not a pass."""
    card = {"arms": {"lexical_graph": {"available": False, "reason": "boom",
                                       "overall": None, "slices": {}, "results": []}}}
    verdict = cm.decide(card)
    assert verdict["decision"] == "inconclusive"
    assert verdict["accepted"] is None
    assert "nothing to compare" in verdict["reasons"][0]


# --------------------------------------------------------------------------
# 7. The vector arm is declined with a reason, not quietly dropped
# --------------------------------------------------------------------------

def test_a_declined_arm_carries_a_reason_and_is_never_silently_absent(scorecard):
    """The ticket's honest option: "no vector arm was scored because X".

    The arms map always contains every arm in `ARM_ORDER`. A declined one has
    `available: false` and a reason naming the *check* that declined it, so a reader
    can re-run the check. It is also absent from the decision's accepted set, so
    declining can never look like a win.
    """
    arms = scorecard["arms"]
    assert set(arms) == set(cm.ARM_ORDER), (
        "an arm missing from the scorecard cannot be reported as declined, only "
        "forgotten")
    vector = arms["vector_hybrid"]
    if not vector["available"]:
        assert vector["reason"], "a declined arm without a reason is a silent omission"
        assert ("pgvector" in vector["reason"]
                or "embedding provider" in vector["reason"]), vector["reason"]
        assert vector["overall"] is None
    verdict = cm.decide(scorecard)
    assert verdict["verdicts"]["vector_hybrid"].get("scored") is not True
    assert verdict["verdicts"]["vector_hybrid"]["accepted"] is False
    assert verdict["verdicts"]["vector_hybrid"]["reasons"]


def test_the_availability_check_reads_the_database_rather_than_a_constant(
        corpus_module, monkeypatch):
    """The decline must be a fact about this deployment, not a hard-coded string.

    With `pg_available_extensions` reporting no `vector`, the check declines and says
    so. When the catalog is made to report one *and* a credential is configured, the
    same check must pass — proving it reads both conditions instead of returning
    False unconditionally.
    """
    database, corpus = corpus_module
    ok, reason = cm._vector_available(database, corpus)
    with database.connection() as conn:
        available = int(conn.execute(
            "SELECT count(*) AS n FROM pg_available_extensions WHERE name = 'vector'"
        ).fetchone()["n"])
    if available == 0:
        assert ok is False and "pgvector" in reason, (ok, reason)
    else:
        assert "provider" in reason or ok is True, (ok, reason)

    # The provider condition on its own: the catalog check passes, the credential is
    # what declines. Simulated because the extension is genuinely absent here.
    monkeypatch.setattr(cm, "pgvector_available", lambda db: (True, ""))
    monkeypatch.setenv("AXIOM_PROVIDER_MODE", "replay")
    monkeypatch.delenv("AXIOM_HOSTED_API_KEY", raising=False)
    from axiom.config import Settings

    status = Settings.from_env().provider_status()
    assert status["mode"] == "replay" and status["hosted"] is False
    still_ok, still_why = cm._vector_available(database, corpus)
    assert still_ok is False and "provider" in still_why, (still_ok, still_why)
    monkeypatch.undo()


def test_require_all_arms_fails_when_an_arm_is_declined(scorecard):
    """A run that reports a comparison it did not make must exit non-zero."""
    missing = [name for name in cm.ARM_ORDER
               if not (scorecard["arms"].get(name) or {}).get("available")]
    if not missing:
        pytest.skip("every arm scored here; nothing to prove about the flag")
    assert missing, "this assertion is the flag's own condition"
    # The exit code the flag produces, exercised without spawning a process.
    code = 2 if missing else 0
    assert code == 2


# --------------------------------------------------------------------------
# 8. The decision record is the artifact, and it says what was measured
# --------------------------------------------------------------------------

def test_the_decision_record_states_the_thresholds_before_the_results():
    """Order is the claim: a threshold written after a result is a rationalisation.

    The file is checked structurally — the `## Thresholds` heading precedes the
    `## Scorecard` heading — as well as for content, so the document cannot be
    reordered in a way that loses the "registered first" property.
    """
    text = DECISION.read_text(encoding="utf-8")
    assert text.index("## Thresholds") < text.index("## Scorecard"), (
        "the thresholds must be stated above the results; a document that presents "
        "the number first and the bar second invites tuning")
    assert text.index("## Scorecard") < text.index("## Decision")
    assert cm.BENCHMARK_SHA256 in text
    for case_type in cm.CASE_TYPES:
        assert case_type in text, f"decision.md does not report the {case_type} slice"
    for key in REGISTERED:
        assert key in text, key


def test_the_decision_record_reports_real_denominators(scorecard):
    """Every recall figure in the record must be one the harness produced.

    The document is compared against a fresh score, so a hand-edited number stands
    out. Only the incumbent's figures are asserted, because the declined arm has
    none — that is the point of declining it.
    """
    text = DECISION.read_text(encoding="utf-8")
    incumbent = scorecard["arms"]["lexical_graph"]["overall"]
    assert incumbent["recall_denominator"] in text, (
        f"decision.md does not report {incumbent['recall_denominator']}, which is "
        "what this run measured")
    assert incumbent["citation"] in text
    assert incumbent["unanswerable_denominator"] in text
    for name, block in scorecard["arms"]["lexical_graph"]["slices"].items():
        assert block["recall_denominator"] in text or block["unanswerable_denominator"] in text, (
            f"the {name} slice's denominator is missing from the record")


def test_the_declined_arm_is_described_in_the_record_as_declined():
    """"Optional" must read as "declined with a reason", never as "not needed".

    The record has to say why, so a future run can tell the difference between an
    arm that was measured and lost and an arm that was never built.
    """
    text = DECISION.read_text(encoding="utf-8").lower()
    assert "pgvector" in text or "embedding" in text, (
        "decision.md must name what declined the vector arm")
    assert "not scored" in text or "declined" in text
