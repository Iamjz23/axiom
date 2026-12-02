# ADR 0001 — Hosted, notebook-first web application with one PostgreSQL authority

Status: accepted · 2026-12-02 · Owner: platform

## Context

AXIOM is greenfield. The product vision needs a notebook that one person can
open on a laptop and a phone, where every claim traces to an authorized source
and a model can only propose changes. The alternative choices were a local-only
desktop build, a document store with an event log bolted on, or a hosted web
application with one relational authority.

## Decision

Ship an installable, notebook-first web application served from the same origin
as a FastAPI service. PostgreSQL is the single authority for identity, graph
state, event order, runs, spending and retention. The worker runs the same
domain package with separate credentials and a run-scoped grant. Blobs live in a
private filesystem adapter in development and object storage in deployment. The
model adapter is an interface with a deterministic replay implementation for CI
and a hosted implementation for opt-in live calls.

## Consequences

- Transactions, idempotency, replay and permissions are all testable against one
  real database; no cache is allowed to become a second authority.
- A single writer serialises a notebook's commits, so the product is honest
  about ordering at the cost of throughput per notebook.
- The client cannot compute authoritative economics; it previews and the backend
  commits results that reference input and template hashes.
- A fully local SQLite edition is deferred to M9.2 behind its own parity suite.
- Live provider work is always opt-in and separately labelled; replay is never
  silently substituted for a failed live call.

## Alternatives considered

| Option | Why not now |
| --- | --- |
| Local-first desktop with SQLite | No cross-device story and a second transactional surface to certify. Revisit at M9.2. |
| Document store (Mongo-style) | Composite scoping, per-notebook sequences and revision checks are natural in SQL and awkward here. |
| Microservices from day one | Splits transactions before any measurement shows conflicting scaling needs. |
| Client-side-only model calls | Puts credentials and private text in the browser; breaks budget accounting and cancellation. |
