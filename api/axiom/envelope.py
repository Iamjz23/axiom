"""One authorization envelope for every outward rendering (handbook M1.4, F05).

Export (Markdown), print and the export drawer's preview used to be composed from
three separate reads (sources, observations, blockers) that could each observe a
different moment, and the blocker read only looked at direct links. This module
answers the whole question in ONE read transaction and returns it in full.

Coverage today: the web client consumes this envelope for the `markdown` and
`print` destinations and for the on-screen export preview (which asks for
`markdown`), and the provider-packet path (`actions._run`) reads the `provider`
envelope before it builds a packet: a withdrawn or blocked card, claim or source
span is refused by name and never reaches the model. `clipboard` is an accepted
destination name with a correctly bound envelope, but there is no clipboard path
yet; do not read this module as proof that it is covered.
The envelope holds:

* the source and field-log scopes in force now,
* the transitive blocker set with the reason path for each blocked fact
  (`store.outward_blockers`: missing or cyclic ancestry blocks),
* the withdrawal record's current withdrawals (W3c), which remove their subject,
* the fact ids and claim cards the destination may carry,
* the branch revision the permission was decided for,
* a policy revision (a digest of the scope state), an id, and a short lifetime.

The client builds the artifact from this payload only. A permission read that
fails here is a 5xx and the client must treat it as "nothing may leave"; there is
no partial answer to fall back on. Withdrawal controls future AXIOM outputs;
a file already downloaded has its own lifecycle (handbook 125).
"""

from __future__ import annotations

import hashlib
import json
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Iterator, Literal
from uuid import uuid4

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from . import plan_boundary, store
from .errors import ApiProblem
from .imports.projection import effective_scope
from .studio_state import PRACTICE_VERSION

router = APIRouter(prefix="/api")

Destination = Literal["markdown", "print", "provider", "clipboard"]
DESTINATIONS = ("markdown", "print", "provider", "clipboard")

# Short on purpose: a prepared artifact is a statement about the sharing state at
# one moment. After this the client must prepare again.
ENVELOPE_TTL = timedelta(minutes=5)

# How many prepared print artifacts one server process remembers. Expired ones are
# dropped first; past the cap the oldest go, and a forgotten artifact is refused as
# unknown, which is the safe direction.
PRINT_REGISTRY_LIMIT = 256


def _now() -> datetime:
    """The clock the envelope uses. One seam so expiry can be exercised exactly."""
    return datetime.now(timezone.utc)

FACT_IDS = (
    "requested_units",
    "served",
    "contribution",
    "minutes",
    "price",
    "capacity",
    "rate",
    "fee",
    "money_summary",
    "claims",
    "selection",
    "assumptions",
    "bottlenecks",
)
_CUMULATIVE = ("served", "contribution", "minutes", "fee", "money_summary")
_EVERYTHING = tuple(fact for fact in FACT_IDS if fact != "claims")
_QUANTITIES = {
    "activeSeconds",
    "setupSeconds",
    "availableSeconds",
    "unitPriceCents",
    "fixedWeeklyCents",
    "requestedUnits",
    "elapsedDays",
}
_FIELD_FACT = {
    "requestedUnits": "requested_units",
    "unitPriceCents": "price",
    "fixedWeeklyCents": "money_summary",
    "availableSeconds": "capacity",
    "activeSeconds": "minutes",
    "setupSeconds": "minutes",
}


class _Pinned:
    """A Database look-alike whose connection is one already-open transaction.

    `store.outward_blockers` opens its own connection. Handing it this wrapper
    makes the blocker read happen inside the same snapshot as the scopes read
    here, without copying the traversal logic.
    """

    def __init__(self, connection) -> None:
        self._connection = connection

    @contextmanager
    def connection(self) -> Iterator:
        yield self._connection


def _generation(blueprint_id: str, branch_id: str, branch_revision: int, destination: str, policy_revision: str) -> str:
    """Identifies the exact state a prepared artifact describes.

    It changes when the branch is saved, when any source, observation or dependency
    changes scope, and when the destination differs. An artifact prepared under one
    generation cannot be released under another.
    """
    return "gen_" + _digest([blueprint_id, branch_id, branch_revision, destination, policy_revision])[:16]


