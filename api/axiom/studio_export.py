"""One synchronized, permission-checked snapshot for both walk-in artifacts.

The browser builds the bytes locally from the minimized board. It must redeem
the single-use ticket immediately before handing either file to the browser.
No graph, free text, source, proposed verdict or generated file is posted back.
"""

from __future__ import annotations

import json
import re
import secrets
import threading
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Request, Response
from pydantic import Field

from . import envelope, plan_boundary, replay
from .comparison_boundary import classify_scopes
from .errors import ApiProblem
from .graph import load_graph
from .schemas import StrictModel
from .walk_snapshot import Aliases, blocked, contract, plan_contract

router = APIRouter(prefix="/api/branches/{branch_id}/studio-export")


class Prepare(StrictModel):
    base_rev: int = Field(ge=0, le=2**63-1)
    format: Literal["bundle", "simulator", "battle_card"]
    snapshot_version: int = Field(default=1, ge=1, le=2)


class Release(Prepare):
    token: str = Field(min_length=1, max_length=128)
    generation_id: str = Field(min_length=1, max_length=128)


def _stale():
    return ApiProblem(409, "export_stale", "Prepare a fresh export for this revision.")


def _live(expiry: datetime):
    if envelope._now() >= expiry:
        raise ApiProblem(409, "export_expired", "This export expired. Prepare it again.")


class WalkTickets:
    """Per app, bounded, no private content. A restart safely invalidates all tickets."""

    def __init__(self):
        self._lock = threading.Lock()
        self._entries = {}

    def issue(self, branch: str, request: Prepare, generation: str, expiry: datetime) -> str:
        token = secrets.token_urlsafe(32)
        with self._lock:
            _live(expiry)
            now = envelope._now()
            self._entries = {k: v for k, v in self._entries.items() if v[0] > now}
            while len(self._entries) >= envelope.PRINT_REGISTRY_LIMIT:
                del self._entries[next(iter(self._entries))]
            self._entries[token] = expiry, branch, request.base_rev, request.format, request.snapshot_version, generation
        return token

    def take(self, branch: str, request: Release) -> datetime:
        # Consume before checking. Reuse, racing tabs, failed authorization,
        # mismatched formats and exceptions all require a fresh preparation.
        with self._lock:
            ticket = self._entries.pop(request.token, None)
        if not ticket or ticket[1:] != (branch, request.base_rev, request.format, request.snapshot_version, request.generation_id):
            raise _stale()
        _live(ticket[0])
        return ticket[0]


def _authorize(tx, row, graph, metadata):
    """No partial walk-in board: withheld inputs could be inferred by the live engine."""
    bp, key = row["blueprint_id"], row["id"]
    policy = envelope.read_envelope(envelope._Pinned(tx), bp, "print", key)
    if (policy["destination"] != "print" or policy["branch_id"] != key
            or policy["blueprint_id"] != bp or policy["branch_revision"] != row["rev"]):
        raise _stale()

    targets = set()
    sources = {s["id"] for s in policy["sources"] if s["scope"] == "shareable"}
    if len(sources) != len(policy["sources"]):
        targets.add("sources")
    logs = {}
    for log in policy["logs"]:
        if log["scope"] != "shareable":
            targets.add("field")
        if log["source_id"] is not None and log["source_id"] not in sources:
            targets.add("sources")
        if log["branch_id"] == key:
            logs[log["id"]] = log
    if policy["blocked"]:
        targets.add("claims")
    if policy["withdrawn"]:
        targets.add("review")
    if metadata:
        for fields in metadata["confidence"].values():
            for tag in fields.values():
                if tag["kind"] == "quoted" and tag.get("source_id") not in sources:
                    targets.add("sources")
    claims = set(policy["permitted_claim_ids"])
    for n in graph.nodes:
        d = n.data
        if d.family == "evidence":
            if n.id not in claims:
                targets.add("claims")
            if d.sourceId is not None and d.sourceId not in sources:
                targets.add("sources")
        for gate in d.gates:
            old = re.match(r"^source (\S+) \u00b7 ", gate.measured or "")
            origin = gate.sourceId or (old.group(1) if old else None)
            if origin is not None and origin not in sources:
                targets.add("sources")
        # Check more than the legacy print quantities, including queue wait.
        for field, meta in d.fieldMeta.items():
            if meta.claimId is None:
                continue
            log = logs.get(meta.claimId)
            if not log or log["node_id"] != n.id or log["input_key"] != field:
                targets.add("field")
    if targets:
        raise blocked(*targets)
    if (policy["restricted"] or policy["withheld_fact_ids"]
            or set(policy["permitted_fact_ids"]) != set(envelope.FACT_IDS)):
        raise blocked("review")
    return policy


