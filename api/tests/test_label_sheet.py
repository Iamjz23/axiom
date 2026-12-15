"""M5.3: the blind two-reviewer instrument is reachable and honest.

The sheet is deliberately empty; a score is refused until both reviewers label
every case. A local template fallback is not a "useful reviewed result".
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from axiom.evaluation import CorpusError, EvaluationMeasures, agreement_report, label_sheet, score_agreement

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
    assert scored == {
        "n": 1, "matches": 1, "observed_agreement": 1.0, "expected_agreement": 1.0,
        "kappa": None, "kappa_status": "undefined_no_variation",
    }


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


def test_v2_constant_panels_are_not_perfect_reliability():
    for value in [True, False, "cannot_tell"]:
        sheet = _rated([(value, value)] * 30)
        report = agreement_report(sheet)
        assert report["agreement"]["n"] == report["agreement"]["matches"] == 30
        assert report["agreement"]["kappa"] is None
        assert report["agreement"]["kappa_status"] == "undefined_no_variation"
        assert report["status"] == "descriptive_only"


def _rated(pairs):
    sheet = label_sheet({"dataset": "private-data", "version": 1, "cases": [
        {"id": f"private-case-{i}", "action": "rewire"} for i in range(len(pairs))
    ]})
    for row, (left, right) in zip(sheet["cases"], pairs):
        row["reviewer_a"]["useful"] = left
        row["reviewer_b"]["useful"] = right
    return sheet


def test_v2_missing_is_not_a_label_and_disagreements_survive_adjudication():
    labels = [(True, True), (False, "cannot_tell"), ("cannot_tell", False)]
    sheet = _rated([*labels, (None, True)])
    assert score_agreement(sheet) is None
    partial = agreement_report(sheet)
    assert partial["status"] == "not_run"
    assert partial["coverage"]["missing_slots"] == 1
    assert partial["coverage"]["paired_cases"] == 3
    assert partial["coverage"]["reviewers"]["reviewer_a"]["cannot_tell"] == 1
    assert partial["agreement"] is None
    complete = _rated(labels)
    before = agreement_report(complete)
    assert before["disagreement_rows"] == [2, 3]
    assert before["agreement"]["kappa"] == 0
    assert before["agreement"]["observed_agreement"] == 0.3333
    assert "private-" not in json.dumps(before)
    complete["cases"][1]["adjudication"]["reviewer_a"] = "overridden"
    complete["cases"][1]["reviewer_b"]["notes"] = "private-remark"
    assert agreement_report(complete) == before
    assert complete["cases"][1]["reviewer_a"]["useful"] is False


def test_v2_rejects_changed_manifest_and_integer_pseudo_votes():
    sheet = _rated([(True, True), (False, False)])
    assert score_agreement(sheet)["kappa"] == 1
    sheet["cases"][0]["reviewer_b"]["useful"] = 1
    with pytest.raises(CorpusError):
        score_agreement(sheet)
    sheet["cases"].pop(0)
    with pytest.raises(CorpusError):
        agreement_report(sheet)


def test_legacy_sheets_keep_their_recorded_score_and_get_an_explicit_new_receipt():
    old = {"cases": [{"reviewer_a": {"useful": True}, "reviewer_b": {"useful": True}}],
           "agreement": {"kappa": 1.0}}
    report = agreement_report(old)
    assert report["source_instrument"] == "legacy-unversioned"
    assert report["instrument"] == "axiom-usefulness/2"
    assert report["agreement"]["kappa"] is None
    assert old["agreement"] == {"kappa": 1.0}


def test_cli_writes_denominators_and_never_overwrites_a_label_sheet(tmp_path):
    path = tmp_path / "labels.json"
    receipt = tmp_path / "receipt.json"

    def score(destination):
        return subprocess.run(
            [sys.executable, str(SCRIPT), "--score", str(path), "--json", str(destination)],
            cwd=ROOT, text=True, capture_output=True, check=False,
        )

    path.write_text(json.dumps(_rated([(None, "cannot_tell")])), encoding="utf-8")
    assert score(receipt).returncode == 2
    assert json.loads(receipt.read_text())["coverage"]["missing_slots"] == 1
    frozen = json.dumps(_rated([("cannot_tell", "cannot_tell")]))
    path.write_text(frozen, encoding="utf-8")
    assert score(receipt).returncode == 0
    report = json.loads(receipt.read_text())
    assert report["agreement"]["kappa"] is None
    assert report["instrument"] == "axiom-usefulness/2"
    assert score(path).returncode == 2
    assert path.read_text() == frozen
