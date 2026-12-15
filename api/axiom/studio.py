"""Versioned AXIOM intake: one strict, offline contract for CLI and HTTP.

This layer validates structure and references. It never estimates a KPI or
evaluates a submitted expression; the two client engines own the arithmetic.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, ValidationError, field_validator, model_validator

from .errors import ApiProblem
from .graph import GraphIn
from .schemas import StrictModel

MAX_BYTES = 4 * 1024 * 1024
Name = Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")]
Note = Annotated[str, Field(min_length=1, max_length=500, pattern=r"\S")]
NodeKey = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")]


class Context(StrictModel):
    why_insiders_keep_it: Note
    hidden_tax: Note
    discovery_question: Note


class Shadow(StrictModel):
    node_id: NodeKey
    label: Name
    confidence: Literal["base_rate"]


class Quoted(StrictModel):
    kind: Literal["quoted"]
    source_label: Name
    source_excerpt: Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]


class Assumption(StrictModel):
    kind: Literal["base_rate", "missing"]


Confidence = Annotated[Quoted | Assumption, Field(discriminator="kind")]


class Staffing(StrictModel):
    constraint_id: NodeKey
    seconds_per_person: int = Field(ge=1, le=10**9)


class KPI(StrictModel):
    label: Name
    why_it_matters: Note
    unit: Literal["currency", "cases", "seconds"]
    binding: Literal[
        "revenue_cents", "contribution_cents", "held_cases", "deferred_cases",
        "exception_cases", "released_cases", "pool_demand_seconds", "pool_used_seconds",
    ]
    pool_id: Name | None = None

    @model_validator(mode="after")
    def typed_output(self) -> "KPI":
        unit = "currency" if self.binding.endswith("_cents") else self.binding.rsplit("_", 1)[1]
        if self.unit != unit or (self.pool_id is not None) != (unit == "seconds"):
            raise ValueError("Studio: KPI unit or pool does not match its binding.")
        return self


class StudioGraph(GraphIn):
    schema_version: Literal[2]

    @model_validator(mode="after")
    def executable_paths(self) -> "StudioGraph":
        nodes = {node.id: node.data for node in self.nodes}
        demand = [key for key, data in nodes.items() if data.family == "demand"]
        end = [key for key, data in nodes.items() if data.family == "economics"]
        splits = [data for data in nodes.values() if data.family == "decision"]
        if len(demand) != 1 or len(end) != 1 or len(splits) > 1:
            raise ValueError("Studio: one demand, one outcome and at most one split are required.")
        routes: dict[str, list[str]] = {}
        wires: dict[str, str] = {}
        pools: set[str] = set()
        for key, data in nodes.items():
            if key in {"__proto__", "constructor", "prototype"}:
                raise ValueError("Studio: reserved node ID.")
            if data.family == "constraint":
                if not data.resourceId or not data.resourceId.strip() or data.resourceId in pools:
                    raise ValueError("Studio: name each resource pool once.")
                pools.add(data.resourceId)
            if (any(m.claimId for m in data.fieldMeta.values()) or any(g.sourceId for g in data.gates)
                    or getattr(data, "sourceId", None)):
                raise ValueError("Studio: quote an excerpt instead of importing notebook-local IDs.")
        for edge in self.edges:
            if edge.relation == "flows_to":
                routes.setdefault(edge.source, []).append(edge.target)
            elif edge.relation == "uses_resource":
                if edge.target in wires:
                    raise ValueError("Studio: a step cannot draw from two resource wires.")
                wires[edge.target] = nodes[edge.source].resourceId
        # GraphIn allows incomplete drafts. An external scenario instead needs
        # a single reachable component, every path terminating at the outcome.
        visiting: set[str] = set()
        visited: set[str] = set()

        def walk(key: str) -> None:
            if key in visiting:
                raise ValueError("Studio: a volume path contains a cycle.")
            if key in visited:
                return
            visiting.add(key)
            data = nodes[key]
            expected = {"demand": 1, "process": 1, "decision": 2, "economics": 0}[data.family]
            if len(routes.get(key, ())) != expected:
                raise ValueError("Studio: complete each volume path to the outcome.")
            if data.family == "process":
                if splits and (
                    not data.activeSeconds or data.activeSeconds > 86_400
                    or (data.batchSize or 1) != 1 or data.setupSeconds or data.reworkBps
                ):
                    raise ValueError(
                        "Studio: routed steps need 1..86400 active seconds, one case, no setup or repeat pass."
                    )
                pool = wires.get(key) or data.resourceId
                if pool not in pools or (data.resourceId and pool != data.resourceId):
                    raise ValueError("Studio: a process must use one declared, unambiguous resource.")
            for child in routes.get(key, ()):
                walk(child)
            visiting.remove(key)
            visited.add(key)

        walk(demand[0])
        if not any(nodes[key].family == "process" for key in visited) or any(
            key not in visited for key, item in nodes.items() if item.family in ("process", "decision")
        ):
            raise ValueError("Studio: include all work steps in the flow.")
        if splits:
            split = splits[0]
            first = routes[demand[0]][0]
            if nodes[first].family != "decision" and nodes[routes[first][0]].family != "decision":
                raise ValueError("Studio: at most one intake step may precede the split.")
            gate_ids = {gate.id for item in nodes.values() for gate in item.gates}
            if split.holdGate and split.holdGate not in gate_ids:
                raise ValueError("Studio: a hold must refer to a gate on this board.")
            volume = nodes[demand[0]].requestedUnits
            declared = (split.standardCases, split.exceptionCases, split.missingCases)
            if split.observedCases is not None:
                cases = split.observedCases
                if (not cases or split.order != "observed" or len(cases) != volume
                        or len({row.id.strip() for row in cases}) != len(cases) or any(not c.id.strip() for c in cases)):
                    raise ValueError("Studio: observations require unique IDs, observed order and matching demand.")
                counts = Counter(row.route for row in cases)
                if any(value is not None and value != counts[route]
                       for value, route in zip(declared, ("standard", "exception", "unknown"))):
                    raise ValueError("Studio: observed and declared route counts conflict.")
                missing = counts["unknown"]
            else:
                if (split.order == "observed" or None in declared[:2]
                        or sum(v or 0 for v in declared) != volume):
                    raise ValueError("Studio: declared routes must add up to demand.")
                missing = split.missingCases
            if missing and not split.missing:
                raise ValueError("Studio: choose a disposition for unclassified work.")
        return self


class StudioImport(StrictModel):
    version: Literal[1]
    title: Name
    mode: Literal["business", "career", "workflow"]
    graph: StudioGraph
    lens: Literal["role_mastery", "owner_pl", "client_pitch"]
    domain_kpis: list[KPI] = Field(min_length=2, max_length=2)
    staffing: Staffing | None = None
    node_context: dict[NodeKey, Context] = Field(max_length=200)
    shadow_work: list[Shadow] = Field(min_length=2, max_length=3)
    confidence: dict[NodeKey, dict[Name, Confidence]] = Field(max_length=200)

    @field_validator("version", mode="before")
    @classmethod
    def exact_version(cls, v):
        if type(v) is not int:
            raise ValueError("Studio: version must be integer 1.")
        return v

    @model_validator(mode="after")
    def bound_metadata(self) -> "StudioImport":
        cards = {node.id: node.data for node in self.graph.nodes}
        pools = {k: data.resourceId for k, data in cards.items() if data.family == "constraint"}
        if self.staffing and self.staffing.constraint_id not in pools:
            raise ValueError("Studio: staffing must name a constraint card.")
        if len({(k.binding, k.pool_id) for k in self.domain_kpis}) != 2:
            raise ValueError("Studio: provide two different KPI outputs.")
        if any(k.pool_id and k.pool_id not in pools.values() for k in self.domain_kpis):
            raise ValueError("Studio: KPI pool is not present.")
        if set(self.node_context) != set(cards) or not set(self.confidence) <= set(cards):
            raise ValueError("Studio: supply context for every card and reference only existing cards.")
        if (len({item.label.strip().casefold() for item in self.shadow_work}) != len(self.shadow_work)
                or any(s.node_id not in cards or cards[s.node_id].family not in ("process", "decision")
                       for s in self.shadow_work)):
            raise ValueError("Studio: describe two or three distinct failure loops on work or decision cards.")
        for key, data in cards.items():
            tags = self.confidence.get(key, {})
            fields = data.model_dump(exclude_unset=True)
            quantities = {k for k, v in fields.items() if type(v) in (int, float) or v is None}
            if not quantities <= set(tags) or not set(tags) <= set(fields):
                raise ValueError("Studio: give confidence for each numeric or missing value on its own card.")
            if fields.get("observedCases") and not isinstance(tags.get("observedCases"), Quoted):
                raise ValueError("Studio: observed case lists need a quoted source.")
            for field, tag in tags.items():
                if field in {"provenance", "fieldMeta", "family"} or (tag.kind == "missing") != (fields[field] is None):
                    raise ValueError("Studio: missing means null; do not imply a measured value.")
            expected = {"quoted": "observed", "base_rate": "assumed", "missing": "unknown"}
            if any(field not in tags or value != expected[tags[field].kind]
                   for field, value in data.provenance.items()):
                raise ValueError("Studio: provenance must agree with field confidence.")
        return self


def import_schema() -> dict:
    # StudioImport v1 accepts only schema 2. Do not advertise a schema 3
    # decision field the current intake cannot accept, even as null.
    schema = StudioImport.model_json_schema()
    schema["$defs"]["DecisionCard"]["properties"].pop("jointCounts")
    for field in ("extraResources", "retryEvents"):
        schema["$defs"]["ProcessCard"]["properties"].pop(field)
    for model in ("JointCounts", "ExtraResource", "RetryEvent"):
        schema["$defs"].pop(model)
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", **schema}


def _unique_keys(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ApiProblem(422, "invalid_studio_import", "A duplicate JSON key is not allowed.")
        out[key] = value
    return out


def _bad_constant(_):
    raise ValueError("non-finite JSON")


def parse_packet(data: bytes) -> StudioImport:
    if len(data) > MAX_BYTES:
        raise ApiProblem(413, "studio_import_too_large", "Keep a Studio import at or below 4 MiB.")
    try:
        obj = json.loads(data.decode("utf-8-sig"), object_pairs_hook=_unique_keys, parse_constant=_bad_constant)
        # Reject lone surrogates before SQLite or a JSON response encounters one.
        json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf-8")
        return StudioImport.model_validate(obj, strict=True)
    except ValidationError as exc:
        # Never echo an excerpt, an observed record or the submitted JSON in an error.
        first = exc.errors(include_input=False, include_url=False, include_context=False)[0]
        msg = first["msg"].partition("Studio: ")[2] if first["msg"].startswith("Value error, Studio: ") else ""
        where = ".".join(str(k) for k in first["loc"] if isinstance(k, int) or k in StudioImport.model_fields)
        raise ApiProblem(422, "invalid_studio_import", msg or f"Invalid Studio field: {where or 'packet'}.") from None
    except (ValueError, UnicodeError, RecursionError):
        raise ApiProblem(422, "invalid_studio_import", "Expected strict UTF-8 JSON.") from None


def validate_path(file: Path) -> StudioImport:
    with file.open("rb") as stream:
        return parse_packet(stream.read(MAX_BYTES + 1))
