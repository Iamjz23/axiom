# EGM Goldfish diff review - resolution

**Target:** working tree after baseline `0ab4a70` (branch `v3`).
**Reviewers:** three fresh-context audits, then two structural diff Goldfish.
**Status:** resolved after one fix round, plus one contested finding that the second reviewer
read before the branch-id guard landed.

## Findings and disposition

| # | Finding | Severity | Disposition | Evidence |
|---|---|---|---|---|
| 1 | Preview applied to a sibling branch at the same revision | P1 | **CONTEST (stale read)** | `ActionResult` now carries `branch_id` (`api/axiom/actions.py` response; `web/src/api/client.ts`), and `previewIsStale()` refuses a mismatch before Accept/Apply (`web/src/panels/ActionPanel.tsx`). `tests/e2e/preview.spec.ts` "another branch" proves it. |
| 2 | Capacity key hardcoded to `operator`, so accounting's reviewer pool could never score 2/2 | P1 | **FIXED** | `DrillInputs.resourceId` derives from the process's own pool; `web/tests/unit/mastery.test.ts` proves reviewer passes and operator scores 1. |
| 3 | Complete route missing-input item demanded `hold`, so a correct `release` could not score | P1 | **FIXED** | `makeItem` returns `none` + `release` for a complete route; unit test added. |
| 4 | Restricted document printed capacity and hourly rate while calling numbers withheld | P2 | **FIXED** | `capacityText` and `rateText` are withheld when `facts.restricted`; print test with a private log shows the withheld page. |
| 5 | Provider packet still carried evidence quote/prose and local detail | P2 | **FIXED** | `_public_nodes` strips `quote`, `sourceTitle`, `detail`; `test_provider_packet_strips_local_evidence_prose` asserts it. |

## Verification after resolution

- `infra/ci/verify.sh`: `CI OK`
- Python 43, web unit 45, browser journeys 19, engine 17
- 40-node visible p95 31.10 ms in the loaded gate (17.40 ms isolated)
- Both documents one page at Letter and A4, including a 120-character title
- Stale preview on an edited revision refused; sibling-branch preview refused
- Private source span and private Field Log refused before dispatch; private document figures withheld

## Accepted residual findings

- M9 is human-gated and not run; `REHEARSAL.md` is intentionally blank.
- Hosted generation is unexercised.
- Repeated action request id returns 409 instead of replaying a stored preview.
- The score bar summarizes pools instead of a per-pool table.
- One blueprint at a time.

No P0 remained open at the end of the round.
