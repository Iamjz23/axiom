"""Rehearse the release's restore path on a clean directory (M8.3).

Usage: python scripts/restore_drill.py [--json PATH]
       python scripts/restore_drill.py --prepare-ui DIR
       python scripts/restore_drill.py --record-shadow

The default run is the whole drill of handbook section 8: backup through the
shipped command, migration of copies, interruption, newer-file refusal, the
shadow projection over the historical fixtures, the rollout record, the
critical-discrepancy plan, and the UI close. Exit code 0 only when every check
passes.

`--prepare-ui DIR` builds the restored project the browser journey runs on
(`tests/e2e/restore-drill.spec.ts`) and writes `DIR/manifest.json`; the spec
records its result in `docs/v4/restore-drill-ui.json`, which the drill reads.

`--record-shadow` rewrites `fixtures/release/shadow/recorded.json`. That is a
release decision made by hand; the drill itself never writes that file.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))

from axiom import drills  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json", default=None)
    parser.add_argument("--prepare-ui", default=None, metavar="DIR")
    parser.add_argument("--record-shadow", action="store_true")
    args = parser.parse_args()
    if args.record_shadow:
        record = drills.record_shadow()
        print(json.dumps({"recorded": len(record["cases"]), "runner": record["recorded_with"]}))
        return 0
    if args.prepare_ui:
        root = Path(args.prepare_ui)
        root.mkdir(parents=True, exist_ok=True)
        journey = drills.journey_restore(root)
        manifest = {
            "restored": journey["restored"],
            "data_cutoff": journey["data_cutoff"],
            "post_cutoff_edits": journey["post_cutoff_edits"],
            "journey": journey["journey"],
            "code_digest": drills.ui_input_digest(),
        }
        (root / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(manifest))
        return 0
    with tempfile.TemporaryDirectory() as tmp:
        report = drills.run_all(Path(tmp))
    if args.json:
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"passed": report["passed"], "checks": report["checks"]}))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
