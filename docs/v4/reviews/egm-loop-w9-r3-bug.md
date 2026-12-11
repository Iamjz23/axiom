# EGM loop over W9 - round 3, bug axis (Goldfish, adversarial)

Scope: `git diff 424e80c..HEAD`, with the W9-R2 changes verified. Throwaway repros under `%TEMP%\r3` (nothing in the repo was edited). 0 Blocker, 1 Major, 2 Nit.

## 1. Major - a lower-case currency code makes the import scale and its recorded exponent disagree (wrong number, failed reconciliation)

- Where: `api/axiom/imports/mapping.py:694` (preview `price_exponent` = `currency_exponent(currency)`, no strip/upper) against `api/axiom/imports/rows.py` `default_price_exponent` (strips and upper-cases). `mapping.py:315` accepts any 3-character currency, so `jpy` is allowed.
- Effect: `parse_rows` scales a `jpy` file by exponent 0, but the preview and the commit record `price_exponent = 2`. The stored `value_minor` is 1000, labelled as 2-place minor units, so it reads as 10. The re-read (`import_rows`) re-parses with the stored exponent 2 and gets 100000, so a fresh import fails its own reconciliation.
- Repro (`test_probe.py::test_lower`, one price of 1000, qty 1):
  `PREVIEW JPY ... value_minor 1000, price_exponent 0` / `ROWS JPY value_minor 1000, reconciliation ok True`
  `PREVIEW jpy ... value_minor 1000, price_exponent 2` / `COMMIT jpy ... value_minor 1000, price_exponent 2` / `ROWS jpy value_minor 100000, reconciliation ok False`
- Fix: use `default_price_exponent(currency)` in `mapping.preview` (one function, one normalisation), and either upper-case `mapping.currency` at validation or refuse a non-upper code. Add a test for a lower-case code.

## 2. Nit - `observed_at` accepts non-canonical ISO forms: one 500, one wrong refusal

- Where: `api/axiom/assessments.py:137` (`_instant` is `datetime.fromisoformat`, which accepts basic format such as `20261201`) against the SQL CHECK `length(observed_at) >= 10` (migration 038 / schema.sql) and `field.py` `_link_pretest` (`str(...)[:10] > started_at[:10]`, a string compare).
- Repro: `observed_at="20261201"` -> `IntegrityError CHECK constraint failed: observed_at ...` (an unhandled 500 from `create_assessment`, not a 422). `observed_at="20261130T1000"` is stored, then `first_day` refuses it with `pretest_after_first_day` although it is before 2026-12-01 (`'2026-11-30T10:00'` is accepted). Digits sort after `-`, so a basic-format date in the same year always reads as "after".
- Not a dodge: a basic-format date cannot make a late pretest pass. Future dates (`2999-01-01`) and `0001-01-01` are accepted and stored; the rule refuses the future one and the backdating is the self-attested design of R2 (no handbook text, M7.2 line 245, requires a server-verifiable time). The assessment view does not return `observed_at`, so a reviewer cannot see the claimed time.
- Fix: normalise `observed_at` to `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM...` with a regexp before storing (422 otherwise), compare as dates (`date.fromisoformat(x[:10])`), and return `observed_at` in the assessment view.

## 3. Nit - a pretest's claimed taken date is judged only against the first-day date, not against its own entry time

- `observed_at` may be later than `created_at` (accepted, e.g. `2999-01-01`). Harmless for the rule (it only makes the pretest refused), but a future taken-time is stored without comment. Fold into the fix for 2: refuse an `observed_at` later than now.

## Checked and cleared

- Migration 038: `imports.price_exponent INTEGER NOT NULL DEFAULT 2 CHECK (0..3)` and `assessments.observed_at` nullable; schema.sql matches the migration; legacy rows default to 2, with no data loss and no rewrite.
- Legacy import diff: a legacy JPY row (`price_exponent=2`, `value_minor=100000`) diffed against the same file reports no added/removed/corrected, `source_value_before/after_minor` equal 100000 and `price_exponent: 2` in the money block (`test_probe.py::test_legacy_diff`). On a currency change the new file uses the new currency's default and the diff is suppressed as before.
- Commit, re-read (`import_rows`), `_depth` reconciliation and diff all pass the stored `row["price_exponent"]`. `events.events_for` re-parses without an exponent, but events carry no price. `store.py` and `projection.py` read only `mapping_json`, not prices.
- No other money path reads `imports.value_minor`: ledger, value ledger, cash by event month, register and export read engagement/proof/ledger tables, not imports. Their scale is unchanged (`format_minor` JPY/CAD/UGX/IQD agree with the web table; the web JSON equals `exponent_table()`).
- Web: `formatMoney` takes the stored exponent in all seven ImportReview calls; CAD/USD output is unchanged.
- Synthetic flag inheritance: absent flag inherits `history[0]`, an explicit contradiction is refused, and `record_answer` now passes the chain's flag (R2 tests hold).
- Pretest rule: other-learner, no-learner and already-used refusals stay; the dead clause is gone and the check now runs on `observed_at` with `created_at` as the fallback.
