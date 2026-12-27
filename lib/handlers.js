'use strict';
/**
 * HTTP handlers shared by the local server (server.js) and the Vercel
 * serverless functions (api/*). Each handler takes a plain object and
 * returns { status, json } so both transports behave identically.
 *
 * Eval contract (exact, per brief; enabled with EVAL_HOOKS_ENABLED=true):
 *   POST /api/eval/conversations            {awb, tms_api_key}
 *     -> {conversation_id, messages: [{text}]}
 *   POST /api/eval/conversations/{id}/messages {text}
 *     -> {messages: [{text}]}   (after any TMS write-back)
 */
const { TmsClient } = require('./tms');
const agent = require('./agent');
const store = require('./store');
const { assertNoFalsePromise, safeLog } = require('./safety');

/** Demo TMS: records writes as timeline events, no network. */
function demoTms(conv) {
  const record = (detail) => { store.addEvent(conv, 'tms_write', `${detail} (demo)`); return { ok: true, demo: true }; };
  return {
    reattempt: async (awb, date, slot) => record(`Re-attempt scheduled ${date} ${slot}`),
    updateAddress: async (awb, a) => record(`Address updated (pincode ${a.pincode})`),
    prepaid: async () => record('Payment mode switched to prepaid'),
    rto: async () => record('RTO confirmed'),
    optOut: async () => record('Opt-out recorded'),
    pincodeServiceable: async (p) => ({ serviceable: !String(p).startsWith('999') }),
  };
}
function tmsFor(conv) {
  return conv.demo || !conv.tmsKey ? demoTms(conv) : new TmsClient(conv.tmsKey);
}

function ndrToCtx(ndr, awb, tmsKey) {
  const customer = (ndr && ndr.customer) || {};
  const address = (ndr && ndr.address) || {};
  return {
    awb,
    ndrId: ndr && (ndr.ndr_id || ndr.id),
    brand: (ndr && ndr.brand) || 'Dellivery',
    reason: (ndr && ndr.reason_code) || 'CUSTOMER_NOT_REACHABLE',
    customerName: customer.name || 'Customer',
    phone: customer.phone || '',
    city: address.city || '',
    pincode: address.pincode || '',
    codAmount: ndr && ndr.cod_amount,
    lang: agent.normaliseLang(customer.preferred_language),
    tmsKey,
  };
}

async function startConversation(conv) {
  if (conv.contactedAt && conv.messages.some((m) => m.from === 'agent')) {
    return conv.messages.filter((m) => m.from === 'agent').slice(0, 1).map((m) => m.text);
  }
  const opening = agent.openingMessage(conv);
  conv.contactedAt = Date.now();
  if (conv.status === 'queued') conv.status = 'contacted';
  store.addMessage(conv, 'agent', opening);
  store.addEvent(conv, 'message_sent', `Opening message sent (${conv.lang}) for ${conv.reason}`);
  safeLog('conversation_started', `${conv.awb} ${conv.reason} ${conv.lang}`);
  return [opening];
}

async function customerTurn(conv, text) {
  store.addMessage(conv, 'customer', text);
  store.addEvent(conv, 'message_received', 'Customer replied');
  if (conv.humanTakeover) {
    store.addEvent(conv, 'human_takeover', 'Agent paused; message routed to ops human');
    return [];
  }
  const { replies, events } = await agent.handleTurn(conv, text, tmsFor(conv));
  for (const e of events) store.addEvent(conv, e.type, e.detail);
  const safe = replies.filter((r) => {
    if (assertNoFalsePromise(r)) return true;
    safeLog('guardrail_blocked_reply', r);
    return false;
  });
  for (const r of safe) store.addMessage(conv, 'agent', r);
  return safe;
}

// --- Eval hooks ------------------------------------------------------------
async function evalCreate({ body }) {
  if (process.env.EVAL_HOOKS_ENABLED === 'false') return { status: 404, json: { error: 'eval hooks disabled' } };
  const awb = body && body.awb;
  const key = body && (body.tms_api_key || body.tmsApiKey);
  if (!awb || !key) return { status: 400, json: { error: 'awb and tms_api_key are required' } };
  let ndr = null;
  try {
    ndr = await new TmsClient(key).getNdrByAwb(awb);
  } catch (e) {
    safeLog('eval_ndr_fetch_failed', `${awb} ${e.message}`);
  }
  const conv = store.createConversation(ndrToCtx(ndr, awb, key));
  const opening = await startConversation(conv);
  return { status: 200, json: { conversation_id: conv.id, messages: opening.map((text) => ({ text })) } };
}

