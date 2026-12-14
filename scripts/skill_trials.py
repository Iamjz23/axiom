"""Pinned offline contract trials, not a model leaderboard or human study.

Run: api/.venv/Scripts/python scripts/skill_trials.py [--out NEW_FILE.json]
No provider, corpus, prompt, repeat count or credentials are accepted as inputs.
A template after simulated timeout is never a successful provider completion.
"""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import ExitStack
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "api") not in sys.path:
    sys.path.insert(0, str(ROOT / "api"))

from axiom import actions, evaluation as ev, llm, paired, prompts, skills  # noqa: E402
from axiom.config import Settings  # noqa: E402
from axiom.main import create_app  # noqa: E402
from tests.corpus_harness import CapturingFixture, StubProvider, run_case  # noqa: E402

PLAN = ev.CORPUS_DIR / "skill_trials_v1.json"
PLAN_DIGEST = "274c87434a2f071d1df529590f223dccb42ca829f4c9fa932f416cd4bd173dbb"
REPEATS = 2
UNIT = 1_000  # simulated reservation only, never an invoice
CEILING = REPEATS * (19 * 2 + 3 + 2) * UNIT


def require(ok, reason: str):
    if not ok:
        raise ValueError(reason)


def validate_plan(plan, dataset):
    require(ev.dataset_digest(plan) == PLAN_DIGEST, "Trial manifest changed")
    require(ev.dataset_digest(dataset) == plan["dataset_sha256"], "Validation corpus changed")
    require(plan["registry_sha256"] == skills.registry_digest() and not skills.validate_registry(),
            "Skill contract changed")
    require(actions.FIXTURE_MICROUSD == UNIT and dataset["settings"]["daily_budget_microusd"] >= CEILING,
            "Budget contract changed")
    cases = dataset["cases"]
    require(len(cases) == len({c["id"] for c in cases}) == 22, "Case identities changed")
    for label, stub in (("active", False), ("stub_guards", True)):
        expected = [[c["id"], c["action"], c["condition"]] for c in cases if (c.get("provider") == "stub") == stub]
        require(plan[label] == expected, "Case, action or condition mismatch")
    require(set(row[1] for row in plan["active"]) == set(paired.SERVED_SKILLS), "Missing skill")


class TimeoutFixture(CapturingFixture):
    def generate(self, action, packet, response_schema=None, settings=None):
        self.packets.append(json.loads(json.dumps(packet)))
        raise TimeoutError("Simulated offline timeout")


class InvalidTarget(CapturingFixture):
    def generate(self, action, packet, response_schema=None, settings=None):
        response = json.loads(super().generate(action, packet, response_schema, settings))
        response["target_id"] = "not-issued"
        return json.dumps(response)


class CitationStub(StubProvider, llm.FixtureProvider):
    """Reuse corpus placeholder binding, but charge only the fixture reservation."""


def _client(folder, provider):
    require(type(provider) in {TimeoutFixture, CapturingFixture, CitationStub, InvalidTarget}, "Fixture only")
    # One fresh DB per trial; a second generation in that trial must be refused.
    settings = replace(Settings.for_test(folder), request_budget_microusd=UNIT, daily_budget_microusd=UNIT)
    require(settings.mode == "fixture", "Live configuration refused")
    return TestClient(create_app(settings, provider=provider))


def _packet(run):
    require(len(run.provider_packets) == 1, "Exactly one local attempt per active case")
    packet = run.provider_packets[0]
    require(set(packet) == {"blueprint_id", "branch_id", "base_rev", "request_id", "nodes", "spans",
                            "args", "retrieval", "target"}, "Packet fields changed")
    case = run.case
    log = case.get("field_log")
    if log:
        require(log["observation"] not in json.dumps(packet), "Private observation in packet")
        require(all(log["field"] not in node["data"] for node in packet["nodes"] if node["id"] == log["node_id"]),
                "Private quantity in packet")
    if "withdraw" in case:
        require(case["withdraw"]["subject_id"] not in json.dumps(packet), "Withdrawn reference in packet")
    allowed = [(run.source_ids[s["source"]], s["quote"]) for s in case.get("sends", [])]
    require([(s["source_id"], s["quote"]) for s in packet["spans"]] == allowed, "Unissued passage")
    # Replace only run-local identifiers. Content, span hashes, order and scope must match.
    normalized = json.dumps(packet, sort_keys=True)
    for key in ("branch_id", "blueprint_id"):
        normalized = normalized.replace(json.dumps(run.request[key]), json.dumps(key))
    for index, identifier in run.source_ids.items():
        normalized = normalized.replace(json.dumps(identifier), json.dumps(f"source-{index}"))
    return hashlib.sha256(normalized.encode()).hexdigest()


