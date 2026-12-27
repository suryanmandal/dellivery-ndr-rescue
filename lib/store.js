'use strict';
/**
 * Conversation store + per-shipment timeline (M4) + ops metrics (M5).
 *
 * In-memory by design for the pilot: the TMS is the system of record for
 * outcomes, this store holds live conversation state. Conversation ids
 * carry an encoded context (awb + TMS key + reason) so an eval
 * conversation can be reconstructed even if a serverless instance is
 * recycled between turns; the in-memory map is the fast path.
 */
const crypto = require('crypto');
const { maskPhone } = require('./safety');

const store = globalThis.__ndrStore || (globalThis.__ndrStore = { conversations: new Map(), seeded: false });

function encodeId(ctx) {
  const payload = Buffer.from(JSON.stringify(ctx), 'utf8').toString('base64url');
  return `conv_${payload}`;
}
function decodeId(id) {
  try {
    if (!id || !id.startsWith('conv_')) return null;
    return JSON.parse(Buffer.from(id.slice(5), 'base64url').toString('utf8'));
  } catch { return null; }
}

function createConversation(ctx) {
  const id = ctx.id || encodeId({
    awb: ctx.awb, k: ctx.tmsKey || null, r: ctx.reason, b: ctx.brand,
    n: ctx.customerName, c: ctx.city, l: ctx.lang,
  });
  const existing = store.conversations.get(id);
  if (existing) return existing;
  const conv = {
    id,
    awb: ctx.awb,
    ndrId: ctx.ndrId || null,
    brand: ctx.brand || 'Dellivery',
    reason: ctx.reason || 'CUSTOMER_NOT_REACHABLE',
    customerName: ctx.customerName || 'Customer',
    phone: ctx.phone || '',
    city: ctx.city || '',
    pincode: ctx.pincode || '',
    codAmount: ctx.codAmount || null,
    lang: ctx.lang || 'en',
    tmsKey: ctx.tmsKey || null,
    demo: Boolean(ctx.demo),
    status: ctx.status || 'queued', // queued|contacted|resolved|opted_out|closed_abuse|human
    outcome: null,
    pending: null,
    pendingOps: null,
    optedOut: false,
    reminded: false,
    humanTakeover: false,
    customerReplied: false,
    messages: [], // {from: agent|customer|human|system, text, at}
    timeline: [], // {type, detail, at}
    createdAt: ctx.createdAt || Date.now(),
    contactedAt: null,
    resolvedAt: null,
  };
  store.conversations.set(id, conv);
  addEvent(conv, 'ndr_received', `NDR ${conv.reason} for ${conv.brand} shipment ${conv.awb}`);
  return conv;
}

function getConversation(id) {
  const hit = store.conversations.get(id);
  if (hit) return hit;
  const ctx = decodeId(id);
  if (!ctx || !ctx.awb) return null;
  // Reconstruct after instance recycle; outcome safety comes from
  // idempotent TMS write-backs + reason-based confirmation inference.
  const conv = createConversation({
    id, awb: ctx.awb, tmsKey: ctx.k, reason: ctx.r, brand: ctx.b,
    customerName: ctx.n, city: ctx.c, lang: ctx.l, status: 'contacted',
  });
  conv.contactedAt = Date.now();
  return conv;
}

function addEvent(conv, type, detail) {
  conv.timeline.push({ type, detail, at: new Date().toISOString() });
}
function addMessage(conv, from, text) {
  conv.messages.push({ from, text, at: new Date().toISOString() });
  if (from === 'customer') conv.customerReplied = true;
}

function publicView(conv) {
  return {
    id: conv.id,
    awb: conv.awb,
    ndrId: conv.ndrId,
    brand: conv.brand,
    reason: conv.reason,
    customerName: conv.customerName,
    phoneMasked: conv.phone ? maskPhone(conv.phone) : '',
    city: conv.city,
    pincode: conv.pincode,
    codAmount: conv.codAmount,
    lang: conv.lang,
    demo: conv.demo,
    status: conv.status,
    outcome: conv.outcome,
    pendingOps: conv.pendingOps,
    humanTakeover: conv.humanTakeover,
    reminded: conv.reminded,
    customerReplied: conv.customerReplied,
    messages: conv.messages,
    timeline: conv.timeline,
    createdAt: conv.createdAt,
    contactedAt: conv.contactedAt,
    resolvedAt: conv.resolvedAt,
  };
}

