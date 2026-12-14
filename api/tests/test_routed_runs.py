"""W2a: a routed board freezes and replays like a serial one.

The checks come from the handbook's freeze exchange, not from the code:
the replay must dispatch on the engine the run names (D-01); the verified digest
must cover the routed ledgers, the eligibility decision and the diagnostics
(D-08); the contract and case set are facts about the saved board and the server
resolves them rather than trusting a caller; and the policy a run was fingerprinted
under must still be the one in force where the row is written (D-09).

The pinned runner is replaced by a recording stand-in: these tests are about what
the API asks the runner and what it does with the answer. The runner's own
arithmetic is covered by the web unit tests and `infra/replay/replay.test.mjs`.
"""

from __future__ import annotations

import copy
from pathlib import Path

import pytest

from axiom import replay, store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn


def card(node_id: str, family: str, x: float = 0, **data) -> dict:
    return {
        "id": node_id,
        "type": "card",
        "position": {"x": x, "y": 0},
        "data": {"family": family, "title": node_id, **data},
    }


def wire(edge_id: str, source: str, target: str, handle: str = "volume_out") -> dict:
    return {
        "id": edge_id,
        "source": source,
        "target": target,
        "sourceHandle": handle,
        "targetHandle": "volume_in",
        "relation": "flows_to",
    }


def routed_graph(**split) -> dict:
    """Demand, intake, a split, two arms and an outcome: the hand fixture."""
    return {
        "schema_version": 2,
        "nodes": [
            card(
                "demand",
                "demand",
                0,
                requestedUnits=10,
                cohort="  paid invoices  ",
                buyerMaxDays=3,
                unitOfWork="invoice",
            ),
            card("intake", "process", 100, activeSeconds=60, resourceId="clerk"),
            card(
                "split",
                "decision",
                200,
                attribute="receipt_match",
                standardWhen="verified",
                missing="hold",
                holdGate="authorized_release",
                holdPlacement="before_exception",
                standardCases=split.get("standardCases", 8),
                exceptionCases=split.get("exceptionCases", 2),
                baselineSeconds=180,
            ),
            card("standard", "process", 300, activeSeconds=60, resourceId="reviewer"),
            card("exception", "process", 400, activeSeconds=360, resourceId="reviewer"),
            card("clerk", "constraint", 500, resourceId="clerk", availableSeconds=1200),
            card("reviewer", "constraint", 600, resourceId="reviewer", availableSeconds=1140),
            card("score", "economics", 700, currency="CAD", fixedWeeklyCents=0),
        ],
        "edges": [
            wire("e1", "demand", "intake"),
            wire("e2", "intake", "split"),
            wire("e3", "split", "standard", "standard_out"),
            wire("e4", "split", "exception", "exception_out"),
            wire("e5", "standard", "score"),
            wire("e6", "exception", "score"),
            {"id": "r1", "source": "clerk", "target": "intake", "sourceHandle": "resource_out", "targetHandle": "resource_in", "relation": "uses_resource"},
            {"id": "r2", "source": "reviewer", "target": "standard", "sourceHandle": "resource_out", "targetHandle": "resource_in", "relation": "uses_resource"},
            {"id": "r3", "source": "reviewer", "target": "exception", "sourceHandle": "resource_out", "targetHandle": "resource_in", "relation": "uses_resource"},
        ],
    }


def serial_graph() -> dict:
    return {
        "schema_version": 1,
        "nodes": [
            card("demand", "demand", 0, requestedUnits=10, cohort="paid invoices", buyerMaxDays=3, unitOfWork="invoice"),
            card("score", "economics", 100, currency="CAD", fixedWeeklyCents=0),
        ],
        "edges": [],
    }


def make_db(tmp_path: Path, *, candidate: dict | None = None, baseline: dict | None = None):
    database = Database(tmp_path / "routed.db")
    database.initialize()
    created = store.create_blueprint(
        database,
        title="Routed freeze",
        mode="business",
        graph=GraphIn.model_validate(baseline or serial_graph()),
    )
    blueprint_id = created["blueprint"]["id"]
    baseline_id = created["branch_id"]
    child = store.fork_branch(database, baseline_id, child_id="br_child", name="Split", base_rev=0)
    store.save_branch(
        database, child["id"], 0, GraphIn.model_validate(candidate or routed_graph())
    )
    return database, blueprint_id, baseline_id, child["id"]


