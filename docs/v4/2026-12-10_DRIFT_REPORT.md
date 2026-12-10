# Drift report — 2026-12-10 (post-completion audit)

Second full-handbook audit, run against the final tree by three fresh-context
auditors. Each read its assigned handbook span, opened the modules and the
regressions that exercise them, and reported only divergences. The per-auditor
detail is in `reviews/drift-2026-12-10-{a,b,c}.md`.

## A. Build review, architecture and M0–M8 (lines 24–260)

- **Fixed.** The mutation receipt now belongs to the final tree (the sweep was
  rerun after the last code change), and the gate transcript is committed beside
  it.
- **Fixed.** Release-dossier counts now match the receipt (710 Python + 21
  subtests, 805 web unit, 196 journeys, 499 inputs, schema 35, p95 17.8/17.0 ms).
- **Fixed.** The blind two-reviewer instrument is reachable: `scripts/label_sheet.py`
  writes the empty sheet and refuses to score a partially filled one.
- **Fixed.** The restore drill is now the six-step rehearsal: populated v1 and
  populated v13 paths, per-table counts, graph hash, source version + quote, field
  observation, drill attempt, interrupted migration with atomic recovery,
  newer-than-supported refusal, pre-upgrade row-snapshot restore and rollback.
- **Accepted.** M3.4's old/new map is a schematic, not two boards at one scale;
  the dossier and M3-EVIDENCE state that limit and the W5c canvas diff carries the
  board-level comparison.

## B. Engine, decision integrity and UX (lines 260–351, 445–560)

- **Fixed.** Omitted flow handles are normalised to the declared ports on write,
  so a graph the API accepts is computable by the projections; a split arm is
  still refused when it is not declared.
- **Fixed.** The routed projection replays the card's declared arrival order
  (`standard_first`, `exception_first`, `interleaved`) instead of a hardcoded
  `standard_first`; the inspector exposes the field.
- **Fixed.** The Compare "Operator minutes" row prints `unknown` for an incomplete
  load instead of its lower bound; per-pool rows already did.
- **Fixed.** The Decision layer states the fact that would reverse it
  (`#edge-reversal`), and the Work layer names unit, cohort, period, artifacts,
  pool, denominator and the ordinary/held cases.
- **Fixed.** `M5-EVIDENCE` now records `coupled_mix` as `costs_more`, matching the
  shipped stress library.
- **Fixed.** The sweep oracle has a second-crossing fixture, so a truncating
  regression cannot pass on the single-crossover case.

## C. Evidence, qualification and release (lines 352–445, 560–666)

- **Fixed (blocker).** The restore drill above.
- **Fixed.** The held-out measures harness carries `validated` and `attempted`;
  the published row is 6 validated / 5 useful, not 0/0.
- **Fixed.** The "conflicting source" case asks which version is in force and
  from what effective date, cites both contradictory quotes, and the test asserts
  the fixture's `conflict_check`.
- **Fixed.** Condition denominators count every node occurrence; a contradicted
  echo is recorded apart from an omitted one. Two nodes with different
  `unitOfWork` values are two conditions.
- **Fixed.** The sealed "marine survey" industry no longer appears in the held-out
  development corpus; the exclusion check covers validation and held-out.
- **Fixed.** `scripts/paired_eval.py` runs the frozen validation corpus through a
  template-fallback baseline and a fixture candidate, records the corpus digest,
  packet-field allowlist, settings, token/request budget and fallback policy, and
  writes a paired table that covers all five actions.
- **Documented.** Rendering/assembly is a browser stage; the server-side measures
  name parse, schema and reference failures, and the browser journeys cover the
  composition.

## Still external

The human gates are unchanged: M2.1/M2.4 operator session, M7.2/M7.3 learner
studies, M8.1/M8.2 buyer/hiring evidence, a screen-reader user, a live hosted
model and the real UCI/BPI/O*NET files. The engineering tree does not close them,
and the release record says so.