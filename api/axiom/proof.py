"""PROOF-1 records (W3a): measurement definitions, typed trial measurements,
review events (accepted, rejected or inconclusive) and the trial evidence state.

Every record is append-only (the schema's triggers refuse an UPDATE or DELETE)
and every child row names the blueprint its parent has (composite foreign keys).
Zero is a value; "unknown" is a status with a reason. Money is whole minor units
and every exact figure is a canonical decimal string, never a float. The state
machines are enforced here with named errors and again by the schema's triggers.
Commercial / career artifacts and learning evidence live in `engagements.py`.
"""

from __future__ import annotations

import re
import sqlite3
from datetime import datetime
from decimal import Decimal, InvalidOperation
from fractions import Fraction

from .errors import ApiProblem
from .identity import same_person
from .store import _new, _now, is_historical_report

DEFINITION_KINDS = (
    "cash_collected",
    "customer_time",
    "handling_time",
    "calendar_delay",
    "contribution",
    "conversion",
    "throughput",
)
TIME_KINDS = ("customer_time", "handling_time", "calendar_delay")
MONEY_KINDS = ("cash_collected", "contribution")
TIME_UNITS = ("seconds", "minutes", "hours", "days")

_DECIMAL = re.compile(r"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$")
_CURRENCY = re.compile(r"^[A-Z]{3}$")


# ------------------------------------------------------------------ helpers
def canonical_decimal(value, field: str) -> str:
    """An exact decimal as text. Floats are refused: they are not exact."""
    if isinstance(value, bool) or isinstance(value, float) or value is None:
        raise ApiProblem(
            422,
            "invalid_decimal",
            f"{field} must be an integer or a decimal string such as '12.5', not a float.",
        )
    text = str(value).strip()
    if len(text) > 40 or not _DECIMAL.match(text):
        raise ApiProblem(422, "invalid_decimal", f"{field} must be an integer or a decimal string.")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    if text in {"-0", ""}:
        text = "0"
    return text


def _instant(value, field: str) -> str:
    text = str(value or "").strip()
    try:
        datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as error:
        raise ApiProblem(422, "invalid_time", f"{field} must be an ISO date or time.") from error
    return text


def _parse_instant(text: str) -> datetime:
    parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    if parsed.tzinfo is not None:
        from datetime import timezone

        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def _blueprint_or_404(connection, blueprint_id: str) -> None:
    if connection.execute("SELECT id FROM blueprints WHERE id=?", (blueprint_id,)).fetchone() is None:
        raise ApiProblem(404, "not_found", "That blueprint does not exist.")


def _text(value, field: str, limit: int, required: bool = True) -> str | None:
    text = str(value).strip() if value is not None else ""
    if required and not text:
        raise ApiProblem(422, "invalid_record", f"{field} is required.")
    return text[:limit] if text else None


_TRIGGER_PROBLEMS = (
    ("does not follow the engagement", 409, "invalid_transition"),
    ("does not follow the current one", 409, "invalid_transition"),
    ("separate from the invoice", 422, "receipt_not_separate"),
    ("refund cannot exceed", 422, "refund_exceeds_settlement"),
    ("already reviewed that revision", 409, "review_exists"),
    ("not its recorder", 422, "review_not_independent"),
    ("share one currency", 422, "currency_mismatch"),
    ("append-only", 409, "append_only"),
    ("is immutable", 409, "append_only"),
)


def _integrity(error: sqlite3.IntegrityError, code: str = "invalid_record") -> ApiProblem:
    """A constraint or trigger refusal as a named problem; never a bare 500."""
    message = str(error)
    for needle, status, named in _TRIGGER_PROBLEMS:
        if needle in message:
            return ApiProblem(status, named, f"The record was refused: {message}")
    if "UNIQUE" in message:
        return ApiProblem(409, "exists", "That record already exists.")
    return ApiProblem(422, code, f"The record was refused: {message}")


def _ratio(numerator: str, denominator: str) -> Fraction:
    return Fraction(Decimal(numerator)) / Fraction(Decimal(denominator))


def _fraction(value: str) -> Fraction:
    return Fraction(Decimal(value))


# -------------------------------------------------------------- definitions
def _definition(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "definition_key": row["definition_key"],
        "version": row["version"],
        "kind": row["kind"],
        "unit": row["unit"],
        "minor_currency": row["minor_currency"],
        "direction": row["direction"],
        "eligible_population": row["eligible_population"],
        "aggregation": row["aggregation"],
        "inclusion": row["inclusion"],
        "exclusion": row["exclusion"],
        "time_window": row["time_window"],
        "missing_data": row["missing_data"],
        "created_by": row["created_by"],
        "created_at": row["created_at"],
    }


