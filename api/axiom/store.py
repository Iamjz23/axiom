"""SQLite operations for blueprints, branches, sources and field logs.

Every write is one short transaction. A branch save is a single compare-and-swap
statement; a fork selects the parent and inserts the child in one statement. The
schema triggers, not this module, enforce revision advance, source immutability
and the field-log anchor.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from .db import Database
from .trial_controls import (
    CONTROLS,
    FROZEN_AFTER_START,
    LIVE_TRIAL_CONTROLS,
    PREREGISTRATION_FIELDS,
)
from . import evidence, friction, replay
from .imports.projection import effective_scope
from .errors import ApiProblem
from .graph import GraphIn, dump_graph, load_graph
from .practice_eligibility import require_non_practice
from . import plan_boundary
from .save_commands import SaveCommand
from .studio_state import check_confirmed_cohort, prepare_graph_write
from .synthesis import GhostInput, identical_inputs, save_lineage, validate_synthesis


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _new(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex[:12]}"


def _encoded(value) -> str:
    """The one compact JSON encoding used for stored payloads."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _json_or_none(value: str | None):
    """A run written before schema 5 has no snapshot; report that, do not invent it."""
    if value is None:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return None


def _blueprint(row) -> dict:
    return {"id": row["id"], "title": row["title"], "mode": row["mode"]}


def _source_meta(row) -> dict:
    return {
        "id": row["id"],
        "title": row["title"],
        "source_key": row["source_key"],
        "author": row["author"],
        "source_type": row["source_type"],
        "captured_at": row["captured_at"],
        "as_of": row["as_of"],
        "url": row["url"],
        "sha256": row["sha256"],
        "share_scope": row["share_scope"],
        "version": row["version"],
        # DATA-3 collection context. Absent means "not stated", never a default.
        "purpose": row["purpose"],
        "region": row["region"],
        "applicable_period": row["applicable_period"],
        "owner_role": row["owner_role"],
        "refresh_policy": row["refresh_policy"],
    }


def _log(row) -> dict:
    return {
        "id": row["id"],
        "branch_id": row["branch_id"],
        "branch_rev": row["branch_rev"],
        "node_id": row["node_id"],
        "input_key": row["input_key"],
        "source_id": row["source_id"],
        "observed_at": row["observed_at"],
        "contact_role": row["contact_role"],
        "question_id": row["question_id"],
        "source_type": row["source_type"],
        "sample_scope": row["sample_scope"],
        "observation": row["observation"],
        "value_text": row["value_text"],
        "unit": row["unit"],
        "numerator": row["numerator"],
        "denominator": row["denominator"],
        "verdict": row["verdict"],
        "share_scope": row["share_scope"],
    }


INTENT_EVIDENCE_MAX = 8


def _intent(row) -> dict:
    return {
        "path": row["path"],
        "decision": row["decision"],
        "decision_owner": row["decision_owner"],
        "evidence": _json_or_none(row["evidence_json"]) or [],
        "day_end_artifact": row["day_end_artifact"],
        "start_mode": row["start_mode"],
        "pack_id": row["pack_id"],
        "source_id": row["source_id"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        # The return-screen marker: what was last seen, not part of the declaration,
        # and never a reason to advance the intent's own revision.
        "seen_branch_id": row["seen_branch_id"],
        "seen_rev": row["seen_rev"],
        "seen_run_id": row["seen_run_id"],
        "seen_at": row["seen_at"],
    }


def _intent_values(payload: dict) -> tuple:
    """Validate the bounded intent fields and return the stored column values.

    The route's StrictModel applies the same bounds; the store repeats them because
    drills, imports and tests call the store without FastAPI. Evidence is encoded
    compactly so the same eight strings always produce the same bytes.
    """
    if payload.get("path") not in {"role", "workflow", "offer"}:
        raise ApiProblem(422, "validation_error", "The path must be role, workflow or offer.")
    if payload.get("start_mode") not in {"sample", "private", "blank"}:
        raise ApiProblem(
            422, "validation_error", "The start mode must be sample, private or blank."
        )
    for field, limit in (
        ("decision", 500),
        ("decision_owner", 120),
        ("day_end_artifact", 300),
    ):
        value = payload.get(field)
        if not isinstance(value, str) or not value.strip() or len(value) > limit:
            raise ApiProblem(
                422,
                "validation_error",
                f"{field.replace('_', ' ').capitalize()} is 1 to {limit} characters.",
            )
    evidence = payload.get("evidence") or []
    if not isinstance(evidence, list) or len(evidence) > INTENT_EVIDENCE_MAX:
        raise ApiProblem(422, "validation_error", "Evidence is at most eight entries.")
    if any(not isinstance(item, str) or len(item) > 500 for item in evidence):
        raise ApiProblem(422, "validation_error", "Each evidence entry is at most 500 characters.")
    for field, limit in (("pack_id", 64), ("source_id", 80)):
        value = payload.get(field)
        if value is not None and (
            not isinstance(value, str) or not value.strip() or len(value) > limit
        ):
            raise ApiProblem(
                422,
                "validation_error",
                f"{field.replace('_', ' ').capitalize()} is at most {limit} characters.",
            )
    return (
        payload["path"],
        payload["decision"],
        payload["decision_owner"],
        _encoded(evidence),
        payload["day_end_artifact"],
        payload["start_mode"],
        payload.get("pack_id"),
        payload.get("source_id"),
    )


def _require_blueprint(connection, blueprint_id: str) -> None:
    found = connection.execute("SELECT 1 FROM blueprints WHERE id=?", (blueprint_id,)).fetchone()
    if found is None:
        raise ApiProblem(404, "not_found", "That blueprint does not exist.")


def _require_source_of_blueprint(connection, blueprint_id: str, source_id: str | None) -> None:
    if source_id is None:
        return
    found = connection.execute(
        "SELECT 1 FROM sources WHERE id=? AND blueprint_id=?", (source_id, blueprint_id)
    ).fetchone()
    if found is None:
        raise ApiProblem(422, "invalid_reference", "That source is not in this blueprint.")


def _insert_intent(connection, blueprint_id: str, payload: dict) -> None:
    values = _intent_values(payload)
    _require_source_of_blueprint(connection, blueprint_id, values[7])
    connection.execute(
        """INSERT INTO investigation_intents(blueprint_id,path,decision,decision_owner,
                                              evidence_json,day_end_artifact,start_mode,
                                              pack_id,source_id)
           VALUES(?,?,?,?,?,?,?,?,?)""",
        (blueprint_id, *values),
    )


def create_blueprint(
    db: Database,
    *,
    title: str,
    mode: str,
    graph: GraphIn,
    blueprint_id: str | None = None,
    branch_id: str | None = None,
    intent: dict | None = None,
) -> dict:
    blueprint_id = blueprint_id or _new("bp")
    branch_id = branch_id or _new("br")
    plan_boundary.guard_transition(None, graph)
    check_confirmed_cohort(graph)
    graph_json = dump_graph(graph)
    try:
        with db.write() as connection:
            connection.execute(
                "INSERT INTO blueprints(id,title,mode) VALUES(?,?,?)",
                (blueprint_id, title, mode),
            )
            # A new notebook has no source yet, so a gate cannot already rest on one.
            check_gate_sources(connection, blueprint_id, graph)
            connection.execute(
                "INSERT INTO branches(id,blueprint_id,name,rev,graph_json) VALUES(?,?,?,0,?)",
                (branch_id, blueprint_id, "Baseline", graph_json),
            )
            if intent is not None:
                # Same transaction: a refused intent leaves neither a blueprint
                # nor a baseline branch behind.
                _insert_intent(connection, blueprint_id, intent)
    except Exception as error:
        if "UNIQUE" in str(error):
            raise ApiProblem(409, "exists", "That blueprint or branch id already exists.") from error
        raise
    return {
        "blueprint": {"id": blueprint_id, "title": title, "mode": mode},
        "branch_id": branch_id,
        "rev": 0,
    }


def get_state(db: Database) -> dict:
    """The most recent blueprint and its baseline, or `null`.

    A one-blueprint release: the UI opens what it last used. Branches are still
    listed so a later forked child can be selected by id.
    """
    with db.connection() as connection:
        blueprint = connection.execute(
            "SELECT * FROM blueprints ORDER BY rowid DESC LIMIT 1"
        ).fetchone()
        if blueprint is None:
            return {"blueprint": None, "branch": None, "sources": [], "private_logs": 0}
        branch = connection.execute(
            "SELECT * FROM branches WHERE blueprint_id=? AND parent_id IS NULL "
            "ORDER BY rowid LIMIT 1",
            (blueprint["id"],),
        ).fetchone()
        sources = connection.execute(
            "SELECT * FROM sources WHERE blueprint_id=? ORDER BY rowid DESC",
            (blueprint["id"],),
        ).fetchall()
        private_logs = connection.execute(
            "SELECT COUNT(*) FROM field_logs WHERE blueprint_id=? AND share_scope='private'",
            (blueprint["id"],),
        ).fetchone()[0]
    if branch is None:
        raise ApiProblem(500, "no_baseline", "The blueprint has no baseline branch.")
    return {
        "blueprint": _blueprint(blueprint),
        "branch": _branch(branch),
        "sources": [_source_meta(row) for row in sources],
        "private_logs": private_logs,
    }


def _branch(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "name": row["name"],
        "parent_id": row["parent_id"],
        "parent_rev": row["parent_rev"],
        "rev": row["rev"],
        "graph": load_graph(row["graph_json"]).model_dump(mode="json"),
    }


def get_branch(db: Database, branch_id: str) -> dict:
    with db.connection() as connection:
        row = connection.execute("SELECT * FROM branches WHERE id=?", (branch_id,)).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "That branch does not exist.")
    return _branch(row)


def rename_blueprint(db: Database, blueprint_id: str, title: str) -> dict:
    with db.write() as connection:
        result = connection.execute(
            "UPDATE blueprints SET title=? WHERE id=?", (title, blueprint_id)
        )
        if result.rowcount != 1:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        row = connection.execute(
            "SELECT * FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
    return _blueprint(row)


def delete_blueprint(db: Database, blueprint_id: str) -> None:
    with db.write() as connection:
        # Their non-cascading branch references protect a branch-only delete.
        # A whole-notebook delete owns these two records too. Remove only this
        # project's sidecars; a failed parent delete rolls all of it back.
        connection.execute("DELETE FROM probe_pins WHERE blueprint_id=?", (blueprint_id,))
        connection.execute("DELETE FROM synthesis_lineage WHERE blueprint_id=?", (blueprint_id,))
        result = connection.execute(
            "DELETE FROM blueprints WHERE id=?", (blueprint_id,)
        )
        if result.rowcount != 1:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")


def list_blueprints(db: Database) -> dict:
    with db.connection() as connection:
        rows = connection.execute("SELECT * FROM blueprints ORDER BY rowid DESC").fetchall()
        items = []
        for row in rows:
            branches = connection.execute(
                "SELECT id,name,parent_id,rev FROM branches WHERE blueprint_id=? ORDER BY rowid",
                (row["id"],),
            ).fetchall()
            items.append(
                {
                    **_blueprint(row),
                    "branches": [
                        {
                            "id": branch["id"],
                            "name": branch["name"],
                            "parent_id": branch["parent_id"],
                            "rev": branch["rev"],
                        }
                        for branch in branches
                    ],
                }
            )
    return {"items": items}


def get_blueprint(db: Database, blueprint_id: str) -> dict:
    with db.connection() as connection:
        row = connection.execute(
            "SELECT * FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        branches = connection.execute(
            "SELECT id,name,parent_id,rev FROM branches WHERE blueprint_id=? ORDER BY rowid",
            (blueprint_id,),
        ).fetchall()
        sources = connection.execute(
            "SELECT * FROM sources WHERE blueprint_id=? ORDER BY rowid DESC",
            (blueprint_id,),
        ).fetchall()
        private_logs = connection.execute(
            "SELECT COUNT(*) FROM field_logs WHERE blueprint_id=? AND share_scope='private'",
            (blueprint_id,),
        ).fetchone()[0]
    return {
        "blueprint": _blueprint(row),
        "branches": [
            {
                "id": branch["id"],
                "name": branch["name"],
                "parent_id": branch["parent_id"],
                "rev": branch["rev"],
            }
            for branch in branches
        ],
        "sources": [_source_meta(source) for source in sources],
        "private_logs": private_logs,
    }


def get_intent(db: Database, blueprint_id: str) -> dict:
    """The declared intent, or null for a board saved before schema 33.

    A legacy board must never be given an invented intent, so the absence is
    reported as two nulls rather than a default object.
    """
    with db.connection() as connection:
        _require_blueprint(connection, blueprint_id)
        row = connection.execute(
            "SELECT * FROM investigation_intents WHERE blueprint_id=?", (blueprint_id,)
        ).fetchone()
    if row is None:
        return {"intent": None, "rev": None}
    return {"intent": _intent(row), "rev": row["rev"]}


def save_intent(db: Database, blueprint_id: str, payload: dict) -> dict:
    """Create or replace the intent under a revision compare-and-swap.

    base_rev is the revision the caller read: null when there is no intent yet,
    otherwise the current one. The read, the insert or update and the revision
    increment all happen inside one BEGIN IMMEDIATE transaction, so two tabs
    cannot both win.
    """
    values = _intent_values(payload)
    with db.write() as connection:
        _require_blueprint(connection, blueprint_id)
        _require_source_of_blueprint(connection, blueprint_id, values[7])
        row = connection.execute(
            "SELECT rev FROM investigation_intents WHERE blueprint_id=?", (blueprint_id,)
        ).fetchone()
        current = None if row is None else row["rev"]
        base_rev = payload.get("base_rev")
        if base_rev != current:
            raise ApiProblem(
                409,
                "intent_conflict",
                f"The intent is at revision {current}, not {base_rev}. Reload before saving.",
                {"current": current},
            )
        if row is None:
            connection.execute(
                """INSERT INTO investigation_intents(blueprint_id,path,decision,decision_owner,
                                                      evidence_json,day_end_artifact,start_mode,
                                                      pack_id,source_id)
                   VALUES(?,?,?,?,?,?,?,?,?)""",
                (blueprint_id, *values),
            )
        else:
            connection.execute(
                """UPDATE investigation_intents
                   SET path=?,decision=?,decision_owner=?,evidence_json=?,day_end_artifact=?,
                       start_mode=?,pack_id=?,source_id=?,rev=rev+1,
                       updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                   WHERE blueprint_id=? AND rev=?""",
                (*values, blueprint_id, current),
            )
        stored = connection.execute(
            "SELECT * FROM investigation_intents WHERE blueprint_id=?", (blueprint_id,)
        ).fetchone()
    return {"intent": _intent(stored), "rev": stored["rev"]}


def mark_intent_seen(db: Database, blueprint_id: str, payload: dict) -> dict:
    """Record the branch and revision the operator last saw.

    The marker is separate from the declaration: it changes no intent content and
    does not advance the intent revision, so returning to the board is not an edit.
    """
    rev = payload.get("rev")
    if not isinstance(rev, int) or rev < 0:
        raise ApiProblem(422, "validation_error", "The seen revision must be zero or more.")
    branch_id = payload["branch_id"]
    with db.write() as connection:
        _require_blueprint(connection, blueprint_id)
        branch = connection.execute(
            "SELECT 1 FROM branches WHERE id=? AND blueprint_id=?", (branch_id, blueprint_id)
        ).fetchone()
        if branch is None:
            raise ApiProblem(422, "invalid_reference", "That branch is not in this blueprint.")
        intent = connection.execute(
            "SELECT rev FROM investigation_intents WHERE blueprint_id=?", (blueprint_id,)
        ).fetchone()
        if intent is None:
            raise ApiProblem(
                404, "intent_missing", "This blueprint has no investigation intent to mark."
            )
        connection.execute(
            """UPDATE investigation_intents
               SET seen_branch_id=?,seen_rev=?,seen_run_id=?,
                   seen_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE blueprint_id=?""",
            (branch_id, rev, payload.get("run_id"), blueprint_id),
        )
        stored = connection.execute(
            "SELECT * FROM investigation_intents WHERE blueprint_id=?", (blueprint_id,)
        ).fetchone()
    return {"intent": _intent(stored), "rev": stored["rev"]}


def check_gate_sources(connection, blueprint_id: str, graph: GraphIn) -> None:
    """A gate's `sourceId` must name a source of the notebook that owns the board."""
    wanted = {
        gate.sourceId: node.id
        for node in graph.nodes
        for gate in node.data.gates
        if gate.sourceId
    }
    if not wanted:
        return
    owned = {
        row["id"]
        for row in connection.execute("SELECT id FROM sources WHERE blueprint_id=?", (blueprint_id,))
    }
    missing = sorted(source for source in wanted if source not in owned)
    if missing:
        raise ApiProblem(
            422,
            "invalid_gate_source",
            f"Gate source {missing[0]} on card {wanted[missing[0]]} is not a source of this notebook.",
            {"source_id": missing[0], "node_id": wanted[missing[0]]},
        )


def _save_ack(connection, branch_id: str, current, graph: GraphIn, rev: int) -> dict:
    result = {"id": branch_id, "rev": rev}
    if current["parent_id"] is None and any(getattr(n.data, "observedCases", None) for n in graph.nodes):
        if connection.execute("SELECT 1 FROM studio_ground_truth WHERE branch_id=?", (branch_id,)).fetchone():
            result["ground_truth_branch_id"] = branch_id
    return result


def save_branch(db: Database, branch_id: str, base_rev: int, graph: GraphIn, *, command_id: str | None = None) -> dict:
    with db.write() as connection:
        current = connection.execute(
            "SELECT rev,parent_id,graph_json,blueprint_id FROM branches WHERE id=?", (branch_id,)
        ).fetchone()
        if current is None:
            raise ApiProblem(404, "not_found", "That branch does not exist.")
        command = None
        if command_id is not None:
            command = SaveCommand.bind(connection, command_id, current["blueprint_id"], branch_id, base_rev, graph)
            # A confirmed cohort can lock this very baseline. Exact redelivery
            # only reads the accepted result; it never grants a fresh write.
            if command.accepted == current["rev"]:
                return {**_save_ack(connection, branch_id, current, graph, command.accepted), "replayed": True}
            # Confidence projection mutates its input. Preserve the command for
            # callers that retry the same model instance after a lost response.
            graph = graph.model_copy(deep=True)
            if current["rev"] != base_rev:
                # An immutable root must never offer the client a Replace action.
                prepare_graph_write(connection, current["blueprint_id"], branch_id, graph)
        check_gate_sources(connection, current["blueprint_id"], graph)
        if int(current["rev"]) != base_rev:
            raise ApiProblem(
                409,
                "revision_conflict",
                f"The branch is at revision {current['rev']}, not {base_rev}. The draft was kept.",
                {"current_rev": current["rev"]},
            )
        plan_boundary.guard_transition(current["graph_json"], graph)
        prepare_graph_write(connection, current["blueprint_id"], branch_id, graph)
        graph_json = dump_graph(graph)
        # D-06 (handbook ch.4 step 2): a schema-1 board keeps its historical
        # projection until an explicit upgrade on a fork. A fork has a parent, so
        # this is also the only branch where a split may first be saved.
        stored_schema = int(json.loads(current["graph_json"]).get("schema_version", 1))
        if graph.schema_version > stored_schema and current["parent_id"] is None:
            raise ApiProblem(
                409,
                "graph_upgrade_requires_fork",
                "Adding a split upgrades the graph from schema 1 to 2. Fork this branch, "
                "then save the split on the fork; the baseline keeps its historical projection.",
            )
        cursor = connection.execute(
            "UPDATE branches SET graph_json=?, rev=rev+1 WHERE id=? AND rev=?",
            (graph_json, branch_id, base_rev),
        )
        if cursor.rowcount != 1:
            raise ApiProblem(409, "revision_conflict", "The branch moved during the save. The draft was kept.")
        row = connection.execute("SELECT rev FROM branches WHERE id=?", (branch_id,)).fetchone()
        if command is not None:
            command.record(connection, row["rev"])
        return _save_ack(connection, branch_id, current, graph, row["rev"])


def fork_branch(
    db: Database,
    parent_id: str,
    *,
    child_id: str,
    name: str,
    base_rev: int,
    graph: GraphIn | None = None,
    synthesis: GhostInput | None = None,
    upgrade: str | None = None,
) -> dict:
    # Serialize validation, retry recognition and insertion. Replaying by ID
    # alone could acknowledge a different preview or an already edited child.
    with db.write() as connection:
        parent = connection.execute(
            "SELECT blueprint_id, rev, graph_json FROM branches WHERE id=?", (parent_id,)
        ).fetchone()
        if parent is None:
            raise ApiProblem(404, "not_found", "The parent branch does not exist.")
        if int(parent["rev"]) != base_rev:
            raise ApiProblem(
                409, "revision_conflict",
                f"The parent is at revision {parent['rev']}, not {base_rev}. Fork from the current one.",
            )
        plan_boundary.guard_transition(
            parent["graph_json"], graph, fork=True, upgrade=upgrade, synthesis=synthesis is not None,
        )
        if synthesis is not None:
            validate_synthesis(parent["graph_json"], graph, synthesis)
        if graph is not None:
            check_gate_sources(connection, parent["blueprint_id"], graph)
            prepare_graph_write(connection, parent["blueprint_id"], None, graph)
        graph_json = dump_graph(graph) if graph is not None else parent["graph_json"]
        existing = connection.execute("SELECT * FROM branches WHERE id=?", (child_id,)).fetchone()
        if existing is not None:
            if (existing["parent_id"] == parent_id and existing["parent_rev"] == base_rev
                    and existing["rev"] == 0 and existing["name"] == name
                    and json.loads(existing["graph_json"]) == json.loads(graph_json)
                    and identical_inputs(connection, child_id, synthesis)):
                return {**_branch(existing), "replayed": True}
            raise ApiProblem(409, "exists", "That branch id already belongs to a different or modified variant.")
        cursor = connection.execute(
            """INSERT INTO branches(id,blueprint_id,name,parent_id,parent_rev,rev,graph_json)
               SELECT ?,blueprint_id,?,id,rev,0,? FROM branches WHERE id=? AND rev=?""",
            (child_id, name, graph_json, parent_id, base_rev),
        )
        if cursor.rowcount != 1:
            raise ApiProblem(409, "revision_conflict", "The parent changed before the fork was saved.")
        if synthesis is not None:
            save_lineage(connection, parent["blueprint_id"], parent_id, base_rev, child_id, synthesis)
        return _branch(connection.execute("SELECT * FROM branches WHERE id=?", (child_id,)).fetchone())


def is_private_case(connection, blueprint_id: str) -> bool:
    """Only the transactional intake can establish this marker, not a source label."""
    # Restore drills exercise old schemas without the case registry.
    if connection.execute("PRAGMA user_version").fetchone()[0] < 47:
        return False
    return connection.execute(
        "SELECT 1 FROM case_intakes WHERE blueprint_id=?", (blueprint_id,)
    ).fetchone() is not None


def require_outward(connection, blueprint_id: str) -> None:
    if is_private_case(connection, blueprint_id):
        raise ApiProblem(422, "case_local_only", "This case is local only. Provider and export permissions are not available for its private mappings.")


def add_source(
    db: Database,
    blueprint_id: str,
    *,
    title: str,
    text: str,
    author: str | None = None,
    source_type: str = "pasted",
    captured_at: str | None = None,
    as_of: str | None = None,
    url: str | None = None,
    share_scope: str = "private",
    source_key: str | None = None,
    source_id: str | None = None,
    purpose: str | None = None,
    region: str | None = None,
    applicable_period: str | None = None,
    owner_role: str | None = None,
    refresh_policy: str | None = None,
) -> dict:
    if not text.strip():
        raise ApiProblem(422, "empty_source", "A source needs some text.")
    if len(text) > 200_000:
        raise ApiProblem(413, "source_too_large", "Keep a pasted source under 200,000 characters.")
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    source_id = source_id or _new("src")
    source_key = source_key or _new("key")
    captured_at = captured_at or _now()
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        if share_scope == "shareable":
            require_outward(connection, blueprint_id)
        prior = connection.execute(
            "SELECT COALESCE(MAX(version),0) FROM sources WHERE blueprint_id=? AND source_key=?",
            (blueprint_id, source_key),
        ).fetchone()[0]
        version = int(prior) + 1
        try:
            connection.execute(
                """INSERT INTO sources(id,blueprint_id,source_key,version,title,author,source_type,
                                       captured_at,as_of,url,source_text,sha256,share_scope,
                                       purpose,region,applicable_period,owner_role,refresh_policy)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    source_id,
                    blueprint_id,
                    source_key,
                    version,
                    title,
                    author,
                    source_type,
                    captured_at,
                    as_of,
                    url,
                    text,
                    digest,
                    share_scope,
                    purpose,
                    region,
                    applicable_period,
                    owner_role,
                    refresh_policy,
                ),
            )
        except Exception as error:
            if "UNIQUE" in str(error):
                raise ApiProblem(409, "exists", "That source version already exists.") from error
            raise
        row = connection.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
    return _source_meta(row)


def get_source(db: Database, source_id: str) -> dict:
    with db.connection() as connection:
        connection.execute("BEGIN")
        row = connection.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
        if (row and is_private_case(connection, row["blueprint_id"])
                and any(item["subject_kind"] == "source" and item["subject_id"] == source_id
                        for item in withdrawn_subjects(connection, row["blueprint_id"]))):
            raise ApiProblem(409, "case_changed", "This private source is no longer available.")
    if row is None:
        raise ApiProblem(404, "not_found", "That source does not exist.")
    return {**_source_meta(row), "text": row["source_text"]}


def withdrawn_subjects(connection, blueprint_id: str) -> list[dict]:
    """What the withdrawal record currently withdraws in this blueprint (W3c).

    The newest row of each subject decides: a withdraw stands until a later
    reinstatement names it. The record is append-only, so this is a read of
    history, not of a flag that could be flipped in place.
    """
    rows = connection.execute(
        "SELECT w.id, w.subject_kind, w.subject_id, w.action, w.reason, w.actor, "
        "w.recorded_at FROM withdrawals w WHERE w.blueprint_id=? AND w.rowid = ("
        "SELECT MAX(x.rowid) FROM withdrawals x WHERE x.blueprint_id=w.blueprint_id "
        "AND x.subject_kind=w.subject_kind AND x.subject_id=w.subject_id) "
        "AND w.action='withdraw' ORDER BY w.subject_kind, w.subject_id",
        (blueprint_id,),
    ).fetchall()
    return [
        {
            "withdrawal_id": row["id"],
            "subject_kind": row["subject_kind"],
            "subject_id": row["subject_id"],
            "reason": row["reason"],
            "actor": row["actor"],
            "recorded_at": row["recorded_at"],
        }
        for row in rows
    ]


def _refuse_if_withdrawn(connection, blueprint_id: str, kind: str, identifier: str) -> None:
    for item in withdrawn_subjects(connection, blueprint_id):
        if item["subject_kind"] == kind and item["subject_id"] == identifier:
            raise ApiProblem(
                409,
                "withdrawn",
                f"That {kind.replace('_', ' ')} was withdrawn ({item['reason']}). Reinstate the "
                "withdrawal first; marking it shareable does not undo it.",
            )


def _refuse_uncleared_import(connection, row) -> None:
    """DATA-2: a whole-file clearance needs every header column reviewed.

    Marking the raw file of a mixed-scope import shareable would authorize the columns the
    operator held back; marking a projection shareable is only honoured while it is current.
    """
    from .imports.mapping import Mapping
    from .imports.projection import (
        PROJECTION_TYPE,
        header_of,
        projection_standing,
    )

    if row["source_type"] == PROJECTION_TYPE:
        standing = projection_standing(connection, row)
        if not standing["current"]:
            raise ApiProblem(
                409,
                "projection_stale",
                f"That projection no longer matches its raw source ({standing['reason']}); "
                "review the columns again by importing the current file.",
            )
        return
    imported = connection.execute(
        "SELECT mapping_json FROM imports WHERE source_id=?", (row["id"],)
    ).fetchone()
    if imported is None:
        return
    mapping = Mapping.from_mapping_json(json.loads(imported["mapping_json"]))
    header = header_of(row["source_text"], mapping.delimiter)
    if mapping.share_scope(header) != "shareable":
        held = [name for name in header if mapping.column_scopes.get(name) != "shareable"]
        raise ApiProblem(
            409,
            "columns_not_reviewed",
            "Every column of an imported file must be reviewed as shareable before the whole "
            "file is; share its reviewed-columns projection instead. Not cleared: "
            + ", ".join(held)
            + ".",
            {"unreviewed_columns": held},
        )


def set_source_share(db: Database, source_id: str, share_scope: str) -> dict:
    """Permission is withdrawable on an existing immutable version.

    The schema trigger deliberately guards text and identity fields but not
    share_scope, so this update cannot rewrite the source bytes.
    """
    if share_scope not in {"private", "shareable"}:
        raise ApiProblem(422, "invalid_scope", "Choose private or shareable.")
    with db.write() as connection:
        row = connection.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That source does not exist.")
        if share_scope == "shareable":
            require_outward(connection, row["blueprint_id"])
            _refuse_if_withdrawn(connection, row["blueprint_id"], "source", source_id)
            _refuse_uncleared_import(connection, row)
        connection.execute(
            "UPDATE sources SET share_scope=? WHERE id=?", (share_scope, source_id)
        )
        updated = connection.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
    return _source_meta(updated)


def list_sources(db: Database, blueprint_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM sources WHERE blueprint_id=? ORDER BY rowid DESC",
            (blueprint_id,),
        ).fetchall()
    return {"items": [_source_meta(row) for row in rows]}


def add_field_log(db: Database, branch_id: str, payload: dict) -> dict:
    with db.write() as connection:
        branch = connection.execute(
            "SELECT blueprint_id,rev FROM branches WHERE id=?", (branch_id,)
        ).fetchone()
        if branch is None:
            raise ApiProblem(404, "not_found", "That branch does not exist.")
        revision = payload.get("base_rev", branch["rev"])
        if revision != branch["rev"]:
            raise ApiProblem(
                409,
                "revision_conflict",
                f"The branch is at revision {branch['rev']}, not {revision}.",
            )
        log_id = payload.get("id") or _new("log")
        try:
            connection.execute(
                """INSERT INTO field_logs(id,blueprint_id,branch_id,branch_rev,node_id,input_key,
                                          source_id,observed_at,contact_role,question_id,source_type,
                                          sample_scope,observation,value_text,unit,numerator,
                                          denominator,verdict,share_scope)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    log_id,
                    branch["blueprint_id"],
                    branch_id,
                    revision,
                    payload["node_id"],
                    payload.get("input_key"),
                    payload.get("source_id"),
                    payload["observed_at"],
                    payload.get("contact_role"),
                    payload.get("question_id"),
                    payload["source_type"],
                    payload["sample_scope"],
                    payload["observation"],
                    payload.get("value_text"),
                    payload.get("unit"),
                    payload.get("numerator"),
                    payload.get("denominator"),
                    payload["verdict"],
                    payload.get("share_scope", "private"),
                ),
            )
        except Exception as error:
            text = str(error)
            if "field log requires a current node" in text:
                raise ApiProblem(
                    422,
                    "stale_anchor",
                    "That card is not in the branch at this revision. Save the graph, then log.",
                ) from error
            if "FOREIGN KEY" in text:
                raise ApiProblem(422, "invalid_reference", "The source or branch is not in this notebook.") from error
            if "CHECK constraint failed" in text:
                if "numerator" in text:
                    raise ApiProblem(
                        422,
                        "invalid_ratio",
                        "The numerator must not exceed the denominator.",
                    ) from error
                if "value_text" in text:
                    raise ApiProblem(
                        422,
                        "invalid_value",
                        "A recorded value needs a unit.",
                    ) from error
                raise ApiProblem(
                    422,
                    "validation_error",
                    "That observation does not satisfy the Field Log rules.",
                ) from error
            raise
        row = connection.execute("SELECT * FROM field_logs WHERE id=?", (log_id,)).fetchone()
    return _log(row)


