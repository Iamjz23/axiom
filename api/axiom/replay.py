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

SERIAL_ENGINE = "serial-week/1"
ROUTED_ENGINE = "routed-week/1"

#: The part of a serial output that is the arithmetic. Identity fields (names,
#: revisions) are provenance, not the result the runner can reproduce. Unchanged
#: since the first verified run, so every stored serial digest stays comparable.
SEMANTIC_KEYS = (
    "comparable",
    "reasons",
    "verdict",
    "verdict_reason",
    "rows",
    "currency",
    "requested_units",
)

#: R2-1: the volume sweep a serial run shows under "verified" (its summary,
#: limits and coverage) is computed by the replay entry from the two snapshots
#: and digested from this policy on. A run from an earlier policy recorded the
#: sweep from the displayed render and never digested it, so it is shown as
#: "recorded, not replayed" and still re-derives under its own, shorter key set.
SWEEP_DIGEST_FROM_POLICY = 4


def digests_sweep(policy: str | None) -> bool:
    """Whether a run frozen under `policy` covers its sweep with the digest."""
    try:
        number = int(str(policy).rsplit("/", 1)[1])
    except (IndexError, ValueError):
        return False
    return number >= SWEEP_DIGEST_FROM_POLICY


#: A routed week can be wrong while the headline table looks right (D-08): the
#: case ledgers (completed, held, rejected, deferred, capacity-unknown and the
#: money that follows from them), the eligibility decision and the compiler
#: diagnostics all feed the verified digest, as does the one-solver comparison.
ROUTED_SEMANTIC_KEYS = SEMANTIC_KEYS + (
    "engine_version",
    "ledgers",
    "eligibility",
    "diagnostics",
    "comparison",
)

#: The semantic keys of each engine. An engine absent here has no replay.
ENGINE_SEMANTIC_KEYS: dict[str, tuple[str, ...]] = {
    SERIAL_ENGINE: SEMANTIC_KEYS,
    ROUTED_ENGINE: ROUTED_SEMANTIC_KEYS,
}


#: Engines a frozen run may name (handbook "Version boundaries", D-10). The value
#: says whether the pinned local runner can REPLAY that engine. Both are replayed
#: by `web/src/replay/entry.ts`, which dispatches on `engine_version`; a run is
#: given a verified label only when its output digest equals the runner's.
SUPPORTED_ENGINES: dict[str, bool] = {SERIAL_ENGINE: True, ROUTED_ENGINE: True}


class ReplayProblem(Exception):
    """The runner could not be used; the run keeps its recorded inputs."""


class ReplayUnavailable(ReplayProblem):
    """A TEMPORARY runner failure: timeout, crash, unreadable output.

    D-11. The input may be perfectly good, so this is never turned into a
    recorded status. The route answers 503 `replay_unavailable` and writes
    nothing; the same request key can be retried once the runner works.
    """


class ReplayUnsupported(ReplayProblem):
    """The input cannot be replayed by this runner at all (422, not a retry)."""


def node_executable() -> str | None:
    return shutil.which("node")


def available() -> bool:
    return bool(node_executable() and RUNNER.is_file() and ARTIFACT.is_file())


def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def semantic_output(
    output: dict, engine_version: str = SERIAL_ENGINE, policy: str | None = None
) -> dict:
    """The keys of `output` the engine's digest covers (D-08).

    An unknown engine falls back to the serial keys: such a run is never replayed,
    so the choice only matters for the idempotency comparison. A serial run under
    a policy that digests the sweep (R2-1) adds `sweep` to the keys.
    """
    keys = ENGINE_SEMANTIC_KEYS.get(engine_version, SEMANTIC_KEYS)
    if engine_version == SERIAL_ENGINE and digests_sweep(policy):
        keys = keys + ("sweep",)
    return {key: output.get(key) for key in keys}


