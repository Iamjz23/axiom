"""The evidence manifest of a decision run, resolved by the server (handbook M1.3).

Freeze exchange, step 1: "Resolve all owned identifiers on the server. Include
applied field-log versions and treatment of missing facts if they affect the
result." Step 3: "A mismatch refuses verified publication, preserves the draft,
states what moved and offers recompute."

A caller used to send any list and the server hashed it. Now a typed manifest is
a list of references the caller believes the screen showed:

* ``source``        a source row (``id``) pinned to its ``version`` and, optionally, ``sha256``;
* ``field_log``     a field log (``id``), optionally pinned to the ``sha256`` the server
                    reported for it (a field log has no version column, so its content
                    digest is its version);
* ``evidence_card`` an evidence card (``id`` is the node id) on either compared board.

The server resolves every reference against this notebook's own records, adds the
evidence cards of BOTH stored snapshots itself (each tagged ``side``: ``baseline`` or
``candidate``, because a fork keeps its parent's node ids), and stores and fingerprints ITS resolved
list, never the caller's bytes. Anything that does not resolve refuses the freeze
with a code that names the record:

* 404 ``evidence_not_found``        unknown id, or an id owned by another notebook;
* 409 ``evidence_version_mismatch`` the pin does not describe that id (wrong version);
* 409 ``evidence_stale``            the record moved: a newer source version exists, or the
                                    field log changed since the pin;
* 422 ``invalid_evidence_manifest`` malformed, duplicated or mixed entries.

A manifest in an older shape (no ``kind``) cannot be resolved. It is kept verbatim
and the run can never be labelled verified on its strength (see `parse_manifest`).
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Literal

from pydantic import Field, ValidationError

from .errors import ApiProblem
from .schemas import StrictModel

EVIDENCE_KINDS = ("evidence_card", "field_log", "source")

#: Verification-record states for the manifest (`verification.evidence_manifest.status`).
RESOLVED = "resolved"
NOT_SUPPLIED = "not_supplied"
UNVERIFIED_LEGACY = "unverified_legacy"


class EvidenceEntry(StrictModel):
    kind: Literal["source", "field_log", "evidence_card"]
    id: str = Field(min_length=1, max_length=128)
    # A source is pinned by version; a field log by content digest. Either may add
    # the other as a cross-check.
    version: int | None = Field(default=None, ge=1)
    sha256: str | None = Field(default=None, min_length=64, max_length=64, pattern="^[a-f0-9]{64}$")


def _canon(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def manifest_digest(resolved: list[dict]) -> str:
    return hashlib.sha256(_canon(resolved).encode("utf-8")).hexdigest()


def parse_manifest(manifest: list | None) -> tuple[str, list[EvidenceEntry] | list | None]:
    """Classify what a caller sent: ``typed`` entries, a ``legacy`` list, or ``absent``.

    A list whose entries all carry a ``kind`` is validated strictly (a bad entry is
    a 422 naming its position). A list with none of them is the old client's
    free-form manifest: it is returned untouched and the run is recorded as
    unverified. A mixture is refused rather than guessed at.
    """
    if manifest is None:
        return "absent", None
    typed = [isinstance(item, dict) and "kind" in item for item in manifest]
    if manifest and not any(typed):
        return "legacy", manifest
    if not all(typed):
        raise ApiProblem(
            422,
            "invalid_evidence_manifest",
            "evidence_manifest mixes typed entries (kind/id/version) with older free-form "
            "ones. Send one shape.",
            {"field": "evidence_manifest"},
        )
    entries: list[EvidenceEntry] = []
    seen: set[tuple[str, str]] = set()
    for position, item in enumerate(manifest):
        try:
            entry = EvidenceEntry.model_validate(item)
        except ValidationError as error:
            first = error.errors()[0]
            where = ".".join(str(part) for part in first["loc"])
            raise ApiProblem(
                422,
                "invalid_evidence_manifest",
                f"evidence_manifest[{position}].{where}: {first['msg']}",
                {"field": f"evidence_manifest[{position}]"},
            ) from error
        if entry.kind == "source" and entry.version is None:
            raise ApiProblem(
                422,
                "invalid_evidence_manifest",
                f"evidence_manifest[{position}]: a source entry must name the version it saw.",
                {"field": f"evidence_manifest[{position}].version"},
            )
        key = (entry.kind, entry.id)
        if key in seen:
            raise ApiProblem(
                422,
                "invalid_evidence_manifest",
                f"evidence_manifest names {entry.kind} {entry.id!r} twice.",
                {"field": f"evidence_manifest[{position}]"},
            )
        seen.add(key)
        entries.append(entry)
    return "typed", entries


def field_log_digest(row) -> str:
    """The content identity of a field log: what its record says, not who may see it.

    The verdict is part of it (a log re-read from "supported" to "contradicted" is a
    different fact), the share scope is not (permission does not change the evidence).
    """
    facts = {
        key: row[key]
        for key in (
            "id",
            "branch_id",
            "branch_rev",
            "node_id",
            "input_key",
            "source_id",
            "observed_at",
            "contact_role",
            "question_id",
            "source_type",
            "sample_scope",
            "observation",
            "value_text",
            "unit",
            "numerator",
            "denominator",
            "verdict",
        )
    }
    return hashlib.sha256(_canon(facts).encode("utf-8")).hexdigest()


def _evidence_cards(candidate_graph: dict) -> dict[str, dict]:
    cards: dict[str, dict] = {}
    for node in candidate_graph.get("nodes") or []:
        data = node.get("data") if isinstance(node, dict) else None
        if isinstance(data, dict) and data.get("family") == "evidence":
            cards[str(node.get("id"))] = data
    return cards


def _not_found(kind: str, identifier: str) -> ApiProblem:
    label = {"source": "source", "field_log": "field log", "evidence_card": "evidence card"}[kind]
    where = "on either compared board" if kind == "evidence_card" else "in this notebook"
    return ApiProblem(
        404,
        "evidence_not_found",
        f"The {label} {identifier!r} named in the evidence manifest is not {where}.",
        {"kind": kind, "id": identifier},
    )


def card_key(item: dict) -> tuple:
    """Identity of a resolved record: a card is per board side, the rest are global."""
    return (item["kind"], item["id"], item.get("side"))


def resolve_manifest(
    connection,
    blueprint_id: str,
    entries: list[EvidenceEntry],
    candidate_graph: dict,
    baseline_graph: dict | None = None,
) -> list[dict]:
    """Resolve every reference against this notebook's records, or refuse by name.

    Reads only, on the connection it is given, so the caller decides whether that
    is one consistent read (preview, first half of a freeze) or the final write
    transaction (the recheck at commit).
    """
    boards = {
        "baseline": _evidence_cards(baseline_graph or {}),
        "candidate": _evidence_cards(candidate_graph),
    }
    for entry in entries:
        if entry.kind == "evidence_card" and not any(entry.id in cards for cards in boards.values()):
            raise _not_found("evidence_card", entry.id)

    # Every source a pin or a card names, resolved from the sources table.
    pins = {entry.id: entry for entry in entries if entry.kind == "source"}
    source_ids = list(pins)
    for cards in boards.values():
        for data in cards.values():
            bound = data.get("sourceId")
            if isinstance(bound, str) and bound and bound not in source_ids:
                source_ids.append(bound)
    sources: dict[str, Any] = {}
    for source_id in source_ids:
        row = connection.execute(
            "SELECT * FROM sources WHERE id=? AND blueprint_id=?", (source_id, blueprint_id)
        ).fetchone()
        if row is None:
            raise _not_found("source", source_id)
        sources[source_id] = row

    for source_id, entry in pins.items():
        row = sources[source_id]
        if entry.version != row["version"] or (entry.sha256 and entry.sha256 != row["sha256"]):
            raise ApiProblem(
                409,
                "evidence_version_mismatch",
                f"Source {source_id!r} is version {row['version']}, not version {entry.version} "
                "as the manifest says. Recompute the comparison from the saved evidence.",
                {
                    "kind": "source",
                    "id": source_id,
                    "pinned_version": entry.version,
                    "stored_version": row["version"],
                },
            )

    logs: dict[str, Any] = {}
    for entry in entries:
        if entry.kind != "field_log":
            continue
        row = connection.execute(
            "SELECT * FROM field_logs WHERE id=? AND blueprint_id=?", (entry.id, blueprint_id)
        ).fetchone()
        if row is None:
            raise _not_found("field_log", entry.id)
        logs[entry.id] = row

    # What moved. A source version is immutable, so "current" means no newer version
    # of the same source key exists; a field log is current while its digest is the pin.
    moved: list[dict] = []
    for source_id, row in sources.items():
        newer = connection.execute(
            """SELECT id, version FROM sources
               WHERE blueprint_id=? AND source_key=? AND version>?
               ORDER BY version DESC LIMIT 1""",
            (blueprint_id, row["source_key"], row["version"]),
        ).fetchone()
        if newer is not None:
            moved.append(
                {
                    "kind": "source",
                    "id": source_id,
                    "title": row["title"],
                    "pinned_version": row["version"],
                    "current_version": newer["version"],
                    "current_id": newer["id"],
                }
            )
    for log_id, row in logs.items():
        entry = next(e for e in entries if e.kind == "field_log" and e.id == log_id)
        digest = field_log_digest(row)
        if entry.sha256 and entry.sha256 != digest:
            moved.append(
                {
                    "kind": "field_log",
                    "id": log_id,
                    "pinned_sha256": entry.sha256,
                    "current_sha256": digest,
                    "current_verdict": row["verdict"],
                }
            )
    if moved:
        words = []
        for item in moved:
            if item["kind"] == "source":
                words.append(
                    f"source {item['title']!r} ({item['id']}) is now version "
                    f"{item['current_version']} ({item['current_id']}); the evidence was "
                    f"version {item['pinned_version']}"
                )
            else:
                words.append(
                    f"field log {item['id']} changed since it was displayed "
                    f"(verdict now {item['current_verdict']})"
                )
        raise ApiProblem(
            409,
            "evidence_stale",
            "The evidence changed since this comparison was displayed: "
            + "; ".join(words)
            + ". Recompute the comparison, then freeze the new result.",
            {"changes": moved},
        )

    resolved: list[dict] = []
    for side, cards in boards.items():
        for card_id, data in cards.items():
            bound = data.get("sourceId") if isinstance(data.get("sourceId"), str) else None
            bound = bound or None
            source = sources.get(bound) if bound else None
            resolved.append(
                {
                    "kind": "evidence_card",
                    "id": card_id,
                    "side": side,
                    "review": data.get("review") or "assumed",
                    "claim_id": data.get("claimId"),
                    "source_id": bound,
                    "source_version": source["version"] if source is not None else None,
                    "source_sha256": source["sha256"] if source is not None else None,
                    "start": data.get("sourceStart"),
                    "end": data.get("sourceEnd"),
                }
            )
    for source_id in pins:
        row = sources[source_id]
        resolved.append(
            {
                "kind": "source",
                "id": source_id,
                "source_key": row["source_key"],
                "version": row["version"],
                "sha256": row["sha256"],
            }
        )
    for log_id, row in logs.items():
        resolved.append(
            {
                "kind": "field_log",
                "id": log_id,
                "node_id": row["node_id"],
                "verdict": row["verdict"],
                "sha256": field_log_digest(row),
            }
        )
    resolved.sort(
        key=lambda item: (EVIDENCE_KINDS.index(item["kind"]), item["id"], item.get("side") or "")
    )
    return resolved


def pins_match(stored: list[dict], entries: list[EvidenceEntry]) -> bool:
    """Whether a retry's pins describe a stored, resolved manifest (same request)."""
    by_key = {(item["kind"], item["id"]): item for item in stored}  # a card on both sides: either
    for entry in entries:
        item = by_key.get((entry.kind, entry.id))
        if item is None:
            return False
        if entry.kind == "source" and entry.version != item["version"]:
            return False
        if entry.sha256 and entry.sha256 != item.get("sha256"):
            return False
    named = {(entry.kind, entry.id) for entry in entries if entry.kind != "evidence_card"}
    return named == {key for key in by_key if key[0] != "evidence_card"}


def manifest_summary(resolved: list[dict]) -> dict:
    """What a verification record states about the manifest: digest, counts and gaps.

    A card with no source is a missing fact, not a defect; the record names it so a
    reader sees that part of the evidence is an assumption rather than a source.
    """
    return {
        "status": RESOLVED,
        "digest": manifest_digest(resolved),
        "sources": sum(1 for item in resolved if item["kind"] == "source"),
        "field_logs": sum(1 for item in resolved if item["kind"] == "field_log"),
        "evidence_cards": sum(1 for item in resolved if item["kind"] == "evidence_card"),
        "unsourced_cards": [
            f"{item['side']}:{item['id']}"
            for item in resolved
            if item["kind"] == "evidence_card" and item["source_id"] is None
        ],
    }
