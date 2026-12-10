"""DATA-2: the shareable projection of a mixed-scope import.

Handbook DATA-2: "Store mixed-scope raw files privately. A shareable projection contains
only explicitly reviewed columns, chosen rows and a source-version link. Require
header-wide coverage for any whole-file clearance and invalidate the clearance when the
header or source version changes."

An import stores the raw file as one immutable source version. When the operator cleared
only some of its columns, that raw source stays private (`Mapping.share_scope(header)`
needs every header column cleared). This module derives, in the same transaction, a SECOND
source row that holds ONLY the columns named `shareable` in the mapping that are also in the
header, and links it to the raw version it was cut from. Nothing else leaves: the envelope,
the provider-packet span resolver and the dependency blockers read a source's *effective*
scope, and a projection is effective only while its link still names the current raw
version, the same digest and the same header.

Existing tables only: the projection is a `sources` row of type `csv_projection` whose
`url` is the link (`axiom-source:<raw id>@v<version>#sha256=<digest>&header=<digest>`).
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re

from .csv_reader import normalize_text
from .mapping import Mapping

PROJECTION_TYPE = "csv_projection"
LINK = re.compile(
    r"^axiom-source:(?P<raw>[^@]+)@v(?P<version>\d+)#sha256=(?P<sha>[a-f0-9]{64})&header=(?P<header>[a-f0-9]{64})$"
)


def header_of(text: str, delimiter: str = ",") -> list[str]:
    """The header exactly as the importer reads it (without parsing every row)."""
    reader = csv.reader(io.StringIO(normalize_text(text)), delimiter=delimiter)
    try:
        header = next(reader)
    except (StopIteration, csv.Error):
        return []
    return [name.strip().lstrip("﻿") for name in header]


def header_digest(header: list[str]) -> str:
    return hashlib.sha256(json.dumps(header, ensure_ascii=False).encode("utf-8")).hexdigest()


def reviewed_columns(mapping: Mapping, header: list[str]) -> list[str]:
    """Header columns explicitly cleared as shareable, in header order.

    A column the map never names (one added on refresh) is not here: it starts private.
    """
    return [name for name in header if mapping.column_scopes.get(name) == "shareable"]


def needs_projection(mapping: Mapping, header: list[str]) -> bool:
    """Mixed scope: something is cleared, yet the whole file is not."""
    return bool(reviewed_columns(mapping, header)) and mapping.share_scope(header) != "shareable"


def projection_csv(rows, columns: list[str]) -> str:
    """The reviewed columns of every row, comma separated, in the file's own row order."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(columns)
    for entry in rows:
        writer.writerow([entry.row.get(column, "") for column in columns])
    return buffer.getvalue()


def source_link(raw_id: str, version: int, sha256: str, header: list[str]) -> str:
    return f"axiom-source:{raw_id}@v{version}#sha256={sha256}&header={header_digest(header)}"


def parse_link(url: str | None) -> dict | None:
    match = LINK.match(url or "")
    if match is None:
        return None
    return {
        "raw_source_id": match["raw"],
        "version": int(match["version"]),
        "sha256": match["sha"],
        "header_digest": match["header"],
    }


def projection_standing(connection, row) -> dict:
    """Whether a projection source still describes the raw version it was cut from.

    Stale when the raw source is gone, has a newer version, has different bytes, has a
    different header, or no longer lists a projected column as cleared.
    """
    link = parse_link(row["url"])
    if link is None:
        return {"current": False, "reason": "the projection carries no source-version link"}
    raw = connection.execute(
        "SELECT * FROM sources WHERE id=? AND blueprint_id=?",
        (link["raw_source_id"], row["blueprint_id"]),
    ).fetchone()
    if raw is None:
        return {"current": False, "reason": "the raw source is no longer in this notebook"}
    if raw["version"] != link["version"] or raw["sha256"] != link["sha256"]:
        return {"current": False, "reason": "the raw source changed version"}
    newer = connection.execute(
        "SELECT 1 FROM sources WHERE blueprint_id=? AND source_key=? AND version>?",
        (raw["blueprint_id"], raw["source_key"], raw["version"]),
    ).fetchone()
    if newer is not None:
        return {"current": False, "reason": "a newer version of the raw source exists"}
    imported = connection.execute(
        "SELECT mapping_json FROM imports WHERE source_id=?", (raw["id"],)
    ).fetchone()
    mapping = (
        Mapping.from_mapping_json(json.loads(imported["mapping_json"]))
        if imported is not None
        else None
    )
    delimiter = mapping.delimiter if mapping is not None else ","
    header = header_of(raw["source_text"], delimiter)
    if header_digest(header) != link["header_digest"]:
        return {"current": False, "reason": "the raw header changed"}
    columns = header_of(row["source_text"])
    if mapping is None or any(
        column not in header or mapping.column_scopes.get(column) != "shareable"
        for column in columns
    ):
        return {"current": False, "reason": "a projected column is no longer reviewed as shareable"}
    return {"current": True, "reason": None}


def effective_scope(connection, row) -> str:
    """The scope an outward reader must honour for a source row.

    Stored scope, narrowed: a projection is shareable only while it is current, and a raw
    import is shareable only while every header column of its file is still cleared.
    """
    stored = row["share_scope"]
    if stored != "shareable":
        return "private"
    if row["source_type"] == PROJECTION_TYPE:
        return "shareable" if projection_standing(connection, row)["current"] else "private"
    imported = connection.execute(
        "SELECT mapping_json FROM imports WHERE source_id=?", (row["id"],)
    ).fetchone()
    if imported is None:
        return stored
    mapping = Mapping.from_mapping_json(json.loads(imported["mapping_json"]))
    header = header_of(row["source_text"], mapping.delimiter)
    return "shareable" if mapping.share_scope(header) == "shareable" else "private"


def projection_for(connection, raw_source_id: str) -> dict | None:
    """The projection cut from a raw import source, if one exists, with its standing."""
    row = connection.execute(
        "SELECT * FROM sources WHERE source_key=? AND source_type=?",
        (projection_key(raw_source_id), PROJECTION_TYPE),
    ).fetchone()
    if row is None:
        return None
    standing = projection_standing(connection, row)
    return {
        "source_id": row["id"],
        "columns": header_of(row["source_text"]),
        "sha256": row["sha256"],
        "link": row["url"],
        "current": standing["current"],
        "stale_reason": standing["reason"],
        "share_scope": effective_scope(connection, row),
    }


def projection_key(raw_source_id: str) -> str:
    return f"projection_{raw_source_id}"
