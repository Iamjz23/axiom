"""Local transfer/2: observed marks, methodology declaration and credit are separate.

An assessor code compares reported roles; it does not authenticate an identity.
A current evidence link does not prove the assessor's account. No source text,
assessment answers, identities or projected benefits belong in this response.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Request
from pydantic import Field

from . import protocol
from .errors import ApiProblem
from .identity import normalize_identity
from .practice_eligibility import require_non_practice
from .schemas import StrictModel
from .store import _new

router = APIRouter(prefix="/api")
DECLARED = {
    "unseen": "Fresh case not confirmed",
    "blind_to_method": "Method blinding not confirmed",
    "independent": "Independence not confirmed",
    "real_evidence": "Field evidence not confirmed",
}


class Attestation(StrictModel):
    first_day_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    assessment_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    assessor_ref: str = Field(pattern=r"^[a-zA-Z0-9_-]{3,64}$")
    unseen: bool | None
    blind_to_method: bool | None
    independent: bool | None
    real_evidence: bool | None


def _code(value: str | None) -> str:
    return normalize_identity(value).replace(" ", "")


def _key(value: str | None) -> str:
    return hashlib.sha256(("transfer/2:" + _code(value)).encode()).hexdigest()


def _instant(value):
    instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if instant.tzinfo is None:
        raise ValueError("A date alone cannot order two observations.")
    return instant.astimezone(timezone.utc)


def _chronology(person, first, attempt, grade):
    try:
        consent, start = _instant(person["consent_at"]), _instant(first["started_at"])
        attempted, observed = _instant(attempt["attempted_at"]), _instant(grade["observed_at"])
        delay = first["declared_delay_days"]
        return (
            delay > 0 and consent <= start and start + timedelta(days=delay) <= attempted
            and attempt["attempted_at"][:10] >= first["return_due_on"]
            and attempted + timedelta(minutes=attempt["latency_minutes"]) <= observed
            and observed < _instant(grade["recorded_at"]) + timedelta(seconds=1)
            and observed <= datetime.now(timezone.utc)
            and (not grade["started_at"] or attempted <= _instant(grade["started_at"]) <= observed)
        )
    except (TypeError, ValueError, OverflowError, AttributeError):
        return False


def _evidence(tx, grade) -> bool:
    # A private source is valid for its local owner, never for publication.
    # A new version or a withdrawal requires new evidence and a fresh assessment.
    rows = tx.execute(
        """SELECT p.source_id, p.source_version, s.version, s.sha256, s.source_text,
                  EXISTS(SELECT 1 FROM sources n WHERE n.blueprint_id=p.blueprint_id
                         AND n.source_key=s.source_key AND n.version>s.version) AS newer,
                  EXISTS(SELECT 1 FROM withdrawals w WHERE w.blueprint_id=p.blueprint_id
                         AND w.subject_kind='source' AND w.subject_id=p.source_id AND w.action='withdraw') AS revoked
           FROM protocol_assessment_evidence p LEFT JOIN sources s
             ON s.id=p.source_id AND s.blueprint_id=p.blueprint_id
           WHERE p.blueprint_id=? AND p.protocol_assessment_id=? ORDER BY p.position""",
        (grade["blueprint_id"],grade["id"]),
    ).fetchall()
    if not rows or any(s["newer"] or s["revoked"] or s["source_version"] != s["version"] for s in rows):
        return False
    if any(not s["source_text"].strip() or hashlib.sha256(s["source_text"].encode()).hexdigest() != s["sha256"]
           for s in rows):
        return False
    # Assistance is empty for eligible records; the digest includes it.
    practice = protocol._practice_digest_part(grade["observer"], grade["started_at"], grade["active_ms"], [],
                                              [s["source_id"] for s in rows])
    return grade["record_digest"] == protocol._input_digest(
        json.loads(grade["answers_json"]), json.loads(grade["marks_json"]), json.loads(grade["notes_json"]),
        grade["unanswered"], grade["next_evidence"], practice,
    )


def _marks(grade):
    from .field import RUBRIC_ELEMENTS

    record = json.loads(grade["record_json"])
    rubric = record["marks"]
    checked = json.loads(grade["marks_json"])
    return (grade["practice_typed"] and grade["rubric_version"] == protocol.RUBRIC_VERSION
            and len(rubric) == len(RUBRIC_ELEMENTS)
            and {m["element"] for m in rubric} == set(RUBRIC_ELEMENTS)
            and all(isinstance(m["unaided"], bool) and m["unaided"] is checked.get(m["element"],False) for m in rubric))


def _exposed(tx, attempt, grade):
    # A correction may change a recorded mark, but it cannot un-show an
    # answer. Follow every linked grade, even if a correction replaced it.
    return tx.execute(
        """WITH RECURSIVE returns(id) AS (
             SELECT ? UNION SELECT t.supersedes_id FROM field_transfer_attempts t JOIN returns r ON t.id=r.id
           ), grades(id) AS (
             SELECT ? UNION SELECT t.protocol_assessment_id FROM field_transfer_attempts t JOIN returns r ON t.id=r.id
             UNION SELECT p.supersedes_id FROM protocol_assessments p JOIN grades g ON p.id=g.id
           )
           SELECT 1 FROM field_transfer_attempts t JOIN returns r ON t.id=r.id
             WHERE t.key_shown OR trim(coalesce(t.hints_used,''))<>''
           UNION ALL SELECT 1 FROM protocol_assessments p JOIN grades g ON p.id=g.id
             WHERE json(p.prompts_json)<>'[]' LIMIT 1""",
        (attempt["id"],grade["id"]),
    ).fetchone() is not None


def _checks(tx, person, first, attempt, grade):
    reasons = []
    if person["synthetic"] or person["role"] != "learner" or person["eligibility"] != "eligible":
        reasons.append("Not an eligible field learner")
    if person["consent"] != "granted" or tx.execute(
        "SELECT 1 FROM field_enrolment_events WHERE enrolment_id=? AND kind='withdrew'", (person["id"],)
    ).fetchone():
        reasons.append("Consent missing or withdrawn")
    case = _code(attempt["transfer_case_key"])
    if not case or case == _code(first["case_key"]) or attempt["transfer_case_key"] != grade["case_key"]:
        reasons.append("Different case not established")
    if grade["reviewer_role"] != "independent":
        reasons.append("No independent assessor role")
    if grade["consent"] != "granted" or grade["evidence_visibility"] not in ("private","shareable"):
        reasons.append("Assessment consent or scope unknown")
    if not tx.execute("SELECT 1 FROM branches WHERE id=? AND blueprint_id=? AND rev=?",
                      (grade["branch_id"],grade["blueprint_id"],grade["branch_revision"])).fetchone():
        reasons.append("Graded route has changed")
    if not _chronology(person, first, attempt, grade):
        reasons.append("Delay or grade chronology not established")
    assessor = _code(grade["observer"])
    learner = {_code(person[k]) for k in ("participant_label","participant_ref")} - {""}
    recorders = {_code(row["recorded_by"]) for row in (person,first,attempt,grade)}
    if (len(assessor) < 3 or not learner or "" in recorders or learner & recorders
            or assessor in learner or assessor in recorders):
        reasons.append("Distinct assessor, learner and recorder codes required")
    if _exposed(tx,attempt,grade):
        reasons.append("Answer key, hint or prompt recorded")
    if not _marks(grade):
        reasons.append("Complete matching typed rubric required")
    if not _evidence(tx, grade):
        reasons.append("No current unassisted source record")
    return reasons


def _current_day(tx, attempt):
    return tx.execute(
        """WITH RECURSIVE lineage(id) AS (
             SELECT ? UNION SELECT d.id FROM field_first_day d JOIN lineage l ON d.supersedes_id=l.id
           ) SELECT d.* FROM field_first_day d JOIN lineage l ON l.id=d.id
             WHERE d.enrolment_id=? AND d.blueprint_id=? AND NOT EXISTS
               (SELECT 1 FROM field_first_day n WHERE n.supersedes_id=d.id)""",
        (attempt["first_day_id"],attempt["enrolment_id"],attempt["blueprint_id"]),
    ).fetchone()


def _scope(tx, attempt, standing, first=None, current=True):
    person = tx.execute("SELECT * FROM field_enrolments WHERE id=? AND blueprint_id=?",
                        (attempt["enrolment_id"],attempt["blueprint_id"])).fetchone()
    day = _current_day(tx,attempt)
    if not current or not person or not day or (first and first["id"] != day["id"]):
        return None, None, ["Superseded return or first day"]
    if not standing:
        return day, None, ["No current linked grade"]
    grade = tx.execute(
        """SELECT * FROM protocol_assessments a WHERE a.id=? AND a.blueprint_id=?
           AND NOT EXISTS(SELECT 1 FROM protocol_assessments n WHERE n.supersedes_id=a.id)""",
        (standing["assessment_id"],attempt["blueprint_id"]),
    ).fetchone()
    if not grade:
        return day, None, ["No current linked grade"]
    try:
        reasons = _checks(tx,person,day,attempt,grade)
    except (TypeError, ValueError, KeyError, AttributeError):
        reasons = ["Unverifiable assessment"]
    if not standing["stored_flag_agrees"]:
        reasons.append("Stored grade disagrees with the rubric")
    return day, grade, reasons


def qualification(tx, attempt, standing, *, first=None, current=True, as_of=None):
    day, grade, reasons = _scope(tx,attempt,standing,first,current)
    declaration = None
    if day and grade:
        declaration = tx.execute(
            """SELECT * FROM field_transfer_attestations
               WHERE transfer_id=? AND first_day_id=? AND assessment_id=? AND blueprint_id=?
               AND substr(recorded_at,1,10)<=?""",
            (attempt["id"],day["id"],grade["id"],attempt["blueprint_id"],as_of or "9999-12-31"),
        ).fetchone()
    # Only expose an actionable grade ID for rows eligible for an attestation.
    assessment = grade["id"] if grade and not reasons else None
    if declaration:
        if declaration["assessment_digest"] != grade["record_digest"] or declaration["assessor_key"] != _key(grade["observer"]):
            reasons.append("Assessment binding changed")
        reasons.extend(reason for key,reason in DECLARED.items() if declaration[key] != 1)
    elif not reasons:
        reasons.append("Conditions not attested")
    passed = not reasons and standing["passed"]
    return {"version":"transfer/2","attested":bool(declaration),"assessment_id":assessment,
            "first_day_id":day["id"] if assessment else None,
            "assessed":not reasons,"passed":passed,"reasons":reasons,
            "status":"unqualified" if reasons else "passed" if passed else "failed"}


def _conflict():
    return ApiProblem(409,"attestation_stale","Check the current return, assessor code, evidence and existing declaration.")


def record_attestation(db, transfer_id, data):
    from . import field

    body = Attestation.model_validate(data)
    with db.write() as tx:
        t = tx.execute("SELECT * FROM field_transfer_attempts WHERE id=?", (transfer_id,)).fetchone()
        if not t:
            raise _conflict()
        bp = t["blueprint_id"]
        require_non_practice(tx,bp)
        current = field._current_ids(tx,"field_transfer_attempts",bp)
        owners = field._grade_owners(tx,bp,field._current_ids(tx,"field_first_day",bp),current)
        standing = field.assessment_standing(tx,t["protocol_assessment_id"],owners=owners)
        day, grade, reasons = _scope(tx,t,standing,current=transfer_id in current)
        key = _key(body.assessor_ref)
        if (reasons or day["id"] != body.first_day_id or grade["id"] != body.assessment_id
                or key != _key(grade["observer"])):
            raise _conflict()
        existing = tx.execute(
            "SELECT * FROM field_transfer_attestations WHERE transfer_id=? AND first_day_id=? AND assessment_id=?",
            (transfer_id,day["id"],grade["id"]),
        ).fetchone()
        if existing:
            if (existing["assessor_key"] != key or existing["assessment_digest"] != grade["record_digest"]
                    or any(existing[k] != getattr(body,k) for k in DECLARED)):
                raise _conflict()
        else:
            try:
                tx.execute(
                    """INSERT INTO field_transfer_attestations
                       (id,blueprint_id,transfer_id,first_day_id,assessment_id,assessment_digest,
                        assessor_key,unseen,blind_to_method,independent,real_evidence)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                    (_new("fta2"),bp,transfer_id,day["id"],grade["id"],grade["record_digest"],
                     key,body.unseen,body.blind_to_method,body.independent,body.real_evidence),
                )
            except sqlite3.IntegrityError:
                raise _conflict() from None
        return qualification(tx,t,standing)


@router.post("/field/transfers/{transfer_id}/attestation")
def attest(transfer_id: str, payload: Attestation, request: Request) -> dict:
    return record_attestation(request.app.state.database,transfer_id,payload.model_dump())