def create_definition(db, blueprint_id: str, payload: dict) -> dict:
    """Append a definition version. The first is version 1; a changed definition
    of the same key is the next row, and the earlier ones are never altered."""
    kind = payload.get("kind")
    if kind not in DEFINITION_KINDS:
        raise ApiProblem(
            422, "invalid_definition", "A definition is one of: " + ", ".join(DEFINITION_KINDS) + "."
        )
    key = _text(payload.get("definition_key"), "definition_key", 80)
    currency = payload.get("minor_currency")
    unit = _text(payload.get("unit"), "unit", 60, required=False)
    aggregation = payload.get("aggregation")
    if kind in MONEY_KINDS:
        if not currency or not _CURRENCY.match(str(currency)):
            raise ApiProblem(
                422,
                "invalid_definition",
                "Money is measured in whole minor units of a named currency (for example USD).",
            )
        unit = unit or "minor_units"
    elif currency:
        raise ApiProblem(422, "invalid_definition", f"{kind} is not measured in currency.")
    if kind in TIME_KINDS and unit not in TIME_UNITS:
        raise ApiProblem(
            422, "invalid_definition", "A time measure uses " + ", ".join(TIME_UNITS) + "."
        )
    if kind == "conversion":
        unit = unit or "ratio"
        aggregation = aggregation or "ratio"
        if aggregation != "ratio":
            raise ApiProblem(422, "invalid_definition", "A conversion is aggregated as a ratio.")
    if not unit:
        raise ApiProblem(422, "invalid_definition", "A definition names its unit.")
    values = {
        "eligible_population": _text(payload.get("eligible_population"), "eligible_population", 500),
        "inclusion": _text(payload.get("inclusion"), "inclusion", 500),
        "exclusion": _text(payload.get("exclusion"), "exclusion", 500, required=False) or "",
        "time_window": _text(payload.get("time_window"), "time_window", 200),
    }
    definition_id = _new("mdef")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        version = (
            connection.execute(
                "SELECT COALESCE(MAX(version),0)+1 FROM measurement_definitions "
                "WHERE blueprint_id=? AND definition_key=?",
                (blueprint_id, key),
            ).fetchone()[0]
        )
        earlier = connection.execute(
            "SELECT kind FROM measurement_definitions WHERE blueprint_id=? AND definition_key=? "
            "ORDER BY version DESC LIMIT 1",
            (blueprint_id, key),
        ).fetchone()
        if earlier is not None and earlier["kind"] != kind:
            raise ApiProblem(
                409,
                "definition_kind_changed",
                f"{key} is a {earlier['kind']} measure; a different kind is a different key.",
            )
        try:
            connection.execute(
                """INSERT INTO measurement_definitions(
                     id,blueprint_id,definition_key,version,kind,unit,minor_currency,direction,
                     eligible_population,aggregation,inclusion,exclusion,time_window,
                     missing_data,created_by,created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    definition_id,
                    blueprint_id,
                    key,
                    version,
                    kind,
                    unit,
                    currency,
                    payload.get("direction"),
                    values["eligible_population"],
                    aggregation,
                    values["inclusion"],
                    values["exclusion"],
                    values["time_window"],
                    payload.get("missing_data"),
                    _text(payload.get("created_by"), "created_by", 120, required=False),
                    _now(),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _integrity(error, "invalid_definition") from error
        row = connection.execute(
            "SELECT * FROM measurement_definitions WHERE id=?", (definition_id,)
        ).fetchone()
    return _definition(row)


def list_definitions(db, blueprint_id: str) -> dict:
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        rows = connection.execute(
            "SELECT * FROM measurement_definitions WHERE blueprint_id=? "
            "ORDER BY definition_key, version",
            (blueprint_id,),
        ).fetchall()
    items = [_definition(row) for row in rows]
    latest: dict[str, int] = {}
    for item in items:
        latest[item["definition_key"]] = max(latest.get(item["definition_key"], 0), item["version"])
    for item in items:
        item["latest"] = item["version"] == latest[item["definition_key"]]
    return {"items": items}


# ------------------------------------------------------------- measurements
def _measurement(connection, row) -> dict:
    definition = connection.execute(
        "SELECT * FROM measurement_definitions WHERE id=?", (row["definition_id"],)
    ).fetchone()
    sources = connection.execute(
        """SELECT m.source_id, m.row_locator, s.title, s.version, s.sha256, s.share_scope
           FROM trial_measurement_sources m JOIN sources s
             ON s.blueprint_id = m.blueprint_id AND s.id = m.source_id
           WHERE m.measurement_id=? ORDER BY m.rowid""",
        (row["id"],),
    ).fetchall()
    successor = connection.execute(
        "SELECT id FROM trial_measurements WHERE supersedes_id=?", (row["id"],)
    ).fetchone()
    if row["status"] == "unknown":
        value = None
    elif row["quantity"] is not None:
        value = row["quantity"]
    else:
        value = f"{row['numerator']}/{row['denominator']}"
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "trial_id": row["trial_id"],
        "definition": _definition(definition),
        "role": row["role"],
        "period_start": row["period_start"],
        "period_end": row["period_end"],
        "status": row["status"],
        "quantity": row["quantity"],
        "numerator": row["numerator"],
        "denominator": row["denominator"],
        "value": value,
        "unknown_reason": row["unknown_reason"],
        "uncertainty": (
            {
                "method": row["uncertainty_method"],
                "low": row["uncertainty_low"],
                "high": row["uncertainty_high"],
            }
            if row["uncertainty_method"]
            else None
        ),
        "attribution_limits": row["attribution_limits"],
        "sources": [
            {
                "source_id": source["source_id"],
                "row_locator": source["row_locator"],
                "title": source["title"],
                "version": source["version"],
                "sha256": source["sha256"],
                "share_scope": source["share_scope"],
            }
            for source in sources
        ],
        "revision": row["revision"],
        "supersedes_id": row["supersedes_id"],
        "superseded_by": successor["id"] if successor else None,
        "current": successor is None,
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def record_measurement(db, trial_id: str, payload: dict) -> dict:
    """Append one typed measurement to a trial. A correction names what it supersedes."""
    status = payload.get("status") or "observed"
    if status not in {"observed", "unknown"}:
        raise ApiProblem(422, "invalid_measurement", "A measurement is observed or unknown.")
    role = payload.get("role")
    if role not in {"baseline", "intervention"}:
        raise ApiProblem(422, "invalid_measurement", "A role is baseline or intervention.")
    start = _instant(payload.get("period_start"), "period_start")
    end = _instant(payload.get("period_end"), "period_end")
    if _parse_instant(end) < _parse_instant(start):
        raise ApiProblem(422, "invalid_time", "The period ends before it starts.")
    limits = _text(payload.get("attribution_limits"), "attribution_limits", 1000)
    quantity = numerator = denominator = reason = None
    if status == "unknown":
        reason = _text(payload.get("unknown_reason"), "unknown_reason", 500)
        if any(payload.get(key) is not None for key in ("quantity", "numerator", "denominator")):
            raise ApiProblem(
                422, "invalid_measurement", "An unknown measurement carries no figure; zero is a value."
            )
    else:
        has_quantity = payload.get("quantity") is not None
        has_ratio = payload.get("numerator") is not None or payload.get("denominator") is not None
        if has_quantity == has_ratio:
            raise ApiProblem(
                422,
                "invalid_measurement",
                "Give either an exact quantity or a numerator with a denominator.",
            )
        if has_quantity:
            quantity = canonical_decimal(payload["quantity"], "quantity")
        else:
            numerator = canonical_decimal(payload.get("numerator"), "numerator")
            denominator = canonical_decimal(payload.get("denominator"), "denominator")
            if _fraction(denominator) == 0:
                raise ApiProblem(
                    422,
                    "denominator_zero",
                    "An empty denominator has no ratio; record the measurement as unknown.",
                )
    low = high = None
    method = _text(payload.get("uncertainty_method"), "uncertainty_method", 120, required=False)
    if payload.get("uncertainty_low") is not None:
        low = canonical_decimal(payload["uncertainty_low"], "uncertainty_low")
    if payload.get("uncertainty_high") is not None:
        high = canonical_decimal(payload["uncertainty_high"], "uncertainty_high")
    if (low is not None or high is not None) and not method:
        raise ApiProblem(422, "invalid_measurement", "An uncertainty range names its method.")
    source_refs = payload.get("sources") or []
    measurement_id = _new("tmeas")
    with db.write() as connection:
        trial = connection.execute(
            "SELECT id,blueprint_id FROM trials WHERE id=?", (trial_id,)
        ).fetchone()
        if trial is None:
            raise ApiProblem(404, "not_found", "That trial does not exist.")
        blueprint_id = trial["blueprint_id"]
        gate = trial_gate(connection, trial_id)
        if gate["basis"] != "synthetic_example" and not gate["preregistered"]:
            raise ApiProblem(
                409,
                "trial_not_preregistered",
                "A trial is preregistered (decision run and every preregistration field) "
                "before a figure is recorded against it.",
                {"state": gate["state"]},
            )
        definition = connection.execute(
            "SELECT * FROM measurement_definitions WHERE id=? AND blueprint_id=?",
            (payload.get("definition_id"), blueprint_id),
        ).fetchone()
        if definition is None:
            raise ApiProblem(
                422, "invalid_reference", "That measurement definition is not in this notebook."
            )
        if definition["kind"] in MONEY_KINDS and status == "observed" and quantity is None:
            raise ApiProblem(
                422, "invalid_measurement", "Money is an exact quantity in whole minor units."
            )
        if definition["kind"] in MONEY_KINDS and quantity is not None and "." in quantity:
            raise ApiProblem(
                422, "invalid_measurement", "Money is whole minor units, never a fraction of one."
            )
        if definition["kind"] == "conversion" and status == "observed":
            if numerator is None:
                raise ApiProblem(
                    422, "invalid_measurement", "A conversion is a numerator over a denominator."
                )
            if _fraction(numerator) > _fraction(denominator) or _fraction(numerator) < 0:
                raise ApiProblem(
                    422, "invalid_measurement", "A conversion numerator lies within its denominator."
                )
        for ref in source_refs:
            source = connection.execute(
                "SELECT id FROM sources WHERE id=? AND blueprint_id=?",
                (ref.get("source_id"), blueprint_id),
            ).fetchone()
            if source is None:
                raise ApiProblem(
                    422, "invalid_reference", "A cited source version is not in this notebook."
                )
            _text(ref.get("row_locator"), "row_locator", 200)
        revision = 1
        supersedes = payload.get("supersedes_id")
        if supersedes:
            original = connection.execute(
                "SELECT revision FROM trial_measurements WHERE id=? AND trial_id=?",
                (supersedes, trial_id),
            ).fetchone()
            if original is None:
                raise ApiProblem(404, "not_found", "That measurement is not on this trial.")
            if connection.execute(
                "SELECT 1 FROM trial_measurements WHERE supersedes_id=?", (supersedes,)
            ).fetchone():
                raise ApiProblem(
                    409,
                    "already_corrected",
                    "That measurement was already corrected; correct the latest revision.",
                )
            revision = original["revision"] + 1
        if status == "observed" and not source_refs:
            raise ApiProblem(
                422,
                "source_required",
                "An observed figure cites at least one source version and the row it comes from; "
                "a figure with no source is not evidence.",
            )
        try:
            connection.execute(
                """INSERT INTO trial_measurements(
                     id,blueprint_id,trial_id,definition_id,role,period_start,period_end,status,
                     quantity,numerator,denominator,unknown_reason,uncertainty_method,
                     uncertainty_low,uncertainty_high,attribution_limits,revision,supersedes_id,
                     recorded_by,recorded_by_ref,recorded_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    measurement_id,
                    blueprint_id,
                    trial_id,
                    definition["id"],
                    role,
                    start,
                    end,
                    status,
                    quantity,
                    numerator,
                    denominator,
                    reason,
                    method,
                    low,
                    high,
                    limits,
                    revision,
                    supersedes,
                    _text(payload.get("recorded_by"), "recorded_by", 120, required=False),
                    _text(payload.get("recorded_by_ref"), "recorded_by_ref", 120, required=False),
                    _now(),
                ),
            )
            for ref in source_refs:
                connection.execute(
                    "INSERT INTO trial_measurement_sources(measurement_id,blueprint_id,source_id,"
                    "row_locator) VALUES(?,?,?,?)",
                    (measurement_id, blueprint_id, ref["source_id"], str(ref["row_locator"]).strip()),
                )
        except sqlite3.IntegrityError as error:
            raise _integrity(error, "invalid_measurement") from error
        row = connection.execute(
            "SELECT * FROM trial_measurements WHERE id=?", (measurement_id,)
        ).fetchone()
        return _measurement(connection, row)


