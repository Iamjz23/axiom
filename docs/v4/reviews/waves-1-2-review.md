# Goldfish review loop: Waves 1–2 (v3..HEAD)

Target: the code of W1a–W1d, W2a, W2b, W2c against the v4 handbook and `V4-WORK-QUEUE.md`.
Reviewer per round: one fresh `egm-codebase-details` Goldfish (budget rule: one checker beside one worker).
Convergence: two consecutive clean rounds (no unsettled Blocker/Major), cap 5. Decisions auto-accepted (automatic workflow).

## Round 1 (reviewed at 8f78eb7's parent 37f887d) — not clean

| id | sev | finding | decision |
|---|---|---|---|
| R1-1 | 🔴 | Routed run skips `compareEligibility` (perspective, deadline, cohort, unit, period, load, quality floor, outcome) and records a `right`/`left` verdict even when not comparable | FIX: use `compareEligibility`, force `undetermined` on any reason |
| R1-2 | 🟡 | Step seconds > 86 400 pass the API (`graph.py` allows 1e9) but throw in `simulateRouted`; unguarded in `evaluateRoutedRun` (screen crash) and replay (503 instead of a deterministic 422) | FIX: reject in compile/projection with a reason; deterministic error code; regression test |
| R1-3 | 🟡 | Export drawer preview uses `permissionsFor` with `blockedFacts=[]` until Download/Print; restricted text visible on screen | FIX: fetch the envelope when the drawer opens; render the preview from it; remove dead `readOutwardBlockers` |
| R1-4 | 🟡 | Print sheet marked ready before the server releases it; no timeout | FIX: set ready only after release; AbortController timeout |
| R1-5 | 🟡 | D-02 "fingerprint required for new clients" not implemented | FIX: require `expected_input_fingerprint` (legacy path records `unchecked` explicitly); 422 test |
| R1-6 | 🟡 | `loop.ts` treats unknown pool load as 0 minutes; `Infinity` comparisons let unknown dominate | FIX: minutes null when any pool unknown; unknown never dominates nor is dominated |
| R1-7 | 🟡 | RELEASE.md/M1-EVIDENCE stale (schema 24, 70 mutants, items still "Open") | FIX (orchestrator) |
| R1-8 | 🟡 | Receipts don't cover W2a/W2b; queue status stale | PARTLY CONTESTED: gate passed at 8f78eb7 (120 journeys incl. routed-freeze and print-authorization); sweep at 8f78eb7 is the receipt of record. Queue status FIX (orchestrator) |
| R1-9 | 🟡 | Non-UTF-8 staged file → 500 (`decode` outside the error mapping) | FIX: 422 `invalid_import`; test with cp1252 bytes |
| R1-10 | 🟢 | `ProviderCallError.usage` never read; settles at full reservation | FIX: settle at reported usage when present |
| R1-11 | 🟢 | `evaluateCandidate` compares money via `Number` | FIX: BigInt as in `sweep.ts` |
| R1-12 | 🟢 | `Decimal("1e-2000000")` price underflows to 0 | FIX: reject nonzero amounts with exponent below −2 |
| R1-13 | 🟢 | Three-link chain through print not asserted end to end in a journey | FIX: journey seeds three links, withdraws root, checks printed text |
| R1-14 | 🟢 | `envelope.py` claims provider/clipboard coverage that doesn't exist | FIX: narrow the claim (provider path is W3c scope) |
| R1-15 | 🟢 | Engine/board mismatch advice is a dead end when only the baseline has a split | FIX: message names the real cause |
| R1-16 | 🟢 | Uncomputable routed board sends `[requestedUnits]` → raw `case_set_mismatch` | FIX: send the class counts or show why it cannot freeze |
| R1-17 | 🟢 | `freeze()` leaves an old banner; Python `strip` vs JS `trim` Unicode mismatch | FIX: clear `frozen`; normalize whitespace identically |

## Round 2 (reviewed at 335199e) — not clean

