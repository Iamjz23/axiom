"""The value ledger (W3b, D-73 and D-36).

The ledger of a buyer engagement is *read*, never typed. Its cash side comes from
the engagement's own evidence rows (`commercial_artifacts`): a signed order is an
agreement, an invoice is not cash, a cash receipt is cash collected, a refund is
its own row. Its cost side is the external costs paid against the engagement
(each cites a source version) and the operator's imputed labour, which is always
an assumption whose amount the server derives from minutes and an hourly rate.
No route accepts a total. A correction is a new entry that names the one it
corrects; the earlier row stays and is shown as superseded.

Metric IDs are distinct and nothing converts one into another: an offer, an
accepted offer and an invoice add nothing to collected cash, and a measured time
saving or a modelled contribution never reaches the cash bridge.

Worked example (handbook, synthetic, CAD): a signed order for 2,400 is an
accepted offer and zero cash. Later 2,400 settles, 300 is refunded and 450 of
attributable external cost is paid: 2,400 - 300 - 450 = 1,650 net retained cash
before owner labour. Valuing 20 delivery hours at 50 an hour is an assumption of
1,000, so the economic estimate after that imputed labour is 650.
"""

from __future__ import annotations

import sqlite3

from .errors import ApiProblem
from .proof import _CURRENCY, _blueprint_or_404, _integrity, _text, canonical_decimal
from .store import _new, _now

ENTRY_KINDS = ("external_cost", "imputed_labor")

# Distinct metric IDs (handbook Ch. 2 section 6). One figure, one ID.
METRICS: dict[str, dict] = {
    "review_hours_saved": {
        "label": "Review hours saved (measured capacity)",
        "basis": "measured",
        "cash": False,
    },
    "completed_work": {"label": "Completed work (measured)", "basis": "measured", "cash": False},
    "modelled_incremental_contribution": {
        "label": "Modelled incremental contribution",
        "basis": "modelled",
        "cash": False,
    },
    "commercial_offer": {"label": "Commercial offer (proposed)", "basis": "proposed", "cash": False},
    "accepted_offer": {
        "label": "Accepted offer (signed agreement)",
        "basis": "documented",
        "cash": False,
    },
    "invoiced_amount": {"label": "Invoiced (not paid)", "basis": "documented", "cash": False},
    "actual_cash": {"label": "Actual cash collected", "basis": "collected", "cash": True},
    "refunded_cash": {"label": "Cash refunded", "basis": "collected", "cash": True},
    "external_cost_paid": {
        "label": "External delivery cost paid",
        "basis": "paid",
        "cash": True,
    },
    "net_retained_cash": {
        "label": "Net retained cash before owner labour",
        "basis": "derived",
        "cash": True,
    },
    "imputed_labor_value": {
        "label": "Imputed owner labour (assumption)",
        "basis": "assumption",
        "cash": False,
    },
    "economic_estimate_after_labor": {
        "label": "Economic estimate after imputed labour",
        "basis": "derived from an assumption",
        "cash": False,
    },
}
# A line's effect on the cash bridge: only collected, refunded and paid lines move it.
_ARTIFACT_METRIC = {
    "scoped_offer": "commercial_offer",
    "signed_order": "accepted_offer",
    "invoice": "invoiced_amount",
    "cash_receipt": "actual_cash",
    "refund": "refunded_cash",
}
_LEDGER_METRIC = {"external_cost": "external_cost_paid", "imputed_labor": "imputed_labor_value"}
# Trial measurements shown beside the ledger. They never feed a cash metric.
_MEASURED_METRIC = {
    "handling_time": "review_hours_saved",
    "throughput": "completed_work",
    "contribution": "modelled_incremental_contribution",
}
_EXPONENT = {"JPY": 0, "KRW": 0, "VND": 0, "CLP": 0, "ISK": 0, "BHD": 3, "KWD": 3, "OMR": 3, "JOD": 3, "TND": 3}


def format_minor(amount: int, currency: str | None) -> str:
    """Whole minor units as a display string such as 'CAD 1,650.00'."""
    code = currency or ""
    exponent = _EXPONENT.get(code, 2)
    sign = "-" if amount < 0 else ""
    digits = abs(amount)
    if exponent == 0:
        text = f"{digits:,}"
    else:
        whole, fraction = divmod(digits, 10**exponent)
        text = f"{whole:,}." + str(fraction).zfill(exponent)
    return f"{(code + ' ') if code else ''}{sign}{text}"


def labor_value_minor(minutes: int, rate_minor_per_hour: int) -> int:
    """Minutes at an hourly rate, in whole minor units, half rounded up."""
    return (minutes * rate_minor_per_hour + 30) // 60


