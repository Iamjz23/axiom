"""W7c / D-74: the release fixture for a saved schema-13 project (handbook ch.8).

The fixture is a text projection of a real notebook, not a binary file: the test
builds schema 13 from the shipped baseline plus migrations 002-013, loads the
committed seed, and then lets the product upgrade it one ordered migration at a
time. Every test states its expected result before it runs.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from pathlib import Path

import pytest

import release_fixture_support as support
from axiom import db as dbmod
from axiom import envelope, store
from axiom.db import SCHEMA_VERSION, Database
from axiom.graph import GraphIn, dump_graph, load_graph

TABLES = ("blueprints", "branches", "sources", "claim_dependencies")


def compact(path: Path) -> str:
    return json.dumps(json.loads(path.read_text(encoding="utf-8")), separators=(",", ":"))


# ---------------------------------------------------------------- the saved project


def test_the_release_fixture_is_a_saved_schema_13_project(tmp_path):
    """Expected: the seed loads on a notebook at exactly schema 13, with one
    blueprint, one baseline branch at revision 3, two source versions and two
    reviewed dependency links, and the graph stored byte for byte as committed."""
    path = support.saved_schema13(tmp_path)
    assert support.user_version(path) == 13
    assert support.table_counts(path, TABLES) == {
        "blueprints": 1,
        "branches": 1,
        "sources": 2,
        "claim_dependencies": 2,
    }
    assert support.graph_text(path) == compact(support.SCHEMA13 / "graph.v1.json")
    assert support.integrity(path) == "ok"


def test_the_fixture_manifest_matches_the_committed_files(tmp_path):
    """Expected: the sha256 in manifest.json is the sha256 of the file on disk, so a
    fixture edit without a rebuild is visible in review."""
    manifest = support.manifest()
    for name, digest in manifest["files"].items():
        body = (support.SCHEMA13 / name).read_bytes()
        assert hashlib.sha256(body).hexdigest() == digest, name
    assert manifest["schema"] == 13
    assert manifest["graph_schema_version"] == 1


def test_the_legacy_fee_is_stored_as_a_null_with_no_basis(tmp_path):
    """Expected: the economics card in the seed carries variableCentsPerUnit null and
    no variableBasis key, which is the ambiguous record and not a declared intent."""
    graph = json.loads(compact(support.SCHEMA13 / "graph.v1.json"))
    economics = next(node for node in graph["nodes"] if node["id"] == "econ-renewal")
    assert economics["data"]["variableCentsPerUnit"] is None
    assert "variableBasis" not in economics["data"]
    # And the service's own boundary accepts it: an absent basis with no amount is
    # a legal historical record, not a validation error.
    load_graph(compact(support.SCHEMA13 / "graph.v1.json"))


# ---------------------------------------------------------------- ordered upgrade


def test_every_ordered_migration_runs_once_and_leaves_the_project_byte_identical(tmp_path):
    """Expected: for every version from 14 to SCHEMA_VERSION there is exactly one
    script, each step raises user_version by exactly one, and the stored graph and
    the row counts are unchanged after every single step."""
    path = support.saved_schema13(tmp_path)
    original = support.graph_text(path)
    before = support.table_counts(path, TABLES)

    # The chain is dense and ordered: exactly one script per version, no gaps.
    versions = sorted(
        int(script.name.split("_")[0]) for script in dbmod.MIGRATIONS_DIR.glob("*.sql")
    )
    assert versions[0] == 0
    assert versions[1:] == list(range(2, SCHEMA_VERSION + 1))

    for target in range(14, SCHEMA_VERSION + 1):
        support.upgrade_one_step(path, target)
        assert support.user_version(path) == target
        assert support.graph_text(path) == original, target
        assert support.table_counts(path, TABLES) == before, target

    assert support.user_version(path) == SCHEMA_VERSION
    assert support.integrity(path) == "ok"
    # Opening the upgraded notebook again is a no-op, not a second pass.
    Database(path).initialize()
    assert support.user_version(path) == SCHEMA_VERSION
    assert support.graph_text(path) == original


def test_a_migration_cannot_resolve_the_legacy_fee(tmp_path):
    """Expected: after every migration the stored record still has no basis, and
    reading it through the API adds only an explicit null (it does not choose
    "excluded", "unknown" or zero for the operator)."""
    path = support.saved_schema13(tmp_path)
    Database(path).initialize()
    stored = json.loads(support.graph_text(path))
    economics = next(node for node in stored["nodes"] if node["id"] == "econ-renewal")
    assert economics["data"]["variableCentsPerUnit"] is None
    assert "variableBasis" not in economics["data"]

    read = store.get_branch(Database(path), "br-legacy-baseline")
    card = next(node for node in read["graph"]["nodes"] if node["id"] == "econ-renewal")
    # A re-serialisation names the absent basis as null, which is still "no declared
    # intent"; nothing invents "excluded" or "unknown".
    assert card["data"]["variableBasis"] is None
    assert card["data"]["variableCentsPerUnit"] is None
    assert dump_graph(load_graph(support.graph_text(path))) == json.dumps(
        read["graph"], ensure_ascii=False, separators=(",", ":")
    )


# ---------------------------------------------------------------- restricted chain


def test_the_restricted_chain_still_withholds_money_after_the_upgrade(tmp_path):
    """Expected: the upgraded notebook reports restricted true, withholds every
    quantity fact, permits only the shareable claim (ev-policy) and blocks
    field:econ-renewal on the private memo. The shareable link is not blocked, so
    the withholding comes from the restricted link, not from "any dependency"."""
    path = support.saved_schema13(tmp_path)
    database = Database(path)
    database.initialize()
    wanted = support.expected("schema13-ambiguous/expected.json")["evidence_chain"]

    blockers = store.outward_blockers(database, "bp-legacy-renewal")
    assert blockers["blocked"] == wanted["blocked"]
    reason = " ".join(blockers["reasons"]["field:econ-renewal"]) if "reasons" in blockers else ""
    if not reason:
        # The public shape is {blocked: {key: [reasons]}} on some builds; read either.
        reason = json.dumps(blockers["blocked"])
    assert "src-private-memo" in reason
    assert "dep-renewal-fixed" not in json.dumps(blockers)

    body = envelope.read_envelope(database, "bp-legacy-renewal", "markdown", "br-legacy-baseline")
    assert body["restricted"] is True
    assert body["withheld_fact_ids"] == wanted["withheld_fact_ids"]
    assert body["permitted_fact_ids"] == wanted["permitted_fact_ids"]
    assert body["permitted_claim_ids"] == wanted["permitted_claim_ids"]
    assert body["branch_revision"] == 3
    assert body["destination"] == "markdown"


# ---------------------------------------------------------------- new-format fees

VARIANTS = json.loads(
    (support.FEE_VARIANTS / "graphs.json").read_text(encoding="utf-8")
)["variants"]


@pytest.mark.parametrize("variant", VARIANTS, ids=[item["id"] for item in VARIANTS])
def test_a_new_format_fee_round_trips_through_the_api(tmp_path, variant):
    """Expected: saving the graph and reopening the branch keeps the declared basis
    and the exact amount (a known zero stays 0, not null); the stored bytes carry
    the basis, so a later read cannot fall back to the legacy reading."""
    database = Database(tmp_path / f"{variant['id']}.db")
    database.initialize()
    created = store.create_blueprint(
        database,
        title=variant["id"],
        mode="business",
        graph=GraphIn(**variant["graph"]),
    )
    branch_id = created["branch_id"]
    read = store.get_branch(database, branch_id)
    card = next(node for node in read["graph"]["nodes"] if node["id"] == "econ-quote")
    expected_data = variant["expected"]
    assert card["data"]["variableBasis"] == expected_data["basis"]
    assert card["data"]["variableCentsPerUnit"] == expected_data["cents"]

    with database.connection() as connection:
        stored = json.loads(
            connection.execute(
                "SELECT graph_json FROM branches WHERE id=?", (branch_id,)
            ).fetchone()[0]
        )
    stored_card = next(node for node in stored["nodes"] if node["id"] == "econ-quote")
    assert stored_card["data"]["variableBasis"] == expected_data["basis"]
    assert stored_card["data"]["variableCentsPerUnit"] == expected_data["cents"]
    if expected_data["basis"] == "known":
        assert stored_card["data"]["variableCentsPerUnit"] == 0
        assert stored_card["data"]["variableCentsPerUnit"] is not None


def test_a_fee_that_names_its_intent_but_not_its_amount_is_refused():
    """Expected: "known" without an amount, and "excluded"/"unknown" with an amount,
    are both refused by the boundary, so the fixture's three variants are the only
    new-format shapes."""
    base = json.loads(json.dumps(VARIANTS[0]["graph"]))
    card = next(node for node in base["nodes"] if node["id"] == "econ-quote")
    card["data"].update({"variableBasis": "known", "variableCentsPerUnit": None})
    with pytest.raises(ValueError):
        GraphIn(**base)
    for basis in ("excluded", "unknown", "legacy_unspecified"):
        card["data"].update({"variableBasis": basis, "variableCentsPerUnit": 250})
        with pytest.raises(ValueError):
            GraphIn(**base)


# ---------------------------------------------------------------- stable ids

def test_permuting_layout_and_array_order_leaves_the_decision_digest_unchanged(tmp_path):
    """Expected: reversing the node and edge arrays and moving every card leaves the
    stored decision digest identical (positions and set order do not change a
    decision); changing one fee amount does change it."""
    text = compact(support.SCHEMA13 / "graph.v1.json")
    graph = json.loads(text)
    permuted = json.loads(text)
    permuted["nodes"] = list(reversed(permuted["nodes"]))
    permuted["edges"] = list(reversed(permuted["edges"]))
    for index, node in enumerate(permuted["nodes"]):
        node["position"] = {"x": 1000 + index * 37, "y": 2000 - index * 11}

    assert store._canonical_graph(json.dumps(permuted)) == store._canonical_graph(text)

    changed = json.loads(text)
    card = next(node for node in changed["nodes"] if node["id"] == "econ-renewal")
    card["data"]["variableCentsPerUnit"] = 100
    assert store._canonical_graph(json.dumps(changed)) != store._canonical_graph(text)


def test_the_fixture_database_keeps_one_branch_and_no_partial_writes(tmp_path):
    """Expected: the seeded notebook has exactly one branch and one baseline; a
    refused save (stale revision) leaves the revision and bytes unchanged."""
    path = support.saved_schema13(tmp_path)
    database = Database(path)
    database.initialize()
    original = support.graph_text(path)
    with pytest.raises(Exception) as raised:
        store.save_branch(database, "br-legacy-baseline", 0, GraphIn(nodes=[], edges=[]))
    assert "revision" in str(raised.value).lower() or "rev" in str(raised.value).lower()
    assert support.graph_text(path) == original
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM branches").fetchone()[0] == 1

# ---------------------------------------------------------------- career role

def _career() -> dict:
    return json.loads((support.CAREER_ROLE / "source.json").read_text(encoding="utf-8"))


def test_the_career_role_fixture_records_a_real_source_licence_and_geography():
    """Expected: a dated public posting with a resolvable URL, an open licence, an
    explicit permission and a bounded geography, plus the role's decisions and the
    evidence a candidate would need."""
    fixture = _career()
    source = fixture["source"]
    assert fixture["kind"] == "real dated public posting"
    assert source["url"].startswith("https://www.gov.uk/")
    assert source["published"] == "2026-07-01"
    assert source["retrieved_at"] == "2026-12-10"
    assert source["licence"] == "Open Government Licence v3.0"
    assert "nationalarchives.gov.uk/doc/open-government-licence" in source["licence_url"]
    assert "Crown copyright" in source["copyright"]
    assert "attributed excerpt only" in source["permission"]
    assert source["geography"].startswith("England")
    role = fixture["role"]
    assert role["decisions"] and role["evidence_expected"]
    assert "unpaid" in role["commitment"]


def test_the_committed_career_excerpt_is_attributed_and_bounded():
    """Expected: the excerpt file is short, names the source URL, the publication
    date, the licence and the copyright line, and the directory holds no copy of
    the full page."""
    fixture = _career()
    text = (support.CAREER_ROLE / fixture["excerpt"]["file"]).read_text(encoding="utf-8")
    assert len(text) < 2000
    assert fixture["source"]["url"] in text
    assert "1 July 2026" in text
    assert "Open Government Licence v3.0" in text
    assert "Crown copyright" in text
    assert text.count(">") >= 3, "the quotes must be marked as quotations"
    for path in support.CAREER_ROLE.iterdir():
        if path.is_file():
            assert path.stat().st_size < 8000, f"{path.name} looks like a copied page"


def test_the_career_fallback_is_synthetic_and_has_the_same_shape():
    """Expected: the CI fallback carries the same fields, is marked synthetic, and
    contains none of the real posting's text, so a release never depends on it."""
    real = _career()
    fallback = json.loads(
        (support.CAREER_ROLE / real["ci_fallback"]["file"]).read_text(encoding="utf-8")
    )
    assert fallback["synthetic"] is True
    assert set(fallback["role"]) == set(real["role"])
    joined = json.dumps(fallback)
    for forbidden in ("IFCA", "Marine Management", "Crown copyright", "gov.uk"):
        assert forbidden not in joined
    assert fallback["source"]["licence_url"] is None
    assert fallback["source"]["permission"] == "synthetic; no third-party text"


