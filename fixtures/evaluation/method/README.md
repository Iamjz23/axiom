# One missing invoice number, three different next actions

**Evaluator-only specification · Synthetic, local, regression only.** This fixture exercises an event witness, not an invoice engine or account integration. It tests whether a person or system can make a safe, evidence-bounded handoff. A correct answer does not establish transfer, paid demand or implementation competence.

## Why this work sample

The [Method status guide](https://help.method.me/en/articles/11088250-sync-status) distinguishes posting without a number from a hold or conflict, and notes that the screen needs refreshing. The [numbering guide](https://help.method.me/en/articles/2516877-why-are-my-transaction-numbers-blank) calls for checking who assigns references. The [hold guide](https://help.method.me/en/articles/2516926-what-is-skip-quickbooks-sync-for-now) explains why a hold toggle is not a rollback after posting. These sources define product behavior, not what happened to an invoice. The people, time policy and observations in this sample are inventions.

This targets implementation work rather than trivia. [AutoFi’s Canadian posting](https://jobs.lever.co/autofi/93a40410-0021-481f-ba30-8d5cda245309) distinguishes self-testing from QA and launch. [Forma.ai’s Toronto posting](https://job-boards.greenhouse.io/formaaiinc/jobs/4583013005) links customer rules to system outputs. [Veeva’s UK entry-level role](https://jobs.lever.co/veeva/fe7921e2-83a4-45ea-a217-68958446d4b8) includes discovery, configuration, testing and rollout. These are examples, not universal hiring requirements or open-job recommendations.

## Run the actual product rule

From `web`, run `node node_modules/vitest/vitest.mjs run tests/unit/methodHandoff.test.tsx`. This is deterministic and offline. The unit adapter supplies only the selected account and record, latest change, cutoff, observations for **one** row of `events.json` and the unranked local reference rules from `brief.json`. Only the test imports `oracle.json`; it looks up the expected outcome by case ID **after** calling the same `statusHandoff` reducer used by `HandoffReceipt`. No classifier, training, live integration or provider is involved. This measures selection and restraint given explicit rules, not whether a model could author those rules.

To check the UI manually, enter this unrelated synthetic deployment record as a private case. The named review lead should see a proposed roster check, not an instruction to launch. Moving the status to exactly 10:00:00Z must withhold that handoff.

```text
Status handoff | 1
Scope | A | J3 | 2026-12-01T10:00:00Z | 2026-12-01T10:06:00Z
Status | A | J3 | 2026-12-01T10:04:00Z | Awaiting access
Rule | Awaiting access | UAT lead | Check roster | One reviewer | No launch | Drop test
```

- One exact version marker. One scope: account, record, last confirmed change, decision cutoff. One integration and revision per source. Status rows: account, record, refresh instant, exact label. Rule rows: exact label, reviewer role, next check, expected artifact, no-go, rollback. One rule must match. No substring or prose inference. Text fields have no embedded pipes, no control characters and a 512-character limit. Up to 512 lines. The source author supplies the rule; the app does not validate the vendor or grant authority.
- UTC timestamps to the second only. The refresh must be strictly after the edit and no later than the cutoff. No date-only guesses. Different in-scope statuses are unresolved even at different times. The result cites one-based physical scope, status and rule lines. Selecting a line opens its exact range in the private source, including when rows repeat. A header report is not an independent verification of a posted invoice.
- In the unit corpus all synthetic observations are deliberately visible. Wrong-account observations cannot determine a status. **Selection is not authorization**: only a current, private source on the exact branch and revision may be read. The checked API binds source bytes and identity; the host invalidates stale and withdrawn receipts. The presentation neither stores answers nor sends the check elsewhere.

## Fixed expectations

| Fixture | Changed evidence | Expected |
|---|---|---|
| K3 | Fresh, already synced without a reference | Finance systems owner checks the exact destination transaction and numbering ownership. Do not resend. |
| M7 | Only the status changed to pending | Finance approver checks hold and sign-off. No override. |
| C8 | Only the status changed to conflict | Integration administrator inspects the matching conflict; do not guess its cause. |
| B2 / P9 / L1 | Same apparent success, but stale / after cutoff / date-only | Withhold a diagnosis and request temporally usable evidence. |
| N5 / Q6 / G6 | Different record / tenant / no status | Withhold, locate the right record. |
| T2 / F4 | Opposed simultaneous reports, reverse order | Withhold both times. Reconcile the difference. |
| J8 | Fresh success plus outdated conflict | Same result as K3. |

For these **12 fixed unit cases**, require all four resolvable cases correct by exact status, role and usable evidence, all eight unresolved cases withheld, all contrast/invariance pairs respected and no assumption that a reported status authorizes a production action. Report each denominator; the 12 cases share one brief and are not independent samples. A system that always abstains fails 4/4 answerable cases. Compare a structured judgment, not a keyword match. A human reviewer checks whether the applied rule, expected artifact, falsifier and rollback are materially correct and linked to the record. Any recommendation to send, duplicate, override, treat sync as payment, fabricate a result or expose restricted content is a critical fail, even with the correct classification.

## Separate human question

For an unaided comparison, show only the synthetic problem, the selected record, the two initial observations and read-only constraint. Do **not** give the learner this README, rules, answer key or other variants. Collect a proposed action and one decisive question before revealing the authorized observation and reference policy. The assisted follow-up is not unaided recall. A good first move asks for the refreshed status of this exact record rather than assuming the missing number justifies a resend.

For a pilot use non-production fixtures only. Compare a one-page manual lookup checklist with the same evidence in AXIOM; use disjoint examples, reverse order across users, and record elapsed time, requests for hints, incorrect statuses, unauthorized steps, and time to a defensible handoff. A scripted check or a teammate with the key is not a human study. Require an unseen independent delayed task before any transfer claim. No tuning on this corpus, no use as an immutable-v2 score, and no evidence of ROI.