def _whole(value, field: str, digits: int, allow_zero: bool = True) -> int:
    text = canonical_decimal(value, field)
    if "." in text or text.startswith("-") or len(text) > digits:
        raise ApiProblem(
            422, "invalid_decimal", f"{field} must be a whole non-negative number of at most {digits} digits."
        )
    number = int(text)
    if number == 0 and not allow_zero:
        raise ApiProblem(422, "invalid_ledger_entry", f"{field} must be above zero.")
    return number


def _head(connection, engagement_id: str):
    head = connection.execute(
        "SELECT * FROM commercial_artifacts WHERE id=? AND seq=1", (engagement_id,)
    ).fetchone()
    if head is None:
        raise ApiProblem(404, "not_found", "That engagement does not exist.")
    return head


def _entry(row, successor) -> dict:
    return {
        "id": row["id"],
        "engagement_id": row["engagement_id"],
        "entry_kind": row["entry_kind"],
        "metric_id": _LEDGER_METRIC[row["entry_kind"]],
        "category": row["category"],
        "amount_minor": row["amount_minor"],
        "currency": row["currency"],
        "incurred_on": row["incurred_on"],
        "evidence_source_id": row["evidence_source_id"],
        "labor_minutes": row["labor_minutes"],
        "labor_rate_minor_per_hour": row["labor_rate_minor_per_hour"],
        "assumption_note": row["assumption_note"],
        "paid_costs_include_labor": (
            None if row["paid_costs_include_labor"] is None else bool(row["paid_costs_include_labor"])
        ),
        "supersedes_id": row["supersedes_id"],
        "correction_reason": row["correction_reason"],
        "superseded_by": successor,
        "current": successor is None,
        "created_by": row["created_by"],
        "created_at": row["created_at"],
    }


def _metric(metric_id: str, amount: int | None, currency, status: str, lines: list[str], **extra) -> dict:
    spec = METRICS[metric_id]
    return {
        "metric_id": metric_id,
        "label": spec["label"],
        "basis": spec["basis"],
        "status": status,
        "amount_minor": None if amount is None else str(amount),
        "currency": currency,
        "display": None if amount is None else format_minor(amount, currency),
        "line_ids": lines,
        **extra,
    }


