# EGM loop over W9 - round 4, bug axis (Goldfish, adversarial)

Scope: `git diff 424e80c..HEAD`, R3 fixes verified. Throwaway probes were run as temporary tests and removed (no repo file edited except this report). 0 Blocker, 1 Major, 1 Nit.

## 1. Major - the new ISO refusal makes an already-saved import with a currency outside the table unreadable (re-read and re-import diff fail)

- Where: `api/axiom/imports/mapping.py:328` (`check_mapping` now raises when `currency_exponent(code) is None`), reached on every re-read through `api/axiom/imports/rows.py:327` (`parse_rows` calls `check_mapping`). `api/axiom/currency.py` has no HRK (retired 2023, plausible in old files), CLF, ZWG, XCG, VEF, BYR, CUC, SLL, XDR and similar. Before R3 any 3-letter code committed and was scaled by exponent 2 (`LEGACY_PRICE_EXPONENT`).
- Effect: a committed import whose `mapping_json.currency` is such a code now raises 422 "is not an ISO 4217 currency code" from `import_rows` (the "rows behind this receipt" depth, reconciliation) and from the diff path `_parse` -> `parse_rows`; the stored source can no longer be re-read or compared. That is saved data made unreadable by a validation intended only for new input. The migration comment in `rows.py:111` explicitly promises legacy rows keep working.
- Repro (temporary test, committed a USD import, then rewrote its `mapping_json.currency`):
  `ROWS ERR HRK ApiProblem("HRK is not an ISO 4217 currency code; declare the file's real currency.")` and the same for `CLF` and `hrk`. `get_import_detail` and `list_imports` still return, so the receipt lists but its rows cannot be opened.
- Fix: apply the ISO refusal only at preview/commit (a new-mapping check, for example in `preview`/`commit_import`), not in `check_mapping` used by `parse_rows`; or skip it in `parse_rows` when a stored `price_exponent` is passed. Also extend the table (HRK, CLF with its 4 places, ZWG, XCG) or keep the legacy two-place fallback for unknown codes the user explicitly confirms. Add a test that rewrites a stored mapping to a non-table code and still reads its rows.

## 2. Nit - a future-time check with no slack refuses a client whose clock is a few seconds ahead

- Where: `api/axiom/assessments.py` `_observed_at` (compare against `now` plus 0 days for a datetime). The web sends `new Date().toISOString()` for the protocol assessment (`web/src/panels/FieldProtocolPanel.tsx:132`).
- Repro: `observed_at = now+5s` -> `observed_in_future`; `now+2min` -> same; `now` -> accepted. Date-only tomorrow is accepted (`2026-12-12` on 2026-12-11), two days ahead refused.
- Fix: allow a small skew (for example 5 minutes) for datetimes.

## Checked and cleared

- R3-1 currency: lower-case `jpy` now upper-cased in `Mapping.__post_init__`, preview/commit/rows agree (exponent 0, reconciliation ok); `from_mapping_json` also normalises a saved lower-case code, so a legacy lower-case mapping rereads (the `version()` of such a mapping changes, so a re-import of the same file under the old stored fingerprint can be counted as new; harmless, not a data loss).
- R3-2 observed_at: `20261130` and `20261130T1000` normalise, `not-a-date` and `+25:00` give 422, ISO week date `2026-W50-1` normalises to a date, offset datetimes are stored with their offset; `observed_at` is in the assessment view; legacy rows with NULL fall back to `created_at` (`date.fromisoformat(...[:10])` cannot fail on SQL-checked >= 10 chars of ISO text). Residual: `_link_pretest` compares the offset-local date of `observed_at` with the UTC date of `started_at`, so a claimed `2026-12-01T23:30-05:00` (Dec 2 UTC) passes against a Dec 1 first day; this is the self-attested design of R2 and not raised as a finding.
- R3-3 future date: refused for dates two or more days ahead and datetimes beyond now.
- No stray probe files were left (`git status` clean apart from this report).
