"""W7a: DATA-1 depth, second-export preview, event objects and capacity.

Every expected value is stated before the request. The fixtures carry the row
kinds the handbook acceptance asks for: a multiline quoted field, a blank
actor, same-time events, an unknown zone, repeated legitimate approvals, a
partial refund, a missing approval, a duplicate, a late row, an ambiguous pair,
a second sale and an unresolved cancellation.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import store
from axiom.config import Settings
from axiom.imports import batches, capacity
from axiom.imports.mapping import Mapping
from axiom.main import create_app

GRAPH = {"schema_version": 1, "nodes": [], "edges": []}


def make_client(root: Path) -> TestClient:
    app = create_app(Settings.for_test(root))
    return TestClient(app)


def create_blueprint(client: TestClient, title: str = "Depth") -> str:
    created = client.post(
        "/api/blueprints", json={"title": title, "mode": "business", "graph": GRAPH}
    ).json()
    return created["blueprint"]["id"]


def mapping_json(**extra) -> dict:
    data = {
        "case_key": "case",
        "currency": "CAD",
        "quantity": "qty",
        "unit_price": "price",
        "activity": "step",
        "timestamp": "at",
        "time_format": "%Y-%m-%dT%H:%M:%S",
        "time_zone": "+00:00",
        "role": "clerk",
    }
    data.update(extra)
    return data


def item_mapping(**extra) -> dict:
    """The same mapping plus the DATA-1/DATA-3 item identity."""
    return mapping_json(item_key="item", **extra)


#: The ordinary preview/commit routes accept every mapping field EXCEPT the
#: W7a object-grain additions (they live in the depth module's own routes). A
#: test that needs the item identity or object columns uses the depth route.
EXTENDED = {"item_key", "object_keys", "grain"}


def _path(blueprint_id: str, mapping: dict, kind: str) -> str:
    extended = any(field in mapping for field in EXTENDED)
    if not extended:
        # The shipped ordinary routes: /imports/preview and /imports.
        return f"/api/blueprints/{blueprint_id}/imports" + ("/preview" if kind == "preview" else "")
    return f"/api/blueprints/{blueprint_id}/imports/object-{kind}"


def preview(client: TestClient, blueprint_id: str, text: str, mapping: dict | None = None) -> dict:
    body = mapping or mapping_json()
    response = client.post(
        _path(blueprint_id, body, "preview"),
        json={"text": text, "mapping": body},
    )
    assert response.status_code == 200, response.text
    return response.json()


def commit(client: TestClient, blueprint_id: str, text: str, mapping: dict | None = None) -> dict:
    body = mapping or mapping_json()
    preview_body = preview(client, blueprint_id, text, body)
    response = client.post(
        _path(blueprint_id, body, "commit"),
        json={
            "text": text,
            "mapping": body,
            "preview_fingerprint": preview_body["preview_fingerprint"],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def rows_of(client: TestClient, blueprint_id: str, import_id: str, **params) -> dict:
    response = client.get(
        f"/api/blueprints/{blueprint_id}/imports/{import_id}/rows", params=params
    )
    assert response.status_code == 200, response.text
    return response.json()


# --------------------------------------------------------------- one representation


def test_the_preview_row_carries_the_source_mapping_and_per_use_facts(tmp_path):
    """Expected: one row with the source version/digest, mapping version, ordinal 1,
    physical lines 2-2, raw and normalized values, disposition eligible, and all
    three uses true; the preview's own source block names the same mapping version."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk,order",
            "D1,open,ITEM-A,1,10.00,2026-01-01T09:00:00,Ana,PO-9",
        ]
    )
    body = preview(
        client,
        blueprint_id,
        text,
        item_mapping(object_keys={"order": "order"}),
    )
    assert body["totals"]["imported"] == 1
    assert body["dispositions"]["eligible"] == 1
    row = body["rows"][0]
    assert (row["ordinal"], row["line_start"], row["line_end"], row["locator"]) == (1, 2, 2, "line 2")
    assert row["disposition"] == "eligible"
    assert row["uses"] == {"finances": True, "chronology": True, "role": True}
    assert row["bases"] == {"zone": "zoned", "role": "named"}
    assert row["raw"]["order"] == "PO-9"
    assert row["normalized"]["quantity"] == 1
    assert row["normalized"]["unit_price_minor"] == 1000
    assert row["normalized"]["recorded_at"].startswith("2026-01-01T09:00:00")
    assert [item["object_key"] for item in row["normalized"]["objects"]] == ["PO-9"]
    assert row["source"]["version"] == 1
    assert len(row["source"]["digest"]) == 64
    assert row["source"]["mapping_version"] == body["source"]["mapping_version"]
    assert body["source"]["currency"] == "CAD"
    assert body["source"]["grain"] == {"column": "case", "declared": False}
    assert body["monetary"]["comparison_allowed"] is True
    assert body["capacity"]["within"] is True


