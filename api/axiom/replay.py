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
#: /2 (R3-1): the runner started emitting `sweep`, which a /4 freeze digests, so
#: an artifact built before that change disagrees with every /4 run. The built
#: artifact reports its own version (`node infra/replay/run.mjs --version`) and
#: `evaluate` refuses one that is not this value instead of recording a mismatch.
#: Runs stored under /1 keep their recorded runner string; replaying one records
#: the current runner, exactly as before.
#: /3 (R4-4, R5-9): a routed tie names only the measures it compared, and the
#: routed comparison records the pinned old-route time and the baseline's own step
#: time. `infra/replay/replay.test.mjs` pins the output keys per version (R4-7).
# /6 refuses ambiguous serial resource assignments rather than replaying an
# order-dependent first/last choice. It applies the serial delivery promise to
# every routed release. No output keys are exempted from comparison.
# /7 added ordered, single-claim plans. /8 adds a distinct vector engine.
# Matching earlier plans are re-executed without altering their old receipts.
RUNNER_VERSION = "axiom-replay/8"
RUNNER_V7 = "axiom-replay/7"
# /8 exposes the same key sets, but pre-/5 bundles cannot dispatch the
# archived ordinary comparator. A runner string alone is insufficient.
COMPARISON_CAPABILITY = "axiom-run-policy/5"
ARCHIVED_COMPARISON_POLICIES = ("axiom-run-policy/2", "axiom-run-policy/3", "axiom-run-policy/4")
MAX_INPUT_BYTES = 4_000_000
TIMEOUT_SECONDS = 20

#: R6-5: the status a RECHECK reports when the current runner answers differently from
#: the stored output only in keys that a later runner version changed. It is never
#: stored as a run's status (the column keeps its three values).
FROZEN_EARLIER_RUNNER = "frozen_under_earlier_runner"

SERIAL_ENGINE = "serial-week/1"
ROUTED_ENGINE = "routed-week/1"
PLAN_ENGINE = "routed-week/2"
VECTOR_ENGINE = "routed-week/3"
VERSION_BY_ENGINE = {PLAN_ENGINE: 3, VECTOR_ENGINE: 4}
PLAN_ENGINES = frozenset(VERSION_BY_ENGINE)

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
    PLAN_ENGINE: SEMANTIC_KEYS + ("engine_version", "ledgers", "plan"),
    VECTOR_ENGINE: SEMANTIC_KEYS + ("engine_version", "ledgers", "plan"),
}


#: R6-5: for each engine, the top-level semantic keys whose VALUE a runner version
#: changed or added (the versions' shapes are pinned in `infra/replay/replay.test.mjs`).
#: A run frozen under runner N that differs now only in keys listed for a version
#: above N was not wrong when it was frozen; it was frozen under an earlier runner.
#: /3 changed what sits under `comparison` (the pinned old-route time, the baseline's
#: own step time) and the routed tie sentence in `verdict_reason`. /4 adds
#: `released_minutes` to each comparison sweep row (minutes at the same completions),
#: so every routed run recorded before it differs only under `comparison`. A key
#: changed by a later version hides nothing else: any other differing key is still a
#: mismatch. /5 corrects routed arithmetic and coverage, not output shape:
#: no /5 key is exempted. If an affected /4 result changes it must not verify.
RUNNER_VALUE_CHANGES: dict[str, dict[int, tuple[str, ...]]] = {
    ROUTED_ENGINE: {3: ("comparison", "verdict_reason"), 4: ("comparison",)},
}


def runner_number(runner: str | None) -> int | None:
    """`3` for `axiom-replay/3`; None for anything that is not that shape."""
    try:
        return int(str(runner).rsplit("/", 1)[1])
    except (IndexError, ValueError):
        return None


def keys_changed_since(engine_version: str, recorded_runner: str | None) -> frozenset[str] | None:
    """Keys a runner newer than `recorded_runner` changed, or None when it is not older."""
    recorded, current = runner_number(recorded_runner), runner_number(RUNNER_VERSION)
    if recorded is None or current is None or recorded >= current:
        return None
    changed: set[str] = set()
    for number, keys in RUNNER_VALUE_CHANGES.get(engine_version, {}).items():
        if recorded < number <= current:
            changed.update(keys)
    return frozenset(changed)


