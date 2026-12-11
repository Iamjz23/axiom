"""Observed sequence evidence (handbook DATA-3).

Edges are derived only from in-scope case sequences whose ordering is known.
The output says "preceded in this sample": it is a relationship in the data, not
a causal claim. Cases whose order is unknown are counted and named rather than
silently dropped, so a reader can see how much of the sample could carry an edge.
"""

from __future__ import annotations

from collections import Counter


def observed_sequences(rows, import_id: str | None = None) -> dict:
    """Order evidence from ONE import's trace.

    Merging every import would let a weekly re-export of the same cases sort one
    snapshot's completion before the older snapshot's start, manufacturing an edge
    no case observed. The caller scopes the rows to one import; the response names
    it so the panel can say which sample it describes.
    """
    by_case: dict[str, list] = {}
    for row in rows:
        by_case.setdefault(row["case_key"], []).append(row)

    known_cases: list[str] = []
    missing_cases: list[str] = []
    single_event_cases: list[str] = []
    for case_key, events in by_case.items():
        if len(events) < 2:
            # One event can never carry an edge; it is not a known-order case.
            single_event_cases.append(case_key)
        elif all(event["ordering"] == "known" for event in events):
            known_cases.append(case_key)
        else:
            missing_cases.append(case_key)

    edges: Counter = Counter()
    edge_cases: dict[tuple[str, str], set[str]] = {}
    for case_key in known_cases:
        # R6-2: the normalized instant, never the raw cell or the locator text
        # ("line 10" sorts before "line 2" as a string, "10/02/2026" before "9/03/2026").
        events = sorted(
            by_case[case_key],
            key=lambda row: (
                row["instant"] is None,
                row["instant"] or 0,
                row["record_ordinal"] or 0,
                row["seq"],
            ),
        )
        for first, second in zip(events, events[1:]):
            key = (first["activity"], second["activity"])
            edges[key] += 1
            edge_cases.setdefault(key, set()).add(case_key)

    return {
        "import_id": import_id,
        "cases": len(by_case),
        "known_order_cases": len(known_cases),
        "missing_order_cases": len(missing_cases),
        "missing_order_case_keys": sorted(missing_cases),
        "single_event_cases": len(single_event_cases),
        "single_event_case_keys": sorted(single_event_cases),
        "edges": [
            {
                "from": first,
                "to": second,
                "count": count,
                "cases": sorted(edge_cases[(first, second)]),
            }
            for (first, second), count in sorted(edges.items())
        ],
        "statement": (
            "Preceded in this sample (one import). Counts describe observed order only; "
            "they are not a causal claim and do not include cases whose order is unknown "
            "or cases with a single event."
        ),
        "basis": "Case events with known ordering, from the same stored trace the case panel reads.",
    }