def list_field_logs(db: Database, branch_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM field_logs WHERE branch_id=? ORDER BY rowid DESC", (branch_id,)
        ).fetchall()
    return {"items": [_log(row) for row in rows]}


def set_log_share(db: Database, log_id: str, share_scope: str) -> dict:
    if share_scope not in {"private", "shareable"}:
        raise ApiProblem(422, "invalid_scope", "Choose private or shareable.")
    with db.write() as connection:
        row = connection.execute("SELECT * FROM field_logs WHERE id=?", (log_id,)).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That observation does not exist.")
        if share_scope == "shareable":
            _refuse_if_withdrawn(connection, row["blueprint_id"], "field_log", log_id)
        connection.execute(
            "UPDATE field_logs SET share_scope=? WHERE id=?", (share_scope, log_id)
        )
        updated = connection.execute(
            "SELECT * FROM field_logs WHERE id=?", (log_id,)
        ).fetchone()
    return _log(updated)


def set_log_verdict(db: Database, log_id: str, verdict: str) -> dict:
    """Supports, Contradicts or Keep as context: the interpretation moves, the record stays."""
    if verdict not in {"supported", "contradicted", "unresolved"}:
        raise ApiProblem(422, "invalid_verdict", "Choose supported, contradicted or unresolved.")
    with db.write() as connection:
        row = connection.execute("SELECT * FROM field_logs WHERE id=?", (log_id,)).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That observation does not exist.")
        connection.execute("UPDATE field_logs SET verdict=? WHERE id=?", (verdict, log_id))
        updated = connection.execute(
            "SELECT * FROM field_logs WHERE id=?", (log_id,)
        ).fetchone()
    return _log(updated)


def delete_field_log(db: Database, log_id: str) -> None:
    with db.write() as connection:
        cursor = connection.execute("DELETE FROM field_logs WHERE id=?", (log_id,))
        if cursor.rowcount != 1:
            raise ApiProblem(404, "not_found", "That observation does not exist.")


def delete_drill_attempt(db: Database, branch_id: str, attempt_id: str) -> None:
    with db.write() as connection:
        cursor = connection.execute(
            "DELETE FROM drill_attempts WHERE id=? AND branch_id=?", (attempt_id, branch_id)
        )
        if cursor.rowcount != 1:
            raise ApiProblem(404, "not_found", "That attempt does not exist.")


def _drill(row) -> dict:
    return {
        "id": row["id"],
        "branch_id": row["branch_id"],
        "branch_rev": row["branch_rev"],
        "node_id": row["node_id"],
        "source_id": row["source_id"],
        "phase": row["phase"],
        "family": row["family"],
        "variant_id": row["variant_id"],
        "input_fingerprint": row["input_fingerprint"],
        "answers": json.loads(row["answers_json"]),
        "score": row["score"],
        "assisted": bool(row["assisted"]),
        # Handbook 8: confidence and explanation are recorded BEFORE the answer is
        # revealed, so a later reader can tell an earned answer from a guess.
        "confidence": row["confidence"],
        "practice_case_id": row["practice_case_id"],
        "explanation": row["explanation"],
        "created_at": row["created_at"],
    }


