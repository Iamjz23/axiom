#!/usr/bin/env python3
"""UCI Online Retail (dataset 352) recipe: count and trace only, GBP preserved.

The publisher ships sterling. The serial engine accepts CAD and USD, so this
recipe deliberately does not convert: rows, invoices, cancellations and the GBP
value are produced, while any monetary comparison is suppressed with a named
reason. Public data describes one historical retailer; labour, demand and
acquisition cost need other sources.
"""

from __future__ import annotations

import argparse
import csv
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

from _common import provenance, sha256_file, write_json

TRANSFORM_VERSION = "uci-retail/1"
REQUIRED = ["InvoiceNo", "StockCode", "Quantity", "UnitPrice", "Country"]


def money(value: Decimal) -> str:
    return str(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--retrieval-date", default="fixture")
    parser.add_argument("--fixture", action="store_true")
    args = parser.parse_args()

    path = Path(args.csv)
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        missing = [name for name in REQUIRED if name not in (reader.fieldnames or [])]
        if missing:
            raise SystemExit("missing columns: " + ", ".join(missing))
        rows = list(reader)

    invoices: set[str] = set()
    cancellations = 0
    returned_units = 0
    positive_units = 0
    gross = Decimal("0")
    net = Decimal("0")
    countries: set[str] = set()
    for row in rows:
        invoice = (row.get("InvoiceNo") or "").strip()
        quantity = Decimal((row.get("Quantity") or "0").strip() or "0")
        price = Decimal((row.get("UnitPrice") or "0").strip() or "0")
        line = quantity * price
        if quantity > 0:
            gross += line
        net += line
        countries.add((row.get("Country") or "").strip())
        if invoice.startswith("C"):
            cancellations += 1
            returned_units += abs(int(quantity))
        else:
            invoices.add(invoice)
            if quantity > 0:
                positive_units += int(quantity)

    payload = {
        "provenance": provenance(
            dataset="UCI Online Retail",
            dataset_id=352,
            publisher="UCI Machine Learning Repository",
            licence="CC BY 4.0",
            retrieval_date=args.retrieval_date,
            source_sha256=sha256_file(path),
            transform_version=TRANSFORM_VERSION,
            synthetic_fixture=bool(args.fixture),
        ),
        "grain": "one invoice line; invoice identifiers stay text",
        "currency": "GBP",
        "monetary_policy": {
            "comparison_allowed": False,
            "reason": "No tested currency policy or sourced GBP conversion exists; counts and traces are qualified, monetary comparisons are suppressed.",
        },
        "counts": {
            "rows": len(rows),
            "invoices": len(invoices),
            "cancellation_rows": cancellations,
            "returned_units": returned_units,
            "positive_units": positive_units,
            "countries": len(countries),
        },
        "values": {"gross_gbp": money(gross), "net_gbp": money(net)},
    }
    write_json(Path(args.out), payload)
    print("uci:", payload["counts"], payload["values"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