def routed_output(**changes) -> dict:
    """What the routed evaluator reports for the hand fixture, trimmed to what matters."""
    output = {
        "engine_version": "routed-week/1",
        "comparable": True,
        "reasons": [],
        "verdict": "right",
        "verdict_reason": "ahead at 0-3 exceptions",
        "rows": [{"label": "Released cases", "left": "6", "right": "10", "delta": "+4"}],
        "currency": "CAD",
        "requested_units": 10,
        "ledgers": {
            "old_route": {"completed": 6, "held": 0, "deferred": 4},
            "baseline": None,
            "candidate": {"ledger": {"arrived": 10, "completed": 10, "held": 0, "deferred": 0}},
        },
        "eligibility": {
            "comparable": True,
            "reasons": [],
            "baseline_kind": "serial",
            "candidate_kind": "routed",
        },
        "diagnostics": {"baseline": [], "candidate": []},
        "comparison": {"pool": "reviewer", "basis": "minutes_at_same_completions"},
        "baseline": {"name": "Baseline", "rev": 0},
        "candidate": {"name": "Split", "rev": 1},
    }
    output.update(changes)
    return output


def freeze_arguments(baseline_id: str, child_id: str, **overrides) -> dict:
    arguments = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=1,
        metric="throughput",
        engine_version="routed-week/1",
        output=routed_output(),
        evidence_manifest=[],
    )
    arguments.update(overrides)
    return arguments


class Runner:
    """A recording stand-in for the pinned runner."""

    def __init__(self, answer: dict):
        self.answer = answer
        self.calls: list[dict] = []

    def __call__(self, **kwargs):
        self.calls.append(kwargs)
        return dict(self.answer)


@pytest.fixture
def runner(monkeypatch):
    stand_in = Runner(routed_output())
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", stand_in)
    return stand_in


# --- version dispatch ------------------------------------------------------------


def test_a_routed_run_is_replayed_by_the_routed_engine_and_can_be_verified(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database, blueprint_id, **freeze_arguments(baseline_id, child_id),
        legacy_unchecked=True,
    )
    assert runner.calls[0]["engine_version"] == "routed-week/1"
    assert run["engine_version"] == "routed-week/1"
    assert run["verification_status"] == "verified"
    assert run["verification"]["output_digest"] == run["verification"]["replay_digest"]
    assert run["verification"]["engine_version"] == "routed-week/1"


def test_the_supported_engines_are_both_replayable():
    assert replay.SUPPORTED_ENGINES == {
        "serial-week/1": True, "routed-week/1": True, "routed-week/2": True, "routed-week/3": True,
    }


def test_a_serial_run_still_asks_the_runner_for_the_serial_engine(tmp_path, monkeypatch):
    database, blueprint_id, baseline_id, _ = make_db(tmp_path, candidate=serial_graph())
    serial = {
        "comparable": True,
        "reasons": [],
        "verdict": "tie",
        "verdict_reason": "same",
        "rows": [],
        "currency": "CAD",
        "requested_units": 10,
    }
    seen: list[str] = []

    def answer(**kwargs):
        seen.append(kwargs["engine_version"])
        return dict(serial)

    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", answer)
    run = store.create_decision_run(
        database,
        blueprint_id,
        **freeze_arguments(
            baseline_id,
            "br_child",
            engine_version="serial-week/1",
            output=serial,
        ),
        legacy_unchecked=True,
    )
    assert seen == ["serial-week/1"]
    assert run["verification_status"] == "verified"


