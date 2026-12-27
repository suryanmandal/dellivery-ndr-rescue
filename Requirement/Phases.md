# Phases — Dellivery NDR Rescue

Build order. Each phase ends in something demonstrable; later phases never rewrite earlier ones. Status is tracked in `Memory.md`.

---

## Phase 1 — Project setup & ops access (login)
**Goal:** A runnable skeleton with the professional white UI shell and gated ops access, so every later feature lands in a real app, not a script.
**Deliverables:** Repo + folder structure per `Architecture.md`; `package.json` (zero deps), `server.js` local server, `vercel.json`; `public/index.html` shell (shipment list / chat / timeline layout, white theme per `Design.md`); ops-console access gate (ops view separated from customer chat view); `.env.example`; Requirement docs.
**Done when:** `npm start` serves the UI locally, the same code deploys to Vercel, and customer vs ops views are clearly separated.

## Phase 2 — TMS integration client
**Goal:** A client that survives the sandbox as it actually behaves: 30 req/min, random 500s, pagination, lost write responses.
**Deliverables:** `lib/tms.js` — paginated NDR polling (50/page), client-side rate limiter, retries with exponential backoff + jitter on reads, `Idempotency-Key` on every mutation, verify-after-write reconciliation, pincode-serviceability and opt-out calls, PII-masked logging.
**Done when:** A full NDR poll completes without rate-limit errors, forced 500s are retried successfully, and replaying the same write never creates a duplicate in the TMS.

## Phase 3 — Conversation agent (multilingual)
**Goal:** The agent that actually rescues: right opener per failure reason, customer's language, structured outcome.
**Deliverables:** `lib/agent.js` — failure-reason openers; language detection + replies in English, Hinglish, Hindi, Tamil (incl. scripts); intent/entity extraction for slot (today..+3, no Sundays; morning/afternoon/evening), corrected address + pincode + landmark, prepaid switch, refusal, abuse, `STOP`; confirm-before-write; one-reminder logic; polite close. Customer web chat wired via `api/chat.js`.
**Done when:** Scripted conversations in all four languages reach a confirmed structured outcome, and refusal/abuse/STOP close correctly without false promises.

## Phase 4 — Write-back & timeline
**Goal:** Every confirmed outcome lands in the TMS exactly once, with a full audit trail.
**Deliverables:** Outcome → TMS mapping (re-attempt scheduled, address updated, prepaid link requested, RTO confirmed, opt-out); idempotent write path through `lib/tms.js`; append-only per-shipment timeline in `lib/store.js` covering NDR, messages, outcome, write attempts/confirmations, reminder, takeover.
**Done when:** Each outcome type is visible correctly in the TMS, a simulated lost write response produces no duplicate, and the timeline explains the shipment end-to-end.

## Phase 5 — Ops console dashboard
**Goal:** Replace the spreadsheet: the desk watches, filters, intervenes, and measures.
**Deliverables:** `api/ops.js` + console UI — live shipment list with filters (status, failure reason, language), conversation view, per-shipment timeline, human takeover (agent silenced, human replies in-thread), metrics header (contacted, resolved, rescued %, median time-to-resolve).
**Done when:** Fatima's desk can run the queue from the console alone and Ritu can read rescue performance off the metrics without asking engineering.

## Phase 6 — Safety & eval hooks
**Goal:** Guardrails proven, and the automated evaluation contract working exactly as specified.
**Deliverables:** PII masking verified in logs; no-refund/discount promise rules enforced and tested; `STOP` → opt-out endpoint; eval hooks behind `EVAL_HOOKS_ENABLED`: `POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages`, returning only after write-back completes, driving the same orchestrator as the web chat.
**Done when:** Eval-hook conversations in EN/Hinglish/Hindi/Tamil produce correct TMS state, including under a lost write response.

## Phase 7 — Eval harness, tests & deployment
**Goal:** Evidence it works, on a live link.
**Deliverables:** `scripts/eval.js` scoring outcome accuracy over the 300 sample conversations + ₹ cost per rescued shipment (G1); per-brand config for tone/actions/languages (G2); `test/agent.test.js` (`node:test`, `npm test`); production deployment on Vercel with env vars set; README finalised with live URL; `docs/discovery.md` (M1) and `Memory.md` brought up to date.
**Done when:** Tests pass, eval harness reports accuracy/cost, and mandatory items M1–M6 are verified working on the live deployment — not just locally.
