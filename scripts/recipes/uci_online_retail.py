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
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

from _common import Source, provenance, write_json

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
    parser.add_argument("--sha256", help="Pinned SHA-256 of the input bytes; required for public extracts")
    args = parser.parse_args()

    path = Path(args.csv)
    source = Source(path, args)
    row_count = 0

    invoices: set[str] = set()
    cancellations = 0
    returned_units = 0
    positive_units = 0
    gross = Decimal("0")
    net = Decimal("0")
    countries: set[str] = set()
    for row in source.rows(REQUIRED):
        row_count += 1
        invoice = (row.get("InvoiceNo") or "").strip()
        if not invoice:
            raise SystemExit(f"missing InvoiceNo on row {row_count}")
        try:
            quantity = Decimal(row["Quantity"].strip())
            price = Decimal(row["UnitPrice"].strip())
        except ArithmeticError:
            raise SystemExit(f"missing or invalid Quantity / UnitPrice on row {row_count}") from None
        if not quantity.is_finite() or quantity.copy_abs() > 10**9 or quantity != quantity.to_integral_value():
            raise SystemExit(f"Quantity must be a bounded whole number on row {row_count}")
        if not price.is_finite() or price.copy_abs() > 10**9 or price.as_tuple().exponent < -4:
            raise SystemExit(f"invalid UnitPrice on row {row_count}")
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
            source_sha256=source.checksum(),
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
            "rows": row_count,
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
