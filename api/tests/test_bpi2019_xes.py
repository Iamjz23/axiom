"""The public recipe is offline. These tiny logs are synthetic, not publisher records."""
from __future__ import annotations

import csv
import gzip
import hashlib
import io
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/recipes"))
import bpi2019_xes as recipe  # noqa: E402

from axiom.imports import po_traces as po  # noqa: E402


def trace(index, goods, iv, kind, *, stamp="2019-01-01T03:15:00+02:00"):
    return f"""<trace><string key="concept:name" value="PRIVATE-LINE-{index}"/>
    <string key="Name" value="PRIVATE"/>
    <boolean key="Goods Receipt" value="{goods}"/><boolean key="GR-Based Inv. Verif." value="{iv}"/>
    <string key="Item Type" value="{kind}"/>
    <event><string key="concept:name" value="Record Invoice Receipt"/>
      <date key="time:timestamp" value="{stamp}"/><string key="org:resource" value="PRIVATE"/>
    </event><event><string key="concept:name" value="Record Goods Receipt"/>
      <date key="time:timestamp" value="2019-01-01T01:30:00Z"/></event>
    <event><string key="concept:name" value="PRIVATE_ACTIVITY"/></event></trace>"""


def log():
    return ("<log>" + "".join(trace(i, "true", "true", "Standard") for i in range(11))
            + trace(11, "true", "false", "Standard") + trace(12, "false", "false", "Standard")
            + trace(13, "true", "false", "Consignment") + "</log>").encode()


def test_mismatch_and_oversize_refuse_before_xml(monkeypatch):
    raw = log()
    data = gzip.compress(raw)
    monkeypatch.setattr(recipe, "extract", lambda *_: pytest.fail("untrusted XML reached parser"))
    with pytest.raises(ValueError, match="archive"):
        recipe.checked(data)
    monkeypatch.setattr(recipe, "GZIP_SHA", hashlib.sha256(data).hexdigest())
    monkeypatch.setattr(recipe, "GZIP_BYTES", len(data))
    monkeypatch.setattr(recipe, "XES_BYTES", 50)
    with pytest.raises(ValueError, match="size"):
        recipe.checked(data)
    monkeypatch.setattr(recipe, "XES_BYTES", len(raw))
    with pytest.raises(ValueError, match="publisher"):
        recipe.checked(data)


def test_predeclared_selection_excludes_surplus_not_events_and_limits_disclosure():
    text, counts = recipe.extract(io.BytesIO(log()), traces=14, events=42)
    assert counts["retained_lines"] == 12 and counts["excluded_lines"] == 2
    assert counts["retained_events"] == 36 and counts["excluded_events"] == 6
    assert "PRIVATE" not in text and "Standard" not in text and "org:resource" not in text
    rows = list(csv.DictReader(io.StringIO(text)))
    assert [int(r["trace"]) for r in rows[::3]] == list(range(1, 10)) + [12, 13, 14]
    assert rows[0]["at"] == "2019-01-01T01:15:00.000000Z"
    assert [r["event_no"] for r in rows[:3]] == ["1", "2", "3"]
    assert rows[2]["activity"].startswith("other_") and rows[2]["at"] == ""
    assert [po.policy(row["goods_receipt"], row["gr_based"], row["consignment"])
            for row in rows[-9::3]] == ["invoice_first_permitted", "two_way", "consignment"]
    with pytest.raises(ValueError, match="count"):
        recipe.extract(io.BytesIO(log()), traces=14, events=43)


def test_a_pseudonym_or_flag_cannot_merge_or_contradict_a_line():
    same = log().replace(b"PRIVATE-LINE-1\"", b"PRIVATE-LINE-0\"")
    with pytest.raises(ValueError, match="duplicate"):
        recipe.extract(io.BytesIO(same), traces=14, events=42)
    assert po.policy("no", "yes", "no") == "unknown"
    assert po.policy("yes", "no", "unknown") == "unknown"
    assert po.policy("yes", "yes", "yes") == "unknown"


@pytest.mark.parametrize("raw", [
    "2019-01-01T12:00:00", "2019-01-01T12:00:00-00:00", "2019-01-01T12:00:00+01:90",
    "2019-01-01T12:00:00.1234567Z", "2019-01-01T12:00:00+25:00",
])
def test_unzoned_unknown_or_precision_losing_instants_are_not_silently_fixed(raw):
    assert po.normalized_time(raw) == ""


def test_pinned_public_identity_is_the_only_attribution_path():
    import json
    manifest = json.loads((ROOT / "fixtures/recipes/bpi2019_lines.public.json").read_text())
    assert manifest["gzip_sha256_local"] == recipe.GZIP_SHA
    assert manifest["xes_sha256_local"] == recipe.XES_SHA
    assert manifest["xes_md5_publisher"] == recipe.XES_MD5
    assert manifest["csv_sha256_lf"] == po.PUBLIC_SHA
    assert manifest["allocation"] == po.ALLOCATION
    assert manifest["transform"] == po.VERSION
    assert manifest["doi"] == po.DOI
