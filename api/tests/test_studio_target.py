"""Studio target review: fixture only. No external generation in this suite."""

from fastapi.testclient import TestClient
import pytest

from axiom.config import Settings
from axiom.llm import OpenAICompatibleProvider
from axiom.main import create_app


@pytest.fixture()
def target(tmp_path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    blank = {"schema_version": 2, "edges": [], "nodes": [
        {"id": k, "type": "card", "position": {"x": 0, "y": 0}, "data": {"family": family, "title": k}}
        for k, family in (("demand", "demand"), ("score", "economics"), ("pool", "constraint"))
    ]}
    response = client.post("/api/blueprints", json={"title": "Target", "mode": "business", "graph": blank})
    assert response.status_code == 201, response.text
    created = response.json()
    body = {"request_id": "target-1", "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"], "base_rev": created["rev"], "source_spans": [],
            "target_id": None, "args": {"topic": "Accounting", "mode": "business"}}
    return client, body


@pytest.mark.parametrize(("topic", "mode", "step"), [
    ("Accounting", "business", "Reviewer sign-off"),
    ("Dispatch", "workflow", "Dispatch crew"),
    ("Service analyst", "career", "Build a work sample"),
    ("Dental clinic", "business", "Check required inputs"),
    ("Request → Verify records -> Confirm pickup", "workflow", "Verify records"),
])
def test_local_target_is_a_preview_only(target, topic, mode, step):
    client, body = target
    settings = client.get("/api/usage").json()
    assert settings["provider"] == settings["provider_label"] == "fixture"
    assert settings["provider_host"] == "local"
    assert len(settings["provider_guard"]) == 64
    body["args"] = {"topic": topic, "mode": mode}
    response = client.post("/api/deconstruct", json=body,
                           headers={"X-AXIOM-Expected-Provider": settings["provider_guard"]})
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["origin"] == "fixture" and data["outcome"] == "validated"
    assert step in [item["title"] for item in data["payload"]["steps"]]
    assert data["payload"]["citations"] == []
    assert client.get(f"/api/branches/{body['branch_id']}").json()["rev"] == body["base_rev"]


def test_destination_change_blocks_before_budget_or_generation(target, monkeypatch):
    client, body = target
    reviewed = client.get("/api/usage").json()["provider_guard"]
    # A changed destination must fail even if the model and live status match.
    def never_generate(*args, **kwargs):
        pytest.fail("A mismatched preview attempted generation")

    monkeypatch.setattr(OpenAICompatibleProvider, "generate", never_generate)
    for host in ("first.invalid", "second.invalid"):
        client.app.state.provider = OpenAICompatibleProvider(
            "private-key", f"https://example:private-pass@{host}/private-path", "test-model", 10,
        )
        info = client.get("/api/usage").json()
        assert info["provider"] == "live" and info["provider_label"] == "opencode:test-model"
        assert info["provider_host"] == host and "private-" not in str(info)
        response = client.post("/api/deconstruct", json=body, headers={"X-AXIOM-Expected-Provider": reviewed})
        assert response.status_code == 409
        assert "provider_changed" in response.text
        assert client.get("/api/usage").json()["spent_or_held_microusd"] == 0
        reviewed = info["provider_guard"]
