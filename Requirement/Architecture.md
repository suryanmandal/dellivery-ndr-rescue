# Architecture — Dellivery NDR Rescue

## 1. App flow and architecture

```
┌────────────┐   poll (paginated,      ┌──────────────────┐   opener + replies   ┌────────────────────┐
│  TMS       │   50/page, ≤30 req/min) │  Agent           │ ───────────────────▶ │ WhatsApp-style     │
│  sandbox   │ ──────────────────────▶ │  orchestrator    │ ◀─────────────────── │ web chat (customer)│
│            │   webhook = hint only   │  (deterministic, │   customer messages  └────────────────────┘
│            │                         │   multilingual)  │
│            │ ◀────────────────────── │                  │   live list, filters,┌────────────────────┐
└────────────┘   idempotent write-back └──────────────────┘   takeover, metrics  │ Ops console        │
                 + verify-after-write          │            ───────────────────▶ │ (NDR desk)         │
                                               ▼                                 └────────────────────┘
                                        ┌──────────────┐
                                        │ Store:       │  conversations, messages,
                                        │ state+timeline│  outcomes, per-shipment timeline
                                        └──────────────┘
```

**Flow, step by step**

1. **Ingest.** The orchestrator polls the TMS NDR feed (paginated, 50/page) — polling is the source of truth because the webhook drops events; a webhook, if received, only triggers an earlier poll. New NDRs are deduped by AWB + attempt so a re-polled event never starts a second conversation.
2. **Open.** For each new NDR, the agent sends an opener matched to the failure reason (unreachable / wrong address / refused / "not ordered") in the customer's likely language, with quick-reply style choices (reschedule, fix address, pay online, cancel).
3. **Converse.** Each customer message is classified deterministically (intent + entities: date/slot, address, pincode, landmark, prepaid, refusal, abuse, STOP) in English, Hinglish, Hindi and Tamil. Language is detected per message and replies follow the customer. Missing pieces are asked for one at a time; a corrected address is validated with the TMS pincode-serviceability endpoint before acceptance.
4. **Confirm.** Before any write, the agent confirms the structured outcome back ("Tomorrow, morning slot, to the corrected address — correct?"). Only a confirmed outcome is written.
5. **Write back.** The TMS client performs the mutation with an `Idempotency-Key` derived from AWB + outcome, under a client-side rate limiter, with retries/backoff on 5xx. If a write response is lost, the client **verifies state by reading back** before deciding to retry — so a succeeded-but-unacknowledged write is never duplicated (no double reschedules).
6. **Timeline.** Every event (NDR received, message in/out, outcome collected, write-back attempted/confirmed, reminder, takeover, opt-out) is appended to a per-shipment timeline shown in the ops console.
7. **Reminder & close.** No reply → exactly one reminder, then the conversation is handed to ops. Refusal/abuse → polite close + RTO confirmed in TMS. `STOP` → opt-out endpoint called, no further messages.
8. **Ops console.** Live list with filters (status, failure reason, language, brand), conversation view, human takeover (agent goes silent, human replies from the same thread), and metrics: contacted, resolved, rescued %, median time-to-resolve.

**Why deterministic, no LLM:** the outcome space is small and structured (slot / address / prepaid / refusal); a rule-based multilingual agent is testable, has zero per-message cost, cannot hallucinate a refund promise, and — critically — **PII (name, phone, address) never leaves the system** to a third-party model. Trade-off: less fluent small-talk; accepted, because correctness of the write-back is what's graded and what saves money.

**Eval hooks** (`/api/eval/...`, gated by `EVAL_HOOKS_ENABLED`) drive the exact same orchestrator path as the web chat — no separate test-only logic — and return only after any TMS write-back has finished.

## 2. Folder and file structure

```
Dellivery_NDR_Rescue/
├── Requirement/
│   ├── PRD.md                  # what to build, users, features
│   ├── Architecture.md         # this file
│   ├── Rules.md                # what to use / avoid, AI boundaries
│   ├── Phases.md               # build phases with done-when criteria
│   ├── Design.md               # colours, fonts, typography, layout
│   └── Memory.md               # progress log — updated regularly
├── docs/
│   └── discovery.md            # M1 discovery note (≤2 pages)
├── lib/
│   ├── agent.js                # multilingual conversation agent (intents, extraction, replies)
│   ├── tms.js                  # TMS client: retries, backoff, rate limit, pagination, idempotency
│   ├── store.js                # in-memory store: conversations, outcomes, timelines, metrics
│   └── handlers.js             # shared request handlers (chat, ops, eval) used by server + functions
├── api/
│   ├── eval/
│   │   ├── conversations.js            # POST /api/eval/conversations
│   │   └── conversations/[id]/messages.js  # POST /api/eval/conversations/{id}/messages
│   ├── chat.js                 # customer web-chat API
│   └── ops.js                  # ops console API (list, filters, takeover, metrics)
├── public/
│   └── index.html              # single-page UI: ops console + customer chat (white, professional)
├── server.js                   # local dev server (same handlers, no build step)
├── test/
│   └── agent.test.js           # node:test unit tests for the agent
├── scripts/
│   └── eval.js                 # G1 eval harness over sample conversations
├── vercel.json                 # Vercel routing / function config
├── package.json                # scripts: start, test — zero runtime dependencies
├── README.md                   # run, env vars, eval contract, checklist, trade-offs
└── .env.example                # TMS_API_BASE, TMS_API_KEY, EVAL_HOOKS_ENABLED, PORT
```

## 3. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | **Node.js 20, zero runtime dependencies** | Nothing to install, break, or audit; fast cold starts; every line understandable in the walkthrough |
| Hosting | **Vercel** serverless functions (`api/`) + static frontend (`public/`) | Live link in minutes, free tier, same handlers run locally via `server.js` |
| Frontend | Vanilla HTML/CSS/JS, single page | Clean white professional UI (see `Design.md`); no build step |
| Agent | Deterministic rule-based engine (`lib/agent.js`) | Multilingual, guardrailed, no LLM key, PII stays in-system, fully testable |
| Integration | TMS sandbox REST API (`lib/tms.js`) | Retries/backoff, rate limiting, pagination, `Idempotency-Key`, verify-after-write |
| State | In-memory store (`lib/store.js`) | Pilot scope; timeline + metrics derived from an append-only event log. Swap for Postgres/Redis in production without touching agent/handlers |
| Tests | `node:test` (`npm test`) + eval harness (`scripts/eval.js`) | Built-in runner, no test-framework dependency |
| Config | Environment variables only | No secrets in code or git; see `.env.example` |
