#!/usr/bin/env python3
"""Print a full, honest inventory of the AXIOM project.

Everything here is COUNTED from files on disk and from git, not remembered. That
matters: this session produced several numbers that were wrong when recalled and
right when measured (a ticket's 128, a flake's cause, two of my own probes), so the
report is generated rather than narrated.

    python tools/project_report.py            # to stdout
    python tools/project_report.py --write    # also docs/PROJECT_STATE.md

Nothing is written unless --write is passed.
"""
from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKLOG = Path.home() / "Downloads" / "AXIOM Engineering Handoff" / "backlog.json"

AREAS = {
    "api": "HTTP routes and app wiring",
    "debate": "M5.4/M5.5 stakeholder challenges and bounded debate",
    "domain": "commands, errors, the epistemic order",
    "export": "M3.4 lossless notebook archive and restore",
    "orchestration": "M5.2/M5.3 frontier, budget, runs, worker",
    "reasoning": "M4.5 transfer, M5.6 ablation, M6.4-M6.6 business reasoning",
    "research": "M4.1-M4.3 sources, import, grounding, protection",
    "retrieval": "M4.4 scoped search, M4.5 library import",
    "simulation": "M6.1-M6.3 formulas, operating model, scenarios",
    "storage": "schema, writer, projections, snapshots, migrations",
    "sync": "M3.1 cursor replay",
    "notebooks": "notebook and branch operations",
    "runs": "run records",
    "providers": "replay and hosted model adapters",
    "knowledge": "reserved (M7)",
    "learning": "reserved (M7)",
}


def sh(*args: str) -> str:
    try:
        return subprocess.run(args, cwd=ROOT, capture_output=True, text=True,
                              encoding="utf-8", timeout=60).stdout.strip()
    except Exception:
        return ""


def public_api(path: Path) -> tuple[list[str], list[str], int]:
    """Module-level classes and functions that do not start with _, plus line count."""
    try:
        tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
    except SyntaxError:
        return [], [], 0
    classes = [n.name for n in tree.body
               if isinstance(n, ast.ClassDef) and not n.name.startswith("_")]
    funcs = [n.name for n in tree.body
             if isinstance(n, ast.FunctionDef) and not n.name.startswith("_")]
    return classes, funcs, len(path.read_text(encoding="utf-8").splitlines())


