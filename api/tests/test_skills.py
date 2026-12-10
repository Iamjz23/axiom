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