function metrics() {
  const convs = [...store.conversations.values()];
  const contacted = convs.filter((c) => c.contactedAt || c.messages.some((m) => m.from === 'agent'));
  const resolved = convs.filter((c) => c.outcome && c.outcome.action);
  const rescued = resolved.filter((c) => ['reattempt', 'address_update', 'prepaid'].includes(c.outcome.action));
  const durations = resolved
    .filter((c) => c.contactedAt && c.resolvedAt)
    .map((c) => (c.resolvedAt - c.contactedAt) / 60000)
    .sort((a, b) => a - b);
  const median = durations.length ? durations[Math.floor(durations.length / 2)] : null;
  return {
    total: convs.length,
    contacted: contacted.length,
    resolved: resolved.length,
    rescued: rescued.length,
    rescuedPct: contacted.length ? Math.round((rescued.length / contacted.length) * 100) : 0,
    rto: resolved.filter((c) => c.outcome.action === 'rto').length,
    optedOut: convs.filter((c) => c.outcome && c.outcome.action === 'opt_out').length,
    awaitingReply: contacted.filter((c) => !c.customerReplied && !c.outcome).length,
    medianResolveMinutes: median === null ? null : Math.round(median * 10) / 10,
    // Deterministic agent: no per-message AI cost. Infra-only, ~Rs 0.
    costPerRescuedInr: 0,
    estimatedRtoSavingInr: rescued.length * 175, // midpoint of Rs 150-200/RTO
  };
}

