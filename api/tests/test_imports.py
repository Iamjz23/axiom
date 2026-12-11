"""Import preview, normalization and the idempotent batch receipt.

The fixture reproduces the shape of the published UCI basket for invoice 536365:
seven lines, forty units, GBP 139.12. The line items here are synthetic; the
original workbook is not in this workspace, so the real-file check stays an
external limit recorded in the delivery notes.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from axiom.db import SCHEMA_VERSION, initialize
from axiom.imports.mapping import Mapping
from axiom.imports import batches

FIXTURE = Path(__file__).resolve().parents[2] / "fixtures/imports/online-retail-536365.csv"
TEXT = FIXTURE.read_text(encoding="utf-8")

MAPPING = Mapping(
    case_key="InvoiceNo",
    currency="GBP",
    quantity="Quantity",
    unit_price="UnitPrice",
    timestamp="InvoiceDate",
    time_format="%Y-%m-%d %H:%M",
)


def open_db(tmp_path: Path):
    from axiom.db import Database

    database = Database(tmp_path / "imports.db")
    database.initialize()
    return database


def create_blueprint(database) -> str:
    from axiom.graph import GraphIn
    from axiom import store

    created = store.create_blueprint(
        database,
        title="UCI invoice check",
        mode="business",
        graph=GraphIn(nodes=[], edges=[]),
    )
    return created["blueprint"]["id"]


def test_preview_reports_one_invoice_seven_lines_forty_units(tmp_path):
    database = open_db(tmp_path)
    blueprint_id = create_blueprint(database)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)

    basket = next(case for case in preview["cases"] if case["key"] == "536365")
    assert basket["lines"] == 7
    assert basket["units"] == 40
    assert basket["value_minor"] == 13912
    assert preview["cohort"]["currency"] == "GBP"
    assert preview["totals"]["rows"] == 11
    assert preview["totals"]["imported"] == 9
    assert preview["totals"]["excluded"] == 1
    assert preview["totals"]["cancellations"] == 1
    assert preview["cohort"]["cases"] == 2
    assert preview["cohort"]["cancellation_cases"] == 1
    # A preview writes nothing.
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM imports").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM sources").fetchone()[0] == 0


def test_a_missing_case_key_is_quarantined_with_its_row_number(tmp_path):
    database = open_db(tmp_path)
    blueprint_id = create_blueprint(database)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    problem = next(item for item in preview["problems"] if item["code"] == "missing_case_key")
    # The header is line 1, so the twelfth line is the row with no invoice id.
    assert problem["row"] == 12
    assert "case key" in problem["reason"]


def test_a_negative_quantity_is_a_cancellation_not_a_negative_sale(tmp_path):
    database = open_db(tmp_path)
    blueprint_id = create_blueprint(database)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    assert preview["cohort"]["units"] == 43
    assert preview["totals"]["cancellations"] == 1
    assert any("cancellations" in warning for warning in preview["warnings"])


def test_a_timestamp_without_a_zone_policy_is_flagged(tmp_path):
    database = open_db(tmp_path)
    blueprint_id = create_blueprint(database)
    without_zone = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    assert any("without a zone" in warning for warning in without_zone["warnings"])

    zoned = Mapping(**{**MAPPING.__dict__, "time_zone": "-05:00"})
    with_zone = batches.preview_import(database, blueprint_id, TEXT, zoned)
    assert not any("without a zone" in warning for warning in with_zone["warnings"])

    broken = TEXT.replace("2026-12-06 09:15", "6 December 2026", 1)
    preview = batches.preview_import(database, blueprint_id, broken, MAPPING)
    assert preview["totals"]["quarantined"] == 1
    assert any(problem["code"] == "bad_timestamp" for problem in preview["problems"])


def test_accept_commits_one_receipt_and_an_identical_retry_replays_it(tmp_path):
    database = open_db(tmp_path)
    blueprint_id = create_blueprint(database)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    receipt = batches.commit_import(
        database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"]
    )
    assert receipt["status"] == "committed"
    assert receipt["cohort"]["cases"] == 2
    assert receipt["source_id"].startswith("src_")
    assert receipt["replayed"] is False

    again = batches.commit_import(
        database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"]
    )
    assert again["id"] == receipt["id"]
    assert again["replayed"] is True
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM imports").fetchone()[0] == 1
        source = connection.execute(
            "SELECT * FROM sources WHERE id=?", (receipt["source_id"],)
        ).fetchone()
    # The operator's file defaults to local use.
    assert source["share_scope"] == "private"
    # No branch was mutated by the import.
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM branches").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM field_logs").fetchone()[0] == 0


def test_a_changed_mapping_is_a_separate_reviewable_receipt(tmp_path):
    database = open_db(tmp_path)
    blueprint_id = create_blueprint(database)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    other = Mapping(**{**MAPPING.__dict__, "case_key": "StockCode"})
    other_preview = batches.preview_import(database, blueprint_id, TEXT, other)
    assert other_preview["preview_fingerprint"] != preview["preview_fingerprint"]

    # Accepting with the mapping that was not previewed is refused, not guessed.
    import pytest
    from axiom.errors import ApiProblem

    with pytest.raises(ApiProblem) as error:
        batches.commit_import(database, blueprint_id, TEXT, other, preview["preview_fingerprint"])
    assert error.value.status == 409

    first = batches.commit_import(
        database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"]
    )
    second = batches.commit_import(
        database, blueprint_id, TEXT, other, other_preview["preview_fingerprint"]
    )
    assert first["id"] != second["id"]
    assert second["cohort"]["cases"] != first["cohort"]["cases"]


def test_an_unsupported_currency_stays_in_the_source_layer(tmp_path):
    database = open_db(tmp_path)
    blueprint_id = create_blueprint(database)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    assert any("GBP" in warning and "preserved" in warning for warning in preview["warnings"])


def test_a_released_version_one_database_migrates_and_keeps_its_rows(tmp_path):
    """Build a real v1 database from the released schema, then upgrade it.

    The point is preservation, not a table existence check: a notebook upgraded
    from the shipped schema must keep its branch bytes, its source hash and its
    observation, and must accept the new durable entities immediately.
    """
    import hashlib
    import json as jsonlib
    import sqlite3

    from axiom import store
    from axiom.db import SCHEMA_VERSION, Database
    from axiom.graph import GraphIn

    v1 = (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    path = tmp_path / "released-v1.db"
    connection = sqlite3.connect(path)
    connection.executescript(v1)
    graph = {
        "schema_version": 1,
        "nodes": [
            {
                "id": "demand",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "demand", "title": "Packets", "requestedUnits": 4},
            }
        ],
        "edges": [],
    }
    graph_json = jsonlib.dumps(graph, separators=(",", ":"))
    connection.execute(
        "INSERT INTO blueprints(id,title,mode) VALUES('bp_v1','Old notebook','business')"
    )
    connection.execute(
        "INSERT INTO branches(id,blueprint_id,name,rev,graph_json) VALUES('br_v1','bp_v1','Baseline',0,?)",
        (graph_json,),
    )
    text = "The reviewer signs the packet before it leaves."
    connection.execute(
        """INSERT INTO sources(id,blueprint_id,source_key,version,title,author,source_type,
                               captured_at,as_of,url,source_text,sha256,share_scope)
           VALUES('src_v1','bp_v1','key_v1',1,'Policy',NULL,'pasted','2026-12-01',NULL,NULL,?,?, 'private')""",
        (text, hashlib.sha256(text.encode("utf-8")).hexdigest()),
    )
    connection.execute(
        """INSERT INTO field_logs(id,blueprint_id,branch_id,branch_rev,node_id,input_key,
                                  source_id,observed_at,contact_role,question_id,source_type,
                                  sample_scope,observation,value_text,unit,verdict,share_scope)
           VALUES('log_v1','bp_v1','br_v1',0,'demand','requestedUnits','src_v1','2026-12-02',
                  NULL,NULL,'operator_report','one week','Four packets arrived.', '4','orders',
                  'supported','private')"""
    )
    connection.commit()
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 1
    connection.close()

    database = Database(path)
    database.initialize()
    with database.connection() as upgraded:
        assert upgraded.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        # Every released row survives byte for byte.
        assert upgraded.execute("SELECT graph_json FROM branches WHERE id='br_v1'").fetchone()[0] == graph_json
        assert upgraded.execute("SELECT sha256 FROM sources WHERE id='src_v1'").fetchone()[0] == hashlib.sha256(
            text.encode("utf-8")
        ).hexdigest()
        log = upgraded.execute("SELECT value_text, unit, observed_at FROM field_logs WHERE id='log_v1'").fetchone()
        assert tuple(log) == ("4", "orders", "2026-12-02")
        assert upgraded.execute("SELECT title FROM blueprints WHERE id='bp_v1'").fetchone()[0] == "Old notebook"
        for table in ("imports", "decision_runs", "trials"):
            assert upgraded.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?", (table,)
            ).fetchone()[0] == 1

    # The upgraded database accepts the new entities straight away.
    child = store.fork_branch(database, "br_v1", child_id="br_v1_child", name="Fork", base_rev=0)
    run = store.create_decision_run(
        database,
        "bp_v1",
        baseline_branch_id="br_v1",
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="weekly_contribution_delta",
        engine_version="serial-week/1",
        output={"verdict": "check_first"},
        legacy_unchecked=True,
    )
    # Schema 5: a run written after the upgrade carries both canonical
    # snapshots and a fingerprint, not just the two revision numbers.
    assert run["baseline_snapshot"] == graph
    assert run["candidate_snapshot"] == graph
    assert run["policy_version"] == store.POLICY_VERSION
    assert len(run["input_fingerprint"]) == 64
    trial = store.create_trial(
        database,
        "bp_v1",
        {
            "decision_run_id": run["id"],
            "basis": "operator_replay",
            "owner_role": "Reviewer",
            "question": "Does the packet leave without a signature?",
            "eligible": "Packets in one week",
            "excluded": "",
            "sample_rule": "Next consecutive packets",
            "prediction": "Fewer unsigned packets",
            "rival": "The signature was simply logged late",
            "measures": ["unsigned_packets"],
            "stop_if": "Any unsigned packet leaves",
        },
    )
    assert trial["decision_run_id"] == run["id"]
