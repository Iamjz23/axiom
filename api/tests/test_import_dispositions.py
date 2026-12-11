"""DATA-1: one parsed-row representation with dispositions (handbook M2).

The review's fixture: a declared whole-unit value of 1.9 became 1, and a second
row with "abc" was quarantined by the preview while event extraction still
emitted events for both keyed rows without conveying the difference.
"""

from __future__ import annotations

from pathlib import Path

from axiom import store
from axiom.db import Database
from axiom.graph import GraphIn
from axiom.imports import batches
from axiom.imports.mapping import Mapping

TEXT = "\n".join(
    [
        "case,activity,time,qty,price",
        "A1,start,2026-01-01T00:00:00Z,2,10.00",
        "A1,complete,2026-01-01T00:10:00Z,2,10.00",
        "B1,observe,2026-01-01T00:20:00Z,1.9,10.00",
        "C1,observe,,abc,10.00",
        ",observe,2026-01-01T00:40:00Z,1,10.00",
        "D1,observe,2026-01-01T00:50:00Z,-1,10.00",
    ]
)

MAPPING = Mapping(
    case_key="case",
    currency="CAD",
    quantity="qty",
    unit_price="price",
    activity="activity",
    timestamp="time",
    time_format="%Y-%m-%dT%H:%M:%SZ",
)


def make_db(tmp_path: Path) -> tuple[Database, str]:
    database = Database(tmp_path / "dispositions.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="Row dispositions", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    return database, created["blueprint"]["id"]


def test_a_fractional_quantity_is_quarantined_not_truncated(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    assert preview["totals"]["records"] == 6
    # 1.9 is not 1: nothing from B1 reaches units or value.
    assert preview["totals"]["imported"] == 2
    assert preview["totals"]["quarantined"] == 2
    assert preview["cohort"]["units"] == 4
    assert preview["cohort"]["value_minor"] == 4000
    codes = {problem["code"] for problem in preview["problems"]}
    assert "fractional_quantity" in codes
    assert "bad_quantity" in codes
    assert "missing_case_key" in codes


def test_the_dispositions_add_up_to_the_records_read(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    totals = preview["totals"]
    assert (
        totals["imported"] + totals["excluded"] + totals["quarantined"] + totals["cancellations"]
        == totals["records"]
    )
    assert totals["cancellations"] == 1
    assert totals["excluded"] == 1


def test_a_quarantined_row_still_has_a_trace_only_event(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    receipt = batches.commit_import(
        database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"]
    )
    assert receipt["status"] == "committed"

    fractional = store.trace_for_case(database, blueprint_id, "B1")["events"]
    assert len(fractional) == 1
    assert fractional[0]["disposition"] == "quarantined"
    assert fractional[0]["purpose"] == "trace_only"
    assert fractional[0]["amounts_usable"] is False
    # The observation is retained and ordered; only its amount is excluded.
    assert fractional[0]["row_locator"] == "line 4"
    assert fractional[0]["ordering"] == "known"

    eligible = store.trace_for_case(database, blueprint_id, "A1")["events"]
    assert {event["disposition"] for event in eligible} == {"eligible"}
    assert all(event["purpose"] == "trace" for event in eligible)
    assert all(event["amounts_usable"] for event in eligible)

    cancellation = store.trace_for_case(database, blueprint_id, "D1")["events"]
    assert cancellation[0]["disposition"] == "cancellation"
    assert cancellation[0]["amounts_usable"] is False

    # The excluded row (no key) has no case to attach to.
    assert store.trace_for_case(database, blueprint_id, "  ")["events"] == []


def test_preview_facts_and_the_committed_trace_agree(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    batches.commit_import(database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"])
    with database.connection() as connection:
        rows = connection.execute(
            """SELECT case_key, disposition, purpose, amounts_usable, COUNT(*) AS n
               FROM case_events WHERE blueprint_id=? GROUP BY case_key, disposition,
               purpose, amounts_usable ORDER BY case_key""",
            (blueprint_id,),
        ).fetchall()
    summary = {
        (row["case_key"], row["disposition"], row["purpose"], row["amounts_usable"]): row["n"]
        for row in rows
    }
    assert summary[("A1", "eligible", "trace", 1)] == 2
    assert summary[("B1", "quarantined", "trace_only", 0)] == 1
    assert summary[("C1", "quarantined", "trace_only", 0)] == 1
    assert summary[("D1", "cancellation", "trace", 0)] == 1
    # Six records, five keyed events: the excluded row has no event.
    assert sum(summary.values()) == 5


def test_a_missing_timestamp_is_unknown_ordering_not_a_quarantine(tmp_path):
    text = "\n".join(
        [
            "case,activity,time,qty,price",
            "E1,observe,,2,10.00",
        ]
    )
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, text, MAPPING)
    assert preview["totals"]["quarantined"] == 0
    assert preview["totals"]["imported"] == 1
    assert any("ordering is unknown" in warning for warning in preview["warnings"])
    receipt = batches.commit_import(database, blueprint_id, text, MAPPING, preview["preview_fingerprint"])
    assert receipt["status"] == "committed"
    events = store.trace_for_case(database, blueprint_id, "E1")["events"]
    assert events[0]["ordering"] == "unknown"
