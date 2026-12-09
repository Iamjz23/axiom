"""One parsed-row representation for every import consumer (handbook DATA-1).

The review found the two defects this file exists to prevent: a declared whole
quantity of `1.9` became `1` because the preview truncated it, and event
extraction re-parsed the same rows independently, so a row the preview had
quarantined still produced a keyed event with no sign that its amount was
unusable.

Every physical record now has exactly one disposition:

* `excluded` — no case key, so it belongs to no case;
* `quarantined` — a financial or chronological value cannot be normalized;
* `eligible` — positive whole units with a usable amount;
* `cancellation` — negative whole units, kept apart from a second sale.

Eligibility flags (finances, chronology, a named role) are independent and are
never added to the disposition counts. A quarantined row may still be admissible
as an observation; the event says `trace_only` and its amount stays out of the
economics.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation

from .mapping import Mapping, MappingProblem, _parse_time, check_mapping

EXCLUDED = "excluded"
QUARANTINED = "quarantined"
ELIGIBLE = "eligible"
CANCELLATION = "cancellation"
DISPOSITIONS = (ELIGIBLE, CANCELLATION, QUARANTINED, EXCLUDED)

#: Reasons that make a row financially unusable (they quarantine it).
QUARANTINE_REASONS = {
    "bad_quantity",
    "fractional_quantity",
    "bad_price",
    "fractional_price",
    "bad_timestamp",
}


@dataclass(frozen=True)
class ParsedRow:
    ordinal: int
    line: int
    key: str | None
    raw: dict[str, str]
    quantity: int | None
    price_minor: int | None
    timestamp: datetime | None
    activity: str | None
    role: str | None
    parent_key: str | None
    disposition: str
    reasons: tuple[str, ...] = ()
    #: Independent eligibility flags, never summed into the disposition counts.
    finances: bool = False
    chronology: bool = False
    role_named: bool = False

    @property
    def amounts_usable(self) -> bool:
        return self.disposition == ELIGIBLE

    @property
    def purpose(self) -> str:
        return "trace" if self.disposition in {ELIGIBLE, CANCELLATION} else "trace_only"


def _whole(value: str) -> tuple[int | None, str | None]:
    """An exact whole number, or a named reason. Never truncates."""
    try:
        amount = Decimal(value)
    except (InvalidOperation, ValueError, AttributeError):
        return None, "bad_quantity"
    if amount != amount.to_integral_value():
        return None, "fractional_quantity"
    return int(amount), None


def _minor_units(value: str) -> tuple[int | None, str | None]:
    """An exact two-decimal amount, or a named reason. Never rounds."""
    try:
        amount = Decimal(value)
    except (InvalidOperation, ValueError, AttributeError):
        return None, "bad_price"
    scaled = amount * 100
    if scaled != scaled.to_integral_value():
        return None, "fractional_price"
    return int(scaled), None


def parse_rows(
    header: list[str],
    rows: list[tuple[int, dict[str, str]]],
    mapping: Mapping,
) -> list[ParsedRow]:
    """Parse once; every consumer reads this list rather than re-reading the file."""
    check_mapping(header, mapping)
    parsed: list[ParsedRow] = []
    for ordinal, (line, row) in enumerate(rows, start=1):
        reasons: list[str] = []
        key = (row.get(mapping.case_key) or "").strip() or None

        quantity: int | None = None
        if mapping.quantity:
            quantity, reason = _whole((row.get(mapping.quantity) or "").strip())
            if reason:
                reasons.append(reason)

        price: int | None = None
        if mapping.unit_price:
            price, reason = _minor_units((row.get(mapping.unit_price) or "").strip())
            if reason:
                reasons.append(reason)

        timestamp: datetime | None = None
        chronology = not bool(mapping.timestamp)
        if mapping.timestamp:
            raw_time = (row.get(mapping.timestamp) or "").strip()
            if raw_time:
                try:
                    timestamp = _parse_time(raw_time, mapping)
                    chronology = True
                except (MappingProblem, ValueError):
                    reasons.append("bad_timestamp")
            else:
                # A missing timestamp is unknown ordering, not a bad row: the
                # handbook asks the trace to state the uncertainty.
                reasons.append("missing_timestamp")

        activity = (row.get(mapping.activity) or "").strip() if mapping.activity else ""
        role = (row.get(mapping.role) or "").strip() if mapping.role else ""
        parent_key = (row.get(mapping.parent_key) or "").strip() if mapping.parent_key else ""

        problems = [reason for reason in reasons if reason in QUARANTINE_REASONS]
        if not key:
            disposition = EXCLUDED
        elif problems:
            disposition = QUARANTINED
        elif quantity is not None and quantity < 0:
            disposition = CANCELLATION
        else:
            disposition = ELIGIBLE

        parsed.append(
            ParsedRow(
                ordinal=ordinal,
                line=line,
                key=key,
                raw=row,
                quantity=quantity,
                price_minor=price,
                timestamp=timestamp,
                activity=activity or None,
                role=role or None,
                parent_key=parent_key or None,
                disposition=disposition,
                reasons=tuple(reasons),
                finances=not problems and (mapping.quantity is None or quantity is not None),
                chronology=chronology,
                role_named=bool(role),
            )
        )
    return parsed


def dispositions(parsed: list[ParsedRow]) -> dict[str, int]:
    """Exactly one disposition per record, and the counts must add up."""
    counts = {name: 0 for name in DISPOSITIONS}
    for item in parsed:
        counts[item.disposition] += 1
    counts["records"] = len(parsed)
    return counts


__all__ = [
    "CANCELLATION",
    "DISPOSITIONS",
    "ELIGIBLE",
    "EXCLUDED",
    "ParsedRow",
    "QUARANTINED",
    "dispositions",
    "parse_rows",
]
