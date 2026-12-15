"""Local review journal. No source copies, decisions or timeline arithmetic."""
from __future__ import annotations

import json
import re
import sqlite3
from typing import Annotated, Literal

from fastapi import APIRouter, Request
from pydantic import Field, ValidationError
from starlette.concurrency import run_in_threadpool

from . import case_receipt, store
from .case_receipt import Digest, Slot, _sha, _stale
from .envelope import _digest
from .errors import ApiProblem
from .schemas import StrictModel

router = APIRouter(prefix="/api/branches")
PURPOSE = "local_review"
Minute = Annotated[str, Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")]
Code = Annotated[str, Field(pattern=r"^[A-Za-z0-9_./:-]{1,64}$")]
Quantity = Annotated[str, Field(pattern=r"^(?:0|[1-9][0-9]{0,29})(?:\.[0-9]{1,9})?$")]
Choice = Literal["entry", "assignment", "approval", "dependency", "transmission", "contents", "unknown"]
Kind = Literal["window", "prediction", "revision", "manifest", "withdraw_review"]


class Stamp(StrictModel):
    known_at: Minute | None
    basis: Literal["same_day_minute", "unknown"]


class Policy(Stamp):
    applies: Literal["decision", "event", "unknown"]
    effective_from: Minute | None
    effective_until: Minute | None


class Window(StrictModel):
    as_of: Minute
    slots: dict[Slot, Stamp | Policy] = Field(min_length=1, max_length=12)


class Item(StrictModel):
    line_key: Code
    variant: Code
    unit: Code
    quantity: Quantity | None
    scale: int = Field(ge=0, le=9)
    zero_permitted: bool
    start: int = Field(ge=0, lt=200_000)
    end: int = Field(gt=0, le=200_000)


class Artifact(StrictModel):
    record: Code
    revision: Code
    package_ref: Code
    complete: bool
    rows: list[Item] = Field(max_length=100)


class Manifest(StrictModel):
    required: Artifact
    submitted: Artifact
    upload_slot: Literal["submitted", "receipt"]


class Prediction(StrictModel):
    choice: Choice


class Revision(Prediction):
    original: Digest
    contrary: Slot


class Withdrawal(StrictModel):
    pass


BODIES = {"prediction": Prediction, "revision": Revision, "window": Window,
          "manifest": Manifest, "withdraw_review": Withdrawal}


class Command(StrictModel):
    version: int = Field(ge=1, le=1)
    base_rev: int = Field(ge=0, le=2**53 - 1)
    mapping_receipt: Digest
    expected_parent: Digest | None
    command_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    kind: Kind
    body: dict


def _invalid():
    return ApiProblem(422, "invalid_case_review", "Check review fields and linked lines on the saved mapping.")


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate key")
    return result


def _validate(kind, raw, packet):
    parsed = BODIES[kind].model_validate(raw)
    picks = packet["choices"]["picks"]
    if isinstance(parsed, Window):
        # Legacy maps can alias a later observation under an earlier role.
        # Keep them readable, but never certify such a clock window.
        if len({pick["start"] for pick in picks.values()}) != len(picks):
            raise _invalid()
        if parsed.slots.keys() != picks.keys() or packet["choices"]["clock"] != "same_day":
            raise _invalid()
        for role, stamp in parsed.slots.items():
            if ((stamp.known_at is None) != (stamp.basis == "unknown")
                    or isinstance(stamp, Policy) != (role == "rule")):
                raise _invalid()
            if (isinstance(stamp, Policy) and stamp.effective_from and stamp.effective_until
                    and stamp.effective_from >= stamp.effective_until):
                raise _invalid()
    if isinstance(parsed, Revision) and parsed.contrary not in picks:
        raise _invalid()
    if isinstance(parsed, Manifest):
        witnesses = {"requirements", "contents", parsed.upload_slot}
        scope = packet["choices"]
        if (not witnesses <= picks.keys()
                or any(picks[k]["revision"] != scope["revision"] for k in witnesses)
                or any(artifact.record != scope["record"] or artifact.revision != scope["revision"]
                       for artifact in (parsed.required, parsed.submitted))):
            raise _invalid()
        text = packet["source"]["text"]
        anchors = {picks[k]["start"] for k in ("requirements", "contents", parsed.upload_slot)}
        if len(anchors) != 3:
            raise _invalid()
        anchors.update(p["start"] for p in picks.values())
        for item in parsed.required.rows + parsed.submitted.rows:
            a, b = item.start, item.end
            if a in anchors:
                raise _invalid()
            anchors.add(a)
            if item.quantity is not None:
                if (len(item.quantity.partition(".")[2]) > item.scale
                        or (not item.zero_permitted and not item.quantity.strip("0."))):
                    raise _invalid()
            if not (0 <= a < b <= len(text) and (not a or text[a-1] in "\r\n")
                    and (b == len(text) or text[b] in "\r\n") and text[a:b].strip()
                    and "\r" not in text[a:b] and "\n" not in text[a:b]):
                raise _invalid()
    return parsed.model_dump(mode="json")


def _command_digest(rev, mapping, parent, kind, body):
    return _digest(["case-review/1", PURPOSE, rev, mapping, parent, kind, body])


def _head(bp, sequence, key, payload):
    return _digest(["case-review-head/1", bp, sequence, key, payload])


def _load(tx, branch, rev, mapping):
    # _current rechecks policy, withdrawal epoch, target, revision and the
    # immutable source hash. No caller-supplied target or policy is trusted.
    p, version, binding, bp = case_receipt._current(tx, branch, rev)
    if (p["receipt"] != mapping or not version or not p["choices"] or not p["choices"]["picks"]
            or re.match(r"^Status handoff \| 1(?:\r?\n|$)", p["source"]["text"])):
        raise _stale()
    selection = version["sequence"]
    fields = dict.fromkeys(("window", "manifest", "prediction", "revision"))
    head = predecessor = sequence = None
    # Traverse only this mapping and stop at the latest explicit withdrawal.
    rows = tx.execute("""SELECT * FROM case_reviews WHERE blueprint_id=? AND mapping_sequence=?
                         ORDER BY sequence DESC""", (bp, selection))
    for row in rows:
        kind = row["kind"]
        try:
            body = _validate(kind, json.loads(row["body_json"], object_pairs_hook=_unique), p)
        except (ValueError, KeyError, RecursionError, ApiProblem):
            raise _stale() from None
        digest = _command_digest(rev, mapping, row["expected_parent"], kind, body)
        current = _head(bp, row["sequence"], row["command_key"], digest)
        if (row["mapping_receipt"] != mapping or row["branch_id"] != branch or row["base_rev"] != rev
                or row["target_id"] != p["target_id"] or row["review_version"] != 1
                or digest != row["payload_digest"] or current != row["review_digest"]
                or (head and (current != predecessor or row["sequence"] != sequence - 1))):
            raise _stale()
        head = head or current
        predecessor, sequence = row["expected_parent"], row["sequence"]
        if kind == "withdraw_review":
            break
        if kind == "prediction":
            body["original"] = current
        if fields[kind] is None:
            fields[kind] = body
    else:
        if predecessor:
            raise _stale()
    if fields["revision"] and (not fields["prediction"]
                               or fields["revision"]["original"] != fields["prediction"]["original"]):
        raise _stale()
    receipt = _digest(["case-review-receipt/1", PURPOSE, binding, mapping, head, fields])
    return {**{k: p[k] for k in ("version", "base_rev", "target_id", "source_id", "source_sha256", "branch_id")},
            "blueprint_id": bp, "mapping_receipt": mapping, "review_head": head,
            "policy_binding": binding, "purpose": PURPOSE, "receipt": receipt, **fields}, selection, p


def _read(db, branch, rev, mapping, parent):
    with db.connection() as tx:
        tx.execute("BEGIN")
        state, _, _ = _load(tx, branch, rev, mapping)
        if parent is not None and (state["review_head"] or "") != parent:
            raise _stale()
        return state


@router.get("/{branch_id}/case-reviews")
def read_reviews(branch_id: str, request: Request) -> dict:
    q = request.query_params
    if (len(q.multi_items()) != len(q) or set(q) - {"base_rev", "mapping_receipt", "expected_parent"}
            or not re.fullmatch(r"0|[1-9][0-9]{0,15}", q.get("base_rev", ""))
            or int(q["base_rev"]) > 2**53 - 1
            or not re.fullmatch(case_receipt.HEX, q.get("mapping_receipt", ""))
            or (q.get("expected_parent") and not re.fullmatch(case_receipt.HEX, q["expected_parent"]))):
        raise _invalid()
    args = request.app.state.database, branch_id, int(q["base_rev"]), q["mapping_receipt"]
    state = _read(*args, q.get("expected_parent"))
    return _read(*args, state["review_head"] or "")


def _write(db, branch, command):
    rev, mapping, parent = command.base_rev, command.mapping_receipt, command.expected_parent
    key, kind = _sha(command.command_id), command.kind
    with db.write() as tx:
        state, selection, packet = _load(tx, branch, rev, mapping)
        bp = state["blueprint_id"]
        try:
            body = _validate(kind, command.body, packet)
        except ValidationError:
            raise _invalid() from None
        digest = _command_digest(rev, mapping, parent, kind, body)
        prior = tx.execute("SELECT * FROM case_reviews WHERE blueprint_id=? AND command_key=?", (bp, key)).fetchone()
        if prior:
            current = prior["review_digest"]
            if current != state["review_head"] or digest != prior["payload_digest"]:
                raise _stale()
        else:
            if (parent != state["review_head"] or (kind == "prediction" and state["prediction"])
                    or (kind == "revision" and (not state["prediction"]
                        or body["original"] != state["prediction"]["original"]))):
                raise _stale()
            sequence = tx.execute("SELECT COALESCE(MAX(sequence),0)+1 FROM case_reviews WHERE blueprint_id=?",
                                  (bp,)).fetchone()[0]
            current = _head(bp, sequence, key, digest)
            tx.execute("""INSERT INTO case_reviews(blueprint_id,sequence,mapping_sequence,branch_id,
                       base_rev,target_id,mapping_receipt,review_version,expected_parent,command_key,
                       payload_digest,review_digest,kind,body_json) VALUES (?,?,?,?,?,?,?,1,?,?,?,?,?,?)""",
                       (bp, sequence, selection, branch, rev, packet["target_id"], mapping, parent,
                        key, digest, current, kind, store._encoded(body)))
    return _read(db, branch, rev, mapping, current)


@router.post("/{branch_id}/case-reviews")
async def write_review(branch_id: str, request: Request) -> dict:
    if request.query_params or request.headers.get("content-type", "").split(";")[0].lower() != "application/json":
        raise _invalid()
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 100_000:
            raise _invalid()
        raw.extend(chunk)
    try:
        command = Command.model_validate(json.loads(raw.decode("utf8"), object_pairs_hook=_unique))
    except (ValueError, RecursionError):
        raise _invalid() from None
    try:
        return await run_in_threadpool(_write, request.app.state.database, branch_id, command)
    except sqlite3.OperationalError as error:
        if error.sqlite_errorcode not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            raise
        raise ApiProblem(503, "case_busy", "Notebook busy. Try the same change again later.") from None