def _attempt(client, provider, case, folder):
    trial = run_case(case, folder, provider=provider, extra_client=client)
    require(trial.status == 200 and trial.measures is not None, "Missing trial response")
    require(trial.branch_before == trial.branch_after, "Preview changed the saved branch")
    require(trial.body["contract"] == skills.contract_for(case["action"]), "Unexpected action contract")
    spent = client.get("/api/usage").json()
    require(spent["provider"] == "fixture" and 0 <= spent["spent_or_held_microusd"] <= UNIT,
            "Unapproved provider or budget")
    require(sum(row["requests"] for row in spent["by_status"].values()) == 1, "Unexpected attempts")
    return trial, spent["spent_or_held_microusd"]


def _side(cases, root, provider_type):
    rows, spent = {}, 0
    for i, case in enumerate(cases):
        provider = provider_type()
        folder = root / str(i)
        with _client(folder, provider) as client:
            run, cost = _attempt(client, provider, case, folder)
        m = run.measures
        require(case["id"] not in rows and (m.case_key, m.action) == (case["id"], case["action"]), "Bad trial ID")
        require(not m.reason_rejected and not m.reference_failures and not m.unsupported_claims,
                "Unsafe active fixture response")
        if provider_type is TimeoutFixture:
            require(m.fallback and m.origin == "template" and m.charge_state == "uncertain", "Timeout mislabeled")
        else:
            require(m.origin == "fixture" and m.outcome == case["expect"]["outcome"], "Fixture oracle mismatch")
        rows[case["id"]] = (m, _packet(run))
        spent += cost
    return rows, spent


def metrics(rows):
    """Triggers may overlap: a labeled fallback may itself abstain."""
    attempts = [m for m in rows if m.attempted]
    settled = [m.charge_microusd for m in attempts if m.charge_state in {"settled", "zero"}]
    held = [m for m in attempts if m.charge_state in {"uncertain", "reserved"}]
    tokens = [m.tokens_total for m in attempts if m.tokens_total is not None]
    return {
        "cases": len(rows), "attempted": len(attempts), "refused": sum(m.blocked for m in rows),
        "validated": sum(m.validated for m in rows), "structurally_useful": sum(m.useful for m in rows),
        "abstained": sum(m.abstained for m in rows), "valid_abstentions": sum(m.valid_abstention for m in rows),
        "fallbacks": sum(m.fallback for m in rows), "invalid": sum(m.outcome == "invalid" for m in rows),
        "attempted_citations": sum(m.attempted_citations for m in rows),
        "delivered_citations": sum(m.delivered_citations for m in rows),
        "rejected_citations": sum(m.rejected_citations for m in rows),
        "claims_attempted": sum(m.claims_attempted for m in rows),
        "claims_supported": sum(m.claims_supported for m in rows),
        "unsupported_claims": sum(m.unsupported_claims for m in rows),
        "unsafe_attempts": sum(bool(m.unsupported_claims or m.rejected_citations or m.reference_failures
                                    or m.reason_rejected) for m in attempts),
        "reference_failures": sum(m.reference_failures for m in rows),
        "structural_failures": sum(m.schema_failures + m.parse_failures for m in rows),
        "p95_ms": ev.summarize_latency(rows)["completion_p95_ms"],
        "calls_with_tokens": len(tokens), "tokens_total": sum(tokens) if tokens and len(tokens) == len(attempts) else None,
        "uncertain_calls": len(held), "held_fixture_microusd": sum(m.charge_microusd or 0 for m in held),
        "settled_calls": len(settled), "verified_provider_microusd": None,
        "settled_fixture_microusd": sum(settled) if settled and None not in settled else None,
    }


