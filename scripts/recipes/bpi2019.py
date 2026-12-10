#!/usr/bin/env python3
"""BPI Challenge 2019 recipe: one bounded purchase-item subset, all its events.

The archive is a 2019 process-mining event log. The recipe selects a stable
purchase-item id, keeps every related event for that item, and reports the two
controls the handbook asks for: a receipt before the invoice, and a release that
waits for a receipt. Actors and amounts are anonymized upstream; batch users are
kept distinct from human actors where the log allows it.
"""

from __future__ import annotations

import argparse
import csv
from pathlib import Path

from _common import provenance, sha256_file, write_json

TRANSFORM_VERSION = "bpi2019/1"
REQUIRED = ["purchase_item", "activity", "timestamp", "user"]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--purchase-item", required=True)
    parser.add_argument("--retrieval-date", default="fixture")
    parser.add_argument("--fixture", action="store_true")
    args = parser.parse_args()

    path = Path(args.csv)
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        missing = [name for name in REQUIRED if name not in (reader.fieldnames or [])]
        if missing:
            raise SystemExit("missing columns: " + ", ".join(missing))
        rows = [row for row in reader if (row.get("purchase_item") or "").strip()]

    selected = [row for row in rows if row["purchase_item"].strip() == args.purchase_item]
    selected.sort(key=lambda row: ((row.get("timestamp") or ""), row["activity"]))
    if not selected:
        raise SystemExit("that purchase item is not in the source")

    def when(activity: str) -> str | None:
        for row in selected:
            if row["activity"].strip() == activity:
                return (row.get("timestamp") or "").strip()
        return None

    receipt = when("goods_receipt")
    invoice = when("invoice_received")
    release = when("release")
    actors = {(row.get("user") or "").strip() for row in selected}
    batch_users = sorted(user for user in actors if "batch" in user.lower())

    payload = {
        "provenance": provenance(
            dataset="BPI Challenge 2019",
            publisher="Eindhoven University of Technology (4TU.ResearchData)",
            licence="CC BY 4.0 (see the dataset record)",
            retrieval_date=args.retrieval_date,
            source_sha256=sha256_file(path),
            transform_version=TRANSFORM_VERSION,
            synthetic_fixture=bool(args.fixture),
            subset_key=args.purchase_item,
        ),
        "grain": "purchase item; every event for the selected item is retained",
        "counts": {"events": len(selected), "actors": len(actors), "source_rows": len(rows)},
        "batch_users_kept_apart": batch_users,
        "controls": {
            "receipt_before_invoice": bool(receipt and invoice and receipt < invoice),
            "release_awaits_receipt": bool(release and receipt and release >= receipt),
        },
        "events": [
            {
                "activity": row["activity"].strip(),
                "timestamp": (row.get("timestamp") or "").strip(),
                "user": (row.get("user") or "").strip(),
            }
            for row in selected
        ],
        "limits": [
            "Amounts in the public log are anonymized; no monetary comparison is derived.",
            "Trace order is observed order in this sample, not a causal claim.",
        ],
    }
    write_json(Path(args.out), payload)
    print("bpi:", payload["counts"], payload["controls"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
