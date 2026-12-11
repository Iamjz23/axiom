# AXIOM human-study runbook

**What this is:** everything you need to do — on your machine, in the app, and in the room — to close the human-gated tickets that code cannot close: **M2.1, M2.4, M7.2, M7.3, M8.1, M8.2**.

**What is already done:** the engineering release is built, gated and mutation-swept. The study build is **pinned at the release commit recorded in `docs/v4/gate-receipt.json`** (`code.commit`; the app is at schema 37, and the receipt carries the commit, the input digest and every test count - this runbook deliberately does not copy those numbers). The development tree may have moved past that commit, so **do the field sessions against a clean copy of the receipt's commit**, not against the working tree.

**What this runbook does not do:** it does not make the claims for you. The app records what happened; the notes file is the evidence. An “industry mastered”, “saved money”, “got hired” or “learned it” claim is only written after the matching receipt exists.

---

## 0. The short version

| Session | Who | Time | Closes | Output |
|---|---|---|---|---|
| 1. Decision interview | AP operator, AP lead | 2–3 h | M2.1, M2.4 | case/artifact/owner/disposition table + two accounts |
| 2. First-day study | learner + practitioner | half a day | M7.2 | pretest, protocol session, 4/5 rubric, omissions |
| 3. Return and transfer | learner | 30–45 min, after the declared delay | M7.3 | blind transfer score, non-returns, what changed |
| 4. Field-use decision | operator | 2 h + the trial period | M8.1 | dated decision, bounded trial or refusal |
| 5. Destination proof | buyer / operator / hiring reviewer | days–weeks | M8.2 | receipt, measurement or reviewer evidence |

Total setup ~15 minutes. Session 2 is the one that must not be rushed.

---

## 1. One-time setup: the clean, gated copy

The main folder (C:\Users\jerem\Projects\axiom) is being developed. Do not record field data there. Make a separate checkout of the gated release:

```powershell
cd C:\Users\jerem\Projects\axiom
# The pinned release commit is the one the gate receipt names.
$release = (Get-Content docs\v4\gate-receipt.json -Raw | ConvertFrom-Json).code.commit
git worktree add C:\Users\jerem\AXIOM-field $release
cd C:\Users\jerem\AXIOM-field
uv sync --project api
corepack pnpm install
corepack pnpm build
```

What each line does:

- ```git worktree add``` creates a second folder at the exact commit the gate receipt records, sharing the git history but not the working files.
- ```uv sync``` creates api\.venv in that folder.
- ```pnpm install``` installs the web packages there.
- ```pnpm build``` builds the one-service app.

If uv is not on PATH, install it (```winget install astral-sh.uv```) or ask me; the rest of the commands then work unchanged.

### Start the app

```powershell
cd C:\Users\jerem\AXIOM-field
uv run --project api python -m axiom serve --port 8000
```

Open **http://127.0.0.1:8000** in Chrome or Edge. Leave the terminal open. Stop with Ctrl+C.

The database is C:\Users\jerem\AXIOM-field\data\axiom.db. It is separate from your development tree. No API key is needed.

### If you change the code

`docs/v4/restore-drill-ui.json` is bound to a digest of the server, client, lockfiles and drill fixture. After any change to those, re-record it before the gate: `AXIOM_DRILL_RECORD=1` with `tests/e2e/restore-drill.spec.ts`, then `uv run --project api python scripts/restore_drill.py` must print every check true. A study copy at the receipt's commit needs none of this.

### Back up before and after every session

```powershell
cd C:\Users\jerem\AXIOM-field
uv run --project api python -m axiom backup --to data/backups
```

Copy the resulting file to a private folder outside the repo as well. The database contains whatever real data you entered.

### Sanity check (2 minutes)