def add_drill_attempt(db: Database, branch_id: str, payload: dict) -> dict:
    with db.write() as connection:
        branch = connection.execute(
            "SELECT blueprint_id,rev FROM branches WHERE id=?", (branch_id,)
        ).fetchone()
        if branch is None:
            raise ApiProblem(404, "not_found", "That branch does not exist.")
        revision = payload["base_rev"]
        if revision != branch["rev"]:
            raise ApiProblem(
                409,
                "revision_conflict",
                f"The branch is at revision {branch['rev']}, not {revision}.",
            )
        attempt_id = payload.get("id") or _new("drill")
        try:
            connection.execute(
                """INSERT INTO drill_attempts(id,blueprint_id,branch_id,branch_rev,node_id,
                                              source_id,phase,family,variant_id,input_fingerprint,
                                              answers_json,score,assisted,confidence,
                                              practice_case_id,explanation)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    attempt_id,
                    branch["blueprint_id"],
                    branch_id,
                    revision,
                    payload["node_id"],
                    payload.get("source_id"),
                    payload["phase"],
                    payload["family"],
                    payload["variant_id"],
                    payload["input_fingerprint"],
                    json.dumps(payload["answers"], ensure_ascii=False),
                    payload["score"],
                    1 if payload.get("assisted") else 0,
                    payload.get("confidence"),
                    payload.get("practice_case_id"),
                    payload.get("explanation"),
                ),
            )
        except Exception as error:
            text = str(error)
            if "drill requires a current node" in text:
                raise ApiProblem(
                    422,
                    "stale_anchor",
                    "That card is not in the branch at this revision. Save the graph first.",
                ) from error
            if "FOREIGN KEY" in text:
                raise ApiProblem(422, "invalid_reference", "The source or branch is not here.") from error
            raise
        row = connection.execute(
            "SELECT * FROM drill_attempts WHERE id=?", (attempt_id,)
        ).fetchone()
    return _drill(row)


def list_drill_attempts(db: Database, branch_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM drill_attempts WHERE branch_id=? ORDER BY rowid DESC", (branch_id,)
        ).fetchall()
    return {"items": [_drill(row) for row in rows]}


#: Canonicalization policy of the run fingerprint. A run records the policy it was
#: fingerprinted under, and `_canonical_graph` keeps every earlier policy's
#: algorithm, so a stored run's digest can still be recomputed from its own
#: snapshots (`recompute_run_fingerprint`). Changing the algorithm means a new
#: policy id, never an edit in place.
#:   /2  positions removed, object keys sorted
#:   /3  /2 plus nodes and edges ordered by id (D-12): the collections are sets,
#:       so re-ordering them is not a different decision. Lists INSIDE a card
#:       (gates, candidates, exception register, offer options, scenarios, case
#:       sets) are sequences with meaning and are left in recorded order.
#:   /4  /3 canonicalization, and a serial run's verified digest also covers its
#:       sweep (R2-1). Runs under /2 and /3 never digested a sweep and are still
#:       re-derived under their own key set.
#:   /5  /4 keys but a new ordinary pair boundary and exact money ordering.
#:       Single-plan receipts have no paired arithmetic and remain on /4.
POLICY_VERSION = "axiom-run-policy/5"
PLAN_POLICY_VERSION = "axiom-run-policy/4"
FINGERPRINT_POLICIES = (*replay.ARCHIVED_COMPARISON_POLICIES, POLICY_VERSION)


def _policy_for(engine_version: str) -> str:
    return PLAN_POLICY_VERSION if engine_version in replay.PLAN_ENGINES else POLICY_VERSION


def _canonical_graph(graph_json: str, policy: str = POLICY_VERSION) -> str:
    """The semantic input: card positions and set order do not change the decision."""
    try:
        graph = json.loads(graph_json)
    except (TypeError, ValueError):
        return graph_json
    if not isinstance(graph, dict):
        return graph_json
    for node in graph.get("nodes", []) or []:
        if isinstance(node, dict):
            node.pop("position", None)
    if policy != "axiom-run-policy/2":

        def by_id(item) -> str:
            return str(item.get("id", "")) if isinstance(item, dict) else ""

        for key in ("nodes", "edges"):
            if isinstance(graph.get(key), list):
                graph[key] = sorted(graph[key], key=by_id)
    return json.dumps(graph, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def _run_fingerprint(
    engine_version: str,
    baseline_branch_id: str,
    baseline_graph: str,
    candidate_branch_id: str,
    candidate_graph: str,
    *,
    metric: str | None = None,
    contract: dict | None = None,
    evidence_manifest: list | None = None,
    case_set: list | None = None,
    policy: str | None = None,
) -> str:
    """A deterministic digest of exactly what was compared.

    Handbook 4: "Fingerprint the normalized values, units, gate identities,
    scope, authority and engine version." The two canonical graph payloads
    already carry the values, units, scopes and gate identities, so hashing them
    with the policy and engine version pins the arithmetic and the policy. The
    revisions stay on the row as provenance, but they are not part of the
    semantic identity: a re-save of the same inputs is the same comparison.
    """
    # Revisions identify *which* save was compared; the fingerprint is about the
    # semantic input, so a re-save or a dragged card does not fork the identity.
    # The contract, the evidence behind it and the case set are inputs to the
    # conclusion, not commentary: a different metric or a contradicting evidence
    # manifest was producing an identical fingerprint, so two runs that could
    # reach different verdicts looked like the same comparison. Handbook 4:
    # "Fingerprint ... scope, authority and engine version", and section 9 asks a
    # published decision to reference a frozen run.
    def canon(value) -> str:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

    if policy is None:
        policy = _policy_for(engine_version)
    parts = [
        policy,
        engine_version,
        metric or "",
        baseline_branch_id,
        _canonical_graph(baseline_graph, policy),
        candidate_branch_id,
        _canonical_graph(candidate_graph, policy),
        canon(contract) if contract is not None else "",
        canon(evidence_manifest) if evidence_manifest is not None else "",
        canon(case_set) if case_set is not None else "",
    ]
    return hashlib.sha256("\x1e".join(parts).encode("utf-8")).hexdigest()


SUPPORTED_CURRENCIES = ("CAD", "USD")
MAX_RUN_UNITS = 10_000
#: Keys in a contract or output that name a policy; an id this build does not
#: know cannot be replayed under, so it is refused instead of recorded.
POLICY_KEYS = ("policy_id", "policy_version", "projection_policy")


def _unsupported(code: str, field: str, message: str) -> ApiProblem:
    return ApiProblem(422, code, message, {"field": field})


def validate_run_request(
    engine_version: str,
    *,
    contract: dict | None = None,
    output: dict | None = None,
    case_set: list | None = None,
) -> None:
    """Refuse what the pinned runner cannot honestly stand behind (D-10).

    Handbook freeze exchange: "Reject unknown units and unsupported execution
    policy." Each refusal is a 422 whose message and `details.field` name the
    offending field, so a client can point at it. The caller never supplies a
    verification label; this only decides what may be recorded at all.
    """
    if engine_version not in replay.SUPPORTED_ENGINES:
        raise _unsupported(
            "unsupported_engine",
            "engine_version",
            f"engine_version {engine_version!r} is not supported; use one of "
            + ", ".join(sorted(replay.SUPPORTED_ENGINES))
            + ".",
        )
    for scope, body in (("contract", contract), ("output", output)):
        if not isinstance(body, dict):
            continue
        if "currency" in body and body["currency"] not in SUPPORTED_CURRENCIES:
            raise _unsupported(
                "unsupported_currency",
                f"{scope}.currency",
                f"{scope}.currency {body['currency']!r} is not supported; use "
                + " or ".join(SUPPORTED_CURRENCIES)
                + ".",
            )
        if "requested_units" in body and not _valid_units(body["requested_units"]):
            raise _unsupported(
                "unsupported_units",
                f"{scope}.requested_units",
                f"{scope}.requested_units must be a whole number from 0 to {MAX_RUN_UNITS}.",
            )
        # A historical comparison is selected only from a stored row. These
        # values are not proposals that a caller may put in a new run.
        for key in ("comparison_policy", "archive_v4", "archive_window_v5"):
            if key in body:
                raise _unsupported("unsupported_policy", f"{scope}.{key}",
                                   "Archive controls cannot be supplied for a new comparison.")
        for key in POLICY_KEYS:
            if key in body and body[key] != _policy_for(engine_version):
                raise _unsupported(
                    "unsupported_policy",
                    f"{scope}.{key}",
                    f"{scope}.{key} {body[key]!r} is not a policy this build can run; "
                    f"use {_policy_for(engine_version)}.",
                )
    for position, value in enumerate(case_set or []):
        if not _valid_units(value):
            raise _unsupported(
                "unsupported_units",
                f"case_set[{position}]",
                f"case_set[{position}] must be a whole number from 0 to {MAX_RUN_UNITS}.",
            )


def _valid_units(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_RUN_UNITS


def policy_identity(engine_version: str) -> dict:
    """What a run's fingerprint and verification are only valid under (D-09).

    The policy canonicalizes the inputs, the engine does the arithmetic and the
    runner replays it. A freeze records all three; the commit compares them with
    what the freeze started under, so a run cannot be stored under a policy other
    than the one its digest was computed with. Read at call time, never bound
    early, so a reload or a hot change is seen.
    """
    return {
        "policy_version": _policy_for(engine_version),
        "engine_version": engine_version,
        "runner": replay.RUNNER_VERSION,
    }


def _stored_graph(graph_json: str) -> dict:
    try:
        graph = json.loads(graph_json)
    except (TypeError, ValueError):
        return {}
    return graph if isinstance(graph, dict) else {}


def _first_card(graph: dict, family: str) -> dict | None:
    """The first card of a family in recorded order, as the client's `find` reads it."""
    for node in graph.get("nodes") or []:
        data = node.get("data") if isinstance(node, dict) else None
        if isinstance(data, dict) and data.get("family") == family:
            return data
    return None


def _has_split(graph_json: str) -> bool:
    return _first_card(_stored_graph(graph_json), "decision") is not None


def check_engine_matches_boards(
    engine_version: str, baseline_graph: str, candidate_graph: str
) -> None:
    """The engine a run names must be the one its boards need (version dispatch).

    A board with a split is a routed week: the serial comparison cannot read it
    and a routed replay cannot read a board without one. Refusing here gives a
    named 422 even when no runner is built, instead of a recorded `unverified`
    run that only looks settled.
    """
    if engine_version in replay.PLAN_ENGINES:
        version = replay.VERSION_BY_ENGINE[engine_version]
        if (json.loads(candidate_graph).get("schema_version") != version
                or json.loads(baseline_graph).get("schema_version") not in (version - 1, version)):
            raise _unsupported("engine_board_mismatch", "engine_version",
                               "Select the plan engine for these exact graph versions.")
        return
    if plan_boundary.is_plan(candidate_graph) or plan_boundary.is_plan(baseline_graph):
        raise _unsupported("engine_board_mismatch", "engine_version",
                           "Advanced plans require the matching versioned plan engine.")
    candidate_split = _has_split(candidate_graph)
    if engine_version == replay.ROUTED_ENGINE and not candidate_split:
        raise _unsupported(
            "engine_board_mismatch",
            "engine_version",
            f"{engine_version} freezes a board with a split; the candidate branch has none. "
            f"Freeze it under {replay.SERIAL_ENGINE}.",
        )
    if engine_version == replay.SERIAL_ENGINE and candidate_split:
        raise _unsupported(
            "engine_board_mismatch",
            "engine_version",
            f"{engine_version} cannot freeze a board with a split. "
            f"Freeze it under {replay.ROUTED_ENGINE}.",
        )
    if engine_version == replay.SERIAL_ENGINE and _has_split(baseline_graph):
        # Only the baseline has a split. Advising routed-week/1 would be a dead
        # end: it freezes a candidate WITH a split, and this candidate has none.
        raise _unsupported(
            "engine_board_mismatch",
            "engine_version",
            f"{engine_version} cannot freeze a pair whose baseline has a split. "
            f"The baseline branch has a split and the candidate has none; "
            f"{replay.ROUTED_ENGINE} needs the split on the candidate. "
            "Add the split to the candidate, or compare against a baseline without one.",
        )


def _term_whitespace() -> str:
    """The characters a free-text contract term is stripped of at either end.

    Python's `str.strip()` and JavaScript's `String.prototype.trim()` disagree
    (U+001C..U+001F and U+0085 are whitespace only to Python, U+FEFF only to
    JavaScript), so the two sides would read one cohort as blank and as named.
    Both now strip exactly this set: `TERM_WHITESPACE` in `web/src/domain/compare.ts`
    is the same list, and `api/tests/fixtures/term_normalization.json` pins the
    results for both (R1-17).
    """
    ranges = [
        (0x09, 0x0D),
        (0x1C, 0x20),
        (0x85, 0x85),
        (0xA0, 0xA0),
        (0x1680, 0x1680),
        (0x2000, 0x200A),
        (0x2028, 0x2029),
        (0x202F, 0x202F),
        (0x205F, 0x205F),
        (0x3000, 0x3000),
        (0xFEFF, 0xFEFF),
    ]
    return "".join(chr(code) for low, high in ranges for code in range(low, high + 1))


TERM_WHITESPACE = _term_whitespace()


def _text_term(value) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip(TERM_WHITESPACE)
    return text or None


def _number_term(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def resolve_run_terms(
    candidate_graph: str, *, metric: str, engine_version: str
) -> tuple[dict, list[int] | None] | None:
    """The comparison contract and case set, read from the stored candidate board.

    Handbook freeze steps 1 and 3 (D-09): the terms a run was evaluated on are
    facts about the saved board, so the server derives them instead of trusting a
    caller. These are the same terms `sideOf` reads for the screen: currency,
    perspective, the buyer deadline, cohort, unit of work, period, quality floor
    and the requested volume. The case set is the requested volume for a serial
    run and the class counts (standard, exception, missing) for a routed one.
    None when the board states no requested volume: there is nothing to resolve.
    """
    graph = _stored_graph(candidate_graph)
    if engine_version in replay.PLAN_ENGINES:
        plan_cells = plan_boundary.case_set(graph)
    demand = _first_card(graph, "demand")
    if demand is None or not _valid_units(demand.get("requestedUnits")):
        return None
    economics = _first_card(graph, "economics") or {}
    perspective = economics.get("perspective")
    terms = {
        "metric": metric,
        "currency": "USD" if economics.get("currency") == "USD" else "CAD",
        "perspective": "shop" if perspective is None else perspective,
        "buyer_max_days": _number_term(demand.get("buyerMaxDays")),
        "cohort": _text_term(demand.get("cohort")),
        "unit_of_work": _text_term(demand.get("unitOfWork")),
        "period": _text_term(demand.get("period")),
        "quality_floor": _text_term(demand.get("qualityFloor")),
        "requested_units": demand["requestedUnits"],
    }
    cases: list[int] | None = [demand["requestedUnits"]]
    if engine_version in replay.PLAN_ENGINES:
        return terms, plan_cells
    if engine_version == replay.ROUTED_ENGINE:
        decision = _first_card(graph, "decision") or {}
        observed = decision.get("observedCases")
        if isinstance(observed, list) and observed:
            counts = [
                sum(1 for item in observed if isinstance(item, dict) and item.get("route") == "standard"),
                sum(1 for item in observed if isinstance(item, dict) and item.get("route") == "exception"),
                sum(1 for item in observed if isinstance(item, dict) and item.get("route") == "unknown"),
            ]
        else:
            counts = [
                decision.get("standardCases"),
                decision.get("exceptionCases"),
                decision.get("missingCases") or 0,
            ]
        cases = counts if all(_valid_units(count) for count in counts) else None
    return terms, cases


def resolve_contract_and_cases(
    candidate_graph: str,
    *,
    metric: str,
    engine_version: str,
    contract: dict | None,
    case_set: list | None,
) -> tuple[dict | None, list | None, str]:
    """Merge what the caller sent with what the board says, refusing a disagreement.

    The server's value always wins and a caller that sent a different one is told
    so (422 `contract_mismatch` / `case_set_mismatch`, `details.field` names it).
    Keys the server does not resolve (a caller's notes, the displayed
    `comparable`/`reasons`) are kept as supplied. Returns the third element
    `server` when terms were resolved and `caller_supplied` when the board states
    no requested volume, so a stored run says which one it is.
    """
    resolved = resolve_run_terms(candidate_graph, metric=metric, engine_version=engine_version)
    if resolved is None:
        return contract, case_set, "caller_supplied"
    terms, cases = resolved
    if engine_version in replay.PLAN_ENGINES and set(contract or {}) - set(terms) - {"plan_scope_sha256"}:
        raise _unsupported("contract_mismatch", "contract", "No caller-provided plan terms are accepted.")
    for key, value in terms.items():
        if contract is not None and key in contract and contract[key] != value:
            raise ApiProblem(
                422,
                "contract_mismatch",
                f"contract.{key} {contract[key]!r} disagrees with the saved board ({value!r}); "
                "the server resolves the contract from the board.",
                {"field": f"contract.{key}", "resolved": value},
            )
    if cases is not None and case_set is not None and list(case_set) != cases:
        raise ApiProblem(
            422,
            "case_set_mismatch",
            f"case_set {list(case_set)!r} disagrees with the saved board ({cases!r}); "
            "the server resolves the case set from the board.",
            {"field": "case_set", "resolved": cases},
        )
    merged = {**(contract or {}), **terms}
    return merged, (cases if cases is not None else case_set), "server"


def recompute_run_fingerprint(row) -> str | None:
    """Re-derive a stored run's fingerprint from its own snapshots and policy.

    None when the run predates snapshots or names a policy this build does not
    know, so a caller can say "cannot be checked" instead of "differs".
    """
    policy = row["policy_version"]
    if (
        policy not in FINGERPRINT_POLICIES
        or not row["baseline_snapshot_json"]
        or not row["candidate_snapshot_json"]
    ):
        return None
    return _run_fingerprint(
        row["engine_version"],
        row["baseline_branch_id"],
        row["baseline_snapshot_json"],
        row["candidate_branch_id"],
        row["candidate_snapshot_json"],
        metric=row["metric"],
        contract=_json_or_none(row["contract_json"]),
        evidence_manifest=_json_or_none(row["evidence_manifest_json"]),
        case_set=_json_or_none(row["case_set_json"]),
        policy=policy,
    )


def _retry_fingerprint_ok(row, expected: str | None) -> bool:
    """A retry may carry the fingerprint of the run's own policy or the current one.

    A client that previewed before a policy change and retries after it holds the
    old digest; one that previews again holds the new digest of the same stored
    inputs. Both name the run that exists.
    """
    if not expected or row["input_fingerprint"] == expected:
        return True
    return expected == _run_fingerprint(
        row["engine_version"],
        row["baseline_branch_id"],
        row["baseline_snapshot_json"] or "{}",
        row["candidate_branch_id"],
        row["candidate_snapshot_json"] or "{}",
        metric=row["metric"],
        contract=_json_or_none(row["contract_json"]),
        evidence_manifest=_json_or_none(row["evidence_manifest_json"]),
        case_set=_json_or_none(row["case_set_json"]),
    )


def _revisions_for(
    connection,
    blueprint_id: str,
    baseline_branch_id: str,
    baseline_rev: int,
    candidate_branch_id: str,
    candidate_rev: int,
) -> tuple[str, str]:
    """Both canonical graphs, or a conflict naming the revision that moved.

    One helper for the freeze and its preview, so a rehearsal cannot resolve a
    different pair than the write it previews.
    """
    branches = connection.execute(
        "SELECT id,rev,graph_json FROM branches WHERE blueprint_id=? AND id IN (?,?)",
        (blueprint_id, baseline_branch_id, candidate_branch_id),
    ).fetchall()
    revisions = {row["id"]: row["rev"] for row in branches}
    graphs = {row["id"]: row["graph_json"] for row in branches}
    for branch_id, expected in (
        (baseline_branch_id, baseline_rev),
        (candidate_branch_id, candidate_rev),
    ):
        if branch_id not in revisions:
            raise ApiProblem(404, "not_found", "That branch is not in this notebook.")
        if revisions[branch_id] != expected:
            raise ApiProblem(
                409,
                "revision_conflict",
                f"Branch {branch_id} is at revision {revisions[branch_id]}, not {expected}. "
                "Recompute the comparison before freezing it.",
            )
    return graphs[baseline_branch_id], graphs[candidate_branch_id]


def _recorded_manifest_status(row) -> str | None:
    return ((_json_or_none(row["verification_json"]) or {}).get("evidence_manifest") or {}).get(
        "status"
    )


def _same_manifest(row, evidence_manifest: list | None) -> bool:
    """Whether a retry names the evidence the recorded run was resolved from.

    A resolved run stores the SERVER's list, not the caller's, so a retry is the
    same request when every pin it sends still describes the stored record and it
    names the same sources and field logs. An older-shape run stores the caller's
    list verbatim and is compared as before.
    """
    stored = _json_or_none(row["evidence_manifest_json"])
    if _recorded_manifest_status(row) != evidence.RESOLVED:
        return stored == evidence_manifest
    kind, entries = evidence.parse_manifest(evidence_manifest)
    if kind != "typed":
        return False
    return evidence.pins_match(stored or [], entries)


def _resolve_evidence(
    connection,
    blueprint_id: str,
    evidence_manifest: list | None,
    baseline_graph: str,
    candidate_graph: str,
) -> tuple[str, list | None, dict]:
    """The manifest as the server stands behind it: (kind, list to hash and store, summary).

    `typed`: the server-resolved records. `legacy`: the caller's untouched list,
    which nothing resolves, so the summary says so. `absent`: no claim was made.
    """
    kind, parsed = evidence.parse_manifest(evidence_manifest)
    if kind == "typed":
        resolved = evidence.resolve_manifest(
            connection,
            blueprint_id,
            parsed,
            _stored_graph(candidate_graph),
            _stored_graph(baseline_graph),
        )
        return kind, resolved, evidence.manifest_summary(resolved)
    if kind == "legacy":
        return (
            kind,
            evidence_manifest,
            {
                "status": evidence.UNVERIFIED_LEGACY,
                "reason": "the manifest is in an older free-form shape; the server cannot resolve "
                "it against its records, so it is stored as submitted and the run cannot be "
                "verified on its strength",
            },
        )
    return kind, None, {"status": evidence.NOT_SUPPLIED}


def _same_request(
    row,
    engine_version: str,
    metric: str,
    contract: dict | None,
    evidence_manifest: list | None,
    case_set: list | None,
    *,
    baseline_branch_id: str,
    baseline_rev: int,
    candidate_branch_id: str,
    candidate_rev: int,
    output: dict,
) -> bool:
    """Whether a retry is the same request, not merely the same metric.

    Handbook §2: "A different body with that key is a conflict." The pair and
    the semantic output are part of the body; comparing only the contract let a
    reversed pair with the same key return the first run.
    """
    if (
        row["baseline_branch_id"] != baseline_branch_id
        or row["baseline_rev"] != baseline_rev
        or row["candidate_branch_id"] != candidate_branch_id
        or row["candidate_rev"] != candidate_rev
    ):
        return False
    if replay.semantic_output(
        json.loads(row["output_json"]), engine_version, row["policy_version"]
    ) != replay.semantic_output(output, engine_version, row["policy_version"]):
        return False
    if row["engine_version"] != engine_version or row["metric"] != metric:
        return False
    if not _same_manifest(row, evidence_manifest):
        return False
    stored_contract = _json_or_none(row["contract_json"])
    stored_cases = _json_or_none(row["case_set_json"])
    if (_json_or_none(row["verification_json"]) or {}).get("contract_resolution") == "server":
        # The server filled in what the board states, so a retry that left a term
        # out is the same request; one that states a different value is not.
        contract_ok = contract is None or (
            isinstance(stored_contract, dict)
            and all(key in stored_contract and stored_contract[key] == value for key, value in contract.items())
        )
        return contract_ok and (case_set is None or stored_cases == case_set)
    return stored_contract == contract and stored_cases == case_set


def preview_decision_run(
    db: Database,
    blueprint_id: str,
    *,
    baseline_branch_id: str,
    baseline_rev: int,
    candidate_branch_id: str,
    candidate_rev: int,
    metric: str,
    engine_version: str,
    contract: dict | None = None,
    evidence_manifest: list | None = None,
    case_set: list | None = None,
) -> dict:
    """The read-only half of a freeze (handbook M1.3).

    It resolves both canonical snapshots and the input fingerprint without
    writing. A client renders the comparison from THESE snapshots and sends the
    fingerprint back; the freeze recomputes it, so a tab that displayed an older
    revision cannot record output against a newer baseline.
    """
    validate_run_request(engine_version, contract=contract, case_set=case_set)
    evidence.parse_manifest(evidence_manifest)  # a malformed manifest is a 422 before any read
    with db.connection() as connection:
        # One consistent read: both boards and every evidence record the manifest
        # names are resolved from the same snapshot of the file.
        connection.execute("BEGIN")
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        baseline_graph, candidate_graph = _revisions_for(
            connection,
            blueprint_id,
            baseline_branch_id,
            baseline_rev,
            candidate_branch_id,
            candidate_rev,
        )
        manifest_kind, manifest, manifest_check = _resolve_evidence(
            connection, blueprint_id, evidence_manifest, baseline_graph, candidate_graph
        )
        if engine_version in replay.PLAN_ENGINES:
            pair = plan_boundary.Pair(blueprint_id, baseline_branch_id, baseline_rev,
                                      candidate_branch_id, candidate_rev)
            contract = pair.checked_contract(connection, metric, manifest_kind, contract)
    check_engine_matches_boards(engine_version, baseline_graph, candidate_graph)
    contract, case_set, resolution = resolve_contract_and_cases(
        candidate_graph,
        metric=metric,
        engine_version=engine_version,
        contract=contract,
        case_set=case_set,
    )
    fingerprint = _run_fingerprint(
        engine_version,
        baseline_branch_id,
        baseline_graph,
        candidate_branch_id,
        candidate_graph,
        metric=metric,
        contract=contract,
        evidence_manifest=manifest,
        case_set=case_set,
    )
    return {
        "input_fingerprint": fingerprint,
        # What the server resolved from the manifest (the records the fingerprint
        # covers), so a client can pin exactly these on the freeze.
        "evidence_manifest": manifest,
        "evidence_check": manifest_check,
        "policy_version": _policy_for(engine_version),
        "policy_identity": policy_identity(engine_version),
        "engine_version": engine_version,
        # What the server resolved from the saved board, so the screen can show
        # the contract and case set the run will actually be frozen on.
        "contract": contract,
        "case_set": case_set,
        "contract_resolution": resolution,
        "baseline": {
            "branch_id": baseline_branch_id,
            "rev": baseline_rev,
            "graph": json.loads(baseline_graph),
        },
        "candidate": {
            "branch_id": candidate_branch_id,
            "rev": candidate_rev,
            "graph": json.loads(candidate_graph),
        },
    }


def _verify_or_refuse(
    baseline_graph: str,
    candidate_graph: str,
    output: dict,
    engine_version: str,
    policy: str | None = None,
    recorded_runner: str | None = None,
) -> tuple[str, dict]:
    """Verify, mapping runner failure to the right HTTP problem (D-11).

    404 missing resource and 409 revision conflict are raised by the callers;
    here: unsupported input is 422, a temporary runner failure is 503
    `replay_unavailable` and persists nothing. The same request key can be
    retried; no unverified row exists to be mistaken for the answer.
    """
    try:
        return replay.verify(
            baseline_graph=baseline_graph,
            candidate_graph=candidate_graph,
            output=output,
            engine_version=engine_version,
            policy=policy,
            recorded_runner=recorded_runner,
        )
    except replay.ReplayUnsupported as problem:
        raise ApiProblem(
            422,
            "replay_unsupported_format",
            f"This comparison cannot be replayed: {problem}",
        ) from problem
    except replay.ReplayStaleArtifact as problem:
        raise ApiProblem(
            503,
            "replay_unavailable",
            "The local replay artifact is out of date, so nothing was saved as verified "
            f"({problem}). Rebuild it, then retry the same request.",
            {
                "retryable": False,
                "reason": str(problem)[:300],
                "artifact_version": problem.found,
                "expected_version": problem.expected,
            },
        ) from problem
    except replay.ReplayProblem as problem:
        raise ApiProblem(
            503,
            "replay_unavailable",
            "The local replay runner is unavailable right now, so nothing was saved as "
            f"verified ({problem}). Retry the same request in a moment; the request key "
            "makes the retry safe.",
            {"retryable": True, "reason": str(problem)[:300]},
        ) from problem


def _recheck_evidence(
    connection,
    blueprint_id: str,
    evidence_manifest: list,
    baseline_graph: str,
    candidate_graph: str,
    resolved: list,
) -> None:
    """Re-resolve the manifest on the write connection and refuse if anything moved."""
    again = evidence.resolve_manifest(
        connection,
        blueprint_id,
        evidence.parse_manifest(evidence_manifest)[1],
        _stored_graph(candidate_graph),
        _stored_graph(baseline_graph),
    )
    if evidence.manifest_digest(again) == evidence.manifest_digest(resolved):
        return
    before = {evidence.card_key(item): item for item in resolved}
    changes = [
        {"kind": item["kind"], "id": item["id"], "was": before.get(evidence.card_key(item)), "now": item}
        for item in again
        if before.get(evidence.card_key(item)) != item
    ]
    raise ApiProblem(
        409,
        "evidence_stale",
        "The evidence changed while the run was being verified ("
        + ", ".join(f"{change['kind']} {change['id']}" for change in changes)
        + "). Recompute the comparison, then freeze the new result.",
        {"changes": changes},
    )


def create_decision_run(
    db: Database,
    blueprint_id: str,
    *,
    baseline_branch_id: str,
    baseline_rev: int,
    candidate_branch_id: str,
    candidate_rev: int,
    metric: str,
    engine_version: str,
    output: dict,
    contract: dict | None = None,
    evidence_manifest: list | None = None,
    case_set: list | None = None,
    expected_input_fingerprint: str | None = None,
    expected_policy_version: str | None = None,
    request_key: str | None = None,
    legacy_unchecked: bool = False,
) -> dict:
    """Freeze one comparison: both revisions must still be the stored ones.

    The stored graphs are copied into the run in the same transaction, so a
    later save cannot rewrite what this run published.

    D-02: `expected_input_fingerprint` is required. A freeze without it would skip
    the stale-input check without saying so, so omitting it is a 422
    `fingerprint_required` unless the caller declares `legacy_unchecked`, a client
    written before the fingerprint existed; the run then records
    `stale_check: unchecked` in its verification, so the gap is a stored fact.
    """
    validate_run_request(
        engine_version, contract=contract, output=output, case_set=case_set
    )
    if engine_version in replay.PLAN_ENGINES and (legacy_unchecked or expected_policy_version is None):
        raise _unsupported("plan_policy_required", "expected_policy_version",
                           "A plan must be previewed and frozen against its current policy and fingerprint.")
    if expected_input_fingerprint is None and not legacy_unchecked:
        raise _unsupported(
            "fingerprint_required",
            "expected_input_fingerprint",
            "expected_input_fingerprint is required: preview the comparison, then freeze it with "
            "the fingerprint the preview returned. A legacy client that cannot supply one must "
            "say so with legacy_unchecked, and the run records that its stale check was skipped.",
        )
    # 0. A retry is answered before anything else. Handbook §2: "A timeout after
    #    commit must return the original record on retry with the same request
    #    key." A later save must not turn the retry into a revision conflict;
    #    only a different body under the same key is a conflict.
    if request_key:
        with db.connection() as connection:
            connection.execute("BEGIN")
            existing = connection.execute(
                "SELECT * FROM decision_runs WHERE blueprint_id=? AND request_key=?",
                (blueprint_id, request_key),
            ).fetchone()
            if existing is not None:
                plan_boundary.require_current(connection, existing)
        if existing is not None:
            if not _retry_fingerprint_ok(existing, expected_input_fingerprint):
                raise ApiProblem(
                    409,
                    "idempotency_conflict",
                    "That request key already froze a different comparison. Use a new key.",
                )
            if not _same_request(
                existing,
                engine_version,
                metric,
                contract,
                evidence_manifest,
                case_set,
                baseline_branch_id=baseline_branch_id,
                baseline_rev=baseline_rev,
                candidate_branch_id=candidate_branch_id,
                candidate_rev=candidate_rev,
                output=output,
            ):
                raise ApiProblem(
                    409,
                    "idempotency_conflict",
                    "That request key already froze a different request. Use a new key.",
                )
            return _run(existing)

    # 1. Resolve the pair and verify OUTSIDE any write transaction. The replay
    #    spawns a local process (up to 20 s); holding BEGIN IMMEDIATE across it
    #    made every concurrent save wait past the 5 s busy timeout and fail.
    with db.connection() as connection:
        # One consistent read of both boards and of every evidence record the
        # manifest names (handbook freeze step 1).
        connection.execute("BEGIN")
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        baseline_graph, candidate_graph = _revisions_for(
            connection,
            blueprint_id,
            baseline_branch_id,
            baseline_rev,
            candidate_branch_id,
            candidate_rev,
        )
        manifest_kind, manifest, manifest_check = _resolve_evidence(
            connection, blueprint_id, evidence_manifest, baseline_graph, candidate_graph
        )
        if engine_version in replay.PLAN_ENGINES:
            pair = plan_boundary.Pair(blueprint_id, baseline_branch_id, baseline_rev,
                                      candidate_branch_id, candidate_rev)
            contract = pair.checked_contract(connection, metric, manifest_kind, contract)
    check_engine_matches_boards(engine_version, baseline_graph, candidate_graph)
    # The contract and case set are facts about the saved board; resolve them here
    # so what is fingerprinted and stored is never merely what a caller claimed.
    contract, case_set, resolution = resolve_contract_and_cases(
        candidate_graph,
        metric=metric,
        engine_version=engine_version,
        contract=contract,
        case_set=case_set,
    )
    # The identity this freeze starts under; checked again where the row is written.
    started_under = policy_identity(engine_version)
    if expected_policy_version is not None and expected_policy_version != started_under["policy_version"]:
        raise ApiProblem(
            409,
            "policy_mismatch",
            f"The comparison was previewed under {expected_policy_version}, but this server runs "
            f"{started_under['policy_version']}. Preview again before freezing.",
            {"expected": expected_policy_version, "current": started_under["policy_version"]},
        )
    fingerprint = _run_fingerprint(
        engine_version,
        baseline_branch_id,
        baseline_graph,
        candidate_branch_id,
        candidate_graph,
        metric=metric,
        contract=contract,
        evidence_manifest=manifest,
        case_set=case_set,
        policy=started_under["policy_version"],
    )
    if expected_input_fingerprint is not None and expected_input_fingerprint != fingerprint:
        raise ApiProblem(
            409,
            "stale_comparison",
            "The saved inputs changed since this comparison was displayed. "
            "Recompute, then freeze the new result.",
        )
    # The label is computed here, never accepted from the caller. A missing
    # runner is recorded as unavailable; a disagreement is kept as mismatch.
    verification_status, verification = _verify_or_refuse(
        baseline_graph,
        candidate_graph,
        output,
        engine_version,
        started_under["policy_version"],
    )
    if engine_version in replay.PLAN_ENGINES and (
        verification_status != "verified" or output.get("plan", {}).get("case_set") != case_set
    ):
        raise _unsupported("plan_replay_mismatch", "output", "The saved plan does not reproduce this result.")
    if manifest_kind in ("legacy", "absent") and verification_status == "verified":
        # A manifest the server cannot resolve (or one never sent, as an older
        # client does) is a caller's claim: the arithmetic
        # may agree, but the evidence behind it is not something the server stands
        # behind, so the run is not labelled verified on that strength.
        verification_status = "historical_unverified"
        verification = {**verification, "status": "unverified_manifest"}
    verification = {
        **verification,
        "policy_version": started_under["policy_version"],
        "contract_resolution": resolution,
        "stale_check": "checked" if expected_input_fingerprint is not None else "unchecked",
        "evidence_manifest": manifest_check,
    }

    # 2. Short write transaction: retry lookup, a fresh revision check against
    #    the verified pair, then one insert. If a branch moved while the replay
    #    ran, the freeze is refused and the caller recomputes.
    run_id = _new("run")
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        if request_key:
            existing = connection.execute(
                "SELECT * FROM decision_runs WHERE blueprint_id=? AND request_key=?",
                (blueprint_id, request_key),
            ).fetchone()
            if existing is not None:
                plan_boundary.require_current(connection, existing)
                if not _retry_fingerprint_ok(existing, expected_input_fingerprint):
                    raise ApiProblem(
                        409,
                        "idempotency_conflict",
                        "That request key already froze a different comparison. Use a new key.",
                    )
                if not _same_request(
                    existing,
                    engine_version,
                    metric,
                    contract,
                    evidence_manifest,
                    case_set,
                    baseline_branch_id=baseline_branch_id,
                    baseline_rev=baseline_rev,
                    candidate_branch_id=candidate_branch_id,
                    candidate_rev=candidate_rev,
                    output=output,
                ):
                    raise ApiProblem(
                        409,
                        "idempotency_conflict",
                        "That request key already froze a different request. Use a new key.",
                    )
                return _run(existing)
        current_baseline, current_candidate = _revisions_for(
            connection,
            blueprint_id,
            baseline_branch_id,
            baseline_rev,
            candidate_branch_id,
            candidate_rev,
        )
        if (current_baseline, current_candidate) != (baseline_graph, candidate_graph):
            raise ApiProblem(
                409,
                "revision_conflict",
                "A compared branch changed while the run was being verified. "
                "Recompute the comparison before freezing it.",
            )
        if engine_version in replay.PLAN_ENGINES:
            if pair.scope(connection) != contract["plan_scope_sha256"]:
                raise plan_boundary.stale()
            plan_boundary.require_build(verification)
        if manifest_kind == "typed":
            # Freeze step 3: the evidence is rechecked here, in the transaction that
            # writes the row. A source version added or a field log edited while the
            # runner ran is refused by name instead of being stored as verified.
            _recheck_evidence(
                connection,
                blueprint_id,
                evidence_manifest,
                current_baseline,
                current_candidate,
                manifest,
            )
        # Policy identity at commit (D-09). The graphs are unchanged, so the only
        # way the digest could now differ is a different policy, engine or runner
        # than the freeze started under; the row records that policy, so a run
        # must never be stored under one that did not produce its fingerprint.
        policy_moved = policy_identity(engine_version) != started_under or fingerprint != _run_fingerprint(
            engine_version,
            baseline_branch_id,
            current_baseline,
            candidate_branch_id,
            current_candidate,
            metric=metric,
            contract=contract,
            evidence_manifest=manifest,
            case_set=case_set,
            policy=_policy_for(engine_version),
        )
        if policy_moved:
            raise ApiProblem(
                409,
                "policy_mismatch",
                "The run policy changed while the run was being verified. "
                "Preview again before freezing it.",
                {"started_under": started_under, "current": policy_identity(engine_version)},
            )
        connection.execute(
            """INSERT INTO decision_runs(id,blueprint_id,baseline_branch_id,baseline_rev,
                                         candidate_branch_id,candidate_rev,metric,engine_version,
                                         output_json,baseline_snapshot_json,candidate_snapshot_json,
                                         contract_json,evidence_manifest_json,case_set_json,
                                         input_fingerprint,policy_version,request_key,
                                         verification_status,verification_json)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                run_id,
                blueprint_id,
                baseline_branch_id,
                baseline_rev,
                candidate_branch_id,
                candidate_rev,
                metric,
                engine_version,
                _encoded(output),
                baseline_graph,
                candidate_graph,
                _encoded(contract) if contract is not None else None,
                _encoded(manifest) if manifest is not None else None,
                _encoded(case_set) if case_set is not None else None,
                fingerprint,
                started_under["policy_version"],
                request_key,
                verification_status,
                _encoded(verification),
            ),
        )
        row = connection.execute(
            "SELECT * FROM decision_runs WHERE id=?", (run_id,)
        ).fetchone()
    return _run(row)


def replay_decision_run(db: Database, run_id: str) -> dict:
    """Re-check a recorded run against its own snapshots (handbook M1.3).

    The output is never rewritten: only the verification label and its evidence
    change, so a disagreement after a restart stays visible instead of silently
    promoting the run.
    """
    # Read the recorded inputs, replay outside any write transaction, then write
    # only the label. Holding the write lock across the runner blocked saves.
    with db.connection() as connection:
        connection.execute("BEGIN")
        row = connection.execute(
            "SELECT * FROM decision_runs WHERE id=?", (run_id,)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That frozen run does not exist.")
        if not row["baseline_snapshot_json"] or not row["candidate_snapshot_json"]:
            raise ApiProblem(
                409,
                "not_replayable",
                "This historical run did not store both snapshots, so it cannot be replayed.",
            )
        plan_boundary.require_current(connection, row, for_recheck=True)
        output = json.loads(row["output_json"])
    # R4-1: a recheck is asked to RE-derive the answer. With no runner built there
    # is nothing to re-derive, so it refuses with 503 and writes nothing, exactly
    # like a stale artifact (R3-1); it must never turn a verified run into
    # `historical_unverified`. (At freeze an absent runner is a recorded fact; that
    # path is `create_decision_run`, not this one.)
    if replay.SUPPORTED_ENGINES.get(row["engine_version"], False) and not replay.available():
        raise ApiProblem(
            503,
            "replay_unavailable",
            "No local replay runner is built, so the run was not rechecked and its "
            "recorded status is unchanged. Build it, then retry.",
            {"retryable": False, "reason": "no local replay runner is built"},
        )
    # A temporary runner failure refuses with 503 BEFORE the write below, so a
    # verified run is never downgraded because the runner happened to time out.
    recorded_runner = (_json_or_none(row["verification_json"]) or {}).get("runner")
    status, evidence = _verify_or_refuse(
        row["baseline_snapshot_json"],
        row["candidate_snapshot_json"],
        output,
        row["engine_version"],
        row["policy_version"],
        recorded_runner=recorded_runner,
    )
    if row["engine_version"] in replay.PLAN_ENGINES:
        if status != "verified" or recompute_run_fingerprint(row) != row["input_fingerprint"]:
            raise plan_boundary.stale()
        with db.connection() as tx:
            tx.execute("BEGIN")
            plan_boundary.require_current(tx, row, for_recheck=True)
            plan_boundary.require_build(evidence)
            if recorded_runner == replay.RUNNER_V7:
                # Compare old plan snapshots with the current engine. Keep both
                # the /7 stamp and its original verification history untouched.
                return {**_run(row), "recheck": {
                    "outcome": "archive_match", "recorded_runner": recorded_runner,
                    "current_runner": replay.RUNNER_VERSION, "binding": evidence["binding"],
                }}
    # R6-6: the write below is a compare-and-swap on the evidence this recheck read.
    # The replay itself depends only on the frozen, immutable snapshots, so a lost race
    # re-reads the row and rebuilds the history from what is there now (once); a second
    # conflict is a 409 rather than a history that silently drops a concurrent entry.
    for attempt in (0, 1):
        outcome = _plan_recheck(row, status, evidence)
        if outcome[0] == "as_recorded":
            return outcome[1]
        _, new_status, verification = outcome
        with db.write() as connection:
            plan_boundary.require_current(connection, row)
            changed = connection.execute(
                """UPDATE decision_runs SET verification_status=?, verification_json=?
                   WHERE id=? AND verification_status=? AND verification_json IS ?""",
                (
                    new_status,
                    _encoded(verification),
                    run_id,
                    row["verification_status"],
                    row["verification_json"],
                ),
            ).rowcount
            if changed == 1:
                updated = connection.execute(
                    "SELECT * FROM decision_runs WHERE id=?", (run_id,)
                ).fetchone()
                return _run(updated)
            latest = connection.execute(
                "SELECT * FROM decision_runs WHERE id=?", (run_id,)
            ).fetchone()
        if latest is None:
            raise ApiProblem(404, "not_found", "That frozen run does not exist.")
        row = latest
    raise ApiProblem(
        409,
        "recheck_conflict",
        "Another recheck changed this run while this one was being recorded. "
        "Read the run again and retry; nothing from this attempt was written.",
    )


def _plan_recheck(row, status: str, replayed: dict):
    """What a recheck does to `row`: return it as recorded, or write a new status.

    Pure over the row it is given, so a retry after a lost compare-and-swap plans
    again from the fresh row.
    """
    # Whether the digest recorded at freeze time still follows from the stored
    # snapshots under the policy the run recorded (None: cannot be checked).
    recomputed = recompute_run_fingerprint(row)
    previous = _json_or_none(row["verification_json"]) or {}
    if (
        status == "verified"
        and (previous.get("evidence_manifest") or {}).get("status")
        in (evidence.UNVERIFIED_LEGACY, evidence.NOT_SUPPLIED)
    ):
        # The arithmetic agrees, but this run was frozen on a manifest the server
        # could not resolve; a recheck never promotes it.
        status = "historical_unverified"
        replayed = {**replayed, "status": "unverified_manifest"}
    if status == "historical_unverified" and row["verification_status"] != status:
        # R4-1: "no replay was possible" is a fact about the engine, not a result,
        # and never replaces a status a replay earned (handbook: without rewriting
        # history). The run is returned exactly as recorded.
        return ("as_recorded", _run(row))
    if status == replay.FROZEN_EARLIER_RUNNER:
        # R6-5: the answer differs only in keys a LATER runner version changed. That
        # is not a mismatch of the frozen result and not a fresh verification, so
        # the recorded status and its history stay exactly as they were; the run is
        # returned with the recheck's own evidence beside them.
        shown = _run(row)
        shown["recheck"] = {
            "outcome": "frozen_under_earlier_runner",
            "recorded_runner": replayed.get("recorded_runner"),
            "current_runner": replayed.get("runner"),
            "differing_keys": replayed.get("differing_keys", []),
            "replay_digest": replayed.get("replay_digest"),
            "reason": (
                "This run was frozen under an earlier replay runner. The current runner "
                "answers differently only in "
                + ", ".join(replayed.get("differing_keys", []))
                + ", which a later runner version changed, so the recorded status "
                f"({row['verification_status']}) is kept and no mismatch is claimed."
            ),
        }
        return ("as_recorded", shown)
    verification = {
        **replayed,
        "input_fingerprint_matches": (
            None if recomputed is None else recomputed == row["input_fingerprint"]
        ),
        # How the contract was obtained is a fact of the freeze, not of a replay, and
        # so is the policy the freeze was made under (R3-7: the replay's own evidence
        # does not name it, and dropping it left a rechecked run with no policy).
        **(
            {"contract_resolution": previous["contract_resolution"]}
            if "contract_resolution" in previous
            else {}
        ),
        **({"stale_check": previous["stale_check"]} if "stale_check" in previous else {}),
        **(
            {"evidence_manifest": previous["evidence_manifest"]}
            if "evidence_manifest" in previous
            else {}
        ),
        **(
            {"policy_version": previous["policy_version"]}
            if "policy_version" in previous
            else {}
        ),
    }
    # R4-1: a recheck is a NEW verification event. The status it replaces stays
    # readable in `history`, so a later mismatch never erases that a replay once
    # matched (and a later match never erases a recorded mismatch).
    # R6-6: an entry's `status` is the RUN's status (verified, mismatch,
    # historical_unverified), the same vocabulary as the column; the evidence label
    # that was stored beside it ("unavailable" for historical_unverified) is kept
    # apart as `evidence_status`.
    earlier = {key: value for key, value in previous.items() if key != "history"}
    verification["history"] = [
        *(previous.get("history") or []),
        {
            **earlier,
            "status": row["verification_status"],
            **(
                {"evidence_status": earlier["status"]}
                if earlier.get("status") not in (None, row["verification_status"])
                else {}
            ),
            "superseded_at": _now(),
        },
    ]
    verification["rechecked_at"] = _now()
    return ("write", status, verification)


def _run(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "baseline_branch_id": row["baseline_branch_id"],
        "baseline_rev": row["baseline_rev"],
        "candidate_branch_id": row["candidate_branch_id"],
        "candidate_rev": row["candidate_rev"],
        "metric": row["metric"],
        "engine_version": row["engine_version"],
        "output": json.loads(row["output_json"]),
        "baseline_snapshot": _json_or_none(row["baseline_snapshot_json"]),
        "candidate_snapshot": _json_or_none(row["candidate_snapshot_json"]),
        "contract": _json_or_none(row["contract_json"]),
        "evidence_manifest": _json_or_none(row["evidence_manifest_json"]),
        "case_set": _json_or_none(row["case_set_json"]),
        "input_fingerprint": row["input_fingerprint"],
        "policy_version": row["policy_version"],
        "verification_status": row["verification_status"],
        "verification": _json_or_none(row["verification_json"]),
        "request_key": row["request_key"],
        "created_at": row["created_at"],
    }


def list_decision_runs(db: Database, blueprint_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM decision_runs WHERE blueprint_id=? ORDER BY rowid DESC",
            (blueprint_id,),
        ).fetchall()
    return {"items": [_run(row) for row in rows]}


#: R3-2: who may approve, stop or hold the data of a trial, and what it is judged
#: against. Changing one of these after an observation or a verdict exists is
#: recorded as "amended after data" by the server, never by the caller.
AMENDED_AFTER_DATA_FIELDS = (
    "approver",
    "stopper",
    "data_custodian",
    "threshold",
    "baseline",
    "comparison_method",
)
#: The subset that cannot move at all once a verdict exists: the bar and the way
#: the result is compared with it. A verdict reached under another bar is a new trial.
FROZEN_AFTER_VERDICT_FIELDS = ("threshold", "comparison_method")


def _trial_has_data(connection, trial_id: str) -> bool:
    """Whether an observation or a measurement is already on this trial's record."""
    return (
        connection.execute(
            "SELECT 1 FROM trial_observations WHERE trial_id=? LIMIT 1", (trial_id,)
        ).fetchone()
        is not None
        or connection.execute(
            "SELECT 1 FROM trial_measurements WHERE trial_id=? LIMIT 1", (trial_id,)
        ).fetchone()
        is not None
    )


def _trial_has_verdict(connection, row) -> bool:
    if (row["operator_verdict"] or "pending") != "pending":
        return True
    return (
        connection.execute(
            "SELECT 1 FROM trial_observations WHERE trial_id=? AND operator_verdict!='pending' LIMIT 1",
            (row["id"],),
        ).fetchone()
        is not None
    )


def _compared_run(connection, row) -> dict | None:
    """R5-10: the verification standing of the run a trial was preregistered against.

    The trial's `decision_run_id` is a bare reference; whether that run's numbers were
    replay-verified, left unverified or disagree with their replay is the one thing a
    reader needs next to "preregistered on run X".
    """
    if not row["decision_run_id"]:
        return None
    run = connection.execute(
        "SELECT id, verification_status, policy_version FROM decision_runs WHERE id=?",
        (row["decision_run_id"],),
    ).fetchone()
    if run is None:
        return None
    return {
        "id": run["id"],
        "verification_status": run["verification_status"],
        "policy_version": run["policy_version"],
    }


def _trial_for(db: Database, row, observations=None, amendments=None) -> dict:
    with db.connection() as connection:
        compared = _compared_run(connection, row)
    return _trial(row, observations, amendments, compared_run=compared)


def _trial(
    row,
    observations: list[dict] | None = None,
    amendments: list[dict] | None = None,
    compared_run: dict | None = None,
) -> dict:
    amendments = amendments or []
    # The row keeps what was preregistered; the effective value is the latest
    # appended amendment for each field, so the original is never overwritten.
    effective = {item["field"]: item["new_value"] for item in amendments}
    # R2-2 / D-43: every consumer reads the value now in force. The preregistered
    # originals stay on the record under `original_values`, never in the top-level
    # fields a screen or a gate reads.
    originals = {key: row[key] for key in FROZEN_AFTER_START}
    current = {key: effective.get(key, originals[key]) for key in FROZEN_AFTER_START}
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "decision_run_id": row["decision_run_id"],
        # R5-10: the compared run's verification status, and a plain statement when the
        # trial is preregistered against a run that is not replay-verified.
        "decision_run_status": compared_run["verification_status"] if compared_run else None,
        "preregistered_on_unverified_run": bool(
            compared_run and compared_run["verification_status"] != "verified"
        ),
        "basis": row["basis"],
        "owner_role": row["owner_role"],
        "question": row["question"],
        "eligible": row["eligible"],
        "excluded": row["excluded"],
        "sample_rule": row["sample_rule"],
        "prediction": row["prediction"],
        "rival": row["rival"],
        "measures": json.loads(row["measures_json"]),
        "stop_if": row["stop_if"],
        "observed": row["observed"],
        "operator_verdict": row["operator_verdict"],
        "next_review": current["next_review"],
        # Handbook 8: the agreed controls, absent when the operator has not set
        # them (the panel reports the gap rather than inventing an owner).
        "approver": current["approver"],
        "stopper": current["stopper"],
        "period": current["period"],
        "exception_handling": current["exception_handling"],
        "rollback": current["rollback"],
        # M6.1 preregistration.
        "threshold": current["threshold"],
        "baseline": current["baseline"],
        "comparison_method": current["comparison_method"],
        "schedule": current["schedule"],
        "data_custodian": current["data_custodian"],
        "shifted_burden": current["shifted_burden"],
        "controls_complete": all(
            str(current[key] or "").strip() for key in LIVE_TRIAL_CONTROLS
        ),
        "preregistered": bool(row["decision_run_id"])
        and all(str(current[key] or "").strip() for key in PREREGISTRATION_FIELDS),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "observations": observations or [],
        "amendments": amendments,
        "effective_preregistration": effective,
        "original_values": originals,
        "amended_fields": sorted(effective),
        # R3-2: authority and threshold fields amended once data or a verdict existed.
        "amended_after_data": sorted(
            {item["field"] for item in amendments if item.get("after_data")}
        ),
        "preregistration_frozen": row["basis"] == "live_trial",
    }


def trial_amendments(db: Database, trial_id: str) -> list[dict]:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM trial_amendments WHERE trial_id=? ORDER BY rowid",
            (trial_id,),
        ).fetchall()
    return [
        {
            "id": row["id"],
            "field": row["field"],
            "previous_value": row["previous_value"],
            "new_value": row["new_value"],
            "reason": row["reason"],
            "amended_by": row["amended_by"],
            "amended_at": row["amended_at"],
            "after_data": bool(row["after_data"]),
        }
        for row in rows
    ]


TRIAL_FIELDS = (
    "basis",
    "owner_role",
    "question",
    "eligible",
    "excluded",
    "sample_rule",
    "prediction",
    "rival",
    "stop_if",
)


def is_historical_report(row) -> bool:
    """A free-text observation that carries no typed measurement, source or recorder.

    Rows written before schema 19 look exactly like this: `observed` text and a verdict,
    nothing else. PROOF-2: such a text ("saved $2,000") reopens verbatim as a historical
    report with an unresolved amount; it is never read as a figure and cannot support an
    observed or verified badge until a typed measurement and a review exist.
    """
    return (
        not str(row["recorded_by"] or "").strip()
        and json.loads(row["measurements_json"] or "[]") == []
        and json.loads(row["provenance_json"] or "[]") == []
        and row["status"] == "pending"
        and row["reviewed_at"] is None
        and bool(str(row["observed"] or "").strip())
    )


def _observation(connection, row) -> dict:
    provenance = []
    for entry in json.loads(row["provenance_json"] or "[]"):
        item = dict(entry) if isinstance(entry, dict) else {"label": str(entry)}
        source_id = item.get("source_id")
        if source_id:
            source = connection.execute(
                "SELECT id,blueprint_id,source_key,title,version,sha256,share_scope "
                "FROM sources WHERE id=?",
                (source_id,),
            ).fetchone()
            if source is None:
                item.update(
                    source_available=False,
                    stale=True,
                    reason="the source is not in this notebook",
                )
            else:
                item.update(
                    title=source["title"],
                    version=source["version"],
                    share_scope=source["share_scope"],
                    source_available=True,
                )
                expected = item.get("sha256")
                newer = connection.execute(
                    """SELECT version,sha256 FROM sources
                       WHERE blueprint_id=? AND source_key=? AND version>?
                       ORDER BY version DESC LIMIT 1""",
                    (source["blueprint_id"], source["source_key"], source["version"]),
                ).fetchone()
                # A newer version of the same source is a changed evidence record,
                # even though the old row is immutable.
                item["stale"] = bool(
                    (expected and expected != source["sha256"]) or newer is not None
                )
                if newer is not None:
                    item["newer_version"] = newer["version"]
        provenance.append(item)
    return {
        "id": row["id"],
        "observed": row["observed"],
        "operator_verdict": row["operator_verdict"],
        "status": row["status"],
        "measurements": json.loads(row["measurements_json"] or "[]"),
        "provenance": provenance,
        "recorded_by": row["recorded_by"],
        "reviewer": row["reviewer"],
        "reviewed_at": row["reviewed_at"],
        "review_note": row["review_note"],
        "supersedes": row["supersedes"],
        "version": row["version"],
        "recorded_at": row["recorded_at"],
        # PROOF-2: the text is kept verbatim; an untyped report is labelled, never counted.
        "historical_report": is_historical_report(row),
        "amount_state": "unresolved" if is_historical_report(row) else None,
    }


def trial_observations(db: Database, trial_id: str) -> list[dict]:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM trial_observations WHERE trial_id=? ORDER BY recorded_at, rowid",
            (trial_id,),
        ).fetchall()
        return [_observation(connection, row) for row in rows]


