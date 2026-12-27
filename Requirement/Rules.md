# Rules — Dellivery NDR Rescue

Rules for anyone (human or AI) working on this codebase. If a change breaks a rule here, the change is wrong until this file is updated deliberately.

## 1. What to use

- **Node.js 20 built-ins only** at runtime (`http`, `fetch`, `node:test`, `crypto`). Zero runtime dependencies in `package.json`.
- **One shared handler layer** (`lib/handlers.js`) for local server and Vercel functions — behaviour must be identical locally, on the live link, and under the eval hooks.
- **Polling as source of truth** for NDR ingestion (paginated, 50/page); webhook only as a trigger to poll sooner.
- **`Idempotency-Key`** on every TMS mutation, derived deterministically from AWB + outcome, so retries are safe.
- **Verify-after-write:** after any write whose response is lost or ambiguous, read the shipment back from the TMS and reconcile before retrying.
- **Structured outcomes only:** slot, corrected address + pincode, landmark, prepaid switch, refusal/RTO, opt-out. Free text is input, never the stored result.
- **Confirm before writing:** the customer confirms the outcome in chat; only then does the TMS write happen.
- **Customer's language:** detect per message (English / Hinglish / Hindi / Tamil, incl. Devanagari/Tamil script) and reply in it.
- **Environment variables** for all config/secrets (`TMS_API_BASE`, `TMS_API_KEY`, `EVAL_HOOKS_ENABLED`, `PORT`). `.env.example` documents them; real keys never enter git.
- **Append-only timeline:** every event per shipment is logged; metrics are derived from the log, not hand-maintained counters.
- **Masked PII in logs:** phone/address/name are masked before anything is logged or shown outside the ops console.

## 2. What to avoid

### Libraries & stack
- **No runtime libraries** (no Express, no SDKs, no LLM client). If it isn't in Node 20 core, it doesn't ship in the pilot.
- No build step, no framework, no CSS library — vanilla JS/CSS keeps the live link identical to the repo.
- No database in the pilot; in-memory store behind `lib/store.js` only, so it can be swapped later without touching callers.

### Error handling (TMS is flaky by design)
- **Never** fire TMS requests without the rate limiter (sandbox limit: 30 req/min) — queue, don't burst.
- **Never** retry a mutation blindly. Retry reads freely with exponential backoff + jitter; for writes, reuse the same `Idempotency-Key` and verify-after-write first. A lost response ≠ a failed write.
- **Never** assume one page: always follow pagination until exhausted.
- **Never** let a TMS 500 crash a conversation: degrade to "we'll confirm shortly", keep the timeline entry, let ops see it.
- **Never** swallow errors silently: log (PII-masked), record on the timeline, surface in ops console.

### AI / agent boundaries (hard rules)
- **Never promise refunds, discounts, free delivery, compensation, or delivery guarantees.** The agent cannot authorise money. Payment links are sent by the TMS, not invented by the agent.
- **`STOP` = opt out immediately:** call the TMS opt-out endpoint, send nothing further, mark the conversation closed.
- **No PII to third-party AI:** no phone numbers, addresses or names leave this system; there is no external LLM call at all in the pilot. PII is masked in logs and prompts.
- **Close politely on abuse or firm refusal:** one courteous closing message, RTO confirmed if refused, no arguing, no repeated persuasion.
- **One reminder only** if there's no reply; then hand to ops. No spam loops.
- **Re-attempt dates:** today to +3 days only, **no Sundays**. Slots: **morning / afternoon / evening** only. Anything else is re-asked, not accepted.
- **Address changes** require a serviceable pincode (TMS pincode check) before acceptance; unserviceable → explain and offer alternatives, don't write it.
- **Don't invent shipment facts:** brand, amount, address, and status come from the TMS record only.
- **Human takeover wins:** once ops takes over, the agent stays silent in that thread.
- **Eval hooks stay exact:** paths, request/response shapes, and "return only after write-back finishes" are a fixed contract; gated by `EVAL_HOOKS_ENABLED`, never changed casually.

### Process
- Update `Requirement/Memory.md` as work completes — it is the running record, not an afterthought.
- Public repo, no secrets committed, README kept truthful (live URL, how to run, known limits).
