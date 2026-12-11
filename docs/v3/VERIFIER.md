# Loop verifier - final verdict

## Verdict: APPROVE

**Tree:** branch `v3`, commit `0efd141` (code `dd429f6`), clean.
**Evidence:** `infra/ci/verify.sh` → `CI OK`:
- engine 17 pass / 0 fail / 0 skipped
- Python 44 passed, 21 subtests
- web typecheck clean; web unit 46 passed (9 files)
- build 86 modules
- Playwright 22 passed, including the cancel and saved-child project tests
- 40-node visible p50 16.70 ms, p95 17.50 ms (gate < 50 ms)

**Scope:** 25 files since `9163706`, confined to `api/`, `web/src`, `web/tests`, `tests/e2e`,
`docs/v3` and the loop state files. No denylist, secret, data or generated path. The only diff
after the verified code commit is `RELEASE.md`'s two-line pin/BOM change.

## First round (REJECT)

1. Release pin `0314aa8` did not contain the code or counts in the record.
2. Challenge "Keep question" wrote the current branch instead of forking.
3. A private Field Log permanently blocked previews with no share remedy.
4. Export privacy was branch-scoped, so a forked child could print parent-private figures.
5. Requested-volume apply updated the card but not the live engine value.

## Resolution

- Pin updated to the verified code tree `dd429f6`.
- Challenge Keep question forks; branch count asserted.
- `PATCH /api/logs/{id}/share` added; drawer toggle and test cover the remedy.
- Blueprint-wide `private_logs` count drives external redaction; fork-and-export test added.
- Requested-volume apply updates the top-level engine value; unit test added.
- `PreviewCache` capped at 50 entries; gate clears ambient origin/database overrides; rehearsal
  install steps added.

No remaining P0/P1 findings.
