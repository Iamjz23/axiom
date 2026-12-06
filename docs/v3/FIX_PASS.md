# AXIOM v3 - fix pass after the independent check

**Date:** 2026-12-05 · **Branch:** `v3` · **Baseline:** `edca6bc` (release pinned at `dd429f6`)
· **Method:** independent gate re-run, two purpose-built probes, then a two-axis review
(document standards vs the handbook). The tree was clean before and after.

## Verified before the fixes

`bash infra/ci/verify.sh` reproduced **CI OK** from a fresh run: 17 engine, 44 Python,
46 web unit, 22 journeys, p95 19.80 ms. No skipped tests. The handbook §4.5 table and the
second fixture reproduce exactly through the engine. The release records held up, but two
defects lived in seams the suite never asserted.

## Defect 1 - the practice key contradicted the engine

- **Symptom.** On the pooled route the drill keyed **12** whole orders (`100 / 8`) while the
  canvas serves **10**. The accounting seed keyed **15** while its route serves **4** (8 and
  18 minutes share the reviewer pool).
- **Cause.** `web/src/domain/mastery.ts` re-derived capacity as
  `floor(availableMinutes / perOrderMinutes)`, ignoring batch setup, rework and every other
  step sharing the pool: a second arithmetic beside the engine.
- **Fix.** `capacityKey()` in `web/src/domain/project.ts` asks `simulate()` for the most whole
  orders, now and with +120 minutes on the process's pool. `makeItem` keys from that answer,
  the question discloses the batch setup (or speaks about the route when it has several
  steps), and the capacity fingerprint carries the engine answer so a batch change reopens
  mastery while a handoff pass survives it.
- **Evidence.** `web/tests/unit/mastery.test.ts` (packed batch keys 10 and 21, not 12),
  `web/tests/unit/project.test.ts` (both routes), `tests/e2e/drill.spec.ts`
  "the packed-batch practice key matches the engine's own capacity", and
  `tests/e2e/manual.spec.ts` now asserts the accounting route's real 4.

## Defect 2 - every write failed outside the hard-coded ports

- **Symptom.** Served on `:8022`, "New seed" showed `SAVE FAILED - Unexpected origin for a
  mutation`; every POST returned 403 while GETs worked.
- **Cause.** `api/axiom/main.py` pinned `ALLOWED_ORIGINS` to `:5173`, `:8000` and `:8011` (a
  test port), but a browser sends `Origin` on its own same-origin POST, and the CLI accepts
  any `--port`.
- **Fix.** `_loopback_origin()` accepts any loopback host on any port; the Host guard still
  refuses a foreign host.
- **Evidence.** `api/tests/test_routes.py`: loopback `:8099` allowed and persisted, foreign
  origin refused with no write, `file://127.0.0.1` refused, foreign host refused. The UI was
  re-driven on `:8022`: `POST /api/blueprints -> 201`, "Saved", 6 served.

## Gate after

`bash infra/ci/verify.sh` prints **CI OK**: engine 17, Python 48 (+21 subtests), web typecheck
clean, web unit 48, build 86 modules, 23 journeys; 40-node visible p50 16.60 ms, p95 17.60 ms.

## Recorded, not fixed in this pass

From the same review, for the next change: `hydrateDraft` is still absent, so a Deconstruct
accept renames existing process cards instead of adding the ordered steps and cards; the
export hardcodes CAD for price and hourly rate while the contribution uses the branch
currency; the projection pairs a process with a pool by `resourceId` rather than a
`uses_resource` wire; break-even prints no range and runs in render with no worker; the
`prompts.py` seam does not exist. M9, the hosted provider, client-only cancel and the
one-blueprint limit remain the accepted release divergences from `DRIFT_REPORT.md`.
