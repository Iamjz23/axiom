"""The provider seam: request shape, parsing and failure, without the network."""

from __future__ import annotations

import json

import httpx
import pytest

from axiom.config import OPENCODE_BASE_URL, OPENCODE_DEFAULT_MODEL, Settings
from axiom.llm import FixtureProvider, OpenAICompatibleProvider, provider_for, to_json_schema

KEY = "opencode-test-key-should-never-be-printed"


def client_for(handler) -> httpx.MockTransport:
    return httpx.MockTransport(handler)


def adapter(handler, **overrides):
    return OpenAICompatibleProvider(
        api_key=KEY,
        base_url=OPENCODE_BASE_URL,
        model=OPENCODE_DEFAULT_MODEL,
        max_output_tokens=256,
        session_id="axiom-session-0001",
        transport=client_for(handler),
        **overrides,
    )


def test_opencode_request_carries_the_session_header_and_the_model(monkeypatch=None):
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["headers"] = {key.lower(): value for key, value in request.headers.items()}
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {"message": {"content": json.dumps({"ok": True})}, "finish_reason": "stop"}
                ],
                "usage": {"prompt_tokens": 11, "completion_tokens": 3, "total_tokens": 14},
            },
        )

    provider = adapter(handler)
    response = provider.generate(
        "deconstruct",
        {"nodes": [], "args": {"topic": "invoice"}},
        {"type": "OBJECT", "properties": {"open_question": {"type": "STRING"}}, "required": ["open_question"]},
    )

    assert response.text == json.dumps({"ok": True})
    assert captured["url"] == f"{OPENCODE_BASE_URL}/chat/completions"
    headers = captured["headers"]
    assert headers["authorization"] == f"Bearer {KEY}"
    # The gateway rejects a request without this header before it reads the key.
    assert headers["x-opencode-session"] == "axiom-session-0001"
    assert headers["user-agent"].startswith("axiom/")
    body = captured["body"]
    assert body["model"] == OPENCODE_DEFAULT_MODEL
    assert body["max_tokens"] == 256
    assert body["temperature"] == 0
    assert body["response_format"] == {"type": "json_object"}
    # DeepSeek V4.1 Flash advertises low | high | max; the default is the deepest.
    assert body["reasoning_effort"] == "max"
    assert [message["role"] for message in body["messages"]] == ["system", "user"]
    # The JSON-object response format carries no field list, so the schema has to
    # be in the instruction or a reasoning model invents its own keys.
    system = body["messages"][0]["content"]
    assert '"type": "object"' in system
    assert '"required"' in system
    assert "open_question" in system
    # The usage is part of THIS call's envelope; the adapter keeps none.
    assert response.usage == {"prompt_tokens": 11, "completion_tokens": 3, "total_tokens": 14}
    assert not hasattr(provider, "last_usage")


def test_a_part_list_content_is_joined():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": [
                                {"type": "text", "text": '{"a":'},
                                {"type": "text", "text": "1}"},
                            ]
                        },
                        "finish_reason": "stop",
                    }
                ]
            },
        )

    assert adapter(handler).generate("drill", {}).text == '{"a":1}'


def test_a_rejected_key_is_reported_without_leaking_it():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401, json={"error": {"type": "authentication_error", "message": "Invalid credential"}}
        )

    with pytest.raises(httpx.HTTPStatusError) as error:
        adapter(handler).generate("deconstruct", {})
    assert KEY not in str(error.value)
    assert error.value.response.status_code == 401


def test_a_truncated_answer_is_an_error_not_a_payload():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"a": 1'}, "finish_reason": "length"}]},
        )

    with pytest.raises(RuntimeError, match="token limit"):
        adapter(handler).generate("deconstruct", {})


def test_an_empty_answer_is_an_error():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"choices": [{"message": {"content": "  "}}]})

    with pytest.raises(RuntimeError, match="no text"):
        adapter(handler).generate("deconstruct", {})


def test_the_key_selects_the_provider_and_live_mode_is_required():
    with_key = Settings.from_env({"OPENCODE_API_KEY": "k"})
    assert with_key.provider_name == "opencode"
    assert with_key.provider_model == OPENCODE_DEFAULT_MODEL
    # A key alone is not enough: the operator has to opt into spending.
    assert with_key.mode == "fixture"
    assert isinstance(provider_for(with_key), FixtureProvider)

    live = Settings.from_env({"OPENCODE_API_KEY": "k", "AXIOM_LIVE_MODEL": "1"})
    assert live.mode == "live"
    assert live.provider_label == f"opencode:{OPENCODE_DEFAULT_MODEL}"
    provider = provider_for(live)
    assert isinstance(provider, OpenAICompatibleProvider)
    assert provider.base_url == OPENCODE_BASE_URL


def test_an_explicit_provider_and_model_override_the_defaults():
    settings = Settings.from_env(
        {
            "OPENCODE_API_KEY": "k",
            "AXIOM_LIVE_MODEL": "1",
            "AXIOM_PROVIDER": "opencode-go",
            "AXIOM_PROVIDER_MODEL": "deepseek-v4-pro",
            "AXIOM_PROVIDER_BASE_URL": "https://example.invalid/v1/",
        }
    )
    assert settings.provider_name == "opencode"
    assert settings.provider_label == "opencode:deepseek-v4-pro"
    # A trailing slash must not produce a double slash on the wire.
    assert settings.provider_base_url == "https://example.invalid/v1"


def test_no_key_means_fixture_even_in_live_mode():
    settings = Settings.from_env({"AXIOM_LIVE_MODEL": "1"})
    assert settings.mode == "fixture"
    assert isinstance(provider_for(settings), FixtureProvider)

def test_the_gemini_dialect_becomes_plain_json_schema():
    gemini = {
        "type": "OBJECT",
        "properties": {
            "steps": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {"key": {"type": "STRING"}},
                    "required": ["key"],
                    "propertyOrdering": ["key"],
                },
            }
        },
        "required": ["steps"],
        "propertyOrdering": ["steps"],
    }
    assert to_json_schema(gemini) == {
        "type": "object",
        "properties": {
            "steps": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"key": {"type": "string"}},
                    "required": ["key"],
                },
            }
        },
        "required": ["steps"],
    }
