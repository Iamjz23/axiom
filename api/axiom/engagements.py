"""Commercial / career artifacts and learning evidence (W3a, PROOF-1 and D-14).

Each is a small state machine whose allowed moves live in the schema's fixed
`state_transitions` table; a trigger refuses any other move, and this module
refuses it first with a named 409 that lists what may follow.

* **Buyer or career engagement**: an append-only chain of evidence records. The
  engagement's state is the kind of its latest record. An outcome (a signed order,
  an invoice, a payment, a refund, an invitation, an offer) needs a linked source
  version, and a payment or a refund needs evidence separate from every earlier
  record, because an invoice is not proof of payment. A refund cannot exceed what
  was settled; a settlement and a refund are separate rows with a traceable net.
* **Learning evidence**: invited, started, attempted unaided or assisted,
  independently scored, due for return, assessed, declined or missing. Only a
  scored or assessed state that names a real assessment supports a learning claim.
"""

from __future__ import annotations

import re
import sqlite3

from .errors import ApiProblem
from .identity import same_person
from .proof import (
    _CURRENCY,
    _blueprint_or_404,
    _instant,
    _integrity,
    _text,
    canonical_decimal,
)
from .store import _new, _now

BUYER_KINDS = (
    "customer_problem",
    "budget_owner_interview",
    "sample_shared",
    "scoped_offer",
    "signed_order",
    "declined",
    "no_response",
    "invoice",
    "cash_receipt",
    "refund",
)
CAREER_KINDS = (
    "submission",
    "sample_reviewed",
    "interview_feedback",
    "invitation",
    "offer",
    "acceptance",
    "no_response",
    "declined",
)
KINDS = {"buyer": BUYER_KINDS, "career": CAREER_KINDS}
# An outcome claim must link a source version; a bare label is not evidence of it.
OUTCOME_KINDS = (
    "signed_order",
    "invoice",
    "cash_receipt",
    "refund",
    "interview_feedback",
    "invitation",
    "offer",
    "acceptance",
)
MONEY_KINDS = ("invoice", "cash_receipt", "refund")

# W9-R1: ISO 4217 minor-unit exponents. An amount is stored in the currency's own minor units, so
# 2400 JPY is 2400 and 2.400 KWD is 2400; every other known currency has two decimals. A code
# that is not an ISO 4217 currency is refused rather than guessed at.
_ZERO_DECIMAL = {
    "BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND",
    "VUV", "XAF", "XOF", "XPF",
}
_THREE_DECIMAL = {"BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"}
_TWO_DECIMAL = set(
    "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD "
    "CAD CDF CHF CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD "
    "GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD "
    "MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP "
    "PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS "
    "TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VES WST XCD YER ZAR ZMW ZWL".split()
)


def currency_exponent(code: str | None) -> int | None:
    """The decimal places of a currency's major unit, or None for a code that is not ISO 4217."""
    if code in _ZERO_DECIMAL:
        return 0
    if code in _THREE_DECIMAL:
        return 3
    if code in _TWO_DECIMAL:
        return 2
    return None
OPTIONAL_MONEY_KINDS = ("scoped_offer", "signed_order")
SUPPORTS = {
    "customer_problem": "customer problem reported",
    "budget_owner_interview": "budget owner interviewed",
    "sample_shared": "sample shared",
    "scoped_offer": "offer made",
    "signed_order": "agreement documented",
    "invoice": "invoiced (not paid)",
    "cash_receipt": "cash collected",
    "refund": "cash collected, net of refund",
    "declined": "declined",
    "no_response": "no response",
    "submission": "submitted",
    "sample_reviewed": "sample reviewed",
    "interview_feedback": "interview feedback received",
    "invitation": "invited",
    "offer": "offer received",
    "acceptance": "offer accepted",
}


def _allowed(connection, machine: str, current: str) -> list[str]:
    return [
        row["to_state"]
        for row in connection.execute(
            "SELECT to_state FROM state_transitions WHERE machine=? AND from_state=? "
            "ORDER BY rowid",
            (machine, current),
        )
    ]


