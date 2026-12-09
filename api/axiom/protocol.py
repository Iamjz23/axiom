"""The persisted field-experience protocol session (F09).

The seven-step protocol and its rubric were held only in panel state, so closing
or reloading lost the session. A session now lives in the notebook: one row per
notebook and browser session, saved explicitly, restored on return. A save names
the version it read (a second tab cannot overwrite a newer record), and a scored
record carries the digest of the answers it was scored against, so an edited
session cannot present a stale verdict as current.

UX-09 / D-68: the session row is a private, cancellable DRAFT with an autosave
state. Finalizing it appends a dated, frozen `protocol_assessments` row that links
the blueprint, branch revision, frozen run (when there is one), case, reviewer
role, observed-at time, prompts, rubric version, consent and evidence visibility.
Nothing appended is rewritten: an amendment names the assessment it supersedes,
a repeated finalize with the same request key returns the one durable record,
and joining an assessment to a trial freezes the practice context it came from.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3

from .errors import ApiProblem
from .store import _encoded, _new, _now

RUBRIC_VERSION = "axiom-protocol/1"
REVIEWER_ROLES = ("self", "operator", "independent", "practitioner")
CONSENTS = ("granted", "not_granted", "not_recorded")
VISIBILITIES = ("private", "shareable", "unknown")
CONTEXT_KEYS = (
    "reviewer_role",
    "observed_at",
    "consent",
    "evidence_visibility",
    "case_key",
    "decision_run_id",
)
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


def _validated_context(value) -> dict | None:
    """The practice context of a draft: who reviewed it, when, with what consent."""
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) - set(CONTEXT_KEYS):
        raise ApiProblem(
            422, "invalid_context", "The context names only " + ", ".join(CONTEXT_KEYS) + "."
        )
    for key, allowed in (
        ("reviewer_role", REVIEWER_ROLES),
        ("consent", CONSENTS),
        ("evidence_visibility", VISIBILITIES),
    ):
        if key in value and value[key] not in allowed:
            raise ApiProblem(422, "invalid_context", f"{key} is one of " + ", ".join(allowed) + ".")
    if "observed_at" in value:
        _instant(value["observed_at"])
    return {key: value[key] for key in CONTEXT_KEYS if key in value}


def _instant(value) -> str:
    from datetime import datetime

    text = str(value or "").strip()
    try:
        datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as error:
        raise ApiProblem(422, "invalid_time", "observed_at must be an ISO date or time.") from error
    return text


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
        "draft_state": row["draft_state"],
        "context": json.loads(row["context_json"] or "{}"),
        "autosaved_at": row["autosaved_at"],
        "autosave": (
            "cancelled"
            if row["draft_state"] == "cancelled"
            else "saved" if row["autosaved_at"] else "not_autosaved"
        ),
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
    context = _validated_context(payload.get("context"))
    autosaved_at = _now() if payload.get("autosave") else None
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
                     record_digest,rubric_version,context_json,autosaved_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)""",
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
                    _encoded(context or {}),
                    autosaved_at,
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
                       version=?, record_digest=?, rubric_version=?, updated_at=?,
                       draft_state='open', context_json=?, autosaved_at=?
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
                    _encoded(context if context is not None else json.loads(existing["context_json"])),
                    autosaved_at,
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


def _draft_row(connection, blueprint_id: str, session_id: str):
    if not str(session_id or "").strip():
        raise ApiProblem(422, "invalid_session", "A protocol session needs a session id.")
    if connection.execute("SELECT id FROM blueprints WHERE id=?", (blueprint_id,)).fetchone() is None:
        raise ApiProblem(404, "not_found", "That blueprint does not exist.")
    row = connection.execute(
        "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=?",
        (blueprint_id, session_id),
    ).fetchone()
    if row is None:
        raise ApiProblem(404, "no_draft", "There is no saved draft for that session.")
    return row


