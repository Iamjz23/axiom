"""The private outcomes lookup (handbook M6.3).

An outcome is indexed by mechanism, sector, cohort, unit, scale, constraint and
proof level so a different company can find a comparable case — failed,
inconclusive or favourable. What travels is a reviewed abstraction and the local
applicability questions, never a price, a buyer name, a worker identity or a
claim of achieved savings. A reviewed abstraction can seed a new hypothesis in
another notebook; an unreviewed one cannot.
"""

from __future__ import annotations

import json
import re

from .errors import ApiProblem
from .store import _encoded, _new, _now

PROOF_LEVELS = ("reviewed", "observed", "assumed", "inferred")
OUTCOMES = ("failed", "inconclusive", "favorable")
REDACTION_TOKENS = ("CAD", "USD", "EUR", "GBP", "CHF", "$", "€", "£")
MONEY_LIKE = re.compile(r"(?i)(cad|usd|eur|gbp|chf|\$|€|£)\s*\d")
PERCENT_LIKE = re.compile(r"\d\s*%")
SAVINGS_LIKE = re.compile(r"(?i)(saved|saving|savings|cost reduction).{0,24}\d")
REDACTED_FIELDS = (
    "amounts",
    "buyer names",
    "worker identities",
    "achieved savings",
)
APPLICABILITY_TEMPLATE = (
    "Does the same constraint hold here ({constraint})?",
    "Is the cohort defined the same way ({cohort})?",
    "Can the mechanism ({mechanism}) run at this scale ({scale})?",
    "What would stop it in this company, and who could stop it?",
)


def _pattern(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "trial_id": row["trial_id"],
        "title": row["title"],
        "mechanism": row["mechanism"],
        "sector": row["sector"],
        "cohort": row["cohort"],
        "unit": row["unit"],
        "scale": row["scale"],
        "constraint": row["constraint_label"],
        "proof_level": row["proof_level"],
        "outcome": row["outcome"],
        "pattern": row["pattern"],
        "applicability_questions": json.loads(row["applicability_questions_json"]),
        "transferable": bool(row["transferable"]),
        "limitations": row["limitations"],
        "review_status": row["review_status"],
        "reviewer": row["reviewer"],
        "reviewed_at": row["reviewed_at"],
        "created_at": row["created_at"],
    }


def _private_tokens(connection, trial_id: str | None) -> list[str]:
    if not trial_id:
        return []
    trial = connection.execute("SELECT * FROM trials WHERE id=?", (trial_id,)).fetchone()
    if trial is None:
        return []
    values = [
        trial["owner_role"],
        trial["data_custodian"],
        trial["approver"],
        trial["stopper"],
    ]
    # R2-2: a name amended into a control is as private as the one it replaced, and
    # the replaced one is still on the record, so both are kept out of a pattern.
    for amendment in connection.execute(
        "SELECT new_value FROM trial_amendments WHERE trial_id=? "
        "AND field IN ('data_custodian','approver','stopper')",
        (trial_id,),
    ).fetchall():
        values.append(amendment["new_value"])
    return [value.strip() for value in values if value and value.strip()]


def _redaction_problem(values: list[str], private: list[str]) -> str | None:
    for value in values:
        text = str(value or "")
        folded = text.casefold()
        for token in REDACTION_TOKENS:
            if token.casefold() in folded:
                return f"Remove “{token}”: the pattern travels without amounts or currency."
        if MONEY_LIKE.search(text):
            return "Remove the amount: the pattern travels without prices or currency."
        if PERCENT_LIKE.search(text):
            return "Remove the percentage: the pattern travels without an achieved-saving claim."
        if SAVINGS_LIKE.search(text):
            return "Remove the savings claim: the pattern travels without an achieved result."
        for name in private:
            if name and name.casefold() in folded:
                return "Remove a recorded name: the pattern travels without buyer or worker identities."
    return None


