"""Offers and buyer experiments (W3b, D-39, handbook M4.3).

An offer is a record of what was quoted to a payer for a paid unit. The first
offer of a notebook opens its first buyer experiment. An offer that changes the
payer or the paid unit opens a separate experiment and records what it departed
from; offers are compared only inside one experiment. A quoted fee is a proposal:
recorded collections are read from the cash receipts and refunds of the linked
engagements and a fee adds nothing to them. Each required term states something:
a placeholder or a three-character stub is refused by name.
"""

from __future__ import annotations

import sqlite3

from .errors import ApiProblem
from .ledger import format_minor
from .proof import _CURRENCY, _blueprint_or_404, _integrity, canonical_decimal
from .store import _new, _now

SHAPES = ("diagnostic", "workflow_fix", "recurring")
# The five descriptive terms must say something; a stub or a placeholder is not a term.
TERMS = (
    ("buyer_alternative", "what the buyer would otherwise do"),
    ("switching_cost", "what switching costs the buyer"),
    ("purchase_authority", "who can authorize the purchase"),
    ("quoted_scope", "the quoted scope"),
    ("kill_question", "the question whose answer would kill the offer"),
)
_PLACEHOLDERS = {"tbd", "tba", "n/a", "na", "none", "unknown", "todo", "xxx", "???", "-", "..."}
MIN_TERM_CHARS = 12


def _squash(value) -> str:
    return " ".join(str(value or "").split())


def _key(value: str) -> str:
    return _squash(value).lower()


def _name(value, field: str, label: str) -> str:
    text = _squash(value)
    if len(text) < 2 or text.lower() in _PLACEHOLDERS:
        raise ApiProblem(422, "invalid_offer", f"Name {label} ({field}).")
    return text[:200]


def _term(value, field: str, label: str, limit: int = 500) -> str:
    text = _squash(value)
    if len(text) < MIN_TERM_CHARS or text.lower() in _PLACEHOLDERS:
        raise ApiProblem(
            422,
            "invalid_offer",
            f"State {label} ({field}) in at least {MIN_TERM_CHARS} characters; a stub or a "
            "placeholder is not a term.",
        )
    if field == "kill_question" and "?" not in text:
        raise ApiProblem(
            422, "invalid_offer", f"Phrase {label} ({field}) as a question that ends the offer if answered no."
        )
    return text[:limit]


def _offer(row, successor) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "experiment_id": row["experiment_id"],
        "shape": row["shape"],
        "payer": row["payer"],
        "paid_unit": row["paid_unit"],
        "buyer_alternative": row["buyer_alternative"],
        "switching_cost": row["switching_cost"],
        "purchase_authority": row["purchase_authority"],
        "quoted_scope": row["quoted_scope"],
        "kill_question": row["kill_question"],
        "fee_minor": row["fee_minor"],
        "currency": row["currency"],
        "engagement_id": row["engagement_id"],
        "supersedes_id": row["supersedes_id"],
        "correction_reason": row["correction_reason"],
        "superseded_by": successor,
        "current": successor is None,
        # A quoted fee is a proposal; it is never a collection.
        "is_proposal": True,
        "created_by": row["created_by"],
        "created_at": row["created_at"],
    }


