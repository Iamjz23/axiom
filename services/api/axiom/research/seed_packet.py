"""Seed the Accounting packet into one account's notebook.

The seed is idempotent: the notebook id derives from the owner handle, the
sources keep content-addressed versions, and passages keep deterministic ids.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid5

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


def seed_accounting_packet(settings: Settings, handle: str = "dev-alice") -> dict[str, Any]:
    pack = load_accounting_pack()
    db = Database(settings.database_url).open()
    try:
        with db.transaction() as conn:
            principal = ensure_user(conn, handle)
            notebook_id = seed_notebook_id(handle)
            receipt = create_notebook(conn, notebook_id=notebook_id,
                                      owner_id=principal.user_id,
                                      title="Accounting")
            sources = []
            for source in pack["sources"]:
                chunks = [
                    {
                        "char_start": p["char_start"],
                        "char_end": p["char_end"],
                        "quote": p["quote"],
                        "locator": p["locator"],
                    }
                    for p in pack["passages"] if p["source_key"] == source["source_key"]
                ]
                for passage in pack["passages"]:
                    if passage["source_key"] != source["source_key"]:
                        continue
                    # the fixture's own char offsets must be exact, so re-check here
                    body = source["body"]
                    if body[passage["char_start"]:passage["char_end"]] != passage["quote"]:
                        raise RuntimeError(f"fixture offset drift in {passage['passage_key']}")
                ingested = ingest_text(
                    conn, notebook_id=notebook_id, source_key=source["source_key"],
                    title=source["title"], origin=source["origin"], body=source["body"],
                    rights=source["rights"], synthetic=source["synthetic"],
                    jurisdiction=source["jurisdiction"], chunks=chunks,
                )
                sources.append({
                    "source_id": str(ingested.source_id),
                    "revision": ingested.revision,
                    "passages": [str(p) for p in ingested.passage_ids],
                })
            return {
                "notebook_id": str(notebook_id),
                "branch_id": receipt["branch_id"],
                "seq": receipt["seq"],
                "sources": sources,
                "passage_index": {
                    p["passage_key"]: str(passage_uuid(
                        f"{p['source_key']}:{p['char_start']}:{p['char_end']}"))
                    for p in pack["passages"]
                },
                "cases": [c["id"] for c in pack["cases"]],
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
