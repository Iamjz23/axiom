"""Shared harness for the EVAL-1/EVAL-2 corpora.

The cases are data (fixtures/evaluation/*.json). This module turns one case into
a fresh blueprint, the sources it needs, an optional private observation, an
optional withdrawal and one action request, then returns the response, the exact
packet the provider saw and the branch before/after.

It is not a test module: both the evaluation tests and the release receipt use
it, and keeping the interpretation of the corpus in one place is what makes the
dataset numbers comparable between runs.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.evaluation import EvaluationMeasures, score_blocked
from axiom.llm import FixtureProvider
from axiom.main import create_app
from axiom.skills_api import router as skills_router


def _card(node_id: str, family: str, **data: Any) -> dict[str, Any]:
    payload = {"family": family, **data}
    if "title" not in payload:
        payload["title"] = node_id.replace("-", " ").title()
    return {
        "id": node_id,
        "type": "card",
        "position": {"x": 0, "y": 0},
        "data": payload,
    }


def _flow(edge_id: str, source: str, target: str) -> dict[str, Any]:
    return {
        "id": edge_id,
        "source": source,
        "target": target,
        "sourceHandle": "volume_out",
        "targetHandle": "volume_in",
        "relation": "flows_to",
    }


def _resource(edge_id: str, source: str, target: str) -> dict[str, Any]:
    return {
        "id": edge_id,
        "source": source,
        "target": target,
        "sourceHandle": "resource_out",
        "targetHandle": "resource_in",
        "relation": "uses_resource",
    }


def accounting() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            _card("demand", "demand", title="Bookkeeping packets", requestedUnits=4, unitOfWork="packet", actor="Client"),
            _card(
                "identify",
                "process",
                title="Identify case",
                actor="Desk clerk",
                tag="Rule Check",
                resourceId="desk",
                batchSize=1,
                activeSeconds=480,
                setupSeconds=0,
            ),
            _card(
                "review",
                "process",
                title="Reviewer sign-off",
                actor="Reviewer",
                tag="Human Liability",
                resourceId="reviewer",
                batchSize=1,
                activeSeconds=1080,
                setupSeconds=0,
                gates=[{"id": "authorized_reviewer", "state": "pass"}],
            ),
            _card("pool", "constraint", title="Reviewer minutes", resourceId="reviewer", availableSeconds=7200),
            _card("score", "economics", title="Cases released", currency="CAD", perspective="firm"),
            _card("claim-1", "evidence", title="First-pass completeness", quote="Two of four packets were complete.", review="assumed"),
            _card("challenge", "action", title="Challenge the rescue", verb="Challenge"),
        ],
        "edges": [
            _flow("f1", "demand", "identify"),
            _flow("f2", "identify", "review"),
            _flow("f3", "review", "score"),
            _resource("p1", "pool", "review"),
        ],
    }


def ungrounded() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            _card("demand", "demand", title="Claim files", requestedUnits=5, unitOfWork="claim", actor="Adjuster"),
            _card("triage", "process", title="Intake triage", actor="", tag="Unstructured Intake"),
            _card("score", "economics", title="Claims released", currency="CAD"),
        ],
        "edges": [_flow("f1", "demand", "triage"), _flow("f2", "triage", "score")],
    }


def zero() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            _card("demand", "demand", title="Sterilised trays", requestedUnits=8, unitOfWork="tray", actor="Dental nurse"),
            _card(
                "autoclave",
                "process",
                title="Autoclave release",
                actor="Nurse",
                resourceId="autoclave",
                activeSeconds=0,
                gates=[{"id": "cycle_complete", "state": "pass"}],
                reworkBps=0,
            ),
            _card("pool", "constraint", title="Autoclave minutes", resourceId="autoclave", availableSeconds=0),
            _card("score", "economics", title="Trays released", currency="CAD", fixedWeeklyCents=0, variableBasis="excluded"),
            _card("claim-1", "evidence", title="Cycle log is complete", quote="Every tray logged a complete cycle.", review="supported"),
        ],
        "edges": [_flow("f1", "demand", "autoclave"), _flow("f2", "autoclave", "score"), _resource("p1", "pool", "autoclave")],
    }


def empty() -> dict[str, Any]:
    return {"schema_version": 1, "nodes": [], "edges": []}


def transfer() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            _card("demand", "demand", title="Temperature-controlled samples", requestedUnits=3, unitOfWork="sample", actor="Courier"),
            _card("intake", "process", title="Sample intake", actor="Lab tech", tag="Rule Check", resourceId="bench", activeSeconds=600, setupSeconds=0),
            _card("pool", "constraint", title="Bench minutes", resourceId="bench", availableSeconds=3600),
            _card("score", "economics", title="Samples accepted", currency="CAD"),
        ],
        "edges": [_flow("f1", "demand", "intake"), _flow("f2", "intake", "score"), _resource("p1", "pool", "intake")],
    }


def unseen() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            _card("demand", "demand", title="Cold-chain samples", requestedUnits=6, unitOfWork="sample", actor="Courier"),
            _card(
                "intake",
                "process",
                title="Scanner intake",
                actor="Lab tech",
                tag="Rule Check",
                resourceId="scanner",
                activeSeconds=600,
                setupSeconds=0,
                gates=[{"id": "chain_ok", "state": "pass"}],
            ),
            _card("second-check", "process", title="Reviewer second check", actor="Reviewer", tag="Human Liability"),
            _card("pool", "constraint", title="Scanner minutes", resourceId="scanner", availableSeconds=3600),
            _card("score", "economics", title="Samples accepted", currency="CAD"),
            _card("challenge", "action", title="Challenge the intake", verb="Challenge"),
        ],
        "edges": [_flow("f1", "demand", "intake"), _flow("f2", "intake", "second-check"), _flow("f3", "second-check", "score"), _resource("p1", "pool", "intake")],
    }


def withdrawn() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            _card("demand", "demand", title="Bookkeeping packets", requestedUnits=4, unitOfWork="packet", actor="Client"),
            _card("review", "process", title="Reviewer sign-off", actor="Reviewer", resourceId="reviewer", activeSeconds=1080),
            _card("score", "economics", title="Cases released", currency="CAD"),
            _card("claim-1", "evidence", title="Completeness claim", quote="Two of four packets were complete.", review="assumed"),
        ],
        "edges": [_flow("f1", "demand", "review"), _flow("f2", "review", "score")],
    }


def marine() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            _card("demand", "demand", title="Survey handovers", requestedUnits=2, unitOfWork="survey", actor="Port agent"),
            _card(
                "surveyor",
                "process",
                title="Surveyor handover",
                actor="Surveyor",
                tag="Human Liability",
                resourceId="surveyor",
                activeSeconds=5400,
                gates=[{"id": "report_signed", "state": "pass"}],
            ),
            _card("pool", "constraint", title="Surveyor minutes", resourceId="surveyor", availableSeconds=10800),
            _card("score", "economics", title="Surveys handed over", currency="CAD"),
            _card("claim-1", "evidence", title="Report signature", quote="The report is signed before the vessel sails.", review="supported"),
        ],
        "edges": [_flow("f1", "demand", "surveyor"), _flow("f2", "surveyor", "score"), _resource("p1", "pool", "surveyor")],
    }


def conflict() -> dict[str, Any]:
    return accounting()


GRAPH_BUILDERS = {
    "accounting": accounting,
    "ungrounded": ungrounded,
    "zero": zero,
    "empty": empty,
    "transfer": transfer,
    "unseen": unseen,
    "withdrawn": withdrawn,
    "marine": marine,
    "conflict": conflict,
}


class CapturingFixture(FixtureProvider):
    """The fixture provider, plus the exact packet it was given.

    Subclassing keeps `isinstance(..., FixtureProvider)` true, so the origin,
    budget and charge semantics stay the fixture's; a wrapper would be recorded
    as a live provider by accident.
    """

    def __init__(self) -> None:
        self.packets: list[dict[str, Any]] = []

    def generate(self, action, packet, response_schema=None, settings=None):  # type: ignore[override]
        self.packets.append(json.loads(json.dumps(packet)))
        return super().generate(action, packet, response_schema, settings)


class StubProvider:
    """A provider whose output is data in the corpus, for citation conditions."""

    name = "stub"

    def __init__(self, payload: dict[str, Any]) -> None:
        self.payload = payload

    def generate(self, action, packet, response_schema=None, settings=None):  # type: ignore[override]
        return json.dumps(self.payload)


@dataclass
class CaseRun:
    case: dict[str, Any]
    status: int
    body: dict[str, Any]
    provider_packets: list[dict[str, Any]]
    branch_before: dict[str, Any]
    branch_after: dict[str, Any]
    request: dict[str, Any]
    source_ids: dict[int, str] = field(default_factory=dict)
    measures: EvaluationMeasures | None = None

    @property
    def code(self) -> str:
        return str(self.body.get("code") or "")

    def record(self) -> dict[str, Any]:
        assert self.measures is not None
        return self.measures.as_record()


def _client(tmp_path: Path, provider=None) -> TestClient:
    app = create_app(Settings.for_test(tmp_path), provider=provider)
    # main.py must include this line in production; the harness mounts it so the
    # new skill routes are exercised through the real app factory today.
    app.include_router(skills_router)
    return TestClient(app)


def run_case(
    case: dict[str, Any],
    tmp_path: Path,
    *,
    provider=None,
    extra_client: TestClient | None = None,
) -> CaseRun:
    graph_name = str(case.get("graph"))
    if graph_name not in GRAPH_BUILDERS:
        raise KeyError(f"case {case.get('id')!r} names an unknown graph {graph_name!r}")
    is_stub = case.get("provider") == "stub"
    # An explicit CapturingFixture must still hand its packets back; passing a
    # provider used to skip capture entirely, leaving the paired receipt with an
    # empty packet allowlist.
    capturing = provider if isinstance(provider, CapturingFixture) else None
    if provider is None:
        if is_stub:
            provider = StubProvider(case["stub_payload"])
        else:
            capturing = CapturingFixture()
            provider = capturing
    client = extra_client or _client(tmp_path, provider=provider)
    created = client.post(
        "/api/blueprints",
        json={"title": f"Corpus {case['id']}", "mode": "business", "graph": GRAPH_BUILDERS[graph_name]()},
    )
    assert created.status_code == 201, created.text
    blueprint_id = created.json()["blueprint"]["id"]
    branch_id = created.json()["branch_id"]

    source_ids: dict[int, str] = {}
    for index, source in enumerate(case.get("sources") or []):
        response = client.post(
            f"/api/blueprints/{blueprint_id}/sources",
            json={
                "title": source["title"],
                "text": source["text"],
                "share_scope": source.get("share_scope", "shareable"),
            },
        )
        assert response.status_code == 201, response.text
        source_ids[index] = response.json()["id"]

    log = case.get("field_log")
    if log:
        response = client.post(
            f"/api/branches/{branch_id}/logs",
            json={
                "base_rev": 0,
                "node_id": log["node_id"],
                "observed_at": log.get("observed_at", "2026-11-02"),
                "source_type": log.get("source_type", "operator_report"),
                "sample_scope": log.get("sample_scope", "one rescue"),
                "observation": log["observation"],
                "verdict": log.get("verdict", "unresolved"),
            },
        )
        assert response.status_code == 201, response.text
        log_id = response.json()["id"]
        branch = client.get(f"/api/branches/{branch_id}").json()
        graph = branch["graph"]
        for node in graph["nodes"]:
            if node["id"] == log["node_id"]:
                node["data"].setdefault("fieldMeta", {})[log["field"]] = {
                    "claimId": log_id,
                    "unit": log.get("unit"),
                }
        saved = client.put(
            f"/api/branches/{branch_id}",
            json={"base_rev": branch["rev"], "graph": graph},
        )
        assert saved.status_code == 200, saved.text

    withdrawal = case.get("withdraw")
    if withdrawal:
        response = client.post(
            f"/api/blueprints/{blueprint_id}/withdrawals",
            json={
                "subject_kind": withdrawal["subject_kind"],
                "subject_id": withdrawal["subject_id"],
                "reason": withdrawal["reason"],
                "actor": withdrawal["actor"],
            },
        )
        assert response.status_code == 201, response.text

    branch = client.get(f"/api/branches/{branch_id}").json()
    base_rev = branch["rev"]
    sends = case.get("sends") or []
    spans = []
    for send in sends:
        source = case["sources"][send["source"]]
        text = source["text"]
        quote = send["quote"]
        occurrence = int(send.get("occurrence", 1))
        start = -1
        for _ in range(occurrence):
            start = text.find(quote, start + 1)
        assert start >= 0, f"case {case['id']}: quote {quote!r} is not in its source"
        spans.append({"source_id": source_ids[send["source"]], "start": start, "end": start + len(quote)})

    stub_payload = case.get("stub_payload")
    if stub_payload is not None and isinstance(provider, StubProvider):
        rendered = json.dumps(stub_payload)
        for index, source_id in source_ids.items():
            rendered = rendered.replace(f"$SOURCE_{index}", source_id)
        provider.payload = json.loads(rendered)

    request = {
        "request_id": f"req-{case['id']}",
        "blueprint_id": blueprint_id,
        "branch_id": branch_id,
        "base_rev": base_rev,
        "target_id": case.get("target_id"),
        "source_spans": spans,
        "args": case.get("args") or {},
    }
    before = client.get(f"/api/branches/{branch_id}").json()
    response = client.post(f"/api/{case['action']}", json=request)
    after = client.get(f"/api/branches/{branch_id}").json()
    body = response.json() if response.content else {}
    packets = capturing.packets if capturing is not None else []
    if response.status_code == 200:
        measures = EvaluationMeasures.from_record(body["measures"], case["id"])
    else:
        measures = score_blocked(case["action"], case["id"], str(body.get("code") or f"http_{response.status_code}"))
    return CaseRun(
        case=case,
        status=response.status_code,
        body=body,
        provider_packets=packets,
        branch_before=before,
        branch_after=after,
        request=request,
        source_ids=source_ids,
        measures=measures,
    )
