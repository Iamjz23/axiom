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


NO_MATCH = "no matching field outcomes"
EVIDENCE_RANK = {"reviewed": 0, "observed": 1, "inferred": 2, "assumed": 3}
MAX_RESULTS = 200


def _withdrawn_ids(connection, blueprint_id: str | None = None) -> set[str]:
    """Pattern ids the withdrawal record currently withdraws (newest row decides)."""
    clauses, values = ["w.subject_kind='outcome_pattern'", "w.action='withdraw'"], []
    if blueprint_id:
        clauses.append("w.blueprint_id=?")
        values.append(blueprint_id)
    rows = connection.execute(
        "SELECT w.subject_id FROM withdrawals w WHERE " + " AND ".join(clauses) + " AND w.rowid = ("
        "SELECT MAX(x.rowid) FROM withdrawals x WHERE x.blueprint_id=w.blueprint_id "
        "AND x.subject_kind=w.subject_kind AND x.subject_id=w.subject_id)",
        tuple(values),
    ).fetchall()
    return {row["subject_id"] for row in rows}


def _controls_amended_after_data(connection, trial_id: str | None) -> bool:
    """R3-2: the trial behind a pattern had an authority or its bar changed after data.

    A boolean only: a pattern travels without the trial, its id or any name, but a
    reader weighing a result should know the controls it was run under moved once
    there was something to be biased by.
    """
    if not trial_id:
        return False
    return (
        connection.execute(
            "SELECT 1 FROM trial_amendments WHERE trial_id=? AND after_data=1 LIMIT 1",
            (trial_id,),
        ).fetchone()
        is not None
    )


def _pattern_for(db, row) -> dict:
    with db.connection() as connection:
        return _pattern(row, _controls_amended_after_data(connection, row["trial_id"]))


def _pattern(row, controls_amended_after_data: bool = False) -> dict:
    return {
        "trial_controls_amended_after_data": controls_amended_after_data,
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
        "sample": {
            "numerator": row["numerator"],
            "denominator": row["denominator"],
            "measure_key": row["measure_key"],
            "period": row["period"],
            "note": row["sample_note"],
        },
        "adverse_cases": row["adverse_cases"],
        "review_status": row["review_status"],
        "reviewer": row["reviewer"],
        "reviewed_at": row["reviewed_at"],
        "created_at": row["created_at"],
    }


def _fold_unique(values: list[str]) -> list[str]:
    """Distinct tokens in the notebook's own spelling.

    A one-character token names nobody and would refuse every pattern that
    contains that letter, so a token is at least two characters; every other value
    is kept as the notebook spelled it and compared casefolded.
    """
    tokens: list[str] = []
    seen: set[str] = set()
    for value in values:
        text = str(value or "").strip()
        if len(text) < 2:
            continue
        folded = text.casefold()
        if folded in seen:
            continue
        seen.add(folded)
        tokens.append(text)
    return tokens


def _notebook_tokens(connection, blueprint_id: str) -> list[str]:
    """The names a notebook already holds, whether or not a pattern links a trial.

    F-03: a pattern is typed beside the notebook's own records — who is enrolled,
    who pays, which case was walked, what a commercial record labels or covers,
    and what its source versions are called. Each is private to this notebook, so
    a pattern that repeats one is refused before it can travel to another.
    """
    values: list[str] = []
    for row in connection.execute(
        "SELECT participant_label, participant_ref FROM field_enrolments WHERE blueprint_id=?",
        (blueprint_id,),
    ):
        values.extend([row["participant_label"], row["participant_ref"]])
    for row in connection.execute(
        "SELECT payer FROM offer_records WHERE blueprint_id=?", (blueprint_id,)
    ):
        values.append(row["payer"])
    for row in connection.execute(
        "SELECT case_ref FROM field_interview_cases WHERE blueprint_id=?", (blueprint_id,)
    ):
        values.append(row["case_ref"])
    for row in connection.execute(
        "SELECT evidence_label, scope FROM commercial_artifacts WHERE blueprint_id=?",
        (blueprint_id,),
    ):
        values.extend([row["evidence_label"], row["scope"]])
    for row in connection.execute(
        "SELECT title FROM sources WHERE blueprint_id=?", (blueprint_id,)
    ):
        values.append(row["title"])
    return _fold_unique(values)


