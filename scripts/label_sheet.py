#!/usr/bin/env python3
"""The human half of M5.3: a blind two-reviewer sheet, then its agreement.

The instrument can produce the empty sheet and score a completed one; it never
labels its own output. Run with --write to create the sheet, give it to two
reviewers who fill `reviewer_a`/`reviewer_b` independently, then run --score.
A partially filled sheet is refused: one reviewer is not a reliability study.

Usage:
  python scripts/label_sheet.py --dataset fixtures/evaluation/validation.json --write out/sheet.json
  python scripts/label_sheet.py --score out/sheet.json [--json out/agreement.json]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))

from axiom import evaluation  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", default=str(ROOT / "fixtures" / "evaluation" / "validation.json"))
    parser.add_argument("--write", default=None)
    parser.add_argument("--score", default=None)
    parser.add_argument("--json", default=None)
    args = parser.parse_args()

    if bool(args.write) == bool(args.score):
        parser.error("choose exactly one of --write and --score")
    if args.write:
        dataset = json.loads(Path(args.dataset).read_text(encoding="utf-8"))
        sheet = evaluation.label_sheet(dataset)
        target = Path(args.write)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(sheet, indent=2) + "\n", encoding="utf-8")
        print(f"sheet written: {target} ({len(sheet['cases'])} cases, {sheet['status']})")
        return 0
    sheet = json.loads(Path(args.score).read_text(encoding="utf-8"))
    agreement = evaluation.score_agreement(sheet)
    if agreement is None:
        print("not scored: both reviewer slots must be filled for every case")
        return 2
    if args.json:
        target = Path(args.json)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(agreement, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(agreement))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