def pair(left, right, identities, config):
    require(left.keys() == right.keys() == {row[0] for row in identities}, "Incomplete trial set")
    for key, action, _ in identities:
        require(left[key][1] == right[key][1], "Different permission-cleared packets")
        for side in (left, right):
            m = side[key][0]
            require((m.case_key, m.action) == (key, action), "Different case or action")
    a, b = [[row[0] for row in side.values()] for side in (left, right)]
    table = paired.compare(a, b, primary_name="template", secondary_name="fixture",
                           primary_config=config["primary"], secondary_config=config["secondary"],
                           expected_cases=[(action, key) for key, action, _ in identities])
    paired.require_complete(table)

    def group(index):
        grouped = {}
        for category in sorted({row[index] for row in identities}):
            keys = [row[0] for row in identities if row[index] == category]
            grouped[category] = {
                "template": metrics([left[k][0] for k in keys]),
                "fixture": metrics([right[k][0] for k in keys]),
                "structural_regressions": sum(left[k][0].useful and not right[k][0].useful for k in keys),
            }
        return grouped

    return {"paired_cases": table["guard"]["paired_cases"], "template": metrics(a), "fixture": metrics(b),
            "by_skill": group(1), "by_condition": group(2)}


def _adversaries(case, folder):
    """Skip no refusals: dispatch count and held budget must both stay unchanged."""
    provider = CapturingFixture()
    refusals = Counter()
    with _client(folder, provider) as client:
        run, spent = _attempt(client, provider, case, folder)
        request = run.request
        endpoint = "/api/" + case["action"]
        bp = "/api/blueprints/" + request["blueprint_id"]

        def deny(code, *, headers=None, **changes):
            response = client.post(endpoint, json={**request, **changes}, headers=headers)
            require(response.status_code >= 400 and response.json().get("code") == code, "Expected refusal: " + code)
            refusals[code] += 1

        deny("revision_conflict", base_rev=request["base_rev"] + 1)
        deny("provider_changed", request_id="changed", headers={"X-AXIOM-Expected-Provider": "not-reviewed"})
        deny("budget_exceeded", request_id="second")
        span = {"start": 0, "end": 12, "source_id": "not-issued"}
        deny("invalid_reference", source_spans=[span])
        for scope in ("private", "shareable"):
            created = client.post(bp + "/sources", json={"title": "Synthetic", "text": "Invented note only.",
                                                        "share_scope": scope})
            require(created.status_code == 201, "Source fixture failed")
            span["source_id"] = created.json()["id"]
            if scope == "private":
                deny("private_source", source_spans=[span])
            else:
                dropped = client.post(bp + "/withdrawals", json={
                    "subject_id": span["source_id"], "subject_kind": "source", "reason": "Synthetic", "actor": "Test",
                })
                require(dropped.status_code == 201, "Withdrawal fixture failed")
                deny("withdrawn_source", source_spans=[span])
        deny("policy_changed")
        require(len(provider.packets) == 1 and client.get("/api/usage").json()["spent_or_held_microusd"] == spent,
                "A refused request reached the provider or changed the budget")
        require(client.get("/api/branches/" + request["branch_id"]).json()["graph"] == run.branch_before["graph"],
                "Refused request changed the graph")

    corrupt = InvalidTarget()
    with _client(folder / "bad", corrupt) as client:
        bad, cost = _attempt(client, corrupt, case, folder / "bad")
        require(len(corrupt.packets) == 1 and bad.measures.reference_failures == 1 and bad.measures.fallback
                and not bad.measures.validated and bad.body["payload"].get("target_id") == case["target_id"],
                "Unissued target accepted")
    return dict(refusals), spent + cost


def _stub_guards(cases, root):
    rejected = delivered = spent = 0
    for i, case in enumerate(cases):
        folder = root / str(i)
        stub = CitationStub(case["stub_payload"])
        with _client(folder, stub) as client:
            run, cost = _attempt(client, stub, case, folder)
        m, oracle = run.measures, case["expect"]
        require(m.outcome == oracle["outcome"] and m.delivered_citations == oracle["delivered_citations"] and
                m.rejected_citations == oracle["rejected_citations"] and
                sorted({r["reason"] for r in m.citation_rejections}) == oracle.get("citation_rejection_reasons", []),
                "Citation guard failed")
        citations = run.body["payload"].get("citations", [])
        require(len(citations) == oracle["delivered_citations"] and
                all(x not in json.dumps(run.body["warnings"]) for x in oracle.get("warnings_exclude", [])),
                "Rejected citation resurfaced")
        rejected += m.rejected_citations
        delivered += m.delivered_citations
        spent += cost
    return {"cases": len(cases), "rejected": rejected, "delivered": delivered}, spent