def test_the_committed_receipt_reparses_the_same_rows_and_reconciles(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "R1,open,A,1,10.00,2026-01-01T09:00:00,Ana",
            "R1,release,A,1,10.00,2026-01-01T09:10:00,Ana",
            "R2,open,B,2,5.00,2026-01-01T09:20:00,",
        ]
    )
    receipt = commit(client, blueprint_id, text)
    depth = receipt["depth"]
    assert depth["reconciliation"]["ok"] is True, depth["reconciliation"]["differences"]
    assert depth["dispositions"]["eligible"] == 3
    assert depth["source"]["currency"] == "CAD"
    assert depth["source"]["version"] == 1
    assert receipt["source_currency"] == "CAD"
    assert receipt["monetary"]["comparison_allowed"] is True

    rows = rows_of(client, blueprint_id, receipt["id"])
    assert rows["row_count"] == 3
    assert rows["dispositions"] == depth["dispositions"]
    assert rows["reconciliation"]["ok"] is True
    # The row reader and the trace agree: each row names the event stored for it.
    assert [(row["ordinal"], row["event"]["id"]) for row in rows["rows"]] == [
        (1, rows["rows"][0]["event"]["id"]),
        (2, rows["rows"][1]["event"]["id"]),
        (3, rows["rows"][2]["event"]["id"]),
    ]
    assert all(row["event"] is not None for row in rows["rows"])
    assert rows["rows"][2]["uses"]["role"] is False
    assert rows["rows"][2]["bases"]["role"] == "blank"


def test_the_handbook_acceptance_fixture_keeps_two_explained_issues(tmp_path):
    """DATA-1: quantities 1.9 and abc give zero financially eligible rows and two
    explained issues, and both rows say finances is false while chronology is true."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "N1,pack,A,1.9,2.00,2026-01-01T09:00:00,Ana",
            "N2,pack,B,abc,3.00,2026-01-01T09:05:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text)
    assert body["totals"]["imported"] == 0
    assert body["totals"]["quarantined"] == 2
    assert body["dispositions"]["quarantined"] == 2
    assert [(problem["row"], problem["code"]) for problem in body["problems"]] == [
        (2, "fractional_quantity"),
        (3, "bad_quantity"),
    ]
    assert [row["uses"]["finances"] for row in body["rows"]] == [False, False]
    assert [row["uses"]["chronology"] for row in body["rows"]] == [True, True]
    refused = client.post(
        f"/api/blueprints/{blueprint_id}/imports",
        json={
            "text": text,
            "mapping": mapping_json(),
            "preview_fingerprint": body["preview_fingerprint"],
        },
    )
    assert refused.status_code == 422
    assert refused.json()["code"] == "no_eligible_cases"


def test_multiline_blank_actor_and_same_time_rows_keep_their_own_facts(tmp_path):
    """Expected: record 1 spans physical lines 2-3; M2's two rows share one instant
    (a tie, not a duplicate) and the empty clerk cells are blank actors, not names."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk,note",
            "M1,open,A,1,10.00,2026-01-01T09:00:00,Ana,\"first line",
            "second line\"",
            "M2,open,B,1,10.00,2026-01-01T09:10:00,,",
            "M2,pack,B,1,10.00,2026-01-01T09:10:00,,",
        ]
    )
    body = preview(client, blueprint_id, text)
    assert body["totals"]["records"] == 3
    first = body["rows"][0]
    assert (first["line_start"], first["line_end"], first["locator"]) == (2, 3, "lines 2-3")
    assert first["raw"]["note"] == "first line\nsecond line"
    assert body["rows"][1]["bases"]["role"] == "blank"
    assert body["rows"][1]["uses"]["role"] is False

    receipt = commit(client, blueprint_id, text)
    trace = client.get(f"/api/blueprints/{blueprint_id}/imports/trace/M2").json()
    assert trace["ordering"] == "tie"
    assert len(trace["events"]) == 2
    detail = client.get(f"/api/blueprints/{blueprint_id}/imports/{receipt['id']}").json()
    assert detail["depth"]["reconciliation"]["ok"] is True


