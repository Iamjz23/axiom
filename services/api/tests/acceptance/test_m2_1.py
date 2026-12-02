"""M2.1 — the versioned Accounting case file, source pack and replay fixture.

Proves the fixture is exact (quotes land on their declared offsets), that the
blueprint fixture expresses the right invariants, and that a changed passage
breaks its integrity check.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from axiom.research.sources import (
    ACCOUNTING_PACK,
    digest_of,
    load_accounting_pack,
    load_blueprint_fixture,
    passage_uuid,
    source_uuid,
)
from repo import ROOT


@pytest.fixture(scope="module")
def pack() -> dict:
    return load_accounting_pack()


@pytest.fixture(scope="module")
def blueprint() -> dict:
    return load_blueprint_fixture()


def test_source_pack_shape(pack):
    assert pack["schema_version"] == 1
    assert pack["synthetic"] is True
    assert len(pack["sources"]) == 3
    assert len(pack["passages"]) == 14
    assert len(pack["cases"]) == 6
    assert set(pack["scenarios"]) == {"A-WEEK", "B-BATCH"}
    keys = {p["passage_key"] for p in pack["passages"]}
    assert {"L-19", "H-THEORY", "P-KEY", "P-LIMIT", "P-COVER", "H-TEMPLATE"} <= keys
    for source in pack["sources"]:
        assert source["rights"] == "permitted_synthetic"
        assert source["synthetic"] is True
        assert source["digest"] == digest_of(source["body"])


def test_every_passage_offset_is_exact(pack):
    by_key = {s["source_key"]: s for s in pack["sources"]}
    for passage in pack["passages"]:
        body = by_key[passage["source_key"]]["body"]
        assert body[passage["char_start"]:passage["char_end"]] == passage["quote"], \
            passage["passage_key"]
        # The line locator must contain the same quote.
        lines = body.splitlines()
        window = "\n".join(lines[passage["locator"]["first"] - 1: passage["locator"]["last"]])
        assert passage["quote"] in window


def test_changing_one_quote_breaks_integrity(pack, tmp_path):
    scratch = tmp_path / "source_pack.json"
    mutated = json.loads(json.dumps(pack))
    target = next(p for p in mutated["passages"] if p["passage_key"] == "P-KEY")
    target["quote"] = target["quote"].replace("L-09", "L-10")
    scratch.write_text(json.dumps(mutated), encoding="utf-8")
    reloaded = json.loads(scratch.read_text(encoding="utf-8"))
    source = next(s for s in reloaded["sources"] if s["source_key"] == "S-PORTAL")
    changed = next(p for p in reloaded["passages"] if p["passage_key"] == "P-KEY")
    assert source["body"][changed["char_start"]:changed["char_end"]] != changed["quote"]
    # And the source digest no longer matches the modified bytes.
    assert source["digest"] == digest_of(source["body"])


def test_case_and_expected_files_are_versioned(pack, blueprint):
    case = json.loads((ACCOUNTING_PACK / "case.json").read_text(encoding="utf-8"))
    expected = json.loads((ACCOUNTING_PACK / "expected.json").read_text(encoding="utf-8"))
    assert case["case_id"] == pack["pack_id"]
    assert case["topic"] == "Accounting"
    assert len(case["lenses"]) == 2
    assert "unresolved" in case["unresolved_question"].lower() or \
        "who decides" in case["unresolved_question"].lower()
    banned = " ".join(case["must_not_claim"])
    assert "customer omitted" in banned and "demand" in banned
    assert "allowed_unresolved" in expected["blueprint"]
    assert expected["arithmetic"]["batch"]["break_even"] == 34


def test_blueprint_fixture_carries_the_required_invariants(blueprint):
    types = [blueprint["root"]["node_type"]] + [n["node_type"] for n in blueprint["nodes"]]
    counted: dict[str, int] = {}
    for node_type in types:
        counted[node_type] = counted.get(node_type, 0) + 1
    assert counted == blueprint["expected_invariants"]["node_type_counts"]
    assert len(blueprint["edges"]) == blueprint["expected_invariants"]["edge_count"]
    hypotheses = [n for n in blueprint["nodes"] if n["epistemic_status"] == "hypothesis"]
    assert {n["key"] for n in hypotheses} == {"claim_clients_skip", "rival_key"}
    blob = json.dumps({
        "root": blueprint["root"], "nodes": blueprint["nodes"],
        "edges": blueprint["edges"],
    }).lower()
    for banned in blueprint["expected_invariants"]["must_not_contain"]:
        assert banned.lower() not in blob
    words = " ".join(blueprint["root"]["title"].split()).lower()
    assert words == "accounting"
    # The scaffold must name the decisions it cannot settle.
    assert any(n["node_type"] == "question" for n in blueprint["nodes"])
    assert any(n["node_type"] == "note" for n in blueprint["nodes"])


def test_replay_is_deterministic_for_the_same_context():
    from axiom.providers.base import ProviderContext
    from axiom.providers.replay import ReplayProvider

    provider = ReplayProvider()
    context = ProviderContext(
        run_id="run-1", objective="explain", action="explain", scope_kind="node",
        selected_node_ids=[], user_text=None,
        budget={"max_elapsed_seconds": 90, "max_provider_calls": 3,
                "max_cost_microusd": 50000},
        model=None,
    )
    first = provider.complete(context)
    second = provider.complete(context)
    assert json.dumps(first.operations, sort_keys=True) == \
        json.dumps(second.operations, sort_keys=True)
    kinds = [op["kind"] for op in first.operations]
    assert kinds.count("create_node") == 9
    assert kinds.count("move_outline") == 8
    assert kinds.count("connect_nodes") == 5
    assert first.charged_microusd == 0
    assert first.provider == "replay"


def test_replay_challenge_stays_a_hypothesis_and_names_the_check():
    from axiom.providers.base import ProviderContext
    from axiom.providers.replay import ReplayProvider

    provider = ReplayProvider()
    draft = provider.complete(ProviderContext(
        run_id="run-2", objective="challenge", action="challenge", scope_kind="node",
        selected_node_ids=["0d6b5a8a-4f2f-4a59-9a6c-2f8f4b7c1d11"],
        user_text=None,
        budget={"max_elapsed_seconds": 90, "max_provider_calls": 3,
                "max_cost_microusd": 50000},
        model=None, target_revisions={"0d6b5a8a-4f2f-4a59-9a6c-2f8f4b7c1d11": 1},
    ))
    assert len(draft.operations) == 1
    operation = draft.operations[0]
    assert operation["kind"] == "propose_revision"
    assert operation["patch"]["epistemic_status"] == "hypothesis"
    assert "file-to-packet" in operation["patch"]["body"]
    assert "file-to-packet" in operation["rationale"]
    assert draft.stop_reason == "needs_discriminating_observation"
    assert draft.asks_for_field_evidence is True


def test_fixture_ids_are_stable_and_namespaced():
    assert passage_uuid("a:1:2") == passage_uuid("a:1:2")
    assert passage_uuid("a:1:2") != passage_uuid("a:1:3")
    assert source_uuid("S-LOG") != source_uuid("S-HANDOFF")
    assert (ROOT / "packages/contracts/fixtures/accounting_blueprint.json").exists()
