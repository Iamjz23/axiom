"""The review drawer's records: withdrawal, reinstatement and rival (W3c, PROOF-2).

The drawer offers five actions on an item that a figure, a claim or an outward
document rests on: open the source, compare definitions, record a rival, accept
for this scope, and withdraw. Accept-for-this-scope is the existing review event
(`POST /blueprints/{id}/reviews`); opening a source and comparing definitions are
reads. What this module adds is the part that used to be a bare scope UPDATE:

* a **withdrawal** is an appended row that names what it withdraws, who withdrew
  it, why, and the scope it had; it is never edited or deleted. A reinstatement is
  another row that names the withdrawal it lifts, so the history of a subject is
  readable end to end.
* a withdrawn item leaves every outward envelope (`store.outward_blockers` and
  `envelope.read_envelope` both read the record), so markdown, print and provider
  packets cannot carry it. Withdrawal controls future AXIOM outputs; a copy
  already downloaded has its own lifecycle (handbook PROOF-2).
* a **rival** is a competing explanation for an item and the observation that
  would tell the two apart, appended and never edited.
"""

from __future__ import annotations

import json
import sqlite3
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from . import envelope as envelope_module
from . import proof, store
from .errors import ApiProblem
from .schemas import StrictModel

router = APIRouter(prefix="/api")

WITHDRAWAL_KINDS = (
    "source",
    "field_log",
    "claim",
    "field",
    "calculation",
    "document",
    "selection",
    "outcome_pattern",
)
RIVAL_KINDS = (
    "claim",
    "source",
    "field_log",
    "trial_measurement",
    "trial_observation",
    "commercial_artifact",
)
REVIEWABLE = ("trial_measurement", "trial_observation", "commercial_artifact")
DESTINATIONS = envelope_module.DESTINATIONS

WITHDRAWAL_NOTE = (
    "Withdrawal controls what AXIOM produces from now on. A copy that was already "
    "downloaded or shared has its own lifecycle and is not recalled."
)

_REFUSALS = (
    ("alternates with its reinstatement", 409, "withdrawal_state"),
    ("names an item of this blueprint", 422, "invalid_reference"),
    ("append-only", 409, "append_only"),
)


class WithdrawIn(StrictModel):
    subject_kind: Literal[
        "source",
        "field_log",
        "claim",
        "field",
        "calculation",
        "document",
        "selection",
        "outcome_pattern",
    ]
    subject_id: str = Field(min_length=1, max_length=64)
    reason: str = Field(min_length=1, max_length=1000)
    actor: str = Field(min_length=1, max_length=120)
    review_event_id: str | None = Field(default=None, max_length=64)


class ReinstateIn(StrictModel):
    reason: str = Field(min_length=1, max_length=1000)
    actor: str = Field(min_length=1, max_length=120)


class RivalIn(StrictModel):
    subject_kind: Literal[
        "claim",
        "source",
        "field_log",
        "trial_measurement",
        "trial_observation",
        "commercial_artifact",
    ]
    subject_id: str = Field(min_length=1, max_length=64)
    rival: str = Field(min_length=1, max_length=1000)
    distinguishing_observation: str = Field(min_length=1, max_length=1000)
    recorded_by: str = Field(min_length=1, max_length=120)


def _db(request: Request):
    return request.app.state.database


def _blank(value, field: str) -> str:
    text = str(value or "").strip()
    if not text:
        raise ApiProblem(422, "invalid_record", f"State the {field.replace('_', ' ')}.")
    return text


def _refusal(error: sqlite3.IntegrityError) -> ApiProblem:
    message = str(error)
    for needle, status, code in _REFUSALS:
        if needle in message:
            return ApiProblem(status, code, f"The record was refused: {message}")
    if "FOREIGN KEY" in message:
        return ApiProblem(422, "invalid_reference", "That review is not in this notebook.")
    if "UNIQUE" in message:
        return ApiProblem(409, "exists", "That withdrawal was already lifted.")
    return ApiProblem(422, "invalid_record", f"The record was refused: {message}")


