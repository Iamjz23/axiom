"""W3b / D-73, D-36, D-39: the value ledger, distinct metric IDs, offers and buyer experiments.

The handbook's worked example is the golden case. A synthetic pilot signs for CAD 2,400
(an accepted offer and zero cash). Later 2,400 settles, 300 is refunded and 450 of external
delivery cost is paid: 2,400 - 300 - 450 = 1,650 before owner labour. Valuing 20 delivery hours
at CAD 50 an hour (an assumption of 1,000) gives an economic estimate of 650. Expected values
below are written as literals in minor units (CAD has two decimals), not recomputed by the code
under test.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import engagements, ledger, offers, proof, store
from axiom.config import Settings
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.main import create_app

PREREG = {
    "threshold": "At least 8 percent fewer reopened cases",
    "baseline": "The last four weeks of the current route",
    "comparison_method": "Same cohort, before and after, per week",
    "schedule": "Four weeks from the first release",
    "data_custodian": "Finance operations lead",
    "shifted_burden": "Reviewer minutes per released case",
    "next_review": "2026-12-20",
}


def make_db(tmp_path: Path, name: str = "ledger"):
    database = Database(tmp_path / f"{name}.db")
    database.initialize()
    created = store.create_blueprint(
        database, title=name, mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    blueprint_id = created["blueprint"]["id"]
    child = store.fork_branch(
        database, created["branch_id"], child_id=f"br_{name}", name="Fork", base_rev=0
    )
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=created["branch_id"],
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="weekly_contribution_delta",
        engine_version="serial-week/1",
        output={"verdict": "ready"},
        legacy_unchecked=True,
    )
    return database, blueprint_id, run["id"]


def source(database, blueprint_id, title, text=None) -> str:
    created = store.add_source(
        database, blueprint_id, title=title, text=text or f"{title}: synthetic pilot record."
    )
    return created["id"]


def step(database, blueprint_id, kind, engagement_id=None, **extra) -> dict:
    return engagements.record_artifact(
        database,
        blueprint_id,
        {
            "track": "buyer",
            "kind": kind,
            "scope": "Synthetic pilot for the AP exception queue",
            "evidence_label": "Call notes",
            "engagement_id": engagement_id,
            "synthetic": True,
            **({"occurred_on": "2026-11-02"} if kind in ("invoice", "cash_receipt", "refund") else {}),
            **extra,
        },
    )


def problem(call, *args, **kwargs) -> ApiProblem:
    with pytest.raises(ApiProblem) as error:
        call(*args, **kwargs)
    return error.value


def raw(database, sql, params=()):
    connection = sqlite3.connect(database.path)
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        connection.execute(sql, params)
        connection.commit()
    finally:
        connection.close()


def cost(database, engagement_id, source_id, amount=45000, **extra) -> dict:
    return ledger.record_entry(
        database,
        engagement_id,
        {
            "entry_kind": "external_cost",
            "category": "Contract reviewer, paid invoice",
            "amount_minor": amount,
            "currency": "CAD",
            "evidence_source_id": source_id,
            **extra,
        },
    )


def labor(database, engagement_id, minutes=1200, rate=5000, **extra) -> dict:
    return ledger.record_entry(
        database,
        engagement_id,
        {
            "entry_kind": "imputed_labor",
            "category": "Operator delivery time",
            "labor_minutes": minutes,
            "labor_rate_minor_per_hour": rate,
            "currency": "CAD",
            "assumption_note": "Operator values 20 delivery hours at CAD 50 an hour",
            "paid_costs_include_labor": False,
            **extra,
        },
    )


def pilot(database, blueprint_id, through="refund", trial_id=None, synthetic=True) -> tuple[str, dict]:
    """The worked example's evidence chain, stopping after `through`.

    The worked example is a rehearsal (`synthetic=True`); a test that needs real money passes
    `synthetic=False`, because a rehearsal record is not collected cash.
    """
    ids = {
        name: source(database, blueprint_id, name)
        for name in ("Signed order", "Invoice", "Settlement", "Refund")
    }
    plan = [
        ("customer_problem", {"trial_id": trial_id} if trial_id else {}),
        ("sample_shared", {}),
        ("scoped_offer", {"amount_minor": 240000, "currency": "CAD"}),
        (
            "signed_order",
            {"evidence_source_id": ids["Signed order"], "amount_minor": 240000, "currency": "CAD"},
        ),
        ("invoice", {"evidence_source_id": ids["Invoice"], "amount_minor": 240000, "currency": "CAD"}),
        (
            "cash_receipt",
            {"evidence_source_id": ids["Settlement"], "amount_minor": 240000, "currency": "CAD"},
        ),
        ("refund", {"evidence_source_id": ids["Refund"], "amount_minor": 30000, "currency": "CAD"}),
    ]
    engagement_id = None
    for kind, extra in plan:
        engagement_id = step(
            database, blueprint_id, kind, engagement_id, synthetic=synthetic, **extra
        )["id"]
        if kind == through:
            break
    return engagement_id, ids


def metrics(database, engagement_id) -> dict:
    return ledger.get_ledger(database, engagement_id)["metrics"]


# ------------------------------------------------------------------ golden example
def test_the_worked_example_is_1650_then_650_and_each_stage_reads_what_it_should(tmp_path):
    """Expected: a signed order is 2,400 of accepted offer and 0 cash; after settlement, refund
    and a 450 cost the cash bridge is 1,650 before owner labour; the imputed 1,000 is labelled an
    assumption and the economic estimate after it is 650."""
    database, blueprint_id, _ = make_db(tmp_path)
    ids: dict = {}
    engagement_id, ids = pilot(database, blueprint_id, through="signed_order")
    signed = metrics(database, engagement_id)
    assert signed["accepted_offer"]["amount_minor"] == "240000"
    assert signed["accepted_offer"]["display"] == "CAD 2,400.00"
    assert signed["actual_cash"]["amount_minor"] == "0"
    assert signed["actual_cash"]["status"] == "none_collected"
    assert signed["net_retained_cash"]["amount_minor"] == "0"

    for kind, extra in (
        ("invoice", {"evidence_source_id": ids["Invoice"], "amount_minor": 240000, "currency": "CAD"}),
    ):
        step(database, blueprint_id, kind, engagement_id, **extra)
    invoiced = metrics(database, engagement_id)
    assert invoiced["invoiced_amount"]["amount_minor"] == "240000"
    assert invoiced["actual_cash"]["amount_minor"] == "0", "an invoice is not cash"

    step(
        database, blueprint_id, "cash_receipt", engagement_id,
        evidence_source_id=ids["Settlement"], amount_minor=240000, currency="CAD",
    )
    step(
        database, blueprint_id, "refund", engagement_id,
        evidence_source_id=ids["Refund"], amount_minor=30000, currency="CAD",
    )
    before_cost = metrics(database, engagement_id)
    assert before_cost["net_retained_cash"]["amount_minor"] == "210000"
    assert any("No external delivery cost" in item for item in ledger.get_ledger(database, engagement_id)["warnings"])

    recorded = cost(database, engagement_id, source(database, blueprint_id, "Reviewer invoice"))
    assert recorded["entry"]["amount_minor"] == "45000" and recorded["entry"]["current"] is True
    net = recorded["ledger"]["metrics"]
    assert net["actual_cash"]["amount_minor"] == "240000"
    assert net["refunded_cash"]["amount_minor"] == "30000"
    assert net["external_cost_paid"]["amount_minor"] == "45000"
    assert net["net_retained_cash"]["amount_minor"] == "165000"
    assert net["net_retained_cash"]["display"] == "CAD 1,650.00"
    assert net["net_retained_cash"]["before_owner_labor"] is True
    assert net["economic_estimate_after_labor"]["status"] == "unknown"
    assert net["economic_estimate_after_labor"]["amount_minor"] is None

    after = labor(database, engagement_id)
    assert after["entry"]["amount_minor"] == "100000", "20 hours (1200 minutes) at CAD 50 an hour"
    done = after["ledger"]
    assert done["metrics"]["imputed_labor_value"]["amount_minor"] == "100000"
    assert done["metrics"]["imputed_labor_value"]["basis"] == "assumption"
    assert done["metrics"]["imputed_labor_value"]["status"] == "assumption"
    assert done["metrics"]["economic_estimate_after_labor"]["amount_minor"] == "65000"
    assert done["metrics"]["economic_estimate_after_labor"]["display"] == "CAD 650.00"
    assert done["metrics"]["economic_estimate_after_labor"]["status"] == "depends_on_assumption"
    assert done["metrics"]["net_retained_cash"]["amount_minor"] == "165000", "labour never enters the cash bridge"
    bridge = done["bridge"]
    assert (bridge["collected_minor"], bridge["refunded_minor"], bridge["external_costs_minor"]) == (
        "240000", "30000", "45000",
    )
    assert bridge["net_retained_cash_minor"] == "165000"
    assert bridge["economic_estimate_after_labor_minor"] == "65000"
    assert bridge["labor_is_assumption"] is True and bridge["contract_value_is_cash"] is False
    assert bridge["display"] == (
        "CAD 2,400.00 - CAD 300.00 - CAD 450.00 = CAD 1,650.00 before owner labour"
    )
    assert done["synthetic"] is True and done["label"] == "synthetic"
    # The settlement and the refund are separate lines with their own evidence.
    cash_lines = [line for line in done["lines"] if line["metric_id"] in ("actual_cash", "refunded_cash")]
    assert [line["metric_id"] for line in cash_lines] == ["actual_cash", "refunded_cash"]
    assert all(line["evidence_source_id"] for line in cash_lines)


def test_labour_already_in_paid_costs_is_not_subtracted_twice(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, _ = pilot(database, blueprint_id)
    twice = problem(labor, database, engagement_id, paid_costs_include_labor=True)
    assert (twice.status, twice.code) == (422, "labor_double_count")
    silent = problem(
        ledger.record_entry, database, engagement_id,
        {
            "entry_kind": "imputed_labor", "category": "Operator", "currency": "CAD",
            "labor_minutes": 60, "labor_rate_minor_per_hour": 5000, "assumption_note": "Operator values it",
        },
    )
    assert silent.code == "invalid_ledger_entry"
    labor(database, engagement_id)
    again = problem(labor, database, engagement_id, minutes=60)
    assert (again.status, again.code) == (409, "labor_exists")
    with pytest.raises(sqlite3.IntegrityError):
        raw(
            database,
            """INSERT INTO ledger_entries(id,blueprint_id,engagement_id,entry_kind,category,amount_minor,
                 currency,labor_minutes,labor_rate_minor_per_hour,assumption_note,paid_costs_include_labor)
               VALUES('led_dup',(SELECT blueprint_id FROM commercial_artifacts WHERE id=?),?,
                 'imputed_labor','x','5000','CAD',60,5000,'n',0)""",
            (engagement_id, engagement_id),
        )


# ------------------------------------------------------- derived, not typed
def test_the_ledger_derives_from_linked_evidence_and_accepts_no_typed_total(tmp_path):
    """Expected: every cost cites a source version of this notebook; the labour amount is
    derived; no route takes a total; offers, invoices and measured savings never reach cash."""
    database, blueprint_id, run_id = make_db(tmp_path)
    trial = store.create_trial(
        database, blueprint_id,
        {
            "decision_run_id": run_id, "basis": "synthetic_example", "owner_role": "AP lead",
            "question": "Does earlier receipt matching release more exceptions?",
            "eligible": "Duplicate-flag exceptions", "excluded": "", "sample_rule": "Next eligible cases",
            "prediction": "Clerk time falls", "rival": "Supplier confirmation arrives late",
            "measures": ["released_cases"], "stop_if": "Any unapproved release", **PREREG,
        },
    )
    engagement_id, ids = pilot(database, blueprint_id, trial_id=trial["id"])
    bare = problem(
        ledger.record_entry, database, engagement_id,
        {"entry_kind": "external_cost", "category": "Reviewer", "amount_minor": 45000, "currency": "CAD"},
    )
    assert (bare.status, bare.code) == (422, "evidence_required")
    other_db, other_bp, _ = make_db(tmp_path, "other")
    foreign = source(other_db, other_bp, "Foreign bill")
    wrong = problem(cost, database, engagement_id, foreign)
    assert wrong.code == "invalid_reference"
    typed = problem(labor, database, engagement_id, amount_minor=100000)
    assert typed.code == "amount_derived"
    zero = problem(cost, database, engagement_id, ids["Invoice"], amount=0)
    assert zero.code == "invalid_ledger_entry"

    base = metrics(database, engagement_id)["net_retained_cash"]["amount_minor"]
    assert base == "210000"
    # A measured time saving and a modelled contribution sit beside the ledger and never move it.
    contribution = proof.create_definition(
        database, blueprint_id,
        {
            "definition_key": "contribution", "kind": "contribution", "minor_currency": "CAD",
            "direction": "higher_is_better", "eligible_population": "Released cases",
            "aggregation": "sum", "inclusion": "All", "time_window": "Pilot month",
            "missing_data": "report_unknown",
        },
    )
    handling = proof.create_definition(
        database, blueprint_id,
        {
            "definition_key": "handling", "kind": "handling_time", "unit": "hours",
            "direction": "lower_is_better", "eligible_population": "Released cases",
            "aggregation": "sum", "inclusion": "All", "time_window": "Pilot month",
            "missing_data": "report_unknown",
        },
    )
    export = source(database, blueprint_id, "Handling export")
    for definition_id, quantity in ((contribution["id"], 99999900), (handling["id"], 12)):
        proof.record_measurement(
            database, trial["id"],
            {
                "definition_id": definition_id, "role": "intervention", "period_start": "2026-11-01",
                "period_end": "2026-11-28", "quantity": quantity,
                "attribution_limits": "Single site; no comparator",
                "sources": [{"source_id": export, "row_locator": "rows 2-40"}],
            },
        )
    view = ledger.get_ledger(database, engagement_id)
    shown = {item["metric_id"]: item for item in view["measured"]}
    assert shown["modelled_incremental_contribution"]["value"] == "99999900"
    assert shown["review_hours_saved"]["value"] == "12"
    assert all(item["counts_toward_cash"] is False for item in view["measured"])
    assert view["metrics"]["net_retained_cash"]["amount_minor"] == base
    assert view["metrics"]["accepted_offer"]["amount_minor"] == "240000"
    assert view["metrics"]["commercial_offer"]["amount_minor"] == "240000"
    assert view["metrics"]["actual_cash"]["amount_minor"] == "240000"


def test_metric_ids_are_distinct_and_the_ledger_uses_only_registered_ones(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, _ = pilot(database, blueprint_id)
    names = list(ledger.METRICS)
    assert len(names) == len(set(names))
    required = {
        "review_hours_saved", "completed_work", "modelled_incremental_contribution", "commercial_offer",
        "accepted_offer", "actual_cash", "net_retained_cash",
    }
    assert required <= set(names)
    view = ledger.get_ledger(database, engagement_id)
    assert set(view["metrics"]) <= set(names)
    for key, item in view["metrics"].items():
        assert item["metric_id"] == key
    # An accepted offer, an invoice and an offer are three figures; none of them is cash.
    assert not ledger.METRICS["accepted_offer"]["cash"] and not ledger.METRICS["invoiced_amount"]["cash"]
    assert not ledger.METRICS["commercial_offer"]["cash"]
    # A signed order without a stated amount is unknown, never zero.
    other, other_bp, _ = make_db(tmp_path, "unpriced")
    order = source(other, other_bp, "Order")
    first = step(other, other_bp, "customer_problem")
    second = step(other, other_bp, "sample_shared", first["id"])
    third = step(other, other_bp, "scoped_offer", second["id"])
    step(other, other_bp, "signed_order", third["id"], evidence_source_id=order)
    unpriced = metrics(other, third["id"])
    assert unpriced["accepted_offer"]["status"] == "unknown_amount"
    assert unpriced["accepted_offer"]["amount_minor"] is None
    assert unpriced["commercial_offer"]["status"] == "unknown_amount"


# ---------------------------------------------------------------- integer money
def test_money_is_whole_minor_units_and_a_float_is_refused(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, ids = pilot(database, blueprint_id)
    for bad in (450.5, "450.50", "-5", True, "1e3", "4" * 16):
        refused = problem(cost, database, engagement_id, ids["Invoice"], amount=bad)
        assert (refused.status, refused.code) == (422, "invalid_decimal"), bad
    for bad in (12.5, "1.5", -1):
        assert problem(labor, database, engagement_id, minutes=bad).code == "invalid_decimal"
        assert problem(labor, database, engagement_id, rate=bad).code == "invalid_decimal"
    # Labour is derived in integers, half a minor unit rounded up.
    assert ledger.labor_value_minor(1200, 5000) == 100000
    assert ledger.labor_value_minor(1, 3000) == 50
    assert ledger.labor_value_minor(1, 3030) == 51
    assert ledger.labor_value_minor(1, 3029) == 50
    assert ledger.format_minor(165000, "CAD") == "CAD 1,650.00"
    assert ledger.format_minor(-5, "CAD") == "CAD -0.05"
    assert ledger.format_minor(1650, "JPY") == "JPY 1,650"
    ok = cost(database, engagement_id, ids["Invoice"], amount="123456789012345")
    assert ok["entry"]["amount_minor"] == "123456789012345"
    big = ok["ledger"]["metrics"]["external_cost_paid"]["amount_minor"]
    assert big == "123456789012345" and isinstance(big, str)


def test_the_routes_refuse_a_float_and_an_unknown_field_and_name_their_errors(tmp_path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    blueprint_id = client.post("/api/blueprints", json={"title": "Routes", "mode": "business"}).json()[
        "blueprint"
    ]["id"]
    started = client.post(
        f"/api/blueprints/{blueprint_id}/artifacts",
        json={"track": "buyer", "kind": "customer_problem", "scope": "AP queue", "evidence_label": "Notes"},
    ).json()
    url = f"/api/engagements/{started['id']}/ledger-entries"
    body = {
        "entry_kind": "external_cost", "category": "Reviewer", "amount_minor": 45000, "currency": "CAD",
        "evidence_source_id": "src_missing",
    }
    assert client.post(url, json={**body, "amount_minor": 450.5}).status_code == 422
    assert client.post(url, json={**body, "net_retained_cash": 165000}).status_code == 422
    assert client.post(url, json={**body, "total_minor": 1}).status_code == 422
    missing = client.post(url, json=body)
    assert (missing.status_code, missing.json()["code"]) == (422, "invalid_reference")
    gone = client.post("/api/engagements/none/ledger-entries", json=body)
    assert (gone.status_code, gone.json()["code"]) == (404, "not_found")
    assert client.get("/api/engagements/none/value-ledger").status_code == 404
    got = client.get(f"/api/engagements/{started['id']}/value-ledger")
    assert got.status_code == 200
    assert got.json()["metrics"]["actual_cash"]["amount_minor"] == "0"
    assert got.json()["metrics"]["net_retained_cash"]["amount_minor"] == "0"
    career = client.post(
        f"/api/blueprints/{blueprint_id}/artifacts",
        json={"track": "career", "kind": "submission", "scope": "Sample", "evidence_label": "Email"},
    ).json()
    wrong = client.post(f"/api/engagements/{career['id']}/ledger-entries", json=body)
    assert (wrong.status_code, wrong.json()["code"]) == (422, "ledger_needs_buyer_engagement")
    assert client.get(f"/api/engagements/{career['id']}/value-ledger").status_code == 422
    listed = client.get(url)
    assert listed.status_code == 200 and listed.json() == {"items": []}


# ------------------------------------------------------ append-only correction
def test_a_correction_is_a_new_entry_that_names_the_one_it_corrects(tmp_path):
    """Expected: the earlier row stays, is shown as superseded and no longer counts; the
    corrected figure replaces it in the bridge; nothing is updated or deleted."""
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, ids = pilot(database, blueprint_id)
    first = cost(database, engagement_id, ids["Invoice"])["entry"]
    labor_first = labor(database, engagement_id)["entry"]

    bare = problem(cost, database, engagement_id, ids["Refund"], amount=40000, supersedes_id=first["id"])
    assert bare.code == "correction_reason_required"
    unreasoned = problem(cost, database, engagement_id, ids["Refund"], amount=40000, correction_reason="why")
    assert unreasoned.code == "invalid_ledger_entry"
    other_kind = problem(
        labor, database, engagement_id, minutes=600, supersedes_id=first["id"], correction_reason="wrong kind"
    )
    assert (other_kind.status, other_kind.code) == (404, "not_found")

    fixed = cost(
        database, engagement_id, ids["Refund"], amount=40000, supersedes_id=first["id"],
        correction_reason="The bill was 400, not 450",
    )
    assert fixed["entry"]["supersedes_id"] == first["id"]
    view = fixed["ledger"]
    assert view["metrics"]["external_cost_paid"]["amount_minor"] == "40000"
    assert view["metrics"]["net_retained_cash"]["amount_minor"] == "170000"
    old = next(line for line in view["lines"] if line["id"] == first["id"])
    assert old["current"] is False and old["superseded_by"] == fixed["entry"]["id"]
    new = next(line for line in view["lines"] if line["id"] == fixed["entry"]["id"])
    assert new["supersedes_id"] == first["id"] and new["correction_reason"].startswith("The bill")
    assert [item["id"] for item in ledger.list_entries(database, engagement_id)["items"]][:1] == [first["id"]]

    twice = problem(
        cost, database, engagement_id, ids["Refund"], amount=41000, supersedes_id=first["id"],
        correction_reason="again",
    )
    assert (twice.status, twice.code) == (409, "already_corrected")
    # A zero-amount correction reverses a cost and needs no new evidence.
    void = ledger.record_entry(
        database, engagement_id,
        {
            "entry_kind": "external_cost", "category": "Reversed", "amount_minor": 0, "currency": "CAD",
            "supersedes_id": fixed["entry"]["id"], "correction_reason": "Refunded by the supplier",
        },
    )
    assert void["ledger"]["metrics"]["external_cost_paid"]["amount_minor"] == "0"
    assert void["ledger"]["metrics"]["net_retained_cash"]["amount_minor"] == "210000"
    # A corrected assumption replaces the labour figure; it is never added to it.
    revised = labor(
        database, engagement_id, minutes=600, supersedes_id=labor_first["id"],
        correction_reason="Ten hours, not twenty",
    )
    assert revised["ledger"]["metrics"]["imputed_labor_value"]["amount_minor"] == "50000"
    assert revised["ledger"]["metrics"]["economic_estimate_after_labor"]["amount_minor"] == "160000"

    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE ledger_entries SET amount_minor='1' WHERE id=?", (first["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "DELETE FROM ledger_entries WHERE id=?", (first["id"],))
    with pytest.raises(sqlite3.IntegrityError):
        raw(
            database,
            """INSERT INTO ledger_entries(id,blueprint_id,engagement_id,entry_kind,category,amount_minor,
                 currency,evidence_source_id,supersedes_id,correction_reason)
               VALUES('led_x',(SELECT blueprint_id FROM commercial_artifacts WHERE id=?),?,'external_cost',
                 'x','1','CAD',?,?,'dup successor')""",
            (engagement_id, engagement_id, ids["Invoice"], first["id"]),
        )


def test_the_schema_itself_refuses_an_untraceable_or_underived_entry(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, ids = pilot(database, blueprint_id)
    head = "(SELECT blueprint_id FROM commercial_artifacts WHERE id=?)"
    for sql, params in (
        (  # a cost with no source version
            f"INSERT INTO ledger_entries(id,blueprint_id,engagement_id,entry_kind,category,amount_minor,currency)"
            f" VALUES('l1',{head},?,'external_cost','x','100','CAD')",
            (engagement_id, engagement_id),
        ),
        (  # a labour amount that is not minutes times rate
            f"INSERT INTO ledger_entries(id,blueprint_id,engagement_id,entry_kind,category,amount_minor,currency,"
            f"labor_minutes,labor_rate_minor_per_hour,assumption_note,paid_costs_include_labor)"
            f" VALUES('l2',{head},?,'imputed_labor','x','999','CAD',60,5000,'n',0)",
            (engagement_id, engagement_id),
        ),
        (  # a fraction or a float in the amount
            f"INSERT INTO ledger_entries(id,blueprint_id,engagement_id,entry_kind,category,amount_minor,currency,"
            f"evidence_source_id) VALUES('l3',{head},?,'external_cost','x','4.5','CAD','{ids['Invoice']}')",
            (engagement_id, engagement_id),
        ),
        (  # a labour entry that says paid costs include it
            f"INSERT INTO ledger_entries(id,blueprint_id,engagement_id,entry_kind,category,amount_minor,currency,"
            f"labor_minutes,labor_rate_minor_per_hour,assumption_note,paid_costs_include_labor)"
            f" VALUES('l4',{head},?,'imputed_labor','x','5000','CAD',60,5000,'n',1)",
            (engagement_id, engagement_id),
        ),
        (  # a correction that names nothing
            f"INSERT INTO ledger_entries(id,blueprint_id,engagement_id,entry_kind,category,amount_minor,currency,"
            f"evidence_source_id,correction_reason) VALUES('l5',{head},?,'external_cost','x','5','CAD',"
            f"'{ids['Invoice']}','because')",
            (engagement_id, engagement_id),
        ),
        (  # a currency other than the engagement's
            f"INSERT INTO ledger_entries(id,blueprint_id,engagement_id,entry_kind,category,amount_minor,currency,"
            f"evidence_source_id) VALUES('l6',{head},?,'external_cost','x','5','USD','{ids['Invoice']}')",
            (engagement_id, engagement_id),
        ),
    ):
        with pytest.raises(sqlite3.IntegrityError):
            raw(database, sql, params)
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM ledger_entries").fetchone()[0] == 0


def test_one_currency_per_engagement_orders_and_ledger_entries_included(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, ids = pilot(database, blueprint_id)
    usd = problem(
        ledger.record_entry, database, engagement_id,
        {
            "entry_kind": "external_cost", "category": "x", "amount_minor": 100, "currency": "USD",
            "evidence_source_id": ids["Invoice"],
        },
    )
    assert (usd.status, usd.code) == (422, "currency_mismatch")
    # An order in another currency is refused too, so the bridge never mixes two.
    started = step(database, blueprint_id, "customer_problem")
    sample = step(database, blueprint_id, "sample_shared", started["id"])
    step(database, blueprint_id, "scoped_offer", sample["id"], amount_minor=1000, currency="CAD")
    mixed = problem(
        step, database, blueprint_id, "signed_order", started["id"],
        evidence_source_id=ids["Signed order"], amount_minor=1000, currency="USD",
    )
    assert mixed.code == "currency_mismatch"
    # And a payment after a ledger entry cannot change the engagement's currency (the schema too).
    other, other_bp, _ = make_db(tmp_path, "currency")
    first = step(other, other_bp, "customer_problem")
    second = step(other, other_bp, "sample_shared", first["id"])
    third = step(other, other_bp, "scoped_offer", second["id"])
    order = source(other, other_bp, "Order")
    step(other, other_bp, "signed_order", third["id"], evidence_source_id=order)
    bill = source(other, other_bp, "Bill")
    ledger.record_entry(
        other, first["id"],
        {
            "entry_kind": "external_cost", "category": "x", "amount_minor": 100, "currency": "CAD",
            "evidence_source_id": bill,
        },
    )
    bad = problem(
        step, other, other_bp, "invoice", first["id"], amount_minor=100, currency="USD",
        evidence_source_id=source(other, other_bp, "Invoice"),
    )
    assert (bad.status, bad.code) == (422, "currency_mismatch")


# ----------------------------------------------------------------- offers
def terms(**extra) -> dict:
    return {
        "shape": "workflow_fix",
        "payer": "Northwind Finance",
        "paid_unit": "Released exception cases per week",
        "buyer_alternative": "Keep the manual review queue as it is",
        "switching_cost": "Two weeks of reviewer retraining",
        "purchase_authority": "The finance operations director",
        "quoted_scope": "One route change with gate, owner and rollback",
        "kill_question": "Will the director sign a paid four-week pilot?",
        **extra,
    }


def test_a_stub_is_not_a_term_and_each_missing_term_is_named(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    for field in (
        "buyer_alternative", "switching_cost", "purchase_authority", "quoted_scope", "kill_question",
        "paid_unit",
    ):
        for stub in ("abc", "tbd", "n/a", "   ", "two words?", "unknown"):
            refused = problem(offers.record_offer, database, blueprint_id, terms(**{field: stub}))
            assert (refused.status, refused.code) == (422, "invalid_offer"), (field, stub)
            assert field in refused.message and "placeholder is not a term" in refused.message
    statement = problem(offers.record_offer, database, blueprint_id, terms(kill_question="Will they sign it"))
    assert (statement.code, "kill_question" in statement.message) == ("invalid_offer", True)
    assert problem(offers.record_offer, database, blueprint_id, terms(payer="x")).code == "invalid_offer"
    assert problem(offers.record_offer, database, blueprint_id, terms(payer="TBD")).code == "invalid_offer"
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM offer_records").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM buyer_experiments").fetchone()[0] == 0
    with pytest.raises(sqlite3.IntegrityError):
        raw(
            database,
            """INSERT INTO buyer_experiments(id,blueprint_id,payer,paid_unit,payer_key,paid_unit_key,opened_reason)
               VALUES('bex_a',?,'p','u','p','u','first')""",
            (blueprint_id,),
        )
        raw(
            database,
            """INSERT INTO offer_records(id,blueprint_id,experiment_id,shape,payer,paid_unit,buyer_alternative,
                 switching_cost,purchase_authority,quoted_scope,kill_question)
               VALUES('ofr_a',?,'bex_a','recurring','Pay','abc','abc','abc','abc','abc','abc')""",
            (blueprint_id,),
        )


def test_a_changed_payer_or_paid_unit_opens_a_separate_buyer_experiment(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    first = offers.record_offer(database, blueprint_id, terms(shape="diagnostic", fee_minor=250000, currency="CAD"))
    assert first["opened_new_experiment"] is True and first["opened_reason"] == "first"
    same = offers.record_offer(
        database, blueprint_id, terms(shape="recurring", payer="  northwind   FINANCE ", fee_minor=90000, currency="CAD")
    )
    assert same["opened_new_experiment"] is False
    assert same["offer"]["experiment_id"] == first["offer"]["experiment_id"]
    assert len(same["experiment"]["comparable_offer_ids"]) == 2

    payer = offers.record_offer(database, blueprint_id, terms(payer="Contoso Logistics"))
    assert payer["opened_new_experiment"] is True and payer["opened_reason"] == "payer_changed"
    assert payer["experiment"]["prior_experiment_id"] == first["offer"]["experiment_id"]
    unit = offers.record_offer(database, blueprint_id, terms(paid_unit="Signed pilot fee per quarter"))
    assert unit["opened_reason"] == "paid_unit_changed"
    both = offers.record_offer(
        database, blueprint_id, terms(payer="Fabrikam", paid_unit="Monthly subscription seats sold")
    )
    assert both["opened_reason"] == "payer_and_paid_unit_changed"

    listed = offers.list_offers(database, blueprint_id)
    assert len(listed["experiments"]) == 4
    assert listed["comparable_across_experiments"] is False
    assert [len(item["offers"]) for item in listed["experiments"]] == [2, 1, 1, 1]
    # A correction that moves the payer lands in its own experiment and names what it replaced.
    moved = offers.record_offer(
        database, blueprint_id,
        terms(payer="Adatum Corp", supersedes_id=first["offer"]["id"], correction_reason="The payer is Adatum"),
    )
    assert moved["opened_new_experiment"] is True
    again = problem(
        offers.record_offer, database, blueprint_id,
        terms(supersedes_id=first["offer"]["id"], correction_reason="twice"),
    )
    assert (again.status, again.code) == (409, "already_corrected")
    no_reason = problem(offers.record_offer, database, blueprint_id, terms(supersedes_id=same["offer"]["id"]))
    assert no_reason.code == "correction_reason_required"
    after = offers.list_offers(database, blueprint_id)["experiments"][0]
    assert after["comparable_offer_ids"] == [same["offer"]["id"]]
    assert next(item for item in after["offers"] if item["id"] == first["offer"]["id"])["current"] is False


def test_a_proposed_fee_adds_zero_to_recorded_collections(tmp_path):
    """Expected: a quoted fee is a proposal; collections come only from the linked engagement's
    cash receipts and refunds."""
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, _ = pilot(database, blueprint_id, through="invoice", synthetic=False)
    quoted = offers.record_offer(
        database, blueprint_id,
        terms(fee_minor=250000, currency="CAD", engagement_id=engagement_id),
    )
    assert quoted["offer"]["fee_minor"] == "250000" and quoted["offer"]["is_proposal"] is True
    assert quoted["experiment"]["recorded_collections"] == []
    assert quoted["experiment"]["engagement_ids"] == [engagement_id]
    unlinked = offers.record_offer(database, blueprint_id, terms(shape="recurring", fee_minor=90000, currency="CAD"))
    assert unlinked["experiment"]["recorded_collections"] == []
    settle = source(database, blueprint_id, "Settlement of the pilot fee")
    step(
        database, blueprint_id, "cash_receipt", engagement_id,
        evidence_source_id=settle, amount_minor=240000, currency="CAD", synthetic=False,
    )
    collected = offers.list_offers(database, blueprint_id)["experiments"][0]["recorded_collections"]
    assert collected == [
        {
            "currency": "CAD", "settled_minor": "240000", "refunded_minor": "0", "net_minor": "240000",
            "display": "CAD 2,400.00",
        }
    ]
    float_fee = problem(offers.record_offer, database, blueprint_id, terms(fee_minor=2500.5, currency="CAD"))
    assert float_fee.code == "invalid_decimal"
    assert problem(offers.record_offer, database, blueprint_id, terms(fee_minor="2500.50", currency="CAD")).code == "invalid_decimal"
    assert problem(offers.record_offer, database, blueprint_id, terms(fee_minor=100)).code == "invalid_offer"
    career = step(database, blueprint_id, "customer_problem")
    assert career["track"] == "buyer"
    foreign = problem(offers.record_offer, database, blueprint_id, terms(engagement_id="art_missing"))
    assert foreign.code == "invalid_reference"


def test_a_rehearsal_receipt_adds_nothing_to_recorded_collections(tmp_path):
    """F-05: recorded collections are real cash. A synthetic (rehearsal) receipt on the linked
    engagement is not presented as money collected beside the offer; a real one still is."""
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, _ = pilot(database, blueprint_id, through="invoice", synthetic=False)
    offers.record_offer(
        database, blueprint_id,
        terms(fee_minor=250000, currency="CAD", engagement_id=engagement_id),
    )
    rehearsal = source(database, blueprint_id, "Rehearsal settlement")
    from test_field import legacy_mixed_record

    legacy_mixed_record(
        database, blueprint_id, engagement_id, "cash_receipt", synthetic=True,
        source_id=rehearsal, amount=240000,
    )
    assert offers.list_offers(database, blueprint_id)["experiments"][0]["recorded_collections"] == []
    settled = source(database, blueprint_id, "Real settlement")
    step(
        database, blueprint_id, "cash_receipt", engagement_id,
        evidence_source_id=settled, amount_minor=240000, currency="CAD", synthetic=False,
    )
    collected = offers.list_offers(database, blueprint_id)["experiments"][0]["recorded_collections"]
    assert collected == [
        {
            "currency": "CAD", "settled_minor": "240000", "refunded_minor": "0",
            "net_minor": "240000", "display": "CAD 2,400.00",
        }
    ]


def test_the_offer_routes_are_strict_and_return_named_errors(tmp_path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    blueprint_id = client.post("/api/blueprints", json={"title": "Offers", "mode": "business"}).json()[
        "blueprint"
    ]["id"]
    url = f"/api/blueprints/{blueprint_id}/offers"
    assert client.get(url).json() == {"experiments": [], "comparable_across_experiments": True}
    made = client.post(url, json=terms(fee_minor=250000, currency="CAD"))
    assert made.status_code == 201 and made.json()["opened_reason"] == "first"
    assert client.post(url, json=terms(fee_minor=2500.5, currency="CAD")).status_code == 422
    assert client.post(url, json={**terms(), "collected_minor": 5}).status_code == 422
    stub = client.post(url, json=terms(kill_question="abc"))
    assert (stub.status_code, stub.json()["code"]) == (422, "invalid_offer")
    assert client.post("/api/blueprints/none/offers", json=terms()).status_code == 404
    assert len(client.get(url).json()["experiments"]) == 1


# ------------------------------------------------------------------ lifecycle
def test_deleting_a_notebook_removes_the_ledger_and_offers_and_a_restore_keeps_them(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, ids = pilot(database, blueprint_id)
    cost(database, engagement_id, ids["Invoice"])
    labor(database, engagement_id)
    offers.record_offer(database, blueprint_id, terms(engagement_id=engagement_id))
    reopened = Database(database.path)
    reopened.initialize()
    assert ledger.get_ledger(reopened, engagement_id)["metrics"]["economic_estimate_after_labor"][
        "amount_minor"
    ] == "65000"
    store.delete_blueprint(database, blueprint_id)
    with database.connection() as connection:
        for table in ("ledger_entries", "offer_records", "buyer_experiments", "commercial_artifacts"):
            assert connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0, table


def test_offer_and_invoice_currencies_must_match_on_the_same_engagement(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    engagement_id, ids = pilot(database, blueprint_id, through="signed_order")
    with pytest.raises(sqlite3.IntegrityError, match="one currency per engagement"):
        raw(
            database,
            """INSERT INTO commercial_artifacts(
                 id,blueprint_id,engagement_id,seq,track,kind,scope,evidence_label,
                 amount_minor,currency,evidence_source_id,occurred_on,synthetic)
               VALUES('com_cur',?,?,5,'buyer','invoice','Pilot','Invoice USD','240000','USD',?,'2026-12-02',0)""",
            (blueprint_id, engagement_id, ids["Invoice"]),
        )