def test_a_stored_routed_run_is_rechecked_by_the_routed_engine(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database, blueprint_id, **freeze_arguments(baseline_id, child_id),
        legacy_unchecked=True,
    )
    runner.answer = routed_output(
        ledgers={**routed_output()["ledgers"], "old_route": {"completed": 7}}
    )
    rechecked = store.replay_decision_run(database, run["id"])
    assert runner.calls[-1]["engine_version"] == "routed-week/1"
    assert rechecked["verification_status"] == "mismatch"
    assert rechecked["output"] == run["output"]


@pytest.mark.parametrize(
    "engine, candidate, baseline",
    [
        ("routed-week/1", serial_graph(), None),
        ("serial-week/1", routed_graph(), None),
        ("serial-week/1", serial_graph(), routed_graph()),
    ],
)
def test_an_engine_that_does_not_fit_the_boards_is_refused_by_name(
    tmp_path, runner, engine, candidate, baseline
):
    database, blueprint_id, baseline_id, child_id = make_db(
        tmp_path, candidate=candidate, baseline=baseline
    )
    arguments = freeze_arguments(baseline_id, child_id, engine_version=engine)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    assert (error.value.status, error.value.code) == (422, "engine_board_mismatch")
    assert error.value.details["field"] == "engine_version"
    assert runner.calls == []
    assert store.list_decision_runs(database, blueprint_id)["items"] == []
    arguments.pop("output")
    with pytest.raises(ApiProblem) as previewed:
        store.preview_decision_run(database, blueprint_id, **arguments)
    assert previewed.value.code == "engine_board_mismatch"


def test_the_mismatch_message_names_the_real_cause_for_each_board_shape(tmp_path, runner):
    """R1-15: when only the BASELINE has a split, routed-week/1 is not the remedy (it
    needs the split on the candidate), so the message must not advise it."""
    cases = {
        # candidate has a split under the serial engine: freeze it routed
        "candidate": (routed_graph(), None, ["routed-week/1"], ["baseline"]),
        # only the baseline has a split: name that, never advise the routed engine
        "baseline": (serial_graph(), routed_graph(), ["baseline has a split", "split on the candidate"],
                     ["Freeze it under"]),
    }
    for label, (candidate, baseline, expected, forbidden) in cases.items():
        sub = tmp_path / label
        sub.mkdir()
        database, blueprint_id, baseline_id, child_id = make_db(
            sub, candidate=candidate, baseline=baseline
        )
        with pytest.raises(ApiProblem) as error:
            store.create_decision_run(
                database,
                blueprint_id,
                **freeze_arguments(baseline_id, child_id, engine_version="serial-week/1"),
                legacy_unchecked=True,
            )
        assert error.value.code == "engine_board_mismatch"
        for text in expected:
            assert text in error.value.message, (label, error.value.message)
        for text in forbidden:
            assert text not in error.value.message, (label, error.value.message)


# --- the digest covers the routed evidence ---------------------------------------


@pytest.mark.parametrize(
    "key, change",
    [
        ("ledgers", {"candidate": {"ledger": {"arrived": 10, "completed": 9, "held": 1, "deferred": 0}}}),
        ("eligibility", {"comparable": False, "reasons": ["The currencies differ."]}),
        ("diagnostics", {"baseline": [], "candidate": [{"severity": "note", "code": "rate_missing"}]}),
        ("comparison", {"pool": "clerk", "basis": "throughput"}),
    ],
)
def test_changing_routed_evidence_changes_the_semantic_digest(key, change):
    base = routed_output()
    changed = {**base, key: change if key != "ledgers" else {**base["ledgers"], **change}}
    before = replay.digest(replay.semantic_output(base, "routed-week/1"))
    after = replay.digest(replay.semantic_output(changed, "routed-week/1"))
    assert before != after


