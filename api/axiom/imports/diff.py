"""Preview what a second export from the same company changed (DATA-2, W7a).

A refresh is a dry run: additions, corrections and exclusions are reported
against the last committed export and NOTHING is written. The comparison is
keyed on the row's own identity (case, activity, recorded time and the objects it
names), so a line that merely moved down the file is not an addition, and a row
whose amounts or actor changed is a correction rather than a remove plus an add.
"""

from __future__ import annotations

import hashlib
import json

from ..errors import ApiProblem
from . import capacity as capacity_module
from .csv_reader import CsvProblem, read_csv
from .mapping import Mapping, MappingProblem, monetary_policy
from .rows import default_price_exponent, parse_rows

MAX_CHANGES = 50


def _parse(text: str, mapping: Mapping, price_exponent: int | None = None):
    """One deliberate parse per file, under that file's own mapping."""
    header, rows = read_csv(text, mapping.delimiter)
    tracker = capacity_module.CapacityTracker(
        len(header), file_digest=hashlib.sha256(text.encode("utf-8")).hexdigest()
    )
    tracker.byte_length = len(text.encode("utf-8"))
    parsed = parse_rows(
        header, rows, mapping, file_digest=tracker.file_digest, capacity=tracker, price_exponent=price_exponent
    )
    return header, rows, parsed


def _identity_of(item, mapping: Mapping) -> tuple:
    raw_time = (item.raw.get(mapping.timestamp) or "").strip() if mapping.timestamp else ""
    return (
        item.key or "",
        item.activity or "",
        raw_time,
        tuple(sorted(item.event_objects)),
    )


def _facts(item) -> tuple:
    """Only the row's own content decides whether it changed.

    Netting fields (cancellation_status, cancellation_units, reversal_units) are
    derived from the whole export, not written on this row. Adding a cancellation
    appends a row of its own and changes the original sale's derived
    reversal_units; comparing those here reported the unchanged sale as a
    correction with an empty field list and moved the correction counters. A
    cancellation the second export adds is an addition (its own identity is new);
    the sale's amount and actor are unchanged.
    """
    return (
        item.quantity,
        item.price_minor,
        item.role,
        item.disposition,
        tuple(sorted(item.raw.items())),
    )


def _changed_fields(before, after) -> list[str]:
    changes = []
    if before.quantity != after.quantity:
        changes.append("quantity")
    if before.price_minor != after.price_minor:
        changes.append("unit_price_minor")
    if before.role != after.role:
        changes.append("role")
    if before.activity != after.activity:
        changes.append("activity")
    if before.disposition != after.disposition:
        changes.append("disposition")
    if dict(before.raw) != dict(after.raw):
        raw_keys = sorted(
            key
            for key in set(before.raw) | set(after.raw)
            if before.raw.get(key) != after.raw.get(key)
        )
        changes.extend(f"raw:{key}" for key in raw_keys)
    return changes


def _row_brief(item, mapping: Mapping, *, changed: list[str] | None = None) -> dict:
    return {
        "case_key": item.key,
        "activity": item.activity,
        "locator": item.row_locator,
        "ordinal": item.ordinal,
        "disposition": item.disposition,
        "quantity": item.quantity,
        "unit_price_minor": item.price_minor,
        "role": item.role,
        "objects": [{"object_type": kind, "object_key": key} for kind, key in item.event_objects],
        "changed": changed or [],
    }


