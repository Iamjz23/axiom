"""Persisted assessments and return visits (handbook M7.1, D-46).

An assessment belongs to one case and one session. It keeps the learner's
answer and selected outcome, the rubric version and graph revision it was graded
against, the help used, the follow-up state (pending, returned, expired, absent)
and an independent assessor decision that never rewrites the learner's record.

Nothing here updates a stored row. The `assessments` row is the learner's first
record (schema triggers refuse an UPDATE or DELETE); an amendment appends an
`assessment_versions` row that carries every intermediate answer, and an assessor
decision appends an `assessor_decisions` row that supersedes the earlier one. The
assessor must not be the learner. The view below shows the latest of each and the
whole history.
"""

from __future__ import annotations

import json
from datetime import timedelta

from .errors import ApiProblem
from .identity import same_person
from .practice_eligibility import require_non_practice
from .proof import _instant
from .store import _encoded, _new, _now
from .studio_state import PRACTICE_VERSION as AP_RUBRIC

RUBRIC_VERSION = "axiom-predict/1"
AP_PREFIX = "asm_ap_"
BIKE_PREFIX = "asm_bike_"
BIKE_RUBRIC = "bike-practice/1"
PRACTICE_RUBRICS = {AP_RUBRIC: AP_PREFIX, BIKE_RUBRIC: BIKE_PREFIX}
CRITERIA = (
    "names the outcome",
    "names the binding constraint",
    "names the discriminating test",
    "states what would reverse it",
    "states the hold or stop",
)
FOLLOW_UP = ("pending", "returned", "expired", "absent")
DECISIONS = ("accepted", "revised", "rejected", "inconclusive")


def assessment_view(connection, row) -> dict:
    """The current assessment: the latest version, the latest decision and both histories."""
    versions = connection.execute(
        "SELECT * FROM assessment_versions WHERE assessment_id=? ORDER BY version",
        (row["id"],),
    ).fetchall()
    decisions = connection.execute(
        "SELECT * FROM assessor_decisions WHERE assessment_id=? ORDER BY rowid", (row["id"],)
    ).fetchall()
    latest = versions[-1] if versions else None
    current = latest if latest is not None else row
    standing = decisions[-1] if decisions else None
    stamps = [row["updated_at"]]
    stamps += [latest["recorded_at"]] if latest is not None else []
    stamps += [standing["recorded_at"]] if standing is not None else []
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "branch_id": row["branch_id"],
        "session_id": row["session_id"],
        "case_key": row["case_key"],
        "question": row["question"],
        "learner": row["learner"],
        "observed_at": row["observed_at"],
        "version": latest["version"] if latest is not None else 1,
        "answer": current["answer"],
        "first_answer": row["first_answer"],
        "first_score": row["first_score"],
        "answer_label": current["answer_label"],
        "outcome_selected": current["outcome_selected"],
        "score": current["score"],
        "binding_correct": bool(current["binding_correct"]),
        "rubric_version": current["rubric_version"],
        "rubric_criteria": list(CRITERIA),
        "revision": current["revision"],
        "help_used": json.loads(current["help_used_json"]),
        "follow_up": current["follow_up"],
        "assessor": standing["assessor"] if standing is not None else None,
        "assessor_decision": standing["decision"] if standing is not None else None,
        "assessor_note": standing["note"] if standing is not None else None,
        "assessor_at": standing["recorded_at"] if standing is not None else None,
        "created_at": row["created_at"],
        "updated_at": max(stamps),
        "versions": [
            {
                "version": 1,
                "answer": row["first_answer"] if row["first_answer"] is not None else row["answer"],
                "score": row["first_score"] if row["first_answer"] is not None else row["score"],
                "recorded_at": row["created_at"],
                "amended_by": None,
                "reason": None,
            }
        ]
        + [
            {
                "version": item["version"],
                "answer": item["answer"],
                "score": item["score"],
                "help_used": json.loads(item["help_used_json"]),
                "follow_up": item["follow_up"],
                "recorded_at": item["recorded_at"],
                "amended_by": item["amended_by"],
                "reason": item["reason"],
            }
            for item in versions
        ],
        "decisions": [
            {
                "id": item["id"],
                "assessment_version": item["assessment_version"],
                "assessor": item["assessor"],
                "assessor_ref": item["assessor_ref"],
                "decision": item["decision"],
                "note": item["note"],
                "independence": item["independence"],
                "supersedes_decision_id": item["supersedes_decision_id"],
                "recorded_at": item["recorded_at"],
            }
            for item in decisions
        ],
    }


