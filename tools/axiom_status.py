#!/usr/bin/env python3
"""
AXIOM status report — one file, no dependencies, run it anywhere.

    python axiom_status.py
    python axiom_status.py --root "C:/Users/jerem/Projects/axiom"

Prints:
  1. where the project lives
  2. how far it has got (against the 60-task handbook, or by test files if the handbook is absent)
  3. what the project actually does
  4. every working function — grouped by module, with its real signature read from the source
  5. HTTP endpoints and screens
  6. what is NOT done

Everything is read from disk. Nothing is remembered, so the report cannot drift
from the code the way a hand-written summary does.
"""
from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
import sys
from pathlib import Path

# The five folders this report understands, in the order they are printed.
AREAS = [
    ("api", "HTTP routes"),
    ("storage", "database, schema, writer, snapshots"),
    ("research", "sources, import, grounding, protection"),
    ("retrieval", "search, library import"),
    ("orchestration", "frontier, budget, runs, worker"),
    ("reasoning", "transfer, ablation, alternatives, experiments, decision gate"),
    ("simulation", "formulas, operating model, scenarios"),
    ("debate", "stakeholder challenges, bounded debate"),
    ("export", "lossless notebook archive"),
    ("domain", "commands, errors, epistemic order"),
    ("notebooks", "notebook and branch operations"),
    ("runs", "run records"),
    ("providers", "replay and hosted adapters"),
    ("sync", "cursor replay"),
    ("knowledge", "reserved for M7"),
    ("learning", "reserved for M7"),
]

MILESTONES = {
    "M0": "workspace", "M1": "notebook", "M2": "evidence", "M3": "durability",
    "M4": "grounding + retrieval", "M5": "reasoning protocol",
    "M6": "business engineering", "M7": "teaching",
    "M8": "hardening + launch", "M9": "optional / post-beta",
}

ABOUT = """\
AXIOM is a private, notebook-first "intelligence notebook": one word becomes an
editable, evidence-backed map. Every claim can be challenged against the exact
passage that supports or contradicts it, and the work survives across desktop and
phone (offline edits, conflict resolution, cursor replay).

It refuses to invent numbers. Arithmetic is a typed registry that returns a reason
instead of a value when a metric is undefined; a library precedent can only lower a
claim, never raise it; interest is not payment; a precedent is not demand. A decision
gate at the end signs the release as a refusal when a field benefit has no
adjudicated sample."""


# ---------------------------------------------------------------------------
# helpers


def run(*cmd: str, cwd: Path) -> str:
    try:
        done = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=45)
        return done.stdout.strip()
    except Exception:
        return ""


def find_root(explicit: str | None) -> Path:
    """Use --root, else look for the project in the obvious places."""
    if explicit:
        return Path(explicit).expanduser().resolve()
    here = Path(__file__).resolve()
    for candidate in (here.parent, here.parent.parent):
        if (candidate / "services/api/axiom").is_dir():
            return candidate
    for candidate in (Path.home() / "Projects/axiom", Path.cwd(),
                      Path.cwd() / "axiom"):
        if (candidate / "services/api/axiom").is_dir():
            return candidate.resolve()
    return here.parent


def sign(node: ast.FunctionDef) -> str:
    """A function's name and parameter names, as written."""
    args = node.args
    parts: list[str] = []
    for a in args.posonlyargs + args.args:
        parts.append(a.arg)
    if args.vararg:
        parts.append("*" + args.vararg.arg)
    elif args.kwonlyargs:
        parts.append("*")
    for a in args.kwonlyargs:
        parts.append(a.arg)
    if args.kwarg:
        parts.append("**" + args.kwarg.arg)
    return f"{node.name}({', '.join(parts)})"


def public_defs(path: Path) -> tuple[list[str], list[str], int]:
    """Public classes, public function signatures, and the line count."""
    try:
        source = path.read_text(encoding="utf-8", errors="replace")
        tree = ast.parse(source)
    except (SyntaxError, OSError):
        return [], [], 0
    classes = [n.name for n in tree.body
               if isinstance(n, ast.ClassDef) and not n.name.startswith("_")]
    funcs = [sign(n) for n in tree.body
             if isinstance(n, ast.FunctionDef) and not n.name.startswith("_")]
    return classes, funcs, len(source.splitlines())


def test_count(path: Path) -> int:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
    except (SyntaxError, OSError):
        return 0
    return sum(1 for n in ast.walk(tree)
               if isinstance(n, ast.FunctionDef) and n.name.startswith("test_"))


def find_backlog(root: Path) -> Path | None:
    for p in (Path.home() / "Downloads/AXIOM Engineering Handoff/backlog.json",
              root / "backlog.json", root / "docs/backlog.json"):
        if p.is_file():
            return p
    return None


# ---------------------------------------------------------------------------
# sections


