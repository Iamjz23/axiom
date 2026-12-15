# AXIOM 4.2.0 | Offline release verification

**Passed at 2026-12-14T19:38:44.655Z.** [Full gate receipt](gate-receipt-historical-4.2.0.json) · [100-card raw measurements](perf-run-4.2.0.json) · [Roadmap evidence](V42-ROADMAP-EVIDENCE.md)

The complete offline gate ran for 1,409 seconds against a clean checkout. It passed 1,564 Python tests and 21 subtests, 1,654 web unit tests, 50 engine tests, 18 replay contract tests, the restore checks and **330 of 330 Chromium journeys**. The isolated timing probe alone was not used to approve the build.

## Same build, different runs

The [ordinary 100-card test](../../tests/e2e/perf-probe.spec.ts) uses a routed board with 200 edges. The [original budgets](perf-baseline.json) did not change. Warm open p95 uses 10 samples, ordinary edit p95 uses 100, and the longest task is not an input-to-paint percentile.

| Measurement | Earlier full gate | First isolated retry | Second isolated retry | **Latest full gate** | Limit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Warm open p95 | 1,540 ms | 1,520 ms | 410 ms | **488 ms** | 675 ms |
| Dropped frames during rapid edits and viewport changes | 32 | 32 | 1 | **2** | 2 |
| Longest rapid-edit task | 2,471 ms | 2,373 ms | 751 ms | **901 ms** | 1,325 ms |
| Stale overlays | 0 | 0 | 0 | **0** | 0 |
| Ordinary edit p95 | 78.9 ms | 72 ms | 25.8 ms | **28.2 ms** | 100 ms |

Rapid input-to-paint p95 was 911.2 ms in the latest full run. Drag p95 was 16.7 ms and field commit p95 was 553.1 ms. The 400-value sweep took 63.6 ms p95 on the separate 40-card serial graph and 53.8 ms p95 on the 30-step, four-pool fixture.

These results show run-to-run variation on the same verified inputs. They do not identify a unique cause or guarantee responsiveness on every computer. The [earlier failed run](V42-PROVISIONAL.md) remains part of the record.

## Verification boundary

- Tested clean commit: `fb3ad2fc4adbafa7e5a21ab65cbf7cf29acb9ec9`, tree `d644e1c12613f34ab66d03bdeb0324900304fba7`. Verification-input SHA-256: `d1890e7428486da7492a52084434f18f31a396664dcf5a977994b633a81b1e51` (842 files). Later documentation and receipt commits are not new tested code. All 19 rebuilt UI and replay files matched the activated build byte for byte.
- [Restore drill](restore-drill-ui-historical-4.2.0.json): all six steps on source `924e8a511c2883418fcbb5056fe869a47fb5bb60`. One post-backup fixture edit is absent from the restore and stays in the separate copy. Do not infer zero data loss.
- [Separate mutation run](mutation-receipt-historical-4.2.0.json): the same clean commit and input digest, 292 deliberate faults detected by their intended tests, three no-op controls, 98 shards. This was not a new mutation sweep during the final gate.
- Command: `bash infra/ci/verify.sh`, isolated synthetic data, no hosted credentials. Vitest worker ranges: 1 to 3 forks and 1 to 3 threads. The local transcript is `docs/v4/gate-historical-4.2.0.log` (SHA-256 `c09fa2d79e4aff2d7774a0a98e577e6a97e67e25f43bebf37a878390ebcb4f6c`); the earlier failed transcript is `docs/v4/gate-provisional-20261214.log`. The generated receipt SHA-256 is `d3fe28d2b9e52bbaa278d146476eb7e8f08bcc9dc815e3103928c7c8f0daf329`; the raw performance file SHA-256 is `fcf4d0f20c6f36b1cebf2ed87b3149f2fbe8bca9a45ef71b944b289ab1f8f7af`.
- Scope: this certifies the local offline checks, not live-model behavior, human learning, buyer adoption, cash receipts or general process execution. The public UCI workbook was not part of this gate. Historical [4.1.0 evidence](gate-receipt-historical-4.1.0.json) is not evidence for this run.