def create_trial(db: Database, blueprint_id: str, payload: dict) -> dict:
    trial_id = payload.get("id") or _new("trial")
    measures = [str(item)[:120] for item in payload.get("measures", [])][:8]
    if not measures:
        raise ApiProblem(422, "invalid_trial", "Name at least one measure.")
    # A store caller that skips the request model gets a problem, not a KeyError.
    # Presence, not truthiness: an empty exclusion list is a valid record.
    missing = [key for key in TRIAL_FIELDS if key not in payload]
    if missing:
        raise ApiProblem(422, "invalid_trial", f"A trial needs {', '.join(missing)}.")
    # Handbook 8: a live trial must agree its controls BEFORE it starts. A
    # synthetic example or a retrospective replay may leave them open, but a
    # live trial with nobody able to stop it is not a bounded trial.
    if payload.get("basis") == "live_trial":
        controls = CONTROLS
        unset = [
            f"{key} ({description})"
            for key, description in controls.items()
            if not str(payload.get(key) or "").strip()
        ]
        if unset:
            raise ApiProblem(
                422,
                "trial_controls_missing",
                "A live trial must name " + ", ".join(unset) + " before it starts.",
            )
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        if payload["basis"] != "synthetic_example":
            require_non_practice(connection, blueprint_id)
        run_id = payload.get("decision_run_id")
        plan_boundary.require_legacy_run(connection, blueprint_id, run_id)
        try:
            connection.execute(
                """INSERT INTO trials(id,blueprint_id,decision_run_id,basis,owner_role,question,
                                      eligible,excluded,sample_rule,prediction,rival,measures_json,
                                      stop_if,next_review,approver,stopper,period,
                                      exception_handling,rollback,threshold,baseline,
                                      comparison_method,schedule,data_custodian,shifted_burden)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    trial_id,
                    blueprint_id,
                    run_id,
                    payload["basis"],
                    payload["owner_role"],
                    payload["question"],
                    payload["eligible"],
                    payload["excluded"],
                    payload["sample_rule"],
                    payload["prediction"],
                    payload["rival"],
                    _encoded(measures),
                    payload["stop_if"],
                    payload.get("next_review"),
                    payload.get("approver"),
                    payload.get("stopper"),
                    payload.get("period"),
                    payload.get("exception_handling"),
                    payload.get("rollback"),
                    payload.get("threshold"),
                    payload.get("baseline"),
                    payload.get("comparison_method"),
                    payload.get("schedule"),
                    payload.get("data_custodian"),
                    payload.get("shifted_burden"),
                ),
            )
        except Exception as error:
            if "UNIQUE" in str(error):
                raise ApiProblem(409, "exists", "That trial id already exists.") from error
            raise
        row = connection.execute("SELECT * FROM trials WHERE id=?", (trial_id,)).fetchone()
    return _trial_for(db, row)


def update_trial(db: Database, trial_id: str, payload: dict) -> dict:
    """Amend a trial: an observation, a verdict, a dated amendment. Never a rewrite.

    M6.2: an observation may carry typed measurements, their denominator,
    provenance and a status (failure, inconclusive, stopped, corrected, verified,
    disputed). A correction links to the entry it supersedes; the original stays.

    M6.1 / D-43: a LIVE trial's preregistration and controls
    (`FROZEN_AFTER_START`) are frozen from the moment it exists, because
    `create_trial` refuses to create one without them: there is no pre-start
    state to correct in. Trying to patch one returns 409 naming the fields. A
    genuine correction is an `amendments` entry: appended with its reason, the
    previous value and a date, while the preregistered value stays on the row.
    A rehearsal (synthetic example or operator replay) may still be edited freely.
    """
    amendments = payload.get("amendments") or []
    touched = [key for key in FROZEN_AFTER_START if key in payload]
    for entry in amendments:
        if entry.get("field") not in FROZEN_AFTER_START:
            raise ApiProblem(
                422,
                "invalid_amendment",
                f"Only a preregistered field can be amended, not {entry.get('field')!r}.",
            )
        if not str(entry.get("reason") or "").strip():
            raise ApiProblem(
                422, "invalid_amendment", "An amendment must say why the field is changing."
            )
        if not str(entry.get("value") or "").strip():
            raise ApiProblem(
                422,
                "invalid_amendment",
                f"An amendment to {entry['field']} needs a new value; a preregistered field "
                "cannot be blanked.",
            )
        if not str(entry.get("amended_by") or "").strip():
            raise ApiProblem(
                422,
                "invalid_amendment",
                "An amendment must name who is making it; a correction nobody owns is refused.",
                {"field": "amended_by"},
            )
    fields: list[str] = []
    values: list[object] = []
    if "observed" in payload:
        fields.append("observed=?")
        values.append(payload["observed"])
    if "operator_verdict" in payload:
        fields.append("operator_verdict=?")
        values.append(payload["operator_verdict"])
    observation_keys = {
        "status",
        "measurements",
        "provenance",
        "recorded_by",
        "supersedes",
    }
    # R5-3: a reviewer is named only through the review endpoint, where the
    # independence check runs. A correction that carried `reviewer` here would be
    # stamped reviewed, supersede an independently reviewed observation and move
    # the gate off `observed` without any check.
    if "reviewer" in payload or "review_note" in payload:
        raise ApiProblem(
            422,
            "review_required",
            "A reviewer is recorded through the review endpoint, where the reviewer is "
            "named and checked for independence; it cannot be set when amending a trial.",
        )
    if not fields and not touched and not amendments and not (observation_keys & payload.keys()):
        raise ApiProblem(422, "invalid_trial", "Nothing to amend.")
    status = payload.get("status") or ("corrected" if payload.get("supersedes") else "pending")
    if status in {"verified", "disputed"}:
        raise ApiProblem(
            422,
            "review_required",
            "A verified or disputed observation is recorded through the review endpoint, "
            "where the reviewer is named and checked for independence.",
        )
    with db.write() as connection:
        row = connection.execute("SELECT * FROM trials WHERE id=?", (trial_id,)).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That trial does not exist.")
        if touched and row["basis"] == "live_trial":
            raise ApiProblem(
                409,
                "preregistration_frozen",
                "A live trial's preregistration is frozen: "
                + ", ".join(touched)
                + " cannot be edited in place. Append an amendment with its reason; the "
                "original value stays on the record.",
                {"fields": touched},
            )
        # R3-2: judged against the record as it stood before this request, and
        # refused before anything is written.
        # R5-11: what THIS request records is data for its own amendments. A request
        # that sets a verdict and amends the bar in one breath is judged as an
        # amendment after the verdict, not as one before any data existed.
        brings_verdict = payload.get("operator_verdict") not in (None, "pending")
        brings_data = (
            brings_verdict
            or bool(str(payload.get("observed") or "").strip())
            or bool(payload.get("measurements"))
        )
        has_data = _trial_has_data(connection, trial_id) or brings_data
        has_verdict = _trial_has_verdict(connection, row) or brings_verdict
        if has_verdict:
            frozen = [
                entry["field"] for entry in amendments if entry["field"] in FROZEN_AFTER_VERDICT_FIELDS
            ]
            if frozen:
                raise ApiProblem(
                    409,
                    "amendment_after_verdict",
                    "The operator has already given a verdict on this trial, so "
                    + " and ".join(sorted(set(frozen)))
                    + " cannot be amended: a verdict reached under one bar is not "
                    "re-judged under another. Open a new trial with the new bar.",
                    {"fields": sorted(set(frozen))},
                )
        for key in touched:
            fields.append(f"{key}=?")
            values.append(payload[key])
        if fields:
            connection.execute(
                f"UPDATE trials SET {', '.join(fields)}, updated_at=? WHERE id=?",
                (*values, _now(), trial_id),
            )
        for entry in amendments:
            field = entry["field"]
            latest = connection.execute(
                "SELECT new_value FROM trial_amendments WHERE trial_id=? AND field=? "
                "ORDER BY rowid DESC LIMIT 1",
                (trial_id, field),
            ).fetchone()
            connection.execute(
                """INSERT INTO trial_amendments(id,trial_id,field,previous_value,new_value,
                                                reason,amended_by,amended_at,after_data)
                   VALUES(?,?,?,?,?,?,?,?,?)""",
                (
                    _new("amd"),
                    trial_id,
                    field,
                    latest["new_value"] if latest is not None else row[field],
                    str(entry["value"]).strip(),
                    str(entry["reason"]).strip(),
                    str(entry["amended_by"]).strip(),
                    _now(),
                    1 if field in AMENDED_AFTER_DATA_FIELDS and (has_data or has_verdict) else 0,
                ),
            )
        if amendments:
            connection.execute(
                "UPDATE trials SET updated_at=? WHERE id=?", (_now(), trial_id)
            )
        # An amendment has its own dated table; any other change is also a dated
        # observation record, so a correction never erases what it replaced.
        if set(payload) - {"amendments"}:
            verdict = payload.get("operator_verdict", row["operator_verdict"])
            version = connection.execute(
                "SELECT COALESCE(MAX(version),0)+1 FROM trial_observations WHERE trial_id=?",
                (trial_id,),
            ).fetchone()[0]
            connection.execute(
                """INSERT INTO trial_observations(
                     id,trial_id,observed,operator_verdict,status,measurements_json,
                     provenance_json,recorded_by,reviewer,reviewed_at,review_note,
                     supersedes,version,recorded_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    _new("obs"),
                    trial_id,
                    payload.get("observed", row["observed"]),
                    verdict,
                    status,
                    _encoded(payload.get("measurements") or []),
                    _encoded(payload.get("provenance") or []),
                    payload.get("recorded_by"),
                    None,
                    None,
                    None,
                    payload.get("supersedes"),
                    version,
                    _now(),
                ),
            )
        updated = connection.execute("SELECT * FROM trials WHERE id=?", (trial_id,)).fetchone()
    return _trial_for(db, updated, trial_observations(db, trial_id), trial_amendments(db, trial_id))