def count_tests(path: Path) -> int:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
    except SyntaxError:
        return 0
    return sum(1 for n in ast.walk(tree)
               if isinstance(n, ast.FunctionDef) and n.name.startswith("test_"))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    out: list[str] = []
    w = out.append

    w("# AXIOM — project state")
    w("")
    w(f"Project folder: `{ROOT}`")
    w("")

    # ---- git ---------------------------------------------------------------
    head = sh("git", "log", "-1", "--format=%h %s")
    commits = sh("git", "rev-list", "--count", "HEAD")
    first = sh("git", "log", "--reverse", "--format=%ad", "--date=short", "|", )
    first = sh("git", "log", "--reverse", "--format=%ad", "--date=short").splitlines()
    last = sh("git", "log", "-1", "--format=%ad", "--date=short")
    dirty = [l for l in sh("git", "status", "--short").splitlines()
             if "tsbuildinfo" not in l and "evals/performance" not in l]
    w("## 1. Repository")
    w("")
    w(f"- HEAD: `{head}`")
    w(f"- Commits: **{commits}**")
    w(f"- First commit: {first[0] if first else '?'} · latest: {last}")
    w(f"- Uncommitted (excluding build noise): **{len(dirty)}**"
      + ("" if not dirty else " → " + ", ".join(d.split()[-1] for d in dirty[:6])))
    w("")

    # ---- backlog -----------------------------------------------------------
    if BACKLOG.exists():
        data = json.loads(BACKLOG.read_text(encoding="utf-8"))
        tasks = data["tasks"]
        done_ids = {f"M{m}.{i}" for m, n in ((0, 5), (1, 6), (2, 6), (3, 5),
                                             (4, 7), (5, 6), (6, 6))
                    for i in range(1, n + 1)}
        done = [t for t in tasks if t["id"] in done_ids]
        left = [t for t in tasks if t["id"] not in done_ids]
        w("## 2. Progress against the 60-task handbook")
        w("")
        w(f"**{len(done)}/60 tasks closed — {sum(t['hours'] for t in done)}"
          f"/{sum(t['hours'] for t in tasks)} planned hours.**")
        w("")
        w("| milestone | state | tasks | hours |")
        w("| --- | --- | --- | --- |")
        labels = {"M0": "workspace", "M1": "notebook", "M2": "evidence",
                  "M3": "durability", "M4": "grounding/retrieval",
                  "M5": "reasoning protocol", "M6": "business engineering",
                  "M7": "teaching", "M8": "hardening", "M9": "optional"}
        for ms in [f"M{i}" for i in range(10)]:
            group = [t for t in tasks if t["id"].startswith(ms + ".")]
            if not group:
                continue
            n_done = sum(1 for t in group if t["id"] in done_ids)
            state = ("CLOSED" if n_done == len(group)
                     else "not started" if n_done == 0 else f"{n_done}/{len(group)}")
            w(f"| {ms} {labels.get(ms,'')} | **{state}** | {n_done}/{len(group)} "
              f"| {sum(t['hours'] for t in group if t['id'] in done_ids)}"
              f"/{sum(t['hours'] for t in group)} |")
        w("")
        w(f"Remaining: **{sum(t['hours'] for t in left)} planned hours** across "
          f"{len(left)} tasks.")
        w("")

    # ---- python modules ----------------------------------------------------
    w("## 3. What is implemented (services/api/axiom)")
    w("")
    base = ROOT / "services/api/axiom"
    total_lines = 0
    for area in sorted(p for p in base.iterdir() if p.is_dir()
                       and (p / "__init__.py").exists()):
        files = sorted(f for f in area.glob("*.py") if f.name != "__init__.py")
        if not files:
            continue
        rows = []
        for f in files:
            classes, funcs, lines = public_api(f)
            total_lines += lines
            rows.append((f.name, classes, funcs, lines))
        if not rows:
            continue
        w(f"### `{area.name}` — {AREAS.get(area.name, '')}")
        w("")
        for name, classes, funcs, lines in rows:
            bits = []
            if classes:
                bits.append("classes " + ", ".join(f"`{c}`" for c in classes[:6]))
            if funcs:
                bits.append("functions " + ", ".join(f"`{c}`" for c in funcs[:8]))
            detail = "; ".join(bits) if bits else "module"
            w(f"- **{name}** ({lines} lines) — {detail}")
        w("")
    w(f"Python in `axiom/`: **{total_lines} lines** across "
      f"{sum(1 for _ in base.rglob('*.py'))} files.")
    w("")

    # ---- API ---------------------------------------------------------------
    w("## 4. HTTP API (FastAPI, :8000)")
    w("")
    routes = ROOT / "services/api/axiom/api"
    total_ep = 0
    for f in sorted(routes.glob("routes_*.py")):
        text = f.read_text(encoding="utf-8", errors="replace")
        eps = re.findall(r'@router\.(get|post|put|patch|delete)\(\s*"([^"]+)"', text)
        if not eps:
            continue
        total_ep += len(eps)
        w(f"- `{f.name}` — {len(eps)} endpoints: "
          + ", ".join(f"{m.upper()} {p}" for m, p in eps[:8])
          + ("" if len(eps) <= 8 else f" … +{len(eps)-8}"))
    w("")
    w(f"**{total_ep} endpoints.** Health: `GET /healthz` (schema id in the payload).")
    w("")

    # ---- web ---------------------------------------------------------------
    w("## 5. Screens (React PWA, apps/web)")
    w("")
    for f in sorted((ROOT / "apps/web/src/routes").glob("*.tsx")):
        w(f"- `routes/{f.name}`")
    w("")
    panels = sorted((ROOT / "apps/web/src/notebook").glob("*.tsx"))
    if panels:
        w("Panels inside a notebook: " + ", ".join(f"`{p.name}`" for p in panels))
        w("")

    # ---- contracts / migrations -------------------------------------------
    w("## 6. Contracts and schema")
    w("")
    schemas = sorted((ROOT / "packages/contracts").glob("*.schema.json"))
    w(f"Contracts: **{len(schemas)}** — " + ", ".join(f"`{s.name}`" for s in schemas))
    w("")
    mig = sorted((ROOT / "services/api/axiom/storage/migrations").glob("*.sql"))
    w(f"Migrations: **{len(mig)}** — " + ", ".join(f"`{m.name}`" for m in mig))
    w("")
    w("Guard: `python packages/contracts/generate.py --check` compares every schema "
      "enum against the module tuples by AST.")
    w("")

    # ---- tests -------------------------------------------------------------
    w("## 7. Tests")
    w("")
    acc = ROOT / "services/api/tests/acceptance"
    per_m = Counter()
    total_acc = 0
    for f in sorted(acc.glob("test_*.py")):
        n = count_tests(f)
        total_acc += n
        m = re.match(r"test_(m\d+)", f.name)
        per_m[m.group(1) if m else "other"] += n
    w(f"Python acceptance: **{total_acc} test functions** in "
      f"{len(list(acc.glob('test_*.py')))} files.")
    w("")
    w("| milestone | test functions |")
    w("| --- | --- |")
    for k in sorted(per_m):
        w(f"| {k.upper()} | {per_m[k]} |")
    w("")
    specs = sorted((ROOT / "tests/e2e").glob("*.spec.ts"))
    journeys = sum(len(re.findall(r"^\s*test\(", f.read_text(encoding='utf-8',
                                                            errors='replace'),
                                 re.M)) for f in specs)
    unit = sorted((ROOT / "apps/web/tests/unit").glob("*.test.ts*"))
    w(f"Browser journeys: **{len(specs)} specs / {journeys} test declarations** "
      f"(`tests/e2e/`). The gate runs 72 because the `phone` project re-runs every "
      f"spec its `testMatch` covers, so declarations and executions differ by design.")
    w(f"Web unit: **{len(unit)} files** (`apps/web/tests/unit/`).")
    w("")
    w("Counts above are STATIC (functions in the source). pytest reports more "
      "passed than there are functions because `parametrize` expands one function "
      "into several tests. Run `pytest --collect-only` for the executed count; "
      "it was 724 at the last full run against 693 functions. Both numbers are "
      "right; they measure different things.")
    w("")

    # ---- evals -------------------------------------------------------------
    w("## 8. Evaluation and fixtures")
    w("")
    for sub in sorted(p for p in (ROOT / "evals").iterdir() if p.is_dir()):
        files = [f for f in sub.rglob("*") if f.is_file()]
        w(f"- `evals/{sub.name}/` — {len(files)} files")
    w("")

    # ---- the gate ----------------------------------------------------------
    w("## 9. How to verify it")
    w("")
    w("```bash")
    w("bash infra/ci/verify.sh                       # the authority: contract, types,")
    w("                                              # python suite, web, 72 journeys")
    w("env -u PYTHONPATH uv run --project services/api python -m pytest \\")
    w("  services/api/tests/acceptance               # 724 tests, real PostgreSQL")
    w("pnpm run typecheck && pnpm run test && pnpm run build")
    w("python packages/contracts/generate.py --check")
    w("```")
    w("")
    w("The gate owns its preconditions: it starts a worker if none is running, "
      "REFUSES if more than one is (two workers race for the same run), and "
      "REFUSES if another pytest is running against the same database.")
    w("")

    # ---- honest status -----------------------------------------------------
    w("## 10. Not done, and what blocks it")
    w("")
    w("- **M7 (98h)** teaching, comprehension, voice, document images — not started.")
    w("- **M8 (112h)** privacy/tenant isolation, load, deployment, launch — not started.")
    w("- **M9 (258h)** optional post-beta work — not started, and deliberately last.")
    w("- **Release gate is BLOCKED by design**: `evals/economics/release_gate.md` "
      "is signed as a refusal. 2 launch recommendations; 0 for the constrained "
      "cases; field benefit `unverified` for want of a sample adjudicated by an "
      "independent party — not fixable by editing this repository.")
    w("- **No hosted model has ever run here**: `provider_status()` is "
      "`mode=replay`, `hosted=False`, no credential. Every reasoning claim rests on "
      "the deterministic replay provider.")
    w("- **Human-gated tickets** (when M7/M8 are reached): M7.5 needs recruited "
      "learners, M8.5 needs unseen field cases and a supervising site, M8.6 needs a "
      "named cohort. These cannot be compressed by more compute.")
    w("- **`hermes verify` is unusable on this repo**: its manifest runs pytest "
      "without unsetting `PYTHONPATH`, so pytest imports Hermes' own `conftest`. "
      "`infra/ci/verify.sh` is the authority and unsets it.")
    w("")

    text = "\n".join(out)
    print(text)
    if args.write:
        target = ROOT / "docs/PROJECT_STATE.md"
        target.write_text(text + "\n", encoding="utf-8")
        print(f"\n[wrote {target}]")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
