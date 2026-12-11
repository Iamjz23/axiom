# AXIOM v4 - solo-developer guide to the human-gated tasks

For: the project owner, working completely alone: no operators, learners, buyers, reviewers or participants, and no outside resources. You play every role. You do not need to know anything about accounts payable, research, statistics, usability testing, git or the command line before you start. Everything you need is explained here.
Tickets covered: **M2.1, M2.4, M7.2, M7.3, M8.1, M8.2, UX-11**.

**What this guide is.** A practical companion to `docs/v4/HUMAN-STUDY-RUNBOOK.md`, rewritten for one person. The runbook says what the handbook wants recorded. This guide says how one person can run the same protocols as closely as possible, how to keep that one person from fooling themselves, and what the result is and is not worth.

**The one rule above all the others.** Everything you produce alone is a **solo proxy**. It does not close any of these tickets. It must never be recorded, described or exported as field evidence, as verified, or as a pass. Section 1 says task by task what stays open. Section 3.6 says how to label solo data so it cannot be mistaken for the real thing.

**How to read the citations.**

- `HB L202` = the handbook `C:\Users\jerem\Downloads\AXIOM-v4-Implementation-Handbook.md`, line 202.
- `RB s3` = `docs/v4/HUMAN-STUDY-RUNBOOK.md`, section 3.
- `QUAL` = `docs/v4/QUALIFICATION.md`. `M7-EV`, `M8-EV` = `docs/v4/2026-12-09_M7-EVIDENCE.md`, `..._M8-EVIDENCE.md`. `REL` = `docs/v4/2026-12-09_RELEASE.md`.
- **Bold** words are real button, tab or field names in the app, copied from the source files in `web/src/panels/`. Type or click exactly what is in bold.
- "(check)" marks something I could not confirm from the files. Try it before relying on it. The "how to find out" is always written next to it.
- "You should now see..." lines tell you what the screen looks like after a step. If you do not see it, stop and re-read the step before going on.
- "me" in "When you're done, send me..." means the developer session (section 16).

---

## Start here

### What AXIOM is, in three sentences

