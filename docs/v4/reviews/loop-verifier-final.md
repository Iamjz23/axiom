# Loop verifier — final (v4-completion @ ccee947)

## Verdict: REJECT

One line: every gate and mutation number reproduces and scope is clean, but round-2 spec finding 5 (same-source, different-version conflicts) is still present in the code, and three round-2 fixes carry no regression that would fail if the fix were removed.

### Evidence

**Repo.** HEAD `ccee947` on `v4-completion`; `git status --porcelain` empty before this verdict. `git merge-base --is-ancestor 0d934f9 HEAD` exit 0.

**Gate receipt.** `dirty=false`, `changed_files=0`, 499 inputs, digest `5d00756d…`. I imported `digestFiles` from `infra/ci/receipt.mjs` and rebuilt the input list with its `INPUT_ROOTS`/`SKIP` over `git ls-files --cached --others --exclude-standard`: **499 files, digest `5d00756d62b233fe33d90058708a3a459f3c62d3ab7d280847210c9d81d8cf53`** — exact. Release 4.0.0 in all three manifests, schema 35, engine `serial-week/1`. p95 17.8/17.1 ms appear in the tracked log (lines 408, 412).

**Mutation receipt.** 239 entries = **236 real + 3 `CONTROL-*`**; ids equal `CASES` exactly once, in order (no duplicate, missing or extra). Recomputed caught = **236/236**, every real entry names the intended test, has non-zero exit and non-empty `clean`/`restored`; controls all `NOT CAUGHT`; commit `0d934f9`. Re-ran via `node infra/ci/mutants.mjs --only`: `R49-route-import` caught (baseline/restored 6 passed; failing `test_named_modules.py::test_the_routes_import_the_named_modules`) and `R27-utilisation-tie` caught (24 baseline; 1 failed/23 passed, named compare test). Working tree clean afterwards.

**Suites re-run.** `node --test infra/ci/mutants.test.mjs` 26/26. `node --test infra/ci/receipt.test.mjs` 28/28. `pytest api/tests` **719 passed, 1 warning, 21 subtests passed in 112.41s** (exit 0). `pnpm --filter web typecheck` exit 0. `pnpm --filter web test` **75 files, 805 tests passed**. `pnpm --filter web build` **1,228.95 kB / gzip 358.92 kB**. All match the receipt; journeys (196) not re-run per instruction.

**No cheating.** The `0d934f9^..HEAD` diff adds no `.skip`/`.only`/`xit`/`xfail`/pytest skip (the single regex hit was `SystemExit(`), changes no runner config or lockfile, and deletes no test files. The dossier now matches the receipt: 719+21 Python, 805 web, 196 journeys, schema 35, 499 inputs (`2026-12-09_RELEASE.md:78-79`; drift report line 14).

### Remaining findings (rejection reasons)

1. **R2-S5 unfixed.** `api/axiom/fixtures.py:115-148` is unchanged since `cba7353` and keys conflicts on `source_id` alone, ignoring `source_version_id`, while its comment promises "two sources (or two versions)". Probe at HEAD: same source/same version → `None`; **same source, different versions → `None`**; two sources → conflict. The only negative-control test covers same-version and two-source; no version-conflict regression exists. The round-2 finding therefore remains, contradicting "every finding was fixed".
2. **R2-S1 unproven.** The drill now snapshots every pre-upgrade row (`drills.py:192-236, 401-426`), but `0d934f9` did not touch `api/tests/test_drills.py` and no test references `snapshot_of`/`snapshot_preserved`. Deleting the snapshot check leaves the suite green; the "row-for-row, any mismatched row" claim is not asserted.
3. **R2-B2 unproven.** `compare.ts:528-540` now maps a missing `usedTicks` to `null` ("unknown"), but no test asserts `poolLoads.usedMinutes === null` or the counterfactual text; `compare.test.ts:487-500` only asserts `side.pools`.
4. **R2-B3 partial.** `layers.ts:280-296` takes the last `uses_resource` wire but does not restrict it to constraint sources as `project.ts:101-106` does, and does not flag ambiguity as the reviewer requested; `layers.test.ts:163-179` covers only one wire.

Minor: the gate log's stage label still says "restore drill (v3 -> current …)" (`gate-final-2026-12-10.log:163`) while code and docs now say v1/v13.

### Scope check: PASS

23 files in `0d934f9^..HEAD` (api/axiom, web/src, infra/ci, scripts, docs, STATE.md); no denylist path, lockfile, secret or deleted test. The only write in this session is this verdict file.

### Suggested next step

Treat `_conflicting_quotes` as unfixed: compare `source_version_id` within one source (same source+same version stays complementary) and add the version test. Add regressions for drill row snapshots and counterfactual pool loads, filter layer wires to constraint sources and word ambiguity, then regenerate the gate/mutation receipts if source changes.
