# EGM loop R2 — bug review (adversarial)

Tree: `v4-completion` @ cba7353 ("Goldfish round 1"), tip after the round-1 fixes.
Targeted suites:

```
api/.venv/Scripts/python.exe -m pytest api/tests/test_drills.py \
  api/tests/test_friction_records.py api/tests/test_source_context.py \
  api/tests/test_evaluation_corpus.py -q          # 34 passed
web/node_modules/.bin/vitest run \
  tests/unit/mechanisms.test.ts tests/unit/compare.test.ts \
  tests/unit/layers.test.ts                       # 44 passed
```

Probes were throwaway temp files and one untracked Vitest file
(`web/tests/unit/zzz-r2-probe.test.ts`), all removed afterwards.

## R1 findings: verified against the current code

| R1 | Status | Evidence |
| --- | --- | --- |
| 1. Blank restored copy passes the drill | **fixed** | `drills.run_all` normal: `passed=True`; monkeypatching the restored report's `quote_present=False`, `field_observation=None`, `drill_score=None` now gives `passed=False` and the three checks `False/False/False`. Changing the restored field-log observation or deleting the restored drill attempt fails the matching check. |
| 2. Denial phrasings move ownership | **partly fixed; defect 1 below remains** | `denied`, `lacks`, `not granted`, `revoked` now return `ok=false / rule="ownership_not_permitted"`. The denial allowlist still misses `withdrawn` (which R1 itself named) and several common denials. |
| 3. Per-pool used prints a floor | **fixed in the compare row; defect 2 below remains** | With `print.activeSeconds` removed, `side.pools` is `[{used:"unknown", usedMinutes:null, state:"unknown"}]` and the "Minutes — operator" row reads `unknown`. `side.poolLoads` still carries the floor and the counterfactual card prints it. |
| 4. Max task/case derived question 422s | **fixed** | POST `task="t"*500`, `case_ref="c"*500`, purchase without `question`: 201, derived question length 824, longest alternative field 741. Direct store call with `task`/`case` 1000 each: 201, question 824. 500-char emoji/accented input: 201. |
| 5. Same-source quotes flagged as conflict | **fixed** | `fixtures._conflicting_quotes` returns `None` for two spans with `source_id="src-1"`; two different source ids still return the conflicting pair. |
| 6. Undefined resourceId matches unrelated pool | **fixed for the R1 repro; defect 3 below remains** | Process without `resourceId` plus an unrelated constraint now renders `pool pool not recorded`. The new wire preference introduces the resolution defect below. |
| 7. Duplicate purchases rank twice | **fixed for exact duplicates; defect 4 below remains** | Identical purchase objects (also 20 copies) now yield one `information_purchases` row at rank 1. Order-only variants still rank twice. |

## Defects

### 1. Major — a denied grant still moves ownership when the denial uses another verb

`web/src/domain/mechanisms.ts:270-271` (the `AUTHORITY_DENIALS` allowlist),
consumed at `web/src/domain/mechanisms.ts:303-304`.

R1's fix added `denied|lacks|revoked|not granted|without ... authority` but
omitted `withdrawn`, which the R1 report named explicitly, and it remains an
allowlist: any denial not spelled with one of the listed stems passes the grant
test.

Repro (AP seed, one claim attached to `ap-release`, as in
`web/tests/unit/mechanisms.test.ts:338`):

```ts
const nodes = [...ap.nodes, {
  id: "test-claim", type: "card", position: { x: 0, y: 0 },
  data: { family: "evidence", review: "supported", subject: "release authority",
          direction: "denies release authority",
          quote: "The AP clerk's release authority was withdrawn." },
}];
previewMechanism(nodes, ap.edgesWithAttach, "change_ownership")
  -> applicability.ok === true, rule === null
```

Same result for `"The AP clerk does not have release authority."`,
`"... never had release authority."`, `"... denies release authority."` and
`"... is no longer authorised to release."`. The four R1 phrasings return
`ok=false`. The preview then moves the release to a role the evidence says
lacks authority.

Cheapest fix: add the missing stems (`withdraw\w*|denies|does not have|never
had|no longer`) to `AUTHORITY_DENIALS`, or (better, and what R1 recommended)
require an affirmative grant (`may|can|is authori[sz]ed to release`,
`has ... release authority`) instead of "mentions authority + release and no
listed denial". The allowlist approach also over-blocks grants that mention a
denial elsewhere ("may release; the old rule was revoked"), so the affirmative
form removes both failure modes.

### 2. Minor — the counterfactual card still prints a lower-bound load as measured

`web/src/domain/compare.ts:528-540` (`poolLoads` still uses
`pool.usedTicks ?? pool.minimumTicks`), printed by
`web/src/domain/counterfactualCard.ts:567` (`binding.usedMinutes ?? "unknown"`).

The R1 fix changed `side.pools.used` but left `side.poolLoads.usedMinutes`
derived from the floor. With the seed graph's `print.activeSeconds` removed:

```
side.pools    -> [{ id:"operator", state:"unknown", used:"unknown", usedMinutes:null }]
side.poolLoads-> [{ id:"operator", usedMinutes:0, availableMinutes:100, state:"unknown" }]
buildCounterfactual(...).decisivePoolText
              -> "operator · unknown · 0 of 100 min"
```

The same floor appears as a non-zero number when a known step shares the pool
with the incomplete one. The compare table is correct; the counterfactual panel
is not, and `exceeds` is also computed from the floor.

Cheapest fix: `usedMinutes: pool.usedTicks == null ? null : Number(pool.usedTicks) / 600_000`,
and keep the floor only for the "does the floor already exceed capacity" test
(the engine already reports that pool as `blocked`), or drop the extra
comparison entirely since `state === "blocked"` carries it.

### 3. Minor — the work-layer contract names a pool the projection does not use

`web/src/domain/layers.ts:278-293`; the engine's own rule is
`web/src/domain/project.ts:100-106`.

The new code takes the first `uses_resource` edge into the process. A process
can acquire more than one pool wire: the editor permits two different
capacity cards to wire the same process (`web/src/domain/connections.ts:204-211`
only checks the families; the duplicate check is for an identical source), the
server's graph validation has no one-wire rule either
(`api/axiom/graph.py:44,496-501`), and `projectGraph` accepts it with no
diagnostics. With a process that has no `resourceId` and wires `a -> p` then
`b -> p`:

```
layerContract("work", ...) -> "... pool Pool A (100 available) ..."
projectGraph(...).scenario.steps[0].resourceId -> "b"
projectGraph(...).result.requested.pools -> a:{usedTicks:"0"}, b:{usedTicks:"36000000"}
```

Reversing the edge array makes the contract name Pool B while the engine still
uses the last wire — the contract tracks array order, the engine's `Map.set`
is last-wins. The inspector therefore states a pool that supplies no minutes,
and the pool it names changes if the edges are re-ordered.

Cheapest fix: resolve the pool exactly as `project.ts` does — consider only
`uses_resource` edges whose source is a `constraint`, take the last one
(engine's last-wins); when more than one valid wire exists, say the pool is
ambiguous rather than naming one.

### 4. Minor — dedupe is order-sensitive, so the same purchase still ranks twice

`api/axiom/store.py:4613-4622`; the key is `json.dumps(item.to_dict(), sort_keys=True)`
at `api/axiom/store.py:4617`.

`InformationPurchase.to_dict()` serialises `candidate_outcomes` in list order
(`api/axiom/friction.py:167-184`), and the expected value is order-independent
(`friction.py:159-165`). Two purchases identical except for the order of the
outcome rows are the same information purchase, but the key differs.

Repro: POST one record whose `purchases` are `same` and `{...same,
candidate_outcomes: [...same.candidate_outcomes].reverse()}`:

```
201; information_purchases -> 2 rows, questions
["Which field is missing?", "Which field is missing?"], ranks [1, 2]
```

Exact duplicate objects now collapse to one row; this order-only variant does
not.

Cheapest fix: canonicalise the key, e.g. sort outcomes by
`(outcome, probability_bps, decision_swing_cents)` before `json.dumps`, or key
on `(question, answerer, evidence_cost_minutes, loaded_rate_cents_per_hour,
tuple(sorted(outcomes)), next_action)`.

### 5. Minor — a lone surrogate in a friction field returns 500, not 422

Validation: `api/axiom/friction.py:35-40` (`_text`). Insert:
`api/axiom/store.py:4708-4728`. Wire schema: `api/axiom/friction_api.py:68-101`.

The route and `_text` check emptiness/length but not surrogate code points;
SQLite's UTF-8 encoder then raises `UnicodeEncodeError`, which is not mapped
to an `ApiProblem`.

Repro (raw body, because httpx refuses to encode the escape client-side):

```python
body["task"] = "\ud800x"          # JSON string, ASCII bytes
client.post(url, content=json.dumps(body).encode("ascii"),
            headers={"content-type": "application/json"})
-> 500 "Internal Server Error"
```

The same happens for `permitted_by`, `actor`, and a purchase `question`
(the traceback names `sqlite3`/UTF-8, position in the stored text). A
schema-valid request should be a 422, not a server error.

Cheapest fix: reject surrogate code points in `_text` (and the other
user-text validators) with `FrictionError`, so the store's existing
`_friction_refusal` maps it to 422; or normalise/replace them at the route
validator.

## Count

**Major 1 · Minor 4 (5 total).**

No defect found in the round-1 restore checks, the clipped derived question, or
the same-source conflict test at the reported surfaces. The remaining issues are
one missed denial stem in the authority allowlist, one floor still printed as a
measured load, the new wire-preference disagreeing with the projection, an
order-sensitive purchase key, and an input-hardening 500 on the friction route.