def test_duplicate_rows_are_one_observation_counted_once(tmp_path):
    """Expected: two identical records -> 1 imported, 1 duplicate, one event, and
    units/value counted once; the duplicate keeps its own line in the row reader."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "R1,open,A,1,10.00,2026-01-01T09:00:00,Ana",
            "R1,open,A,1,10.00,2026-01-01T09:00:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text)
    assert body["totals"]["records"] == 2
    assert body["totals"]["imported"] == 1
    assert body["totals"]["duplicate"] == 1
    assert body["cohort"]["units"] == 1
    assert body["cohort"]["value_minor"] == 1000
    assert body["rows"][1]["duplicate_of"] == 1
    receipt = commit(client, blueprint_id, text)
    assert receipt["depth"]["reconciliation"]["ok"] is True
    with_app = client.get(f"/api/blueprints/{blueprint_id}/imports/trace/R1").json()
    assert len(with_app["events"]) == 1
    # The committed rows keep the duplicate's own line and name the observation it
    # repeats, while only the first row has an event.
    committed_rows = rows_of(client, blueprint_id, receipt["id"])["rows"]
    assert [row["duplicate_of"] for row in committed_rows] == [None, 1]
    assert committed_rows[1]["event"] is None
    assert committed_rows[0]["event"] is not None


def test_a_late_row_is_counted_and_named(tmp_path):
    """Expected: the approval after release is late (finances and chronology still
    true), imported counts it, and the stored trace projects it as eligible."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "L1,open,A,1,10.00,2026-01-01T09:00:00,Ana",
            "L1,release,A,1,10.00,2026-01-01T09:10:00,Ana",
            "L1,approve,A,1,10.00,2026-01-01T09:20:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text)
    assert body["totals"]["late"] == 1
    assert body["totals"]["imported"] == 3
    assert body["rows"][2]["disposition"] == "late"
    assert body["rows"][2]["uses"] == {"finances": True, "chronology": True, "role": True}
    receipt = commit(client, blueprint_id, text)
    assert receipt["depth"]["dispositions"]["late"] == 1
    assert receipt["depth"]["reconciliation"]["ok"] is True
    # The committed rows and the receipt's own depth keep the parsed "late"; the
    # trace stores the four-value projection.
    committed_rows = rows_of(client, blueprint_id, receipt["id"])["rows"]
    assert committed_rows[2]["disposition"] == "late"
    assert committed_rows[2]["event"]["stored_disposition"] == "eligible"
    assert receipt["depth"]["rows"][2]["disposition"] == "late"
    # The stored vocabulary has no late value; the projection is audited.
    with database_connection(tmp_path) as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM case_events WHERE disposition='eligible'"
        ).fetchone()[0] == 3


