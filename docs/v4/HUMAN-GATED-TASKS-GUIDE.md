# AXIOM v4 - guide to the human-gated tasks

For: the project owner, running these sessions personally for the first time.
Tickets covered: **M2.1, M2.4, M7.2, M7.3, M8.1, M8.2, UX-11**.

**What this guide is.** A practical, step-by-step companion to `docs/v4/HUMAN-STUDY-RUNBOOK.md`. The runbook says what to record; this guide says who to find, what to say, what to watch for and what to send back. Where the two disagree, this guide says so (section 13).

**How to read the citations.**

- `HB L202` = the handbook `C:\Users\jerem\Downloads\AXIOM-v4-Implementation-Handbook.md`, line 202.
- `RB s3` = `docs/v4/HUMAN-STUDY-RUNBOOK.md`, section 3.
- `QUAL` = `docs/v4/QUALIFICATION.md`. `M7-EV`, `M8-EV` = `docs/v4/2026-12-09_M7-EVIDENCE.md`, `..._M8-EVIDENCE.md`. `REL` = `docs/v4/2026-12-09_RELEASE.md`.
- **Bold** words are real button, tab or field names in the app (taken from `web/src/panels/*.tsx`).
- "(check)" marks something I could not confirm from the files. Do not rely on it until the developer or you have tried it.

**What this guide is not.** It is not legal advice. The consent text in section 3 is a plain-English starting point; if the people you recruit work for a company with rules about sharing its data, follow those rules first.

---

## 0. Overview

### 0.1 The seven tasks

| Task | Who you need | Your time | Needs first | Depends on |
|---|---|---|---|---|
| **M2.1** Agree on a decision (HB L202) | One AP operator; ideally the AP lead too | 2-3 h session + 1 h write-up | Setup (s2); consent (s3); the operator's artifacts | none |
| **M2.4** Resolve two perspectives (HB L205) | The person doing the work AND the person accepting the output, for the same exception | 30-60 min extra, normally in the same session as M2.1 | M2.1 interview recorded | M2.1 |
| **M7.2** First-day field study (HB L245) | A learner new to the decision, plus a practitioner who prepares an unseen exception, plus (preferably) an independent grader | Half a day of sessions; the explanation must fall within 24 elapsed hours | Setup; consent; a real/closest case ready; M2.1 helps | M2.1 (for a corrected real case); not strictly required |
| **M7.3** Retention and transfer (HB L246) | The same learner(s) as M7.2 | 30-45 min per learner, after the declared delay (7-14 days, HB L504) | M7.2 finished for that learner; a different case prepared | M7.2 |
| **M8.1** Field-use qualification (HB L252) | An operator who owns a real decision | 2 h + the trial period | M2.1 (the model corrections build on it); a frozen comparison run | M2.1 (recommended) |
| **M8.2** Destination-specific proof (HB L253) | A buyer (pilot), an operator (product transfer), a hiring reviewer (interview) - each speaks only for their own destination | Days to weeks of waiting; ~1 h of your recording per outcome | A real artifact/offer to send; permission to archive | M8.1 is the natural first step; no hard dependency |
| **UX-11** Test with people who did not build it (HB L517) | A domain operator, an unfamiliar learner, a buying or hiring reviewer; more independent people in later rounds | 45-60 min per participant | Setup; consent; a facilitator who is not the builder (you) and a note-taker if possible | Formative round BEFORE M7/M8 if you want fixes to land first |

### 0.2 Recommended order and rough schedule

The handbook says to start recruitment and permissions as soon as the decision is scoped, because waiting on people is the long pole (HB L172). The order below puts the "does the app make sense to outsiders" round first, so that the app changes it triggers land before the study copy is frozen for the learning studies.

| Week | What | Why this slot |
|---|---|---|
| 0 | Recruit everyone; send consent text; set up the clean copy (s2); rehearse once with a friend flagged **Rehearsal** | Recruiting is slow; a rehearsal catches your own mistakes |
| 1 | **UX-11 formative round** (3 participants, one per role). **M2.1 + M2.4** interview | UX-11 findings may change the app; M2.1 is independent of the app |
| 2 | Developer fixes UX-11 findings (you send the artifacts, s11.7); rebuild the study copy if the commit changes | A learning study should run on a build that will not change under it |
| 2-3 | **M7.2** first-day sessions (one learner per day is plenty). **M8.1** operator decision session; declare the trial if the operator agrees | M8.1 builds on the M2.1 correction of the model |
| 3-5 | **M7.3** returns, exactly after each learner's declared delay. UX-11 retest of any material fix with NEW participants | The delay clock starts at each learner's first day |
| 5+ | **M8.1** trial close and review; **M8.2** destinations as each outcome (paid, declined, silence, assessed) actually arrives | You cannot hurry a buyer; log silence as silence |

Total hands-on time for one learner path (M7.2 + M7.3): about 4-5 hours. For one operator path (M2.1/M2.4 + M8.1): about 5-6 hours plus the trial period. UX-11: ~1 hour per participant plus write-up.

### 0.3 What "closing" a ticket means

A ticket closes when the developer can write the matching evidence page from your records (RB s8, s10 Appendix C). Nothing here is closed by running the app yourself, by a rehearsal, or by a simulated participant (HB L252: "A simulated pass cannot close this ticket"; QUAL: "external-use gate is closed until a real operator decision and its evidence exist"). A **Rehearsal** person can be entered (check box **Rehearsal participant (listed, never counted)**) so you can practice, but the counts ignore them.

---

## 1. The rules every task shares (read once)

1. **Count everyone.** Everyone you approach is a row: consented, refused, not recorded, ineligible, no-show, withdrew, did not return. Refusals and silences stay in the denominator (HB L246 "keep nonreturns in the denominator"; HB L519 UX-12: "retain all enrolled participants, all eligible cases and all offered pilots, including declines and missing follow-up").
2. **Fix the rules before you see outcomes.** The cohort definition, the grader and the criteria are set before anyone is enrolled (HB L621 "Preregister the decision and metrics"; app: **Fix the cohort before anyone is enrolled**, which cannot be edited afterwards).
3. **Failures are data.** A failed transfer, a declined offer, a trial that refutes the model: all are valid results and must be kept (HB L408, L621; M8-EV "Refuted results stay visible").
4. **No claim without its receipt.** "Industry mastered", "saved money", "paid pilot", "hired" are written only when the matching record exists (RB Appendix C; HB L252, L253).
5. **A recorded fact is never edited.** A correction is a new record that names the old one (app text: "nothing here is edited afterwards; a correction is a new record").
6. **Do not coach what you are measuring.** Say the scripted line, then stay quiet. If you do help, write down exactly what you said (that is the "help used" field).

---

## 2. One-time setup (about 20 minutes)

Source: RB s1. Do these once, before any session.

### 2.1 Make the clean study copy

The development folder `C:\Users\jerem\Projects\axiom` keeps changing. Record field data only in a separate copy at the gated release commit (RB top and s1). In PowerShell:

```powershell
cd C:\Users\jerem\Projects\axiom
$release = (Get-Content docs\v4\gate-receipt.json -Raw | ConvertFrom-Json).code.commit
git worktree add C:\Users\jerem\AXIOM-field $release
cd C:\Users\jerem\AXIOM-field
uv sync --project api
corepack pnpm install
corepack pnpm build
```

Today the receipt names commit `6cabf1e`. If the developer later issues a newer receipt after UX-11 fixes, use that commit instead. Write the commit hash on every session sheet (the "App version" field).

### 2.2 Start the app

```powershell
cd C:\Users\jerem\AXIOM-field
uv run --project api python -m axiom serve --port 8000
```

Open `http://127.0.0.1:8000` in Chrome or Edge. Leave the terminal open; stop with Ctrl+C. No API key is needed (the app runs in fixture mode, so no AI action is "live"). The top bar chip **(fixture · vN)** is the version shown on screen (`#health-version`); put it in the UX-11 "App version" field alongside the commit hash. The app serves one operator on loopback only (README), so a participant uses YOUR laptop (or you share your screen to them while they dictate; see UX-11 pitfalls).

Data lives in `C:\Users\jerem\AXIOM-field\data\axiom.db`. A separate database for a separate purpose can be pointed to with the `AXIOM_DATA_DIR` or `AXIOM_DB` environment variable (README "Develop"). Simplest: start the app with `uv run --project api python -m axiom serve --data-dir <folder>`, which sets `AXIOM_DATA_DIR` for you (`api/axiom/cli.py`, read in `api/axiom/config.py`; works the same on Windows).

### 2.3 Sanity check (2 minutes; RB s1)

1. `http://127.0.0.1:8000/api/health` returns JSON with `"status": "ok"`.
2. **Cases** shows the library.
3. Open a case, open **Compare**, press **Freeze comparison**; the run appears under **Frozen runs**.
4. **Field protocol** opens; the form is enabled and says "Draft not saved yet" until you type.
5. **Field records** opens with tabs: Cohorts and people, Interview record, Usability session, First day / return / use / proof, Counts.

If any step fails, stop and send me the exact message.

### 2.4 Back up before and after every session

```powershell
cd C:\Users\jerem\AXIOM-field
uv run --project api python -m axiom backup --to data/backups
```

Copy the backup somewhere private outside the repository (RB s1). The database holds whatever real data you type.

### 2.5 Make ONE "study project" and keep every field record in it

**Field records are stored per project** (the panel reads `api.fieldOverview(blueprintId)`; it only opens against an open project). If you scatter records across projects, the counts tab will show only one project's people. So:

1. In **Cases**, open the AP exception pack (or **Projects** -> new project) and name it clearly, for example "STUDY RECORD - do not edit".
2. Do all Field records entries for ALL tasks in this one project.
3. Do the actual practice work (graphs, predictions) in separate case projects, as the tasks say.

(check) Confirm with the developer that one study project is the intended pattern; the code reads that way but I did not find it stated.

### 2.6 How the Field records panel works (all tasks)

Open **Field records** (button `#open-field-records`). At the top, **Recorded by** must be filled with your initials; most save buttons stay disabled until it is.

| Tab | What it holds | Used by |
|---|---|---|
| **Cohorts and people** | 1 Fix the cohort; 2 Enrol, or record the refusal; 3 Withdrew, did not come, did not return | all tasks |
| **Interview record** | Decision interview, two accounts of one exception, where they differ | M2.1, M2.4 |
| **Usability session** | One session per participant, plus a blind artifact review | UX-11 |
| **First day, return, use, proof** | First-day record, return (transfer), what changed after a failed return, field-use decision, destination proof | M7.2, M7.3, M8.1, M8.2 |
| **Counts** | Denominators: approached, consented, refused, enrolled, passes over enrolled and over assessed, non-returns, cash by month the event happened | all; check this at the end of each session |

**Cohort kinds** (field **What it is for**): Decision interview (M2.1, M2.4); First-day study and return (M7.2, M7.3); Field-use decision (M8.1); Destination proof (M8.2); Usability sessions (UX-11). Make one cohort per kind before enrolling anyone.

**Roles** (field **Role**): Operator; Lead (accepts the output); Learner; Practitioner; Buyer; Hiring reviewer; Usability participant; Other.

**Enrolling.** Fields: Cohort, Role, **Initials (no customer names)**, **Consent** (Granted / Declined (the refusal is recorded) / Not recorded yet), **What was explained is recorded, and why** (only when granted), Eligibility (Eligible / Ineligible / Not yet known) with a Why, for learners **First case (links the learning record)**, **Assigned order** (only when the cohort has a comparison plan), and the **Rehearsal participant** box. A person who declined is counted but the app offers no session for them.

---

## 3. Consent, permission, privacy and retention (applies to every task)

### 3.1 What the handbook and the app require

| Rule | Where it comes from |
|---|---|
| Record consent and its scope per participant; no session for a person who declined or withdrew | App: `canRecordSession` in `fieldRecords.ts`; RB s2 |
| Customer friction quoted verbatim only with permission, and the permission-giver named | HB L202; app field **Who permitted recording it** |
| Pasted company material defaults to **private**; show the scope before saving | HB L193 (M1.4), L488 (UX-06) |
| Require consent for each destination before a fact goes outward; withdrawal controls FUTURE AXIOM outputs, copies already shared have their own life | HB L406 |
| A synthetic case may be used for rehearsal and carries its synthetic label in every export; a synthetic record cannot back a real participant's outcome | HB L408; `field.py` (synthetic mismatch refusal) |
| Archive only with an approved scope AND a retention basis | HB L253; app fields **Approved scope (needed to archive)**, **Retention basis (needed to archive)** |
| Career work samples are redacted and permissioned; distinguish "I modeled", "I observed", "I delivered" | HB L579 |
| Keep private source originals out of committed files; initials, not names, in notes; raw exports stay in a private folder outside the repo | HB L623; RB s2 |
| Shareable evidence needs consent granted | App: Field protocol refuses `shareable` visibility without consent granted (`protocolPractice.ts`) |

### 3.2 What to give every participant (a starting text; adapt it)

Say it out loud and also hand it over on paper, then tick **Consent: Granted** and type in **What was explained is recorded, and why** the words you actually said (this field is the evidence of informed consent in the app).

> "I am testing a tool called AXIOM, not testing you. I will record: your initials, your role, what you do and say in the session, the time it takes, any help I give, and your answers. I will not record your name or your employer's name in the app. If I want to quote you, I will ask separately and you can say no. You can stop at any time and you can withdraw afterwards; I will then stop using your session in future results, though anything already shared stays with whoever received it. The recording stays on my computer in a private folder. I will keep the notes until [date / decision] because [reason]. Anything that could identify your company stays out of anything I share. Do you agree to take part on those terms? Do you agree to be quoted (separate question)? Is there company material you are NOT allowed to show me?"

For an operator bringing company documents add: "Have you got permission to show me these? May I paste them into a private notebook on this computer? May I keep a copy, and for how long?"

### 3.3 Retention (decide before the session, write it on the form)

