# AXIOM drift report — December 8 handbook vs the tree at M1

**Date:** 2026-12-09 · **Baseline:** `59a63cc` · **Tip:** M1 tip (see `git log`)
**Method:** read each M0/M1 requirement in
`AXIOM-v4-Implementation-Handbook.md`, locate the implementing files, read
them, and run the named oracle where one exists. Only differences are reported.

## M0 · Establish a trustworthy baseline

### M0.1 · Pin release identity

No drift. Release 4.0.0 is one constant mirrored by three manifests; schema
(14), engine (`serial-week/1`) and graph (1) are separate; `/api/health` names
each and the receipt records and checks them (`test_version_identity.py`,
receipt contract tests).

### M0.2 · Preserve existing behavior

- Implemented: the canonical gate, a machine receipt that fails closed, the
  added `api/uv.lock` and `web/index.html` inputs, F11's per-case clean control,
  named failing assertion, restore pass, setup-error rejection and three runner
  controls.
- **Drift (minor):** the receipt's `omissions` still carries the 2026-12-07 live
  smoke sentence. It is dated and says "measured separately", so it is a
  historical claim rather than a current one, but it lives in the live release
  record. The handbook asks historical claims to move to dated records.

### M0.3 · Convert review findings into regression cases

- Present: F01 (`freeze-conflict.spec.ts`), F02 (`variableCost.test.ts`),
  F03 (`sweep.test.ts` 11/12 fixture), F04 (`evaluateCandidate.test.ts` named
  pool and absent gate), F05/F06 (`print-authorization.spec.ts`,
  `pasteScope.test.ts`, `paste-scope.spec.ts`), F08
  (`test_evaluation_repair.py`), F11 (mutation harness).
- **Drift:** F07's reproducer now lands with DATA-1
  (`test_import_dispositions.py`: fractional quantity quarantined, bad amount
  still `trace_only`); F09 (protocol session persistence) still has no named
  regression and remains scheduled with M7. M0.3 is therefore partial until then.

## M1 · Repair the boundaries

### M1.1 · Cost and metric identity

- Cost intent is carried through editor, serialization, projection, API
  validation, card and document, with `excluded / known / unknown /
  legacy_unspecified` and the six-order oracle (7200 / 7050 / zero / withheld /
  legacy withheld).
- **Closed drift:** the metric half was initially missed. The named-pool fallback
  in `evaluateCandidate.metricValue` and the absent-gate escape (intersecting
  failed ids) are now fixed: an absent named pool is unknown and never
  substituted, and an unrecorded mandatory condition returns `check_first`
  naming it. Regressions and mutants added.
- **Drift (minor):** the candidate's pool integrity is checked on
  `requested.pools`; an incomplete load (`usedTicks === null`) still returns an
  unknown value without exposing the lower bound in the reason. The handbook
  asks to preserve incomplete-load bounds separately from exact minutes.

### M1.2 · Sensitivity

- Implemented: one pool resolver, named states, tie bands, reversals across
  unknowns, coverage and limits, domain bounds, single-branch disclosure,
  aria-live summary and a readable limits list.
- **Drift (interpretation, resolved):** the exported document text does not
  carry the sweep. The frozen comparison now records the sweep summary and
  limits beside its rows, and the runs list shows them, so screen and recorded
  evidence agree. The plain Markdown document still describes the decision, not
  the sweep; a document-level sentence needs the compared pair, which the
  document builder does not receive.
- **Drift (minor):** the panel still sweeps only requested volume over a fixed
  ±10 range; the input and range picker is UX-05 work.

### M1.3 · Verified run

- Implemented: preview handshake, displayed fingerprint, stale rejection,
  request key, local replay bundle and runner, server-computed
  `verified / mismatch / historical_unverified`, schema 14, after-restart replay,
  and the two-tab journey that recomputes before recording revision 1.
- **Drift:** an unavailable historical version is shown as the run's revision
  pair, status, served counts, recorded rows and sweep limits in the runs list.
  It is not reopened as the full signed-off comparison screen the handbook
  describes; the data is stored and viewable in summary, the panel view is not
  rebuilt from a historical run.

### M1.4 · Protect inputs and outputs

- Implemented: private-by-default paste with the scope stated before save, the
  200,000-character disclosure, recoverable partial save, one returned-read
  composition for export and print, transitive dependency blocking, prepared
  print artifact and a neutral native print page.
- **Drift:** the "one immutable authorization/facts payload" is three parallel
  reads (sources, logs, blockers) rather than one destination-specific envelope
  returned by the server. The client composes from those returned values, so no
  render is used, but a write between the three reads could mix snapshots. A
  single envelope endpoint is the remaining seam.