def revise_observation_evidence(
    db: Database, trial_id: str, observation_id: str, payload: dict
) -> dict:
    """A changed evidence record becomes a new, reviewed observation version.

    The new row points its provenance at the latest source versions, keeps the
    original measurement and links to the entry it supersedes. It starts as a
    `corrected` observation that still needs its independent review.
    """
    with db.write() as connection:
        original = connection.execute(
            "SELECT * FROM trial_observations WHERE id=? AND trial_id=?",
            (observation_id, trial_id),
        ).fetchone()
        if original is None:
            raise ApiProblem(404, "not_found", "That observation is not on this trial.")
        provenance = json.loads(original["provenance_json"] or "[]")
        updated: list[dict] = []
        for entry in provenance:
            item = dict(entry) if isinstance(entry, dict) else {"label": str(entry)}
            source_id = item.get("source_id")
            if source_id:
                source = connection.execute(
                    "SELECT blueprint_id,source_key FROM sources WHERE id=?", (source_id,)
                ).fetchone()
                if source is not None:
                    latest = connection.execute(
                        """SELECT id,sha256,version FROM sources
                           WHERE blueprint_id=? AND source_key=?
                           ORDER BY version DESC LIMIT 1""",
                        (source["blueprint_id"], source["source_key"]),
                    ).fetchone()
                    if latest is not None:
                        item.update(
                            source_id=latest["id"],
                            sha256=latest["sha256"],
                            version=latest["version"],
                        )
            updated.append(item)
        version = connection.execute(
            "SELECT COALESCE(MAX(version),0)+1 FROM trial_observations WHERE trial_id=?",
            (trial_id,),
        ).fetchone()[0]
        connection.execute(
            """INSERT INTO trial_observations(
                 id,trial_id,observed,operator_verdict,status,measurements_json,
                 provenance_json,recorded_by,reviewer,reviewed_at,review_note,
                 supersedes,version,recorded_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                _new("obs"),
                trial_id,
                original["observed"],
                original["operator_verdict"],
                "corrected",
                original["measurements_json"],
                _encoded(updated),
                original["recorded_by"],
                None,
                None,
                payload.get("note") or "Evidence updated; review required.",
                observation_id,
                version,
                _now(),
            ),
        )
        trial = connection.execute("SELECT * FROM trials WHERE id=?", (trial_id,)).fetchone()
    return _trial_for(db, trial, trial_observations(db, trial_id), trial_amendments(db, trial_id))


def review_observation(
    db: Database, trial_id: str, observation_id: str, payload: dict
) -> dict:
    """Append an independent, dated review decision (M6.2).

    The reviewer must not be the person who recorded the observation, and the
    review is a new row linked to its subject: a disputed figure keeps the entry
    it disputes. A review may also be inconclusive. Each review is also appended to
    `review_events` (W3a), where the independence check lives and where a later
    review by the same reviewer supersedes this one without erasing it.
    """
    from . import proof

    decision = payload.get("decision")
    if decision not in {"verified", "disputed", "inconclusive"}:
        raise ApiProblem(422, "invalid_review", "A review is verified, disputed or inconclusive.")
    reviewer = str(payload.get("reviewer") or "").strip()
    if not reviewer:
        raise ApiProblem(422, "invalid_review", "Name the independent reviewer.")
    with db.write() as connection:
        original = connection.execute(
            "SELECT * FROM trial_observations WHERE id=? AND trial_id=?",
            (observation_id, trial_id),
        ).fetchone()
        if original is None:
            raise ApiProblem(404, "not_found", "That observation is not on this trial.")
        if not str(original["recorded_by"] or "").strip():
            raise ApiProblem(
                422,
                "recorded_by_missing",
                "The observation does not name who recorded it; record the recorder before reviewing.",
            )
        blueprint_id = connection.execute(
            "SELECT blueprint_id FROM trials WHERE id=?", (trial_id,)
        ).fetchone()["blueprint_id"]
        # The independence check (a stable identity, not a casefold match) and the
        # append-only review event live in one place.
        proof.insert_review(
            connection,
            blueprint_id,
            subject_type="trial_observation",
            subject_id=observation_id,
            subject_revision=original["version"],
            proposed_verdict=f"observation {original['status']}",
            reviewer_role="independent",
            reviewer=reviewer,
            reviewer_ref=payload.get("reviewer_ref"),
            signed_off_scope=payload.get("scope")
            or f"the figures recorded in observation version {original['version']}",
            rationale=payload.get("note") or f"Independent review: {decision}.",
            contrary_evidence=None,
            decision={"verified": "accepted", "disputed": "rejected"}.get(decision, decision),
            require_current_revision=False,
            supersede_own_standing=True,
        )
        measurements = payload.get("measurements")
        if measurements is None:
            measurements = json.loads(original["measurements_json"] or "[]")
            if payload.get("reproduced") is not None:
                measurements = list(measurements) + [
                    {
                        "name": "reproduced",
                        "value": payload.get("reproduced"),
                        "unit": payload.get("unit"),
                        "denominator": payload.get("denominator"),
                    }
                ]
        version = connection.execute(
            "SELECT COALESCE(MAX(version),0)+1 FROM trial_observations WHERE trial_id=?",
            (trial_id,),
        ).fetchone()[0]
        connection.execute(
            """INSERT INTO trial_observations(
                 id,trial_id,observed,operator_verdict,status,measurements_json,
                 provenance_json,recorded_by,reviewer,reviewed_at,review_note,
                 supersedes,version,recorded_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                _new("obs"),
                trial_id,
                original["observed"],
                original["operator_verdict"],
                decision,
                _encoded(measurements),
                original["provenance_json"],
                original["recorded_by"],
                reviewer,
                _now(),
                payload.get("note"),
                observation_id,
                version,
                _now(),
            ),
        )
    with db.connection() as connection:
        trial = connection.execute(
            "SELECT * FROM trials WHERE id=?", (trial_id,)
        ).fetchone()
    return _trial_for(db, trial, trial_observations(db, trial_id), trial_amendments(db, trial_id))


def list_trials(db: Database, blueprint_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM trials WHERE blueprint_id=? ORDER BY rowid DESC", (blueprint_id,)
        ).fetchall()
    return {
        "items": [
            _trial_for(db, row, trial_observations(db, row["id"]), trial_amendments(db, row["id"]))
            for row in rows
        ]
    }


def backup(db: Database, destination: str | Path) -> Path:
    from .db import backup_database

    return backup_database(db.path, destination)

STAGING_LIMIT_BYTES = 64 * 1024 * 1024


def _staging_dir(db: Database) -> Path:
    directory = db.path.parent / "staging"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def stage_import(
    db: Database,
    blueprint_id: str,
    *,
    source,
    limit: int = STAGING_LIMIT_BYTES,
) -> dict:
    """Stream a request body to a bounded file, one import id at a time.

    The bytes and the digest are recorded before anything parses them, so a later
    preview and commit can prove they read the same file. An over-limit upload is
    refused and its partial file removed: a cancelled or failed import must leave
    no staging behind.
    """
    staging_id = _new("imp")
    target = _staging_dir(db) / f"{staging_id}.csv"
    digest = hashlib.sha256()
    written = 0
    try:
        with open(target, "wb") as handle:
            while True:
                chunk = source.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > limit:
                    raise ApiProblem(
                        413,
                        "import_too_large",
                        f"Keep one import under {limit // (1024 * 1024)} MB; "
                        "split the extract or raise the limit deliberately.",
                    )
                digest.update(chunk)
                handle.write(chunk)
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    if written == 0:
        target.unlink(missing_ok=True)
        raise ApiProblem(422, "empty_import", "That import carried no bytes.")
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            target.unlink(missing_ok=True)
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        connection.execute(
            """INSERT INTO import_staging(id,blueprint_id,path,bytes,sha256,state)
               VALUES(?,?,?,?,?,'staged')""",
            (staging_id, blueprint_id, str(target), written, digest.hexdigest()),
        )
        row = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    return _staged(row)


