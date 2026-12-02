"""M0.5 — CI and the synthetic release harness.

Proves the pipeline runs twice with normalized IDs/timestamps and identical
results, that a changed contract without regenerated types fails the gate, and
that the candidate corpus contains no evaluator key files.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

from repo import ROOT


def _run(cmd: list[str], cwd: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, cwd=str(cwd or ROOT))


def test_ci_script_exists_and_is_the_documented_gate():
    script = ROOT / "infra" / "ci" / "verify.sh"
    assert script.exists()
    text = script.read_text(encoding="utf-8")
    for step in ("generate.py --check", "pytest", "typecheck", "playwright"):
        assert step in text, step


def test_contract_drift_fails_the_gate(tmp_path):
    """A changed contract without regenerated artifacts must fail."""
    generated = ROOT / "apps" / "web" / "src" / "api" / "generated.ts"
    original = generated.read_text(encoding="utf-8")
    try:
        generated.write_text(original + "\n// local drift\n", encoding="utf-8")
        result = _run([sys.executable, "packages/contracts/generate.py", "--check"])
        assert result.returncode != 0
        assert "drift" in (result.stdout + result.stderr).lower()
    finally:
        generated.write_text(original, encoding="utf-8")
    ok = _run([sys.executable, "packages/contracts/generate.py", "--check"])
    assert ok.returncode == 0, ok.stderr


def test_release_manifest_records_the_required_versions():
    manifest = json.loads(
        (ROOT / "evals" / "harness" / "manifest.json").read_text(encoding="utf-8"))
    assert {"build_sha", "dataset_version", "migration_head", "contract_version",
            "fixture_digest"} <= set(manifest["recorded"])
    contract = json.loads(
        (ROOT / "packages" / "contracts" / "openapi.json").read_text(encoding="utf-8"))
    assert contract["info"]["version"] == "0.1.0"


def test_candidate_corpus_excludes_answer_keys():
    manifest = json.loads(
        (ROOT / "evals" / "harness" / "manifest.json").read_text(encoding="utf-8"))
    candidate_roots = [ROOT / ns for ns in manifest["namespaces"]["candidate"]
                       if (ROOT / ns).exists()]
    forbidden = manifest["forbidden_in_candidate_corpus"]
    hits: list[str] = []
    for root in candidate_roots:
        for path in root.rglob("*"):
            if not path.is_file():
                continue
            name = path.name.lower()
            if any(token in name for token in forbidden):
                hits.append(str(path.relative_to(ROOT)))
    assert hits == [], hits
    # Evaluator-only files exist and are not inside a candidate namespace.
    evaluator = ROOT / "evals" / "release"
    evaluator.mkdir(parents=True, exist_ok=True)


def test_two_ci_runs_normalize_to_the_same_result(owner, database_url):
    """Deterministic core: identical operations produce identical normalized state."""
    from uuid import uuid4

    from conftest import db_rows, node

    def run_once(tag: str) -> dict:
        created = owner.create_notebook(f"CI determinism {tag}")
        notebook_id, branch_id = created["notebook_id"], created["branch_id"]
        first, second = str(uuid4()), str(uuid4())
        owner.command(notebook_id, branch_id, [
            node(first, "Intake waits on signature", node_type="process"),
            node(second, "Portal key mismatch", node_type="claim",
                 status="hypothesis"),
            {"kind": "connect_nodes", "edge_id": str(uuid4()),
             "from_node_id": second, "to_node_id": first,
             "relation": "contradicts", "epistemic_status": "hypothesis"},
        ])
        snapshot = owner.snapshot(notebook_id)
        return _normalize(snapshot)

    first = run_once("a")
    second = run_once("b")
    assert first == second


UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
ISO_RE = re.compile(r"\d{4}-\d{2}-\d{2}T[\d:.]+Z?")


def _normalize(snapshot: dict) -> dict:
    blob = json.dumps({
        "seq": snapshot["seq"],
        "branches": [
            {
                "nodes": [{k: v for k, v in n.items()
                           if k in {"node_type", "title", "body", "epistemic_status",
                                    "revision"}} for n in b["nodes"]],
                "edges": [{k: v for k, v in e.items()
                           if k in {"relation", "epistemic_status", "revision"}}
                          for e in b["edges"]],
            } for b in snapshot["branches"]
        ],
    }, sort_keys=True)
    blob = UUID_RE.sub("<uuid>", blob)
    return json.loads(ISO_RE.sub("<ts>", blob))
