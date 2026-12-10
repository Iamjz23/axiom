"""The observed trace: one event per keyed row, ordered per case.

Handbook DATA-1: the trace consumes the SAME parsed rows as the preview. A row
that was quarantined for its amount can still be an admissible observation; its
event says `trace_only` and `amounts_usable=False`, so the economics exclude it
while the chronology keeps it. An excluded row (no case key) and a ragged record (cells that may be shifted) produce no event.

Ordering certainty is stated, never assumed: equal timestamps are a tie and a
missing timestamp is unknown for the whole case.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from .csv_reader import read_csv
from .mapping import Mapping, MappingProblem, _parse_time
from .rows import EXCLUDED, ParsedRow, parse_rows

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_MICROSECOND = timedelta(microseconds=1)


@dataclass(frozen=True)
class CaseEvent:
    case_key: str
    activity: str
    recorded_at: str | None
    lifecycle: str
    role: str | None
    row_locator: str
    ordering: str
    #: R6-2: the normalized UTC instant of `recorded_at`, in whole microseconds since
    #: the epoch (a naive value is placed on the UTC axis, see `instant`). `recorded_at`
    #: is the raw cell, so `10/02/2026` and `9/03/2026` sort wrongly as text; every
    #: ordering reads this integer instead. None when the row has no usable timestamp.
    recorded_instant: int | None = None
    #: R5-1: the physical line range of the record and its ordinal among the data
    #: records, kept apart from the human-readable locator.
    line_start: int | None = None
    line_end: int | None = None
    record_ordinal: int | None = None
    # Handbook 4 line 191 / 5 line 266: two object types linked by parent id.
    parent_key: str | None = None
    object_type: str = "case"
    # DATA-1: where the row came from and what its amounts may be used for.
    disposition: str = "eligible"
    purpose: str = "trace"
    amounts_usable: bool = True

    @property
    def event_identity(self) -> str:
        return hashlib.sha256(
            f"{self.case_key}|{self.row_locator}|{self.activity}".encode("utf-8")
        ).hexdigest()[:32]


def _lifecycle(activity: str) -> str:
    lowered = activity.strip().lower()
    if lowered in {"start", "started", "open", "opened", "created"}:
        return "start"
    if lowered in {"complete", "completed", "close", "closed", "done", "delivered"}:
        return "complete"
    if lowered in {"cancel", "cancelled", "canceled", "return", "returned"}:
        return "cancel"
    return "observed"


def row_locator(line: int, end_line: int) -> str:
    """`line 12` for a one-line record, `lines 12-14` for one that spans lines."""
    return f"line {line}" if end_line <= line else f"lines {line}-{end_line}"


def instant(value: datetime) -> float:
    """A sortable instant. A timestamp with no zone is ordered AS IF it were UTC.

    R5-7: `datetime.timestamp()` reads a naive value in the machine's local zone,
    which raises OSError for early dates on Windows and orders the same file
    differently on two machines. Only the ORDER within one file matters here (the
    preview states that event order is not asserted when no zone was declared),
    so every naive value is placed on the same fixed axis.
    """
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return (value - _EPOCH).total_seconds()


def instant_us(value: datetime) -> int:
    """`instant` as exact integer microseconds (no float rounding, sortable in SQL)."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return (value - _EPOCH) // _MICROSECOND


def instant_of_cell(raw: str | None, time_format: str | None, time_zone: str | None) -> int | None:
    """The instant of a stored raw timestamp cell, re-read with the mapping's own format.

    Used for events written before `recorded_instant` existed: the mapping that
    parsed them is stored on the import, so the instant is recomputed rather than
    guessed from the text. None for an empty, unparseable or format-less cell.
    """
    if not raw or not time_format:
        return None
    try:
        return instant_us(
            _parse_time(raw, SimpleNamespace(time_format=time_format, time_zone=time_zone))
        )
    except (MappingProblem, ValueError, OverflowError):
        return None


def events_from(parsed: list[ParsedRow], mapping: Mapping) -> list[CaseEvent]:
    """One event per keyed row, carrying the disposition the preview assigned."""
    collected: list[tuple[CaseEvent, int | None]] = []
    for item in parsed:
        if item.disposition == EXCLUDED or not item.key:
            continue
        # A ragged record (more or fewer cells than the header) has its cells under
        # the wrong names when an unquoted delimiter shifted them, so its "case key"
        # and "activity" may be fragments of another value. It stays quarantined with
        # its line in the preview, and it makes no observation under a case it may
        # not belong to.
        if "extra_columns" in item.reasons or "missing_columns" in item.reasons:
            continue
        raw_time = (
            (item.raw.get(mapping.timestamp) or "").strip() if mapping.timestamp else ""
        )
        collected.append(
            (
                CaseEvent(
                    case_key=item.key,
                    activity=item.activity or "row",
                    recorded_at=raw_time or None,
                    lifecycle=_lifecycle(item.activity or ""),
                    role=item.role,
                    row_locator=row_locator(item.line, item.end_line or item.line),
                    ordering="unknown",
                    recorded_instant=instant_us(item.timestamp) if item.timestamp else None,
                    line_start=item.line,
                    line_end=item.end_line or item.line,
                    record_ordinal=item.ordinal,
                    parent_key=item.parent_key,
                    disposition=item.disposition,
                    purpose=item.purpose,
                    amounts_usable=item.amounts_usable,
                ),
                instant_us(item.timestamp) if item.timestamp else None,
            )
        )

    # Ordering certainty is decided per case: a tie is a tie, and a missing
    # timestamp is unknown for the whole case rather than silently "first".
    by_case: dict[str, list[tuple[CaseEvent, int | None]]] = {}
    for item in collected:
        by_case.setdefault(item[0].case_key, []).append(item)
    resolved: list[CaseEvent] = []
    for entries in by_case.values():
        stamps = [stamp for _, stamp in entries]
        if any(stamp is None for stamp in stamps):
            ordering = "unknown"
        elif len(set(stamps)) != len(stamps):
            ordering = "tie"
        else:
            ordering = "known"
        seen_activities: set[str] = set()
        # Handbook 5 step 6: "Annotate rework rather than deduplicating it away."
        for event, _ in sorted(entries, key=lambda pair: (pair[1] is None, pair[1] or 0)):
            resolved.append(
                CaseEvent(
                    case_key=event.case_key,
                    activity=("rework: " + event.activity)
                    if event.activity in seen_activities
                    else event.activity,
                    recorded_at=event.recorded_at,
                    lifecycle=event.lifecycle,
                    role=event.role,
                    row_locator=event.row_locator,
                    ordering=ordering,
                    recorded_instant=event.recorded_instant,
                    line_start=event.line_start,
                    line_end=event.line_end,
                    record_ordinal=event.record_ordinal,
                    parent_key=event.parent_key,
                    object_type=event.object_type,
                    disposition=event.disposition,
                    purpose=event.purpose,
                    amounts_usable=event.amounts_usable,
                )
            )
            seen_activities.add(event.activity)
    return resolved


def events_for(
    text: str, mapping: Mapping, parsed: list[ParsedRow] | None = None
) -> list[CaseEvent]:
    """Parse once when no parsed list is supplied; otherwise reuse the caller's."""
    if parsed is None:
        header, rows = read_csv(text, mapping.delimiter)
        if mapping.case_key not in header:
            raise MappingProblem(f"The case key column “{mapping.case_key}” is not in the file.")
        parsed = parse_rows(header, rows, mapping)
    return events_from(parsed, mapping)