def _private_tokens(
    connection, trial_id: str | None, blueprint_id: str | None = None
) -> list[str]:
    """Everything private that a pattern from this notebook must not repeat.

    The notebook's own names are private even when no trial is linked; a linked
    trial adds its controls, the names amended into them and the people who
    recorded or reviewed its evidence.
    """
    values: list[str] = []
    if blueprint_id is None and trial_id:
        trial = connection.execute(
            "SELECT blueprint_id FROM trials WHERE id=?", (trial_id,)
        ).fetchone()
        blueprint_id = trial["blueprint_id"] if trial is not None else None
    if blueprint_id:
        values.extend(_notebook_tokens(connection, blueprint_id))
    if not trial_id:
        return _fold_unique(values)
    trial = connection.execute("SELECT * FROM trials WHERE id=?", (trial_id,)).fetchone()
    if trial is None:
        return _fold_unique(values)
    values.extend(
        [
            trial["owner_role"],
            trial["data_custodian"],
            trial["approver"],
            trial["stopper"],
        ]
    )
    # R2-2: a name amended into a control is as private as the one it replaced, and
    # the replaced one is still on the record, so both are kept out of a pattern.
    for amendment in connection.execute(
        "SELECT new_value FROM trial_amendments WHERE trial_id=? "
        "AND field IN ('data_custodian','approver','stopper')",
        (trial_id,),
    ).fetchall():
        values.append(amendment["new_value"])
    # R4-2: the people who amended a control, recorded an observation or reviewed
    # one are named on the trial and are as private as the roles they filled.
    for amendment in connection.execute(
        "SELECT amended_by FROM trial_amendments WHERE trial_id=?", (trial_id,)
    ).fetchall():
        values.append(amendment["amended_by"])
    for observation in connection.execute(
        "SELECT recorded_by, reviewer FROM trial_observations WHERE trial_id=?",
        (trial_id,),
    ).fetchall():
        values.append(observation["recorded_by"])
        values.append(observation["reviewer"])
    return _fold_unique(values)


TRAVELLING_FIELDS = (
    "title",
    "mechanism",
    "sector",
    "cohort",
    "unit",
    "scale",
    "constraint",
    "pattern",
    "limitations",
    "measure_key",
    "period",
    "sample_note",
    "adverse_cases",
)


def _travelling(record: dict) -> list[str]:
    """Every string create_pattern stores, as the request carries it.

    The whole payload is read, not the truncated column: a name that would be cut
    off on the way into the row is still refused.
    """
    values = [record.get(field) for field in TRAVELLING_FIELDS]
    values.extend(record.get("applicability_questions") or [])
    return [str(value) for value in values if value is not None and str(value).strip()]