def ledger_view(connection, engagement_id: str) -> dict:
    """The ledger of one buyer engagement, derived from its rows on every read."""
    head = _head(connection, engagement_id)
    artifacts = connection.execute(
        "SELECT * FROM commercial_artifacts WHERE engagement_id=? ORDER BY seq", (engagement_id,)
    ).fetchall()
    entries = connection.execute(
        "SELECT * FROM ledger_entries WHERE engagement_id=? ORDER BY rowid", (engagement_id,)
    ).fetchall()
    successors = {row["supersedes_id"]: row["id"] for row in entries if row["supersedes_id"]}
    currency = next((row["currency"] for row in artifacts if row["currency"]), None) or next(
        (row["currency"] for row in entries), None
    )
    synthetic = any(row["synthetic"] for row in artifacts)
    reviews: dict[str, list[str]] = {}
    for review in connection.execute(
        """SELECT subject_id, decision FROM review_events r
           WHERE subject_type='commercial_artifact'
             AND subject_id IN (SELECT id FROM commercial_artifacts WHERE engagement_id=?)
             AND NOT EXISTS (SELECT 1 FROM review_events n WHERE n.supersedes_review_id = r.id)
           ORDER BY rowid""",
        (engagement_id,),
    ):
        reviews.setdefault(review["subject_id"], []).append(review["decision"])

    lines: list[dict] = []
    by_metric: dict[str, list[dict]] = {}
    for row in artifacts:
        metric_id = _ARTIFACT_METRIC.get(row["kind"])
        if metric_id is None:
            continue
        line = {
            "id": row["id"],
            "source": "commercial_artifact",
            "kind": row["kind"],
            "metric_id": metric_id,
            "effect": {"actual_cash": "adds", "refunded_cash": "subtracts"}.get(metric_id, "none"),
            "amount_minor": row["amount_minor"],
            "currency": row["currency"],
            "evidence_source_id": row["evidence_source_id"],
            "evidence_label": row["evidence_label"],
            "reviews": reviews.get(row["id"], []),
            "current": True,
            "supersedes_id": None,
            "correction_reason": None,
            "synthetic": bool(row["synthetic"]),
        }
        lines.append(line)
        by_metric.setdefault(metric_id, []).append(line)
    for row in entries:
        successor = successors.get(row["id"])
        metric_id = _LEDGER_METRIC[row["entry_kind"]]
        line = {
            "id": row["id"],
            "source": "ledger_entry",
            "kind": row["entry_kind"],
            "metric_id": metric_id,
            "effect": "subtracts" if row["entry_kind"] == "external_cost" else "assumption",
            "amount_minor": row["amount_minor"],
            "currency": row["currency"],
            "evidence_source_id": row["evidence_source_id"],
            "evidence_label": None,
            "reviews": [],
            "current": successor is None,
            "superseded_by": successor,
            "supersedes_id": row["supersedes_id"],
            "correction_reason": row["correction_reason"],
            "category": row["category"],
            "synthetic": synthetic,
        }
        lines.append(line)
        by_metric.setdefault(metric_id, []).append(line)

    def total(metric_id: str) -> tuple[int, list[str]]:
        used = [item for item in by_metric.get(metric_id, []) if item["current"]]
        return sum(int(item["amount_minor"] or 0) for item in used), [item["id"] for item in used]

    def stated(metric_id: str) -> dict:
        used = [item for item in by_metric.get(metric_id, []) if item["current"]]
        if not used:
            return _metric(metric_id, None, currency, "not_recorded", [])
        known = [item for item in used if item["amount_minor"] is not None]
        if not known:
            return _metric(metric_id, None, currency, "unknown_amount", [item["id"] for item in used])
        return _metric(
            metric_id,
            sum(int(item["amount_minor"]) for item in known),
            known[0]["currency"] or currency,
            "recorded",
            [item["id"] for item in known],
        )

    cash, cash_lines = total("actual_cash")
    refunded, refund_lines = total("refunded_cash")
    costs, cost_lines = total("external_cost_paid")
    labor_lines = [item for item in by_metric.get("imputed_labor_value", []) if item["current"]]
    net = cash - refunded - costs
    warnings: list[str] = []
    if not cost_lines:
        warnings.append(
            "No external delivery cost is recorded, so net retained cash is before any such cost."
        )
    if any(
        decision != "accepted"
        for item in lines
        if item["metric_id"] in ("actual_cash", "refunded_cash")
        for decision in item["reviews"]
    ):
        warnings.append("A cash or refund record has a rejected or inconclusive review standing.")
    metrics = {
        "commercial_offer": stated("commercial_offer"),
        "accepted_offer": stated("accepted_offer"),
        "invoiced_amount": stated("invoiced_amount"),
        "actual_cash": _metric(
            "actual_cash", cash, currency, "recorded" if cash_lines else "none_collected", cash_lines
        ),
        "refunded_cash": _metric(
            "refunded_cash", refunded, currency, "recorded" if refund_lines else "none_recorded", refund_lines
        ),
        "external_cost_paid": _metric(
            "external_cost_paid", costs, currency, "recorded" if cost_lines else "none_recorded", cost_lines
        ),
        "net_retained_cash": _metric(
            "net_retained_cash",
            net,
            currency,
            "derived",
            cash_lines + refund_lines + cost_lines,
            before_owner_labor=True,
        ),
    }
    if labor_lines:
        labor = int(labor_lines[0]["amount_minor"])
        metrics["imputed_labor_value"] = _metric(
            "imputed_labor_value", labor, currency, "assumption", [labor_lines[0]["id"]]
        )
        metrics["economic_estimate_after_labor"] = _metric(
            "economic_estimate_after_labor",
            net - labor,
            currency,
            "depends_on_assumption",
            cash_lines + refund_lines + cost_lines + [labor_lines[0]["id"]],
        )
    else:
        metrics["imputed_labor_value"] = _metric("imputed_labor_value", None, currency, "not_recorded", [])
        metrics["economic_estimate_after_labor"] = _metric(
            "economic_estimate_after_labor", None, currency, "unknown", []
        )

    measured = []
    trial_ids = sorted({row["trial_id"] for row in artifacts if row["trial_id"]})
    for trial_id in trial_ids:
        for row in connection.execute(
            """SELECT m.*, d.kind AS kind, d.definition_key AS definition_key, d.unit AS unit
               FROM trial_measurements m JOIN measurement_definitions d ON d.id = m.definition_id
               WHERE m.trial_id=? AND NOT EXISTS (
                 SELECT 1 FROM trial_measurements n WHERE n.supersedes_id = m.id)
               ORDER BY m.rowid""",
            (trial_id,),
        ):
            metric_id = _MEASURED_METRIC.get(row["kind"])
            if metric_id is None:
                continue
            measured.append(
                {
                    "metric_id": metric_id,
                    "label": METRICS[metric_id]["label"],
                    "basis": METRICS[metric_id]["basis"],
                    "measurement_id": row["id"],
                    "trial_id": trial_id,
                    "definition_key": row["definition_key"],
                    "role": row["role"],
                    "status": row["status"],
                    "value": None
                    if row["status"] == "unknown"
                    else (row["quantity"] if row["quantity"] is not None else f"{row['numerator']}/{row['denominator']}"),
                    "unit": row["unit"],
                    "counts_toward_cash": False,
                }
            )
    contract = metrics["accepted_offer"]
    return {
        "engagement_id": engagement_id,
        "blueprint_id": head["blueprint_id"],
        "currency": currency,
        "synthetic": synthetic,
        "label": "synthetic" if synthetic else None,
        "lines": lines,
        "metrics": metrics,
        # The bridge reads left to right and every term is a line above.
        "bridge": {
            "collected_minor": str(cash),
            "refunded_minor": str(refunded),
            "external_costs_minor": str(costs),
            "net_retained_cash_minor": str(net),
            "before_owner_labor": True,
            "imputed_labor_minor": metrics["imputed_labor_value"]["amount_minor"],
            "economic_estimate_after_labor_minor": metrics["economic_estimate_after_labor"]["amount_minor"],
            "labor_is_assumption": bool(labor_lines),
            "contract_value_minor": contract["amount_minor"],
            "contract_value_is_cash": False,
            "display": f"{format_minor(cash, currency)} - {format_minor(refunded, currency)} - "
            f"{format_minor(costs, currency)} = {format_minor(net, currency)} before owner labour",
        },
        "measured": measured,
        "warnings": warnings,
    }