def list_measurements(db, trial_id: str) -> dict:
    with db.connection() as connection:
        if connection.execute("SELECT id FROM trials WHERE id=?", (trial_id,)).fetchone() is None:
            raise ApiProblem(404, "not_found", "That trial does not exist.")
        rows = connection.execute(
            "SELECT * FROM trial_measurements WHERE trial_id=? ORDER BY recorded_at, rowid",
            (trial_id,),
        ).fetchall()
        return {
            "trial_id": trial_id,
            "state": trial_gate(connection, trial_id)["state"],
            "basis": trial_gate(connection, trial_id)["basis"],
            # PROOF-2: observations kept verbatim whose amount no typed measurement resolves.
            "historical_reports": trial_gate(connection, trial_id)["historical_reports"],
            "amount_state": "unresolved"
            if trial_gate(connection, trial_id)["historical_reports"]
            else None,
            "items": [_measurement(connection, row) for row in rows],
        }


# ------------------------------------------------------------ trial evidence
def current_subjects(
    connection, trial_id: str, as_of: str | None = None
) -> list[tuple[str, str]]:
    """The subjects whose review stands: the current measurement revisions and the
    observations no reviewed record supersedes.

    With `as_of` (a YYYY-MM-DD day) the subjects are those as they stood that day: rows
    recorded on or before it, not replaced by a correction also recorded on or before it
    (R3-1), so a later amendment never changes an earlier report.
    """
    cutoff = as_of or "9999-12-31"
    measurements = connection.execute(
        """SELECT id FROM trial_measurements m WHERE trial_id=? AND substr(m.recorded_at,1,10) <= ?
             AND NOT EXISTS (SELECT 1 FROM trial_measurements n WHERE n.supersedes_id = m.id
                             AND substr(n.recorded_at,1,10) <= ?)""",
        (trial_id, cutoff, cutoff),
    ).fetchall()
    observations = connection.execute(
        """SELECT * FROM trial_observations o WHERE trial_id=? AND o.reviewed_at IS NULL
             AND substr(o.recorded_at,1,10) <= ?
             AND NOT EXISTS (SELECT 1 FROM trial_observations n
                             WHERE n.supersedes = o.id AND n.reviewed_at IS NULL
                               AND substr(n.recorded_at,1,10) <= ?)""",
        (trial_id, cutoff, cutoff),
    ).fetchall()
    # PROOF-2: an untyped, unattributed text is a historical report, not evidence.
    observations = [
        row
        for row in observations
        if not is_historical_report(row) or _has_review(connection, row["id"])
    ]
    return [("trial_measurement", row["id"]) for row in measurements] + [
        ("trial_observation", row["id"]) for row in observations
    ]


