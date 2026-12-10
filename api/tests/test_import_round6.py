"""Round 6 import findings (R6-1 .. R6-4): legacy line backfill, instant ordering,
csv errors as 422, and a byte-order mark before a quoted header."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from dataclasses import asdict
from pathlib import Path

import pytest

from axiom import db as db_module
from axiom import store
from axiom.db import SCHEMA_VERSION, Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.imports import batches
from axiom.imports.csv_reader import CsvProblem, normalize_text, read_csv
from axiom.imports.mapping import Mapping

FIXTURES = Path(__file__).parent / "fixtures"

MAPPING = Mapping(
    case_key="case",
    currency="CAD",
    quantity="qty",
    unit_price="price",
    activity="activity",
)

#: One record (C2) spans physical lines 3-5; the third record is on line 6.
MULTILINE = (
    "case,activity,qty,price,note\n"
    "C1,open,1,2.00,plain\n"
    'C2,open,2,3.00,"first line\n'
    "second line\n"
    'third line"\n'
    "C3,open,3,4.00,plain\n"
)


def make_db(tmp_path: Path, name: str = "round6.db") -> tuple[Database, str]:
    database = Database(tmp_path / name)
    database.initialize()
    created = store.create_blueprint(
        database, title="Round 6", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    return database, created["blueprint"]["id"]


def commit(database, blueprint_id: str, text: str, mapping: Mapping = MAPPING) -> dict:
    preview = batches.preview_import(database, blueprint_id, text, mapping)
    return batches.commit_import(
        database, blueprint_id, text, mapping, preview["preview_fingerprint"]
    )


def v30_database(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(path)
    connection.executescript((FIXTURES / "schema_v1.sql").read_text(encoding="utf-8"))
    connection.close()
    connection = db_module.connect(path)
    for step in range(2, 31):
        db_module.apply_migration(
            connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
        )
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 30
    return connection


def legacy_import(
    connection, import_id: str, text: str, mapping: Mapping, events: list[tuple[str, str, str]]
) -> None:
    """One import as schema 30 stored it: events carry only the locator TEXT, which
    counted records ("line 3" is the second record), and no line range or instant.
    `events` is (case_key, row_locator, raw timestamp)."""
    source_id = f"src_{import_id}"
    connection.execute(
        """INSERT INTO sources(id,blueprint_id,source_key,version,title,source_type,captured_at,
                               source_text,sha256,share_scope)
           VALUES(?,?,?,?,?,?,?,?,?,?)""",
        (source_id, "bp", f"import_{import_id}", 1, "Imported file", "csv", "2026-01-01T00:00:00Z",
         text, "0" * 64, "private"),
    )
    connection.execute(
        """INSERT INTO imports(id,blueprint_id,fingerprint,mapping_json,source_id,status,
                               rows_total,rows_imported,rows_excluded,rows_quarantined,
                               cases,units,value_minor,currency,share_scope)
           VALUES(?,?,?,?,?, 'committed', 3,3,0,0,3,6,0,'CAD','private')""",
        (import_id, "bp", hashlib.sha256(import_id.encode()).hexdigest(), json.dumps(asdict(mapping), sort_keys=True), source_id),
    )
    for case_key, locator, raw in events:
        connection.execute(
            """INSERT INTO case_events(id,blueprint_id,import_id,case_key,event_identity,activity,
                                       recorded_at,lifecycle,role,row_locator,ordering)
               VALUES(?,?,?,?,?,?,?,?,NULL,?,'unknown')""",
            (f"evt_{import_id}_{case_key}", "bp", import_id, case_key, f"id_{case_key}", "open",
             raw or None, "observed", locator),
        )


# ------------------------------------------------------------------- R6-1


def test_a_v30_event_after_a_multiline_field_is_given_its_physical_lines_on_open(tmp_path):
    path = tmp_path / "v30.db"
    connection = v30_database(path)
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    # Schema 30 numbered RECORDS: C1 "line 2", C2 "line 3", C3 "line 4" (really line 6).
    legacy_import(
        connection, "imp_a", MULTILINE, MAPPING,
        [("C1", "line 2", ""), ("C2", "line 3", ""), ("C3", "line 4", "")],
    )
    connection.close()
    database = Database(path)
    database.initialize()
    assert SCHEMA_VERSION == 33
    with database.connection() as read:
        assert read.execute(
            "SELECT line_start, line_end, record_ordinal FROM case_events WHERE case_key='C3'"
        ).fetchone()[:] == (None, None, None)

    events = {
        key: store.trace_for_case(database, "bp", key)["events"][0] for key in ("C1", "C2", "C3")
    }
    assert [(e["line_start"], e["line_end"], e["record_ordinal"]) for e in events.values()] == [
        (2, 2, 1), (3, 5, 2), (6, 6, 3),
    ]
    assert {e["line_basis"] for e in events.values()} == {"physical"}
    # The recovered range is the whole record in the stored source.
    lines = MULTILINE.split("\n")
    assert "\n".join(lines[events["C2"]["line_start"] - 1 : events["C2"]["line_end"]]).endswith(
        'third line"'
    )
    # Persisted: the next open reads the columns, not the file.
    with database.connection() as read:
        assert read.execute(
            "SELECT line_start, line_end, record_ordinal FROM case_events WHERE case_key='C3'"
        ).fetchone()[:] == (6, 6, 3)


def test_a_v30_event_whose_source_no_longer_matches_says_it_is_a_record_count(tmp_path):
    path = tmp_path / "v30b.db"
    connection = v30_database(path)
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    # The stored text has a different case on that record: the match is refused, not guessed.
    legacy_import(
        connection, "imp_b", MULTILINE.replace("C3,open", "C9,open"), MAPPING,
        [("C3", "line 4", ""), ("C1", "line 2", ""), ("C2", "line 40", "")],
    )
    connection.close()
    database = Database(path)
    database.initialize()
    unmatched = store.trace_for_case(database, "bp", "C3")["events"][0]
    assert (unmatched["line_start"], unmatched["line_basis"]) == (None, "record_count")
    assert unmatched["row_locator"] == "line 4"
    # An event of the same import that DOES match is still recovered.
    assert store.trace_for_case(database, "bp", "C1")["events"][0]["line_basis"] == "physical"
    # A locator that names a record the file does not have stays a record count.
    assert store.trace_for_case(database, "bp", "C2")["events"][0]["line_basis"] == "record_count"


def test_a_new_event_stores_its_range_and_needs_no_backfill(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    commit(database, blueprint_id, MULTILINE)
    event = store.trace_for_case(database, blueprint_id, "C3")["events"][0]
    assert (event["line_start"], event["line_basis"]) == (6, "physical")


# ------------------------------------------------------------------- R6-2

DMY = Mapping(
    case_key="case",
    currency="CAD",
    quantity="qty",
    unit_price="price",
    activity="activity",
    timestamp="at",
    time_format="%d/%m/%Y",
    time_zone="+00:00",
)


def dmy_file() -> str:
    """One case, twelve events: dates written day/month/year across a month boundary, so
    the raw text order (`10/02/2026` < `9/01/2026`... ) is not the time order, and the
    file has more than ten lines so "line 10" < "line 2" as text."""
    rows = [
        ("a_late", "10/02/2026"),
        ("b_early", "30/01/2026"),
        ("c", "31/01/2026"),
        ("d", "01/02/2026"),
        ("e", "09/02/2026"),
        ("f", "11/02/2026"),
        ("g", "02/02/2026"),
        ("h", "03/02/2026"),
        ("i", "04/02/2026"),
        ("j", "05/02/2026"),
        ("k", "06/02/2026"),
        ("l", "07/02/2026"),
    ]
    return "case,activity,qty,price,at\n" + "".join(
        f"C1,{activity},1,1.00,{when}\n" for activity, when in rows
    )


EXPECTED_DMY_ORDER = ["b_early", "c", "d", "g", "h", "i", "j", "k", "l", "e", "a_late", "f"]


def test_the_trace_and_the_edges_follow_the_parsed_instant_not_the_raw_text(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    receipt = commit(database, blueprint_id, dmy_file(), DMY)
    trace = store.trace_for_case(database, blueprint_id, "C1")
    assert trace["ordering"] == "known"
    assert [event["activity"] for event in trace["events"]] == EXPECTED_DMY_ORDER
    # The instant is STORED with the event (not only recomputed on read): 30/01/2026 UTC.
    with database.connection() as read:
        stored = dict(
            read.execute("SELECT activity, recorded_instant FROM case_events").fetchall()
        )
    assert stored["b_early"] == 1_769_731_200 * 1_000_000
    assert None not in stored.values()

    evidence = store.sequence_evidence(database, blueprint_id, receipt["id"])
    edges = [(edge["from"], edge["to"]) for edge in evidence["edges"]]
    assert sorted(edges) == sorted(zip(EXPECTED_DMY_ORDER, EXPECTED_DMY_ORDER[1:]))


def test_an_event_stored_before_the_instant_column_is_ordered_from_its_mapping(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    receipt = commit(database, blueprint_id, dmy_file(), DMY)
    with database.write() as connection:  # what a schema-31 row looks like
        connection.execute("UPDATE case_events SET recorded_instant=NULL")
    trace = store.trace_for_case(database, blueprint_id, "C1")
    assert [event["activity"] for event in trace["events"]] == EXPECTED_DMY_ORDER
    evidence = store.sequence_evidence(database, blueprint_id, receipt["id"])
    assert len(evidence["edges"]) == 11


def test_ties_fall_back_to_the_record_ordinal_not_the_locator_text(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    rows = "".join(f"C1,step{n:02d},1,1.00,01/02/2026\n" for n in range(1, 13))
    commit(database, blueprint_id, "case,activity,qty,price,at\n" + rows, DMY)
    trace = store.trace_for_case(database, blueprint_id, "C1")
    assert trace["ordering"] == "tie"
    assert [event["activity"] for event in trace["events"]] == [f"step{n:02d}" for n in range(1, 13)]


def test_migration_032_adds_one_nullable_instant_column_and_keeps_old_rows(tmp_path):
    path = tmp_path / "v31.db"
    connection = v30_database(path)
    db_module.apply_migration(
        connection, 31, db_module.migration_script(31).read_text(encoding="utf-8")
    )
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    legacy_import(connection, "imp_c", MULTILINE, MAPPING, [("C1", "line 2", "")])
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 31
    connection.close()
    db_module.initialize(path)
    with Database(path).connection() as read:
        assert read.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 33
        columns = {row[1]: row for row in read.execute("PRAGMA table_info(case_events)")}
        assert columns["recorded_instant"][2] == "INTEGER" and columns["recorded_instant"][3] == 0
        assert read.execute("SELECT recorded_instant FROM case_events").fetchone()[0] is None


# ------------------------------------------------------------------- R6-3 / R6-4


def test_a_lone_carriage_return_file_is_read_as_lines_and_counted_like_the_web(tmp_path):
    text = "case,activity,qty,price\rC1,open,1,2.00\rC2,open,2,3.00\r"
    header, rows = read_csv(text)
    assert header == ["case", "activity", "qty", "price"]
    assert [(r.line, r.record, r.row["case"]) for r in rows] == [(2, 1, "C1"), (3, 2, "C2")]
    # `\r\n` is still one break, and the normalization is the text the parser reads.
    assert normalize_text("a\r\nb\rc\n") == "a\r\nb\nc\n"
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, text, MAPPING)
    assert preview["totals"]["imported"] == 2


def test_an_oversized_cell_is_a_422_that_names_the_cause_not_a_500(tmp_path):
    giant = '"' + "x" * 200_000 + '"'
    text = f"case,activity,qty,price,note\nC1,open,1,2.00,{giant}\n"
    with pytest.raises(CsvProblem, match="longer than 131,072 characters"):
        read_csv(text)
    database, blueprint_id = make_db(tmp_path)
    with pytest.raises(ApiProblem) as refused:
        batches.preview_import(database, blueprint_id, text, MAPPING)
    assert (refused.value.status, refused.value.code) == (422, "invalid_import")
    assert "longer than" in refused.value.message and "line 2" in refused.value.message


def test_an_oversized_header_cell_is_also_a_named_422():
    with pytest.raises(CsvProblem, match="longer than"):
        read_csv("case," + "h" * 200_000 + "\nC1,x\n")


def test_a_byte_order_mark_before_a_quoted_header_is_dropped(tmp_path):
    text = '﻿"case","activity","qty","price"\nC1,open,1,2.00\n'
    header, rows = read_csv(text)
    assert header == ["case", "activity", "qty", "price"]
    assert rows[0].line == 2
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, text, MAPPING)
    assert preview["totals"]["imported"] == 1


# ------------------------------------------------------------------- self-audit


def test_a_shifted_record_makes_no_event_under_a_fragment_of_its_case_key(tmp_path):
    """`Smith, J` unquoted splits into two cells, shifting every later cell by one.
    The record is quarantined; it must not also appear as an event for case `Smith`."""
    database, blueprint_id = make_db(tmp_path)
    text = "case,activity,qty,price\nC1,open,1,2.00\nSmith, J,open,1,2.00\n"
    receipt = commit(database, blueprint_id, text)
    assert receipt["totals"]["quarantined"] == 1
    assert store.trace_for_case(database, blueprint_id, "Smith")["events"] == []
    assert len(store.trace_for_case(database, blueprint_id, "C1")["events"]) == 1


def test_a_case_in_two_imports_reports_its_least_certain_ordering(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    ordered = "case,activity,qty,price,at\nC1,a,1,1.00,01/02/2026\nC1,b,1,1.00,02/02/2026\n"
    unordered = "case,activity,qty,price,at\nC1,c,1,1.00,\nC1,d,1,1.00,03/02/2026\n"
    commit(database, blueprint_id, ordered, DMY)
    commit(database, blueprint_id, unordered, DMY)
    trace = store.trace_for_case(database, blueprint_id, "C1")
    assert len(trace["events"]) == 4
    assert trace["ordering"] == "unknown"
