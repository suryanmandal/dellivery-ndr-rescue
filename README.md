# Dellivery NDR Rescue

**Live: <deployment URL>**

An AI agent that rescues failed cash-on-delivery deliveries over a WhatsApp-style chat — in the customer's language (English, Hinglish, Hindi, Tamil) — and writes the outcome back to Dellivery's transport management system (TMS), with an ops console for the NDR desk.

Dellivery ships for 2,000 D2C brands; ~18% of COD orders fail the first attempt and each return-to-origin (RTO) costs ₹150–200. Today a 40-person desk calls from a spreadsheet and reaches ~35%, usually too late. This system contacts the customer within minutes, fixes the actual problem (new slot, corrected address + landmark, switch to prepaid, or a clean confirmed refusal), confirms it back, and updates the TMS exactly once.

```
NDR feed (poll, paginated) → agent orchestrator → WhatsApp-style web chat
        ↑                                                    ↓
   TMS write-back (idempotent) ← confirmed outcome ← customer replies
        └──────────── ops console: live list · takeover · metrics · timeline
```

Docs: [`docs/discovery.md`](docs/discovery.md) (M1) · [`Requirement/`](Requirement/) — PRD, Architecture, Rules, Phases, Design, Memory.

## Verified results (2026-12-27)

- **Eval harness: 300/300 = 100% outcome accuracy** on the pilot pack's 300 sample conversations (reattempt 97/97, address 55/55, prepaid 31/31, RTO 26/26, opt-out 15/15, close-politely 20/20, no-promise 17/17, redirect 18/18, no-reply 21/21). Cost per rescued shipment: **₹0.00** (deterministic agent, no per-message AI cost).
- **Unit tests: 13/13 passing** (`npm test`).
- **Live TMS sandbox check:** created a sandbox tenant, started an eval conversation for a real NDR, customer replied in Hinglish ("kal subah bhej do"), agent scheduled Mon morning re-attempt, TMS status became `REATTEMPT_SCHEDULED` with exactly one timeline event — repeating the same slot did not double-book.

## Run locally

Requires Node.js 20+. **Zero runtime dependencies** — nothing to install.

```bash
cp .env.example .env   # fill in TMS_API_KEY
npm start              # or: node server.js
# open http://localhost:3000
```

## Environment variables

| Variable | Purpose | Example |
|---|---|---|
| `TMS_API_BASE` | TMS sandbox base URL | `https://d2fx6o52qv8n2b.cloudfront.net` |
| `TMS_API_KEY` | Your sandbox tenant key (`POST /v1/sandbox/tenants` on the TMS to create one) | *(secret — never commit)* |
| `EVAL_HOOKS_ENABLED` | Enables `/api/eval/*` test hooks | `true` |
| `PORT` | Local server port | `3000` |

## Eval hook contract

Enabled with `EVAL_HOOKS_ENABLED=true`. Both hooks drive the same orchestrator as the web chat and return only after any TMS write-back has finished.

```http
POST /api/eval/conversations
{ "awb": "<awb>", "tms_api_key": "<key>" }
→ { "conversation_id": "<id>", "messages": [{ "text": "..." }] }
```
Starts the conversation for that shipment's NDR, reading it from the TMS sandbox with the supplied key.

```http
POST /api/eval/conversations/{id}/messages
{ "text": "<customer message>" }
→ { "messages": [{ "text": "..." }] }
```
Delivers one customer message; returns the agent's replies after it has finished acting (including TMS write-back). Write-backs are idempotent and verified after write, so a lost TMS response never causes a double reschedule.

## Tests & eval harness

```bash
npm test                                                   # node:test unit tests
node scripts/eval.js <path-to-sample_conversations.jsonl>   # G1: outcome accuracy + ₹/rescued
```

## Feature checklist

| ID | Requirement | Status |
|---|---|---|
| M1 | Discovery note (`docs/discovery.md`) | ✅ |
| M2 | TMS client: retries/backoff, rate limiting, pagination, idempotent writes | ✅ |
| M3 | Agent: reason-specific openers, EN/Hinglish/Hindi/Tamil, structured outcome, confirm-back, one reminder, polite close on refusal/abuse | ✅ |
| M4 | Write-back (reschedule / address / RTO) + per-shipment timeline | ✅ |
| M5 | Ops console: live list + filters, conversation view, human takeover, metrics | ✅ |
| M6 | Safety: PII masked in logs, no refund/discount promises, `STOP` opt-out | ✅ |
| G1 | Eval harness on 300 sample conversations + ₹ cost per rescued shipment | ✅ |
| G2 | Per-brand config (tone, allowed actions, languages) | ✅ |
| Bonus | Pincode serviceability check; Hindi/Tamil script replies | ✅ |
| Bonus | Outbound voice call for no-reply | ⏳ scoped out of pilot (see discovery note) |

## Design decisions & trade-offs

- **Deterministic agent, no LLM key.** The outcome space is small and structured; rules give predictable, testable behaviour, zero per-message cost, no hallucinated refund promises — and customer PII never leaves the system. Cost: less fluent small-talk. Correctness of the write-back matters more.
- **Polling over webhook.** The webhook drops events; paginated polling (50/page) is the source of truth, webhook is only a hint to poll sooner.
- **Idempotency + verify-after-write.** Every mutation carries a deterministic `Idempotency-Key`; if a write response is lost, state is read back and reconciled before any retry — no double reschedules, ever.
- **Zero dependencies, vanilla UI.** Node 20 built-ins + one static page; identical behaviour locally, on Vercel, and under eval. Clean white professional design (see `Requirement/Design.md`).
- **In-memory store.** Right for a pilot; `lib/store.js` isolates it so Postgres/Redis can replace it without touching the agent or handlers.
- **Guardrails are hard rules** (`Requirement/Rules.md`): never promise refunds/discounts/free delivery, `STOP` opts out immediately, one reminder only, slots today..+3 (no Sundays; morning/afternoon/evening), address accepted only with a serviceable pincode.

## Week-1 rollout metrics

RTO rate (target 31% → <24%) and rescue % vs a holdout; re-attempt success by slot (>70%); time NDR→contact (<30 min) and median NDR→resolved (<2 h); reply rate by language and failure reason; human-takeover rate and reasons; opt-out rate; duplicate write-backs (must stay 0); ₹ cost per rescued shipment vs the ₹150–200 RTO cost. Reviewed daily with ops before widening beyond pilot brands.
