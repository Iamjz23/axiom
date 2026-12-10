"""Column mapping and deliberate normalization.

Nothing here guesses. A case key is required, a currency must be declared, a
timestamp is parsed only with a stated format and zone policy, and a unit that
cannot be resolved stays in the preview as a problem rather than becoming a
number. Negative quantities are cancellations, not silently negative sales.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import asdict, dataclass, field, field
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


_OFFSET = re.compile(r"^(?:UTC)?(?P<sign>[+-])(?P<hours>\d{2}):(?P<minutes>\d{2})$")


def zone_policy(name: str):
    """A fixed offset always works; an IANA name needs a platform tz database."""
    if name in {"UTC", "Z", "+00:00", "-00:00"}:
        return timezone.utc
    match = _OFFSET.match(name)
    if match:
        delta = timedelta(
            hours=int(match.group("hours")), minutes=int(match.group("minutes"))
        )
        return timezone(-delta if match.group("sign") == "-" else delta)
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise MappingProblem(
            f"“{name}” is not an offset like +00:00, and this platform has no IANA time "
            "zone database. Declare the offset the file was recorded in."
        ) from error

MAX_PREVIEW_CASES = 40
MAX_PROBLEMS = 200


class MappingProblem(ValueError):
    """The mapping itself is not usable (as opposed to one bad row)."""


@dataclass(frozen=True)
class Mapping:
    case_key: str
    currency: str
    quantity: str | None = None
    unit_price: str | None = None
    activity: str | None = None
    timestamp: str | None = None
    # Handbook 4 line 191: the parent object a case belongs to, when the file
    # carries one (an item's order, an offer's application).
    parent_key: str | None = None
    # Handbook 4: the actor a row names, when the file carries one.
    role: str | None = None
    time_format: str | None = None
    time_zone: str | None = None
    locale: str = "en-CA"
    delimiter: str = ","
    # Per-column permission (handbook section 2: "an imported file is one source,
    # so marking the file shareable authorizes every column"). A column is
    # shareable only when it is named here as shareable; an empty map means no
    # column has been cleared, so the file stays private.
    column_scopes: dict[str, str] = field(default_factory=dict)

    def share_scope(self, header: list[str] | None = None) -> str:
        """Shareable only when EVERY header column was explicitly cleared.

        A partial map used to pass `all()` over its own entries, so clearing one
        column of a ten-column file authorized the whole file. With a header, the
        coverage requirement is explicit; a new column starts private because it
        is not in the map.
        """
        if not self.column_scopes:
            return "private"
        required = set(header) if header is not None else set(self.column_scopes)
        if not required or not required.issubset(self.column_scopes):
            return "private"
        return (
            "shareable"
            if all(self.column_scopes[column] == "shareable" for column in required)
            else "private"
        )

    def fingerprint(self, file_digest: str) -> str:
        payload = json.dumps(
            {"mapping": asdict(self), "file": file_digest},
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()


@dataclass
class Problem:
    row: int
    reason: str
    code: str


@dataclass
class CaseRollup:
    key: str
    lines: int = 0
    units: int = 0
    value_minor: int = 0
    first_row: int = 0
    last_row: int = 0
    has_cancellation: bool = False
    activities: list[str] = field(default_factory=list)


@dataclass
class Preview:
    fingerprint: str
    mapping: Mapping
    detected: dict[str, str]
    totals: dict[str, int]
    cohort: dict[str, object]
    cases: list[CaseRollup]
    problems: list[Problem]
    warnings: list[str]

    def cohorts(self) -> dict[str, int]:
        """The counts the handbook asks a preview to display.

        Each is read from the parse that produced this preview, never guessed:
        a row without a case key is excluded, a row that cannot be normalized is
        quarantined, a case with no positive units is still open, and a case with
        a cancellation line is an exception case.
        """
        eligible = self.cohort.get("cases", 0)
        cancellation_cases = self.cohort.get("cancellation_cases", 0)
        # R5-4: counted over EVERY case before the display list is cut to
        # MAX_PREVIEW_CASES, so a file with more cases than the list holds still
        # reports its true open and exception counts.
        open_cases = int(self.cohort.get("open_cases", 0))
        exception_cases = int(self.cohort.get("exception_cases", 0))
        return {
            "imported": int(self.totals.get("imported", 0)),
            "excluded": int(self.totals.get("excluded", 0)),
            "unresolved": int(self.totals.get("quarantined", 0)),
            "quarantined": int(self.totals.get("quarantined", 0)),
            "distinct_cases": int(eligible) + int(cancellation_cases),
            "open_cases": open_cases,
            "exception_cases": exception_cases,
        }

    def to_dict(self) -> dict[str, object]:
        return {
            "fingerprint": self.fingerprint,
            "mapping": asdict(self.mapping),
            "detected": self.detected,
            "totals": self.totals,
            "cohort": self.cohort,
            "cohorts": self.cohorts(),
            "cases": [asdict(case) for case in self.cases],
            "problems": [asdict(problem) for problem in self.problems],
            "warnings": self.warnings,
        }


def _column_type(rows: list, column: str) -> str:
    seen = {"integer": 0, "decimal": 0, "text": 0}
    for record in rows[:200]:
        value = (record.row.get(column) or "").strip()
        if not value:
            continue
        try:
            int(value)
            seen["integer"] += 1
            continue
        except ValueError:
            pass
        try:
            Decimal(value)
            seen["decimal"] += 1
        except InvalidOperation:
            seen["text"] += 1
    if seen["integer"] and not seen["decimal"] and not seen["text"]:
        return "integer"
    if seen["decimal"] and not seen["text"]:
        return "decimal"
    return "text"


def _parse_time(value: str, mapping: Mapping) -> datetime:
    """Parse with the stated format; attach the zone only when one was declared.

    A file whose timestamps carry no zone is still readable, but the preview
    says event order is not asserted rather than inventing a zone.
    """
    if not mapping.time_format:
        raise MappingProblem("A timestamp column needs a stated format.")
    parsed = datetime.strptime(value.strip(), mapping.time_format)
    if parsed.tzinfo is None and mapping.time_zone:
        parsed = parsed.replace(tzinfo=zone_policy(mapping.time_zone))
    return parsed


def check_mapping(header: list[str], mapping: Mapping) -> None:
    # parent_key belongs here: a mapping that names a parent column the file does
    # not have imported every row with a NULL parent and no warning at all.
    for role in ("case_key", "quantity", "unit_price", "activity", "timestamp", "parent_key", "role"):
        column = getattr(mapping, role)
        if column and column not in header:
            raise MappingProblem(f"The mapping names {role} column “{column}”, which is not in the file.")
    if mapping.timestamp and not mapping.time_format:
        raise MappingProblem("Say how timestamps are written before importing them.")
    if mapping.time_format and mapping.time_zone:
        zone_policy(mapping.time_zone)
    if not mapping.currency or len(mapping.currency) != 3:
        raise MappingProblem("Declare the file's currency as a three-letter code; never relabel it.")
    if mapping.delimiter not in {",", ";", "\t", "|"}:
        raise MappingProblem("Supported delimiters are comma, semicolon, tab and pipe.")


def preview(
    header: list[str],
    rows: list,
    mapping: Mapping,
    file_digest: str,
    parsed: list | None = None,
) -> Preview:
    """Normalize deliberately from ONE parsed-row list; name every omission.

    The row dispositions (eligible / cancellation / quarantined / excluded) are
    counted exactly once each, and the flags beside them are independent.
    """
    check_mapping(header, mapping)
    from .rows import CANCELLATION, EXCLUDED, QUARANTINED, parse_rows

    if parsed is None:
        parsed = parse_rows(header, rows, mapping)
    messages = {
        "bad_quantity": "quantity is not a whole number",
        "fractional_quantity": "quantity is fractional; whole units only",
        "non_finite_quantity": "quantity is not a finite number (Infinity or NaN)",
        "quantity_out_of_range": "quantity is beyond the supported range (1,000,000,000 units)",
        "bad_price": "unit price is not a decimal amount",
        "fractional_price": "unit price has more than two decimal places",
        "non_finite_price": "unit price is not a finite number (Infinity or NaN)",
        "price_out_of_range": "unit price is beyond the supported range (10^13 minor units)",
        "value_out_of_range": "quantity times unit price is beyond the supported range (10^13 minor units)",
        "bad_timestamp": "timestamp does not match the stated format",
        "negative_price": "unit price is negative; only a negative quantity is read as a cancellation",
        "extra_columns": "row has more cells than the header names; an unquoted delimiter may have split a value",
        "missing_columns": "row has fewer cells than the header names; a cell is missing or shifted",
    }
    cases: dict[str, CaseRollup] = {}
    problems: list[Problem] = []
    counts = {
        "records": len(parsed),
        "rows": len(rows),
        "imported": 0,
        "excluded": 0,
        "cancellations": 0,
        "quarantined": 0,
    }
    currency = mapping.currency
    total_units = 0
    total_value = 0
    missing_timestamps = 0
    for item in parsed:
        if "missing_timestamp" in item.reasons:
            missing_timestamps += 1
        if item.disposition == EXCLUDED:
            counts["excluded"] += 1
            if len(problems) < MAX_PROBLEMS:
                problems.append(Problem(item.line, "missing case key", "missing_case_key"))
            continue
        if item.disposition == QUARANTINED:
            counts["quarantined"] += 1
            # A ragged record's other reasons are consequences of the shifted or
            # missing cells (a missing price reads as a bad price), so the width
            # is the one explanation shown.
            ragged = [r for r in item.reasons if r in {"extra_columns", "missing_columns"}]
            for reason in ragged or item.reasons:
                if reason in messages and len(problems) < MAX_PROBLEMS:
                    problems.append(Problem(item.line, messages[reason], reason))
            continue
        case = cases.setdefault(item.key, CaseRollup(key=item.key, first_row=item.line))
        case.lines += 1
        case.last_row = item.line
        if item.disposition == CANCELLATION:
            # A cancellation is a distinct event, not a negative sale.
            case.has_cancellation = True
            counts["cancellations"] += 1
            continue
        if item.quantity is not None:
            case.units += item.quantity
            total_units += item.quantity
        if item.quantity is not None and item.price_minor is not None:
            case.value_minor += item.quantity * item.price_minor
            total_value += item.quantity * item.price_minor
        if item.activity and item.activity[:80] not in case.activities:
            case.activities.append(item.activity[:80])
        counts["imported"] += 1
    # One disposition per physical record: a total that does not add up is a
    # defect in this parser, never a rounding display.
    counted = (
        counts["imported"] + counts["excluded"] + counts["quarantined"] + counts["cancellations"]
    )
    assert counted == counts["records"], (counted, counts)

    warnings: list[str] = []
    if counts["imported"] == 0:
        # R5-2: a file with no financially eligible row is still a preview, with
        # its counts and its explained problems; refusing it hid exactly the
        # reasons an operator needs. Accepting it is what is refused
        # (`no_eligible_cases` in `commit_import`).
        warnings.append(
            "No row is financially eligible, so nothing can be accepted from this file; "
            "the problems below say why."
        )
    if mapping.timestamp and not mapping.time_zone:
        warnings.append("Timestamps were parsed without a zone; event order is not asserted.")
    if currency not in {"CAD", "USD"}:
        warnings.append(
            f"{currency} is preserved in the source layer. This release models CAD and USD only, "
            "so no monetary comparison is offered until a sourced conversion exists."
        )
    if counts["cancellations"]:
        warnings.append(
            f"{counts['cancellations']} negative row(s) are cancellations, counted separately."
        )
    if missing_timestamps:
        warnings.append(
            f"{missing_timestamps} row(s) have no timestamp; their event ordering is unknown."
        )
    if counts["excluded"] or counts["quarantined"]:
        warnings.append(
            f"{counts['excluded']} row(s) had no case key and {counts['quarantined']} could not be "
            "normalized; both stay quarantined with their row numbers."
        )

    ordered = sorted(cases.values(), key=lambda case: case.key)
    eligible = [case for case in ordered if case.lines > 0 and not (case.units == 0 and case.has_cancellation)]
    cancellation_only = [case for case in ordered if case not in eligible]
    return Preview(
        fingerprint=mapping.fingerprint(file_digest),
        mapping=mapping,
        detected={
            role: _column_type(rows, column)
            for role, column in (
                ("case_key", mapping.case_key),
                ("quantity", mapping.quantity or ""),
                ("unit_price", mapping.unit_price or ""),
                ("activity", mapping.activity or ""),
                ("timestamp", mapping.timestamp or ""),
            )
            if column
        },
        totals=counts,
        cohort={
            "cases": len(eligible),
            "cancellation_cases": len(cancellation_only),
            "units": total_units,
            "value_minor": total_value,
            "currency": currency,
            "open_cases": sum(1 for case in ordered if case.units == 0),
            "exception_cases": sum(1 for case in ordered if case.has_cancellation),
            "case_keys": [case.key for case in ordered[:MAX_PREVIEW_CASES]],
        },
        cases=ordered[:MAX_PREVIEW_CASES],
        problems=problems,
        warnings=warnings,
    )
