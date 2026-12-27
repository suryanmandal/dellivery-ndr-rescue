# Memory — Dellivery NDR Rescue

> **This file is the project's running memory and must be updated regularly during development** — at the end of every phase, after every significant fix, and before every deployment. If it isn't recorded here, the next person (or AI session) has to rediscover it. Keep entries short, dated, and factual: what changed, what was verified, what's still open.

## 1. What has been completed

All build phases completed on **2026-12-27** (pilot submission day); deployment in progress at time of writing.

| Phase | Status | Date | Notes |
|---|---|---|---|
| 1 — Setup & ops access | ✅ Completed | 2026-12-27 | Repo structure, zero-dependency Node 20, `server.js` + `vercel.json`, white professional UI shell, customer/ops views separated, Requirement docs written |
| 2 — TMS integration client | ✅ Completed | 2026-12-27 | `lib/tms.js`: paginated polling (50/page), rate limiter (≤30 req/min), backoff+jitter retries, `Idempotency-Key` writes, verify-after-write |
| 3 — Conversation agent | ✅ Completed | 2026-12-27 | `lib/agent.js`: reason-specific openers, EN/Hinglish/Hindi/Tamil incl. scripts, slot/address/landmark/prepaid extraction, confirm-before-write, one reminder, polite close |
| 4 — Write-back & timeline | ✅ Completed | 2026-12-27 | Outcome → TMS mapping (reschedule, address, prepaid, RTO, opt-out); append-only per-shipment timeline in `lib/store.js` |
| 5 — Ops console | ✅ Completed | 2026-12-27 | Live list + filters, conversation view, human takeover, metrics (contacted, resolved, rescued %, time-to-resolve) |
| 6 — Safety & eval hooks | ✅ Completed | 2026-12-27 | PII masking, no refund/discount promises, `STOP` opt-out; eval hooks exact per contract, gated by `EVAL_HOOKS_ENABLED` |
| 7 — Eval harness, tests, deployment | 🔄 In progress | 2026-12-27 | Eval harness (`scripts/eval.js`) and `node:test` suite written; **live deployment + final verification on the deployed URL in progress** — mandatory items count only when working live |

**Docs completed 2026-12-27:** `Requirement/` (PRD, Architecture, Rules, Phases, Design, Memory), `docs/discovery.md` (M1), `README.md`, `.env.example`.

**Key decisions (don't relitigate without updating Rules.md):** deterministic agent, no LLM key, PII never leaves the system; polling over webhook; idempotency + verify-after-write over blind retries; zero runtime dependencies; white professional UI.

**Still open:** confirm live URL in README, re-verify M1–M6 on the deployment, eval harness run: **300/300 = 100%**, ₹0.00/rescued; unit tests 13/13; live TMS sandbox flow verified end-to-end (Hinglish re-attempt written once, duplicate slot deduped).

## 2. Which file is currently being worked on

- **Currently:** deployment configuration + live verification (`vercel.json`, environment variables on Vercel, README live-URL line).
- **Last touched:** `Requirement/*`, `docs/discovery.md`, `README.md`, `.env.example` (2026-12-27).
- **Next:** paste live URL into README, run eval hooks against the deployment, log results below.

## How to update this file

1. When you start work, set **"Which file is currently being worked on"** to the file/area you're touching.
2. When a phase or fix lands, flip its status above, add the date, and one line on how it was verified (test run, live check, TMS state) — "done" without verification doesn't count.
3. Add a changelog row for every meaningful change. Never delete history; correct it with a new row.
4. Record decisions and dead ends, not just successes — especially anything about TMS behaviour, language edge cases, or idempotency.

## Changelog

| Date | Change | Verified by |
|---|---|---|
| 2026-12-27 | Requirement pack written (PRD, Architecture, Rules, Phases, Design, Memory) | Review against brief M1–M6/G1–G2/bonus |
| 2026-12-27 | `docs/discovery.md` (M1) written from client brief + kick-off facts | Cross-checked metrics/scope vs PRD |
| 2026-12-27 | Phases 1–6 built: TMS client, multilingual agent, write-back + timeline, ops console, safety, eval hooks | Local run + unit tests |
| 2026-12-27 | Eval harness + tests written; deployment started | `npm test` 13/13 |
| 2026-12-27 | Eval harness vs 300 sample conversations | **300/300 = 100%** outcome accuracy, ₹0.00/rescued |
| 2026-12-27 | Live TMS sandbox end-to-end: eval hook → Hinglish reply → re-attempt write-back | TMS status `REATTEMPT_SCHEDULED`, single timeline event, duplicate slot deduped |