def _withdrawal(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "subject_kind": row["subject_kind"],
        "subject_id": row["subject_id"],
        "action": row["action"],
        "reason": row["reason"],
        "actor": row["actor"],
        "prior_scope": row["prior_scope"],
        "review_event_id": row["review_event_id"],
        "supersedes_withdrawal_id": row["supersedes_withdrawal_id"],
        "recorded_at": row["recorded_at"],
    }


def _blueprint_or_404(connection, blueprint_id: str) -> None:
    if connection.execute("SELECT 1 FROM blueprints WHERE id=?", (blueprint_id,)).fetchone() is None:
        raise ApiProblem(404, "not_found", "That blueprint does not exist.")


def withdraw(db, blueprint_id: str, payload: dict) -> dict:
    kind = payload.get("subject_kind")
    if kind not in WITHDRAWAL_KINDS:
        raise ApiProblem(422, "invalid_subject", "That kind of item cannot be withdrawn.")
    subject_id = _blank(payload.get("subject_id"), "subject_id")
    reason = _blank(payload.get("reason"), "reason")
    actor = _blank(payload.get("actor"), "actor")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        prior_scope = None
        if kind in ("source", "field_log"):
            table = "sources" if kind == "source" else "field_logs"
            row = connection.execute(
                f"SELECT share_scope FROM {table} WHERE id=? AND blueprint_id=?",
                (subject_id, blueprint_id),
            ).fetchone()
            if row is None:
                raise ApiProblem(422, "invalid_reference", "That item is not in this notebook.")
            prior_scope = row["share_scope"]
        withdrawal_id = store._new("wdr")
        try:
            connection.execute(
                """INSERT INTO withdrawals(id, blueprint_id, subject_kind, subject_id, action,
                                           reason, actor, prior_scope, review_event_id)
                   VALUES(?,?,?,?,'withdraw',?,?,?,?)""",
                (
                    withdrawal_id,
                    blueprint_id,
                    kind,
                    subject_id,
                    reason,
                    actor,
                    prior_scope,
                    payload.get("review_event_id"),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        # The legacy scope column agrees with the record: a withdrawn source or
        # observation is private, so every older reader also stops sharing it.
        if kind == "source":
            connection.execute("UPDATE sources SET share_scope='private' WHERE id=?", (subject_id,))
        elif kind == "field_log":
            connection.execute("UPDATE field_logs SET share_scope='private' WHERE id=?", (subject_id,))
        row = connection.execute("SELECT * FROM withdrawals WHERE id=?", (withdrawal_id,)).fetchone()
    return {**_withdrawal(row), "note": WITHDRAWAL_NOTE}


def reinstate(db, blueprint_id: str, withdrawal_id: str, payload: dict) -> dict:
    reason = _blank(payload.get("reason"), "reason")
    actor = _blank(payload.get("actor"), "actor")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        original = connection.execute(
            "SELECT * FROM withdrawals WHERE id=? AND blueprint_id=?", (withdrawal_id, blueprint_id)
        ).fetchone()
        if original is None:
            raise ApiProblem(404, "not_found", "That withdrawal is not in this notebook.")
        if original["action"] != "withdraw":
            raise ApiProblem(409, "withdrawal_state", "Only a withdrawal can be reinstated.")
        lift_id = store._new("wdr")
        try:
            connection.execute(
                """INSERT INTO withdrawals(id, blueprint_id, subject_kind, subject_id, action,
                                           reason, actor, supersedes_withdrawal_id)
                   VALUES(?,?,?,?,'reinstate',?,?,?)""",
                (
                    lift_id,
                    blueprint_id,
                    original["subject_kind"],
                    original["subject_id"],
                    reason,
                    actor,
                    withdrawal_id,
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        row = connection.execute("SELECT * FROM withdrawals WHERE id=?", (lift_id,)).fetchone()
    return {
        **_withdrawal(row),
        "note": (
            "Reinstated. A source or observation stays private until someone marks it "
            "shareable again; reinstating is not a sharing decision."
        ),
    }


def list_withdrawals(db, blueprint_id: str, filters: dict) -> dict:
    clauses = ["blueprint_id=?"]
    values: list[object] = [blueprint_id]
    for key in ("subject_kind", "subject_id"):
        if filters.get(key):
            clauses.append(f"{key}=?")
            values.append(filters[key])
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        rows = connection.execute(
            f"SELECT * FROM withdrawals WHERE {' AND '.join(clauses)} ORDER BY rowid",
            tuple(values),
        ).fetchall()
        current = store.withdrawn_subjects(connection, blueprint_id)
    return {
        "items": [_withdrawal(row) for row in rows],
        "withdrawn": current,
        "note": WITHDRAWAL_NOTE,
    }


def _rival(row) -> dict:
    return {
        "id": row["id"],
        "subject_kind": row["subject_kind"],
        "subject_id": row["subject_id"],
        "rival": row["rival"],
        "distinguishing_observation": row["distinguishing_observation"],
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def record_rival(db, blueprint_id: str, payload: dict) -> dict:
    kind = payload.get("subject_kind")
    if kind not in RIVAL_KINDS:
        raise ApiProblem(422, "invalid_subject", "That kind of item cannot take a rival.")
    values = (
        _blank(payload.get("subject_id"), "subject_id"),
        _blank(payload.get("rival"), "rival"),
        _blank(payload.get("distinguishing_observation"), "distinguishing_observation"),
        _blank(payload.get("recorded_by"), "recorded_by"),
    )
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        rival_id = store._new("riv")
        try:
            connection.execute(
                """INSERT INTO rival_records(id, blueprint_id, subject_kind, subject_id, rival,
                                             distinguishing_observation, recorded_by)
                   VALUES(?,?,?,?,?,?,?)""",
                (rival_id, blueprint_id, kind, *values),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        row = connection.execute("SELECT * FROM rival_records WHERE id=?", (rival_id,)).fetchone()
    return _rival(row)


def list_rivals(db, blueprint_id: str, filters: dict) -> dict:
    clauses = ["blueprint_id=?"]
    values: list[object] = [blueprint_id]
    for key in ("subject_kind", "subject_id"):
        if filters.get(key):
            clauses.append(f"{key}=?")
            values.append(filters[key])
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        rows = connection.execute(
            f"SELECT * FROM rival_records WHERE {' AND '.join(clauses)} ORDER BY rowid",
            tuple(values),
        ).fetchall()
    return {"items": [_rival(row) for row in rows]}


# ------------------------------------------------------------------- the drawer
def _claim_node(connection, blueprint_id: str, subject_id: str) -> dict | None:
    for row in connection.execute(
        "SELECT graph_json FROM branches WHERE blueprint_id=? ORDER BY rowid", (blueprint_id,)
    ).fetchall():
        for node in json.loads(row["graph_json"]).get("nodes", []):
            if node.get("id") == subject_id and (node.get("data") or {}).get("family") == "evidence":
                return node
    return None


def _destination_state(envelopes: dict[str, dict], kind: str, subject_id: str) -> dict:
    """Whether each outward destination would carry this item right now."""
    states: dict[str, dict] = {}
    for destination, envelope in envelopes.items():
        withdrawn = any(
            item["subject_kind"] == kind and item["subject_id"] == subject_id
            for item in envelope["withdrawn"]
        )
        if kind == "claim":
            permitted = subject_id in envelope["permitted_claim_ids"]
        elif kind == "source":
            permitted = (not withdrawn) and any(
                s["id"] == subject_id and s["scope"] == "shareable" for s in envelope["sources"]
            )
        elif kind == "field_log":
            permitted = (not withdrawn) and any(
                log["id"] == subject_id and log["scope"] == "shareable" for log in envelope["logs"]
            )
        else:
            permitted = not withdrawn
        if withdrawn:
            reason = "withdrawn"
        elif not permitted:
            reason = "not permitted by the current sharing state"
        else:
            reason = "permitted"
        states[destination] = {"permitted": permitted, "reason": reason}
    return states


def read_drawer(db, blueprint_id: str, subject_kind: str, subject_id: str) -> dict:
    if subject_kind not in {*WITHDRAWAL_KINDS, *RIVAL_KINDS}:
        raise ApiProblem(422, "invalid_subject", "That kind of item has no review drawer.")
    envelopes = {
        destination: envelope_module.read_envelope(db, blueprint_id, destination, None, local_only=True)
        for destination in DESTINATIONS
    }
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        source_id: str | None = None
        summary: dict
        if subject_kind == "source":
            row = connection.execute(
                "SELECT * FROM sources WHERE id=? AND blueprint_id=?", (subject_id, blueprint_id)
            ).fetchone()
            if row is None:
                raise ApiProblem(404, "not_found", "That source is not in this notebook.")
            source_id = row["id"]
            summary = {"label": row["title"], "scope": row["share_scope"], "version": row["version"]}
        elif subject_kind == "field_log":
            row = connection.execute(
                "SELECT * FROM field_logs WHERE id=? AND blueprint_id=?", (subject_id, blueprint_id)
            ).fetchone()
            if row is None:
                raise ApiProblem(404, "not_found", "That observation is not in this notebook.")
            source_id = row["source_id"]
            summary = {
                "label": row["observation"][:120],
                "scope": row["share_scope"],
                "node_id": row["node_id"],
            }
        elif subject_kind == "claim":
            node = _claim_node(connection, blueprint_id, subject_id)
            if node is None:
                raise ApiProblem(404, "not_found", "That claim is not in this notebook.")
            data = node.get("data") or {}
            source_id = data.get("sourceId")
            summary = {"label": data.get("title") or subject_id, "review": data.get("review")}
        elif subject_kind == "trial_measurement":
            row = connection.execute(
                "SELECT * FROM trial_measurements WHERE id=? AND blueprint_id=?",
                (subject_id, blueprint_id),
            ).fetchone()
            if row is None:
                raise ApiProblem(404, "not_found", "That measurement is not in this notebook.")
            measured = proof._measurement(connection, row)
            first = measured["sources"][0]["source_id"] if measured["sources"] else None
            source_id = first
            summary = {
                "label": f"{measured['definition']['definition_key']} v{measured['definition']['version']}",
                "value": measured["value"],
                "revision": measured["revision"],
            }
        elif subject_kind == "outcome_pattern":
            row = connection.execute(
                "SELECT title, review_status FROM outcome_patterns WHERE id=? AND blueprint_id=?",
                (subject_id, blueprint_id),
            ).fetchone()
            if row is None:
                raise ApiProblem(404, "not_found", "That pattern is not in this notebook.")
            summary = {"label": row["title"], "review_status": row["review_status"]}
        else:
            summary = {"label": subject_id}
        history = [
            _withdrawal(row)
            for row in connection.execute(
                "SELECT * FROM withdrawals WHERE blueprint_id=? AND subject_kind=? AND subject_id=? "
                "ORDER BY rowid",
                (blueprint_id, subject_kind, subject_id),
            ).fetchall()
        ]
        rivals = [
            _rival(row)
            for row in connection.execute(
                "SELECT * FROM rival_records WHERE blueprint_id=? AND subject_kind=? AND subject_id=? "
                "ORDER BY rowid",
                (blueprint_id, subject_kind, subject_id),
            ).fetchall()
        ]
        reviews = (
            [
                proof._review(connection, row)
                for row in connection.execute(
                    "SELECT * FROM review_events WHERE blueprint_id=? AND subject_type=? "
                    "AND subject_id=? ORDER BY recorded_at, rowid",
                    (blueprint_id, subject_kind, subject_id),
                ).fetchall()
            ]
            if subject_kind in REVIEWABLE
            else []
        )
        definitions: list[dict] = []
        if subject_kind == "trial_measurement":
            key = connection.execute(
                "SELECT d.definition_key FROM trial_measurements m JOIN measurement_definitions d "
                "ON d.id = m.definition_id WHERE m.id=?",
                (subject_id,),
            ).fetchone()
            if key is not None:
                definitions = [
                    proof._definition(row)
                    for row in connection.execute(
                        "SELECT * FROM measurement_definitions WHERE blueprint_id=? "
                        "AND definition_key=? ORDER BY version",
                        (blueprint_id, key["definition_key"]),
                    ).fetchall()
                ]
        source = None
        if source_id:
            row = connection.execute(
                "SELECT id, title, version, share_scope FROM sources WHERE id=? AND blueprint_id=?",
                (source_id, blueprint_id),
            ).fetchone()
            if row is not None:
                source = {
                    "id": row["id"],
                    "title": row["title"],
                    "version": row["version"],
                    "scope": row["share_scope"],
                }
        private_case = store.is_private_case(connection, blueprint_id)
        latest = envelopes["provider"]
        reasons = {
            key: why
            for key, why in latest["reasons"].items()
            if key.endswith(f":{subject_id}") or subject_id in " ".join(why)
        }
    withdrawn = bool(history) and history[-1]["action"] == "withdraw"
    can_withdraw = subject_kind in WITHDRAWAL_KINDS and not withdrawn
    return {
        "blueprint_id": blueprint_id,
        "subject": {"kind": subject_kind, "id": subject_id, **summary},
        "state": "withdrawn" if withdrawn else "standing",
        "source": source,
        "reasons": reasons,
        "destinations": ({dest: {"permitted": False, "reason": "Private case; local review only."}
                          for dest in DESTINATIONS} if private_case else _destination_state(envelopes, subject_kind, subject_id)),
        "policy_revision": latest["policy_revision"],
        "reviews": reviews,
        "rivals": rivals,
        "definitions": definitions,
        "withdrawals": history,
        "actions": {
            "open_source": source is not None,
            "compare_definitions": len(definitions) > 1,
            "record_rival": subject_kind in RIVAL_KINDS,
            "accept_for_scope": subject_kind in REVIEWABLE,
            "withdraw": can_withdraw,
            "reinstate": withdrawn,
        },
        "note": WITHDRAWAL_NOTE,
    }


@router.post("/blueprints/{blueprint_id}/withdrawals", status_code=201)
def post_withdrawal(blueprint_id: str, payload: WithdrawIn, request: Request) -> dict:
    return withdraw(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/withdrawals")
def get_withdrawals(blueprint_id: str, request: Request) -> dict:
    filters = {
        "subject_kind": request.query_params.get("subject_kind"),
        "subject_id": request.query_params.get("subject_id"),
    }
    return list_withdrawals(_db(request), blueprint_id, filters)


@router.post("/blueprints/{blueprint_id}/withdrawals/{withdrawal_id}/reinstate", status_code=201)
def post_reinstatement(
    blueprint_id: str, withdrawal_id: str, payload: ReinstateIn, request: Request
) -> dict:
    return reinstate(_db(request), blueprint_id, withdrawal_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/rivals", status_code=201)
def post_rival(blueprint_id: str, payload: RivalIn, request: Request) -> dict:
    return record_rival(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/rivals")
def get_rivals(blueprint_id: str, request: Request) -> dict:
    filters = {
        "subject_kind": request.query_params.get("subject_kind"),
        "subject_id": request.query_params.get("subject_id"),
    }
    return list_rivals(_db(request), blueprint_id, filters)


@router.get("/blueprints/{blueprint_id}/review-drawer")
def get_review_drawer(blueprint_id: str, request: Request, subject_kind: str, subject_id: str) -> dict:
    return read_drawer(_db(request), blueprint_id, subject_kind, subject_id)