#: Engines a frozen run may name (handbook "Version boundaries", D-10). The value
#: says whether the pinned local runner can REPLAY that engine. Both are replayed
#: by `web/src/replay/entry.ts`, which dispatches on `engine_version`; a run is
#: given a verified label only when its output digest equals the runner's.
SUPPORTED_ENGINES: dict[str, bool] = {
    SERIAL_ENGINE: True, ROUTED_ENGINE: True, PLAN_ENGINE: True, VECTOR_ENGINE: True,
}


class ReplayProblem(Exception):
    """The runner could not be used; the run keeps its recorded inputs."""


class ReplayUnavailable(ReplayProblem):
    """A TEMPORARY runner failure: timeout, crash, unreadable output.

    D-11. The input may be perfectly good, so this is never turned into a
    recorded status. The route answers 503 `replay_unavailable` and writes
    nothing; the same request key can be retried once the runner works.
    """


class ReplayStaleArtifact(ReplayUnavailable):
    """The built `replay.mjs` is not the version this API expects (R3-1).

    A stale bundle computes different output than the runner this API pins, so
    comparing digests would record a false `mismatch`. It is a 503 with no run
    written; rebuilding the artifact clears it.
    """

    def __init__(self, found: str, expected: str):
        self.found = found
        self.expected = expected
        super().__init__(
            f"artifact version {found}, expected {expected}; run `npm run build:replay` in web/"
        )


class ReplayUnsupported(ReplayProblem):
    """The input cannot be replayed by this runner at all (422, not a retry)."""


def node_executable() -> str | None:
    return shutil.which("node")


def available() -> bool:
    return bool(node_executable() and RUNNER.is_file() and ARTIFACT.is_file())


_VERSION_CACHE: dict[str, Any] = {}


def artifact_version() -> str:
    """The version the built artifact reports, read through the pinned runner.

    Keyed by the bytes of both executables, not a timestamp or length. A
    rebuild with preserved timestamps must not inherit the previous version.
    A bundle built before the version existed reports `unversioned`.
    """
    return _artifact_identity()[0]


def artifact_hash() -> str | None:
    """R4-7: the short content hash of the built bundle (`run.mjs --version`).

    The version string is maintained by hand; the hash is of the bytes that ran.
    A runner that predates the hash reports none. Never raises: a verification is
    not refused because its provenance line could not be read.
    """
    try:
        return _artifact_identity()[1]
    except ReplayProblem:
        return None


def build_identity() -> tuple[str, str]:
    """The CLI wrapper and the bundle are separate inputs to a local replay."""
    try:
        return (
            hashlib.sha256(RUNNER.read_bytes()).hexdigest(),
            hashlib.sha256(ARTIFACT.read_bytes()).hexdigest(),
        )
    except OSError as exc:
        raise ReplayUnavailable("no local replay runner is built") from exc


def _check_build(expected: tuple[str, str]) -> None:
    if build_identity() != expected:
        raise ReplayUnavailable("the local replay build changed; retry with the current build")


def _graph_schema(graph: Any) -> int | None:
    # Legacy payloads omit GraphIn.schema_version (default v1). Never echo
    # an unchecked value into the proof or invent a known version for it.
    if not isinstance(graph, dict):
        return None
    number = graph.get("schema_version", 1)
    return number if type(number) is int and number in (1, 2, 3, 4) else None


def _artifact_identity() -> tuple[str, str | None]:
    key = build_identity()
    # Read and publish one immutable entry. Concurrent requests must not mix
    # one request's cache key with another request's version or short hash.
    entry = _VERSION_CACHE.get("entry")
    if entry is not None and entry[0] == key:
        return entry[1], entry[2]
    try:
        result = subprocess.run(
            [node_executable() or "node", str(RUNNER), "--capabilities", "--version"],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=TIMEOUT_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise ReplayUnavailable("the replay version check timed out") from exc
    except OSError as exc:
        raise ReplayUnavailable(f"the replay runner could not be started ({type(exc).__name__})") from exc
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "the version check failed").strip()[:300]
        raise ReplayUnavailable(f"the replay version check failed: {detail}")
    # The capability comes from the built bundle, not an API or wrapper default.
    words = result.stdout.split()
    version = words[0] if words else "unversioned"
    content_hash = words[1] if len(words) > 1 else None
    if version == RUNNER_VERSION and words[2:] != [COMPARISON_CAPABILITY]:
        version = f"{version} (missing compiled {COMPARISON_CAPABILITY} support)"
    _check_build(key)
    _VERSION_CACHE["entry"] = (key, version, content_hash)
    return version, content_hash


