# AXIOM 4.2.0 | Earlier provisional result

**Historical record.** This is the earlier failed run, not the current release status. See [the subsequent complete offline verification](V42-RELEASE.md).

**Full offline gate: FAILED.** This is a local, provisional build, not a release approval. The performance limits were unchanged. Do not treat [the historical 4.1.0 receipt](gate-receipt-historical-4.1.0.json) as evidence for this candidate.

## What passed and what did not

- Source: `924e8a511c2883418fcbb5056fe869a47fb5bb60`. [Six-step restore](restore-drill-ui-historical-4.2.0.json): 4,919 ms in a disposable fixture.
- Tested input: `fb3ad2fc4adbafa7e5a21ab65cbf7cf29acb9ec9`, tree `d644e1c12613f34ab66d03bdeb0324900304fba7`, clean; SHA-256 `d1890e7428486da7492a52084434f18f31a396664dcf5a977994b633a81b1e51` over 842 verification inputs.
- Passed: 1,564 Python tests and 21 subtests, 1,654 web units, 50 engine checks, 18 replay checks. Chromium: 329 of 330 passed. The only failure was the [100-card performance probe](../../tests/e2e/perf-probe.spec.ts).
- [Mutation proof](mutation-receipt-historical-4.2.0.json): 292 of 292 deliberate faults caught by the intended checks. Every target passed before injection and again after restoration. All three no-op controls passed. These checks do not waive a latency failure.

## Timing, not a claim about cause

| Production probe | Measured | Limit |
| --- | ---: | ---: |
| Warm open p95 (10 samples) | 1540 ms | 675 ms |
| Rapid edit and drag: dropped frames | 32 | 2 |
| Longest rapid task | 2471 ms | 1325 ms |
| Stale overlays | 0 | 0 |

In the same 100-card probe, edit p95 was 78.9 ms. In the separate 10,000-arrival scenario, edit-to-paint p95 was 87.5 ms, but save p95 was 1,055 ms; rendering and saving are different operations. On 41 synthetic models, 612 checks matched the offline simulator to in-app results across 185,040 trace arrivals. An archived /7 receipt also remained byte-identical after a schema 44 to 46 fixture upgrade and /8 recheck.

The same application code also missed in a separate fresh synthetic library, before adding the two test-only environment declarations (warm p95 1,519 ms; edit p95 77.2 ms; 31 drops; longest task 2,463 ms). Timing varies with host conditions. These values do not establish that the application or the machine is the sole cause.

## Retest

Run `bash infra/ci/verify.sh` from the repository root in an isolated clean environment with no provider credentials or live records. Preserve earlier evidence first. This run set VITEST_MIN_FORKS=1, VITEST_MAX_FORKS=3, VITEST_MIN_THREADS=1 and VITEST_MAX_THREADS=3 for worker count only; the timeouts and performance limits are unchanged. The separate fault sweep used one Vitest worker per target with six external low-priority workers. Compare the input digest above; a different input needs new evidence. Do not label this build certified unless a fresh complete gate passes. The ignored local evidence is `docs/v4/gate-receipt.json.failed.json` (SHA-256 `dd1d7f42466095b505bbf2459c39ce0433e852817ba930e22c8ab78e88c4c4a6`) and `docs/v4/gate-provisional-20261214.log` (SHA-256 `33a296f5e714c9693c7736aab24c8b2628042281110c1bb90f5e978163e0890c`). There is no passing 4.2.0 receipt for this run.

The [roadmap evidence map](V42-ROADMAP-EVIDENCE.md) identifies coverage and the limits of the field and synthetic results. Previous Phase E checkpoint: `70a62f86ce09714be586875301e4788872935dd4`. No external model, customer project or paid service was used for this gate.
