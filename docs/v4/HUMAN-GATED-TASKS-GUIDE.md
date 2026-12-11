# AXIOM v4 - solo-developer guide to the human-gated tasks

For: the project owner, working completely alone: no operators, learners, buyers, reviewers or participants, and no outside resources. You play every role.
Tickets covered: **M2.1, M2.4, M7.2, M7.3, M8.1, M8.2, UX-11**.

**What this guide is.** A practical companion to `docs/v4/HUMAN-STUDY-RUNBOOK.md`, rewritten for one person. The runbook says what the handbook wants recorded. This guide says how one person can run the same protocols as closely as possible, how to keep that one person from fooling themselves, and what the result is and is not worth.

**The one rule above all the others.** Everything you produce alone is a **solo proxy**. It does not close any of these tickets. It must never be recorded, described or exported as field evidence, as verified, or as a pass. Section 1 says task by task what stays open. Section 3.6 says how to label solo data so it cannot be mistaken for the real thing.

**How to read the citations.**

- `HB L202` = the handbook `C:\Users\jerem\Downloads\AXIOM-v4-Implementation-Handbook.md`, line 202.
- `RB s3` = `docs/v4/HUMAN-STUDY-RUNBOOK.md`, section 3.
- `QUAL` = `docs/v4/QUALIFICATION.md`. `M7-EV`, `M8-EV` = `docs/v4/2026-12-09_M7-EVIDENCE.md`, `..._M8-EVIDENCE.md`. `REL` = `docs/v4/2026-12-09_RELEASE.md`.
- **Bold** words are real button, tab or field names in the app (taken from `web/src/panels/*.tsx`).
- "(check)" marks something I could not confirm from the files. Try it before relying on it.

---

## 1. What solo work can and cannot prove

Read this first. It is deliberately blunt.

| Task | Solo version | What it proves | What stays open | What would close it later (smallest outside step) |
|---|---|---|---|---|
| **M2.1** Agree on a decision | A self-authored, realistic AP case file set (release, hold, contrary example) written and sealed in advance, then "walked" by you later from the artifacts alone; public AP policy documents kept as reported practice | The Interview record captures every field the handbook asks for; a reviewer can walk from case to artifact, owner and disposition when the data is complete, and the app shows "not walkable" when it is not | Any claim that a real operator agreed a real decision. A self-written case is not a real last release. Public policy is only "reported practice" | One conversation with one person who really releases or holds invoices, 60-90 minutes, using the same form |
| **M2.4** Resolve two perspectives | Two independent published documents from different roles (for example a supplier payment FAQ and a company AP policy) treated as the two accounts of one exception; plus a hands-on check that replacing a source version keeps the old quote | The form shows both accounts, the fields they differ on, a scoped unknown and a next observation; the "old quote survives a new source version" behaviour works | That the person doing the work and the person accepting the output were asked about the same exception. Published documents are not interviews | The same two questions put to a worker and an acceptor (two short conversations, or one person each) |
| **M7.2** First-day field study | You are the learner, in a domain you honestly do not know; the unseen exception is drawn at random from a pool you prepared and sealed at least 7 days earlier from public sources; grading is done by you days later, blind, against a sealed key | The protocol runs end to end inside 24 hours; the records capture pretest, help, time, omissions and rubric; the app supports the flow; you get a self-evidence baseline | Any claim of learning by a person who did not build the tool. Independent passes are zero by construction (you are the learner and the grader). "Industry mastered" is not supportable | One real learner who did not build AXIOM, plus one independent grader, on the same protocol |
| **M7.3** Retention and transfer | You return after the declared delay (7-14 days) to a transfer case whose surface, scarce resource and authority are filled in by a pre-written random transform; blind graded later | The delay, the non-return rule, the "different case" refusal, latency, hold and "what changed" records all work; you get a self-retention baseline | Retention in anyone else. Your own memory of the build, the key and the test makes it a weak proxy | The same learner as in M7.2 returning after the delay |
| **M8.1** Field-use qualification | A rehearsal of both paths: (a) corrections found against a sealed list of planted model errors, a declined and a no-access record with reasons, a trial declared with basis "synthetic example"; (b) optionally, a real decision of your own, recorded as "builder-operated" | The model-correction capture, the decline path, the trial-declaration controls and the "synthetic cannot close" labelling all work | The ticket itself. HB L252: "A simulated pass cannot close this ticket." A decision by the builder is not an independent operator decision | One operator who owns a real decision saying yes or no to a bounded trial (or declining with a reason) |
| **M8.2** Destination-specific proof | The full record path run on **synthetic** artifacts: pilot paid / declined / refunded / no response / missing; product transfer measured / declined / ...; interview assessed / declined / ... Plus the HB L575 money chain reconciled on the Counts tab | The bookkeeping works: each outcome takes only its own kind of receipt, substitution is refused, silence stays in the denominator, cash is bucketed by event month | Any buyer receipt, operator measurement or hiring-reviewer assessment. No synthetic row is any of those | One real buyer, operator or hiring reviewer giving their own receipt, measurement or feedback, one destination at a time |
| **UX-11** Test with people who did not build it | Cold-start self-test after a wait of at least 1 week with tasks written before the wait, screen recorded; cognitive walkthrough and heuristic evaluation as named expert-review methods; blind artifact review after a delay | The first wrong turns, errors and time on task a builder still hits even after forgetting; a list of usability defects found by two inspection methods; the form works | The ticket's whole point is "people who did not build it". You cannot become unfamiliar with your own product. The result is an expert review, not a usability test | Three outside people (operator, learner, buying or hiring reviewer), 45-60 minutes each, then retest each material fix with new people |

**In one sentence:** solo work can prove the machinery works and give you a baseline; it cannot prove that anyone else gets value from it.

### 1.1 What a solo result may and may not be called

| You may write | You may not write |
|---|---|
| "Solo proxy - does not close M7.2." | "M7.2 pass", "verified", "field evidence" |
| "The protocol runs end to end; the app records X." | "Learner passed", "independent pass" |
| "Self-evidence baseline: I scored 4/5 on a sealed key, graded blind 6 days later." | "Industry mastered", "learned it in 24 hours" |
| "Synthetic paid pilot, recorded to test bookkeeping." | "Paid pilot", "revenue", "buyer receipt" |
| "Expert review found 11 defects." | "Usability tested", "participants completed" |

Every solo record gets the label `SOLO PROXY - does not close <ticket>` (section 3.6 says where).

### 1.2 The part of M2.4 you can actually settle alone

HB L205 has two halves. The first ("two supported accounts and a scoped unknown") needs two people in the field. The second is software behaviour: "Replacing a source version cannot silently replace an old quote or advance the verification state." You can test that second half yourself (section 8.4), and it is real evidence about the software, not about people.

---

## 2. Overview, order and schedule

### 2.1 The seven tasks

| Task | Roles you play | Your active time | Waiting you must build in | Depends on |
|---|---|---|---|---|
| **M2.1** | Author of the case set (day 0); reviewer who walks it (day 7+) | 2 h writing, 1 h walking | at least 7 days between writing and walking | none |
| **M2.4** | Reader of two published documents; checker of source versions | 1.5 h | none | M2.1 (optional) |
| **M7.2** | Author of the exception pool (day 0), learner (day 7+), grader (day 10+) | 2 h pool, 3-4 h session, 1 h grading | 7+ days pool to session; 3+ days session to grading; the session must finish within 24 h | pool prepared |
| **M7.3** | Learner again, grader again | 1 h + 45 min grading | the declared delay (7-14 days) after M7.2; 3+ days before grading | M7.2 |
| **M8.1** | Author of planted errors (day 0), operator (day 7+) | 2 h + 2 h | at least 7 days between planting and finding | M2.1 (for the case) |
| **M8.2** | Author of synthetic scenarios, then bookkeeper | 3 h | none; but write the scenarios before you enter any record | M8.1 (natural) |
| **UX-11** | Task writer (day 0), cold-start user (after 1+ week), inspector, blind reviewer | 1 h + 1.5 h + 2 h inspection | at least 7 days between writing tasks and attempting them unaided | stable build |

### 2.2 Schedule (about 5 weeks, mostly waiting)

The waiting is the point: it is the only thing that makes you a little less of an author and a little more of a reader.

| When | What |
|---|---|
| Day 0 (half a day plus an evening) | Setup (s4). Pre-register everything (s3.1). Write and seal ALL the prepared material: M2.1 case set, M7.2 exception pool and key, M7.3 transform table, M8.1 planted-error list, M8.2 scenarios, UX-11 task sheet (no button names), the M7.2 expected-answer key. Log every hash (s3.2). Log the randomisation draws that are allowed at this stage (s3.3) |
| Day 1-2 | M2.4 (public documents, no wait needed). UX-11 expert review: cognitive walkthrough and heuristic evaluation (you are inspecting, not unfamiliar, so no wait needed) |
| Day 8 or later | UX-11 cold-start run. M2.1 walk. M8.1 operator rehearsal. Draw the M7.2 exception, run the M7.2 session (finish within 24 h) |
| Day 11 or later | Grade M7.2 blind (3+ days after the session) |
| Day 8 + declared delay (7-14 days) | M7.3 return. If you miss the grace period you set in advance, it is a non-return, not a reschedule |
| 3+ days after M7.3 | Blind-grade M7.3. Blind-review the UX-11 artifacts |
| Any time after day 1 | M8.2 bookkeeping run |
| End | Bring everything to the developer session (s16) |

