"""W7a / D-71: the pinned source recipes, provenance and monetary policy.

Each recipe reads a labelled synthetic fixture (the real public datasets are not
in this checkout) and must produce the same counts and provenance every run. The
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
