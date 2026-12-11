# EGM loop W8 r1 - adversarial bug axis

Target: `git diff e661f3f..HEAD` (W8a-W8h), branch v4-completion. Repro scripts live outside the repo (scratchpad r1.py, r2.py). Targeted pytest run (evidence_manifest, cash_event_period, protocol_practice, friction_records, gate_source, paired, import_projection) passes, so the findings below are behaviours the tests do not cover.

## Findings

### 1. 🟡 Major - an absent `evidence_manifest` freezes as `verified` with no evidence check
- `api/axiom/store.py:1515` (`_resolve_evidence`, kind `absent` returns `{"status": "not_supplied"}`); the only demotion is `store.py:~1866` (legacy) and `_plan_recheck` ~2132 (UNVERIFIED_LEGACY).
- Repro (r1.py, real HTTP routes via the test `Notebook` helper): fork with an evidence card bound to source v1; add source v2 of the same `source_key`.
  - `preview([])` -> 409 `evidence_stale` ("source ... is now version 2 ... evidence was version 1").
  - `preview(None)` then `freeze(preview, None)` -> **201, `verification_status: "verified"`, `verification.evidence_manifest == {"status": "not_supplied"}`**.
  Also with a fresh card-bound source: absent manifest -> `verified` (L4 output: `201 verified {'status': 'not_supplied'}`).
- Impact: handbook freeze step 1/3 ("resolve all owned identifiers on the server ... a mismatch refuses verified publication"). The server already knows the boards' evidence cards; omitting the field (any non-UI caller, or any client bug) bypasses the stale check and yields the same "verified" label. The UI always sends a list, so this is only reachable off-UI, but the label's meaning is then caller-controlled. `test_a_freeze_without_a_manifest_says_so` pins this behaviour (asserts only the status record, not the label).
- Fix: treat `absent` as `typed` with `[]` (resolve both boards' cards server-side), or demote absent to `historical_unverified` like legacy, and make `_plan_recheck` not promote `not_supplied`.

### 2. 🟡 Major - `field.denominators(as_of=...)` ignores `as_of` for pilots and cash
- `api/axiom/field.py:2131` `_pilots_and_cash(connection, blueprint_id)` takes no `as_of`; called at ~2268. The docstring (2258) promises "a record entered or dated after it contributes to nothing, so the same date reports the same state whenever it is read". W8f1 made cash event-dated (`occurred_on`), so filtering is now well defined, but it was not added.
- Repro (r2.py): invoice occurred 2027-01-20, receipt 2027-03-28. `denominators(as_of="2026-12-31")`, `"2027-02-01"` and `"2027-12-31"` all return both buckets (`[('2027-01','100000','0'), ('2027-03','0','100000')]`, `pilots.offered == 1`).
- Impact: a back-dated report shows cash and pilot counts that did not exist yet; the report is not reproducible per date, unlike the cohort sections beside it.
- Fix: pass `as_of`; count a cash row only if `occurred_on` (or, for unknown-date rows, created_at) is `<= as_of`, and count pilot chains by the artifact `created_at`/observed date at `as_of`.

### 3. 🟡 Major (design-level) - Audit "supported statement" check accepts incidental vocabulary
- `api/axiom/scrutiny.py:43-60` (`TOPICS`, `quote_topics`, `statement_supported`); reused by the action validator (`actions.py:~1240`), so a provider cannot override it either way.
- Repro (python -c): `statement_supported('demand', 'The customer said the wait is too long.')` -> `(True, ['wait_time','demand'])`; `statement_supported('capacity', 'We are slow on Mondays; the staff is tired.')` -> `(True, ['wait_time','capacity'])`. Words such as "customer", "order", "staff", "slow", "days" make a quote "about" demand/capacity/wait_time regardless of what it asserts.
- Impact: a wait-time complaint is accepted as support for a demand claim, which is the same class of error the handbook example forbids (wait-time quote cannot support a cash claim; the cash case happens to pass because the lexicon is disjoint). Statements are reported supported by a bag-of-words match.
- Fix: require the operator/claim to name the quote span topic explicitly (typed quote subject) or at least ignore generic nouns (customer, order, staff, days) as support, and state in the result that topic match is lexical.

### 4. 🟢 Nit - duplicated constants in `drills.py`
- `api/axiom/drills.py:28-41`: `API_ROOT`, `REPO_ROOT`, `RELEASE_FIXTURES`, `SCHEMA13_FIXTURE`, `SHADOW_RECORD`, `UI_RECORD` each assigned twice (identical values). Delete the second block.

### 5. 🟢 Nit - `paired.compare` silently drops measures for actions outside `actions`
- `api/axiom/paired.py:summarise` adds unknown actions to the table (`if action not in table`), but `compare` iterates only `actions`, so `audit`/`stress`/`teach-defend` measures passed with the default `actions=ACTIONS` vanish from rows and from the "complete" guard instead of being flagged. Callers must remember `SERVED_SKILLS`; make `SERVED_SKILLS` the default or report unknown actions.

## Checked and cleared leads
1. Card-bound source never pinned, superseded -> `evidence_stale`: intended (handbook step 3 "a mismatch refuses verified publication ... states what moved"); the 409 names source, pinned and current version. Not a bug (note: the user can only clear it by rebinding the card, which the message does say "recompute").
2. field_log entry without sha256 never stale-checked: not exploitable. The resolved manifest (including each log's content digest) is hashed into the preview fingerprint and rechecked in the write transaction (`_recheck_evidence`), so a log edited between preview and freeze gives `stale_comparison`/`evidence_stale`. The pin only adds a client cross-check.
3. `evidence_manifest_json` carrying `node_id`/`verdict`/digest of private field logs: no outward serialisation found. grep shows it only in `store.py`, `routes.py`, `decisions.py`, `drills.py`; it is not read by `envelope.py`, `actions.py` provider packets, or the proof/export paths. Returned only on the local decision-run API.
4. Covered as Finding 1 (real).
5. `critical_discrepancy_plan("fee-new-known-zero", "rows")`: the case id exists in `fixtures/release/shadow/recorded.json` and `shadow_cases()` (`"fee-" + variant id`), and `test_drills.py` uses it; no KeyError today. Brittle hard-code only (renaming the fee-variants fixture breaks the drill).
6. Duplicate constants: confirmed, listed as Finding 4.
Also checked without finding a defect: migration 036 (rebuilds keep rows, indexes and triggers; typed columns not invented; FK check before COMMIT) and 037 (NULL `occurred_on` stays NULL, reported as `unknown`; insert triggers enforce the denominator and event-date rules); `imports/projection.py` effective-scope narrowing (envelope and provider-packet paths use it; direct `share_scope` reads remain only in display-only paths such as proof measurement source lists and the drawer); `protocol.save_session` version compare-and-swap; `scrutiny.resolve_decisions` (caller can only lower the revision); `routed.mjs` observed-list validation.