def test_a_changed_ledger_cannot_be_verified(tmp_path, runner):
    """The run claims a different ledger than the runner computed: a mismatch."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    claimed = routed_output()
    claimed["ledgers"] = copy.deepcopy(claimed["ledgers"])
    claimed["ledgers"]["candidate"]["ledger"]["completed"] = 11
    run = store.create_decision_run(
        database, blueprint_id, **freeze_arguments(baseline_id, child_id, output=claimed),
        legacy_unchecked=True,
    )
    assert run["verification_status"] == "mismatch"


def test_the_serial_digest_is_unchanged_by_the_routed_keys():
    serial = {
        "comparable": True,
        "reasons": [],
        "verdict": "tie",
        "verdict_reason": "same",
        "rows": [],
        "currency": "CAD",
        "requested_units": 6,
    }
    assert replay.semantic_output(serial) == serial
    with_extras = {**serial, "ledgers": {"x": 1}, "eligibility": {"y": 2}}
    assert replay.semantic_output(with_extras) == serial
    assert set(replay.semantic_output(routed_output(), "routed-week/1")) >= {
        "ledgers",
        "eligibility",
        "diagnostics",
    }


# --- the server resolves the contract and the case set ----------------------------


def test_the_server_fills_in_the_contract_and_case_set_from_the_saved_board(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database, blueprint_id, **freeze_arguments(baseline_id, child_id),
        legacy_unchecked=True,
    )
    assert run["contract"] == {
        "metric": "throughput",
        "currency": "CAD",
        "perspective": "shop",
        "buyer_max_days": 3,
        "cohort": "paid invoices",
        "unit_of_work": "invoice",
        "period": None,
        "quality_floor": None,
        "requested_units": 10,
    }
    # A routed case set is the class counts: standard, exception, missing.
    assert run["case_set"] == [8, 2, 0]
    assert run["verification"]["contract_resolution"] == "server"


def test_a_contract_that_disagrees_with_the_board_is_refused(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            **freeze_arguments(
                baseline_id,
                child_id,
                contract={"requested_units": 999, "owner": "AP lead"},
            ),
            legacy_unchecked=True,
        )
    assert (error.value.status, error.value.code) == (422, "contract_mismatch")
    assert error.value.details["field"] == "contract.requested_units"
    assert error.value.details["resolved"] == 10
    assert store.list_decision_runs(database, blueprint_id)["items"] == []


def test_a_case_set_that_disagrees_with_the_board_is_refused(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            **freeze_arguments(baseline_id, child_id, case_set=[10]),
            legacy_unchecked=True,
        )
    assert (error.value.status, error.value.code) == (422, "case_set_mismatch")
    assert error.value.details["resolved"] == [8, 2, 0]


def test_caller_notes_survive_and_server_terms_win_the_merge(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database,
        blueprint_id,
        **freeze_arguments(
            baseline_id,
            child_id,
            contract={"owner": "AP lead", "comparable": True, "reasons": [], "metric": "throughput"},
            case_set=[8, 2, 0],
        ),
        legacy_unchecked=True,
    )
    assert run["contract"]["owner"] == "AP lead"
    assert run["contract"]["requested_units"] == 10
    assert run["case_set"] == [8, 2, 0]


def test_the_preview_returns_the_terms_it_resolved_and_the_freeze_matches_it(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    arguments = freeze_arguments(baseline_id, child_id)
    output = arguments.pop("output")
    preview = store.preview_decision_run(database, blueprint_id, **arguments)
    assert preview["case_set"] == [8, 2, 0]
    assert preview["contract"]["currency"] == "CAD"
    assert preview["contract_resolution"] == "server"
    run = store.create_decision_run(
        database,
        blueprint_id,
        **arguments,
        output=output,
        expected_input_fingerprint=preview["input_fingerprint"],
    )
    assert run["input_fingerprint"] == preview["input_fingerprint"]


def test_a_retry_that_leaves_the_resolved_terms_out_returns_the_recorded_run(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    first = store.create_decision_run(
        database,
        blueprint_id,
        **freeze_arguments(baseline_id, child_id, request_key="routed-retry-1"),
        legacy_unchecked=True,
    )
    again = store.create_decision_run(
        database,
        blueprint_id,
        **freeze_arguments(baseline_id, child_id, request_key="routed-retry-1"),
        legacy_unchecked=True,
    )
    assert again["id"] == first["id"]
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            **freeze_arguments(
                baseline_id, child_id, request_key="routed-retry-1", case_set=[7, 3, 0]
            ),
            legacy_unchecked=True,
        )
    assert error.value.code == "idempotency_conflict"


def test_a_board_that_states_no_volume_keeps_what_the_caller_sent(tmp_path, monkeypatch):
    database = Database(tmp_path / "plain.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="Plain", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    child = store.fork_branch(
        database, created["branch_id"], child_id="br_c", name="Fork", base_rev=0
    )
    monkeypatch.setattr(replay, "available", lambda: False)
    run = store.create_decision_run(
        database,
        created["blueprint"]["id"],
        baseline_branch_id=created["branch_id"],
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={},
        contract={"requested_units": 6},
        case_set=[6],
        legacy_unchecked=True,
    )
    assert run["contract"] == {"requested_units": 6}
    assert run["case_set"] == [6]
    assert run["verification"]["contract_resolution"] == "caller_supplied"


# --- policy identity at commit ----------------------------------------------------


def test_a_preview_under_another_policy_is_refused_before_anything_runs(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            **freeze_arguments(baseline_id, child_id),
            expected_policy_version="axiom-run-policy/2",
            legacy_unchecked=True,
        )
    assert (error.value.status, error.value.code) == (409, "policy_mismatch")
    assert error.value.details["expected"] == "axiom-run-policy/2"
    assert error.value.details["current"] == store.POLICY_VERSION
    assert runner.calls == []
    assert store.list_decision_runs(database, blueprint_id)["items"] == []


def test_the_current_policy_is_accepted(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database,
        blueprint_id,
        **freeze_arguments(baseline_id, child_id),
        expected_policy_version=store.POLICY_VERSION,
        legacy_unchecked=True,
    )
    assert run["policy_version"] == store.POLICY_VERSION


def test_a_policy_that_changes_while_the_run_is_verified_is_not_committed(tmp_path, monkeypatch):
    """The fingerprint was computed under one policy; the row must not carry another."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    monkeypatch.setattr(replay, "available", lambda: True)

    def verify_while_policy_moves(**kwargs):
        monkeypatch.setattr(store, "POLICY_VERSION", "axiom-run-policy/9")
        return "verified", {"status": "verified"}

    monkeypatch.setattr(replay, "verify", verify_while_policy_moves)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database, blueprint_id, **freeze_arguments(baseline_id, child_id),
            legacy_unchecked=True,
        )
    assert (error.value.status, error.value.code) == (409, "policy_mismatch")
    assert error.value.details["started_under"]["policy_version"] == "axiom-run-policy/4"
    assert error.value.details["current"]["policy_version"] == "axiom-run-policy/9"
    assert store.list_decision_runs(database, blueprint_id)["items"] == []


