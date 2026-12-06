# AXIOM v3 gap closure — concepts brief

* **Author:** Iamjz23
* **Date:** 2026-12-05
* **Mode:** compressed EGM brainstorm, pre-authorized for automatic execution by the user's single request

## Overview

The v3 build passes its gate, but the handbook describes interaction surfaces that the current
product does not present: three practice families, business/role/workflow lenses, a four-tab
evidence drawer, low/base/high comparison, candidate cases, and a visible way to create a new
source version. The status files call M1–M8 closed; that is only honest if those handbook
surfaces exist or are recorded as gaps. This work closes the machine-verifiable gaps without
turning M9 (a real human rehearsal) into a claimed pass.

## Analysis

The strongest objection is scope: adding every chapter-3 surface at once risks destabilising a
working engine. The counter is that the missing pieces are view and contract layers around an
already-tested core, and each can be closed with a focused unit test plus one browser journey.
The second objection is false completeness: a lens that only changes a label, or a practice
family that shares one answer shape, would be decoration. Each addition must change the
information a person can act on and must be proven by a test that fails if the surface is
removed.

Rejected: leaving the status as-is (the audit would find drift); rewriting the app (the engine,
storage, evidence and export paths are sound); adding a hosted provider (no key, and it is not
needed for the release contract).

## Goals

* Three keyed practice families: capacity, accountable handoff, missing input.
* Business / role / workflow lenses on the same graph.
* Inspector tabs: How it works, Inputs, Evidence, Practice.
* Low / base / high sensitivity in Compare.
* Candidate records carry low/base/high cases.
* A selected source can gain a new immutable version from the UI.
* Gate remains green; no hosted claim; M9 stays open.

## Non-goals

* A live model call, multi-user access, PDF ingestion, multi-product scheduling, mobile sync.
* A fabricated M9 score, learner result or field benefit.

## Alternatives Weighed

* **Stop at M8 as currently shipped** — rejected: handbook surfaces are missing and the status
  would overclaim.
* **Full rewrite around the remaining chapters** — rejected: the engine, storage and evidence
  paths are already proven; a rewrite adds risk without user value.
* **Incremental view/contract closure (chosen)** — smallest changes that make the handbook's
  described interactions real, each with its own proof.

## Key Decisions

1. Practice items keep one local keyed shape but expose family-specific questions; mastery is
   scoped by the current family fingerprint.
2. Lenses are a local view state, not persisted graph data; the same nodes and edges remain.
3. Inspector tabs reuse the existing editor fields under Inputs; Evidence and Practice read
   existing edges/attempts instead of creating a second store.
4. Sensitivity compares both saved branches at three requested volumes; the headline delta is
   still suppressed when the cohort, currency, perspective or deadline differs.
5. Source versions reuse the existing `source_key`/`version` schema; the UI never overwrites a
   prior version.
