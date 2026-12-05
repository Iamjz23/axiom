# The ticket said 128; the arithmetic says 40

M6.2's VERIFY clause reads:

> The library's five-visit day with four paid completions returns 128 after the specified costs.

**It does not, and it cannot.** This note records how that was established, so that nobody later
"fixes" the model to agree with the ticket.

## What was searched

The literal `128` appears exactly once in the project: in that VERIFY line. Checked and found
absent from:

- `evals/cases/accounting/source_pack.json` — every scenario, every figure
- `data/library/` — 109 records, all seed and reference material
- `AXIOM_Product_Vision_and_Architecture.md` and `AXIOM_Project_Scope.md`
- the engineering plan outside the ticket text itself

There is no "five-visit day" anywhere else either. The phrase is unique to the clause, which means
the clause is describing a fixture that was never written down.

## What the declared economics actually give

The fixture (`VISIT-DAY.five-visit`) takes its per-completion figures verbatim from A-WEEK, the
scenario the Accounting packet already carries, because inventing new ones would be worse:

| line | arithmetic | CAD |
| --- | --- | --- |
| fee revenue | 4 × 36.00 | 144.00 |
| nonlabor | 4 × 5.00 | 20.00 |
| desk labor | 4 × (12 min = 0.2 h) × 30.00 | 24.00 |
| rework | no rescue declared | 0.00 |
| fixed | 300.00/week ÷ 5 operating days | 60.00 |
| **net** | 144.00 − 104.00 | **40.00** |

Verified twice: once by hand, and once by reading the model's own `both_statements`.

## What would reach 128

Holding every other figure as declared, the fee per completion would have to be **58.00**
(4 × 58.00 − 104.00 = 128.00). No document states 58.00, and choosing it would be fitting the
answer.

## The guard that stops the next person fitting it

`test_the_five_visit_day_is_computed_not_fitted` pins the day's revenue to `DAY_REVENUE`, a module
constant of 4 × 36.00 = 144.00 — **not** to whatever the fixture file says. Proven by doing the
tempting thing: setting the fixture's fee to 58.00 and its expected net to 128.00 makes the model
return exactly 128.00 CAD, and the test still fails on

```
assert lines["fee_revenue"] == Decimal(DAY_REVENUE)
```

Fitting the input cannot make it pass, because the expectation does not live in the fitted file.

## What is unresolved, and by whom

Either the ticket's 128 is wrong, or a real five-visit example exists outside this repository with
inputs nobody has supplied. **That is a human's call, not a model's**, and the honest state is
recorded rather than papered over: the fixture computes 40.00, the ticket claims 128, and the
58.00 fee is published so the discrepancy can be adjudicated instead of hunted.

The general lesson, which applies to every later ticket: a VERIFY line that states a number without
its inputs is a claim to be checked, not a target to be hit. Two of the numbers in this project's
own tickets (`128` here, and the "$128" I pre-flagged before dispatch) turned out to be
underivable. The rest — the −5/+10/+250 batch gate, AC-04's 78/104/−30 — reproduce exactly, which
is how we know the difference is in the ticket text and not in the arithmetic.
