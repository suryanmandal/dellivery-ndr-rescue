'use strict';
/**
 * Dellivery TMS sandbox client (M2).
 *
 * The TMS is legacy and flaky: 30 req/min/key, paginated 50/page, random
 * 500s, and — critically — it can lose the response to a write that
 * actually succeeded. This client therefore provides:
 *   - client-side rate limiting (never exceeds 28 req/min/key),
 *   - retries with exponential backoff + jitter on 5xx / network errors,
 *   - 429 handling honouring Retry-After,
 *   - deterministic Idempotency-Key on every write (same logical write =>
 *     same key => TMS dedupes; no double reschedules),
 *   - verify-after-ambiguous-write: if a write's response is lost, read
 *     the shipment back and check whether it landed before retrying,
 *   - pre-write dedupe for re-attempts already on the timeline,
 *   - full pagination for the NDR feed.
 * API keys are never logged.
 */
const crypto = require('crypto');

const BASE = process.env.TMS_API_BASE || 'https://d2fx6o52qv8n2b.cloudfront.net';
const RATE_LIMIT = 28; // stay under the TMS limit of 30/min/key
const RATE_WINDOW_MS = 60000;

// Per-key request timestamps, shared across warm serverless invocations.
const buckets = globalThis.__tmsBuckets || (globalThis.__tmsBuckets = new Map());

