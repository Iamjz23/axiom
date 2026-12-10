"""M5.3: the blind two-reviewer instrument is reachable and honest.

The sheet is deliberately empty; a score is refused until both reviewers label
every case. A local template fallback is not a "useful reviewed result".
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from axiom.evaluation import EvaluationMeasures, label_sheet, score_agreement

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "label_sheet.py"


def test_a_fallback_template_is_not_a_useful_reviewed_result():
    useful = EvaluationMeasures(action="rewire", case_key="k", valid_draft=True, validated=True)
    fallback = EvaluationMeasures(
        action="rewire", case_key="k", valid_draft=True, validated=True, fallback=True
    )
    assert useful.useful is True
    assert fallback.useful is False


def test_the_label_sheet_starts_blank_and_agreement_refuses_it():
    dataset = {"dataset": "held-out", "version": 1, "cases": [{"id": "c1", "action": "rewire"}]}
    sheet = label_sheet(dataset)
    assert sheet["status"] == "not_run"
    assert sheet["agreement"] is None
    assert sheet["cases"][0]["reviewer_a"]["useful"] is None
    assert score_agreement(sheet) is None

    filled = json.loads(json.dumps(sheet))
    filled["cases"][0]["reviewer_a"]["useful"] = True
    filled["cases"][0]["reviewer_b"]["useful"] = True
    scored = score_agreement(filled)
    assert scored == {"n": 1, "observed_agreement": 1.0, "expected_agreement": 1.0, "kappa": 1.0}


def test_the_cli_writes_a_sheet_and_refuses_to_score_it_unfilled(tmp_path: Path):
    sheet_path = tmp_path / "sheet.json"
    written = subprocess.run(
        [sys.executable, str(SCRIPT), "--write", str(sheet_path)],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )
    assert written.returncode == 0, written.stderr
    sheet = json.loads(sheet_path.read_text(encoding="utf-8"))
    assert sheet["status"] == "not_run"

    scored = subprocess.run(
        [sys.executable, str(SCRIPT), "--score", str(sheet_path)],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )
    assert scored.returncode == 2
    assert "both reviewer slots" in scored.stdout