def test_a_run_recorded_under_the_earlier_policy_can_still_be_rederived(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    arguments = freeze_arguments(baseline_id, child_id)
    run = store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    with database.connection() as connection:
        row = connection.execute(
            "SELECT * FROM decision_runs WHERE id=?", (run["id"],)
        ).fetchone()
    # The /2 algorithm keeps recorded node order; the same snapshots still derive a digest.
    older = store._run_fingerprint(
        row["engine_version"],
        row["baseline_branch_id"],
        row["baseline_snapshot_json"],
        row["candidate_branch_id"],
        row["candidate_snapshot_json"],
        metric=row["metric"],
        contract=store._json_or_none(row["contract_json"]),
        evidence_manifest=None,
        case_set=store._json_or_none(row["case_set_json"]),
        policy="axiom-run-policy/2",
    )
    assert len(older) == 64
    assert store.recompute_run_fingerprint(row) == run["input_fingerprint"]


# --- the HTTP surface ---------------------------------------------------------------


def test_the_routes_report_the_documented_codes(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "HTTP", "mode": "business", "graph": serial_graph()},
    ).json()
    blueprint_id, baseline_id = created["blueprint"]["id"], created["branch_id"]
    assert (
        client.post(
            f"/api/branches/{baseline_id}/fork",
            json={"child_id": "br_child", "name": "Split", "base_rev": 0},
        ).status_code
        == 201
    )
    saved = client.put(
        "/api/branches/br_child", json={"base_rev": 0, "graph": routed_graph()}
    )
    assert saved.status_code in (200, 201), saved.text
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: routed_output())
    body = {
        "baseline_branch_id": baseline_id,
        "baseline_rev": 0,
        "candidate_branch_id": "br_child",
        "candidate_rev": 1,
        "metric": "throughput",
        "engine_version": "routed-week/1",
        "output": routed_output(),
        "evidence_manifest": [],
        "legacy_unchecked": True,
    }
    url = f"/api/blueprints/{blueprint_id}/decision-runs"

    stale = client.post(url, json={**body, "expected_policy_version": "axiom-run-policy/2"})
    assert (stale.status_code, stale.json()["code"]) == (409, "policy_mismatch")

    contract = client.post(url, json={**body, "contract": {"currency": "USD"}})
    assert (contract.status_code, contract.json()["code"]) == (422, "contract_mismatch")
    assert contract.json()["details"]["field"] == "contract.currency"

    cases = client.post(url, json={**body, "case_set": [10]})
    assert (cases.status_code, cases.json()["code"]) == (422, "case_set_mismatch")

    ok = client.post(url, json={**body, "expected_policy_version": store.POLICY_VERSION})
    assert ok.status_code == 201, ok.text
    assert ok.json()["verification_status"] == "verified"
    assert ok.json()["case_set"] == [8, 2, 0]