# ---------------------------------------------------------------- duplicate title


def test_two_cards_with_one_title_survive_a_save_and_are_named_by_id(tmp_path):
    """Expected: the API stores and returns both same-titled cards with distinct ids,
    and the envelope permits only the claim whose source is shareable — by id, even
    though both cards are titled "Approval record"."""
    fixture = json.loads(
        (support.DUPLICATE_TITLE / "graph.json").read_text(encoding="utf-8")
    )
    graph = fixture["graph"]
    database = Database(tmp_path / "duplicate.db")
    database.initialize()
    created = store.create_blueprint(
        database,
        title="Duplicate titles",
        mode="business",
        graph=GraphIn(**graph),
    )
    blueprint_id = created["blueprint"]["id"]
    branch_id = created["branch_id"]
    store.add_source(
        database,
        blueprint_id,
        title="Desk A memo (synthetic)",
        text="The first desk recorded the approval on Monday.",
        source_id="src-memo-a",
        share_scope="private",
    )
    store.add_source(
        database,
        blueprint_id,
        title="Desk B memo (synthetic)",
        text="The second desk recorded the approval on Tuesday.",
        source_id="src-memo-b",
        share_scope="shareable",
    )

    read = store.get_branch(database, branch_id)
    titled = [
        node["id"]
        for node in read["graph"]["nodes"]
        if node["data"]["title"] == "Approval record"
    ]
    assert titled == ["ev-approval-a", "ev-approval-b"]
    assert len({node["id"] for node in read["graph"]["nodes"]}) == len(read["graph"]["nodes"])

    body = envelope.read_envelope(database, blueprint_id, "markdown", branch_id)
    assert body["permitted_claim_ids"] == ["ev-approval-b"]
    assert "ev-approval-a" not in body["permitted_claim_ids"]


def test_no_server_module_resolves_a_card_by_title():
    """Expected: a scan of api/axiom finds no lookup that compares a card title to a
    name. The client has one such fallback (web/src/panels/ActionPanel.tsx:184); the
    server must not have any."""
    import re

    pattern = re.compile(r'(\["title"\]|\.title)\s*==|==\s*[\w\.\[\]"]*\.title')
    offenders = []
    for path in (support.ROOT / "api" / "axiom").rglob("*.py"):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if line.lstrip().startswith("#"):
                continue
            if pattern.search(line):
                offenders.append(f"{path.name}:{number}: {line.strip()[:80]}")
    assert offenders == []
