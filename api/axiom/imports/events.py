"""The observed trace: one event per imported row, ordered per case.

Handbook section 4 names the record: batch, case key, event identity, activity,
recorded timestamp, lifecycle, role, original row locator and ordering certainty.
The reader keeps the source line number, so a trace can always be reopened in the
file it came from. Ordering certainty is stated, never assumed: equal timestamps
are a tie and a missing timestamp is unknown.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

from .csv_reader import read_csv
from .mapping import Mapping, MappingProblem, _parse_time


@dataclass(frozen=True)
class CaseEvent:
    case_key: str
    activity: str
    recorded_at: str | None
    lifecycle: str
    role: str | None
    row_locator: str
    ordering: str
    # Handbook 4 line 191 / 5 line 266: two object types linked by parent id.
    # A purchase order with several items, or an application with several offers,
    # is a child event under one parent; the parent may arrive in another file,
    # so it is a key rather than a foreign reference.
    parent_key: str | None = None
    object_type: str = "case"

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


def events_for(text: str, mapping: Mapping) -> list[CaseEvent]:
    """Every importable row becomes one event, with its original line number."""
    header, rows = read_csv(text, mapping.delimiter)
    if mapping.case_key not in header:
        raise MappingProblem(f"The case key column “{mapping.case_key}” is not in the file.")
    index = {name: position for position, name in enumerate(header)}
    key_at = index[mapping.case_key]
    activity_at = index.get(mapping.activity or "", None)
    time_at = index.get(mapping.timestamp or "", None)
    # A second object type is optional: a file with an order column links each
    # item (the case) to its order (the parent).
    parent_at = index.get(mapping.parent_key or "", None)
    # Handbook 4 names "role" as part of the event record, and section 5's BPI
    # exercise is explicit: "never assigns a named human owner from an empty actor
    # field". The role is read from the mapped column and stays None when the cell
    # is empty rather than becoming a placeholder person.
    role_at = index.get(mapping.role or "", None)

    collected: list[tuple[CaseEvent, float | None]] = []
    for line, row in rows:
        values = [row.get(name, "") for name in header]
        case_key = values[key_at].strip() if key_at < len(values) else ""
        if not case_key:
            continue
        activity = values[activity_at].strip() if activity_at is not None and activity_at < len(values) else ""
        raw_time = values[time_at].strip() if time_at is not None and time_at < len(values) else ""
        parsed = None
        if raw_time:
            try:
                parsed = _parse_time(raw_time, mapping).timestamp()
            except (ValueError, KeyError):
                parsed = None
        collected.append(
            (
                CaseEvent(
                    case_key=case_key,
                    activity=activity or "row",
                    recorded_at=raw_time or None,
                    lifecycle=_lifecycle(activity),
                    role=(values[role_at].strip() or None) if role_at is not None and role_at < len(values) else None,
                    row_locator=f"line {line}",
                    ordering="unknown",
                    parent_key=(values[parent_at].strip() or None) if parent_at is not None and parent_at < len(values) else None,
                ),
                parsed,
            )
        )

    # Ordering certainty is decided per case: a tie is a tie, and a missing
    # timestamp is unknown for the whole case rather than silently "first".
    by_case: dict[str, list[tuple[CaseEvent, float | None]]] = {}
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
        for event, _ in sorted(entries, key=lambda pair: (pair[1] is None, pair[1] or 0.0)):
            resolved.append(
                CaseEvent(
                    case_key=event.case_key,
                    activity=("rework: " + event.activity) if event.activity in seen_activities else event.activity,
                    recorded_at=event.recorded_at,
                    lifecycle=event.lifecycle,
                    role=event.role,
                    row_locator=event.row_locator,
                    ordering=ordering,
                    parent_key=event.parent_key,
                    object_type=event.object_type,
                )
            )
            seen_activities.add(event.activity)
    return resolved