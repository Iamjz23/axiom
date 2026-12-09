"""Persisted assessments and return visits (handbook M7.1).

An assessment belongs to one case and one session. It keeps the learner's
answer and selected outcome, the rubric version and graph revision it was graded
against, the help used, the follow-up state (pending, returned, expired, absent)
and an independent assessor decision that never rewrites the learner's record.
"""

from __future__ import annotations

import json

from .errors import ApiProblem
from .store import _encoded, _new, _now

RUBRIC_VERSION = "axiom-predict/1"
CRITERIA = (
    "names the outcome",
    "names the binding constraint",
    "names the discriminating test",
    "states what would reverse it",
    "states the hold or stop",
)
FOLLOW_UP = ("pending", "returned", "expired", "absent")
DECISIONS = ("accepted", "revised", "rejected")


def _assessment(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "branch_id": row["branch_id"],
        "session_id": row["session_id"],
        "case_key": row["case_key"],
        "question": row["question"],
        "answer": row["answer"],
        "first_answer": row["first_answer"],
        "first_score": row["first_score"],
        "answer_label": row["answer_label"],
        "outcome_selected": row["outcome_selected"],
        "score": row["score"],
        "binding_correct": bool(row["binding_correct"]),
        "rubric_version": row["rubric_version"],
        "rubric_criteria": list(CRITERIA),
        "revision": row["revision"],
        "help_used": json.loads(row["help_used_json"]),
        "follow_up": row["follow_up"],
        "assessor": row["assessor"],
        "assessor_decision": row["assessor_decision"],
        "assessor_note": row["assessor_note"],
        "assessor_at": row["assessor_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _score(value):
    if value is None:
        return None
    if not isinstance(value, int) or value < 0 or value > 5:
        raise ApiProblem(422, "invalid_score", "A score is a whole number from 0 to 5.")
    return value


def create_assessment(db, blueprint_id: str, payload: dict) -> dict:
    for key in ("session_id", "case_key", "question", "answer"):
        if not str(payload.get(key) or "").strip():
            raise ApiProblem(422, "invalid_assessment", f"An assessment needs {key}.")
    score = _score(payload.get("score"))
    follow_up = payload.get("follow_up") or "pending"
    if follow_up not in FOLLOW_UP:
        raise ApiProblem(422, "invalid_follow_up", "A follow-up is pending, returned, expired or absent.")
    help_used = [str(item)[:120] for item in payload.get("help_used") or []][:8]
    assessment_id = payload.get("id") or _new("asm")
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        try:
            connection.execute(
                """INSERT INTO assessments(
                     id,blueprint_id,branch_id,session_id,case_key,question,answer,answer_label,
                     outcome_selected,score,binding_correct,rubric_version,revision,
                     help_used_json,follow_up,first_answer,first_score)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                assessment_id,
                blueprint_id,
                payload.get("branch_id"),
                str(payload["session_id"])[:80],
                str(payload["case_key"])[:120],
                str(payload["question"])[:1000],
                str(payload["answer"])[:80],
                payload.get("answer_label"),
                payload.get("outcome_selected"),
                score,
                1 if payload.get("binding_correct") else 0,
                str(payload.get("rubric_version") or RUBRIC_VERSION)[:40],
                int(payload.get("revision") or 0),
                _encoded(help_used),
                follow_up,
                str(payload["answer"])[:80],
                score,
            ),
            )
        except Exception as error:
            if "UNIQUE" in str(error):
                raise ApiProblem(409, "exists", "That assessment id already exists.") from error
            raise
        row = connection.execute(
            "SELECT * FROM assessments WHERE id=?", (assessment_id,)
        ).fetchone()
    return _assessment(row)


def update_assessment(db, assessment_id: str, payload: dict) -> dict:
    fields: list[str] = []
    values: list[object] = []
    for key in ("answer", "answer_label", "outcome_selected"):
        if key in payload:
            fields.append(f"{key}=?")
            values.append(payload[key])
    if "score" in payload:
        fields.append("score=?")
        values.append(_score(payload["score"]))
    if "binding_correct" in payload:
        fields.append("binding_correct=?")
        values.append(1 if payload["binding_correct"] else 0)
    if "help_used" in payload:
        fields.append("help_used_json=?")
        values.append(_encoded([str(item)[:120] for item in payload["help_used"] or []][:8]))
    if "follow_up" in payload:
        if payload["follow_up"] not in FOLLOW_UP:
            raise ApiProblem(
                422, "invalid_follow_up", "A follow-up is pending, returned, expired or absent."
            )
        fields.append("follow_up=?")
        values.append(payload["follow_up"])
    if not fields:
        raise ApiProblem(422, "invalid_assessment", "Nothing to amend.")
    with db.write() as connection:
        row = connection.execute(
            "SELECT * FROM assessments WHERE id=?", (assessment_id,)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That assessment does not exist.")
        connection.execute(
            f"UPDATE assessments SET {', '.join(fields)}, updated_at=? WHERE id=?",
            (*values, _now(), assessment_id),
        )
        updated = connection.execute(
            "SELECT * FROM assessments WHERE id=?", (assessment_id,)
        ).fetchone()
    return _assessment(updated)


def assess(db, assessment_id: str, payload: dict) -> dict:
    assessor = str(payload.get("assessor") or "").strip()
    if not assessor:
        raise ApiProblem(422, "invalid_assessor", "Name the independent assessor.")
    decision = payload.get("decision")
    if decision not in DECISIONS:
        raise ApiProblem(422, "invalid_assessor", "A decision is accepted, revised or rejected.")
    with db.write() as connection:
        row = connection.execute(
            "SELECT * FROM assessments WHERE id=?", (assessment_id,)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That assessment does not exist.")
        connection.execute(
            """UPDATE assessments SET assessor=?, assessor_decision=?, assessor_note=?,
                                      assessor_at=?, updated_at=?
               WHERE id=?""",
            (
                assessor,
                decision,
                payload.get("note"),
                _now(),
                _now(),
                assessment_id,
            ),
        )
        updated = connection.execute(
            "SELECT * FROM assessments WHERE id=?", (assessment_id,)
        ).fetchone()
    return _assessment(updated)


def list_assessments(db, blueprint_id: str, filters: dict) -> dict:
    clauses = ["blueprint_id=?"]
    values: list[object] = [blueprint_id]
    if filters.get("session_id"):
        clauses.append("session_id=?")
        values.append(filters["session_id"])
    if filters.get("case_key"):
        clauses.append("case_key=?")
        values.append(filters["case_key"])
    with db.connection() as connection:
        rows = connection.execute(
            f"SELECT * FROM assessments WHERE {' AND '.join(clauses)} ORDER BY created_at, rowid",
            tuple(values),
        ).fetchall()
    items = [_assessment(row) for row in rows]
    return {
        "items": items,
        "rubric_version": RUBRIC_VERSION,
        "counts": {
            "assessed": sum(1 for item in items if item["score"] is not None),
            "score_4_or_more": sum(1 for item in items if (item["score"] or 0) >= 4),
            "binding_correct": sum(1 for item in items if item["binding_correct"]),
            "help_used": sum(1 for item in items if item["help_used"]),
            "follow_up": {
                state: sum(1 for item in items if item["follow_up"] == state)
                for state in FOLLOW_UP
            },
        },
    }


__all__ = [
    "CRITERIA",
    "DECISIONS",
    "FOLLOW_UP",
    "RUBRIC_VERSION",
    "assess",
    "create_assessment",
    "list_assessments",
    "update_assessment",
]