def record_entry(db, engagement_id: str, payload: dict) -> dict:
    """Append one ledger entry (an external cost or an imputed-labour assumption)."""
    kind = payload.get("entry_kind")
    if kind not in ENTRY_KINDS:
        raise ApiProblem(
            422, "invalid_ledger_entry", "A ledger entry is one of: " + ", ".join(ENTRY_KINDS) + "."
        )
    category = _text(payload.get("category"), "category", 200)
    currency = str(payload.get("currency") or "").strip()
    if not _CURRENCY.match(currency):
        raise ApiProblem(422, "invalid_ledger_entry", "An entry names its currency (for example CAD).")
    reason = _text(payload.get("correction_reason"), "correction_reason", 1000, required=False)
    supersedes = payload.get("supersedes_id")
    if supersedes and not reason:
        raise ApiProblem(
            422, "correction_reason_required", "A correction states why it replaces the earlier entry."
        )
    if reason and not supersedes:
        raise ApiProblem(
            422, "invalid_ledger_entry", "A reason belongs to a correction; name the entry it corrects."
        )
    source_id = payload.get("evidence_source_id")
    amount = minutes = rate = None
    note = _text(payload.get("assumption_note"), "assumption_note", 1000, required=False)
    if kind == "external_cost":
        if payload.get("labor_minutes") is not None or payload.get("labor_rate_minor_per_hour") is not None:
            raise ApiProblem(422, "invalid_ledger_entry", "An external cost carries no labour figures.")
        if note or payload.get("paid_costs_include_labor") is not None:
            raise ApiProblem(422, "invalid_ledger_entry", "An external cost is not an assumption.")
        if payload.get("amount_minor") is None:
            raise ApiProblem(422, "amount_required", "An external cost records its amount in minor units.")
        amount = _whole(payload["amount_minor"], "amount_minor", 15)
        if amount == 0 and not supersedes:
            raise ApiProblem(
                422, "invalid_ledger_entry", "A cost is above zero; a zero amount only reverses an earlier entry."
            )
        if not source_id and not (amount == 0 and supersedes):
            raise ApiProblem(
                422,
                "evidence_required",
                "An external cost cites the source version that shows it was paid.",
            )
    else:
        if payload.get("amount_minor") is not None:
            raise ApiProblem(
                422,
                "amount_derived",
                "The value of imputed labour is derived from minutes and a rate; do not type it.",
            )
        if payload.get("labor_minutes") is None or payload.get("labor_rate_minor_per_hour") is None:
            raise ApiProblem(
                422, "invalid_ledger_entry", "Imputed labour gives labor_minutes and labor_rate_minor_per_hour."
            )
        minutes = _whole(payload["labor_minutes"], "labor_minutes", 7)
        rate = _whole(payload["labor_rate_minor_per_hour"], "labor_rate_minor_per_hour", 9)
        if not note:
            raise ApiProblem(
                422, "invalid_ledger_entry", "Imputed labour is an assumption; say who values it and why."
            )
        include = payload.get("paid_costs_include_labor")
        if include is None:
            raise ApiProblem(
                422,
                "invalid_ledger_entry",
                "State whether the paid costs already include this labour (paid_costs_include_labor).",
            )
        if include:
            raise ApiProblem(
                422,
                "labor_double_count",
                "The paid costs already include this labour; subtracting it again would count it twice.",
            )
        amount = labor_value_minor(minutes, rate)
        if amount == 0 and not supersedes:
            raise ApiProblem(422, "invalid_ledger_entry", "Imputed labour is above zero.")
    incurred = _text(payload.get("incurred_on"), "incurred_on", 40, required=False)
    entry_id = _new("led")
    with db.write() as connection:
        head = _head(connection, engagement_id)
        if head["track"] != "buyer":
            raise ApiProblem(
                422, "ledger_needs_buyer_engagement", "A value ledger belongs to a buyer engagement."
            )
        blueprint_id = head["blueprint_id"]
        if source_id and connection.execute(
            "SELECT 1 FROM sources WHERE id=? AND blueprint_id=?", (source_id, blueprint_id)
        ).fetchone() is None:
            raise ApiProblem(422, "invalid_reference", "The cited source version is not in this notebook.")
        fixed = connection.execute(
            "SELECT currency FROM commercial_artifacts WHERE engagement_id=? AND currency IS NOT NULL "
            "UNION SELECT currency FROM ledger_entries WHERE engagement_id=?",
            (engagement_id, engagement_id),
        ).fetchall()
        if any(row["currency"] != currency for row in fixed):
            raise ApiProblem(
                422,
                "currency_mismatch",
                f"This engagement is in {fixed[0]['currency']}; a ledger entry uses it too.",
            )
        existing = connection.execute(
            "SELECT id, entry_kind FROM ledger_entries WHERE engagement_id=?", (engagement_id,)
        ).fetchall()
        if supersedes:
            earlier = next((row for row in existing if row["id"] == supersedes), None)
            if earlier is None or earlier["entry_kind"] != kind:
                raise ApiProblem(
                    404, "not_found", "That entry is not a " + kind.replace("_", " ") + " of this engagement."
                )
            if connection.execute(
                "SELECT 1 FROM ledger_entries WHERE supersedes_id=?", (supersedes,)
            ).fetchone():
                raise ApiProblem(
                    409, "already_corrected", "That entry was already corrected; correct the latest one."
                )
        elif kind == "imputed_labor" and any(row["entry_kind"] == "imputed_labor" for row in existing):
            raise ApiProblem(
                409,
                "labor_exists",
                "Imputed labour is already on this ledger; correct that entry rather than adding a second.",
            )
        try:
            connection.execute(
                """INSERT INTO ledger_entries(
                     id,blueprint_id,engagement_id,entry_kind,category,amount_minor,currency,
                     incurred_on,evidence_source_id,labor_minutes,labor_rate_minor_per_hour,
                     assumption_note,paid_costs_include_labor,supersedes_id,correction_reason,
                     created_by,created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    entry_id,
                    blueprint_id,
                    engagement_id,
                    kind,
                    category,
                    str(amount),
                    currency,
                    incurred,
                    source_id,
                    minutes,
                    rate,
                    note,
                    0 if kind == "imputed_labor" else None,
                    supersedes,
                    reason,
                    _text(payload.get("created_by"), "created_by", 120, required=False),
                    _now(),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _integrity(error, "invalid_ledger_entry") from error
        row = connection.execute("SELECT * FROM ledger_entries WHERE id=?", (entry_id,)).fetchone()
        return {"entry": _entry(row, None), "ledger": ledger_view(connection, engagement_id)}


def get_ledger(db, engagement_id: str) -> dict:
    with db.connection() as connection:
        head = _head(connection, engagement_id)
        if head["track"] != "buyer":
            raise ApiProblem(
                422, "ledger_needs_buyer_engagement", "A value ledger belongs to a buyer engagement."
            )
        return ledger_view(connection, engagement_id)


def list_entries(db, engagement_id: str) -> dict:
    with db.connection() as connection:
        _head(connection, engagement_id)
        rows = connection.execute(
            "SELECT * FROM ledger_entries WHERE engagement_id=? ORDER BY rowid", (engagement_id,)
        ).fetchall()
        successors = {row["supersedes_id"]: row["id"] for row in rows if row["supersedes_id"]}
        return {"items": [_entry(row, successors.get(row["id"])) for row in rows]}


__all__ = [
    "ENTRY_KINDS",
    "METRICS",
    "format_minor",
    "get_ledger",
    "labor_value_minor",
    "ledger_view",
    "list_entries",
    "record_entry",
]
