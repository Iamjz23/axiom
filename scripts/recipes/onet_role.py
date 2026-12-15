#!/usr/bin/env python3
"""O*NET recipe: a public role hypothesis, never an employer's measured cycle.

Reads an O*NET occupation record (code, release, geography, tasks) and writes a
hypothesis card. The card keeps the tasks and detailed work activities, and names
what public occupational data cannot supply: this employer's hiring rubric,
authority, cycle time and compensation.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from _common import Source, provenance, write_json

TRANSFORM_VERSION = "onet-role/1"
UNKNOWN_LOCALLY = [
    "this employer's hiring rubric",
    "this worker's actual authority",
    "this employer's cycle time",
    "this employer's compensation and offer",
]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--retrieval-date", default="fixture")
    parser.add_argument("--fixture", action="store_true")
    parser.add_argument("--sha256", help="Pinned SHA-256 of the input bytes; required for public extracts")
    args = parser.parse_args()

    path = Path(args.json)
    record = Source(path, args)
    source = record.profile()
    for key in ("code", "title", "release", "geography", "tasks"):
        if key not in source:
            raise SystemExit("the O*NET record is missing " + key)
    if not isinstance(source["tasks"], list) or len(source["tasks"]) > 2_000:
        raise SystemExit("O*NET tasks must be a list of at most 2,000 entries")

    payload = {
        "provenance": provenance(
            dataset="O*NET database",
            publisher="U.S. Department of Labor / O*NET Center",
            licence="O*NET data is publicly available; see the O*NET terms of use",
            retrieval_date=args.retrieval_date,
            source_sha256=record.checksum(),
            transform_version=TRANSFORM_VERSION,
            synthetic_fixture=bool(args.fixture),
        ),
        "occupation": {
            "code": source["code"],
            "title": source["title"],
            "release": source["release"],
            "geography": source["geography"],
        },
        "tasks": [
            {
                "task": task["task"],
                "detailed_work_activity": task.get("detailed_work_activity"),
                "importance": task.get("importance"),
            }
            for task in source["tasks"]
        ],
        "hypothesis": (
            "The occupation's tasks are a starting list of candidate steps; they do not "
            "describe this employer's case flow, handoffs or timing."
        ),
        "local_unknowns": UNKNOWN_LOCALLY,
        "statement": (
            "A public role profile alone never fills an employer-specific cycle time; add a "
            "dated posting and a permissioned worker account or artifact before claiming the workflow."
        ),
    }
    write_json(Path(args.out), payload)
    print("onet:", payload["occupation"], len(payload["tasks"]), "task(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
