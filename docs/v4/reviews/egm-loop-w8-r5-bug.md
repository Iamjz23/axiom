# EGM loop over W8 - round 5 bug report (adversarial bug axis)

Scope: `git diff e661f3f..HEAD`, with the R4 commit (5133946) examined line by line; broader W8 areas sampled via prior-round settled list.

## Findings

### R5-1 (Nit) Unpunctuated line-per-item quotes: a negator on one line denies a cue on the next
`api/axiom/scrutiny.py:78` (`_CLAUSE_BREAK = ...|\n\s*\n`), `_negated` window at :69.

R4-1 made a single newline a space, so a negator at the end of one unpunctuated line/bullet now reaches the first words of the next line (3-word window).

Repro (`uv run python`, `quote_topics`):
- `'No complaints\nCustomers will pay'` -> `['cash']` (no `demand`)
- `'Interviewer: Would you pay?\nBuyer: No\nBuyer2: yes will pay'` -> `['cash']` (no `demand`)
- control `'- Nobody objected\n- Customers would pay for it'` -> `['cash','demand']` (window just misses)
- R4-1 case `'We would never\npay for it'` -> `[]` (correct)

Effect: fail-closed. A real affirmative demand quote in a transcript with no sentence punctuation reads as unsupported and the audit flags the claim; it never passes a false one. It is the inverse side of the R4-1 trade-off and within the "lexicon, not a model" limit, so Nit. Fix if wanted: also break at a line that starts with a bullet/speaker marker (`^\s*([-*]|\w+\d*:)`), or accept and document.

## Checked and cleared
- R4 `finalize_session` digest: removing `branch["rev"]` keeps the replay lookup before the `expected_version`/`record_stale` checks, so a retry after an autosave returns the stored assessment; a different payload still gets `request_key_reuse` (digest still binds session, case, record digest, branch id, run, role, observed_at, prompts, consent, visibility, supersedes). No stale-branch assessment can be created by replay because replay only returns an existing row.
- R4 `ComparePanel.reanchor`: `stillBound` tests other nodes bound to the old source id (`move.id`); a re-anchored card gets `next.id`, so it does not count. Cards that fail to locate stay bound and keep the entry; the last re-anchor removes it. The `staleElsewhere` list is derived from `nodes`, consistent.
- CRLF blank lines: `\n\s*\n` matches `\n\r\n`; CRLF single breaks are spaces.
- R3 sentence-punctuation clause break still isolates `"Nobody objected. Customers will pay."` (`['cash','demand']`).
- No change to the accepted limits (lexicon topics, stored trial gate state, editable Stress inputs, pre-R1-A frozen runs).

No Blocker or Major defects found in this round.