def _snapshot(tx, key: str, rev: int, version: int = 1):
    row = tx.execute("SELECT * FROM branches WHERE id=?", (key,)).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "This branch is unavailable.")
    if row["rev"] != rev:
        raise ApiProblem(409, "revision_conflict", "Save or reload before preparing this export.")
    bp = row["blueprint_id"]
    info = tx.execute("SELECT metadata_json FROM studio_imports WHERE blueprint_id=?", (bp,)).fetchone()
    metadata = json.loads(info["metadata_json"]) if info else None
    advanced = version == 2
    if not advanced:
        plan_boundary.require_legacy(row["graph_json"])
    elif not plan_boundary.is_plan(row["graph_json"]):
        raise ApiProblem(422, "invalid_export", "Use the standard format for this graph.")
    current = load_graph(row["graph_json"])
    policy = _authorize(tx, row, current, metadata)
    describe = plan_contract if advanced else contract
    boundary = describe(current)
    policies = [policy["generation_id"], policy["policy_revision"]]
    if advanced:
        policies.append(_grant_identity(policy))
    comparison, before = "unpaired", None
    parent_rev = None
    if row["parent_id"] is not None:
        parent = tx.execute("SELECT * FROM branches WHERE id=? AND blueprint_id=?",
                            (row["parent_id"], bp)).fetchone()
        if parent is None:
            raise _stale()
        parent_rev = parent["rev"]
        if parent_rev != row["parent_rev"]:
            comparison = "stale"
        else:
            previous = load_graph(parent["graph_json"])
            parent_policy = _authorize(tx, parent, previous, metadata)
            policies.extend([parent_policy["generation_id"], parent_policy["policy_revision"]])
            if advanced:
                policies.append(_grant_identity(parent_policy))
            if (current.schema_version == previous.schema_version
                    and classify_scopes(describe(previous), boundary, "portable").level == "matched"):
                comparison, before = "matched", previous

    original = {}
    if advanced:
        for side, graph in (("current", current), ("before", before)):
            if graph is None:
                continue
            raw = graph.model_dump(mode="json")
            try:
                plan_boundary.case_set(raw)
            except ApiProblem:
                raise blocked("review") from None
            original[side] = raw
    aliases = Aliases([before, current] if before else [current])
    # An assumed template with no evidence is a rehearsal, not an observed study.
    synthetic = policy["synthetic"] or (
        not policy["sources"] and not policy["logs"]
        and not any("observed" in n.data.provenance.values() for n in current.nodes)
    )
    snapshot = {
        "version": version, "current": aliases.board(current, metadata),
        "before": aliases.board(before, metadata) if before else None,
        "comparison": comparison, "synthetic": synthetic,
    }
    # Internal identities and policy revisions enter the fingerprint, not the files.
    # Include withdrawal history so a withdraw/reinstate cannot resurrect a ticket.
    withdrawal = tx.execute("SELECT id FROM withdrawals WHERE blueprint_id=? ORDER BY rowid DESC LIMIT 1",
                            (bp,)).fetchone()
    generation = envelope._digest([bp, key, rev, row["parent_id"], row["parent_rev"], parent_rev,
                                   policies, withdrawal["id"] if withdrawal else None, snapshot])
    if advanced:
        generation = envelope._digest([generation, original])
    return snapshot, generation, original


def _grant_identity(policy):
    """Validate every permission before including an advanced snapshot."""
    try:
        expiry = datetime.fromisoformat(policy["expires_at"])
        if (expiry.tzinfo is None or expiry <= envelope._now() or policy["restricted"] is not False
                or not isinstance(policy["synthetic"], bool)
                or any(not isinstance(policy[k], list) for k in (
                    "sources", "logs", "blocked", "withdrawn", "withheld_fact_ids",
                    "permitted_fact_ids", "permitted_claim_ids"))
                or not re.fullmatch("gen_[a-f0-9]{16}", policy["generation_id"])
                or any(not re.fullmatch("[a-f0-9]{64}", policy[k])
                       for k in ("policy_revision", "permitted_fingerprint"))):
            raise blocked("review")
    except (KeyError, TypeError, ValueError):
        raise blocked("review") from None
    return policy["permitted_fingerprint"]


def advanced_grant(tx, row, metadata):
    """The same all-input permission boundary protects local plan receipts."""
    policy = _authorize(tx, row, load_graph(row["graph_json"]), metadata)
    return policy["generation_id"], policy["policy_revision"], _grant_identity(policy)


