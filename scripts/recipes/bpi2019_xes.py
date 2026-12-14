#!/usr/bin/env python3
"""Offline, pinned BPI 2019 organizer GZIP → twelve de-identified PO lines.

Pass one verifies the exact publisher bytes; pass two retains whole traces by
predeclared policy and trace order. Neither pass persists the decompressed log.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import sys
from collections import Counter
from datetime import date
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "api"))
from axiom.imports import po_traces as po  # noqa: E402

METADATA = "https://data.4tu.nl/v2/articles/12715853"
ARCHIVE = "https://icpmconference.org/2019/wp-content/uploads/sites/6/2019/01/log_IEEE.xes_.gz"
GZIP_BYTES = 16_901_365
GZIP_SHA = "43edc7abe7b53c75f53f91b6720ba20878de8a3216b5202ae22a0442b92e9c9a"
XES_BYTES = 728_558_522
XES_MD5 = "4eb909242351193a61e1c15b9c3cc814"
XES_SHA = "af63bc687fc4152f2123b05c3af7772b37ef3fce2d3f67f812666c9e356baae7"


def flag(value):
    return {"true": "yes", "false": "no"}.get((value or "").lower(), "unknown")


def attributes(element, allowed):
    result = {}
    for child in element:
        key = child.get("key")
        if key in allowed:
            if key in result:
                raise ValueError("ambiguous attribute")
            result[key] = child.get("value", "")
    return result


def extract(stream, *, traces: int, events: int):
    """Internal parser, called only for authenticated bytes and unit fixtures."""
    writer_out = io.StringIO()
    output = csv.writer(writer_out, lineterminator="\n")
    output.writerow(po.COLUMNS)
    picked, seen = Counter(), Counter()
    line_ids = set()
    lines = total = retained = 0
    parser = ET.iterparse(stream, events=("start", "end"))
    _, root = next(parser)
    for boundary, node in parser:
        if boundary != "end" or not node.tag.endswith("trace"):
            continue
        lines += 1
        attrs = attributes(node, {"concept:name", "Item Type", "Goods Receipt", "GR-Based Inv. Verif."})
        key = attrs.get("concept:name", "")
        if not key:
            raise ValueError("unidentified purchase line")
        token = hashlib.sha256(key.encode()).digest()
        if token in line_ids:
            raise ValueError("duplicate purchase line")
        line_ids.add(token)
        goods = flag(attrs.get("Goods Receipt"))
        iv = flag(attrs.get("GR-Based Inv. Verif."))
        kind = attrs.get("Item Type", "").strip().casefold()
        consignment = "yes" if kind == "consignment" else "no" if kind else "unknown"
        category = po.policy(goods, iv, consignment)
        seen[category] += 1
        # Selection is independent of event names, clock quality and outcomes.
        select = picked[category] < po.ALLOCATION.get(category, 0)
        records = [e for e in node if e.tag.endswith("event")]
        total += len(records)
        if lines > traces or total > events or len(records) > 10_000:
            raise ValueError("unexpected source count")
        if select:
            if not records or retained + len(records) > 10_000:
                raise ValueError("empty line or retained event limit")
            picked[category] += 1
            name = f"line-{sum(picked.values()):02}"
            for index, event in enumerate(records, 1):
                pair = attributes(event, {"concept:name", "time:timestamp"})
                action = pair.get("concept:name", "")
                code = po.ACTIVITIES.get(action) or "other_" + hashlib.sha256(action.encode()).hexdigest()[:12]
                at = po.normalized_time(pair.get("time:timestamp", ""))
                output.writerow((name, lines, index, len(records), code, at, goods, iv,
                                 consignment, "unknown", "public"))
                retained += 1
        node.clear()
        root.clear()
    if total != events or lines != traces:
        raise ValueError("source count mismatch")
    if dict(picked) != po.ALLOCATION:
        raise ValueError("policy allocation incomplete")
    return writer_out.getvalue(), {
        "lines": lines, "events": total, "policy_counts": dict(seen),
        "retained_lines": sum(picked.values()), "retained_events": retained,
        "excluded_lines": lines - sum(picked.values()), "excluded_events": total - retained,
    }


def checked(data: bytes):
    if len(data) != GZIP_BYTES or hashlib.sha256(data).hexdigest() != GZIP_SHA:
        raise ValueError("organizer archive mismatch")
    sha, md5, size = hashlib.sha256(), hashlib.md5(usedforsecurity=False), 0
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as source:
        while part := source.read(512 * 1024):
            size += len(part)
            if size > XES_BYTES:
                raise ValueError("unexpected uncompressed size")
            sha.update(part)
            md5.update(part)
    if size != XES_BYTES or md5.hexdigest() != XES_MD5 or sha.hexdigest() != XES_SHA:
        raise ValueError("publisher identity mismatch")
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as source:
        return extract(source, traces=251_734, events=1_595_923)


def write(data: bytes, out: Path, retrieved: date):
    manifest = out.with_suffix(".json")
    if out.suffix != ".csv" or out.exists() or manifest.exists() or retrieved > date.today():
        raise ValueError("choose a new CSV/JSON pair and a valid retrieval date")
    text, counts = checked(data)
    if po.csv_digest(text) != po.PUBLIC_SHA:
        raise ValueError("derivative differs from this transform's pinned observation key")
    receipt = {
        "dataset": "BPI Challenge 2019", "doi": po.DOI, "version": 1,
        "creator": "Boudewijn van Dongen", "publisher": "4TU.ResearchData",
        "license": "CC BY 4.0", "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "metadata": METADATA, "archive": ARCHIVE, "policy_source": po.RULE,
        "retrieved": retrieved.isoformat(), "gzip_bytes": GZIP_BYTES, "gzip_sha256_local": GZIP_SHA,
        "xes_bytes": XES_BYTES, "xes_md5_publisher": XES_MD5, "xes_sha256_local": XES_SHA,
        "transform": po.VERSION, "csv_sha256_lf": po.csv_digest(text),
        "selection": "First lines in source order per policy, before reading outcomes. All events for each selected line.",
        "allocation": po.ALLOCATION, "counts": counts, "synthetic": False,
        "changes": "Trace and event ordinals only; item labels replaced. UTC instants, coded activities, policy flags. No people, companies, values or original IDs.",
        "limits": "Not representative. Unknown observation horizon. No inferred approval, paid status, matching, labor or causality.",
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("x", encoding="utf-8", newline="") as f:
        f.write(text)
    with manifest.open("x", encoding="utf-8", newline="") as f:
        f.write(json.dumps(receipt, indent=2, sort_keys=True) + "\n")
    print("PO lines:", counts, "normalized digest:", receipt["csv_sha256_lf"])


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--archive", required=True, type=Path)
    args.add_argument("--retrieval-date", required=True, type=date.fromisoformat)
    args.add_argument("--out", required=True, type=Path)
    options = args.parse_args()
    try:
        with options.archive.open("rb") as handle:
            write(handle.read(GZIP_BYTES + 1), options.out, options.retrieval_date)
    except (ValueError, OSError, ET.ParseError) as error:
        args.error(str(error))
