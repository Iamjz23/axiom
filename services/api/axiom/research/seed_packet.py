"""Seed the Accounting packet into one account's notebook.

The seed is idempotent: the notebook id derives from the owner handle, the
sources keep content-addressed versions, and passages keep deterministic ids.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid5

from psycopg import Connection

from ..config import Settings
from ..research.sources import (
    ingest_text,
    load_accounting_pack,
    passage_uuid,
    source_uuid,
)
from ..storage.access import ensure_user
from ..storage.db import Database
from ..storage.writer import create_notebook

SEED_NAMESPACE = UUID("b6b6a1d2-9f8e-4a1b-9a1c-1c2d3e4f5a60")


def seed_notebook_id(handle: str) -> UUID:
    return uuid5(SEED_NAMESPACE, f"accounting:{handle}")


def attach_accounting_packet(conn: Connection, notebook_id: UUID) -> dict[str, Any]:
    """Import the packet's sources and passages into an existing notebook.

    Every passage declares a character range; it is checked against the source body
    before anything is written, so an offset typo fails here rather than surfacing
    later as a citation that points at the wrong words.
    """
    pack = load_accounting_pack()
    by_source: dict[str, list[dict[str, Any]]] = {}
    for passage in pack["passages"]:
        by_source.setdefault(passage["source_key"], []).append(passage)

    sources = []
    for source in pack["sources"]:
        body = source["body"]
        chunks = []
        for passage in by_source.get(source["source_key"], []):
            quote = body[passage["char_start"]:passage["char_end"]]
            if quote != passage["quote"]:
                raise RuntimeError(
                    f"fixture offset drift in {passage['passage_key']}: declared "
                    f"quote does not match characters "
                    f"{passage['char_start']}:{passage['char_end']}"
                )
            chunks.append({
                "char_start": passage["char_start"],
                "char_end": passage["char_end"],
                "quote": passage["quote"],
                "locator": passage["locator"],
            })
        ingested = ingest_text(
            conn, notebook_id=notebook_id, source_key=source["source_key"],
            title=source["title"], origin=source["origin"], body=body,
            rights=source["rights"], synthetic=source["synthetic"],
            jurisdiction=source["jurisdiction"], chunks=chunks,
        )
        sources.append({
            "source_id": str(ingested.source_id),
            "revision": ingested.revision,
            "passages": [str(p) for p in ingested.passage_ids],
        })

    return {
        "sources": sources,
        "passage_index": {
            p["passage_key"]: str(passage_uuid(
                f"{p['source_key']}:{p['char_start']}:{p['char_end']}"))
            for p in pack["passages"]
        },
        "cases": [c["id"] for c in pack["cases"]],
    }


def packet_source_count(conn: Connection, notebook_id: UUID) -> int:
    """How many authorized sources this notebook already holds.

    Counts source identities, not revisions: a source that gained a second
    revision is still one source, and a count that grew would make an idempotent
    re-attach report a change that did not happen.
    """
    row = conn.execute(
        """SELECT count(DISTINCT v.source_id) AS n FROM source_versions v
           JOIN sources s ON s.notebook_id = v.notebook_id AND s.source_id = v.source_id
           WHERE v.notebook_id = %s AND v.deleted_at IS NULL AND s.deleted_at IS NULL""",
        (notebook_id,),
    ).fetchone()
    return int(row["n"])


def seed_accounting_packet(settings: Settings, handle: str = "dev-alice") -> dict[str, Any]:
    """Create one account's Accounting notebook with its evidence attached."""
    db = Database(settings.database_url).open()
    try:
        with db.transaction() as conn:
            principal = ensure_user(conn, handle)
            notebook_id = seed_notebook_id(handle)
            receipt = create_notebook(conn, notebook_id=notebook_id,
                                      owner_id=principal.user_id,
                                      title="Accounting")
            attached = attach_accounting_packet(conn, notebook_id)
            return {
                "notebook_id": str(notebook_id),
                "branch_id": receipt["branch_id"],
                "seq": receipt["seq"],
                **attached,
            }
    finally:
        db.close()


def accounting_branch(settings: Settings, notebook_id: str) -> str:
    db = Database(settings.database_url).open()
    try:
        with db.connection() as conn:
            row = conn.execute(
                "SELECT branch_id FROM branches WHERE notebook_id = %s ORDER BY created_seq LIMIT 1",
                (UUID(notebook_id),),
            ).fetchone()
            return str(row["branch_id"])
    finally:
        db.close()