1. http://127.0.0.1:8000/api/health returns JSON with "status": "ok".
2. The app opens; **Cases** shows the library.
3. Open a case, open **Compare**, press **Freeze comparison**; the run appears under **Frozen runs**.
4. Open **Field protocol**; the form is enabled. It autosaves a private draft; **Finalize assessment** is unavailable until the session is scored - that is expected.
5. Open **Field records**; the tabs are Cohorts and people, Interview record, Usability session, First day / return / use / proof, and Counts.

If any of those fail, stop and send me the exact message.

### Optional: verify the copy

```bash
bash infra/ci/verify.sh
```

Run from Git Bash, with port **8011** free. Expect CI OK, 116 journeys, and a receipt. It takes about 3–4 minutes. Stop the app before running it.

---

### What the instruments are now

- **Field protocol drawer.** One private, cancellable draft per case that autosaves. You score it, then **Finalize assessment** appends a dated assessment (reviewer role, consent, evidence visibility, prompts, practice fields such as observer, start time, active time and help used). **Amend** appends a new version and never edits the old one. An independent reviewer's **assessor decision** (accepted, revised, rejected or inconclusive, with a rationale; the server refuses an assessor who is the learner) is appended to the assessment and kept apart from the learner's own answer. A finalized assessment can be joined to a trial.
- **Field records panel.** Fix the cohort first (eligibility, definition, window, declared delay, grader, criteria), then enrol people with their consent. A refusal is kept and counted but nobody can record a session for it. The *First day, return, use, proof* tab holds four record forms: the **first-day** record (omissions, help, practitioner exception), the **return on a different case** (optionally linked to a finalized protocol assessment of that case, which is what grades it), **what changed after a failed return** (only offered for a return that did not pass), the **field-use decision** (a decline or no access with its reason is a valid result) and the **destination proof** (each outcome takes only its own kind of receipt).
- **Counts tab.** Denominators keep the refusals, the people who did not return and the overdue learners. Cash is bucketed by the month the event happened (the event date), not the import date, and says so on the page. The recorded-sessions list there shows each return's result and any change logged after it.

## 2. Before any session

- **Consent and privacy.** Tell the operator what is recorded and why. Use initials, not customer names, in the notes. Keep raw exports, price lists and receipts in a private folder outside the repository. The app refuses currency and names in outcome patterns, but the database itself is local and private.
- **Roles.** Decide who is the operator, who is the learner, who is the independent reviewer (must be a different person from the recorder), and who is the buyer/hiring reviewer.
- **A quiet hour.** The M7.2 explanation is unaided; no coaching during it.
- **A notes file** outside the repo (template in Appendix A).

---

## 3. Session 1 — M2.1 and M2.4: the decision interview

**Goal:** agree on a real AP decision, its artifacts, owner, dispositions, and the two perspectives on the same exception.

### 3.1 Ask the operator (record verbatim where permitted)

1. The **last ordinary release**: case, artifact, decision owner, terminal disposition.
2. The **last difficult hold**: the same four facts, plus **who could override it**.
3. A **contrary example** where the usual practice did not hold.
4. The **period covered** by these cases.
5. **Whose time is costly** (clerk minutes, reviewer minutes, buyer time).
6. Which **errors would stop a trial** (the safety floor).
7. One sentence of **customer friction**, only with permission.
8. For each artifact: where it lives, its date, and whether it can be shared.

### 3.2 In the app

1. **Cases** button -> open the AP pack, or **Projects** -> open the real project.
2. **Import** button -> paste the real export if you have permission; preview, check the counts, accept once. If you cannot import, enter the cases by hand in the graph/Field Log.
3. **Sources** -> attach each artifact; give it a title and the period. Do not paste customer names into a source you will share.
4. **Field log** -> record the ordinary release and the hold, the owner, the override, and the disposition.
5. For **M2.4**, record the **worker account** and the **acceptor account** of the same exception. Where they disagree, write the disagreement as a scoped unknown, the evidence date, and the next observation.

### 3.3 Record

