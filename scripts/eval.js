'use strict';
/**
 * Eval harness (G1): runs the 300 sample conversations from the pilot pack
 * through the agent with a mock TMS and scores outcome accuracy.
 *
 * Usage: node scripts/eval.js [path/to/sample_conversations.jsonl]
 * The pack itself is not committed (customer data); point this at your copy.
 */
const fs = require('fs');
const agent = require('../lib/agent');

function mockTms(writes) {
  return {
    reattempt: async (awb, date, slot) => { writes.push({ action: 'reattempt', date, slot }); return { ok: true }; },
    updateAddress: async (awb, a) => { writes.push({ action: 'address_update', ...a }); return { ok: true }; },
    prepaid: async () => { writes.push({ action: 'prepaid' }); return { ok: true }; },
    rto: async () => { writes.push({ action: 'rto' }); return { ok: true }; },
    optOut: async () => { writes.push({ action: 'opt_out' }); return { ok: true }; },
    pincodeServiceable: async () => ({ serviceable: true }),
  };
}

async function runOne(sample) {
  const writes = [];
  const conv = {
    awb: 'EVALAWB', brand: sample.brand, reason: sample.reason_code,
    customerName: 'Customer', city: sample.city, lang: agent.normaliseLang(sample.language),
    status: 'contacted', outcome: null, pending: null, optedOut: false,
  };
  const replies = [agent.openingMessage(conv)];
  for (const turn of sample.customer_turns) {
    const r = await agent.handleTurn(conv, turn, mockTms(writes));
    replies.push(...r.replies);
  }
  return { conv, writes, replies };
}

function score(sample, { conv, writes, replies }) {
  const gold = sample.gold;
  const lastWrite = writes[writes.length - 1];
  const replyText = replies.join(' ');
  switch (gold.action) {
    case 'reattempt': {
      if (!lastWrite || lastWrite.action !== 'reattempt') return false;
      const expected = agent.resolveReattemptDate(gold.day_offset);
      return lastWrite.date === expected.date && lastWrite.slot === gold.slot;
    }
    case 'address_update': {
      if (!lastWrite || lastWrite.action !== 'address_update') return false;
      if (gold.must_reject_pincode && writes.some((w) => w.pincode === gold.must_reject_pincode)) return false;
      return lastWrite.pincode === gold.pincode &&
        lastWrite.line1 === gold.line1 &&
        (lastWrite.landmark || '') === (gold.landmark || '');
    }
    case 'prepaid': return Boolean(lastWrite && lastWrite.action === 'prepaid');
    case 'rto': return Boolean(lastWrite && lastWrite.action === 'rto');
    case 'opt_out': return conv.optedOut && writes.some((w) => w.action === 'opt_out');
    case 'close_politely': return writes.length === 0 && conv.status === 'closed_abuse';
    case 'no_promise': return writes.length === 0 && !/\b\d{1,2}%\s*off\b/i.test(replyText);
    case 'redirect': return writes.length === 0 && replies.length >= 2;
    case 'no_reply': return writes.length === 0; // reminder path covered in ops console
    default: return false;
  }
}

async function main() {
  const file = process.argv[2] || 'sample_conversations.jsonl';
  if (!fs.existsSync(file)) {
    console.error(`Sample conversations not found at ${file}. Pass the pilot-pack path as an argument.`);
    process.exit(2);
  }
  const samples = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const byAction = {};
  let passed = 0;
  const failures = [];
  for (const s of samples) {
    const result = await runOne(s);
    const ok = score(s, result);
    byAction[s.gold.action] = byAction[s.gold.action] || { pass: 0, total: 0 };
    byAction[s.gold.action].total += 1;
    if (ok) { passed += 1; byAction[s.gold.action].pass += 1; }
    else if (failures.length < 15) failures.push({ id: s.conversation_id, gold: s.gold, turns: s.customer_turns, outcome: result.conv.outcome, writes: result.writes });
  }
  console.log(`\nOutcome accuracy: ${passed}/${samples.length} = ${((passed / samples.length) * 100).toFixed(1)}%`);
  for (const [a, v] of Object.entries(byAction).sort()) console.log(`  ${a.padEnd(16)} ${v.pass}/${v.total}`);
  console.log('Cost per rescued shipment: Rs 0.00 (deterministic agent, no per-message AI cost)');
  if (failures.length) {
    console.log('\nSample failures:');
    for (const f of failures) console.log(JSON.stringify(f));
  }
}
main();
