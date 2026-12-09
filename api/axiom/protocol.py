"""The persisted field-experience protocol session (F09).

The seven-step protocol and its rubric were held only in panel state, so closing
or reloading lost the session. A session now lives in the notebook: one row per
notebook and browser session, saved explicitly, restored on return. It is an
operator record; the model never writes it.
"""

from __future__ import annotations

import json

from .errors import ApiProblem
from .store import _encoded, _new, _now


def _session(row) -> dict:
    record = json.loads(row["record_json"]) if row["record_json"] else None
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "branch_id": row["branch_id"],
        "session_id": row["session_id"],
        "answers": json.loads(row["answers_json"]),
        "marks": json.loads(row["marks_json"]),
        "notes": json.loads(row["notes_json"]),
        "unanswered": row["unanswered"],
        "next_evidence": row["next_evidence"],
        "outcome": row["outcome"],
        "record": record,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def get_session(db, blueprint_id: str, session_id: str) -> dict:
    with db.connection() as connection:
        row = connection.execute(
            "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=?",
            (blueprint_id, session_id),
        ).fetchone()
    return {"session": _session(row) if row else None}


def save_session(db, blueprint_id: str, payload: dict) -> dict:
    session_id = str(payload.get("session_id") or "").strip()
    if not session_id:
        raise ApiProblem(422, "invalid_session", "A protocol session needs a session id.")
    answers = payload.get("answers") or {}
    marks = payload.get("marks") or {}
    notes = payload.get("notes") or {}
    if not isinstance(answers, dict) or not isinstance(marks, dict) or not isinstance(notes, dict):
        raise ApiProblem(422, "invalid_session", "Answers, marks and notes are objects.")
    record = payload.get("record")
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        existing = connection.execute(
            "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=?",
            (blueprint_id, session_id),
        ).fetchone()
        if existing is None:
            session_id_row = _new("prt")
            connection.execute(
                """INSERT INTO protocol_sessions(
                     id,blueprint_id,branch_id,session_id,answers_json,marks_json,
                     notes_json,unanswered,next_evidence,outcome,record_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    session_id_row,
                    blueprint_id,
                    payload.get("branch_id"),
                    session_id,
                    _encoded(answers),
                    _encoded(marks),
                    _encoded(notes),
                    str(payload.get("unanswered") or "")[:1000],
                    str(payload.get("next_evidence") or "")[:1000],
                    str(payload.get("outcome") or "not yet observed")[:120],
                    _encoded(record) if record else None,
                ),
            )
        else:
            connection.execute(
                """UPDATE protocol_sessions
                   SET branch_id=?, answers_json=?, marks_json=?, notes_json=?,
                       unanswered=?, next_evidence=?, outcome=?, record_json=?, updated_at=?
                   WHERE id=?""",
                (
                    payload.get("branch_id", existing["branch_id"]),
                    _encoded(answers),
                    _encoded(marks),
                    _encoded(notes),
                    str(payload.get("unanswered") or "")[:1000],
                    str(payload.get("next_evidence") or "")[:1000],
                    str(payload.get("outcome") or "not yet observed")[:120],
                    _encoded(record) if record else None,
                    _now(),
                    existing["id"],
                ),
            )
        row = connection.execute(
            "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=?",
            (blueprint_id, session_id),
        ).fetchone()
    return _session(row)


__all__ = ["get_session", "save_session"]