| case | artifact | decision owner | terminal disposition | source + date | contrary example | disagreement | next observation |
|---|---|---|---|---|---|---|---|
|  |  |  |  |  |  |  |  |

**Acceptance for M2.1:** you can walk from an eligible case to its artifact, owner and terminal disposition. “We usually do X” stays a reported practice until a real case checks it.
**Acceptance for M2.4:** both accounts are visible; a disagreement is tied to fields, a date and a next observation.

---

## 4. Session 2 — M7.2: the first-day field study

**Goal:** one real decision; a practitioner-prepared unseen exception; an unaided three-minute explanation scored **4/5 with the binding constraint correct**; the commercial outcome kept separate.

### 4.1 Prepare (15 minutes before the learner arrives)

1. Back up.
2. Open the real case (or the closest pack) and make sure its route, requested units and costs match the operator’s account. Correct the model now; this is the operator’s correction, not the learner’s.
3. Freeze the baseline in **Compare** if you will propose a live trial: **Freeze comparison**. Note the run id.
4. Have the practitioner write the **unseen exception** on paper (not in the app). It must be a case the learner has not seen.
5. Decide the **declared delay** for M7.3 and write it down (e.g., “7 days”).

### 4.2 Pretest — before any teaching

1. Open **Predict**.
2. Use the case prediction; submit the answer before revealing the key.
3. Record: **score**, whether help was used, and the time.

This is the prior-knowledge measure. Do not skip it and do not coach.

### 4.3 Run the protocol

Open **Field protocol** and fill:

1. **1 · One real decision** — name the posting/operator decision and what was saved.
2. **2 · An ordinary case and a hold** — what happened in each; what information was available when the decision was made.
3. **3 · The next eligible cohort** — define it **before** looking at any outcome; say how cases were missed.
4. **4 · Freeze the baseline and the stop rule** — which frozen run carries the prediction; what stops the test.
5. **5 · The live-trial decision** (only if proposed) — who approves, who stops, how long, exceptions, rollback.
6. **6 · The three-minute explanation** — the learner explains **unaided**. Mark each rubric element:

   | Element | Question |
   |---|---|
   | Payer or output | Who pays, or what does it produce? |
   | Accountable handoff | Who can release it, and what do they receive? |
   | Binding constraint | What actually limits the outcome today? |
   | Alternative trade-off | What does the change cost, and who carries it? |
   | Reversing observation | What would you have to see to change the recommendation? |

   The pass rule is **at least 4 of 5 unaided and the binding constraint correct**. Mark honestly; a “no” is data.
7. **Unanswered question** — what the learner could not answer.
8. **Next evidence** — the artifact or person that would settle it.
9. **7 · Commercial outcome** — interview invitation / paid pilot proposed / agreement / fee invoiced / cash received / no response / declined / unknown / not yet observed. This is **separate from practice credit**.

Then press **Score the session**; the draft autosaves (or press **Save draft now**) and survives a close or reload. Press **Finalize assessment** to append the dated record. Write down the session id and the time taken.

### 4.4 Record

```
Enrolled:            n
Assessed:            n
Independent passes:  n   (4/5 unaided + binding constraint)
Help used:           n / details
Minutes:             explanation … / whole session …
Omissions:           what was skipped and why
Practitioner-prepared unseen exception: yes/no
Commercial outcome:  …
```

**Do not claim** “industry mastered”, “learned it”, or “saved money” from this session. The scoped result is one workflow, one learner, one day.

---

## 5. Session 3 — M7.3: retention and transfer

**When:** after the delay you declared in Session 2. Non-returns stay in the denominator — record them.