def _score(value):
    if value is None:
        return None
    if not isinstance(value, int) or value < 0 or value > 5:
        raise ApiProblem(422, "invalid_score", "A score is a whole number from 0 to 5.")
    return value


def _observed_at(value) -> str | None:
    """W9-R3: a claimed taken-time as an extended ISO date or datetime, never in the future."""
    from datetime import datetime, timezone

    text = str(value or "").strip()
    if not text:
        return None
    try:
        if len(text) == 10 or (len(text) == 8 and text.isdigit()):
            parsed = datetime.fromisoformat(text)
            normal, instant = parsed.date().isoformat(), parsed
        else:
            parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
            normal = parsed.isoformat(timespec="minutes" if parsed.second == 0 and not parsed.microsecond else "seconds")
            instant = parsed
    except ValueError as error:
        raise ApiProblem(422, "invalid_time", "observed_at must be an ISO date or time.") from error
    if instant.tzinfo is not None:
        instant = instant.astimezone(timezone.utc).replace(tzinfo=None)
    if instant > datetime.now(timezone.utc).replace(tzinfo=None) + (timedelta(days=1) if len(normal) == 10 else timedelta(minutes=5)):
        raise ApiProblem(422, "observed_in_future", "observed_at cannot be later than now.")
    return normal


def create_assessment(db, blueprint_id: str, payload: dict, *, practice: bool = False) -> dict:
    for key in ("session_id", "case_key", "question", "answer"):
        if not str(payload.get(key) or "").strip():
            raise ApiProblem(422, "invalid_assessment", f"An assessment needs {key}.")
    score = _score(payload.get("score"))
    follow_up = payload.get("follow_up") or "pending"
    if follow_up not in FOLLOW_UP:
        raise ApiProblem(422, "invalid_follow_up", "A follow-up is pending, returned, expired or absent.")
    help_used = [str(item)[:120] for item in payload.get("help_used") or []][:8]
    assessment_id = payload.get("id") or _new("asm")
    rubric = str(payload.get("rubric_version") or RUBRIC_VERSION)[:40]
    prefix = PRACTICE_RUBRICS.get(rubric.strip())
    if (practice != bool(prefix) or practice != str(assessment_id).startswith(tuple(PRACTICE_RUBRICS.values()))
            or (prefix and not str(assessment_id).startswith(prefix))):
        raise ApiProblem(422, "reserved_practice", "Practice uses its own recording path.")
    observed_at = _observed_at(payload.get("observed_at"))
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        if not practice:
            require_non_practice(connection, blueprint_id)
        try:
            connection.execute(
                """INSERT INTO assessments(
                     id,blueprint_id,branch_id,session_id,case_key,question,answer,answer_label,
                     outcome_selected,score,binding_correct,rubric_version,revision,
                     help_used_json,follow_up,first_answer,first_score,learner,learner_ref,observed_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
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
                rubric,
                int(payload.get("revision") or 0),
                _encoded(help_used),
                follow_up,
                str(payload["answer"])[:80],
                score,
                (str(payload.get("learner") or "").strip()[:120] or None),
                (str(payload.get("learner_ref") or "").strip()[:120] or None),
                observed_at,
            ),
            )
        except Exception as error:
            if "UNIQUE" in str(error):
                raise ApiProblem(409, "exists", "That assessment id already exists.") from error
            raise
        row = connection.execute(
            "SELECT * FROM assessments WHERE id=?", (assessment_id,)
        ).fetchone()
        return assessment_view(connection, row)


def update_assessment(db, assessment_id: str, payload: dict, *, practice: bool = False) -> dict:
    """Amend an assessment by appending the next version; every earlier answer stays."""
    changes: dict[str, object] = {}
    for key in ("answer", "answer_label", "outcome_selected"):
        if key in payload:
            changes[key] = payload[key]
    if "score" in payload:
        changes["score"] = _score(payload["score"])
    if "binding_correct" in payload:
        changes["binding_correct"] = 1 if payload["binding_correct"] else 0
    if "help_used" in payload:
        changes["help_used_json"] = _encoded(
            [str(item)[:120] for item in payload["help_used"] or []][:8]
        )
    if "follow_up" in payload:
        if payload["follow_up"] not in FOLLOW_UP:
            raise ApiProblem(
                422, "invalid_follow_up", "A follow-up is pending, returned, expired or absent."
            )
        changes["follow_up"] = payload["follow_up"]
    if not changes:
        raise ApiProblem(422, "invalid_assessment", "Nothing to amend.")
    if "answer" in changes and not str(changes["answer"] or "").strip():
        raise ApiProblem(422, "invalid_assessment", "An amended answer is not empty.")
    with db.write() as connection:
        row = connection.execute(
            "SELECT * FROM assessments WHERE id=?", (assessment_id,)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That assessment does not exist.")
        if practice != (row["rubric_version"] in PRACTICE_RUBRICS):
            raise ApiProblem(409, "reserved_practice", "This record cannot be amended here.")
        current = assessment_view(connection, row)
        expected = payload.get("expected_version")
        if expected is not None and expected != current["version"]:
            raise ApiProblem(
                409,
                "assessment_changed",
                f"This assessment is at version {current['version']}; reload it before amending.",
                {"current_version": current["version"]},
            )
        latest = connection.execute(
            "SELECT * FROM assessment_versions WHERE assessment_id=? ORDER BY version DESC LIMIT 1",
            (assessment_id,),
        ).fetchone()
        base = latest if latest is not None else row
        merged = {
            key: changes.get(key, base[key])
            for key in (
                "answer",
                "answer_label",
                "outcome_selected",
                "score",
                "binding_correct",
                "help_used_json",
                "follow_up",
            )
        }
        connection.execute(
            """INSERT INTO assessment_versions(
                 id,blueprint_id,assessment_id,version,answer,answer_label,outcome_selected,score,
                 binding_correct,rubric_version,revision,help_used_json,follow_up,amended_by,
                 reason,recorded_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                _new("asv"),
                row["blueprint_id"],
                assessment_id,
                current["version"] + 1,
                str(merged["answer"])[:80],
                merged["answer_label"],
                merged["outcome_selected"],
                merged["score"],
                merged["binding_correct"],
                base["rubric_version"],
                base["revision"],
                merged["help_used_json"],
                merged["follow_up"],
                (str(payload.get("amended_by") or "").strip()[:120] or None),
                (str(payload.get("reason") or "").strip()[:500] or None),
                _now(),
            ),
        )
        return assessment_view(connection, row)


