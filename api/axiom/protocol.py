"""The persisted field-experience protocol session (F09).

The seven-step protocol and its rubric were held only in panel state, so closing
or reloading lost the session. A session now lives in the notebook: one row per
notebook and browser session, saved explicitly, restored on return. A save names
the version it read (a second tab cannot overwrite a newer record), and a scored
record carries the digest of the answers it was scored against, so an edited
session cannot present a stale verdict as current.
"""

from __future__ import annotations

import hashlib
import json

from .errors import ApiProblem
from .store import _encoded, _new, _now

RUBRIC_VERSION = "axiom-protocol/1"
OUTCOMES = (
    "interview invitation",
    "paid pilot proposed",
    "agreement",
    "fee invoiced",
    "cash received",
    "no response",
    "declined",
    "unknown",
    "not yet observed",
)


def _input_digest(
    answers: dict, marks: dict, notes: dict, unanswered: str, next_evidence: str
) -> str:
    canonical = json.dumps(
        {
            "answers": answers,
            "marks": marks,
            "notes": notes,
            "unanswered": unanswered,
            "next_evidence": next_evidence,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _validated_record(value) -> dict | None:
    """A record is typed enough that the dashboard cannot white-screen on it."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ApiProblem(422, "invalid_record", "The session record must be an object.")
    if not isinstance(value.get("passed"), bool):
        raise ApiProblem(422, "invalid_record", "The record needs a boolean passed flag.")
    marks = value.get("marks")
    if not isinstance(marks, list):
        raise ApiProblem(422, "invalid_record", "The record needs a marks list.")
    for mark in marks:
        if (
            not isinstance(mark, dict)
            or not isinstance(mark.get("element"), str)
            or not isinstance(mark.get("unaided"), bool)
        ):
            raise ApiProblem(422, "invalid_record", "Each record mark needs element and unaided.")
    for key in ("unanswered", "nextEvidence"):
        if key in value and value[key] is not None and not isinstance(value[key], str):
            raise ApiProblem(422, "invalid_record", f"Record {key} must be text.")
    return value


def _session(row) -> dict:
    record = json.loads(row["record_json"]) if row["record_json"] else None
    current = _input_digest(
        json.loads(row["answers_json"]),
        json.loads(row["marks_json"]),
        json.loads(row["notes_json"]),
        row["unanswered"],
        row["next_evidence"],
    )
    stale = bool(record and row["record_digest"] and row["record_digest"] != current)
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "branch_id": row["branch_id"],
        "session_id": row["session_id"],
        "version": row["version"],
        "answers": json.loads(row["answers_json"]),
        "marks": json.loads(row["marks_json"]),
        "notes": json.loads(row["notes_json"]),
        "unanswered": row["unanswered"],
        "next_evidence": row["next_evidence"],
        "outcome": row["outcome"],
        "record": None if stale else record,
        "record_stale": stale,
        "record_digest": row["record_digest"],
        "rubric_version": row["rubric_version"] or RUBRIC_VERSION,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def get_session(db, blueprint_id: str, session_id: str) -> dict:
    if not session_id.strip():
        raise ApiProblem(422, "invalid_session", "A protocol session needs a session id.")
    with db.connection() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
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
    outcome = str(payload.get("outcome") or "not yet observed")
    if outcome not in OUTCOMES:
        raise ApiProblem(422, "invalid_outcome", "That commercial outcome is not in the protocol.")
    record = _validated_record(payload.get("record"))
    rubric_version = str(payload.get("rubric_version") or RUBRIC_VERSION)[:40]
    digest = _input_digest(
        answers,
        marks,
        notes,
        str(payload.get("unanswered") or "")[:1000],
        str(payload.get("next_evidence") or "")[:1000],
    )
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        branch_id = payload.get("branch_id")
        if branch_id:
            branch = connection.execute(
                "SELECT id FROM branches WHERE id=? AND blueprint_id=?",
                (branch_id, blueprint_id),
            ).fetchone()
            if branch is None:
                raise ApiProblem(422, "invalid_reference", "That branch is not in this notebook.")
        existing = connection.execute(
            "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=?",
            (blueprint_id, session_id),
        ).fetchone()
        if existing is None:
            session_row_id = _new("prt")
            connection.execute(
                """INSERT INTO protocol_sessions(
                     id,blueprint_id,branch_id,session_id,answers_json,marks_json,
                     notes_json,unanswered,next_evidence,outcome,record_json,version,
                     record_digest,rubric_version)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?)""",
                (
                    session_row_id,
                    blueprint_id,
                    branch_id,
                    session_id,
                    _encoded(answers),
                    _encoded(marks),
                    _encoded(notes),
                    str(payload.get("unanswered") or "")[:1000],
                    str(payload.get("next_evidence") or "")[:1000],
                    outcome,
                    _encoded(record) if record is not None else None,
                    digest if record is not None else None,
                    rubric_version,
                ),
            )
        else:
            expected = payload.get("expected_version")
            if not isinstance(expected, int):
                raise ApiProblem(
                    422,
                    "invalid_version",
                    "A save must name the version it read; reload the session first.",
                )
            changed = connection.execute(
                """UPDATE protocol_sessions
                   SET branch_id=?, answers_json=?, marks_json=?, notes_json=?,
                       unanswered=?, next_evidence=?, outcome=?, record_json=?,
                       version=?, record_digest=?, rubric_version=?, updated_at=?
                   WHERE id=? AND version=?""",
                (
                    branch_id if branch_id is not None else existing["branch_id"],
                    _encoded(answers),
                    _encoded(marks),
                    _encoded(notes),
                    str(payload.get("unanswered") or "")[:1000],
                    str(payload.get("next_evidence") or "")[:1000],
                    outcome,
                    _encoded(record) if record is not None else None,
                    expected + 1,
                    digest if record is not None else None,
                    rubric_version,
                    _now(),
                    existing["id"],
                    expected,
                ),
            ).rowcount
            if changed != 1:
                raise ApiProblem(
                    409,
                    "conflict",
                    "This session changed elsewhere; reload it before saving again.",
                )
        row = connection.execute(
            "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=?",
            (blueprint_id, session_id),
        ).fetchone()
    return _session(row)


__all__ = ["OUTCOMES", "RUBRIC_VERSION", "get_session", "save_session"]
