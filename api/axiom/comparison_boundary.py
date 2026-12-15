"""Comparison boundary /1. Compare authorized raw graphs, never public aliases.

Mirror web/src/domain/comparisonBoundary.ts and the hand-declared dictionary
fixtures/studio/comparison-boundaries-v1.json. A matched arithmetic comparison
does not grant authority, validate a solver result or permit disclosure.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, get_args

from .graph import GraphIn
from .store import _text_term

Purpose = Literal["local", "portable", "recommendation", "priority_test"]
Reason = Literal[
    "unavailable", "version", "volume", "currency", "payer", "owner", "buyer_deadline",
    "unit", "period", "cohort", "load", "quality", "outcome", "gate_scope", "authority",
    "reviewer", "condition", "measurement", "policy_source", "order", "case_identity",
    "policy", "resource", "retry", "route", "unknown_owner", "unknown_reviewer",
]


@dataclass(frozen=True)
class Boundary:
    level: Literal["unavailable", "standalone", "scenario", "matched"]
    reasons: tuple[Reason, ...]


@dataclass(frozen=True, repr=False)
class _Scope:
    """Local only. Do not copy private comparison operands into any receipt."""
    version: int
    demand: object
    outcome: object
    rules: tuple
    splits: tuple
    resources: tuple
    retries: tuple
    shape: tuple


def describe(graph: GraphIn | None) -> _Scope | None:
    if graph is None:
        return None
    version = graph.schema_version
    nodes = sorted(graph.nodes, key=lambda n: n.id.encode("utf-16-be"))

    def family(name):
        return tuple(n.data for n in nodes if n.data.family == name)

    demand, outcome, splits = family("demand"), family("economics"), family("decision")
    if (len(demand) != 1 or len(outcome) != 1 or
            (len(splits) != 2 if version >= 3 else len(splits) > version - 1)):
        return None
    rules = tuple(((n.id, n.data.family, g.id), g) for n in nodes for g in n.data.gates)
    resources = retries = shape = ()
    if version >= 3:
        # The order and identities of pool claims matter, their seconds do not.
        resources = tuple((n.id, n.data.resourceId, tuple(c.resourceId for c in n.data.extraResources)
                           if n.data.family == "process" else ())
                          for n in nodes if n.data.family in ("constraint", "process"))
        retries = tuple((n.id, tuple((e.ordinal, e.caseId, e.trigger, e.secondOutcome)
                                     for e in n.data.retryEvents))
                        for n in nodes if n.data.family == "process" and n.data.retryEvents)
        paths = sorted((e.source, e.sourceHandle or "", e.relation, e.targetHandle or "", e.target)
                       for e in graph.edges if e.relation in ("flows_to", "uses_resource"))
        shape = tuple((n.id, n.data.family) for n in nodes), tuple(paths)
    return _Scope(version, demand[0], outcome[0], rules, splits, resources, retries, shape)


def _cohort(d):
    observed = (tuple((c.id, c.route, c.source) for c in d.observedCases)
                if d.observedCases is not None else None)
    return d.standardCases, d.exceptionCases, d.missingCases, d.jointCounts, observed


def classify_scopes(a: _Scope | None, b: _Scope | None, purpose: Purpose) -> Boundary:
    if purpose not in get_args(Purpose):
        raise ValueError("Unknown comparison purpose")
    if a is None or b is None:
        return Boundary("unavailable", ("unavailable",))
    reasons: list[Reason] = []

    def check(diff: bool, reason: Reason):
        if diff and reason not in reasons:
            reasons.append(reason)

    l, r = a.demand, b.demand
    check(a.version != b.version, "version")
    check(l.requestedUnits != r.requestedUnits, "volume")
    check(l.currency != r.currency or a.outcome.currency != b.outcome.currency, "currency")
    check(a.outcome.perspective != b.outcome.perspective, "payer")
    check(_text_term(l.decisionOwner) != _text_term(r.decisionOwner), "owner")
    check(l.buyerMaxDays != r.buyerMaxDays, "buyer_deadline")
    check(_text_term(l.unitLabel) != _text_term(r.unitLabel)
          or _text_term(l.unitOfWork) != _text_term(r.unitOfWork), "unit")
    check(_text_term(l.period) != _text_term(r.period), "period")
    check(_text_term(l.cohort) != _text_term(r.cohort), "cohort")
    check(_text_term(l.committedLoad) != _text_term(r.committedLoad), "load")
    check(_text_term(l.qualityFloor) != _text_term(r.qualityFloor), "quality")
    check(_text_term(l.outcomeDefinition) != _text_term(r.outcomeDefinition), "outcome")

    if [key for key, _ in a.rules] != [key for key, _ in b.rules]:
        check(True, "gate_scope")
    else:
        for (_, g), (_, h) in zip(a.rules, b.rules, strict=True):
            check(g.state != h.state, "authority")
            check(g.reviewer != h.reviewer, "reviewer")
            check(g.condition != h.condition, "condition")
            check(g.measured != h.measured, "measurement")
            check(g.sourceId != h.sourceId, "policy_source")
    check(len(a.splits) != len(b.splits), "route")
    for x, y in zip(a.splits, b.splits):
        check((x.holdGate, x.holdPlacement) != (y.holdGate, y.holdPlacement), "gate_scope")
        check(x.order != y.order, "order")
        check(_cohort(x) != _cohort(y), "case_identity")
        check((x.attribute, x.standardWhen, x.missing) != (y.attribute, y.standardWhen, y.missing), "policy")
    if a.version >= 3 and b.version >= 3:
        check(a.resources != b.resources, "resource")
        check(a.retries != b.retries, "retry")
        check(a.shape != b.shape, "route")
    if reasons:
        priority = (purpose == "priority_test" and a.version == 2 and reasons == ["order"]
                    and all(d.observedCases is None and d.order != "observed" for d in a.splits + b.splits))
        return Boundary("scenario" if priority else "standalone", tuple(reasons))
    if purpose == "recommendation":
        check(not _text_term(l.decisionOwner), "unknown_owner")
        check(any(not _text_term(g.reviewer) for _, g in a.rules), "unknown_reviewer")
        check(any(g.state != "pass" for _, g in a.rules), "authority")
    return Boundary("scenario" if reasons else "matched", tuple(reasons))


def classify_pair(left: GraphIn | None, right: GraphIn | None, purpose: Purpose = "local") -> Boundary:
    return classify_scopes(describe(left), describe(right), purpose)
