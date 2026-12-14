"""Minimal walk-in board projection; only called for fully permitted envelopes.

Never serialize a card into this payload. Adding a graph field, brief, person,
comment, source or future evidence type must not add it to an export.
"""

from __future__ import annotations

from .errors import ApiProblem
from .graph import GraphIn
from .studio import KPI, Staffing


# Public vocabulary, not an interpolation of titles from the notebook.
_FAMILIES = {
    "demand": "Demand", "process": "Step", "constraint": "Pool", "decision": "Split",
    "economics": "Outcome", "evidence": "Evidence", "action": "Action",
}
_TITLES = {
    "demand": {"Invoices arriving", "Repair requests", "Quote requests", "Onboarding tickets"},
    "process": {
        "Check invoice details", "Review matched invoices", "Resolve invoice exceptions",
        "Check work order", "Book the technician", "Reconcile deal terms", "Review discount",
        "Clarify requirements", "Verify configuration", "Human draft review", "Verify prepared inputs",
    },
    "constraint": {"Clerk time", "Reviewer time"},
    "decision": {"PO match?"},
    "economics": {"Release after review"},
}
_PLAN_TITLES = {
    "constraint": {"Signer time", "Translator time"},
    "decision": {"Approval needed?"},
    "process": {"File ordinary records", "Record sign-off"},
}
_FIELDS = {
    "demand": ("requestedUnits", "unitPriceCents", "promisedDays", "buyerMaxDays", "elapsedDays"),
    "process": ("activeSeconds", "queueWaitSeconds", "setupSeconds", "batchSize", "reworkBps",
                "rateCentsPerHour", "unitCents", "repeatCents", "setupCents"),
    "constraint": ("availableSeconds",),
    "decision": ("order", "missing", "holdPlacement", "standardCases", "exceptionCases",
                 "missingCases", "baselineSeconds"),
    "economics": ("fixedWeeklyCents", "variableCentsPerUnit", "variableBasis"),
}
_METRICS = {
    "revenue_cents": "Modeled revenue", "contribution_cents": "Modeled contribution",
    "held_cases": "Cases held", "deferred_cases": "Cases deferred",
    "exception_cases": "Exceptions", "released_cases": "Cases released",
    "pool_demand_seconds": "Work requested", "pool_used_seconds": "Work performed",
}


def blocked(*targets):
    return ApiProblem(409, "export_blocked", "Resolve sharing and evidence before exporting.",
                      {"targets": sorted(set(targets))})


def contract(graph: GraphIn) -> tuple:
    """Only pair comparable scopes. Private contract text is compared here, never returned."""
    demand = [n.data for n in graph.nodes if n.data.family == "demand"]
    economics = [n.data for n in graph.nodes if n.data.family == "economics"]
    decisions = [n.data for n in graph.nodes if n.data.family == "decision"]
    if len(demand) != 1 or len(economics) != 1 or len(decisions) > 1:
        raise blocked("review")
    d = demand[0]
    sequence = None
    if decisions:
        split = decisions[0]
        sequence = (split.attribute, split.standardWhen, split.missing, split.holdGate,
                    split.holdPlacement, split.order, split.standardCases, split.exceptionCases,
                    split.missingCases, tuple((c.id, c.route) for c in split.observedCases or []))
    # Changing who can release a case (or when) is not a capacity improvement.
    # Compare the original gate records here, before reviewer and source aliases
    # erase differences. A different rule can still be exported on its own.
    approvals = tuple(
        (n.id, n.data.family, tuple(n.data.gates))
        for n in sorted(graph.nodes, key=lambda n: n.id) if n.data.gates
    )
    return (graph.schema_version, d.requestedUnits, d.unitLabel, d.cohort, d.unitOfWork,
            d.period, d.qualityFloor, d.outcomeDefinition, d.buyerMaxDays, d.committedLoad,
            d.decisionOwner, d.currency, economics[0].currency or "CAD",
            economics[0].perspective, sequence, approvals)