1. Open a **different** case. Change the industry surface details, the scarce resource and the authority.
2. Do **not** show the earlier answer key. No hints.
3. Run **Predict** blind, then the **Field protocol** for the new case: cohort before outcomes, freeze, unaided explanation, 4/5 rule.
4. Grade the transfer **separately** from Session 2. Record latency (minutes), the reasoning, and whether the hold was justified.
5. If the transfer fails, log **what changed afterwards** (hint, retry, teaching, a model change or nothing) in **Field records**, *First day, return, use, proof*, under *What changed after a failed return*. The return must be graded from a finalized protocol assessment of that case; an ungraded return, or one that used the key or a hint, has nothing to log against.

Record:

```
Delay: … · Non-returns in denominator: n
Transfer case: … · Surface/resource/authority changed: …
Blind: yes · Latency: … · Justified hold: yes/no
Transfer score: …/5 · Binding constraint: yes/no
What changed after a failed transfer: …
```

---

## 6. Session 4 — M8.1: field-use qualification

**Goal:** one **dated operator decision** on a real case, with either a bounded trial or a refusal.

1. The operator chooses the real decision and **corrects the model** (route, units, costs, constraints, authority). This correction is the point; record what was wrong.
2. Either **run a bounded trial** or **decline**.

### If running a trial

Open **Trials**. Fill:

| Field | What to enter |
|---|---|
| Run | the frozen comparison run |
| Basis | live (a synthetic example may leave controls open; a live trial may not) |
| Owner role | who is accountable |
| Question | the single question the trial answers |
| Eligible cohort | who is in |
| Excluded | who is out, and why |
| Sample rule | how cases are selected |
| Prediction | the frozen prediction |
| Rival explanation | what else could produce the result |
| Measures | the figures and denominators |
| Stop rule | what stops the trial |
| Review date | when it will be reviewed |
| Approver / Stopper | who can approve and who can stop |
| Period | how long |
| Exception handling | what happens on an exception |
| Rollback | how to undo |
| Threshold / Baseline / Comparison method / Schedule / Data custodian / Shifted burden | the preregistration |

Press **Declare the trial**. After the period, record the observation in the trial: the measured figure, the denominator, the provenance (source and version), and **who recorded it**. A **different person** then uses the review form to verify or dispute it. The recorder must be named; the reviewer must not be the recorder.

### If declining

Record the refusal, the most important **missing observation**, and why. A refusal is a valid M8.1 result; write the date and the evidence.

Record:

```
Date: … · Decision: … · Trial id: … · Declined? why: …
Model corrections made: …
Most important missing observation: …
Supporting evidence held at: …
```

---

## 7. Session 5 — M8.2: destination-specific proof

Use the three protocols; keep the receipt for each. **No record substitutes for another.**

- **Pilot:** log **paid / declined / refunded / no-response / missing**. A **buyer receipt** supports the cash event. A signed agreement alone is not cash.
- **Product transfer:** an **operator measurement** supports a process result.
- **Interview:** a **hiring reviewer** supports the assessment they actually made.

Record one row per outcome:

| Destination | Outcome | Amount / result | Receipt or reviewer | Date | Archive location |
|---|---|---|---|---|---|
| pilot | paid / declined / refunded / no-response / missing |  |  |  |  |
| product transfer |  |  |  |  |  |
| interview |  |  |  |  |  |

Archive only with an approved scope and retention basis. Keep buyer personal data out of the repository.

---

## 8. What to do with everything afterwards

1. **Back up the database** (```backup --to data/backups```) and copy it somewhere private.
2. Write the notes file **outside the repo**, e.g. C:\Users\jerem\Documents\AXIOM-field\2026-12-09-M7.2-notes.md. Use the template in Appendix A.
3. Do **not** commit the database, raw exports or personal data.
4. Send me the notes path (or paste the numbers). I will:
   - write the **redacted** evidence into docs/v4/ (one page per ticket),
   - update QUALIFICATION.md and the release dossier,
   - reopen only the claims the receipts support, and leave the rest open.
5. Keep the clean field copy until the evidence is recorded; then you can remove it:

   ```powershell
   git worktree remove C:\Users\jerem\AXIOM-field
   ```

   Archive the database first.

