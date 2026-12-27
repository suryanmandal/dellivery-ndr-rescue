# Discovery Note — Dellivery NDR Rescue (M1)

**Problem in one line:** ~18% of COD orders fail first delivery; 31% of those become RTOs at ₹150–200 each, because rescue today is a 40-person desk in Gurugram phoning from a spreadsheet, reaching ~35% of customers, usually after the shipment is already heading back.

## Users

- **Customers** who missed a COD delivery — unreachable, wrong address, "not ordered", or refused. They speak English, Hinglish, Hindi or Tamil; they're busy, wary of spam calls, and a minority are abusive or off-topic (visible in the 300 sample conversations). They will tap a chat reply; they won't install an app or wait on hold.
- **Ritu, ops head** — owns RTO rate and brand SLAs. Needs proof: rescue rate, no double-booked re-attempts, no promises the company can't keep.
- **Fatima, NDR desk lead, + 40 agents** — today's process *is* them. They need the queue to shrink to exceptions only, with human takeover when the agent shouldn't continue.
- **2,000 D2C brands** — pay for every RTO; want fewer returns and faster COD→prepaid conversion.
- **Couriers** — need a corrected address, a landmark, and a slot the customer actually chose, or the re-attempt fails the same way.

## Today's process

NDR lands in the TMS → exported to a spreadsheet → agents call down the list during desk hours → most numbers unanswered, switched off, or answered too late → shipment RTOs by default. There is no per-shipment timeline, no structured outcome (free-text notes), no language matching, and no measurement of which re-attempt slots actually succeed. Contact happens hours after failure; the customer's intent to accept the parcel decays by the hour.

## What we learned about the systems (pilot pack + TMS sandbox)

- The TMS NDR feed is **paginated (50/page)** and the **webhook drops events** → polling must be the source of truth, webhook only a hint.
- Sandbox limits: **30 requests/minute, random 500s** → client-side rate limiting, retries with backoff, and pagination handling are core, not polish.
- Writes support an **`Idempotency-Key`** header that dedupes → every mutation carries a deterministic key; a lost response to a successful write must be reconciled by reading back, never by blind retry (that is how double reschedules happen).
- Useful endpoints exist: **pincode serviceability check**, **opt-out** (for `STOP`), and the **TMS itself sends the prepaid payment link** — the agent requests it, never invents payment details.
- Sample data: 2,000 NDR events; 300 conversations across EN/Hinglish/Hindi/Tamil, including abusive and off-topic turns the agent must absorb politely.

## Success metrics

| Metric | Baseline | Pilot target |
|---|---|---|
| RTO rate (of NDRs) | 31% | **< 24%** |
| Re-attempt success | untracked | **> 70%** |
| NDR → first contact | hours | **< 30 min** |
| Median NDR → resolved | hours/next day | **< 2 h** |
| Contact rate | ~35% by phone | > 80% messaged; reply rate tracked |
| Duplicate write-backs | n/a | **0** |
| Cost per rescued shipment | desk-call cost | measured in ₹, ≪ ₹150 RTO cost |

## Scope

**In:** NDR polling + dedupe; WhatsApp-style web chat; reason-specific openers; multilingual agent (EN/Hinglish/Hindi/Tamil incl. scripts) collecting slot (today..+3, no Sundays; morning/afternoon/evening), corrected address with pincode check + landmark, prepaid switch, refusal; confirm-before-write; one reminder, then ops; idempotent TMS write-back + per-shipment timeline; ops console with filters, takeover, metrics; PII masking, no refund/discount promises, `STOP` opt-out; eval hooks + harness.

**Out (deliberately):** real WhatsApp Business API onboarding (template approval alone eats the pilot), outbound voice calls (bonus; design leaves room), refunds/discounts (agent must never promise them), courier-app changes, brand billing/SSO, changing first-attempt routing. Each is a week-2+ conversation once rescue rate is proven.

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| TMS flaky / rate-limited / lost write responses | Rate limiter, backoff+jitter, `Idempotency-Key`, verify-after-write; conversation degrades gracefully, timeline records everything |
| Double-booked re-attempts | Deterministic idempotency keys + dedupe by AWB/attempt; zero-duplicate is a tracked metric |
| PII / legal exposure | PII masked in logs; no customer data sent to any third-party AI (deterministic agent, no LLM key); `STOP` → opt-out endpoint, immediate silence |
| Abusive / off-topic customers | One polite close, RTO confirmed on refusal, no argument loops; takeover available |
| Wrong/unserviceable pincodes | Serviceability check before accepting an address; explain + offer slot/prepaid instead |
| No-reply customers | Exactly one reminder, then ops queue — no spam; voice call is the scoped-out next lever |
| False promises (refund/discount) | Hard agent boundary, tested; payment link only via TMS |
| Webhook drops NDRs | Polling is source of truth; webhook only accelerates a poll |

**Week-1 rollout would measure:** rescue % and RTO rate vs a holdout, reply rate by language/reason, slot-wise re-attempt success, time-to-contact/resolve, takeover rate and reasons, opt-out rate, and ₹ cost per rescued shipment — reviewed daily with Ritu and Fatima before widening beyond the pilot brands.