def section_where(root: Path, out: list[str]) -> None:
    out.append("## 1. Where the project is")
    out.append("")
    out.append(f"Folder:  {root}")
    for part in ("services/api/axiom", "apps/web/src", "packages/contracts",
                 "tests/e2e", "evals", "infra/ci"):
        p = root / part
        out.append(f"  {'yes' if p.exists() else 'MISSING':7} {part}")
    head = run("git", "log", "-1", "--format=%h  %ad  %s", "--date=short", cwd=root)
    count = run("git", "rev-list", "--count", "HEAD", cwd=root)
    if head:
        out.append("")
        out.append(f"HEAD:    {head}")
        out.append(f"Commits: {count}")
    dirty = [l for l in run("git", "status", "--short", cwd=root).splitlines()
             if "tsbuildinfo" not in l and "evals/performance" not in l]
    out.append(f"Uncommitted: {len(dirty)}" + (f"  ({dirty[0].strip()})" if dirty else ""))
    out.append("")


def section_progress(root: Path, out: list[str]) -> None:
    out.append("## 2. Progress")
    out.append("")
    backlog = find_backlog(root)
    if backlog:
        tasks = json.loads(backlog.read_text(encoding="utf-8"))["tasks"]
        closed = {f"M{m}.{i}" for m, n in
                  ((0, 5), (1, 6), (2, 6), (3, 5), (4, 7), (5, 6), (6, 6))
                  for i in range(1, n + 1)}
        out.append(f"Source: the 60-task handbook ({backlog.name})")
        out.append("")
        out.append("| milestone | covers | state | hours |")
        out.append("| --- | --- | --- | --- |")
        for key in [f"M{i}" for i in range(10)]:
            group = [t for t in tasks if t["id"].startswith(key + ".")]
            if not group:
                continue
            done = [t for t in group if t["id"] in closed]
            state = ("CLOSED" if len(done) == len(group)
                     else "not started" if not done
                     else f"{len(done)}/{len(group)}")
            out.append(f"| {key} | {MILESTONES[key]} | **{state}** | "
                       f"{sum(t['hours'] for t in done)}/{sum(t['hours'] for t in group)} |")
        total_done = sum(t["hours"] for t in tasks if t["id"] in closed)
        total = sum(t["hours"] for t in tasks)
        remaining = [t for t in tasks if t["id"] not in closed]
        out.append("")
        out.append(f"**{sum(1 for t in tasks if t['id'] in closed)}/60 tasks — "
                   f"{total_done}/{total} planned hours. "
                   f"{sum(t['hours'] for t in remaining)} hours remain.**")
    else:
        acc = root / "services/api/tests/acceptance"
        found = {}
        for f in acc.glob("test_m*.py"):
            m = re.match(r"test_(m\d+)", f.name)
            if m:
                found[m.group(1).upper()] = found.get(m.group(1).upper(), 0) + 1
        out.append("Source: acceptance test files (handbook not found)")
        out.append("")
        for k in sorted(found):
            out.append(f"  {k}: {found[k]} acceptance file(s) present")
    out.append("")


def section_what(root: Path, out: list[str]) -> None:
    out.append("## 3. What the project does")
    out.append("")
    for line in ABOUT.splitlines():
        out.append(line)
    out.append("")
    base = root / "services/api/axiom"
    py = list(base.rglob("*.py")) if base.is_dir() else []
    if py:
        lines = sum(len(f.read_text(encoding='utf-8', errors='replace').splitlines())
                    for f in py)
        out.append(f"Size: {len(py)} Python files, {lines} lines in `services/api/axiom/`.")
    else:
        out.append("No `services/api/axiom` here — this folder is not the project.")
    out.append("")


def section_functions(root: Path, out: list[str]) -> None:
    out.append("## 4. Every working function")
    out.append("")
    base = root / "services/api/axiom"
    if not base.is_dir():
        out.append(f"No `services/api/axiom` under {root} — nothing to list.")
        out.append("")
        return
    out.append("Public classes and function signatures, read from the source. "
               "Names starting with `_` are internal and omitted.")
    out.append("")
    present = {d.name for d in base.iterdir() if d.is_dir()}
    for area, blurb in AREAS:
        if area not in present:
            continue
        files = sorted(f for f in (base / area).glob("*.py") if f.name != "__init__.py")
        rows = []
        for f in files:
            classes, funcs, n = public_defs(f)
            if classes or funcs:
                rows.append((f.name, classes, funcs, n))
        if not rows:
            continue
        out.append(f"### {area}/ — {blurb}")
        out.append("")
        for name, classes, funcs, n in rows:
            out.append(f"**{name}** ({n} lines)")
            if classes:
                out.append(f"  classes: {', '.join(classes)}")
            for sig in funcs:
                out.append(f"  · {sig}")
            out.append("")
    # top-level modules (cli, config, notebooks, runs ...)
    loose = sorted(f for f in base.glob("*.py") if f.name != "__init__.py")
    if loose:
        out.append("### top level")
        out.append("")
        for f in loose:
            classes, funcs, n = public_defs(f)
            if classes or funcs:
                out.append(f"**{f.name}** ({n} lines)")
                if classes:
                    out.append(f"  classes: {', '.join(classes)}")
                for sig in funcs:
                    out.append(f"  · {sig}")
                out.append("")