def _staged(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "bytes": row["bytes"],
        "sha256": row["sha256"],
        "state": row["state"],
        "receipt_import_id": row["receipt_import_id"],
        "mapping_digest": row["mapping_digest"],
        "claim": row["claim"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _cleanup_stage_file(row) -> None:
    """Best-effort and idempotent: a crash after commit is retried here."""
    if row is None or row["state"] not in {"committed", "cancelled"}:
        return
    try:
        Path(row["path"]).unlink(missing_ok=True)
    except OSError:
        pass


#: R2-5: how long a commit claim is believed. The claim is a compare-and-swap, not a
#: lock a process holds, so a crash after it commits leaves `claim='committing'`
#: behind. `updated_at` is set when the claim is taken and nothing else writes it
#: while the claim stands, so an old one is a dead one: cancel, preview and a
#: commit with another mapping may take it over instead of waiting forever.
CLAIM_TTL_SECONDS = 600


def _claim_is_stale(row, now: datetime | None = None) -> bool:
    """A `committing` claim older than the TTL (or with an unreadable stamp)."""
    if row["claim"] != "committing":
        return False
    try:
        taken = datetime.strptime(row["updated_at"], "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=timezone.utc
        )
    except (TypeError, ValueError):
        return True
    return ((now or datetime.now(timezone.utc)) - taken).total_seconds() > CLAIM_TTL_SECONDS


def sweep_staging(db: Database) -> int:
    """Retry temporary-byte deletion for terminal stages (called on app start)."""
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM import_staging WHERE state IN ('committed', 'cancelled')"
        ).fetchall()
    removed = 0
    for row in rows:
        path = Path(row["path"])
        if path.exists():
            try:
                path.unlink()
                removed += 1
            except OSError:
                pass
    return removed


def _mapping_digest(mapping) -> str:
    from .imports import batches

    return batches.mapping_digest(mapping)


def get_staged_import(db: Database, staging_id: str, blueprint_id: str | None = None) -> dict:
    """One stage. R5-8: through the notebook-scoped route `blueprint_id` is given and a
    stage of another notebook is a 404, exactly as preview and commit already do."""
    with db.connection() as connection:
        row = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    if row is None or (blueprint_id is not None and row["blueprint_id"] != blueprint_id):
        raise ApiProblem(404, "not_found", "That staged import does not exist.")
    _cleanup_stage_file(row)
    return _staged(row)


def read_staged_bytes(db: Database, staging_id: str) -> bytes:
    with db.connection() as connection:
        row = connection.execute(
            "SELECT path, state FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "That staged import does not exist.")
    if row["state"] == "cancelled":
        raise ApiProblem(409, "cancelled", "That staged import was cancelled.")
    if row["state"] == "committed":
        raise ApiProblem(
            409,
            "already_committed",
            "That staged import is committed; read its receipt from the import list.",
        )
    path = Path(row["path"])
    if not path.exists():
        raise ApiProblem(410, "staging_missing", "The staged file is gone; stage it again.")
    return path.read_bytes()


def read_staged_text(db: Database, staging_id: str) -> str:
    """The staged file as text, or a 422 `invalid_import` that names the encoding.

    The importer reads UTF-8. A spreadsheet that exported "CSV" in the Windows
    code page decodes to bytes that are not UTF-8; an unmapped `UnicodeDecodeError`
    was an unhandled 500 on both preview and commit (R1-9). The refusal is a fact
    about the file, so retrying the same bytes cannot succeed.
    """
    raw = read_staged_bytes(db, staging_id)
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ApiProblem(
            422,
            "invalid_import",
            "The staged file is not UTF-8 text: byte "
            f"{error.start} cannot be read as UTF-8. Excel and other tools can save a CSV in the "
            "Windows (cp1252) code page; re-save it as \"CSV UTF-8\" and stage it again.",
            {"encoding": "utf-8", "byte_offset": error.start},
        ) from error


def cancel_staged_import(db: Database, staging_id: str, blueprint_id: str | None = None) -> dict:
    """Cancel a stage that no commit has claimed; a commit and a cancel cannot both win.

    R5-8: with `blueprint_id` (the scoped route always passes it) a stage that belongs
    to another notebook is a 404 and is left untouched."""
    with db.write() as connection:
        row = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
        if row is None or (blueprint_id is not None and row["blueprint_id"] != blueprint_id):
            raise ApiProblem(404, "not_found", "That staged import does not exist.")
        if row["state"] == "committed":
            raise ApiProblem(409, "already_committed", "A committed import cannot be cancelled.")
        stale = _claim_is_stale(row)
        if row["claim"] == "committing" and not stale:
            raise ApiProblem(
                409,
                "commit_in_progress",
                "A commit has already claimed this stage; finish it or read its receipt.",
            )
        # An expired claim is taken over only if it is still the one that was read.
        changed = connection.execute(
            """UPDATE import_staging SET state='cancelled', claim=NULL, updated_at=?
               WHERE id=? AND state IN ('staged','previewed')
                 AND (claim IS NULL OR (claim='committing' AND updated_at=? AND ?=1))""",
            (_now(), staging_id, row["updated_at"], 1 if stale else 0),
        ).rowcount
        if changed != 1:
            latest = connection.execute(
                "SELECT * FROM import_staging WHERE id=?", (staging_id,)
            ).fetchone()
            if latest is not None and latest["state"] == "committed":
                raise ApiProblem(409, "already_committed", "A committed import cannot be cancelled.")
            raise ApiProblem(
                409,
                "commit_in_progress",
                "A commit has already claimed this stage; finish it or read its receipt.",
            )
        updated = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    _cleanup_stage_file(updated)
    return _staged(updated)

def preview_staged(db: Database, staging_id: str, mapping, blueprint_id: str) -> dict:
    """Preview the staged file without committing it; the branch stays untouched."""
    from .imports import batches

    with db.connection() as connection:
        row = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    if row is None or row["blueprint_id"] != blueprint_id:
        raise ApiProblem(404, "not_found", "That staged import is not in this notebook.")
    if row["state"] == "cancelled":
        raise ApiProblem(409, "cancelled", "That staged import was cancelled.")
    if row["state"] == "committed":
        raise ApiProblem(
            409,
            "already_committed",
            "That staged import is committed; read its receipt from the import list.",
        )
    if row["claim"] == "committing" and not _claim_is_stale(row):
        raise ApiProblem(409, "commit_in_progress", "That stage is being committed.")
    payload = batches.preview_import(
        db, row["blueprint_id"], read_staged_text(db, staging_id), mapping
    )
    # R3-4: `updated_at` is the clock a claim's age is read from, so while any claim
    # is set a preview must not touch it; refreshing it would make a dead claim look
    # fresh and block cancel, preview and another mapping for another TTL. Judged in
    # the statement itself, so a claim taken a moment ago is not disturbed either.
    with db.write() as connection:
        connection.execute(
            "UPDATE import_staging SET state='previewed', "
            "updated_at=CASE WHEN claim IS NULL THEN ? ELSE updated_at END "
            "WHERE id=? AND state='staged'",
            (_now(), staging_id),
        )
    return payload


def _mapping_conflict(recorded: dict | None, mapping, digest_note: str) -> ApiProblem:
    from .imports import batches

    if recorded is not None:
        detail = "; ".join(batches.mapping_differences(recorded, mapping)) or digest_note
    else:
        detail = digest_note
    return ApiProblem(
        409,
        "mapping_conflict",
        "That staged import was already committed with a different mapping "
        f"({detail}). Retry with the original mapping to read its receipt, or stage the "
        "file again to import it with the new one.",
    )


def commit_staged(
    db: Database, staging_id: str, mapping, preview_fingerprint: str, blueprint_id: str
) -> dict:
    """Commit the staged file: one source version, one receipt, one event per row.

    The stage is claimed with a compare-and-swap before the import transaction.
    The stage-to-receipt link is written INSIDE the import's own transaction
    (`commit_import(stage_id=...)`), so the two cannot disagree after a crash.
    An identical retry after the bytes were removed is answered from that link;
    a retry whose mapping digest differs from the recorded one is a 409 that
    names the difference rather than silently returning the first receipt.
    """
    from .imports import batches

    digest = _mapping_digest(mapping)
    # Whether THIS call took the claim. A call that merely resumed another's claim
    # (a retry after a crash, or the second of two identical concurrent commits)
    # must not release it when it fails, or it would free the other's work (R2-6).
    owned = False
    with db.write() as connection:
        row = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
        if row is None or row["blueprint_id"] != blueprint_id:
            raise ApiProblem(404, "not_found", "That staged import is not in this notebook.")
        if row["state"] == "cancelled":
            raise ApiProblem(409, "cancelled", "That staged import was cancelled.")
        if row["state"] == "committed":
            answered = _committed_receipt(db, row, mapping, digest)
            if answered is not None:
                return answered
            raise ApiProblem(
                409,
                "already_committed",
                "That staged import was already committed; read its receipt from the import list.",
            )
        if row["claim"] is None or _claim_is_stale(row):
            # A fresh claim and an expired one are taken the same way; the expired
            # one only if it is still exactly the claim that was read (R2-5).
            claimed = connection.execute(
                """UPDATE import_staging SET claim='committing', mapping_digest=?, updated_at=?
                   WHERE id=? AND state IN ('staged','previewed')
                     AND (claim IS NULL OR (claim='committing' AND updated_at=?))""",
                (digest, _now(), staging_id, row["updated_at"]),
            ).rowcount
            if claimed != 1:
                latest = connection.execute(
                    "SELECT * FROM import_staging WHERE id=?", (staging_id,)
                ).fetchone()
                if latest is not None and latest["state"] == "cancelled":
                    raise ApiProblem(409, "cancelled", "That staged import was cancelled.")
                raise ApiProblem(
                    409, "commit_in_progress", "Another commit has claimed this stage."
                )
            owned = True
        elif row["mapping_digest"] and row["mapping_digest"] != digest:
            # A claim records the mapping it was taken with; a different mapping
            # may not finish another commit's work.
            raise _mapping_conflict(
                None,
                mapping,
                f"the claim holds mapping digest {row['mapping_digest'][:12]}, "
                f"this request is {digest[:12]}",
            )
        row = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()

    try:
        text = read_staged_text(db, staging_id)
        # commit_import writes the source, receipt, trace AND the stage link in
        # one transaction, so the pasted and streamed paths produce the same rows.
        receipt = batches.commit_import(
            db, row["blueprint_id"], text, mapping, preview_fingerprint, stage_id=staging_id
        )
    except BaseException as failure:
        if isinstance(failure, ApiProblem) and failure.code == "already_committed":
            # The other of two identical commits finished first and removed the
            # bytes. Its receipt is the answer to this one too (R2-6).
            with db.connection() as connection:
                latest = connection.execute(
                    "SELECT * FROM import_staging WHERE id=?", (staging_id,)
                ).fetchone()
            if latest is not None and latest["state"] == "committed":
                answered = _committed_receipt(db, latest, mapping, digest)
                if answered is not None:
                    return answered
        # Nothing was committed (the import and the link roll back together), so
        # release the claim THIS call took: a refused or failed attempt must not
        # wedge the stage, and must not free a claim another commit still holds.
        if owned:
            _release_claim(db, staging_id, digest)
        raise
    with db.connection() as connection:
        final = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    _cleanup_stage_file(final)
    return {**receipt, "replayed": bool(receipt.get("replayed"))}


def _committed_receipt(db: Database, row, mapping, digest: str) -> dict | None:
    """The receipt of an already committed stage, or None when none is linked.

    A mapping that differs from the recorded one is a 409 that names the
    difference, never the first receipt handed to a different request.
    """
    from .imports import batches

    if not row["receipt_import_id"]:
        return None
    receipt = batches.import_receipt(db, row["receipt_import_id"])
    if receipt is None:
        return None
    if row["mapping_digest"] != digest:
        raise _mapping_conflict(
            receipt["mapping"],
            mapping,
            f"mapping digest {digest[:12]} differs from recorded "
            f"{(row['mapping_digest'] or 'none')[:12]}",
        )
    _cleanup_stage_file(row)
    return {**receipt, "replayed": True}


def _release_claim(db: Database, staging_id: str, digest: str) -> None:
    try:
        with db.write() as connection:
            connection.execute(
                """UPDATE import_staging SET claim=NULL, updated_at=?
                   WHERE id=? AND claim='committing' AND mapping_digest=?
                     AND state IN ('staged','previewed')""",
                (_now(), staging_id, digest),
            )
    except Exception:  # pragma: no cover - best effort; a stale claim resumes on retry
        pass


def link_event_object(
    db: Database,
    blueprint_id: str,
    event_id: str,
    *,
    object_type: str,
    object_key: str,
    relationship: str = "involves",
) -> dict:
    """Attach one business object to an existing event (DATA-3).

    A shipment handling event can name two orders without duplicating the event
    or its cost; the link table is the many-to-many grain.
    """
    with db.write() as connection:
        event = connection.execute(
            "SELECT id, import_id, blueprint_id FROM case_events WHERE id=?", (event_id,)
        ).fetchone()
        # Handbook 5: every dependency edge is owned by the notebook it belongs to.
        # A foreign event is reported as absent, not as another notebook's record.
        if event is None or event["blueprint_id"] != blueprint_id:
            raise ApiProblem(404, "not_found", "That case event does not exist in this notebook.")
        connection.execute(
            """INSERT OR IGNORE INTO event_objects(
                 event_id, import_id, object_type, object_key, relationship)
               VALUES(?,?,?,?,?)""",
            (event_id, event["import_id"], object_type, object_key, relationship),
        )
        row = connection.execute(
            """SELECT * FROM event_objects
               WHERE event_id=? AND object_type=? AND object_key=?""",
            (event_id, object_type, object_key),
        ).fetchone()
    return {
        "event_id": row["event_id"],
        "object_type": row["object_type"],
        "object_key": row["object_key"],
        "relationship": row["relationship"],
    }


def sequence_evidence(
    db: Database, blueprint_id: str, import_id: str | None = None
) -> dict:
    """Observed order from one import's trace, not a causal graph (DATA-3).

    Scoping to one import is what makes "this sample" true: merging weekly
    re-exports of the same cases would order one snapshot against another.
    """
    from .imports import sequences

    with db.connection() as connection:
        if import_id is None:
            latest = connection.execute(
                "SELECT id FROM imports WHERE blueprint_id=? ORDER BY rowid DESC LIMIT 1",
                (blueprint_id,),
            ).fetchone()
            import_id = latest["id"] if latest else None
        if import_id is None:
            return sequences.observed_sequences([], None)
        rows = connection.execute(
            """SELECT rowid AS seq, case_key, activity, recorded_at, recorded_instant,
                      row_locator, ordering, import_id, record_ordinal
               FROM case_events WHERE blueprint_id=? AND import_id=?""",
            (blueprint_id, import_id),
        ).fetchall()
        ordered = _in_event_order(connection, rows)
    return sequences.observed_sequences(ordered, import_id)


def _import_time_formats(connection, import_ids) -> dict[str, tuple[str | None, str | None]]:
    """`(time_format, time_zone)` of the mapping each import was committed with."""
    formats: dict[str, tuple[str | None, str | None]] = {}
    for import_id in sorted(set(import_ids)):
        found = connection.execute(
            "SELECT mapping_json FROM imports WHERE id=?", (import_id,)
        ).fetchone()
        try:
            mapping = json.loads(found["mapping_json"]) if found else {}
        except (TypeError, ValueError):
            mapping = {}
        formats[import_id] = (mapping.get("time_format"), mapping.get("time_zone"))
    return formats


_LEGACY_LOCATOR = re.compile(r"^line (\d+)$")


def _backfill_event_lines(db: Database, rows: list[dict]) -> None:
    """R6-1: give an event written before 031 its physical line range.

    Such an event has only the locator text, which counted RECORDS ("line 3" is
    record 2). The import's source text is immutable, so the file is read again with
    the same reader and the record is found by ordinal. The match is checked against
    what the event itself kept (its case key and its raw timestamp cell); when the
    source is gone, unreadable or does not agree, the event stays unresolved and says
    so (`line_basis: record_count`). A recovered range is persisted once, so the
    next open does not parse the file again. Mutates `rows` in place.
    """
    from .imports.csv_reader import read_csv

    legacy = [row for row in rows if row["line_start"] is None]
    if not legacy:
        return
    recovered: list[tuple[int, int, int, str]] = []
    by_import: dict[str, list[dict]] = {}
    for row in legacy:
        by_import.setdefault(row["import_id"], []).append(row)
    with db.connection() as connection:
        contexts = {}
        for import_id in by_import:
            found = connection.execute(
                """SELECT i.mapping_json, s.source_text FROM imports i
                   LEFT JOIN sources s ON s.id = i.source_id WHERE i.id=?""",
                (import_id,),
            ).fetchone()
            contexts[import_id] = (found["mapping_json"], found["source_text"]) if found else None
    for import_id, events in by_import.items():
        context = contexts[import_id]
        if context is None or context[1] is None:
            continue
        try:
            mapping = json.loads(context[0])
            _, records = read_csv(context[1], mapping.get("delimiter") or ",")
        except (ValueError, TypeError, KeyError, AttributeError):
            continue
        by_ordinal = {record.record: record for record in records}
        case_column, time_column = mapping.get("case_key"), mapping.get("timestamp")
        for event in events:
            match = _LEGACY_LOCATOR.match(event["row_locator"] or "")
            record = by_ordinal.get(int(match.group(1)) - 1) if match else None
            if record is None:
                continue
            if (record.row.get(case_column) or "").strip() != event["case_key"]:
                continue
            if time_column and (record.row.get(time_column) or "").strip() != (
                event["recorded_at"] or ""
            ):
                continue
            event["line_start"], event["line_end"] = record.line, record.end_line
            event["record_ordinal"] = record.record
            recovered.append((record.line, record.end_line, record.record, event["id"]))
    if not recovered:
        return
    try:
        with db.write() as connection:
            connection.executemany(
                """UPDATE case_events SET line_start=?, line_end=?, record_ordinal=?
                   WHERE id=? AND line_start IS NULL""",
                [(a, b, c, d) for a, b, c, d in recovered],
            )
    except Exception:  # pragma: no cover - a read-only notebook still gets the answer
        pass


def _in_event_order(connection, rows) -> list[dict]:
    """R6-2: event rows as dicts, in true chronological order.

    `recorded_at` is the raw cell (`10/02/2026`), which does not sort as text, so the
    order is the normalized instant: stored for an event written since 032, and
    recomputed from the raw cell and the import's own mapping for an older one.
    An event with no usable instant sorts after the dated ones, then by its record
    ordinal and rowid, so the order is total and repeatable.
    """
    from .imports.events import instant_of_cell

    needs = [
        row["import_id"] for row in rows if row["recorded_instant"] is None and row["recorded_at"]
    ]
    formats = _import_time_formats(connection, needs) if needs else {}
    items: list[dict] = []
    for row in rows:
        item = {key: row[key] for key in row.keys()}
        instant = row["recorded_instant"]
        if instant is None and row["recorded_at"]:
            time_format, time_zone = formats.get(row["import_id"], (None, None))
            instant = instant_of_cell(row["recorded_at"], time_format, time_zone)
        item["instant"] = instant
        items.append(item)
    items.sort(
        key=lambda item: (
            item["instant"] is None,
            item["instant"] or 0,
            item.get("record_ordinal") or 0,
            item.get("seq") if item.get("seq") is not None else item.get("rowid", 0),
        )
    )
    return items


def trace_for_case(db: Database, blueprint_id: str, case_key: str) -> dict:
    """The observed trace for one case: events in recorded order, with certainty."""
    with db.connection() as connection:
        rows = _in_event_order(
            connection,
            connection.execute(
                """SELECT rowid AS seq, * FROM case_events WHERE blueprint_id=? AND case_key=?""",
                (blueprint_id, case_key),
            ).fetchall(),
        )
    _backfill_event_lines(db, rows)
    object_links: dict[str, list[dict]] = {}
    if rows:
        placeholders = ",".join("?" for _ in rows)
        with db.connection() as connection:
            for link in connection.execute(
                f"""SELECT event_id, object_type, object_key, relationship
                    FROM event_objects WHERE event_id IN ({placeholders})
                    ORDER BY object_type, object_key""",
                tuple(row["id"] for row in rows),
            ).fetchall():
                object_links.setdefault(link["event_id"], []).append(
                    {
                        "object_type": link["object_type"],
                        "object_key": link["object_key"],
                        "relationship": link["relationship"],
                    }
                )
    events = [
        {
            "id": row["id"],
            "import_id": row["import_id"],
            "case_key": row["case_key"],
            "event_identity": row["event_identity"],
            "activity": row["activity"],
            "recorded_at": row["recorded_at"],
            "lifecycle": row["lifecycle"],
            "role": row["role"],
            "row_locator": row["row_locator"],
            # R5-1: the physical line range and the record ordinal, apart from the
            # locator text. NULL for an event stored before they were recorded.
            "line_start": row["line_start"],
            "line_end": row["line_end"],
            "record_ordinal": row["record_ordinal"],
            # R6-1: "physical" (a line range, stored or recovered from the immutable
            # source) or "record_count" (the source could not be matched: the locator
            # text then counts records, not lines, and the reader must be told).
            "line_basis": "physical" if row["line_start"] is not None else "record_count",
            "recorded_instant": row["instant"],
            "ordering": row["ordering"],
            "parent_key": row["parent_key"],
            "object_type": row["object_type"],
            "disposition": row["disposition"],
            "purpose": row["purpose"],
            "amounts_usable": bool(row["amounts_usable"]),
            "objects": object_links.get(row["id"], []),
        }
        for row in rows
    ]
    # A case can legitimately appear under more than one parent (one item on two
    # open orders, one application with two offers). Taking the first event's
    # parent reported one and hid the others, and the sibling list then described
    # only that one.
    parent_keys = sorted({event["parent_key"] for event in events if event["parent_key"]})
    parent_key = parent_keys[0] if parent_keys else None
    siblings = []
    if parent_keys:
        # Handbook 5 line 266: "A second offer increases offer workload on an
        # existing application ... prevent duplicate aggregation." The sibling
        # list is what makes that visible, and it is de-duplicated by case key so
        # one child cannot be counted twice for the same parent.
        placeholders = ",".join("?" for _ in parent_keys)
        with db.connection() as connection:
            # Grouped by case key, not by (case key, object_type): a sibling list
            # answers "which other cases sit under this parent", and the same case
            # appearing twice with two object types is still one sibling. The type
            # is reported as the distinct set it actually is.
            rows = connection.execute(
                f"""SELECT case_key, GROUP_CONCAT(DISTINCT object_type) AS kinds
                    FROM case_events
                    WHERE blueprint_id=? AND parent_key IN ({placeholders}) AND case_key<>?
                    GROUP BY case_key
                    ORDER BY case_key""",
                (blueprint_id, *parent_keys, case_key),
            ).fetchall()
        siblings = [
            {
                "case_key": row["case_key"],
                "object_types": sorted((row["kinds"] or "case").split(",")),
            }
            for row in rows
        ]
    return {
        "case_key": case_key,
        "events": events,
        # A case read across imports is only as certain as its least certain
        # event: one import's tie or unknown order is not hidden by another's.
        "ordering": (
            max((event["ordering"] for event in events), key=("known", "tie", "unknown").index)
            if events
            else "unknown"
        ),
        "complete": any(event["lifecycle"] == "complete" for event in events),
        "parent_key": parent_key,
        "parent_keys": parent_keys,
        "siblings": siblings,
    }

# --- claim dependencies (handbook section 4 and 5) -------------------------


def _dependency(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "branch_id": row["branch_id"],
        "child_kind": row["child_kind"],
        "child_id": row["child_id"],
        "child_path": row["child_path"],
        "parent_kind": row["parent_kind"],
        "parent_id": row["parent_id"],
        "parent_field": row["parent_field"],
        "reviewed_scope": row["reviewed_scope"],
        "permission": row["permission"],
        "reviewer": row["reviewer"],
        "reviewed_at": row["reviewed_at"],
        "note": row["note"],
    }


def add_claim_dependency(db: Database, blueprint_id: str, payload: dict) -> dict:
    """Attach one reviewed parent to one dependent fact.

    Handbook section 5: "permission withdrawal must affect derived outputs and
    cached selections. An unknown parent blocks outward release of that fact."
    The row records the scope the reviewer saw, so a later withdrawal is a new
    fact rather than a silent rewrite of the evidence that supported the claim.
    """
    parent_kind = payload["parent_kind"]
    parent_id = payload["parent_id"]
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        branch_id = payload.get("branch_id")
        if branch_id:
            branch = connection.execute(
                "SELECT blueprint_id FROM branches WHERE id=?", (branch_id,)
            ).fetchone()
            if branch is None:
                raise ApiProblem(404, "not_found", "That branch does not exist.")
            if branch["blueprint_id"] != blueprint_id:
                raise ApiProblem(
                    422, "wrong_blueprint", "That branch belongs to a different blueprint."
                )
        # A parent that does not exist is recorded as unknown, never guessed:
        # the handbook asks for an explicit unknown lineage rather than a
        # plausible one.
        exists = True
        if parent_kind == "field_log":
            exists = (
                connection.execute(
                    "SELECT 1 FROM field_logs WHERE id=?", (parent_id,)
                ).fetchone()
                is not None
            )
        elif parent_kind in {"source", "source_span"}:
            exists = (
                connection.execute("SELECT 1 FROM sources WHERE id=?", (parent_id,)).fetchone()
                is not None
            )
        elif parent_kind in {"field", "calculation"}:
            # An internal reference is a branch field or a derived calculation. It
            # only counts as present when the branch's own graph has it; an id the
            # graph does not contain is unknown, not implicitly shareable.
            branch = (
                connection.execute(
                    "SELECT graph_json FROM branches WHERE id=?", (branch_id,)
                ).fetchone()
                if branch_id
                else connection.execute(
                    "SELECT graph_json FROM branches WHERE blueprint_id=? ORDER BY rowid LIMIT 1",
                    (blueprint_id,),
                ).fetchone()
            )
            graph = json.loads(branch["graph_json"]) if branch is not None else {}
            known = {node.get("id") for node in graph.get("nodes", [])}
            exists = parent_id in known
        permission = payload["permission"] if exists else "unknown"
        reviewed_scope = payload.get("reviewed_scope") or permission
        dependency_id = _new("dep")
        try:
            connection.execute(
                """INSERT INTO claim_dependencies(
                     id, blueprint_id, branch_id, child_kind, child_id, child_path,
                     parent_kind, parent_id, parent_field, reviewed_scope, permission,
                     reviewer, reviewed_at, note)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    dependency_id,
                    blueprint_id,
                    branch_id,
                    payload["child_kind"],
                    payload["child_id"],
                    payload.get("child_path", ""),
                    parent_kind,
                    parent_id,
                    payload.get("parent_field"),
                    reviewed_scope,
                    permission,
                    payload.get("reviewer"),
                    _now(),
                    payload.get("note", ""),
                ),
            )
        except Exception as error:
            if "UNIQUE" in str(error):
                raise ApiProblem(
                    409, "exists", "That parent is already attached to this fact."
                ) from error
            raise
        row = connection.execute(
            "SELECT * FROM claim_dependencies WHERE id=?", (dependency_id,)
        ).fetchone()
    return _dependency(row)


def list_claim_dependencies(db: Database, blueprint_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM claim_dependencies WHERE blueprint_id=? ORDER BY reviewed_at, id",
            (blueprint_id,),
        ).fetchall()
    return {"items": [_dependency(row) for row in rows], "total": len(rows)}


def outward_blockers(db: Database, blueprint_id: str) -> dict:
    """Which dependent facts an outward rendering must withhold, and why.

    Handbook section 5: traverse the dependency graph; a private or unknown
    parent blocks outward release of every fact that depends on it.
    """
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM claim_dependencies WHERE blueprint_id=?", (blueprint_id,)
        ).fetchall()
        # The permission that matters is the one in force NOW, not the one the
        # reviewer saw. Handbook 5: "permission withdrawal must affect derived
        # outputs and cached selections." Reading only the stored column meant a
        # source marked shareable at attachment, then withdrawn, still let every
        # dependent fact leave.
        current: dict[tuple[str, str], str] = {}
        # W3c: a withdrawal is its own record, read in this same transaction. A
        # withdrawn parent is "withdrawn" whatever its scope column says, and a
        # withdrawn child is blocked outright.
        withdrawn = {
            (item["subject_kind"], item["subject_id"]): item
            for item in withdrawn_subjects(connection, blueprint_id)
        }
        for row in rows:
            if row["parent_kind"] in {"source", "source_span"}:
                parent = connection.execute(
                    "SELECT * FROM sources WHERE id=?", (row["parent_id"],)
                ).fetchone()
                current[(row["parent_kind"], row["parent_id"])] = (
                    "withdrawn"
                    if ("source", row["parent_id"]) in withdrawn
                    # DATA-2: the effective scope (a stale projection is private).
                    else (effective_scope(connection, parent) if parent is not None else "missing")
                )
            elif row["parent_kind"] == "field_log":
                parent = connection.execute(
                    "SELECT share_scope FROM field_logs WHERE id=?", (row["parent_id"],)
                ).fetchone()
                current[(row["parent_kind"], row["parent_id"])] = (
                    "withdrawn"
                    if ("field_log", row["parent_id"]) in withdrawn
                    else (parent["share_scope"] if parent is not None else "missing")
                )
    blocked: dict[str, list[str]] = {}
    for (kind, identifier), item in withdrawn.items():
        if kind in {"field", "calculation", "document", "selection"}:
            blocked.setdefault(f"{kind}:{identifier}", []).append(
                f"{kind} {identifier} was withdrawn by {item['actor']} on "
                f"{item['recorded_at'][:10]}: {item['reason']}"
            )
    for row in rows:
        key = f"{row['child_kind']}:{row['child_id']}"
        # An unknown parent blocks: handbook 5 asks for an explicit unknown rather
        # than a plausible one, and a record that has disappeared cannot be shared.
        live = current.get((row["parent_kind"], row["parent_id"]))
        if live is None:
            # field/calculation parents are internal references; their stored
            # decision stands but an unknown one still blocks.
            live = row["permission"] if row["permission"] != "shareable" else "shareable"
        if live == "shareable" and row["permission"] == "shareable":
            continue
        if live == "shareable" and row["permission"] != "shareable":
            # A reviewer withheld this link, or its parent was unknown when they
            # looked. A later widening of the parent is not a review: the link has
            # never been cleared, so it blocks until someone attaches it again.
            blocked.setdefault(key, []).append(
                f"{row['child_kind']} {row['child_id']} depends on "
                f"{row['parent_kind']} {row['parent_id']}, which was {row['permission']} when it "
                "was attached and is shareable now; that widening is not a review"
            )
            continue
        reason = (
            f"{row['child_kind']} {row['child_id']} depends on "
            f"{row['parent_kind']} {row['parent_id']}, which is {live}"
        )
        blocked.setdefault(key, []).append(reason)

    # Handbook M1.4 / PROOF-2: "Traverse parents transitively, track visited
    # references, block missing or cyclic ancestry, and retain the reason path."
    # The direct pass above only saw one link, so a private source behind a
    # private-dependent intermediate still released the fact above it.
    def key_of(kind: str, identifier: str) -> str:
        return f"{kind}:{identifier}"

    # A cycle has no earlier blocked link to start from, so it is found first and
    # blocked on its own: an ancestry that cannot be ordered cannot be verified.
    adjacency: dict[str, set[str]] = {}
    for row in rows:
        adjacency.setdefault(key_of(row["child_kind"], row["child_id"]), set()).add(
            key_of(row["parent_kind"], row["parent_id"])
        )
    state: dict[str, int] = {}
    stack: list[str] = []
    cyclic: set[str] = set()

    def visit(node: str) -> None:
        state[node] = 1
        stack.append(node)
        for parent in adjacency.get(node, ()):
            if state.get(parent) == 1:
                cyclic.update(stack[stack.index(parent) :])
            elif parent not in state:
                visit(parent)
        stack.pop()
        state[node] = 2

    for node in list(adjacency):
        if node not in state:
            visit(node)
    for node in cyclic:
        blocked.setdefault(node, []).append(
            f"{node} participates in a dependency cycle, so its ancestry cannot be verified"
        )

    changed = True
    rounds = 0
    while changed and rounds <= len(rows):
        changed = False
        rounds += 1
        for row in rows:
            child = key_of(row["child_kind"], row["child_id"])
            parent = key_of(row["parent_kind"], row["parent_id"])
            if parent not in blocked:
                continue
            reason = (
                f"{row['child_kind']} {row['child_id']} depends on "
                f"{row['parent_kind']} {row['parent_id']}, which is itself blocked: "
                f"{blocked[parent][0]}"
            )
            if child not in blocked:
                blocked[child] = [reason]
                changed = True
            elif reason not in blocked[child]:
                blocked[child].append(reason)
    return {
        "blocked": sorted(blocked),
        "reasons": {key: reasons for key, reasons in sorted(blocked.items())},
    }


# --------------------------------------------------------------- W6b / M5.2 loop
#
# The failure-seeking loop's durable record (drift D-41, handbook M5.2/AI-2).
# The client owns the arithmetic — propose, validate, replay, challenge, decide —
# and this section owns the promises that a reload must not break:
#
#   * the run replays against the baseline it recorded, never the live branch;
#   * a settled proposal is charged once and never re-decided;
#   * a duplicate semantic fingerprint cannot be replayed inside one run;
#   * a revision names its parent and the failure it answers;
#   * a round stays inside the declared limits, and an operator stop is final.

#: What the loop counts as a hard failure, a domination and a stop. A run is only
#: comparable with a run under the same version.
LOOP_POLICY_VERSION = "loop-policy/1"
LOOP_MAX_PROPOSALS = 100
LOOP_MAX_ROUNDS = 100
LOOP_MAX_LIST = 200
LOOP_STATUSES = ("running", "paused", "stopped", "done", "no_acceptable_redesign")
LOOP_PROPOSAL_STATUSES = (
    "pending",
    "accepted",
    "rejected",
    "dominated",
    "unresolved",
    "blocked_pending_evidence",
)
#: A run in one of these states has an outcome; it is a record, not a draft.
LOOP_TERMINAL_STATUSES = ("stopped", "done", "no_acceptable_redesign")


def _canonical_json(value) -> str:
    """The one encoding used for stored loop payloads and their digests."""
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def _loop_baseline(baseline: dict) -> tuple[str, str]:
    """The frozen baseline exactly as it will be read back, and its digest.

    Card positions and container order are not part of the week that was replayed,
    so they are dropped before hashing: the same frozen week dragged around is the
    same baseline. Everything else — the counts, the pools, the gates, the case
    set — is in the digest, because every one of them can change a verdict.
    """
    frozen = json.loads(_canonical_json(baseline))
    if isinstance(frozen.get("nodes"), list):
        for node in frozen["nodes"]:
            if isinstance(node, dict):
                node.pop("position", None)
        for key in ("nodes", "edges"):
            if isinstance(frozen.get(key), list):
                frozen[key] = sorted(
                    frozen[key],
                    key=lambda item: str(item.get("id", "")) if isinstance(item, dict) else "",
                )
    stored = _canonical_json(frozen)
    return stored, hashlib.sha256(stored.encode("utf-8")).hexdigest()


def _loop_metrics(value) -> dict | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ApiProblem(422, "validation_error", "Metrics are an object or null.")
    units = value.get("units")
    minutes = value.get("minutes")
    for name, item in (("units", units), ("minutes", minutes)):
        if item is not None and (isinstance(item, bool) or not isinstance(item, (int, float))):
            raise ApiProblem(422, "validation_error", f"Metric {name} is a number or null.")
        if isinstance(item, float) and not math.isfinite(item):
            raise ApiProblem(422, "validation_error", f"Metric {name} must be finite.")
        if name == "minutes" and isinstance(item, (int, float)) and item < 0:
            raise ApiProblem(422, "validation_error", "Metric minutes is never negative.")
    return {"units": units, "minutes": minutes}


def _loop_string_list(value, field: str, limit: int = 40) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > limit:
        raise ApiProblem(422, "validation_error", f"{field} is at most {limit} entries.")
    for item in value:
        if not isinstance(item, str) or len(item) > 500:
            raise ApiProblem(422, "validation_error", f"Each {field} entry is at most 500 characters.")
    return list(value)


def _loop_proposal_values(payload: dict, round_number: int | None = None) -> dict:
    """Validate one proposal and return the stored column values.

    A revision names both its parent and the failure it answers, or neither: a
    proposal that points at an earlier one without saying what failed is not a
    revision, and a failure with no parent has nothing it is revising.
    """
    proposal_id = payload.get("proposal_id")
    if not isinstance(proposal_id, str) or not proposal_id.strip() or len(proposal_id) > 80:
        raise ApiProblem(422, "validation_error", "A proposal id is 1 to 80 characters.")
    title = payload.get("title")
    if not isinstance(title, str) or not title.strip() or len(title) > 200:
        raise ApiProblem(422, "validation_error", "A proposal title is 1 to 200 characters.")
    fingerprint = payload.get("semantic_fingerprint")
    if not isinstance(fingerprint, str) or not fingerprint.strip() or len(fingerprint) > 160:
        raise ApiProblem(
            422, "validation_error", "A semantic fingerprint is 1 to 160 characters."
        )
    status = payload.get("status", "pending")
    if status not in LOOP_PROPOSAL_STATUSES:
        raise ApiProblem(422, "validation_error", "Unknown proposal status.")
    parent = payload.get("parent_proposal_id")
    addresses = payload.get("addresses")
    if parent is not None and (not isinstance(parent, str) or not parent.strip()):
        raise ApiProblem(422, "validation_error", "A parent proposal id is a non-empty string.")
    if addresses is not None and (
        not isinstance(addresses, str) or not addresses.strip() or len(addresses) > 500
    ):
        raise ApiProblem(422, "validation_error", "Addressed failure is 1 to 500 characters.")
    if (parent is None) != (addresses is None):
        raise ApiProblem(
            422,
            "validation_error",
            "A revised candidate names both the proposal it revises and the failure it answers.",
        )
    reason = payload.get("reason", "")
    if not isinstance(reason, str) or len(reason) > 1000:
        raise ApiProblem(422, "validation_error", "A proposal reason is at most 1000 characters.")
    hard_failure = payload.get("hard_failure")
    if hard_failure is not None and (not isinstance(hard_failure, str) or len(hard_failure) > 1000):
        raise ApiProblem(422, "validation_error", "A hard failure is at most 1000 characters.")
    cost = payload.get("cost_minutes", 0)
    if isinstance(cost, bool) or not isinstance(cost, (int, float)) or not math.isfinite(cost) or cost < 0:
        raise ApiProblem(422, "validation_error", "The replay cost is zero or more minutes.")
    # The route sends charged=None when the caller did not say; a settled verdict is
    # charged by definition, and a pending one has not been replayed yet.
    charged_value = payload.get("charged")
    charged = (status != "pending") if charged_value is None else bool(charged_value)
    if charged and status == "pending":
        raise ApiProblem(
            422, "validation_error", "A proposal that is still pending has not been charged."
        )
    if status == "blocked_pending_evidence" and charged:
        raise ApiProblem(
            422,
            "validation_error",
            "A candidate blocked pending evidence was never replayed, so nothing is charged.",
        )
    blocked_on = _loop_string_list(payload.get("blocked_on"), "blocked_on", 20)
    if status == "blocked_pending_evidence" and not blocked_on:
        raise ApiProblem(
            422,
            "validation_error",
            "A candidate blocked pending evidence names the conditions it is waiting for.",
        )
    if status != "blocked_pending_evidence" and blocked_on:
        raise ApiProblem(
            422, "validation_error", "Only a blocked candidate names the conditions it waits for."
        )
    metrics = _loop_metrics(payload.get("metrics"))
    return {
        "proposal_id": proposal_id,
        "round": round_number if round_number is not None else int(payload.get("round", 1)),
        "parent_proposal_id": parent,
        "title": title,
        "semantic_fingerprint": fingerprint,
        "addresses": addresses,
        "status": status,
        "reason": reason,
        "hard_failure": hard_failure,
        "blocked_on": blocked_on,
        "counterexamples": _loop_string_list(payload.get("counterexamples"), "counterexamples"),
        "new_costs": _loop_string_list(payload.get("new_costs"), "new_costs"),
        "metrics": metrics,
        "cost_minutes": float(cost),
        "charged": 1 if charged else 0,
    }


def _loop_run_values(payload: dict) -> dict:
    objective = payload.get("objective")
    if not isinstance(objective, str) or not objective.strip() or len(objective) > 500:
        raise ApiProblem(422, "validation_error", "The objective is 1 to 500 characters.")
    baseline_run_id = payload.get("baseline_run_id")
    if (
        not isinstance(baseline_run_id, str)
        or not baseline_run_id.strip()
        or len(baseline_run_id) > 120
    ):
        raise ApiProblem(422, "validation_error", "A baseline run id is 1 to 120 characters.")
    policy_version = payload.get("policy_version", LOOP_POLICY_VERSION)
    if not isinstance(policy_version, str) or not policy_version.strip() or len(policy_version) > 40:
        raise ApiProblem(422, "validation_error", "A policy version is 1 to 40 characters.")
    max_proposals = payload.get("max_proposals")
    if isinstance(max_proposals, bool) or not isinstance(max_proposals, int):
        raise ApiProblem(422, "validation_error", "Maximum proposals is a whole number.")
    if not 1 <= max_proposals <= LOOP_MAX_PROPOSALS:
        raise ApiProblem(
            422, "validation_error", f"Maximum proposals is 1 to {LOOP_MAX_PROPOSALS}."
        )
    max_rounds = payload.get("max_rounds")
    if isinstance(max_rounds, bool) or not isinstance(max_rounds, int):
        raise ApiProblem(422, "validation_error", "Maximum rounds is a whole number.")
    if not 1 <= max_rounds <= LOOP_MAX_ROUNDS:
        raise ApiProblem(422, "validation_error", f"Maximum rounds is 1 to {LOOP_MAX_ROUNDS}.")
    budget = payload.get("budget")
    if not isinstance(budget, dict):
        raise ApiProblem(422, "validation_error", "A loop run declares its replay budget.")
    max_replays = budget.get("max_replays")
    if isinstance(max_replays, bool) or not isinstance(max_replays, int) or not 0 <= max_replays <= 1000:
        raise ApiProblem(422, "validation_error", "The replay budget is 0 to 1000 replays.")
    max_minutes = budget.get("max_minutes")
    if (
        isinstance(max_minutes, bool)
        or not isinstance(max_minutes, (int, float))
        or not math.isfinite(max_minutes)
        or not 0 <= max_minutes <= 100000
    ):
        raise ApiProblem(422, "validation_error", "The minute budget is 0 to 100000 minutes.")
    baseline = payload.get("baseline")
    if (
        not isinstance(baseline, dict)
        or not isinstance(baseline.get("nodes"), list)
        or not isinstance(baseline.get("edges"), list)
    ):
        raise ApiProblem(
            422,
            "validation_error",
            "A loop run stores the frozen baseline it ran against: its nodes and edges.",
        )
    fingerprint = payload.get("semantic_fingerprint")
    if not isinstance(fingerprint, str) or not fingerprint.strip() or len(fingerprint) > 160:
        raise ApiProblem(422, "validation_error", "A run fingerprint is 1 to 160 characters.")
    status = payload.get("status", "running")
    if status not in LOOP_STATUSES:
        raise ApiProblem(422, "validation_error", "Unknown loop run status.")
    stopping_reason = payload.get("stopping_reason")
    if stopping_reason is not None and (
        not isinstance(stopping_reason, str) or len(stopping_reason) > 1000
    ):
        raise ApiProblem(422, "validation_error", "A stopping reason is at most 1000 characters.")
    return {
        "objective": objective,
        "baseline_run_id": baseline_run_id,
        "policy_version": policy_version,
        "max_proposals": max_proposals,
        "max_rounds": max_rounds,
        "budget": {"max_replays": max_replays, "max_minutes": float(max_minutes)},
        "baseline": baseline,
        "semantic_fingerprint": fingerprint,
        "status": status,
        "stopping_reason": stopping_reason,
    }


def _loop_proposal(row) -> dict:
    return {
        "proposal_id": row["id"],
        "round": row["round"],
        "parent_proposal_id": row["parent_proposal_id"],
        "title": row["title"],
        "semantic_fingerprint": row["semantic_fingerprint"],
        "addresses": row["addresses"],
        "status": row["status"],
        "reason": row["reason"],
        "hard_failure": row["hard_failure"],
        "blocked_on": _json_or_none(row["blocked_on_json"]) or [],
        "counterexamples": _json_or_none(row["counterexamples_json"]) or [],
        "new_costs": _json_or_none(row["new_costs_json"]) or [],
        "metrics": _json_or_none(row["metrics_json"]),
        "cost_minutes": row["cost_minutes"],
        "charged": bool(row["charged"]),
        "settled_at": row["settled_at"],
        "created_at": row["created_at"],
    }


def _loop_run(row, proposals: list[dict]) -> dict:
    replays = sum(1 for proposal in proposals if proposal["charged"])
    spent = round(sum(proposal["cost_minutes"] for proposal in proposals if proposal["charged"]), 3)
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "branch_id": row["branch_id"],
        "baseline_run_id": row["baseline_run_id"],
        "baseline_digest": row["baseline_digest"],
        "baseline": json.loads(row["baseline_json"]),
        "objective": row["objective"],
        "policy_version": row["policy_version"],
        "max_proposals": row["max_proposals"],
        "max_rounds": row["max_rounds"],
        "budget": json.loads(row["budget_json"]),
        "status": row["status"],
        "rounds": row["rounds"],
        "parent_proposal_id": row["parent_proposal_id"],
        "semantic_fingerprint": row["semantic_fingerprint"],
        "counterexamples": _json_or_none(row["counterexamples_json"]) or [],
        "new_costs": _json_or_none(row["new_costs_json"]) or [],
        "unresolved_evidence": _json_or_none(row["unresolved_evidence_json"]) or [],
        "stopping_reason": row["stopping_reason"],
        "replays": replays,
        "spent_minutes": spent,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "proposals": proposals,
    }


def _require_branch_of_blueprint(connection, blueprint_id: str, branch_id: str) -> None:
    found = connection.execute(
        "SELECT graph_json FROM branches WHERE id=? AND blueprint_id=?", (branch_id, blueprint_id)
    ).fetchone()
    if found is None:
        raise ApiProblem(422, "invalid_reference", "That branch is not in this blueprint.")
    plan_boundary.require_legacy(found["graph_json"])


def _require_loop_run(connection, blueprint_id: str, run_id: str):
    """The run, scoped to its notebook. Another notebook's run is simply not there."""
    row = connection.execute(
        "SELECT * FROM loop_runs WHERE id=? AND blueprint_id=?", (run_id, blueprint_id)
    ).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "That loop run does not exist in this blueprint.")
    return row


def _loop_proposals_for(connection, run_id: str) -> list[dict]:
    rows = connection.execute(
        "SELECT * FROM loop_proposals WHERE loop_run_id=? ORDER BY round, rowid", (run_id,)
    ).fetchall()
    return [_loop_proposal(row) for row in rows]


def _loop_budget_totals(proposals) -> tuple[int, float]:
    replays = sum(1 for proposal in proposals if proposal["charged"])
    minutes = round(sum(proposal["cost_minutes"] for proposal in proposals if proposal["charged"]), 3)
    return replays, minutes


def _loop_budget_value(budget) -> dict:
    """Validate a restated budget exactly as a run create validates its own."""
    if not isinstance(budget, dict):
        raise ApiProblem(422, "validation_error", "A loop run declares its replay budget.")
    max_replays = budget.get("max_replays")
    if (
        isinstance(max_replays, bool)
        or not isinstance(max_replays, int)
        or not 0 <= max_replays <= 1000
    ):
        raise ApiProblem(422, "validation_error", "The replay budget is 0 to 1000 replays.")
    max_minutes = budget.get("max_minutes")
    if (
        isinstance(max_minutes, bool)
        or not isinstance(max_minutes, (int, float))
        or not math.isfinite(max_minutes)
        or not 0 <= max_minutes <= 100000
    ):
        raise ApiProblem(422, "validation_error", "The minute budget is 0 to 100000 minutes.")
    return {"max_replays": max_replays, "max_minutes": float(max_minutes)}


def _loop_budget_refusal(budget: dict, replays: int, minutes: float) -> None:
    if replays > budget["max_replays"]:
        raise ApiProblem(
            409,
            "loop_budget",
            f"The replay budget is {budget['max_replays']} replay(s); this round would make "
            f"{replays}.",
            {"max_replays": budget["max_replays"], "replays": replays},
        )
    if minutes > budget["max_minutes"] + 1e-9:
        raise ApiProblem(
            409,
            "loop_budget",
            f"The minute budget is {budget['max_minutes']}; this round would spend {minutes}.",
            {"max_minutes": budget["max_minutes"], "spent_minutes": minutes},
        )


def _insert_loop_proposal(connection, run_id: str, values: dict) -> None:
    connection.execute(
        """INSERT INTO loop_proposals(id,loop_run_id,round,parent_proposal_id,title,
                                      semantic_fingerprint,addresses,status,reason,hard_failure,
                                      blocked_on_json,counterexamples_json,new_costs_json,
                                      metrics_json,cost_minutes,charged,settled_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?=1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END)""",
        (
            values["proposal_id"],
            run_id,
            values["round"],
            values["parent_proposal_id"],
            values["title"],
            values["semantic_fingerprint"],
            values["addresses"],
            values["status"],
            values["reason"],
            values["hard_failure"],
            _encoded(values["blocked_on"]),
            _encoded(values["counterexamples"]),
            _encoded(values["new_costs"]),
            _encoded(values["metrics"]) if values["metrics"] is not None else None,
            values["cost_minutes"],
            values["charged"],
            values["charged"],
        ),
    )


def _settle_loop_proposal(connection, run_id: str, current, values: dict) -> None:
    """Move a pending proposal to its settled verdict, charging it exactly once.

    The row is updated only while it is uncharged; a second call with the same
    verdict is therefore a no-op rather than a second replay, and a different
    verdict on an already settled row is a conflict, not an edit.
    """
    if current["charged"]:
        same = (
            current["status"] == values["status"]
            and current["reason"] == values["reason"]
            and (current["hard_failure"] or None) == (values["hard_failure"] or None)
            and round(current["cost_minutes"], 6) == round(values["cost_minutes"], 6)
        )
        if not same:
            raise ApiProblem(
                409,
                "loop_settled",
                f"Proposal {current['id']} was already settled as {current['status']}; "
                "a settled replay is not re-decided.",
                {"proposal_id": current["id"], "status": current["status"]},
            )
        return
    updated = connection.execute(
        """UPDATE loop_proposals
           SET status=?,reason=?,hard_failure=?,blocked_on_json=?,counterexamples_json=?,
               new_costs_json=?,metrics_json=?,cost_minutes=?,charged=?,
               settled_at=CASE WHEN ?=1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END
           WHERE loop_run_id=? AND id=? AND charged=0""",
        (
            values["status"],
            values["reason"],
            values["hard_failure"],
            _encoded(values["blocked_on"]),
            _encoded(values["counterexamples"]),
            _encoded(values["new_costs"]),
            _encoded(values["metrics"]) if values["metrics"] is not None else None,
            values["cost_minutes"],
            values["charged"],
            values["charged"],
            run_id,
            current["id"],
        ),
    )
    if updated.rowcount != 1:
        raise ApiProblem(
            409,
            "loop_settled",
            f"Proposal {current['id']} was settled by another writer; reload before advancing.",
            {"proposal_id": current["id"]},
        )


def create_loop_run(db: Database, blueprint_id: str, payload: dict) -> dict:
    """Record a loop run, its frozen baseline and its first round in one transaction.

    The digest is computed here from the baseline bytes, never accepted from the
    caller: the run's identity is what was replayed, not what was claimed.
    """
    values = _loop_run_values(payload)
    first_round = int(payload.get("round", 1))
    if first_round < 1:
        raise ApiProblem(422, "validation_error", "A round is one or more.")
    # Each proposal carries the round it was settled in; a create writes a whole run,
    # not only its first round, so the ledger keeps its history.
    proposals = [_loop_proposal_values(item, None) for item in payload.get("proposals") or []]
    if len(proposals) > values["max_proposals"]:
        raise ApiProblem(
            409,
            "loop_limit",
            f"This run allows {values['max_proposals']} proposal(s); the round has {len(proposals)}.",
            {"max_proposals": values["max_proposals"], "proposals": len(proposals)},
        )
    if first_round > values["max_rounds"]:
        raise ApiProblem(
            409,
            "loop_limit",
            f"This run allows {values['max_rounds']} round(s); round {first_round} is beyond it.",
            {"max_rounds": values["max_rounds"], "round": first_round},
        )
    stored, digest = _loop_baseline(values["baseline"])
    with db.write() as connection:
        _require_blueprint(connection, blueprint_id)
        _require_branch_of_blueprint(connection, blueprint_id, payload["branch_id"])
        # An ownership check on the baseline when it names a recorded decision run.
        recorded = connection.execute(
            "SELECT blueprint_id,engine_version FROM decision_runs WHERE id=?", (values["baseline_run_id"],)
        ).fetchone()
        if recorded is not None and recorded["blueprint_id"] != blueprint_id:
            raise ApiProblem(
                422,
                "invalid_reference",
                "That baseline run belongs to another blueprint.",
            )
        if recorded is not None and recorded["engine_version"] in replay.PLAN_ENGINES:
            raise ApiProblem(422, "unsupported_plan_operation",
                             "A plan cannot be used as the baseline for a legacy stress loop.")
        run_id = payload.get("run_id") or _new("loop")
        try:
            connection.execute(
                """INSERT INTO loop_runs(id,blueprint_id,branch_id,baseline_run_id,baseline_digest,
                                          baseline_json,objective,policy_version,max_proposals,
                                          max_rounds,budget_json,status,rounds,parent_proposal_id,
                                          semantic_fingerprint,counterexamples_json,new_costs_json,
                                          unresolved_evidence_json,stopping_reason)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    run_id,
                    blueprint_id,
                    payload["branch_id"],
                    values["baseline_run_id"],
                    digest,
                    stored,
                    values["objective"],
                    values["policy_version"],
                    values["max_proposals"],
                    values["max_rounds"],
                    _encoded(values["budget"]),
                    values["status"],
                    # Rounds count settlements, not proposals: a round of pending
                    # candidates is written first and settles on the next advance.
                    0,
                    payload.get("parent_proposal_id"),
                    values["semantic_fingerprint"],
                    _encoded(_loop_string_list(payload.get("counterexamples"), "counterexamples")),
                    _encoded(_loop_string_list(payload.get("new_costs"), "new_costs")),
                    _encoded(
                        _loop_string_list(payload.get("unresolved_evidence"), "unresolved_evidence")
                    ),
                    values["stopping_reason"],
                ),
            )
        except sqlite3.IntegrityError as problem:
            if "loop_runs.id" in str(problem) or "UNIQUE constraint failed: loop_runs.id" in str(problem):
                raise ApiProblem(409, "loop_exists", "That loop run already exists.") from problem
            raise
        seen: set[str] = set()
        for proposal in proposals:
            if proposal["semantic_fingerprint"] in seen:
                raise ApiProblem(
                    409,
                    "duplicate_fingerprint",
                    "Two proposals in this round are the same candidate; the second is not "
                    "replayed.",
                    {"semantic_fingerprint": proposal["semantic_fingerprint"]},
                )
            seen.add(proposal["semantic_fingerprint"])
            try:
                _insert_loop_proposal(connection, run_id, proposal)
            except sqlite3.IntegrityError as problem:
                if "loop_proposals.loop_run_id, loop_proposals.semantic_fingerprint" in str(problem):
                    raise ApiProblem(
                        409,
                        "duplicate_fingerprint",
                        "That candidate is already in this run; it is not replayed twice.",
                        {"semantic_fingerprint": proposal["semantic_fingerprint"]},
                    ) from problem
                raise
        stored_proposals = _loop_proposals_for(connection, run_id)
        settled_rounds = max(
            (proposal["round"] for proposal in stored_proposals if proposal["charged"]),
            default=0,
        )
        if settled_rounds:
            connection.execute(
                "UPDATE loop_runs SET rounds=? WHERE id=?", (settled_rounds, run_id)
            )
        replays, spent = _loop_budget_totals(stored_proposals)
        _loop_budget_refusal(values["budget"], replays, spent)
        row = _require_loop_run(connection, blueprint_id, run_id)
    return _loop_run(row, stored_proposals)


def get_loop_run(db: Database, blueprint_id: str, run_id: str) -> dict:
    with db.connection() as connection:
        row = _require_loop_run(connection, blueprint_id, run_id)
        proposals = _loop_proposals_for(connection, run_id)
    return {"run": _loop_run(row, proposals)}


def list_loop_runs(db: Database, blueprint_id: str, limit: int = 50) -> dict:
    if not 1 <= limit <= LOOP_MAX_LIST:
        raise ApiProblem(422, "validation_error", f"The limit is 1 to {LOOP_MAX_LIST}.")
    with db.connection() as connection:
        _require_blueprint(connection, blueprint_id)
        rows = connection.execute(
            "SELECT * FROM loop_runs WHERE blueprint_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?",
            (blueprint_id, limit),
        ).fetchall()
        items = [_loop_run(row, _loop_proposals_for(connection, row["id"])) for row in rows]
    return {"items": items, "limit": limit}


def advance_loop_run(db: Database, blueprint_id: str, run_id: str, payload: dict) -> dict:
    """Resume or advance one round: settle what is pending, charge each replay once.

    A round is written as a whole. Proposals the caller repeats from the previous
    round are matched by id: an already settled one must carry the same verdict and
    costs nothing, a pending one is settled now, and a new one is inserted with its
    parent and the failure it answers. A different verdict for a settled proposal
    is refused, so a reloaded client cannot replay a settled candidate twice.
    """
    round_number = payload.get("round")
    if isinstance(round_number, bool) or not isinstance(round_number, int) or round_number < 1:
        raise ApiProblem(422, "validation_error", "Advancing names the round it writes.")
    status = payload.get("status")
    if status not in LOOP_STATUSES:
        raise ApiProblem(422, "validation_error", "Unknown loop run status.")
    stopping_reason = payload.get("stopping_reason")
    if stopping_reason is not None and (
        not isinstance(stopping_reason, str) or len(stopping_reason) > 1000
    ):
        raise ApiProblem(422, "validation_error", "A stopping reason is at most 1000 characters.")
    incoming = [
        _loop_proposal_values(item, round_number) for item in payload.get("proposals") or []
    ]
    # A resume may restate the budget it advances under. It is validated here as
    # well as by the route, so a direct store caller cannot skip the check.
    restated = payload.get("budget")
    restated_budget = _loop_budget_value(restated) if restated is not None else None
    with db.write() as connection:
        run = _require_loop_run(connection, blueprint_id, run_id)
        if run["status"] in LOOP_TERMINAL_STATUSES:
            raise ApiProblem(
                409,
                "loop_terminal",
                f"This run is {run['status']}; it is a record, not a draft. Create a new run.",
                {"status": run["status"]},
            )
        if round_number != run["rounds"] + 1:
            raise ApiProblem(
                409,
                "loop_round_conflict",
                f"The run is at round {run['rounds']}; the next round is {run['rounds'] + 1}, "
                f"not {round_number}.",
                {"rounds": run["rounds"], "round": round_number},
            )
        if round_number > run["max_rounds"]:
            raise ApiProblem(
                409,
                "loop_limit",
                f"This run allows {run['max_rounds']} round(s); round {round_number} is beyond it.",
                {"max_rounds": run["max_rounds"], "round": round_number},
            )
        # A run's budget is frozen with its baseline: it is never restated upward
        # or downward in place. A caller may send the stored budget to prove what
        # it is resuming under; anything else is a new run, not a resume.
        stored_budget = json.loads(run["budget_json"])
        if restated_budget is not None and (
            restated_budget["max_replays"] != stored_budget["max_replays"]
            or abs(restated_budget["max_minutes"] - stored_budget["max_minutes"]) > 1e-9
        ):
            raise ApiProblem(
                409,
                "loop_budget",
                "A run's budget is fixed when it starts: resume posts the stored budget, "
                "and a different budget starts a new run.",
                {"stored": stored_budget, "requested": restated_budget},
            )
        existing = {row["id"]: row for row in connection.execute(
            "SELECT * FROM loop_proposals WHERE loop_run_id=?", (run_id,)
        ).fetchall()}
        for values in incoming:
            current = existing.get(values["proposal_id"])
            parent = values["parent_proposal_id"]
            if parent is not None and parent not in existing:
                raise ApiProblem(
                    422,
                    "invalid_reference",
                    "A revised candidate names an earlier proposal of the same run.",
                    {"parent_proposal_id": parent},
                )
            if current is None:
                if len(existing) + 1 > run["max_proposals"]:
                    raise ApiProblem(
                        409,
                        "loop_limit",
                        f"This run allows {run['max_proposals']} proposal(s); this round would "
                        f"make {len(existing) + 1}.",
                        {"max_proposals": run["max_proposals"], "proposals": len(existing) + 1},
                    )
                reused = connection.execute(
                    "SELECT id FROM loop_proposals WHERE loop_run_id=? AND semantic_fingerprint=?",
                    (run_id, values["semantic_fingerprint"]),
                ).fetchone()
                if reused is not None:
                    raise ApiProblem(
                        409,
                        "duplicate_fingerprint",
                        f"That candidate is already proposal {reused['id']} in this run; it is not "
                        "replayed twice.",
                        {"semantic_fingerprint": values["semantic_fingerprint"]},
                    )
                _insert_loop_proposal(connection, run_id, values)
                existing[values["proposal_id"]] = {"id": values["proposal_id"], "charged": 0}
            else:
                _settle_loop_proposal(connection, run_id, current, values)
        # The budget is checked against the whole ledger, inside the same
        # transaction, so a rollback leaves no half-charged round.
        stored_proposals = _loop_proposals_for(connection, run_id)
        replays, spent = _loop_budget_totals(stored_proposals)
        _loop_budget_refusal(stored_budget, replays, spent)
        # A round that does not restate the run's identity keeps it: only a round
        # that names its revision parent or a new fingerprint moves them.
        parent_value = payload.get("parent_proposal_id") or run["parent_proposal_id"]
        fingerprint_value = payload.get("semantic_fingerprint") or run["semantic_fingerprint"]
        connection.execute(
            """UPDATE loop_runs
               SET status=?,rounds=?,parent_proposal_id=?,semantic_fingerprint=?,
                   counterexamples_json=?,new_costs_json=?,unresolved_evidence_json=?,
                   stopping_reason=?,
                   updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id=?""",
            (
                status,
                round_number,
                parent_value,
                fingerprint_value,
                _encoded(
                    _loop_string_list(
                        payload.get("counterexamples"), "counterexamples"
                    )
                    if payload.get("counterexamples") is not None
                    else _json_or_none(run["counterexamples_json"]) or []
                ),
                _encoded(
                    _loop_string_list(payload.get("new_costs"), "new_costs")
                    if payload.get("new_costs") is not None
                    else _json_or_none(run["new_costs_json"]) or []
                ),
                _encoded(
                    _loop_string_list(
                        payload.get("unresolved_evidence"), "unresolved_evidence"
                    )
                    if payload.get("unresolved_evidence") is not None
                    else _json_or_none(run["unresolved_evidence_json"]) or []
                ),
                stopping_reason,
                run_id,
            ),
        )
        row = _require_loop_run(connection, blueprint_id, run_id)
    return _loop_run(row, stored_proposals)


def stop_loop_run(db: Database, blueprint_id: str, run_id: str, payload: dict) -> dict:
    """The operator stops the loop: final, and idempotent for the same stop."""
    reason = payload.get("reason")
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 300:
        raise ApiProblem(422, "validation_error", "A stop reason is 1 to 300 characters.")
    with db.write() as connection:
        run = _require_loop_run(connection, blueprint_id, run_id)
        if run["status"] == "stopped":
            proposals = _loop_proposals_for(connection, run_id)
            return _loop_run(run, proposals)
        if run["status"] in ("done", "no_acceptable_redesign"):
            raise ApiProblem(
                409,
                "loop_terminal",
                f"This run already finished as {run['status']}; its outcome stands.",
                {"status": run["status"]},
            )
        connection.execute(
            """UPDATE loop_runs
               SET status='stopped',stopping_reason=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id=?""",
            (reason, run_id),
        )
        row = _require_loop_run(connection, blueprint_id, run_id)
        proposals = _loop_proposals_for(connection, run_id)
    return _loop_run(row, proposals)


# ---------------------------------------------------------------- D-72 friction

FRICTION_DEFAULT_RATE_CENTS_PER_HOUR = 6_000
FRICTION_MAX_PURCHASES = 20


def _friction_refusal(problem: friction.FrictionError) -> ApiProblem:
    """A record or purchase the D-72 module refuses is a 422, not a 500."""
    return ApiProblem(422, "invalid_friction", str(problem))


def _friction_record_from(payload: dict) -> friction.FrictionRecord:
    try:
        return friction.FrictionRecord(
            actor=payload.get("actor", ""),
            case=payload.get("case_ref") or payload.get("case", ""),
            task=payload.get("task", ""),
            consequence=payload.get("consequence", ""),
            who_paid=payload.get("paid_by") or payload.get("who_paid", ""),
            source_version=payload.get("source_version", ""),
            event_time=payload.get("observed_on") or payload.get("event_time", ""),
            observation_type=payload.get("observation_type", ""),
            possible_rival=payload.get("rival") or payload.get("possible_rival", ""),
            cost_category=payload.get("cost_category"),
            observed_numerator=payload.get("observed_numerator"),
            observed_denominator=payload.get("observed_denominator"),
            observed_period=payload.get("observed_period"),
            incident_ref=payload.get("incident_ref"),
            incident_kind=payload.get("incident_kind"),
        )
    except friction.FrictionError as problem:
        raise _friction_refusal(problem) from problem


def _friction_permitted_by(payload: dict) -> str:
    """D-72: friction is recorded only with permission.

    The column is NOT NULL and non-empty in the schema as well, so a raw writer
    cannot bypass the gate either.
    """
    permitted_by = payload.get("permitted_by")
    if not isinstance(permitted_by, str) or not permitted_by.strip():
        raise ApiProblem(
            422,
            "permission_required",
            "Name who permitted recording this friction; no record is written without permission.",
        )
    permitted_by = permitted_by.strip()
    if any("\ud800" <= character <= "\udfff" for character in permitted_by):
        raise ApiProblem(422, "invalid_friction", "permitted_by contains an unpaired surrogate")
    if len(permitted_by) > 200:
        raise ApiProblem(422, "invalid_friction", "permitted_by is longer than 200 characters")
    return permitted_by


def _friction_purchases_from(
    payload: dict, record: friction.FrictionRecord
) -> list[friction.InformationPurchase]:
    raw_purchases = payload.get("purchases") or []
    if not isinstance(raw_purchases, list):
        raise ApiProblem(422, "invalid_friction", "purchases is not a list")
    if len(raw_purchases) > FRICTION_MAX_PURCHASES:
        raise ApiProblem(
            422,
            "invalid_friction",
            f"At most {FRICTION_MAX_PURCHASES} information purchases are stored with one record.",
        )
    purchases: list[friction.InformationPurchase] = []
    for raw in raw_purchases:
        if not isinstance(raw, dict):
            raise ApiProblem(422, "invalid_friction", "an information purchase is not an object")
        question = raw.get("question")
        if not isinstance(question, str) or not question.strip():
            # The panel's one purchase names the answerer, cost, outcomes and next
            # action; the question is the task it would answer. A caller may state
            # a more specific one and that is what is stored.
            # Both inputs may be 500 characters; clip each so the derived
            # question stays inside the 1,000-character contract.
            question = (
                f"What would answer {record.task[:400]} for {record.case[:400]}?"
            )
        outcomes: list[friction.CandidateOutcome] = []
        raw_outcomes = raw.get("candidate_outcomes") or []
        if not isinstance(raw_outcomes, list):
            raise ApiProblem(422, "invalid_friction", "candidate_outcomes is not a list")
        for candidate in raw_outcomes:
            if not isinstance(candidate, dict):
                raise ApiProblem(
                    422, "invalid_friction", "a candidate outcome is not an object"
                )
            try:
                outcomes.append(
                    friction.CandidateOutcome(
                        outcome=candidate.get("outcome", ""),
                        probability_bps=candidate.get("probability_bps"),
                        decision_swing_cents=candidate.get("decision_swing_cents"),
                        changes_next_action=candidate.get("changes_next_action"),
                    )
                )
            except friction.FrictionError as problem:
                raise _friction_refusal(problem) from problem
        loaded_rate = raw.get("loaded_rate_cents_per_hour", FRICTION_DEFAULT_RATE_CENTS_PER_HOUR)
        try:
            purchases.append(
                friction.InformationPurchase(
                    question=question.strip(),
                    answerer=raw.get("answerer", ""),
                    evidence_cost_minutes=raw.get("evidence_cost_minutes", 0),
                    loaded_rate_cents_per_hour=loaded_rate,
                    candidate_outcomes=outcomes,
                    next_action=raw.get("next_action", ""),
                )
            )
        except friction.FrictionError as problem:
            raise _friction_refusal(problem) from problem
    # An identical purchase adds no question and would otherwise rank twice.
    unique: list[friction.InformationPurchase] = []
    seen: set[str] = set()
    for item in purchases:
        data = item.to_dict()
        data["candidate_outcomes"] = sorted(
            data["candidate_outcomes"],
            key=lambda outcome: (
                outcome["outcome"],
                -1 if outcome["probability_bps"] is None else outcome["probability_bps"],
                -1 if outcome["decision_swing_cents"] is None else outcome["decision_swing_cents"],
                outcome.get("changes_next_action") or "",
            ),
        )
        key = json.dumps(data, sort_keys=True, separators=(",", ":"))
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)
    return unique


def _friction_packet_from_row(row) -> dict:
    """Re-derive the packet from the stored facts, never from a stored copy."""
    try:
        record = friction.FrictionRecord(
            actor=row["actor"],
            case=row["case_ref"],
            task=row["task"],
            consequence=row["consequence"],
            who_paid=row["paid_by"],
            source_version=row["source_version"],
            event_time=row["observed_on"],
            observation_type=row["observation_type"],
            possible_rival=row["rival"],
            cost_category=row["cost_category"],
            observed_numerator=row["observed_numerator"],
            observed_denominator=row["observed_denominator"],
            observed_period=row["observed_period"],
            incident_ref=row["incident_ref"],
            incident_kind=row["incident_kind"],
        )
        stored = json.loads(row["purchases_json"])
        purchases: list[friction.InformationPurchase] = []
        for item in stored:
            outcomes = [
                friction.CandidateOutcome(
                    outcome=candidate["outcome"],
                    probability_bps=candidate.get("probability_bps"),
                    decision_swing_cents=candidate.get("decision_swing_cents"),
                    changes_next_action=candidate.get("changes_next_action"),
                )
                for candidate in item["candidate_outcomes"]
            ]
            purchases.append(
                friction.InformationPurchase(
                    question=item["question"],
                    answerer=item["answerer"],
                    evidence_cost_minutes=item["evidence_cost_minutes"],
                    loaded_rate_cents_per_hour=item["loaded_rate_cents_per_hour"],
                    candidate_outcomes=outcomes,
                    next_action=item["next_action"],
                )
            )
        packet = friction.friction_packet(record, purchases)
    except (friction.FrictionError, KeyError, TypeError, ValueError) as problem:
        raise ApiProblem(
            500,
            "unreadable_friction",
            "The stored friction record is not readable.",
            {"detail": str(problem)},
        ) from problem
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "permitted_by": row["permitted_by"],
        "created_at": row["created_at"],
        **packet,
    }


def _require_friction_record(connection, blueprint_id: str, record_id: str):
    row = connection.execute(
        "SELECT * FROM friction_records WHERE blueprint_id=? AND id=?",
        (blueprint_id, record_id),
    ).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "That friction record does not exist in this notebook.")
    return row


def create_friction_record(db: Database, blueprint_id: str, payload: dict) -> dict:
    """Record one dated observation under the permission of a named person.

    The friction record and every information purchase are validated by the D-72
    module before anything is written: the stored row is inspectable, and a
    caller cannot store a probability set that does not sum, a negative cost or a
    rival left unnamed.
    """
    record = _friction_record_from(payload)
    purchases = _friction_purchases_from(payload, record)
    permitted_by = _friction_permitted_by(payload)
    try:
        # Validate the whole packet before the insert; the stored row is the same
        # facts and the read path re-derives it.
        friction.friction_packet(record, purchases)
    except friction.FrictionError as problem:
        raise _friction_refusal(problem) from problem
    record_id = _new("friction")
    encoded = _encoded([purchase.to_dict() for purchase in purchases])
    with db.write() as connection:
        _require_blueprint(connection, blueprint_id)
        connection.execute(
            """INSERT INTO friction_records(
                   id, blueprint_id, actor, case_ref, task, consequence, paid_by,
                   source_version, observed_on, observation_type, rival, permitted_by,
                   purchases_json, cost_category, observed_numerator, observed_denominator,
                   observed_period, incident_ref, incident_kind)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                record_id,
                blueprint_id,
                record.actor,
                record.case,
                record.task,
                record.consequence,
                record.who_paid,
                record.source_version,
                record.event_time,
                record.observation_type,
                record.possible_rival,
                permitted_by,
                encoded,
                record.cost_category,
                record.observed_numerator,
                record.observed_denominator,
                record.observed_period,
                record.incident_ref.strip() if record.incident_ref else None,
                (record.incident_kind or "incident") if record.incident_ref else None,
            ),
        )
        row = connection.execute(
            "SELECT * FROM friction_records WHERE id=?", (record_id,)
        ).fetchone()
    return _friction_packet_from_row(row)


def get_friction_record(db: Database, blueprint_id: str, record_id: str) -> dict:
    """The stored packet: the record, its ranked purchases and three alternatives."""
    with db.connection() as connection:
        _require_blueprint(connection, blueprint_id)
        row = _require_friction_record(connection, blueprint_id, record_id)
    return _friction_packet_from_row(row)


def list_friction_records(db: Database, blueprint_id: str) -> dict:
    """Every friction record of one notebook, newest first, each as its packet."""
    with db.connection() as connection:
        _require_blueprint(connection, blueprint_id)
        rows = connection.execute(
            "SELECT * FROM friction_records WHERE blueprint_id=? "
            "ORDER BY created_at DESC, rowid DESC",
            (blueprint_id,),
        ).fetchall()
    items = [_friction_packet_from_row(row) for row in rows]
    return {
        "items": items,
        "count": len(items),
        "demand": friction.independent_demand(
            [{**item["friction"], "id": item["id"]} for item in items]
        ),
    }