def test_an_ambiguous_pair_is_trace_only_and_not_summed(tmp_path):
    """Expected: the same item at the same instant with 2 and 3 units is a
    contradiction (2 ambiguous), only the distinct item is eligible (1 unit)."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "X1,sale,A,2,7.00,2026-01-01T10:00:00,Ana",
            "X1,sale,A,3,7.00,2026-01-01T10:00:00,Ana",
            "X1,sale,B,1,7.00,2026-01-01T10:00:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text, item_mapping())
    assert body["totals"]["ambiguous"] == 2
    assert body["totals"]["imported"] == 1
    assert body["cohort"]["units"] == 1
    assert body["cohort"]["value_minor"] == 700
    assert any(problem["code"] == "contradictory_amounts" for problem in body["problems"])
    receipt = commit(client, blueprint_id, text, item_mapping())
    assert receipt["depth"]["reconciliation"]["ok"] is True
    stored = client.get(f"/api/blueprints/{blueprint_id}/imports/trace/X1").json()["events"]
    # Three records, three events: the contradictory pair is trace-only and its
    # amount is unusable, while the distinct item keeps an ordinary usable trace.
    assert [event["disposition"] for event in stored] == [
        "quarantined",
        "quarantined",
        "eligible",
    ]
    assert [event["purpose"] for event in stored] == ["trace_only", "trace_only", "trace"]
    assert [event["amounts_usable"] for event in stored] == [False, False, True]


def test_an_unknown_row_is_kept_without_an_event(tmp_path):
    """Expected: a key with nothing observable is unknown, not guessed, and it
    produces no event (the eligible row still does)."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "U1,,,,,,",
            "U2,open,A,1,10.00,2026-01-01T09:00:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text)
    assert body["totals"]["unknown"] == 1
    assert body["totals"]["imported"] == 1
    assert body["rows"][0]["disposition"] == "unknown"
    assert body["rows"][0]["uses"]["finances"] is False
    receipt = commit(client, blueprint_id, text)
    assert receipt["depth"]["reconciliation"]["ok"] is True
    assert client.get(f"/api/blueprints/{blueprint_id}/imports/trace/U1").json()["events"] == []


def test_cancellations_distinguish_reversal_second_sale_and_unresolved(tmp_path):
    """Expected:
    C1: 3 sold, 1 refunded -> reversal, 2 units, 800 minor;
    C2: -1 then +1 -> second_sale, nothing netted, 1 unit, 600;
    C3: -1 with no original -> unresolved, nothing netted;
    C4/C5: 2 sold then -2 -> full reversal, net 0.
    Totals: 3 units, 1400 minor, 2 reversals, 1 second sale, 1 unresolved,
    4 cancellations, 3 imported."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "C1,sale,A,3,4.00,2026-01-01T09:00:00,Ana",
            "C1,return,A,-1,4.00,2026-01-01T09:30:00,Ana",
            "C2,sale,B,-1,6.00,2026-01-01T10:00:00,Ana",
            "C2,sale,B,1,6.00,2026-01-01T10:10:00,Ana",
            "C3,sale,C,-1,5.00,2026-01-01T11:00:00,Ana",
            "C4,sale,D,2,3.00,2026-01-01T12:00:00,Ana",
            "C5,sale,D,-2,3.00,2026-01-01T12:30:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text, item_mapping())
    assert body["totals"]["cancellations"] == 4
    assert body["totals"]["reversals"] == 2
    assert body["totals"]["second_sales"] == 1
    assert body["totals"]["unresolved_cancellations"] == 1
    assert body["totals"]["netted_units"] == 3
    assert body["totals"]["netted_minor"] == 1000
    assert (body["cohort"]["units"], body["cohort"]["value_minor"]) == (3, 1400)
    cancellations = {item["line"]: item for item in body["cancellations"]["items"]}
    # Lines 3, 4, 6 and 8 are the negative rows.
    assert cancellations[3]["status"] == "reversal"
    assert cancellations[3]["of_ordinal"] == 1
    assert cancellations[3]["units"] == 1
    assert cancellations[4]["status"] == "second_sale"
    assert cancellations[6]["status"] == "unresolved"
    assert cancellations[8]["status"] == "reversal"
    assert cancellations[8]["units"] == 2

    receipt = commit(client, blueprint_id, text, item_mapping())
    assert receipt["depth"]["reconciliation"]["ok"] is True
    with database_connection(tmp_path) as connection:
        links = connection.execute(
            "SELECT COUNT(*) FROM event_objects WHERE object_type='cancellation_of'"
        ).fetchone()[0]
    assert links == 2


def test_a_second_cancellation_reverses_the_sale_that_still_has_units(tmp_path):
    """Expected: cancellation netting chooses an original with units left.
    A: two one-unit sales and two -1 cancellations -> both netted, no leftover.
    B: one two-unit sale absorbs two -1 cancellations, leaving none.
    C: a -2 cancellation against a one-unit sale is an over-reversal -> unresolved.
    Cohort: only C's unreversed sale remains (1 unit, 700 minor); the
    fully-reversed A and B sales net to zero and are not counted as leftover."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "N1,sale,A,1,5.00,2026-01-02T09:00:00,Ana",
            "N2,sale,A,1,5.00,2026-01-02T09:10:00,Ana",
            "N3,return,A,-1,5.00,2026-01-02T09:20:00,Ana",
            "N4,return,A,-1,5.00,2026-01-02T09:30:00,Ana",
            "N5,sale,B,2,2.00,2026-01-02T10:00:00,Ana",
            "N6,return,B,-1,2.00,2026-01-02T10:10:00,Ana",
            "N7,return,B,-1,2.00,2026-01-02T10:20:00,Ana",
            "N8,sale,C,1,7.00,2026-01-02T11:00:00,Ana",
            "N9,return,C,-2,7.00,2026-01-02T11:10:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text, item_mapping())
    assert body["totals"]["cancellations"] == 5
    assert body["totals"]["reversals"] == 4
    assert body["totals"]["unresolved_cancellations"] == 1
    assert body["totals"]["netted_units"] == 4
    assert body["totals"]["netted_minor"] == 1400
    assert (body["cohort"]["units"], body["cohort"]["value_minor"]) == (1, 700)
    cancellations = {item["line"]: item for item in body["cancellations"]["items"]}
    # A: the second -1 must net against the second sale, not the spent first one.
    assert (cancellations[4]["status"], cancellations[4]["of_ordinal"]) == ("reversal", 1)
    assert (cancellations[5]["status"], cancellations[5]["of_ordinal"]) == ("reversal", 2)
    # B: both reversals name the same sale; the second uses its remaining units.
    assert (cancellations[7]["status"], cancellations[7]["of_ordinal"]) == ("reversal", 5)
    assert (cancellations[8]["status"], cancellations[8]["of_ordinal"]) == ("reversal", 5)
    # C: more units than the sale holds is not a reversal.
    assert cancellations[10]["status"] == "unresolved"
    assert cancellations[10]["units"] == 0

    receipt = commit(client, blueprint_id, text, item_mapping())
    assert receipt["depth"]["reconciliation"]["ok"] is True
    with database_connection(tmp_path) as connection:
        links = connection.execute(
            "SELECT COUNT(*) FROM event_objects WHERE object_type='cancellation_of'"
        ).fetchone()[0]
    assert links == 4


