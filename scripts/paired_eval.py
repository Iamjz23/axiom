"""Generate the paired evaluation table before a prompt or provider change.

Runs the five actions through the fixture adapter and through an offline
(raising) provider on the same graph, compares the results action by action and
writes the table. The offline run is the manual/template path: it must still
answer every action when the provider is down.

Usage: python scripts/paired_eval.py --out docs/v4/paired-evaluation.json
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))

from fastapi.testclient import TestClient  # noqa: E402

from axiom.config import Settings  # noqa: E402
from axiom.main import create_app  # noqa: E402
from axiom import prompts  # noqa: E402
from axiom.paired import ACTIONS, compare, require_complete  # noqa: E402

GRAPH = {
    "schema_version": 1,
    "nodes": [
        {"id": "demand", "type": "card", "position": {"x": 0, "y": 0},
         "data": {"family": "demand", "title": "Bookkeeping packets", "requestedUnits": 4,
                  "unitPriceCents": None, "actor": "Client"}},
        {"id": "review", "type": "card", "position": {"x": 0, "y": 0},
         "data": {"family": "process", "title": "Reviewer sign-off", "resourceId": "reviewer",
                  "batchSize": 1, "activeSeconds": 1080, "setupSeconds": 0,
                  "rateCentsPerHour": 4500, "unitCents": 0,
                  "gates": [{"id": "authorized_reviewer", "state": "pass"}]}},
        {"id": "pool", "type": "card", "position": {"x": 0, "y": 0},
         "data": {"family": "constraint", "title": "Reviewer minutes", "resourceId": "reviewer",
                  "availableSeconds": 7200}},
        {"id": "score", "type": "card", "position": {"x": 0, "y": 0},
         "data": {"family": "economics", "title": "Cases released", "currency": "CAD"}},
        {"id": "evidence", "type": "card", "position": {"x": 0, "y": 0},
         "data": {"family": "evidence", "title": "First-pass completeness",
                  "quote": "Two of four packets were complete.", "sourceTitle": "Synthetic review",
                  "review": "assumed"}},
        {"id": "challenge", "type": "card", "position": {"x": 0, "y": 0},
         "data": {"family": "action", "title": "Challenge", "detail": "Which step blocks?"}},
    ],
    "edges": [
        {"id": "f1", "source": "demand", "target": "review", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"},
        {"id": "f2", "source": "review", "target": "score", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"},
        {"id": "p1", "source": "pool", "target": "review", "sourceHandle": "resource_out", "targetHandle": "resource_in", "relation": "uses_resource"},
        {"id": "e1", "source": "evidence", "target": "review", "sourceHandle": "evidence_out", "targetHandle": "evidence_in", "relation": "attaches_evidence"},
        {"id": "a1", "source": "challenge", "target": "review", "sourceHandle": "action_out", "targetHandle": "action_in", "relation": "targets"},
    ],
}


class OfflineProvider:
    name = "offline"

    def generate(self, action, packet, response_schema=None, settings=None):
        raise TimeoutError("provider deadline exceeded")


def make_client(root: Path, provider=None):
    settings = replace(
        Settings.for_test(root),
        request_budget_microusd=1_000,
        daily_budget_microusd=10_000_000,
    )
    client = TestClient(create_app(settings, provider=provider))
    created = client.post(
        "/api/blueprints", json={"title": "Paired", "mode": "business", "graph": GRAPH}
    ).json()
    return client, created


def run_actions(client, created, run: str) -> list[dict]:
    rows = []
    for action in ACTIONS:
        args = {"topic": "bookkeeping packets", "mode": "business"} if action == "deconstruct" else {}
        body = {
            "request_id": f"paired-{run}-{action}",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "target_id": "review" if action == "challenge" else None,
            "source_spans": [],
            "args": args,
        }
        response = client.post(f"/api/{action}", json=body)
        if response.status_code != 200:
            raise SystemExit(f"{action} failed: {response.status_code} {response.text}")
        rows.append(response.json()["measures"])
    return rows


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(ROOT / "docs/v4/paired-evaluation.json"))
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        fixture_client, created = make_client(Path(tmp) / "fixture")
        fixture_rows = run_actions(fixture_client, created, "fixture")
        offline_client, offline_created = make_client(Path(tmp) / "offline", provider=OfflineProvider())
        offline_rows = run_actions(offline_client, offline_created, "offline")
    prompts_hash = hashlib.sha256(Path(prompts.__file__).read_bytes()).hexdigest()
    table = compare(
        fixture_rows,
        offline_rows,
        primary_name="fixture",
        secondary_name="offline",
        primary_config={"provider": "fixture", "prompts_sha256": prompts_hash},
        secondary_config={"provider": "offline", "prompts_sha256": prompts_hash},
    )
    require_complete(table)
    Path(args.out).write_text(json.dumps(table, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(table["guard"]))


if __name__ == "__main__":
    main()