// ---------------------------------------------------------------------------
// Demo seed so the ops console is alive before a TMS key is connected.
// Synthetic data only; phones are masked in every view.
// ---------------------------------------------------------------------------
function seedDemo() {
  if (store.seeded) return;
  store.seeded = true;
  const now = Date.now();
  const demo = [
    { awb: 'DLVDEMO100001', brand: 'Wakefit', reason: 'CUSTOMER_NOT_REACHABLE', customerName: 'Kavya Sharma', city: 'Mumbai', pincode: '400013', codAmount: 399, lang: 'hinglish', status: 'resolved', outcome: { action: 'reattempt', date: '2026-12-28', slot: 'morning' }, mins: 42,
      msgs: [['agent', 'Namaste Kavya, Dellivery se bol rahe hain, aapke Wakefit order ke baare mein. Aaj delivery try ki lekin aapse contact nahi ho paya. Kya hum dobara aayein? Din aur time bata dijiye — jaise "kal subah".'], ['customer', 'Sorry phone band tha. kal subah bhej do'], ['agent', 'Ho gaya — maine kal (subah) ko dobara delivery schedule kar di hai. Kya ye sahi hai?'], ['customer', 'Haan sahi hai']] },
    { awb: 'DLVDEMO100002', brand: 'boAt', reason: 'ADDRESS_ISSUE', customerName: 'Karthik Pillai', city: 'Chennai', pincode: '600020', codAmount: 649, lang: 'ta', status: 'resolved', outcome: { action: 'address_update', line1: 'Flat 302, Shanti Apartments, Sector 21', landmark: 'Reliance Fresh', pincode: '600020' }, mins: 18,
      msgs: [['agent', 'வணக்கம் Karthik, Dellivery-யில் இருந்து உங்கள் boAt ஆர்டர் பற்றி பேசுகிறோம். கூரியருக்கு முகவரி கிடைக்கவில்லை. சரியான முகவரியை அனுப்புங்கள்.'], ['customer', 'முகவரி தவறு. Flat 302, Shanti Apartments, Sector 21, Reliance Fresh அருகில், பின்கோடு 600020'], ['agent', 'முடிந்தது — முகவரியைப் புதுப்பித்துள்ளேன். இது சரியா?'], ['customer', 'ஆம், சரி']] },
    { awb: 'DLVDEMO100003', brand: 'Plum', reason: 'COD_NOT_READY', customerName: 'Sneha Yadav', city: 'Delhi', pincode: '110033', codAmount: 749, lang: 'hi', status: 'resolved', outcome: { action: 'prepaid' }, mins: 9,
      msgs: [['agent', 'नमस्ते Sneha, Dellivery से बोल रहे हैं, आपके Plum ऑर्डर के बारे में। नकद तैयार नहीं था। आप ऑनलाइन भुगतान कर सकते हैं — क्या मैं ऑर्डर प्रीपेड करके भुगतान लिंक भेज दूँ?'], ['customer', 'नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?'], ['agent', 'हो गया — ऑर्डर प्रीपेड कर दिया है। भुगतान लिंक जल्द आएगा। क्या यह सही है?']] },
    { awb: 'DLVDEMO100004', brand: 'Bewakoof', reason: 'CUSTOMER_REFUSED', customerName: 'Rohan Mehta', city: 'Bengaluru', pincode: '560038', codAmount: 899, lang: 'en', status: 'resolved', outcome: { action: 'rto' }, mins: 25,
      msgs: [['agent', "Hi Rohan, this is Dellivery about your Bewakoof order. The courier noted you refused the parcel. Was that a mistake, or should we return it?"], ['customer', 'I never ordered this. Cancel it.'], ['agent', 'Understood. Just to confirm — should I cancel this delivery and return the parcel to the brand?'], ['customer', 'Yes, correct'], ['agent', 'Done — I\'ve marked this parcel for return to the brand.']] },
    { awb: 'DLVDEMO100005', brand: 'Mamaearth', reason: 'FUTURE_DELIVERY_REQUESTED', customerName: 'Ananya Iyer', city: 'Pune', pincode: '411021', codAmount: 549, lang: 'en', status: 'contacted', outcome: null, mins: null,
      msgs: [['agent', 'Hi Ananya, this is Dellivery about your Mamaearth order. You asked us to deliver later — which day and time suits you? Morning, afternoon or evening, within the next 3 days.']] },
    { awb: 'DLVDEMO100006', brand: 'Noise', reason: 'CUSTOMER_NOT_REACHABLE', customerName: 'Vikram Singh', city: 'Lucknow', pincode: '226010', codAmount: 1299, lang: 'hinglish', status: 'contacted', outcome: null, mins: null,
      msgs: [['agent', 'Namaste Vikram, Dellivery se bol rahe hain, aapke Noise order ke baare mein. Aaj delivery try ki lekin aapse contact nahi ho paya. Kya hum dobara aayein?']] },
    { awb: 'DLVDEMO100007', brand: 'Sugar Cosmetics', reason: 'ADDRESS_ISSUE', customerName: 'Priya Nair', city: 'Kochi', pincode: '682001', codAmount: 459, lang: 'en', status: 'queued', outcome: null, mins: null, msgs: [] },
    { awb: 'DLVDEMO100008', brand: 'Wakefit', reason: 'COD_NOT_READY', customerName: 'Arjun Patel', city: 'Ahmedabad', pincode: '380015', codAmount: 2199, lang: 'en', status: 'queued', outcome: null, mins: null, msgs: [] },
  ];
  demo.forEach((d, i) => {
    const conv = createConversation({
      id: `demo_${i + 1}_${crypto.randomBytes(3).toString('hex')}`,
      awb: d.awb, brand: d.brand, reason: d.reason, customerName: d.customerName,
      phone: `98${String(10000000 + i * 137913).slice(0, 8)}`, city: d.city,
      pincode: d.pincode, codAmount: d.codAmount, lang: d.lang, demo: true,
      status: d.status, createdAt: now - (180 - i * 17) * 60000,
    });
    if (d.msgs.length) conv.contactedAt = conv.createdAt + 4 * 60000;
    for (const [from, text] of d.msgs) addMessage(conv, from, text);
    if (d.outcome) {
      conv.outcome = d.outcome;
      conv.resolvedAt = conv.contactedAt + (d.mins || 15) * 60000;
      addEvent(conv, 'tms_write', `Outcome written to TMS: ${d.outcome.action}`);
      addEvent(conv, 'outcome', `Resolved: ${d.outcome.action}`);
    } else if (d.msgs.length) {
      addEvent(conv, 'message_sent', 'Opening message sent on WhatsApp-style chat');
    }
  });
}

module.exports = { store, createConversation, getConversation, addEvent, addMessage, publicView, metrics, seedDemo };