R1 fixes confirmed real: R1-1..4, R1-6, R1-9..12, R1-14..17. Gate after the verify.sh replay-artifact fix failed one journey: the new R1-13 three-link print journey (its seed never records the claim).

| id | sev | finding | decision |
|---|---|---|---|
| R1-5 (re-opened) | 🟡 | `stale_check: "unchecked"` is stored but never shown; historical view labels a legacy run "verified"; `legacy_unchecked` is a plain request flag | FIX: show "stale check skipped"; accept the flag only when a server setting allows it (tests enable it) |
| R1-10 (re-opened) | 🟢 | parse/schema failure after a live answer settles at full reservation though usage is known | FIX |
| R1-13 (re-opened) | 🟢 | the three-link journey fails in the gate: the claim is never seeded | FIX the journey setup |
| R2-1 | 🟡 | `output.sweep` is outside the semantic digest but shown under "verified"; recorded from the displayed render | FIX: recompute in the replay entry and digest it |
| R2-2 | 🟡 | Trial amendments unreachable from the UI; `_trial`, FieldTrialPanel, ReturnVisitPanel, outcomes.py read the original controls | FIX: overlay effective values server-side, render amendments, add the client call |
| R2-3 | 🟡 | Routed verdict ignores contribution and other pools; `tradeoff` never emitted | FIX: tradeoff/undetermined when contribution or other pools disagree |
| R2-4 | 🟢 | concurrent startup: `current > target` raises instead of converging | FIX |
| R2-5 | 🟢 | a crash after claim wedges the stage forever | FIX: claim timestamp + TTL / clear on startup |
| R2-6 | 🟢 | the loser of two identical concurrent commits gets 409 | FIX: answer from the receipt |
| R2-7 | 🟢 | dead `_cents` (mapping.py) and `digest` (batches.py) | FIX: delete |
| R2-8 | 🟢 | `sweepSummary` omits the ineligible count | FIX |
| R2-9 | 🟢 | `deltaCents` via `Number` | FIX: BigInt |
| R2-10 | 🟢 | print-release timer cleared before the body is read | FIX |
| R2-11 | 🟢 | routed eligibility inputs weaker than serial (missing baseline demand; uncomputable baseline route) | FIX |

## Round 3 (reviewed at 23e93cc; gate 124/124) — not clean

Every round-2 fix confirmed real and complete; nothing re-opened.

| id | sev | finding | decision |
|---|---|---|---|
| R3-1 | 🟡 | `RUNNER_VERSION` not bumped after the runner started emitting `sweep`; the artifact is never version-checked, so a stale `replay.mjs` records every /4 freeze as `mismatch` | FIX: `axiom-replay/2`, runner reports its version, 503 on a mismatched artifact |
| R3-2 | 🟡 | Trial amendments: `amended_by` optional; authority and threshold fields amendable after data with no mark | FIX: require `amended_by`; amendments to approver/stopper/custodian/threshold/baseline/method after an observation or verdict are flagged "amended after data" everywhere they are shown (refuse threshold/method after a verdict) |
| R3-3 | 🟢 | amendment order differs between consumers | FIX: `ORDER BY rowid` everywhere |
| R3-4 | 🟢 | preview refreshes `updated_at` and revives a stale claim | FIX |
| R3-5 | 🟢 | preview envelope refetches every second under clock skew | FIX: lifetime from `expires_at - issued_at`, backoff |
| R3-6 | 🟢 | `fetchOutwardEnvelope` has no timeout | FIX |
| R3-7 | 🟢 | replay drops `verification.policy_version` | FIX |
| R3-8 | 🟢 | routed tie hides a shift between rejected and held | FIX: state it in the reason |
| R3-9 | 🟢 | stale "written, not yet run" comment | FIX |