def replay_plan(graph, build):
    """Execute a standalone and bind every anonymous result key, including traces."""
    version = graph["schema_version"]
    engine = {3: replay.PLAN_ENGINE, 4: replay.VECTOR_ENGINE}[version]
    raw = replay.canonical(graph)
    proof = {}
    result = replay.evaluate(baseline_graph=raw, candidate_graph=raw, engine_version=engine, _proof=proof)
    digest = replay.digest(graph)
    plan = result.get("plan")
    if (proof.get("engine") != engine or proof.get("runner") != replay.RUNNER_VERSION
            or (proof.get("wrapper_sha256"), proof.get("bundle_sha256")) != build
            or proof.get("candidate_sha256") != digest or proof.get("baseline_sha256") != digest
            or proof.get("candidate_schema") != version or proof.get("baseline_schema") != version
            or set(result) != set(replay.ENGINE_SEMANTIC_KEYS[engine])
            or result.get("engine_version") != engine or result.get("comparable") is not False
            or result.get("verdict") != "undetermined" or result.get("rows") != []
            or not isinstance(plan, dict) or plan.get("version") != version-2
            or not isinstance(plan.get("traces"), list) or len(plan["traces"]) != result["requested_units"]
            or (version == 4 and not isinstance(plan.get("attempts"), list))):
        raise replay.ReplayUnsupported("The advanced replay did not match its inputs.")
    return result


def _proof(graph, build):
    return replay.digest(replay_plan(graph, build))


def _confirmed_advanced(database, key, rev, expiry, expected=None):
    """Pin both boards, verify outside the writer lock, then re-read permissions.

    The runner is local only. It must reproduce each ledger, canonical path,
    reservation and attempt before the minimized snapshot can leave the API.
    A matching hash alone never grants a download.
    """
    try:
        with database.connection() as tx:
            tx.execute("BEGIN")
            try:
                snapshot, scope, original = _snapshot(tx, key, rev, 2)
            finally:
                tx.execute("ROLLBACK")
        build = replay.build_identity()
        proofs = []
        for side, raw in original.items():
            _live(expiry)
            digest = _proof(raw, build)
            if _proof(snapshot[side]["graph"], build) != digest:
                raise blocked("review")
            proofs.append([side, digest])
        generation = envelope._digest(["plan-export/2", scope, replay.RUNNER_VERSION, build, proofs])
        with database.write() as tx:
            _, current, _ = _snapshot(tx, key, rev, 2)
            if (scope != current or build != replay.build_identity()
                    or (expected is not None and expected != generation)):
                raise _stale()
            _live(expiry)
        return snapshot, generation
    except (replay.ReplayProblem, KeyError, TypeError, ValueError, AttributeError, OverflowError):
        # Do not surface runner diagnostics, raw Pydantic inputs, IDs or claims.
        raise blocked("review") from None


@router.post("/prepare")
def prepare(branch_id: str, body: Prepare, request: Request, response: Response) -> dict:
    state = request.app.state
    expiry = (envelope._now() + envelope.ENVELOPE_TTL).replace(microsecond=0)
    if body.snapshot_version == 2:
        snapshot, generation = _confirmed_advanced(state.database, branch_id, body.base_rev, expiry)
    else:
        with state.database.connection() as tx:
            tx.execute("BEGIN")
            try:
                snapshot, generation, _ = _snapshot(tx, branch_id, body.base_rev)
            finally:
                tx.execute("ROLLBACK")
    token = state.walk_tickets.issue(branch_id, body, generation, expiry)
    response.headers["Cache-Control"] = "no-store"
    return {"format": body.format, "base_rev": body.base_rev, "snapshot": snapshot, "token": token,
            "expires_at": envelope._stamp(expiry), "generation_id": generation}


@router.post("/release")
def release(branch_id: str, body: Release, request: Request, response: Response) -> dict:
    state = request.app.state
    expiry = state.walk_tickets.take(branch_id, body)
    # Acquire the writer reservation before re-reading either side. A concurrent
    # scope change cannot commit between the first read and release decision.
    # Nothing is written; after the decision a downloaded file has its own lifecycle.
    if body.snapshot_version == 2:
        _confirmed_advanced(state.database, branch_id, body.base_rev, expiry, body.generation_id)
    else:
        with state.database.write() as tx:
            _, generation, _ = _snapshot(tx, branch_id, body.base_rev)
            if body.generation_id != generation:
                raise _stale()
            _live(expiry)
    response.headers["Cache-Control"] = "no-store"
    return {"format": body.format, "base_rev": body.base_rev, "released": True}