def _has_review(connection, subject_id: str) -> bool:
    return (
        connection.execute(
            "SELECT 1 FROM review_events WHERE subject_type='trial_observation' AND subject_id=?",
            (subject_id,),
        ).fetchone()
        is not None
    )


def historical_reports(connection, trial_id: str) -> list[str]:
    """Free-text observations kept verbatim whose amount is unresolved (PROOF-2)."""
    rows = connection.execute(
        "SELECT * FROM trial_observations WHERE trial_id=? ORDER BY recorded_at, rowid",
        (trial_id,),
    ).fetchall()
    return [
        row["id"]
        for row in rows
        if is_historical_report(row) and not _has_review(connection, row["id"])
    ]


def standing_reviews(
    connection, trial_id: str, as_of: str | None = None
) -> dict[tuple[str, str], list[sqlite3.Row]]:
    """The reviews that stand on a trial's current subjects, grouped by subject.

    A review is replaced only by one that names it, so the standing set is the rows no
    later review supersedes. Independence is read here, not from the collapsed gate state.
    With `as_of` (a YYYY-MM-DD day) only reviews recorded on or before it exist.
    """
    reviews: dict[tuple[str, str], list[sqlite3.Row]] = {}
    cutoff = as_of or "9999-12-31"
    for subject_type, subject_id in current_subjects(connection, trial_id, as_of):
        reviews[(subject_type, subject_id)] = connection.execute(
            """SELECT decision, independence, value_match FROM review_events r
               WHERE subject_type=? AND subject_id=? AND substr(r.recorded_at,1,10) <= ?
                 AND NOT EXISTS (SELECT 1 FROM review_events n
                                  WHERE n.supersedes_review_id = r.id AND substr(n.recorded_at,1,10) <= ?)""",
            (subject_type, subject_id, cutoff, cutoff),
        ).fetchall()
    return reviews