def create_pattern(db, blueprint_id: str, payload: dict) -> dict:
    title = str(payload.get("title") or "").strip()
    if not title:
        raise ApiProblem(422, "invalid_pattern", "A pattern needs a title.")
    proof = payload.get("proof_level", "observed")
    if proof not in PROOF_LEVELS:
        raise ApiProblem(422, "invalid_pattern", "Name a proof level.")
    outcome = payload.get("outcome")
    if outcome not in OUTCOMES:
        raise ApiProblem(422, "invalid_pattern", "An outcome is failed, inconclusive or favorable.")
    questions = [str(item)[:300] for item in payload.get("applicability_questions") or []][:8]
    if not questions:
        questions = [
            template.format(
                constraint=payload.get("constraint", "the constraint"),
                cohort=payload.get("cohort", "the cohort"),
                mechanism=payload.get("mechanism", "the mechanism"),
                scale=payload.get("scale", "this scale"),
            )
            for template in APPLICABILITY_TEMPLATE
        ]
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        trial_id = payload.get("trial_id")
        if trial_id:
            trial = connection.execute(
                "SELECT id FROM trials WHERE id=? AND blueprint_id=?", (trial_id, blueprint_id)
            ).fetchone()
            if trial is None:
                raise ApiProblem(422, "invalid_reference", "That trial is not in this notebook.")
        private = _private_tokens(connection, trial_id)
        travelling = [
            title,
            payload.get("mechanism"),
            payload.get("sector"),
            payload.get("cohort"),
            payload.get("unit"),
            payload.get("scale"),
            payload.get("constraint"),
            payload.get("pattern"),
            payload.get("limitations"),
            *questions,
        ]
        problem = _redaction_problem([str(value) for value in travelling], private)
        if problem:
            raise ApiProblem(422, "redaction_required", problem)
        pattern_id = _new("out")
        connection.execute(
            """INSERT INTO outcome_patterns(
                 id,blueprint_id,trial_id,title,mechanism,sector,cohort,unit,scale,
                 constraint_label,proof_level,outcome,pattern,applicability_questions_json,
                 transferable,limitations)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                pattern_id,
                blueprint_id,
                trial_id,
                title,
                str(payload.get("mechanism") or "unspecified")[:120],
                str(payload.get("sector") or "unspecified")[:120],
                str(payload.get("cohort") or "unspecified")[:300],
                str(payload.get("unit") or "case")[:80],
                str(payload.get("scale") or "one week")[:120],
                str(payload.get("constraint") or "unspecified")[:200],
                proof,
                outcome,
                str(payload.get("pattern") or title)[:2000],
                _encoded(questions),
                1 if payload.get("transferable") else 0,
                str(payload.get("limitations") or "The evidence does not support transfer.")[:1000],
            ),
        )
        row = connection.execute(
            "SELECT * FROM outcome_patterns WHERE id=?", (pattern_id,)
        ).fetchone()
    return _pattern(row)


def review_pattern(db, pattern_id: str, reviewer: str) -> dict:
    reviewer = reviewer.strip()
    if not reviewer:
        raise ApiProblem(422, "invalid_review", "Name the reviewer of the abstraction.")
    with db.write() as connection:
        row = connection.execute(
            "SELECT * FROM outcome_patterns WHERE id=?", (pattern_id,)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That pattern does not exist.")
        connection.execute(
            "UPDATE outcome_patterns SET review_status='reviewed', reviewer=?, reviewed_at=? WHERE id=?",
            (reviewer, _now(), pattern_id),
        )
        updated = connection.execute(
            "SELECT * FROM outcome_patterns WHERE id=?", (pattern_id,)
        ).fetchone()
    return _pattern(updated)


def list_patterns(db, blueprint_id: str, filters: dict) -> dict:
    clauses = ["blueprint_id=?"]
    values: list[object] = [blueprint_id]
    columns = {
        "mechanism": "mechanism",
        "sector": "sector",
        "cohort": "cohort",
        "unit": "unit",
        "scale": "scale",
        "constraint": "constraint_label",
        "proof_level": "proof_level",
        "outcome": "outcome",
    }
    for key, column in columns.items():
        value = filters.get(key)
        if value:
            clauses.append(f"{column}=?")
            values.append(value)
    with db.connection() as connection:
        rows = connection.execute(
            f"SELECT * FROM outcome_patterns WHERE {' AND '.join(clauses)} "
            "ORDER BY created_at DESC, rowid DESC",
            tuple(values),
        ).fetchall()
    items = [_pattern(row) for row in rows]
    return {
        "items": items,
        "counts": {
            "failed": sum(1 for item in items if item["outcome"] == "failed"),
            "inconclusive": sum(1 for item in items if item["outcome"] == "inconclusive"),
            "favorable": sum(1 for item in items if item["outcome"] == "favorable"),
            "transferable": sum(1 for item in items if item["transferable"]),
        },
    }


def transfer_view(db, pattern_id: str) -> dict:
    with db.connection() as connection:
        row = connection.execute(
            "SELECT * FROM outcome_patterns WHERE id=?", (pattern_id,)
        ).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "That pattern does not exist.")
    pattern = _pattern(row)
    return {
        "title": pattern["title"],
        "mechanism": pattern["mechanism"],
        "sector": pattern["sector"],
        "cohort": pattern["cohort"],
        "unit": pattern["unit"],
        "scale": pattern["scale"],
        "constraint": pattern["constraint"],
        "proof_level": pattern["proof_level"],
        "outcome": pattern["outcome"],
        "pattern": pattern["pattern"],
        "applicability_questions": pattern["applicability_questions"],
        "transferable": pattern["transferable"],
        "limitations": pattern["limitations"],
        "review_status": pattern["review_status"],
        "redacted": list(REDACTED_FIELDS),
        "note": (
            "Local questions first. The pattern carries no price, buyer name, worker "
            "identity or claim of achieved savings."
        ),
    }


def create_hypothesis(db, blueprint_id: str, pattern_id: str) -> dict:
    with db.write() as connection:
        blueprint = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
        if blueprint is None:
            raise ApiProblem(404, "not_found", "That blueprint does not exist.")
        pattern = connection.execute(
            "SELECT * FROM outcome_patterns WHERE id=?", (pattern_id,)
        ).fetchone()
        if pattern is None:
            raise ApiProblem(404, "not_found", "That pattern does not exist.")
        if pattern["review_status"] != "reviewed":
            raise ApiProblem(
                422,
                "pattern_not_reviewed",
                "A pattern must be reviewed before it can seed a hypothesis.",
            )
        questions = json.loads(pattern["applicability_questions_json"])
        question = (
            questions[0]
            if questions
            else f"Does the {pattern['mechanism']} pattern apply to this cohort?"
        )
        hypothesis_id = _new("hyp")
        connection.execute(
            """INSERT INTO outcome_hypotheses(id,blueprint_id,pattern_id,title,question)
               VALUES(?,?,?,?,?)""",
            (
                hypothesis_id,
                blueprint_id,
                pattern_id,
                "Hypothesis: " + pattern["title"],
                question,
            ),
        )
        row = connection.execute(
            "SELECT * FROM outcome_hypotheses WHERE id=?", (hypothesis_id,)
        ).fetchone()
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "pattern_id": row["pattern_id"],
        "title": row["title"],
        "question": row["question"],
        "status": row["status"],
        "created_at": row["created_at"],
    }


def list_hypotheses(db, blueprint_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM outcome_hypotheses WHERE blueprint_id=? ORDER BY created_at DESC",
            (blueprint_id,),
        ).fetchall()
    return {
        "items": [
            {
                "id": row["id"],
                "pattern_id": row["pattern_id"],
                "title": row["title"],
                "question": row["question"],
                "status": row["status"],
                "created_at": row["created_at"],
            }
            for row in rows
        ]
    }
