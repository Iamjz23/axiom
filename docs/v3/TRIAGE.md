# Loop triage — 2026-12-05

## 1. High-Priority Items (act on these)

- **Final independent verification of the v3 tree.** Why: every machine-verifiable ticket is
  closed and the gate is green; the remaining risk is an untested claim in the release/drift
  records. Next action: run `loop-verifier` on the latest commits. Effort: small.
- **EGM review-loop against the handbook.** Why: the user explicitly asked for a final
  Goldfish audit; prior audits were run before the last project/cancel increment. Next action:
  run fresh reviewer(s), resolve findings, re-run the gate. Effort: medium.

## 2. Watch Items (monitor, do not act yet)

- **M9 / T20-T21** — requires a real posting and a human answer. Cannot be closed by the agent.
- **Hosted provider** — no key; the live adapter remains unexercised.
- **Server-side cancellation** — client cancel discards the preview; the bounded server request
  may still settle.
- **Process-local preview replay** — a restart returns 409 for a repeated request id.

## 3. Noise / Ignore

- Build chunk-size warning (Vite >500 kB) — no failure and no behavior change.
- CRLF conversion warnings from Windows git — repository policy, not a defect.
- `node_modules`, Playwright artifacts and `.e2e-data` — generated state.

## 4. State Updates

- Branch `v3`, head `9163706`, tree clean.
- Gate: 44 Python, 45 web unit, 21 journeys, 17 engine; `CI OK`.
- No machine-verifiable handbook ticket is open.