async function rateLimit(key) {
  const id = crypto.createHash('sha256').update(String(key || 'anon')).digest('hex').slice(0, 12);
  let stamps = buckets.get(id) || [];
  for (;;) {
    const now = Date.now();
    stamps = stamps.filter((t) => now - t < RATE_WINDOW_MS);
    if (stamps.length < RATE_LIMIT) break;
    const wait = RATE_WINDOW_MS - (now - stamps[0]) + 50;
    await sleep(Math.min(wait, 5000));
  }
  stamps.push(Date.now());
  buckets.set(id, stamps);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function idempotencyKey(awb, action, payload) {
  const canonical = JSON.stringify(payload, Object.keys(payload || {}).sort());
  return crypto.createHash('sha256').update(`${awb}|${action}|${canonical}`).digest('hex');
}

class TmsError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

class TmsClient {
  constructor(apiKey, base = BASE) {
    this.apiKey = apiKey;
    this.base = base.replace(/\/$/, '');
  }

  async request(method, path, { body, idemKey, retries = 4 } = {}) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      await rateLimit(this.apiKey);
      try {
        const res = await fetch(`${this.base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
            ...(idemKey ? { 'Idempotency-Key': idemKey } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(8000),
        });
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
        if (res.ok) return data;
        if (res.status === 429) {
          const retryAfter = Number(res.headers.get('retry-after')) || 2;
          lastErr = new TmsError('TMS rate limited (429)', 429);
          if (attempt < retries) { await sleep(Math.min(retryAfter * 1000, 8000)); continue; }
          throw lastErr;
        }
        if (res.status >= 500) {
          lastErr = new TmsError(`TMS ${res.status}: ${summarise(data)}`, res.status);
          if (attempt < retries) { await sleep(backoff(attempt)); continue; }
          throw lastErr;
        }
        // 4xx: caller error, do not retry.
        throw new TmsError(`TMS ${res.status}: ${summarise(data)}`, res.status);
      } catch (e) {
        if (e instanceof TmsError && e.status && e.status < 500 && e.status !== 429) throw e;
        lastErr = e instanceof TmsError ? e : new TmsError(`Network error calling TMS: ${e.message}`, 0);
        if (attempt < retries) { await sleep(backoff(attempt)); continue; }
        throw lastErr;
      }
    }
    throw lastErr;
  }

  // --- Reads -------------------------------------------------------------
  async listNdr({ status = 'open', page = 1, perPage = 50, awb } = {}) {
    const q = new URLSearchParams();
    if (awb) q.set('awb', awb);
    else { q.set('status', status); q.set('page', String(page)); q.set('per_page', String(perPage)); }
    return this.request('GET', `/v1/ndr?${q.toString()}`);
  }

  /** Walk every page of the NDR feed (webhook drops events, so we poll). */
  async listAllNdr(status = 'open', maxPages = 40) {
    const all = [];
    let page = 1;
    for (; page <= maxPages; page += 1) {
      const data = await this.listNdr({ status, page, perPage: 50 });
      const items = extractList(data);
      all.push(...items);
      const next = data && (data.next_page ?? data.nextPage);
      if (!next || items.length === 0) break;
    }
    return { items: all, pagesFetched: page };
  }

  async getShipment(awb) {
    return this.request('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
  }

  async getNdrByAwb(awb) {
    const data = await this.listNdr({ awb });
    const items = extractList(data);
    const found = items.find((i) => i && (i.awb === awb)) || items[0] || (data && data.awb ? data : null);
    return found || null;
  }

  async pincodeServiceable(pincode) {
    const data = await this.request('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`, { retries: 2 });
    if (!data || typeof data !== 'object') return { serviceable: true };
    if (typeof data.serviceable === 'boolean') return data;
    if (typeof data.is_serviceable === 'boolean') return { serviceable: data.is_serviceable, ...data };
    if (typeof data.served === 'boolean') return { serviceable: data.served, ...data };
    return { serviceable: true, ...data };
  }

  // --- Writes (idempotent + verify-after-ambiguous-failure) --------------
  async write(awb, action, path, body, verifyMarkers) {
    const idemKey = idempotencyKey(awb, action, body);
    try {
      const data = await this.request('POST', path, { body, idemKey });
      return { ok: true, data, idempotencyKey: idemKey };
    } catch (e) {
      // Response may have been lost after the write succeeded. Read the
      // shipment back; if the outcome is already there, treat as success
      // instead of writing again (this is what prevents double-booking).
      if (!e.status || e.status >= 500 || e.status === 429) {
        try {
          const shipment = await this.getShipment(awb);
          if (shipment && verifyMarkers && verifyMarkers(shipment)) {
            return { ok: true, verifiedAfterLostResponse: true, idempotencyKey: idemKey };
          }
        } catch { /* verification read failed too; surface original error */ }
      }
      throw e;
    }
  }

  async reattempt(awb, date, slot, note) {
    // Pre-write dedupe: same date+slot already on the timeline => no-op.
    try {
      const shipment = await this.getShipment(awb);
      if (shipment && timelineHas(shipment, [date, slot], /reattempt|re-attempt|reschedul/i)) {
        return { ok: true, deduped: true };
      }
    } catch { /* read is best-effort; idempotency key still protects us */ }
    return this.write(awb, 'reattempt', `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      { date, slot, note: note || '' },
      (s) => timelineHas(s, [date, slot], /reattempt|re-attempt|reschedul/i));
  }

  async updateAddress(awb, { line1, landmark, city, pincode }) {
    return this.write(awb, 'address', `/v1/shipments/${encodeURIComponent(awb)}/address`,
      { line1, landmark: landmark || '', city: city || '', pincode },
      (s) => JSON.stringify(s).includes(String(pincode)));
  }

  async prepaid(awb) {
    return this.write(awb, 'payment-mode', `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      { mode: 'prepaid' },
      (s) => /prepaid/i.test(JSON.stringify(s)));
  }

  async rto(awb, reason) {
    return this.write(awb, 'rto', `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      { reason: reason || 'Customer refused' },
      (s) => /\brto\b|return/i.test(JSON.stringify(s)));
  }

  async optOut(awb) {
    return this.write(awb, 'opt-out', `/v1/shipments/${encodeURIComponent(awb)}/opt-out`, {},
      (s) => /opt.?out/i.test(JSON.stringify(s)));
  }
}

function backoff(attempt) {
  return Math.min(150 * 2 ** attempt, 1500) + Math.floor(Math.random() * 120);
}
function summarise(data) {
  if (!data) return 'empty response';
  const s = typeof data === 'string' ? data : JSON.stringify(data);
  return s.slice(0, 200);
}
function extractList(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const k of ['data', 'items', 'results', 'ndr', 'events', 'records']) {
    if (Array.isArray(data[k])) return data[k];
  }
  return data.awb ? [data] : [];
}
function timelineHas(shipment, needles, typeRe) {
  const blob = JSON.stringify(shipment);
  if (!needles.every((n) => blob.includes(String(n)))) return false;
  return typeRe ? typeRe.test(blob) : true;
}

module.exports = { TmsClient, TmsError, idempotencyKey, extractList };
