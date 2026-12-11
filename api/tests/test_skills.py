"""AI-1: the registry is complete, inspectable and bound to real responses.

These tests hold the registry to the code rather than to prose: every served
action has a contract, every contract names a schema the action model accepts,
the rubric strings are the evaluation instrument's own criteria, every named test
exists, and every response carries a reason tied to a node and permitted evidence.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import actions, evaluation, fixtures, skills
from axiom.config import Settings
from axiom.llm import FixtureProvider
from axiom.main import create_app
from axiom.skills_api import router as skills_router
from tests.corpus_harness import GRAPH_BUILDERS

ROOT = Path(__file__).resolve().parents[2]

SKILL_REQUESTS: dict[str, dict] = {
    "deconstruct": {"args": {"topic": "accounting intake", "mode": "business"}},
    "challenge": {"args": {}, "target_id": "review"},
    "rewire": {"args": {"option": "default", "desired_outcome": "Fewer late packets"}},
    "stress": {"args": {"lever": "capacity", "magnitude_bps": 2500}, "target_id": "review"},
    "audit": {"args": {"scope": "evidence"}},
    "teach-defend": {"args": {"mode": "teach"}},
    "drill": {"args": {"phase": "mechanism", "families": ["capacity_and_bottleneck"]}},
    "battle-card": {"args": {"format": "interview"}},
}


def client_with_skills(tmp_path: Path, provider=None) -> TestClient:
    app = create_app(Settings.for_test(tmp_path), provider=provider)
    # The production include line lives in api/axiom/main.py, which this worker
    # does not edit; the test mounts the same router the release must mount.
    app.include_router(skills_router)
    return TestClient(app)


def branch_with_source(client: TestClient) -> dict:
    created = client.post(
        "/api/blueprints",
        json={"title": "Skills", "mode": "business", "graph": GRAPH_BUILDERS["accounting"]()},
    ).json()
    blueprint_id = created["blueprint"]["id"]
    branch_id = created["branch_id"]
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={
            "title": "Reviewer note",
            "text": "The reviewer signs the packet after the first-pass check.",
            "share_scope": "shareable",
        },
    ).json()
    return {
        "blueprint_id": blueprint_id,
        "branch_id": branch_id,
        "source": source,
        "spans": [{"source_id": source["id"], "start": 0, "end": 52}],
    }


def request_body(context: dict, skill: str) -> dict:
    spec = SKILL_REQUESTS[skill]
    return {
        "request_id": f"req-{skill}",
        "blueprint_id": context["blueprint_id"],
        "branch_id": context["branch_id"],
        "base_rev": 0,
        "target_id": spec.get("target_id"),
        "source_spans": context["spans"],
        "args": spec["args"],
    }


def test_the_registry_covers_every_action_and_no_ghost() -> None:
    contracts = {contract["skill_id"]: contract for contract in skills.SKILLS}
    assert set(contracts) == set(actions.MODELS) == set(skills.SKILL_IDS)
    assert len(contracts) == 8
    for contract in contracts.values():
        assert contract["version"] == skills.REGISTRY_VERSION
        assert contract["owner"]
        assert contract["input_schema"]["type"] == "object"
        assert contract["permission_scope"]["mutates_branch"] is False
        assert contract["permission_scope"]["envelope"] == "provider"
        assert "draft" in contract["allowed_outcomes"]
    # The rubric vocabulary is the instrument's, not a parallel list.
    for skill_id, contract in contracts.items():
        assert tuple(contract["rubric"]) == skills.RUBRICS[skill_id]
    assert len(skills.registry_digest()) == 64


def test_every_named_test_case_still_exists() -> None:
    skills.validate_test_cases(ROOT)


def test_an_incomplete_contract_is_refused_with_reasons() -> None:
    broken = skills.contract_for("deconstruct")
    broken["owner"] = ""
    broken["allowed_outcomes"] = ["draft", "made_up"]
    broken["test_cases"] = []
    with pytest.raises(skills.SkillRegistryError) as refused:
        skills.validate_registry([broken])
    text = str(refused.value)
    assert "owner is empty" in text
    assert "outside the vocabulary" in text
    assert "fewer than two test cases" in text


def test_the_registry_names_only_tests_that_exist(tmp_path: Path) -> None:
    root = tmp_path / "checkout"
    (root / "api" / "tests").mkdir(parents=True)
    with pytest.raises(skills.SkillRegistryError) as refused:
        skills.validate_test_cases(root)
    assert "is missing" in str(refused.value)


@pytest.mark.parametrize("skill", skills.SKILL_IDS)
def test_every_action_returns_a_permitted_reason(tmp_path: Path, skill: str) -> None:
    fresh = tmp_path / skill
    client = client_with_skills(fresh)
    context = branch_with_source(client)
    response = client.post(f"/api/{skill}", json=request_body(context, skill))
    assert response.status_code == 200, response.text
    body = response.json()
    contract = skills.contract_for(skill)
    assert body["contract"] == contract
    assert body["reason"]["node_id"] in {
        node["id"] for node in client.get(f"/api/branches/{context['branch_id']}").json()["graph"]["nodes"]
    }
    assert body["reason"]["evidence_id"] == "ex_1"
    assert body["reason"]["evidence_kind"] == "excerpt"
    assert body["reason"]["evidence_state"] == "bound"
    assert body["reason"]["text"].strip()
    measures = body["measures"]
    # The rubric the registry publishes is exactly the one the response was
    # measured by: no local extra criterion and none silently dropped.
    assert set(measures["criteria_met"]) | set(measures["criteria_missing"]) == set(
        contract["rubric"]
    )
    assert not set(measures["criteria_met"]) & set(measures["criteria_missing"])
    assert measures["reason_origin"] == "provider"
    assert measures["reason_rejected"] is False
    for key in (
        "attempted",
        "validated",
        "fallback",
        "abstained",
        "claims_supported",
        "useful",
    ):
        assert key in measures, key


def test_a_fabricated_reason_is_rejected_and_replaced(tmp_path: Path) -> None:
    class GhostReasonProvider:
        name = "ghost-reason"

        def generate(self, action, packet, response_schema=None, settings=None):
            return json.dumps(
                {
                    "payer": "Client",
                    "trigger": "Packet",
                    "outcome": "Accepted packet",
                    "steps": [
                        {"key": "a", "title": "Reviewer sign-off", "actor": "Reviewer", "tag": "Human Liability"}
                    ],
                    "open_question": "Which packet misses the first check?",
                    "citations": [],
                    "reason": {
                        "node_id": "ghost-card",
                        "evidence_id": "ex_9",
                        "text": "See the hidden note.",
                    },
                }
            )

    client = client_with_skills(tmp_path, provider=GhostReasonProvider())
    context = branch_with_source(client)
    response = client.post("/api/deconstruct", json=request_body(context, "deconstruct"))
    assert response.status_code == 200, response.text
    body = response.json()
    # The fabricated ids never reach the response; the server substitutes a
    # reason bound to the packet and counts the attempt.
    assert body["reason"]["node_id"] == "review"
    assert body["reason"]["evidence_id"] == "ex_1"
    assert body["measures"]["reason_rejected"] is True
    assert body["measures"]["unsupported_claims"] >= 1
    assert body["measures"]["useful"] is False
    assert any("reason" in warning for warning in body["warnings"])
    assert "See the hidden note." not in json.dumps(body["warnings"])


def test_challenge_and_rewire_carry_the_fields_d57_found_missing(tmp_path: Path) -> None:
    fresh = tmp_path / "fields"
    client = client_with_skills(fresh)
    context = branch_with_source(client)
    challenge = client.post("/api/challenge", json=request_body(context, "challenge")).json()
    assert challenge["payload"]["answerable_by"].strip()
    assert challenge["payload"]["answer_that_changes"].strip()
    assert "who can answer" in challenge["measures"]["criteria_met"]
    assert "answer that would change the decision" in challenge["measures"]["criteria_met"]

    rewire = client.post("/api/rewire", json=request_body(context, "rewire")).json()
    assert rewire["payload"]["owner"].strip()
    assert "owner" in rewire["measures"]["criteria_met"]


def test_a_rewire_without_an_owner_is_not_useful(tmp_path: Path) -> None:
    """F-05: the published rewire rubric names an owner, so a response without one
    reports the criterion missing and cannot be useful. The same response with an
    owner is the positive control."""

    class NoOwnerProvider:
        name = "no-owner"

        def generate(self, action, packet, response_schema=None, settings=None):
            payload = fixtures.payload(action, packet)
            payload["owner"] = ""
            return json.dumps(payload)

    fresh = tmp_path / "no-owner"
    client = client_with_skills(fresh, provider=NoOwnerProvider())
    context = branch_with_source(client)
    response = client.post("/api/rewire", json=request_body(context, "rewire"))
    assert response.status_code == 200, response.text
    body = response.json()
    measures = body["measures"]
    assert body["payload"]["owner"] == ""
    assert measures["useful"] is False
    assert "owner" in measures["criteria_missing"]
    assert "owner" not in measures["criteria_met"]
    assert set(measures["criteria_met"]) | set(measures["criteria_missing"]) == set(
        skills.RUBRICS["rewire"]
    )

    # Positive control: the fixture patch names an owner and clears every criterion.
    positive_client = client_with_skills(tmp_path / "with-owner")
    positive = positive_client.post(
        "/api/rewire", json=request_body(branch_with_source(positive_client), "rewire")
    ).json()
    assert positive["payload"]["owner"].strip()
    assert positive["measures"]["useful"] is True
    assert "owner" in positive["measures"]["criteria_met"]
    assert positive["measures"]["criteria_missing"] == []
    assert set(positive["measures"]["criteria_met"]) == set(skills.RUBRICS["rewire"])


def test_an_abstention_is_valid_and_names_what_is_missing(tmp_path: Path) -> None:
    client = client_with_skills(tmp_path)
    created = client.post(
        "/api/blueprints",
        json={"title": "Ungrounded", "mode": "business", "graph": GRAPH_BUILDERS["ungrounded"]()},
    ).json()
    response = client.post(
        "/api/challenge",
        json={
            "request_id": "req-abstain",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "target_id": "triage",
            "source_spans": [],
            "args": {},
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["outcome"] == "abstained"
    assert body["measures"]["abstained"] is True
    assert body["measures"]["valid_abstention"] is True
    assert body["measures"]["abstention_reason"].strip()
    assert body["reason"]["node_id"] == "triage"
    assert body["reason"]["evidence_state"] == "none_permitted"


def test_the_new_skills_are_recorded_under_their_own_names(tmp_path: Path) -> None:
    """The ledger row names the skill, not a borrowed label.

    Schema 34's ai_runs CHECK still lists five actions; this release records the
    real name with a scoped compatibility shim. When migration 035 lands the
    shim disappears and this assertion stays true.
    """
    fresh = tmp_path / "ledger"
    client = client_with_skills(fresh)
    context = branch_with_source(client)
    for skill in ("stress", "audit", "teach-defend"):
        response = client.post(f"/api/{skill}", json=request_body(context, skill))
        assert response.status_code == 200, response.text
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        rows = connection.execute(
            "SELECT action FROM ai_runs WHERE request_id LIKE 'req-%' ORDER BY action"
        ).fetchall()
    assert {row["action"] for row in rows} == {"stress", "audit", "teach-defend"}


def test_a_fallback_that_cannot_reference_the_branch_is_a_refusal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Raising:
        name = "raising"

        def generate(self, action, packet, response_schema=None, settings=None):
            raise TimeoutError("provider deadline exceeded")

    client = client_with_skills(tmp_path, provider=Raising())
    context = branch_with_source(client)
    original = fixtures.payload

    def invalid(action: str, packet: dict):
        payload = original(action, packet)
        if action == "rewire":
            payload = {
                **payload,
                "edits": [
                    {
                        "op": "insert_step",
                        "target_id": payload["target_id"],
                        "title": "Unknown pool",
                        "seconds": 60,
                        "resource_id": "no-such-pool",
                    }
                ],
            }
        return payload

    monkeypatch.setattr(fixtures, "payload", invalid)
    response = client.post("/api/rewire", json=request_body(context, "rewire"))
    assert response.status_code == 503
    assert response.json()["code"] == "fallback_unavailable"


def test_the_skills_route_lists_every_contract(tmp_path: Path) -> None:
    client = client_with_skills(tmp_path)
    listing = client.get("/api/skills").json()
    assert listing["registry_version"] == skills.REGISTRY_VERSION
    assert len(listing["skills"]) == 8
    one = client.get("/api/skills/audit").json()
    assert one["contract"] == skills.contract_for("audit")
    assert client.get("/api/skills/nope").status_code == 404


# ------------------------------------------------------------------ AI-1 Audit and Stress
def _source(client: TestClient, context: dict, title: str, text: str, scope: str = "shareable") -> dict:
    return client.post(
        f"/api/blueprints/{context['blueprint_id']}/sources",
        json={"title": title, "text": text, "share_scope": scope},
    ).json()


def _post(client: TestClient, context: dict, skill: str, request_id: str, args: dict, spans=None):
    body = request_body(context, skill)
    body["request_id"] = request_id
    body["args"] = args
    if spans is not None:
        body["source_spans"] = spans
    return client.post(f"/api/{skill}", json=body)


WAIT_QUOTE = "Each packet waits about nine days for a signature."
CASH_QUOTE = "The client paid the invoice in cash on the fourteenth."
AUDIT_ARGS = {
    "scope": "evidence",
    "statements": [
        {"id": "s_cash", "claim_topic": "cash", "text": "Late packets cost us cash.", "excerpt_id": "ex_1"},
        {"id": "s_wait", "claim_topic": "wait_time", "text": "Packets wait nine days.", "excerpt_id": "ex_1"},
    ],
    "decisions": [
        {"id": "d_old", "decided_rev": 0, "text": "Ship the review step."},
    ],
}


def test_a_supported_wait_time_quote_cannot_support_a_cash_claim(tmp_path: Path) -> None:
    client = client_with_skills(tmp_path)
    context = branch_with_source(client)
    wait = _source(client, context, "Interview", WAIT_QUOTE)
    spans = [{"source_id": wait["id"], "start": 0, "end": len(WAIT_QUOTE)}]
    response = _post(client, context, "audit", "req-audit-cash", AUDIT_ARGS, spans)
    assert response.status_code == 200, response.text
    body = response.json()
    unsupported = {item["statement_id"]: item for item in body["payload"]["unsupported_statements"]}
    # The quote is about wait time: it cannot carry a claim about cash...
    assert set(unsupported) == {"s_cash"}
    assert unsupported["s_cash"]["quote_topics"] == ["wait_time"]
    assert unsupported["s_cash"]["claim_topic"] == "cash"
    # ...and is linked to a correction; the supported wait-time claim stays supported.
    assert any(item["target_id"] == "s_cash" and item["kind"] == "statement" for item in body["payload"]["corrections"])
    assert not any(item["target_id"] == "s_wait" for item in body["payload"]["corrections"])
    # The decision made at revision 0 is current at revision 0, so it is not stale.
    assert body["payload"]["stale_decisions"] == []
    # Positive control: a quote about cash does support the cash claim.
    cash = _source(client, context, "Ledger", CASH_QUOTE)
    ok = _post(
        client, context, "audit", "req-audit-cash-ok", AUDIT_ARGS,
        [{"source_id": cash["id"], "start": 0, "end": len(CASH_QUOTE)}],
    ).json()
    assert {item["statement_id"] for item in ok["payload"]["unsupported_statements"]} == {"s_wait"}


def test_an_audit_reports_stale_decisions_and_missing_checks(tmp_path: Path) -> None:
    client = client_with_skills(tmp_path)
    context = branch_with_source(client)
    graph = client.get(f"/api/branches/{context['branch_id']}").json()["graph"]
    saved = client.put(
        f"/api/branches/{context['branch_id']}",
        json={"base_rev": 0, "graph": graph},
    )
    assert saved.status_code == 200, saved.text
    rev = saved.json()["rev"]
    request = request_body(context, "audit")
    request.update(base_rev=rev, request_id="req-audit-stale")
    request["args"] = {"scope": "gates", "decisions": [{"id": "d_old", "decided_rev": 0}, {"id": "d_new", "decided_rev": rev}]}
    body = client.post("/api/audit", json=request).json()
    assert [item["decision_id"] for item in body["payload"]["stale_decisions"]] == ["d_old"]
    assert any(item["target_id"] == "d_old" and item["kind"] == "decision" for item in body["payload"]["corrections"])
    assert body["payload"]["missing_checks"], "a process card with no passing gate is a missing check"
    assert all(item["node_id"] for item in body["payload"]["missing_checks"])


class _ProviderOutput:
    name = "scripted"

    def __init__(self, payload: dict) -> None:
        self.payload = payload

    def generate(self, action, packet, response_schema=None, settings=None):
        return json.dumps(self.payload)


def test_a_provider_audit_that_accepts_quote_for_cash_is_replaced(tmp_path: Path) -> None:
    lenient = {
        "scope": "evidence",
        "findings": [],
        "hold_count": 0,
        "release_count": 0,
        "unsupported_statements": [],  # claims the cash statement is fine
        "missing_checks": [],
        "stale_decisions": [{"decision_id": "d_old", "decided_rev": 0, "current_rev": 0}],
        "corrections": [],
        "reason": {"node_id": "review", "evidence_id": "ex_1", "text": "All supported."},
    }
    client = client_with_skills(tmp_path, provider=_ProviderOutput(lenient))
    context = branch_with_source(client)
    wait = _source(client, context, "Interview", WAIT_QUOTE)
    spans = [{"source_id": wait["id"], "start": 0, "end": len(WAIT_QUOTE)}]
    response = _post(client, context, "audit", "req-audit-live", AUDIT_ARGS, spans)
    assert response.status_code == 200, response.text
    body = response.json()
    # Same validation as the fixture: the lenient answer is rejected, the checked template stands.
    assert body["measures"]["fallback"] is True
    assert {item["statement_id"] for item in body["payload"]["unsupported_statements"]} == {"s_cash"}
    assert body["payload"]["stale_decisions"] == []


SUITE = [
    {"id": "spike_30", "kind": "spike", "magnitude_bps": 3000},
    {"id": "spike_5", "kind": "spike", "magnitude_bps": 500},
    {"id": "skeptic", "kind": "skeptical_buyer"},
]
STRESS_ARGS = {
    "lever": "capacity",
    "magnitude_bps": 2500,
    "contract": {"demand_units": 100, "capacity_units": 120},
    "candidate_patch": {"capacity_delta_bps": 0},
    "scenarios": SUITE,
}


def _results(body: dict) -> dict:
    return {item["scenario_id"]: item["outcome"] for item in body["payload"]["scenario_results"]}


def test_a_spike_can_fail_capacity_and_a_skeptical_buyer_opens_a_demand_question(tmp_path: Path) -> None:
    client = client_with_skills(tmp_path)
    context = branch_with_source(client)
    response = _post(client, context, "stress", "req-stress-1", STRESS_ARGS)
    assert response.status_code == 200, response.text
    body = response.json()
    # 100 * 1.30 = 130 > 120 fails; 100 * 1.05 = 105 <= 120 holds.
    assert _results(body) == {"spike_30": "fail", "spike_5": "pass", "skeptic": "open_question"}
    assert any(item["obstacle_id"] == "skeptic-demand" for item in body["payload"]["unmodeled_obstacles"])
    # Deterministic: the same request replays the same results.
    again = _post(client, context, "stress", "req-stress-2", STRESS_ARGS).json()
    assert again["payload"]["scenario_results"] == body["payload"]["scenario_results"]
    # A candidate patch that adds capacity changes the verdict of the spike.
    patched = dict(STRESS_ARGS, candidate_patch={"capacity_delta_bps": 2000})
    assert _results(_post(client, context, "stress", "req-stress-3", patched).json())["spike_30"] == "pass"
    # A sourced willingness-to-buy constraint closes the demand question.
    quote = "Buyers confirmed they will pay 40 dollars per packet."
    buy = _source(client, context, "Buyer call", quote)
    sourced = dict(STRESS_ARGS, willingness_to_buy={"excerpt_id": "ex_1"})
    closed = _post(
        client, context, "stress", "req-stress-4", sourced,
        [{"source_id": buy["id"], "start": 0, "end": len(quote)}],
    ).json()
    assert _results(closed)["skeptic"] == "pass"
    assert not any(item["obstacle_id"] == "skeptic-demand" for item in closed["payload"]["unmodeled_obstacles"])
    # An excerpt that was not issued is not a source.
    ghost = dict(STRESS_ARGS, willingness_to_buy={"excerpt_id": "ex_9"})
    assert _results(_post(client, context, "stress", "req-stress-5", ghost).json())["skeptic"] == "open_question"


def test_the_budget_skips_scenarios_beyond_it_and_unmodeled_kinds_stay_open(tmp_path: Path) -> None:
    client = client_with_skills(tmp_path)
    context = branch_with_source(client)
    args = dict(
        STRESS_ARGS,
        budget={"max_scenarios": 1},
        scenarios=SUITE + [{"id": "slow", "kind": "slow_handoff", "magnitude_bps": 1000}],
    )
    body = _post(client, context, "stress", "req-stress-budget", args).json()
    assert _results(body) == {
        "spike_30": "fail", "spike_5": "skipped_over_budget",
        "skeptic": "skipped_over_budget", "slow": "skipped_over_budget",
    }
    full = _post(client, context, "stress", "req-stress-full", dict(args, budget=None)).json()
    assert _results(full)["slow"] == "open_question"
    assert any(item["obstacle_id"] == "slow-unmodeled" for item in full["payload"]["unmodeled_obstacles"])


def test_a_provider_stress_that_passes_a_failing_spike_is_replaced(tmp_path: Path) -> None:
    rosy = {
        "target_id": "review",
        "condition": "capacity",
        "collapse": "Review absorbs it.",
        "prediction": "Nothing breaks.",
        "check": "Recompute.",
        "reversal": "None.",
        "scenario_results": [
            {"scenario_id": "spike_30", "kind": "spike", "outcome": "pass"},
            {"scenario_id": "spike_5", "kind": "spike", "outcome": "pass"},
            {"scenario_id": "skeptic", "kind": "skeptical_buyer", "outcome": "pass"},
        ],
        "unmodeled_obstacles": [],
        "reason": {"node_id": "review", "evidence_id": "ex_1", "text": "Fine."},
    }
    client = client_with_skills(tmp_path, provider=_ProviderOutput(rosy))
    context = branch_with_source(client)
    body = _post(client, context, "stress", "req-stress-live", STRESS_ARGS).json()
    assert body["measures"]["fallback"] is True
    assert _results(body) == {"spike_30": "fail", "spike_5": "pass", "skeptic": "open_question"}


def _frozen_run(client: TestClient, context: dict) -> dict:
    """A decision run frozen at revision 0 of the audited branch and of a fork of it."""
    from axiom import store

    database = client.app.state.database
    child = store.fork_branch(database, context["branch_id"], child_id="br_audit_fork", name="Fork", base_rev=0)
    return store.create_decision_run(
        database,
        context["blueprint_id"],
        baseline_branch_id=context["branch_id"],
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="weekly_contribution_delta",
        engine_version="serial-week/1",
        output={"verdict": "ready"},
        legacy_unchecked=True,
    )


def _audit_with(client: TestClient, context: dict, rev: int, decisions: list[dict], request_id: str) -> dict:
    request = request_body(context, "audit")
    request.update(base_rev=rev, request_id=request_id)
    request["args"] = {"scope": "gates", "decisions": decisions}
    response = client.post("/api/audit", json=request)
    assert response.status_code == 200, response.text
    return response.json()


def test_audit_staleness_is_resolved_by_the_server_and_a_caller_can_only_narrow_it(tmp_path: Path) -> None:
    """A frozen run recorded at revision 0 is stale once the branch is at 1, whatever
    `decided_rev` the caller sends; a lower claim narrows; a claim above the branch is clamped."""
    client = client_with_skills(tmp_path)
    context = branch_with_source(client)
    run = _frozen_run(client, context)
    graph = client.get(f"/api/branches/{context['branch_id']}").json()["graph"]
    saved = client.put(f"/api/branches/{context['branch_id']}", json={"base_rev": 0, "graph": graph})
    assert saved.status_code == 200, saved.text
    rev = saved.json()["rev"]
    assert rev == 1

    body = _audit_with(
        client, context, rev,
        [
            {"id": run["id"], "decided_rev": rev},  # the caller says this decision is current
            {"id": "free_text_fresh", "decided_rev": 99},  # no frozen record; above the branch
            {"id": "free_text_old", "decided_rev": 0},  # the caller narrows its own claim
        ],
        "req-audit-resolve",
    )
    stale = {item["decision_id"]: item for item in body["payload"]["stale_decisions"]}
    assert set(stale) == {run["id"], "free_text_old"}
    assert (stale[run["id"]]["decided_rev"], stale[run["id"]]["current_rev"]) == (0, 1)
    assert any(item["target_id"] == run["id"] and item["kind"] == "decision" for item in body["payload"]["corrections"])

    # A caller claiming an older revision than the run recorded narrows it further, never widens.
    older = _audit_with(client, context, rev, [{"id": run["id"], "decided_rev": 0}], "req-audit-resolve-2")
    assert [item["decision_id"] for item in older["payload"]["stale_decisions"]] == [run["id"]]


def test_a_provider_audit_that_calls_a_stale_run_fresh_is_replaced(tmp_path: Path) -> None:
    lenient = {
        "scope": "gates",
        "findings": [],
        "hold_count": 0,
        "release_count": 0,
        "unsupported_statements": [],
        "missing_checks": [],
        "stale_decisions": [],  # claims the frozen run is current
        "corrections": [],
        "reason": {"node_id": "review", "evidence_id": "ex_1", "text": "All current."},
    }
    client = client_with_skills(tmp_path, provider=_ProviderOutput(lenient))
    context = branch_with_source(client)
    run = _frozen_run(client, context)
    graph = client.get(f"/api/branches/{context['branch_id']}").json()["graph"]
    rev = client.put(f"/api/branches/{context['branch_id']}", json={"base_rev": 0, "graph": graph}).json()["rev"]
    body = _audit_with(client, context, rev, [{"id": run["id"], "decided_rev": rev}], "req-audit-lenient")
    assert body["measures"]["fallback"] is True
    assert [item["decision_id"] for item in body["payload"]["stale_decisions"]] == [run["id"]]


def _audit_claim(client: TestClient, context: dict, request_id: str, topic: str, quote: str) -> list[str]:
    """Audit one statement against one quote through the route; returns the unsupported ids."""
    source = _source(client, context, f"Quote {request_id}", quote)
    args = {
        "scope": "evidence",
        "statements": [{"id": "s1", "claim_topic": topic, "text": "A claim.", "excerpt_id": "ex_1"}],
        "decisions": [],
    }
    response = _post(
        client, context, "audit", request_id, args,
        [{"source_id": source["id"], "start": 0, "end": len(quote)}],
    )
    assert response.status_code == 200, response.text
    return [item["statement_id"] for item in response.json()["payload"]["unsupported_statements"]]


def test_an_incidental_word_does_not_make_a_quote_support_a_demand_or_capacity_claim(tmp_path: Path) -> None:
    client = client_with_skills(tmp_path)
    context = branch_with_source(client)
    # B3: "customer" is a generic noun, and a complaint about waiting says nothing about demand.
    assert _audit_claim(client, context, "r-dem", "demand", "The customer said the wait is too long.") == ["s1"]
    # "slow" and "staff" are about waiting and people, not about capacity.
    assert _audit_claim(
        client, context, "r-cap", "capacity", "We are slow on Mondays; the staff is tired."
    ) == ["s1"]
    # A denial does not support the positive claim.
    assert _audit_claim(client, context, "r-neg", "demand", "There is no demand for the rush tier.") == ["s1"]
    # Positive controls: claim-specific cues still support.
    assert _audit_claim(client, context, "r-dem-ok", "demand", "Two shops said they would buy the rush tier.") == []
    assert _audit_claim(client, context, "r-cap-ok", "capacity", "The Monday backlog is above our capacity.") == []
    assert _audit_claim(client, context, "r-wait-ok", "wait_time", WAIT_QUOTE) == []
    assert _audit_claim(client, context, "r-cash-no", "cash", WAIT_QUOTE) == ["s1"]


def test_negation_survives_curly_apostrophes_and_wider_negators() -> None:
    """R2 bug-1: a quote that denies demand cannot support a demand claim, whatever its apostrophe."""
    from axiom import scrutiny

    for text in (
        "We don’t see any demand for it.",
        "Customers aren’t willing to subscribe.",
        "There was zero demand",
        "lack of demand",
        "Nobody would buy",
        "No one is willing",
    ):
        assert "demand" not in scrutiny.quote_topics(text), text
    # Positive controls.
    assert "demand" in scrutiny.quote_topics("We see strong demand for it.")
    assert "demand" in scrutiny.quote_topics("Buyers said they would buy it.")


def test_phrase_cues_match_whole_words_only() -> None:
    """R2 bug-6: "at capacity" is not inside "flat capacity"; "ask for it" is not inside "task for it"."""
    from axiom import scrutiny

    assert "capacity" not in scrutiny.quote_topics("We knot enough staff to say")
    assert "demand" not in scrutiny.quote_topics("We task for it")
    assert "capacity" in scrutiny.quote_topics("The team is short staffed")
    assert "demand" in scrutiny.quote_topics("Buyers ask for it weekly")


def test_a_hard_wrapped_refusal_is_not_demand() -> None:
    """R4-1: a single line break (LF or CRLF) is a space; only a blank line ends a clause."""
    from axiom import scrutiny

    for wrapped in ("We would never\npay for it", "We would never\r\npay for it", "Customers won't\npay for this"):
        assert "demand" not in scrutiny.quote_topics(wrapped), wrapped
        assert "cash" not in scrutiny.quote_topics(wrapped), wrapped
    args = {
        "scenarios": [{"id": "b", "kind": "skeptical_buyer", "magnitude_bps": 0}],
        "willingness_to_buy": {"excerpt_id": "ex_1"},
    }
    for wrapped in ("We would never\npay for it", "We would never\r\npay for it"):
        out = scrutiny.stress_review(args, [{"excerpt_id": "ex_1", "quote": wrapped}])
        assert out["results"][0]["outcome"] == "open_question" and out["obstacles"], wrapped
    assert "demand" in scrutiny.quote_topics("Nobody objected.\n\nCustomers will pay $40 a month")
    assert "demand" in scrutiny.quote_topics("Nobody objected.\r\n\r\nCustomers will pay $40 a month")


def test_a_skeptical_buyer_needs_an_excerpt_about_willingness_to_buy() -> None:
    """R2 bug-3: an issued excerpt about the kitchen colour does not close the demand question."""
    from axiom import scrutiny

    args = {
        "scenarios": [{"id": "b", "kind": "skeptical_buyer", "magnitude_bps": 0}],
        "willingness_to_buy": {"excerpt_id": "ex_1"},
    }
    off = scrutiny.stress_review(args, [{"excerpt_id": "ex_1", "quote": "The kitchen is painted green and closes at nine."}])
    assert off["results"][0]["outcome"] == "open_question" and off["obstacles"]
    denied = scrutiny.stress_review(args, [{"excerpt_id": "ex_1", "quote": "We don’t see any demand for it."}])
    assert denied["results"][0]["outcome"] == "open_question"
    ok = scrutiny.stress_review(args, [{"excerpt_id": "ex_1", "quote": "Buyers confirmed they will pay 40 dollars per packet."}])
    assert ok["results"][0]["outcome"] == "pass", ok


def test_negation_does_not_cross_a_sentence_boundary() -> None:
    """R3-2: a negator in an earlier sentence does not deny a cue in the next one."""
    from axiom import scrutiny

    assert "demand" in scrutiny.quote_topics("Nobody objected. Customers will pay $40 a month.")
    assert "demand" in scrutiny.quote_topics("Nobody left. They would buy it again.")
    assert "demand" in scrutiny.quote_topics("There was no pushback. Demand is strong.")
    assert "demand" in scrutiny.quote_topics("Zero complaints; demand is rising.")
    assert "demand" in scrutiny.quote_topics("I can't wait\n\nDemand is up")
    # R2's negative controls still deny inside one sentence.
    assert "demand" not in scrutiny.quote_topics("We don\u2019t see any demand")
    assert "demand" not in scrutiny.quote_topics("No one is willing to pay")
    assert "demand" not in scrutiny.quote_topics("It is great. There was zero demand.")