# The observed date is not a column of its own (the schema is append-only and
# frozen here), so the one free-text field that describes the evidence records
# it in a stable, human-readable marker: "declined (observed on 2026-11-02)".
# created_at stays the time the row was entered, which is a different fact.
_OBSERVED_ON = re.compile(r"\bobserved on (\d{4}-\d{2}-\d{2})\b")


def observed_on(row) -> str:
    """The date the record says its event happened; entry date when it names none.

    F-10: a refusal observed on 2 November and entered on 10 December must keep
    2 November. The tracking log reads this date, not created_at.
    """
    if "occurred_on" in row.keys() and row["occurred_on"]:
        return str(row["occurred_on"])
    found = _OBSERVED_ON.search(row["evidence_label"] or "")
    if found:
        return found.group(1)
    return str(row["created_at"] or "")[:10]


def _dated_label(label: str | None, observed_at: str) -> str:
    """Write the observed date into the record's evidence label once."""
    marker = f"observed on {observed_at}"
    if not label:
        return marker
    if marker in label:
        return label
    return _text(f"{label} ({marker})", "evidence_label", 500)


def _history(connection, engagement_id: str) -> list[sqlite3.Row]:
    return connection.execute(
        "SELECT * FROM commercial_artifacts WHERE engagement_id=? ORDER BY seq", (engagement_id,)
    ).fetchall()


def _record(connection, row) -> dict:
    source = None
    if row["evidence_source_id"]:
        found = connection.execute(
            "SELECT id,title,version,sha256,share_scope FROM sources WHERE id=?",
            (row["evidence_source_id"],),
        ).fetchone()
        source = dict(found) if found else None
    return {
        "id": row["id"],
        "engagement_id": row["engagement_id"],
        "seq": row["seq"],
        "track": row["track"],
        "kind": row["kind"],
        "scope": row["scope"],
        "trial_id": row["trial_id"],
        "evidence_source": source,
        "evidence_label": row["evidence_label"],
        # The event's own date, kept apart from created_at (the entry time).
        "observed_on": observed_on(row),
        "permitted_excerpt": row["permitted_excerpt"],
        "excerpt_permitted_by": row["excerpt_permitted_by"],
        "amount_minor": row["amount_minor"],
        "currency": row["currency"],
        "synthetic": bool(row["synthetic"]),
        # A rehearsal record states no real money, whatever amount it names (W9).
        # W9-R1: a zero amount is not money ("0" is a truthy string), so the integer decides.
        "states_real_money": row["amount_minor"] is not None
        and int(row["amount_minor"]) > 0
        and not row["synthetic"],
        "currency_exponent": currency_exponent(row["currency"]) if row["currency"] else None,
        "occurred_on": row["occurred_on"],
        "created_by": row["created_by"],
        "created_at": row["created_at"],
    }


def _engagement(connection, engagement_id: str) -> dict:
    rows = _history(connection, engagement_id)
    head = rows[0]
    state = rows[-1]["kind"]
    invoiced = settled = refunded = 0
    currency = None
    lines = []
    for row in rows:
        amount = int(row["amount_minor"]) if row["amount_minor"] is not None else None
        if row["kind"] in MONEY_KINDS:
            currency = row["currency"]
        if row["kind"] == "invoice":
            invoiced += amount or 0
        elif row["kind"] == "cash_receipt":
            settled += amount or 0
        elif row["kind"] == "refund":
            refunded += amount or 0
        if row["kind"] in ("cash_receipt", "refund"):
            lines.append(
                {
                    "artifact_id": row["id"],
                    "kind": row["kind"],
                    "amount_minor": row["amount_minor"],
                    "evidence_source_id": row["evidence_source_id"],
                }
            )
    reviews = [
        dict(item)
        for item in connection.execute(
            "SELECT id, decision, reviewer_role, subject_id FROM review_events "
            "WHERE subject_type='commercial_artifact' AND subject_id IN "
            "(SELECT id FROM commercial_artifacts WHERE engagement_id=?) ORDER BY rowid",
            (engagement_id,),
        )
    ]
    return {
        "id": engagement_id,
        "blueprint_id": head["blueprint_id"],
        "track": head["track"],
        "state": state,
        "supports": SUPPORTS[state],
        "allowed_next": _allowed(connection, head["track"], state),
        "synthetic": any(row["synthetic"] for row in rows),
        "history": [_record(connection, row) for row in rows],
        # Settlement and refund stay separate rows; the net is traceable to them.
        "money": {
            "currency": currency,
            "invoiced_minor": str(invoiced),
            "settled_minor": str(settled),
            "refunded_minor": str(refunded),
            "net_minor": str(settled - refunded),
            "lines": lines,
        },
        "reviews": reviews,
    }


