"""UX-12 (W8f1): cash is bucketed by the month its EVENT happened, never the month it was entered.

Handbook UX-12: cash by currency and period. A refund typed in March for a February event is a
February refund; a row written before schema 37 states no event date and is reported as
"unknown", never assigned the month it happened to be entered; two currencies never sum.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from axiom import db as dbmod
from axiom import engagements, field, store
from axiom.db import SCHEMA_VERSION, Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn

V1 = Path(__file__).parent / "fixtures" / "schema_v1.sql"


def v1_database(path: Path) -> Path:
    connection = sqlite3.connect(path)
    connection.executescript(V1.read_text(encoding="utf-8"))
    connection.close()
    return path


def make(tmp_path: Path):
    database = Database(tmp_path / "cash.db")
    database.initialize()
    created = store.create_blueprint(database, title="Cash", mode="business", graph=GraphIn(nodes=[], edges=[]))
    return database, created["blueprint"]["id"]


def source(database, blueprint_id, title) -> str:
    return store.add_source(database, blueprint_id, title=title, text=f"{title}: real pilot record.")["id"]


def chain(database, blueprint_id, currency, events, label="x"):
    """events: list of (kind, amount, occurred_on or None)."""
    engagement_id = None
    plan = [("customer_problem", None), ("sample_shared", None), ("scoped_offer", None), ("signed_order", None)]
    for kind, _ in plan:
        extra = {}
        if kind == "signed_order":
            extra["evidence_source_id"] = source(database, blueprint_id, f"{label} order")
        row = engagements.record_artifact(
            database,
            blueprint_id,
            {"track": "buyer", "kind": kind, "scope": "Pilot", "evidence_label": "Notes",
             "engagement_id": engagement_id, **extra},
        )
        engagement_id = engagement_id or row["id"]
    for kind, amount, occurred_on in events:
        payload = {
            "track": "buyer", "kind": kind, "scope": "Pilot", "evidence_label": "Notes",
            "engagement_id": engagement_id, "amount_minor": amount, "currency": currency,
            "evidence_source_id": source(database, blueprint_id, f"{label} {kind} {amount}"),
        }
        if occurred_on:
            payload["occurred_on"] = occurred_on
        engagements.record_artifact(database, blueprint_id, payload)
    return engagement_id


def by_period(report):
    return {(row["currency"], row["period"]): row for row in report["cash"]}


def test_a_refund_entered_in_march_for_a_february_event_lands_in_february(tmp_path, monkeypatch):
    database, blueprint_id = make(tmp_path)
    # Every record below is typed in on 15 March 2027, whatever day the test runs.
    monkeypatch.setattr(engagements, "_now", lambda: "2027-03-15T10:00:00.000Z")
    chain(database, blueprint_id, "CAD", [
        ("invoice", 100000, "2027-01-20"),
        ("cash_receipt", 100000, "2027-01-28"),
        ("refund", 25000, "2027-02-10"),
    ])
    report = field.denominators(database, blueprint_id, "2027-03-31")
    rows = by_period(report)
    # Nothing is in March, the month everything was entered; the event months are what count.
    assert set(rows) == {("CAD", "2027-01"), ("CAD", "2027-02")}
    assert rows[("CAD", "2027-02")]["refunded_minor"] == "25000"
    assert rows[("CAD", "2027-02")]["collected_minor"] == "0"
    assert rows[("CAD", "2027-01")]["collected_minor"] == "100000"
    assert rows[("CAD", "2027-01")]["refunded_minor"] == "0"
    assert report["cash_period_basis"].startswith("month the event happened")
    assert report["cash_event_date_unknown"] == 0
    assert all(row["event_date_known"] for row in report["cash"])


def test_money_records_state_their_event_date_and_it_must_be_a_date(tmp_path):
    database, blueprint_id = make(tmp_path)
    with pytest.raises(ApiProblem) as missing:
        chain(database, blueprint_id, "CAD", [("invoice", 100, None)])
    assert missing.value.code == "occurred_on_required"
    with pytest.raises(ApiProblem) as bad:
        chain(database, blueprint_id, "CAD", [("invoice", 100, "20270120")], label="y")
    assert bad.value.code == "invalid_time"
    # The schema holds the rule when the application layer is bypassed.
    engagement_id = chain(database, blueprint_id, "CAD", [("invoice", 100, "2027-01-02")], label="z")
    source_id = source(database, blueprint_id, "bypass")
    with pytest.raises(sqlite3.IntegrityError, match="date its event happened"):
        with database.write() as connection:
            connection.execute(
                """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,
                     evidence_source_id,amount_minor,currency)
                   VALUES('bypass',?,?,6,'buyer','cash_receipt','s',?,'100','CAD')""",
                (blueprint_id, engagement_id, source_id),
            )


def test_a_legacy_row_without_an_event_date_lands_in_unknown_not_its_entry_month(tmp_path):
    database, blueprint_id = make(tmp_path)
    engagement_id = chain(database, blueprint_id, "CAD", [("invoice", 50000, "2027-02-01")])
    source_id = source(database, blueprint_id, "legacy receipt")
    # A row written by schema 36 had no event date: write it with the trigger out of the way.
    with database.write() as connection:
        connection.execute("DROP TRIGGER commercial_artifacts_event_date")
        connection.execute(
            """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,
                 evidence_source_id,amount_minor,currency,created_at)
               VALUES('legacy',?,?,6,'buyer','cash_receipt','s',?,'50000','CAD','2026-12-05T10:00:00.000Z')""",
            (blueprint_id, engagement_id, source_id),
        )
    report = field.denominators(database, blueprint_id, "2027-03-31")
    rows = by_period(report)
    assert ("CAD", "2026-12") not in rows, "the entry month must never be assigned"
    unknown = rows[("CAD", "unknown")]
    assert unknown["collected_minor"] == "50000" and unknown["event_date_known"] is False
    assert "unknown" in unknown["period_basis"]
    assert report["cash_event_date_unknown"] == 1
    assert rows[("CAD", "2027-02")]["invoiced_minor"] == "50000"


def test_two_currencies_never_sum(tmp_path):
    database, blueprint_id = make(tmp_path)
    chain(database, blueprint_id, "CAD", [("invoice", 100000, "2027-02-03"), ("cash_receipt", 100000, "2027-02-09")], label="a")
    chain(database, blueprint_id, "USD", [("invoice", 7000, "2027-02-04"), ("cash_receipt", 7000, "2027-02-11")], label="b")
    rows = by_period(field.denominators(database, blueprint_id, "2027-03-31"))
    assert rows[("CAD", "2027-02")]["collected_minor"] == "100000"
    assert rows[("USD", "2027-02")]["collected_minor"] == "7000"
    assert len(rows) == 2


def test_migration_037_keeps_legacy_rows_with_a_null_event_date(tmp_path):
    path = v1_database(tmp_path / "v36.db")
    connection = dbmod.connect(path)
    for step in range(2, 37):
        dbmod.apply_migration(connection, step, dbmod.migration_script(step).read_text(encoding="utf-8"))
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','t','business')")
    connection.execute(
        """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,evidence_label)
           VALUES('a1','bp','a1',1,'buyer','customer_problem','s','notes')"""
    )
    connection.commit()
    connection.close()
    dbmod.initialize(path)
    check = sqlite3.connect(path)
    assert check.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    assert check.execute("SELECT occurred_on FROM commercial_artifacts WHERE id='a1'").fetchone()[0] is None
    with pytest.raises(sqlite3.IntegrityError):
        check.execute(
            """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,evidence_label,occurred_on)
               VALUES('a2','bp','a1',2,'buyer','sample_shared','s','n','not a date')"""
        )
    check.close()


def test_cash_and_pilots_are_counted_as_of_the_report_date(tmp_path, monkeypatch):
    """B2: a back-dated report shows only the money and pilots that existed by then."""
    database, blueprint_id = make(tmp_path)
    monkeypatch.setattr(engagements, "_now", lambda: "2027-03-30T10:00:00.000Z")
    chain(database, blueprint_id, "CAD", [
        ("invoice", 100000, "2027-01-20"),
        ("cash_receipt", 100000, "2027-03-28"),
    ])
    early = field.denominators(database, blueprint_id, "2027-02-01")
    # The chain was entered on 30 March, so it did not exist on 1 February even though its
    # invoice is dated January: a back-dated entry never changes an earlier report.
    assert early["cash"] == []
    assert early["pilots"]["offered"] == 0
    before_any = field.denominators(database, blueprint_id, "2026-12-31")
    assert before_any["cash"] == []
    late = field.denominators(database, blueprint_id, "2027-12-31")
    assert {(row["period"], row["collected_minor"]) for row in late["cash"]} == {
        ("2027-01", "0"),
        ("2027-03", "100000"),
    }
    assert late["pilots"]["offered"] == 1


def test_a_back_dated_invoice_entered_later_leaves_the_earlier_report_unchanged(tmp_path, monkeypatch):
    """R2 spec-1: the same as_of reads the same before and after a back-dated entry."""
    database, blueprint_id = make(tmp_path)
    monkeypatch.setattr(engagements, "_now", lambda: "2027-02-01T10:00:00.000Z")
    chain(database, blueprint_id, "CAD", [("invoice", 5000, "2027-01-10")], label="a")
    first = field.denominators(database, blueprint_id, "2027-02-01")
    monkeypatch.setattr(engagements, "_now", lambda: "2027-03-30T10:00:00.000Z")
    chain(database, blueprint_id, "CAD", [("invoice", 100000, "2027-01-20")], label="b")
    second = field.denominators(database, blueprint_id, "2027-02-01")
    assert first == second
    assert {row["invoiced_minor"] for row in second["cash"]} == {"5000"}


def test_a_cash_row_with_no_event_date_stays_in_the_unknown_bucket_as_of(tmp_path):
    database, blueprint_id = make(tmp_path)
    engagement_id = chain(database, blueprint_id, "CAD", [("invoice", 1000, "2027-02-01")])
    source_id = source(database, blueprint_id, "legacy receipt")
    with database.write() as connection:
        connection.execute("DROP TRIGGER commercial_artifacts_event_date")
        connection.execute(
            """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,
                 evidence_source_id,amount_minor,currency,created_at)
               VALUES('legacy',?,?,6,'buyer','cash_receipt','s',?,'50000','CAD','2027-02-10T10:00:00.000Z')""",
            (blueprint_id, engagement_id, source_id),
        )
    early = by_period(field.denominators(database, blueprint_id, "2027-02-05"))
    assert ("CAD", "unknown") not in early, "not yet entered on that date"
    late = by_period(field.denominators(database, blueprint_id, "2027-02-20"))
    assert late[("CAD", "unknown")]["event_date_known"] is False
