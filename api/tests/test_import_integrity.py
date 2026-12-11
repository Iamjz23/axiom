"""W1b: import integrity through the HTTP routes (handbook DATA-1, DATA-2).

Each test states its expected value before the request is made.
"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import store
from axiom.config import Settings
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.imports import batches
from axiom.imports.mapping import Mapping
from axiom.main import create_app

GRAPH = {"schema_version": 1, "nodes": [], "edges": []}


def make_client(root: Path) -> tuple[TestClient, str]:
    client = TestClient(create_app(Settings.for_test(root)))
    created = client.post(
        "/api/blueprints", json={"title": "Integrity", "mode": "business", "graph": GRAPH}
    ).json()
    return client, created["blueprint"]["id"]


def mapping_json(**extra) -> dict:
    return {
        "case_key": "case",
        "currency": "CAD",
        "quantity": "qty",
        "unit_price": "price",
        "activity": "activity",
        **extra,
    }


def csv_of(rows: list[tuple[str, str, str]]) -> str:
    """(quantity, price, unused) per row; the case keys are C1, C2, ..."""
    lines = ["case,activity,qty,price"]
    for index, (qty, price, _) in enumerate(rows, start=1):
        lines.append(f"C{index},observe,{qty},{price}")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- finite decimals


def test_non_finite_and_giant_quantities_quarantine_instead_of_failing(tmp_path):
    """Expected: HTTP 200; 1 imported (the control), 5 quarantined with named reasons:
    Infinity, -Inf, NaN, sNaN -> non_finite_quantity (4); 1e400 -> quantity_out_of_range (1).
    The control row (qty 3 at 2.50) contributes 3 units and 750 minor units."""
    client, blueprint_id = make_client(tmp_path)
    text = csv_of(
        [
            ("3", "2.50", ""),  # control, C1
            ("Infinity", "1.00", ""),  # C2
            ("-Inf", "1.00", ""),  # C3
            ("NaN", "1.00", ""),  # C4
            ("sNaN", "1.00", ""),  # C5
            ("1e400", "1.00", ""),  # C6
        ]
    )
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview",
        json={"text": text, "mapping": mapping_json()},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["totals"]["imported"] == 1
    assert body["totals"]["quarantined"] == 5
    assert body["totals"]["records"] == 6
    codes = sorted(problem["code"] for problem in body["problems"])
    assert codes == ["non_finite_quantity"] * 4 + ["quantity_out_of_range"]
    assert body["cohort"]["units"] == 3
    assert body["cohort"]["value_minor"] == 750
    # The quarantined rows are named by line, so a reviewer can reopen them.
    assert sorted(problem["row"] for problem in body["problems"]) == [3, 4, 5, 6, 7]


def test_non_finite_and_giant_prices_quarantine_instead_of_failing(tmp_path):
    """Expected: 200; 1 imported control; Infinity/-Infinity/NaN -> non_finite_price (3);
    1e400 and 1e999999999 -> price_out_of_range (2); 10^11 major units = 10^13 minor is the
    inclusive bound so it is accepted, one cent more is price_out_of_range."""
    client, blueprint_id = make_client(tmp_path)
    text = csv_of(
        [
            ("1", "10.00", ""),  # control
            ("1", "Infinity", ""),
            ("1", "-Infinity", ""),
            ("1", "NaN", ""),
            ("1", "1e400", ""),
            ("1", "1e999999999", ""),
            ("1", "100000000000.00", ""),  # exactly 10^13 minor units: allowed
            ("1", "100000000000.01", ""),  # one minor unit over
        ]
    )
    body = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview",
        json={"text": text, "mapping": mapping_json()},
    ).json()
    assert body["totals"]["imported"] == 2  # control + the exact bound
    assert body["totals"]["quarantined"] == 6
    codes = sorted(problem["code"] for problem in body["problems"])
    assert codes == ["non_finite_price"] * 3 + ["price_out_of_range"] * 3


def test_quantity_bound_precision_and_value_cap(tmp_path):
    """Expected: 1_000_000_000 units accepted at 0.01 (value 10^9 cents, under the cap);
    1_000_000_001 -> quantity_out_of_range; '1_0' (underscore) -> bad_quantity;
    '10.00000000000000000000000000001' price -> fractional_price (precision never rounds away);
    1_000_000_000 units at 100.00 -> value_out_of_range (10^9 x 10^4 = 10^13 is the bound,
    so at 100.01 it is over)."""
    client, blueprint_id = make_client(tmp_path)
    text = csv_of(
        [
            ("1000000000", "0.01", ""),  # accepted: value 10^9
            ("1000000001", "0.01", ""),  # quantity_out_of_range
            ("1_0", "1.00", ""),  # bad_quantity
            ("1", "10.00000000000000000000000000001", ""),  # fractional_price
            ("1000000000", "100.01", ""),  # value_out_of_range
            ("1000000000", "100.00", ""),  # exactly 10^13: accepted
        ]
    )
    body = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview",
        json={"text": text, "mapping": mapping_json()},
    ).json()
    assert body["totals"]["imported"] == 2
    codes = sorted(problem["code"] for problem in body["problems"])
    assert codes == sorted(
        ["quantity_out_of_range", "bad_quantity", "fractional_price", "value_out_of_range"]
    )
    # The cohort value is exact and fits SQLite's 64-bit integer.
    assert body["cohort"]["value_minor"] == 10**9 + 10**13


def test_a_file_of_only_unusable_numbers_previews_its_problems_and_cannot_be_accepted(tmp_path):
    """R5-2. Expected: the preview is 200 with imported 0, 2 quarantined and one
    problem per row naming the reason; accepting it is 422 `no_eligible_cases`,
    never a 500 and never a receipt for an empty cohort."""
    client, blueprint_id = make_client(tmp_path)
    text = csv_of([("Infinity", "1.00", ""), ("NaN", "1.00", "")])
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview",
        json={"text": text, "mapping": mapping_json()},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["totals"]["imported"] == 0
    assert body["totals"]["quarantined"] == 2
    assert body["cohorts"]["quarantined"] == 2 and body["cohorts"]["imported"] == 0
    assert [problem["code"] for problem in body["problems"]] == [
        "non_finite_quantity",
        "non_finite_quantity",
    ]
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
    assert client.get(f"/api/blueprints/{blueprint_id}/imports").json()["items"] == []


def test_a_file_with_non_finite_rows_commits_without_error(tmp_path):
    """Expected: the same file previews and commits (201); the receipt counts
    4 imported-or-cancelled rows as the preview did: 1 imported, 3 quarantined."""
    client, blueprint_id = make_client(tmp_path)
    text = csv_of([("2", "5.00", ""), ("Infinity", "1", ""), ("NaN", "1", ""), ("1e400", "1", "")])
    mapping = mapping_json()
    preview = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview", json={"text": text, "mapping": mapping}
    ).json()
    committed = client.post(
        f"/api/blueprints/{blueprint_id}/imports",
        json={
            "text": text,
            "mapping": mapping,
            "preview_fingerprint": preview["preview_fingerprint"],
        },
    )
    assert committed.status_code == 201, committed.text
    receipt = committed.json()
    assert receipt["totals"]["imported"] == 1
    assert receipt["totals"]["quarantined"] == 3
    assert receipt["cohort"]["value_minor"] == 1000


# ---------------------------------------------------------------- actor / role mapping


def test_an_actor_mapping_is_accepted_and_reaches_the_committed_events(tmp_path):
    """Expected: preview 200 and commit 201 with mapping.role='actor' (the UI's field name);
    the receipt echoes role; case_events carry the per-row role: A1 -> 'alice', A2 -> NULL
    (blank cell stays empty)."""
    client, blueprint_id = make_client(tmp_path)
    text = "case,activity,qty,price,actor\nA1,start,1,1.00,alice\nA2,start,1,1.00,\n"
    mapping = mapping_json(role="actor")
    preview = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview", json={"text": text, "mapping": mapping}
    )
    assert preview.status_code == 200, preview.text
    committed = client.post(
        f"/api/blueprints/{blueprint_id}/imports",
        json={
            "text": text,
            "mapping": mapping,
            "preview_fingerprint": preview.json()["preview_fingerprint"],
        },
    )
    assert committed.status_code == 201, committed.text
    assert committed.json()["mapping"]["role"] == "actor"
    database: Database = client.app.state.database  # type: ignore[attr-defined]
    with database.connection() as connection:
        roles = {
            row["case_key"]: row["role"]
            for row in connection.execute("SELECT case_key, role FROM case_events")
        }
    assert roles == {"A1": "alice", "A2": None}


def test_an_actor_column_that_is_not_in_the_file_is_a_clear_422(tmp_path):
    """Expected: 422 naming the role column, not extra_forbidden."""
    client, blueprint_id = make_client(tmp_path)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview",
        json={
            "text": "case,activity,qty,price\nA1,start,1,1.00\n",
            "mapping": mapping_json(role="nobody"),
        },
    )
    assert response.status_code == 422
    assert "role" in response.text and "nobody" in response.text
    assert "extra_forbidden" not in response.text


# ---------------------------------------------------------------- durable stage -> receipt link

TEXT = "case,qty,price,activity\nA1,1,10.00,observe\n"
MAPPING = Mapping(
    case_key="case", currency="CAD", quantity="qty", unit_price="price", activity="activity"
)


def staged(tmp_path: Path, name: str = "link") -> tuple[Database, str, str]:
    database = Database(tmp_path / f"{name}.db")
    database.initialize()
    created = store.create_blueprint(
        database,
        title=name,
        mode="business",
        graph=__import__("axiom.graph", fromlist=["GraphIn"]).GraphIn(nodes=[], edges=[]),
    )
    blueprint_id = created["blueprint"]["id"]
    row = store.stage_import(database, blueprint_id, source=io.BytesIO(TEXT.encode("utf-8")))
    return database, blueprint_id, row["id"]


def test_an_identical_retry_after_the_bytes_are_deleted_returns_the_same_receipt(tmp_path):
    """Expected: second commit (file deleted) returns the first receipt's id, replayed True,
    and the imports table still has exactly one row."""
    database, blueprint_id, staging_id = staged(tmp_path)
    preview = store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    first = store.commit_staged(
        database, staging_id, MAPPING, preview["preview_fingerprint"], blueprint_id
    )
    with database.connection() as connection:
        path = Path(
            connection.execute("SELECT path FROM import_staging WHERE id=?", (staging_id,)).fetchone()[0]
        )
    path.unlink(missing_ok=True)
    again = store.commit_staged(
        database, staging_id, MAPPING, preview["preview_fingerprint"], blueprint_id
    )
    assert again["id"] == first["id"]
    assert again["replayed"] is True
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM imports").fetchone()[0] == 1


def test_a_retry_with_a_different_mapping_is_a_409_that_names_the_difference(tmp_path):
    """Expected: 409 mapping_conflict whose message names the currency change
    (CAD -> USD); no second import; the original mapping still returns the receipt."""
    database, blueprint_id, staging_id = staged(tmp_path)
    preview = store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    first = store.commit_staged(
        database, staging_id, MAPPING, preview["preview_fingerprint"], blueprint_id
    )
    other = Mapping(**{**MAPPING.__dict__, "currency": "USD"})
    other_fingerprint = batches.preview_import(database, blueprint_id, TEXT, other)[
        "preview_fingerprint"
    ]
    with pytest.raises(ApiProblem) as raised:
        store.commit_staged(database, staging_id, other, other_fingerprint, blueprint_id)
    assert raised.value.status == 409
    assert raised.value.code == "mapping_conflict"
    assert "currency" in raised.value.message and "CAD" in raised.value.message
    assert "USD" in raised.value.message
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM imports").fetchone()[0] == 1
    same = store.commit_staged(
        database, staging_id, MAPPING, preview["preview_fingerprint"], blueprint_id
    )
    assert same["id"] == first["id"]


def test_a_different_mapping_over_http_is_a_409(tmp_path):
    """Expected: HTTP 409 with code mapping_conflict for the second commit of one stage."""
    client, blueprint_id = make_client(tmp_path)
    staged_row = client.post(
        f"/api/blueprints/{blueprint_id}/imports/stage",
        content=TEXT.encode(),
        headers={"content-type": "text/csv"},
    ).json()
    base = f"/api/blueprints/{blueprint_id}/imports/staged/{staged_row['id']}"
    first_map = {"case_key": "case", "currency": "CAD", "quantity": "qty", "unit_price": "price"}
    preview = client.post(f"{base}/preview", json={"mapping": first_map}).json()
    ok = client.post(
        f"{base}/commit",
        json={"mapping": first_map, "preview_fingerprint": preview["preview_fingerprint"]},
    )
    assert ok.status_code == 201, ok.text
    second_map = {**first_map, "activity": "activity"}
    second_preview = batches.preview_import(
        client.app.state.database,  # type: ignore[attr-defined]
        blueprint_id,
        TEXT,
        Mapping(**second_map),
    )
    conflict = client.post(
        f"{base}/commit",
        json={"mapping": second_map, "preview_fingerprint": second_preview["preview_fingerprint"]},
    )
    assert conflict.status_code == 409
    assert "mapping_conflict" in conflict.text


def test_the_import_and_the_stage_link_commit_or_roll_back_together(tmp_path, monkeypatch):
    """Expected: forcing an exception after the import rows were inserted (while the trace is
    written) leaves imports=0, sources=0, case_events=0 AND the stage unlinked (state not
    'committed', receipt_import_id NULL, claim released). A clean retry then links in the same
    transaction: state 'committed' and receipt_import_id == the receipt id."""
    database, blueprint_id, staging_id = staged(tmp_path)
    preview = store.preview_staged(database, staging_id, MAPPING, blueprint_id)

    def boom(*_args, **_kwargs):
        raise RuntimeError("crash between the import insert and the link")

    monkeypatch.setattr(batches, "events_from", boom)
    with pytest.raises(RuntimeError):
        store.commit_staged(
            database, staging_id, MAPPING, preview["preview_fingerprint"], blueprint_id
        )
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM imports").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM sources").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM case_events").fetchone()[0] == 0
        stage = connection.execute(
            "SELECT state, receipt_import_id, claim FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    assert stage["state"] == "previewed"
    assert stage["receipt_import_id"] is None
    assert stage["claim"] is None  # released, so a cancel or a retry is possible

    monkeypatch.undo()
    receipt = store.commit_staged(
        database, staging_id, MAPPING, preview["preview_fingerprint"], blueprint_id
    )
    with database.connection() as connection:
        stage = connection.execute(
            "SELECT state, receipt_import_id, claim FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    assert (stage["state"], stage["receipt_import_id"], stage["claim"]) == (
        "committed",
        receipt["id"],
        None,
    )


def test_the_link_is_written_by_the_import_transaction_itself(tmp_path, monkeypatch):
    """Expected: with the stage-finalize step made to fail, commit_import itself rolls the
    import back (imports=0). That is only true when the link shares the import's transaction."""
    database, blueprint_id, staging_id = staged(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)

    def refuse(*_args, **_kwargs):
        raise RuntimeError("link failed")

    monkeypatch.setattr(batches, "_link_stage", refuse)
    with pytest.raises(RuntimeError):
        batches.commit_import(
            database,
            blueprint_id,
            TEXT,
            MAPPING,
            preview["preview_fingerprint"],
            stage_id=staging_id,
        )
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM imports").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM case_events").fetchone()[0] == 0