def _experiment(connection, row) -> dict:
    offers = connection.execute(
        "SELECT * FROM offer_records WHERE experiment_id=? ORDER BY rowid", (row["id"],)
    ).fetchall()
    # A correction may sit in another experiment (it moved the payer), so look it up by blueprint.
    successors = {
        item["supersedes_id"]: item["id"]
        for item in connection.execute(
            "SELECT id, supersedes_id FROM offer_records WHERE blueprint_id=? AND supersedes_id IS NOT NULL",
            (row["blueprint_id"],),
        )
    }
    items = [_offer(item, successors.get(item["id"])) for item in offers]
    # Collections come only from the real cash and refund rows of the linked engagements; a
    # rehearsal (synthetic) receipt is not money collected and adds nothing here.
    collections: dict[str, dict] = {}
    engagement_ids: list[str] = []
    for item in offers:
        engagement_id = item["engagement_id"]
        if not engagement_id or engagement_id in engagement_ids:
            continue
        engagement_ids.append(engagement_id)
        for money in connection.execute(
            "SELECT kind, currency, amount_minor FROM commercial_artifacts "
            "WHERE engagement_id=? AND kind IN ('cash_receipt','refund') AND synthetic = 0",
            (engagement_id,),
        ):
            bucket = collections.setdefault(
                money["currency"], {"currency": money["currency"], "settled": 0, "refunded": 0}
            )
            bucket["settled" if money["kind"] == "cash_receipt" else "refunded"] += int(
                money["amount_minor"]
            )
    recorded = [
        {
            "currency": code,
            "settled_minor": str(bucket["settled"]),
            "refunded_minor": str(bucket["refunded"]),
            "net_minor": str(bucket["settled"] - bucket["refunded"]),
            "display": format_minor(bucket["settled"] - bucket["refunded"], code),
        }
        for code, bucket in sorted(collections.items())
    ]
    return {
        "id": row["id"],
        "payer": row["payer"],
        "paid_unit": row["paid_unit"],
        "opened_reason": row["opened_reason"],
        "prior_experiment_id": row["prior_experiment_id"],
        "opened_at": row["opened_at"],
        "offers": items,
        # Only the standing offers of one experiment are compared with each other.
        "comparable_offer_ids": [item["id"] for item in items if item["current"]],
        "engagement_ids": engagement_ids,
        "recorded_collections": recorded,
    }


