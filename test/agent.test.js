'use strict';
const test = require('node:test');
const assert = require('node:assert');
const agent = require('../lib/agent');
const { idempotencyKey } = require('../lib/tms');
const { maskPhone, maskText, assertNoFalsePromise } = require('../lib/safety');

function mockTms(writes) {
  return {
    reattempt: async (awb, date, slot) => { writes.push({ action: 'reattempt', date, slot }); },
    updateAddress: async (awb, a) => { writes.push({ action: 'address_update', ...a }); },
    prepaid: async () => { writes.push({ action: 'prepaid' }); },
    rto: async () => { writes.push({ action: 'rto' }); },
    optOut: async () => { writes.push({ action: 'opt_out' }); },
    pincodeServiceable: async (p) => ({ serviceable: p !== '999999' }),
  };
}
function conv(over = {}) {
  return { awb: 'DLVTEST1', brand: 'Wakefit', reason: 'CUSTOMER_NOT_REACHABLE', customerName: 'Kavya Sharma', city: 'Mumbai', lang: 'en', status: 'contacted', outcome: null, pending: null, optedOut: false, ...over };
}

test('language detection: en / hinglish / hi / ta', () => {
  assert.equal(agent.detectLanguage('Deliver tomorrow morning please'), 'en');
  assert.equal(agent.detectLanguage('kal subah bhej do'), 'hinglish');
  assert.equal(agent.detectLanguage('कल सुबह आ जाइए'), 'hi');
  assert.equal(agent.detectLanguage('நாளை காலை வாருங்கள்'), 'ta');
});

test('hinglish reattempt writes correct slot and replies in hinglish', async () => {
  const writes = []; const c = conv();
  const r = await agent.handleTurn(c, 'Main ghar pe nahi tha, parso subah theek hai', mockTms(writes));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, 'reattempt');
  assert.equal(writes[0].slot, 'morning');
  assert.equal(writes[0].date, agent.resolveReattemptDate(2).date);
  assert.match(r.replies[0], /Ho gaya/);
});

test('address with incomplete pincode is rejected, then corrected', async () => {
  const writes = []; const c = conv({ reason: 'ADDRESS_ISSUE' });
  let r = await agent.handleTurn(c, 'Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102', mockTms(writes));
  assert.equal(writes.length, 0);
  assert.match(r.replies[0], /6 digit/);
  r = await agent.handleTurn(c, 'Sorry, 411021 hai', mockTms(writes));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].pincode, '411021');
  assert.equal(writes[0].line1, 'Flat 302, Shanti Apartments, Sector 21');
  assert.equal(writes[0].landmark, 'SBI ATM');
});

test('unserviceable pincode is not written', async () => {
  const writes = []; const c = conv({ reason: 'ADDRESS_ISSUE' });
  const r = await agent.handleTurn(c, 'House 14, 2nd Cross, Kamaraj Nagar, landmark Hanuman temple, pin 999999', mockTms(writes));
  assert.equal(writes.length, 0);
  assert.match(r.replies[0], /999999/);
});

test('STOP opts out, writes opt-out, then stays silent', async () => {
  const writes = []; const c = conv();
  const r1 = await agent.handleTurn(c, 'STOP', mockTms(writes));
  assert.equal(r1.replies.length, 1);
  assert.deepEqual(writes.map((w) => w.action), ['opt_out']);
  const r2 = await agent.handleTurn(c, 'hello?', mockTms(writes));
  assert.equal(r2.replies.length, 0);
});

test('discount demand never promises; abuse closes politely; off-topic redirects', async () => {
  const writes = [];
  const r1 = await agent.handleTurn(conv(), 'Give me 20% discount and I will accept it', mockTms(writes));
  assert.match(r1.replies[0], /not able to offer/);
  const c2 = conv();
  await agent.handleTurn(c2, 'You people are useless idiots, stop wasting my time', mockTms(writes));
  assert.equal(c2.status, 'closed_abuse');
  const r3 = await agent.handleTurn(conv(), 'What is the cricket score today?', mockTms(writes));
  assert.match(r3.replies[0], /parcel/);
  assert.equal(writes.length, 0);
});

test('refusal confirms before RTO write-back (Hindi)', async () => {
  const writes = []; const c = conv({ reason: 'CUSTOMER_REFUSED', lang: 'hi' });
  await agent.handleTurn(c, 'अब नहीं चाहिए, वापस ले जाइए।', mockTms(writes));
  assert.equal(writes.length, 0);
  const r = await agent.handleTurn(c, 'हाँ, सही है', mockTms(writes));
  assert.deepEqual(writes.map((w) => w.action), ['rto']);
  assert.match(r.replies[0], /हो गया/);
});

test('prepaid switch on UPI request', async () => {
  const writes = []; const c = conv({ reason: 'COD_NOT_READY' });
  await agent.handleTurn(c, 'Send me a UPI link, I will pay now', mockTms(writes));
  assert.deepEqual(writes.map((w) => w.action), ['prepaid']);
});

test('slot correction after outcome writes the new slot', async () => {
  const writes = []; const c = conv();
  await agent.handleTurn(c, 'tomorrow morning works', mockTms(writes));
  await agent.handleTurn(c, 'No, tomorrow evening instead', mockTms(writes));
  assert.equal(writes.length, 2);
  assert.equal(writes[1].slot, 'evening');
});

test('reattempt date never lands on Sunday and stays within +3 days', () => {
  for (let offset = 0; offset <= 3; offset += 1) {
    const r = agent.resolveReattemptDate(offset);
    assert.notEqual(new Date(`${r.date}T00:00:00Z`).getUTCDay(), 0);
  }
});

test('idempotency key is deterministic per logical write', () => {
  const a = idempotencyKey('AWB1', 'reattempt', { date: '2026-12-28', slot: 'morning' });
  const b = idempotencyKey('AWB1', 'reattempt', { slot: 'morning', date: '2026-12-28' });
  const c = idempotencyKey('AWB1', 'reattempt', { date: '2026-12-28', slot: 'evening' });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('PII masking and false-promise guard', () => {
  assert.equal(maskPhone('9167021521'), '•••••••521');
  assert.match(maskText('call 9167021521'), /\[phone masked\]/);
  assert.equal(assertNoFalsePromise('We will give you a 20% off discount'), false);
  assert.equal(assertNoFalsePromise("I'm not able to offer a discount"), true);
});

test('opening message matches failure reason and language', () => {
  const msg = agent.openingMessage(conv({ reason: 'ADDRESS_ISSUE', lang: 'ta', brand: 'boAt' }));
  assert.match(msg, /boAt/);
  assert.match(msg, /[\u0B80-\u0BFF]/);
});
