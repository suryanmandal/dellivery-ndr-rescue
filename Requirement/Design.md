# Design — Dellivery NDR Rescue

**Direction:** clean, professional, white-background product UI. It should look like a serious logistics operations tool a brand would trust — calm, scannable, zero decoration that doesn't carry information. The chat side borrows WhatsApp's familiarity (bubbles, ticks, quick replies) without copying its clutter.

## 1. Colour and theme

| Token | Value | Use |
|---|---|---|
| Background | `#FFFFFF` | Page and panels — white is the theme |
| Ink (primary text) | `#111827` | Headings, body text, numbers |
| Secondary text | `#6B7280` | Timestamps, labels, helper text |
| Dellivery green (accent) | `#0E7C5B` | Primary actions, active states, rescued/success, brand mark |
| WhatsApp green (sparing) | `#25D366` | Only inside the customer chat: send button, online/typing cues, quick-reply emphasis |
| Border | `#E5E7EB` | Card/panel borders, dividers, table rules — light grey, never heavy |
| Panel (soft grey) | `#F9FAFB` | Side panels, metric tiles, hover rows, chat backdrop tint |
| Warning | `#B45309` on `#FFFBEB` | Awaiting reply, reminder sent, unserviceable pincode |
| Danger | `#B91C1C` on `#FEF2F2` | RTO confirmed, abuse-closed, write-back failed |
| Info | `#1D4ED8` on `#EFF6FF` | In conversation, human takeover active |

Rules: white + ink carries 90% of the screen; green means "act / rescued", never decoration. Status is always colour **plus** a text label (never colour alone). No gradients, no dark mode in pilot, no drop shadows beyond a subtle `0 1px 2px rgba(17,24,39,.06)` on cards.

## 2. Fonts

- **Primary:** Inter (system fallback stack: `-apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`) — loaded without a build step; UI must look right even if the webfont fails.
- **Script coverage:** system fonts handle Devanagari (Hindi) and Tamil script in chat bubbles; never force Latin font on Indic text.
- **Numbers/metrics:** tabular figures (`font-variant-numeric: tabular-nums`) so metric tiles and AWBs don't jitter.
- **Mono:** `ui-monospace, SFMono-Regular, Menlo, monospace` for AWB, pincode, idempotency keys, timeline event codes.

## 3. Typography

| Style | Size / line-height | Weight | Use |
|---|---|---|---|
| Page title | 20px / 28px | 600 | "NDR Rescue — Ops Console" |
| Section heading | 15px / 22px | 600 | Panel titles, metric labels |
| Body | 14px / 21px | 400 | Chat text, list rows, timeline |
| Small / meta | 12.5px / 18px | 400–500 | Timestamps, status chips, helper text |
| Metric number | 26px / 32px | 700 | Contacted, resolved, rescued %, time-to-resolve |
| Button | 14px / 20px | 600 | Primary/secondary actions |

Sentence case everywhere (no ALL-CAPS shouting except tiny status chips). Max line length ~70ch in chat bubbles; generous whitespace over dense tables.

## 4. Layout

**Ops console (desktop-first, responsive down to tablet):** three columns on white —
- **Left — shipment list** (~320px): search + filters (status, failure reason, language), live rows with AWB, brand, reason chip, language, status, time since NDR. Selected row highlighted with green left border on `#F9FAFB`.
- **Centre — conversation:** WhatsApp-style thread (agent bubbles left on white/`#F9FAFB`, customer right in soft green tint), quick-reply chips, takeover banner + reply box when a human is in control.
- **Right — timeline & outcome** (~320px): structured outcome card (slot / address / prepaid / RTO), per-shipment event timeline, write-back status.
- **Top bar:** product name, metrics strip (contacted · resolved · rescued % · median resolve), environment/live indicator.

**Customer chat:** single centred column (max 480px), brand header, bubbles, quick-reply chips for slot/address/prepaid choices, large tap targets — it must work one-handed on a low-end phone.

**Components:** status chips (label + colour), metric tiles (soft grey panel, ink number, grey label), filter pills, timeline entries (dot + time + event), outcome card, toast for write-back success/failure, empty states with one clear next action.

**States:** loading skeletons (grey blocks, no spinners over content), awaiting-reply (amber), rescued (green), RTO/abuse-closed (red tint), opted-out (grey, locked thread), takeover (blue banner, agent muted), error (inline, plain language, retry action).

**Accessibility:** minimum 4.5:1 text contrast (ink/green on white pass), visible focus rings in `#0E7C5B`, 40px+ tap targets, full keyboard path through list → thread → actions, `aria-label`s on icon buttons and status chips, respects `prefers-reduced-motion`.
