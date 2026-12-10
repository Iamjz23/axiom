# Loop verifier — final (v4-completion, d1730c5..11a6366)

## Verdict: APPROVE

One line: every reproducible count, the 490-input digest, and two independently re-run mutation cases match the receipts; the five P1s and four P2s carry regressions; no scope breach or test was disabled.

### Evidence

**Repo.** HEAD is `11a6366` on `v4-completion`; 17 commits after `d1730c5`. `git status --porcelain` was empty at the first check (caveat 2 explains later concurrent edits).

**Gate receipt.** `git merge-base --is-ancestor 978daea HEAD` exit 0. `dirty=false`, `changed_files=0`, 490 inputs, no missing. I re-ran the receipt's own `digestFiles` over its `INPUT_ROOTS` from `git ls-files --cached --others --exclude-standard`: **490 files, digest `697835c28219dd709b60aa24af13ddcdfd415d8878567d7d80fafa5b764e21b6`** — exact match. Versions also match: release 4.0.0 (root/web/pyproject), schema 34, engine `serial-week/1`.

**Counts re-run**
- Engine: `node --test web/tests/engine/{simulate,quote-desk,routed}.test.mjs` → **36/36 pass**.
- Python: `uv run --project api python -m pytest api/tests` → **685 passed, 1 warning, 21 subtests passed in 99.27s** (two runs, exit 0 both).
- Web unit: `corepack pnpm --filter web test` → **75 files, 801 tests passed**.
- Web build: `corepack pnpm --filter web build` → `dist/assets/index-*.js 1,210.33 kB │ gzip: 353.86 kB` — exact.
- Node self-suites: `node --test infra/ci/mutants.test.mjs` 26/26; `receipt.test.mjs` 28/28.
- Typecheck exit 0. Journeys (194) not re-run per instruction; `gate-latest.log` shows "194 passed (5.1m)" and the receipt parser is unit-tested.

**Mutation receipt.** 228 entries = **225 real + 3 `CONTROL-*`**; ids equal `CASES` exactly once and in order (no duplicate, missing or extra). Recomputed caught = **225**; all controls `NOT CAUGHT`. Commit `1611cf7` is an ancestor of HEAD. All 225 real entries name an existing mutation file and test target, have non-zero exit, a non-empty failure line, and non-empty `clean`/`restored` baselines. Spot checks at HEAD via `node infra/ci/mutants.mjs --only …`: `R48-digest-canonical` (caught, 27 passed/1 failed) and `R49-route-import` (caught, 5 passed/1 failed) reproduce the receipt's intended test, failing test and counts exactly.

**No cheating.** The branch diff adds no `.skip`/`.only`/`xit`/`xfail`/pytest skip, deletes no test files, and changes no test runner config (`playwright.config.ts`, package manifests, lockfiles unchanged).

**Fixes with regressions (read, not trusted).**
- F-01: `judgeMutated` credits only parsed failing-test names (`mutants.mjs:2283-2390`); tests cover all three runners with the intended test printing a PASS line, plus the named-failure refusal.
- F-02: `rows.py:553-596` filters candidates to those with available units; `test_a_second_cancellation_reverses_the_sale_that_still_has_units` nets two sales/two returns to zero (cohort 1 unit/700).
- F-03/F-04: restated budget is a 409 before write (`store.py:4375-4388`), panel resumes only on the stored baseline (`LoopPanel.tsx:464-537`); `loopPanel.test.tsx:183` edits the live branch, restores, and asserts the stored route/digest.
- F-05: `_criteria` emits exactly `RUBRICS[action]` in order (`evaluation.py:750-755`); `test_skills.py:141-147` asserts set equality for every skill and the no-owner rewire is not useful.
- F-06: split arms go through `planConnect` and are refused on a bad wire (`blueprint.ts:408-421`); `state.test.ts:147` compares the inserted graph with the same wires made one at a time.
- F-07: `_facts` excludes derived netting (`diff.py:45-62`); adding a cancellation is an addition, not a correction.
- F-09: no branch-wide authority fallback; "No authority source is recorded." (`layers.ts:114-136`), asserted in `layers.test.ts:113`.
- F-10: `observed_on` is persisted and printed (`artifacts_api.py:662-686`), asserted in `test_artifacts_tracking.py:147` (created_at ≠ observed_on, as-of filtering).
- F-08: the dossier now states the ten-case/30-minute baseline and labels 6/18 as capacity-floored. Numbers agree with `apRouted.ts` (10 units, 8/2 split, 1140 s pool, 180 s baseline, 60/360 s arms) and `routed-pack.spec.ts` (8 released, blocked, old route 6/18, reversal at 5 exceptions).

### Scope check: PASS
172 files, +37,596/−2,143. No denylist path (`node_modules`, `dist`, `.env`, keys, lockfiles), no secrets in added lines, no deleted files. Everything is `web/`, `api/`, `tests/e2e`, `infra/ci`, `fixtures/` and `docs/v4` — the branch's waves. The size is the whole branch (44fbefb..2f30d12 included), not unrelated rewrites.

### Caveats (non-blocking)
1. **Mutation receipt provenance.** It was generated six seconds before the harness/CASES that produced it were committed (`9467fa2`; case renames and `--shard` land after `commit: 1611cf7`). It is not reproducible from `1611cf7`'s harness, but it reproduces at HEAD (two spot checks, exact). Record the harness commit or a dirty flag next time.
2. **Transient working-tree dirt.** During verification `STATE.md` and `docs/v4/V4-WORK-QUEUE.md` were modified (06:44:48/06:44:57, after HEAD at 06:44:31) by concurrent loop activity — docs only, outside the gate's input scope; the 490-file digest is unaffected. Re-check `git status` before publishing.
3. 194 journeys were not independently run (per instruction); only the gate log attests them.
4. `docs/v4/gate-latest.log` is gitignored, so a fresh clone gets the receipt without its transcript.
5. No shard JSONs are retained; "four shards" is self-attested by the merged receipt, whose exact CASES coverage is verified.
