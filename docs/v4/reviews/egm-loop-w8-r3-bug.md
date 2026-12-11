# EGM loop over W8, round 3: bug report

Scope: `git diff e661f3f..HEAD`, attention to R2 (`f7f3da3`). Settled findings from r1/r2 and the
listed accepted limits are not re-raised. Every finding below was reproduced with a throwaway
script under `%TEMP%` (no repo file touched).

Checked and found sound: `ui_input_digest()` equals the digest in `docs/v4/restore-drill-ui.json`
(`ui_close_recorded` -> recorded True, bound True; `__pycache__`/`.pyc` skipped);
`record_before` `no_row` / `not_present_in_schema` split; `findQuoteSpans` code-point offsets and
overlapping matches agree with `grounding.locate_quote`; the skeptical-buyer pass now needs a
demand-topic quote.

## 1. 🟡 Major: `as_of` trial report changes when a measurement is amended later

`api/axiom/proof.py:562-581` (`standing_reviews`), `api/axiom/field.py:2227` (`_trial_counts`).

R2 states a back-dated or later entry "never changes an earlier report". The review rows are cut
by `recorded_at`, but the subjects they attach to come from `current_subjects(connection,
trial_id)` with no date, i.e. today's current measurement revisions. A measurement corrected after
`as_of` replaces the reviewed revision, so reviews on the old revision drop out of the earlier
report.

Repro (`%TEMP%\r3d.py`: live trial and measurement, independent review, then trial and review
back-dated to January in a throwaway copy with triggers dropped, then a normal later correction
via `record_measurement(supersedes_id=...)`):

```
as_of 2026-01-10 before the amendment: independently_reviewed_inconclusive 1, reviewed_over_eligible "1 of 1"
as_of 2026-01-10 after  the amendment: independently_reviewed_inconclusive 0, reviewed_over_eligible "0 of 1"
```

The same date reports a different number depending on when it is read, which is the property the
R2 fix claims. This is wrong in the historical denominator (UX-12), not just the gate state that
the docstring already discloses.

Fix: for `as_of`, take the subjects as they stood then: measurements with
`substr(created_at,1,10) <= as_of` not superseded by a measurement also created on or before
`as_of` (same for observations), instead of `current_subjects`. Add a test with a back-dated
trial and a later correction.

## 2. 🟡 Major: negation window ignores sentence boundaries, so valid demand quotes are denied (introduced by R2's wider negator set)

`api/axiom/scrutiny.py:56-63` (`_NEGATORS`, `_NEGATION_WINDOW`), `_negated` (line ~66), used by
`quote_topics` (single cues and phrases). `_WORD` strips punctuation, so a negator in the previous
sentence sits inside the 3-word window. R2 added `nobody`, `nothing`, `zero`, `lack`, `fewer`,
which are common sentence openers and make this reachable.

Repro (`%TEMP%\r3c.py`, claim topic `demand`, and a skeptical-buyer scenario with that excerpt as
`willingness_to_buy`):

```
"Nobody objected. Customers will pay $40 a month."  -> topics ['cash']; audit: unsupported;
        stress: open_question "the attached passage is not about willingness to buy"
"Nobody left. They would buy it again."             -> topics []; audit unsupported; stress open_question
"There was no pushback. Demand is strong."          -> topics []; audit unsupported; stress open_question
"I can't wait. Demand is up." / "Zero complaints; demand is rising." -> []
```

Effect: a real sourced willingness-to-buy quote is reported as not about demand, so the stress
suite keeps an open question and an obstacle, and Audit lists a supported claim as unsupported with
a "cite a source about demand" correction. It fails closed, but the user is shown a wrong verdict
on valid evidence, and the new skeptical-buyer gate makes it consequential. This is distinct from
the accepted lexicon limits (those are missed negations; this is a false denial).

Fix: split `squashed` on sentence punctuation (`. ! ? ; :` and newline) before windowing, i.e.
tokenise per sentence and only look back within the sentence. Add tests for the cases above.

## 3. 🟢 Nit: client length check counts UTF-16 units, server counts code points

`web/src/domain/reanchor.ts` `quoteLengthRefusal` (`quote.trim().length < QUOTE_MIN_CHARS`) vs
`api/axiom/grounding.py:11` (`len(quote.strip()) < 8`). A quote of four emoji: JS `trim().length`
= 8, `Array.from` = 4; the client passes it on and `locate_quote` returns `('missing', None)`, so
the user gets the generic "could not be located" message rather than the length message. Fix: use
`Array.from(quote.trim()).length` for the minimum.

## 4. 🟢 Nit: tests that pin as_of to a fixed future date

R2 switched many field tests from `"2026-12-20"` to `"2099-12-31"` because records carry the real
entry date; the switch is correct, but nothing exercises a past `as_of` against entry-dated
records except the single trial test (`test_trials_are_counted_as_of_the_report_date`). Finding 1
shows that gap is real. Covered by the test proposed in 1.