def independently_accepted(reviews: dict[tuple[str, str], list[sqlite3.Row]]) -> bool:
    """Every current subject has an independent acceptance that carried its comparison.

    An acceptance of a measurement must have reproduced its figure (value_match = 1); an
    observation carries no figure to compare, so an independent acceptance of it stands on
    its own.
    """
    return bool(reviews) and all(
        any(
            review["decision"] == "accepted"
            and review["independence"] == "checked"
            and (subject_type != "trial_measurement" or review["value_match"] == 1)
            for review in items
        )
        for (subject_type, _), items in reviews.items()
    )


def trial_gate(connection, trial_id: str) -> dict:
    """Where a trial stands in the evidence machine, derived from its records.

    proposed -> preregistered -> observed -> independently_reviewed, disputed or
    inconclusive. The state is read from the appended rows, never stored, so a
    correction or a superseding review moves it and nothing can set it directly.
    """
    from .store import PREREGISTRATION_FIELDS

    trial = connection.execute("SELECT * FROM trials WHERE id=?", (trial_id,)).fetchone()
    # R2-2: the value in force is the latest appended amendment, else the
    # preregistered original (an amendment can never blank a field).
    amended = {
        row["field"]: row["new_value"]
        for row in connection.execute(
            "SELECT field, new_value FROM trial_amendments WHERE trial_id=? ORDER BY rowid",
            (trial_id,),
        ).fetchall()
    }
    preregistered = bool(trial["decision_run_id"]) and all(
        str(amended.get(key, trial[key]) or "").strip() for key in PREREGISTRATION_FIELDS
    )
    reviews = standing_reviews(connection, trial_id)
    standing = [item for items in reviews.values() for item in items]
    historical = historical_reports(connection, trial_id)
    if not reviews:
        if historical:
            state = "historical_report"
        else:
            state = "preregistered" if preregistered else "proposed"
    elif any(item["decision"] == "rejected" for item in standing):
        state = "disputed"
    elif any(item["decision"] == "inconclusive" for item in standing):
        state = "inconclusive"
    elif independently_accepted(reviews):
        state = "independently_reviewed"
    else:
        state = "observed"
    return {
        "state": state,
        "basis": trial["basis"],
        "preregistered": preregistered,
        "blueprint_id": trial["blueprint_id"],
        "historical_reports": historical,
    }


