"""W7a / D-71: the pinned source recipes, provenance and monetary policy.

These legacy recipes read labelled synthetic fixtures. The separate verified
PO-line extract has its own hand-key test in test_po_traces.py. The
expected numbers are hand-computed from the fixture, not recomputed here.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RECIPES = ROOT / "scripts" / "recipes"
FIXTURES = ROOT / "fixtures" / "recipes"


def run(*args: str) -> dict:
    completed = subprocess.run(
        [sys.executable, *args],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr + completed.stdout
    return completed


def read(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_streamed_csv_enforces_the_byte_and_record_limits(tmp_path, monkeypatch):
    from types import SimpleNamespace

    import pytest

    monkeypatch.syspath_prepend(str(RECIPES))
    import _common

    path = tmp_path / "short.csv"
    path.write_bytes(b"id\nA\nB\n")
    args = SimpleNamespace(out=tmp_path / "out.json", fixture=True, sha256=None)
    monkeypatch.setattr(_common, "MAX_CSV_BYTES", 7)
    monkeypatch.setattr(_common, "MAX_CSV_ROWS", 2)
    assert list(_common.Source(path, args).rows(["id"])) == [{"id": "A"}, {"id": "B"}]
    monkeypatch.setattr(_common, "MAX_CSV_BYTES", 6)
    with pytest.raises(SystemExit, match="file exceeds"):
        list(_common.Source(path, args).rows(["id"]))
    monkeypatch.setattr(_common, "MAX_CSV_BYTES", 7)
    monkeypatch.setattr(_common, "MAX_CSV_ROWS", 1)
    with pytest.raises(SystemExit, match="row limit"):
        list(_common.Source(path, args).rows(["id"]))


def test_unbounded_or_unpinned_recipes_refuse_before_publishing(tmp_path):
    import hashlib

    def refuse(script, *args, reason):
        out = tmp_path / "rejected.json"
        result = subprocess.run(
            [sys.executable, str(RECIPES / script), *map(str, args), "--out", str(out)],
            cwd=ROOT, capture_output=True, text=True, check=False,
        )
        assert result.returncode != 0
        assert reason in result.stderr
        assert not out.exists()

    csv_path = tmp_path / "retail.csv"
    header = "InvoiceNo,StockCode,Quantity,UnitPrice,Country\n"
    csv_path.write_text(header + '1,2,1,2,"' + "x" * 40000 + "\n" + "x" * 30000 + '"\n')
    refuse("uci_online_retail.py", "--csv", csv_path, "--fixture", reason="record exceeds")
    csv_path.write_text(header + "1,2,1.9,2,UK\n")
    refuse("uci_online_retail.py", "--csv", csv_path, "--fixture", reason="whole")
    csv_path.write_text(header + "1,2,1,,UK\n")
    refuse("uci_online_retail.py", "--csv", csv_path, "--fixture", reason="UnitPrice")
    trace = tmp_path / "events.csv"
    trace.write_text("purchase_item,activity,timestamp,user\n" + "PO,open,t,a\n" * 10001)
    refuse("bpi2019.py", "--csv", trace, "--purchase-item", "PO", "--fixture", reason="event limit")
    profile = tmp_path / "profile.json"
    profile.write_text(" " * (2 * 1024 * 1024 + 1))
    refuse("onet_role.py", "--json", profile, "--fixture", reason="file exceeds")
    fixture = FIXTURES / "uci_online_retail_sample.csv"
    dated = ["--csv", fixture, "--retrieval-date", "2026-12-01"]
    refuse("uci_online_retail.py", *dated, reason="--sha256")
    refuse("uci_online_retail.py", *dated, "--sha256", "0" * 64, reason="checksum")
    digest = hashlib.sha256(fixture.read_bytes()).hexdigest()
    out = tmp_path / "pinned.json"
    run(str(RECIPES / "uci_online_retail.py"), *map(str, dated), "--sha256", digest, "--out", str(out), "--fixture")
    assert read(out)["provenance"]["source_sha256"] == digest


def test_the_online_retail_recipe_counts_the_fixture_and_preserves_gbp(tmp_path):
    out = tmp_path / "uci.json"
    run(
        str(RECIPES / "uci_online_retail.py"),
        "--csv", str(FIXTURES / "uci_online_retail_sample.csv"),
        "--out", str(out),
        "--fixture",
    )
    body = read(out)
    # Hand count: 10 rows, 5 non-cancelled invoices, 2 cancellation rows, 2 returned
    # units, 184 positive units; gross 262.92 and net 230.47 GBP.
    assert body["counts"] == {
        "rows": 10,
        "invoices": 5,
        "cancellation_rows": 2,
        "returned_units": 2,
        "positive_units": 184,
        "countries": 1,
    }
    assert body["values"] == {"gross_gbp": "262.92", "net_gbp": "230.47"}
    assert body["currency"] == "GBP"
    assert body["monetary_policy"]["comparison_allowed"] is False
    assert "No tested currency policy" in body["monetary_policy"]["reason"]
    provenance = body["provenance"]
    assert provenance["dataset_id"] == 352
    assert provenance["licence"] == "CC BY 4.0"
    assert provenance["synthetic_fixture"] is True
    assert provenance["transform_version"] == "uci-retail/1"
    assert len(provenance["source_sha256"]) == 64


def test_the_bpi_recipe_keeps_one_item_and_reports_its_controls(tmp_path):
    out = tmp_path / "bpi.json"
    run(
        str(RECIPES / "bpi2019.py"),
        "--csv", str(FIXTURES / "bpi2019_sample.csv"),
        "--purchase-item", "PO-1",
        "--out", str(out),
        "--fixture",
    )
    body = read(out)
    assert body["counts"] == {"events": 4, "actors": 3, "source_rows": 8}
    assert body["controls"] == {
        "receipt_before_invoice": True,
        "release_awaits_receipt": True,
    }
    assert body["batch_users_kept_apart"] == ["system-batch"]
    assert [event["activity"] for event in body["events"]] == [
        "create_po", "goods_receipt", "invoice_received", "release"
    ]
    assert body["provenance"]["subset_key"] == "PO-1"

    other = tmp_path / "bpi2.json"
    run(
        str(RECIPES / "bpi2019.py"),
        "--csv", str(FIXTURES / "bpi2019_sample.csv"),
        "--purchase-item", "PO-2",
        "--out", str(other),
        "--fixture",
    )
    second = read(other)
    # The invoice arrived before the receipt in this item: neither control may claim otherwise.
    assert second["controls"]["receipt_before_invoice"] is False


def test_bpi_legacy_fixture_uses_real_instants_and_never_calls_a_tie_or_missing_pair(tmp_path):
    csv_path = tmp_path / "po.csv"
    out = tmp_path / "po.json"
    for other, expected in [
        ("invoice_received,2019-01-01T09:00:00Z", True),
        ("invoice_received,2019-01-01T08:00:00Z", None),
        ("invoice_received,2019-01-01T08:00:00", None),
        ("release,2019-01-01T07:00:00Z", None),
        ("invoice_received,2019-01-01T09:00:00Z,b\nA,goods_receipt,2019-01-01T08:10:00Z", None),
    ]:
        csv_path.write_text("purchase_item,activity,timestamp,user\nA,goods_receipt,2019-01-01T10:00:00+02:00,a\n"
                            + "A," + other + ",b\n", encoding="utf-8")
        run(str(RECIPES / "bpi2019.py"), "--csv", str(csv_path), "--purchase-item", "A",
            "--out", str(out), "--fixture")
        result = read(out)
        assert result["controls"]["receipt_before_invoice"] is expected
        assert result["events"][0]["activity"] == "goods_receipt"



def test_the_onet_recipe_states_what_a_public_profile_cannot_supply(tmp_path):
    out = tmp_path / "onet.json"
    run(
        str(RECIPES / "onet_role.py"),
        "--json", str(FIXTURES / "onet_sample.json"),
        "--out", str(out),
        "--fixture",
    )
    body = read(out)
    assert body["occupation"]["code"] == "43-3031.00"
    assert body["occupation"]["release"] == "O*NET 25.0"
    assert len(body["tasks"]) == 2
    assert "this employer's cycle time" in body["local_unknowns"]
    assert "never fills an employer-specific cycle time" in body["statement"]
    assert body["provenance"]["synthetic_fixture"] is True