def plan_contract(graph: GraphIn) -> tuple:
    """Work seconds, prices and capacities are interventions, never identities.

    Compare the *original* terms. Distinct reviewers, raw case keys, pool
    assignments or checks may intentionally get the same aliases on different
    standalone exports; matching after that transformation would be unsafe.
    """
    demand = [n.data for n in graph.nodes if n.data.family == "demand"]
    outcome = [n.data for n in graph.nodes if n.data.family == "economics"]
    if graph.schema_version not in (3, 4) or len(demand) != 1 or len(outcome) != 1:
        raise blocked("review")
    d, end = demand[0], outcome[0]
    rows = []
    for node in sorted(graph.nodes, key=lambda n: n.id):
        data = node.data
        # Scope, placement, reviewer, adjudication and binding remain local.
        rule = tuple((g.id, g.state, g.reviewer, g.condition, g.measured, g.sourceId) for g in data.gates)
        terms = ()
        if data.family == "decision":
            terms = (data.attribute, data.standardWhen, data.missing, data.holdGate, data.holdPlacement,
                     data.order, data.standardCases, data.exceptionCases, data.missingCases,
                     data.jointCounts, tuple((c.id, c.route) for c in data.observedCases or []))
        elif data.family == "process":
            terms = (data.resourceId, tuple(c.resourceId for c in data.extraResources),
                     tuple((e.ordinal, e.caseId, e.trigger, e.secondOutcome) for e in data.retryEvents))
        elif data.family == "constraint":
            terms = (data.resourceId,)
        rows.append((node.id, data.family, rule, terms))
    paths = sorted((e.source, e.sourceHandle or "", e.relation, e.targetHandle or "", e.target)
                   for e in graph.edges if e.relation in ("flows_to", "uses_resource"))
    return (graph.schema_version, d.requestedUnits, d.unitLabel, d.cohort, d.unitOfWork, d.period,
            d.qualityFloor, d.outcomeDefinition, d.buyerMaxDays, d.committedLoad, d.currency,
            end.currency, end.perspective, rows, paths)


def _aliases(values, prefix):
    return {key: f"{prefix}{i}" for i, key in enumerate(dict.fromkeys(values), 1)}


def _ordered(values, prefix):
    # Routed pools/gates have a deterministic JS string order, including after 9.
    keys = sorted(set(values), key=lambda s: s.encode("utf-16-be"))
    return dict(zip(keys, sorted(_aliases(keys, prefix).values())))


