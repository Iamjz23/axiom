"""Column mapping, deliberate normalization and the preview facts.

Nothing here guesses. A case key is required, a currency must be declared, a
timestamp is parsed only with a stated format and zone policy, and a unit that
cannot be resolved stays in the preview as a problem rather than becoming a
number. Negative quantities are cancellations, not silently negative sales.

DATA-1 depth (W7a): the preview carries the same facts the parsed rows carry -
the immutable source identity, the mapping version, the effective grain, the
primary disposition per record, the independent per-use flags (financial,
chronological, role), duplicate/late/ambiguous/unknown rows, cancellation links
and the named monetary policy. It is one payload built from ONE parse.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import re
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from ..currency import currency_exponent


_OFFSET = re.compile(r"^(?:UTC)?(?P<sign>[+-])(?P<hours>\d{2}):(?P<minutes>\d{2})$")

#: Currencies with a tested economic policy in this release. Everything else is
#: preserved in the source layer and kept out of monetary comparisons.
SUPPORTED_CURRENCIES = ("CAD", "USD")

#: The named reason a currency outside the supported set is never compared.
UNSUPPORTED_CURRENCY_REASON = (
    "No tested currency policy or explicitly evidenced exchange conversion exists for "
    "{currency}; source rows, counts and traces are qualified, and monetary comparisons "
    "are suppressed until a tested policy exists."
)

MAX_PREVIEW_CASES = 40
MAX_PREVIEW_ROWS = 100
MAX_PROBLEMS = 200
MAX_QUESTIONS = 40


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
            f"\u201c{name}\u201d is not an offset like +00:00, and this platform has no IANA time "
            "zone database. Declare the offset the file was recorded in."
        ) from error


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
    # DATA-1/DATA-3 (W7a): the stable item identity used to link a cancellation to
    # the item it reverses, and the many-to-many object columns one row names
    # (a shipment handling row naming two orders). "grain" is the shared-event
    # grain: when declared, rows that repeat the same grain and amounts are one
    # event with several object links, counted once.
    item_key: str | None = None
    object_keys: tuple[tuple[str, str], ...] = ()
    grain: str | None = None

    def share_scope(self, header: list[str] | None = None) -> str:
        """Shareable only when EVERY header column was explicitly cleared.

        A partial map used to pass all() over its own entries, so clearing one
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

    def object_map(self) -> dict[str, str]:
        """Column -> object type, in the declared order."""
        return {column: kind for column, kind in self.object_keys}

    @property
    def effective_grain(self) -> str:
        """The column that defines one event: a declared grain, else the case key."""
        return self.grain or self.case_key

    def version(self) -> str:
        """The mapping version: a digest of every mapping decision, file-free."""
        payload = json.dumps(asdict(self), sort_keys=True, default=str)
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def __post_init__(self) -> None:
        # W9-R3: the currency code is normalised once, here, so preview, commit and re-read agree.
        if isinstance(self.currency, str):
            object.__setattr__(self, "currency", self.currency.strip().upper())

    def fingerprint(self, file_digest: str) -> str:
        payload = json.dumps(
            {"mapping": asdict(self), "file": file_digest},
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    @classmethod
    def from_mapping_json(cls, data: dict) -> "Mapping":
        """Rebuild a stored mapping, ignoring fields this release does not know.

        object_keys is stored as JSON lists; the dataclass keeps a tuple of
        pairs so the mapping stays hashable and its digest is stable.
        """
        known = {item.name for item in dataclasses.fields(cls)}
        values = {key: value for key, value in (data or {}).items() if key in known}
        if "object_keys" in values:
            values["object_keys"] = tuple(
                (str(column), str(kind)) for column, kind in values["object_keys"] or ()
            )
        return cls(**values)


@dataclass
class Problem:
    row: int
    reason: str
    code: str
    # DATA-1: the record ordinal and the physical end line, so a problem locates
    # the whole record rather than only its first line.
    ordinal: int | None = None
    end_line: int | None = None
    case_key: str | None = None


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
    # W7a: what else the case carries, counted from the same parsed rows.
    cancellations: int = 0
    reversals: int = 0
    late: int = 0
    duplicates: int = 0
    objects: list[str] = field(default_factory=list)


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
    # DATA-1/DATA-2/DATA-3 depth, all read from the same parse.
    rows: list[dict] = field(default_factory=list)
    dispositions: dict[str, int] = field(default_factory=dict)
    source: dict[str, object] = field(default_factory=dict)
    monetary: dict[str, object] = field(default_factory=dict)
    capacity: dict[str, object] = field(default_factory=dict)
    cancellations: dict[str, object] = field(default_factory=dict)
    questions: list[dict] = field(default_factory=list)
    objects: dict[str, object] = field(default_factory=dict)

    def cohorts(self) -> dict[str, int]:
        """The counts the handbook asks a preview to display.

        Each is read from the parse that produced this preview, never guessed:
        a row without a case key is excluded, a row that cannot be normalized is
        quarantined, a duplicate/late/ambiguous/unknown row is named separately,
        a case with no positive units is still open, and a case with a
        cancellation line is an exception case.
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
            # W7a dispositions, beside the legacy names above.
            "late": int(self.totals.get("late", 0)),
            "duplicates": int(self.totals.get("duplicate", 0)),
            "ambiguous": int(self.totals.get("ambiguous", 0)),
            "unknown": int(self.totals.get("unknown", 0)),
            "records": int(self.totals.get("records", 0)),
            "reversals": int(self.totals.get("reversals", 0)),
            "unresolved_cancellations": int(self.totals.get("unresolved_cancellations", 0)),
            "second_sales": int(self.totals.get("second_sales", 0)),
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
            "rows": self.rows,
            "dispositions": self.dispositions,
            "source": self.source,
            "monetary": self.monetary,
            "capacity": self.capacity,
            "cancellations": self.cancellations,
            "questions": self.questions,
            "objects": self.objects,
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


def _default_exponent(currency: str) -> int:
    from .rows import default_price_exponent

    return default_price_exponent(currency)


def check_mapping(header: list[str], mapping: Mapping, *, iso: bool = True) -> None:
    # parent_key belongs here: a mapping that names a parent column the file does
    # not have imported every row with a NULL parent and no warning at all.
    for role in ("case_key", "quantity", "unit_price", "activity", "timestamp", "parent_key", "role"):
        column = getattr(mapping, role)
        if column and column not in header:
            raise MappingProblem(f"The mapping names {role} column \u201c{column}\u201d, which is not in the file.")
    if mapping.timestamp and not mapping.time_format:
        raise MappingProblem("Say how timestamps are written before importing them.")
    if mapping.time_format and mapping.time_zone:
        zone_policy(mapping.time_zone)
    if not mapping.currency or len(mapping.currency) != 3:
        raise MappingProblem("Declare the file's currency as a three-letter code; never relabel it.")
    # W9-R4: the ISO refusal is for a NEW mapping (preview, commit); a committed import is re-read at
    # its stored price_exponent whatever its code, so saved data never becomes unreadable.
    if iso and currency_exponent(mapping.currency) is None:
        raise MappingProblem(
            f"\u201c{mapping.currency}\u201d is not an ISO 4217 currency code; declare the file's real currency."
        )
    if mapping.delimiter not in {",", ";", "\t", "|"}:
        raise MappingProblem("Supported delimiters are comma, semicolon, tab and pipe.")
    # DATA-1/DATA-3: the object-grain columns and the stable item identity are
    # part of the mapping, and a column the file does not have is refused here
    # rather than silently importing NULLs.
    if mapping.item_key and mapping.item_key not in header:
        raise MappingProblem(
            f"The mapping names item_key column \u201c{mapping.item_key}\u201d, which is not in the file."
        )
    if mapping.grain and mapping.grain not in header:
        raise MappingProblem(
            f"The mapping names grain column \u201c{mapping.grain}\u201d, which is not in the file."
        )
    seen: set[str] = set()
    for column, kind in mapping.object_keys:
        if not column or column not in header:
            raise MappingProblem(
                f"The mapping names object column \u201c{column}\u201d, which is not in the file."
            )
        if column in seen:
            raise MappingProblem(f"The mapping names object column \u201c{column}\u201d twice.")
        seen.add(column)
        if not kind or len(kind) > 40:
            raise MappingProblem(
                f"Object column \u201c{column}\u201d needs an object type of 1 to 40 characters."
            )


def monetary_policy(currency: str) -> dict[str, object]:
    """Whether money in this currency may be compared, and the named reason.

    The handbook is explicit: the UCI publisher specifies sterling, and until
    GBP has a tested economic policy or an evidenced conversion, the count and
    trace path is qualified and incompatible monetary comparisons are suppressed.
    Suppression is about COMPARISON; the source value stays visible.
    """
    supported = currency in SUPPORTED_CURRENCIES
    return {
        "currency": currency,
        "source_currency_visible": True,
        "comparison_allowed": supported,
        "policy": "tested_currency_policy" if supported else "no_tested_currency_policy",
        "tested": supported,
        "reason": (
            f"{currency} has a tested policy in this release."
            if supported
            else UNSUPPORTED_CURRENCY_REASON.format(currency=currency)
        ),
    }


def preview(
    header: list[str],
    rows: list,
    mapping: Mapping,
    file_digest: str,
    parsed: list | None = None,
    *,
    source_version: int = 1,
    capacity=None,
) -> Preview:
    """Normalize deliberately from ONE parsed-row list; name every omission.

    The row dispositions are counted exactly once each, and the flags beside them
    are independent. Every payload block is derived from the same parsed list, so
    the preview, the row reader and the receipt cannot disagree about a row.
    """
    # parsed rows come from parse_rows, which already applied the ISO refusal to a new mapping only
    check_mapping(header, mapping, iso=parsed is None)
    from . import capacity as capacity_module
    from .rows import (
        AMBIGUOUS,
        CANCELLATION,
        DUPLICATE,
        ELIGIBLE,
        EXCLUDED,
        LATE,
        QUARANTINED,
        UNKNOWN,
        DISPOSITIONS,
        parse_rows,
        row_fact,
    )

    tracker = capacity or capacity_module.CapacityTracker(len(header), file_digest=file_digest)
    if parsed is None:
        parsed = parse_rows(
            header,
            rows,
            mapping,
            file_digest=file_digest,
            source_version=source_version,
            capacity=tracker,
        )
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
        "contradictory_amounts": (
            "the same item at the same recorded time carries different amounts; "
            "the pair is ambiguous"
        ),
        "grain_duplicate": (
            "this row repeats another row for the same grain and amounts; it is one event "
            "with several object links"
        ),
    }
    cases: dict[str, CaseRollup] = {}
    problems: list[Problem] = []
    by_disposition = {name: 0 for name in DISPOSITIONS}
    counts = {
        "records": len(parsed),
        "rows": len(rows),
        "imported": 0,
        "excluded": 0,
        "cancellations": 0,
        "quarantined": 0,
        "late": 0,
        "duplicate": 0,
        "ambiguous": 0,
        "unknown": 0,
        "reversals": 0,
        "unresolved_cancellations": 0,
        "second_sales": 0,
        "netted_units": 0,
        "netted_minor": 0,
    }
    currency = mapping.currency
    total_units = 0
    total_value = 0
    missing_timestamps = 0
    wall_clock = 0
    blank_actors = 0
    for item in parsed:
        by_disposition[item.disposition] = by_disposition.get(item.disposition, 0) + 1
        if "missing_timestamp" in item.reasons:
            missing_timestamps += 1
        if item.zone_basis == "wall_clock":
            wall_clock += 1
        if item.role_basis == "blank":
            blank_actors += 1
        if item.disposition == EXCLUDED:
            counts["excluded"] += 1
            if len(problems) < MAX_PROBLEMS:
                problems.append(
                    Problem(item.line, "missing case key", "missing_case_key",
                            ordinal=item.ordinal, end_line=item.end_line)
                )
            continue
        if item.disposition == QUARANTINED:
            counts["quarantined"] += 1
            # A ragged record's other reasons are consequences of the shifted or
            # missing cells (a missing price reads as a bad price), so the width
            # is the one explanation shown.
            ragged = [r for r in item.reasons if r in {"extra_columns", "missing_columns"}]
            for reason in ragged or item.reasons:
                if reason in messages and len(problems) < MAX_PROBLEMS:
                    problems.append(
                        Problem(item.line, messages[reason], reason,
                                ordinal=item.ordinal, end_line=item.end_line,
                                case_key=item.key)
                    )
            continue
        if item.disposition == AMBIGUOUS:
            counts["ambiguous"] += 1
            if len(problems) < MAX_PROBLEMS:
                problems.append(
                    Problem(item.line, messages["contradictory_amounts"], "contradictory_amounts",
                            ordinal=item.ordinal, end_line=item.end_line, case_key=item.key)
                )
        case = cases.get(item.key)
        if case is None:
            case = cases[item.key] = CaseRollup(key=item.key, first_row=item.line)
        # A duplicate repeats an observation: it is not a second line of work.
        if item.disposition != DUPLICATE:
            case.lines += 1
            case.last_row = item.line
        for kind, key in item.event_objects:
            label = f"{kind}:{key}"
            if label not in case.objects:
                case.objects.append(label)
        if item.disposition == CANCELLATION:
            # A cancellation is a distinct event, not a negative sale.
            case.has_cancellation = True
            case.cancellations += 1
            counts["cancellations"] += 1
            if item.cancellation_status == "reversal":
                counts["reversals"] += 1
                case.reversals += 1
                # The units THIS cancellation reverses (not the units another row
                # reversed against it); the original row is netted separately.
                counts["netted_units"] += item.cancellation_units
                counts["netted_minor"] += item.cancellation_units * (item.price_minor or 0)
            elif item.cancellation_status == "second_sale":
                counts["second_sales"] += 1
            else:
                counts["unresolved_cancellations"] += 1
            continue
        if item.disposition == DUPLICATE:
            counts["duplicate"] += 1
            case.duplicates += 1
            continue
        if item.disposition == LATE:
            counts["late"] += 1
            case.late += 1
        if item.disposition == UNKNOWN:
            # Nothing observable beside the key: no units, no value, no event.
            counts["unknown"] += 1
            continue
        if item.disposition == AMBIGUOUS:
            # Two contradictory amounts: neither may enter the economics.
            continue
        if item.finances and item.quantity is not None:
            net_units = item.quantity - item.reversal_units
            case.units += net_units
            total_units += net_units
            if item.price_minor is not None:
                case.value_minor += net_units * item.price_minor
                total_value += net_units * item.price_minor
            if item.activity and item.activity[:80] not in case.activities:
                case.activities.append(item.activity[:80])
        counts["imported"] += 1
    # One disposition per physical record: a total that does not add up is a
    # defect in this parser, never a rounding display.
    counted = sum(by_disposition.values())
    assert counted == counts["records"], (counted, counts)
    counted_legacy = (
        counts["imported"] + counts["excluded"] + counts["quarantined"] + counts["cancellations"]
        + counts["duplicate"] + counts["ambiguous"] + counts["unknown"]
    )
    # imported already includes late rows; the legacy sum must still balance.
    assert counted_legacy == counts["records"], (counted_legacy, counts)

    warnings: list[str] = []
    if counts["imported"] == 0:
        # R5-2: a file with no financially eligible row is still a preview, with
        # its counts and its explained problems; refusing it hid exactly the
        # reasons an operator needs. Accepting it is what is refused
        # (no_eligible_cases in commit_import).
        warnings.append(
            "No row is financially eligible, so nothing can be accepted from this file; "
            "the problems below say why."
        )
    if mapping.timestamp and not mapping.time_zone and wall_clock:
        warnings.append("Timestamps were parsed without a zone; event order is not asserted.")
    if currency not in SUPPORTED_CURRENCIES:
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
    if counts["duplicate"]:
        warnings.append(
            f"{counts['duplicate']} row(s) repeat an earlier record exactly or at the declared "
            "grain; they are one observation and are counted once."
        )
    if counts["ambiguous"]:
        warnings.append(
            f"{counts['ambiguous']} row(s) contradict another row for the same item at the same "
            "time; both are kept as trace-only observations and neither amount is summed."
        )
    if counts["late"]:
        warnings.append(
            f"{counts['late']} row(s) were recorded after their case's terminal event; they are "
            "counted and named as late rather than folded into the ordinary path."
        )
    if counts["unknown"]:
        warnings.append(
            f"{counts['unknown']} row(s) name a case but carry no observable value; they are kept "
            "as unknown rather than guessed."
        )
    if counts["reversals"]:
        warnings.append(
            f"{counts['reversals']} cancellation(s) link to an earlier item and are netted against "
            "it; unresolved cancellations are not netted."
        )

    questions = _questions(parsed, mapping)
    ordered = sorted(cases.values(), key=lambda case: case.key)
    eligible = [
        case
        for case in ordered
        if case.lines > 0 and not (case.units == 0 and case.has_cancellation)
    ]
    cancellation_only = [case for case in ordered if case not in eligible]
    monetary = monetary_policy(currency)
    source = {
        "version": source_version,
        "digest": file_digest,
        "mapping_version": mapping.version(),
        "currency": currency,
        "locale": mapping.locale,
        "delimiter": mapping.delimiter,
        "time_zone": mapping.time_zone,
        "time_format": mapping.time_format,
        "grain": {"column": mapping.effective_grain, "declared": bool(mapping.grain)},
        "item_key": mapping.item_key,
        "object_columns": mapping.object_map(),
    }
    cancellations = {
        "records": counts["cancellations"],
        "reversals": counts["reversals"],
        "second_sale": counts["second_sales"],
        "unresolved": counts["unresolved_cancellations"],
        "netted_units": counts["netted_units"],
        "netted_minor": counts["netted_minor"],
        "currency": currency,
        "items": [
            {
                "ordinal": item.ordinal,
                "line": item.line,
                "case_key": item.key,
                "status": item.cancellation_status,
                "of_ordinal": item.cancellation_of,
                "of_case": item.cancellation_of_case,
                "units": item.cancellation_units,
                "amount_minor": (item.cancellation_units * (item.price_minor or 0)),
            }
            for item in parsed
            if item.disposition == CANCELLATION
        ][:MAX_PREVIEW_ROWS],
    }
    object_counts: dict[str, dict[str, object]] = {}
    for item in parsed:
        for kind, key in item.event_objects:
            bucket = object_counts.setdefault(kind, {"links": 0, "_keys": set()})
            bucket["links"] = int(bucket["links"]) + 1
            bucket["_keys"].add(key)  # type: ignore[union-attr]
    public_objects: dict[str, object] = {
        kind: {
            "links": bucket["links"],
            "distinct": len(bucket["_keys"]),  # type: ignore[arg-type]
        }
        for kind, bucket in sorted(object_counts.items())
    }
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
            "price_exponent": _default_exponent(currency),
            "open_cases": sum(1 for case in ordered if case.units == 0),
            "exception_cases": sum(1 for case in ordered if case.has_cancellation),
            "case_keys": [case.key for case in ordered[:MAX_PREVIEW_CASES]],
            "reversals": counts["reversals"],
            "unresolved_cancellations": counts["unresolved_cancellations"],
            "second_sales": counts["second_sales"],
            "late": counts["late"],
            "duplicates": counts["duplicate"],
            "ambiguous": counts["ambiguous"],
            "unknown": counts["unknown"],
            "blank_actors": blank_actors,
        },
        cases=ordered[:MAX_PREVIEW_CASES],
        problems=problems,
        warnings=warnings,
        rows=[row_fact(item) for item in parsed[:MAX_PREVIEW_ROWS]],
        dispositions=by_disposition,
        source=source,
        monetary=monetary,
        capacity=tracker.report(),
        cancellations=cancellations,
        questions=questions,
        objects=public_objects,
    )


def _questions(parsed: list, mapping: Mapping) -> list[dict]:
    """Case-level questions the data raises (DATA-3: a question on the node).

    These are questions, not dispositions: nothing is changed or dropped. They
    name what a reviewer should ask before the file grounds a claim.
    """
    from .rows import AMBIGUOUS, CANCELLATION, ELIGIBLE, LATE, QUARANTINED

    out: list[dict] = []

    def add(code: str, message: str, case_key: str | None = None, line: int | None = None) -> None:
        if len(out) < MAX_QUESTIONS:
            out.append({"code": code, "message": message, "case_key": case_key, "line": line})

    if mapping.activity:
        approvals: dict[str, list] = {}
        terminal: dict[str, list] = {}
        releases: dict[str, list] = {}
        for item in parsed:
            if not item.key:
                continue
            if "approv" in (item.activity or "").lower():
                approvals.setdefault(item.key, []).append(item)
            if item.lifecycle == "complete":
                releases.setdefault(item.key, []).append(item)
            if item.lifecycle in {"complete", "cancel"}:
                terminal.setdefault(item.key, []).append(item)
        for case_key in sorted(terminal):
            if case_key not in approvals:
                first = terminal[case_key][0]
                add(
                    "missing_approval",
                    "The case records a terminal event with no approval row; ask who released it "
                    "and whether the approval is recorded elsewhere.",
                    case_key,
                    first.line,
                )
        for case_key, items in sorted(approvals.items()):
            if len(items) > 1:
                # The question names the whole approval record: the repeated
                # signatures and the release row that consumes one of them. It is
                # a question, never a disposition: nothing is dropped.
                released = len(releases.get(case_key, []))
                recorded = len(items) + released
                detail = (
                    f", including {released} release row(s)" if released else ""
                )
                add(
                    "repeated_approval",
                    f"{recorded} approval rows were recorded{detail}; confirm whether the repeat is "
                    "a legitimate second signature or a duplicated observation.",
                    case_key,
                    items[0].line,
                )
    for item in parsed:
        if item.disposition == CANCELLATION and item.cancellation_status == "unresolved":
            add(
                "unresolved_cancellation",
                "This cancellation names no earlier item in the file; it is not netted.",
                item.key,
                item.line,
            )
        elif item.disposition == QUARANTINED and item.key:
            add(
                "quarantined_row",
                "A row with a case key could not be normalized; confirm the source cell.",
                item.key,
                item.line,
            )
    # DATA-3: a contradiction is a question on the case, not a silent choice.
    # Two rows for one item at one instant with different amounts cannot both be
    # right, and neither amount may be summed; the reviewer is asked which is.
    ambiguous: dict[tuple, list] = {}
    for item in parsed:
        if item.disposition == AMBIGUOUS and item.key:
            ambiguous.setdefault(
                (item.key, item.item_key, item.activity, item.timestamp, item.role), []
            ).append(item)
    for (case_key, item_key, _activity, _stamp, _role), entries in ambiguous.items():
        amounts = sorted(
            {(entry.quantity, entry.price_minor) for entry in entries},
            key=lambda pair: (pair[0] is None, pair[0] or 0, pair[1] is None, pair[1] or 0),
        )
        rendered = ", ".join(
            f"{quantity if quantity is not None else 'no'} units at "
            f"{price if price is not None else 'no'} minor"
            for quantity, price in amounts
        )
        add(
            "contradictory_amounts",
            f"{len(entries)} rows for item “{item_key}” at the same recorded time report "
            f"different amounts ({rendered}); confirm which amount is right before the case grounds "
            "a claim.",
            case_key,
            entries[0].line,
        )
    if mapping.object_keys:
        for item in parsed:
            if item.disposition in {ELIGIBLE, LATE} and not item.objects:
                add(
                    "missing_object_id",
                    "The row carries no object identifier for its declared object columns; "
                    "ask which object it belongs to.",
                    item.key,
                    item.line,
                )
    if mapping.timestamp and not mapping.time_zone:
        wall = [item for item in parsed if item.zone_basis == "wall_clock"]
        if wall:
            add(
                "unknown_zone",
                "Timestamps carry no zone and the mapping declares none; intervals are "
                "wall-clock readings, not asserted instants.",
                None,
                wall[0].line,
            )
    return out


__all__ = [
    "CaseRollup",
    "MAX_PREVIEW_CASES",
    "MAX_PREVIEW_ROWS",
    "Mapping",
    "MappingProblem",
    "Preview",
    "Problem",
    "SUPPORTED_CURRENCIES",
    "check_mapping",
    "monetary_policy",
    "preview",
    "zone_policy",
]
