'use strict';
/**
 * Safety layer (M6).
 * - PII is masked before anything is logged or shown outside the chat.
 * - No customer phone/address is ever sent to a third-party AI: the agent
 *   is deterministic and runs in-process. If an LLM is added later, every
 *   prompt must pass through maskForPrompt() first.
 * - Outgoing agent text is checked so it can never promise a refund,
 *   discount, or free delivery.
 */

function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 4) return '•••';
  return `${'•'.repeat(Math.max(0, s.length - 3))}${s.slice(-3)}`;
}

function maskText(text) {
  return String(text || '')
    .replace(/\b(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, '[phone masked]')
    .replace(/\b\d{12,}\b/g, '[number masked]');
}

function maskForPrompt(text) {
  // Stricter: also strip house/flat numbers and pincodes from prompts.
  return maskText(text)
    .replace(/\b(flat|house|plot|h\.?no\.?)\s*[a-z0-9/-]+/gi, '$1 [masked]')
    .replace(/\b\d{6}\b/g, '[pincode masked]');
}

const PROMISE_RE = /\b(we|i)('ll| will)?\s+(give|offer|provide|send you)\b[^.]{0,40}\b(refund|discount|free delivery|cashback)\b|\b\d{1,2}%\s*off\b/i;
function assertNoFalsePromise(text) {
  return !PROMISE_RE.test(String(text || ''));
}

function safeLog(event, detail) {
  // Structured, PII-masked operational log line.
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, detail: maskText(detail || '') }));
}

module.exports = { maskPhone, maskText, maskForPrompt, assertNoFalsePromise, safeLog };
