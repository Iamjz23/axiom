#!/usr/bin/env python3
"""The human half of M5.3: a blind two-reviewer sheet, then its agreement.

The instrument can produce the empty sheet and score a completed one; it never
labels its own output. Run with --write to create the sheet, give it to two
reviewers who fill `reviewer_a`/`reviewer_b` independently, then run --score.
An incomplete sheet gets a coverage receipt but no agreement. Explicit
cannot_tell is a third label; an empty cell is missing. A single unanimous
category gives raw agreement, not a defined kappa or a release qualification.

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
        try:
            with target.open("x", encoding="utf-8") as handle:
                handle.write(json.dumps(sheet, indent=2) + "\n")
        except FileExistsError:
            parser.error("choose a new path; a reviewer sheet must never replace existing labels")
        print(f"sheet written: {target} ({len(sheet['cases'])} cases, {sheet['status']})")
        return 0
    source = Path(args.score)
    try:
        report = evaluation.agreement_report(json.loads(source.read_text(encoding="utf-8")))
    except (OSError, ValueError) as exc:
        parser.error(f"invalid sheet: {exc}")
    if args.json:
        target = Path(args.json)
        if target.exists() and target.samefile(source):
            parser.error("a receipt cannot overwrite the original labels")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report))
    if report["agreement"] is None:
        print("not scored: both reviewer slots must be filled for every case")
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
