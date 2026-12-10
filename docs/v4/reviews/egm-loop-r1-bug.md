# EGM loop R1 — bug review (adversarial)

Tree: `v4-completion` @ 1b6769c; change reviewed: 9d75507. Tests run:
`api/.venv/Scripts/python.exe -m pytest tests/test_graph_handles.py tests/test_drills.py
tests/test_friction_records.py tests/test_evaluation_measures.py tests/test_label_sheet.py
tests/test_source_context.py -q` (38 pass) and
`web/node_modules/.bin/vitest run tests/unit/{mechanisms,layers,compare,routedProjection}.test.ts`
(54 pass). Probes below are throwaway scripts outside the repo.

## 1. Major — restore drill passes when the restored copy loses evidence

`api/axiom/drills.py:357-361`. `quote_survived` checks only the upgraded file and the
constant `SOURCE_TEXT`; `field_observation_survived` and `drill_attempt_survived` read
`expected` (taken from `upgraded_v13`), not `restored["expected"]`. The restored
`quote_present`, `field_observation` and `drill_score` are never asserted.

Repro: monkeypatch `drills.backup_and_restore` to return the normal report with
`report["expected"]["quote_present"]=False`, `field_observation="LOST OBSERVATION"`,
`drill_score=None`, then call `drills.run_all(tmp)`. Output:
`passed True`; `quote_survived True field_observation_survived True drill_attempt_survived True`.
This is exactly the M8.3 “restore” claim.

Fix: `quote_survived = restored["expected"]["quote_present"] is True and ...`;
compare `restored["expected"]["field_observation"]`/`drill_score` to the constants.

## 2. Major — a claim that *denies* release authority is read as a grant

`web/src/domain/mechanisms.ts:270-271,304`. `AUTHORITY_DENIALS` lists only
`may not release`, `cannot release`, `not authorised`, `no authority`, etc. The
much more common “denied / lacks / not granted / revoked ... release authority” passes
the grant test and makes `change_ownership` applicable, moving the release to a role
the evidence denies.

Repro (Vite SSR load of `mechanisms.ts`, AP seed + claim attached to `ap-release`):
claims `The AP clerk is denied release authority.`, `... lacks release authority.`,
`... was not granted release authority.`, `... authority was revoked.` each yield
`ok=true rule=null`; only `may not release` yields `ownership_not_permitted`.

Fix: require an affirmative grant phrase (e.g. `may|can|is authorised to release`,
`has ... release authority`) instead of “contains authority + release”, or add
`denied|lacks|not granted|revoked|withdrawn|without authority` to the denial set.

## 3. Minor — compare table still prints a lower-bound pool load as measured

`web/src/domain/compare.ts:512`: `used: formatMinutes(pool.usedTicks ?? pool.minimumTicks)`.
The new comment at :477 says a lower bound is never the answer and the new test
(`web/tests/unit/compare.test.ts:497-498`) asserts “per-pool row agrees”, but checks only
`usedMinutes`, not the rendered `used` string. With `ap-release.activeSeconds` removed,
the side reports reviewer `{state:"unknown", used:"0", usedMinutes:null}`; the row renders
`Minutes — reviewer: 0`.

Fix: `used: pool.usedTicks == null ? "unknown" : formatMinutes(pool.usedTicks)`, and
assert `used` in the test.

## 4. Minor — a schema-valid friction record is rejected by the derived question

`api/axiom/store.py:4575`. When `question` is omitted the store derives
`What would answer {task} for {case}?`. API limits are 500+500 chars, so the derived
string can reach ~1028 > the module’s 1000-char limit and the record is refused.

Repro: POST `/api/blueprints/{id}/friction-records` with `case_ref="c"*500`,
`task="t"*500` and a purchase omitting `question`; response 422
`{"code":"invalid_friction","message":"question is longer than 1000 characters"}`.

Fix: derive from the task alone, or truncate the derived question to 1000.

## 5. Minor — conflict detector treats complementary quotes from one source as rival versions

`api/axiom/fixtures.py:115-142`. `_conflicting_quotes` ignores `source_id` and
`source_version_id`; any two spans sharing three 4-letter words with different numbers
are declared conflicting. One source saying “four minutes on a clean packet” and
“twelve minutes when a document is missing” (same `source_id`/`source_version_id`)
returns open_question `Which version of the issued notes is in force — “...four...”
or “...twelve...” — and from what effective date?`.

Fix: require the two spans to differ in `source_version_id` (or `source_id`) before
calling them versions in conflict.

## 6. Minor — work-layer text invents a pool for a process that has none

`web/src/domain/layers.ts:278-282`. If the process has no `resourceId`, the predicate
`node.data.resourceId === process.data.resourceId` matches the first constraint whose
`resourceId` is also undefined, and the contract states that pool as this wire’s pool.

Repro: process `{family:"process",title:"P"}` plus an unrelated
`{family:"constraint",title:"Unrelated pool",availableSeconds:600}` gives
`... pool Unrelated pool (10 available) ...`.

Fix: require `process.data.resourceId` to be truthy before matching.

## 7. Minor — identical information purchases are stored and ranked twice

`api/axiom/store.py:4567-4609`. No uniqueness check exists; two identical purchase
objects are accepted, ranked 1 and 2, and both appear in the packet.

Repro: POST one record whose `purchases` is the same purchase twice →
201, `information_purchases` questions `['Q','Q']`, ranks `[1,2]`.

Fix: reject or dedupe an exact `(question, answerer, outcomes, next_action)` repeat
before insertion.

## Count

**Major 2 · Minor 5 (7 total).** No graph-handle defect found (explicit wrong handles
are rejected; a decision wire without an arm is rejected). No partial table after a
forced migration failure, and the newer-than-supported file is byte-identical after
refusal. No XSS or URL-injection sink in the two panels (all fields render as text).
