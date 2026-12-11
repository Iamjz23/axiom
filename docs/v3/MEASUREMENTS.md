# AXIOM v3 - measurements

**Date:** 2026-12-05 Â· **Machine:** ASUS ROG Flow Z13 (GZ301VIC), Intel Core i9-13900H,
14 cores / 20 logical processors, Windows. **Runtime:** Node 24.15.0, Playwright 1.65.1
(bundled headless Chromium), viewport 1440x900. These are local observations, not CI claims.

| What | Method | Result |
|---|---|---|
| Reference engine | `node --test web/tests/engine/simulate.test.mjs web/tests/engine/quote-desk.test.mjs` | 17/17 pass |
| Engine benchmark | `node web/tests/engine/bench.mjs`, 2 branches x 30 steps x 4 pools, 1,000 edits | p50 **0.059 ms**, p95 **0.123 ms**, p99 **0.208 ms** |
| Grounding | `python -m unittest discover` over the appendix suite | 9/9 pass |
| Storage | handbook schema suite | 7/7 pass |
| Python app | `uv run --project api python -m pytest api/tests` | 44 passed, 21 subtests |
| Web unit | `pnpm --filter web test` | 46 passed |
| Browser journeys | `pnpm exec playwright test tests/e2e` | 22 passed |
| Print counts | Chromium `page.pdf`, `pdf-lib` page count | interview: 1 page Letter + 1 page A4; pilot: 1 page Letter + 1 page A4; 120-character title still 1 page |

## Visible latency on a 40-node board

The board has one demand, 37 serial process steps (20 active seconds each), one capacity card
and one economics card (40 visible nodes). The measured path starts at the input event on the
orders slider and ends the first animation frame in which the rendered `#requested-load`
text differs. Six orders fit in 100 minutes; nine are blocked, so every edit changes both the
number and the state. Ten warm-up edits are discarded, then 100 marked edits.

| Percentile | Visible input-to-result |
|---|---:|
| p50 | 16.70 ms |
| p95 | 17.30 ms |
| n | 100 |

The 2026-12-05 full-gate run measured p50 16.70 / p95 17.30 ms with 44 Python, 46 web unit and
22 journey tests. The 2026-12-06 run after the origin fix measured p50 16.60 / p95 17.50 ms with
50 Python, 48 web unit and 23 journey tests. The final 2026-12-06 run after all v3 tranches,
with the economics Inspector mounted (so the break-even scan and the capacity key are on the
path), measured p50 16.60 / p95 17.50 ms with 65 Python, 65 web unit and 31 journey tests. A
run with other process work active measured p95 31.20 ms. All pass the 50 ms gate; the slower
number is the one to quote under load.

The handbook gate is p95 < 50 ms; this run passes. The measurement is one local run with the
production build (`web/dist`) served by the FastAPI process. It is not a claim about other
hardware, other browsers, or a phone.

## What these numbers do not prove

- No hosted model call has been made. Every action preview in these runs is `origin=fixture`.
- No learner rehearsal has been run; M9 remains human-gated (see `REHEARSAL.md`).
- The 33 reference tests prove arithmetic and quote anchoring, not demand, adoption or the
  correctness of a real shop's inputs.