def cancel_draft(db, blueprint_id: str, session_id: str) -> dict:
    """Discard the private draft. Assessments already finalized are untouched."""
    with db.write() as connection:
        row = _draft_row(connection, blueprint_id, session_id)
        if row["draft_state"] != "cancelled":
            connection.execute(
                """UPDATE protocol_sessions
                   SET answers_json='{}', marks_json='{}', notes_json='{}', unanswered='',
                       next_evidence='', outcome='not yet observed', record_json=NULL,
                       record_digest=NULL, version=version+1, draft_state='cancelled',
                       autosaved_at=NULL, updated_at=?
                   WHERE id=?""",
                (_now(), row["id"]),
            )
        row = connection.execute(
            "SELECT * FROM protocol_sessions WHERE id=?", (row["id"],)
        ).fetchone()
    return _session(row)


def _assessment(connection, row) -> dict:
    successor = connection.execute(
        "SELECT id FROM protocol_assessments WHERE supersedes_id=?", (row["id"],)
    ).fetchone()
    joins = connection.execute(
        "SELECT trial_id FROM protocol_trial_links WHERE protocol_assessment_id=? ORDER BY rowid",
        (row["id"],),
    ).fetchall()
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "protocol_session_id": row["protocol_session_id"],
        "session_id": row["session_id"],
        "branch_id": row["branch_id"],
        "branch_revision": row["branch_revision"],
        "decision_run_id": row["decision_run_id"],
        "case_key": row["case_key"],
        "reviewer_role": row["reviewer_role"],
        "observed_at": row["observed_at"],
        "prompts": json.loads(row["prompts_json"]),
        "rubric_version": row["rubric_version"],
        "consent": row["consent"],
        "evidence_visibility": row["evidence_visibility"],
        "answers": json.loads(row["answers_json"]),
        "marks": json.loads(row["marks_json"]),
        "notes": json.loads(row["notes_json"]),
        "unanswered": row["unanswered"],
        "next_evidence": row["next_evidence"],
        "outcome": row["outcome"],
        "record": json.loads(row["record_json"]),
        "record_digest": row["record_digest"],
        "supersedes_id": row["supersedes_id"],
        "superseded_by": successor["id"] if successor else None,
        "current": successor is None,
        "request_key": row["request_key"],
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
        "trial_ids": [join["trial_id"] for join in joins],
    }