def test_a_refused_commit_does_not_wedge_the_stage(tmp_path):
    """Expected: a commit with a stale fingerprint is a 409 preview_changed, and the claim is
    released so the stage can still be cancelled (state 'cancelled')."""
    database, blueprint_id, staging_id = staged(tmp_path)
    store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    with pytest.raises(ApiProblem) as raised:
        store.commit_staged(database, staging_id, MAPPING, "0" * 64, blueprint_id)
    assert raised.value.code == "preview_changed"
    assert store.cancel_staged_import(database, staging_id)["state"] == "cancelled"


def test_a_price_below_the_cent_is_fractional_however_small(tmp_path):
    """R1-12. `Decimal("1e-2000000")` underflows to 0 when multiplied, which read as
    an exact 0.00. Expected: it is `fractional_price` (like 0.001), while a padded
    exact amount ("10.0000") and a real zero ("0", "0.00", "0e-2000000") still import."""
    client, blueprint_id = make_client(tmp_path)
    text = csv_of(
        [
            ("1", "10.00", ""),  # control
            ("1", "1e-2000000", ""),  # fractional_price, not 0.00
            ("1", "-1e-2000000", ""),  # fractional_price
            ("1", "1e-999999999", ""),  # fractional_price
            ("1", "0.001", ""),  # fractional_price
            ("1", "10.0000", ""),  # exact: trailing zeros are not a fraction
            ("1", "0", ""),  # a real zero is a value
            ("1", "0.00", ""),  # a real zero is a value
        ]
    )
    body = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview",
        json={"text": text, "mapping": mapping_json()},
    ).json()
    assert body["totals"]["imported"] == 4
    assert sorted(problem["code"] for problem in body["problems"]) == ["fractional_price"] * 4
    assert sorted(problem["row"] for problem in body["problems"]) == [3, 4, 5, 6]