def record_artifact(db, blueprint_id: str, payload: dict) -> dict:
    """Start an engagement (no `engagement_id`) or append the next record to one."""
    kind = payload.get("kind")
    engagement_id = payload.get("engagement_id")
    scope = _text(payload.get("scope"), "scope", 500)
    source_id = payload.get("evidence_source_id")
    label = _text(payload.get("evidence_label"), "evidence_label", 500, required=False)
    observed_at = payload.get("observed_on")
    if observed_at is not None:
        # F-10: the validated observation date belongs to the record itself;
        # created_at remains the moment the record was entered.
        observed_at = _instant(observed_at, "observed_on")[:10]
        label = _dated_label(label, observed_at)
    occurred_on = payload.get("occurred_on")
    if occurred_on is not None:
        # UX-12: the day the event happened (the invoice date, the day the money arrived or
        # went back), apart from created_at, the moment this record was entered.
        occurred_on = _instant(occurred_on, "occurred_on")[:10]
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", occurred_on):
            raise ApiProblem(422, "invalid_time", "occurred_on must be a calendar date (YYYY-MM-DD).")
    excerpt = _text(payload.get("permitted_excerpt"), "permitted_excerpt", 1000, required=False)
    permitted_by = _text(
        payload.get("excerpt_permitted_by"), "excerpt_permitted_by", 120, required=False
    )
    amount = currency = None
    if payload.get("amount_minor") is not None:
        amount = canonical_decimal(payload["amount_minor"], "amount_minor")
        if "." in amount or amount.startswith("-") or len(amount) > 15:
            raise ApiProblem(
                422, "invalid_decimal", "An amount is whole non-negative minor units."
            )
        currency = str(payload.get("currency") or "").strip()
        if not _CURRENCY.match(currency):
            raise ApiProblem(422, "invalid_decimal", "An amount names its currency (for example USD).")
        if currency_exponent(currency) is None:
            raise ApiProblem(
                422, "invalid_currency", f"{currency} is not an ISO 4217 currency code."
            )
    elif payload.get("currency"):
        raise ApiProblem(422, "invalid_decimal", "A currency needs an amount.")
    artifact_id = _new("art")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        history: list[sqlite3.Row] = []
        if engagement_id:
            history = _history(connection, engagement_id)
            if not history or history[0]["blueprint_id"] != blueprint_id:
                raise ApiProblem(404, "not_found", "That engagement is not in this notebook.")
            track = history[0]["track"]
            if payload.get("track") and payload["track"] != track:
                raise ApiProblem(
                    422, "invalid_artifact", f"That engagement is a {track} engagement."
                )
            # W9-R1: a chain is wholly real or wholly rehearsal, so a record states its chain's flag.
            if bool(payload.get("synthetic")) != bool(history[0]["synthetic"]):
                raise ApiProblem(
                    422,
                    "synthetic_mismatch",
                    "This chain is a "
                    + ("rehearsal" if history[0]["synthetic"] else "real")
                    + " chain; every record in it carries the same flag.",
                    {"chain_synthetic": bool(history[0]["synthetic"])},
                )
        else:
            track = payload.get("track")
            if track not in KINDS:
                raise ApiProblem(422, "invalid_artifact", "An engagement is a buyer or career one.")
            engagement_id = artifact_id
        if kind not in KINDS[track]:
            raise ApiProblem(
                422,
                "invalid_artifact",
                f"A {track} record is one of " + ", ".join(KINDS[track]) + ".",
            )
        current = history[-1]["kind"] if history else ""
        allowed = _allowed(connection, track, current)
        if kind not in allowed:
            raise ApiProblem(
                409,
                "invalid_transition",
                f"{current or 'the start'} cannot move to {kind}; the next record is "
                + (" or ".join(allowed) or "none (the engagement has ended)")
                + ".",
                {"current": current, "allowed": allowed},
            )
        # An outcome needs a linked source version; any record needs some evidence.
        if kind in OUTCOME_KINDS and not source_id:
            raise ApiProblem(
                422,
                "evidence_required",
                f"A {kind.replace('_', ' ')} claims an outcome; link the source version that "
                "shows it.",
            )
        if not source_id and not label:
            raise ApiProblem(
                422,
                "evidence_required",
                "A record cites an evidence source version or names its evidence.",
            )
        source = None
        if source_id:
            source = connection.execute(
                "SELECT source_text FROM sources WHERE id=? AND blueprint_id=?",
                (source_id, blueprint_id),
            ).fetchone()
            if source is None:
                raise ApiProblem(
                    422, "invalid_reference", "The evidence source is not in this notebook."
                )
        if excerpt:
            if not permitted_by:
                raise ApiProblem(422, "invalid_artifact", "Name who permitted the excerpt.")
            if source is None or excerpt not in source["source_text"]:
                raise ApiProblem(
                    422,
                    "excerpt_not_in_source",
                    "The permitted excerpt must appear verbatim in the cited source version.",
                )
        if kind in MONEY_KINDS and occurred_on is None:
            raise ApiProblem(
                422,
                "occurred_on_required",
                f"A {kind.replace('_', ' ')} states the date its event happened (occurred_on); "
                "the cash report buckets by that date, not by the day it was entered.",
            )
        if kind in MONEY_KINDS and amount is None:
            raise ApiProblem(
                422,
                "amount_required",
                f"A {kind.replace('_', ' ')} records its amount and currency.",
            )
        if kind in MONEY_KINDS and int(amount) <= 0:
            raise ApiProblem(
                422,
                "invalid_decimal",
                f"A {kind.replace('_', ' ')} states an amount above zero; a zero amount is no money.",
            )
        if amount is not None and kind not in MONEY_KINDS + OPTIONAL_MONEY_KINDS:
            raise ApiProblem(422, "invalid_artifact", f"A {kind} carries no amount.")
        if kind in ("cash_receipt", "refund") and any(
            row["evidence_source_id"] == source_id for row in history
        ):
            raise ApiProblem(
                422,
                "receipt_not_separate",
                "A payment or refund needs evidence separate from the invoice and every "
                "earlier record of the engagement.",
            )
        if currency:
            # One currency per engagement, offers and orders included, so the value
            # ledger never adds amounts of two currencies.
            fixed = next((r["currency"] for r in history if r["currency"]), None)
            if fixed and fixed != currency:
                raise ApiProblem(
                    422, "currency_mismatch", f"This engagement is in {fixed}."
                )
        if kind == "refund":
            settled = sum(int(r["amount_minor"]) for r in history if r["kind"] == "cash_receipt")
            refunded = sum(int(r["amount_minor"]) for r in history if r["kind"] == "refund")
            if refunded + int(amount) > settled:
                raise ApiProblem(
                    422,
                    "refund_exceeds_settlement",
                    "Refunds cannot exceed what was settled.",
                    {"settled_minor": str(settled), "already_refunded_minor": str(refunded)},
                )
        trial_id = payload.get("trial_id")
        if trial_id and connection.execute(
            "SELECT id FROM trials WHERE id=? AND blueprint_id=?", (trial_id, blueprint_id)
        ).fetchone() is None:
            raise ApiProblem(422, "invalid_reference", "That trial is not in this notebook.")
        try:
            connection.execute(
                """INSERT INTO commercial_artifacts(
                     id,blueprint_id,engagement_id,seq,track,kind,scope,trial_id,evidence_source_id,
                     evidence_label,permitted_excerpt,excerpt_permitted_by,amount_minor,currency,
                     synthetic,created_by,created_at,occurred_on)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    artifact_id,
                    blueprint_id,
                    engagement_id,
                    len(history) + 1,
                    track,
                    kind,
                    scope,
                    trial_id,
                    source_id,
                    label,
                    excerpt,
                    permitted_by,
                    amount,
                    currency,
                    1 if payload.get("synthetic") else 0,
                    _text(payload.get("created_by"), "created_by", 120, required=False),
                    _now(),
                    occurred_on,
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _integrity(error, "invalid_artifact") from error
        return _engagement(connection, engagement_id)


def get_engagement(db, engagement_id: str) -> dict:
    with db.connection() as connection:
        if connection.execute(
            "SELECT 1 FROM commercial_artifacts WHERE id=? AND seq=1", (engagement_id,)
        ).fetchone() is None:
            raise ApiProblem(404, "not_found", "That engagement does not exist.")
        return _engagement(connection, engagement_id)


def list_engagements(db, blueprint_id: str, track: str | None = None) -> dict:
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        rows = connection.execute(
            "SELECT id FROM commercial_artifacts WHERE blueprint_id=? AND seq=1 "
            + ("AND track=? " if track else "")
            + "ORDER BY created_at, rowid",
            (blueprint_id, track) if track else (blueprint_id,),
        ).fetchall()
        return {"items": [_engagement(connection, row["id"]) for row in rows]}


# ------------------------------------------------------------ learning evidence
LEARNING_STATES = (
    "invited",
    "started",
    "attempted",
    "independently_scored",
    "due_for_return",
    "assessed",
    "declined",
    "missing",
)


def _learning(connection, row) -> dict:
    events = connection.execute(
        "SELECT * FROM learning_events WHERE learning_id=? ORDER BY seq", (row["id"],)
    ).fetchall()
    state = events[-1]["state"] if events else ""
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "learner": row["learner"],
        "case_key": row["case_key"],
        "session_id": row["session_id"],
        "state": state,
        "allowed_next": _allowed(connection, "learning", state),
        # A claim needs a completed, scored observation; declined and missing are
        # kept in the denominator but support nothing.
        "supports_learning_claim": state in ("independently_scored", "due_for_return", "assessed"),
        "created_at": row["created_at"],
        "history": [
            {
                "seq": event["seq"],
                "state": event["state"],
                "attempt_mode": event["attempt_mode"],
                "due_at": event["due_at"],
                "assessment_id": event["assessment_id"],
                "note": event["note"],
                "recorded_at": event["recorded_at"],
            }
            for event in events
        ],
    }


def create_learning_record(db, blueprint_id: str, payload: dict) -> dict:
    """A learner is invited for one case; the record starts in `invited`."""
    learner = _text(payload.get("learner"), "learner", 120)
    case_key = _text(payload.get("case_key"), "case_key", 120)
    record_id = _new("lrn")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        try:
            connection.execute(
                """INSERT INTO learning_records(
                     id,blueprint_id,learner,learner_ref,case_key,session_id,created_at)
                   VALUES(?,?,?,?,?,?,?)""",
                (
                    record_id,
                    blueprint_id,
                    learner,
                    _text(payload.get("learner_ref"), "learner_ref", 120, required=False),
                    case_key,
                    _text(payload.get("session_id"), "session_id", 80, required=False),
                    _now(),
                ),
            )
            connection.execute(
                """INSERT INTO learning_events(id,blueprint_id,learning_id,seq,state,recorded_at)
                   VALUES(?,?,?,?,?,?)""",
                (_new("lev"), blueprint_id, record_id, 1, "invited", _now()),
            )
        except sqlite3.IntegrityError as error:
            raise _integrity(error, "invalid_learning") from error
        row = connection.execute("SELECT * FROM learning_records WHERE id=?", (record_id,)).fetchone()
        return _learning(connection, row)


def advance_learning(db, learning_id: str, payload: dict) -> dict:
    """Append the next learning state, or refuse it with the states that may follow."""
    state = payload.get("state")
    if state not in LEARNING_STATES:
        raise ApiProblem(
            422, "invalid_learning", "A learning state is one of " + ", ".join(LEARNING_STATES) + "."
        )
    mode = payload.get("attempt_mode")
    due_at = _text(payload.get("due_at"), "due_at", 40, required=False)
    assessment_id = payload.get("assessment_id")
    with db.write() as connection:
        row = connection.execute("SELECT * FROM learning_records WHERE id=?", (learning_id,)).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That learning record does not exist.")
        events = connection.execute(
            "SELECT state FROM learning_events WHERE learning_id=? ORDER BY seq", (learning_id,)
        ).fetchall()
        current = events[-1]["state"] if events else ""
        allowed = _allowed(connection, "learning", current)
        if state not in allowed:
            raise ApiProblem(
                409,
                "invalid_transition",
                f"{current or 'the start'} cannot move to {state}; the next state is "
                + (" or ".join(allowed) or "none (the record has ended)")
                + ".",
                {"current": current, "allowed": allowed},
            )
        if (state == "attempted") != (mode is not None):
            raise ApiProblem(
                422,
                "invalid_learning",
                "An attempt is recorded as unaided or assisted, and only an attempt carries that.",
            )
        if state == "due_for_return" and not due_at:
            raise ApiProblem(422, "invalid_learning", "A return visit names the date it is due.")
        if state in ("independently_scored", "assessed"):
            from . import assessments

            if not assessment_id:
                raise ApiProblem(
                    422, "invalid_learning", f"{state.replace('_', ' ')} names the assessment."
                )
            found = connection.execute(
                "SELECT * FROM assessments WHERE id=? AND blueprint_id=?",
                (assessment_id, row["blueprint_id"]),
            ).fetchone()
            if found is None or found["case_key"] != row["case_key"]:
                raise ApiProblem(
                    422,
                    "invalid_reference",
                    "That assessment is not for this learner's case in this notebook.",
                )
            view = assessments.assessment_view(connection, found)
            if state == "independently_scored" and not any(
                d["decision"] in ("accepted", "revised")
                and not same_person(d["assessor"], row["learner"], d["assessor_ref"], row["learner_ref"])
                for d in view["decisions"]
            ):
                raise ApiProblem(
                    409,
                    "not_independently_scored",
                    "No assessor other than the learner has scored that assessment.",
                )
            if state == "assessed" and view["follow_up"] != "returned":
                raise ApiProblem(
                    409,
                    "return_not_recorded",
                    "The return visit is not recorded on that assessment (follow-up is "
                    f"{view['follow_up']}).",
                )
        elif assessment_id:
            raise ApiProblem(
                422, "invalid_learning", "Only a scored or assessed state names an assessment."
            )
        try:
            connection.execute(
                """INSERT INTO learning_events(
                     id,blueprint_id,learning_id,seq,state,attempt_mode,due_at,assessment_id,note,
                     recorded_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (
                    _new("lev"),
                    row["blueprint_id"],
                    learning_id,
                    len(events) + 1,
                    state,
                    mode,
                    due_at,
                    assessment_id,
                    _text(payload.get("note"), "note", 500, required=False),
                    _now(),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _integrity(error, "invalid_learning") from error
        return _learning(connection, row)


def list_learning(db, blueprint_id: str) -> dict:
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        rows = connection.execute(
            "SELECT * FROM learning_records WHERE blueprint_id=? ORDER BY created_at, rowid",
            (blueprint_id,),
        ).fetchall()
        items = [_learning(connection, row) for row in rows]
    counts: dict[str, int] = {}
    for item in items:
        counts[item["state"]] = counts.get(item["state"], 0) + 1
    # Counts keep declined and missing in view: they are part of the denominator.
    return {"items": items, "counts": counts, "total": len(items)}


__all__ = [
    "BUYER_KINDS",
    "CAREER_KINDS",
    "LEARNING_STATES",
    "OUTCOME_KINDS",
    "advance_learning",
    "create_learning_record",
    "get_engagement",
    "list_engagements",
    "list_learning",
    "record_artifact",
]
