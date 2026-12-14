"""Server-only binding for the synthetic AP exercise; never a generic board verifier.

The caller owns the transaction and must compare the complete scope it stored on
first prediction before revealing a later stage. A UI key, title or client-supplied
ledger cannot attest to an exercise. No excerpts or answers travel in this receipt.
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3

from . import envelope, replay
from .errors import ApiProblem
from .studio import MAX_BYTES, parse_packet
from .studio_api import _AtomicStore, import_packet
from .studio_state import PRACTICE_VERSION

_AP = replay.ROOT / "fixtures" / "studio" / "ap.axiom.json"
# Versioned pins, not a moving "whatever file exists" authority. replay.digest
# uses sorted JSON object keys and UTF-8 without reordering arrays. The graph
# pin is after Studio adds the explicit assumed/unknown provenance on import.
_PACKET = "27c56f3a44344b6e6e31a06149e8f247fc6c9ecdbdfcb7d64bf55055568795c7"
_GRAPH = "5ac18f598a0c6f93e28f0f93761fce56c2e28d33b9e888db4954ae56af3d30ef"


def _unavailable():
    return ApiProblem(503, "practice_unavailable", "The local practice fixture or replay could not be verified.")


def _stale():
    return ApiProblem(409, "practice_stale", "The original exercise or its permissions changed. Start a fresh practice.")


def create_ap_practice(tx: sqlite3.Connection) -> dict:
    """Create the fixed exercise inside the first prediction's write transaction."""
    if not tx.in_transaction:
        raise _unavailable()
    try:
        with _AP.open("rb") as stream:
            payload = stream.read(MAX_BYTES + 1)
        packet = parse_packet(payload)
    except (OSError, ApiProblem):
        raise _unavailable() from None
    if replay.digest(json.loads(payload)) != _PACKET:
        raise _unavailable()
    packet.title = "Synthetic practice · Missed invoice"
    created = import_packet(_AtomicStore(tx), packet)
    tx.execute(
        "UPDATE studio_imports SET metadata_json=json_set(metadata_json,'$.practice',?) WHERE blueprint_id=?",
        (PRACTICE_VERSION, created["blueprint"]["id"]),
    )
    return created


def _solver_identity():
    # The CLI wrapper and the compiled implementation are separate inputs.
    return [hashlib.sha256(path.read_bytes()).hexdigest() for path in (replay.RUNNER, replay.ARTIFACT)]


def _solve(graph_json: str) -> dict:
    """Replay the pinned case locally, never a user graph. Bind all semantic output."""
    try:
        if not replay.available():
            raise _unavailable()
        identity = _solver_identity()
        result = replay.evaluate(
            baseline_graph=graph_json, candidate_graph=graph_json, engine_version=replay.ROUTED_ENGINE,
        )
        ledger = result["ledgers"]["candidate"]["ledger"]
        reviewer = next(pool for pool in ledger["pools"] if pool["id"] == "reviewer")
        if (identity != _solver_identity() or result["engine_version"] != replay.ROUTED_ENGINE
                or ledger["arrived"] != 10 or ledger["completed"] != 9 or not ledger["completedKnown"]
                or ledger["deferred"] != 1 or ledger["deferredByStep"] != {"ap-exception": 1}
                or ledger["held"] != 0 or ledger["rejected"] != 0 or ledger["revenueCents"] is not None
                or reviewer["usedSeconds"] != 840 or reviewer["availableSeconds"] != 1140):
            raise _unavailable()
        return {"solver": identity, "semantic_output": replay.digest(replay.semantic_output(result, replay.ROUTED_ENGINE))}
    except (replay.ReplayProblem, OSError, KeyError, StopIteration, TypeError, ValueError):
        raise _unavailable() from None


def read_ap_scope(
    tx: sqlite3.Connection, *, blueprint_id: str, branch_id: str, base_rev: int,
) -> dict:
    """Only the original untouched synthetic branch may release a practice stage."""
    if not tx.in_transaction:
        raise _unavailable()
    row = tx.execute(
        """SELECT b.graph_json,b.rev FROM branches b JOIN studio_imports s ON s.blueprint_id=b.blueprint_id
           WHERE b.id=? AND b.blueprint_id=? AND b.parent_id IS NULL AND s.has_observations=0
             AND json_extract(s.metadata_json,'$.practice')=?""",
        (branch_id, blueprint_id, PRACTICE_VERSION),
    ).fetchone()
    if row is None:
        raise ApiProblem(404, "practice_not_found", "There is no rehearsal on this branch.")
    if type(base_rev) is not int or base_rev != 0 or row["rev"] != base_rev:
        raise _stale()
    if replay.digest(json.loads(row["graph_json"])) != _GRAPH:
        raise _stale()

    # Never read customer evidence into a rehearsal, even if it is shareable.
    for table in ("sources", "field_logs", "imports", "claim_dependencies", "withdrawals"):
        if tx.execute(f"SELECT 1 FROM {table} WHERE blueprint_id=? LIMIT 1", (blueprint_id,)).fetchone():
            raise _stale()
    try:
        policy = envelope.read_envelope(envelope._Pinned(tx), blueprint_id, "print", branch_id)
        if (policy["blueprint_id"] != blueprint_id or policy["branch_id"] != branch_id
                or policy["branch_revision"] != base_rev or policy["destination"] != "print"
                or policy["synthetic"] is not True or policy["restricted"] is not False
                or policy["sources"] or policy["logs"] or policy["blocked"] or policy["withdrawn"]
                or policy["withheld_fact_ids"] or set(policy["permitted_fact_ids"]) != set(envelope.FACT_IDS)
                or not re.fullmatch("[0-9a-f]{64}", policy["policy_revision"])):
            raise _stale()
    except (KeyError, TypeError, ValueError, sqlite3.Error):
        raise _unavailable() from None

    from .inspection import AP_EVIDENCE_REVISION

    if not re.fullmatch("[0-9a-f]{64}", AP_EVIDENCE_REVISION):
        raise _unavailable()
    scope = {
        "branch_id": branch_id, "base_rev": base_rev, "ordinal": 10,
        "engine_version": replay.ROUTED_ENGINE, "runner_version": replay.RUNNER_VERSION,
        "evidence_revision": AP_EVIDENCE_REVISION, "policy_revision": policy["policy_revision"],
        "graph_fingerprint": _GRAPH,
    }
    decision = replay.digest([PRACTICE_VERSION, blueprint_id, scope, _solve(row["graph_json"])])
    return {**scope, "decision_id": decision}