def second_export_changes(
    db,
    blueprint_id: str,
    text: str,
    mapping: Mapping | None = None,
    import_id: str | None = None,
) -> dict:
    """Dry-run diff of a new export against one committed export of this project."""
    with db.connection() as connection:
        if import_id is None:
            row = connection.execute(
                "SELECT * FROM imports WHERE blueprint_id=? ORDER BY rowid DESC LIMIT 1",
                (blueprint_id,),
            ).fetchone()
        else:
            row = connection.execute(
                "SELECT * FROM imports WHERE blueprint_id=? AND id=?",
                (blueprint_id, import_id),
            ).fetchone()
        if row is None:
            raise ApiProblem(
                404,
                "no_baseline_import",
                "There is no committed export to compare against yet. Preview and accept the "
                "first export, then preview the changes in the next one.",
            )
        source = connection.execute(
            "SELECT * FROM sources WHERE id=?", (row["source_id"],)
        ).fetchone()
    if source is None or source["source_text"] is None:
        raise ApiProblem(
            409,
            "baseline_source_missing",
            "The committed export's source is no longer readable, so changes cannot be compared.",
        )
    stored_mapping = Mapping.from_mapping_json(json.loads(row["mapping_json"]))
    current_mapping = mapping or stored_mapping
    warnings: list[str] = []
    if current_mapping.version() != stored_mapping.version():
        warnings.append(
            "The mapping differs from the one the committed export used; row identity may have "
            "moved, so read a corrected row as much as an added or removed one."
        )
    if current_mapping.currency != stored_mapping.currency:
        warnings.append("The currency differs between the two exports; amounts are not compared.")
    new_digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    baseline_digest = hashlib.sha256(source["source_text"].encode("utf-8")).hexdigest()
    try:
        stored_exponent = row["price_exponent"]
        # The same currency is compared at the stored scale, so a legacy import is not read as changed.
        same_currency = current_mapping.currency == stored_mapping.currency
        _, _, before = _parse(source["source_text"], stored_mapping, stored_exponent)
        _, _, after = _parse(text, current_mapping, stored_exponent if same_currency else None)
    except (CsvProblem, MappingProblem, capacity_module.CapacityProblem) as error:
        raise ApiProblem(422, "invalid_import", str(error)) from error

    before_keyed = [item for item in before if item.key and not _ragged(item)]
    after_keyed = [item for item in after if item.key and not _ragged(item)]
    before_unkeyed = sum(1 for item in before if not item.key)
    after_unkeyed = sum(1 for item in after if not item.key)

    before_groups: dict[tuple, list] = {}
    for item in before_keyed:
        before_groups.setdefault(_identity_of(item, stored_mapping), []).append(item)
    after_groups: dict[tuple, list] = {}
    for item in after_keyed:
        after_groups.setdefault(_identity_of(item, current_mapping), []).append(item)

    added: list[dict] = []
    removed: list[dict] = []
    corrected: list[dict] = []
    unchanged = 0
    added_value = removed_value = 0
    corrected_before_value = corrected_after_value = 0
    for identity in sorted(set(before_groups) | set(after_groups)):
        previous = list(before_groups.get(identity, []))
        current = list(after_groups.get(identity, []))
        paired = min(len(previous), len(current))
        for index in range(paired):
            old, new = previous[index], current[index]
            if _facts(old) == _facts(new):
                unchanged += 1
                continue
            corrected_before_value += _row_value(old)
            corrected_after_value += _row_value(new)
            changed = _changed_fields(old, new)
            corrected.append(
                {
                    "identity": list(identity),
                    "before": _row_brief(old, stored_mapping, changed=changed),
                    "after": _row_brief(new, current_mapping, changed=changed),
                    "fields": changed,
                }
            )
        for old in previous[paired:]:
            removed_value += _row_value(old)
            removed.append({"identity": list(identity), "row": _row_brief(old, stored_mapping)})
        for new in current[paired:]:
            added_value += _row_value(new)
            added.append({"identity": list(identity), "row": _row_brief(new, current_mapping)})

    same_file = new_digest == baseline_digest
    if same_file:
        warnings.append("The bytes match the committed export: there is nothing new to read.")
    monetary = monetary_policy(current_mapping.currency)
    value_before = sum(_row_value(item) for item in before)
    value_after = sum(_row_value(item) for item in after)
    amount_delta = None
    if monetary["comparison_allowed"] and stored_mapping.currency == current_mapping.currency:
        # The cohort movement is after minus before: an authorised correction of
        # +100 ADDS 100, it does not subtract it. The source components are
        # published so a reviewer can re-add them: added + corrected change -
        # removed. A cancellation that nets against an existing sale moves the
        # cohort without changing that sale's source fields; it is visible in
        # source_value_after and delta_minor, not as a source correction.
        amount_delta = value_after - value_before
    return {
        "committed": False,
        "writes": 0,
        "baseline": {
            "import_id": row["id"],
            "fingerprint": row["fingerprint"],
            "source_id": row["source_id"],
            "source_version": source["version"],
            "digest": baseline_digest,
            "mapping_version": stored_mapping.version(),
            "currency": stored_mapping.currency,
        },
        "candidate": {
            "digest": new_digest,
            "mapping_version": current_mapping.version(),
            "currency": current_mapping.currency,
        },
        "mapping_matches_stored": current_mapping.version() == stored_mapping.version(),
        "same_file": same_file,
        "summary": {
            "rows_before": len(before_keyed),
            "rows_after": len(after_keyed),
            "added": len(added),
            "removed": len(removed),
            "corrected": len(corrected),
            "unchanged": unchanged,
            "unkeyed_before": before_unkeyed,
            "unkeyed_after": after_unkeyed,
        },
        "added": added[:MAX_CHANGES],
        "removed": removed[:MAX_CHANGES],
        "corrected": corrected[:MAX_CHANGES],
        "truncated": any(
            len(items) > MAX_CHANGES for items in (added, removed, corrected)
        ),
        "money": {
            "currency": current_mapping.currency,
            "price_exponent": stored_exponent if same_currency else default_price_exponent(current_mapping.currency),
            # The components a reviewer can re-add: additions + the signed change
            # on corrected rows - exclusions = the cohort movement.
            "added_minor": added_value,
            "removed_minor": removed_value,
            "corrected_before_minor": corrected_before_value,
            "corrected_after_minor": corrected_after_value,
            "corrected_change_minor": corrected_after_value - corrected_before_value,
            "source_value_before_minor": value_before,
            "source_value_after_minor": value_after,
            "delta_minor": amount_delta,
            "comparison_allowed": monetary["comparison_allowed"],
            "reason": (
                None
                if amount_delta is not None
                else monetary["reason"]
                if not monetary["comparison_allowed"]
                else "The two exports declare different currencies."
            ),
            "policy": monetary["policy"],
        },
        "warnings": warnings,
        "basis": (
            "Both files parsed with one parsed-row representation; rows matched on case, activity, "
            "recorded time and declared objects. Nothing was written."
        ),
    }


def _row_value(item) -> int:
    """The money one parsed row contributes to the cohort, net of reversals.

    Only a financially usable row contributes; a cancellation's money is already
    netted out of the sale it reverses, so adding it again would double-count.
    """
    if not item.finances:
        return 0
    units = (item.quantity or 0) - item.reversal_units
    return units * (item.price_minor or 0)


def _ragged(item) -> bool:
    return "extra_columns" in item.reasons or "missing_columns" in item.reasons


__all__ = ["second_export_changes"]