### 2.3 What "closing" means here

A ticket closes only when the developer can write the matching evidence page from real records of real people (RB s8, Appendix C). Nothing here closes a ticket (QUAL: "external-use gate is closed until a real operator decision and its evidence exist"). The solo kit's value is that the first real conversation then goes smoothly and the app does not surprise you in front of a stranger.

---

## 3. The solo bias-control kit (read once, use everywhere)

One person playing author, subject and grader will fool themselves unless the roles are separated by time, by sealing and by chance. These are the controls. Each task section says which ones to use.

### 3.1 Pre-register before each session

Write this in a file BEFORE the session and seal it (s3.2). Keep it short.

```
Task / ticket:                      Date written:
SOLO PROXY - does not close <ticket>
Hypothesis (one sentence, can be false):
What result would count as the protocol working:
What result would count as the protocol or app failing:
Pass rule (e.g. >=4 of 5 unaided and binding constraint correct):
Stop rule (e.g. stop if more than 3 min stuck on one task; stop if 24 h elapse):
Help rule (what counts as help; every cue is logged with time and exact words):
Grader role and when (e.g. me, blind, >=3 days after session):
Delay length and grace period (e.g. 10 days, grace 3 days; after that it is a non-return):
Randomisation to be used (what, how, logged where):
What I will NOT do (e.g. re-read the key, re-open the pool, change the rubric after seeing the answer):
```

### 3.2 Seal and hash

To seal a document (an answer key, an exception pool, a transform table, a pre-registration), save it, hash it, and write the hash and time in a log. You can later prove the file was not edited after the hash was logged.

```powershell
function Save-Seal([string]$Path) {
  $h = (Get-FileHash -Path $Path -Algorithm SHA256).Hash
  "$(Get-Date -Format o)  $h  $Path" | Add-Content C:\Users\jerem\Documents\AXIOM-solo\SEAL-LOG.txt
  $h
}
Save-Seal C:\Users\jerem\Documents\AXIOM-solo\M7.2\key.md
```

The built-in alternative for a single file is `certutil -hashfile key.md SHA256`. To check later, hash again and compare to the log line.

Make the log harder to backdate: email each new hash to yourself the same minute (the mail server timestamps it), and keep a copy of `SEAL-LOG.txt` in the private git repo `C:\Users\jerem\Documents\AXIOM-solo\` (separate from the axiom repository; never commit it to axiom). Be honest about the limit: nothing stops a determined person from cheating themselves. These controls catch accidents and wishful memory, not intent.

After sealing, **do not open the sealed file again** until the stage that needs it. Do not "just check". If you do open it, write that in the log with the time and why; it weakens the control and the result must say so.

### 3.3 Randomise and log before the session

Never choose by feel. Draw with PowerShell and paste the output into the randomisation log BEFORE you start the stage the draw is for.

```powershell
# pick one of 8 exception cards
Get-Random -InputObject 1,2,3,4,5,6,7,8
# coin flip for arm order
Get-Random -InputObject 'current-tool-first','v4-first'
# a random 8-character id
-join ((48..57)+(97..102) | Get-Random -Count 8 | ForEach-Object {[char]$_})
```

Randomisation log (one line per draw):

```
Time (ISO) | What was drawn | Options | Result | Why this draw | Sealed file hash it refers to
```

Draw only at the moment the draw matters (the exception card after the prediction is committed; the transform values on the return day). Save the log and seal it at the end of each session.

### 3.4 Role separation by time

| Role | When it must happen | Rule |
|---|---|---|
| Author (writes case, key, pool, tasks) | day 0, at least 7 days before the subject role | Write the key at the same time as the case. Seal both. |
| Subject (learner, operator, cold-start user) | day 8 or later | Do not re-read the key or the pool. Notes hidden for unaided parts. |
| Grader | at least 3 days after the subject session | Grade the anonymised transcript (s3.5) against the sealed key. Do not look at the original timing, mood or screen. |

The gaps are minimums. Longer is better. Put each stage in your calendar on day 0.

### 3.5 Blind grading by shuffle and anonymise

When you have several outputs (explanations, artifacts, transfer answers), strip them of identifying detail and grade them in random order with random file names.

```powershell
$src = 'C:\Users\jerem\Documents\AXIOM-solo\M7.2\outputs'      # one text file per output
$dst = 'C:\Users\jerem\Documents\AXIOM-solo\M7.2\blind'
New-Item -ItemType Directory -Force $dst | Out-Null
$map = foreach ($f in (Get-ChildItem $src -File | Sort-Object { Get-Random })) {
  $id = -join ((48..57)+(97..102) | Get-Random -Count 8 | ForEach-Object {[char]$_})
  Copy-Item $f.FullName (Join-Path $dst "$id.txt")
  [pscustomobject]@{ id = $id; original = $f.Name }
}
$map | Export-Csv C:\Users\jerem\Documents\AXIOM-solo\M7.2\mapping.csv -NoTypeInformation
```

Before copying, make sure the file text itself has no header such as "arm: v4" or "attempt 2" (delete those lines from the text you will grade; keep the original). Move `mapping.csv` out of sight, hash it, and open it only after the grades are written down. Seal the grades before opening the mapping.

With only a handful of outputs, one person cannot be fully blind: you may recognise your own phrasing. Say so in the result ("recognised own wording in 2 of 5").

### 3.6 Label everything as a solo proxy

Use all of these, not one:

1. **Separate data directory.** Never type solo data into the database you will later use for real field records.
   ```powershell
   cd C:\Users\jerem\AXIOM-field
   uv run --project api python -m axiom serve --port 8000 --data-dir C:\Users\jerem\AXIOM-solo-data
   ```
   The real field database stays at `C:\Users\jerem\AXIOM-field\data\axiom.db` and is untouched until a real person takes part. A fresh solo data directory also gives you the landing screen again (needed for UX-11). If you want separate solo runs, use a new folder each time (`AXIOM-solo-data-ux1`, ...).
2. **Project name.** Name the study project `SOLO PROXY - not field evidence`.
3. **Rehearsal flag.** Enrol yourself with initials `SELF` and tick **Rehearsal participant (listed, never counted)** so no solo row can enter the Counts tab denominators. (check) The Usability session form may also accept a rehearsal participant; try it.
4. **Synthetic labels.** Case references start `SYNTHETIC-`. Use the **Seeded example** option, never **Field data**, in the Usability form.
5. **Notes.** Every notes file starts with the line `SOLO PROXY - does not close <ticket>`. Every free-text **Note** field in the app starts with `SOLO PROXY:`.
6. **No second identity.** The app refuses a reviewer who is the learner or the recorder. Do not defeat that by typing a different set of initials. Record the reviewer role honestly (**Self**). If the app refuses, that refusal is the correct answer to "can I grade my own pass?".
7. **Export check.** If you export anything from a solo database, check the synthetic or proxy label survives in the export. A missing label is a bug to bring to the developer.

### 3.7 Record yourself

Screen-and-voice record every subject session (Windows: `Win+Alt+R` Xbox Game Bar, or OBS). It shows the real timing, the first wrong turn and any peeking. Keep recordings in the private folder, never in the repository. Write timestamps of key moments in the notes (mm:ss).

### 3.8 Counterbalancing when there is one person

Order effects are large when the same brain does both arms. If you compare "current tool" with "v4":

- Use at least four comparable cases, two per arm, and draw the assignment and the order by `Get-Random` (s3.3) before the first session.
- Never reuse a case across arms.
- Report the comparison as descriptive, never as a result: with one person, practice carries over and the order cannot be undone. Say "n = 1, order-confounded".

---

## 4. One-time setup (about 30 minutes)

### 4.1 Make the clean study copy

Record field data only in a separate copy at the gated release commit (RB top and s1):

```powershell
cd C:\Users\jerem\Projects\axiom
$release = (Get-Content docs\v4\gate-receipt.json -Raw | ConvertFrom-Json).code.commit
git worktree add C:\Users\jerem\AXIOM-field $release
cd C:\Users\jerem\AXIOM-field
uv sync --project api
corepack pnpm install
corepack pnpm build
```

The receipt names commit `6cabf1e` today. Write the commit hash on every session sheet ("App version").

### 4.2 Start the solo app (separate data directory)

```powershell
cd C:\Users\jerem\AXIOM-field
uv run --project api python -m axiom serve --port 8000 --data-dir C:\Users\jerem\AXIOM-solo-data
```

Open `http://127.0.0.1:8000` in Chrome or Edge. No API key is needed (fixture mode). Stop with Ctrl+C. The chip **(fixture · vN)** shows the version on screen; note it beside the commit hash. `serve --data-dir` sets `AXIOM_DATA_DIR` (`api/axiom/cli.py`, `api/axiom/config.py`).

