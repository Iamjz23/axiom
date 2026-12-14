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

Schema 36: a draft belongs to one CASE (notebook, browser session and case key), so
finalizing on one branch never shows its answers on another, and the practice
context is typed: reviewer role, observed-at, consent, evidence visibility, frozen
run, observer, start time, active time, assistance and the evidence links (rows
naming sources of the same notebook). The score digest covers all of it. A row
written before schema 36 (`practice_typed = 0`) is read through its legacy
`__practice` answers key and keeps its original digest formula; nothing is copied
into the typed columns on its behalf.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3

from .errors import ApiProblem
from .practice_eligibility import require_non_practice
from .studio_state import PRACTICE_VERSION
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


LEGACY_PRACTICE_KEY = "__practice"
PRACTICE_FIELDS = ("observer", "started_at", "active_ms", "assistance", "evidence_source_ids")


def _input_digest(
    answers: dict,
    marks: dict,
    notes: dict,
    unanswered: str,
    next_evidence: str,
    practice: dict | None = None,
) -> str:
    """The digest a scored record is bound to.

    A typed row (schema 36) also covers its practice context, so changing the
    observer, the assistance or the evidence after scoring makes the score stale. A
    legacy row has no `practice` and keeps the formula its stored digest was made
    with (its practice, if any, sits inside `answers`).
    """
    body = {
        "answers": answers,
        "marks": marks,
        "notes": notes,
        "unanswered": unanswered,
        "next_evidence": next_evidence,
    }
    if practice is not None:
        body["practice"] = practice
    canonical = json.dumps(body, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _practice_digest_part(
    observer, started_at, active_ms, assistance: list, evidence_ids: list
) -> dict:
    return {
        "observer": observer or "",
        "started_at": started_at or "",
        "active_ms": int(active_ms or 0),
        "assistance": list(assistance),
        "evidence": list(evidence_ids),
    }


def _legacy_practice(answers: dict) -> dict:
    """Read the pre-schema-36 practice record from the answers key; invent nothing."""
    raw = answers.get(LEGACY_PRACTICE_KEY) if isinstance(answers, dict) else None
    parsed = None
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = None
    parsed = parsed if isinstance(parsed, dict) else {}
    evidence = []
    for item in parsed.get("evidence") or []:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            evidence.append(
                {
                    "source_id": item["id"],
                    "version": item.get("version") if isinstance(item.get("version"), int) else None,
                    "title": item.get("title") if isinstance(item.get("title"), str) else "",
                }
            )
    assistance = [item for item in parsed.get("assistance") or [] if isinstance(item, str)]
    active = parsed.get("active_ms")
    return {
        "typed": False,
        "observer": parsed["observer"] if isinstance(parsed.get("observer"), str) else "",
        "started_at": parsed["started_at"] if isinstance(parsed.get("started_at"), str) else None,
        "active_ms": int(active) if isinstance(active, (int, float)) and active >= 0 else 0,
        "assistance": assistance,
        "evidence": evidence,
    }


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


def _evidence_rows(connection, table: str, key: str, owner_id: str) -> list[dict]:
    rows = connection.execute(
        f"SELECT source_id, source_version, source_title FROM {table} "
        f"WHERE {key}=? ORDER BY position",
        (owner_id,),
    ).fetchall()
    return [
        {"source_id": r["source_id"], "version": r["source_version"], "title": r["source_title"]}
        for r in rows
    ]


def _draft_practice(connection, row, answers: dict) -> dict:
    """The practice context of a draft: typed columns, or the legacy answers key."""
    if not row["practice_typed"]:
        return _legacy_practice(answers)
    return {
        "typed": True,
        "observer": row["observer"] or "",
        "started_at": row["started_at"],
        "active_ms": row["active_ms"],
        "assistance": json.loads(row["assistance_json"]),
        "evidence": _evidence_rows(
            connection, "protocol_draft_evidence", "protocol_session_id", row["id"]
        ),
    }


def _digest_of_row(connection, row) -> str:
    answers = json.loads(row["answers_json"])
    practice = None
    if row["practice_typed"]:
        loaded = _draft_practice(connection, row, answers)
        practice = _practice_digest_part(
            loaded["observer"],
            loaded["started_at"],
            loaded["active_ms"],
            loaded["assistance"],
            [item["source_id"] for item in loaded["evidence"]],
        )
    return _input_digest(
        answers,
        json.loads(row["marks_json"]),
        json.loads(row["notes_json"]),
        row["unanswered"],
        row["next_evidence"],
        practice,
    )


def _draft_context(row) -> dict:
    if not row["practice_typed"]:
        return json.loads(row["context_json"] or "{}")
    typed = {
        "reviewer_role": row["reviewer_role"],
        "observed_at": row["observed_at"],
        "consent": row["consent"],
        "evidence_visibility": row["evidence_visibility"],
        "decision_run_id": row["decision_run_id"],
    }
    context = {key: value for key, value in typed.items() if value is not None}
    context["case_key"] = row["case_key"]
    return context


def _session(connection, row) -> dict:
    record = json.loads(row["record_json"]) if row["record_json"] else None
    answers = json.loads(row["answers_json"])
    current = _digest_of_row(connection, row)
    stale = bool(record and row["record_digest"] and row["record_digest"] != current)
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "branch_id": row["branch_id"],
        "session_id": row["session_id"],
        "case_key": row["case_key"],
        "decision_run_id": row["decision_run_id"],
        "version": row["version"],
        "answers": answers,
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
        "context": _draft_context(row),
        "practice": _draft_practice(connection, row, answers),
        "autosaved_at": row["autosaved_at"],
        "autosave": (
            "cancelled"
            if row["draft_state"] == "cancelled"
            else "saved" if row["autosaved_at"] else "not_autosaved"
        ),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _find_draft(connection, blueprint_id: str, session_id: str, case_key: str | None):
    """The draft of one case, or (no case named) the session's most recent draft.

    Naming no case is the pre-schema-36 contract: one draft per browser session.
    """
    if case_key:
        return connection.execute(
            "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=? AND case_key=?",
            (blueprint_id, session_id, case_key),
        ).fetchone()
    return connection.execute(
        """SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=?
           ORDER BY updated_at DESC, rowid DESC LIMIT 1""",
        (blueprint_id, session_id),
    ).fetchone()


def get_session(db, blueprint_id: str, session_id: str, case_key: str | None = None) -> dict:
    if not session_id.strip():
        raise ApiProblem(422, "invalid_session", "A protocol session needs a session id.")
    with db.connection() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        row = _find_draft(connection, blueprint_id, session_id, (case_key or "").strip() or None)
        return {"session": _session(connection, row) if row else None}


def _resolve_evidence(connection, blueprint_id: str, source_ids) -> list[dict]:
    """Source rows of THIS notebook, in the order given; a foreign or unknown id is refused."""
    if not isinstance(source_ids, list) or len(source_ids) > 20:
        raise ApiProblem(
            422, "invalid_evidence", "Evidence links are a list of at most 20 sources."
        )
    resolved: list[dict] = []
    for source_id in source_ids:
        if not isinstance(source_id, str) or not source_id.strip():
            raise ApiProblem(422, "invalid_evidence", "An evidence link names a source id.")
        if any(item["source_id"] == source_id for item in resolved):
            continue
        source = connection.execute(
            "SELECT id, version, title FROM sources WHERE id=? AND blueprint_id=?",
            (source_id, blueprint_id),
        ).fetchone()
        if source is None:
            raise ApiProblem(
                422,
                "invalid_reference",
                "That evidence source is not in this notebook.",
                {"source_id": source_id},
            )
        resolved.append(
            {"source_id": source["id"], "version": source["version"], "title": source["title"]}
        )
    return resolved


def _write_evidence(
    connection, table: str, key: str, blueprint_id: str, owner_id: str, items: list[dict]
) -> None:
    for position, item in enumerate(items):
        connection.execute(
            f"""INSERT INTO {table}(id,blueprint_id,{key},source_id,source_version,source_title,position)
                VALUES(?,?,?,?,?,?,?)""",
            (
                _new("pev"),
                blueprint_id,
                owner_id,
                item["source_id"],
                item["version"],
                item["title"],
                position,
            ),
        )


def _text_or_none(value, limit: int) -> str | None:
    text = str(value).strip()[:limit] if value is not None else ""
    return text or None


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
    case_key_in = _text_or_none(payload.get("case_key") or (context or {}).get("case_key"), 120)
    given = {name: payload.get(name) for name in PRACTICE_FIELDS}
    typed_save = case_key_in is not None or any(value is not None for value in given.values())
    if given["active_ms"] is not None and (
        not isinstance(given["active_ms"], int)
        or isinstance(given["active_ms"], bool)
        or given["active_ms"] < 0
    ):
        raise ApiProblem(422, "invalid_practice", "Active time is a whole number of milliseconds.")
    started_at = _instant(given["started_at"]) if given["started_at"] else None
    assistance = None
    if given["assistance"] is not None:
        assistance = [
            str(item).strip()[:300] for item in given["assistance"] if str(item).strip()
        ][:20]
    autosaved_at = _now() if payload.get("autosave") else None
    rubric_version = str(payload.get("rubric_version") or RUBRIC_VERSION)[:40]
    if rubric_version.strip() == PRACTICE_VERSION:
        raise ApiProblem(422, "reserved_practice", "Practice uses its own recording path.")
    unanswered = str(payload.get("unanswered") or "")[:1000]
    next_evidence = str(payload.get("next_evidence") or "")[:1000]
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        require_non_practice(connection, blueprint_id)
        branch_id = payload.get("branch_id")
        if branch_id:
            branch = connection.execute(
                "SELECT id FROM branches WHERE id=? AND blueprint_id=?",
                (branch_id, blueprint_id),
            ).fetchone()
            if branch is None:
                raise ApiProblem(422, "invalid_reference", "That branch is not in this notebook.")
        existing = _find_draft(connection, blueprint_id, session_id, case_key_in)
        # Practice values to store: what was sent, else what the draft already holds.
        typed = bool(typed_save or (existing is not None and existing["practice_typed"]))
        merged_context = (
            context
            if context is not None
            else (_draft_context(existing) if existing is not None else {})
        )
        merged_context = {key: value for key, value in merged_context.items() if key != "case_key"}
        run_id = merged_context.get("decision_run_id")
        if run_id and connection.execute(
            "SELECT 1 FROM decision_runs WHERE id=? AND blueprint_id=?", (run_id, blueprint_id)
        ).fetchone() is None:
            raise ApiProblem(422, "invalid_reference", "That frozen run is not in this notebook.")
        base = None
        if existing is not None and existing["practice_typed"]:
            base = _draft_practice(connection, existing, json.loads(existing["answers_json"]))
        if given["observer"] is not None:
            observer = _text_or_none(given["observer"], 120)
        else:
            observer = (base["observer"] or None) if base else None
        if given["started_at"] is None and base:
            started_at = base["started_at"]
        if given["active_ms"] is not None:
            active_ms = given["active_ms"]
        else:
            active_ms = base["active_ms"] if base else 0
        if assistance is None:
            assistance = base["assistance"] if base else []
        if given["evidence_source_ids"] is not None:
            evidence = _resolve_evidence(connection, blueprint_id, given["evidence_source_ids"])
        else:
            evidence = base["evidence"] if base else []
        digest = _input_digest(
            answers,
            marks,
            notes,
            unanswered,
            next_evidence,
            _practice_digest_part(
                observer, started_at, active_ms, assistance, [item["source_id"] for item in evidence]
            )
            if typed
            else None,
        )
        typed_columns = (
            (
                merged_context.get("reviewer_role"),
                merged_context.get("observed_at"),
                merged_context.get("consent"),
                merged_context.get("evidence_visibility"),
                run_id,
                observer,
                started_at,
                int(active_ms),
                _encoded(assistance),
            )
            if typed
            else (None, None, None, None, None, None, None, 0, "[]")
        )
        if existing is None:
            session_row_id = _new("prt")
            row_case_key = case_key_in or f"{blueprint_id}:{branch_id or 'baseline'}"
            connection.execute(
                """INSERT INTO protocol_sessions(
                     id,blueprint_id,branch_id,session_id,answers_json,marks_json,
                     notes_json,unanswered,next_evidence,outcome,record_json,version,
                     record_digest,rubric_version,context_json,autosaved_at,case_key,
                     reviewer_role,observed_at,consent,evidence_visibility,decision_run_id,
                     observer,started_at,active_ms,assistance_json,practice_typed)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    session_row_id,
                    blueprint_id,
                    branch_id,
                    session_id,
                    _encoded(answers),
                    _encoded(marks),
                    _encoded(notes),
                    unanswered,
                    next_evidence,
                    outcome,
                    _encoded(record) if record is not None else None,
                    digest if record is not None else None,
                    rubric_version,
                    _encoded(context or {}),
                    autosaved_at,
                    row_case_key,
                    *typed_columns,
                    1 if typed else 0,
                ),
            )
            owner_id = session_row_id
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
                       draft_state='open', context_json=?, autosaved_at=?,
                       reviewer_role=?, observed_at=?, consent=?, evidence_visibility=?,
                       decision_run_id=?, observer=?, started_at=?, active_ms=?,
                       assistance_json=?, practice_typed=?
                   WHERE id=? AND version=?""",
                (
                    branch_id if branch_id is not None else existing["branch_id"],
                    _encoded(answers),
                    _encoded(marks),
                    _encoded(notes),
                    unanswered,
                    next_evidence,
                    outcome,
                    _encoded(record) if record is not None else None,
                    expected + 1,
                    digest if record is not None else None,
                    rubric_version,
                    _now(),
                    _encoded(
                        context if context is not None else json.loads(existing["context_json"])
                    ),
                    autosaved_at,
                    *typed_columns,
                    1 if typed else 0,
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
            owner_id = existing["id"]
        if typed:
            connection.execute(
                "DELETE FROM protocol_draft_evidence WHERE protocol_session_id=?", (owner_id,)
            )
            _write_evidence(
                connection,
                "protocol_draft_evidence",
                "protocol_session_id",
                blueprint_id,
                owner_id,
                evidence,
            )
        row = connection.execute(
            "SELECT * FROM protocol_sessions WHERE id=?", (owner_id,)
        ).fetchone()
        return _session(connection, row)


def _draft_row(connection, blueprint_id: str, session_id: str, case_key: str | None = None):
    if not str(session_id or "").strip():
        raise ApiProblem(422, "invalid_session", "A protocol session needs a session id.")
    if connection.execute("SELECT id FROM blueprints WHERE id=?", (blueprint_id,)).fetchone() is None:
        raise ApiProblem(404, "not_found", "That blueprint does not exist.")
    row = _find_draft(connection, blueprint_id, session_id, (case_key or "").strip() or None)
    if row is None:
        raise ApiProblem(404, "no_draft", "There is no saved draft for that session.")
    return row


def cancel_draft(db, blueprint_id: str, session_id: str, case_key: str | None = None) -> dict:
    """Discard the private draft. Assessments already finalized are untouched."""
    with db.write() as connection:
        row = _draft_row(connection, blueprint_id, session_id, case_key)
        if row["draft_state"] != "cancelled":
            connection.execute(
                """UPDATE protocol_sessions
                   SET answers_json='{}', marks_json='{}', notes_json='{}', unanswered='',
                       next_evidence='', outcome='not yet observed', record_json=NULL,
                       record_digest=NULL, version=version+1, draft_state='cancelled',
                       autosaved_at=NULL, updated_at=?, observer=NULL, started_at=NULL,
                       active_ms=0, assistance_json='[]'
                   WHERE id=?""",
                (_now(), row["id"]),
            )
            connection.execute(
                "DELETE FROM protocol_draft_evidence WHERE protocol_session_id=?", (row["id"],)
            )
        row = connection.execute(
            "SELECT * FROM protocol_sessions WHERE id=?", (row["id"],)
        ).fetchone()
        return _session(connection, row)


def _assessment_practice(connection, row, answers: dict) -> dict:
    if not row["practice_typed"]:
        return _legacy_practice(answers)
    return {
        "typed": True,
        "observer": row["observer"] or "",
        "started_at": row["started_at"],
        "active_ms": row["active_ms"],
        "assistance": json.loads(row["prompts_json"]),
        "evidence": _evidence_rows(
            connection, "protocol_assessment_evidence", "protocol_assessment_id", row["id"]
        ),
    }


def _assessment(connection, row) -> dict:
    successor = connection.execute(
        "SELECT id FROM protocol_assessments WHERE supersedes_id=?", (row["id"],)
    ).fetchone()
    joins = connection.execute(
        "SELECT trial_id FROM protocol_trial_links WHERE protocol_assessment_id=? ORDER BY rowid",
        (row["id"],),
    ).fetchall()
    answers = json.loads(row["answers_json"])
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
        "answers": answers,
        "marks": json.loads(row["marks_json"]),
        "notes": json.loads(row["notes_json"]),
        "unanswered": row["unanswered"],
        "next_evidence": row["next_evidence"],
        "outcome": row["outcome"],
        "record": json.loads(row["record_json"]),
        "record_digest": row["record_digest"],
        "practice": _assessment_practice(connection, row, answers),
        "supersedes_id": row["supersedes_id"],
        "superseded_by": successor["id"] if successor else None,
        "current": successor is None,
        "request_key": row["request_key"],
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
        "trial_ids": [join["trial_id"] for join in joins],
    }


def _finalize_draft(connection, blueprint_id: str, session_id: str, case_key: str):
    """The draft being finalized: that case's own, or a pre-schema-36 session draft.

    A draft written with a case key belongs to that case alone. Only a legacy draft
    (no practice context, one per browser session) may be finalized under another
    case key, which is the contract it was written under.
    """
    if not str(session_id or "").strip():
        raise ApiProblem(422, "invalid_session", "A protocol session needs a session id.")
    if connection.execute("SELECT id FROM blueprints WHERE id=?", (blueprint_id,)).fetchone() is None:
        raise ApiProblem(404, "not_found", "That blueprint does not exist.")
    row = connection.execute(
        "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=? AND case_key=?",
        (blueprint_id, session_id, case_key),
    ).fetchone()
    if row is not None:
        return row
    rows = connection.execute(
        "SELECT * FROM protocol_sessions WHERE blueprint_id=? AND session_id=?",
        (blueprint_id, session_id),
    ).fetchall()
    if len(rows) == 1 and not rows[0]["practice_typed"]:
        return rows[0]
    raise ApiProblem(404, "no_draft", "There is no saved draft for that case.")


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
    request_key = str(payload.get("request_key") or "").strip()[:80] or None
    supersedes = payload.get("supersedes_id")
    with db.write() as connection:
        draft = _finalize_draft(connection, blueprint_id, session_id, case_key)
        if draft["draft_state"] == "cancelled":
            raise ApiProblem(
                409, "draft_cancelled", "That draft was cancelled; save a new draft first."
            )
        prompts = [str(item)[:300] for item in payload.get("prompts") or []][:20]
        if draft["practice_typed"]:
            draft_assistance = json.loads(draft["assistance_json"])
            if draft_assistance:
                # Preserve recorded typed assistance rather than overwriting it with finalize prompts.
                prompts = draft_assistance + [item for item in prompts if item not in draft_assistance]
                prompts = prompts[:20]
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
        run_id = payload.get("decision_run_id") or draft["decision_run_id"]
        if run_id and connection.execute(
            "SELECT 1 FROM decision_runs WHERE id=? AND blueprint_id=?", (run_id, blueprint_id)
        ).fetchone() is None:
            raise ApiProblem(422, "invalid_reference", "That frozen run is not in this notebook.")
        record = json.loads(draft["record_json"]) if draft["record_json"] else None
        digest = _digest_of_row(connection, draft)
        # The branch revision is deliberately not part of the replay digest: an autosave between a
        # lost response and its retry must still return the one assessment (R4-2).
        content = hashlib.sha256(
            json.dumps(
                [
                    session_id,
                    case_key,
                    digest,
                    branch["id"],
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
        typed = bool(draft["practice_typed"])
        assessment_id = _new("pas")
        try:
            connection.execute(
                """INSERT INTO protocol_assessments(
                     id,blueprint_id,protocol_session_id,session_id,branch_id,branch_revision,
                     decision_run_id,case_key,reviewer_role,observed_at,prompts_json,
                     rubric_version,consent,evidence_visibility,answers_json,marks_json,notes_json,
                     unanswered,next_evidence,outcome,record_json,record_digest,supersedes_id,
                     request_key,request_digest,recorded_by,recorded_at,
                     observer,started_at,active_ms,practice_typed)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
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
                    draft["observer"] if typed else None,
                    draft["started_at"] if typed else None,
                    draft["active_ms"] if typed else 0,
                    1 if typed else 0,
                ),
            )
        except sqlite3.IntegrityError as error:
            raise ApiProblem(
                409 if "append" in str(error) or "UNIQUE" in str(error) else 422,
                "assessment_refused",
                f"The assessment was refused: {error}",
            ) from error
        if typed:
            _write_evidence(
                connection,
                "protocol_assessment_evidence",
                "protocol_assessment_id",
                blueprint_id,
                assessment_id,
                _evidence_rows(
                    connection, "protocol_draft_evidence", "protocol_session_id", draft["id"]
                ),
            )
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
