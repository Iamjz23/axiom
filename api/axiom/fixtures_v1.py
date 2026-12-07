"""Versioned fixture data. A fixture change gets a new version, never an edit.

The builders in `fixtures.py` read these constants; tests and the preview point
at `VERSION` so a changed fixture is visible as a deliberate release step.
"""

from __future__ import annotations

VERSION = "v1-2026-12-07"

ACCOUNTING_STEPS = [
    {"key": "intake", "title": "Capture packet", "actor": "Client", "tag": "Unstructured Intake"},
    {"key": "identify", "title": "Identify case", "actor": "Desk clerk", "tag": "Rule Check"},
    {"key": "signoff", "title": "Reviewer sign-off", "actor": "Reviewer", "tag": "Human Liability"},
]
DISPATCH_STEPS = [
    {"key": "call", "title": "Take the call", "actor": "Dispatcher", "tag": "Unstructured Intake"},
    {"key": "window", "title": "Check the access window", "actor": "Dispatcher", "tag": "Rule Check"},
    {"key": "crew", "title": "Dispatch crew", "actor": "Crew lead", "tag": "Physical Cap"},
]

TOPICS = {
    "accounting": {
        "steps": ACCOUNTING_STEPS,
        "payer": "Client",
        "trigger": "Client packet",
        "outcome": "Accepted packet",
        "unit_label": "packet",
        "decision_owner": "Firm owner",
        "question": "Which packet misses the first check because the file is under another key?",
    },
    "dispatch": {
        "steps": DISPATCH_STEPS,
        "payer": "Homeowner",
        "trigger": "Service request",
        "outcome": "Completed visit",
        "unit_label": "call",
        "decision_owner": "Dispatch manager",
        "question": "Which access window fails first when the crew is already booked?",
    },
}

LEAD_INS = {
    "capacity_and_bottleneck": "A buyer asks for one more order before the weekly cutoff.",
    "accountable_handoff": "The named approver is away; the work is waiting on a release.",
    "missing_input": "The packet is complete except for one field the route depends on.",
    # Far transfer: the same mechanism, another sector's vocabulary.
    "cross_sector": "Another sector has the same shape: one shared release pool, different numbers.",
}