### M1.5 · Fix AI measurement

- Implemented: `unitOfWork` canonical key with a legacy alias, attempted versus
  rejected versus delivered citations, per-action criteria with
  criteria_met/missing, origin/fallback/charge-state denominators, branch pool
  namespace for rewire references, and validated fallbacks that settle and
  return `fallback_unavailable` instead of an inapplicable patch.
- **Drift:** the handbook asks for permitted diagnostic counts at parse, schema
  validation, reference validation, citation binding, fallback and rendering.
  The measures distinguish fallback and binding only; parse/schema/reference
  failures are not counted as separate stages. Everything stays out of default
  logs and private text never enters the packet, so the privacy half holds.

## Not verifiable from this checkout

- No hosted provider call, no client file, no buyer, no independent reviewer and
  no practitioner session. M7/M8 and the field gates stay open.
- The public UCI/BPI corpora are not present; the import fixtures are synthetic
  and labelled so.

## Review round (independent, 2026-12-09)

Three fresh-context reviewers read the M0/M1 change set. Findings and disposition:

- **Standards (5 hard).** The replay subprocess ran inside the write transaction
  (concurrent saves could hit the 5 s busy timeout); a retry key did not compare
  the branch pair or output; the client minted a new key per attempt; the
  generated replay bundle was tracked while excluded from the digest; dependency
  cycles were not blocked. All five are fixed with regressions; mutants pin the
  retry ordering, the idempotency body and cycle blocking, while the write-lock
  fix is pinned by its concurrency test, the client key by the double-freeze
  journey, and bundle tracking by the build step and an empty `git ls-files`.
- **Spec.** The retry lookup had moved after the revision check, so a retry after
  a later save became a revision conflict; the step now runs first and is pinned
  by a mutant. The evidence manifest now carries source version and span, and
  the fingerprint test shows a re-version changes the identity. The Markdown
  download path is now asserted to withhold the same facts as print. The
  progress page no longer claims full M1 closure.
- **Verifier (REJECT).** The rejection rested on the evidence page implying
  completion while this report lists partials, and on the tree moving during
  verification. The evidence page now opens with a status statement and names
  every partial; the final tree is gated once and the receipt committed.

## What this means for the M1 exit

The engineering claims above are testable and the named oracles pass. Four
material items remain before M1 can be called complete without qualification:
F07/F09 reproducers (M2/M7), the single authorization envelope, the historical
run display, and per-stage diagnostic counts. None of them blocks the M1
acceptance oracles (unsupported profit, withdrawn print, mismatched freeze,
named-pool substitution), which now have regressions and mutants.

## Final state (2026-12-09, after M2–M8)

This section supersedes the M1-exit count above where it disagrees; the release
dossier is the single map.

| Earlier remainder | Disposition |
|---|---|
| F07 reproducer (import row dispositions) | **closed** with M2 DATA-1 (\`test_import_dispositions.py\`, M2.1 mutants) |
| F09 reproducer (protocol session persistence) | **closed**: \`protocol_sessions\` (schema 23), restored after a reload (\`test_protocol.py\`, F09 mutants) |
| M1.5 per-stage diagnostics | **closed**: parse/schema/reference counters in every action response and the summary (\`test_stage_diagnostics.py\`, M1.5 mutant) |
| DATA-3 panel | **closed**: observed order and coverage in the Import panel (\`sequences.spec.ts\`) |
| Single authorization envelope | **open** — export/print still compose from parallel reads (M1.4 seam) |
| Historical-run display | **open** — a saved run lists its status, rows and sweep limits; the full comparison is not rebuilt (M1.3) |
| Markdown sweep text | **open** — the frozen run records the sweep; the document text does not carry it (M1.2) |
| Shareable projection of reviewed columns | **open** — a mixed-scope file is stored privately and whole (M2 DATA-2) |
| Remaining operator presets | **open** — two of six (M4.1 requires the first two) |
| Human gates M7.2/M7.3, M8.1/M8.2, M2.1/M2.4 | **not run** — no claim; qualification page names them |

Two review rounds since this report: the M5–M8 two-axis review
(\`2026-12-09_REVIEW-RESPONSE.md\`) closed the review bypass, the transfer leak and
the missing mutation receipt; the targeted F09/M1.5/DATA-3 review is recorded
there too. The release dossier (\`2026-12-09_RELEASE.md\`) states the final
ticket-by-ticket disposition.