### 4.3 Sanity check (2 minutes; RB s1)

1. `http://127.0.0.1:8000/api/health` returns `"status": "ok"`.
2. **Cases** shows the library.
3. Open a case, open **Compare**, press **Freeze comparison**; the run appears under **Frozen runs**.
4. **Field protocol** opens; says "Draft not saved yet" until you type.
5. **Field records** opens with tabs: Cohorts and people, Interview record, Usability session, First day / return / use / proof, Counts.

If any step fails, stop and bring the exact message.

### 4.4 Back up

```powershell
cd C:\Users\jerem\AXIOM-field
uv run --project api python -m axiom backup --to data/backups
```

`backup` has no `--data-dir` flag; it reads the `AXIOM_DATA_DIR` environment variable, which is what `serve --data-dir` sets (`api/axiom/cli.py`, `api/axiom/config.py`). So back up a solo data directory like this, in PowerShell:

```powershell
$env:AXIOM_DATA_DIR = "C:\Users\jerem\AXIOM-solo-data"; uv run --project api python -m axiom backup --to C:\Users\jerem\AXIOM-solo-backups
```

Without that variable it backs up the default `data\` folder instead. Copying the folder as plain files with the app stopped also works.

### 4.5 One study project, per data directory

Field records are stored per project. In each solo data directory create ONE project named `SOLO PROXY - not field evidence` and keep every Field records entry in it. Practice work (graphs, predictions) goes in separate case projects. (check) The code reads this way; confirm with the developer.

### 4.6 How the Field records panel works

Open **Field records** (`#open-field-records`). **Recorded by** needs your initials (`SELF`) before most save buttons enable.

| Tab | What it holds | Used by |
|---|---|---|
| **Cohorts and people** | 1 Fix the cohort; 2 Enrol, or record the refusal; 3 Withdrew, did not come, did not return | all |
| **Interview record** | Decision interview, two accounts of one exception, where they differ | M2.1, M2.4 |
| **Usability session** | One session per participant, plus a blind artifact review | UX-11 |
| **First day, return, use, proof** | First-day record, return (transfer), what changed after a failed return, field-use decision, destination proof | M7.2, M7.3, M8.1, M8.2 |
| **Counts** | Denominators: approached, consented, refused, enrolled, passes, non-returns, cash by month | all |

Cohort kinds (**What it is for**): Decision interview (M2.1, M2.4); First-day study and return (M7.2, M7.3); Field-use decision (M8.1); Destination proof (M8.2); Usability sessions (UX-11). Roles: Operator; Lead (accepts the output); Learner; Practitioner; Buyer; Hiring reviewer; Usability participant; Other. Enrolling needs Cohort, Role, **Initials (no customer names)**, **Consent**, **What was explained is recorded, and why**, Eligibility, and for learners **First case**. Solo: Consent = Granted (by yourself); in the explanation field write `SOLO PROXY: self, rehearsal`.

---

## 5. Data you may use (short)

You do not need anyone's consent now, so the old consent and recruitment text is gone. Two rules replace it.