def finalize_session(db, blueprint_id: str, payload: dict) -> dict:
    """Append a dated assessment from the scored draft (UX-09).

    The same request key and content returns the one durable record (an
    interrupted response can be retried); the same key with different content is a
    conflict. A second assessment of a case must name the one it supersedes.
    """
    session_id = str(payload.get("session_id") or "").strip()
    case_key = str(payload.get("case_key") or "").strip()
    if not case_key:
        raise ApiProblem(422, "invalid_assessment", "An assessment names its case.")
    if payload.get("reviewer_role") not in REVIEWER_ROLES:
        raise ApiProblem(
            422, "invalid_context", "reviewer_role is one of " + ", ".join(REVIEWER_ROLES) + "."
        )
    if payload.get("consent") not in CONSENTS:
        raise ApiProblem(422, "invalid_context", "consent is one of " + ", ".join(CONSENTS) + ".")
    if payload.get("evidence_visibility") not in VISIBILITIES:
        raise ApiProblem(
            422, "invalid_context", "evidence_visibility is one of " + ", ".join(VISIBILITIES) + "."
        )
    if payload["evidence_visibility"] == "shareable" and payload["consent"] != "granted":
        raise ApiProblem(
            422,
            "consent_required",
            "Evidence is marked shareable only where the participant's consent is granted.",
        )
    observed_at = _instant(payload.get("observed_at"))
    prompts = [str(item)[:300] for item in payload.get("prompts") or []][:20]
    request_key = str(payload.get("request_key") or "").strip()[:80] or None
    supersedes = payload.get("supersedes_id")
    with db.write() as connection:
        draft = _draft_row(connection, blueprint_id, session_id)
        if draft["draft_state"] == "cancelled":
            raise ApiProblem(
                409, "draft_cancelled", "That draft was cancelled; save a new draft first."
            )
        branch_id = draft["branch_id"] or payload.get("branch_id")
        if not branch_id:
            raise ApiProblem(
                422, "branch_required", "An assessment is linked to the branch it was practised on."
            )
        branch = connection.execute(
            "SELECT id,rev FROM branches WHERE id=? AND blueprint_id=?", (branch_id, blueprint_id)
        ).fetchone()
        if branch is None:
            raise ApiProblem(422, "invalid_reference", "That branch is not in this notebook.")
        run_id = payload.get("decision_run_id")
        if run_id and connection.execute(
            "SELECT 1 FROM decision_runs WHERE id=? AND blueprint_id=?", (run_id, blueprint_id)
        ).fetchone() is None:
            raise ApiProblem(422, "invalid_reference", "That frozen run is not in this notebook.")
        record = json.loads(draft["record_json"]) if draft["record_json"] else None
        digest = _input_digest(
            json.loads(draft["answers_json"]),
            json.loads(draft["marks_json"]),
            json.loads(draft["notes_json"]),
            draft["unanswered"],
            draft["next_evidence"],
        )
        content = hashlib.sha256(
            json.dumps(
                [
                    session_id,
                    case_key,
                    digest,
                    branch["id"],
                    branch["rev"],
                    run_id,
                    payload["reviewer_role"],
                    observed_at,
                    prompts,
                    payload["consent"],
                    payload["evidence_visibility"],
                    supersedes,
                ],
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()
        if request_key:
            earlier = connection.execute(
                "SELECT * FROM protocol_assessments WHERE blueprint_id=? AND request_key=?",
                (blueprint_id, request_key),
            ).fetchone()
            if earlier is not None:
                if earlier["request_digest"] != content:
                    raise ApiProblem(
                        409,
                        "request_key_reuse",
                        "That request key was used for a different assessment.",
                    )
                return _assessment(connection, earlier)
        expected = payload.get("expected_version")
        if expected is not None and expected != draft["version"]:
            raise ApiProblem(
                409,
                "conflict",
                "This draft changed elsewhere; reload it before finalizing.",
                {"current_version": draft["version"]},
            )
        if record is None:
            raise ApiProblem(
                422, "not_scored", "Score the session before finalizing it as an assessment."
            )
        if draft["record_digest"] != digest:
            raise ApiProblem(
                409,
                "record_stale",
                "The answers changed after the session was scored; score it again first.",
            )
        current = connection.execute(
            """SELECT id FROM protocol_assessments p
               WHERE blueprint_id=? AND session_id=? AND case_key=?
                 AND NOT EXISTS (SELECT 1 FROM protocol_assessments n WHERE n.supersedes_id = p.id)""",
            (blueprint_id, session_id, case_key),
        ).fetchone()
        if supersedes is None and current is not None:
            raise ApiProblem(
                409,
                "assessment_exists",
                "This case already has an assessment; amend it by naming the one it supersedes.",
                {"current_id": current["id"]},
            )
        if supersedes is not None:
            earlier_row = connection.execute(
                "SELECT * FROM protocol_assessments WHERE id=? AND blueprint_id=?",
                (supersedes, blueprint_id),
            ).fetchone()
            if (
                earlier_row is None
                or earlier_row["session_id"] != session_id
                or earlier_row["case_key"] != case_key
            ):
                raise ApiProblem(
                    422,
                    "invalid_reference",
                    "An amendment supersedes an assessment of the same case in this session.",
                )
            if current is None or current["id"] != supersedes:
                raise ApiProblem(
                    409,
                    "already_superseded",
                    "That assessment was already amended; amend the latest one.",
                    {"current_id": current["id"] if current else None},
                )
        assessment_id = _new("pas")
        try:
            connection.execute(
                """INSERT INTO protocol_assessments(
                     id,blueprint_id,protocol_session_id,session_id,branch_id,branch_revision,
                     decision_run_id,case_key,reviewer_role,observed_at,prompts_json,
                     rubric_version,consent,evidence_visibility,answers_json,marks_json,notes_json,
                     unanswered,next_evidence,outcome,record_json,record_digest,supersedes_id,
                     request_key,request_digest,recorded_by,recorded_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    assessment_id,
                    blueprint_id,
                    draft["id"],
                    session_id,
                    branch["id"],
                    branch["rev"],
                    run_id,
                    case_key,
                    payload["reviewer_role"],
                    observed_at,
                    _encoded(prompts),
                    draft["rubric_version"] or RUBRIC_VERSION,
                    payload["consent"],
                    payload["evidence_visibility"],
                    draft["answers_json"],
                    draft["marks_json"],
                    draft["notes_json"],
                    draft["unanswered"],
                    draft["next_evidence"],
                    draft["outcome"],
                    draft["record_json"],
                    digest,
                    supersedes,
                    request_key,
                    content,
                    (str(payload.get("recorded_by") or "").strip()[:120] or None),
                    _now(),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise ApiProblem(
                409 if "append" in str(error) or "UNIQUE" in str(error) else 422,
                "assessment_refused",
                f"The assessment was refused: {error}",
            ) from error
        row = connection.execute(
            "SELECT * FROM protocol_assessments WHERE id=?", (assessment_id,)
        ).fetchone()
        return _assessment(connection, row)


def list_assessments(db, blueprint_id: str, filters: dict) -> dict:
    clauses = ["blueprint_id=?"]
    values: list[object] = [blueprint_id]
    for key in ("session_id", "case_key"):
        if filters.get(key):
            clauses.append(f"{key}=?")
            values.append(filters[key])
    with db.connection() as connection:
        if connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone() is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        rows = connection.execute(
            f"SELECT * FROM protocol_assessments WHERE {' AND '.join(clauses)} "
            "ORDER BY recorded_at, rowid",
            tuple(values),
        ).fetchall()
        return {"items": [_assessment(connection, row) for row in rows]}


def join_trial(db, assessment_id: str, payload: dict) -> dict:
    """Join a finalized assessment to a trial, freezing the practice context it came from."""
    trial_id = str(payload.get("trial_id") or "").strip()
    with db.write() as connection:
        row = connection.execute(
            "SELECT * FROM protocol_assessments WHERE id=?", (assessment_id,)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That assessment does not exist.")
        if connection.execute(
            "SELECT 1 FROM trials WHERE id=? AND blueprint_id=?", (trial_id, row["blueprint_id"])
        ).fetchone() is None:
            raise ApiProblem(422, "invalid_reference", "That trial is not in this notebook.")
        if connection.execute(
            "SELECT 1 FROM protocol_assessments WHERE supersedes_id=?", (assessment_id,)
        ).fetchone():
            raise ApiProblem(
                409,
                "assessment_superseded",
                "That assessment was amended; join the latest one to the trial.",
            )
        if connection.execute(
            "SELECT 1 FROM protocol_trial_links WHERE protocol_assessment_id=? AND trial_id=?",
            (assessment_id, trial_id),
        ).fetchone():
            raise ApiProblem(
                409, "already_joined", "That assessment is already joined to that trial."
            )
        context = {
            "session_id": row["session_id"],
            "case_key": row["case_key"],
            "branch_id": row["branch_id"],
            "branch_revision": row["branch_revision"],
            "decision_run_id": row["decision_run_id"],
            "reviewer_role": row["reviewer_role"],
            "observed_at": row["observed_at"],
            "rubric_version": row["rubric_version"],
            "consent": row["consent"],
            "evidence_visibility": row["evidence_visibility"],
            "record_digest": row["record_digest"],
        }
        link_id = _new("ptl")
        connection.execute(
            """INSERT INTO protocol_trial_links(
                 id,blueprint_id,protocol_assessment_id,trial_id,practice_context_json,joined_by,
                 joined_at)
               VALUES(?,?,?,?,?,?,?)""",
            (
                link_id,
                row["blueprint_id"],
                assessment_id,
                trial_id,
                _encoded(context),
                (str(payload.get("joined_by") or "").strip()[:120] or None),
                _now(),
            ),
        )
        link = connection.execute(
            "SELECT * FROM protocol_trial_links WHERE id=?", (link_id,)
        ).fetchone()
        return {
            "id": link["id"],
            "protocol_assessment_id": link["protocol_assessment_id"],
            "trial_id": link["trial_id"],
            "practice_context": json.loads(link["practice_context_json"]),
            "joined_by": link["joined_by"],
            "joined_at": link["joined_at"],
        }


__all__ = [
    "OUTCOMES",
    "RUBRIC_VERSION",
    "cancel_draft",
    "finalize_session",
    "get_session",
    "join_trial",
    "list_assessments",
    "save_session",
]