# --- R1-2: an out-of-range step is a recorded, verifiable result, never a 503 --------


def test_an_out_of_range_step_freezes_as_an_undetermined_run_that_verifies(tmp_path):
    """`graph.py` accepts up to 10^9 active seconds, `routed.mjs` runs up to 86 400 per
    step. The REAL runner must answer with a named undetermined output (exit 0), so the
    freeze is verified (201) instead of a crash the API would call a retryable 503."""
    if not replay.available():
        pytest.skip("the replay bundle is not built (npm run build:replay in web/)")
    graph = routed_graph()
    for node in graph["nodes"]:
        if node["id"] == "exception":
            node["data"]["activeSeconds"] = 1_000_000
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path, candidate=graph)
    preview = store.preview_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=1,
        metric="throughput",
        engine_version="routed-week/1",
        evidence_manifest=[],
    )
    import json

    replayed = replay.evaluate(
        baseline_graph=json.dumps(preview["baseline"]["graph"]),
        candidate_graph=json.dumps(preview["candidate"]["graph"]),
        baseline_name="Baseline",
        candidate_name="Split",
        engine_version="routed-week/1",
    )
    assert replayed["verdict"] == "undetermined"
    assert "86400" in " ".join(replayed["reasons"])
    run = store.create_decision_run(
        database,
        blueprint_id,
        **freeze_arguments(
            baseline_id,
            child_id,
            output={
                **replayed,
                "baseline": {"name": "Baseline", "rev": 0},
                "candidate": {"name": "Split", "rev": 1},
            },
        ),
        expected_input_fingerprint=preview["input_fingerprint"],
    )
    assert run["verification_status"] == "verified"
    assert run["output"]["verdict"] == "undetermined"


# --- R6-5: a run frozen under an earlier runner is not a mismatch ----------------


def _frozen_under(database, run_id: str, runner_version: str) -> None:
    """Rewrite the stored evidence as a run frozen under an earlier runner would have it."""
    import json as _json

    with database.write() as connection:
        row = connection.execute(
            "SELECT verification_json FROM decision_runs WHERE id=?", (run_id,)
        ).fetchone()
        evidence = _json.loads(row["verification_json"])
        evidence["runner"] = runner_version
        connection.execute(
            "UPDATE decision_runs SET verification_json=? WHERE id=?",
            (_json.dumps(evidence), run_id),
        )


def _frozen_routed(tmp_path, runner):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database, blueprint_id, **freeze_arguments(baseline_id, child_id), legacy_unchecked=True
    )
    assert run["verification_status"] == "verified"
    return database, run