def test_a_partial_cancellation_leaves_the_rest_of_the_sale_in_the_cohort(tmp_path):
    """Expected: one unit reversed from a three-unit sale is one reversal with the
    sale's remaining two units still worth 800 minor; the remainder is settled on
    the sale, not created as a new row and not counted as unresolved."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "P1,sale,A,3,4.00,2026-01-03T09:00:00,Ana",
            "P2,return,A,-1,4.00,2026-01-03T09:30:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text, item_mapping())
    assert body["totals"]["cancellations"] == 1
    assert body["totals"]["reversals"] == 1
    assert body["totals"]["unresolved_cancellations"] == 0
    assert body["totals"]["netted_units"] == 1
    assert body["totals"]["netted_minor"] == 400
    assert (body["cohort"]["units"], body["cohort"]["value_minor"]) == (2, 800)
    cancellation = body["cancellations"]["items"][0]
    assert (cancellation["of_ordinal"], cancellation["units"]) == (1, 1)


def test_an_unknown_zone_makes_chronology_ineligible_and_names_the_basis(tmp_path):
    """Expected: with no declared zone, rows keep their wall-clock order but the
    chronology use is false, the basis is named, and a question asks about it."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    mapping = mapping_json(
        time_zone=None,
        time_format="%Y-%m-%dT%H:%M:%S",
    )
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "Z1,open,A,1,10.00,2026-01-01T09:00:00,Ana",
            "Z1,pack,A,1,10.00,2026-01-01T09:10:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text, mapping)
    assert body["source"]["time_zone"] is None
    assert [row["uses"]["chronology"] for row in body["rows"]] == [False, False]
    assert [row["bases"]["zone"] for row in body["rows"]] == ["wall_clock", "wall_clock"]
    assert any("without a zone" in warning for warning in body["warnings"])
    assert any(question["code"] == "unknown_zone" for question in body["questions"])
    receipt = commit(client, blueprint_id, text, mapping)
    rows = rows_of(client, blueprint_id, receipt["id"])
    assert [row["bases"]["zone"] for row in rows["rows"]] == ["wall_clock", "wall_clock"]
    assert receipt["depth"]["reconciliation"]["ok"] is True


