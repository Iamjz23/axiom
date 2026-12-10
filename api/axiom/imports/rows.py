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

import re
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation, Underflow, localcontext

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
    "non_finite_quantity",
    "quantity_out_of_range",
    "bad_price",
    "fractional_price",
    "non_finite_price",
    "price_out_of_range",
    "negative_price",
    "value_out_of_range",
    "bad_timestamp",
    # R5-6: a record whose width differs from the header's cannot be trusted to
    # have its cells under the right names (an unquoted delimiter shifts them).
    "extra_columns",
    "missing_columns",
}

# Declared bounds (handbook DATA-1: "validate finite decimals, bounds, sign
# policy, precision"). They are far above any real extract and far below the
# 64-bit integers the receipt is stored in: 50,000 rows at the value cap sum to
# 5e17, under SQLite's 9.2e18.
#: Largest absolute whole quantity on one row.
MAX_QUANTITY = 10**9
#: Largest absolute unit price, and largest absolute line value (quantity x
#: price), in minor units (10^13 minor units = 10^11 major units).
MAX_MINOR_UNITS = 10**13
#: Longest numeric cell read at all; longer text cannot be a quantity or price.
MAX_NUMBER_CHARS = 64
#: Price precision: exactly two decimal places, never rounded.
PRICE_SCALE = 100

_NUMBER = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$", re.ASCII)
_NON_FINITE = {"inf", "infinity", "nan", "snan"}
#: A decimal whose adjusted exponent exceeds this is out of range for either
#: bound, so it is rejected before any arithmetic or int() on a giant value.
_MAX_ADJUSTED = 20


@dataclass(frozen=True)
class ParsedRow:
    #: R5-1: the record's 1-based ordinal among the file's data records. NOT a line
    #: number: a quoted field can span lines, so `line`..`end_line` is the
    #: physical range the record occupies.
    ordinal: int
    #: The physical line the record starts on.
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
    #: The physical line the record ends on (equal to `line` for a one-line record).
    end_line: int = 0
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


def _decimal(value: str, kind: str) -> tuple[Decimal | None, str | None]:
    """A finite, in-bounds-to-compute decimal, or a named reason. Never raises.

    ASCII digits only (Python's Decimal also accepts `1_0` and non-ASCII digits),
    no Infinity/NaN/sNaN, and a magnitude check before any arithmetic so `1e400`
    or `1e999999999` is a reason rather than a giant integer or an overflow.
    """
    if value.lstrip("+-").lower() in _NON_FINITE:
        return None, f"non_finite_{kind}"
    if len(value) > MAX_NUMBER_CHARS or not _NUMBER.match(value):
        return None, f"bad_{kind}"
    try:
        amount = Decimal(value)
    except (InvalidOperation, ValueError):  # pragma: no cover - the pattern guards this
        return None, f"bad_{kind}"
    if not amount.is_finite():  # pragma: no cover - the pattern guards this
        return None, f"non_finite_{kind}"
    if amount != 0 and amount.adjusted() > _MAX_ADJUSTED:
        return None, f"{kind}_out_of_range"
    return amount, None


def _whole(value: str) -> tuple[int | None, str | None]:
    """An exact whole number within +/-MAX_QUANTITY, or a named reason. Never truncates."""
    amount, reason = _decimal(value, "quantity")
    if reason:
        return None, reason
    try:
        with localcontext() as context:
            context.prec = 100
            if amount != amount.to_integral_value():
                return None, "fractional_quantity"
            whole = int(amount)
    except ArithmeticError:  # pragma: no cover - bounded above
        return None, "bad_quantity"
    if abs(whole) > MAX_QUANTITY:
        return None, "quantity_out_of_range"
    return whole, None


def _minor_units(value: str) -> tuple[int | None, str | None]:
    """An exact two-decimal amount within +/-MAX_MINOR_UNITS, or a named reason. Never rounds."""
    amount, reason = _decimal(value, "price")
    if reason:
        return None, reason
    # `Decimal("1e-2000000")` is a valid decimal whose product underflows to 0
    # under the context's exponent floor, which would read as an exact 0.00.
    # Any nonzero amount whose last significant digit is below the cent is
    # fractional, however far below (trailing zeros such as "10.0000" are not).
    if amount != 0:
        sign, digits, exponent = amount.as_tuple()
        trailing = len(digits) - len(("".join(map(str, digits))).rstrip("0"))
        if isinstance(exponent, int) and exponent + trailing < -2:
            return None, "fractional_price"
    try:
        # The ambient context rounds at 28 digits, which would let
        # 10.00000000000000000000000000001 pass as exactly 10.00.
        with localcontext() as context:
            context.prec = 100
            context.traps[Underflow] = True
            scaled = amount * PRICE_SCALE
            if scaled != scaled.to_integral_value():
                return None, "fractional_price"
            minor = int(scaled)
    except ArithmeticError:  # pragma: no cover - bounded above
        return None, "bad_price"
    if abs(minor) > MAX_MINOR_UNITS:
        return None, "price_out_of_range"
    return minor, None


def parse_rows(
    header: list[str],
    rows: list[tuple[int, dict[str, str]]],
    mapping: Mapping,
) -> list[ParsedRow]:
    """Parse once; every consumer reads this list rather than re-reading the file."""
    check_mapping(header, mapping)
    parsed: list[ParsedRow] = []
    for record in rows:
        line, row, end_line, ordinal = record.line, record.row, record.end_line, record.record
        reasons: list[str] = []
        if record.width > len(header):
            reasons.append("extra_columns")
        elif record.width < len(header):
            reasons.append("missing_columns")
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
            elif price is not None and price < 0:
                # R5-5 (sign policy): a negative QUANTITY is a cancellation, which is
                # a stated event. A negative PRICE has no such meaning here and, with
                # a negative quantity, would turn a cancellation into a positive
                # amount; it is quarantined by name rather than summed.
                reasons.append("negative_price")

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

        if (
            quantity is not None
            and price is not None
            and abs(quantity * price) > MAX_MINOR_UNITS
        ):
            reasons.append("value_out_of_range")

        problems = [reason for reason in reasons if reason in QUARANTINE_REASONS]
        ragged = "extra_columns" in problems or "missing_columns" in problems
        if ragged:
            # A ragged record may have lost or shifted its key, so it is
            # quarantined for that before it is called "no case key".
            disposition = QUARANTINED
        elif not key:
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
                end_line=end_line,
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
