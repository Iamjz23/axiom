"""Observed sequence evidence (handbook DATA-3).

Edges are derived only from in-scope case sequences whose ordering is known.
The output says "preceded in this sample": it is a relationship in the data, not
a causal claim. Cases whose order is unknown are counted and named rather than
silently dropped, so a reader can see how much of the sample could carry an edge.
"""

from __future__ import annotations

from collections import Counter


def observed_sequences(rows) -> dict:
    by_case: dict[str, list] = {}
    for row in rows:
        by_case.setdefault(row["case_key"], []).append(row)

    known_cases: list[str] = []
    missing_cases: list[str] = []
    for case_key, events in by_case.items():
        if all(event["ordering"] == "known" for event in events):
            known_cases.append(case_key)
        else:
            missing_cases.append(case_key)

    edges: Counter = Counter()
    edge_cases: dict[tuple[str, str], set[str]] = {}
    for case_key in known_cases:
        events = sorted(
            by_case[case_key], key=lambda row: (row["recorded_at"] or "", row["row_locator"])
        )
        for first, second in zip(events, events[1:]):
            key = (first["activity"], second["activity"])
            edges[key] += 1
            edge_cases.setdefault(key, set()).add(case_key)

    return {
        "cases": len(by_case),
        "known_order_cases": len(known_cases),
        "missing_order_cases": len(missing_cases),
        "missing_order_case_keys": sorted(missing_cases),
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
            "Preceded in this sample. Counts describe observed order only; "
            "they are not a causal claim and do not include cases whose order is unknown."
        ),
        "basis": "Case events with known ordering, from the same stored trace the case panel reads.",
    }
