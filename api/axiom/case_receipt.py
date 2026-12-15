"""One private case and its operator's mappings. Never store a finding or recommendation."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request
from pydantic import Field, ValidationError, field_validator

from . import envelope, store
from .errors import ApiProblem
from .graph import GraphIn
from .schemas import StrictModel
from .studio_api import _AtomicStore

router = APIRouter(prefix="/api")
HEX = r"^[0-9a-f]{64}$"
Digest = Annotated[str, Field(pattern=HEX)]
Name = Annotated[str, Field(min_length=1, max_length=64)]
Money = Annotated[int, Field(ge=0, le=10**12)]
TARGET = "case-handoff"
Slot = Literal[
    "requirements", "contents", "terms", "rule", "approval", "submitted",
    "receipt", "deadline", "requested", "assigned", "status", "edited",
]


def _nonempty(s: str) -> str:
    if not s.strip() or "\x00" in s:
        raise ValueError("A nonblank value is required.")
    return s


class Intake(StrictModel):
    command_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    title: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=200_000)
    _checked = field_validator("title", "text")(_nonempty)


class Pick(StrictModel):
    start: int = Field(ge=0, lt=200_000)
    end: int = Field(gt=0, le=200_000)
    revision: Name
    _checked = field_validator("revision")(_nonempty)


class MoneyTerms(StrictModel):
    price: Money
    net: Money
    freight: Money
    floor_bps: int = Field(ge=0, le=10_000)
    currency: Literal["CAD", "USD"]


class Choices(StrictModel):
    record: Name
    revision: Name
    clock: Literal["same_day", "unknown"]
    picks: dict[Slot, Pick] = Field(max_length=12)
    cutoff: Annotated[str, Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")] | None
    inclusive: bool | None
    terms: MoneyTerms | None
    _checked = field_validator("record", "revision")(_nonempty)


class MappingWrite(StrictModel):
    version: int = Field(ge=1, le=1)
    base_rev: int = Field(ge=0, le=2**53 - 1)
    expected_receipt: Digest
    source_id: Name
    source_sha256: Digest
    choices: Choices | None


def _stale():
    return ApiProblem(409, "case_changed", "Reopen the original private record and check its current permissions.")


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _bound(tx, branch_id: str, base_rev: int):
    row = tx.execute(
        """SELECT i.*, b.rev, b.parent_id, b.graph_json, p.title, p.mode
           FROM case_intakes i JOIN branches b ON b.id=i.branch_id AND b.blueprint_id=i.blueprint_id
           JOIN blueprints p ON p.id=b.blueprint_id WHERE i.branch_id=?""", (branch_id,)
    ).fetchone()
    if not row or row["rev"] != base_rev or row["parent_id"] is not None:
        raise _stale()
    bp = row["blueprint_id"]
    source = tx.execute(
        "SELECT * FROM sources WHERE blueprint_id=? AND id=?", (bp, row["source_id"])
    ).fetchone()
    if (not source or source["source_type"] != "case_record" or source["version"] != 1
            or source["share_scope"] != "private" or source["sha256"] != row["source_sha256"]
            or _sha(source["source_text"]) != source["sha256"]
            or tx.execute("SELECT 1 FROM sources WHERE blueprint_id=? AND source_key=? AND version>?",
                          (bp, source["source_key"], source["version"])).fetchone()):
        raise _stale()
    graph = json.loads(row["graph_json"])
    if not any(n["id"] == row["target_id"] and n["data"]["family"] == "process" for n in graph["nodes"]):
        raise _stale()
    policy = envelope.read_envelope(envelope._Pinned(tx), bp, "print", branch_id, local_only=True)
    # A local grant is necessary even though the record is never exported.
    try:
        stamp = "%Y-%m-%dT%H:%M:%SZ"
        issued = datetime.strptime(policy["issued_at"], stamp).replace(tzinfo=timezone.utc)
        expires = datetime.strptime(policy["expires_at"], stamp).replace(tzinfo=timezone.utc)
        permitted = [s for s in policy["sources"] if s["id"] == source["id"]]
        if (policy["blueprint_id"] != bp or policy["branch_id"] != branch_id
                or type(policy["branch_revision"]) is not int or policy["branch_revision"] != base_rev
                or policy["destination"] != "print" or policy["withdrawn"] != []
                or not issued <= envelope._now() < expires or expires - issued != envelope.ENVELOPE_TTL
                or not re.fullmatch(HEX, policy["policy_revision"])
                or not re.fullmatch(HEX, policy["permitted_fingerprint"])
                or policy["generation_id"] != envelope._generation(bp, branch_id, base_rev, "print", policy["policy_revision"])
                or not isinstance(policy["sources"], list) or len(permitted) != 1
                or permitted[0]["scope"] != "private" or permitted[0]["source_type"] != "case_record"
                or permitted[0]["source_key"] != source["source_key"]
                or type(permitted[0]["version"]) is not int or permitted[0]["version"] != source["version"]):
            raise _stale()
    except (KeyError, TypeError, ValueError):
        raise _stale() from None
    # Reinstating a withdrawn source must never resurrect the old decision.
    epoch = tx.execute("SELECT max(rowid) FROM withdrawals WHERE blueprint_id=?", (bp,)).fetchone()[0]
    binding = envelope._digest(["case-map/1", bp, branch_id, base_rev, _sha(row["graph_json"]),
                                row["target_id"], source["id"], source["sha256"], source["version"],
                                policy["policy_revision"], policy["permitted_fingerprint"], epoch])
    return row, source, binding, epoch


@router.post("/case-intake", status_code=201)
def create_case(payload: Intake, request: Request) -> dict:
    key = _sha(payload.command_id)
    digest = envelope._digest(["case-intake/1", payload.title, payload.text])
    with request.app.state.database.write() as tx:
        prior = tx.execute("SELECT * FROM case_intakes WHERE command_key=?", (key,)).fetchone()
        if prior:
            if prior["request_digest"] != digest:
                raise _stale()
            row, source, _, epoch = _bound(tx, prior["branch_id"], 0)
            if epoch is not None or row["title"] != payload.title or source["source_text"] != payload.text:
                raise _stale()
            created = {"blueprint":{"id":row["blueprint_id"], "title":row["title"], "mode":row["mode"]},
                       "branch_id":row["branch_id"], "rev":0}
        else:
            # Do not infer a demand, quote, working time, delivery or right to act.
            graph = GraphIn.model_validate({"schema_version":2, "nodes":[{
                "id":TARGET, "position":{"x":220, "y":140},
                "data":{"family":"process", "title":"Check the handoff"},
            }]})
            db = _AtomicStore(tx)
            created = store.create_blueprint(db, title=payload.title, mode="workflow", graph=graph)
            bp = created["blueprint"]["id"]
            source = store.add_source(db, bp, title="Private case record", text=payload.text,
                                      source_type="case_record", share_scope="private")
            tx.execute(
                """INSERT INTO case_intakes(blueprint_id,branch_id,source_id,source_sha256,
                   target_id,command_key,request_digest) VALUES(?,?,?,?,?,?,?)""",
                (bp, created["branch_id"], source["id"], source["sha256"], TARGET, key, digest),
            )
        return {**created, "source_id":source["id"], "source_sha256":source["sha256"], "target_id":TARGET}


def _validate_lines(choices: Choices | None, text: str):
    """Positions are Unicode code points; never repair offsets by finding similar text."""
    for span in choices.picks.values() if choices else ():
        a, b = span.start, span.end
        if not (0 <= a < b <= len(text) and (not a or text[a-1] in "\r\n")
                and (b == len(text) or text[b] in "\r\n") and text[a:b].strip()
                and "\r" not in text[a:b] and "\n" not in text[a:b]):
            raise ApiProblem(422, "invalid_case_span", "Choose one complete, nonempty source line.")


def _receipt(binding, sequence, parent, choices):
    return envelope._digest(["case-receipt/1", binding, sequence, parent, choices])


def _current(tx, key, rev):
    row, source, binding, _ = _bound(tx, key, rev)
    version = tx.execute(
        "SELECT * FROM case_mapping_versions WHERE blueprint_id=? ORDER BY sequence DESC LIMIT 1",
        (row["blueprint_id"],),
    ).fetchone()
    sequence = version["sequence"] if version else 0
    choices = None
    receipt = _receipt(binding, sequence, None, None)
    if version and version["binding"] == binding:
        try:
            raw = json.loads(version["choices_json"])
            parsed = None if raw is None else Choices.model_validate(raw)
            _validate_lines(parsed, source["source_text"])
        except (ValidationError, ValueError, ApiProblem):
            raise _stale() from None
        choices = parsed.model_dump(mode="json") if parsed else None
        receipt = _receipt(binding, sequence, version["expected_receipt"], choices)
        if version["base_rev"] != rev or receipt != version["receipt"]:
            raise _stale()
    # Old versions are evidence of past work, never unreviewed defaults on a new scope.
    packet = {
        "version":1, "branch_id":key, "base_rev":rev, "target_id":row["target_id"],
        "source_id":source["id"], "source_sha256":source["sha256"], "receipt":receipt,
        "source":{**store._source_meta(source), "text":source["source_text"]}, "choices":choices,
    }
    return packet, version, binding, row["blueprint_id"]


def _confirmed(db, branch_id: str, rev: int, receipt: str):
    # The write/first read may have succeeded even though a revocation or
    # competing edit won before its response. Never echo that earlier packet.
    with db.connection() as tx:
        tx.execute("BEGIN")
        current, _, _, _ = _current(tx, branch_id, rev)
        if current["receipt"] != receipt:
            raise _stale()
        return current


@router.get("/branches/{branch_id}/case-receipt")
def read_case(branch_id: str, request: Request, base_rev: int = Query(ge=0, le=2**53-1),
              expected_receipt: Digest | None = None) -> dict:
    with request.app.state.database.connection() as tx:
        tx.execute("BEGIN")
        packet, _, _, _ = _current(tx, branch_id, base_rev)
        if expected_receipt is not None and expected_receipt != packet["receipt"]:
            raise _stale()
    return _confirmed(request.app.state.database, branch_id, base_rev, packet["receipt"])


@router.put("/branches/{branch_id}/case-receipt")
def map_case(branch_id: str, payload: MappingWrite, request: Request) -> dict:
    with request.app.state.database.write() as tx:
        packet, prior, binding, bp = _current(tx, branch_id, payload.base_rev)
        if packet["source_id"] != payload.source_id or packet["source_sha256"] != payload.source_sha256:
            raise _stale()
        choices = payload.choices.model_dump(mode="json") if payload.choices else None
        if payload.expected_receipt != packet["receipt"]:
            if not (prior and prior["receipt"] == packet["receipt"]
                    and prior["expected_receipt"] == payload.expected_receipt and choices == packet["choices"]):
                raise _stale()
            result = prior["receipt"]  # Identical lost acknowledgement; do not append again.
        else:
            _validate_lines(payload.choices, packet["source"]["text"])
            sequence = prior["sequence"] + 1 if prior else 1
            result = _receipt(binding, sequence, payload.expected_receipt, choices)
            tx.execute(
                """INSERT INTO case_mapping_versions(blueprint_id,sequence,base_rev,binding,
                   expected_receipt,receipt,choices_json) VALUES(?,?,?,?,?,?,?)""",
                (bp, sequence, payload.base_rev, binding, payload.expected_receipt, result, store._encoded(choices)),
            )
    return _confirmed(request.app.state.database, branch_id, payload.base_rev, result)