Round 3 fixes landed (runner `axiom-replay/2` with artifact version check; amendments require `amended_by`, carry `after_data` (migration 029), threshold/method refused after a verdict). Accepted risk: R3-8 changes `verdict_reason` text for routed ties with shifted cases; a routed run frozen before this change with such a tie would replay as a mismatch (routed runs exist only since W2a on this branch). Correction from round 4 (R4-1): a recheck *can* rewrite a verified run's status (missing artifact → `historical_unverified`, or a mismatch); queued as a fix below.

## Round 4 (reviewed at 47fb74e) — CLEAN (1 of 2)

All round-3 fixes confirmed; policy /2–/4 and runner /1–/2 compatibility, migration 029 atomicity and the outward paths checked clean. Nits only, all accepted as FIX in the next batch:

| id | sev | finding |
|---|---|---|
| R4-1 | 🟢 | recheck writes `historical_unverified`/mismatch over a verified run; missing artifact should be 503 with no write |
| R4-2 | 🟢 | outcome-pattern redaction omits `amended_by`, `recorded_by`, `reviewer` |
| R4-3 | 🟢 | 029 backfill compares timestamps in two string formats |
| R4-4 | 🟢 | routed tie sentence names measures that were not compared (digested — fix before routed runs are widely stored) |
| R4-5 | 🟢 | preview blanks on each refresh; refresh without a margin |
| R4-6 | 🟢 | `readComparedBaseline` has no timeout |
| R4-7 | 🟢 | artifact check trusts a hand-bumped version string; add a bundle hash or an output-keys test |

## Round 5 (reviewed at 54e81c5) — not clean; cap reached

Cap decision (automatic workflow, user instruction "make sure every job done right"): continue past the cap. Fix batch = R4-1..R4-7 + R5-1..R5-11, then confirmation rounds until two consecutive clean rounds.

| id | sev | finding | decision |
|---|---|---|---|
| R5-1 | 🟡 | import row locators count records, not physical lines; reopen shows the wrong line after a multi-line quoted field | FIX: physical line via `reader.line_num` + record ordinal; multiline fixture + reopen assertion |
| R5-2 | 🟡 | a file with zero eligible rows (the DATA-1 acceptance fixture `1.9`, `abc`) is a 422 instead of a preview with two explained issues | FIX: preview returns imported 0 with problems; commit refuses a zero-eligible cohort |
| R5-3 | 🟡 | trial PATCH accepts `reviewer` and stamps `reviewed_at`, bypassing the independence check | FIX: reviewer fields only via the review endpoint |
| R5-4 | 🟢 | preview `open_cases`/`exception_cases` capped at 40 | FIX |
| R5-5 | 🟢 | no sign policy for price | FIX: quarantine negative price with a named reason |
| R5-6 | 🟢 | ragged rows silently truncated | FIX: `extra_columns` quarantine |
| R5-7 | 🟢 | naive timestamps use local `.timestamp()` (pre-1970 OSError on Windows) | FIX: treat naive as UTC for ordering |
| R5-8 | 🟢 | stage GET/DELETE don't check blueprint ownership | FIX |
| R5-9 | 🟢 | routed old route is pinned `baselineSeconds`, not the baseline snapshot | FIX: state the pin on screen and in the run record; warn when they differ |
| R5-10 | 🟢 | trial can be preregistered on a non-verified run | FIX: show the run's status on the trial |
| R5-11 | 🟢 | same-request amendments not flagged after data | FIX |

## Round 6 (reviewed at 029940a) — not clean

All R4/R5 fixes confirmed except R5-1 for stored legacy events. New findings concentrate in the import pipeline (W1b / DATA-1..3).