---

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| Port 8000 in use | ```netstat -ano | findstr :8000```, stop the process, or serve --port 8001 |
| uv not found | install uv, or use api\.venv\Scripts\python.exe -m axiom serve --port 8000 from the field copy |
| Gate fails on port 8011 | stop whatever uses 8011; the journeys start their own server there |
| “Save draft now” / “Finalize assessment” unavailable | the protocol session is still loading, or the load failed; press **Reload session** |
| “Session changed elsewhere” | another tab saved first; reload, then re-apply your edit |
| App shows no cases | the field copy has its own data\axiom.db; create or open a project from **Projects** / **Cases** |
| Trial button disabled | every live control must be filled; the message above the button names what is missing |
| Reviewer refused | the reviewer is the recorder, or the observation names no recorder; record who recorded it first |
| Want to start over | stop the app, restore a backup over data\axiom.db; do not delete the database without a backup |

---

## Appendix A — notes template

```markdown
# AXIOM field notes — <date> — <initials>

## M2.1 — decision interview
Operator: … · Period: …
| case | artifact | owner | disposition | source + date | contrary example |
|---|---|---|---|---|---|

## M2.4 — two perspectives
Worker account: …
Acceptor account: …
Disagreement: … · Evidence date: … · Next observation: …

## M7.2 — first day
Pretest score / help: …
Decision: … · Cohort: … · Frozen run: …
Rubric: payer_or_output … / accountable_handoff … / binding_constraint … /
alternative_tradeoff … / reversing_observation …
Pass (4/5 + binding constraint): yes/no
Session id: … · Saved: yes/no · Minutes: …
Enrolled: … · Assessed: … · Passes: … · Help used: …
Omissions: …
Commercial outcome: …

## M7.3 — return
Delay: … · Non-returns: …
Transfer case: … · Changed: … · Blind: yes
Score: …/5 · Binding constraint: … · Latency: …
Justified hold: … · What changed after a failed transfer: …

## M8.1 — operator decision
Date: … · Decision: …
Corrections to the model: …
Trial: declared / declined · Trial id: … · Why declined: …
Missing observation: …
Observation + denominator: … · Recorder: … · Reviewer: … · Verified/disputed: …

## M8.2 — destination proof
Pilot: paid / declined / refunded / no-response / missing · Amount: … · Receipt: …
Transfer: measurement: … · Operator: …
Interview: reviewer: … · Assessment made: …
Archive location / retention basis: …
```

## Appendix B — the rules that decide pass/fail

- **M7.2 pass:** at least **4 of 5** rubric elements unaided **and** the **binding constraint** correct. The commercial outcome is not practice credit.
- **M7.3:** the answer cannot be copied from a shown key; grade the blind transfer separately; **non-returns stay in the denominator**; log what changed after a failed transfer.
- **M8.1:** a **simulated pass cannot close it**; a refusal with a reason is valid; the reviewer must be independent of the recorder.
- **M8.2:** a buyer receipt supports cash; an operator measurement supports a process result; a hiring reviewer supports the assessment they made. **No substitution.**
- **Privacy:** initials in notes, no customer names or prices in shareable text, raw data stays local.

## Appendix C — what “done” will mean

After the five sessions, the evidence pages can say:
- M2.1/M2.4: the interview happened, with artifacts and two accounts.
- M7.2/M7.3: a scoped learning result, with denominators and a transfer check.
- M8.1: a dated operator decision, trial or refusal.
- M8.2: the destination receipts that actually exist.

They will **not** say “industry mastered”, “saved money”, “paid pilot” or “hired” unless the matching receipt is in the archive. The external-use gate stays closed until then.

---

*File: docs/v4/HUMAN-STUDY-RUNBOOK.md. The gated release it refers to is the commit in `docs/v4/gate-receipt.json` (schema 37). If the development tree has moved on, the field copy still records valid evidence; the database can be migrated forward later.*