1. **Public data only, within its licence.** Public process descriptions, published AP policies, regulator guidance, incident reports and open datasets are fine if the licence lets you copy or quote them for this use. Note the licence and URL for each. When in doubt, paste a paraphrase and link, not the text. HB L204 and `scripts/recipes/README.md` cover the public datasets (UCI, BPI, O*NET): check each licence, run the recipes locally, and keep CI fixtures labelled synthetic.
2. **No real third parties' private data.** Do not paste real invoices, supplier names, bank details, employer documents or colleagues' words into any record, even your own database. If you use something from your own workplace, you need your employer's permission and it still counts as someone else's data. Use initials, not names; keep raw material in the private folder outside the repository (`C:\Users\jerem\Documents\AXIOM-solo\`).

Everything from a public source is kept as **reported practice** or **published account**, never as an observed case.

---

## 6. What the app can and cannot record today (gaps G1-G8)

Found by reading `web/src` and `api/axiom`. Where the app has no field, record the item in your notes and bring it to the developer; each gap is also a feature request the solo run will confirm.

| # | Gap | What to do |
|---|---|---|
| G1 | **First-day form cannot link its graded assessment.** `FieldSessions.tsx` sends no `protocol_assessment_id` or `pretest_assessment_id` for the first-day record, but the first-day pass in Counts is read only from that link (`field.py`). A finalized Field protocol assessment will not show as a pass until the link exists. The Return form does link. | Finalize as normal; note the assessment id and time; bring it to the developer. Do not mark a pass by hand. |
| G2 | **Pretest cannot be linked to the first-day record in the UI** (same cause). The Predict panel stores the pretest score. | Record score, help and time in notes. |
| G3 | **Interview, first-day, return, decision and proof forms take dates only**, not clock times. | Clock start/end in notes. The Field protocol drawer keeps observed-at time, wall time and active time. |
| G4 | **No form for the buyer's receipts, invoices, signed orders or refunds.** In the web app only declines and "no response" can be added (Export panel -> **Post-artifact tracking**). A proof of `paid`, `refunded` or `assessed` needs the id of a commercial artifact record; `measured` needs a typed trial measurement id; both exist only through the API (`POST /blueprints/{id}/artifacts`, `POST /trials/{id}/measurements`, `POST .../measurement-definitions`, `api/axiom/proof_routes.py`; docs at `/api/docs`). | For M8.2 this matters most: the synthetic chain cannot be completed in the browser. Bring the synthetic facts (s12.5) to the developer, who keys them in or shows the `/api/docs` route. |
| G5 | **The Trials panel's observation box is free text** and stored as a "historical report"; it cannot be **Verify**-ed and is never read as a figure. A verifiable observation needs a typed measurement. | Narrative only in the box; bring the numbers in the s11.5 block. |
| G6 | **No field for the learner's confidence rating** (HB L500). | Notes. |
| G7 | **Usability session start/end are dates; task-level times do not exist.** | Stopwatch; mm:ss per task in notes. |
| G8 | **No in-app link from a participant's produced artifact to the session**; the blind review relies on you saving the artifact file. | Save under `UX-11\raw\` with the session id. |

---

## 7. M2.1 - Agree on a decision

### 7.1 The handbook text

**HB L202:** "Ask an AP operator for the last ordinary release, the last difficult hold, who could override it, an artifact for each, a contrary example and the period covered. Record whose time is costly and which errors would stop a trial. Capture one statement of customer friction verbatim only with permission."

**Acceptance:** "The reviewer can walk from an eligible case to its artifact, decision owner and terminal disposition. 'We usually do X' stays a reported practice until checked against a case."

### 7.2 Can solo work close it?

**No.** The ticket needs an AP operator's real last release and real last hold. You are not that person and a self-written case is not a real case. "We usually do X" from a public policy document is exactly the reported practice the acceptance sentence says must not be promoted.

**What the solo version establishes:** the Interview record holds every field the handbook asks for; a walker who did not just write the case can walk it from case to artifact, owner and disposition; the app shows "not walkable" when a decision owner or disposition is missing. Label: `SOLO PROXY - does not close M2.1`.

**What stays open:** every real-world fact. **Smallest outside step:** one conversation with one person who actually releases and holds invoices.

### 7.3 Roles and bias controls

| Role | Played by you, when |
|---|---|
| Case author ("the operator's world") | Day 0 |
| Interviewer (asks the handbook questions of the case file) | Day 0, writes the question list only |
| Reviewer ("walker") | Day 7 or later, from the artifacts alone |

Controls: seal the case set and its answer key (s3.2); plant two defects on purpose (one artifact with no decision owner, one case whose disposition is missing) and write them in the sealed key, so you can check the app flags them; walk blind of the key.

### 7.4 Procedure

**A. Day 0 - author the case set** (about 2 hours). In a folder `M2.1\case-set\`, write realistic, clearly fictional artifacts. Base the shape on public AP descriptions (a university or government AP procedure, a public three-way-match explanation; note licence and URL). For each case make a short artifact file (an approval email, a hold ticket, a release record) with a date, a role (not a name) and an outcome:

1. Last ordinary release: artifact, date, where it "lives", decision owner (role), terminal disposition.
2. Last difficult hold: same four things, plus **who could override it**.
3. A contrary example where usual practice did not hold.
4. Period covered (from, to).
5. Whose time is costly; which errors would stop a trial; one sentence of customer friction (synthetic, so no permission question, but mark it `SYNTHETIC`).
6. Two planted defects: one case with the decision owner missing from the artifact; one hold whose disposition is not stated anywhere.
7. Three practices that appear only in the public policy documents (no case): these are "reported practice".

Write `key.md` beside it: for every case the correct artifact, owner, disposition, and the list of planted defects. Seal both (s3.2). Write the pre-registration (s3.1): hypothesis "a walker who did not just write the set can reach the right owner and disposition for the 3 sound cases and is blocked on the 2 defective ones".

**B. Day 7 or later - walk it** (about 1 hour). Start the solo app (s4.2). In **Cohorts and people** fix a cohort **What it is for** = Decision interview (M2.1, M2.4); **Who is eligible** "SYNTHETIC case set"; **Criteria, fixed now** = the acceptance sentence; enrol `SELF` with Role Operator, Rehearsal ticked. Then, WITHOUT opening `key.md`:

1. In **Interview record** -> **Decision interview (session 1)** enter **Interviewee** (`SELF - synthetic`), **Interviewed on**, **Period covered**, **Whose time is costly**, **Errors that would stop a trial**.
2. Add each case (**Which case**): **Basis** = "A case we looked at" only for cases where you are reading the artifact file in front of you; "A reported practice (not yet checked against a case)" for the three policy-only items. **Case reference** starts `SYNTHETIC-`. Fill the artifact fields (**Artifact date**, **Where the artifact lives**, **The artifact can be shared**, **Decision owner**, **Terminal disposition**, **Who could override it** for the hold). For the planted defects, enter honestly what the artifact shows, including blanks; if the form refuses, write what it says.
3. **Record the interview.** Read the list: the "walkable" lines and "reported practice(s) not yet checked" count.
4. Now open `key.md` and compare. Score: walkable cases that match; defects the app flagged vs missed; fields you could not fill.

**C. Optional** - paste the public policy text under **Sources** -> **Paste a source** with **Share scope** private and note its licence.

### 7.5 Data to capture

| Item | Value |
|---|---|
| Hash of case set and key, time sealed, time walked, hours between | |
| Cases entered / walkable / matched key | |
| Planted defects flagged by app / missed | |
| Fields you could not fill, forms that refused, confusing labels | |
| Reported practices count and sources + licences | |
| Moments you were tempted to peek at the key | |

### 7.6 Done (solo)

The case set walked; the planted-defect check scored; every gap written. **Does not count and must not be said:** that M2.1 is closed or that any case is real; entering a synthetic case with Basis "A case we looked at" in anything but the solo data directory.

### 7.7 Bring back

Filled s7.5 table, hashes and times, a screenshot of the interview list, the labels or fields that were unclear, any form that refused.

---

## 8. M2.4 - Resolve two perspectives

### 8.1 The handbook text

**HB L205:** "Ask the person doing the work and the person accepting the output about the same exception. Link disagreements to fields, evidence date and the next observation."

**Acceptance:** "The UI can display both supported accounts and a scoped unknown. Replacing a source version cannot silently replace an old quote or advance the verification state."

### 8.2 Can solo work close it?

**No.** It asks for two different people. Two documents published by two different authors are not interviews. **Part of it is real, though:** the software half (section 8.4) can be tested alone and is evidence about the software.

**What the solo version establishes:** the form displays both accounts, the fields they differ on, an evidence date, a next observation and a scoped unknown; and (8.4) an old quote stays tied to its old source version. **Stays open:** that a worker and an acceptor genuinely disagreed. **Smallest outside step:** the same questions to one worker and one acceptor, separately.

### 8.3 Roles and procedure

Play "the person doing the work" and "the person accepting the output" using two **independent published documents** about the same exception, authored by different roles. Example: a company-side AP policy for a held invoice (acceptor) against a supplier-side payment FAQ or a help-desk page (worker side). Note both URLs, licences and publication dates. Do not write either account yourself; quote a short passage or paraphrase it (copyright: keep quotes under a sentence).

1. Choose one exception (for example "invoice on hold because the purchase order does not match"). Give it a reference starting `SYNTHETIC-` if the exception is imagined, or `PUBLISHED-` if it is described in the documents.
2. Pre-register the differences you expect (s3.1) and seal them, then read the second document.
3. **Interview record** -> **Two accounts of one exception (M2.4)**: **Recorded in interview** is the wrong flag for a document; (check) whether the form allows a "from a document" basis. If not, choose the nearest option and write `SOLO PROXY: from a published document, not an interview` in the account. Fill **Whose account**, **Person** (`published: <doc title>`), **The exception**, **Their account**, **Evidence date** (publication date), **Supporting source**. **Record the account** for both.
4. **Where the two accounts differ**: **Worker's account**, **Acceptor's account**, **Fields they differ on**, **Evidence date**, **The next observation**, **What stays unknown, and for which cases**. **Record the disagreement**.
5. Check the exception list shows both accounts and "Differs on ... Unknown: ... Next: ...". Nothing is marked verified. If the documents agree, record both accounts and "no disagreement found" in notes (check whether the app accepts a "no difference" entry).

### 8.4 The software half: replacing a source version

1. Paste a short public text as a source with a quote you can point to (**Sources** -> **Paste a source**).
2. Link that quote in an account.
3. Replace or re-import the source with a changed version (change the quoted sentence).
4. Check: the old quote is still shown against its old version; the verification state did not advance; the account does not silently show the new wording.
5. Write what you saw. A pass here is a software observation, not a field result. If any of it fails, that is a bug: write the exact steps.

### 8.5 Data to capture

| Field | Account 1 | Account 2 |
|---|---|---|
| Document, URL, licence, publication date | | |
| Role the author speaks for | | |
| Account (paraphrase) | | |
| Fields that differ / next observation / scoped unknown | joint | joint |
| Old-quote-survives check: steps, result | | |

### 8.6 Done (solo) and what does not count

Both accounts and the disagreement are in the list; the source-version check is written down. Not counted: any claim that a worker and acceptor were interviewed; one document used twice.

### 8.7 Bring back

Filled table, screenshots of the list and of the source-version check, the wording where the two documents named the same thing differently, anything that confused you in the form.

---

## 9. M7.2 - First-day field study

### 9.1 The handbook text

**HB L245:** "Use the one-day protocol in the workspace chapter. Pretest prior knowledge, invite a practitioner to prepare an unseen exception, do an unaided explanation and use the established 4/5 rule with binding constraint correct."

**Acceptance:** "Report enrolled, assessed, independent passes, help used, time and omissions. Keep scope at one investigated workflow. 'Industry mastered' requires evidence beyond the scoped result."

The protocol table is HB L498-505 ("a proposed session design, not an achieved performance claim").

### 9.2 Can solo work close it?

**No.** The ticket is about a learner other than the builder, a practitioner who prepares an exception, and independent passes. As the only learner, you built the tool and may know the domain; as the only grader you cannot give an independent pass (the counts require `reviewer_role == "independent"`, and the app refuses an assessor who is the learner).

**What the solo version establishes:** the protocol runs end to end inside 24 elapsed hours; the records capture pretest, help, time, omissions and rubric; the app supports each step; you obtain a self-evidence baseline (how a builder does, on a domain they did not know, against a sealed key). Label: `SOLO PROXY - does not close M7.2`.

**Stays open:** learning by anyone who did not build it; independent passes (zero by construction); every general claim. **Smallest outside step:** one real learner and one independent grader, same protocol.

### 9.3 Roles and bias controls

| Role | How you play it |
|---|---|
| Practitioner | Prepare a pool of 8 "unseen exception" cards from public sources (regulator guidance, incident reports, published case studies, public process write-ups). Write each card's key at the same time. Seal pool and keys at least 7 days before the session (s3.2). Do not re-read them. The unused cards later feed M7.3 |
| Domain | Choose a decision you honestly do not know (not AP if you have studied AP for M2). Write down before starting what you already knew (pretest) and why you believe you are unfamiliar |
| Learner | You, on day 8 or later, notes hidden for the unaided explanation |
| Grader | You, blind (s3.5), 3 or more days after the session, against the sealed expected-answer key written on day 0 (the binding constraint named in advance) |

Your explanation is typed or dictated into a file at the time, so there is something to anonymise. The expected binding constraint is in the sealed key BEFORE you study the domain; if you discover the key was wrong, log that as a defect of the key, do not edit it, and grade on the sealed version and a corrected version separately.

### 9.4 Procedure

**A. Day 0 - prepare and seal** (2 hours)

1. Pick the workflow and write 8 exception cards and `key.md` with, per card, the expected payer/output, handoff, binding constraint, trade-off and reversing observation.
2. Write the transform table for M7.3 (s10.4) now and seal it with the rest.
3. Pre-register (s3.1): include pass rule (4 of 5 unaided and the binding constraint), the 24-hour limit, the grading delay and the help rule.
4. Seal everything; email the hashes.

**B. Day 8 or later - session** (finish inside 24 h)

1. Back up. Open the solo app. Open the real or closest case; correct route, units and costs against your public sources. If a trial might follow, **Compare** -> **Freeze comparison** and note the run id.
2. Fix the learning cohort: **First-day study and return (M7.2, M7.3)**; **Declared return delay (days)** (the number you pre-registered, 7-14); **Who grades** = "SELF (not independent)"; **Criteria, fixed now** = the 4/5 rule. Enrol `SELF`, Rehearsal ticked.
3. **Pretest, before opening anything.** In **Predict**, **Predict the N-unit result**, answer before reveal. Write your confidence (1-5) in notes (G6). Record score, help, time.
4. **Protocol.** Open **Field protocol** and follow the time boxes (HB L498-505):

| Time box | What to do | Where |
|---|---|---|
| 0-30 min | Commit an unaided written explanation and confidence from memory; define cohort, outcome, window | Step **1 · One real decision**; notes |
| 30-90 min | Follow one ordinary and one delayed case backward from accepted output to payer, approver, artifacts, bottleneck | Step **2 · An ordinary case and a hold** |
| 90-180 min | Change one thing on a branch. Predict first, then check | Steps **3**, **4**, optional **5** |
| By 24 h, notes closed | Draw the exception card with `Get-Random` and log it (s3.3), AFTER your prediction is committed. Give a timed three-minute explanation typed or spoken into a file. Solve the card. A justified hold is allowed | Step **6**; **Something the learner could not answer**; **The artifact or person that would settle it** |

5. In the session, do not mark the rubric yet. Save the explanation to `M7.2\outputs\explanation-1.txt` and the card's solution to `outputs\card-1.txt`. Record help (every cue you gave yourself, such as opening a reference, with time).
6. Seal the randomisation log and the output files.

**C. Day 11 or later - blind grade**

1. Anonymise the outputs (s3.5). Grade each against the sealed `key.md`: five rubric checkboxes, each unaided or not. Pass rule: at least 4 of 5 unaided and binding constraint correct (HB L503; `PASS_THRESHOLD`).
2. In **Field protocol**: **Reviewer role** = **Self** (honest), **Assistance received**, **Participant consent** = granted (self), **Evidence visibility** = private; **Score the session** -> **Finalize assessment**. If a mistake needs fixing use **Amend**; do not delete.
3. Open the mapping only after the grades are sealed.
4. **Field records** -> **First-day session (learning cohort)**: **Started on**, **Whole session (minutes...)**, **Unaided explanation (minutes...)**, **A practitioner prepared the unseen exception** = leave unticked (it was you; say so in **Help used** or the note), **Help used**, **What the learner omitted**. See G1/G2 for the unlinked pass and pretest.
5. The independent assessor decision in **Predict** will refuse you if you are the learner; do not try to get around it.

### 9.5 Data to capture

```
SOLO PROXY - does not close M7.2
Domain, why I believed it was unfamiliar, what I already knew (before):
Hashes: pool __ keys __ transform table __ pre-registration __   sealed on __   session on __   days between __
Pretest: score __ / help? __ / time __ / confidence (1-5) __
Start clock time __  Explanation clock time __  Elapsed hours __  Active minutes __
Card drawn (id, time, random output):
Rubric (unaided Y/N, note):  payer/output __ handoff __ BINDING CONSTRAINT __ trade-off __ reversing observation __
Count unaided __ / 5   Binding constraint correct Y/N   Pass (>=4 and binding) Y/N  (self-graded, not independent)
Unseen card scored separately __ / 5
Help used (every cue, time, exact words):
Omissions:
Something I could not answer / what would settle it:
Grade written on __ (days after session __)   Recognised own wording while "blind"? __
Times I opened a sealed file early (when, why):
Screen recording file / key timestamps:
Field protocol assessment id / time finalized:
```

Summary line (HB L245) for the proxy: enrolled 1 (rehearsal), assessed 1, independent passes 0, help used __, time __, omissions __.

### 9.6 Done (solo) and what does not count

Done: one finalized self-graded assessment, one first-day record, a pretest, and the filled sheet. **Does not count and must not be said:** a pass, an independent pass, "industry mastered", "I learned it in 24 hours". A pass inflated by knowing the tool is expected and must be said so.

### 9.7 Pitfalls specific to one person

- You know AXIOM's vocabulary; pick questions that avoid it when you prompt yourself.
- You will want to adjust the key after seeing your answer. Don't. Log the disagreement.
- The first cue you give yourself is the one you forget; the screen recording catches it.
- Do not pick the "easy" card; the draw does.

### 9.8 Bring back

Filled s9.5 sheet; hashes and the randomisation log; assessment id; screenshots of the finalized assessment and Counts; a note of every cue; recording notes; bugs with repro; the "felt wrong" list (s16).

---

## 10. M7.3 - Retention and transfer

### 10.1 The handbook text

**HB L246:** "Revisit after a declared delay and change industry surface details, scarce resource and authority. Counterbalance assignments across baseline and new UI where feasible. Capture latency, reasoning and a justified hold."

**Acceptance:** "Answer cannot be copied from a previously shown key. Grade a blind transfer case separately, keep nonreturns in the denominator, and log what changed after one failed transfer." (HB L504: return in 7-14 days without the original hints; "A learner who remembers a pack answer supplies no independent transfer result".)

### 10.2 Can solo work close it?

**No.** It needs the same learner returning, and you are the author of the earlier answer, the key and the test; you know a return is coming. **Establishes:** the delay and non-return rules, the "different case" requirement, latency, the justified-hold field and the "what changed after failure" record all work; a self-retention baseline. Label: `SOLO PROXY - does not close M7.3`. **Stays open:** retention and transfer in anyone else. **Smallest outside step:** the same real learner as M7.2 returning after the delay.

### 10.3 Roles and bias controls

| Control | Detail |
|---|---|
| Scheduled delay | On M7.2 day, put the return date in your calendar (7-14 days) with a **grace period** (for example 3 days) pre-registered. Past the grace it is a non-return: record it in **Withdrew, did not come, did not return** with note `SOLO PROXY`. Do not reschedule it away |
| No review | Do not re-open M7.2 notes, key, pool or the first-day case during the delay (log any exception) |
| Pre-written random transform | A table written and sealed on day 0, with at least four options for each of three slots: industry surface, scarce resource, authority. On the due day draw one option per slot with `Get-Random` (s3.3) and log it. Build the transfer case from a pre-written skeleton using the drawn values |
| Distinct case | The app refuses a transfer on the same case as the first day (`invalid_transfer`); it must also be a different pool card, never one you saw on day 8 |
| Blind grade | Anonymise (s3.5) and grade 3+ days later against a key written on day 0 for the skeleton |
| Counterbalancing | Only if you compare arms; s3.8 |

### 10.4 Procedure

1. **Day 0 (with M7.2).** Write the transfer skeleton (a structurally related decision with slots), the transform table and a key template that explains how each drawn combination changes the binding constraint. Seal.
2. **Due day.** Draw the three slot values; log. Build the transfer case in the app (different case key). Do not open the M7.2 key.
3. Say to yourself the pre-written line: "No hints and no earlier answers. Think aloud." Start recording and a stopwatch.
4. **Predict** blind; then **Field protocol** for the new case: unaided explanation within the time you pre-set, answer "release, hold or need more information; why; what would change my mind" into `outputs\transfer-1.txt`. Latency is the time to a committed answer.
5. **Later (3+ days).** Anonymise and grade against the key; finalize the assessment with Reviewer role **Self**.
6. **Field records** -> **Return on a different case (transfer)**: **Their first-day record**, **Transfer case (a different case)**, **Attempted on**, **The earlier answer key was shown** (tick if you opened it; if so, it is not independent), **Hints used**, **What changed: industry surface**, **scarce resource**, **authority**, **Latency (minutes)**, **Their reasoning, in their words**, **Graded protocol assessment of this case**, **Justified hold**. **Record the return**.
7. If it failed, **What changed after a failed return**: choose the failed return, the change (teaching, hint, retry, model change or nothing) and describe it. (The form says only a graded, independent, failed return takes this record; as the one-person run is not independent, (check) whether the form lets you log it. If not, log it in notes and bring that to the developer.)

### 10.5 Data to capture

```
SOLO PROXY - does not close M7.3
Declared delay __ days, grace __ days; due __; actual return __; non-return? __
Calendar reminder set on __
Transfer case key (different from first day? Y/N)   Skeleton and transform table hashes:
Draws logged (time, slot, options, result):
What changed: surface __  scarce resource __  authority __
Key shown? Y/N (opened sealed key during delay? when?)   Hints (exact words, time):
Latency to a committed answer (min):   Total minutes:
Justified hold: yes / no / not applicable   Why:
Rubric (unaided) x5:  ...   Pass (>=4 + binding) Y/N   Graded blind on __ (days later __)
If failed: what changed afterwards:
Assessment id:   Recording and key timestamps:
```

### 10.6 Done (solo) and what does not count

Done: either a graded self return record or a recorded non-return; one "what changed" for a failed return. Not counted: a return before the delay, with a key, with a hint or on the same case; dropping a non-return; calling a pass independent.

### 10.7 Bring back

Filled s10.5 sheet; transform table and draws; the transfer skeleton; the assessment id; screenshots of the Return form and Counts; a note of how much you remembered of the first-day answer (honest, in minutes of recall); bugs; the "felt wrong" list.

---

## 11. M8.1 - Field-use qualification

### 11.1 The handbook text

**HB L252:** "Have an operator choose a real decision, correct the model, and either run a bounded trial or decline. Record the most important missing observation and why. Separate the external-use gate from software release."

**Acceptance:** "One dated operator decision and supporting evidence, including refusals or no access. A simulated pass cannot close this ticket."

### 11.2 Can solo work close it?

**No, and the handbook says so directly.** A simulated pass cannot close this ticket, and a builder choosing for themselves is not an independent operator decision. The external-use gate stays closed (QUAL; REL).

**What the solo version establishes:** the model-correction capture works; a decline and a no-access record with reasons are accepted; a trial can be declared with every control, and a "synthetic example" basis is labelled and not counted as live; the typed-measurement path (G5) is identified. Label: `SOLO PROXY - does not close M8.1`.

**If you own a real process or decision of your own** (for example how you decide which of your own client or project requests to accept): you may run it as a real bounded trial and record it as **builder-operated**. Decide in writing beforehand that it does not close M8.1 (recommended) and note it in the record. A real decision is not a simulation, but the builder is not an independent operator and the independent reviewer rule would be unmet. **Stays open:** an operator's decision. **Smallest outside step:** one operator who owns a real decision saying yes to a bounded trial or no with a reason.

### 11.3 Roles and bias controls

| Role | How |
|---|---|
| Model breaker (day 0) | Take a case in the app and write a sealed list of 5-8 planted errors (wrong route, unit, cost, constraint, authority) as the "operator's reality". Do not apply them to the app model; write them as the true facts and leave the app model as is. Seal the list |
| Operator (day 7+) | Open the model, find what is wrong against the facts you can see in your public sources, but without reading the sealed list. Record every correction |
| Reviewer | After, open the list and score: planted errors found, missed, and corrections you made that were not planted |

### 11.4 Procedure

1. **Day 0.** Write the planted-error list from a public case; seal.
2. **Day 7+.** Fix a cohort **Field-use decision (M8.1)**; enrol `SELF` as Operator, Rehearsal ticked.
3. Correct the model without opening the list. Write each correction as "was wrong -> became".
4. Write the most important missing observation and why it is not visible today.
5. **Run three records (each a separate record).** In **Field records** -> **Field-use decision (operator)**:
   - **Declined**, with **Why not** in a pre-written line (invent a plausible reason and mark it `SYNTHETIC`).
   - **No access**, with the reason.
   - **Run a bounded trial**: in **Trials** -> **Declare a bounded trial**, fill every field (**Frozen run**, **Basis** = "synthetic example", **Owner role**, **Question**, **Eligible cohort**, **Excluded**, **Sample rule**, **Prediction (frozen now)**, **Rival explanation**, **Measures**, **Stop if**, **Next review**, **Who can approve it**, **Who can stop it**, **Period**, **Exception handling**, **Rollback**, **Threshold**, **Baseline**, **Comparison method**, **Intended schedule**, **Data custodian**, **How shifted burden is measured**). Then **Record the decision** with the trial id.
   Do the three in the solo data directory, one per decision date.
6. Note: a live basis must have every control filled; try leaving one blank to confirm the message names it. Choose basis "operator replay" once to see it is labelled and is not counted as live.
7. Score the planted-error list and write the result.

### 11.5 Data to capture

```
SOLO PROXY - does not close M8.1
Planted errors: found __ / missed __ / extra corrections __   (list)
Hashes and days between sealing and finding:
Model corrections (was wrong -> became):
Most important missing observation + why missing:
Decline record, no-access record, trial record (trial id, basis, controls):
Labels seen in the app: synthetic / replay / live
Typed measurement block (send to developer, G5):
  Measurement definition: key, kind (cash_collected / customer_time / handling_time /
  calendar_delay / contribution / conversion / throughput), unit, direction, eligible population,
  inclusion, exclusion, time window, missing-data rule
  Measurement: role (baseline or intervention), period start/end, numerator, denominator,
  uncertainty, attribution limits, source id + row locator, recorded by (not the reviewer)
Anything the form refused:
```

### 11.6 Done (solo) and what does not count

Done: three recorded decisions in the solo data directory; planted-error score. Not counted: any decision as an operator decision; a "synthetic example" or "operator replay" trial as live; reviewer = recorder (the app refuses it; do not evade with a second set of initials).

### 11.7 Bring back

The s11.5 sheet, trial id, screenshots, form refusals, the list of corrections that were not planted (those are model gaps), the real-decision note if you chose to run one.

---

## 12. M8.2 - Destination-specific proof

### 12.1 The handbook text

**HB L253:** "Use the pilot, product-transfer and interview protocols. Log paid, declined, refunded, no-response and missing outcomes. Archive only with an approved scope and retention basis."

**Acceptance:** "A buyer receipt supports the cash event. An operator measurement supports a process result. A hiring reviewer supports the assessment they actually made. No record substitutes for another."

### 12.2 Can solo work close it?

**No.** Its acceptance is three kinds of receipt from three kinds of outside person: a buyer, an operator, a hiring reviewer. None can come from you. **The honest solo equivalent** is the full record path with synthetic artifacts to prove the bookkeeping: each outcome takes only its own kind of evidence, substitution is refused, silence stays counted, cash buckets by event month.

**What stays open:** every real receipt, measurement and assessment. **Smallest outside step:** one real buyer, operator or hiring reviewer, for one destination at a time. Label: `SOLO PROXY - does not close M8.2`, every row `SYNTHETIC`.

**Real self-owned case, only if it really exists:** if you are actually an operator of your own real process, or actually a buyer of something real, a real record of that is real, and you may record it honestly as `self-owned, builder-operated, not AXIOM pilot evidence`. If you are actually applying for jobs, feedback you really receive is real; record it as it arrives and never solicit or fabricate it. None of this is a buyer paying for AXIOM and none closes the ticket.

### 12.3 Which outcomes each destination can have (`PROOF_OUTCOMES`, `PROOF_SPEAKER`)

| Destination | Speaker role | Outcomes | What supports it |
|---|---|---|---|
| Pilot | **Buyer** | paid, declined, refunded, no response, missing | paid/refunded: a commercial artifact id (buyer cash receipt / refund record) |
| Product transfer | **Operator** | measured, declined, no response, missing | measured: a typed trial measurement id |
| Interview | **Hiring reviewer** | assessed, declined, no response, missing | assessed: a commercial artifact id for the reviewer's feedback |

Declined, no response and missing carry no receipt. A signed order or an invoice is not cash (`record_destination_proof`).

### 12.4 Roles and bias controls

Author the scenarios first (day 0) as a written, sealed table of intended outcomes, then run them as the bookkeeper. Randomise which scenario receives which outcome (s3.3) so that the happy path is not always the one you test. Include the awkward ones on purpose: signed but not paid; invoiced but not paid; paid then refunded; a "praise" email offered as a receipt (should be refused for cash); an operator measurement offered for the interview destination (should be refused: `outcome_not_for_destination`, `substitution_refused`); a record with no response after the follow-up rule; a synthetic record trying to back a participant marked real (refused).

Use public material for realism: a published pilot-style statement of work template, a public price list of a comparable service for scale, a public job posting for the interview scenario (HB L515: dated real posting). Do not use a real company's private data. Keep every row and file name starting `SYNTHETIC-`.

### 12.5 Procedure

1. **Day 0.** Write scenarios: 3 pilots (paid / refunded / declined), 1 pilot silent, 1 pilot missing; 2 product transfers (measured / no response); 2 interviews (assessed / declined). For each: offer date, decision maker role, price and scope, signed date, invoice date and amount, receipt date and amount, refund date and amount, external cost with date. Use the HB L575 chain as the reconciliation test: signed CAD 2,400; settled 2,400; refunded 300; external cost 450; result CAD 1,650 before owner labour; valuing your own hours is a labelled assumption; do not subtract labour twice. Seal the table.
2. Fix a cohort **Destination proof (M8.2)** and enrol one `SELF` per destination with the matching role (Buyer / Operator / Hiring reviewer), Rehearsal ticked. (check) The speaker-role check will accept you filling several roles; if it does not, record the refusal.
3. Build the audience-correct artifact in **Export** for each destination; check the claim wording (a hypothesis, a simulated margin and a signed offer must not look like cash) and that the export carries the synthetic label.
4. Log declines and no responses with **Export** -> **Post-artifact tracking** (**Track after the artifact**: Paid pilot / Product transfer / Interview; **Decline** or **No response** with the decision maker). Apply your pre-registered follow-up rule (two follow-ups, then "no response" at 14 days) by date arithmetic, not by waiting.
5. Receipts, invoices, refunds, feedback and measurements have no form (G4/G5). Write them as the facts block below and bring it to the developer, who keys them in; then you record the **Destination proof** (**Who speaks for it**, **Destination**, **Outcome**, receipt or measurement id, **Observed on**, **Note** starting `SOLO PROXY:`, **Approved scope (needed to archive)**, **Retention basis (needed to archive)**, **Archive location**) and read the Counts tab.
6. Try each refusal on purpose (substitution, a signed order as cash, an archive path without scope or retention). Write each message.
7. Check the Counts tab: cash received over invoiced by currency and event month; every silence and decline in the denominator; synthetic rows excluded from any real count.

### 12.6 Data to capture (one row per scenario)

| Destination | Outcome | Date event happened | Amount + currency / result | Evidence kind (buyer receipt / operator measurement / reviewer feedback, all SYNTHETIC) | Speaker role | Scope approved | Retention basis | Archive location | Follow-ups made | Refusals tried |
|---|---|---|---|---|---|---|---|---|---|---|
| pilot | | | | | Buyer | | | | | |
| product transfer | | | | | Operator | | | | | |
| interview | | | | | Hiring reviewer | | | | | |

### 12.7 Done (solo) and what does not count

Done: every outcome kind recorded once; every refusal observed; the HB L575 chain reconciles on the Counts tab (or the difference is written down). Not counted: any synthetic row as a receipt; signed scope as cash; forked demos as accounts; calling the table "pilot results".

### 12.8 Bring back

The s12.6 table; the facts block for each synthetic receipt, measurement and feedback (G4/G5) so they can be keyed in; screenshots of the refusals and the Counts tab; any wording that let a synthetic row look real.

---

## 13. UX-11 - Test with people who did not build it

### 13.1 The handbook text

**HB L517:** "For an initial formative round, recruit a domain operator, an unfamiliar learner and a buying or hiring reviewer. Repeat with independent participants as findings stabilize. Record prior familiarity, device, accessibility accommodations, version and seeded versus field data. Have each start unaided from the landing screen, find the bottleneck, identify which claim is private, fork and stress a change, explain a hold, and produce the right artifact. Do not name the buttons in the task. Log start/end, intervention, first wrong turn, completed/assisted/abandoned, errors and the participant's words. Have the reviewer inspect the artifact blind to the authoring method where feasible. Ask 'Which decision would you make with this? Which fact would you verify first?' Retest each material correction with new participants."

### 13.2 Can solo work close it?

**No.** The title is the requirement: "people who did not build it". You cannot unlearn your own product, and no wait makes you a stranger to it. **What the solo version establishes:** a defect list from two named inspection methods (cognitive walkthrough, heuristic evaluation) and a cold-start run that shows the first wrong turns, errors and times a builder still hits after forgetting. That is an expert review, valuable for fixing things before strangers see it, and a rehearsal of the facilitation. It is not a usability test. Label: `SOLO PROXY - does not close UX-11`.

**Stays open:** whether three outsiders can do the tasks; screen-reader use (QUAL: "not run"). **Smallest outside step:** three outside people, 45-60 minutes each, then new people to retest each material fix.

### 13.3 Methods

1. **Cognitive walkthrough** (day 1-2). For each of the five tasks, list the correct action sequence on the current build. At each step ask four questions: will the user try to achieve the right effect? will they notice the correct control is available? will they connect that control with the effect? will they see progress after acting? Any "no" is a defect with a screen reference. Do it with the app open, task by task.
2. **Heuristic evaluation** (day 1-2). Walk the whole app twice against Nielsen's ten usability heuristics (visibility of system status, match with the real world, user control and freedom, consistency, error prevention, recognition rather than recall, flexibility, minimal design, error recovery, help). Log each violation with a severity (0 cosmetic ... 4 catastrophic) and a screenshot.
3. **Cold start, unaided** (day 8 or later, after the wait). Described in the procedure.

### 13.4 Procedure

**A. Day 0 - write the tasks and fix the rules, before the wait**

1. Write the task sheet on paper or in a file, in plain goals with no control names, from the app's five tasks (`USABILITY_TASKS`):

| App key | Written wording |
|---|---|
| Find what limits the work | "Tell me what is limiting how much work gets done here, and how you know." |
| Say which claim is private | "Which statements in this notebook should NOT be shared outside the company, and how can you tell?" |
| Try a change and stress it | "Suppose you wanted to try a different way of working. Try it without damaging the original, and see whether it still holds up when conditions get worse." |
| Explain why a case is held | "One case is on hold. Explain why." |
| Produce the right artifact for the reader | "Your reader is the person who must approve / the buyer / the hiring reviewer. Make something you could give them." |

2. Pre-register (s3.1): per-task stuck limit (3 minutes, then log "assisted" and use the smallest hint, which for you is writing down what you would have tried), what counts as completed / assisted / abandoned, the screen-recording rule. Seal the sheet. Write nothing that names a button, panel or tab.
3. Write the right answers (where the bottleneck is, which claims are private, what makes the hold) in a sealed `key.md`.
4. Prepare a fresh data directory name for the run; do not open the app on it before the wait.
5. Log the hashes. Put the cold-start date in your calendar: at least 7 days away (longer is better).

**B. Day 8 or later - the cold-start run** (about 1.5 h)

1. Start the app with a **new empty** data directory: `... serve --port 8000 --data-dir C:\Users\jerem\AXIOM-solo-ux1`. The landing screen ("Start with a decision", `#start-gate`) shows only when there are no projects, so this is how you "start unaided from the landing screen".
2. Start screen-and-voice recording. Read the task sheet only, one task at a time. Think aloud. Start the stopwatch at the landing screen. Do not read this guide, the README or the handbook; if you open any help, log it as an intervention.
3. Per task, note the clock times, interventions (what you looked up or told yourself), the **first wrong turn** (the first click or step that moved away from the goal, with a recording timestamp), errors, and your words.
4. After the tasks, answer three questions into the recording: most confusing moment; what you would tell a colleague this tool is for; what surprised you.
5. Save the artifact you produced to `UX-11\raw\` under the session id (G8).

**C. Record in the app** (solo data directory; shape of the form kept so the first real round is easy)

**Field records** -> **Cohorts and people**: cohort **Usability sessions (UX-11)**; enrol `SELF`, Role Usability participant, Rehearsal ticked. **Usability session** -> **Usability session (a person who did not build it)**: **Participant is** (nearest option; note "builder, not independent"), **Facilitator** (`SELF`), **Prior familiarity** ("built the product; cold-start after N days"), **Device**, **Accessibility accommodations (or none)**, **App version** (commit hash and chip), **Data** = **Seeded example**, **Started / Ended**, **Active minutes**, **Started unaided from the landing screen** (tick only if true), per task **Result**, **Interventions**, **What the facilitator did**, **First wrong turn**, **Errors**, **Their words**, **Outcome the facilitator observed**. Do not enter a "Completed" that was not. (check) Whether the form accepts a rehearsal participant.

**D. Blind artifact review** (3+ days later). Make two or three versions of the same artifact by different methods (the app's export, a hand-built version, one made from a template). Remove method labels, shuffle and rename by random id (s3.5). Later, review them as the "reviewer", writing for each: "Which decision would you make with this? Which fact would you verify first?" Then open the mapping. Report how many you could tell apart by authorship (you will usually recognise your own). Enter the review in **Review the artifact they produced** only for the one the app associates with the session (**Reviewer (not the participant)** will refuse a reviewer equal to the participant: that is the correct answer).

### 13.5 Data to capture

```
SOLO PROXY - does not close UX-11
Method: cognitive walkthrough / heuristic evaluation / cold start
Hashes: task sheet __ key __   sealed on __   cold start on __   days between __
App version (commit + chip): __   Device/browser/screen: __   Accommodations: __
Seeded vs field data: seeded
Per task: start/end mm:ss, result (completed/assisted/abandoned), interventions, first wrong turn (recording timestamp), errors, my words
Defects: id | method | screen | what | severity 0-4 | evidence (screenshot or timestamp)
Three closing questions (verbatim):
Blind review: artifacts __  mapping hash __  recognised by authorship __/__  two answers per artifact:
Bugs (steps, expected, actual, screenshot):
```

### 13.6 Done (solo) and what does not count

Done: walkthrough and heuristic defect lists; one cold-start run with every field; one blind artifact review. **Does not count:** any of it as a usability test; any "Completed" that needed a peek at a key or help; the two screen-reader, keyboard-only or magnification checks as a screen-reader user's result (QUAL: not run).

### 13.7 Pitfalls

- The cold start is optimistic. You still know where things are, and you will be tempted to "test" the wrong turn rather than take it. Take the first thing that seems natural from the task text, even if you know it is wrong.
- Writing tasks with button names after the wait defeats the purpose; write them before.
- Do not fix as you go; log, then fix after.
- After any material fix, a retest is still only a solo retest. Say so.

### 13.8 Bring back

Defect lists with severities, the cold-start sheet, recording timestamps for each first wrong turn, the artifact files, the blind-review table, and your ranked list of "three most likely places a stranger will fail".

---

## 14. Other external items (still not doable alone)

- **Screen-reader user (UX-07 / UX-11).** HB L490 asks for a consenting screen-reader user on their usual device; QUAL records it "not run". You may run the app yourself with a screen reader (Narrator or NVDA) as an expert check, labelled as such; that does not replace the user.
- **Live hosted provider.** The hosted smoke has not been run (QUAL; REL; `docs/v4/LIVE-PROVIDER.md`: `axiom smoke --check`, then `--action deconstruct`, needs a key and `AXIOM_LIVE_MODEL=1`; $0.25 request cap, $1.00 daily cap). Only you can authorise spend and supply the key; never commit it. This is an owner action, not a solo proxy.
- **Real UCI / BPI / O*NET files.** Download them yourself (check each licence), run the recipes in `scripts/recipes/README.md`, send the provenance JSON. The public-data gate stays open until the derived sample is independently reconciled (HB L204).
- **Blinded human reviewers (EVAL).** Needs two human reviewers blind to provider label (HB EVAL-1; `EVALUATION-MEASURES.md` is a fixture smoke, N = 23). Not a solo task.
- **Weight tuning (EVAL-2).** Needs independently reviewed examples with documented training permission (HB L442). Do not collect any.

---

## 15. Where the handbook, the runbook and the app disagree

| # | Disagreement | Treatment |
|---|---|---|
| D1 | Runbook s3.2 says record the interview in **Field log**; the real instrument is **Field records** -> **Interview record**. | Use Interview record. |
| D2 | Runbook s4.3 links the pretest and protocol to the first day; the web form cannot (G1, G2). | Documented gaps. |
| D3 | Runbook s6 says record the trial observation in the trial; the Trials box is free text (G5). | Typed measurement via developer/API. |
| D4 | Runbook s7 implies receipts can be logged; the web app logs only decline / no response (G4). | Documented. |
| D5 | HB UX-11 wants start/end and first wrong turn per task; the app stores dates only (G3, G7). | Clock times in notes. |
| D6 | HB L500 asks for a confidence rating; no field (G6). | Notes. |
| D7 | `v4-completion` is merged into `master` (merge `592a75f`); the runbook pins the gate-receipt commit (`6cabf1e`). | Use the receipt commit; write the hash on each sheet. |
| D8 | The runbook has no `docs/v4/field/` folder. | Private folder only; bring results to the developer, who writes redacted evidence into `docs/v4/`. |
| D9 | Runbook Appendix B says "4 of 5 unaided and binding constraint"; code uses `PASS_THRESHOLD`. | Consistent; threshold is 4. |
| D10 | The runbook assumes people. Solo runs use a self-participant flagged Rehearsal, so the Counts tab shows no solo row. | Intentional; the Counts tab staying empty is the correct result. |

---

## 16. What to bring back to the developer session

The point of the solo kit is to make the app and the first real study better. Bring:

1. **Filled templates** per task (s7.5, 8.5, 9.5, 10.5, 11.5, 12.6, 13.5), each starting `SOLO PROXY - does not close <ticket>`.
2. **Seal log and hashes** (`SEAL-LOG.txt`), the **randomisation log**, the pre-registrations, and for each blind grade the date the mapping was opened.
3. **Recording notes**: timestamps of first wrong turns, help cues and peeks, not the recordings themselves unless asked.
4. **Bugs with repro**: steps, expected, actual, screenshot, commit hash, data directory used.
5. **The list of things that felt wrong**: labels you misread, forms that asked for the impossible, places you wanted a field that is missing (add G-numbers where they apply).
6. **Anything the app refused** and the message, with whether the refusal was right.
7. **Ranked top three things a stranger will most likely fail on**, from your defect lists.

How each improves the product: bugs and refusals become fixes and regression tests; first wrong turns and defect lists become the UX changes to land before outsiders see it; G1-G8 confirmed in practice set the order for the missing links and forms (first-day link, receipt form, typed measurement form); the planted-error and walkable-case scores show whether the correction and interview flows are usable; the synthetic money chain becomes a fixture; the baselines (pretest, self-pass, latency) are the "before" figures for the first real learner; and the sealed materials (case set, exception pool, transform table, task sheet) are reusable for the first real session, so the first outside participant meets a rehearsed protocol.

The developer will: write nothing as field evidence from these, keep solo records in their own labelled place, link the pass and pretest (G1-G2), key in the synthetic receipts (G4-G5) in the solo data directory only, and update `QUALIFICATION.md` only to say that the protocols were rehearsed solo and that every ticket remains open.

Do not commit the databases, raw files or recordings. Keep `C:\Users\jerem\AXIOM-solo-data*` and `C:\Users\jerem\Documents\AXIOM-solo\` out of the repository.

---

## 17. Checklists

### Setup
- [ ] Study copy at the receipt commit; solo data directory used for every solo run
- [ ] Project `SOLO PROXY - not field evidence`; participant `SELF` flagged Rehearsal
- [ ] `SEAL-LOG.txt` created; hashes emailed to yourself; calendar entries for each wait
- [ ] Pre-registrations written for every task before its session

### M2.1
- [ ] Case set and key written, planted defects included, sealed
- [ ] Waited 7+ days; walked without opening the key
- [ ] Interview recorded; walkable lines read; defect flags scored
- [ ] Labelled solo proxy; nothing described as real

### M2.4
- [ ] Two independent published documents with URL, licence and date
- [ ] Both accounts and the disagreement recorded; nothing marked verified
- [ ] Source-version check done and written (steps and result)

### M7.2
- [ ] Domain chosen as unfamiliar; prior knowledge written; pool of 8 and keys sealed 7+ days earlier
- [ ] Pretest before anything; confidence noted
- [ ] Card drawn by `Get-Random` after the prediction, draw logged
- [ ] Unaided explanation with notes closed; recording on; every cue logged
- [ ] Graded blind 3+ days later against the sealed key; reviewer role Self
- [ ] Finalized; first-day record entered; no "pass" or "mastered" wording

### M7.3
- [ ] Return date and grace period set on day 0; non-return recorded if missed
- [ ] Transform table sealed; values drawn on the due day and logged
- [ ] Different case; sealed key not opened; latency and reasoning captured
- [ ] Blind-graded later; "what changed" logged for a failure or the gap noted

### M8.1
- [ ] Planted-error list sealed; corrections made without opening it
- [ ] Declined, no-access and synthetic-trial records entered
- [ ] Refusal behaviours tried (live trial with a blank control; replay basis)
- [ ] Real self-owned decision recorded as builder-operated only if it exists

### M8.2
- [ ] Scenarios sealed first; every outcome kind enacted; outcomes randomly assigned
- [ ] Substitution and archive refusals tried and written
- [ ] HB L575 chain reconciled; facts blocks ready for G4/G5
- [ ] Every row `SYNTHETIC`; nothing in the real database

### UX-11
- [ ] Task sheet (no control names) and key sealed before the wait
- [ ] Walkthrough and heuristic lists done with severities
- [ ] Fresh data directory; started at the landing screen; recorded; first wrong turns logged
- [ ] Blind artifact review done after a delay
- [ ] All labelled expert review, not usability test

---

## 18. Source index

Handbook lines: M2.1 L202; M2.4 L205; M7.2 L245; M7.3 L246; M8.1 L252; M8.2 L253; UX-11 L517; one-day protocol L494-505; UX-09 L507; UX-10 L509-515; UX-12 L519; field milestone acceptance L521; PROOF-1 L396-402; PROOF-2 L404-408; worked example L573-579; field test table L621; fixtures L623; "What counts as complete" L662.

Repository: `docs/v4/HUMAN-STUDY-RUNBOOK.md`; `docs/v4/QUALIFICATION.md`; `docs/v4/EVALUATION-MEASURES.md`; `docs/v4/2026-12-09_M2-EVIDENCE.md`, `..._M7-EVIDENCE.md`, `..._M8-EVIDENCE.md`; `docs/v4/UX-REDESIGN-PLAN.md`; `docs/v4/2026-12-09_RELEASE.md`; `docs/v4/2026-12-10_DRIFT_REPORT.md`; `docs/v4/LIVE-PROVIDER.md`; `scripts/recipes/README.md`; `STATE.md`. Code: `web/src/panels/FieldRecordsPanel.tsx`, `FieldRoster.tsx`, `InterviewRecord.tsx`, `UsabilitySession.tsx`, `FieldSessions.tsx`, `FieldProtocolPanel.tsx`, `ProtocolPracticeFields.tsx`, `AssessorDecision.tsx`, `FieldTrialPanel.tsx`, `ArtifactTracking.tsx`, `FieldDenominators.tsx`; `web/src/domain/fieldRecords.ts`; `api/axiom/field.py`, `engagements.py`, `proof_routes.py`, `cli.py`, `config.py`.
