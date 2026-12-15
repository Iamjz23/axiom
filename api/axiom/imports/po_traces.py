"""A purchase-order line is not an invoice. Observe postings, never infer payment."""
from __future__ import annotations

import hashlib
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone

COLUMNS = (
    "purchase_line", "trace", "event_no", "event_count", "activity", "at",
    "goods_receipt", "gr_based", "consignment", "coverage", "basis",
)
CLOCK = "%Y-%m-%dT%H:%M:%S.%f%z"
PUBLIC_SHA = "718fa5662ad2067bdfcd7fcc86c7bb02dc9661f2566be2ee261a4f90bcceb230"
VERSION = "bpi2019-lines/1"
DOI = "10.4121/uuid:d06aff4b-79f0-45e6-8ec8-e19730c248f1"
RULE = "https://icpmconference.org/2019/icpm-2019/contests-challenges/bpi-challenge-2019/"
ALLOCATION = {"receipt_first": 9, "invoice_first_permitted": 1, "two_way": 1, "consignment": 1}

# An allowlist of process activities, never source free text or actors.
ACTIVITIES = {
    "Create Purchase Order Item": "item_created",
    "Record Goods Receipt": "goods_receipt",
    "Cancel Goods Receipt": "receipt_reversal",
    "Record Invoice Receipt": "invoice_record",
    "Cancel Invoice Receipt": "invoice_reversal",
    "Record Subsequent Invoice Receipt": "subsequent_record",
    "Record Service Entry Sheet": "service_record",
    "Clear Invoice": "clearing_record",
    "Remove Payment Block": "block_removed",
    "Set Payment Block": "block_set",
    "Change Price": "price_change",
    "Change Quantity": "quantity_change",
    "Delete Purchase Order Item": "item_deleted",
    "Reactivate Purchase Order Item": "item_reopened",
}


def policy(goods: str, gr_based: str, consignment: str) -> str:
    return {
        ("yes", "yes", "no"): "receipt_first",
        ("yes", "no", "no"): "invoice_first_permitted",
        ("no", "no", "no"): "two_way",
        ("yes", "no", "yes"): "consignment",
    }.get((goods, gr_based, consignment), "unknown")


def normalized_time(value: str) -> str:
    # fromisoformat silently rolls excess offset minutes into hours and drops
    # submicrosecond precision. Either could create an invented order or tie.
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:?[0-5]\d)", value, re.ASCII):
        return ""
    try:
        dt = datetime.fromisoformat(value)
        if not dt.tzinfo or value.endswith(("-00:00", "-0000")):
            return ""
        return dt.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
    except (ValueError, OverflowError):
        return ""


def csv_digest(text: str) -> str:
    # The raw receipt always has a byte digest too. Only CRLF vs LF may
    # differ between a Windows checkout and the browser text area.
    return hashlib.sha256(text.replace("\r\n", "\n").encode()).hexdigest()


def _order(category, coverage, events):
    """Compare postings only. Never select the first of several possible pairs."""
    if category == "consignment":
        return "not_applicable", "separate_process", "Which separate consignment record covers settlement?"
    if category == "two_way":
        return "not_applicable", "no_receipt_needed", "Which item and invoice values should be compared instead?"
    if category == "unknown":
        return "unknown", "policy", "Which matching rule applied to this line on this date?"
    receipts = [e for e in events if e["activity"] == "goods_receipt"]
    invoices = [e for e in events if e["activity"] in ("invoice_record", "subsequent_record")]
    if any(e["activity"] in ("receipt_reversal", "invoice_reversal") for e in events):
        return "ambiguous", "reversal", "Which original posting did the reversal undo, and which replaced it?"
    if len(receipts) > 1 or len(invoices) > 1:
        postings = [(e["activity"], e["at"]) for e in receipts + invoices]
        if len(postings) > len(set(postings)):
            return "ambiguous", "possible_duplicate", "Do the same-time postings have distinct source document references?"
        return "ambiguous", "multiple", "Which quantities and document references connect the partial postings?"
    if not invoices or not receipts:
        if coverage == "censored":
            return "not_yet_observable", "censored", "Does a later extract include the missing posting?"
        return "missing", "not_recorded", "What dates did the extract cover, and was the other posting recorded elsewhere?"
    goods, invoice = receipts[0]["at"], invoices[0]["at"]
    if not goods or not invoice:
        return "unknown", "clock", "Can the source supply each posting time and UTC offset?"
    if goods == invoice:
        return "tied", "same_instant", "Is there a source sequence number within this timestamp?"
    if goods > invoice:
        if category == "invoice_first_permitted":
            return "after", "permitted", "Was the earlier invoice posting blocked pending quantity and value checks?"
        return "after", "check_order", "Which receipt and invoice belong together, and was either back-posted?"
    return "before", "posted", "Do the two postings refer to the same quantities and document?"


def summarize(parsed, text: str) -> dict:
    """Only the pinned derivative can display the attribution as observed data."""
    digest = csv_digest(text)
    basis = "public" if digest == PUBLIC_SHA else "synthetic"
    groups = defaultdict(list)
    if not 1 <= len(parsed) <= 10_000:
        raise ValueError("unbounded ledger")
    for row in parsed:
        raw = row.raw
        if (raw["basis"] != basis or row.disposition != "eligible"
                or not re.fullmatch(r"line-(0[1-9]|1[0-2])", raw["purchase_line"])
                or not re.fullmatch(r"[1-9][0-9]{0,5}", raw["trace"])
                or raw["coverage"] not in {"complete", "censored", "unknown"}
                or any(raw[k] not in {"yes", "no", "unknown"} for k in ("goods_receipt", "gr_based", "consignment"))
                or raw["activity"] not in ACTIVITIES.values() and not re.fullmatch(r"other_[a-f0-9]{12}", raw["activity"])
                or raw["at"] and (not row.timestamp or raw["at"] != normalized_time(raw["at"]))):
            raise ValueError("unexpected row or unverified public file")
        groups[row.key].append(row)
    lines = []
    last_trace = 0
    record = 0
    for i, (key, rows) in enumerate(groups.items(), 1):
        first = rows[0].raw
        if key != f"line-{i:02}" or int(first["trace"]) <= last_trace:
            raise ValueError("trace order")
        last_trace = int(first["trace"])
        category = policy(first["goods_receipt"], first["gr_based"], first["consignment"])
        frequencies = Counter(row.raw["at"] for row in rows if row.raw["at"])
        events = []
        for j, row in enumerate(rows, 1):
            record += 1
            raw = row.raw
            if (row.ordinal != record or raw["event_no"] != str(j) or raw["event_count"] != str(len(rows))
                    or any(raw[k] != first[k] for k in ("trace", "goods_receipt", "gr_based", "consignment", "coverage"))):
                raise ValueError("discontinuous event sequence or inconsistent policy")
            events.append({
                "row": row.line, "ordinal": j, "at": raw["at"] or None, "tied": frequencies[raw["at"]] > 1,
                "activity": "other" if raw["activity"].startswith("other_") else raw["activity"],
            })
        relation, reason, question = _order(category, first["coverage"], events)
        lines.append({
            "ordinal": i, "trace": last_trace, "policy": category, "coverage": first["coverage"],
            "relation": relation, "reason": reason, "question": question, "events": events,
        })
    if len(lines) != sum(ALLOCATION.values()):
        raise ValueError("expected all twelve lines")
    return {"basis": basis, "doi": DOI if basis == "public" else None, "rule": RULE,
            "csv_sha256_lf": digest, "event_count": record, "lines": lines}