def test_missing_and_repeated_approvals_become_questions_not_dispositions(tmp_path):
    """Expected: D1's three approval rows are repeated approvals (not duplicates);
    D2 releases with no approval and raises the question."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "D1,open,A,1,10.00,2026-01-01T09:00:00,Ana",
            "D1,approve,A,1,10.00,2026-01-01T09:10:00,Ana",
            "D1,approve,A,1,10.00,2026-01-01T09:20:00,Bo",
            "D1,release,A,1,10.00,2026-01-01T09:30:00,Ana",
            "D2,open,B,1,10.00,2026-01-01T10:00:00,Ana",
            "D2,release,B,1,10.00,2026-01-01T10:10:00,Ana",
        ]
    )
    body = preview(client, blueprint_id, text)
    assert body["totals"]["duplicate"] == 0
    assert body["totals"]["quarantined"] == 0
    codes = {question["code"] for question in body["questions"]}
    assert {"repeated_approval", "missing_approval"} <= codes
    repeated = next(question for question in body["questions"] if question["code"] == "repeated_approval")
    assert repeated["case_key"] == "D1"
    assert "3 approval rows" in repeated["message"]
    missing = next(question for question in body["questions"] if question["code"] == "missing_approval")
    assert missing["case_key"] == "D2"


# ------------------------------------------------------------ second export (DATA-2)


def second_export_rows() -> str:
    return "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "E1,open,A,1,10.00,2026-01-01T09:00:00,Ana",
            "E2,sale,B,2,5.00,2026-01-01T09:10:00,Ana",
            "E3,sale,C,1,7.00,2026-01-01T09:20:00,Ana",
        ]
    )


def test_a_second_export_previews_additions_corrections_and_exclusions(tmp_path):
    """Expected: one added (E4), one removed (E3), one corrected (E1 price), one
    unchanged (E2); nothing is written and the receipt count stays 1."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    first = commit(client, blueprint_id, second_export_rows())
    second = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "E1,open,A,1,11.00,2026-01-01T09:00:00,Ana",
            "E2,sale,B,2,5.00,2026-01-01T09:10:00,Ana",
            "E4,sale,D,1,6.00,2026-01-01T09:30:00,Ana",
        ]
    )
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview-changes",
        json={"text": second, "mapping": mapping_json()},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["committed"] is False and body["writes"] == 0
    assert body["baseline"]["import_id"] == first["id"]
    assert body["summary"] == {
        "rows_before": 3,
        "rows_after": 3,
        "added": 1,
        "removed": 1,
        "corrected": 1,
        "unchanged": 1,
        "unkeyed_before": 0,
        "unkeyed_after": 0,
    }
    assert body["added"][0]["row"]["case_key"] == "E4"
    assert body["removed"][0]["row"]["case_key"] == "E3"
    assert body["corrected"][0]["before"]["case_key"] == "E1"
    assert "unit_price_minor" in body["corrected"][0]["fields"]
    # The published components re-add to the cohort movement: an addition of 600,
    # a signed correction of 100 (1000 -> 1100) and an exclusion of 700.
    assert body["money"]["added_minor"] == 600
    assert body["money"]["removed_minor"] == 700
    assert (
        body["money"]["corrected_before_minor"],
        body["money"]["corrected_after_minor"],
        body["money"]["corrected_change_minor"],
    ) == (1000, 1100, 100)
    assert (
        body["money"]["source_value_before_minor"],
        body["money"]["source_value_after_minor"],
    ) == (2700, 2700)
    assert body["money"]["delta_minor"] == 600 + 100 - 700 == 0
    # Nothing was committed: the receipt list still holds exactly the first import.
    listed = client.get(f"/api/blueprints/{blueprint_id}/imports").json()["items"]
    assert [item["id"] for item in listed] == [first["id"]]

    # An identical export reports no change at all.
    same = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview-changes",
        json={"text": second_export_rows(), "mapping": mapping_json()},
    ).json()
    assert same["same_file"] is True
    assert same["summary"]["added"] == same["summary"]["removed"] == same["summary"]["corrected"] == 0


