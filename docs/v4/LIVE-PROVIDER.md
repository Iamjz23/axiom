# Live provider — OpenCode Go, DeepSeek V4.1 Flash

The app works with no credentials. This page is how to turn on the one hosted adapter that
exists, spend deliberately, and measure what actually happened.

## What is wired

`api/axiom/llm.py` has one seam and three implementations:

| Provider | Selected when | Network |
|---|---|---|
| `FixtureProvider` | default, or live mode with no key | none |
| `OpenAICompatibleProvider` | `AXIOM_PROVIDER=opencode` (or an `OPENCODE_API_KEY` is present) **and** `AXIOM_LIVE_MODEL=1` **and** the key is set | `https://opencode.ai/inference/go/v1/chat/completions` |
| `GeminiProvider` | `AXIOM_PROVIDER=gemini` **and** live mode **and** `GEMINI_API_KEY` | Google Generative Language |

A key alone never turns live mode on: `AXIOM_LIVE_MODEL=1` is the spend switch.

## What you need from OpenCode

1. An **OpenCode Go** subscription (or Go Plus / Go Teams) in the OpenCode console.
2. A **personal API key** (or a service-account key) from that console.
3. In **Settings › Privacy**, set **Regions → Global** for **DeepSeek V4.1 Flash**. The
   documentation says paid endpoints are restricted to Europe and the United States by
   default, and DeepSeek V4.1 Flash is reachable only when Global is allowed. Without it the
   request is refused regardless of the key.

The Go gateway has one non-obvious requirement: a **stable session header**. Without
`x-opencode-session` it answers `400 MissingSessionID` before it looks at the key. The
adapter sends one id per process, plus its own user agent (`axiom/4.0.0`), which is what the
gateway asks clients to do.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `OPENCODE_API_KEY` | — | the Go key; `AXIOM_PROVIDER_KEY` is accepted as an alias |
| `AXIOM_LIVE_MODEL` | off | must be `1`/`true` to spend anything |
| `AXIOM_PROVIDER` | auto | `opencode`, `gemini`, or `fixture`; auto picks from the key that exists |
| `AXIOM_PROVIDER_MODEL` | `deepseek-v4.1-flash` | any id from `GET /inference/go/v1/models` |
| `AXIOM_PROVIDER_BASE_URL` | `https://opencode.ai/inference/go/v1` | override for a proxy |
| `AXIOM_MAX_OUTPUT_TOKENS` | `65536` | per request. Reasoning tokens count against it: a measured Deconstruct at max effort spent 4,296–15,202 reasoning tokens, and a real workbench packet exceeded 32,768, so the budget has room |
| `AXIOM_PROVIDER_TIMEOUT_SECONDS` | `900` | a max-effort request on a real packet can run for minutes |
| `AXIOM_REASONING_EFFORT` | `max` | `low` \| `high` \| `max`; sent per request because the model advertises `effort_updates: false` |
| `AXIOM_REQUEST_BUDGET_MICROUSD` | `250000` | reserved per live request ($0.25), replaced by the real charge when the gateway reports one |
| `AXIOM_DAILY_BUDGET_MICROUSD` | `1000000` | daily ceiling ($1.00) |

Never commit the key: `.env` and `.env.local` are gitignored, and the app reads the process
environment only.

## Check, then spend

```powershell
$env:OPENCODE_API_KEY="<key>"
$env:AXIOM_LIVE_MODEL="1"

# 1. What will be used — sends nothing, prints no key.
uv run --project api python -m axiom smoke --check

# 2. One real request. Prints the provider, model, latency, token usage and whether
#    the answer still satisfies the action schema.
uv run --project api python -m axiom smoke --action deconstruct
```

Then, with the server running, `GET /api/health` reports `"provider": "opencode:deepseek-v4.1-flash"`
and every preview is labelled `live`.

## Measured on OpenCode Go, DeepSeek V4.1 Flash at `reasoning_effort: max`

One call per action, real credential, 2026-12-07:

| Action | Latency | Completion tokens | of which reasoning | Cost |
|---|---:|---:|---:|---:|
| deconstruct | 55 s | 4,469 | 4,296 | $0.0056 |
| challenge | 35 s | 2,174 | 1,970 | $0.0028 |
| rewire | 59 s | 4,572 | 4,322 | $0.0060 |
| drill | 12 s | 885 | 850 | $0.0013 |
| battle-card | 38 s | 3,081 | 3,052 | $0.0039 |

