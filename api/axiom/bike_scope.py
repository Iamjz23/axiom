"""Authorize only the fixed synthetic service-order exercise after AP review.

No board or human outcome is created. The same read/write transaction contains
the AP prerequisite, permission checks and rehearsal assessment. Only hashes,
the AP branch reference and versions belong in its binding, never the answer.
"""

from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime

from . import ap_practice, assessments, bike_inspection, envelope, replay, studio_export
from .errors import ApiProblem

_BIKE = replay.ROOT / "fixtures" / "studio" / "bike-joint.graph.json"
_GRAPH = "36303ed13302d9987b2b72f7d48a75d85067aef72f91778cccf7024f2619e301"

# Independent fixture oracles include EVERY ordered trace and atomic debit,
# not just completed counts. The repeat claims 30s twice on #1; #4 keeps
# 330s earlier work, then neither extra claim charges with zero inspector
# time left. Hypothetical +30s recovers #4 only with known authority.
_WITNESSES = (
    (60, "pass", "125a29818df1fdab49fbe7a8c3c63ba82bdc768c6470eff2a6036d7e8f7c310d"),
    (90, "pass", "c3fe6b8a9e5185398573f738660ba450f25c9377df8fc89c6337b7093abbc96f"),
    (90, "unknown", "f8d480d608900c75f240e65e6eeafa151a89f2779220151b19b42bff883d8884"),
)


def _unavailable():
    return ApiProblem(503, "bike_practice_unavailable", "The local practice case could not be verified.")


def _stale():
    return ApiProblem(409, "bike_practice_stale", "This practice project or its permissions changed.")


def _witnesses(build):
    with _BIKE.open("rb") as stream:
        graph = json.loads(stream.read(1_000_001))
    if replay.digest(graph) != _GRAPH:
        raise _unavailable()
    cards = {node["id"]: node["data"] for node in graph["nodes"]}
    hashes = []
    for capacity, state, expected in _WITNESSES:
        cards["bike-inspector"]["availableSeconds"] = capacity
        cards["bike-inspection"]["gates"][0]["state"] = state
        outcome = studio_export.replay_plan(graph, build)
        if replay.digest(outcome) != expected or replay.build_identity() != build:
            raise _unavailable()
        hashes.append(expected)
    return hashes


def read_bike_scope(tx: sqlite3.Connection, *, blueprint_id: str) -> dict:
    if not tx.in_transaction:
        raise _unavailable()
    try:
        item = ap_practice._assessment(tx, blueprint_id=blueprint_id)
        if item["version"] != 2:
            raise ApiProblem(409, "bike_practice_locked", "Finish the invoice practice first.")
        build = replay.build_identity()
        # Includes the exact AP graph, sealed root, no real data, current
        # policy, the immutable label and a valid committed second answer.
        ap = ap_practice._scope(tx, item)
        approved = ap_practice._present(item, ap)
        if approved["stage"] != "review" or not approved["revision"]:
            raise _stale()
        policy = envelope.read_envelope(envelope._Pinned(tx), blueprint_id, "print", ap["branch_id"])
        expires = datetime.fromisoformat(policy["expires_at"])
        if (expires.tzinfo is None or expires <= envelope._now()
                or policy["blueprint_id"] != blueprint_id or policy["branch_id"] != ap["branch_id"]
                or policy["branch_revision"] != 0 or policy["destination"] != "print"
                or policy["synthetic"] is not True or policy["restricted"] is not False
                or policy["policy_revision"] != ap["policy_revision"]
                or not re.fullmatch("[a-f0-9]{64}", policy["permitted_fingerprint"])
                or policy["sources"] or policy["logs"] or policy["blocked"] or policy["withdrawn"]
                or policy["withheld_fact_ids"] or set(policy["permitted_fact_ids"]) != set(envelope.FACT_IDS)):
            raise _stale()
        evidence = bike_inspection.BIKE_EVIDENCE_REVISION
        if (not re.fullmatch("[a-f0-9]{64}", evidence) or replay.RUNNER_VERSION != "axiom-replay/8"
                or replay.VECTOR_ENGINE != "routed-week/3" or replay.build_identity() != build):
            raise _unavailable()
        hashes = _witnesses(build)
        if expires <= envelope._now():
            raise _stale()
        scope = {
            "branch_id": ap["branch_id"], "base_rev": 0, "ap_decision_id": ap["decision_id"],
            "ordinal": 4, "engine_version": replay.VECTOR_ENGINE, "runner_version": replay.RUNNER_VERSION,
            "graph_fingerprint": _GRAPH, "evidence_revision": evidence, "policy_revision": ap["policy_revision"],
        }
        decision = replay.digest([
            assessments.BIKE_RUBRIC, blueprint_id, scope, policy["permitted_fingerprint"], build, hashes,
            replay.digest([item["id"], item["first_answer"], approved["revision"]]),
        ])
        return {**scope, "decision_id": decision}
    except ApiProblem as error:
        if error.code.startswith("bike_practice_") or error.status == 404:
            raise
        raise (_stale() if error.status == 409 else _unavailable()) from None
    except (OSError, KeyError, TypeError, ValueError, IndexError, RecursionError, sqlite3.Error, replay.ReplayProblem):
        raise _unavailable() from None