# ------------------------------------------------------------------ reviews
def _subject(connection, blueprint_id: str, subject_type: str, subject_id: str) -> dict:
    """The recorder, current revision and exact original figure of a review subject."""
    if subject_type == "trial_measurement":
        row = connection.execute(
            "SELECT * FROM trial_measurements WHERE id=? AND blueprint_id=?",
            (subject_id, blueprint_id),
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That measurement is not in this notebook.")
        successor = connection.execute(
            "SELECT id FROM trial_measurements WHERE supersedes_id=?", (subject_id,)
        ).fetchone()
        original = None
        if row["status"] == "observed":
            original = (
                _fraction(row["quantity"])
                if row["quantity"] is not None
                else _ratio(row["numerator"], row["denominator"])
            )
        return {
            "recorder": row["recorded_by"],
            "recorder_ref": row["recorded_by_ref"],
            "revision": row["revision"],
            "original": original,
            "has_figure": row["status"] == "observed",
            "superseded": successor is not None,
        }
    if subject_type == "trial_observation":
        row = connection.execute(
            """SELECT o.* FROM trial_observations o JOIN trials t ON t.id = o.trial_id
               WHERE o.id=? AND t.blueprint_id=?""",
            (subject_id, blueprint_id),
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That observation is not in this notebook.")
        successor = connection.execute(
            "SELECT id FROM trial_observations WHERE supersedes=? AND reviewed_at IS NULL",
            (subject_id,),
        ).fetchone()
        return {
            "recorder": row["recorded_by"],
            "recorder_ref": None,
            "revision": row["version"],
            "original": None,
            "has_figure": True,
            "historical": is_historical_report(row),
            "superseded": successor is not None,
        }
    if subject_type == "commercial_artifact":
        row = connection.execute(
            "SELECT * FROM commercial_artifacts WHERE id=? AND blueprint_id=?",
            (subject_id, blueprint_id),
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That artifact is not in this notebook.")
        return {
            "recorder": row["created_by"],
            "recorder_ref": None,
            "revision": 1,
            "original": None,
            "has_figure": True,
            "superseded": False,
        }
    raise ApiProblem(422, "invalid_review", "That subject type cannot be reviewed.")


def _show(value: Fraction | None) -> str | None:
    if value is None:
        return None
    if value.denominator == 1:
        return str(value.numerator)
    return str(Decimal(value.numerator) / Decimal(value.denominator))


def insert_review(
    connection,
    blueprint_id: str,
    *,
    subject_type: str,
    subject_id: str,
    subject_revision: int | None,
    proposed_verdict: str,
    reviewer_role: str,
    reviewer: str,
    reviewer_ref: str | None,
    signed_off_scope: str,
    rationale: str,
    contrary_evidence: str | None,
    decision: str,
    reproduced: Fraction | None = None,
    supersedes_review_id: str | None = None,
    mismatch_note: str | None = None,
    require_current_revision: bool = True,
    supersede_own_standing: bool = False,
) -> dict:
    """One review event in the caller's transaction (also used by the trial review path).

    A review is accepted, rejected or inconclusive. A reviewer who already reviewed
    this revision replaces that review only by naming it (`review_exists` otherwise);
    a review that has been replaced cannot be replaced twice (`already_superseded`).
    """
    if reviewer_role not in {"operator", "independent"}:
        raise ApiProblem(422, "invalid_review", "A reviewer acts as operator or independent.")
    if decision not in {"accepted", "rejected", "inconclusive"}:
        raise ApiProblem(
            422, "invalid_review", "A review is accepted, rejected or inconclusive."
        )
    reviewer = _text(reviewer, "reviewer", 120)
    subject = _subject(connection, blueprint_id, subject_type, subject_id)
    revision = subject_revision if subject_revision is not None else subject["revision"]
    if require_current_revision and (revision != subject["revision"] or subject["superseded"]):
        raise ApiProblem(
            409,
            "subject_changed",
            f"The subject is now at revision {subject['revision']}"
            + ("" if not subject["superseded"] else " and has been corrected")
            + "; review that version.",
            {"current_revision": subject["revision"]},
        )
    if decision == "accepted" and subject.get("historical"):
        raise ApiProblem(
            409,
            "historical_report_unresolved",
            "This is a historical text report with an unresolved amount; record a typed "
            "measurement (and review that) before anything is accepted as observed.",
        )
    if decision == "accepted" and not subject["has_figure"]:
        raise ApiProblem(
            409,
            "nothing_to_accept",
            "An unknown measurement has no figure to accept; record it as inconclusive or "
            "rejected, or record the figure first.",
        )
    independence = "not_claimed"
    if reviewer_role == "independent":
        if not str(subject["recorder"] or "").strip():
            raise ApiProblem(
                422,
                "recorded_by_missing",
                "The subject does not name who recorded it; record the recorder before an "
                "independent review.",
            )
        if same_person(reviewer, subject["recorder"], reviewer_ref, subject["recorder_ref"]):
            raise ApiProblem(
                422,
                "review_not_independent",
                "The reviewer must not be the person who recorded the figure.",
            )
        independence = "checked"
    standing = connection.execute(
        """SELECT id FROM review_events r
           WHERE subject_type=? AND subject_id=? AND subject_revision=?
             AND lower(trim(reviewer)) = lower(trim(?))
             AND NOT EXISTS (SELECT 1 FROM review_events n WHERE n.supersedes_review_id = r.id)""",
        (subject_type, subject_id, revision, reviewer),
    ).fetchone()
    if supersedes_review_id is None and standing is not None:
        if not supersede_own_standing:
            raise ApiProblem(
                409,
                "review_exists",
                "That reviewer already reviewed this revision; record the new review as a "
                "correction that names the earlier one.",
                {"review_id": standing["id"]},
            )
        supersedes_review_id = standing["id"]
    if supersedes_review_id is not None:
        earlier = connection.execute(
            "SELECT subject_type, subject_id FROM review_events WHERE id=? AND blueprint_id=?",
            (supersedes_review_id, blueprint_id),
        ).fetchone()
        if earlier is None or (earlier["subject_type"], earlier["subject_id"]) != (
            subject_type,
            subject_id,
        ):
            raise ApiProblem(
                422, "invalid_reference", "A superseded review must be a review of the same subject."
            )
        if connection.execute(
            "SELECT 1 FROM review_events WHERE supersedes_review_id=?", (supersedes_review_id,)
        ).fetchone():
            raise ApiProblem(
                409,
                "already_superseded",
                "That review was already replaced; correct the latest one.",
            )
    if decision == "accepted" and subject_type == "trial_measurement" and reproduced is None:
        raise ApiProblem(
            422,
            "reproduction_required",
            "An accepted review of a measurement records the figure it reproduced "
            "(reproduced_quantity, or a reproduced numerator and denominator); a review "
            "without that comparison is rejected or inconclusive.",
        )
    original = subject["original"]
    value_match = None
    note = _text(mismatch_note, "mismatch_note", 500, required=False)
    if reproduced is not None:
        if original is None:
            raise ApiProblem(
                422,
                "no_original_value",
                "The subject has no exact original figure to compare the reproduced value with.",
            )
        value_match = 1 if reproduced == original else 0
        if value_match == 0:
            if decision == "accepted":
                raise ApiProblem(
                    422,
                    "reproduction_mismatch",
                    f"The reproduced value {_show(reproduced)} differs from the original "
                    f"{_show(original)}; record the review as rejected or inconclusive.",
                )
            note = note or (
                f"original {_show(original)}; reproduced {_show(reproduced)}; "
                f"difference {_show(reproduced - original)}"
            )
    review_id = _new("rev")
    try:
        connection.execute(
            """INSERT INTO review_events(
                 id,blueprint_id,subject_type,subject_id,subject_revision,proposed_verdict,
                 reviewer_role,reviewer,reviewer_ref,subject_recorder,subject_recorder_ref,
                 independence,signed_off_scope,rationale,contrary_evidence,decision,
                 original_value,reproduced_value,value_match,mismatch_note,supersedes_review_id,
                 recorded_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                review_id,
                blueprint_id,
                subject_type,
                subject_id,
                revision,
                _text(proposed_verdict, "proposed_verdict", 200),
                reviewer_role,
                reviewer,
                _text(reviewer_ref, "reviewer_ref", 120, required=False),
                _text(subject["recorder"], "recorder", 120, required=False),
                _text(subject["recorder_ref"], "recorder_ref", 120, required=False),
                independence,
                _text(signed_off_scope, "signed_off_scope", 500),
                _text(rationale, "rationale", 2000),
                _text(contrary_evidence, "contrary_evidence", 2000, required=False),
                decision,
                _show(original),
                _show(reproduced),
                value_match,
                note,
                supersedes_review_id,
                _now(),
            ),
        )
    except sqlite3.IntegrityError as error:
        raise _integrity(error, "invalid_review") from error
    row = connection.execute("SELECT * FROM review_events WHERE id=?", (review_id,)).fetchone()
    return _review(connection, row)


def _review(connection, row) -> dict:
    successor = connection.execute(
        "SELECT id FROM review_events WHERE supersedes_review_id=? ORDER BY rowid LIMIT 1",
        (row["id"],),
    ).fetchone()
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "subject_type": row["subject_type"],
        "subject_id": row["subject_id"],
        "subject_revision": row["subject_revision"],
        "proposed_verdict": row["proposed_verdict"],
        "reviewer_role": row["reviewer_role"],
        "reviewer": row["reviewer"],
        "independent": row["independence"] == "checked",
        "signed_off_scope": row["signed_off_scope"],
        "rationale": row["rationale"],
        "contrary_evidence": row["contrary_evidence"],
        "decision": row["decision"],
        "original_value": row["original_value"],
        "reproduced_value": row["reproduced_value"],
        "value_match": None if row["value_match"] is None else bool(row["value_match"]),
        "mismatch_note": row["mismatch_note"],
        "supersedes_review_id": row["supersedes_review_id"],
        "superseded_by": successor["id"] if successor else None,
        "current": successor is None,
        "recorded_at": row["recorded_at"],
    }


def record_review(db, blueprint_id: str, payload: dict) -> dict:
    reproduced = None
    if payload.get("reproduced_quantity") is not None:
        reproduced = _fraction(canonical_decimal(payload["reproduced_quantity"], "reproduced_quantity"))
    elif payload.get("reproduced_numerator") is not None or payload.get("reproduced_denominator") is not None:
        numerator = canonical_decimal(payload.get("reproduced_numerator"), "reproduced_numerator")
        denominator = canonical_decimal(payload.get("reproduced_denominator"), "reproduced_denominator")
        if _fraction(denominator) == 0:
            raise ApiProblem(422, "denominator_zero", "A reproduced denominator is not zero.")
        reproduced = _ratio(numerator, denominator)
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        return insert_review(
            connection,
            blueprint_id,
            subject_type=payload.get("subject_type"),
            subject_id=payload.get("subject_id"),
            subject_revision=payload.get("subject_revision"),
            proposed_verdict=payload.get("proposed_verdict"),
            reviewer_role=payload.get("reviewer_role"),
            reviewer=payload.get("reviewer"),
            reviewer_ref=payload.get("reviewer_ref"),
            signed_off_scope=payload.get("signed_off_scope"),
            rationale=payload.get("rationale"),
            contrary_evidence=payload.get("contrary_evidence"),
            decision=payload.get("decision"),
            reproduced=reproduced,
            supersedes_review_id=payload.get("supersedes_review_id"),
            mismatch_note=payload.get("mismatch_note"),
        )


def list_reviews(db, blueprint_id: str, filters: dict) -> dict:
    clauses = ["blueprint_id=?"]
    values: list[object] = [blueprint_id]
    for key in ("subject_type", "subject_id"):
        if filters.get(key):
            clauses.append(f"{key}=?")
            values.append(filters[key])
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        rows = connection.execute(
            f"SELECT * FROM review_events WHERE {' AND '.join(clauses)} ORDER BY recorded_at, rowid",
            tuple(values),
        ).fetchall()
        return {"items": [_review(connection, row) for row in rows]}


__all__ = [
    "DEFINITION_KINDS",
    "canonical_decimal",
    "create_definition",
    "current_subjects",
    "historical_reports",
    "independently_accepted",
    "insert_review",
    "list_definitions",
    "list_measurements",
    "list_reviews",
    "record_measurement",
    "record_review",
    "standing_reviews",
    "trial_gate",
]