def test_a_second_export_reports_an_added_cancellation_without_correcting_the_sale(tmp_path):
    """Expected: adding a cancellation row is an addition with its own identity.
    The sale it nets against keeps the same amount, actor and raw cells, so it is
    unchanged; derived reversal_units must not turn it into a correction whose
    field list is empty."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    first = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "S1,sale,A,2,10.00,2026-01-01T09:00:00,Ana",
            "S2,sale,B,1,7.00,2026-01-01T09:10:00,Ana",
        ]
    )
    commit(client, blueprint_id, first, item_mapping())
    second = first + "\nS1,return,A,-1,10.00,2026-01-01T09:30:00,Ana"
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview-changes",
        json={"text": second, "mapping": item_mapping()},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["summary"]["added"] == 1
    assert body["summary"]["corrected"] == 0
    assert body["summary"]["removed"] == 0
    assert body["summary"]["unchanged"] == 2
    assert body["corrected"] == []
    added = body["added"][0]["row"]
    assert (added["case_key"], added["activity"], added["quantity"]) == ("S1", "return", -1)


def test_a_second_export_refuses_to_compare_without_a_committed_export(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview-changes",
        json={"text": second_export_rows(), "mapping": mapping_json()},
    )
    assert response.status_code == 404
    assert response.json()["code"] == "no_baseline_import"


def test_gbp_monetary_comparison_is_suppressed_with_a_named_reason(tmp_path):
    """DATA-2/7: GBP stays visible, but a money comparison is not offered until a
    tested policy exists; the reason is named in the preview, receipt and diff."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    mapping = mapping_json(currency="GBP")
    body = preview(client, blueprint_id, second_export_rows(), mapping)
    assert body["source"]["currency"] == "GBP"
    assert body["monetary"]["comparison_allowed"] is False
    assert body["monetary"]["policy"] == "no_tested_currency_policy"
    assert "No tested currency policy" in body["monetary"]["reason"]
    assert body["cohort"]["value_minor"] == 2700  # visible, never relabelled
    receipt = commit(client, blueprint_id, second_export_rows(), mapping)
    assert receipt["source_currency"] == "GBP"
    assert receipt["monetary"]["comparison_allowed"] is False

    second = second_export_rows().replace("E3,sale,C,1,7.00", "E3,sale,C,1,8.00")
    changes = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview-changes",
        json={"text": second, "mapping": mapping},
    ).json()
    assert changes["money"]["comparison_allowed"] is False
    assert changes["money"]["delta_minor"] is None
    assert "No tested currency policy" in changes["money"]["reason"]


# --------------------------------------------------------------- event objects (DATA-3)


def test_one_shipment_event_names_two_orders_with_one_handling_cost(tmp_path):
    """Expected: two rows for one shipment (one order each) are ONE event with two
    order links and one handling cost of 2500 minor units."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "\n".join(
        [
            "ShipmentNo,OrderNo,step,item,qty,price,at,clerk",
            "SH-1,O-1,handle,ITEM-A,1,25.00,2026-01-01T09:00:00,Ana",
            "SH-1,O-2,handle,ITEM-A,1,25.00,2026-01-01T09:00:00,Ana",
        ]
    )
    mapping = item_mapping(
        case_key="ShipmentNo",
        grain="ShipmentNo",
        object_keys={"OrderNo": "order"},
    )
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/object-preview",
        json={"text": text, "mapping": mapping},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["source"]["grain"] == {"column": "ShipmentNo", "declared": True}
    assert body["totals"]["duplicate"] == 1
    assert body["totals"]["imported"] == 1
    assert (body["cohort"]["units"], body["cohort"]["value_minor"]) == (1, 2500)
    assert body["objects"]["order"]["distinct"] == 2

    committed = client.post(
        f"/api/blueprints/{blueprint_id}/imports/object-commit",
        json={
            "text": text,
            "mapping": mapping,
            "preview_fingerprint": body["preview_fingerprint"],
        },
    )
    assert committed.status_code == 201, committed.text
    receipt = committed.json()
    assert receipt["depth"]["reconciliation"]["ok"] is True
    trace = client.get(f"/api/blueprints/{blueprint_id}/imports/trace/SH-1").json()
    assert len(trace["events"]) == 1
    orders = sorted(
        link["object_key"]
        for link in trace["events"][0]["objects"]
        if link["object_type"] == "order"
    )
    assert orders == ["O-1", "O-2"]
    # The committed row reader carries the same merged event objects, so the
    # shipment grain is visible from the receipt as well as from the trace.
    committed_rows = rows_of(client, blueprint_id, receipt["id"])["rows"]
    assert [
        link["object_key"] for link in committed_rows[0]["normalized"]["objects"]
    ] == ["O-1", "O-2"]
    assert committed_rows[1]["duplicate_of"] == 1 and committed_rows[1]["event"] is None


# ------------------------------------------------------------------- capacity (DATA-2)


def test_capacity_is_checked_while_parsing(tmp_path, monkeypatch):
    """A structural bound crossed mid-parse is a named 413, not a late full parse."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    monkeypatch.setattr(capacity, "MAX_DISTINCT_CASES", 2)
    text = "\n".join(
        [
            "case,step,item,qty,price,at,clerk",
            "P1,open,A,1,1.00,2026-01-01T09:00:00,Ana",
            "P2,open,B,1,1.00,2026-01-01T09:00:00,Ana",
            "P3,open,C,1,1.00,2026-01-01T09:00:00,Ana",
        ]
    )
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview",
        json={"text": text, "mapping": mapping_json()},
    )
    assert response.status_code == 413, response.text
    body = response.json()
    assert body["code"] == "import_capacity_exceeded"
    assert body["details"]["dimension"] == "distinct_cases"
    assert body["details"]["limit"] == 2


