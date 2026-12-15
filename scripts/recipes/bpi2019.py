#!/usr/bin/env python3
"""BPI Challenge 2019 recipe: one bounded purchase-item subset, all its events.

Legacy four-column adapter. This cannot verify the line policy, causal controls
or original archive. Use bpi2019_xes.py for the hash-verified public derivative.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "api"))
from axiom.imports.po_traces import normalized_time  # noqa: E402

from _common import Source, provenance, write_json

TRANSFORM_VERSION = "bpi2019/2"
REQUIRED = ["purchase_item", "activity", "timestamp", "user"]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--purchase-item", required=True)
    parser.add_argument("--retrieval-date", default="fixture")
    parser.add_argument("--fixture", action="store_true")
    parser.add_argument("--sha256", help="Pinned SHA-256 of the input bytes; required for public extracts")
    args = parser.parse_args()

    path = Path(args.csv)
    source = Source(path, args)
    selected = []
    source_rows = 0
    for row in source.rows(REQUIRED):
        item = row["purchase_item"].strip()
        if not item:
            continue
        source_rows += 1
        if item == args.purchase_item:
            if len(selected) >= 10_000:
                raise SystemExit("purchase item event limit exceeded")
            selected.append(row)
    if not selected:
        raise SystemExit("that purchase item is not in the source")

    def before(left: str, right: str) -> bool | None:
        pair = [[normalized_time(row["timestamp"].strip()) for row in selected
                 if row["activity"].strip() == code] for code in (left, right)]
        if any(len(values) != 1 or not values[0] for values in pair):
            return None
        if any(row["activity"].strip() in {"receipt_reversal", "invoice_reversal",
                                           "cancel_goods_receipt", "cancel_invoice_receipt"} for row in selected):
            return None
        a, b = pair[0][0], pair[1][0]
        return a < b if a != b else None

    actors = {(row.get("user") or "").strip() for row in selected}
    batch_users = sorted(user for user in actors if user == "system-batch" and args.fixture)

    payload = {
        "provenance": provenance(
            dataset="BPI Challenge 2019",
            publisher="4TU.ResearchData (declared by caller; not authenticated by this adapter)",
            licence="CC BY 4.0 (see the dataset record)",
            retrieval_date=args.retrieval_date,
            source_sha256=source.checksum(),
            transform_version=TRANSFORM_VERSION,
            synthetic_fixture=bool(args.fixture),
            subset_key=args.purchase_item,
        ),
        "grain": "purchase item; every event for the selected item is retained",
        "counts": {"events": len(selected), "actors": len(actors), "source_rows": source_rows},
        "batch_users_kept_apart": batch_users,
        "controls": {
            "receipt_before_invoice": before("goods_receipt", "invoice_received"),
            "release_awaits_receipt": before("goods_receipt", "release"),
        },
        "events": [
            {
                "activity": row["activity"].strip(),
                "timestamp": (row.get("timestamp") or "").strip(),
                "user": (row.get("user") or "").strip() if args.fixture else None,
            }
            for row in selected
        ],
        "limits": [
            "Amounts in the public log are anonymized; no monetary comparison is derived.",
            "Legacy controls are posting order only; null means unknown. No causal wait or approval inferred.",
            "Input order retained. No human/batch inference outside the fixture, policy not verified.",
        ],
    }
    write_json(Path(args.out), payload)
    print("bpi:", payload["counts"], payload["controls"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