def check_artifact() -> None:
    """Refuse a built artifact that is not the version this API pins (R3-1)."""
    found = artifact_version()
    if found != RUNNER_VERSION:
        raise ReplayStaleArtifact(found, RUNNER_VERSION)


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
    archive_window_v5: bool = False,
    _archive_comparison: bool = False,
    _proof: dict | None = None,
) -> dict:
    """Run the pinned local entry point over both stored snapshots.

    The names travel because the verdict sentence quotes them; everything that
    changes a number comes from the two graphs. `engine_version` selects the
    evaluator inside the runner (version dispatch), so a routed run is replayed by
    the routed solver and never by the serial comparison.
    """
    if not available():
        raise ReplayUnavailable("no local replay runner is built")
    build = build_identity()
    check_artifact()
    _check_build(build)
    try:
        payload = {
            "baseline": json.loads(baseline_graph),
            "candidate": json.loads(candidate_graph),
            "baseline_name": baseline_name,
            "candidate_name": candidate_name,
            "engine_version": engine_version,
        }
        if archive_window_v5:
            payload["archive_window_v5"] = True
        if _archive_comparison:
            payload["comparison_policy"] = "archive_v4"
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
    # A mid-flight rebuild is neither an invalid graph nor evidence against
    # the submitted answer. Refuse it even if the new process returned exit 2.
    _check_build(build)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "the replay failed").strip()[:300]
        # Exit 2 is the runner saying the REQUEST is not acceptable; anything
        # else is the runner failing on its own.
        if result.returncode == 2:
            raise ReplayUnsupported(detail)
        raise ReplayUnavailable(detail)
    try:
        value = json.loads(result.stdout)
    except ValueError as exc:
        raise ReplayUnavailable("the replay returned unreadable output") from exc
    if not isinstance(value, dict):
        raise ReplayUnavailable("the replay did not return a result object")
    if _proof is not None:
        # This is additive evidence, not a change to earlier run fingerprints.
        # Pin the actual two payloads including order, nulls and graph schema;
        # store only digests, never graph labels, quotes or provider responses.
        _proof.update({
            "version": "replay-binding/1", "runner": RUNNER_VERSION,
            "engine": engine_version, "canonical": "sorted-json-utf8/1",
            "wrapper_sha256": build[0], "bundle_sha256": build[1],
            "baseline_schema": _graph_schema(payload["baseline"]),
            "candidate_schema": _graph_schema(payload["candidate"]),
            "baseline_sha256": digest(payload["baseline"]),
            "candidate_sha256": digest(payload["candidate"]),
        })
    return value