AXIOM is a program on your laptop that helps you work out how a business process really works (for example, how a company decides whether to pay a supplier's invoice), and what would change if you changed one thing. It keeps notes, evidence and predictions together, and it will not let a claim look stronger than the evidence behind it. It also has forms for recording what real people did when they used it or talked about it.

### What these seven tasks are for

The project's handbook says seven things (tickets) cannot be finished by writing code. They need **people**: someone to interview, someone to learn the tool, someone to try to buy something, someone to test the screens. You have no such people. So this guide gives you the next best thing: you run each task alone, carefully, and label the result a **solo proxy** (a stand-in). A solo proxy does two useful things:

1. It shows whether the app's forms and rules work, before a real person meets them.
2. It gives you a first baseline (how you did) and a rehearsed set of materials for the day a real person takes part.

A solo proxy does **not** prove that anyone else gets value from AXIOM. Section 1 says this task by task.

### How long it takes

About **25 to 30 hours of your own time**, spread over **about five weeks**. Most of the five weeks is waiting on purpose (7 days here, 3 days there). The waiting is what makes you a little less of the author and a little more of a reader of your own work.

### What you need

- Your laptop (Windows 11), the project folder `C:\Users\jerem\Projects\axiom`, and a web browser (Chrome or Edge).
- Nothing else: no accounts, no money, no other people, no API key. The app runs in "fixture mode" with built-in sample data.

### The exact order

1. Read the Glossary below once, then section 1 (what solo work can prove) and section 3 (how not to fool yourself).
2. Do the setup in section 4 (about 30 minutes). Make sure the check in 4.7 passes.
3. **Day 0** (half a day and an evening): write and seal ALL the prepared material for every task (each task section says what). Write a calendar entry for every wait.
4. **Day 1-2:** M2.4 (section 8), then the UX-11 expert review (section 13, methods 1 and 2).
5. **Day 8 or later:** M2.1 walk (section 7), M8.1 (section 11), the UX-11 cold start (section 13), then the M7.2 session (section 9).
6. **Day 11 or later:** blind-grade M7.2.
7. **Day 8 plus your declared delay (7-14 days):** M7.3 return (section 10). Blind-grade it 3 or more days later.
8. **Any time after day 1:** M8.2 (section 12).
9. At the end: assemble the files listed in each task's "When you're done, send me..." box, and section 16.

If a step in this guide says "stop", stop and write down what you saw. Do not guess.

---

## Glossary

Plain words. Words you meet first in a later section are defined here too.

| Word | What it means |
|---|---|
| **Accounts payable (AP)** | The part of a company that pays what the company owes its suppliers. If a supplier sends a bill, AP decides whether and when to pay it. |
| **Invoice** | A bill from a supplier: "you ordered 10 chairs, you owe 500". |
| **Purchase order (PO)** | The company's own written order to the supplier: "please send 10 chairs". |
| **Three-way match** | AP checks that three papers agree before paying: the purchase order (what was ordered), the receiving record (what arrived) and the invoice (what is billed). If they disagree, the invoice is held. |
| **Hold / release** | To **hold** an invoice is to stop it from being paid until a problem is sorted out. To **release** it is to let it be paid. |
| **Exception** | Any case that does not follow the normal path, for example an invoice on hold because the PO and the invoice disagree. |
| **Operator** | A person who does the real work in a process, such as an AP clerk who holds and releases invoices. |
| **Lead / acceptor** | The person who accepts or approves the output of the work. Not the person who did the work. |
| **Practitioner** | Someone who works in the field for real and so knows what a believable case looks like. |
| **Decision owner** | The role that has the authority to make a decision, such as "AP supervisor". |
| **Override** | When someone with more authority overrules a hold or a rule. |
| **Terminal disposition** | How a case finally ended: released, rejected, paid, written off. "Terminal" means last; nothing further is expected. |
| **Artifact** | A document or record that shows something happened: an approval email, a hold ticket, a signed order, an exported report. |
| **Observed case vs reported practice** | An **observed case** is one you actually looked at, with its artifact. A **reported practice** is only something someone said ("we usually do X"). It stays "reported" until checked against a case. |
| **Handbook (HB), runbook (RB)** | The two project documents that define the tasks (see the citations above). |
| **Ticket** | One item on the project's list of work, such as M7.2. Closing a ticket means it is finished with real evidence. |
| **Solo proxy** | A result you got alone, as a stand-in. Honest and useful, but it closes nothing. |
| **Rehearsal** | A practice run. In the app, a **rehearsal participant** is listed but never counted in any total. |
| **Synthetic** | Made up by you, on purpose, and labelled that way. A synthetic record is never evidence about the real world. |
| **Field evidence** | Records of real people doing real things in the real world. You cannot produce it alone. |
| **Verified** | Checked and reproduced by a **different person** who did not record it. You cannot verify your own work, so nothing you produce is "verified". |
| **Independent** | Not the learner, not the recorder, not the builder. Solo work is never independent. |
| **Pre-registration** | Writing down, before you start, what you expect, what counts as success and what you will not do, and sealing it. It stops you changing the rules after you see the result. |
| **Seal** | Save a file, compute its fingerprint (a hash), write the fingerprint and time in a log. Later you can prove the file was not changed. |
| **Hash / SHA-256** | A fingerprint of a file: a long string of letters and digits. Change one character in the file and the fingerprint changes completely. SHA-256 is the name of the method. |
| **Blind grading** | Marking answers without knowing which is which (who wrote it, which version, in which order), so your expectations cannot colour the mark. |
| **Rubric** | A short list of things an answer must contain, each ticked or not. |
| **Unaided** | Done without hints, notes or looking anything up. |
| **Binding constraint** | The one limit that actually decides how much work can get done (the bottleneck), for example "only two people can approve releases". |
| **Pretest** | A quick test **before** learning, to see what you already knew. |
| **Retention** | Whether you still remember or can do something after a delay. |
| **Transfer** | Using what you learned on a **different** case: new industry, new scarce resource, new authority. Remembering the same answer is not transfer. |
| **Latency** | How long it takes you to give a committed answer. |
| **Justified hold** | Deciding to hold (not release) a case, with a good reason. |
| **Counterbalancing** | When comparing two ways of doing something, changing which comes first so that "second time is easier" does not fool you. With one person it can only be partly done. |
| **Cohort** | The fixed group of people a study is about, defined before anyone joins. Yours has one member: you. |
| **Enrolment** | Adding a person to a cohort, with their role and consent. |
| **Denominator** | The number you divide by. "3 passed out of 5 who tried": 5 is the denominator. Silent, refused and absent people stay in it, so a result cannot look better by dropping them. |
| **Consent** | Permission to take part. A person who says no is recorded as no and still counted. |
| **Data directory** | The folder where the app keeps its database. A separate one for solo work keeps solo data away from real data. |
| **Commercial record chain** | The ordered steps of a deal: customer problem, sample shared, scoped offer, signed order, invoice, cash receipt, refund. Each step is its own dated record. |
| **Signed order / invoice / cash receipt / refund** | Signed order = the buyer agreed to buy. Invoice = the bill. Cash receipt = money actually arrived. Refund = money went back. An order or an invoice is not cash. |
| **Decline / no response** | The buyer said no, or said nothing. Both are real outcomes and are recorded. |
| **Bounded trial** | A small, time-limited test of a change in real work, with a stop rule and a way to roll back. |
| **Measurement (numerator / denominator)** | A figure recorded as a count over a base: "4 of 20 cases reopened". 4 is the numerator, 20 the denominator. |
| **Baseline / intervention** | The figure before the change (baseline) and under the change (intervention). |
| **ISO currency code** | The standard three-letter code for a currency: CAD, USD, EUR, JPY. The app refuses a made-up code. |
| **Minor units** | The smallest coin of a currency: cents for CAD or USD, so CAD 2,400.00 is 240000 minor units. Yen has none, so JPY 2400 is 2400. The Counts tab shows minor units. |
| **Cognitive walkthrough** | An expert review: for each task, write the right clicks, and at every click ask "would a newcomer know to do this?". |
| **Heuristic evaluation** | An expert review: walk the app and check it against ten well-known rules of good screens (Nielsen's heuristics). |
| **Usability test** | Watching real people who did not build a product try to use it. A review by you is not that. |
| **Formative** | Done to find problems and fix them, not to prove success. |
| **Severity (0-4)** | How bad a defect is: 0 cosmetic, 4 catastrophic. |
| **Terminal / PowerShell** | A window where you type commands. You will copy and paste them exactly. |
| **Folder path** | The address of a folder, like `C:\Users\jerem\Documents`. |
| **Port** | A numbered door on your laptop. The app uses door 8000, so its address is `http://127.0.0.1:8000`. |
| **Commit hash** | A short code (like `abb61dd`) naming the exact version of the program. You write it on every session sheet so the result is tied to a version. |
| **Fork / branch** | A copy of your model that you can change without damaging the original. |
| **Frozen run** | A saved, unchangeable snapshot of a comparison, so a later claim can point at it. |
| **Fixture mode** | The app running on built-in sample data with no outside service. |
| **Field protocol** | The app's drawer that walks a one-day learning session and scores it. |
| **Enrolment "SELF"** | Your own initials in the app (`SELF`). It is the only name you ever type for yourself, so the app can tell when you try to review your own work. |
| **Mapping file** | The file that says which random file name is which original. You open it only after grading. |

---

## 1. What solo work can and cannot prove

Read this first. It is deliberately blunt.

| Task | Solo version | What it proves | What stays open | What would close it later (smallest outside step) |
|---|---|---|---|---|
| **M2.1** Agree on a decision | A self-authored, realistic AP case file set (release, hold, contrary example) written and sealed in advance, then "walked" by you later from the artifacts alone; public AP policy documents kept as reported practice | The Interview record captures every field the handbook asks for; a reviewer can walk from case to artifact, owner and disposition when the data is complete, and the app shows "not walkable" when it is not | Any claim that a real operator agreed a real decision. A self-written case is not a real last release. Public policy is only "reported practice" | One conversation with one person who really releases or holds invoices, 60-90 minutes, using the same form |
| **M2.4** Resolve two perspectives | Two independent published documents from different roles (for example a supplier payment FAQ and a company AP policy) treated as the two accounts of one exception; plus a hands-on check that replacing a source version keeps the old quote | The form shows both accounts, the fields they differ on, a scoped unknown and a next observation; the "old quote survives a new source version" behaviour works | That the person doing the work and the person accepting the output were asked about the same exception. Published documents are not interviews | The same two questions put to a worker and an acceptor (two short conversations, or one person each) |
| **M7.2** First-day field study | You are the learner, in a domain you honestly do not know; the unseen exception is drawn at random from a pool you prepared and sealed at least 7 days earlier from public sources; grading is done by you days later, blind, against a sealed key | The protocol runs end to end inside 24 hours; the records capture pretest, confidence, help, time, omissions and rubric; the first-day form links the graded assessment and the pretest; you get a self-evidence baseline | Any claim of learning by a person who did not build the tool. Independent passes are zero by construction (you are the learner and the grader). "Industry mastered" is not supportable | One real learner who did not build AXIOM, plus one independent grader, on the same protocol |
| **M7.3** Retention and transfer | You return after the declared delay (7-14 days) to a transfer case whose surface, scarce resource and authority are filled in by a pre-written random transform; blind graded later | The delay, the non-return rule, the "different case" refusal, latency, hold and "what changed" records all work; you get a self-retention baseline | Retention in anyone else. Your own memory of the build, the key and the test makes it a weak proxy | The same learner as in M7.2 returning after the delay |
| **M8.1** Field-use qualification | A rehearsal of both paths: (a) corrections found against a sealed list of planted model errors, a declined and a no-access record with reasons, a trial declared with basis "synthetic example"; (b) optionally, a real decision of your own, recorded as "builder-operated" | The model-correction capture, the decline path, the trial-declaration controls, the typed-measurement form and the "synthetic cannot close" labelling all work. **The measurement cannot be verified by you** (see 11.2) | The ticket itself. HB L252: "A simulated pass cannot close this ticket." A decision by the builder is not an independent operator decision | One operator who owns a real decision saying yes or no to a bounded trial (or declining with a reason) |
| **M8.2** Destination-specific proof | The full record path run on **synthetic** artifacts through the **Commercial record** form and the **Destination proof** form: pilot paid / declined / refunded / no response / missing; interview assessed / declined; product transfer no response (a `measured` proof cannot be reached alone, see 12.2). Plus the HB L575 money chain recorded by hand | The bookkeeping works: each outcome takes only its own kind of record, substitution is refused, silence stays in the denominator, a rehearsal record states no real money | Any buyer receipt, operator measurement or hiring-reviewer assessment. No synthetic row is any of those. A verified operator measurement needs a second person | One real buyer, operator or hiring reviewer giving their own receipt, measurement or feedback, one destination at a time |
| **UX-11** Test with people who did not build it | Cold-start self-test after a wait of at least 1 week with tasks written before the wait, screen recorded; cognitive walkthrough and heuristic evaluation as named expert-review methods; blind artifact review after a delay | The first wrong turns, errors and time on task a builder still hits even after forgetting; a list of usability defects found by two inspection methods; the form (with per-task times and the artifact reference) works | The ticket's whole point is "people who did not build it". You cannot become unfamiliar with your own product. The result is an expert review, not a usability test | Three outside people (operator, learner, buying or hiring reviewer), 45-60 minutes each, then retest each material fix with new people |

**In one sentence:** solo work can prove the machinery works and give you a baseline; it cannot prove that anyone else gets value from it.

### 1.1 What a solo result may and may not be called

| You may write | You may not write |
|---|---|
| "Solo proxy - does not close M7.2." | "M7.2 pass", "verified", "field evidence" |
| "The protocol runs end to end; the app records X." | "Learner passed", "independent pass" |
| "Self-evidence baseline: I scored 4/5 on a sealed key, graded blind 6 days later." | "Industry mastered", "learned it in 24 hours" |
| "Synthetic paid pilot, recorded to test bookkeeping." | "Paid pilot", "revenue", "buyer receipt" |
| "Typed measurement recorded; not verified (no second person)." | "Measurement verified", "operator measured" |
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

Put every row in your phone or calendar on day 0, with a reminder.

### 2.3 What "closing" means here

A ticket closes only when the developer can write the matching evidence page from real records of real people (RB s8, Appendix C). Nothing here closes a ticket (QUAL: "external-use gate is closed until a real operator decision and its evidence exist"). The solo kit's value is that the first real conversation then goes smoothly and the app does not surprise you in front of a stranger.

---

## 3. The solo bias-control kit (read once, use everywhere)

One person playing author, subject and grader will fool themselves unless the roles are separated by time, by sealing and by chance. These are the controls. Each task section says which ones to use. They rely on the terminal you set up in section 4, so you may skim this section now and return after setup.

### 3.1 Pre-register before each session

**In plain words:** before you start a task, write down what you expect and what would count as success or failure, so that afterwards you cannot quietly change the goalposts. It takes ten minutes. Save it as a plain text file in the task's folder, named `prereg-<task>.txt`, then seal it (3.2).

Copy this and fill it in:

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

Worked example (M7.2):

```
Task / ticket: M7.2 first-day study              Date written: 2026-12-12
SOLO PROXY - does not close M7.2
Hypothesis: I can explain the binding constraint of an unseen hold case within 24 h of first meeting the domain.
Working means: the app records pretest, confidence, help and omissions and the first-day form links both assessments.
Failing means: a link is refused or a field I need is missing.
Pass rule: at least 4 of 5 rubric items unaided AND the binding constraint named correctly.
Stop rule: stop at 24 h elapsed from the first click; stop any single step after 10 min stuck and log it.
Help rule: opening any reference, note or website counts as help; I log time and what I opened.
Grader: me, blind, 3 or more days after the session, against key.md sealed on day 0.
Delay: 10 days, grace 3 days.
Randomisation: Get-Random picks the card after my prediction is committed; logged in RANDOM-LOG.txt.
I will NOT: re-read key.md or the pool before grading; edit the rubric after seeing my answer.
```

### 3.2 Seal and hash

**In plain words:** a hash is a fingerprint of a file. You compute it, write it in a log with the time, and later you can prove the file has not been edited since. Sealing a file = saving it, hashing it, logging the hash.

Do it in two commands. First tell PowerShell which file (change the path to the real file):

```powershell
$f = "C:\Users\jerem\Documents\AXIOM-solo\M7.2\key.md"
```

Then compute the hash and append a line to the seal log:

```powershell
"$(Get-Date -Format o)  $((Get-FileHash -Path $f -Algorithm SHA256).Hash)  $f" | Add-Content C:\Users\jerem\Documents\AXIOM-solo\SEAL-LOG.txt
```

You should now see: nothing printed. Open `C:\Users\jerem\Documents\AXIOM-solo\SEAL-LOG.txt` in Notepad. The last line looks like `2026-12-12T09:14:03.1234567-05:00  3F9A...(64 letters and digits)  C:\Users\...\key.md`. That line is the seal.

To check a file later, run the first command again (with the file name), then:

```powershell
(Get-FileHash -Path $f -Algorithm SHA256).Hash
```

Compare the printed 64 characters with the log line. Same = untouched. Different = the file changed (write that down; the control is broken for that file).

Make the log harder to backdate: email each new hash to yourself the same minute (the mail server timestamps it), and keep a second copy of `SEAL-LOG.txt` somewhere you do not edit (a cloud folder, a USB stick). Do not put it in the axiom project folder. Be honest about the limit: nothing stops a determined person from cheating themselves. These controls catch accidents and wishful memory, not intent.

After sealing, **do not open the sealed file again** until the stage that needs it. Do not "just check". If you do open it, write that in the log with the time and why; it weakens the control and the result must say so.

### 3.3 Randomise and log before the session

**In plain words:** never choose by feel (you will pick the easy card). Let the computer draw, and write the result down BEFORE the stage the draw is for.

Pick one of 8 exception cards (change the list to match your pool):

```powershell
Get-Random -InputObject 1,2,3,4,5,6,7,8
```

You should now see: one number, such as `5`.

A coin flip for arm order:

```powershell
Get-Random -InputObject 'current-tool-first','v4-first'
```

A random 8-character id:

```powershell
-join ((48..57)+(97..102) | Get-Random -Count 8 | ForEach-Object {[char]$_})
```

Randomisation log: a text file `C:\Users\jerem\Documents\AXIOM-solo\RANDOM-LOG.txt`, one line per draw:

```
Time (ISO) | What was drawn | Options | Result | Why this draw | Sealed file hash it refers to
2026-12-20T10:02 | M7.2 exception card | 1-8 | 5 | after my prediction was committed | 3F9A...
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

**In plain words:** you have several answers. You copy them under random file names and mark them in random order, so you do not know which is which. The mapping (random name to original) stays hidden until you have written your marks.

Put each answer in its own text file in `...\M7.2\outputs`. Before copying, delete any header such as "arm: v4" or "attempt 2" from the text you will grade (keep the original elsewhere). Then paste this whole block into PowerShell (change `M7.2` to the task folder):

```powershell
$src = 'C:\Users\jerem\Documents\AXIOM-solo\M7.2\outputs'
$dst = 'C:\Users\jerem\Documents\AXIOM-solo\M7.2\blind'
New-Item -ItemType Directory -Force $dst | Out-Null
$map = foreach ($f in (Get-ChildItem $src -File | Sort-Object { Get-Random })) {
  $id = -join ((48..57)+(97..102) | Get-Random -Count 8 | ForEach-Object {[char]$_})
  Copy-Item $f.FullName (Join-Path $dst "$id.txt")
  [pscustomobject]@{ id = $id; original = $f.Name }
}
$map | Export-Csv C:\Users\jerem\Documents\AXIOM-solo\M7.2\mapping.csv -NoTypeInformation
```

You should now see: no output; the folder `blind` contains files with names like `a3f09c1d.txt`. Move `mapping.csv` out of the task folder (for example to `C:\Users\jerem\Documents\AXIOM-solo\hidden\`), hash it (3.2), and open it only after the grades are written down and sealed.

With only a handful of outputs, one person cannot be fully blind: you may recognise your own phrasing. Say so in the result ("recognised own wording in 2 of 5").

### 3.6 Label everything as a solo proxy

Use all of these, not one:

1. **Separate data directory.** Never type solo data into the database you will later use for real field records. Section 4.5 starts the app with `--data-dir C:\Users\jerem\AXIOM-solo-data`. A fresh solo data directory also gives you the landing screen again (needed for UX-11). If you want separate solo runs, use a new folder each time (`AXIOM-solo-data-ux1`, ...).
2. **Project name.** Name the study project `SOLO PROXY - not field evidence` (Projects panel -> **Rename**).
3. **Rehearsal flag.** Enrol yourself with initials `SELF` and tick **Rehearsal participant (listed, never counted)** so no solo row can enter the Counts tab denominators. The Usability session form has no rehearsal box of its own; it follows the participant you pick, so enrol `SELF` flagged Rehearsal there too. (check) After saving a usability session, open the **Counts** tab and look for a "rehearsal" line in that cohort's list; if the session is counted as a real one, stop and tell me.
4. **Synthetic labels.** Case references start `SYNTHETIC-`. Use the **Seeded example** option, never **Field data**, in the Usability form. In the Commercial record form always tick **A rehearsal record: it states no real money** on the first record of a chain (later records in that chain inherit it and the box locks).
5. **Notes.** Every notes file starts with the line `SOLO PROXY - does not close <ticket>`. Every free-text **Note** field in the app starts with `SOLO PROXY:`.
6. **No second identity as reviewer.** The app refuses a reviewer who is the learner or the recorder. Do not defeat that by typing a different set of initials. Record the reviewer role honestly (**Self**). If the app refuses, that refusal is the correct answer to "can I grade my own pass?". (Extra rehearsal participants such as `SELF-S1` in M8.2 are different: they stand for the buyer, operator or reviewer roles in made-up scenarios; they never review anything.)
7. **Export check.** If you export anything from a solo database, check the synthetic or proxy label survives in the export. A missing label is a bug to bring to me.

### 3.7 Record yourself

Screen-and-voice record every subject session (Windows: press `Win+Alt+R` for the Xbox Game Bar recorder, or use OBS). It shows the real timing, the first wrong turn and any peeking. Keep recordings in the private folder (`C:\Users\jerem\Documents\AXIOM-solo\`), never in the project folder. Write timestamps of key moments in the notes (mm:ss). Screenshots: press `Win+Shift+S`, drag a rectangle, then paste into Paint and save as a .png in the task's `screens` folder.

### 3.8 Counterbalancing when there is one person

Order effects are large when the same brain does both arms. If you compare "current tool" with "v4":

- Use at least four comparable cases, two per arm, and draw the assignment and the order by `Get-Random` (s3.3) before the first session.
- Never reuse a case across arms.
- Report the comparison as descriptive, never as a result: with one person, practice carries over and the order cannot be undone. Say "n = 1, order-confounded".

---

## 4. Setup chapter (about 30 minutes, once)

You will type commands into **PowerShell**. A command is one line of text you copy, paste and press Enter. Each block below is one command. Copy exactly, one block at a time, and read what comes back before the next block.

### 4.1 Open a terminal

1. Press the Windows key.
2. Type `PowerShell`.
3. Press Enter.

You should now see: a window (usually dark blue or black) with a line ending in `>`, such as `PS C:\Users\jerem>`. That line is the **prompt**; it is waiting for a command. To paste, right-click inside the window (or press Ctrl+V).

### 4.2 Go to the project folder

```powershell
cd C:\Users\jerem\Projects\axiom
```

You should now see: the prompt changes to `PS C:\Users\jerem\Projects\axiom>`.

Check you are in the right place:

```powershell
dir
```

You should now see: a list that includes `api`, `web`, `docs` and `README.md`.

### 4.3 Check the tools are installed

```powershell
uv --version
```

You should now see: something like `uv 0.5.x`. The number does not matter.

If you see `uv : The term 'uv' is not recognized...`: uv (the tool that runs the app's Python part) is not installed. Install it with:

```powershell
winget install --id=astral-sh.uv -e
```

Then **close the PowerShell window, open a new one (4.1), do 4.2 again**, and re-run `uv --version`. If `winget` is also missing, open `https://docs.astral.sh/uv/` in your browser and follow the Windows instructions there.

Next check Node (needed only to build the screens):

```powershell
node --version
```

You should now see: `v24.x.x`. If it says not recognized, install Node 24 from `https://nodejs.org/`, open a new PowerShell and start again at 4.2.

Record the exact version of the program you are running (write it on every session sheet as "App version"):

```powershell
git rev-parse --short HEAD
```

You should now see: seven letters and digits such as `abb61dd`.

### 4.4 Build the screens (first time, and after any program update)

**Important change from older versions of this guide:** the forms this guide uses (clock times, confidence, pretest picker, Commercial record, Record a typed measurement) were added **after** the old "study copy" commit `6cabf1e`. So do **not** use that old copy any more. Run solo work from the project folder you are in now. Write the commit hash from 4.3 on every sheet. A solo data folder made with this version should not be opened by an older version.

```powershell
corepack pnpm install
```

You should now see: a few lines of progress ending with something like `Done`. It can take a minute.

```powershell
corepack pnpm build
```

You should now see: lines ending with `built in` and a time. This takes 1-2 minutes.

```powershell
uv sync --project api
```

You should now see: `Resolved ... packages` or `Audited ... packages`.

### 4.5 Make your private folders

All your notes, keys, logs and screenshots live in one private folder outside the project. This creates it and one sub-folder per task:

```powershell
"M2.1","M2.4","M7.2","M7.3","M8.1","M8.2","UX-11","hidden" | ForEach-Object { New-Item -ItemType Directory -Force "C:\Users\jerem\Documents\AXIOM-solo\$_" | Out-Null }
```

You should now see: no output (that is good). Open `C:\Users\jerem\Documents\AXIOM-solo` in File Explorer to confirm the folders are there.

Create the two log files:

```powershell
New-Item -ItemType File -Force C:\Users\jerem\Documents\AXIOM-solo\SEAL-LOG.txt, C:\Users\jerem\Documents\AXIOM-solo\RANDOM-LOG.txt | Out-Null
```

### 4.6 Start the app with a solo data folder

The **data folder** is where the app keeps its database. Pointing it at `AXIOM-solo-data` means everything you type here stays separate from any real data. The folder is created on first start.

```powershell
uv run --project api python -m axiom serve --data-dir C:\Users\jerem\AXIOM-solo-data
```

You should now see: lines such as `INFO: Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)`. The prompt does **not** come back: the app is running in this window. Leave this window open. (The default port is 8000, set in `api/axiom/cli.py`.)

### 4.7 Open it in the browser and sanity-check (2 minutes)

1. Open Chrome or Edge.
2. In the address bar type `http://127.0.0.1:8000` and press Enter.

You should now see: the AXIOM screen. On a fresh data folder it shows **Start with a decision** with three buttons at the top (**Understand a role**, **Fix a workflow**, **Test an offer**) and a list of cases with **Open this case** buttons. A small chip such as **(fixture · vN)** shows the version. Note it beside the commit hash.

Then check:

1. Open `http://127.0.0.1:8000/api/health` in a new tab. You should see text containing `"status": "ok"`.
2. Back in the first tab, click **Open this case** on any case. The notebook screen opens with a row of buttons including **Field protocol**, **Review**, **Field records**, **Trials**, **Projects**, **Compare**, **Export**, **Sources**, **Cases**.
3. Click **Compare**, then **Freeze comparison**; the run appears under **Frozen runs**.
4. Click **Field protocol**. It opens and says "Draft not saved yet" until you type. Close it.
5. Click **Field records**. It opens with five tabs: **Cohorts and people**, **Interview record**, **Usability session**, **First day, return, use, proof**, **Counts**.

If any step fails, stop and bring the exact message (section 4.10 for the common ones).

### 4.8 Stop the app

Click the PowerShell window where the app is running and press **Ctrl+C** (hold Ctrl, press C).

You should now see: a few lines ending with `Finished server process` or similar, and the prompt `PS C:\...>` comes back. Closing the browser tab does not stop the app; Ctrl+C does.

### 4.9 Back up, and hash a file

**Back up** (do this before every subject session and after every session). The app must be **stopped** (4.8) or the copy may be half-written. First tell PowerShell which data folder, then back up. Two commands, one block each:

```powershell
$env:AXIOM_DATA_DIR = "C:\Users\jerem\AXIOM-solo-data"
```

```powershell
uv run --project api python -m axiom backup --to C:\Users\jerem\AXIOM-solo-backups
```

You should now see: a line naming the backup file that was written (a timestamped copy of `axiom.db`). `backup` has no `--data-dir` flag; it reads the `AXIOM_DATA_DIR` setting you just made (`api/axiom/cli.py`, `api/axiom/config.py`). The setting lasts only until you close this PowerShell window. Without it, `backup` copies the default `data\` folder instead, which is the wrong one. Copying the folder `C:\Users\jerem\AXIOM-solo-data` as plain files with the app stopped also works.

**Hash a file** (the fingerprint from section 3.2). Either command works:

```powershell
Get-FileHash -Algorithm SHA256 C:\Users\jerem\Documents\AXIOM-solo\M7.2\key.md
```

You should now see: a small table with `Algorithm  Hash  Path`; the Hash is 64 letters and digits.

```powershell
certutil -hashfile C:\Users\jerem\Documents\AXIOM-solo\M7.2\key.md SHA256
```

You should now see: `SHA256 hash of ...:`, then the 64 characters, then `CertUtil: -hashfile command completed successfully.`

### 4.10 If a command fails

| What you see | What it means | What to do |
|---|---|---|
| `uv : The term 'uv' is not recognized` | uv is not installed, or this window was opened before it was | 4.3: install, close the window, open a new one, `cd` again |
| `corepack : The term 'corepack' is not recognized` or `node` not recognized | Node is not installed | Install Node 24 from nodejs.org, open a new PowerShell |
| `[Errno 10048]`, `address already in use`, or `only one usage of each socket address` | Port 8000 is taken, usually by an earlier copy of the app you forgot to stop | Find the old window and press Ctrl+C. If you cannot find it, run the app on another port: add `--port 8001` at the end of the start command, and use `http://127.0.0.1:8001` in the browser. Use the same port all session |
| `cd : Cannot find path ...` | A typo in the folder name | Copy the path again exactly |
| Page does not load (`This site can't be reached`) | The app is not running, or you used the wrong port | Look at the PowerShell window: is it still showing `Uvicorn running`? If the prompt is back, start it again (4.6) |
| The page loads but is blank or shows an old layout | The screens were not built | Stop the app (4.8), run `corepack pnpm build` (4.4), start again, press Ctrl+F5 in the browser |
| A form you expect (for example **Commercial record**) is missing | You are on an old build or the wrong folder | Check `git rev-parse --short HEAD` is the version you meant, rebuild (4.4), restart |
| Running scripts is disabled | Only for `.ps1` script files; the commands in this guide are typed, not scripts | Do not run `.ps1` files; copy the commands instead |
| Anything else | | Copy the whole red message into your notes and stop; bring it to me |

### 4.11 One study project, per data directory

Field records are stored per project, **and the first-day pretest, graded assessment and transfer case are looked up inside the same project** (the app searches the project you are in for assessments of the case you type). So in each solo data directory:

1. On the landing screen choose a case (**Open this case**). This is your study project.
2. Click **Projects**, find it, click **Rename**, and name it `SOLO PROXY - not field evidence`. Save.
3. Keep **every** Field records entry, and the M7.2 and M7.3 Predict and Field protocol work, in this one project. If you open a different case from **Cases**, you are in a different project; switch back with **Projects** before using **Field records**.

(check) Rename flow: in **Projects**, each project has a **Rename** button. If the name does not stick, tell me.

### 4.12 How the Field records panel works

Click **Field records** (button `#open-field-records`). **Recorded by** needs your initials (`SELF`) before most save buttons enable. After each save a line appears under the tabs: green-ish text starts with the notice, red text with the error. Read it every time.

| Tab | What it holds | Used by |
|---|---|---|
| **Cohorts and people** | 1 Fix the cohort; 2 Enrol, or record the refusal; 3 Withdrew, did not come, did not return | all |
| **Interview record** | Decision interview, two accounts of one exception, where they differ | M2.1, M2.4 |
| **Usability session** | One session per participant, plus a blind artifact review | UX-11 |
| **First day, return, use, proof** | First-day session, return (transfer), what changed after a failed return, field-use decision, **Commercial record**, destination proof | M7.2, M7.3, M8.1, M8.2 |
| **Counts** | Denominators: approached, consented, refused, enrolled, passes, non-returns, cash by month, plus the list of recorded sessions | all |

**Cohort kinds** (**What it is for**): Decision interview (M2.1, M2.4); First-day study and return (M7.2, M7.3); Field-use decision (M8.1); Destination proof (M8.2); Usability sessions (UX-11).

**Roles** you can enrol, by cohort kind (enforced by the app): interview = Operator, Lead (accepts the output), Practitioner, Other; learning = Learner, Practitioner, Other; field-use = Operator, Lead, Other; destination = Buyer, Operator, Hiring reviewer, Other; usability = Usability participant, Hiring reviewer, Buyer, Other.

**Enrolling** needs **Cohort**, **Role**, **Initials (no customer names)**, **Consent**, **What was explained is recorded, and why**, **Eligibility**, and for learners **First case (links the learning record)**. The cohort itself needs **Name**, **Who is eligible**, **Cohort definition (before any outcome)**, **Observation window**, (learning only) **Declared return delay (days)**, **Who grades**, **Criteria, fixed now**; press **Fix cohort**. A cohort cannot be edited after it is fixed.

Solo values: Consent = **Granted**; in the explanation field write `SOLO PROXY: self, rehearsal`; Eligibility = **Eligible**; tick **Rehearsal participant (listed, never counted)**; press **Enrol**.

**Records cannot be edited afterwards, and the browser forms cannot correct a first-day, return, decision or proof record** (a mistake is "a correction that names the record it replaces", which only the server accepts). So read each form once more before you press its button, and take a screenshot first. See gap G7 in section 6.

---

## 5. Data you may use (short)

You do not need anyone's consent now, so the old consent and recruitment text is gone. Two rules replace it.

1. **Public data only, within its licence.** Public process descriptions, published AP policies, regulator guidance, incident reports and open datasets are fine if the licence lets you copy or quote them for this use. Note the licence and URL for each. When in doubt, paste a paraphrase and link, not the text. HB L204 and `scripts/recipes/README.md` cover the public datasets (UCI, BPI, O*NET): check each licence, run the recipes locally, and keep CI fixtures labelled synthetic.
2. **No real third parties' private data.** Do not paste real invoices, supplier names, bank details, employer documents or colleagues' words into any record, even your own database. If you use something from your own workplace, you need your employer's permission and it still counts as someone else's data. Use initials, not names; keep raw material in the private folder outside the repository (`C:\Users\jerem\Documents\AXIOM-solo\`).

Everything from a public source is kept as **reported practice** or **published account**, never as an observed case.

---

## 6. What the app can and cannot record today (remaining gaps G1-G8)

Many gaps in the first version of this guide are now closed in the browser: the first-day form links the graded assessment and the pretest; confidence (0-100) is a field; clock start and end (HH:MM) exist on the interview, first-day, return, decision, proof and usability records; the usability form has per-task start and end times and an artifact reference; there is a **Commercial record** form; and there is a typed trial measurement form. What is still missing or limited, found by reading `web/src` and `api/axiom`:

| # | Gap | What to do |
|---|---|---|
| G1 | **Case keys are typed, not picked.** The first-day **Case**, the enrolment **First case**, and the return's **Transfer case** are free text. The pickers (graded assessment, pretest) find only assessments whose case key matches exactly. A typo gives an empty picker. | Copy the key from **Field protocol**: the line `Case: <project id>:<branch or baseline>` at the top. Paste, never retype. |
| G2 | **The trial id is not shown in the Trials panel.** **Record the decision** with **Run a bounded trial** asks for "The declared trial id". The id exists only as a hidden attribute on the page. | Open `http://127.0.0.1:8000/api/blueprints/<project id>/trials` in the browser (the project id is the part of the case key before the colon). Find the `"id"` of your trial in the text and copy it. (check) If that address shows an error, bring the message. |
| G3 | **The usability artifact reference is free text** (an export id or file reference). The app cannot open or check the file, so "Completed" rests on you. The blind review reads the reference, not the file. | Save the artifact under `UX-11\raw\` and type its file name (and the session time) as the reference. |
| G4 | **M2.4 accounts have no "from a published document" basis.** Both accounts look like interview accounts, and the disagreement form cannot record "no difference" (it needs at least one field they differ on). | Start every account text with `SOLO PROXY: from a published document, not an interview.` If the two documents agree, record that in your notes only. |
| G5 | **The Predict (pretest) form has no time-taken or confidence field.** Score, "I named the binding pool", help and your name are all it keeps. | Time in your notes. Confidence goes in the first-day form (**Learner's own confidence before the example was opened**). |
| G6 | **No commercial or cost record beyond order, invoice, receipt and refund.** External costs, labour valuation and margin have no form; and a rehearsal chain is, by design, excluded from the Counts cash lines. | Do the HB L575 arithmetic on paper (12.5, step 9). The Commercial record list under the form is where you read each rehearsal record back. |
| G7 | **No in-browser correction of a first-day, return, decision or proof record** (the forms send no "supersedes" field) and **one proof per participant per destination**. A second attempt is refused. | Practise in a throw-away data folder first. In the real solo folder, double-check before pressing the button. For M8.2 use a separate rehearsal participant for each scenario (12.5). If you record something wrong, write it down and bring it to me; do not work around it. (check) Try pressing a second **Record the proof** for the same participant once, to see the message. |
| G8 | **A usability session has no rehearsal flag of its own**, and the artifact review's **Reviewer (not the participant)** can only be someone enrolled in the usability cohort. With one person there is no valid reviewer. | The refusal is the correct result; write the message down (13.4 D). |

**Limits that are by design, not gaps** (do not try to get around them):

- You cannot **verify** a typed measurement. **Verify the figure** needs an "Independent reviewer" who is not the person who recorded it; the app refuses the same person (`review_not_independent`). So a **measured** destination proof can never be reached alone.
- You cannot be an **independent** grader or reviewer of your own work; no solo pass is independent.
- A rehearsal record never counts as cash, as a pilot, or in any cohort total.

---

## 7. M2.1 - Agree on a decision

**What you are trying to find out, in plain words.** The project's idea is that you can follow a real decision (an invoice was held, then released) from the case, to the paper that shows it, to the person who owned the decision, to how it ended. This task checks two things: does the app's **Interview record** form hold everything the handbook asks for, and can a reader who did not just write the case walk that path? You do it with a made-up case set you write today and read again a week later, so you have half-forgotten it.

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

**A. Day 0 - author the case set** (about 2 hours). In `C:\Users\jerem\Documents\AXIOM-solo\M2.1\case-set\` (create the `case-set` folder in File Explorer), write realistic, clearly fictional artifacts as small text files. Base the shape on public AP descriptions (a university or government AP procedure, a public three-way-match explanation; note licence and URL). For each case make a short artifact file (an approval email, a hold ticket, a release record) with a date, a role (not a name) and an outcome:

1. Last ordinary release: artifact, date, where it "lives", decision owner (role), terminal disposition.
2. Last difficult hold: same four things, plus **who could override it**.
3. A contrary example where usual practice did not hold.
4. Period covered (from, to).
5. Whose time is costly; which errors would stop a trial; (skip the customer-friction sentence; the form wants it only "with permission", and there is nobody to ask).
6. Two planted defects: one case with the decision owner missing from the artifact; one hold whose disposition is not stated anywhere.
7. Three practices that appear only in the public policy documents (no case): these are "reported practice".

Write `key.md` in the `M2.1` folder: for every case the correct artifact, owner, disposition, and the list of planted defects. Write the pre-registration `prereg-M2.1.txt` (s3.1): hypothesis "a walker who did not just write the set can reach the right owner and disposition for the 3 sound cases and is blocked on the 2 defective ones". Seal the case-set files, `key.md` and the pre-registration (s3.2) and put the walk date (7+ days away) in your calendar.

**B. Day 7 or later - walk it** (about 1 hour). Do not open `key.md`. Start the app (4.6) and open the study project (4.11).

1. Click **Field records**. In **Recorded by** type `SELF`. You should now see: the red hint "Name who is recording before saving anything." disappears.
2. Tab **Cohorts and people**, box **1 · Fix the cohort before anyone is enrolled**. Set **What it is for** = **Decision interview (M2.1, M2.4)**. **Name** = `SOLO PROXY M2.1`. **Who is eligible** = `SYNTHETIC case set, self only`. **Cohort definition (before any outcome)** = `Rehearsal: one self participant walks a self-written case set`. **Observation window** = the dates of your walk. **Who grades** = `SELF (not independent)`. **Criteria, fixed now** = the acceptance sentence from 7.1. Press **Fix cohort**. You should now see: the notice "Cohort fixed..." and your cohort in the list below.
3. Box **2 · Enrol, or record the refusal**. **Cohort** = yours. **Role** = **Operator**. **Initials (no customer names)** = `SELF`. **Consent** = **Granted**. **What was explained is recorded, and why** = `SOLO PROXY: self, rehearsal`. **Eligibility** = **Eligible**. Tick **Rehearsal participant (listed, never counted)**. Press **Enrol**. You should now see: "Enrolled." and a line `SELF · operator · consent granted · eligible · rehearsal`.
4. Tab **Interview record**, box **Decision interview (session 1)**. **Interviewee** = `SELF (operator)`. **Interviewed on** = today. **Clock start (optional)** and **Clock end (optional)** = the time you start and finish entering (for example 14:05 and 15:10; both or neither). **Period covered: from** and **to** = the case set's period. **Whose time is costly** and **Errors that would stop a trial** = from the artifacts. Leave **One sentence of customer friction (only with permission)** empty.
5. Under **Cases**, enter each case in turn. **Which case** = **Last ordinary release** (then **Last difficult hold**, then **A contrary example**). **Basis** = **A case we looked at** (you are reading the artifact file in front of you). **Case reference (no customer names)** = `SYNTHETIC-REL-01`. Then **Artifact, where it is described instead** = the file name; **Artifact date**; **Where the artifact lives**; tick **The artifact can be shared** (it is made up); **Decision owner**; **Terminal disposition**. For the hold also fill **Who could override it**. Press **Add this case**. You should now see: the case appears in the list under the button, as `last ordinary release: SYNTHETIC-REL-01 (observed case)`.
6. For the three policy-only items choose **Basis** = **A reported practice (not yet checked against a case)**; the form then shows **What they said happens** instead of the artifact boxes. Case reference `SYNTHETIC-POLICY-01`, etc. **Add this case** each time.
7. For the two planted defects enter honestly what the artifact shows, including a blank **Decision owner** or **Terminal disposition**. If the form or the server refuses, copy the message into your notes; that is a result.
8. Press **Record the interview**. You should now see: the notice "Interview recorded...", and in the list below a line like `2026-12-20 14:05-15:10 · 2026-01-01 to 2026-11-30 · ordinary release walkable, hold not walkable, 3 reported practice(s) not yet checked`, with one sub-line per case showing its owner and disposition.
9. Now open `key.md` and compare. Score: walkable cases that match; defects the app flagged vs missed; fields you could not fill.

**C. Optional** - paste public policy text with **Sources** -> **Paste a source** (box **Title**, **Text**, **Why this record was collected**, **Share scope** = private; press **Save source**) and note its licence.

### 7.5 Data to capture

Save as `C:\Users\jerem\Documents\AXIOM-solo\M2.1\RESULT-M2.1.txt`.

```
SOLO PROXY - does not close M2.1
App version (commit + chip): __   Data folder: C:\Users\jerem\AXIOM-solo-data
Hash of case set and key, time sealed, time walked, hours between:
Cases entered / walkable / matched key:
Planted defects flagged by app / missed:
Fields you could not fill, forms that refused (exact message), confusing labels:
Reported practices count and sources + licences:
Moments you were tempted to peek at the key:
Clock times shown in the interview line (start-end):
```

Worked example (filled):

```
SOLO PROXY - does not close M2.1
App version: abb61dd (fixture v4)   Data folder: C:\Users\jerem\AXIOM-solo-data
Hashes: caseset-hash 3F9A..., key 71C2...; sealed 2026-12-12 21:40; walked 2026-12-20 14:05; 184 hours between
Cases entered 6 / walkable 3 / matched key 3 (REL-01, HOLD-01, CONTRARY-01)
Planted defects: REL-02 (no decision owner) flagged "not walkable" - caught. HOLD-02 (no disposition) - app accepted it as walkable?? -> BUG or my entry error; steps: ...
Could not fill: nothing blocked me; "Terminal disposition" label unclear (is "released" a disposition?)
Reported practices 3: university AP policy (CC BY 4.0), URL...
Tempted to peek: twice, at 14:20 and 14:41; did not
Clock times: 14:05-15:10
```

### 7.6 Common mistakes

| Mistake | Why it matters | Do instead |
|---|---|---|
| Opening `key.md` before the walk | The control is gone | If you did, write when and why in the result |
| Choosing **A case we looked at** for a policy-only item | A policy sentence is not a case; the app would then count it as a case | Use **A reported practice** |
| Using a real company or person's name in **Case reference** or **Decision owner** | The field says "no customer names" | `SYNTHETIC-...` and role names only |
| Forgetting **Recorded by** | Every save button stays grey | Type `SELF` first |
| Ticking nothing in **Rehearsal participant** | The record would look real | Tick it |
| Pressing **Add this case** for a case then forgetting **Record the interview** | The cases stay only on screen and are lost | Always finish with **Record the interview** and check the list |
| "Fixing" the planted defect while entering | You lose the test | Enter exactly what the artifact shows |

### 7.7 Done (solo)

The case set walked; the planted-defect check scored; every gap written. **Does not count and must not be said:** that M2.1 is closed or that any case is real; entering a synthetic case with **Basis** "A case we looked at" in anything but the solo data directory.

### 7.8 When you're done, send me...

From `C:\Users\jerem\Documents\AXIOM-solo\`:

- `M2.1\RESULT-M2.1.txt` (filled 7.5)
- `M2.1\prereg-M2.1.txt`, `M2.1\key.md`, the `M2.1\case-set\` folder
- `SEAL-LOG.txt`
- `M2.1\screens\interview-list.png` (screenshot of the interview list line and its sub-lines)
- A list of labels or fields that were unclear and every refusal message (in the RESULT file)

---

## 8. M2.4 - Resolve two perspectives

**What you are trying to find out, in plain words.** Two people can describe the same problem differently: the clerk who does the work says one thing, the manager who approves the result says another. The app has a form to keep both accounts side by side, say exactly where they differ, and say what is still unknown. You cannot interview two people, so you read two documents written by different roles and treat them as the two accounts. The second half of the task tests something you can fully test alone: when a source text is updated, does the app keep the old quote tied to the old version?

### 8.1 The handbook text

**HB L205:** "Ask the person doing the work and the person accepting the output about the same exception. Link disagreements to fields, evidence date and the next observation."

**Acceptance:** "The UI can display both supported accounts and a scoped unknown. Replacing a source version cannot silently replace an old quote or advance the verification state."

### 8.2 Can solo work close it?

**No.** It asks for two different people. Two documents published by two different authors are not interviews. **Part of it is real, though:** the software half (section 8.4) can be tested alone and is evidence about the software.

**What the solo version establishes:** the form displays both accounts, the fields they differ on, an evidence date, a next observation and a scoped unknown; and (8.4) an old quote stays tied to its old source version. **Stays open:** that a worker and an acceptor genuinely disagreed. **Smallest outside step:** the same questions to one worker and one acceptor, separately.

### 8.3 Roles and procedure

Play "the person doing the work" and "the person accepting the output" using two **independent published documents** about the same exception, authored by different roles. Example: a company-side AP policy for a held invoice (acceptor) against a supplier-side payment FAQ or a help-desk page (worker side). Note both URLs, licences and publication dates. Do not write either account yourself; quote a short passage or paraphrase it (copyright: keep any quote under a sentence).

1. Choose one exception (for example "invoice on hold because the purchase order does not match"). Give it a reference starting `SYNTHETIC-` if the exception is imagined, or `PUBLISHED-` if it is described in the documents.
2. Pre-register the differences you expect (`prereg-M2.4.txt`, s3.1) and seal it (s3.2), then read the second document.
3. In **Field records** (type `SELF` in **Recorded by**), tab **Cohorts and people**: fix a cohort **What it is for** = **Decision interview (M2.1, M2.4)** named `SOLO PROXY M2.4` (fields as in 7.4 B step 2; **Who is eligible** = `published documents, self`). Enrol two rehearsal participants in it, with **Consent** = **Granted**, **What was explained...** = `SOLO PROXY: a published document, not a person`, **Eligibility** = **Eligible**, and **Rehearsal participant** ticked: initials `DOC-W` with **Role** = **Operator** (the worker-side document) and `DOC-A` with **Role** = **Lead (accepts the output)** (the acceptor-side document). You should now see: both lines in the people list ending `rehearsal`.
4. Accounts attach to an interview record. If you did M2.1 you can attach to that one. Otherwise tab **Interview record**, **Decision interview (session 1)**: **Interviewee** = `DOC-W`, **Interviewed on** = today, **Period covered** = a span including both publication dates, **Whose time is costly** and **Errors that would stop a trial** = `SOLO PROXY: document reading, no interview`; add no cases; press **Record the interview**. (check) If the form refuses an interview with no cases, add one case with **Basis** = reported practice and note it.
5. Box **Two accounts of one exception (M2.4)**: **Recorded in interview** = that interview; **Whose account** = **The person doing the work**; **Person** = `DOC-W`; **The exception** = your reference; **Their account** = `SOLO PROXY: from a published document, not an interview. ` then your paraphrase (gap G4); **Evidence date** = the document's publication date; **Supporting source** = a pasted source if you saved one (see 8.4 for pasting), else leave **none**. Press **Record the account**. Then repeat with **Whose account** = **The person accepting the output**, **Person** = `DOC-A`. You should now see: the notice "Account recorded." each time.
6. Box **Where the two accounts differ**: **Worker's account** and **Acceptor's account** (pick the two just recorded); **Fields they differ on (comma separated)** (for example `who can release, evidence required`); **Evidence date**; **The next observation** (what you would check next, e.g. "ask a real AP lead which of the two applies"); **What stays unknown, and for which cases**. Press **Record the disagreement**. You should now see: the notice "Disagreement recorded with its scoped unknown. Nothing is marked verified." and, in the list at the bottom, `<exception>: <status>`, `Worker: ...`, `Acceptor: ...`, `Differs on ... Unknown: ... Next: ...`.
7. If the documents agree, the form cannot record "no difference" (it needs at least one field). Write "no disagreement found" in your notes only (gap G4).

### 8.4 The software half: replacing a source version

1. Click **Sources**. In **Paste a source**: **Title** = `SYNTHETIC-SOURCE-QUOTE`; **Text** = three short sentences you write (for example "Invoices over 10,000 need a second approver. Holds expire after 30 days. A buyer may release a hold below 500."); **Why this record was collected** = `SOLO PROXY: version test`; **Share scope** = private. Press **Save source**. You should now see: the title in **Saved versions** with `v1`.
2. Click the title. The reader opens below. Select with the mouse the sentence "Holds expire after 30 days." and press **Check selected quote**. You should now see: `matched` and a button **Attach as claim card**; press it. You should now see: "Attached as ...; the claim keeps its source version, span and hash."
3. Link the source to a record: in **Field records** -> **Interview record**, make a case (as in 7.4 B step 5) and choose the source in **Artifact in Sources (or describe it below)**, then **Record the interview** (or use **Supporting source** in **Record the account**). You should now see in the interview list: `... · source v1` on that case.
4. Back in **Sources**, click the title, press **New version**. The paste form fills with the old text and the chip "saving as a new version" appears. Change the quoted sentence ("Holds expire after 45 days."). Press **Save source**. You should now see: two entries, `v1` and `v2`.
5. Check: click the `v1` entry. You should now see: the old wording, and "this is the version the claim was anchored to, not the latest". The interview-list case still reads `source v1`. The claim card still points at v1 (check the claim card in the notebook). Nothing was marked verified. The account does not show the new wording.
6. Write what you saw. A pass here is a software observation, not a field result. If any of it fails, that is a bug: write the exact steps.

### 8.5 Data to capture

Save as `...\M2.4\RESULT-M2.4.txt`.

| Field | Account 1 (worker side) | Account 2 (acceptor side) |
|---|---|---|
| Document, URL, licence, publication date | | |
| Role the author speaks for | | |
| Account (paraphrase) | | |
| Fields that differ / next observation / scoped unknown | joint | joint |
| Old-quote-survives check: steps, result | | |

Worked example (account 1 column): `Supplier help centre "Why is my invoice on hold?", https://example.com/help, licence: all rights reserved so paraphrase only, 2025-03-01; speaks for the supplier's AR clerk; account: "Invoices are held when the PO number is missing; contact AP with the PO number to release"`.

### 8.6 Common mistakes

| Mistake | Do instead |
|---|---|
| One document used for both accounts | Two different authors, different roles |
| Writing the account in your own words as if it were a document | Paraphrase the document and start with `SOLO PROXY: from a published document, not an interview.` |
| Forgetting to pick **Recorded in interview** | The **Record the account** button stays grey; record or choose an interview first |
| Judging the old-quote check from memory | Do the click-through; screenshot v1 and v2 |
| Typing a long copyrighted passage | One short phrase or a paraphrase |

### 8.7 Done (solo) and what does not count

Both accounts and the disagreement are in the list; the source-version check is written down. Not counted: any claim that a worker and acceptor were interviewed; one document used twice.

### 8.8 When you're done, send me...

- `M2.4\RESULT-M2.4.txt` (filled 8.5), `M2.4\prereg-M2.4.txt`
- `M2.4\screens\exception-list.png` (the list at the bottom of the Interview record tab)
- `M2.4\screens\source-v1.png` and `source-v2.png` (the two versions side by side or one after the other)
- `SEAL-LOG.txt`
- The wording where the two documents named the same thing differently, and anything that confused you in the form

---

## 9. M7.2 - First-day field study

**What you are trying to find out, in plain words.** The handbook claims a newcomer can learn enough about an unfamiliar business decision in one day to explain, without notes, what limits it and why. This task checks that the one-day routine runs from start to finish in the app, that the app records everything it should (what you knew beforehand, how confident you were, what help you took, how long it took, what you left out), and that the pass or fail is read from a graded assessment, never typed. You are both the learner and the marker, so the result is only a baseline for how someone who built the tool does.

### 9.1 The handbook text

**HB L245:** "Use the one-day protocol in the workspace chapter. Pretest prior knowledge, invite a practitioner to prepare an unseen exception, do an unaided explanation and use the established 4/5 rule with binding constraint correct."

**Acceptance:** "Report enrolled, assessed, independent passes, help used, time and omissions. Keep scope at one investigated workflow. 'Industry mastered' requires evidence beyond the scoped result."

The protocol table is HB L498-505 ("a proposed session design, not an achieved performance claim").

### 9.2 Can solo work close it?

**No.** The ticket is about a learner other than the builder, a practitioner who prepares an exception, and independent passes. As the only learner, you built the tool and may know the domain; as the only grader you cannot give an independent pass (the counts require `reviewer_role == "independent"`, and the app refuses an assessor who is the learner).

**What the solo version establishes:** the protocol runs end to end inside 24 elapsed hours; the records capture pretest, confidence, help, time, omissions and rubric; the first-day form links the graded assessment and the pretest (and refuses a pretest that is not yours, is dated after the first day, or was already used); you obtain a self-evidence baseline (how a builder does, on a domain they did not know, against a sealed key). Label: `SOLO PROXY - does not close M7.2`.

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

1. Pick the workflow and write 8 exception cards (one text file each, `card-1.md` ... `card-8.md`) and `key.md` with, per card, the expected payer/output, handoff, binding constraint, trade-off and reversing observation.
2. Write the transform table for M7.3 (s10.4) now and seal it with the rest.
3. Write `prereg-M7.2.txt` (s3.1): include the pass rule (4 of 5 unaided and the binding constraint), the 24-hour limit, the grading delay and the help rule. See the worked example in 3.1.
4. Seal everything (s3.2); email the hashes to yourself.

**B. Day 8 or later - session** (finish inside 24 h)

1. Back up (4.9). Start the app (4.6), open the study project (4.11). Open the real or closest case; correct route, units and costs against your public sources. If a trial might follow, click **Compare** -> **Freeze comparison** and note the run id.
2. **Get the case key.** Click **Field protocol**. You should now see, near the top: `Case: <project id>:baseline` (a long id, a colon and the word baseline). Select that text, copy it, paste it into a notes file `M7.2\notes.txt`. This is the **case key**; you will paste it into three forms. Close the drawer.
3. **Fix the learning cohort.** **Field records** (type `SELF` in **Recorded by**) -> **Cohorts and people** -> box 1: **What it is for** = **First-day study and return (M7.2, M7.3)**; **Name** = `SOLO PROXY M7.2`; **Who is eligible** = `self, rehearsal`; **Cohort definition (before any outcome)** = `One self learner, rehearsal`; **Observation window** = the two dates; **Declared return delay (days)** = the number you pre-registered (7-14); **Who grades** = `SELF (not independent)`; **Criteria, fixed now** = `At least 4 of 5 rubric items unaided and the binding constraint correct`. Press **Fix cohort**.
4. **Enrol yourself.** Box 2: **Cohort** = yours; **Role** = **Learner**; **Initials (no customer names)** = `SELF`; **Consent** = **Granted**; **What was explained is recorded, and why** = `SOLO PROXY: self, rehearsal`; **Eligibility** = **Eligible**; **First case (links the learning record)** = paste the case key; tick **Rehearsal participant (listed, never counted)**; press **Enrol**. You should now see: "Enrolled." and `SELF · learner · consent granted · eligible · rehearsal`.
5. **Confidence, first.** Before you open any of the case's evidence, write in `notes.txt` with the time: "Confidence that I can explain what limits the work, 0 to 100: ___". Whole number. This is the number the first-day form asks for ("before the example was opened").
6. **Pretest, before opening anything else.** Close the drawers. In the notebook screen scroll to the **Predict** section and click **Predict the N-unit result**. A question appears with answer buttons; click your answer before you look at any figures. Then in the box that appears: **Score** (0-5; how many of the question's parts you got right), tick **I named the binding pool** only if you really did, **Help used (comma separated)** (blank if none), **Your name (so an independent reviewer can be checked)** = `SELF` (exactly the initials you enrolled with; the first-day form offers only a pretest whose name matches), then **Record assessment**. You should now see: `recorded` beside the button and, under "Your assessments of this case", a line `Self-report: score N ...`. Write the time taken in notes (the form has no time field, gap G5).
7. **Protocol.** Click **Field protocol** and follow the time boxes (HB L498-505):

| Time box | What to do | Where |
|---|---|---|
| 0-30 min | Commit an unaided written explanation and confidence from memory; define cohort, outcome, window | Step **1 · One real decision**; notes |
| 30-90 min | Follow one ordinary and one delayed case backward from accepted output to payer, approver, artifacts, bottleneck | Step **2 · An ordinary case and a hold** |
| 90-180 min | Change one thing on a branch. Predict first, then check | Steps **3**, **4**, optional **5** |
| By 24 h, notes closed | Draw the exception card with `Get-Random` and log it (s3.3), AFTER your prediction is committed. Give a timed three-minute explanation typed or spoken into a file. Solve the card. A justified hold is allowed | Step **6**; **Something the learner could not answer**; **The artifact or person that would settle it** |

8. Do not tick the rubric yet. Save your explanation to `M7.2\outputs\explanation-1.txt` and the card's solution to `M7.2\outputs\card-1.txt`. In notes record help (every cue you gave yourself, such as opening a reference, with time) and the **start and end clock times** of your main sitting. The **Field protocol** drawer also shows **Started**, **Elapsed wall time**, **Active study time** and **Assistance received**; copy those numbers into notes.
9. Seal the randomisation log and the output files (s3.2). Stop the app (4.8) and back up (4.9).

**C. Day 11 or later - blind grade**

1. Anonymise the outputs (s3.5). Grade each against the sealed `key.md`: five rubric checkboxes, each unaided or not. Pass rule: at least 4 of 5 unaided and binding constraint correct (HB L503; `PASS_THRESHOLD`). Write your marks on paper or in a file and seal them before opening `mapping.csv`.
2. Start the app. Click **Field protocol** (same project, same case). In **Session context**: **Reviewer role** = **Self (the learner reviewed their own answer)** (honest); **Observed at** = the date and time of the session (not today); **Participant consent** = **Granted**; **Evidence visibility** = **Private (this notebook only)**; add each cue to **Assistance received**. Tick the five rubric checkboxes under **6 · The three-minute explanation...** that you marked unaided (write a short note per item if you like). Press **Score the session**. You should now see: a **Session record** with a verdict line and a **Finalize assessment** button. Press **Finalize assessment**. You should now see: the record becomes read-only. If a mistake needs fixing use **Amend**; do not delete.
3. Open the mapping only after the grades are sealed.
4. **Enter the first-day record.** **Field records** -> tab **First day, return, use, proof** -> box **First-day session (learning cohort)**:
   - **Learner** = `SELF (learner)`.
   - **Case** = paste the case key (same one as in step B2).
   - **Started on** = the date of the session (day 8, not today).
   - **Clock start (optional)** / **Clock end (optional)** = HH:MM on a 24-hour clock for your main sitting (both or neither; the end must not be before the start; if the session ran past midnight leave both blank and use the minutes below).
   - **Graded protocol assessment of this case (blank leaves the day not graded)** = the line `<case key>, <date>, self`. If it says "No finalized assessment for this case", the case key is wrong or the assessment was not finalized.
   - **Pretest of this case (blank records none)** = the line `<case key>, score N, <date>`. If it says "No pretest of this learner recorded before this day", check that your name in the Predict box was `SELF`, the date of **Started on** is on or after the day you recorded the pretest, and that the pretest was not already used by another record.
   - **Learner's own confidence before the example was opened (0-100, blank if not taken)** = your number from B5.
   - **Whole session (minutes, blank if unknown)** and **Unaided explanation (minutes, blank if unknown)**.
   - **A practitioner prepared the unseen exception**: **untick it** (it is ticked by default; it was you; say so in **Help used** or in notes).
   - **Help used (comma separated, blank if none)**.
   - **What the learner omitted (write 'none observed' if nothing)**.
   Press **Record the first day**. You should now see: "First-day session recorded. Its pass is read from an assessment, not typed here." Open the **Counts** tab; in **Recorded sessions** you should see `First day, <case>: <result>. Return due <date>. Pretest <status> (score N). Held <date> <start>-<end>. Learner confidence N of 100.` and in your cohort's lines the participant listed as rehearsal and counted nowhere.
5. The independent assessor decision in **Predict** will refuse you if you are the learner; do not try to get around it.

### 9.5 Data to capture

Save as `...\M7.2\RESULT-M7.2.txt`.

```
SOLO PROXY - does not close M7.2
App version (commit + chip): __   Data folder: __
Domain, why I believed it was unfamiliar, what I already knew (before):
Hashes: pool __ keys __ transform table __ pre-registration __   sealed on __   session on __   days between __
Case key (pasted from Field protocol):
Pretest: score __ / help? __ / time taken (min) __ / confidence (0-100) __
Session start clock __  Explanation clock __  Elapsed hours __  Active minutes __  Whole session min __  Explanation min __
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
Field protocol assessment time finalized:
What the first-day line in Counts said (copy it):
Every refusal or odd message from the first-day form (exact words):
```

Worked example (filled lines):

```
Pretest: score 2 / help? none / time taken 6 min / confidence 40
Session start clock 09:10  Explanation clock 15:20  Elapsed hours 7.5  Active minutes 205  Whole session 450  Explanation 3
Card drawn: card 5, 2026-12-20T14:58, Get-Random output 5, after my prediction was committed
Rubric: payer/output Y, handoff Y, BINDING CONSTRAINT N (said "approval time", key says "two release approvers"), trade-off Y, reversing observation N
Count unaided 3/5  Binding correct N  Pass N (self-graded, not independent)
Counts line: First day, bp_x:baseline: not passed. Return due 2026-12-30. Pretest linked (score 2). Held 2026-12-20 09:10-15:30. Learner confidence 40 of 100.
```

Summary line (HB L245) for the proxy: enrolled 1 (rehearsal), assessed 1, independent passes 0, help used __, time __, omissions __.

### 9.6 Common mistakes

| Mistake | What happens | Do instead |
|---|---|---|
| Retyping the case key by hand | A typo makes both pickers say "No ..." | Copy from **Field protocol** and paste |
| Recording the pretest under a different name than your enrolment initials | The pretest picker stays empty (it is matched by name) | `SELF` in both |
| Taking the pretest after you already looked at the answer figures | It is no longer a pretest | Answer **Predict** first |
| Leaving **A practitioner prepared the unseen exception** ticked | The record says a practitioner helped | Untick; you prepared it |
| Setting **Started on** to today when the session was on day 8 | The pretest can then look "after" the day, or the wrong day is stored | The date the session happened |
| Re-using one pretest for a second first-day record | Refused: "already another record's pretest" | One pretest, one first day |
| Pressing **Record the first day** twice | The second is refused (one record per person per case; no correction in the browser, gap G7) | Check, then press once |
| Opening the key or the pool "just to check" | Breaks the blind | Log it if you did |
| Adjusting the key after seeing your answer | Defeats the test | Log the disagreement, grade on both |
| Picking the "easy" card | The draw does the picking | Use `Get-Random` |
| The first cue you give yourself is the one you forget | Understates help | Keep the screen recording on |
| Using AXIOM's own vocabulary to prompt yourself | You know it; a stranger would not | Ask plain-word questions |

### 9.7 Done (solo) and what does not count

Done: one finalized self-graded assessment, one first-day record that links it and the pretest, and the filled sheet. **Does not count and must not be said:** a pass, an independent pass, "industry mastered", "I learned it in 24 hours". A pass inflated by knowing the tool is expected and must be said so.

### 9.8 When you're done, send me...

From `C:\Users\jerem\Documents\AXIOM-solo\`:

- `M7.2\RESULT-M7.2.txt` (filled 9.5), `M7.2\prereg-M7.2.txt`, `M7.2\key.md` (after grading), `M7.2\notes.txt`
- `M7.2\outputs\` (the explanation and card files), `M7.2\hidden-mapping-opened-on.txt` (one line: the date you opened the mapping)
- `SEAL-LOG.txt` and `RANDOM-LOG.txt`
- `M7.2\screens\finalized-assessment.png`, `first-day-form-before-saving.png` and `counts-recorded-sessions.png`
- Recording notes: timestamps (mm:ss) of every help cue and every peek (not the video itself unless I ask)
- Bugs with repro and your "felt wrong" list (section 16)

---

## 10. M7.3 - Retention and transfer

**What you are trying to find out, in plain words.** A week or two later, can you still use what you learned, on a problem that looks different? "Looks different" means a different industry, a different scarce resource (what runs out) and a different authority (who may decide), but the same underlying logic. This task checks that the app enforces the rules around a return: the delay was respected, the case is genuinely different, hints and keys are recorded, a no-show stays in the denominator, and a failure leads to a "what changed" record. You are again the learner and the marker, so it is a weak baseline.

### 10.1 The handbook text

**HB L246:** "Revisit after a declared delay and change industry surface details, scarce resource and authority. Counterbalance assignments across baseline and new UI where feasible. Capture latency, reasoning and a justified hold."

**Acceptance:** "Answer cannot be copied from a previously shown key. Grade a blind transfer case separately, keep nonreturns in the denominator, and log what changed after one failed transfer." (HB L504: return in 7-14 days without the original hints; "A learner who remembers a pack answer supplies no independent transfer result".)

### 10.2 Can solo work close it?

**No.** It needs the same learner returning, and you are the author of the earlier answer, the key and the test; you know a return is coming. **Establishes:** the delay and non-return rules, the "different case" requirement, latency, the justified-hold field and the "what changed after failure" record all work; a self-retention baseline. Label: `SOLO PROXY - does not close M7.3`. **Stays open:** retention and transfer in anyone else. **Smallest outside step:** the same real learner as M7.2 returning after the delay.

### 10.3 Roles and bias controls

| Control | Detail |
|---|---|
| Scheduled delay | On M7.2 day, put the return date in your calendar (7-14 days) with a **grace period** (for example 3 days) pre-registered. Past the grace it is a non-return: record it in **Cohorts and people** box **3 · Withdrew, did not come, did not return** with note `SOLO PROXY`. Do not reschedule it away |
| No review | Do not re-open M7.2 notes, key, pool or the first-day case during the delay (log any exception) |
| Pre-written random transform | A table written and sealed on day 0, with at least four options for each of three slots: industry surface, scarce resource, authority. On the due day draw one option per slot with `Get-Random` (s3.3) and log it. Build the transfer case from a pre-written skeleton using the drawn values |
| Distinct case | The app refuses a transfer on the same case as the first day (`invalid_transfer`); the transfer case must be a **fork** of the study project (a different case key), and it must also be a different pool card, never one you saw on day 8 |
| Blind grade | Anonymise (s3.5) and grade 3+ days later against a key written on day 0 for the skeleton |
| Counterbalancing | Only if you compare arms; s3.8 |

### 10.4 Procedure

1. **Day 0 (with M7.2).** Write the transfer skeleton (a structurally related decision with slots), the transform table (`transform-table.md`, with its three slots and at least four options each) and a key template that explains how each drawn combination changes the binding constraint. Seal. Calendar: due date and last day of grace.
2. **Due day, before touching the app.** Draw one option per slot (`Get-Random`, s3.3), line by line into `RANDOM-LOG.txt`. Do not open the M7.2 key.
3. **Build the transfer case.** Start the app (4.6), open the study project (4.11). In the notebook screen there is a branch drop-down and a box **Fork name**. Type a name such as `SYNTHETIC-transfer-1` and press **Fork**; pick the new fork in the drop-down. Edit the fork so it carries the drawn surface, resource and authority (labels and notes). Click **Field protocol**. You should now see: `Case: <project id>:<fork id>`, different from the first-day case. Copy it into `M7.3\notes.txt`. (check) If the Case line is the same as in M7.2, you are still on the baseline branch; select the fork in the drop-down and try again.
4. Say to yourself the pre-written line: "No hints and no earlier answers. Think aloud." Start screen recording (Win+Alt+R) and a stopwatch.
5. **Predict** blind; then **Field protocol** for the new case: unaided explanation within the time you pre-set, answer "release, hold or need more information; why; what would change my mind" into `M7.3\outputs\transfer-1.txt`. Latency is the time to a committed answer; note it in minutes.
6. **Later (3+ days).** Anonymise (s3.5) and grade against the key. Then in **Field protocol** (on the fork): **Reviewer role** = **Self...**, **Observed at** = the return day and time, **Participant consent** = **Granted**, **Evidence visibility** = **Private...**, tick the rubric, **Score the session**, **Finalize assessment**.
7. **Field records** -> tab **First day, return, use, proof** -> box **Return on a different case (transfer)**:
   - **Learner** = `SELF (learner)`; **Their first-day record** = the line for your M7.2 first day (`<case>, <date>`). If it says "No first-day record yet", do M7.2 section 9.4 C step 4 first.
   - **Transfer case (a different case)** = paste the fork's case key.
   - **Attempted on** = the return date; **Clock start (optional)** / **Clock end (optional)** = HH:MM, both or neither.
   - **The earlier answer key was shown**: tick it only if you opened the key; if you did, it is not independent.
   - **Hints used (blank if none)**.
   - **What changed: industry surface**, **What changed: scarce resource**, **What changed: authority** = the drawn values.
   - **Latency (minutes)**; **Their reasoning, in their words**.
   - **Graded protocol assessment of this case (blank leaves the return not graded)** = the finalized assessment line for the fork.
   - **Justified hold** = Yes / No / Not applicable.
   Press **Record the return**. You should now see: "Return recorded. A nonreturn stays in the denominator and is recorded as an event, not here." and in **Counts** -> **Recorded sessions**: `Return on <fork case>: <result> (supplies no independent transfer result). Held <date> <start>-<end>.` The parenthesis is correct: a self-return is never an independent transfer result.
8. If it failed: box **What changed after a failed return**: **Failed return** = the failed line; **What changed** = hint / retry / teaching / model change / nothing; **Describe it (write 'nothing' if nothing changed)**; **Record what changed**. You should now see: "Change recorded against the failed return." and, in Counts, `After it: <kind>, <text>.` (check) If the box says "No failed return to log" although the return did not pass, the app does not count a self-graded return as failed; write that down and bring it to me.
9. If you missed the grace period: **Cohorts and people** -> box **3 · Withdrew, did not come, did not return**: **Person** = `SELF`; **What happened** = **Did not return (only after the declared date)**; **Note** = `SOLO PROXY: missed the grace period`; **Record**. You should now see: "Recorded. The person stays counted." and `· did not return` on the people line.

### 10.5 Data to capture

Save as `...\M7.3\RESULT-M7.3.txt`.

```
SOLO PROXY - does not close M7.3
App version: __
Declared delay __ days, grace __ days; due __; actual return __; non-return? __
Calendar reminder set on __
Transfer case key (different from first day? Y/N):   Skeleton and transform table hashes:
Draws logged (time, slot, options, result):
What changed: surface __  scarce resource __  authority __
Key shown? Y/N (opened sealed key during delay? when?)   Hints (exact words, time):
Latency to a committed answer (min):   Total minutes:   Clock start-end:
Justified hold: yes / no / not applicable   Why:
Rubric (unaided) x5:  ...   Pass (>=4 + binding) Y/N   Graded blind on __ (days later __)
If failed: what changed afterwards (kind + text):
Counts line copied:
Recording and key timestamps:
```

Worked example (filled lines):

```
Delay 10 days, grace 3; due 2026-12-30; actual return 2026-12-31; non-return N
Draws: 2026-12-31T09:00 slot surface (hospital-supplies, ports, retail, hotels) -> ports ; resource -> inspector hours ; authority -> customs officer
Key shown N. Hints none. Latency 14 min. Total 52 min. Clock 09:05-09:57. Justified hold: yes (inspector hours are the limit)
Rubric: 2/5 unaided; Pass N; graded 2027-01-04 (4 days later)
If failed: teaching - I re-read the M7.2 explanation on 2027-01-04.
Counts: Return on bp_x:fork2: not passed (supplies no independent transfer result). Held 2026-12-31 09:05-09:57.
```

### 10.6 Common mistakes

| Mistake | Do instead |
|---|---|
| Using the baseline as the "transfer case" | The app refuses the same case; fork and pick the fork before opening **Field protocol** |
| Choosing the transform values after seeing the case | Draw first, build second |
| Reading your M7.2 explanation the night before | Do not; log it if you did and tick **The earlier answer key was shown** if the key was opened |
| Recording a return before the delay has passed | It is not a return; wait |
| Rescheduling a missed return | Past the grace it is a non-return; record it as such |
| Calling the result "independent" | The Counts line says it is not |
| Pressing **Record the return** twice | One record per person per case; the second is refused (gap G7) |

### 10.7 Done (solo) and what does not count

Done: either a graded self return record or a recorded non-return; one "what changed" for a failed return. Not counted: a return before the delay, with a key, with a hint or on the same case; dropping a non-return; calling a pass independent.

### 10.8 When you're done, send me...

- `M7.3\RESULT-M7.3.txt` (filled 10.5), `M7.3\transform-table.md`, the transfer skeleton, `M7.3\outputs\transfer-1.txt`
- `SEAL-LOG.txt` and `RANDOM-LOG.txt` (with the draws)
- `M7.3\screens\return-form-before-saving.png` and `counts-recorded-sessions.png`
- A note of how much you remembered of the first-day answer (honest, in minutes of recall)
- Bugs and the "felt wrong" list

---

## 11. M8.1 - Field-use qualification

**What you are trying to find out, in plain words.** The final question for the project is whether a real person who owns a real decision would let AXIOM be tried on it for a short, controlled period, or would say no and tell you why. A "no" with a reason is a valid result. Alone you cannot get that answer. What you can test is the machinery around it: does the app let you record the corrections you made to its model, record a "no" or "no access" with a reason, declare a trial with every safety control filled in, and refuse a live trial with a blank control? And a new thing you can try: record a figure from the trial and see that **you cannot verify your own figure**.

### 11.1 The handbook text

**HB L252:** "Have an operator choose a real decision, correct the model, and either run a bounded trial or decline. Record the most important missing observation and why. Separate the external-use gate from software release."

**Acceptance:** "One dated operator decision and supporting evidence, including refusals or no access. A simulated pass cannot close this ticket."

### 11.2 Can solo work close it?

**No, and the handbook says so directly.** A simulated pass cannot close this ticket, and a builder choosing for themselves is not an independent operator decision. The external-use gate stays closed (QUAL; REL).

**What the solo version establishes:** the model-correction capture works; a decline and a no-access record with reasons are accepted; a trial can be declared with every control, and a "synthetic example" basis is labelled and not counted as live; a typed measurement can be recorded with its source row.

**The part you cannot do alone, said plainly:** a typed measurement is **verified** only when a **different person** reproduces its two numbers (numerator and denominator) from the source row, and the app checks that this person is not the one who recorded it. You are the only person, so your measurement stays "not yet verified" for ever. That is correct and must not be worked around: do not type a made-up second name. What it means: a **measured** destination proof (M8.2) can never be reached alone, and no figure you record here may be called verified, a result, or evidence of a process improvement. Label: `SOLO PROXY - does not close M8.1`.

**If you own a real process or decision of your own** (for example how you decide which of your own client or project requests to accept): you may run it as a real bounded trial and record it as **builder-operated**. Decide in writing beforehand that it does not close M8.1 (recommended) and note it in the record. A real decision is not a simulation, but the builder is not an independent operator and the independent reviewer rule would be unmet. **Stays open:** an operator's decision. **Smallest outside step:** one operator who owns a real decision saying yes to a bounded trial or no with a reason.

### 11.3 Roles and bias controls

| Role | How |
|---|---|
| Model breaker (day 0) | Take a case in the app and write a sealed list of 5-8 planted errors (wrong route, unit, cost, constraint, authority) as the "operator's reality". Do not apply them to the app model; write them as the true facts and leave the app model as is. Seal the list |
| Operator (day 7+) | Open the model, find what is wrong against the facts you can see in your public sources, but without reading the sealed list. Record every correction |
| Reviewer | After, open the list and score: planted errors found, missed, and corrections you made that were not planted |

### 11.4 Procedure

1. **Day 0.** Write the planted-error list `planted-errors.md` from a public case; write `prereg-M8.1.txt`; seal (s3.2). Write the three pre-written decision lines you will use later: a **declined** reason (invent a plausible reason and mark it `SYNTHETIC`), a **no access** reason, and a trial question.
2. **Day 7+.** Start the app (4.6), open the study project (4.11). **Field records** (**Recorded by** = `SELF`) -> **Cohorts and people** -> box 1: **What it is for** = **Field-use decision (M8.1)**; **Name** = `SOLO PROXY M8.1`; **Who is eligible** = `self, rehearsal`; **Cohort definition...** = `One self operator, rehearsal`; **Observation window**; **Who grades** = `SELF (not independent)`; **Criteria, fixed now** = the acceptance sentence; **Fix cohort**. Box 2: **Role** = **Operator**, **Initials** = `SELF`, **Consent** = **Granted**, explanation `SOLO PROXY: self, rehearsal`, tick **Rehearsal participant (listed, never counted)**, **Enrol**.
3. Correct the model without opening the list. Write each correction in `M8.1\RESULT-M8.1.txt` as "was wrong -> became" (this is the text for **How they corrected the model**).
4. Write the most important missing observation and why it is not visible today.
5. **Declare a trial.** Click **Trials** (the drawer is titled **Field trials**), scroll to **Declare a bounded trial**. Fill **Frozen run** (if you froze one), **Basis** = **synthetic example**, **Owner role**, **Question**, **Eligible cohort**, **Excluded**, **Sample rule**, **Prediction (frozen now)**, **Rival explanation**, **Measures (one per line)**, **Stop if**, **Next review**, and under **Controls the operator agrees before a live trial**: **Who can approve it**, **Who can stop it**, **Period**, **Exception handling**, **Rollback**, **Threshold**, **Baseline**, **Comparison method**, **Intended schedule**, **Data custodian**, **How shifted burden is measured**. Press **Declare the trial**. You should now see: the trial in **Declared trials** with the badge text `synthetic_example` and the line `Controls: approved by ..., stopped by ...`. Do not call it live.
6. **Try the refusals on purpose.** (a) Declare a second trial with **Basis** = **live trial** and leave one control blank: you should see a message naming the missing control. Write it down. (b) Declare one with **Basis** = **operator replay** to see that it is labelled and is not counted as live.
7. **Record a typed measurement.** First click **Sources**, **Paste a source**: **Title** = `SYNTHETIC-trial-figures`; **Text** = a few made-up lines such as `Row 14: reopened cases 4 of 20 in week 1. SYNTHETIC.`; **Share scope** = private; **Save source**. Then in **Trials**, under your declared trial, find **Record a typed measurement** (the grey note says the observation box above it is a historical report and "cannot be verified").
   - Click **Define a measure**: **Key (for example reopened_cases)** = `SYNTHETIC-reopened`; **Kind** = conversion; **Eligible population**, **What counts**, **Time window**; **Save the definition**. You should now see: "Definition saved." and it is selected in **Definition**.
   - **What it measures** = **The baseline, before the change** (and later a second one: **The result under the change**); **Numerator** = `4`; **Denominator** = `20` (a number above zero); **Date observed**; **Source the figure comes from** = your pasted source; **Row or cell in the source (for example row 14)** = `row 14`; **What it cannot be attributed to** = `SOLO PROXY: made-up figure, no control group`; **Recorded by** = `SELF`.
   - Press **Record the measurement**. You should now see: "Typed measurement recorded." and a list line `intervention · 2026-12-20 · 4 of 20 · source row row 14 · not yet verified`.
   - **Try to verify it**: in that line fill **Independent reviewer** = `SELF`, **Reviewer's numerator** = `4`, **Reviewer's denominator** = `20`, press **Verify the figure**. You should now see: a refusal (the reviewer must not be the person who recorded the figure; code `review_not_independent`). Copy the message. This refusal is the correct answer to "can I verify my own measurement?". Do not enter any other name.
8. **Record three decisions** (each a separate record, each with a **different** value in "The decision they chose (reference)", because the same operator and the same reference twice is refused). **Field records** -> tab **First day, return, use, proof** -> box **Field-use decision (operator)**:
   - **Operator** = `SELF (operator)`, **Decided on** = the day, **Clock start (optional)** / **Clock end (optional)** = HH:MM or both blank, **Decision** = **Declined**, **The decision they chose (reference)** = `SYNTHETIC-DECISION-1`, **How they corrected the model (write 'none' if none)** = your corrections, **Why not (a refusal with a reason is a valid result)** = the pre-written line, **The most important missing observation**, **Why it is missing**, **Where the supporting evidence is held**. Press **Record the decision**.
   - Again with **Decision** = **No access**, reference `SYNTHETIC-DECISION-2`, **Why not** = the access reason.
   - Again with **Decision** = **Run a bounded trial**, reference `SYNTHETIC-DECISION-3`. The box **Why not** is replaced by **The declared trial id** (gap G2: open `http://127.0.0.1:8000/api/blueprints/<project id>/trials`, where `<project id>` is the part of the case key before the colon, and copy the `"id"` of your synthetic-example trial).
   You should now see after each: "Field-use decision recorded. A refusal with its reason is kept as the result." and in **Counts** -> **Recorded sessions** a line `Field-use decision 2026-12-20 10:00-11:00: declined. <why it does or does not close the ticket>.` Read that last sentence: for these rows it must say the ticket is not closed.
9. Open `planted-errors.md` and score it: found / missed / extra corrections.

### 11.5 Data to capture

Save as `...\M8.1\RESULT-M8.1.txt`.

```
SOLO PROXY - does not close M8.1
App version: __
Planted errors: found __ / missed __ / extra corrections __   (list)
Hashes and days between sealing and finding:
Model corrections (was wrong -> became):
Most important missing observation + why missing:
Decline record, no-access record, trial record (trial id, basis, controls):
Labels seen in the app: synthetic / replay / live
Refusal messages (blank control on a live trial; self-verify; duplicate decision reference):
Typed measurement: definition key __ kind __ ; role __ ; numerator __ denominator __ ; date __ ; source title + row __ ; recorded by SELF ; verified? NO (cannot be, no second person)
What "Counts" printed for each decision (copy):
Anything the form refused:
```

Worked example (filled lines):

```
Planted errors: found 5 / missed 1 / extra corrections 2 (missed: authority for release over 10,000)
Corrections: route "AP -> buyer" was wrong -> became "AP -> receiving -> buyer"; unit "invoices/day" -> "invoices/week" ...
Missing observation: how many holds are released by phone, because the hold queue has no timestamps
Decisions: SYNTHETIC-DECISION-1 declined 2026-12-20 10:00-10:20; -2 no access; -3 bounded_trial id tr_ab12...
Refusals: live trial with blank Rollback -> "A live trial needs a rollback"; self-verify -> review_not_independent "The reviewer must not be the person who recorded the figure."
Measurement: key SYNTHETIC-reopened, conversion, baseline, 4 of 20, 2026-12-20, SYNTHETIC-trial-figures row 14, recorded by SELF, verified NO
Counts: "Field-use decision 2026-12-20 10:00-10:20: declined. <sentence copied>."
```

### 11.6 Common mistakes

| Mistake | Do instead |
|---|---|
| Reading `planted-errors.md` before correcting the model | Keep it sealed until step 9 |
| Typing a second name as the "independent reviewer" to make **Verify the figure** work | Do not. The refusal is the result |
| The same reference for two decisions | Use `SYNTHETIC-DECISION-1`, `-2`, `-3` |
| Putting a real-sounding trial on **live trial** basis | Use **synthetic example** or **operator replay** |
| A made-up figure presented as a measured result | Prefix `SOLO PROXY:` in **What it cannot be attributed to**; never say "verified" |
| Leaving a decision's **Where the supporting evidence is held** empty | The button stays grey; write the file name |
| Forgetting the trial id for the trial decision | Use the `/trials` address trick (gap G2) |

### 11.7 Done (solo) and what does not count

Done: three recorded decisions in the solo data directory; planted-error score; a typed measurement recorded and its self-verification refused. Not counted: any decision as an operator decision; a "synthetic example" or "operator replay" trial as live; reviewer = recorder (the app refuses it; do not evade with a second set of initials); any figure as verified.

### 11.8 When you're done, send me...

- `M8.1\RESULT-M8.1.txt` (filled 11.5), `M8.1\prereg-M8.1.txt`, `M8.1\planted-errors.md` (after scoring)
- `SEAL-LOG.txt`
- `M8.1\screens\declared-trial.png`, `typed-measurement-not-verified.png`, `self-verify-refusal.png`, `counts-decisions.png`
- The list of corrections that were not planted (those are model gaps), the trial id, every form refusal
- The real-decision note if you chose to run one

---

## 12. M8.2 - Destination-specific proof

**What you are trying to find out, in plain words.** The project's last test is whether it can honestly keep track of what happens after someone is shown a piece of work: did a buyer pay, say no, ask for a refund, or say nothing? Did an operator measure a result? Did a hiring reviewer give feedback? The rules: each outcome needs its own kind of evidence from the right kind of person, silence is counted (not dropped), and an invoice or a promise is never treated as money. You cannot get real money or real feedback alone. So you enact **made-up** scenarios and check the app keeps its rules: the right record for each outcome, refusals for the wrong one, and no rehearsal record counted as cash.

### 12.1 The handbook text

**HB L253:** "Use the pilot, product-transfer and interview protocols. Log paid, declined, refunded, no-response and missing outcomes. Archive only with an approved scope and retention basis."

**Acceptance:** "A buyer receipt supports the cash event. An operator measurement supports a process result. A hiring reviewer supports the assessment they actually made. No record substitutes for another."

### 12.2 Can solo work close it?

**No.** Its acceptance is three kinds of receipt from three kinds of outside person: a buyer, an operator, a hiring reviewer. None can come from you. **The honest solo equivalent** is the full record path with synthetic artifacts to prove the bookkeeping: each outcome takes only its own kind of evidence, substitution is refused, silence stays counted, a rehearsal record states no real money.

**What you can reach alone, and what you cannot.** Pilot paid, pilot refunded and interview assessed take a **Commercial record** (the form is now in the browser) and can be recorded, as rehearsal. Declined, no response and missing carry no receipt. **Product transfer measured cannot be recorded alone**: it needs a typed measurement that an independent reviewer reproduced, and you cannot be that reviewer (11.2). The form will show "No verified measurement yet" and the button stays grey. That refusal is the expected result.

**What stays open:** every real receipt, measurement and assessment. **Smallest outside step:** one real buyer, operator or hiring reviewer, for one destination at a time. Label: `SOLO PROXY - does not close M8.2`, every row `SYNTHETIC`.

**Real self-owned case, only if it really exists:** if you are actually an operator of your own real process, or actually a buyer of something real, a real record of that is real, and you may record it honestly as `self-owned, builder-operated, not AXIOM pilot evidence`. If you are actually applying for jobs, feedback you really receive is real; record it as it arrives and never solicit or fabricate it. None of this is a buyer paying for AXIOM and none closes the ticket.

### 12.3 Which outcomes each destination can have (`PROOF_OUTCOMES`, `PROOF_SPEAKER`)

| Destination (label in the form) | Speaker role | Outcomes | What supports it |
|---|---|---|---|
| Pilot (spoken for by a buyer) | **Buyer** | paid, declined, refunded, no response, missing | paid: a **Cash receipt** record; refunded: a **Refund** record |
| Product transfer (an operator) | **Operator** | measured, declined, no response, missing | measured: an observed, independently verified **intervention** measurement (not possible solo) |
| Interview (a hiring reviewer) | **Hiring reviewer** | assessed, declined, no response, missing | assessed: an **Interview feedback** record (career chain) |

Declined, no response and missing carry no receipt. A signed order or an invoice is not cash. One record backs at most one participant's proof; a rehearsal participant is backed only by a rehearsal record.

### 12.4 Roles and bias controls

Author the scenarios first (day 0) as a written, sealed table of intended outcomes, then run them as the bookkeeper. Randomise the order in which you run the scenarios (s3.3) so the happy path is not always first. Include the awkward ones on purpose: signed but not paid; invoiced but not paid; paid then refunded; a "praise" email offered as a receipt (the picker should not offer it); an operator measurement offered for the interview destination (refused: `outcome_not_for_destination`, `substitution_refused`); a record with no response after the follow-up rule.

Use public material for realism: a published pilot-style statement of work template, a public price list of a comparable service for scale, a public job posting for the interview scenario (HB L515: dated real posting). Do not use a real company's private data. Keep every row and file name starting `SYNTHETIC-`.

### 12.5 Procedure

1. **Day 0.** Write `scenarios.md`: 3 pilots (paid / refunded / declined), 1 pilot silent, 1 pilot missing; 2 product transfers (measured / no response); 2 interviews (assessed / declined). For each: offer date, decision maker role, price and scope, signed date, invoice date and amount, receipt date and amount, refund date and amount, external cost with date. Use the HB L575 chain as the money test: signed CAD 2,400; settled 2,400; refunded 300; external cost 450; result CAD 1,650 before owner labour; valuing your own hours is a labelled assumption; do not subtract labour twice. Write `prereg-M8.2.txt`. Seal both.
2. Start the app (4.6), open the study project (4.11). **Field records** (**Recorded by** = `SELF`) -> **Cohorts and people**: fix a cohort **What it is for** = **Destination proof (M8.2)**, **Name** = `SOLO PROXY M8.2`, other boxes as in 11.4 step 2. **Enrol one rehearsal participant per scenario**, because a participant takes one proof per destination and the browser cannot replace a proof (gap G7): initials `SELF-S1`, `SELF-S2`, ... For pilot scenarios **Role** = **Buyer**; product transfer scenarios **Role** = **Operator**; interview scenarios **Role** = **Hiring reviewer**. **Consent** = **Granted**, explanation `SOLO PROXY: made-up scenario`, tick **Rehearsal participant (listed, never counted)**. You should now see: one line per participant ending `rehearsal`.
3. **Paste the evidence texts as sources.** Click **Sources** -> **Paste a source** for each: `SYNTHETIC-signed-order`, `SYNTHETIC-invoice`, `SYNTHETIC-receipt`, `SYNTHETIC-refund`, `SYNTHETIC-reviewer-feedback`. In **Text** write two made-up lines, different in each (for example `Receipt R-1: CAD 2,400.00 received 2027-01-12. SYNTHETIC.`). **Share scope** = private; **Save source**. A payment or refund needs evidence **separate from every earlier record** of its chain, so the five must be different sources.
4. **Build the buyer chain for "paid" and "refunded".** **Field records** -> tab **First day, return, use, proof** -> box **Commercial record (a buyer's or a reviewer's own evidence)**. Each row below is one press of **Record the commercial record**.
   - Row 1: **Chain** = "Start a new chain"; **Record** = **Customer problem (starts a buyer chain)**; **What it is about (no personal names)** = `SYNTHETIC-PILOT-A: AP triage pilot`; **Counterparty, by role (for example buyer, budget owner, hiring reviewer)** = `buyer`; **Where the evidence is held (locator)** = `SYNTHETIC-A-1.txt`; **tick A rehearsal record: it states no real money**. You should now see: "Rehearsal record saved. It states no real money and counts toward no real total." and a line in the list under the form: `buyer · customer problem · date unknown · no amount · rehearsal`.
   - Row 2: **Chain** = the chain just made (the label reads `buyer chain: ..., now customer problem (rehearsal)`); **Record** = **Sample shared**; subject, counterparty, locator. The box **A rehearsal record (set by the chain)** is ticked and locked: the chain decides.
   - Row 3: **Record** = **Scoped offer**.
   - Row 4: **Record** = **Signed order**; **Source that shows it** = `SYNTHETIC-signed-order v1` (a signed order claims an outcome so it needs a source); put the amount in **What it is about** (`signed CAD 2,400`): the signed order itself has no amount box.
   - Row 5: **Record** = **Invoice**; **Date the event happened**; **Amount (major units, for example 2400.00; above zero)** = `2400.00`; **Currency (three letters)** = `CAD`; **Source** = `SYNTHETIC-invoice v1`.
   - Row 6: **Record** = **Cash receipt**; amount `2400.00`, `CAD`; **Source** = `SYNTHETIC-receipt v1`.
   - Row 7: **Record** = **Refund**; amount `300.00`; **Source** = `SYNTHETIC-refund v1`.
   You should now see after each: the notice and a new line under the form, such as `buyer · cash receipt · 2027-01-12 · rehearsal: states no real money · rehearsal`. A rehearsal record shows no real money whatever amount it names; that is correct.
5. **Other chains.** Chain B for "declined": new chain `SYNTHETIC-PILOT-B` -> customer problem -> sample shared -> scoped offer -> **Declined** (locator only). Chain C for "no response": the same three steps -> **No response**. Chain D for the interview scenario: new chain with **Record** = **Sample reviewed (starts a career chain)**; then **Interview feedback** with **Counterparty** = `hiring reviewer` and **Source** = `SYNTHETIC-reviewer-feedback v1`. Apply your follow-up rule (two follow-ups, then "no response" at 14 days) by date arithmetic, not by waiting. (Declines and no-responses can also be logged under **Export** -> **Post-artifact tracking**: **Track after the artifact**, **Decision maker**, then **Record a decline** or **Record a no response**; check the chain flag stays rehearsal.)
6. **Money refusals, on purpose.** Write each message: (a) amount `0` or `2400.001` -> "An amount is a number above zero with at most 2 decimals in CAD..."; (b) currency `ABC` -> "ABC is not an ISO 4217 currency code..."; (c) a cash receipt with the invoice's source -> refused as not separate evidence (`receipt_not_separate`); (d) a refund of more than was settled -> `refund_exceeds_settlement`. Each button stays grey (with the reason written beside the form) or the server returns the message.
7. **Enter the proofs.** Box **Destination proof** (below the commercial form). For each scenario in the order you drew:
   - **Who speaks for it** = that scenario's participant; **Destination**; **Outcome**.
   - For **paid** the box **The buyer or reviewer's own record** offers only cash receipts of a rehearsal chain; choose it. For **refunded** it offers only refunds; for **assessed** (Interview) only interview feedback.
   - For **declined**, **no response**, **missing** the form shows "A decline, no response or a missing answer carries no receipt. It is recorded as that, and the person stays counted."
   - **Observed on** = the event date; **Clock start (optional)** / **Clock end (optional)**; **Note** = `SOLO PROXY: ...`.
   - **Approved scope (needed to archive)**, **Retention basis (needed to archive)**, **Archive location (blank to keep nothing)**: leave blank except in the refusal test below.
   - Press **Record the proof**. You should now see: "Destination proof recorded." and in **Counts** -> **Recorded sessions**: `pilot: paid (...) on 2027-01-12`.
   - Product transfer **measured**: choose **Outcome** = **measured**; you should now see "No verified measurement yet: record an after-the-change figure in the Trials panel and have an independent reviewer reproduce it" and the button grey. Write that down; it is the result for S6. (To see the measurement list yourself, record one as in 11.4 step 7.)
8. **Refusals on purpose.** (a) For a Buyer participant choose **Destination** = **Interview (a hiring reviewer)**: the line "Only a hiring reviewer speaks for this destination; no record substitutes for another." shows and the server refuses; write the code. (b) Fill **Archive location** but leave **Approved scope** or **Retention basis** blank: write the message. (c) Try to give the same receipt to a second participant: it is not offered (one record, one proof). (d) Press **Record the proof** a second time for the same participant and destination: write the message (gap G7).
9. **Check the money by hand.** Counts does **not** show rehearsal records as cash. Open **Counts**: **Pilots** should read like `N offered; ... N synthetic record(s) or pilot(s) listed apart, counted nowhere.` and **Cash by currency and period** should read "No invoice, receipt or refund is recorded yet." (check) If a CAD row with 240000 appears for your rehearsal chain, that is a bug: copy it and tell me. Then do the HB L575 arithmetic on paper (gap G6): 2,400.00 settled - 300.00 refunded - 450.00 external cost = 1,650.00 CAD before owner labour. External costs have no form.

### 12.6 Data to capture (one row per scenario)

Save as `...\M8.2\RESULT-M8.2.txt`.

| Destination | Outcome | Date event happened | Amount + currency / result | Evidence kind (buyer receipt / operator measurement / reviewer feedback, all SYNTHETIC) | Speaker role | Scope approved | Retention basis | Archive location | Follow-ups made | Refusals tried |
|---|---|---|---|---|---|---|---|---|---|---|
| pilot | | | | | Buyer | | | | | |
| product transfer | | | | | Operator | | | | | |
| interview | | | | | Hiring reviewer | | | | | |

Worked example (one filled row):

| pilot | paid | 2027-01-12 | CAD 2,400.00 (rehearsal) | SYNTHETIC cash receipt, source `SYNTHETIC-receipt v1` | Buyer (`SELF-S1`, rehearsal) | none | none | none | 2 follow-ups, 14 days | receipt reused for S2: not offered; receipt with invoice's source: `receipt_not_separate` |

### 12.7 Common mistakes

| Mistake | Do instead |
|---|---|
| Forgetting to tick the rehearsal box on the **first** record of a chain | The chain is then real: its records could count as real cash. Start a new chain, with the box ticked |
| One participant for every scenario | A participant takes one proof per destination; use `SELF-S1`, `SELF-S2`... |
| Using one source text for the invoice and the receipt | The receipt is refused; paste a separate source |
| Writing real company names or amounts | `SYNTHETIC-` names, made-up figures |
| Calling the table "pilot results" | It is a bookkeeping test |
| Typing a second name to verify the operator measurement | Not allowed; the "No verified measurement yet" line is the result |
| Expecting the Counts cash line to show your chain | Rehearsal records are listed apart by design |

### 12.8 Done (solo) and what does not count

Done: every outcome kind that can be reached alone recorded once (paid, refunded, declined, no response, missing, assessed); the measured outcome shown blocked; every refusal observed; the HB L575 chain recorded in the commercial list and reconciled on paper. Not counted: any synthetic row as a receipt; signed scope as cash; forked demos as accounts; calling the table "pilot results".

### 12.9 When you're done, send me...

- `M8.2\RESULT-M8.2.txt` (filled 12.6 plus the refusal messages), `M8.2\scenarios.md`, `M8.2\prereg-M8.2.txt`
- `SEAL-LOG.txt` and `RANDOM-LOG.txt` (the scenario order)
- `M8.2\screens\commercial-list.png` (the list under the Commercial record form), `proof-refusals.png`, `counts-pilots-cash.png`, `measured-blocked.png`
- The HB L575 arithmetic (one paragraph)
- Any wording that let a synthetic row look real

---

## 13. UX-11 - Test with people who did not build it

**What you are trying to find out, in plain words.** Does a newcomer get lost? Usability testing means watching people who did not build a product try to do real tasks with it, without help, and noting where they hesitate, click the wrong thing or give up. You have no such people and cannot become a stranger to your own product. What you can do is (1) walk through each task asking "would a newcomer know what to do here?", (2) check every screen against ten standard rules of good design, and (3) use the app after a week's wait with tasks written before the wait, recording where you still stumble. The result is an expert review: a list of defects to fix before real strangers see the app. It is not a usability test.

### 13.1 The handbook text

**HB L517:** "For an initial formative round, recruit a domain operator, an unfamiliar learner and a buying or hiring reviewer. Repeat with independent participants as findings stabilize. Record prior familiarity, device, accessibility accommodations, version and seeded versus field data. Have each start unaided from the landing screen, find the bottleneck, identify which claim is private, fork and stress a change, explain a hold, and produce the right artifact. Do not name the buttons in the task. Log start/end, intervention, first wrong turn, completed/assisted/abandoned, errors and the participant's words. Have the reviewer inspect the artifact blind to the authoring method where feasible. Ask 'Which decision would you make with this? Which fact would you verify first?' Retest each material correction with new participants."

### 13.2 Can solo work close it?

**No.** The title is the requirement: "people who did not build it". You cannot unlearn your own product, and no wait makes you a stranger to it. **What the solo version establishes:** a defect list from two named inspection methods (cognitive walkthrough, heuristic evaluation) and a cold-start run that shows the first wrong turns, errors and times a builder still hits after forgetting. That is an expert review, valuable for fixing things before strangers see it, and a rehearsal of the facilitation. It is not a usability test. Label: `SOLO PROXY - does not close UX-11`.

**Stays open:** whether three outsiders can do the tasks; screen-reader use (QUAL: "not run"). **Smallest outside step:** three outside people, 45-60 minutes each, then new people to retest each material fix.

### 13.3 Methods

1. **Cognitive walkthrough** (day 1-2). For each of the five tasks, list the correct action sequence on the current build. At each step ask four questions: will the user try to achieve the right effect? will they notice the correct control is available? will they connect that control with the effect? will they see progress after acting? Any "no" is a defect with a screen reference. Do it with the app open, task by task. Example: task "Explain why a case is held", step "open **Review**": will a newcomer know that is where the explanation lives? If you think not, write `defect: no cue that the hold explanation is under Review, severity 2`.
2. **Heuristic evaluation** (day 1-2). Walk the whole app twice against Nielsen's ten usability heuristics (visibility of system status, match with the real world, user control and freedom, consistency, error prevention, recognition rather than recall, flexibility, minimal design, error recovery, help). Log each violation with a severity (0 cosmetic ... 4 catastrophic) and a screenshot.
3. **Cold start, unaided** (day 8 or later, after the wait). Described in the procedure.

### 13.4 Procedure

**A. Day 0 - write the tasks and fix the rules, before the wait**

1. Write the task sheet `UX-11\task-sheet.md` in plain goals with no control names, from the app's five tasks (`USABILITY_TASKS`):

| App key (what the form calls it) | Written wording |
|---|---|
| Find what limits the work | "Tell me what is limiting how much work gets done here, and how you know." |
| Say which claim is private | "Which statements in this notebook should NOT be shared outside the company, and how can you tell?" |
| Try a change and stress it | "Suppose you wanted to try a different way of working. Try it without damaging the original, and see whether it still holds up when conditions get worse." |
| Explain why a case is held | "One case is on hold. Explain why." |
| Produce the right artifact for the reader | "Your reader is the person who must approve / the buyer / the hiring reviewer. Make something you could give them." |

2. Pre-register (`prereg-UX-11.txt`, s3.1): per-task stuck limit (3 minutes, then log "assisted" and use the smallest hint, which for you is writing down what you would have tried), what counts as completed / assisted / abandoned, the screen-recording rule. Seal the sheet. Write nothing that names a button, panel or tab.
3. Write the right answers (where the bottleneck is, which claims are private, what makes the hold) in a sealed `key.md`.
4. Choose a fresh data directory name for the run (`C:\Users\jerem\AXIOM-solo-ux1`); do not start the app on it before the wait.
5. Log the hashes. Put the cold-start date in your calendar: at least 7 days away (longer is better).

**B. Day 8 or later - the cold-start run** (about 1.5 h)

1. Before the clock starts, get everything you need from this guide: the start command below, and the form names in C. Then **do not read this guide, the README or the handbook during the run**; if you open any help, log it as an intervention. Stop any other copy of the app first (4.8). Start the app with a **new empty** data directory (open PowerShell as in 4.1, `cd` as in 4.2):

```powershell
uv run --project api python -m axiom serve --data-dir C:\Users\jerem\AXIOM-solo-ux1
```

   Open `http://127.0.0.1:8000`. You should now see: the landing screen "Start with a decision" (`#start-gate`). It shows only when there are no projects, so this is how you "start unaided from the landing screen".
2. Start screen-and-voice recording (Win+Alt+R). Read the task sheet only, one task at a time. Think aloud. Start the stopwatch at the landing screen.
3. Per task, note the clock times, the mm:ss on your stopwatch at start and end, interventions (what you looked up or told yourself), the **first wrong turn** (the first click or step that moved away from the goal, with a recording timestamp), errors, and your words.
4. After the tasks, answer three questions into the recording: most confusing moment; what you would tell a colleague this tool is for; what surprised you.
5. Save the artifact you produced to `UX-11\raw\` and note its file name (this is what you will type as "the artifact they produced", gap G3).

**C. Record in the app** (same solo data directory `AXIOM-solo-ux1`; shape of the form kept so the first real round is easy). The run created a project; click **Projects** -> **Rename** -> `SOLO PROXY - not field evidence`.

1. **Field records** (type `SELF` in **Recorded by**) -> **Cohorts and people**: fix a cohort **What it is for** = **Usability sessions (UX-11)** (other boxes as 11.4 step 2); enrol `SELF` with **Role** = **Usability participant**, **Consent** = **Granted**, explanation `SOLO PROXY: self, rehearsal`, **Rehearsal participant** ticked.
2. Tab **Usability session**, box **Usability session (a person who did not build it)**:
   - **Participant** = `SELF (usability participant)`; **Participant is** = the nearest option (for example **An unfamiliar learner**); say in **Prior familiarity** that you are the builder.
   - **Facilitator** = `SELF` (this box starts blank if you typed your initials after opening the tab); **Prior familiarity** = `built the product; cold-start after N days`; **Device** (for example `Windows 11, Chrome, 1920x1080`); **Accessibility accommodations (or none)** = `none`; **App version** = the commit hash from 4.3 and the chip (for example `abb61dd (fixture v4)`).
   - **Data** = **Seeded example** (never **Field data**).
   - **Started** (date, required) and optional **Ended**; **Clock start (optional)** and **Clock end (optional)** in HH:MM (both or neither). If you give clock times, a task's end (mm:ss) cannot run past the session's length.
   - **Active minutes**.
   - **The artifact they produced (free text: an export id or a file reference; required when completed)** = the file name from B5.
   - **Started unaided from the landing screen** is ticked by default: untick it if you used any help before the first click.
   - Under each task heading (**Find what limits the work**, **Say which claim is private**, **Try a change and stress it**, **Explain why a case is held**, **Produce the right artifact for the reader**): **Result** (**Not attempted**, **Completed**, **Assisted**, **Abandoned**); if **Assisted**: **Interventions** and **What the facilitator did**; **Task start (mm:ss or timestamp)** and **Task end (mm:ss or timestamp)** as mm:ss into the session (for example `00:00` and `04:30`; both or neither; both of one kind); **First wrong turn**; **Errors**; **Their words**.
   - **Outcome the facilitator observed**: **Completed** is allowed only if you started unaided, all five tasks are **Completed** and an artifact reference is given; a red line under the field says what is missing. Do not enter a "Completed" that was not.
   - Press **Record the session**. You should now see: "Session recorded as logged." and a list line such as `unfamiliar learner · 2026-12-20 10:00-11:30 · assisted · Windows 11, Chrome · vabb61dd · seeded data · started unaided · artifact: raw/artifact-1.pdf`, with sub-lines `find bottleneck: completed (00:00 to 04:30)` and so on.
   - (check) Open **Counts** and look under your usability cohort for a rehearsal line. If the session is counted as a real session, tell me.

**D. Blind artifact review** (3+ days later). Make two or three versions of the same artifact by different methods (the app's export, a hand-built version, one made from a template). Remove method labels, shuffle and rename by random id (s3.5). Later, review them as the "reviewer", writing in a notes file for each: "Which decision would you make with this? Which fact would you verify first?" Then open the mapping. Report how many you could tell apart by authorship (you will usually recognise your own). In the app, box **Review the artifact they produced**: **Session** = your session (the line `Artifact to inspect: <ref>` appears); **Reviewer (not the participant)** lists only people in the usability cohort, and the only one is you, the participant: pick `SELF`, tick or untick **Blind to how the artifact was made** honestly, fill both questions, press **Record the review**. You should now see: a refusal (a reviewer cannot be the participant). That refusal is the correct answer. Copy the message (gap G8).

### 13.5 Data to capture

Save as `...\UX-11\RESULT-UX-11.txt`.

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
Review form refusal message (exact):
Bugs (steps, expected, actual, screenshot):
```

Worked example (one task line and one defect line):

```
Task "Explain why a case is held": 12:40-17:55 (05:15), assisted, 1 intervention (wrote down "look for a Review button"), first wrong turn at 12:52 (opened Compare), errors: none, words: "where do holds even live?"
D-07 | heuristic | notebook top bar | 14 buttons, no grouping; recognition rather than recall | 3 | screens\top-bar.png
```

### 13.6 Common mistakes and pitfalls

| Mistake | Do instead |
|---|---|
| The cold start is optimistic: you know where things are and will "test" the wrong turn rather than take it | Take the first thing that seems natural from the task text, even if you know it is wrong |
| Writing tasks with button names after the wait | Write them before the wait, no control names |
| Fixing things as you go | Log, then fix after |
| Entering "Completed" when you peeked or got help | Use **Assisted** and say what the help was |
| Reading this guide mid-run | Everything you need is gathered before the clock starts |
| Using your usual data folder | A fresh `AXIOM-solo-ux1` gives the landing screen |
| Forgetting the artifact reference | A Completed outcome is refused without one |
| After any material fix, calling the retest independent | A retest is still only a solo retest. Say so |

### 13.7 Done (solo) and what does not count

Done: walkthrough and heuristic defect lists; one cold-start run with every field; one blind artifact review (with its refusal noted). **Does not count:** any of it as a usability test; any "Completed" that needed a peek at a key or help; the screen-reader, keyboard-only or magnification checks as a screen-reader user's result (QUAL: not run).

### 13.8 When you're done, send me...

- `UX-11\RESULT-UX-11.txt` (filled 13.5), `UX-11\task-sheet.md`, `UX-11\prereg-UX-11.txt`, `UX-11\key.md`
- The defect lists (walkthrough and heuristic) as one file `UX-11\defects.txt` with severities
- `UX-11\raw\` (the artifact files) and the blind-review notes and mapping hash
- `UX-11\screens\` (usability list line, form before saving, review refusal)
- Recording timestamps for each first wrong turn (not the video unless asked)
- Your ranked list of "three most likely places a stranger will fail"
- `SEAL-LOG.txt`

---

## 14. Other external items (still not doable alone)

- **Screen-reader user (UX-07 / UX-11).** HB L490 asks for a consenting screen-reader user on their usual device; QUAL records it "not run". You may run the app yourself with a screen reader (Narrator or NVDA) as an expert check, labelled as such; that does not replace the user.
- **Live hosted provider.** The hosted smoke has not been run (QUAL; REL; `docs/v4/LIVE-PROVIDER.md`: `axiom smoke --check`, then `--action deconstruct`, needs a key and `AXIOM_LIVE_MODEL=1`; $0.25 request cap, $1.00 daily cap). Only you can authorise spend and supply the key; never commit it or paste it anywhere. This is an owner action, not a solo proxy.
- **Real UCI / BPI / O*NET files.** Download them yourself (check each licence), run the recipes in `scripts/recipes/README.md`, send the provenance JSON. The public-data gate stays open until the derived sample is independently reconciled (HB L204).
- **Blinded human reviewers (EVAL).** Needs two human reviewers blind to provider label (HB EVAL-1; `EVALUATION-MEASURES.md` is a fixture smoke, N = 23). Not a solo task.
- **Weight tuning (EVAL-2).** Needs independently reviewed examples with documented training permission (HB L442). Do not collect any.

---

## 15. Where the handbook, the runbook and the app disagree

| # | Disagreement | Treatment |
|---|---|---|
| D1 | Runbook s3.2 says record the interview in **Field log**; the real instrument is **Field records** -> **Interview record**. | Use Interview record. |
| D2 | Runbook s4.3 links the pretest and protocol to the first day; **earlier versions of the web form could not. They now can** (graded-assessment and pretest pickers, W9). | Use the pickers; copy the case key (G1). |
| D3 | Runbook s6 says record the trial observation in the trial; the Trials observation box is free text, a historical report. A typed measurement form now exists, but only a **second person** can verify it. | Record typed figures in **Record a typed measurement**; never call one verified alone. |
| D4 | Runbook s7 implies receipts can be logged; earlier the web app logged only decline / no response. The **Commercial record** form now records signed order, invoice, cash receipt, refund, decline, no response and interview feedback. | Use the form; rehearsal flag on the first record of every chain. |
| D5 | HB UX-11 wants start/end and first wrong turn per task; the app now stores clock times on every session record and mm:ss per usability task. | Use them (13.4 C). |
| D6 | HB L500 asks for a confidence rating; the first-day form now has **Learner's own confidence before the example was opened (0-100)**. | Use it (9.4 C step 4). |
| D7 | `v4-completion` is merged into `master` (merge `592a75f`); the runbook pins the gate-receipt commit (`6cabf1e`). **The W9 forms came after that commit**, so solo work runs from the current project folder, not the old study copy. | Write the commit hash (`git rev-parse --short HEAD`) on each sheet. |
| D8 | The runbook has no `docs/v4/field/` folder. | Private folder only; bring results to the developer, who writes redacted evidence into `docs/v4/`. |
| D9 | Runbook Appendix B says "4 of 5 unaided and binding constraint"; code uses `PASS_THRESHOLD`. | Consistent; threshold is 4. |
| D10 | The runbook assumes people. Solo runs use a self-participant flagged Rehearsal, so the Counts tab shows no solo pass or cash. | Intentional; the Counts tab staying empty is the correct result. |

---

## 16. What to bring back to the developer session

The point of the solo kit is to make the app and the first real study better. Bring (each task's "When you're done, send me..." box lists its own files):

1. **Filled templates** per task (s7.5, 8.5, 9.5, 10.5, 11.5, 12.6, 13.5), each starting `SOLO PROXY - does not close <ticket>`.
2. **Seal log and hashes** (`SEAL-LOG.txt`), the **randomisation log** (`RANDOM-LOG.txt`), the pre-registrations, and for each blind grade the date the mapping was opened.
3. **Recording notes**: timestamps of first wrong turns, help cues and peeks, not the recordings themselves unless asked.
4. **Bugs with repro**: steps, expected, actual, screenshot, commit hash, data directory used.
5. **The list of things that felt wrong**: labels you misread, forms that asked for the impossible, places you wanted a field that is missing (add G-numbers where they apply).
6. **Anything the app refused** and the message, with whether the refusal was right.
7. **Ranked top three things a stranger will most likely fail on**, from your defect lists.

How each improves the product: bugs and refusals become fixes and regression tests; first wrong turns and defect lists become the UX changes to land before outsiders see it; G1-G8 (section 6) confirmed in practice set the order for the remaining forms and pickers (case-key picker, trial-id display, correction of a recorded session); the planted-error and walkable-case scores show whether the correction and interview flows are usable; the synthetic money chain becomes a fixture; the baselines (pretest, self-pass, latency) are the "before" figures for the first real learner; and the sealed materials (case set, exception pool, transform table, task sheet) are reusable for the first real session, so the first outside participant meets a rehearsed protocol.

The developer will: write nothing as field evidence from these, keep solo records in their own labelled place, and update `QUALIFICATION.md` only to say that the protocols were rehearsed solo and that every ticket remains open.

Do not copy the databases, raw files or recordings into the project folder, and do not share them. Keep `C:\Users\jerem\AXIOM-solo-data*` and `C:\Users\jerem\Documents\AXIOM-solo\` out of `C:\Users\jerem\Projects\axiom`.

---

## 17. Checklists

### Setup
- [ ] PowerShell opens; `uv --version`, `node --version` and `git rev-parse --short HEAD` all print (4.3); screens built (4.4)
- [ ] Private folders and the two log files created (4.5)
- [ ] App starts with `--data-dir C:\Users\jerem\AXIOM-solo-data` and the 4.7 sanity check passes
- [ ] Study project renamed `SOLO PROXY - not field evidence`; all Field records and M7 work kept in it
- [ ] `SEAL-LOG.txt` created; hashes emailed to yourself; calendar entries for each wait
- [ ] Pre-registrations written for every task before its session
- [ ] Participant `SELF` flagged Rehearsal in each cohort

### M2.1
- [ ] Case set and key written, planted defects included, sealed
- [ ] Waited 7+ days; walked without opening the key
- [ ] Interview recorded (with clock start/end); walkable lines read; defect flags scored
- [ ] Labelled solo proxy; nothing described as real

### M2.4
- [ ] Two independent published documents with URL, licence and date
- [ ] Both accounts (each starting `SOLO PROXY: from a published document...`) and the disagreement recorded; nothing marked verified
- [ ] Source-version check done: v1 and v2 saved, old quote still on v1 (steps and result written)
- [ ] (check) Whether an interview with no cases is accepted (only if you needed to record one)

### M7.2
- [ ] Domain chosen as unfamiliar; prior knowledge written; pool of 8 and keys sealed 7+ days earlier
- [ ] Case key copied from **Field protocol** and used in enrolment and first-day form
- [ ] Confidence (0-100) written before opening evidence; pretest recorded with name `SELF`
- [ ] Card drawn by `Get-Random` after the prediction, draw logged
- [ ] Unaided explanation with notes closed; recording on; every cue logged
- [ ] Graded blind 3+ days later against the sealed key; reviewer role Self; **Finalize assessment** done
- [ ] First-day record entered with graded assessment and pretest chosen, confidence and clock times, practitioner box unticked; Counts line read
- [ ] No "pass" or "mastered" wording

### M7.3
- [ ] Return date and grace period set on day 0; non-return recorded if missed
- [ ] Transform table sealed; values drawn on the due day and logged
- [ ] Transfer case is a fork with its own case key; sealed key not opened; latency and reasoning captured
- [ ] Blind-graded later; return recorded with its assessment; "what changed" logged for a failure
- [ ] (check) If the failed-return box says "No failed return to log" after a self-graded fail, write it down

### M8.1
- [ ] Planted-error list sealed; corrections made without opening it
- [ ] Declined, no-access and synthetic-trial decision records entered (three different references)
- [ ] Refusal behaviours tried (live trial with a blank control; replay basis; self-verify refused)
- [ ] Typed measurement recorded and stays "not yet verified"
- [ ] Real self-owned decision recorded as builder-operated only if it exists

### M8.2
- [ ] Scenarios sealed first; scenario order drawn at random
- [ ] One rehearsal participant per scenario; rehearsal box ticked on the first record of every chain
- [ ] Paid, refunded, assessed, declined, no response and missing each recorded once; measured shown blocked
- [ ] Money, substitution and archive refusals tried and written
- [ ] HB L575 chain recorded in the commercial list and reconciled on paper; Counts cash shows no rehearsal money
- [ ] (check) Counts "Pilots" line says synthetic records listed apart
- [ ] Every row `SYNTHETIC`; nothing in the real database

### UX-11
- [ ] Task sheet (no control names) and key sealed before the wait
- [ ] Walkthrough and heuristic lists done with severities
- [ ] Fresh data directory; started at the landing screen; recorded; first wrong turns logged with mm:ss
- [ ] Usability session recorded with artifact reference and per-task times; outcome honest
- [ ] Blind artifact review done after a delay; the app's refusal of a self-review noted
- [ ] (check) Counts shows the session as rehearsal
- [ ] All labelled expert review, not usability test

---

## 18. Source index

Handbook lines: M2.1 L202; M2.4 L205; M7.2 L245; M7.3 L246; M8.1 L252; M8.2 L253; UX-11 L517; one-day protocol L494-505; UX-09 L507; UX-10 L509-515; UX-12 L519; field milestone acceptance L521; PROOF-1 L396-402; PROOF-2 L404-408; worked example L573-579; field test table L621; fixtures L623; "What counts as complete" L662.

Repository: `docs/v4/HUMAN-STUDY-RUNBOOK.md`; `docs/v4/QUALIFICATION.md`; `docs/v4/EVALUATION-MEASURES.md`; `docs/v4/2026-12-09_M2-EVIDENCE.md`, `..._M7-EVIDENCE.md` (W9 notes, 2026-12-11), `..._M8-EVIDENCE.md` (W9 notes); `docs/v4/UX-REDESIGN-PLAN.md`; `docs/v4/2026-12-09_RELEASE.md`; `docs/v4/2026-12-10_DRIFT_REPORT.md`; `docs/v4/LIVE-PROVIDER.md`; `scripts/recipes/README.md`; `STATE.md`. Code: `web/src/panels/FieldRecordsPanel.tsx`, `FieldRoster.tsx`, `InterviewRecord.tsx`, `UsabilitySession.tsx`, `FieldSessions.tsx`, `CommercialArtifactForm.tsx`, `TrialMeasurementForm.tsx`, `fieldForm.tsx`, `FieldProtocolPanel.tsx`, `ProtocolPracticeFields.tsx`, `AssessorDecision.tsx`, `FieldTrialPanel.tsx`, `ArtifactTracking.tsx`, `FieldDenominators.tsx`, `SourcesDrawer.tsx`; `web/src/domain/fieldRecords.ts`, `web/src/domain/fieldForms.ts`; `api/axiom/field.py`, `engagements.py`, `proof.py`, `proof_routes.py`, `cli.py`, `config.py`, `schema.sql`.