class Aliases:
    """Both sides share aliases, even when a fork inserts a new process or wire."""

    def __init__(self, graphs: list[GraphIn]):
        nodes = [n for graph in graphs for n in graph.nodes]
        self.advanced = graphs[-1].schema_version in (3, 4)
        alias = _ordered if self.advanced else _aliases
        self.nodes = alias([n.id for n in nodes], "n")
        self.edges = alias([e.id for graph in graphs for e in graph.edges], "e")
        # The full cohort is checked before this map is used. Never derive
        # an event's identity from ordinal alone when a raw key was supplied.
        self.observed = self.advanced and any(n.data.family == "decision" and
                                             n.data.observedCases is not None for n in nodes)
        pool_ids = []
        gate_ids = set()
        for n in nodes:
            if n.data.family == "constraint":
                key = n.id if n.data.resourceId is None else n.data.resourceId
                if not key.strip():
                    raise blocked("review")
                pool_ids.append(key)
            elif n.data.family == "process" and n.data.resourceId:
                pool_ids.append(n.data.resourceId)
            elif n.data.family == "decision" and n.data.holdGate:
                gate_ids.add(n.data.holdGate)
            gate_ids.update(g.id for g in n.data.gates)
        if any(not key.replace("\ufeff", "").strip() for key in (*gate_ids, *pool_ids)):
            # The routed compiler refuses blank identifiers. Do not repair
            # one into an apparently valid approval or pool during redaction.
            raise blocked("review")
        self.pools = _ordered(pool_ids, "p")
        reviewers = [g.reviewer.strip() for n in nodes for g in n.data.gates if (g.reviewer or "").strip()]
        if self.advanced:
            # Preserve JS code-unit order on BOTH sides of the one reserved ID.
            # Equality is exact: two distinct reviewers must not become one.
            self.gates = {**_ordered((k for k in gate_ids if k < "delivery_window"), "a"),
                          **_ordered((k for k in gate_ids if k > "delivery_window"), "g"),
                          "delivery_window": "delivery_window"}
            self.reviewers = _ordered(reviewers, "Reviewer ")
        else:
            self.gates = _ordered(gate_ids - {"delivery_window"}, "g")
            self.gates["delivery_window"] = "delivery_window"
            self.reviewers = _aliases((r.lower() for r in reviewers), "Reviewer ")

    def _node(self, node):
        key, d = self.nodes[node.id], node.data
        ordinal = int(key[1:])
        title = d.title if d.title in _TITLES.get(d.family, ()) else f"{_FAMILIES[d.family]} {ordinal}"
        if self.advanced and d.title in _PLAN_TITLES.get(d.family, ()):
            title = d.title
        data = {"family": d.family, "title": title, "currency": d.currency, "gates": []}
        for field in _FIELDS.get(d.family, ()):
            if field != "queueWaitSeconds" or field in d.model_fields_set:
                data[field] = getattr(d, field)
        if d.family == "constraint":
            data["resourceId"] = self.pools[d.resourceId if d.resourceId is not None else node.id]
        if d.family == "process" and d.resourceId:
            data["resourceId"] = self.pools[d.resourceId]
        if self.advanced and d.family == "process":
            if "extraResources" in d.model_fields_set:
                data["extraResources"] = [
                    {"resourceId": self.pools[c.resourceId], "activeSeconds": c.activeSeconds,
                     "rateCentsPerHour": c.rateCentsPerHour} for c in d.extraResources
                ]
            if "retryEvents" in d.model_fields_set:
                # case_set has already validated the exact ordinal, key and path.
                # The only synthetic keys allowed are generated SS/SE/ES/EE slots.
                data["retryEvents"] = [
                    {"ordinal": e.ordinal, "caseId": f"c{e.ordinal}" if self.observed else e.caseId,
                     "trigger": e.trigger, "secondOutcome": e.secondOutcome} for e in d.retryEvents
                ]
        for gate in d.gates:
            alias = {"id": self.gates[gate.id], "state": gate.state}
            if reviewer := (gate.reviewer or "").strip():
                alias["reviewer"] = self.reviewers[reviewer if self.advanced else reviewer.lower()]
            data["gates"].append(alias)
        if d.family == "decision":
            if self.advanced and d.jointCounts is not None:
                data["jointCounts"] = {k: getattr(d.jointCounts, k) for k in ("ss", "se", "es", "ee")}
            if d.holdGate:
                data["holdGate"] = self.gates[d.holdGate]
            if d.observedCases is not None:
                keys = {case.id.strip() for case in d.observedCases}
                if "" in keys or len(keys) != len(d.observedCases):
                    # Anonymization must never repair an invalid cohort.
                    raise blocked("review")
                data["observedCases"] = [{"id": f"c{i}", "route": c.route}
                                         for i, c in enumerate(d.observedCases, 1)]
        # Never forward arbitrary key names, including inside provenance.
        data["provenance"] = {field: d.provenance[field]
                              for field in (*_FIELDS.get(d.family, ()), "observedCases")
                              if field in d.provenance and field in data}
        return {"id": key, "type": "card", "data": data,
                "position": {"x": ((ordinal-1) % 5) * 260, "y": ((ordinal-1) // 5) * 200}}

    def _metadata(self, metadata, graph):
        if not metadata:
            return None
        lens = metadata["lens"]
        if lens not in {"role_mastery", "owner_pl", "client_pitch"} or len(metadata["domain_kpis"]) != 2:
            raise blocked("review")
        cards = {n.id: n.data.family for n in graph.nodes}
        result = {"lens": lens, "domain_kpis": [], "node_context": {}, "shadow_work": [], "confidence": {}}
        for raw in metadata["domain_kpis"]:
            k = KPI.model_validate(raw)
            label = _METRICS[k.binding]
            output = {"binding": k.binding, "label": label, "unit": k.unit,
                      "why_it_matters": f"{label} for this modeled week."}
            if k.pool_id:
                # Never redirect a stale KPI to a different pool.
                output["pool_id"] = self.pools.setdefault(k.pool_id, f"p{len(self.pools)+1}")
            result["domain_kpis"].append(output)
        if metadata.get("staffing"):
            staff = Staffing.model_validate(metadata["staffing"])
            if cards.get(staff.constraint_id) == "constraint":
                result["staffing"] = {"constraint_id": self.nodes[staff.constraint_id],
                                      "seconds_per_person": staff.seconds_per_person}
        for i, item in enumerate(metadata["shadow_work"], 1):
            key = item["node_id"]
            if cards.get(key) in ("process", "decision"):
                result["shadow_work"].append({
                    "node_id": self.nodes[key], "label": f"Manual follow-up {i}", "confidence": "base_rate",
                })
        return result

    def board(self, graph: GraphIn, metadata) -> dict:
        # GraphIn validated every handle against its relation and both card families.
        edges = [{
            "id": self.edges[e.id], "source": self.nodes[e.source], "target": self.nodes[e.target],
            "relation": e.relation, "sourceHandle": e.sourceHandle, "targetHandle": e.targetHandle,
            **({"contextLabel": e.contextLabel} if e.contextLabel else {}),
        } for e in graph.edges]
        return {"graph": {"schema_version": graph.schema_version,
                          "nodes": [self._node(n) for n in graph.nodes], "edges": edges},
                "meta": self._metadata(metadata, graph)}