def evaluate(
    *,
    baseline_graph: str,
    candidate_graph: str,
    baseline_name: str | None = None,
    candidate_name: str | None = None,
    engine_version: str = SERIAL_ENGINE,
) -> dict:
    """Run the pinned local entry point over both stored snapshots.

    The names travel because the verdict sentence quotes them; everything that
    changes a number comes from the two graphs. `engine_version` selects the
    evaluator inside the runner (version dispatch), so a routed run is replayed by
    the routed solver and never by the serial comparison.
    """
    if not available():
        raise ReplayUnavailable("no local replay runner is built")
    try:
        payload = {
            "baseline": json.loads(baseline_graph),
            "candidate": json.loads(candidate_graph),
            "baseline_name": baseline_name,
            "candidate_name": candidate_name,
            "engine_version": engine_version,
        }
    except (TypeError, ValueError) as exc:
        raise ReplayUnsupported("a stored snapshot is not readable JSON") from exc
    encoded = canonical(payload)
    if len(encoded.encode("utf-8")) > MAX_INPUT_BYTES:
        raise ReplayUnsupported("the pair is too large to replay within the bound")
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
        raise ReplayUnavailable("the replay timed out") from exc
    except OSError as exc:
        raise ReplayUnavailable(f"the replay runner could not be started ({type(exc).__name__})") from exc
    finally:
        try:
            os.unlink(name)
        except OSError:
            pass
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "the replay failed").strip()[:300]
        # Exit 2 is the runner saying the REQUEST is not acceptable; anything
        # else is the runner failing on its own.
        if result.returncode == 2:
            raise ReplayUnsupported(detail)
        raise ReplayUnavailable(detail)
    try:
        return json.loads(result.stdout)
    except ValueError as exc:
        raise ReplayUnavailable("the replay returned unreadable output") from exc


def verify(
    *,
    baseline_graph: str,
    candidate_graph: str,
    output: dict,
    engine_version: str = SERIAL_ENGINE,
    policy: str | None = None,
) -> tuple[str, dict]:
    """The recorded status and the evidence behind it.

    `verified` requires a digest match; `mismatch` keeps the disagreement
    inspectable; `historical_unverified` records a FACT that no replay was
    possible for this run (no runner is built, or the engine has no replay) and
    is never a pass.

    A temporary runner failure is deliberately not a status: it raises
    `ReplayUnavailable` (D-11), which the caller turns into HTTP 503 without
    writing anything, so a flaky runner cannot leave a run that looks settled.
    Handbook "delivery boundary" says an unavailable replay saves an unverified
    draft; the draft is the CLIENT's displayed comparison, which stays on screen
    and is retried with the same request key. Nothing unverified is written on
    the server for a failure that may clear in seconds.
    """
    if not SUPPORTED_ENGINES.get(engine_version, False):
        return "historical_unverified", {
            "status": "unavailable",
            "reason": f"{engine_version} has no local replay; the run is recorded unverified",
            "runner": RUNNER_VERSION,
            "engine_version": engine_version,
        }
    if not available():
        return "historical_unverified", {
            "status": "unavailable",
            "reason": "no local replay runner is built",
            "runner": RUNNER_VERSION,
        }
    baseline = output.get("baseline") if isinstance(output, dict) else None
    candidate = output.get("candidate") if isinstance(output, dict) else None
    replayed = evaluate(
        baseline_graph=baseline_graph,
        candidate_graph=candidate_graph,
        baseline_name=(baseline or {}).get("name") if isinstance(baseline, dict) else None,
        candidate_name=(candidate or {}).get("name") if isinstance(candidate, dict) else None,
        engine_version=engine_version,
    )
    # Both sides are reduced to the engine's semantic keys, so a key the runner
    # reports that the digest does not cover cannot make two equal answers differ.
    submitted_digest = digest(semantic_output(output, engine_version, policy))
    replay_digest = digest(semantic_output(replayed, engine_version, policy))
    status = "verified" if submitted_digest == replay_digest else "mismatch"
    return status, {
        "status": status,
        "output_digest": submitted_digest,
        "replay_digest": replay_digest,
        "runner": RUNNER_VERSION,
        "engine_version": engine_version,
    }
