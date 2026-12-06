# AXIOM v3 â€” measurements

**Date:** 2026-12-05 Â· **Machine:** ASUS ROG Flow Z13 (GZ301VIC), Intel Core i9-13900H,
14 cores / 20 logical processors, Windows. **Runtime:** Node 24.15.0, Playwright 1.65.1
(bundled headless Chromium), viewport 1440Ã—900. These are local observations, not CI claims.

| What | Method | Result |
|---|---|---|
| Reference engine | `node --test web/tests/engine/simulate.test.mjs web/tests/engine/quote-desk.test.mjs` | 17/17 pass |
| Engine benchmark | `node web/tests/engine/bench.mjs`, 2 branches Ã— 30 steps Ã— 4 pools, 1,000 edits | p50 **0.059 ms**, p95 **0.123 ms**, p99 **0.208 ms** |
| Grounding | `python -m unittest discover` over the appendix suite | 9/9 pass |
| Storage | handbook schema suite | 7/7 pass |
| Python app | `uv run --project api python -m pytest api/tests` | 37 passed, 21 subtests |
| Web unit | `pnpm --filter web test` | 38 passed |
| Browser journeys | `pnpm exec playwright test tests/e2e` | 13 passed |
| Print counts | Chromium `page.pdf`, `pdf-lib` page count | interview: 1 page Letter + 1 page A4; pilot: 1 page Letter + 1 page A4 |

## Visible latency on a 40-node board

The board has one demand, 37 serial process steps, one capacity card and one economics card
(40 visible nodes). The measured path is the input event on the orders slider to the second
animation frame after React has published the new score; 10 warm-up edits are discarded,
then 100 edits alternate the requested volume between 6 and 9.

| Percentile | Input-to-frame |
|---|---:|
| p50 | 33.40 ms |
| p95 | 34.40 ms |
| n | 100 |

The handbook's gate is p95 < 50 ms; this run passes. The measurement is one local run with
the production build (`web/dist`) served by the FastAPI process. It is not a claim about
other hardware, other browsers, or a phone.

## What these numbers do not prove

- No hosted model call has been made. Every action preview in these runs is `origin=fixture`.
- No learner rehearsal has been run; M9 remains human-gated (see `REHEARSAL.md`).
- The 33 reference tests prove arithmetic and quote anchoring, not demand, adoption or the
  correctness of a real shop's inputs.

