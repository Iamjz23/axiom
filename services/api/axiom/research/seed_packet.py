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


def seeding_packet_count(conn: Connection, notebook_id: UUID) -> int:
    """How many revisions of the adversarial grounding packet this notebook holds."""
    row = conn.execute(
        """SELECT count(*) AS n FROM source_versions
           WHERE notebook_id = %s AND deleted_at IS NULL
             AND scope -> 'packet' ->> 'name' = 'grounding-adversarial-v1'""",
        (notebook_id,),
    ).fetchone()
    return int(row["n"])


# --------------------------------------------------------------------------
# The adversarial grounding packet
# --------------------------------------------------------------------------
#
# The M4.3 VERIFY clause names its fixtures, and they have to be reachable from the
# product rather than only from a test: a reader must be able to see a mirror
# reported as one origin, a different jurisdiction beside the one they assumed, and
# a report distinguished from a local check. This packet is deliberately small and
# synthetic, with all rights acknowledged, and it declares its own scope so no
# reader mistakes it for a live observation.
#
#   S-GROUND-WIRE-A / -B   one wire story at two outlets, reflowed differently, so
#                          the byte digests differ and the story fingerprints agree.
#   S-GROUND-REG-ON        a regulator's own rule in CA-ON.
#   S-GROUND-REG-EU        the same question in the EU, with a different threshold.
#   S-GROUND-LOG           an internal log that negates the claim for this client.

GROUNDING_WIRE_A = (
    "Intake portal delays persist across the sector\n"
    "\n"
    "TORONTO — Finance teams at mid-sized distributors still wait eleven days on\n"
    "average for the intake portal to settle an invoice, according to a survey of\n"
    "two hundred controllers released on Tuesday.\n"
    "\n"
    "The survey's authors said the delay is structural: the portal rekeys every\n"
    "invoice by hand before settlement can begin. \"Nobody has fixed the intake\n"
    "queue,\" one of the authors said.\n"
)

GROUNDING_WIRE_B = (
    "Intake portal delays persist across the sector\n"
    "\n"
    "TORONTO — Finance teams at mid-sized distributors still wait eleven days on average\n"
    "for the intake portal to settle an invoice, according to a survey of two hundred\n"
    "controllers released on Tuesday.\n"
    "\n"
    "The survey's authors said the delay is structural: the portal rekeys every invoice\n"
    "by hand before settlement can begin. \"Nobody has fixed the intake queue,\" one of\n"
    "the authors said.\n"
)

GROUNDING_REG_ON = (
    "Ontario settlement timing rule\n"
    "\n"
    "A distributor operating in Ontario must settle a customer invoice within\n"
    "eleven days of intake. The rule applies to every invoice raised in the\n"
    "province regardless of where the distributor is incorporated.\n"
)

GROUNDING_REG_EU = (
    "European settlement timing rule\n"
    "\n"
    "A distributor operating in the European Union must settle a customer invoice\n"
    "within thirty days of intake. Member states may extend the period to sixty\n"
    "days for public bodies.\n"
)

GROUNDING_LOG = (
    "Intake log, week 12\n"
    "\n"
    "Our own intake queue settled every invoice within four days this week. The\n"
    "eleven-day figure in the trade press does not describe this client.\n"
)

GROUNDING_SOURCES = (
    {
        "source_key": "S-GROUND-WIRE-A",
        "title": "Wire: intake delays persist (northwire)",
        "origin": "https://northwire.example.com/story/intake-delays",
        "jurisdiction": "CA-ON",
        "body": GROUNDING_WIRE_A,
    },
    {
        "source_key": "S-GROUND-WIRE-B",
        "title": "Wire: intake delays persist (southdaily)",
        "origin": "http://www.southdaily.example.com/story/intake-delays?utm_source=wire",
        "jurisdiction": "CA-ON",
        "body": GROUNDING_WIRE_B,
    },
    {
        "source_key": "S-GROUND-REG-ON",
        "title": "Ontario settlement rule",
        "origin": "https://regulator.example.gov.on.ca/rules/settlement",
        "jurisdiction": "CA-ON",
        "body": GROUNDING_REG_ON,
    },
    {
        "source_key": "S-GROUND-REG-EU",
        "title": "EU settlement rule",
        "origin": "https://eur-lex.example.eu/rules/settlement",
        "jurisdiction": "EU",
        "body": GROUNDING_REG_EU,
    },
    {
        "source_key": "S-GROUND-LOG",
        "title": "Intake log, week 12",
        "origin": "interview:ops-lead",
        "jurisdiction": "CA-ON",
        "body": GROUNDING_LOG,
    },
)


def _line_chunks(body: str) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    offset = 0
    for number, line in enumerate(body.splitlines(keepends=True), start=1):
        text = line.rstrip("\n")
        if text.strip():
            chunks.append({
                "char_start": offset,
                "char_end": offset + len(text),
                "quote": text,
                "locator": {"kind": "line_range", "first": number, "last": number},
            })
        offset += len(line)
    return chunks


def attach_grounding_packet(conn: Connection, notebook_id: UUID) -> dict[str, Any]:
    """Import the adversarial grounding fixtures. Idempotent, like the accounting one.

    Every source is `permitted_synthetic` and declares itself synthetic in its scope,
    because these are fixtures built to exercise the inspector — not observations of
    a live counterparty, and not something a reader should ever quote as fact.
    """
    sources = []
    for source in GROUNDING_SOURCES:
        body = source["body"]
        chunks = _line_chunks(body)
        for chunk in chunks:
            if body[chunk["char_start"]:chunk["char_end"]] != chunk["quote"]:
                raise RuntimeError(
                    f"grounding fixture offset drift in {source['source_key']}: "
                    f"{chunk['char_start']}:{chunk['char_end']} is not its quote")
        ingested = ingest_text(
            conn, notebook_id=notebook_id, source_key=source["source_key"],
            title=source["title"], origin=source["origin"], body=body,
            rights="permitted_synthetic", synthetic=True,
            jurisdiction=source["jurisdiction"], chunks=chunks,
            scope_extra={"packet": {"name": "grounding-adversarial-v1"}},
        )
        sources.append({
            "source_id": str(ingested.source_id),
            "revision": ingested.revision,
            "title": source["title"],
            "jurisdiction": source["jurisdiction"],
            "passages": [str(p) for p in ingested.passage_ids],
            "passage_quotes": [chunk["quote"] for chunk in chunks],
        })
    return {"packet": "grounding-adversarial-v1", "sources": sources}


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
