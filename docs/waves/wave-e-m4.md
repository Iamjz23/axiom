# Wave E — M4 Research and retrieval

Established facts for M4, checked against the tree at `177ecf6` **before** dispatching
any ticket, so later briefs do not re-derive them and do not repeat a collision.

## Migration numbers are already ahead of the handbook

The handbook gives M4.1 `004_sources.sql` and M4.4 `005_search.sql`. Both numbers are
taken and already applied:

| number | file | owner |
| --- | --- | --- |
| 001 | `001_core.sql` | M0 |
| 002 | `002_runs.sql` | M1 |
| 003 | `003_sources.sql` | M2.1 — sources, source_versions, passages, claim_evidence |
| 004 | `004_runs_created_seq.sql` | M3.1 |
| 005 | `005_object_placements.sql` | M3.1 remediation |

So M4.1 gets `006_*` and M4.4 gets `007_*`. Existing migrations are never renumbered:
they have run and are recorded in `schema_migrations`.

## Most of M4.1 already exists

`003_sources.sql` already defines:

- `sources` — identity separate from revisions, with `deleted_at`
- `source_versions` — title, origin, author, digest, rights (4-value CHECK), jurisdiction,
  scope, blob_key, body, synthetic, published_at, captured_at, deleted_at, and
  `UNIQUE (notebook_id, digest)`
- `passages` — locator jsonb, char_start/char_end, body, search_text, `search_vector`
  tsvector with a GIN index, and a uniqueness constraint on the exact span
- `claim_evidence` — claim_id + claim_revision + passage_id + stance
  (`supports` / `contradicts` / `context`)

`research/sources.py` already has `ingest_text`, `section_chunks`, `resolve_passage`,
`verify_citation`, `delete_source`, `digest_of`, `stable_id`. `research/evidence.py`
already has `validate_citations`, `claim_evidence_view`, `explain_absence`, and derives an
`unavailable` status.

`test_m4_2a_attach_packet.py` already proves five things: attaching gives a new notebook
citable passages; attaching twice imports nothing again; an unknown packet is refused
rather than guessed; another account cannot attach or read; attachment needs a mutation
token.

