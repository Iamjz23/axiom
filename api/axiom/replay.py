"""Local authoritative replay (handbook M1.3).

The API hands the pinned runner two canonical graph snapshots and the runner
evaluates them with the same bundled domain code the browser runs. A run earns
the label `verified` only when the digest of the submitted output equals the
digest of what that runner computed from the stored inputs. The caller cannot
assign the label itself, and a missing runner is recorded as unavailable rather
than silently treated as a pass.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
RUNNER = ROOT / "infra" / "replay" / "run.mjs"
ARTIFACT = ROOT / "web" / "replay-dist" / "replay.mjs"
RUNNER_VERSION = "axiom-replay/1"
MAX_INPUT_BYTES = 4_000_000
TIMEOUT_SECONDS = 20

#: The part of an output that is the arithmetic. Identity fields (names,
#: revisions) are provenance, not the result the runner can reproduce.
SEMANTIC_KEYS = (
    "comparable",
    "reasons",
    "verdict",
    "verdict_reason",
    "rows",
    "currency",
    "requested_units",
)


class ReplayProblem(Exception):
    """The runner could not be used; the run keeps its recorded inputs."""


def node_executable() -> str | None:
    return shutil.which("node")


def available() -> bool:
    return bool(node_executable() and RUNNER.is_file() and ARTIFACT.is_file())


def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def semantic_output(output: dict) -> dict:
    return {key: output.get(key) for key in SEMANTIC_KEYS}


def evaluate(
    *,
    baseline_graph: str,
    candidate_graph: str,
    baseline_name: str | None = None,
    candidate_name: str | None = None,
) -> dict:
    """Run the pinned local entry point over both stored snapshots.

    The names travel because the verdict sentence quotes them; everything that
    changes a number comes from the two graphs.
    """
    if not available():
        raise ReplayProblem("no local replay runner is built")
    payload = {
        "baseline": json.loads(baseline_graph),
        "candidate": json.loads(candidate_graph),
        "baseline_name": baseline_name,
        "candidate_name": candidate_name,
    }
    encoded = canonical(payload)
    if len(encoded.encode("utf-8")) > MAX_INPUT_BYTES:
        raise ReplayProblem("the pair is too large to replay within the bound")
    handle = tempfile.NamedTemporaryFile(
        "w", suffix=".json", delete=False, encoding="utf-8"
    )
    name = handle.name
    try:
        handle.write(encoded)
        handle.close()
        result = subprocess.run(
            [node_executable() or "node", str(RUNNER), name],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=TIMEOUT_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise ReplayProblem("the replay timed out") from exc
    finally:
        try:
            os.unlink(name)
        except OSError:
            pass
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "the replay failed").strip()
        raise ReplayProblem(detail[:300])
    try:
        return json.loads(result.stdout)
    except ValueError as exc:
        raise ReplayProblem("the replay returned unreadable output") from exc


def verify(*, baseline_graph: str, candidate_graph: str, output: dict) -> tuple[str, dict]:
    """The recorded status and the evidence behind it.

    `verified` requires a digest match; `mismatch` keeps the disagreement
    inspectable; `historical_unverified` means no runner was available, which is
    a fact about the machine, not a pass.
    """
    if not available():
        return "historical_unverified", {
            "status": "unavailable",
            "reason": "no local replay runner is built",
            "runner": RUNNER_VERSION,
        }
    baseline = output.get("baseline") if isinstance(output, dict) else None
    candidate = output.get("candidate") if isinstance(output, dict) else None
    try:
        replayed = evaluate(
            baseline_graph=baseline_graph,
            candidate_graph=candidate_graph,
            baseline_name=(baseline or {}).get("name") if isinstance(baseline, dict) else None,
            candidate_name=(candidate or {}).get("name") if isinstance(candidate, dict) else None,
        )
    except ReplayProblem as problem:
        return "historical_unverified", {
            "status": "unavailable",
            "reason": str(problem),
            "runner": RUNNER_VERSION,
        }
    submitted_digest = digest(semantic_output(output))
    replay_digest = digest(replayed)
    status = "verified" if submitted_digest == replay_digest else "mismatch"
    return status, {
        "status": status,
        "output_digest": submitted_digest,
        "replay_digest": replay_digest,
        "runner": RUNNER_VERSION,
    }
