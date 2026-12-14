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

from . import envelope, plan_boundary
from .errors import ApiProblem
from .graph import load_graph
from .schemas import StrictModel
from .walk_snapshot import Aliases, blocked, contract

router = APIRouter(prefix="/api/branches/{branch_id}/studio-export")


class Prepare(StrictModel):
    base_rev: int = Field(ge=0, le=2**63-1)
    format: Literal["bundle", "simulator", "battle_card"]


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
            self._entries[token] = expiry, branch, request.base_rev, request.format, generation
        return token

    def take(self, branch: str, request: Release) -> datetime:
        # Consume before checking. Reuse, racing tabs, failed authorization,
        # mismatched formats and exceptions all require a fresh preparation.
        with self._lock:
            ticket = self._entries.pop(request.token, None)
        if not ticket or ticket[1:] != (branch, request.base_rev, request.format, request.generation_id):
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


def _snapshot(tx, key: str, rev: int):
    row = tx.execute("SELECT * FROM branches WHERE id=?", (key,)).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "This branch is unavailable.")
    if row["rev"] != rev:
        raise ApiProblem(409, "revision_conflict", "Save or reload before preparing this export.")
    bp = row["blueprint_id"]
    info = tx.execute("SELECT metadata_json FROM studio_imports WHERE blueprint_id=?", (bp,)).fetchone()
    metadata = json.loads(info["metadata_json"]) if info else None
    plan_boundary.require_legacy(row["graph_json"])
    current = load_graph(row["graph_json"])
    policy = _authorize(tx, row, current, metadata)
    boundary = contract(current)
    policies = [policy["generation_id"], policy["policy_revision"]]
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
            if contract(previous) == boundary:
                comparison, before = "matched", previous

    aliases = Aliases([before, current] if before else [current])
    # An assumed template with no evidence is a rehearsal, not an observed study.
    synthetic = policy["synthetic"] or (
        not policy["sources"] and not policy["logs"]
        and not any("observed" in n.data.provenance.values() for n in current.nodes)
    )
    snapshot = {
        "version": 1, "current": aliases.board(current, metadata),
        "before": aliases.board(before, metadata) if before else None,
        "comparison": comparison, "synthetic": synthetic,
    }
    # Internal identities and policy revisions enter the fingerprint, not the files.
    # Include withdrawal history so a withdraw/reinstate cannot resurrect a ticket.
    withdrawal = tx.execute("SELECT id FROM withdrawals WHERE blueprint_id=? ORDER BY rowid DESC LIMIT 1",
                            (bp,)).fetchone()
    generation = envelope._digest([bp, key, rev, row["parent_id"], row["parent_rev"], parent_rev,
                                   policies, withdrawal["id"] if withdrawal else None, snapshot])
    return snapshot, generation


@router.post("/prepare")
def prepare(branch_id: str, body: Prepare, request: Request, response: Response) -> dict:
    state = request.app.state
    expiry = (envelope._now() + envelope.ENVELOPE_TTL).replace(microsecond=0)
    with state.database.connection() as tx:
        tx.execute("BEGIN")
        try:
            snapshot, generation = _snapshot(tx, branch_id, body.base_rev)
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
    with state.database.write() as tx:
        _, generation = _snapshot(tx, branch_id, body.base_rev)
        if body.generation_id != generation:
            raise _stale()
        _live(expiry)
    response.headers["Cache-Control"] = "no-store"
    return {"format": body.format, "base_rev": body.base_rev, "released": True}