def test_a_routed_run_frozen_under_runner_2_is_not_a_mismatch_when_only_later_keys_differ(
    tmp_path, runner
):
    database, run = _frozen_routed(tmp_path, runner)
    _frozen_under(database, run["id"], "axiom-replay/2")
    # What /3 emits now: a different comparison and tie sentence; nothing else moved.
    runner.answer = routed_output(
        comparison={"pool": "reviewer", "basis": "minutes_at_same_completions", "pinned_note": "x"},
        verdict_reason="ahead at 0-3 exceptions, compared on measure A",
    )
    rechecked = store.replay_decision_run(database, run["id"])
    assert rechecked["verification_status"] == "verified"
    assert rechecked["recheck"]["outcome"] == "frozen_under_earlier_runner"
    assert rechecked["recheck"]["recorded_runner"] == "axiom-replay/2"
    assert rechecked["recheck"]["differing_keys"] == ["comparison", "verdict_reason"]
    assert "frozen under an earlier replay runner" in rechecked["recheck"]["reason"]
    # Nothing was written: the verified history is the recorded one.
    with database.connection() as connection:
        stored = connection.execute(
            "SELECT verification_status, verification_json FROM decision_runs WHERE id=?",
            (run["id"],),
        ).fetchone()
    assert stored["verification_status"] == "verified"
    assert '"history"' not in stored["verification_json"]


def test_only_exact_prior_window_digest_is_unsupported(monkeypatch):
    import json

    board = routed_graph()
    board["nodes"][0]["data"].update(promisedDays=5, buyerMaxDays=3)
    old = routed_output()
    current = routed_output(ledgers={**old["ledgers"], "old_route": {"completed": 0}})
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(
        replay, "evaluate", lambda **kw: old if kw.get("archive_window_v5") else current
    )
    kwargs = dict(baseline_graph=json.dumps(serial_graph()), candidate_graph=json.dumps(board),
                  engine_version="routed-week/1")
    with pytest.raises(replay.ReplayUnsupported, match="delivery_window"):
        replay.verify(**kwargs, output=old, recorded_runner="axiom-replay/5")
    for version in (None, "axiom-replay/6", "axiom-replay/7", "axiom-replay/8"):
        assert replay.verify(**kwargs, output=old, recorded_runner=version)[0] == "mismatch"
    tampered = {**old, "verdict_reason": "unrelated change"}
    assert replay.verify(**kwargs, output=tampered, recorded_runner="axiom-replay/5")[0] == "mismatch"
    assert replay.verify(**kwargs, output=current, recorded_runner="axiom-replay/5")[0] == "verified"


def test_corrected_routed_math_is_not_excused_as_a_runner_shape_change(tmp_path, runner):
    """A /4 record is immutable and a changed /5 answer must not pass recheck."""
    assert replay.RUNNER_VERSION == "axiom-replay/8"
    database, run = _frozen_routed(tmp_path, runner)
    _frozen_under(database, run["id"], "axiom-replay/4")
    runner.answer = routed_output(comparison={"pool": "reviewer", "released_minutes": 0.02})
    rechecked = store.replay_decision_run(database, run["id"])
    assert rechecked["verification_status"] == "mismatch"
    assert rechecked["output"] == run["output"]
    assert "recheck" not in rechecked


def test_a_real_difference_is_still_a_mismatch_for_an_older_runner(tmp_path, runner):
    database, run = _frozen_routed(tmp_path, runner)
    _frozen_under(database, run["id"], "axiom-replay/2")
    runner.answer = routed_output(
        comparison={"pool": "reviewer", "pinned_note": "x"},
        ledgers={**routed_output()["ledgers"], "old_route": {"completed": 7}},
    )
    rechecked = store.replay_decision_run(database, run["id"])
    assert rechecked["verification_status"] == "mismatch"
    assert "recheck" not in rechecked


def test_a_difference_in_a_key_no_later_runner_changed_is_a_mismatch_even_under_runner_3(
    tmp_path, runner
):
    database, run = _frozen_routed(tmp_path, runner)
    runner.answer = routed_output(comparison={"pool": "other"})
    rechecked = store.replay_decision_run(database, run["id"])
    # The recorded runner IS the current one, so no key is excused.
    assert rechecked["verification_status"] == "mismatch"


