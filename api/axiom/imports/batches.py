"""Preview and confirm an import as one bounded, replayable batch.

A preview writes nothing. A confirmation stores the raw file as one immutable
source version and one receipt in a single transaction; the same file with the
same mapping returns that receipt again instead of importing twice. Rows that
could not be normalized stay quarantined with their row numbers.

DATA-1 depth (W7a): the receipt carries the same facts the preview showed -
the source version and digest, the mapping version, the effective grain, the
primary disposition of every record, the per-use flags, duplicate/late/
ambiguous/unknown rows, cancellation links and the named monetary policy - and
a reconciliation proves that the preview's counts, the committed receipt and
the stored trace describe the same file.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from datetime import datetime, timezone
from uuid import uuid4

from ..errors import ApiProblem
from . import capacity as capacity_module
from .csv_reader import CsvProblem, read_csv
from .events import events_from
from .mapping import Mapping, MappingProblem, monetary_policy, preview as normalise
from . import projection as projection_module
from .rows import (
    AMBIGUOUS,
    CANCELLATION,
    DUPLICATE,
    ELIGIBLE,
    LATE,
    QUARANTINED,
    UNKNOWN,
    parse_rows,
)

MAX_RECEIPT_ROWS = 100


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _require_blueprint(db, blueprint_id: str) -> None:
    with db.connection() as connection:
        row = connection.execute(
            "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
        ).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "That blueprint does not exist.")


def _read_preview(db, blueprint_id: str, text: str, mapping: Mapping):
    """Parse once. The preview and the event trace read this same result."""
    _require_blueprint(db, blueprint_id)
    tracker = capacity_module.CapacityTracker(
        columns=0, file_digest=hashlib.sha256(text.encode("utf-8")).hexdigest()
    )
    tracker.byte_length = len(text.encode("utf-8"))
    try:
        header, rows = read_csv(text, mapping.delimiter)
        tracker = capacity_module.CapacityTracker(
            len(header), file_digest=hashlib.sha256(text.encode("utf-8")).hexdigest()
        )
        tracker.byte_length = len(text.encode("utf-8"))
        parsed = parse_rows(
            header,
            rows,
            mapping,
            file_digest=tracker.file_digest,
            capacity=tracker,
        )
        result = normalise(
            header,
            rows,
            mapping,
            tracker.file_digest or "",
            parsed=parsed,
            capacity=tracker,
        )
    except capacity_module.CapacityProblem as error:
        raise ApiProblem(
            413,
            "import_capacity_exceeded",
            str(error),
            error.details,
        ) from error
    except (CsvProblem, MappingProblem) as error:
        raise ApiProblem(422, "invalid_import", str(error)) from error
    except ValueError as error:
        raise ApiProblem(422, "invalid_import", f"The mapping cannot read this file: {error}") from error
    return result, parsed, header


def preview_import(db, blueprint_id: str, text: str, mapping: Mapping) -> dict:
    result, _, _ = _read_preview(db, blueprint_id, text, mapping)
    payload = result.to_dict()
    payload["preview_fingerprint"] = result.fingerprint
    return payload


def _receipt(row, depth: dict | None = None, projection: dict | None = None) -> dict:
    receipt = {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "fingerprint": row["fingerprint"],
        "mapping": json.loads(row["mapping_json"]),
        "source_id": row["source_id"],
        "status": row["status"],
        "created_at": row["created_at"],
        "totals": {
            "rows": row["rows_total"],
            "imported": row["rows_imported"],
            "excluded": row["rows_excluded"],
            "quarantined": row["rows_quarantined"],
        },
        # Stored at commit from the full header, never re-derived from a partial
        # map: the resolved scope is what the source row actually carries.
        "share_scope": row["share_scope"],
        "column_scopes": json.loads(row["mapping_json"]).get("column_scopes") or {},
        "cohort": {
            "cases": row["cases"],
            "units": row["units"],
            "value_minor": row["value_minor"],
            "currency": row["currency"],
            "price_exponent": row["price_exponent"],
        },
        # DATA-1: the source currency is visible on every receipt, and the
        # monetary policy travels with it.
        "source_currency": row["currency"],
        "monetary": monetary_policy(row["currency"]),
    }
    receipt["depth"] = depth
    # DATA-2: the shareable projection of a mixed-scope file (null when the whole file is
    # cleared, or when no column was).
    receipt["projection"] = projection
    return receipt


def _projection_of(db, row) -> dict | None:
    with db.connection() as connection:
        return projection_module.projection_for(connection, row["source_id"])


def mapping_digest(mapping: Mapping) -> str:
    """A stable digest of the mapping alone (the file is bound by the stage's sha256)."""
    return mapping.version()


def mapping_differences(recorded: dict, mapping: Mapping) -> list[str]:
    """Name the fields on which a recorded mapping and a new one disagree."""
    new = asdict(mapping)
    return sorted(
        f"{name}: {recorded.get(name)!r} -> {new.get(name)!r}"
        for name in set(recorded) | set(new)
        if recorded.get(name) != new.get(name)
    )


def _link_stage(connection, stage_id: str, import_id: str, digest: str) -> None:
    """Finalize the stage in the SAME transaction as the import it produced.

    Called with the import's write connection, so the stage-to-receipt link and
    the import commit or roll back together: no crash can leave a committed
    import with an unlinked stage (handbook DATA-2). A competing commit that
    already linked this stage to the same import is a convergence, not an error.
    """
    changed = connection.execute(
        """UPDATE import_staging SET state='committed', receipt_import_id=?,
                                    mapping_digest=?, claim=NULL, updated_at=?
           WHERE id=? AND state IN ('staged','previewed')""",
        (import_id, digest, _now(), stage_id),
    ).rowcount
    if changed == 1:
        return
    latest = connection.execute(
        "SELECT state, receipt_import_id, mapping_digest FROM import_staging WHERE id=?",
        (stage_id,),
    ).fetchone()
    if (
        latest is not None
        and latest["state"] == "committed"
        and latest["receipt_import_id"] == import_id
        and latest["mapping_digest"] == digest
    ):
        return
    if latest is not None and latest["state"] == "cancelled":
        raise ApiProblem(409, "cancelled", "That staged import was cancelled.")
    raise ApiProblem(
        409,
        "stage_conflict",
        "That stage was finalized by a different import; read its receipt from the import list.",
    )


def commit_import(
    db,
    blueprint_id: str,
    text: str,
    mapping: Mapping,
    preview_fingerprint: str,
    *,
    stage_id: str | None = None,
) -> dict:
    normalised, parsed, header = _read_preview(db, blueprint_id, text, mapping)
    preview = normalised.to_dict()
    preview["preview_fingerprint"] = normalised.fingerprint
    if preview["preview_fingerprint"] != preview_fingerprint:
        raise ApiProblem(
            409,
            "preview_changed",
            "The file or mapping changed since that preview. Preview again before accepting.",
        )
    # R5-2: previewing a file with nothing eligible is allowed (it explains why);
    # accepting one is not, because it would store a receipt for an empty cohort.
    if int(preview["totals"]["imported"]) == 0:
        raise ApiProblem(
            422,
            "no_eligible_cases",
            "No row in this file is financially eligible, so there is nothing to accept. "
            "Read the problems in the preview, fix the file or the mapping, then preview again.",
            {
                "quarantined": preview["totals"]["quarantined"],
                "excluded": preview["totals"]["excluded"],
                "cancellations": preview["totals"]["cancellations"],
            },
        )
    fingerprint = preview["fingerprint"]
    with db.write() as connection:
        existing = connection.execute(
            "SELECT * FROM imports WHERE blueprint_id=? AND fingerprint=?",
            (blueprint_id, fingerprint),
        ).fetchone()
        if existing is not None:
            if stage_id is not None:
                _link_stage(connection, stage_id, existing["id"], mapping_digest(mapping))
            return {
                **_receipt(existing, _depth(db, existing), _projection_of(db, existing)),
                "replayed": True,
            }
        import_id = f"imp_{uuid4().hex[:12]}"
        source_id = f"src_{uuid4().hex[:12]}"
        source_key = f"import_{fingerprint[:12]}"
        text_digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        connection.execute(
            """INSERT INTO sources(id,blueprint_id,source_key,version,title,author,source_type,
                                   captured_at,as_of,url,source_text,sha256,share_scope)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                source_id,
                blueprint_id,
                source_key,
                1,
                f"Imported file ({import_id})",
                None,
                "csv",
                _now(),
                None,
                None,
                text,
                text_digest,
                mapping.share_scope(header),
            ),
        )
        # DATA-2: a mixed-scope file keeps its raw bytes private; the reviewed columns are
        # cut into their own shareable source, linked to this exact version, in this same
        # transaction so no crash leaves a raw file without the projection it declared.
        if projection_module.needs_projection(mapping, header):
            columns = projection_module.reviewed_columns(mapping, header)
            _, source_rows = read_csv(text, mapping.delimiter)
            projected_text = projection_module.projection_csv(source_rows, columns)
            connection.execute(
                """INSERT INTO sources(id,blueprint_id,source_key,version,title,author,source_type,
                                       captured_at,as_of,url,source_text,sha256,share_scope)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    f"src_{uuid4().hex[:12]}",
                    blueprint_id,
                    projection_module.projection_key(source_id),
                    1,
                    f"Shareable projection of {import_id}: {', '.join(columns)}",
                    None,
                    projection_module.PROJECTION_TYPE,
                    _now(),
                    None,
                    projection_module.source_link(source_id, 1, text_digest, header),
                    projected_text,
                    hashlib.sha256(projected_text.encode("utf-8")).hexdigest(),
                    "shareable",
                ),
            )
        totals = preview["totals"]
        cohort = preview["cohort"]
        connection.execute(
            """INSERT INTO imports(id,blueprint_id,fingerprint,mapping_json,source_id,status,
                                   rows_total,rows_imported,rows_excluded,rows_quarantined,
                                   cases,units,value_minor,currency,share_scope,price_exponent)
               VALUES(?,?,?,?,?, 'committed', ?,?,?,?,?,?,?,?,?,?)""",
            (
                import_id,
                blueprint_id,
                fingerprint,
                json.dumps({**asdict(mapping)}, sort_keys=True),
                source_id,
                totals["rows"],
                totals["imported"],
                totals["excluded"],
                totals["quarantined"],
                cohort["cases"],
                cohort["units"],
                cohort["value_minor"],
                cohort["currency"],
                mapping.share_scope(header),
                cohort["price_exponent"],
            ),
        )
        # The observed trace is written in the same transaction as the receipt:
        # handbook 5 step 7 needs the row locator behind a claim, and a commit
        # that records a cohort but no events cannot answer it.
        events = events_from(parsed, mapping)
        # The id of every event is decided BEFORE any row is written, so a
        # cancellation can link to an original that appears later in its own case
        # ordering (or in another case) rather than silently losing its link.
        event_ids: dict[int, str] = {
            event.record_ordinal: f"evt_{import_id}_{event.event_identity}"
            for event in events
            if event.record_ordinal is not None
        }
        for event in events:
            event_id = f"evt_{import_id}_{event.event_identity}"
            connection.execute(
                """INSERT OR IGNORE INTO case_events(id,blueprint_id,import_id,case_key,
                                                   event_identity,activity,recorded_at,lifecycle,
                                                   role,row_locator,ordering,parent_key,object_type,
                                                   disposition,purpose,amounts_usable,
                                                   line_start,line_end,record_ordinal,
                                                   recorded_instant)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    # Scoped to the import: two projects can import the same file,
                    # and an id hashed from the row alone collided across them, so
                    # INSERT OR IGNORE silently dropped the second project's trace.
                    event_id,
                    blueprint_id,
                    import_id,
                    event.case_key,
                    event.event_identity,
                    event.activity,
                    event.recorded_at,
                    event.lifecycle,
                    event.role,
                    event.row_locator,
                    # The stored vocabulary is the schema's four values; the
                    # richer parsed disposition is reconciled on read.
                    _stored_ordering(event.ordering),
                    event.parent_key,
                    event.object_type,
                    _stored_disposition(event.disposition),
                    event.purpose,
                    1 if event.amounts_usable else 0,
                    event.line_start,
                    event.line_end,
                    event.record_ordinal,
                    event.recorded_instant,
                ),
            )
            # DATA-3: the case is one object; a parent id and every declared object
            # column are others. The event is counted once even when it names
            # several objects (one shipment handling cost at shipment grain).
            objects: list[tuple[str, str, str]] = [("case", event.case_key, "involves")]
            for object_type, object_key in event.objects:
                if object_key and (object_type, object_key) != ("case", event.case_key):
                    objects.append((object_type, object_key, "involves"))
            if event.parent_key:
                objects.append(("parent", event.parent_key, "child_of"))
            seen: set[tuple[str, str]] = set()
            for object_type, object_key, relationship in objects:
                if (object_type, object_key) in seen:
                    continue
                seen.add((object_type, object_key))
                connection.execute(
                    """INSERT OR IGNORE INTO event_objects(
                         event_id, import_id, object_type, object_key, relationship)
                       VALUES(?,?,?,?,?)""",
                    (event_id, import_id, object_type, object_key, relationship),
                )
            # DATA-1: a reversal names the event it reverses, in the same link
            # table and the same transaction. The status itself is re-derived
            # from the source on read (no extra schema).
            if (
                event.cancellation_status == "reversal"
                and event.cancellation_of is not None
                and event.cancellation_of in event_ids
            ):
                connection.execute(
                    """INSERT OR IGNORE INTO event_objects(
                         event_id, import_id, object_type, object_key, relationship)
                       VALUES(?,?,?,?,?)""",
                    (
                        event_id,
                        import_id,
                        "cancellation_of",
                        event_ids[event.cancellation_of],
                        "reverses",
                    ),
                )
        if stage_id is not None:
            _link_stage(connection, stage_id, import_id, mapping_digest(mapping))
        row = connection.execute("SELECT * FROM imports WHERE id=?", (import_id,)).fetchone()
    depth = _depth(db, row, parsed=parsed, normalised=normalised, header=header)
    return {
        **_receipt(row, depth, _projection_of(db, row)),
        "replayed": False,
        "warnings": preview["warnings"],
        "problems": preview["problems"][:20],
    }


def _stored_ordering(ordering: str) -> str:
    """case_events.ordering is constrained to known/tie/unknown by the schema.

    A wall-clock ordering is relative order the file records; the trace names the
    basis (zoned vs wall clock) when it is read, so the stored value keeps the
    three-value vocabulary the schema allows.
    """
    return "known" if ordering == "wall_clock" else ordering


def _stored_disposition(disposition: str) -> str:
    """The four-value projection case_events can store (schema 015)."""
    from .rows import STORED_DISPOSITION

    return STORED_DISPOSITION[disposition]


def _reconciliation(connection, row, parsed, normalised, mapping: Mapping) -> dict:
    """Compare preview counts, the committed receipt and the stored trace.

    The same parse produced the preview and the receipt; this reads the stored
    events back and proves the three descriptions agree, or names exactly where
    they do not.
    """
    events = events_from(parsed, mapping)
    stored_events = connection.execute(
        """SELECT disposition, amounts_usable, COUNT(*) AS n
           FROM case_events WHERE import_id=?
           GROUP BY disposition, amounts_usable""",
        (row["id"],),
    ).fetchall()
    stored_total = sum(entry["n"] for entry in stored_events)
    stored_by = {
        (entry["disposition"], int(entry["amounts_usable"])): entry["n"]
        for entry in stored_events
    }
    eligible_events = sum(1 for event in events if event.disposition in {ELIGIBLE, LATE})
    grouped_events = sum(
        1 for event in events if event.disposition in {QUARANTINED, AMBIGUOUS}
    )
    geometrically_stored = {
        ("eligible", 1): eligible_events,
        ("quarantined", 0): grouped_events,
        ("cancellation", 0): sum(
            1 for event in events if event.disposition == CANCELLATION
        ),
    }
    totals = normalised.totals
    checks = [
        _check("records_parsed", len(parsed), totals["records"]),
        _check("records_stored", totals["records"], row["rows_total"]),
        _check("rows_imported", totals["imported"], row["rows_imported"]),
        _check("rows_excluded", totals["excluded"], row["rows_excluded"]),
        _check("rows_quarantined", totals["quarantined"], row["rows_quarantined"]),
        _check(
            "dispositions_sum_to_records",
            sum(normalised.dispositions.values()),
            totals["records"],
        ),
        _check("trace_events", len(events), stored_total),
        _check(
            "trace_event_projection",
            sum(geometrically_stored.values()),
            stored_total,
        ),
        _check(
            "trace_eligible_events",
            geometrically_stored[("eligible", 1)],
            stored_by.get(("eligible", 1), 0),
        ),
        _check(
            "trace_trace_only_events",
            geometrically_stored[("quarantined", 0)],
            stored_by.get(("quarantined", 0), 0),
        ),
        _check(
            "trace_cancellation_events",
            geometrically_stored[("cancellation", 0)],
            stored_by.get(("cancellation", 0), 0),
        ),
        _check("cohort_units", normalised.cohort["units"], row["units"]),
        _check("cohort_value_minor", normalised.cohort["value_minor"], row["value_minor"]),
        _check("currency", mapping.currency, row["currency"]),
    ]
    return {
        "ok": all(check["ok"] for check in checks),
        "checks": checks,
        "differences": [
            f"{check['name']}: expected {check['expected']!r}, read {check['actual']!r}"
            for check in checks
            if not check["ok"]
        ],
        "trace_events": stored_total,
        "events_by_disposition": {
            "eligible": stored_by.get(("eligible", 1), 0),
            "quarantined": stored_by.get(("quarantined", 0), 0),
            "cancellation": stored_by.get(("cancellation", 0), 0),
        },
        "basis": "The immutable source re-parsed with the recorded mapping, beside the stored trace.",
    }


def _check(name: str, expected, actual) -> dict:
    return {"name": name, "expected": expected, "actual": actual, "ok": expected == actual}


def _depth(
    db,
    row,
    *,
    parsed=None,
    normalised=None,
    header=None,
) -> dict | None:
    """The full parsed-row depth behind one receipt, or None when unreadable."""
    with db.connection() as connection:
        source = connection.execute(
            "SELECT * FROM sources WHERE id=?", (row["source_id"],)
        ).fetchone()
    if source is None or source["source_text"] is None:
        return None
    try:
        mapping = Mapping.from_mapping_json(json.loads(row["mapping_json"]))
        text = source["source_text"]
        if parsed is None or header is None:
            header, rows = read_csv(text, mapping.delimiter)
            tracker = capacity_module.CapacityTracker(
                len(header),
                file_digest=hashlib.sha256(text.encode("utf-8")).hexdigest(),
            )
            tracker.byte_length = len(text.encode("utf-8"))
            parsed = parse_rows(
                header,
                rows,
                mapping,
                file_digest=tracker.file_digest,
                capacity=tracker,
                price_exponent=row["price_exponent"],
            )
            normalised = normalise(
                header,
                rows,
                mapping,
                tracker.file_digest or "",
                parsed=parsed,
                source_version=source["version"],
                capacity=tracker,
            )
    except (CsvProblem, MappingProblem, ValueError):
        return None
    with db.connection() as connection:
        events = connection.execute(
            "SELECT id, record_ordinal, disposition, purpose FROM case_events WHERE import_id=?",
            (row["id"],),
        ).fetchall()
        reconciliation = _reconciliation(connection, row, parsed, normalised, mapping)
    payload = normalised.to_dict()
    payload["preview_fingerprint"] = normalised.fingerprint
    # DATA-1: the receipt's own rows name the event the trace stored for them, so
    # the committed facts and the trace are read as one representation.
    event_by_ordinal = {
        event["record_ordinal"]: event
        for event in events
        if event["record_ordinal"] is not None
    }
    receipt_rows = []
    for fact in payload["rows"][:MAX_RECEIPT_ROWS]:
        event = event_by_ordinal.get(fact["ordinal"])
        receipt_rows.append(
            {
                **fact,
                "event": (
                    None
                    if event is None
                    else {
                        "id": event["id"],
                        "stored_disposition": event["disposition"],
                        "purpose": event["purpose"],
                    }
                ),
            }
        )
    payload["rows"] = receipt_rows
    payload["reconciliation"] = reconciliation
    payload["source"] = {
        **(payload.get("source") or {}),
        "id": source["id"],
        "title": source["title"],
        "captured_at": source["captured_at"],
        "version": source["version"],
    }
    return payload


def import_rows(
    db,
    blueprint_id: str,
    import_id: str,
    *,
    case_key: str | None = None,
    limit: int = 200,
    offset: int = 0,
) -> dict:
    """The parsed rows behind one committed receipt, in the file's own order.

    DATA-1: this is the SAME representation the preview showed and the receipt
    stores - primary disposition, per-use flags, raw and normalized values, the
    record ordinal and physical line range, the source version and the mapping
    version - re-parsed from the immutable source. Each row also names the event
    the trace stored for it, so the row reader and the trace cannot drift.
    """
    with db.connection() as connection:
        row = connection.execute(
            "SELECT * FROM imports WHERE id=? AND blueprint_id=?", (import_id, blueprint_id)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That import does not exist on this project.")
        source = connection.execute(
            "SELECT * FROM sources WHERE id=?", (row["source_id"],)
        ).fetchone()
        events = connection.execute(
            "SELECT id, record_ordinal, disposition, purpose FROM case_events WHERE import_id=?",
            (import_id,),
        ).fetchall()
    if source is None or source["source_text"] is None:
        raise ApiProblem(
            409,
            "source_missing",
            "The immutable source for that import is no longer readable.",
        )
    mapping = Mapping.from_mapping_json(json.loads(row["mapping_json"]))
    text = source["source_text"]
    try:
        header, records = read_csv(text, mapping.delimiter)
        tracker = capacity_module.CapacityTracker(
            len(header), file_digest=hashlib.sha256(text.encode("utf-8")).hexdigest()
        )
        tracker.byte_length = len(text.encode("utf-8"))
        parsed = parse_rows(
            header,
            records,
            mapping,
            file_digest=tracker.file_digest,
            capacity=tracker,
            price_exponent=row["price_exponent"],
        )
        normalised = normalise(
            header,
            records,
            mapping,
            tracker.file_digest or "",
            parsed=parsed,
            source_version=source["version"],
            capacity=tracker,
        )
    except (CsvProblem, MappingProblem, capacity_module.CapacityProblem) as error:
        raise ApiProblem(422, "invalid_import", str(error)) from error
    event_by_ordinal = {
        event["record_ordinal"]: event for event in events if event["record_ordinal"] is not None
    }
    selected = [item for item in parsed if case_key is None or item.key == case_key]
    page = selected[offset : offset + max(1, min(limit, 1000))]
    from .rows import row_fact

    facts = []
    for item in page:
        fact = row_fact(item)
        event = event_by_ordinal.get(item.ordinal)
        fact["event"] = (
            None
            if event is None
            else {
                "id": event["id"],
                "stored_disposition": event["disposition"],
                "purpose": event["purpose"],
            }
        )
        facts.append(fact)
    with db.connection() as connection:
        reconciliation = _reconciliation(connection, row, parsed, normalised, mapping)
    return {
        "import_id": import_id,
        "blueprint_id": blueprint_id,
        "source": {
            "id": source["id"],
            "version": source["version"],
            "digest": tracker.file_digest,
            "title": source["title"],
            "captured_at": source["captured_at"],
        },
        "mapping_version": mapping.version(),
        "currency": mapping.currency,
        "monetary": monetary_policy(mapping.currency),
        "grain": {"column": mapping.effective_grain, "declared": bool(mapping.grain)},
        "dispositions": normalised.dispositions,
        "totals": normalised.totals,
        "cohort": {**normalised.cohort, "price_exponent": row["price_exponent"]},
        "cancellations": normalised.cancellations,
        "capacity": tracker.report(),
        "reconciliation": reconciliation,
        "rows": facts,
        "row_count": len(selected),
        "offset": offset,
        "limit": max(1, min(limit, 1000)),
        "case_key": case_key,
    }


def import_receipt(db, import_id: str) -> dict | None:
    """The receipt for one recorded import, with its parsed-row depth."""
    with db.connection() as connection:
        row = connection.execute("SELECT * FROM imports WHERE id=?", (import_id,)).fetchone()
    return _receipt(row, _depth(db, row)) if row is not None else None


def list_imports(db, blueprint_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM imports WHERE blueprint_id=? ORDER BY rowid DESC", (blueprint_id,)
        ).fetchall()
    return {"items": [_receipt(row, None, _projection_of(db, row)) for row in rows]}


def get_import_detail(db, blueprint_id: str, import_id: str) -> dict:
    """One receipt beside the file it came from.

    Handbook section 5 step 7: "Expose the four row locators, scope and missing
    cases ... A reviewer can reopen a source or row behind a claim." The stored
    source text is the same immutable version the import froze, so the rows a
    case came from can be read again without a second copy of the file.
    """
    with db.connection() as connection:
        row = connection.execute(
            "SELECT * FROM imports WHERE id=? AND blueprint_id=?", (import_id, blueprint_id)
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That import does not exist on this project.")
        source = connection.execute(
            "SELECT * FROM sources WHERE id=?", (row["source_id"],)
        ).fetchone()
    detail = _receipt(row, _depth(db, row), _projection_of(db, row))
    detail["source"] = (
        None
        if source is None
        else {
            "id": source["id"],
            "title": source["title"],
            "share_scope": source["share_scope"],
            "text": source["source_text"],
            "captured_at": source["captured_at"],
            "version": source["version"],
        }
    )
    return detail


__all__ = [
    "preview_import",
    "commit_import",
    "list_imports",
    "get_import_detail",
    "import_receipt",
    "import_rows",
    "digest_of",
    "mapping_digest",
    "mapping_differences",
]


def digest_of(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