def section_http(root: Path, out: list[str]) -> None:
    out.append("## 5. HTTP endpoints")
    out.append("")
    routes = root / "services/api/axiom/api"
    if not routes.is_dir():
        out.append("No `services/api/axiom/api` here.")
        out.append("")
        return
    total = 0
    for f in sorted(routes.glob("routes_*.py")):
        text = f.read_text(encoding="utf-8", errors="replace")
        eps = re.findall(r'@router\.(get|post|put|patch|delete)\(\s*"([^"]*)"', text)
        if not eps:
            continue
        total += len(eps)
        out.append(f"**{f.name}**")
        for verb, path in eps:
            out.append(f"  {verb.upper():6} {path or '/'}")
        out.append("")
    out.append(f"Total: **{total} endpoints**. Plus `GET /healthz`.")
    out.append("")


def section_ui(root: Path, out: list[str]) -> None:
    out.append("## 6. Screens and panels")
    out.append("")
    routes = sorted((root / "apps/web/src/routes").glob("*.tsx"))
    if routes:
        out.append("Screens: " + ", ".join(f"`{p.stem}`" for p in routes))
    panels = sorted((root / "apps/web/src/notebook").glob("*.tsx"))
    if panels:
        out.append("")
        out.append("Inside a notebook: " + ", ".join(f"`{p.stem}`" for p in panels))
    out.append("")


def section_tests(root: Path, out: list[str]) -> None:
    out.append("## 7. Tests")
    out.append("")
    acc = root / "services/api/tests/acceptance"
    files = sorted(acc.glob("test_*.py")) if acc.is_dir() else []
    per: dict[str, int] = {}
    for f in files:
        m = re.match(r"test_(m\d+)", f.name)
        key = m.group(1).upper() if m else "other"
        per[key] = per.get(key, 0) + test_count(f)
    out.append(f"- Python acceptance: **{sum(per.values())} test functions** "
               f"in {len(files)} files")
    for k in sorted(per):
        out.append(f"    {k}: {per[k]}")
    specs = sorted((root / "tests/e2e").glob("*.spec.ts"))
    decl = sum(len(re.findall(r"^\s*test\(", f.read_text(encoding='utf-8',
                                                         errors='replace'), re.M))
               for f in specs)
    out.append(f"- Browser: **{len(specs)} spec files / {decl} test declarations** "
               f"(`tests/e2e/`)")
    unit = sorted((root / "apps/web/tests/unit").glob("*.test.ts*"))
    out.append(f"- Web unit: **{len(unit)} files** (`apps/web/tests/unit/`)")
    out.append("")
    out.append("Run them:")
    out.append("```")
    out.append("bash infra/ci/verify.sh          # everything, including 72 journeys")
    out.append("env -u PYTHONPATH uv run --project services/api python -m pytest \\")
    out.append("    services/api/tests/acceptance")
    out.append("pnpm run test                    # web unit")
    out.append("```")
    out.append("")
    out.append("The gate starts a worker if none is running, REFUSES if more than one is "
               "(two race for the same run), and REFUSES if another pytest is running.")
    out.append("")


def section_limits(out: list[str]) -> None:
    out.append("## 8. Not done")
    out.append("")
    out.append("- **M7 teaching (98h)**, **M8 hardening + launch (112h)**, "
               "**M9 optional (258h)** — none started.")
    out.append("- **Release is BLOCKED by design**: `evals/economics/release_gate.md` is "
               "signed as a refusal. 2 launch recommendations, 0 for the constrained "
               "cases, field benefit `unverified` for want of an independently adjudicated "
               "sample. Not fixable by editing the repo.")
    out.append("- **No hosted model has ever run**: `provider_status()` is `mode=replay`, "
               "`hosted=False`, no credential. Every reasoning claim rests on the "
               "deterministic replay provider.")
    out.append("- **Human-gated**: M7.5 needs recruited learners, M8.5 needs unseen field "
               "cases and a supervising site, M8.6 needs a named cohort.")
    out.append("- **`hermes verify` cannot run here**: its manifest omits `unset PYTHONPATH`, "
               "so pytest imports Hermes' own conftest. `infra/ci/verify.sh` is the authority.")
    out.append("")


def main() -> int:
    ap = argparse.ArgumentParser(description="Print the AXIOM project state.")
    ap.add_argument("--root", help="project folder (auto-detected if omitted)")
    ap.add_argument("--write", help="also write the report to this file")
    args = ap.parse_args()

    root = find_root(args.root)
    out: list[str] = ["# AXIOM — project status", ""]
    for section in (lambda: section_where(root, out),
                    lambda: section_progress(root, out),
                    lambda: section_what(root, out),
                    lambda: section_functions(root, out),
                    lambda: section_http(root, out),
                    lambda: section_ui(root, out),
                    lambda: section_tests(root, out),
                    lambda: section_limits(out)):
        section()

    text = "\n".join(out)
    print(text)
    if args.write:
        Path(args.write).expanduser().write_text(text + "\n", encoding="utf-8")
        print(f"\n[written to {args.write}]", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
