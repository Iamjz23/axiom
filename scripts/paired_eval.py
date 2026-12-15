"""Generate the paired evaluation table before a prompt or provider change.

The table compares two sides on the same frozen validation corpus, case by case:
the local template fallback (the offline/manual baseline) and the deterministic
fixture provider (the candidate path). A hosted candidate plugs in by replacing
the candidate provider; the corpus, packet allowlist, settings, retry/token budget
and fallback policy are recorded so the comparison cannot be rerun under different
terms and still be called the same measurement.

Usage:
  python scripts/paired_eval.py --out out/paired.json --write-review-sheet out/blind.json
  python scripts/paired_eval.py --out out/paired-rated.json --review-sheet out/blind.json
  python scripts/paired_eval.py --candidate fixture --corpus validation
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))

from axiom import evaluation, prompts  # noqa: E402
from axiom.config import Settings  # noqa: E402
from axiom.paired import SERVED_SKILLS, compare, require_complete  # noqa: E402
from tests.corpus_harness import CapturingFixture, run_case  # noqa: E402

CORPUS = ROOT / "fixtures" / "evaluation"


class OfflineProvider:
    """The provider is down: every call falls back to the labelled template."""

    name = "offline"

    def generate(self, action, packet, response_schema=None, settings=None):
        raise TimeoutError("provider deadline unavailable in the paired baseline")


def load_corpus(name: str) -> dict:
    path = CORPUS / f"{name}.json"
    return json.loads(path.read_text(encoding="utf-8"))


def run_side(cases: list[dict], root: Path, provider, label: str) -> tuple[list, set[str], list[str]]:
    measures = []
    packet_fields: set[str] = set()
    skipped_stub: list[str] = []
    for case in cases:
        if case.get("action") not in SERVED_SKILLS:
            continue
        if case.get("provider") == "stub":
            skipped_stub.append(str(case.get("id") or ""))
            continue
        run = run_case(case, root / label / case["id"], provider=provider())
        if run.measures is None:
            raise SystemExit(f"{case['id']} ({label}) produced no measures: {run.status} {run.body}")
        measures.append(run.measures)
        for packet in run.provider_packets:
            packet_fields.update(packet.keys())
    return measures, packet_fields, skipped_stub


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(ROOT / "docs/v4/paired-evaluation-v2.json"))
    reviews = parser.add_mutually_exclusive_group()
    reviews.add_argument("--write-review-sheet", type=Path, help="New blank candidate-usefulness instrument.")
    reviews.add_argument("--review-sheet", type=Path, help="Original blind ratings for this candidate/config.")
    parser.add_argument("--corpus", default="validation", choices=["validation", "sealed_test"])
    parser.add_argument("--candidate", default="fixture", choices=["fixture", "offline"])
    parser.add_argument("--baseline", default="template", choices=["template", "offline"])
    args = parser.parse_args()
    target = Path(args.out)
    labels = args.review_sheet or args.write_review_sheet
    if labels and (labels.resolve() == target.resolve() or
                   (labels.exists() and target.exists() and target.samefile(labels))):
        parser.error("reviewer labels and paired results need separate paths")
    if args.write_review_sheet and args.write_review_sheet.exists():
        parser.error("choose a new path for the blank reviewer sheet")
    if args.corpus == "sealed_test" and args.candidate != "fixture":
        parser.error("the sealed corpus is reserved for the frozen-label gate; run fixture candidates only")

    corpus = load_corpus(args.corpus)
    cases = corpus["cases"]
    with tempfile.TemporaryDirectory() as tmp:
        baseline_provider = OfflineProvider if args.baseline in ("template", "offline") else CapturingFixture
        candidate_provider = CapturingFixture if args.candidate == "fixture" else OfflineProvider
        baseline, _baseline_fields, skipped_stub = run_side(cases, Path(tmp), baseline_provider, "baseline")
        candidate, packet_fields, _ = run_side(cases, Path(tmp), candidate_provider, "candidate")

    prompts_hash = hashlib.sha256(Path(prompts.__file__).read_bytes()).hexdigest()
    settings = Settings.for_test(Path(tempfile.gettempdir()) / "paired-settings")
    corpus_settings = corpus.get("settings") or {}
    daily_budget = int(corpus_settings.get("daily_budget_microusd") or settings.daily_budget_microusd)
    budget = {
        "temperature": 0,
        "retries": 0,
        "fallback_policy": (
            "A labelled local template answers when the provider fails; a template "
            "success is counted as fallback, never as a provider success."
        ),
        "request_budget_microusd": settings.request_budget_microusd,
        "daily_budget_microusd": daily_budget,
        "max_output_tokens": settings.max_output_tokens,
        "provider_timeout_seconds": settings.provider_timeout_seconds,
    }
    evaluated_cases = [c for c in cases if c.get("action") in SERVED_SKILLS and c.get("provider") != "stub"]
    table = compare(
        baseline,
        candidate,
        primary_name=args.baseline,
        secondary_name=args.candidate,
        primary_config={"provider": args.baseline, "prompts_sha256": prompts_hash, **budget},
        actions=SERVED_SKILLS,
        expected_cases=[(case["action"], case["id"]) for case in evaluated_cases],
        secondary_config={
            "provider": args.candidate,
            "prompts_sha256": prompts_hash,
            "packet_fields": sorted(packet_fields),
            **budget,
        },
    )
    if args.candidate == "fixture" and not packet_fields:
        raise SystemExit(
            "the fixture candidate captured no packet: the allowlist would be empty "
            "and the table could not be re-derived"
        )
    table["corpus"] = {
        "name": args.corpus,
        "dataset": corpus.get("dataset"),
        "version": corpus.get("version"),
        "digest": hashlib.sha256(
            json.dumps(corpus, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest(),
        "cases": len(evaluated_cases),
        "total_corpus_cases": len(cases),
        "skipped_stub_cases": skipped_stub,
        "cases_by_action": {
            action: sum(1 for case in evaluated_cases if case.get("action") == action)
            for action in SERVED_SKILLS
        },
    }
    require_complete(table)
    thin = [row["action"] for row in table["rows"] if row["secondary"]["calls"] < 2]
    if thin:
        raise SystemExit(f"fewer than two paired cases for: {', '.join(thin)}")
    try:
        config = table["config"]
        if args.review_sheet:
            sheet = json.loads(args.review_sheet.read_text(encoding="utf-8"))
            if not isinstance(sheet, dict):
                parser.error("the reviewer sheet must be an object")
        else:
            sheet = evaluation.paired_review_sheet(corpus, evaluated_cases, config)
        table["human_review"] = evaluation.paired_review_receipt(corpus, evaluated_cases, config, sheet)
        if args.write_review_sheet:
            args.write_review_sheet.parent.mkdir(parents=True, exist_ok=True)
            with args.write_review_sheet.open("x", encoding="utf-8") as handle:
                handle.write(json.dumps(sheet, indent=2) + "\n")
    except (OSError, ValueError) as exc:
        parser.error(f"invalid reviewer sheet: {exc}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(table, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"guard": table["guard"], "rows": len(table["rows"])}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