def _stored_travelling(row) -> list[str]:
    """The same set, read back from a stored row (F-03's review recheck)."""
    return _travelling(
        {
            "title": row["title"],
            "mechanism": row["mechanism"],
            "sector": row["sector"],
            "cohort": row["cohort"],
            "unit": row["unit"],
            "scale": row["scale"],
            "constraint": row["constraint_label"],
            "pattern": row["pattern"],
            "limitations": row["limitations"],
            "measure_key": row["measure_key"],
            "period": row["period"],
            "sample_note": row["sample_note"],
            "adverse_cases": row["adverse_cases"],
            "applicability_questions": json.loads(row["applicability_questions_json"]),
        }
    )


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
    numerator, denominator = payload.get("numerator"), payload.get("denominator")
    if (numerator is None) != (denominator is None):
        raise ApiProblem(
            422,
            "invalid_pattern",
            "A sample is a numerator over a denominator: give both or neither.",
        )
    if numerator is not None:
        if not isinstance(numerator, int) or not isinstance(denominator, int) or isinstance(
            numerator, bool
        ) or isinstance(denominator, bool):
            raise ApiProblem(422, "invalid_pattern", "A sample is two whole numbers.")
        if denominator < 1 or numerator < 0 or numerator > denominator:
            raise ApiProblem(
                422,
                "invalid_pattern",
                "A denominator is at least one and the numerator does not exceed it.",
            )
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
        private = _private_tokens(connection, trial_id, blueprint_id)
        problem = _redaction_problem(
            _travelling({**payload, "title": title, "applicability_questions": questions}),
            private,
        )
        if problem:
            raise ApiProblem(422, "redaction_required", problem)
        pattern_id = _new("out")
        connection.execute(
            """INSERT INTO outcome_patterns(
                 id,blueprint_id,trial_id,title,mechanism,sector,cohort,unit,scale,
                 constraint_label,proof_level,outcome,pattern,applicability_questions_json,
                 transferable,limitations,numerator,denominator,measure_key,period,
                 sample_note,adverse_cases)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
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
                numerator,
                denominator,
                str(payload.get("measure_key") or "").strip()[:120],
                str(payload.get("period") or "").strip()[:120],
                str(payload.get("sample_note") or "").strip()[:500],
                str(payload.get("adverse_cases") or "").strip()[:1000],
            ),
        )
        row = connection.execute(
            "SELECT * FROM outcome_patterns WHERE id=?", (pattern_id,)
        ).fetchone()
    return _pattern_for(db, row)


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
        # F-03: a draft written before the notebook learned a name would now carry
        # it to every other notebook, so the identity rule is applied again here.
        private = _private_tokens(connection, row["trial_id"], row["blueprint_id"])
        problem = _redaction_problem(_stored_travelling(row), private)
        if problem:
            raise ApiProblem(422, "redaction_required", problem)
        connection.execute(
            "UPDATE outcome_patterns SET review_status='reviewed', reviewer=?, reviewed_at=? WHERE id=?",
            (reviewer, _now(), pattern_id),
        )
        updated = connection.execute(
            "SELECT * FROM outcome_patterns WHERE id=?", (pattern_id,)
        ).fetchone()
    return _pattern_for(db, updated)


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
    with db.connection() as connection:
        withdrawn = _withdrawn_ids(connection, blueprint_id)
        flagged = {
            row["id"]: _controls_amended_after_data(connection, row["trial_id"]) for row in rows
        }
    items = [
        {**_pattern(row, flagged[row["id"]]), "withdrawn": row["id"] in withdrawn}
        for row in rows
    ]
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
    with db.connection() as connection:
        if row["id"] in _withdrawn_ids(connection, row["blueprint_id"]):
            raise ApiProblem(
                409, "pattern_withdrawn", "That pattern was withdrawn, so no card is produced."
            )
    with db.connection() as connection:
        pattern = _pattern(row, _controls_amended_after_data(connection, row["trial_id"]))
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
        "sample": pattern["sample"],
        "adverse_cases": pattern["adverse_cases"],
        "review_status": pattern["review_status"],
        "trial_controls_amended_after_data": pattern["trial_controls_amended_after_data"],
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
        if pattern_id in _withdrawn_ids(connection, pattern["blueprint_id"]):
            raise ApiProblem(
                409, "pattern_withdrawn", "That pattern was withdrawn, so it cannot seed a hypothesis."
            )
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


# --------------------------------------------------------- cross-notebook search
SEARCH_TEXT = {
    "mechanism": "mechanism",
    "sector": "sector",
    "cohort": "cohort",
    "unit": "unit",
    "scale": "scale",
    "constraint": "constraint_label",
}
SEARCH_EXACT = {"proof_level": "proof_level", "outcome": "outcome"}


def _like(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _result(row, current_blueprint: str | None, controls_amended_after_data: bool = False) -> dict:
    """What a match shows: context, sample, period, adverse cases, portability limits.

    No title of the source notebook, no trial id: a pattern travels as its
    abstraction (handbook M6.3), and identities were refused when it was written.
    """
    pattern = _pattern(row, controls_amended_after_data)
    return {
        "id": pattern["id"],
        "trial_controls_amended_after_data": pattern["trial_controls_amended_after_data"],
        "own_notebook": row["blueprint_id"] == current_blueprint,
        "title": pattern["title"],
        "outcome": pattern["outcome"],
        "proof_level": pattern["proof_level"],
        "review_status": pattern["review_status"],
        "context": {
            "mechanism": pattern["mechanism"],
            "sector": pattern["sector"],
            "cohort": pattern["cohort"],
            "unit": pattern["unit"],
            "scale": pattern["scale"],
            "constraint": pattern["constraint"],
        },
        "sample": pattern["sample"],
        "adverse_cases": pattern["adverse_cases"],
        "portability": {
            "transferable": pattern["transferable"],
            "limitations": pattern["limitations"],
        },
        "pattern": pattern["pattern"],
        "applicability_questions": pattern["applicability_questions"],
    }


def pool(items: list[dict]) -> dict:
    """Combine results only where the definition, period, unit and cohort agree.

    Two rates are never averaged. A group that pools reports the summed
    numerator over the summed denominator; every other result is listed with the
    reason it was left alone. A result with no recorded sample, or none that names
    its measurement definition, is never pooled.
    """
    groups: dict[tuple[str, str, str, str], list[dict]] = {}
    not_pooled: list[dict] = []
    for item in items:
        sample = item["sample"]
        if sample["numerator"] is None or sample["denominator"] is None:
            not_pooled.append({"id": item["id"], "reason": "no sample recorded"})
        elif not sample["measure_key"] or not sample["period"]:
            not_pooled.append(
                {"id": item["id"], "reason": "it does not name the definition and period it was counted under"}
            )
        else:
            key = (
                sample["measure_key"].casefold(),
                item["context"]["unit"].casefold(),
                sample["period"].casefold(),
                item["context"]["cohort"].casefold(),
            )
            groups.setdefault(key, []).append(item)
    pooled: list[dict] = []
    for (measure, unit, period, cohort), members in groups.items():
        if len(members) < 2:
            not_pooled.append(
                {
                    "id": members[0]["id"],
                    "reason": "no other result was counted under the same definition, period, unit and cohort",
                }
            )
            continue
        pooled.append(
            {
                "measure_key": measure,
                "unit": unit,
                "period": period,
                "cohort": cohort,
                "ids": [member["id"] for member in members],
                "numerator": sum(member["sample"]["numerator"] for member in members),
                "denominator": sum(member["sample"]["denominator"] for member in members),
            }
        )
    return {"groups": pooled, "not_pooled": not_pooled}


def search_patterns(db, filters: dict, current_blueprint: str | None = None) -> dict:
    """An explicit search across every notebook on this machine (M6.3, PROOF-3).

    A filter narrows by what it names; it never narrows by outcome unless the
    caller asks for one, so failed and inconclusive results are retrieved beside
    favourable ones. Ranking orders only: stronger evidence first, then the larger
    sample, then a stable id. A withdrawn pattern is not retrieved. Counts and
    pooled groups cover every visible result; `items` is the first MAX_RESULTS
    results and `truncated` says whether anything was left out of the page.
    """
    clauses: list[str] = []
    values: list[object] = []
    for key, column in SEARCH_TEXT.items():
        text = str(filters.get(key) or "").strip()
        if text:
            clauses.append(f"{column} LIKE ? ESCAPE '\\'")
            values.append(_like(text))
    for key, column in SEARCH_EXACT.items():
        text = str(filters.get(key) or "").strip()
        if text:
            clauses.append(f"{column}=?")
            values.append(text)
    free = str(filters.get("q") or "").strip()
    if free:
        clauses.append(
            "(title LIKE ? ESCAPE '\\' OR pattern LIKE ? ESCAPE '\\' "
            "OR mechanism LIKE ? ESCAPE '\\')"
        )
        values.extend([_like(free)] * 3)
    if filters.get("reviewed_only"):
        clauses.append("review_status='reviewed'")
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    with db.connection() as connection:
        rows = connection.execute(
            f"SELECT * FROM outcome_patterns{where}", tuple(values)
        ).fetchall()
        withdrawn = _withdrawn_ids(connection)
        flagged = {
            row["id"]: _controls_amended_after_data(connection, row["trial_id"]) for row in rows
        }
    visible = [row for row in rows if row["id"] not in withdrawn]
    visible.sort(
        key=lambda row: (
            EVIDENCE_RANK.get(row["proof_level"], 9),
            -(row["denominator"] or 0),
            row["id"],
        )
    )
    # F-09: counts and pooled groups read every visible result; only the rendered
    # list is capped, and the `truncated` flag says the cap was reached.
    matches = [_result(row, current_blueprint, flagged[row["id"]]) for row in visible]
    counts = {name: sum(1 for item in matches if item["outcome"] == name) for name in OUTCOMES}
    items = matches[:MAX_RESULTS]
    response = {
        "items": items,
        "total": len(visible),
        "truncated": len(matches) > len(items),
        "counts": counts,
        "pooled": pool(matches),
        "empty": not items,
        "message": NO_MATCH if not items else None,
        "withdrawn_excluded": sum(1 for row in rows if row["id"] in withdrawn),
        "note": (
            "Results are redacted abstractions from notebooks on this machine. Local "
            "applicability questions come first; nothing here is a claim of achieved savings."
        ),
    }
    return response