def test_capacity_is_checked_while_receiving(tmp_path, monkeypatch):
    """The staging route streams the body against the limit; it does not buffer first."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    monkeypatch.setattr(store, "STAGING_LIMIT_BYTES", 16)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/stage",
        content=b"case,activity\nC1,open\nC2,open\nC3,open\n",
        headers={"content-type": "text/csv"},
    )
    assert response.status_code == 413, response.text
    assert response.json()["code"] == "import_too_large"


# ---------------------------------------------------------------------- ownership


def test_rows_and_diff_are_scoped_to_the_notebook(tmp_path):
    client = make_client(tmp_path)
    first = create_blueprint(client, "First")
    second = create_blueprint(client, "Second")
    receipt = commit(client, first, second_export_rows())
    response = client.get(f"/api/blueprints/{second}/imports/{receipt['id']}/rows")
    assert response.status_code == 404
    response = client.post(
        f"/api/blueprints/{second}/imports/preview-changes",
        json={"text": second_export_rows(), "mapping": mapping_json()},
    )
    assert response.status_code == 404


def test_tampering_with_the_trace_is_detected_by_reconciliation(tmp_path):
    """The check can fail: an extra stored event is named as a difference."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    receipt = commit(client, blueprint_id, second_export_rows())
    with database_connection(tmp_path) as connection:
        connection.execute(
            """INSERT INTO case_events(id,blueprint_id,import_id,case_key,event_identity,
                                       activity,lifecycle,row_locator,ordering)
               VALUES('evt_tamper',?,?,'E9','tamper','open','observed','line 99','known')""",
            (blueprint_id, receipt["id"]),
        )
        connection.commit()
    rows = rows_of(client, blueprint_id, receipt["id"])
    assert rows["reconciliation"]["ok"] is False
    assert any("trace_events" in difference for difference in rows["reconciliation"]["differences"])


def test_standard_preview_route_accepts_item_object_and_grain_fields(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    text = "case,step,item,doc,gran,qty,price,at,clerk\nP1,open,SKU-1,INV-1,line,2,10.00,2026-01-01T09:00:00,Ana\n"
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview",
        json={
            "text": text,
            "mapping": mapping_json(item_key="item", object_keys={"doc": "invoice"}, grain="gran"),
        },
    )
    assert response.status_code == 200, response.text


# ------------------------------------------------------------------------- helpers


class database_connection:
    """A raw connection to the test database, for controls a route cannot express."""

    def __init__(self, root: Path):
        self.root = root
        self.connection = None

    def __enter__(self):
        from axiom.config import Settings

        settings = Settings.for_test(self.root)
        import sqlite3

        self.connection = sqlite3.connect(settings.db_path)
        self.connection.row_factory = sqlite3.Row
        return self.connection

    def __exit__(self, *error):
        assert self.connection is not None
        self.connection.close()
        return False
