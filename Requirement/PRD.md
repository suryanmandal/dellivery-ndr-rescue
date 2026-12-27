# PRD — Dellivery NDR Rescue

**Product:** AI agent that rescues failed cash-on-delivery (COD) deliveries over a WhatsApp-style chat, in the customer's language, and writes the outcome back to the transport management system (TMS).
**Context:** Dellivery ships for 2,000 D2C brands. ~18% of COD orders fail on the first attempt (customer unreachable, wrong address, "not ordered", refused). Every failure that becomes a return-to-origin (RTO) costs the brand ₹150–200. Today a 40-person desk in Gurugram calls customers from a spreadsheet, reaches ~35%, usually too late to save the shipment.
**Owner / role:** Forward Deployed Engineer, 5-day pilot. **Date:** 2026-12-27.

---

## 1. What to build

An end-to-end rescue loop that replaces manual calling for first-attempt NDRs (non-delivery reports):

1. **Ingest** NDR events from the TMS (polling as the source of truth; webhook as a hint only — it drops events).
2. **Reach the customer** within minutes on a WhatsApp-style web chat, opening with a message specific to the failure reason, in English / Hinglish / Hindi / Tamil.
3. **Fix the actual problem** in conversation: pick a re-attempt slot, correct the address (with pincode serviceability check) and add a landmark, switch COD → prepaid, or confirm refusal / RTO.
4. **Confirm back** to the customer what will happen next, in their language.
5. **Write back to the TMS** idempotently (re-attempt scheduled, address updated, prepaid link requested, RTO confirmed, opt-out) and keep a per-shipment timeline of every event.
6. **Ops console** so the NDR desk can watch live conversations, take over any chat, and see rescue metrics — instead of a spreadsheet.

The agent is **deterministic and rule-based** (no LLM API key required): intent + slot/address extraction in four languages, strict guardrails, predictable behaviour under evaluation. PII never leaves the system.

**One-line success definition:** a failed delivery becomes a scheduled re-attempt (or a clean, confirmed RTO) without a human phone call, with the TMS updated exactly once.

## 2. Targeted users

| User | Who they are | What they need from this product |
|---|---|---|
| **Customers** | COD buyers across India; speak English, Hinglish, Hindi or Tamil; many are busy, suspicious of spam, some abusive | A short chat in their language that fixes delivery in <2 minutes; no app install; clear confirmation; STOP to opt out |
| **NDR desk (Fatima, desk lead + 40 agents, Gurugram)** | Today: call from a spreadsheet, reach ~35%, mostly too late | Live queue instead of a sheet; only handle exceptions via human takeover; see every conversation and timeline |
| **Ops head (Ritu)** | Owns RTO rate and brand SLAs | Proof it works: RTO rate, re-attempt success, rescue %, time-to-resolve; no double-booked re-attempts, no false promises |
| **D2C brands (2,000)** | Pay ₹150–200 per RTO; Dellivery's clients | Fewer returns, faster COD collection (prepaid switch), per-brand tone/actions/languages later |
| **Couriers / delivery partners** | Re-attempt the delivery | Correct address + landmark + a slot the customer actually chose; fewer wasted trips |
| **Evaluators / TMS** | Automated tests drive the eval hooks and check TMS state | Exact hook contract, correct + idempotent write-backs even when a write response is lost |

## 3. Features

### Mandatory (M1–M6)

| ID | Feature | Acceptance |
|---|---|---|
| **M1** | Discovery note (`docs/discovery.md`, ≤2 pages) | Users, today's process, success metrics, scope/non-scope, risks |
| **M2** | TMS integration client | Retries with exponential backoff + jitter, client-side rate limiting (≤30 req/min), pagination (50/page), idempotent write-backs via `Idempotency-Key` (no double reschedules) |
| **M3** | Conversation agent | Right opener per failure reason; replies in customer's language (EN/Hinglish/Hindi/Tamil); collects structured outcome — new slot, corrected address + pincode check, landmark, switch to prepaid; confirms it back; one reminder if no reply; closes politely on refusal/abuse |
| **M4** | Write-back + timeline | Outcomes update TMS (re-attempt scheduled, address updated, RTO confirmed); per-shipment timeline of every event |
| **M5** | Ops console | Live list with filters, conversation view, human takeover, metrics (contacted, resolved, rescued %, time to resolve) |
| **M6** | Safety | PII masked in prompts/logs; never promises refunds/discounts; `STOP` opts the customer out |

### Good to have

| ID | Feature |
|---|---|
| **G1** | Eval harness over the 300 sample conversations (outcome accuracy) + ₹ cost per rescued shipment |
| **G2** | Per-brand config: tone, allowed actions, languages |

### Bonus

- Pincode serviceability check before accepting a corrected address.
- Replies in Hindi (Devanagari) and Tamil script, not just transliteration.
- Outbound voice call for no-reply customers — *designed for, not shipped in pilot* (see non-scope).

### Out of scope (pilot)

Real WhatsApp Business API onboarding, voice calling, refund/discount handling, courier app changes, brand billing, multi-tenant auth/SSO, and any change to how first attempts are routed. Rationale in `docs/discovery.md`.

## 4. Success metrics

| Metric | Today (baseline) | Pilot target |
|---|---|---|
| RTO rate (of NDRs) | 31% | **< 24%** |
| Re-attempt success rate | — (untracked per slot) | **> 70%** |
| Median time NDR → resolved | Hours (next-day calls) | **< 2 hours** |
| Time NDR → first customer contact | Hours | **< 30 minutes** |
| Customer contact rate | ~35% reached by phone | > 80% messaged, tracked replies |
| Double reschedules / duplicate write-backs | n/a | **0** (idempotency) |
| Cost per rescued shipment | Desk call cost | Reported in ₹ (G1), target ≪ ₹150 RTO cost |

## 5. Constraints

- TMS sandbox: 30 requests/minute, random 500s, paginated reads, webhook drops events → polling + retries + idempotency are mandatory, not polish.
- Eval hooks are a fixed contract (see `README.md`); tests may lose the response to a write that succeeded — verify-after-write, never blindly retry a mutation.
- No LLM key may be assumed; the agent must work deterministically and keep PII inside the system.
- Live link is what gets marked: mandatory items count only if they work on the deployment.