def record_offer(db, blueprint_id: str, payload: dict) -> dict:
    shape = payload.get("shape")
    if shape not in SHAPES:
        raise ApiProblem(422, "invalid_offer", "An offer is one of: " + ", ".join(SHAPES) + ".")
    payer = _name(payload.get("payer"), "payer", "who pays")
    unit = _term(payload.get("paid_unit"), "paid_unit", "the paid unit or outcome", 200)
    terms = {field: _term(payload.get(field), field, label) for field, label in TERMS}
    fee = currency = None
    if payload.get("fee_minor") is not None:
        text = canonical_decimal(payload["fee_minor"], "fee_minor")
        if "." in text or text.startswith("-") or len(text) > 15:
            raise ApiProblem(
                422, "invalid_decimal", "A fee is whole non-negative minor units, or left to agree."
            )
        fee = text
        currency = str(payload.get("currency") or "").strip()
        if not _CURRENCY.match(currency):
            raise ApiProblem(422, "invalid_offer", "A fee names its currency (for example CAD).")
    elif payload.get("currency"):
        raise ApiProblem(422, "invalid_offer", "A currency needs a fee.")
    reason = _squash(payload.get("correction_reason")) or None
    supersedes = payload.get("supersedes_id")
    if supersedes and not reason:
        raise ApiProblem(
            422, "correction_reason_required", "A corrected offer states why it replaces the earlier one."
        )
    if reason and not supersedes:
        raise ApiProblem(422, "invalid_offer", "A reason belongs to a correction; name the offer it corrects.")
    engagement_id = payload.get("engagement_id")
    offer_id = _new("ofr")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        if engagement_id and connection.execute(
            "SELECT 1 FROM commercial_artifacts WHERE id=? AND blueprint_id=? AND seq=1 "
            "AND track='buyer'",
            (engagement_id, blueprint_id),
        ).fetchone() is None:
            raise ApiProblem(
                422, "invalid_reference", "That buyer engagement is not in this notebook."
            )
        earlier = None
        if supersedes:
            earlier = connection.execute(
                "SELECT * FROM offer_records WHERE id=? AND blueprint_id=?", (supersedes, blueprint_id)
            ).fetchone()
            if earlier is None:
                raise ApiProblem(404, "not_found", "That offer is not in this notebook.")
            if connection.execute(
                "SELECT 1 FROM offer_records WHERE supersedes_id=?", (supersedes,)
            ).fetchone():
                raise ApiProblem(
                    409, "already_corrected", "That offer was already corrected; correct the latest one."
                )
        payer_key, unit_key = _key(payer), _key(unit)
        experiment = connection.execute(
            "SELECT * FROM buyer_experiments WHERE blueprint_id=? AND payer_key=? AND paid_unit_key=?",
            (blueprint_id, payer_key, unit_key),
        ).fetchone()
        opened = False
        if experiment is None:
            prior = None
            if earlier is not None:
                prior = connection.execute(
                    "SELECT * FROM buyer_experiments WHERE id=?", (earlier["experiment_id"],)
                ).fetchone()
            if prior is None:
                # The nearest experiment it departs from: one with the same payer (the
                # paid unit changed), else the same unit (the payer changed), else the latest.
                for column, value in (("payer_key", payer_key), ("paid_unit_key", unit_key), ("blueprint_id", blueprint_id)):
                    prior = connection.execute(
                        f"SELECT * FROM buyer_experiments WHERE blueprint_id=? AND {column}=? "
                        "ORDER BY rowid DESC LIMIT 1",
                        (blueprint_id, value),
                    ).fetchone()
                    if prior is not None:
                        break
            if prior is None:
                reason_code = "first"
            else:
                payer_changed = prior["payer_key"] != payer_key
                unit_changed = prior["paid_unit_key"] != unit_key
                reason_code = (
                    "payer_and_paid_unit_changed"
                    if payer_changed and unit_changed
                    else "payer_changed"
                    if payer_changed
                    else "paid_unit_changed"
                )
            experiment_id = _new("bex")
            try:
                connection.execute(
                    """INSERT INTO buyer_experiments(
                         id,blueprint_id,payer,paid_unit,payer_key,paid_unit_key,opened_reason,
                         prior_experiment_id,opened_at)
                       VALUES(?,?,?,?,?,?,?,?,?)""",
                    (
                        experiment_id,
                        blueprint_id,
                        payer,
                        unit,
                        payer_key,
                        unit_key,
                        reason_code,
                        prior["id"] if prior else None,
                        _now(),
                    ),
                )
            except sqlite3.IntegrityError as error:
                raise _integrity(error, "invalid_offer") from error
            opened = True
        else:
            experiment_id = experiment["id"]
        try:
            connection.execute(
                """INSERT INTO offer_records(
                     id,blueprint_id,experiment_id,shape,payer,paid_unit,buyer_alternative,
                     switching_cost,purchase_authority,quoted_scope,kill_question,fee_minor,
                     currency,engagement_id,supersedes_id,correction_reason,created_by,created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    offer_id,
                    blueprint_id,
                    experiment_id,
                    shape,
                    payer,
                    unit,
                    terms["buyer_alternative"],
                    terms["switching_cost"],
                    terms["purchase_authority"],
                    terms["quoted_scope"],
                    terms["kill_question"],
                    fee,
                    currency,
                    engagement_id,
                    supersedes,
                    reason,
                    _squash(payload.get("created_by"))[:120] or None,
                    _now(),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _integrity(error, "invalid_offer") from error
        row = connection.execute("SELECT * FROM offer_records WHERE id=?", (offer_id,)).fetchone()
        exp_row = connection.execute(
            "SELECT * FROM buyer_experiments WHERE id=?", (experiment_id,)
        ).fetchone()
        view = _experiment(connection, exp_row)
        return {
            "offer": next(item for item in view["offers"] if item["id"] == row["id"]),
            "experiment": view,
            "opened_new_experiment": opened,
            "opened_reason": exp_row["opened_reason"] if opened else None,
        }


def list_offers(db, blueprint_id: str) -> dict:
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        rows = connection.execute(
            "SELECT * FROM buyer_experiments WHERE blueprint_id=? ORDER BY rowid", (blueprint_id,)
        ).fetchall()
        experiments = [_experiment(connection, row) for row in rows]
    return {
        "experiments": experiments,
        # Offers in different experiments answer different questions.
        "comparable_across_experiments": len(experiments) <= 1,
    }


__all__ = ["SHAPES", "TERMS", "list_offers", "record_offer"]