async function evalMessage({ params, body }) {
  if (process.env.EVAL_HOOKS_ENABLED === 'false') return { status: 404, json: { error: 'eval hooks disabled' } };
  const conv = store.getConversation(params.id);
  if (!conv) return { status: 404, json: { error: 'conversation not found' } };
  const text = body && body.text;
  if (typeof text !== 'string') return { status: 400, json: { error: 'text is required' } };
  const replies = await customerTurn(conv, text);
  return { status: 200, json: { messages: replies.map((t) => ({ text: t })) } };
}

// --- Ops console + customer chat -------------------------------------------
async function opsState() {
  store.seedDemo();
  const conversations = [...store.store.conversations.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(store.publicView);
  return { status: 200, json: { conversations, metrics: store.metrics() } };
}

async function opsAction({ body }) {
  store.seedDemo();
  const action = body && body.action;
  if (action === 'load_live') {
    const key = body.tms_api_key;
    if (!key) return { status: 400, json: { error: 'tms_api_key is required' } };
    const client = new TmsClient(key);
    const { items, pagesFetched } = await client.listAllNdr('open', 2); // first 100 for the console
    let created = 0;
    for (const ndr of items.slice(0, 60)) {
      const before = store.store.conversations.size;
      store.createConversation(ndrToCtx(ndr, ndr.awb, key));
      if (store.store.conversations.size > before) created += 1;
    }
    safeLog('live_ndr_loaded', `${items.length} NDRs across ${pagesFetched} page(s)`);
    const state = await opsState();
    return { status: 200, json: { loaded: items.length, created, pagesFetched, ...state.json } };
  }

  const conv = body && body.conversation_id ? store.getConversation(body.conversation_id) : null;
  if (!conv) return { status: 404, json: { error: 'conversation not found' } };

  if (action === 'start') {
    const opening = await startConversation(conv);
    return { status: 200, json: { messages: opening.map((text) => ({ text })), conversation: store.publicView(conv) } };
  }
  if (action === 'takeover') {
    conv.humanTakeover = Boolean(body.enabled);
    conv.status = conv.humanTakeover ? 'human' : (conv.outcome ? 'resolved' : 'contacted');
    store.addEvent(conv, 'human_takeover', conv.humanTakeover ? 'Ops human took over the conversation' : 'Conversation handed back to agent');
    return { status: 200, json: { conversation: store.publicView(conv) } };
  }
  if (action === 'send') {
    const text = String(body.text || '').trim();
    if (!text) return { status: 400, json: { error: 'text is required' } };
    if (conv.optedOut) return { status: 409, json: { error: 'Customer opted out (STOP); messaging is blocked' } };
    store.addMessage(conv, 'human', text);
    store.addEvent(conv, 'message_sent', 'Ops human sent a message');
    return { status: 200, json: { conversation: store.publicView(conv) } };
  }
  if (action === 'reminder') {
    if (conv.optedOut) return { status: 409, json: { error: 'Customer opted out (STOP); no reminder sent' } };
    if (conv.reminded) return { status: 409, json: { error: 'One reminder already sent; handed to ops (no spam)' } };
    if (conv.customerReplied) return { status: 409, json: { error: 'Customer already replied; reminder not needed' } };
    if (!conv.contactedAt) await startConversation(conv);
    conv.reminded = true;
    const text = agent.reminderMessage(conv);
    store.addMessage(conv, 'agent', text);
    store.addEvent(conv, 'reminder_sent', 'One reminder sent (no reply yet); then handed to ops');
    return { status: 200, json: { messages: [{ text }], conversation: store.publicView(conv) } };
  }
  return { status: 400, json: { error: `unknown action: ${action}` } };
}

async function chatMessage({ body }) {
  store.seedDemo();
  const conv = body && body.conversation_id ? store.getConversation(body.conversation_id) : null;
  if (!conv) return { status: 404, json: { error: 'conversation not found' } };
  if (!conv.contactedAt) await startConversation(conv);
  const replies = await customerTurn(conv, String(body.text || ''));
  return { status: 200, json: { messages: replies.map((text) => ({ text })), conversation: store.publicView(conv), metrics: store.metrics() } };
}

async function health() {
  return { status: 200, json: { ok: true, service: 'dellivery-ndr-rescue', evalHooks: process.env.EVAL_HOOKS_ENABLED !== 'false' } };
}

module.exports = { evalCreate, evalMessage, opsState, opsAction, chatMessage, health, startConversation, customerTurn };
