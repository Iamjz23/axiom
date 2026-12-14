"""Transactional Studio persistence and the HTTP boundary for external intake."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager

from fastapi import APIRouter, Query, Request
from starlette.concurrency import run_in_threadpool

from . import store
from .errors import ApiProblem
from .graph import GraphIn
from .studio import MAX_BYTES, Quoted, StudioImport, parse_packet
from .studio_state import PRACTICE_VERSION, current_metadata, fingerprint, read_state, stored_tag

router = APIRouter(prefix="/api")


class _AtomicStore:
    """Reuse the ordinary blueprint/source validators inside our one transaction."""

    def __init__(self, connection):
        self.connection = connection

    @contextmanager
    def write(self):
        yield self.connection


def import_packet(database, packet: StudioImport) -> dict:
    """Commit the board and private excerpt spans together or commit neither."""
    meta = packet.model_dump(mode="json", exclude={"graph"}, exclude_none=True)
    # Keep original fingerprints apart from the public metadata projection.
    fingerprints = {}
    graph = packet.graph.model_copy(deep=True)
    observed = False
    for node in graph.nodes:
        data = node.data
        fields = data.model_dump(mode="json")
        observed |= bool(fields.get("observedCases"))
        for key, confidence in packet.confidence.get(node.id, {}).items():
            data.provenance[key] = stored_tag(fields[key], confidence.kind)
            fingerprints.setdefault(node.id, {})[key] = fingerprint(data.family, fields[key])
    try:
        with database.write() as connection:
            tx = _AtomicStore(connection)
            result = store.create_blueprint(tx, title=packet.title, mode=packet.mode, graph=graph)
            bp = result["blueprint"]["id"]
            sources: dict[tuple[str, str], str] = {}
            for node_id, tags in packet.confidence.items():
                for key, confidence in tags.items():
                    if not isinstance(confidence, Quoted):
                        continue
                    source_key = confidence.source_label, confidence.source_excerpt
                    if source_key not in sources:
                        source = store.add_source(
                            tx, bp, title=confidence.source_label, text=confidence.source_excerpt,
                            source_type="studio_excerpt", share_scope="private",
                            purpose="Imported excerpt; not verified against the complete external source.",
                        )
                        sources[source_key] = source["id"]
                    # The saved source is exactly this excerpt. Do not duplicate it in
                    # graph JSON or metadata that a renderer might forward to a viewer.
                    meta["confidence"][node_id][key] = {
                        "kind": "quoted", "source_label": confidence.source_label,
                        "source_id": sources[source_key],
                    }
            connection.execute(
                """INSERT INTO studio_imports
                   (blueprint_id, metadata_json, fingerprints_json, has_observations)
                   VALUES(?,?,?,?)""",
                (bp, json.dumps(meta, ensure_ascii=False), json.dumps(fingerprints), int(observed)),
            )
            return result
    except sqlite3.IntegrityError as exc:
        raise ApiProblem(409, "studio_import_refused", "The complete Studio packet could not be saved.") from exc


@router.post("/studio/import", status_code=201)
async def create_studio(request: Request) -> dict:
    media = request.headers.get("content-type", "").split(";", 1)[0].lower().strip()
    if media != "application/json":
        raise ApiProblem(415, "invalid_content_type", "Supply the .axiom.json file as application/json.")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BYTES:
            raise ApiProblem(413, "studio_import_too_large", "Keep a Studio import at or below 4 MiB.")
        body.extend(chunk)
    packet = await run_in_threadpool(parse_packet, bytes(body))
    return await run_in_threadpool(import_packet, request.app.state.database, packet)


@router.get("/blueprints/{blueprint_id}/studio")
def read_studio(
    blueprint_id: str, request: Request, branch_id: str | None = None,
    base_rev: int | None = Query(default=None, ge=0),
) -> dict:
    with request.app.state.database.connection() as connection:
        connection.execute("BEGIN")
        state = read_state(connection, blueprint_id)
        if state is None:
            raise ApiProblem(404, "not_found", "That notebook does not exist.")
        row = connection.execute(
            "SELECT graph_json, rev FROM branches WHERE blueprint_id=? AND id=?",
            (blueprint_id, branch_id if branch_id is not None else state["baseline_id"]),
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That branch is not in this notebook.")
        if base_rev is not None and base_rev != row["rev"]:
            raise ApiProblem(409, "revision_conflict", "That branch changed. Refresh before reading its sources.")
        meta = current_metadata(state, GraphIn.model_validate_json(row["graph_json"])) if state["metadata_json"] else None
        result = {"meta": meta, "ground_truth_branch_id": state["baseline_id"] if state["locked"] else None}
        if state["practice"] == PRACTICE_VERSION:
            result["practice_branch_id"] = state["baseline_id"]
        return result


# Include nullable/non-FK references and ON DELETE CASCADE/SET NULL links.
# No branch-level operation should silently remove or detach evidence.
_HISTORY = (
    ("probe_pins", "branch_id"), ("synthesis_lineage", "branch_id"), ("plan_probes", "branch_id"),
    ("field_logs", "branch_id"), ("drill_attempts", "branch_id"),
    ("decision_runs", "baseline_branch_id"), ("decision_runs", "candidate_branch_id"),
    ("protocol_sessions", "branch_id"), ("protocol_assessments", "branch_id"),
    ("assessments", "branch_id"), ("claim_dependencies", "branch_id"),
    ("loop_runs", "branch_id"), ("investigation_intents", "seen_branch_id"),
)


@router.delete("/branches/{branch_id}")
def delete_branch(branch_id: str, request: Request, base_rev: int = Query(ge=0)) -> dict:
    with request.app.state.database.write() as connection:
        branch = connection.execute(
            "SELECT blueprint_id, parent_id, rev FROM branches WHERE id=?", (branch_id,),
        ).fetchone()
        if branch is None:
            raise ApiProblem(404, "not_found", "That branch does not exist.")
        if branch["parent_id"] is None:
            raise ApiProblem(409, "baseline_protected", "The original baseline cannot be deleted.")
        if branch["rev"] != base_rev:
            raise ApiProblem(409, "revision_conflict", "That branch changed. Refresh before deleting it.")
        if connection.execute("SELECT 1 FROM branches WHERE parent_id=?", (branch_id,)).fetchone():
            raise ApiProblem(409, "branch_has_children", "This branch has variants. Keep their parent.")
        for table, column in _HISTORY:
            if connection.execute(
                f"SELECT 1 FROM {table} WHERE blueprint_id=? AND {column}=? LIMIT 1",
                (branch["blueprint_id"], branch_id),
            ).fetchone():
                raise ApiProblem(409, "branch_has_history", "This branch has saved history or evidence. Keep it.")
        removed = connection.execute(
            "DELETE FROM branches WHERE id=? AND rev=? AND parent_id IS NOT NULL", (branch_id, base_rev),
        )
        if removed.rowcount != 1:
            raise ApiProblem(409, "revision_conflict", "That branch changed. Refresh before deleting it.")
        return {"deleted": True, "parent_id": branch["parent_id"]}
