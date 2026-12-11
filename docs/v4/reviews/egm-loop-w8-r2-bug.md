# EGM loop W8 r2 - adversarial bug axis

Target: `git diff e661f3f..HEAD` (HEAD ec444f5), focus on R1-A (a28cc52) and R1-B (ec444f5).
Method: throwaway scripts under `%TEMP%\gf\` (nothing in the repo was modified); the five relevant
pytest files (`test_drills`, `test_paired`, `test_skills`, `test_cash_event_period`,
`test_evidence_manifest`) pass on HEAD. Round-1 settled items are not re-raised. Findings 1, 2 and 5
are fix gaps on round-1 tickets (B3, B2, S2/S7); 3 and 4 are new.

## Findings

### 1. 🟡 Major - Audit negation guard is bypassed by a curly apostrophe, and by common negators it does not list (R1-A B3 fix incomplete)

`api/axiom/scrutiny.py:54` (`_WORD = [a-z']+`), `:58-67` (`_NEGATORS`, `_negated`), `:70-89` (`quote_topics`).
The tokenizer keeps only ASCII `'`. Text pasted from a PDF, Word or a phone uses U+2019, so
`don’t` tokenizes to `don`, `t`, neither of which is a negator, and the negated cue is read as an
affirmative one. `nobody`, `zero`, `lack of`, `nothing`, `unwilling`-style negations are likewise not in
`_NEGATORS`. A quote that says there is no demand therefore "supports" a demand claim, which is the
exact failure R1-B3 asked to remove.

Repro (`%TEMP%\gf\scr.py`, `quote_topics(text)`):

```
[]         We don't see any demand for it.        (ASCII apostrophe: correctly denied)
['demand'] We don’t see any demand for it.        (U+2019: supports a "demand" claim)
[]         Customers aren't willing to subscribe.
['demand'] Customers aren’t willing to subscribe.
['demand'] There was zero demand
['demand'] lack of demand
['demand'] Nobody would buy                       (phrase "would buy" read as affirmative)
['demand'] Demand fell to nothing; no one is willing
```

`statement_supported("demand", "We don’t see any demand for it.")` returns `(True, ['demand'])`, so
`audit_review` drops the statement from `unsupported`.

Fix: normalise `’ ‘ ʼ` to `'` before tokenizing; add `nobody, nothing, zero, lack, absence, unwilling,
unlikely, fewer` to the negator or anti-cue set (or treat `no one`/`nobody` as a negator phrase); add
negative tests with U+2019 and with `nobody would buy`.

### 2. 🟡 Major - `denominators(as_of=...)` still ignores `as_of` for trials (R1-B2 fix covered only pilots and cash)

`api/axiom/field.py:2283` calls `_trial_counts(connection, blueprint_id)` with no date; the function
(`:2207`) counts every live trial and every standing review whatever the date. The docstring of
`denominators` (`:2262-2266`) promises "the same date reports the same state whenever it is read", and
`as_of` is echoed in the report.

Repro (`%TEMP%\gf\trial_asof.py`, builds the `test_field.make_db` notebook and one live trial created now):

```
trial created_at 2026-12-11T00:50:37.043Z
2020-01-01 1        <- eligible_live_trials as of six years before the trial existed
2026-12-20 1
```

Consequence: a past-dated report shows a trial, its review states and `reviewed_over_eligible` that did
not exist on that date, so the UX-12 "independently reviewed over eligible" figure is not reproducible
for an earlier `as_of`.

Fix: pass `today` into `_trial_counts` and filter trials by `created_at[:10] <= as_of`, and reviews by
their own recorded date. Add a test with a trial created after `as_of`.

### 3. 🟡 Major - Stress `skeptical_buyer` returns `pass` for any issued excerpt, whatever it says

`api/axiom/scrutiny.py:295-299`. The scenario passes when `willingness_to_buy.excerpt_id` is among the
issued excerpt ids. Nothing checks that the quote is about willingness to buy (`statement_supported(
"demand", quote)` is not consulted), which is the same bag-of-words gap B3 closed for Audit, in the
sibling skill. The new Stress form makes it one tick: the "sourced" checkbox sends
`willingness_to_buy: {excerpt_id: "ex_1"}` for whatever passage is attached
(`web/src/panels/ScrutinyForms.tsx`, `submit`).

Repro:

```
stress_review({'scenarios':[{'id':'b','kind':'skeptical_buyer','magnitude_bps':0}],
               'willingness_to_buy':{'excerpt_id':'ex_1'}},
              [{'excerpt_id':'ex_1','quote':'The kitchen is painted green and closes at nine.'}])
-> {'results': [{'scenario_id': 'b', 'kind': 'skeptical_buyer', 'outcome': 'pass',
     'detail': 'a sourced willingness-to-buy constraint bounds this buyer'}], 'obstacles': []}
```

A hard buyer scenario passes with an irrelevant (or, per finding 1, a negating) quote and the demand
obstacle is removed.

Fix: require `scrutiny.statement_supported("demand", quote)[0]` (with the negation fix) before `pass`;
otherwise `open_question` naming that the attached passage is not about willingness to buy. Add a
negative test.

### 4. 🟡 Major - Re-anchor can bind a card to the wrong occurrence of a repeated quote and never reports ambiguity

`web/src/domain/reanchor.ts:18-34` (`findQuoteSpan` picks the occurrence nearest the old offset);
`web/src/panels/ComparePanel.tsx:676-690`. The panel ignores `found.occurrences`, and the "ambiguous"
branch can never fire: it calls `api.locate(next.id, {start: found.start, end: found.end, quote})`
with the section equal to the quote itself, and `grounding.locate_quote` (`api/axiom/grounding.py:8-21`)
searches only inside `[start, end)`, so it always returns `matched`. The "nearest" heuristic is wrong
exactly when a newer version inserts text before the real passage and another copy of the quote sits
nearer the old offset.

Repro (`%TEMP%\gf\ra.mjs`, node `--experimental-strip-types`):

```
v2 = "Note: " + Q + ". " + "y"x300 + "Intro. " + Q + ". Tail."   // real passage shifted to 352
findQuoteSpan(v2, Q, near=7)  ->  { start: 6, end: 43, occurrences: 2 }   // real passage is at 352
```

The card is silently re-bound to the "Note:" copy, `sourceStart/End/sha256/quoteContext` change, and
the user is told only "Re-anchored to version N". The reset to `review: "unresolved"` forces a re-read,
but the UI never says the quote occurs twice, and the quote context shown is the wrong passage's.
The unit test at `web/tests/unit/reanchor.test.ts:61` enshrines the nearest-wins behaviour.

Fix: if `occurrences > 1`, do not bind; show the existing "appears more than once ... attach the exact
passage" note (or let the user pick among the spans). Only bind automatically when exactly one match.

### 5. 🟡 Major - The UI-record digest omits the server code the journey exercises, so a stale record can still close step 6 (R1-S2 fix incomplete)

`api/axiom/drills.py:1078-1088` (`UI_INPUTS`). The digest covers `drills.py`, `db.py`, the migrations, the
fixture, the spec, `web/src`, `web/index.html`, `web/package.json`, but none of the rest of the server:
`store.py`, `routes.py`, `field.py`, `evidence.py`, `replay.py`, `grounding.py`, `actions.py`,
`scrutiny.py`, the lockfiles, `vite.config.ts`. The browser journey drives all of those (open,
fork save, replay of a known run, withheld export).

```
len(ui_input_files()) = 207
store.py False  routes.py False  lock False  vite False
```

R1-A itself changed `store.py` (absent manifest now demotes the run) after the UI record's `code.commit`
(`a28cc52`, `dirty: true`); `ui_close_recorded()` still returns `recorded: True,
bound_to_current_tree: True`. The "stale record reopens step 6" claim in the docstring holds only for the
client and drill code.

Fix: digest all of `api/axiom/**/*.py` (excluding tests) plus `web/pnpm-lock.yaml`/`pnpm-lock.yaml`,
`web/vite.config.ts` and `api/pyproject.toml`/`uv.lock`; record the digest's file list length in the
record so a shrinking input set is visible.

### 6. 🟢 Nit - Audit phrase cues match inside other words

`api/axiom/scrutiny.py:81` uses `squashed.find(phrase)` on the joined text with no word boundary, so
`"at capacity"` matches `flat capacity` and `"ask for it"` matches `task for it`.

```
['capacity'] Staff said the flat capacity is fine
['demand']   We task for it
```

Fix: search with `\b`-bounded regex (`re.search(rf"(?<![a-z']){re.escape(p)}(?![a-z'])", squashed)`).
Also, only the first occurrence of a phrase is tested for negation; a later affirmative occurrence is
missed (safe direction, but inconsistent with the per-word path).

### 7. 🟢 Nit - Re-anchor tells the user the quote is "not in version N" when `locate` refused it as too short

`web/src/panels/ComparePanel.tsx:691-697`. `grounding.locate_quote` returns `missing` for a quote shorter
than 8 non-blank characters or longer than 240 (`api/axiom/grounding.py:13-14`) even when the text is
present, and the panel then reports "The quoted text is not in version N", which is false (the client
search just found it). Fix: report the length limit when `findQuoteSpan` matched but `locate` returned
`missing`.

## Checked, no defect found

- Absent manifest: `parse_manifest(None)` is `absent`; freeze demotes to `historical_unverified`, retry
  `_same_request` and `_plan_recheck` treat `not_supplied` like legacy, an earlier `verified` row is returned
  as recorded (not rewritten). No other caller of `create_decision_run` omits the manifest (web sends a
  typed one; the drill now does too).
- `_pilots_and_cash` as_of filter for pilots and cash: event date first, entry day for undated rows; undated
  cash still goes to the `unknown` bucket.
- `paired.compare` default `SERVED_SKILLS`: `summarise` adds unlisted actions, so `unlisted_actions` is
  populated as intended.
- Drill typed-absent facts and `release_drill` equality checks (`"id" in ...`) are consistent; the digest is
  deterministic (LF-normalised, sorted) and recomputes to the recorded value on this tree.
- Not run (disallowed): Playwright specs, so perf-probe budgets and `edge-source-return.spec.ts` were read
  only and are not judged.