Pick and write down: what you keep (notes, exports, backup), where (a private folder outside the repository, e.g. `C:\Users\jerem\Documents\AXIOM-field\`, RB s8), for how long, and who can see it. If a participant asks you to delete their material, the app has no delete path (records are append-only); the guide's answer is: stop using it, move the raw notes to a deletion list, and tell the developer so the redacted evidence page leaves it out (check with the developer how a withdrawal is reflected).

### 3.4 Private folder layout (RB s8 defines the private notes location; it does not define a repository folder)

Private (never committed):

```
C:\Users\jerem\Documents\AXIOM-field\
  M2.1-M2.4\   M7.2\   M7.3\   M8.1\   M8.2\   UX-11\
    notes.md                 <- the filled template from this guide
    consent\                 <- signed/recorded consent (scans)
    raw\                     <- exports, receipts, recordings
    backups\                 <- copies of axiom.db backups
```

Redacted and shareable, if you want the developer to commit it: `docs/v4/field/<task>/` (this folder does NOT exist yet and the runbook does not define it; I propose it - (check) with the developer before creating it). RB s8 says the developer writes the redacted evidence into `docs/v4/` (one page per ticket), so the normal route is: you send the private notes path or paste the numbers; the developer redacts.

---

## 4. What the app can and cannot record today (so you do not get stuck)

Found by reading `web/src` and `api/axiom`. Where the app has no field, record the item in the notes template instead and tell the developer.

| # | Gap | What to do |
|---|---|---|
| G1 | **First-day form cannot link its graded assessment.** `FieldSessions.tsx` sends no `protocol_assessment_id` or `pretest_assessment_id` for the first-day record, but the first-day pass in the Counts tab is read ONLY from that link (`field.py` first-day view and `_learning_section`). So a finalized Field protocol assessment will not show as a pass on the first-day record or in "first-day passes over enrolled" until the link exists. The Return form does link (it has the **Graded protocol assessment of this case** picker). | Do the protocol and finalize as normal; note the assessment id/time in your notes; tell the developer, who can attach it (API field exists). Do not mark a pass anywhere by hand. |
| G2 | **Pretest cannot be linked to the first-day record in the UI** (same cause). The Predict panel does store the pretest score. | Record the pretest score, help and time in notes; the developer links it. |
| G3 | **Interview, first-day, return, decision and proof forms take dates only** (`type="date"`), not clock times. | Write clock start/end times in your notes; the app keeps the date. The Field protocol drawer does keep observed-at time, wall time and active time (M7-EV). |
| G4 | **No form for the buyer's receipts, invoices, signed orders or refunds.** In the web app only declines and "no response" can be added (Export panel -> **Post-artifact tracking**). A destination proof of `paid`, `refunded` or `assessed` needs the id of a commercial artifact record, and `measured` needs the id of a typed trial measurement; both are created only through the API (`POST /blueprints/{id}/artifacts`, `POST /trials/{id}/measurements`, `POST .../measurement-definitions`, see `api/axiom/proof_routes.py`; docs at `http://127.0.0.1:8000/api/docs`). | Send the developer the facts (s9.4 template) and they key them in, or use `/api/docs` with them (check). |
| G5 | **The Trials panel's observation box is free text.** An observation entered there is stored as a "historical report" (`is_historical_report` in `store.py`): it cannot be **Verify**-ed and is never read as a figure. A verifiable observation needs a typed measurement (numerator, denominator, source row locator), which has no form. | Use the box for narrative, and send the developer the numbers (s8.4) for a typed measurement. |
| G6 | **No field for the learner's confidence rating** that the handbook asks to commit in the first 30 minutes (HB L500). | Record it in notes. |
| G7 | **Usability session start/end are dates, task-level start/end times do not exist.** | Keep a stopwatch; write mm:ss per task in notes. |
| G8 | **No in-app link from a usability participant's produced artifact to the session**, so the blind review (**Review the artifact they produced**) relies on you saving the artifact file and handing the reviewer a copy. | Save the participant's printed/downloaded artifact under `UX-11\raw\` with the session id. |

---

## 5. M2.1 - Agree on a decision

### 5.1 What it is and why it matters

**Handbook row (HB L202):** "Ask an AP operator for the last ordinary release, the last difficult hold, who could override it, an artifact for each, a contrary example and the period covered. Record whose time is costly and which errors would stop a trial. Capture one statement of customer friction verbatim only with permission."

**Acceptance (HB L202):** "The reviewer can walk from an eligible case to its artifact, decision owner and terminal disposition. 'We usually do X' stays a reported practice until checked against a case."

Plain words: you are collecting a real, checkable example of the decision the app models, so the model is built on a real case, not on "we usually...". The interview also tells the developer who is under time pressure and what mistake would end any trial.

### 5.2 Who and what beforehand

- **Who:** one accounts-payable (AP) operator who actually releases or holds invoices, ideally also the AP lead who accepts the work (needed for M2.4). Source: RB s0, s3.
- **Recruiting tips (my suggestions):** ask a finance contact for "the person who releases payments on exceptions"; offer 2-3 hours at their convenience; make clear you want their real last-case details, not policy; promise redaction.
- **Disqualifies:** someone who only knows the policy and has not handled the last cases; someone who cannot say what period their examples cover; someone who is not allowed to show or describe any artifact (then you can still do the interview but cases become "reported practice" only).
- **Bring:** printed consent text (s3.2); the notes template (s5.4); the study copy running and backed up; a way to write on paper or a second screen for notes; permission to look at artifacts (an invoice approval email, a hold ticket, a release record), redacted or in person.
- **Time:** 2-3 hours (RB s0).

### 5.3 Step-by-step procedure

**A. Before** (15 min)
1. Back up (s2.4). Open **Field records** -> **Cohorts and people** and fix a cohort: **What it is for** = Decision interview (M2.1, M2.4); fill Name, **Who is eligible** (e.g. "AP staff who released or held a payment in the last 90 days"), **Cohort definition**, **Observation window**, **Who grades** (you, as interviewer), **Criteria, fixed now** (the acceptance sentence above). Press **Fix cohort**.
2. Enrol each person under that cohort with consent (s3.2). Operator role = Operator; the lead = **Lead (accepts the output)**.

**B. The interview** (about 90 minutes). Read the lines aloud; do not paraphrase into your own opinion.

1. "Think of the LAST ordinary invoice that was released without any problem. Which one was it, roughly when, and what document shows it was released?" Ask to see or be given a reference to the artifact. Write its **date** and **where it lives**, and ask: "Can I describe this in my notes? Can I keep a copy?" (artifact shareable yes/no).
2. "Who made the release decision? Name the role, not the person." (**Decision owner**)
3. "What was the final status - released, paid, rejected?" (**Terminal disposition**)
4. "Now the LAST difficult one - the last time you held an invoice. Same four things: which one, which document, who decided, how did it end." Add: "**Who could have overridden that hold?**" (**Who could override it**; the app shows this field only for "Last difficult hold").
5. "Tell me one case where the usual practice did NOT hold." (contrary example; ask for the same four facts if there is a case).
6. "What period do these cases cover - from which date to which date?" (**Period covered: from / to**).
7. "Whose time is costly here: clerk minutes, reviewer minutes, the supplier's or buyer's wait?" (**Whose time is costly**).
8. "What kind of mistake would make you stop a trial of a new way of working immediately?" (**Errors that would stop a trial**).
9. Only if the person agreed to be quoted: "In one sentence, what is the biggest friction a customer or supplier feels?" Record verbatim; write who gave permission. If they say no, leave blank (**One sentence of customer friction (only with permission)**).
10. Close: "Is there anything I asked that you answered from habit rather than from a case you can actually point to?" Mark those as reported practice.

**Do not say:** "So it's basically X, right?" (leading); "Most companies do Y"; do not name what the model assumes; do not fix the model for them during the interview (that is M8.1).

**C. In the app** (afterwards; you may enter live if you type fast, but keep eye contact)
1. If you hold an artifact in digital form with permission: **Sources** -> **Paste a source** -> Title, Author or origin, Text, **Why this record was collected**, **Region**, **Applicable period**, **Owner role**, **Refresh policy**, **Share scope**. Leave scope private unless the owner agrees otherwise (HB L193, L488). No customer names.
2. **Field records** -> **Interview record** -> **Decision interview (session 1)**:
   - **Interviewee**, **Interviewed on**, **Period covered: from / to**, **Whose time is costly**, **Errors that would stop a trial**, optional friction sentence and **Who permitted recording it**.
   - For each case (**Which case**: Last ordinary release / Last difficult hold / A contrary example): **Basis** = "A case we looked at" or "A reported practice (not yet checked against a case)"; **Case reference (no customer names)**; if observed: the Source picker (**Artifact in Sources**) or **Artifact, where it is described instead**, **Artifact date**, **Where the artifact lives**, **The artifact can be shared**, **Decision owner**, **Terminal disposition**; for the hold: **Who could override it**. Press **Add this case**.
   - Press **Record the interview**. The list below shows "ordinary release walkable / hold walkable" and counts "reported practice(s) not yet checked".

### 5.4 Data to capture (fill this table; it mirrors the form)

| Field | Value | Where in AXIOM |
|---|---|---|
| Interview date / clock start-end | | **Interviewed on** (date only; times in notes) |
| Interviewee (initials, role) / consent text said | | Cohorts and people -> Enrol |
| Period covered (from-to) | | **Period covered** |
| Case 1: last ordinary release - reference, date, artifact (type, date, where it lives, shareable?), decision owner, terminal disposition, basis (observed / reported) | | Interview record -> case |
| Case 2: last difficult hold - same + **who could override** | | same |
| Case 3: contrary example - same | | same |
| Whose time is costly | | **Whose time is costly** |
| Errors that would stop a trial | | **Errors that would stop a trial** |
| Customer friction, verbatim, permitted by whom | | friction + **Who permitted** (only if yes) |
| Anything answered from habit rather than a case | | notes; mark as reported practice |
| Artifacts received, with reference and retention | | notes + Sources |

Also record denominators: people approached / consented / refused (Cohorts and people tab).

### 5.5 What "done" looks like

- At least one interview record whose ordinary release **and** hold read "walkable" in the interview list (artifact + decision owner + terminal disposition present), based on **observed** cases.
- Anything you only heard as policy is explicitly **reported practice** and stays that way until checked (acceptance sentence, HB L202).
- The period covered is stated.

**Does NOT count:** an interview where every case is "reported practice"; a case without a decision owner or terminal disposition; invented or "typical" examples; the synthetic AP pack as a stand-in (QUAL: "The AP comparison is a worked example on synthetic cases").

### 5.6 Pitfalls and bias

- The operator describes the policy; keep asking "show me the last one".
- Time ordering: make sure "last" is last, not "a good example". Ask for the date before the story.
- Do not let the operator pick only flattering cases; the hold and the contrary example exist to prevent that.
- Do not paste customer or supplier names into Sources you may share.
- Verbatim friction only with the named permission; otherwise paraphrase and mark as paraphrase in notes.

### 5.7 What to send me

Filled s5.4 table; the Interview record exported as a screenshot of the list (show walkable lines), or just tell me it is recorded; the list of artifacts with their private location and whether each may be summarised; notes on anything the model got wrong (needed for M8.1); the consent record. Folder: `C:\Users\jerem\Documents\AXIOM-field\M2.1-M2.4\` (or the proposed `docs/v4/field/m2/` for redacted versions, (check)).

---

## 6. M2.4 - Resolve two perspectives

### 6.1 What it is

**HB L205:** "Ask the person doing the work and the person accepting the output about the same exception. Link disagreements to fields, evidence date and the next observation." **Acceptance:** "The UI can display both supported accounts and a scoped unknown. Replacing a source version cannot silently replace an old quote or advance the verification state."

Plain words: the worker and the person who accepts the output often describe the same exception differently (what "complete" means, who can approve). You record both stories, say exactly which fields differ, and say what stays unknown until the next observation. You are not choosing a winner.

### 6.2 Who

Two different people about ONE exception: a worker (Operator) and an acceptor (**Lead (accepts the output)**). Ideally from the same M2.1 session. If only one person is available, you can record one account, but M2.4 is not closed without both. They should be interviewed separately so neither hears the other first (my suggestion; it protects against conformity).

### 6.3 Procedure

1. Choose ONE exception from M2.1 (the hold is a good one). Give it a short reference (no names).
2. Ask each person separately, with the same wording: "Please tell me what happened with this exception from your side: what was missing, who could decide, what 'done' meant, and what you would need to see before changing your mind." Write what they say verbatim in short notes (only with permission to quote; else paraphrase).
3. Ask for the evidence date and any supporting document for each account.
4. In **Interview record** -> **Two accounts of one exception (M2.4)**: choose **Recorded in interview**, **Whose account** (The person doing the work / The person accepting the output), **Person**, **The exception**, **Their account**, **Evidence date**, **Supporting source** (optional). Press **Record the account**. Do it for both people.
5. Compare the two accounts yourself, field by field (for example "owner of override", "definition of complete", "time to resolve"). In **Where the two accounts differ**: choose **Worker's account** and **Acceptor's account**, type **Fields they differ on (comma separated)**, **Evidence date**, **The next observation** (what you will look at next, e.g. "pull the last 10 held invoices and read the approval stamp"), and **What stays unknown, and for which cases**. Press **Record the disagreement**.
6. In the exception list at the bottom, check you can read both accounts and the line "Differs on ... Unknown: ... Next: ...".

### 6.4 Data to capture

| Field | Worker | Acceptor |
|---|---|---|
| Exception reference | | |
| Account (verbatim or paraphrase flag) | | |
| Evidence date, supporting source | | |
| Quote permitted? by whom | | |
| Fields that differ | (joint) | |
| Next observation | (joint) | |
| Scoped unknown (which cases it covers) | (joint) | |

### 6.5 Done

Both accounts and the disagreement are in the exception list, linked to fields, an evidence date and a next observation, with a scoped unknown stated. A disagreement is NEVER marked "verified" here ("Nothing is marked verified"). If the two accounts agree, record both accounts and write "no disagreement found" in your notes; the handbook says the UI must display both (check whether the app accepts "no difference" as an entry - it requires fields; (check)).

**Does NOT count:** one person's account twice; a "resolved" claim with no next observation; replacing an older quote by re-importing the source (the handbook says that must not happen silently; test it by editing nothing).

### 6.6 Pitfalls

- Do not tell the second person what the first said.
- Do not smooth differences into a compromise statement; keep both texts.
- Leave the source version alone if the document is later revised; ask the developer to check that the old quote remains with its old version (HB L205).

### 6.7 What to send me

The filled s6.4 table; a screenshot of the exception list showing both accounts and the differs line; any wording the two people used for the SAME thing (useful for the app's vocabulary); anything that confused you in the form.

---

## 7. M7.2 - First-day field study

### 7.1 What it is and why it matters

**HB L245:** "Use the one-day protocol in the workspace chapter. Pretest prior knowledge, invite a practitioner to prepare an unseen exception, do an unaided explanation and use the established 4/5 rule with binding constraint correct."

**Acceptance (HB L245):** "Report enrolled, assessed, independent passes, help used, time and omissions. Keep scope at one investigated workflow. 'Industry mastered' requires evidence beyond the scoped result."

The ambition "master an industry in 24 hours" is only measured as one unit: explain one previously unfamiliar decision within 24 elapsed hours, apply it to a held-out case and name the evidence that would change the recommendation (HB L496). The protocol table is HB L498-505 ("a proposed session design, not an achieved performance claim").

### 7.2 Who and what beforehand

- **Learner(s):** someone with no working knowledge of the decision (AP exceptions, or the workflow you chose). Not a person who has seen the app or the answer key. How many: the handbook sets no number. One favourable case is a "documented example"; claims about typical learning need repeated observations and visible attrition (HB L519). My suggestion: aim for at least 3-5 learners and report every one, but do not wait for a larger number to run the first.
- **Practitioner:** someone who knows the real decision; prepares the unseen exception. (App role: **Practitioner**.)
- **Independent grader:** a second person who did not teach or coach the learner, so the assessment can be "independent". If you must grade yourself, set the reviewer role honestly (**Self / Operator / Independent / Practitioner** options in **Session context**); an "independent pass" in the counts needs an independent reviewer (`field.py`: `reviewer_role == "independent"`). The Predict panel's **Independent review** box refuses an assessor who is the learner.
- **Disqualifies:** prior practice with the exact exception; anyone who has seen the key; someone who cannot give 3 uninterrupted hours; someone who has not consented.
- **Need:** s2 and s3 done; a real or the closest pack case that the operator has corrected to match reality (RB s4.1); the practitioner's unseen exception on paper, sealed; a quiet room; a timer; the notes template (s7.4); a decision about the return delay (default 7 days; handbook 7-14 days, HB L504).
- **Time:** about half a day (RB s0); the explanation must be within 24 elapsed hours of the start (HB L503).

### 7.3 Step-by-step procedure

**A. Prepare (15 min before; RB s4.1)**
1. Back up. Open the real case (or the closest pack). Check route, units and costs against the operator's account; correct the model now (this is the operator's correction, not the learner's).
2. If a live trial might follow: in **Compare** press **Freeze comparison** and note the run id (RB s4.1).
3. The practitioner writes the unseen exception on paper and seals it. Nobody else sees it.
4. Create the learning cohort: **Field records** -> **Cohorts and people** -> **What it is for** = "First-day study and return (M7.2, M7.3)". Set **Declared return delay (days)** (e.g. 7), **Who grades**, **Criteria, fixed now**: "At least 4 of 5 rubric elements unaided, including the binding constraint; scored by the named grader." Press **Fix cohort**. If you will counterbalance current tool vs v4, fill **Comparison plan** (HB L519; arms "Current tool first" / "v4 first").
5. Enrol the learner (consent text, s3.2). Put the first case id in **First case (links the learning record)**.

**B. Pretest - before any teaching (RB s4.2; 5-10 min).** Say: "Before I show you anything, I will ask you to predict an outcome. I expect you to be unsure; a guess is fine. I will not help." Open the case, press **Predict the N-unit result**, let the learner answer BEFORE reveal. Ask: "How sure are you, from 1 to 5?" (G6: record confidence in notes). After the reveal, record score, whether help was used, and the time (the panel records score, binding-pool check and help). Do not coach.

**C. The protocol, following the time boxes (HB L498-505)**

Open **Field protocol** (`#open-protocol`). It shows "Case: <case key>" and a save status (autosaves 700 ms after your last keystroke; **Save draft now** exists; closing flushes it).

| Time box | What to do and say | What goes where |
|---|---|---|
| 0-30 min | Say: "Choose one decision from this workflow. Please write your explanation of it now, from memory, and rate your confidence." They write it unaided. Define cohort, outcome, observation window. | Step **1 · One real decision**; notes (confidence); the cohort you fixed in A.4 |
| 30-90 min | "Look at one ordinary case and one that was delayed, rejected or reworked. Follow it backward from the accepted output to who pays or benefits, who approves, the artifacts and the bottleneck." Do not point at buttons. | Step **2 · An ordinary case and a hold** |
| 90-180 min | "Change one thing on a branch. Predict first what will happen, then check." Invite the practitioner to name an omitted exception or incentive. | Step **3 · The next eligible cohort**, Step **4 · Freeze the baseline and the stop rule**, optional Step **5 · The live-trial decision** |
| By 24 h, notes hidden | Say: "Put your notes away. In three minutes, explain this decision to me as if I were the person who must approve it." Then hand over the practitioner's unseen exception (drawn AFTER the prediction): "Here is a case you have not seen. What would you do with it?" A justified hold is allowed. | Step **6 · The three-minute explanation** (five checkboxes + a note each); **Something the learner could not answer**; **The artifact or person that would settle it** |

Mark the rubric honestly (five checkboxes, each = named WITHOUT help):

| Element | Question you can use only if they have not answered it |
|---|---|
| Payer or output | "Who pays for this, or what does it produce, in one sentence?" |
| Accountable handoff | "Who can release the work, and what exactly do they receive?" |
| Binding constraint | "What actually limits the outcome today?" |
| Alternative trade-off | "What does the proposed change cost, and who carries it?" |
| Reversing observation | "What would you have to see to change this recommendation?" |

Rule: at least 4 of 5 unaided AND **binding constraint** correct (HB L503; app `PASS_THRESHOLD`). Asking the question verbally is help: if you ask it, the element is NOT unaided; add the hint under **Assistance received (hints, prompts, help)** (e.g. "told which pool to look at"). The "unseen exception" is scored separately ("Score the unfamiliar case separately", HB L503); use a second protocol assessment on the exception if it is a separate case, or note it in the rubric note (check how the developer wants it recorded).

In **Session context** fill: **Reviewer role**, **Frozen run this practice is about (optional)**, **Observer (who was present)**, **Observed at**, **Participant consent** and **Evidence visibility** (leave **private** unless shareable consent exists), **Assistance received**, **Evidence links (sources in this project)**.

Then: **Score the session** -> check the shown result -> **Finalize assessment**. Finalizing makes the assessment read-only and dated. A mistake is fixed with **Amend** (a new version; the old one stays visible as "Superseded"). Step 7 (**Commercial outcome**) is separate from practice credit: "interview invitation / paid pilot proposed / agreement / fee invoiced / cash received / no response / declined / unknown / not yet observed". For this study it is nearly always "not yet observed".

**D. Independent grading (recommended).** Ask the independent grader to open the case's assessment in the **Predict** panel's list and use **Independent assessor decision** (Assessor name, **Decision** accepted / revised / rejected / inconclusive, **Rationale**). It is stored beside, not over, the learner's own answer.

**E. Record the first-day session** in **Field records** -> **First day, return, use, proof** -> **First-day session (learning cohort)**: Learner, Case, **Started on**, **Whole session (minutes...)**, **Unaided explanation (minutes...)**, **A practitioner prepared the unseen exception**, **Help used (comma separated, blank if none)**, **What the learner omitted (write 'none observed' if nothing)**. Press **Record the first day**. (See G1: the pass link is missing in this form; tell the developer.)

### 7.4 Data to capture

```
Learner (initials) / cohort / consent said:
Pretest: score ___ / help used? ___ / time ___ / confidence (1-5) ___
Start clock time: ___   Explanation clock time: ___   Elapsed hours: ___   Active minutes: ___
Chosen decision (one workflow):
Corrections the operator made to the model before the session:
Practitioner-prepared unseen exception: yes/no   Drawn after the learner's prediction: yes/no
Rubric (unaided Y/N + note):  payer/output __  handoff __  BINDING CONSTRAINT __  trade-off __  reversing observation __
Count unaided: __ / 5    Binding constraint correct: Y/N    Pass (>=4 and binding): Y/N
Unseen exception scored separately: ___ / 5 (binding constraint Y/N)
Help used (every hint, with the time and your exact words):
Omissions (what a competent person would have covered and the learner did not):
Something they could not answer / what would settle it:
Commercial outcome (Step 7): ___
Grader (name/role, independent? Y/N):
Field protocol assessment id / time finalized:
Verbatim quotes (ONLY if permitted):
```

Also record people approached / consented / refused / no-show for the cohort (Cohorts and people tab).

Summary numbers for the final report (HB L245): enrolled ___, assessed ___, independent passes ___, help used ___, time ___, omissions ___.

### 7.5 Done

- At least one finalized Field protocol assessment, scored by someone other than the person who taught, plus the first-day record, plus the pretest.
- The Counts tab (after the developer links assessments, G1) shows first-day passes over enrolled and over assessed, help used, and any refusals.
- Scope stays "one investigated workflow".

**Does NOT count or must not be said:** "industry mastered" (HB L245: needs evidence beyond the scoped result; RB s4.4); a pass where you gave hints (not unaided); a practitioner exception the learner saw earlier; any claim of "learning" from one learner; a rehearsal participant.

### 7.6 Pitfalls and bias

- Helping: the temptation to rescue the learner is strongest at the explanation. Write down every cue.
- Teaching to the test: the exception must be unseen; seal it.
- Self-grading: you built the app. Use an independent grader if at all possible, and say so in the record.
- Rubric drift: do not decide the binding constraint after seeing the answer; write the expected answer in notes BEFORE the learner explains (my suggestion).
- Survivorship: if the learner gets tired and stops, record that (withdrew), do not drop them.
- Anchoring on the app's wording: avoid using the app's own terms ("binding pool") when asking.
- Elapsed time: the 24-hour clock is wall time; show it honestly (the panel shows wall time, active time and assistance count).

### 7.7 What to send me

For each learner: the filled s7.4 sheet; the Field protocol assessment id; screenshots of the finalized assessment and of the Counts tab; the unseen exception text (redacted); the pretest score and confidence; every cue you gave; the learner's explanation in your notes (verbatim only with permission); anything the learner could not find in the app; and the declared return date. Put them in `C:\Users\jerem\Documents\AXIOM-field\M7.2\<initials>\`.

---

## 8. M7.3 - Retention and transfer

### 8.1 What it is

**HB L246:** "Revisit after a declared delay and change industry surface details, scarce resource and authority. Counterbalance assignments across baseline and new UI where feasible. Capture latency, reasoning and a justified hold." **Acceptance:** "Answer cannot be copied from a previously shown key. Grade a blind transfer case separately, keep nonreturns in the denominator, and log what changed after one failed transfer." (Protocol row, HB L504: return in 7-14 days without the original hints.)

Plain words: a week or two later, does the learner still reason correctly on a NEW, structurally related case in which the industry details, the scarce resource and who has authority are different? Anyone who does not come back stays in the count as a non-return.

### 8.2 Who and beforehand

- The same learner(s) from M7.2 who completed a first-day record. A learner who never did the first day cannot be given a return.
- **Prepare a different case** for each learner in the app (a project the learner has not seen, with a different surface, resource and authority). Choose it from **Cases** or build a custom case, and do not show the first-day answer key. The app refuses a transfer on the same case as the first day (`invalid_transfer`).
- Decide who grades and keep them blind to which tool/arm the learner used if you counterbalanced (my suggestion; HB L246 "blind transfer case").
- Book the return for the due date: due date = first-day date + declared delay (the app computes **return due on** and the Counts tab shows it).
- **Time:** 30-45 minutes (RB s0).

### 8.3 Step-by-step procedure

1. On the due date (not before: an attempt before the declared delay is stored as "not independent", `transfer_result`), message the learner by the channel you agreed. Log your contact attempts (time, channel). If you cannot reach them after your pre-declared number of attempts (decide it before the study), do NOT delete them: in **Cohorts and people** -> **Withdrew, did not come, did not return** choose the person, **What happened**: "Did not return (only after the declared date)", "Unreachable", "Did not show" or "Withdrew", add a **Note**, press **Record**.
2. Meeting: say "I will give you a new case. You will not get hints or the earlier answers. Please think aloud." Do not show the earlier key.
3. Open the transfer case; run **Predict** blind; then open **Field protocol** for this case (a NEW case key) and do the same protocol steps as M7.2 (cohort before outcomes, freeze, unaided explanation, 4/5 rule). Start a stopwatch for latency.
4. Ask: "Would you release, hold or need more information? Why? What would change your mind?" A justified hold is allowed (note whether it was justified).
5. Finalize the protocol assessment for the transfer case. Reviewer role: honest. Independent grading as in s7.3.D.
6. In **Field records** -> **First day, return, use, proof** -> **Return on a different case (transfer)**: Learner; **Their first-day record**; **Transfer case (a different case)**; **Attempted on**; **The earlier answer key was shown** (tick only if true); **Hints used (blank if none)**; **What changed: industry surface**, **scarce resource**, **authority**; **Latency (minutes)**; **Their reasoning, in their words**; **Graded protocol assessment of this case**; **Justified hold** (Yes / No / Not applicable). Press **Record the return**.
7. If the return did NOT pass: **What changed after a failed return** -> choose the **Failed return**, **What changed** (teaching, hint, retry, model change or nothing, from the list), describe it ("write 'nothing' if nothing changed") and press **Record what changed**. The form says only a graded, independent, failed return takes this record; a return that used the key or a hint has nothing to log against.

### 8.4 Data to capture

```
Learner / first-day record id / declared delay / return due date / actual return date:
Contact attempts (date, channel, outcome):  -> if none succeeded: event type + note
Transfer case key (different from the first day?)  Y/N
What changed vs the first case:  industry surface ___  scarce resource ___  authority ___
Key shown? Y/N     Hints used? (exact words and time)
Blind to key? Y/N   Arm (if counterbalanced): current tool first / v4 first
Latency to a committed answer (minutes):   Total minutes:
Reasoning, verbatim only if permitted:
Justified hold: yes / no / not applicable   Why:
Rubric (unaided) x5:  ...   Pass (>=4 + binding): Y/N     Grader (independent? Y/N):
If failed: what changed afterwards (teaching/hint/retry/model change/nothing):
Protocol assessment id linked:
```

### 8.5 Done

- For each enrolled learner: either a graded, independent return record (passed or not passed) OR a recorded non-return/unreachable/withdrew event. The Counts tab shows "retention passes over due" and "non-returns" (`_learning_section`: due, returned, non_returns, passes_over_due).
- One logged "what changed" for every failed return.

**Does NOT count:** a return before the delay, with a key, with a hint or on the same case (the Counts tab calls these "not independent"); a transfer that you did not grade; a learner who "remembers the pack answer" supplies no independent transfer result (HB L504); dropping a non-returner from the count.

### 8.6 Pitfalls and bias

- Making the transfer case too similar: the handbook demands that surface, resource AND authority all change. Write the three differences before the session.
- Helping "a little" during the hold decision: log it as a hint and the attempt becomes not independent. That is correct.
- Counterbalancing: if you compare tools, randomize the order BEFORE enrolment and record it in **Assigned order** (this needs a comparison plan in the cohort). Equivalent assignments, distinct held-out cases, graders fixed before results (HB L519).
- Late retries of unreachable people: decide the rule up front, so you do not chase only the likely successes.

### 8.7 What to send me

The s8.4 sheet per learner; the protocol assessment id of the transfer case; a screenshot of the Return form after saving and of the Counts retention lines; the non-return events (with attempts); the text of the transfer case and how it differs; notes on where the learner went wrong first. Folder: `...\AXIOM-field\M7.3\<initials>\`.

---

## 9. M8.1 - Field-use qualification

### 9.1 What it is and why it matters

**HB L252:** "Have an operator choose a real decision, correct the model, and either run a bounded trial or decline. Record the most important missing observation and why. Separate the external-use gate from software release." **Acceptance:** "One dated operator decision and supporting evidence, including refusals or no access. A simulated pass cannot close this ticket."

The external-use gate is separate from the software release: the release is "a qualified engineering artifact"; the gate stays CLOSED until this decision exists (QUAL; REL). A refusal with a reason is a perfectly valid result (RB s6; app text "a refusal with a reason is a valid result").

### 9.2 Who and beforehand

- **Operator** who owns a real, current decision (AP release/hold) and can say yes or no to a trial. Role in the app: **Operator**, **Lead** or **Other** (the form offers exactly these).
- **For a trial:** an approver and a person who can stop it (may be the same person, but record both); a data custodian; an independent reviewer for the result (not the recorder).
- **Disqualifies:** someone with no authority to start a trial; someone who would run it only in a "pretend" mode (that is the simulated pass).
- **Need:** M2.1 done (it gives the real cases); a corrected model; a frozen comparison run; consent for the operator; a cohort of kind "Field-use decision (M8.1)".
- **Time:** about 2 hours of session plus the trial period (RB s0).

### 9.3 Procedure (RB s6)

1. Fix the cohort: **What it is for** = Field-use decision (M8.1). Enrol the operator with consent.
2. Sit with the operator at the real case (from M2.1). Say: "Please correct anything in this model that does not match how the case really works: route, units, costs, constraints, who has authority." Let them drive; you write down EVERY correction (what was wrong, what they changed). The corrections go in **How they corrected the model (write 'none' if none)**.
3. Ask: "Which fact would you most need to see before you trusted this on a live case? Why can't you see it today?" -> **The most important missing observation** and **Why it is missing**.
4. Ask for the decision, in words: "Would you run a small, time-limited trial on real cases, or decline? Either answer is useful." Do not push. (HB L252.)
5. **If the operator declines or has no access:** write the reason in their words. In **Field-use decision (operator)** choose **Declined** or **No access**, fill **Why not (a refusal with a reason is a valid result)**.
6. **If they agree to a bounded trial:** open **Trials** -> **Declare a bounded trial**. Fill (field names from the form): **Frozen run**; **Basis** (use "live trial" for a real trial; "synthetic example" and "operator replay" are labelled and do not close M8.1); **Owner role (who can approve and stop it)**; **Question**; **Eligible cohort**; **Excluded**; **Sample rule**; **Prediction (frozen now)**; **Rival explanation**; **Measures (one per line)**; **Stop if**; **Next review**; the controls **Who can approve it**, **Who can stop it**, **Period**, **Exception handling**, **Rollback**; and **Threshold**, **Baseline**, **Comparison method**, **Intended schedule**, **Data custodian**, **How shifted burden is measured**. A live trial needs every control filled; the message above the button names what is missing (RB s9). Press **Declare the trial**.
7. Write down the trial id.
8. In **Field records** -> **Field-use decision (operator)**: **Operator**, **Decided on**, **Decision** (Run a bounded trial / Declined / No access), **The decision they chose (reference)**, **How they corrected the model**, **The declared trial id** (trial) or **Why not** (refusal), **The most important missing observation**, **Why it is missing**, **Where the supporting evidence is held**. Press **Record the decision**.
9. During/after the trial period (not in the first session): record observations in the trial (see G5), and ask an independent reviewer (not the recorder) to **Verify** or **Dispute**. Never delete a failed trial; it stays on record.

### 9.4 Data to capture

```
Date of decision (dated!):                Operator (initials, role, authority):
Decision: bounded trial / declined / no access
Real decision chosen (reference, no names):
Model corrections (list each: what was wrong -> what it became):
Most important missing observation + why it is missing:
If declined/no access: reason in the operator's words; who else could decide:
If trial: trial id, frozen run id, basis (must be live trial), period, approver, stopper,
          stop rule, rollback, exceptions, data custodian, measures with numerators/denominators,
          prediction frozen on (date), rival explanation, eligible/excluded/sample rule
Trial observation (when it exists): figure, denominator, period, source and row locator, who recorded it,
          attribution limits, independent reviewer + verified/disputed + date
Where supporting evidence is held:
```

For the typed observation (G5), send the developer this block so they can enter it:

```
Measurement definition: key, kind (cash_collected / customer_time / handling_time / calendar_delay /
  contribution / conversion / throughput), unit, direction (higher/lower is better), eligible population,
  inclusion, exclusion, time window, missing-data rule
Measurement: role (baseline or intervention), period start/end, numerator, denominator (or quantity),
  uncertainty (if any), attribution limits, source id + row locator, recorded by (not the reviewer)
```

### 9.5 Done

One of:
- a recorded field-use decision that is a **declared bounded live trial** with a trial id (then, to be a complete result, a dated review of the observed result by a different person: HB L505 "At the agreed trial close" and the field milestone, HB L521: "a real preregistered outcome or a dated inconclusive result"); or
- a recorded **declined** / **no access** decision with the reason, the most important missing observation, and where the evidence is held.

Either one is a dated operator decision on a real case.

**Does NOT count:** a trial whose basis is "synthetic example" or "operator replay"; an operator who "agrees" but does not name an approver and stopper; a figure typed into the free-text observation as the whole evidence (historical report, G5); a reviewer who is the recorder (the app refuses it); the rehearsal flag.

### 9.6 Pitfalls and bias

- Do not argue the operator out of declining; it is a result. Never rephrase a decline as "not now" unless they said it.
- Do not "correct the model" yourself; the operator's correction is the evidence (RB s6).
- The prediction is frozen at declaration; do not edit it after seeing results (amendments are dated and need a reason).
- Include the shifted burden (who gets extra work). A "win" that moves work elsewhere is not a win (HB L621 risk line, trial field **How shifted burden is measured**).
- Keep a failed or stopped trial in the denominator; "stopped" and "inconclusive" are valid status values.

### 9.7 What to send me

The s9.4 sheet; the trial id and a screenshot of the declared trial; the corrections list; the date and wording of the decision; the typed-measurement block when results exist; the independent reviewer's verdict; where the evidence lives. Folder: `...\AXIOM-field\M8.1\`.

---

## 10. M8.2 - Destination-specific proof

### 10.1 What it is

**HB L253:** "Use the pilot, product-transfer and interview protocols. Log paid, declined, refunded, no-response and missing outcomes. Archive only with an approved scope and retention basis." **Acceptance:** "A buyer receipt supports the cash event. An operator measurement supports a process result. A hiring reviewer supports the assessment they actually made. No record substitutes for another."

The three protocols are the "Intended result" table in UX-10 (HB L511-515): (1) high-ticket workflow fix = pilot; (2) repeatable vertical product = product transfer; (3) career/interview. Each has its own artifact and its own observation list. The worked example is HB L573-579.

### 10.2 Which outcomes each destination can have (from the app: `PROOF_OUTCOMES`, `PROOF_SPEAKER`)

| Destination | Who may speak for it | Outcomes | What supports it |
|---|---|---|---|
| Pilot | **Buyer** | paid, declined, refunded, no response, missing | paid/refunded: the buyer's own cash receipt / refund record (a commercial artifact id) |
| Product transfer | **Operator** | measured, declined, no response, missing | measured: the operator's recorded measurement (a trial measurement id) |
| Interview | **Hiring reviewer** | assessed, declined, no response, missing | assessed: the hiring reviewer's own interview feedback (a commercial artifact id) |

Declined, no response and missing carry NO receipt: they are recorded as themselves. A signed order or an invoice is not cash (`record_destination_proof`: "A payment needs the buyer's cash receipt; a signed agreement or an invoice is not cash").

### 10.3 Who and beforehand

- **Pilot:** a buyer (budget owner) with a real problem you can offer a bounded, paid pilot to. Offer artifact: HB L513 - one buyer-owned problem, baseline and exclusions, ordinary and held case, proposed change, price and scope, responsible approver, measurable success, stop rule and rollback; ask for a time-bounded paid pilot or a clear decline. Use the app's pilot document from **Export** (HB L509 builders; destination-specific export).
- **Product transfer:** an operator at an independent site who will use a reviewed template; HB L514: permission-reviewed template with applicability envelope, operator role, local measurements, unsupported cases, setup effort, failure modes, version. A forked demo is NEVER a new paying account.
- **Interview:** a dated real posting, an anonymized work sample, an unaided three-minute explanation, an adverse case and one question for the employer (HB L515); a hiring reviewer who will give feedback on the sample.
- **For all:** permission and consent per destination (s3); a decided retention basis; separate people per destination (one buyer cannot speak for the interview, and vice versa).
- **Disqualifies:** someone who is a friend doing a favour with a pretend payment (synthetic); anyone who cannot or will not confirm in their own words/record.
- Create a cohort **What it is for** = Destination proof (M8.2) and enrol each speaker with the matching Role (Buyer / Operator / Hiring reviewer).

### 10.4 Procedure

1. **Prepare the artifact.** In **Export**, produce the document for the audience, check the claim wording (a hypothesis, a simulated margin, a self-report and a signed offer must not look like cash or verified learning; HB worker check "Check the claim"), and that the export carries the **synthetic** label if the case is synthetic. Do not send anything outward until the permission check passes.
2. **Make the offer / submission.** Pilot: send the offer and say, in your own words, "This is a time-limited pilot at [price/scope]. A clear 'no' is just as useful as a 'yes'." Interview: submit the sample for the real posting. Do not pressure. Record the date.
3. **Log every state, as it happens, as its own event**: use **Export** -> **Post-artifact tracking** (**Track after the artifact**: Paid pilot / Product transfer / Interview) to record **Decline** or **No response** with the **decision maker** named. For offers, orders, invoices, receipts and interview feedback there is no form (G4): keep the paper trail and send it to the developer (s10.7).
4. **Silence.** Decide a follow-up rule in advance (for example two follow-ups, then record "no response" at 14 days). When you reach it, record "No response" and keep it in the denominator. Never delete.
5. **Money (pilot).** Record separately: signed scope (not cash), invoice (not paid), receipt (the cash event, with the day it happened), refund (its own event, never netted out of sight), external delivery costs. The handbook worked example (HB L575): signed CAD 2,400 = signed scope, cash zero until paid; later 2,400 settled, 300 refunded, 450 external cost = CAD 1,650 before owner labour; valuing your own hours is a labelled assumption. Do not subtract labour twice. Every money row needs the day the event happened (`occurred_on`, required for invoice, payment and refund; the Counts tab buckets cash by that event month).
6. **Product transfer.** The operator measures a process result (a numerator/denominator over a period with a source). You enter the measurement via the developer (G4/G5); then the destination proof outcome **measured**.
7. **Interview.** After the reviewer's feedback, store their own feedback as the evidence (a source version, redacted); the proof outcome is **assessed**. Never attribute a job outcome to the app because it came after (HB L515).
8. **Record each outcome** in **Field records** -> **First day, return, use, proof** -> **Destination proof**: **Who speaks for it** (must match the destination's role), **Destination**, **Outcome**, the receipt id or measurement id when the outcome needs one, **Observed on**, **Note**, **Approved scope (needed to archive)**, **Retention basis (needed to archive)**, **Archive location (blank to keep nothing)**. Press **Record the proof**.
9. **Archive** only if scope AND retention basis are both written (the app refuses an archive location without them).

### 10.5 Data to capture (one row per outcome)

| Destination | Outcome | Date event happened | Amount + currency / measured result | Evidence (buyer receipt / operator measurement / reviewer feedback) | Who spoke | Scope approved | Retention basis | Archive location | Follow-ups made |
|---|---|---|---|---|---|---|---|---|---|
| pilot | paid / declined / refunded / no response / missing | | | | buyer | | | | |
| product transfer | measured / declined / no response / missing | | | | operator | | | | |
| interview | assessed / declined / no response / missing | | | | hiring reviewer | | | | |

Plus per pilot: offer date, decision maker, price and scope, signed date, invoice date and amount, receipt date and amount, refund date and amount, external costs with dates, delivery hours and elapsed time, buyer-confirmed outcome. Per product transfer: independent deployment count, acceptance, retention after the agreed window, setup/support effort, what each buyer declined. Per interview: posting date, submission, invitation, interview, follow-up, offer, interviewer feedback.

### 10.6 Done

- Each destination you ran has at least one recorded outcome with its OWN kind of evidence.
- Declined / no response / missing are recorded as such, and counted.
- Cash is reported as received over invoiced by currency and event month on the Counts tab; counts are given with any rate (HB L519).

**Does NOT count:** a signed agreement or invoice standing for cash; a buyer's praise standing for a measured process result; an operator measurement standing for a hiring assessment (or any substitution; the app refuses `substitution_refused` and `outcome_not_for_destination`); a synthetic record backing a real participant (refused); forked demos as new accounts; one favourable case standing for "typical" results.

### 10.7 Pitfalls and bias

- Counting only the pilots that closed. Log every offer, including silence.
- Timing: a job or payment arriving after your app is not caused by it (HB L515).
- Mixing currencies or periods: do not average percentages with different denominators (HB L410).
- Letting the buyer you know vouch for a different destination; the speaker role is enforced.
- Privacy: a receipt can contain bank details; store a redacted description as the Source and keep the original in `...\raw\`.

### 10.8 What to send me

For every outcome: the s10.5 row; the redacted receipt/feedback text; the underlying private location; dates; the money chain with currency; the follow-up log; and, for product transfer, the numerator/denominator, period and source row locator (s9.4 block). Send even when the news is "declined" or "no response". Folder: `...\AXIOM-field\M8.2\<pilot|transfer|interview>\`.

---

## 11. UX-11 - Test with people who did not build it

### 11.1 What it is

**HB L517:** "For an initial formative round, recruit a domain operator, an unfamiliar learner and a buying or hiring reviewer. Repeat with independent participants as findings stabilize. Record prior familiarity, device, accessibility accommodations, version and seeded versus field data. Have each start unaided from the landing screen, find the bottleneck, identify which claim is private, fork and stress a change, explain a hold, and produce the right artifact. Do not name the buttons in the task. Log start/end, intervention, first wrong turn, completed/assisted/abandoned, errors and the participant's words. Have the reviewer inspect the artifact blind to the authoring method where feasible. Ask 'Which decision would you make with this? Which fact would you verify first?' Retest each material correction with new participants."

Plain words: watch people who have never seen the app try to get real tasks done, without helping them, and write down exactly where they stumble. The result drives fixes; each material fix must be retested with NEW people. The method follows GOV.UK moderated usability testing (cited in HB L517).

### 11.2 Who and beforehand

- **Round 1 (formative): three people, one per role** - a domain operator, an unfamiliar learner, and a buying or hiring reviewer (HB L517; the app's **Participant is** list: A domain operator / An unfamiliar learner / A buying reviewer / A hiring reviewer). Later rounds: new independent people (not the same ones) after each material fix.
- **Disqualifies:** anyone who helped build, test, review or document AXIOM; anyone who has seen the app; anyone you coached beforehand.
- **Accessibility:** ask for accommodations they use (their own device, screen magnification, keyboard-only, screen reader). The handbook also asks for a consenting screen-reader user on their usual device (HB L490, UX-07); a screen-reader participant is separately external (s12). Record accommodations even if "none" (the form requires text).
- **Data:** decide per participant: **Seeded example** (a catalog pack) or **Field data** (a real, permitted case). Participants never see another person's real data.
- **Device:** your laptop with the study copy (the app is loopback-only). Record its screen size/browser; if the participant uses their own device (needs screen sharing or a network setup the developer must provide), say so (check).
- **Start state:** each participant must start "unaided from the landing screen". That screen ("Start with a decision") appears only when the database has no projects (UX plan: `#start-gate`; `Blueprint.tsx`). Practical pattern: run each participant session in a fresh, empty data directory (`serve --data-dir <new folder>`), and enter the Usability session record afterwards in your study project. Keep the participant's data directory with their session id.
- **Roles in the room:** you are the facilitator; ask a second person to take notes if possible. Never say you built it.
- **Materials:** consent text; a participant sheet with the five tasks (s11.3), worded as goals; a stopwatch; the notes template (s11.4); screen recording only with explicit permission.
- **Time:** 45-60 minutes each.

### 11.3 Procedure (script)

**Opening (5 min).** Read aloud:

> "Thank you. This is a test of the software, not of you. Nothing you do is wrong; if something is confusing, that is a problem with the software and it helps me. I will not help you or answer questions about how it works, because I need to see what happens when you are on your own. Please think aloud: say what you are looking at, what you expect and what you are unsure of. You can stop at any time. [consent text, s3.2]"

Ask the pre-session questions and record the answers verbatim: prior familiarity with decision tools or this workflow; device and browser; accommodations; whether they have seen AXIOM (must be no).

**Task framing.** Give a one-line scenario, e.g. "You work in accounts payable. A supplier's invoice is stuck. Here is a notebook for the situation." Then give tasks ONE AT A TIME as spoken goals, not button names. Start the stopwatch at the first screen the participant sees (the landing screen).

The app's five tasks (`USABILITY_TASKS`) and spoken wording (do not name any control):

| App key | Say exactly |
|---|---|
| Find what limits the work | "Please tell me what is limiting how much work gets done here, and how you know." |
| Say which claim is private | "Which of the statements in this notebook should NOT be shared outside the company, and how can you tell?" |
| Try a change and stress it | "Suppose you wanted to try a different way of working. Try it without damaging the original, and see whether it still holds up when conditions get worse." |
| Explain why a case is held | "One case is on hold. Please explain to me why." |
| Produce the right artifact for the reader | "Your reader is [the person who must approve / the buyer / the hiring reviewer]. Make something you could give them." |

**Do NOT:** name a button, panel or tab; point at the screen; say "try clicking...", "use the Compare button", "that is under Sources"; explain terms. If they ask "where is...", say "What would you try?". If they are stuck for more than your pre-set limit (for example 3 minutes), give the smallest hint, write down exactly what you said and mark the task **Assisted**; if they give up, mark **Abandoned**.

**During each task, write:** clock start/end, every intervention (what you said, when), the **first wrong turn** (the first thing they did that moved away from the goal, and where), errors, and their words (verbatim, if permitted).

**After the tasks (5 min).** Ask open questions: "What was the most confusing moment?", "What would you tell a colleague this tool is for?", "What surprised you?" Do not defend the app.

**Blind artifact review (separate person).** Give the reviewing person (buying or hiring reviewer; NOT the participant) the artifact the participant produced, and do not tell them whether it was made by a person, a template or you. Ask exactly: **"Which decision would you make with this? Which fact would you verify first?"** Record their words. "Blind to the authoring method where feasible" (HB L517): do not tell them which participant, whether they were assisted, or which method.

### 11.4 Data to capture

Record in the app: **Field records** -> **Usability session** -> **Usability session (a person who did not build it)**:

| App field | What to put |
|---|---|
| **Participant** | enrolled in a **Usability sessions (UX-11)** cohort with role Usability participant |
| **Participant is** | operator / learner / buying reviewer / hiring reviewer |
| **Facilitator** | you |
| **Prior familiarity** | verbatim |
| **Device** | model, screen size, browser |
| **Accessibility accommodations (or none)** | verbatim |
| **App version** | commit hash AND the on-screen chip text |
| **Data** | Seeded example / Field data |
| **Started / Ended** | dates (clock times go in notes, G7) |
| **Active minutes** | stopwatch |
| **Started unaided from the landing screen** | tick only if true |
| For each task: **Result** (Not attempted / Completed / Assisted / Abandoned), **Interventions** (count), **What the facilitator did**, **First wrong turn**, **Errors**, **Their words** | as logged |
| **Outcome the facilitator observed** | Completed (all five completed AND started unaided; the app refuses otherwise) / Assisted / Abandoned |
| **Review the artifact they produced**: **Session**, **Reviewer (not the participant)**, **Blind to how the artifact was made**, **Which decision would you make with this?**, **Which fact would you verify first?** | as asked above |

Paper/notes extras: clock time per task, screen recording reference, screenshots of the artifact (G8), the exact hint words, and any bug you saw (steps to reproduce, what you expected, what happened, screenshot).

### 11.5 Done

- Round 1: all three role types completed a session each, with every field above recorded, honest result per task (no softening of "assisted"), and a blind review of at least the artifact tasks.
- A prioritized list of issues, each tied to a first wrong turn or quote.
- For each material correction the developer makes: a NEW round with NEW participants (HB L517 "Retest each material correction with new participants"). The ticket is not closed by round 1 alone.

**Does NOT count:** a session where you demonstrated the app first; a participant who built, tested or reviewed AXIOM; a "Completed" outcome with any task assisted; a retest with someone who already took part; a screen-reader claim without a screen-reader user (QUAL: not run).

### 11.6 Pitfalls and bias

- **Leading:** naming buttons is the cardinal sin (HB L517). Also avoid "Did you notice the...?".
- **Helping too much / too soon:** count silence as thinking; wait.
- **Defensive reactions:** do not explain the design; write it down.
- **Single participant fallacy:** a participant's quirk is not a finding until another stumbles at the same point; but note one-off severe failures.
- **Seeded data hides problems that real data shows,** and the reverse: record which you used (the form has a field).
- **Confusing blindness:** the blind review reader must not be the same person who watched the session.
- **Time zone of "start":** the app takes only a date; keep clock times.
- **Privacy:** screenshots may contain real case data; redact before sharing.

### 11.7 What to send me

For each session: the completed session in the app (or the paper sheet if entry was not possible), the five tasks with result, interventions, first wrong turn, errors and quotes, the participant's exact words about the most confusing moment, the blind reviewer's two answers, the produced artifact file, screenshots, bug reproductions, and an overall list of "places three people got stuck". Folder: `...\AXIOM-field\UX-11\round1\<P1..P3>\`.

---

## 12. Other external items (one paragraph each)

- **Screen-reader user (UX-07 / UX-11).** The handbook asks for a consenting screen-reader user on their usual device (HB L490). QUAL records keyboard, 360/900/1366 px, 200% zoom, forced colours and reduced motion as passed and the screen-reader user as "**not run**". Run it as a UX-11 participant with that accommodation recorded; documented in QUAL "Assistive navigation (UX-07)" and `docs/v4/2026-12-10_DRIFT_REPORT.md`.
- **Live hosted provider.** The hosted smoke has not been run; the gate clears provider settings and the app runs on the fixture adapter (QUAL; REL). How to check and spend is in `docs/v4/LIVE-PROVIDER.md` (`axiom smoke --check`, then `--action deconstruct`; needs a key and `AXIOM_LIVE_MODEL=1`; a $0.25 request cap and $1.00 daily cap by default). Only you can authorise spend and supply the key; never commit it.
- **Real UCI / BPI / O*NET files.** The pinned recipes (`scripts/recipes/README.md`) run only against local copies; the CI fixtures are labelled synthetic and the public-data gate stays open until real copies are placed and the derived sample is independently reconciled (HB L204). You download the real datasets (check each licence), run the recipe commands in `scripts/recipes/README.md`, and send the provenance JSON.
- **Blinded human reviewers (EVAL).** The model evaluation needs two human reviewers blind to the provider label to score usefulness, rival quality and entailment, with adjudication and inter-reviewer agreement recorded (HB EVAL-1, line 436-440 area; `EVALUATION-MEASURES.md` is generated and is a fixture smoke, N = 23, not a population rate). This is separate from the UX-11 blind artifact review.
- **Weight tuning (EVAL-2).** Only justified by a repeatable residual behaviour and a dataset of independently reviewed examples with documented training permission (HB L442). Nothing in this guide authorises collecting training data; do not do so without the developer and explicit permission from each source.

---

## 13. Where the handbook, the runbook and the app disagree (and how this guide handled it)

| # | Disagreement | Treatment |
|---|---|---|
| D1 | Runbook s3.2 says record the interview in **Field log** and the graph; the real instrument is **Field records** -> **Interview record** (the Field log is an observation log with Basis/Verdict/Share). | This guide uses Interview record; Field log optional. |
| D2 | Runbook s4.3 lists Field protocol steps but says the pretest is run in "Predict" and the first-day link to the protocol; the web first-day form cannot link either (G1, G2). | Documented as gaps; developer to link. |
| D3 | Runbook s6 says record the trial observation "figure, denominator, provenance" in the trial; the Trials panel box is free text and makes a "historical report" (G5). | Documented; typed measurement via developer/API. |
| D4 | Runbook s7 (M8.2) implies receipts can be logged; the web app only logs decline / no response (G4). | Documented. |
| D5 | Handbook UX-11 says "start/end" and "first wrong turn" per task; the app stores dates only (G3, G7). | Keep clock times in notes. |
| D6 | Handbook L500 asks for a confidence rating at step 0; no field (G6). | Notes. |
| D7 | `v4-completion` is merged into `master` (merge `592a75f`); the runbook pins the gate-receipt commit (`6cabf1e`), whose tree `master` contains. | Use `master` at or after the receipt commit; write the exact hash on each session sheet. |
| D8 | Runbook says docs: "write the redacted evidence into docs/v4/ (one page per ticket)"; there is no `docs/v4/field/` folder today. | Private folder defined by RB s8; `docs/v4/field/<task>/` proposed only (check). |
| D9 | Runbook Appendix B says "M7.2 pass: >=4 of 5 unaided and binding constraint"; code uses `PASS_THRESHOLD`. Handbook says "established 4/5 rule". | Consistent; threshold is 4. |

---

## 14. How to hand results back

1. Back up the database (s2.4) and copy the backup to the private folder.
2. Make sure each task folder has: the filled template, the consent record, the artifacts, screenshots. Redact names and customer data first.
3. Send me, in one message per task: the folder path (or pasted numbers), the list of session ids/trial ids/assessment ids, the "What to send me" list for that task (sections 5.7, 6.7, 7.7, 8.7, 9.7, 10.8, 11.7), and a 5-line "what surprised me" note. Include the gaps G1-G8 you hit.
4. I will: write the redacted evidence page per ticket in `docs/v4/`, link the first-day pass and pretest (G1-G2), key in the receipts/measurements (G4-G5), update `QUALIFICATION.md` and the release dossier, and leave open every claim a receipt does not support (RB s8).
5. Do NOT commit the database, raw exports or personal data (RB s8). Do not remove the study copy until the evidence is recorded; then `git worktree remove C:\Users\jerem\AXIOM-field` after archiving the database.

---

## 15. Checklists

### M2.1
- [ ] Study copy running; backup taken; study project created
- [ ] Cohort fixed (Decision interview) before enrolling
- [ ] Consent said and recorded; quote permission asked separately
- [ ] Last ordinary release: case, artifact (date, location, shareable), owner, disposition
- [ ] Last difficult hold: same + who could override
- [ ] Contrary example; period covered; whose time is costly; stop errors
- [ ] Friction sentence only if permitted (and by whom)
- [ ] Interview recorded; ordinary and hold show "walkable"; reported practices labelled
- [ ] Notes and artifacts filed privately; backup taken; sent to developer

### M2.4
- [ ] One exception chosen; worker and acceptor interviewed separately
- [ ] Two accounts recorded with evidence dates
- [ ] Disagreement recorded: fields, date, next observation, scoped unknown
- [ ] Nothing marked verified; both accounts visible in the exception list

### M7.2
- [ ] Practitioner's unseen exception sealed; learning cohort fixed with declared delay
- [ ] Learner consented; pretest done before teaching; confidence noted
- [ ] Protocol steps 1-5 filled; unaided three-minute explanation with notes hidden
- [ ] Rubric marked honestly; every hint logged; reviewer role honest; independent grader if possible
- [ ] Assessment finalized; first-day record entered; omissions written
- [ ] Enrolled/assessed/passes/help/time/omissions summary; no "mastered" claim

### M7.3
- [ ] Return due date known; contact attempts logged
- [ ] Different case prepared (surface, resource, authority differ); no key shown
- [ ] Transfer protocol finalized and graded; return recorded with latency, reasoning, hold
- [ ] Failed return -> "what changed" logged; non-returns recorded as events
- [ ] Counts tab read and sent

### M8.1
- [ ] Field-use cohort fixed; operator enrolled; real decision chosen
- [ ] Model corrections written; most important missing observation and why
- [ ] Declined/no access with reason, OR live trial fully declared (all controls) with frozen run
- [ ] Decision recorded with a date; evidence location written
- [ ] After the period: typed observation sent; independent review done

### M8.2
- [ ] Destination cohort fixed; each speaker has the matching role
- [ ] Artifact built with correct audience and synthetic labelling; permissions rechecked
- [ ] Every offer logged; follow-up rule applied; silence recorded as no response
- [ ] Money chain with event dates and currency; refunds separate; costs recorded
- [ ] Each outcome recorded with its own kind of evidence; scope and retention basis before archiving

### UX-11
- [ ] Participants independent of the build; three roles for round 1
- [ ] Consent; familiarity, device, accommodations, version, data basis recorded
- [ ] Started unaided from the landing screen; tasks spoken as goals; no button named
- [ ] Per task: result, interventions, first wrong turn, errors, quotes, times
- [ ] Blind artifact review with the two exact questions
- [ ] Issue list sent; after each fix, retest with new participants

---

## 16. Source index

Handbook lines: M2.1 L202; M2.4 L205; M7.2 L245; M7.3 L246; M8.1 L252; M8.2 L253; UX-11 L517; one-day protocol L494-505; UX-09 L507; UX-10 L509-515; UX-12 L519; field milestone acceptance L521; PROOF-1 L396-402; PROOF-2 L404-408; worked example L573-579; field test table L621; fixtures L623; recruitment timing L172; external-use gate L252; "What counts as complete" L662.

Repository: `docs/v4/HUMAN-STUDY-RUNBOOK.md`; `docs/v4/QUALIFICATION.md`; `docs/v4/EVALUATION-MEASURES.md`; `docs/v4/2026-12-09_M2-EVIDENCE.md` (data repairs only; no field evidence), `..._M7-EVIDENCE.md`, `..._M8-EVIDENCE.md`; `docs/v4/UX-REDESIGN-PLAN.md` (covers UX-01...UX-08; it does not define UX-11 sessions); `docs/v4/2026-12-09_RELEASE.md`; `docs/v4/2026-12-10_DRIFT_REPORT.md`; `docs/v4/LIVE-PROVIDER.md`; `scripts/recipes/README.md`; `STATE.md`. Code: `web/src/panels/FieldRecordsPanel.tsx`, `FieldRoster.tsx`, `InterviewRecord.tsx`, `UsabilitySession.tsx`, `FieldSessions.tsx`, `FieldProtocolPanel.tsx`, `ProtocolPracticeFields.tsx`, `AssessorDecision.tsx`, `FieldTrialPanel.tsx`, `ArtifactTracking.tsx`, `FieldDenominators.tsx`; `web/src/domain/fieldRecords.ts`; `api/axiom/field.py`, `engagements.py`, `proof_routes.py`.