# --- R6-6: a recheck is a compare-and-swap and history keeps run statuses --------


def test_a_recheck_history_entry_stores_the_runs_status_not_the_evidence_label(tmp_path, runner):
    database, run = _frozen_routed(tmp_path, runner)
    runner.answer = routed_output(
        ledgers={**routed_output()["ledgers"], "old_route": {"completed": 7}}
    )
    first = store.replay_decision_run(database, run["id"])
    assert first["verification_status"] == "mismatch"
    runner.answer = routed_output()
    second = store.replay_decision_run(database, run["id"])
    assert second["verification_status"] == "verified"
    history = second["verification"]["history"]
    assert [entry["status"] for entry in history] == ["verified", "mismatch"]
    # The recorded evidence label never leaks into the status field of an entry.
    assert {entry["status"] for entry in history} <= {"verified", "mismatch", "historical_unverified"}


def test_a_lost_race_rebuilds_the_history_once_and_keeps_the_concurrent_entry(
    tmp_path, runner, monkeypatch
):
    database, run = _frozen_routed(tmp_path, runner)
    runner.answer = routed_output(
        ledgers={**routed_output()["ledgers"], "old_route": {"completed": 7}}
    )
    real = store._plan_recheck
    interleaved = {"done": False}

    def racing(row, status, evidence):
        # Between this recheck's read and its write, another recheck lands.
        if not interleaved["done"]:
            interleaved["done"] = True
            runner.answer, mine = routed_output(), runner.answer
            store.replay_decision_run(database, run["id"])
            runner.answer = mine
        return real(row, status, evidence)

    monkeypatch.setattr(store, "_plan_recheck", racing)
    final = store.replay_decision_run(database, run["id"])
    history = final["verification"]["history"]
    # freeze (verified) -> concurrent recheck (verified again) -> this recheck (mismatch):
    # the concurrent entry is in the history, not overwritten.
    assert final["verification_status"] == "mismatch"
    assert [entry["status"] for entry in history] == ["verified", "verified"]


def test_a_second_conflict_is_a_409_and_writes_nothing(tmp_path, runner, monkeypatch):
    database, run = _frozen_routed(tmp_path, runner)
    runner.answer = routed_output(
        ledgers={**routed_output()["ledgers"], "old_route": {"completed": 7}}
    )
    real = store._plan_recheck

    def always_racing(row, status, evidence):
        planned = real(row, status, evidence)
        with database.write() as connection:  # someone else writes after every plan
            connection.execute(
                "UPDATE decision_runs SET verification_json=verification_json || ' ' WHERE id=?",
                (run["id"],),
            )
        return planned

    monkeypatch.setattr(store, "_plan_recheck", always_racing)
    with pytest.raises(ApiProblem) as raised:
        store.replay_decision_run(database, run["id"])
    assert (raised.value.status, raised.value.code) == (409, "recheck_conflict")
    with database.connection() as connection:
        status = connection.execute(
            "SELECT verification_status FROM decision_runs WHERE id=?", (run["id"],)
        ).fetchone()[0]
    assert status == "verified"


def test_history_names_the_runs_status_when_the_stored_evidence_label_was_unavailable(
    tmp_path, runner, monkeypatch
):
    """A run frozen with no runner is `historical_unverified`, and its evidence label is
    `unavailable`. The history entry must carry the first, the vocabulary of the column."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    with monkeypatch.context() as unbuilt:
        unbuilt.setattr(replay, "available", lambda: False)
        run = store.create_decision_run(
            database, blueprint_id, **freeze_arguments(baseline_id, child_id), legacy_unchecked=True
        )
    assert run["verification_status"] == "historical_unverified"
    assert run["verification"]["status"] == "unavailable"
    rechecked = store.replay_decision_run(database, run["id"])
    assert rechecked["verification_status"] == "verified"
    (entry,) = rechecked["verification"]["history"]
    assert entry["status"] == "historical_unverified"
    assert entry["evidence_status"] == "unavailable"