def verify(
    *,
    baseline_graph: str,
    candidate_graph: str,
    output: dict,
    engine_version: str = SERIAL_ENGINE,
    policy: str | None = None,
    recorded_runner: str | None = None,
) -> tuple[str, dict]:
    """The recorded status and the evidence behind it.

    `recorded_runner` is given only by a RECHECK of a stored run: when the answer
    differs solely in keys a later runner version changed, the result is
    `FROZEN_EARLIER_RUNNER` (R6-5) instead of `mismatch`.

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
    if engine_version in PLAN_ENGINES:
        earlier_plan = engine_version == PLAN_ENGINE and recorded_runner == RUNNER_V7
        if recorded_runner not in (None, RUNNER_VERSION) and not earlier_plan:
            raise ReplayUnsupported("This is an archived plan receipt, not a current execution.")
        if set(output) != set(ENGINE_SEMANTIC_KEYS[engine_version]):
            raise ReplayUnsupported("A plan receipt must contain exactly the canonical aggregate output.")
        if not available():
            raise ReplayUnavailable("No local replay runner is built.")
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
    request = dict(
        baseline_graph=baseline_graph,
        candidate_graph=candidate_graph,
        baseline_name=(baseline or {}).get("name") if isinstance(baseline, dict) else None,
        candidate_name=(candidate or {}).get("name") if isinstance(candidate, dict) else None,
        engine_version=engine_version,
    )
    # The API derives this solely from the immutable run policy, not a
    # client's projection or the current bundle. Plans are never paired here.
    if engine_version not in PLAN_ENGINES and policy in ARCHIVED_COMPARISON_POLICIES:
        request["_archive_comparison"] = True
    proof: dict = {}
    replayed = evaluate(**request, _proof=proof)
    schema = VERSION_BY_ENGINE.get(engine_version)
    if schema is not None and (
        set(replayed) != set(ENGINE_SEMANTIC_KEYS[engine_version]) or not proof
        or proof["candidate_schema"] != schema or proof["baseline_schema"] not in (schema-1, schema)
        or replayed.get("engine_version") != engine_version
        or not isinstance(replayed.get("plan"), dict) or replayed["plan"].get("version") != schema-2
        or (("attempts" in replayed["plan"]) != (schema == 4))
        or replayed.get("comparable") is not False or replayed.get("verdict") != "undetermined"
    ):
        raise ReplayUnsupported("The plan runner could not provide its exact execution boundary.")
    # Both sides are reduced to the engine's semantic keys, so a key the runner
    # reports that the digest does not cover cannot make two equal answers differ.
    submitted_digest = digest(semantic_output(output, engine_version, policy))
    replay_digest = digest(semantic_output(replayed, engine_version, policy))
    status = "verified" if submitted_digest == replay_digest else "mismatch"
    differing: list[str] = []
    if status == "mismatch":
        submitted_keys = semantic_output(output, engine_version, policy)
        replayed_keys = semantic_output(replayed, engine_version, policy)
        differing = sorted(
            key
            for key in submitted_keys
            if canonical(submitted_keys[key]) != canonical(replayed_keys.get(key))
        )
        later = keys_changed_since(engine_version, recorded_runner)
        # Only a recheck can enter this path: recorded_runner is read from
        # server-side receipt history, never the request. Reproduce the entire
        # old digest with just the pre-/6 window semantics. Never accept it as
        # current or hide a difference in any unrelated field.
        if (
            engine_version == ROUTED_ENGINE
            and recorded_runner in {f"axiom-replay/{n}" for n in range(1, 6)}
            and any(
                key in graph
                for graph in (baseline_graph, candidate_graph)
                for key in ('"promisedDays"', '"buyerMaxDays"', '"delivery_window"')
            )
        ):
            archived = evaluate(**request, archive_window_v5=True)
            if digest(semantic_output(archived, engine_version, policy)) == submitted_digest:
                raise ReplayUnsupported(
                    "This historical routed run predates the global delivery_window rule; "
                    "retain the original receipt and freeze a new comparison."
                )
        if later is not None and differing and set(differing) <= later:
            return FROZEN_EARLIER_RUNNER, {
                "status": FROZEN_EARLIER_RUNNER,
                "output_digest": submitted_digest,
                "replay_digest": replay_digest,
                "runner": RUNNER_VERSION,
                "recorded_runner": recorded_runner,
                "differing_keys": differing,
                "engine_version": engine_version,
            }
    evidence = {
        "status": status,
        "output_digest": submitted_digest,
        "replay_digest": replay_digest,
        "runner": RUNNER_VERSION,
        "engine_version": engine_version,
    }
    # R4-7: which build of the bundle answered, beside the version it claims.
    runner_hash = artifact_hash()
    if runner_hash:
        evidence["runner_hash"] = runner_hash
    if proof:
        _check_build((proof["wrapper_sha256"], proof["bundle_sha256"]))
        if runner_hash and runner_hash != proof["bundle_sha256"][:12]:
            raise ReplayUnavailable("the reported replay hash does not match the evaluated bundle")
        evidence["binding"] = {
            **proof, "policy": policy, "semantic": "semantic-keys/1",
            "semantic_keys_sha256": digest(sorted(semantic_output({}, engine_version, policy))),
            "result_sha256": replay_digest,
        }
    return status, evidence