| id | sev | finding | decision |
|---|---|---|---|
| R6-1 (re-opens R5-1) | 🟡 | events stored before 031 have NULL line ranges; the promised "record count, not line" caveat is not rendered | FIX: backfill on read from the stored source (re-run `read_csv`, match by ordinal); otherwise show the caveat |
| R6-2 | 🟡 | event order uses raw timestamp text (`ORDER BY recorded_at`, string `row_locator`); non-ISO formats order wrongly while marked `known` | FIX: store a normalized UTC instant and order by it, then rowid |
| R6-3 | 🟡 | lone-`\r` files and >128 KB fields raise `csv.Error` → 500 | FIX: map to `CsvProblem` (422) with a named cause; normalize lone `\r` |
| R6-4 | 🟢 | BOM before a quoted first header breaks the mapping | FIX: strip a leading BOM before parsing |
| R6-5 | 🟢 | accepted-risk note does not cover runner /3 | FIX: extend the note; report "frozen under an earlier runner" instead of `mismatch` for routed runs below /3 |
| R6-6 | 🟢 | recheck history race; history stores the evidence label | FIX: conditional UPDATE; store `verification_status` |

Round 6 fixes landed (schema 32, runner unchanged at `axiom-replay/3`). All six confirmed against the code; none contested.

- R6-1: `trace_for_case` recovers the physical lines of an event stored before 031 by re-running `read_csv` over the immutable stored source and matching the record by ordinal (the old `line N` meant record N-1), accepting the match only when the record names the same case key (and the same raw timestamp cell). The range is persisted on first open. An event that cannot be matched says `line_basis: record_count`, and the reopen panel renders "record count, not a line number".
- R6-2: migration 032 adds `case_events.recorded_instant` (whole microseconds since the epoch, UTC; a naive value is placed on the UTC axis as before). Traces and sequence edges order by it, then record ordinal, then rowid. An older event's instant is recomputed on read from its raw cell and the mapping stored on its import.
- R6-3 / R6-4: `csv.Error` (oversized cell, NUL) is a `CsvProblem` (422 `invalid_import`) naming the cause and line; a lone `\r` is read as a line break and the web counts lines the same way; one leading U+FEFF is dropped before parsing (web `columnsOf` reads a quoted header and a BOM the same way).
- R6-5: a recheck of a run whose recorded runner is older than the current one, whose only differing semantic keys are ones a later runner changed (`replay.RUNNER_VALUE_CHANGES`; for /3 on routed runs: `comparison`, `verdict_reason`), returns `recheck.outcome = frozen_under_earlier_runner` with the differing keys. The stored status and history are left as recorded, and nothing is written. Any other differing key is still a `mismatch`. Accepted-risk note extended: a routed run frozen under runner /2 or earlier replays as "frozen under an earlier runner", not `mismatch`, but a genuine change confined to `comparison` or `verdict_reason` in such a run cannot be told apart from the /3 change, so those two keys are not independently re-verified for runs below /3.
- R6-6: the recheck UPDATE is a compare-and-swap on the status and evidence it read; a lost race re-reads, rebuilds the history from the fresh row and retries once, then 409 `recheck_conflict`. History entries carry the run's `verification_status` (the evidence label that used to leak, e.g. `unavailable`, is kept as `evidence_status`).

Self-audit of the import pipeline (DATA-1..3) found two further defects, both fixed: (a) a ragged record (an unquoted delimiter shifted its cells) was quarantined but still produced an event under a fragment of its case key and activity, which also fed sequence edges; it now produces no event; (b) a case read across several imports reported the first event's ordering rather than the least certain, and the reopen panel read every event against the first event's source file; both now read per import.


## Round 7 (reviewed at 28720ad) — CLEAN (1 of 2)

All R6 fixes confirmed; fresh scan of llm/actions, trial controls, loop, routed money, sweep, historical run and envelope found nothing demonstrable. Nits (accepted as FIX in a later batch): R7-1 unpriced failed call labelled "settled"; R7-2 Gemini post-response failure drops usage; R7-3 sweep range above the domain max yields no points; R7-4 `dominance` compares cents as Number; R7-5 `variableCents` "0" when unknown (consumers gate correctly); R7-6 legacy/new tie order changes after backfill; R7-7 backfill tests lack blank records. Known: unscoped `POST /case-events/{id}/objects`.