All five validated against the strict action model. The same packet at `effort: low` spent 1,993
reasoning tokens ($0.0027) and returned a visibly thinner draft, so `max` is doing real work.

A full HTTP round trip through the app (create a project, POST `/api/deconstruct`) came back
`origin: "live"` and the ledger settled **5,241 micro-USD** — the gateway's own
`usage.opencode.list_cost` — instead of the 250,000 reservation.

## In the UI

With the server in live mode the topbar chip reads **LIVE**, and a generated framing in the
Drill panel carries a **LIVE** badge next to the text the model wrote. Three drill suggestions
through the browser settled 1,820 micro-USD in total — real charges, not reservations.

## Two failure modes this session found and fixed

1. **One fabricated citation used to discard the whole draft.** On a case with an evidence card
   but no source, the model cited a source it was never given; the route raised and answered
   with the labelled template *every time*. Now the unsupported citation is dropped, the draft
   is kept, and the warning names what was lost. The invented anchor still never reaches the
   branch.
2. **A refused request held the full reservation.** A gateway 4xx (a rejected key, an exhausted
   window) means nothing was generated, but the ledger kept the 250,000 micro-USD reservation.
   Four such failures exhausted the default $1 day, after which the app's own budget guard
   answered **402** — a confusing failure that looked like the provider. A 4xx now releases the
   reservation and says so in the warning.

## Two things that will bite a client author

1. **The schema has to travel with the request.** `response_format: json_object` carries no
   field list, so the adapter puts the action's JSON Schema in the system instruction. Without
   it the model invents its own keys: a first attempt returned steps with only `actor` and
   `tag`, and the strict validation rejected them.
2. **The hand-written schema can drift from the contract.** The rewire subset was missing the
   top-level `target_id` and a value field for three of its five operators, so a model
   following it literally could not satisfy the model that validates it. The adapter now sends
   the strict Pydantic model's own JSON Schema, with `$ref`s inlined.

A non-conforming answer is not an error page: the route falls back to the labelled local
template, keeps the warning (now with the validation message), and still records the spend.

## Latency is the real constraint at `max`

Measured spread on this machine, same model, same effort: **12 s** for a drill, 35–59 s for the
five-action smoke, and **over 300 s** for a full workbench packet with a six-node
neighbourhood and retrieval. One such run hit the then-32k output ceiling and was answered by
the labelled template. That is why the defaults are now 65,536 output tokens and a 900 s
timeout, and why the action panel keeps its busy state rather than pretending to be fast.

If you want snappier answers, `AXIOM_REASONING_EFFORT=high` is the same model at a shallower
effort — the quality difference is visible in the draft, so it is a deliberate trade, not a
free win.

## What a green smoke proves — and what it does not

Proves: the credential and the routing work; the model returns one JSON object that passes the
action schema; how long it took; what the provider reports as token usage; whether the refusal
and truncation paths behave.

Does **not** prove: that every request settles its real cost. When the gateway reports
`usage.opencode.list_cost` the ledger settles that figure; when it does not (or the answer was
rejected and a template was used), the reservation stands, and an ambiguous timeout is held as
`uncertain` rather than refunded. A provider that reports nothing is still an estimate, so no
hosted spending guarantee is published.

## Privacy

The packet is built from the permission-filtered fact set: when a blueprint holds a private
source or observation, every modeled quantity is withheld before `generate` is reached, and
only shareable spans travel. A live call therefore cannot send what fixture-mode tests proved
was withheld. DeepSeek V4.1 Flash is listed with 0-day retention; check the provider's current
terms before sending anything you would not publish.

## Turning it off

Unset `AXIOM_LIVE_MODEL` (or set `AXIOM_PROVIDER=fixture`). The gate itself runs with
`AXIOM_LIVE_MODEL`, `OPENCODE_API_KEY`, `AXIOM_PROVIDER`, `AXIOM_PROVIDER_BASE_URL` and
`AXIOM_PROVIDER_MODEL` unset, so a developer's shell can never make CI spend money.