**Therefore M4.1 is a gap-closing ticket, not a build-from-scratch ticket.** What is
genuinely absent is the *lifecycle*: `superseded` is not modelled at all (there is
`deleted_at` and a derived `unavailable`, but no way to say "replaced by revision N on
that date because of Y"), and the "old claim resolves its original quote subject to
current access" path has never been tested after a supersede, a rights revoke, or a
delete.

## "Workspace" means notebook

The handbook says workspace access and "a second workspace". In this codebase rows are
keyed by `notebook_id` and `notebook_access` (001_core.sql) maps user → notebook with
`revoked_at`. So the isolation clause means: a user with no `notebook_access` row must not
be able to **enumerate** a notebook's sources or passages either — not merely fail to open
one ID it guessed.

## M4.4's retrieval is not from scratch either

`research/passage_search.py` already runs PostgreSQL full-text search
(`search_vector @@ websearch_to_tsquery('english', …)` with a rank), and `passages` has
the GIN index. What M4.4 adds is the part that is missing and the part that is dangerous:
workspace / permission / branch / as-of filters applied **before** ranking, bounded graph
traversal, stable passage IDs, match reasons, provenance within a context budget, and an
empty-result route that cannot be mistaken for "no evidence exists".

## The M4.5 library is real and its counts check out

`Downloads/AXIOM Engineering Handoff/seed/` holds the supplied library. Its own manifest
declares, and `reference_cards.json` confirms:

| kind | count |
| --- | --- |
| sources | 57 |
| business_models | 34 |
| decision_practices | 7 |
| countercases | 2 |
| field_studies | 5 |
| industry_benchmarks | 4 |

`evaluation/development_inputs.json` holds exactly **15** items of `{id, input}` — the
"15 acceptance fixtures in the development evaluation namespace" the ticket names. So
M4.5 is well-specified and feasible.

`data/library/` does not exist yet; M4.5 creates it.

**Constraint held throughout:** `evaluation/evaluator_only/` was never opened. The counts
above come from `seed/manifest.json`, `seed/reference_cards.json` and
`evaluation/development_inputs.json`, none of which is the evaluator store.

## Hostile facts M8.4 must handle, found by probing the live config

Checked by reading `config.py` and `auth.py`, not by assuming. These are the things a
deployment rehearsal has to get right, and two of them are wrong by default:

1. **`dev_auth_enabled` defaults to `True`.** `AXIOM_DEV_AUTH` defaults to `"1"`, so a
   deployment that forgets to set it exposes `POST /v1/dev/session`, which mints a session for
   any handle it is given. The guard exists — `dev_sign_in` raises
   `forbidden("development identity fixture is disabled")` when the flag is off — but the
   default is the unsafe side. M8.4 must prove the flag is off in the deployed environment,
   and ideally refuse to boot when `environment != "development"` and dev auth is enabled.
2. **`environment` defaults to `"development"`** and nothing compares it against the auth
   flag. So the two settings can disagree silently.
3. **The session cookie sets `secure=False` unconditionally**
   (`routes_notebooks.py`, `dev_session`). Fine over loopback; wrong the moment the app is
   reached over HTTPS in a rehearsal. It should follow `environment`, and M8.4 should assert
   the deployed cookie carries `Secure`.
4. **CSRF itself is sound.** `verify_csrf` uses `secrets.compare_digest` against the token
   bound to the session row, refusing both a missing and a mismatched token, and **25 mutation
   routes across 7 routers** take `MutationPrincipal`. That is the part that is right, and it
   is worth stating so the rehearsal does not "fix" it.

## What this changes about M8.2

M8.2 is "verify privacy, retention and tenant isolation" — cross-account checks through API,
SSE, search, jobs, export and restore. The tenant boundary it must attack is
`notebook_role(conn, notebook_id, user_id)` filtered on `revoked_at IS NULL`, plus the 25
CSRF-gated mutation routes above. Knowing that count now means the M8.2 brief can demand a
cross-account probe against **every** mutation route rather than a representative sample.

## M4.4 match reasons: resolved, and better than I had recorded

I had this listed as an open doubt — "it declares each term but only existential tests exist, no
test that a *wrong* reason fails." Checked, and the answer is stronger than a test:

`retrieval/search.py` builds `match_terms` from `ts_headline`, which runs **in the select list
of the same statement that does the ranking and the filtering**, with the matched words wrapped
in deliberately improbable markers. `_split_headline` then reads those markers. So a hit
*cannot* claim a term PostgreSQL did not match — there is no code path that constructs the term
list from anything else, and no `term in body.lower()` guess to drift. That is a structural
impossibility rather than an assertion that could be relaxed.

Two details worth keeping:

- `ts_rank_cd(..., 32)` normalises by rank/(rank+1) instead of the default 0, because
  `ts_rank_cd` grows with passage *length* and `section_chunks` (~600 tokens) can differ from an
  importer's own anchors by an order of magnitude inside one notebook. Without it, a long
  passage outranks a short one holding the same terms more densely.
- `ts_headline` sits inside the already-scoped statement, so a revoked passage cannot leak
  through a snippet — the snippet is built from rows the filter already admitted.

`test_m4_4.py` does assert exact equality (`match_reason == "lexical_terms"`,
`"days" in match_terms`), not mere existence. So the doubt was mine, not the code's.

## M6 starting facts, measured before briefing

- `services/api/axiom/simulation/` exists but holds **only `__init__.py`** — M6.1 is a genuine
  build, not a gap-close (unlike M4.1).
- `evals/economics/` **does not exist**; M6.1 and M6.2 both create it.
- M6.1's arithmetic gate is self-consistent — verified by hand before briefing:
  contribution 25−10 = 15; 33×15−500 = **−5**, 34×15−500 = **+10**, 50×15−500 = **+250**;
  break-even 500/15 = 33.33 → first whole unit **34**; unit cost at 50 = (500+50·10)/50 = **20**.
- The Accounting packet's `A-WEEK` scenario yields the real figures M6.2 needs:
  revenue 648, nonlabor 90, desk 3.6 h = 108, rescue 1.6 h = 72, fixed 300 → **78 CAD remaining**;
  the rescue cost that exactly exhausts it is **104 minutes**; at 60 min/rescue the result is
  **−30 CAD**. These match the evaluator keys already on record (AC-04), so the operating model
  can be pinned to the case rather than to invented inputs.

### The one input M6.2 does not have

Its VERIFY says *"the library's five-visit day with four paid completions returns 128"*, but
**that figure appears nowhere else** — not in the repo, not in `source_pack.json`, not in the
vision or scope documents. There are no inputs behind it. The brief must therefore require the
scenario to be **declared as fixture data with its own provenance**, and the 128 derived from
those declared inputs and shown to be consistent — never inputs chosen to hit 128, which would be
fitting the answer rather than computing it.

**Resolved by M6.2, and the 128 does not survive.** The day is now declared in
`evals/economics/operating_cases.jsonl` as `VISIT-DAY.five-visit`, built from A-WEEK's own
per-unit economics (fee 36.00, nonlabor 5.00, 12 min at 30.00/h, 24 min at 45.00/h) with A-WEEK's
300.00/week fixed cost spread over five operating days, four paid completions and no rescues. Read
through the registry it returns **40.00**: 144.00 revenue − 104.00 costs. Reaching the ticket's
128.00 from those inputs requires a fee of **58.00**, which no document states. The fixture was
deliberately fitted to 58.00 as a reversion to prove the test bites: it produced exactly 128.00
and `test_the_five_visit_day_is_computed_not_fitted` failed anyway. So the ticket's figure is
unreproducible from the repository's own numbers and the honest result is 40.00.

## Library catalog completeness: resolved, with one orphan

I had the catalog listed as "unverified — 14-family/11-staged with some families empty". Checked
against the supplier's own manifest rather than against a guess:

| family | expected | shipped |
| --- | --- | --- |
| sources | 57 | **57** |
| business_models | 34 | **34** |
| decision_practices | 7 | **7** |
| countercases | 2 | **2** |
| field_studies | 5 | **5** |
| industry_benchmarks | 4 | **4** |

All six families match `seed/manifest.json` exactly, and 109 records = 52 cards + 57 sources.
Referential integrity is clean once refs are compared **namespaced** (`axiom.library.source/<slug>`,
not the bare slug that `source_ids` uses — comparing the two shapes produces 56 phantom dangling
refs, which is a mistake I made before checking): **0 dangling `source_ids`, 0 dangling inline
`sources`**.

**One genuine orphan:** `axiom.library.source/reorder-policy` (Oracle Inventory reorder-point
method) is imported but cited by **no** card — 56 of 57 sources are cited. This is a fact about
the catalogue, not a defect: the count matches the supplier's manifest and a reference library may
legitimately hold an uncited source. But M7.3 ("expose reusable library and projections") should
know that exposing "the library" surfaces one source no model points at, and decide whether that is
correct or whether the card that should cite it is missing alongside it.

## Status

| ticket | state |
| --- | --- |
| M4.1 | done — lifecycle persisted, old-claim resolution proven, migration is `006` |
| M4.2 | done — six-format import with exact offsets, migration-free (schema was already sufficient) |
| M4.3 | done — grounding, lineage/mirror detection, observation kind, protection; migration is `007` |
| M4.4 | done — scoped lexical + bounded graph retrieval; migration is `008` (access paths only) |
| M4.5 | done — namespaced library import, five-dimension transfer gate, migration-free |
| M4.6 | done — frozen 27-case benchmark; decision `retain_incumbent`, no challenger cleared the bar |
| M4.7 | done — bounded discovery, gaps as first-class results, zero egress measured |
| M5.1 | done — frozen protocol, leakage audit, `blocked_no_sealed_cases` |
| M5.2 | done — operators, frontier items, question-scale dedupe measure |
| M5.3 | done — budgeted execution, two independent fences; migration is `009` |
| M5.4 | done — blind stakeholder challenges |
| M5.5 | done — bounded debate state machine, four rebuttal targets, retained dissent |
| M5.6 | not started |

## Established before M5.6, checked by running the code

Not read from prose — measured, so the M5.6 brief starts from facts rather than assumptions:

- `build_snapshot.ARMS` holds exactly **two** arms, `baseline.chat` and
  `baseline.structured`, and the committed snapshot names the same two. So M5.6's "compare the
  two baselines with stages added individually or cumulatively" is a real matrix.
- The snapshot carries **21 cases** with a registered cutoff of
  `{max_cost_micro_usd: 50000, max_elapsed_seconds: 90, max_provider_calls: 3}`.
- `field_performance(...).state` is **`blocked_no_sealed_cases`** with 0 sealed and 0 fresh
  sealed cases. M5.6 therefore **cannot** produce a field-performance claim, and any arm
  reporting one would be lying. Its honest outcome is a development-case ablation plus an
  explicit "no field claim available" — which is exactly the refusal M5.1 was built for.
- "An inconclusive comparison retains the simpler policy and names the required follow-up
  evidence" is consequently likely to be the correct verdict for more than one stage. M5.6
  must be free to conclude `defer` or `revise`, not steered toward `enable`.

## M4.5 established facts (checked while building)

The library needed no new table: it is a build artefact, not runtime state. A precedent is
read from `data/library/reference_only/corpus.json`, and its identity is a reference derived
from the card's own id, so reimporting cannot renumber a citation. `--check` regenerates the
four artefacts in memory and compares bytes; it is the equivalent of a migration check for a
file that is committed rather than applied.

**`data/library/` is created by this ticket**, as the feasibility note above said it would be.
It holds the seed verbatim (`seed/reference_cards.json`, CRLF, pinned by `SUPPLIED_SHA256`),
the generated `reference_only/corpus.json` and the versioned `manifest.json`. The evaluation
half lives in `evals/library/`: the 15 `{id, input}` fixtures copied byte-for-byte, the
paired `dev_manifest.json`, and `withheld.json`.

**The provenance finding, recorded rather than hidden.** `seed/manifest.json` declares
`original_sha256 = c70d6f75…` for the upstream `AXIOM Research Library.json`. The shipped
seed hashes to `cc2ff9fd…` in its original CRLF form, and no serialisation of the parsed
document — 60+ swept: LF/CRLF, BOM, indent 0–9/None, six separator styles, `ensure_ascii`,
`sort_keys`, four Unicode normalisations, trailing-newline variants — reproduces the declared
value. The seed is a re-serialisation of the upstream original, so the declared digest
describes a file this repository does not hold. The import therefore pins what it actually
consumed (`supplied_sha256`), records the LF form for a checkout-invariant check, records
the canonical document digest, and carries `declared_original_verified: false` with a note
saying why. Asserting the supplier's identity would have been a lie in a manifest whose whole
purpose is to be checkable.

**What the runtime corpus may carry** is a policy, not a filter: `RUNTIME_KEYS` lists every
key a record may hold, records are built key by key from that list, and the seed is validated
against a per-family `allowed` set so an unknown field fails the import instead of flowing
through. The withheld material (mechanism, transfer conditions, probe, stop rule, workflow,
entry point, collection, decision practice text, countercase diagnostic and challenged
models, field-study application and limit, benchmark use) is written to
`evals/library/withheld.json` under `axiom.eval.withheld` — kept, not dropped, because a
reviewer has to be able to see what was hidden in order to judge whether hiding it was right.

**The transfer check is a refusing check.** `reasoning/transfer.py` requires target evidence
for payer, costs, rights, risk and capacity, refuses an `asserted` item as evidence, refuses a
library-origin item outright (`library_is_not_target_evidence`), and names the missing
dimension with the question that would settle it. The conclusion is the *weakest* of the five
dimensions measured on `domain/commands.py`'s own `EPISTEMIC` order, and a claim's status is
`min(claim, that ceiling)` — the precedent is not an operand, so `min` cannot be talked into
an elevation. Control rights are anchored to a verbatim quote of the precedent's own
`source_observation`, and a test fails if the quote stops occurring.

## M4.4 established facts (checked before building)

The handbook names `005_search.sql`; `005` is taken, and so are `006` and `007`, so the
migration is `008_retrieval_scope.sql`. It contains **no new tables and no new columns** —
the schema already held every fact retrieval needs:

| fact retrieval needs | where it already lives |
| --- | --- |
| full-text index | `passages.search_vector` (GIN, 003) |
| workspace permission | `notebook_access.revoked_at` (001) |
| branch ownership of evidence | `claim_evidence.branch_id` (003) |
| supersede time | `source_versions.lifecycle_changed_at` (006) |
| object sequence | `object_versions.committed_seq`, `object_placements.placement_seq` |
| graph edges | `object_versions.data->>'from_node_id' / to_node_id` (001) |

`008` adds only the four access paths those predicates need: the branch filter probes
`claim_evidence (notebook_id, passage_id, branch_id)` (the primary key starts on
`branch_id`, so a probe by passage could not use it), the two edge endpoints get partial
expression indexes (traversal asked a jsonb question of a commit-order table), and the
as-of cut gets a `recorded_at` index. A test asserts the planner actually uses them.

Also established: **forking copies object versions and placements but not
`claim_evidence` rows.** A fork therefore starts with no evidence links of its own. That
is why a scoped search in a fork does not see the parent's citations, and it is asserted in
`test_m4_4.py` rather than left implicit.

## M4.3 established facts (checked before building)

`claim_evidence` already carried `claim_id`, `claim_revision`, `passage_id` and a
three-value `stance`. What it could not say: **whether a link is a source's report or
our own local check** (the epistemic distinction the VERIFY clause names), and
**whether two links are one story republished** (the mirror clause). Neither is
derivable at read time from what was stored, so `007` adds only the facts:

- `source_versions.story_fingerprint` — sha256 over whitespace-collapsed, case-folded
  body. Written once at ingest; compared as a stored value by the lineage report.
  Chosen over `UNIQUE(digest)`, which cannot pair two reflowed captures.
- `source_versions.origin_key` — host+path, normalised. Catches two captures of one URL.
- `source_versions.mirror_of_source_id`/`mirror_of_revision` — an explicit declaration,
  FK-checked, for a harvester that *knows* it followed a syndication link.
- `claim_evidence.observation_kind` + `local_check` — with CHECK constraints that
  `verified_local` requires a check record and `reported` forbids one, so the rule
  survives an application bug.
- `protected_notes` — protection had **no representation anywhere in the product**
  before this ticket (grep for `protected` found only a worker-edit rule); this is the
  minimum that makes "a protected note remains intact" testable.
