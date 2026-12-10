"""Preview and confirm an import as one bounded, replayable batch.

A preview writes nothing. A confirmation stores the raw file as one immutable
source version and one receipt in a single transaction; the same file with the
same mapping returns that receipt again instead of importing twice. Rows that
could not be normalized stay quarantined with their row numbers.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from datetime import datetime, timezone
from uuid import uuid4

from ..errors import ApiProblem
from .csv_reader import CsvProblem, read_csv
from .events import events_from
from .mapping import Mapping, MappingProblem, preview as normalise
from .rows import parse_rows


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
    try:
        header, rows = read_csv(text, mapping.delimiter)
        parsed = parse_rows(header, rows, mapping)
        result = normalise(
            header,
            rows,
            mapping,
            hashlib.sha256(text.encode("utf-8")).hexdigest(),
            parsed=parsed,
        )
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


def _receipt(row) -> dict:
    return {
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
        },
    }


def mapping_digest(mapping: Mapping) -> str:
    """A stable digest of the mapping alone (the file is bound by the stage's sha256)."""
    return hashlib.sha256(
        json.dumps(asdict(mapping), sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()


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
            return {**_receipt(existing), "replayed": True}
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
        totals = preview["totals"]
        cohort = preview["cohort"]
        connection.execute(
            """INSERT INTO imports(id,blueprint_id,fingerprint,mapping_json,source_id,status,
                                   rows_total,rows_imported,rows_excluded,rows_quarantined,
                                   cases,units,value_minor,currency,share_scope)
               VALUES(?,?,?,?,?, 'committed', ?,?,?,?,?,?,?,?,?)""",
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
            ),
        )
        # The observed trace is written in the same transaction as the receipt:
        # handbook 5 step 7 needs the row locator behind a claim, and a commit
        # that records a cohort but no events cannot answer it.
        for event in events_from(parsed, mapping):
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
                    f"evt_{import_id}_{event.event_identity}",
                    blueprint_id,
                    import_id,
                    event.case_key,
                    event.event_identity,
                    event.activity,
                    event.recorded_at,
                    event.lifecycle,
                    event.role,
                    event.row_locator,
                    event.ordering,
                    event.parent_key,
                    event.object_type,
                    event.disposition,
                    event.purpose,
                    1 if event.amounts_usable else 0,
                    event.line_start,
                    event.line_end,
                    event.record_ordinal,
                    event.recorded_instant,
                ),
            )
            event_id = f"evt_{import_id}_{event.event_identity}"
            # DATA-3: the case is one object; a parent id is a second. The event
            # is counted once even when it names several objects.
            objects = [("case", event.case_key, "involves")]
            if event.parent_key:
                objects.append(("parent", event.parent_key, "child_of"))
            for object_type, object_key, relationship in objects:
                connection.execute(
                    """INSERT OR IGNORE INTO event_objects(
                         event_id, import_id, object_type, object_key, relationship)
                       VALUES(?,?,?,?,?)""",
                    (event_id, import_id, object_type, object_key, relationship),
                )
        if stage_id is not None:
            _link_stage(connection, stage_id, import_id, mapping_digest(mapping))
        row = connection.execute("SELECT * FROM imports WHERE id=?", (import_id,)).fetchone()
    return {
        **_receipt(row),
        "replayed": False,
        "warnings": preview["warnings"],
        "problems": preview["problems"][:20],
    }


def import_receipt(db, import_id: str) -> dict | None:
    """The receipt for one recorded import, without its source text."""
    with db.connection() as connection:
        row = connection.execute("SELECT * FROM imports WHERE id=?", (import_id,)).fetchone()
    return _receipt(row) if row is not None else None


def list_imports(db, blueprint_id: str) -> dict:
    with db.connection() as connection:
        rows = connection.execute(
            "SELECT * FROM imports WHERE blueprint_id=? ORDER BY rowid DESC", (blueprint_id,)
        ).fetchall()
    return {"items": [_receipt(row) for row in rows]}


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
    detail = _receipt(row)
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
    "digest_of",
    "mapping_digest",
    "mapping_differences",
]


def digest_of(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
