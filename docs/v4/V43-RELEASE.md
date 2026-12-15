# AXIOM 4.3.0 | Offline verification

**Complete gate passed at 2026-12-15T01:05:43.414Z** in 1,343 seconds. [Gate receipt](gate-receipt.json) | [Timed run](perf-run-4.3.0.json) | [Mutation proof](mutation-receipt.json) | [Recovery](restore-drill-ui.json)

## What was tested

- 1,666 Python tests and 21 subtests, 1,714 web unit tests, 50 reference engine tests, 18 replay contract tests, the recovery checks and 365 Chromium journeys. No hosted credentials or live records were used.
- Private case intake and reopening use one saved source identity. Mappings store typed user choices, not conclusions. The synthetic scenarios check wrong-record and mixed-clock refusals, historical approvals, evidence withdrawal, revision conflicts and delayed preview responses. Private case projects and their variants cannot send packets to a provider or generate a handout through legacy routes.
- The first candidate stopped during the mutation harness self-test. Four replacements were substrings of the original expression. Extending the surrounding context made every anchor unambiguous without changing the injected code or the tests. The failed preflight log and receipt are retained separately. This report refers to the rerun on the new digest only.
- Separate clean-source sweep: all 308 deliberately introduced faults failed the named tests. The same tests passed before each fault and after restoration. All three no-op controls stayed green. The 104 shards cover 292 prior faults, nine disclosure and attribution faults and seven case checks. Each has [the target, failure and restored count](mutation-receipt.json). The earlier coaching-guard anchor moved with its production assignment; the tested rule did not change.
- Separately, 612 local projection versus offline simulation comparisons used 41 generated examples and 27 matched pairs, not customer files. All 19 regenerated client and replay files match the installed build byte for byte.

## Timings

One full run on the 100-card, 200-edge routed fixture. The [original limits](perf-baseline.json) are unchanged. Rapid edits are intentionally unthrottled; their latency is not the ordinary-edit latency.

| Interaction | Observed | Limit |
| --- | ---: | ---: |
| Warm open, p95 (10 opens) | 458 ms | 675 ms |
| Edit to visible result, p95 (100 edits) | 26.7 ms | 100 ms |
| Drag, p95 | 17.4 ms | 35 ms |
| Keyboard, p95 | 22.8 ms | 50 ms |
| Field edit to saved state, p95 | 557.7 ms | 1125 ms |
| Rapid input to paint, p95 | 805.8 ms | 1365 ms |
| Longest task during rapid edits | 781 ms | 1325 ms |

Rapid edits and viewport changes dropped 1 frame (limit 2) and left 0 stale overlays. The 400-point sensitivity sweep took 53.5 ms p95 on the 40-card serial fixture and 53.9 ms on the separate 30-step, four-pool fixture. Hardware and competing work affect timings. The Q47 check separately measured 24 native clock edits at 24.6 ms p95 (keydown to the next correct paint). On the 10,000-case routed fixture, edit p95 was 25.8 ms and drag p95 was 17.4 ms. Save p95 was 705 ms over four samples; the single export took 242 ms. Those timings address different actions.

Two earlier attempts at this same input digest stopped during Windows connection losses. One stopped after 269 browser passes; the other reported 236 Python failures including child-process initialization errors (0xC0000142). The interrupted transcripts were retained separately and neither was counted as a pass. The affected browser suite passed unchanged, Python and Node startup checks succeeded, and the **entire** gate then passed on a fresh disposable fixture. No thresholds were relaxed.

## Reproducibility and limits

- Source: `a7d1fe4986dfa9686540f850e0d873d47e3125f4`, tree `4bfc3b4fc0e6368dd592cffd86256ec8b5b2f298`. Six recovery steps were recorded in 2,651 ms. One post-backup edit is absent from the restore and remains in the separate fixture copy, not reconciled.
- Tested clean checkout including that drill: `c62b08ba93a7faabd2815c95042ab7b1503094fa`, tree `f0f9b6f5ca93ee41d357b9b0d52f65da0efce47a`. Both the ordinary gate and the fault sweep use the same 877-file input SHA-256 `334db58a3d24769b80be83112040848fe657957ad78c0d62feb1588bd80776b7`. The later evidence-only commit is not new runtime code.
- Commands: `bash infra/ci/verify.sh` with Vitest worker range 1 to 3, followed separately by `node infra/ci/mutants.mjs --shard N/104 --json PATH` and `infra/ci/merge-mutation-receipts.mjs`. Disposable fixtures only; release 4.3.0, schema 47, replay runner 8.
- SHA-256: [gate](gate-receipt.json) `e671f23f1101981d576071710a97fcc05b9c3ca4d7d2b3c9b7cb3236800dae45`, [mutation](mutation-receipt.json) `bb3e88247633a6382df10904080556df9cc348880655800933859e8226ea78e9`, [raw performance](perf-run-4.3.0.json) `6e52918a6018297e7ef8e95510b6ec34807ebcc68bed9744bf7e594e971b05c4`. Local gate transcript `docs/v4/gate-latest.log`: `0e66940e3a9dcd6fde3172d1660d8eed220c45ceae24d26043859f8f09c074f4`.
- The [prior 4.2 release](V42-RELEASE.md) and its archived receipts refer only to `074117422505145613ad9b1b31a106b34fd4c674` and its recorded tested source. Previous local branch: `v4.2-decision-workspace`. Never open a newer database with an older release; use matching backups and a separate copy.
- This is an offline software result. It does not establish live-model accuracy, human comprehension or independent transfer, actual buyer intent, payment, adoption, authorization to release work, or general performance on arbitrary documents.