def _stamp(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def _digest(value: object) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def permitted_facts(
    nodes: list[dict],
    *,
    source_scopes: dict[str, str],
    branch_logs: dict[str, str],
    private_log_count: int,
    blocked: list[str],
    withdrawn_claims: set[str] | frozenset[str] = frozenset(),
) -> dict:
    """The server's decision of which facts and claim cards may leave.

    This follows `web/src/domain/permittedFacts.ts::permissionsFor` rule for
    rule, because the envelope is the authority the client must agree with. The
    client takes the union of both withholdings, so a drift can only withhold
    more, never less.
    """
    private_sources = sum(1 for scope in source_scopes.values() if scope == "private")
    restricted = private_sources > 0 or private_log_count > 0
    withheld: set[str] = set()

    for node in nodes:
        data = node.get("data") or {}
        for field, meta in (data.get("fieldMeta") or {}).items():
            claim_id = (meta or {}).get("claimId") if isinstance(meta, dict) else None
            if field not in _QUANTITIES or not claim_id:
                continue
            if branch_logs.get(claim_id) == "shareable":
                continue
            fact = _FIELD_FACT.get(field)
            if fact:
                withheld.add(fact)
            withheld.update(_CUMULATIVE)

    if blocked:
        withheld.update(_EVERYTHING)
    if restricted:
        withheld.update(_EVERYTHING)

    def claim_scope(node: dict) -> str:
        data = node.get("data") or {}
        if data.get("family") != "evidence":
            return "unattributed"
        source_id = data.get("sourceId")
        if not source_id or source_id not in source_scopes:
            return "unattributed"
        return "shareable" if source_scopes[source_id] == "shareable" else "private"

    evidence = [node for node in nodes if (node.get("data") or {}).get("family") == "evidence"]
    if restricted and evidence and not any(claim_scope(node) == "shareable" for node in evidence):
        withheld.add("claims")

    blocked_children = set(blocked)

    def claim_blocked(node: dict) -> bool:
        node_id = node.get("id")
        return any(
            f"{kind}:{node_id}" in blocked_children
            for kind in ("field", "calculation", "document", "selection")
        )

    claim_ids = [
        node["id"]
        for node in evidence
        if "claims" not in withheld
        and not claim_blocked(node)
        and node["id"] not in withdrawn_claims
        and (not restricted or claim_scope(node) == "shareable")
    ]
    return {
        "restricted": restricted,
        "permitted_fact_ids": [fact for fact in FACT_IDS if fact not in withheld],
        "withheld_fact_ids": [fact for fact in FACT_IDS if fact in withheld],
        "permitted_claim_ids": sorted(claim_ids),
    }


def read_envelope(db, blueprint_id: str, destination: str, branch_id: str | None, *, local_only: bool = False) -> dict:
    if destination not in DESTINATIONS:
        raise ApiProblem(
            422,
            "unknown_destination",
            f"Destination must be one of {', '.join(DESTINATIONS)}.",
        )
    with db.connection() as connection:
        # One deferred read transaction: every SELECT below, including the ones
        # inside outward_blockers, sees the same committed state. A permission
        # change committed meanwhile is simply not part of this envelope; it
        # changes the policy revision of the next one.
        # The dual-format export pins both branch reads in one outer
        # transaction. Never commit or roll back a transaction we did not start.
        own_tx = not connection.in_transaction
        if own_tx:
            connection.execute("BEGIN")
        try:
            blueprint = connection.execute(
                "SELECT id FROM blueprints WHERE id=?", (blueprint_id,)
            ).fetchone()
            if blueprint is None:
                raise ApiProblem(404, "not_found", "That blueprint does not exist.")
            if not local_only:
                store.require_outward(connection, blueprint_id)
            if branch_id is None:
                branch = connection.execute(
                    "SELECT id, rev, graph_json FROM branches WHERE blueprint_id=? "
                    "ORDER BY (parent_id IS NOT NULL), rowid LIMIT 1",
                    (blueprint_id,),
                ).fetchone()
            else:
                branch = connection.execute(
                    "SELECT id, rev, graph_json FROM branches WHERE id=? AND blueprint_id=?",
                    (branch_id, blueprint_id),
                ).fetchone()
            if branch is None:
                raise ApiProblem(404, "not_found", "That branch is not part of this blueprint.")

            sources = [
                {
                    "id": row["id"],
                    "source_key": row["source_key"],
                    "version": row["version"],
                    # DATA-2: the effective scope. A projection whose raw version or
                    # header moved, or a raw file whose header is no longer fully
                    # cleared, is private here whatever its stored column says.
                    "scope": effective_scope(connection, row),
                    "captured_at": row["captured_at"],
                    "source_type": row["source_type"],
                }
                for row in connection.execute(
                    "SELECT * FROM sources WHERE blueprint_id=? ORDER BY rowid",
                    (blueprint_id,),
                ).fetchall()
            ]
            logs = [
                {
                    "id": row["id"],
                    "branch_id": row["branch_id"],
                    "node_id": row["node_id"],
                    "input_key": row["input_key"],
                    "source_id": row["source_id"],
                    "scope": row["share_scope"],
                }
                for row in connection.execute(
                    "SELECT id, branch_id, node_id, input_key, source_id, share_scope "
                    "FROM field_logs WHERE blueprint_id=? ORDER BY rowid",
                    (blueprint_id,),
                ).fetchall()
            ]
            links = [
                [
                    row["id"],
                    row["child_kind"],
                    row["child_id"],
                    row["parent_kind"],
                    row["parent_id"],
                    row["permission"],
                    row["reviewed_scope"],
                ]
                for row in connection.execute(
                    "SELECT id, child_kind, child_id, parent_kind, parent_id, permission, "
                    "reviewed_scope FROM claim_dependencies WHERE blueprint_id=? ORDER BY id",
                    (blueprint_id,),
                ).fetchall()
            ]
            practice = connection.execute(
                "SELECT 1 FROM studio_imports WHERE blueprint_id=? AND json_extract(metadata_json,'$.practice')=?",
                (blueprint_id, PRACTICE_VERSION),
            ).fetchone() is not None
            blockers = store.outward_blockers(_Pinned(connection), blueprint_id)
            withdrawn = store.withdrawn_subjects(connection, blueprint_id)
            graph = json.loads(branch["graph_json"])
        finally:
            if own_tx:
                connection.execute("ROLLBACK")

    nodes = graph.get("nodes", [])
    source_scopes = {source["id"]: source["scope"] for source in sources}
    branch_logs = {log["id"]: log["scope"] for log in logs if log["branch_id"] == branch["id"]}
    private_logs = sum(1 for log in logs if log["scope"] == "private")
    permitted = permitted_facts(
        nodes,
        source_scopes=source_scopes,
        branch_logs=branch_logs,
        private_log_count=private_logs,
        blocked=blockers["blocked"],
        withdrawn_claims={w["subject_id"] for w in withdrawn if w["subject_kind"] == "claim"},
    )

    policy_revision = _digest(
        {
            "sources": [[s["id"], s["version"], s["scope"]] for s in sources],
            "logs": [[log["id"], log["scope"]] for log in logs],
            "links": links,
            "blocked": blockers["blocked"],
            "withdrawn": [[w["subject_kind"], w["subject_id"], w["withdrawal_id"]] for w in withdrawn],
        }
    )
    issued = _now()
    return {
        "envelope_id": f"env_{uuid4().hex[:16]}",
        "generation_id": _generation(
            blueprint_id, branch["id"], branch["rev"], destination, policy_revision
        ),
        "blueprint_id": blueprint_id,
        "branch_id": branch["id"],
        "branch_revision": branch["rev"],
        "destination": destination,
        "policy_revision": policy_revision,
        "issued_at": _stamp(issued),
        "expires_at": _stamp(issued + ENVELOPE_TTL),
        "ttl_seconds": int(ENVELOPE_TTL.total_seconds()),
        "sources": sources,
        # PROOF-2: a notebook whose every stored source is synthetic is a rehearsal; the
        # client prints the synthetic label on every document it builds from this envelope.
        "synthetic": practice or (bool(sources) and all(s["source_type"] == "synthetic" for s in sources)),
        "logs": logs,
        "blocked": blockers["blocked"],
        "reasons": blockers["reasons"],
        "withdrawn": withdrawn,
        "restricted": permitted["restricted"],
        "permitted_fact_ids": permitted["permitted_fact_ids"],
        "withheld_fact_ids": permitted["withheld_fact_ids"],
        "permitted_claim_ids": permitted["permitted_claim_ids"],
        "permitted_fingerprint": _digest(
            [
                policy_revision,
                branch["rev"],
                permitted["permitted_fact_ids"],
                permitted["permitted_claim_ids"],
            ]
        ),
    }


class PrintRegistry:
    """Prepared print artifacts this process has issued, by envelope id.

    A print is prepared in one step (the envelope is fetched and the page is
    composed) and released in another (just before the printer is called). The
    registry is what lets the second step name what the first step prepared. It
    is deliberately in memory: after a restart every prepared artifact is
    "unknown" and must be prepared again.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, dict] = {}

    def remember(self, envelope: dict) -> None:
        expires = datetime.strptime(envelope["expires_at"], "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=timezone.utc
        )
        with self._lock:
            now = _now()
            for key in [k for k, v in self._items.items() if v["expires"] <= now]:
                del self._items[key]
            while len(self._items) >= PRINT_REGISTRY_LIMIT:
                del self._items[next(iter(self._items))]
            self._items[envelope["envelope_id"]] = {
                "blueprint_id": envelope["blueprint_id"],
                "branch_id": envelope["branch_id"],
                "generation_id": envelope["generation_id"],
                "expires": expires,
            }

    def get(self, envelope_id: str) -> dict | None:
        with self._lock:
            return self._items.get(envelope_id)

    def forget(self, envelope_id: str) -> None:
        with self._lock:
            self._items.pop(envelope_id, None)


def _registry(request: Request) -> PrintRegistry:
    state = request.app.state
    registry = getattr(state, "print_registry", None)
    if registry is None:
        registry = PrintRegistry()
        state.print_registry = registry
    return registry


class PrintRelease(BaseModel):
    model_config = ConfigDict(extra="forbid")

    envelope_id: str = Field(min_length=1, max_length=64)
    generation_id: str = Field(min_length=1, max_length=64)


def release_print(db, registry: PrintRegistry, blueprint_id: str, body: PrintRelease) -> dict:
    """Refuse a prepared print that is expired, unknown or from an older generation.

    Checked again at the moment of printing against the CURRENT state: a source
    withdrawn, an observation re-scoped or a branch saved since the artifact was
    prepared changes the generation, and the page that was prepared must not print.
    """
    prepared = registry.get(body.envelope_id)
    if prepared is None or prepared["blueprint_id"] != blueprint_id:
        raise ApiProblem(
            404,
            "print_unknown",
            "That print was not prepared here, or the app restarted. Prepare it again.",
        )
    if _now() >= prepared["expires"]:
        registry.forget(body.envelope_id)
        raise ApiProblem(
            410,
            "print_expired",
            "The prepared print has expired. Prepare it again before printing.",
        )
    if body.generation_id != prepared["generation_id"]:
        raise ApiProblem(
            409,
            "print_generation_mismatch",
            "That print belongs to a different generation than the one prepared. Prepare it again.",
        )
    current = read_envelope(db, blueprint_id, "print", prepared["branch_id"])
    if current["generation_id"] != prepared["generation_id"]:
        registry.forget(body.envelope_id)
        raise ApiProblem(
            409,
            "print_generation_mismatch",
            "The sharing state or the branch changed after this print was prepared. "
            "Prepare it again.",
        )
    return {
        "released": True,
        "envelope_id": body.envelope_id,
        "generation_id": prepared["generation_id"],
        "released_at": _stamp(_now()),
        "expires_at": _stamp(prepared["expires"]),
    }


@router.get("/blueprints/{blueprint_id}/outward-envelope")
def outward_envelope(
    blueprint_id: str,
    request: Request,
    destination: Destination = Query(...),
    branch_id: str | None = Query(default=None),
) -> dict:
    """The single authorization payload an export, print or packet is built from."""
    with request.app.state.database.connection() as connection:
        connection.execute("BEGIN")
        envelope = read_envelope(_Pinned(connection), blueprint_id, destination, branch_id)
        branch = connection.execute("SELECT graph_json FROM branches WHERE id=? AND blueprint_id=?",
                                    (envelope["branch_id"], blueprint_id)).fetchone()
        if branch is None:
            raise ApiProblem(404, "not_found", "That branch is not part of this blueprint.")
        plan_boundary.require_legacy(branch["graph_json"])
    if destination == "print":
        _registry(request).remember(envelope)
    return envelope


@router.post("/blueprints/{blueprint_id}/print-artifacts/release")
def release_print_artifact(blueprint_id: str, body: PrintRelease, request: Request) -> dict:
    """The last check before the printer: current, unexpired and the same generation."""
    return release_print(request.app.state.database, _registry(request), blueprint_id, body)
