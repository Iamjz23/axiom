# EGM review loop — final record (2026-12-10)

Two fresh-context Goldfish rounds plus a drift audit, run against the completed
tree. The loop did not need a fifth round: every finding was fixed, the fixes were
re-tested, and the final gate and mutation receipts were regenerated on the tree
that carries them.

## Round 1 — 2 reviewers, 14 findings (5 Major, 9 Minor)

- **Spec axis (7):** drill restored checks read the upgraded copy; sealed
  exclusion was industry-only and vacuous for topic-only cases; the paired
  receipt had an empty packet allowlist; Work-layer denominator and pool fallback
  were thin; conflict detection had no negative control; M2 evidence named the
  removed unscoped route.
- **Bug axis (7):** drill checks could pass on a blank restored copy; denial
  phrasings outside the regex moved ownership; Compare's per-pool label still
  printed a lower bound; a max-length derived question exceeded 1,000 chars;
  same-source quotes were called a version conflict; an undefined resourceId
  matched an unrelated pool; identical purchases ranked twice.

Every finding was fixed with a regression. The receipts were **not** treated as
final after those source changes.

## Round 2 — 2 reviewers, 13 findings (2 Major, 11 Minor)

- **Major:** the drill still compared only four scalars and upgraded-to-restored
  counts, so a migration could rewrite a row and pass; the denial allowlist missed
  *withdrawn*, *denies*, *does not have*, *never had*.
- **Minor:** v3 wording in the release/qualification pages; denominator fallback;
  id-only pool card; same-source/different-version conflict; no non-empty
  allowlist guard; stale dossier counts; receipts named an older tip.

The drill now snapshots **every pre-upgrade row value on its old columns** and
fails if v1 or v13 loses or rewrites one; the authority phrases and the purchase
dedupe are canonical; a lone surrogate is a named 422; the paired script refuses
an empty allowlist; the Work layer mirrors the projector's last-wire and id
fallback and refuses to call register rows an eligible denominator.

## Final receipts

- Gate: `docs/v4/gate-receipt.json` — **CI OK** at `0d934f9`, `dirty=false`,
  499 inputs, digest `5d00756d…`; 36 engine, 719 Python + 21 subtests, 805 web
  unit, 196 journeys; schema 35; p95 17.8 / 17.1 ms.
- Mutation: `docs/v4/mutation-receipt.json` — **236/236** real cases caught,
  three no-op controls not caught, four shards merged with exact coverage, same
  commit `0d934f9`.
- The independent loop verifier's verdict is in
  `docs/v4/reviews/loop-verifier-final.md`.