def assess(db, assessment_id: str, payload: dict) -> dict:
    """Append an assessor decision. The assessor is not the learner; a later
    decision supersedes the earlier one without erasing it."""
    assessor = str(payload.get("assessor") or "").strip()
    if not assessor:
        raise ApiProblem(422, "invalid_assessor", "Name the independent assessor.")
    decision = payload.get("decision")
    if decision not in DECISIONS:
        raise ApiProblem(
            422,
            "invalid_assessor",
            "A decision is accepted, revised, rejected or inconclusive.",
        )
    with db.write() as connection:
        row = connection.execute(
            "SELECT * FROM assessments WHERE id=?", (assessment_id,)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That assessment does not exist.")
        if row["rubric_version"] in PRACTICE_RUBRICS:
            raise ApiProblem(409, "practice_not_eligible", "Rehearsal cannot be assessed as field work.")
        assessor_ref = str(payload.get("assessor_ref") or "").strip()[:120] or None
        if row["learner"] and same_person(
            assessor, row["learner"], assessor_ref, row["learner_ref"]
        ):
            raise ApiProblem(
                422,
                "assessor_not_independent",
                "The assessor must not be the learner whose answer is being assessed.",
            )
        current = assessment_view(connection, row)
        version = payload.get("assessment_version") or current["version"]
        if version > current["version"]:
            raise ApiProblem(
                422,
                "invalid_reference",
                f"This assessment has no version {version}; its latest is {current['version']}.",
            )
        standing = connection.execute(
            "SELECT id FROM assessor_decisions WHERE assessment_id=? ORDER BY rowid DESC LIMIT 1",
            (assessment_id,),
        ).fetchone()
        connection.execute(
            """INSERT INTO assessor_decisions(
                 id,blueprint_id,assessment_id,assessment_version,assessor,assessor_ref,decision,
                 note,independence,supersedes_decision_id,recorded_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
            (
                _new("adec"),
                row["blueprint_id"],
                assessment_id,
                version,
                assessor[:120],
                assessor_ref,
                decision,
                payload.get("note"),
                "checked" if row["learner"] else "learner_unrecorded",
                standing["id"] if standing else None,
                _now(),
            ),
        )
        return assessment_view(connection, row)


def list_assessments(db, blueprint_id: str, filters: dict) -> dict:
    clauses = ["blueprint_id=?", "rubric_version NOT IN (?,?)"]
    values: list[object] = [blueprint_id, AP_RUBRIC, BIKE_RUBRIC]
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
        items = [assessment_view(connection, row) for row in rows]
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
    "assessment_view",
    "DECISIONS",
    "FOLLOW_UP",
    "RUBRIC_VERSION",
    "assess",
    "create_assessment",
    "list_assessments",
    "update_assessment",
]