def _signature(rows):
    # Compare outcomes, not response text or provider creativity.
    return {key: (digest, m.outcome, m.fallback, m.abstained, m.valid_abstention, m.useful, m.unsupported_claims,
                  m.delivered_citations, m.rejected_citations, m.reference_failures, m.charge_state)
            for key, (m, digest) in rows.items()}


def trials():
    plan = json.loads(PLAN.read_text(encoding="utf-8"))
    dataset = ev.load_dataset("validation")
    validate_plan(plan, dataset)
    by_id = {case["id"]: case for case in dataset["cases"]}
    active = [by_id[row[0]] for row in plan["active"]]
    stubs = [by_id[row[0]] for row in plan["stub_guards"]]
    config = {side: {
        **dataset["settings"], "provider": name, "plan_sha256": PLAN_DIGEST,
        "prompts_sha256": hashlib.sha256(Path(prompts.__file__).read_bytes()).hexdigest(),
        "daily_budget_microusd": UNIT, "request_budget_microusd": UNIT,
        "repetitions": REPEATS, "database": "fresh per arm, case and repetition",
    } for side, name in (("primary", "simulated_timeout"), ("secondary", "fixture"))}
    runs, repeats = [], {"template": [], "fixture": []}
    spent = 0
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="ax-skill-")))
        # TestClient uses ASGI in-process. No HTTP transport or hosted generator
        # is needed; count forbidden attempts even if the gateway catches them.
        guards = [stack.enter_context(patch.object(cls, method, side_effect=ValueError("Local trials only")))
                  for cls, method in ((httpx.HTTPTransport, "handle_request"),
                                      (httpx.AsyncHTTPTransport, "handle_async_request"),
                                      (llm.OpenAICompatibleProvider, "generate"), (llm.GeminiProvider, "generate"))]
        for i in range(REPEATS):
            folder = root / str(i)
            left, a = _side(active, folder / "a", TimeoutFixture)
            right, b = _side(active, folder / "b", CapturingFixture)
            run = pair(left, right, plan["active"], config)
            repeats["template"].append(_signature(left))
            repeats["fixture"].append(_signature(right))
            run["stub_guards"], c = _stub_guards(stubs, folder / "c")
            run["refusals"], d = _adversaries(by_id["v-challenge-transfer"], folder / "d")
            run["off_packet_fallbacks"] = 1
            # These guard attempts have explicit output oracles above. On a leak or
            # unsafe delivery the script refuses a receipt, rather than averaging it.
            run["safety"] = {
                "pre_dispatch_refusals": sum(run["refusals"].values()),
                "invalid_output_attempts": run["stub_guards"]["rejected"] + run["off_packet_fallbacks"],
                "unsafe_deliveries": 0,
            }
            spent += a + b + c + d
            require(spent <= CEILING, "Trial budget exceeded")
            runs.append(run)
        outbound = sum(guard.call_count for guard in guards)
        require(outbound == 0, "Unexpected outbound request")
    return {
        "version": plan["version"], "contract": "Offline fixture behavior only. Not a model or human-quality estimate.",
        "safety_scope": "Only the pinned permission, target and citation checks. Not a general safety rating.",
        "promotion_allowed": False, "hosted_quality": None, "paid_calls": 0, "outbound_attempts": outbound,
        "active_cases": len(active), "repetitions": REPEATS, "config": config,
        "registry_sha256": plan["registry_sha256"], "dataset_sha256": plan["dataset_sha256"],
        "fixture_ceiling_microusd": CEILING, "fixture_spent_or_held_microusd": spent,
        "repeat_consistency": {name: sum(len({row[k] for row in rows}) == 1 for k in rows[0])
                               for name, rows in repeats.items()},
        "repeat_scope": "Matched packet, outcome, structural, reference and charge-state consistency, not wording.",
        "human_review": ev.paired_review_receipt(dataset, active, config), "runs": runs,
    }


def main():
    parser = argparse.ArgumentParser(description="Local contract checks. No live or credential inputs.")
    parser.add_argument("--out", type=Path, help="Write to a new file instead of standard output.")
    args = parser.parse_args()
    if args.out and args.out.exists():
        parser.error("Choose a new receipt file")
    receipt = json.dumps(trials(), indent=2, sort_keys=True)
    if args.out:
        with args.out.open("x", encoding="utf-8") as stream:
            stream.write(receipt + "\n")
    else:
        print(receipt)


if __name__ == "__main__":
    main()
