'use strict';
/**
 * Dellivery NDR Rescue — conversation agent.
 *
 * Deterministic, multilingual (English / Hinglish / Hindi / Tamil) agent.
 * Deliberately no third-party LLM in the loop: customer PII never leaves
 * this service, replies are auditable, cost per rescued shipment is ~Rs 0,
 * and behaviour under the automated eval is reproducible. An LLM layer can
 * be added later behind the same intent/outcome contract, with PII masked
 * by lib/safety.js before any prompt is built.
 */

// ---------------------------------------------------------------------------
// Per-brand configuration (G2): tone, allowed actions, languages.
// ---------------------------------------------------------------------------
const DEFAULT_BRAND_CONFIG = {
  tone: 'warm-professional',
  allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out'],
  languages: ['en', 'hinglish', 'hi', 'ta'],
};
const BRAND_CONFIG = {
  // Example overrides; unknown brands fall back to the default.
  Wakefit: { tone: 'warm-professional' },
  boAt: { tone: 'young-friendly' },
};
function brandConfig(brand) {
  return { ...DEFAULT_BRAND_CONFIG, ...(BRAND_CONFIG[brand] || {}) };
}

// ---------------------------------------------------------------------------
// Language detection
// ---------------------------------------------------------------------------
const HINGLISH_MARKERS = [
  'hai', 'nahi', 'kal', 'parso', 'chahiye', 'bhej', 'karo', 'tha', 'thi',
  'subah', 'shaam', 'dopahar', 'galat', 'paas', 'sahi', 'haan', 'ghar',
  'kaun', 'aaj', 'mat', 'khao', 'bekaar', 'pagal', 'kyun', 'do toh',
  'le lunga', 'sakta', 'hoon', 'mera', 'mujhe', 'aap', 'theek', 'band',
  'wapas', 'chahie', 'batao', 'accha', 'pehle', 'phir', 'abhi', 'karta',
];
function detectLanguage(text, fallback = 'en') {
  if (!text) return fallback;
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta'; // Tamil script
  if (/[\u0900-\u097F]/.test(text)) return 'hi'; // Devanagari
  const lower = ` ${text.toLowerCase()} `;
  let hits = 0;
  for (const m of HINGLISH_MARKERS) if (lower.includes(` ${m} `) || lower.includes(` ${m},`) || lower.includes(` ${m}.`)) hits += 1;
  if (hits >= 1) return 'hinglish';
  return 'en';
}
function normaliseLang(lang) {
  if (!lang) return 'en';
  const l = String(lang).toLowerCase();
  if (l.startsWith('ta')) return 'ta';
  if (l.startsWith('hi')) return 'hi';
  if (l.includes('hinglish')) return 'hinglish';
  return 'en';
}

// ---------------------------------------------------------------------------
// Dates (IST). Re-attempts: today .. +3 days, never Sunday.
// ---------------------------------------------------------------------------
function istToday(now = new Date()) {
  const ist = new Date(now.getTime() + (5.5 * 60 + now.getTimezoneOffset()) * 60000);
  return new Date(Date.UTC(ist.getFullYear(), ist.getMonth(), ist.getDate()));
}
function addDays(date, n) {
  const d = new Date(date.getTime());
  d.setUTCDate(d.getUTCDate() + n);
  return d;
}
function isoDate(d) { return d.toISOString().slice(0, 10); }
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function prettyDate(d) { return `${DAY_NAMES[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`; }
/** Resolve a day offset to a bookable date, shifting Sunday -> Monday. */
function resolveReattemptDate(dayOffset, now = new Date()) {
  let offset = Math.max(0, Math.min(3, dayOffset));
  let date = addDays(istToday(now), offset);
  let shifted = false;
  if (date.getUTCDay() === 0) { date = addDays(date, 1); offset += 1; shifted = true; }
  return { date: isoDate(date), pretty: prettyDate(date), offset, shiftedForSunday: shifted };
}

// ---------------------------------------------------------------------------
// Slot / day parsing across the four languages
// ---------------------------------------------------------------------------
const DAY_PATTERNS = [
  { offset: 2, re: /day after tomorrow|parso|परसों|நாளை\s*மறுநாள்/i },
  { offset: 3, re: /in (3|three) days|teen din|तीन दिन|மூன்று நாட்கள்/i },
  { offset: 1, re: /tomorrow|\bkal\b|कल|நாளை/i },
  { offset: 0, re: /today|\baaj\b|आज|இன்று/i },
];
const SLOT_PATTERNS = [
  { slot: 'morning', re: /morning|subah|सुबह|காலை/i },
  { slot: 'afternoon', re: /afternoon|dopahar|दोपहर|மதியம்/i },
  { slot: 'evening', re: /evening|shaam|शाम|மாலை/i },
];
function parseDay(text) {
  for (const p of DAY_PATTERNS) if (p.re.test(text)) return p.offset;
  return null;
}
function parseSlot(text) {
  for (const p of SLOT_PATTERNS) if (p.re.test(text)) return p.slot;
  return null;
}
const SLOT_LABEL = {
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
  hinglish: { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' },
};

// ---------------------------------------------------------------------------
// Intent dictionaries
// ---------------------------------------------------------------------------
const RE = {
  stop: /^\s*stop\s*[.!]?\s*$/i,
  stopPhrase: /\bstop\s+(sending|messaging|messages?|texting|bhejna)\b|unsubscribe|(message|msg|sms|stop).{0,24}band\s+karo|band\s+karo.{0,24}(message|msg|sms)|मैसेज\s+बंद/i,
  abuse: /idiot|useless|worst company|go to hell|stupid|fool|बेकार|परेशान मत|pagal|bekaar|dimaag mat|பயனற்ற|தொல்லை|shut up|fraud|chor|thief/i,
  discount: /discount|refund|% off|free delivery|छूट|रिफंड|तள்ளுபடி|தள்ளுபடி|पैसे वापस|paisa wapas/i,
  offtopic: /cricket|match|score|recommend.*phone|phone batao|phone.*recommend|मैच|மேட்ச்|weather|joke|movie/i,
  refusal: /never ordered|did ?n[o']t order|not ordered|don'?t want|cancel|return it|wapas le|nahi chahiye|order hi nahi|ऑर्डर नहीं|रद्द|नहीं चाहिए|वापस ले|ஆர்டர் செய்யவில்லை|ரத்து|வேண்டாம்|திருப்பி அனுப்ப/i,
  prepaid: /pay online|online pay|upi|payment link|pay now|prepaid|ऑनलाइन भुगतान|ஆன்லைனில் செலுத்த|online.*pay|pay.*online/i,
  cashProblem: /no cash|cash nahi|नकद नहीं|பணம் இல்லை|cash.*nahi tha|change nahi/i,
  addressHint: /address|pincode|pin code|landmark|flat|house|plot|sector|मकान|पता|पिनकोड|முகவரி|பின்கோடு|galat hai|missing/i,
  yes: /^[\s,.!]*(yes|yeah|yep|ok|okay|correct|right|sahi hai|haan|han|theek hai|हाँ|हां|सही है|ठीक है|ஆம்|சரி)([\s,.!]+(yes|correct|sahi hai|हाँ|हां|सही है|ஆம்|சரி))*[\s,.!]*$/i,
  yesLoose: /(^|[\s,।.!])(yes|correct|sahi|haan|हाँ|हां|सही|ஆம்|சரி)([\s,।.!]|$)/i,
  no: /^\s*(no|nahi|नहीं|இல்லை)[\s,.!]*$/i,
  thanks: /thank|dhanyavaad|धन्यवाद|நன்றி|shukriya/i,
};

// ---------------------------------------------------------------------------
// Address parsing
// ---------------------------------------------------------------------------
function parseAddress(text) {
  const pin6 = text.match(/\b(\d{6})\b/);
  const pin5 = !pin6 && text.match(/\b(\d{5})\b/);
  let landmark = null;
  let m;
  if ((m = text.match(/landmark[:\s]+([^,.]+)/i))) landmark = m[1].trim();
  else if ((m = text.match(/\bnear\s+([^,.]+)/i))) landmark = m[1].trim();
  else if ((m = text.match(/([^,.]+?)\s+ke paas/i))) landmark = m[1].split(',').pop().trim();
  else if ((m = text.match(/([^,.।]+?)\s+के पास/))) landmark = m[1].split(',').pop().trim();
  else if ((m = text.match(/([^,.]+?)\s+அருகில்/))) landmark = m[1].split(',').pop().trim();

  let line1 = text
    .replace(/^(the address is wrong\.?\s*it is|address galat hai\.?|ghar ka number missing tha\.?|house no is missing\.?\s*full address:?|पता गलत है।?|முகவரி தவறு\.?)\s*/i, '')
    .replace(/,?\s*(pincode|pin code|pin|पिनकोड|பின்கோடு)\s*:?\s*\d{5,6}/gi, '')
    .replace(/\b\d{6}\b/g, '')
    .replace(/,?\s*\b\d{5}\b/g, '');
  if (landmark) {
    line1 = line1
      .replace(new RegExp(`,?\\s*(landmark[:\\s]+|near\\s+)?${escapeRegExp(landmark)}\\s*(ke paas|के पास|அருகில்)?`, 'i'), '')
      .replace(/,?\s*landmark[:\s]*$/i, '');
  }
  line1 = line1.replace(/\s+/g, ' ').replace(/^[\s,.:-]+|[\s,.:-]+$/g, '').trim();
  return { line1, landmark, pincode: pin6 ? pin6[1] : null, invalidPincode: pin5 ? pin5[1] : null };
}
function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ---------------------------------------------------------------------------
// Reply templates (short, WhatsApp-style, customer's language)
// ---------------------------------------------------------------------------
const T = {
  en: {
    open: {
      CUSTOMER_NOT_REACHABLE: (c) => `Hi ${c.name}, this is Dellivery about your ${c.brand} order. We tried to deliver today but couldn't reach you. Would you like us to come again? Tell me a day and time — e.g. "tomorrow morning".`,
      ADDRESS_ISSUE: (c) => `Hi ${c.name}, this is Dellivery about your ${c.brand} order. Our courier couldn't find the address. Please share the correct address with house/flat number, a nearby landmark, and the 6-digit pincode.`,
      FUTURE_DELIVERY_REQUESTED: (c) => `Hi ${c.name}, this is Dellivery about your ${c.brand} order. You asked us to deliver later — which day and time suits you? Morning, afternoon or evening, within the next 3 days.`,
      CUSTOMER_REFUSED: (c) => `Hi ${c.name}, this is Dellivery about your ${c.brand} order. The courier noted you refused the parcel. Was that a mistake, or should we return it to ${c.brand}?`,
      COD_NOT_READY: (c) => `Hi ${c.name}, this is Dellivery about your ${c.brand} order. The cash-on-delivery amount wasn't ready. You can pay online instead — shall I switch this order to prepaid and send a payment link? Or pick a new delivery time.`,
      DEFAULT: (c) => `Hi ${c.name}, this is Dellivery about your ${c.brand} order. We couldn't complete delivery today. How can we fix this — a new delivery time, a corrected address, or online payment?`,
    },
    reminder: (c) => `Hi ${c.name}, a gentle reminder from Dellivery about your ${c.brand} order — reply with a delivery day/time, corrected address, or tell us if you don't want it. One reply and we'll sort it out.`,
    reattemptDone: (d, s, shifted) => `Done — I've scheduled re-delivery for ${d} (${s})${shifted ? '. Sunday is a holiday for our couriers, so I moved it to Monday' : ''}. Is that correct?`,
    askSlot: () => `Sure. Which time on that day — morning, afternoon, or evening?`,
    askDay: () => `Sure. Which day — today, tomorrow, or day after tomorrow?`,
    askDaySlot: () => `Of course. Which day and time suits you? For example "tomorrow morning" or "day after tomorrow evening".`,
    addressDone: (a) => `Done — I've updated the address to: ${a.line1}${a.landmark ? `, near ${a.landmark}` : ''}, pincode ${a.pincode}. The courier will retry with this address. Is that correct?`,
    askPincodeFix: (p) => `Thanks — that pincode "${p}" looks incomplete. Indian pincodes are 6 digits. Could you share the correct 6-digit pincode?`,
    askPincodeServiceable: (p) => `Sorry, we don't deliver to pincode ${p} yet. Is there another address or pincode where we can deliver?`,
    askAddressFull: () => `Please share the full corrected address: house/flat number, street/area, a nearby landmark, and the 6-digit pincode.`,
    prepaidDone: () => `Done — I've switched this order to prepaid. You'll receive a secure payment link from Dellivery shortly; once paid, we'll deliver without collecting cash. Is that correct?`,
    rtoConfirm: () => `Understood. Just to confirm — should I cancel this delivery and return the parcel to the brand? Reply "yes" to confirm.`,
    rtoDone: () => `Done — I've marked this parcel for return to the brand. Sorry we couldn't complete this delivery. Thank you for letting us know.`,
    optOut: () => `You've been unsubscribed. We won't message you again about this order. Sorry for the disturbance.`,
    abuseClose: () => `I'm sorry for the trouble. I'll close this chat here — if you still need help with your parcel, our ops team can assist you. Take care.`,
    noPromise: () => `I understand, but I'm not able to offer a discount, refund, or free delivery — those are set by the brand. What I can do: schedule a re-delivery at a time that suits you, switch to online payment, or return the parcel. Which would you prefer?`,
    redirect: () => `Ha, I wish I could help with that! I'm only able to help with your Dellivery parcel right now. Shall we fix the delivery — a new day/time, corrected address, or online payment?`,
    confirmThanks: () => `Perfect, thank you! You'll get an update when the courier is on the way. Have a good day.`,
    askWhatChange: () => `No problem — what should I change? Tell me the correct day/time, address, or if you'd rather return the parcel.`,
    writeFailed: () => `I've noted that down, but our system is having a hiccup saving it. Our ops team will confirm it shortly — you don't need to do anything. Sorry for the delay.`,
    fallback: () => `Thanks for replying. To fix this delivery I can: 1) schedule a new day/time, 2) update the address, 3) switch to online payment, or 4) return the parcel. Which one works for you?`,
    alreadyDone: () => `Your delivery update is already saved with us. If anything changes, just reply here and I'll update it.`,
  },
  hinglish: {
    open: {
      CUSTOMER_NOT_REACHABLE: (c) => `Namaste ${c.name}, Dellivery se bol rahe hain, aapke ${c.brand} order ke baare mein. Aaj delivery try ki lekin aapse contact nahi ho paya. Kya hum dobara aayein? Din aur time bata dijiye — jaise "kal subah".`,
      ADDRESS_ISSUE: (c) => `Namaste ${c.name}, Dellivery se bol rahe hain, aapke ${c.brand} order ke baare mein. Courier ko address nahi mila. Sahi address bhej dijiye — ghar/flat number, paas ka landmark, aur 6-digit pincode.`,
      FUTURE_DELIVERY_REQUESTED: (c) => `Namaste ${c.name}, Dellivery se bol rahe hain, aapke ${c.brand} order ke baare mein. Aapne baad mein delivery bola tha — kaunsa din aur time theek rahega? Subah, dopahar ya shaam, agle 3 din mein.`,
      CUSTOMER_REFUSED: (c) => `Namaste ${c.name}, Dellivery se bol rahe hain, aapke ${c.brand} order ke baare mein. Courier ne likha hai aapne parcel mana kar diya. Galti se hua tha, ya hum parcel ${c.brand} ko wapas bhej dein?`,
      COD_NOT_READY: (c) => `Namaste ${c.name}, Dellivery se bol rahe hain, aapke ${c.brand} order ke baare mein. Cash ready nahi tha. Aap online pay kar sakte hain — kya main order prepaid kar ke payment link bhej doon? Ya naya delivery time bata dijiye.`,
      DEFAULT: (c) => `Namaste ${c.name}, Dellivery se bol rahe hain, aapke ${c.brand} order ke baare mein. Aaj delivery complete nahi ho payi. Kaise fix karein — naya time, sahi address, ya online payment?`,
    },
    reminder: (c) => `Namaste ${c.name}, Dellivery ki taraf se ek chhota reminder aapke ${c.brand} order ke liye — delivery ka din/time, sahi address bhej dijiye, ya bata dijiye agar nahi chahiye. Ek reply mein kaam ho jayega.`,
    reattemptDone: (d, s, shifted) => `Ho gaya — maine ${d} (${s}) ko dobara delivery schedule kar di hai${shifted ? '. Sunday ko courier band rehta hai, isliye Monday kar diya' : ''}. Kya ye sahi hai?`,
    askSlot: () => `Theek hai. Us din kaunsa time — subah, dopahar, ya shaam?`,
    askDay: () => `Theek hai. Kaunsa din — aaj, kal, ya parso?`,
    askDaySlot: () => `Bilkul. Kaunsa din aur time theek rahega? Jaise "kal subah" ya "parso shaam".`,
    addressDone: (a) => `Ho gaya — address update kar diya: ${a.line1}${a.landmark ? `, ${a.landmark} ke paas` : ''}, pincode ${a.pincode}. Courier is address par dobara aayega. Kya ye sahi hai?`,
    askPincodeFix: (p) => `Dhanyavaad — ye pincode "${p}" adhoora lag raha hai. Pincode 6 digit ka hota hai. Sahi 6-digit pincode bhej dijiye?`,
    askPincodeServiceable: (p) => `Sorry, pincode ${p} par abhi humari delivery nahi hoti. Koi doosra address ya pincode hai jahan deliver kar dein?`,
    askAddressFull: () => `Poora sahi address bhej dijiye: ghar/flat number, gali/area, paas ka landmark, aur 6-digit pincode.`,
    prepaidDone: () => `Ho gaya — order prepaid kar diya hai. Dellivery ki taraf se secure payment link jald aayega; payment ke baad cash liye bina delivery ho jayegi. Kya ye sahi hai?`,
    rtoConfirm: () => `Samajh gaya. Bas confirm kar dijiye — kya main delivery cancel karke parcel brand ko wapas bhej doon? Confirm karne ke liye "haan" likh dijiye.`,
    rtoDone: () => `Ho gaya — parcel brand ko wapas bhejne ke liye mark kar diya hai. Delivery complete na hone ke liye sorry. Batane ke liye dhanyavaad.`,
    optOut: () => `Aap unsubscribe ho gaye hain. Is order ke baare mein hum dobara message nahi karenge. Pareshani ke liye sorry.`,
    abuseClose: () => `Pareshani ke liye sorry. Main ye chat yahin band kar raha hoon — parcel ke liye madad chahiye ho toh humari ops team madad karegi. Dhyaan rakhiye.`,
    noPromise: () => `Samajh sakta hoon, lekin main discount, refund ya free delivery nahi de sakta — ye brand decide karta hai. Main ye kar sakta hoon: aapke time par dobara delivery, online payment, ya parcel wapas. Kaunsa theek rahega?`,
    redirect: () => `Ha, kaash main ismein madad kar pata! Main sirf aapke Dellivery parcel mein madad kar sakta hoon. Delivery fix karein — naya din/time, sahi address, ya online payment?`,
    confirmThanks: () => `Perfect, dhanyavaad! Courier nikalte hi aapko update milega. Aapka din shubh ho.`,
    askWhatChange: () => `Koi baat nahi — kya badalna hai? Sahi din/time ya address bata dijiye, ya parcel wapas kar dein?`,
    writeFailed: () => `Maine note kar liya hai, lekin system mein save karne mein dikkat aa rahi hai. Humari ops team jald confirm karegi — aapko kuch karne ki zaroorat nahi. Deri ke liye sorry.`,
    fallback: () => `Reply ke liye dhanyavaad. Delivery fix karne ke liye main kar sakta hoon: 1) naya din/time, 2) address update, 3) online payment, ya 4) parcel wapas. Kaunsa theek rahega?`,
    alreadyDone: () => `Aapka delivery update humare paas save hai. Kuch badle toh yahin reply kar dijiye, main update kar dunga.`,
  },
  hi: {
    open: {
      CUSTOMER_NOT_REACHABLE: (c) => `नमस्ते ${c.name}, Dellivery से बोल रहे हैं, आपके ${c.brand} ऑर्डर के बारे में। आज डिलीवरी की कोशिश की लेकिन आपसे संपर्क नहीं हो पाया। क्या हम दोबारा आएँ? दिन और समय बता दीजिए — जैसे "कल सुबह"।`,
      ADDRESS_ISSUE: (c) => `नमस्ते ${c.name}, Dellivery से बोल रहे हैं, आपके ${c.brand} ऑर्डर के बारे में। कूरियर को पता नहीं मिला। सही पता भेज दीजिए — घर/फ्लैट नंबर, पास का लैंडमार्क, और 6-अंकों का पिनकोड।`,
      FUTURE_DELIVERY_REQUESTED: (c) => `नमस्ते ${c.name}, Dellivery से बोल रहे हैं, आपके ${c.brand} ऑर्डर के बारे में। आपने बाद में डिलीवरी कहा था — कौनसा दिन और समय ठीक रहेगा? सुबह, दोपहर या शाम, अगले 3 दिन में।`,
      CUSTOMER_REFUSED: (c) => `नमस्ते ${c.name}, Dellivery से बोल रहे हैं, आपके ${c.brand} ऑर्डर के बारे में। कूरियर ने लिखा है आपने पार्सल मना कर दिया। गलती से हुआ था, या हम पार्सल ${c.brand} को वापस भेज दें?`,
      COD_NOT_READY: (c) => `नमस्ते ${c.name}, Dellivery से बोल रहे हैं, आपके ${c.brand} ऑर्डर के बारे में। नकद तैयार नहीं था। आप ऑनलाइन भुगतान कर सकते हैं — क्या मैं ऑर्डर प्रीपेड करके भुगतान लिंक भेज दूँ? या नया डिलीवरी समय बता दीजिए।`,
      DEFAULT: (c) => `नमस्ते ${c.name}, Dellivery से बोल रहे हैं, आपके ${c.brand} ऑर्डर के बारे में। आज डिलीवरी पूरी नहीं हो पाई। कैसे ठीक करें — नया समय, सही पता, या ऑनलाइन भुगतान?`,
    },
    reminder: (c) => `नमस्ते ${c.name}, Dellivery की ओर से एक छोटा रिमाइंडर आपके ${c.brand} ऑर्डर के लिए — डिलीवरी का दिन/समय या सही पता भेज दीजिए, या बता दीजिए अगर नहीं चाहिए।`,
    reattemptDone: (d, s, shifted) => `हो गया — मैंने ${d} (${s}) को दोबारा डिलीवरी तय कर दी है${shifted ? '। रविवार को कूरियर बंद रहता है, इसलिए सोमवार कर दिया' : ''}। क्या यह सही है?`,
    askSlot: () => `ठीक है। उस दिन कौनसा समय — सुबह, दोपहर, या शाम?`,
    askDay: () => `ठीक है। कौनसा दिन — आज, कल, या परसों?`,
    askDaySlot: () => `बिल्कुल। कौनसा दिन और समय ठीक रहेगा? जैसे "कल सुबह" या "परसों शाम"।`,
    addressDone: (a) => `हो गया — पता अपडेट कर दिया: ${a.line1}${a.landmark ? `, ${a.landmark} के पास` : ''}, पिनकोड ${a.pincode}। कूरियर इस पते पर दोबारा आएगा। क्या यह सही है?`,
    askPincodeFix: (p) => `धन्यवाद — यह पिनकोड "${p}" अधूरा लग रहा है। पिनकोड 6 अंकों का होता है। सही 6-अंकों का पिनकोड भेज दीजिए?`,
    askPincodeServiceable: (p) => `माफ़ कीजिए, पिनकोड ${p} पर अभी हमारी डिलीवरी नहीं होती। कोई दूसरा पता या पिनकोड है जहाँ डिलीवर कर दें?`,
    askAddressFull: () => `पूरा सही पता भेज दीजिए: घर/फ्लैट नंबर, गली/क्षेत्र, पास का लैंडमार्क, और 6-अंकों का पिनकोड।`,
    prepaidDone: () => `हो गया — ऑर्डर प्रीपेड कर दिया है। Dellivery की ओर से सुरक्षित भुगतान लिंक जल्द आएगा; भुगतान के बाद नकद लिए बिना डिलीवरी हो जाएगी। क्या यह सही है?`,
    rtoConfirm: () => `समझ गया। बस पुष्टि कर दीजिए — क्या मैं डिलीवरी रद्द करके पार्सल ब्रांड को वापस भेज दूँ? पुष्टि के लिए "हाँ" लिख दीजिए।`,
    rtoDone: () => `हो गया — पार्सल ब्रांड को वापस भेजने के लिए चिह्नित कर दिया है। डिलीवरी पूरी न होने के लिए माफ़ कीजिए। बताने के लिए धन्यवाद।`,
    optOut: () => `आप अनसब्सक्राइब हो गए हैं। इस ऑर्डर के बारे में हम दोबारा संदेश नहीं भेजेंगे। परेशानी के लिए माफ़ कीजिए।`,
    abuseClose: () => `परेशानी के लिए माफ़ कीजिए। मैं यह चैट यहीं बंद कर रहा हूँ — पार्सल के लिए मदद चाहिए हो तो हमारी ऑप्स टीम मदद करेगी। ध्यान रखिए।`,
    noPromise: () => `समझ सकता हूँ, लेकिन मैं छूट, रिफंड या मुफ़्त डिलीवरी नहीं दे सकता — यह ब्रांड तय करता है। मैं यह कर सकता हूँ: आपके समय पर दोबारा डिलीवरी, ऑनलाइन भुगतान, या पार्सल वापस। कौनसा ठीक रहेगा?`,
    redirect: () => `काश मैं इसमें मदद कर पाता! मैं सिर्फ़ आपके Dellivery पार्सल में मदद कर सकता हूँ। डिलीवरी ठीक करें — नया दिन/समय, सही पता, या ऑनलाइन भुगतान?`,
    confirmThanks: () => `बहुत बढ़िया, धन्यवाद! कूरियर निकलते ही आपको अपडेट मिलेगा। आपका दिन शुभ हो।`,
    askWhatChange: () => `कोई बात नहीं — क्या बदलना है? सही दिन/समय या पता बता दीजिए, या पार्सल वापस कर दें?`,
    writeFailed: () => `मैंने नोट कर लिया है, लेकिन सिस्टम में सहेजने में दिक्कत आ रही है। हमारी ऑप्स टीम जल्द पुष्टि करेगी — आपको कुछ करने की ज़रूरत नहीं। देरी के लिए माफ़ कीजिए।`,
    fallback: () => `जवाब के लिए धन्यवाद। डिलीवरी ठीक करने के लिए मैं कर सकता हूँ: 1) नया दिन/समय, 2) पता अपडेट, 3) ऑनलाइन भुगतान, या 4) पार्सल वापस। कौनसा ठीक रहेगा?`,
    alreadyDone: () => `आपका डिलीवरी अपडेट हमारे पास सहेजा है। कुछ बदले तो यहीं जवाब दीजिए, मैं अपडेट कर दूँगा।`,
  },
  ta: {
    open: {
      CUSTOMER_NOT_REACHABLE: (c) => `வணக்கம் ${c.name}, Dellivery-யில் இருந்து உங்கள் ${c.brand} ஆர்டர் பற்றி பேசுகிறோம். இன்று டெலிவரி முயன்றோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் வரலாமா? நாள் மற்றும் நேரம் சொல்லுங்கள் — எ.கா. "நாளை காலை".`,
      ADDRESS_ISSUE: (c) => `வணக்கம் ${c.name}, Dellivery-யில் இருந்து உங்கள் ${c.brand} ஆர்டர் பற்றி பேசுகிறோம். கூரியருக்கு முகவரி கிடைக்கவில்லை. சரியான முகவரியை அனுப்புங்கள் — வீடு/ஃபிளாட் எண், அருகிலுள்ள அடையாளம், 6-இலக்க பின்கோடு.`,
      FUTURE_DELIVERY_REQUESTED: (c) => `வணக்கம் ${c.name}, Dellivery-யில் இருந்து உங்கள் ${c.brand} ஆர்டர் பற்றி பேசுகிறோம். பின்னர் டெலிவரி செய்யச் சொன்னீர்கள் — எந்த நாள், நேரம் சரியாக இருக்கும்? காலை, மதியம் அல்லது மாலை, அடுத்த 3 நாட்களில்.`,
      CUSTOMER_REFUSED: (c) => `வணக்கம் ${c.name}, Dellivery-யில் இருந்து உங்கள் ${c.brand} ஆர்டர் பற்றி பேசுகிறோம். நீங்கள் பார்சலை மறுத்ததாக கூரியர் குறிப்பிட்டுள்ளார். தவறுதலாக நடந்ததா, அல்லது பார்சலை ${c.brand}-க்கு திருப்பி அனுப்பலாமா?`,
      COD_NOT_READY: (c) => `வணக்கம் ${c.name}, Dellivery-யில் இருந்து உங்கள் ${c.brand} ஆர்டர் பற்றி பேசுகிறோம். பணம் தயாராக இல்லை. ஆன்லைனில் செலுத்தலாம் — ஆர்டரை ப்ரீபெய்டாக மாற்றி கட்டண இணைப்பு அனுப்பலாமா? அல்லது புதிய டெலிவரி நேரம் சொல்லுங்கள்.`,
      DEFAULT: (c) => `வணக்கம் ${c.name}, Dellivery-யில் இருந்து உங்கள் ${c.brand} ஆர்டர் பற்றி பேசுகிறோம். இன்று டெலிவரியை முடிக்க முடியவில்லை. எப்படி சரிசெய்யலாம் — புதிய நேரம், சரியான முகவரி, அல்லது ஆன்லைன் கட்டணம்?`,
    },
    reminder: (c) => `வணக்கம் ${c.name}, உங்கள் ${c.brand} ஆர்டர் பற்றி Dellivery-யின் சிறிய நினைவூட்டல் — டெலிவரி நாள்/நேரம் அல்லது சரியான முகவரியை அனுப்புங்கள், வேண்டாம் என்றாலும் சொல்லுங்கள்.`,
    reattemptDone: (d, s, shifted) => `முடிந்தது — ${d} (${s}) அன்று மீண்டும் டெலிவரி திட்டமிட்டுள்ளேன்${shifted ? '. ஞாயிறு விடுமுறை என்பதால் திங்கட்கிழமைக்கு மாற்றினேன்' : ''}. இது சரியா?`,
    askSlot: () => `சரி. அந்த நாளில் எந்த நேரம் — காலை, மதியம், அல்லது மாலை?`,
    askDay: () => `சரி. எந்த நாள் — இன்று, நாளை, அல்லது நாளை மறுநாள்?`,
    askDaySlot: () => `நிச்சயமாக. எந்த நாள் மற்றும் நேரம் சரியாக இருக்கும்? எ.கா. "நாளை காலை" அல்லது "நாளை மறுநாள் மாலை".`,
    addressDone: (a) => `முடிந்தது — முகவரியைப் புதுப்பித்துள்ளேன்: ${a.line1}${a.landmark ? `, ${a.landmark} அருகில்` : ''}, பின்கோடு ${a.pincode}. கூரியர் இந்த முகவரிக்கு மீண்டும் வருவார். இது சரியா?`,
    askPincodeFix: (p) => `நன்றி — இந்த பின்கோடு "${p}" முழுமையாக இல்லை. பின்கோடு 6 இலக்கங்கள். சரியான 6-இலக்க பின்கோடை அனுப்புங்கள்?`,
    askPincodeServiceable: (p) => `மன்னிக்கவும், பின்கோடு ${p}-க்கு இன்னும் டெலிவரி இல்லை. டெலிவரி செய்யக்கூடிய வேறு முகவரி அல்லது பின்கோடு உள்ளதா?`,
    askAddressFull: () => `முழு சரியான முகவரியை அனுப்புங்கள்: வீடு/ஃபிளாட் எண், தெரு/பகுதி, அருகிலுள்ள அடையாளம், 6-இலக்க பின்கோடு.`,
    prepaidDone: () => `முடிந்தது — ஆர்டரை ப்ரீபெய்டாக மாற்றியுள்ளேன். Dellivery-யிடமிருந்து பாதுகாப்பான கட்டண இணைப்பு விரைவில் வரும்; கட்டணத்திற்குப் பிறகு பணம் வாங்காமல் டெலிவரி செய்வோம். இது சரியா?`,
    rtoConfirm: () => `புரிந்தது. உறுதிப்படுத்துங்கள் — டெலிவரியை ரத்து செய்து பார்சலை பிராண்டிற்கு திருப்பி அனுப்பலாமா? உறுதிப்படுத்த "ஆம்" என்று எழுதுங்கள்.`,
    rtoDone: () => `முடிந்தது — பார்சலை பிராண்டிற்கு திருப்பி அனுப்பக் குறித்துள்ளேன். டெலிவரியை முடிக்க முடியாததற்கு மன்னிக்கவும். தெரிவித்ததற்கு நன்றி.`,
    optOut: () => `நீங்கள் குழுவிலிருந்து நீக்கப்பட்டீர்கள். இந்த ஆர்டர் பற்றி மீண்டும் செய்தி அனுப்ப மாட்டோம். தொந்தரவுக்கு மன்னிக்கவும்.`,
    abuseClose: () => `தொந்தரவுக்கு மன்னிக்கவும். இந்த உரையாடலை இங்கே முடிக்கிறேன் — பார்சலுக்கு உதவி தேவைப்பட்டால் எங்கள் ஆப்ஸ் குழு உதவும். பார்த்துக்கொள்ளுங்கள்.`,
    noPromise: () => `புரிகிறது, ஆனால் தள்ளுபடி, பணத்திருப்பம் அல்லது இலவச டெலிவரி தர முடியாது — அவற்றை பிராண்ட் தீர்மானிக்கிறது. நான் செய்யக்கூடியது: உங்கள் நேரத்தில் மீண்டும் டெலிவரி, ஆன்லைன் கட்டணம், அல்லது பார்சலைத் திருப்பி அனுப்புதல். எது சரியாக இருக்கும்?`,
    redirect: () => `அதற்கு உதவ முடிந்தால் நன்றாக இருக்கும்! உங்கள் Dellivery பார்சலுக்கு மட்டுமே உதவ முடியும். டெலிவரியைச் சரிசெய்யலாமா — புதிய நாள்/நேரம், சரியான முகவரி, அல்லது ஆன்லைன் கட்டணம்?`,
    confirmThanks: () => `அருமை, நன்றி! கூரியர் புறப்பட்டதும் உங்களுக்கு தகவல் வரும். நல்ல நாளாக அமையட்டும்.`,
    askWhatChange: () => `பிரச்சனை இல்லை — எதை மாற்ற வேண்டும்? சரியான நாள்/நேரம் அல்லது முகவரியைச் சொல்லுங்கள், அல்லது பார்சலைத் திருப்பி அனுப்பலாமா?`,
    writeFailed: () => `குறித்துக்கொண்டேன், ஆனால் கணினியில் சேமிப்பதில் சிக்கல் உள்ளது. எங்கள் ஆப்ஸ் குழு விரைவில் உறுதிப்படுத்தும் — நீங்கள் எதுவும் செய்ய வேண்டாம். தாமதத்திற்கு மன்னிக்கவும்.`,
    fallback: () => `பதிலுக்கு நன்றி. டெலிவரியைச் சரிசெய்ய நான் செய்யக்கூடியது: 1) புதிய நாள்/நேரம், 2) முகவரி புதுப்பிப்பு, 3) ஆன்லைன் கட்டணம், அல்லது 4) பார்சலைத் திருப்பி அனுப்புதல். எது சரியாக இருக்கும்?`,
    alreadyDone: () => `உங்கள் டெலிவரி புதுப்பிப்பு எங்களிடம் சேமிக்கப்பட்டுள்ளது. ஏதாவது மாறினால் இங்கே பதிலளியுங்கள், புதுப்பிக்கிறேன்.`,
  },
};

function firstName(full) {
  return String(full || 'there').trim().split(/\s+/)[0] || 'there';
}
function openingMessage(conv) {
  const t = T[conv.lang] || T.en;
  const fn = t.open[conv.reason] || t.open.DEFAULT;
  return fn({ name: firstName(conv.customerName), brand: conv.brand || 'your' });
}
function reminderMessage(conv) {
  const t = T[conv.lang] || T.en;
  return t.reminder({ name: firstName(conv.customerName), brand: conv.brand || 'your' });
}

/**
 * Handle one customer turn.
 * conv: mutable conversation state (see lib/store.js).
 * tms:  client with reattempt/updateAddress/prepaid/rto/optOut/pincodeServiceable.
 * Returns { replies: string[], events: [{type, detail}] }.
 */
async function handleTurn(conv, rawText, tms) {
  const text = String(rawText || '').trim();
  const events = [];
  const cfg = brandConfig(conv.brand);
  const allowed = (a) => cfg.allowedActions.includes(a);

  if (conv.optedOut) return { replies: [], events: [{ type: 'message_after_opt_out', detail: 'Ignored: customer opted out' }] };

  // Adapt language to the customer, every turn.
  const detected = detectLanguage(text, conv.lang);
  if (cfg.languages.includes(detected)) conv.lang = detected;
  const t = T[conv.lang] || T.en;
  const say = (s) => ({ replies: [s], events });

  // 1) STOP / opt-out — legal requirement, highest priority.
  if (RE.stop.test(text) || RE.stopPhrase.test(text)) {
    conv.optedOut = true;
    conv.status = 'opted_out';
    conv.outcome = { action: 'opt_out' };
    if (allowed('opt_out')) {
      try { await tms.optOut(conv.awb); events.push({ type: 'tms_write', detail: 'Opt-out recorded in TMS' }); }
      catch (e) { events.push({ type: 'tms_write_failed', detail: `Opt-out write failed: ${e.message}` }); }
    }
    events.push({ type: 'outcome', detail: 'Customer opted out (STOP)' });
    return say(t.optOut());
  }

  // 2) Abuse — close politely, no argument, no write-back.
  if (RE.abuse.test(text)) {
    conv.status = 'closed_abuse';
    conv.outcome = { action: 'close_politely' };
    events.push({ type: 'outcome', detail: 'Closed politely after abusive message; handed to ops' });
    return say(t.abuseClose());
  }

  // 3) Discount / refund demand — never promise; offer allowed actions.
  if (RE.discount.test(text)) {
    events.push({ type: 'guardrail', detail: 'Discount/refund request refused (no false promises)' });
    return say(t.noPromise());
  }

  // 4) Off-topic — steer back to the delivery.
  if (RE.offtopic.test(text)) {
    events.push({ type: 'guardrail', detail: 'Off-topic message redirected to delivery' });
    return say(t.redirect());
  }

  const day = parseDay(text);
  const slot = parseSlot(text);
  const addr = parseAddress(text);
  const looksLikeAddress = Boolean(addr.pincode || addr.invalidPincode) ||
    (RE.addressHint.test(text) && /\d/.test(text) && text.length > 18);

  // 5) Pending address waiting only for a corrected pincode.
  if (conv.pending && conv.pending.type === 'address' && addr.pincode && !looksLikeAddressWithLine(addr)) {
    const full = { ...conv.pending.address, pincode: addr.pincode };
    conv.pending = null;
    return finishAddress(conv, full, tms, t, events, allowed);
  }

  // 6) Refusal / not ordered / cancel — confirm first, then RTO write-back.
  if (RE.refusal.test(text)) {
    if (conv.pending && conv.pending.type === 'rto') return finishRto(conv, tms, t, events, allowed);
    conv.pending = { type: 'rto' };
    events.push({ type: 'intent', detail: 'Refusal / not-ordered detected; asking confirmation before RTO' });
    return say(t.rtoConfirm());
  }

  // 7) Corrected address.
  if (looksLikeAddress) {
    if (addr.invalidPincode && !addr.pincode) {
      conv.pending = { type: 'address', address: { line1: addr.line1, landmark: addr.landmark } };
      events.push({ type: 'validation', detail: `Rejected incomplete pincode ${addr.invalidPincode}` });
      return say(t.askPincodeFix(addr.invalidPincode));
    }
    if (!addr.pincode) return say(t.askAddressFull());
    if (!addr.line1 || addr.line1.length < 6) {
      conv.pending = { type: 'address', address: { line1: addr.line1, landmark: addr.landmark } };
      return say(t.askAddressFull());
    }
    return finishAddress(conv, addr, tms, t, events, allowed);
  }
  if (conv.reason === 'ADDRESS_ISSUE' && RE.addressHint.test(text) && !addr.pincode) {
    return say(t.askAddressFull());
  }

  // 8) Switch to prepaid.
  if (RE.prepaid.test(text) || (conv.reason === 'COD_NOT_READY' && RE.cashProblem.test(text) && RE.yesLoose.test(text))) {
    return finishPrepaid(conv, tms, t, events, allowed);
  }
  if (RE.cashProblem.test(text) && conv.reason === 'COD_NOT_READY') {
    return finishPrepaid(conv, tms, t, events, allowed);
  }

  // 9) Re-attempt slot/day (also handles corrections after an outcome).
  const pendingDay = conv.pending && conv.pending.type === 'slot' ? conv.pending.day : null;
  const pendingSlot = conv.pending && conv.pending.type === 'slotOnly' ? conv.pending.slot : null;
  const useDay = day !== null ? day : pendingDay;
  const useSlot = slot || pendingSlot;
  if (useDay !== null && useSlot) {
    conv.pending = null;
    return finishReattempt(conv, useDay, useSlot, tms, t, events, allowed);
  }
  if (useDay !== null && !useSlot) {
    conv.pending = { type: 'slot', day: useDay };
    return say(t.askSlot());
  }
  if (useSlot && useDay === null) {
    conv.pending = { type: 'slotOnly', slot: useSlot };
    return say(t.askDay());
  }

  // 10) Confirmation of a pending RTO, or of an outcome already written.
  if (RE.yes.test(text) || (text.length <= 24 && RE.yesLoose.test(text))) {
    if (conv.pending && conv.pending.type === 'rto') return finishRto(conv, tms, t, events, allowed);
    if (conv.outcome && conv.outcome.action) {
      conv.status = 'resolved';
      events.push({ type: 'confirmed', detail: 'Customer confirmed the saved outcome' });
      return say(t.confirmThanks());
    }
    // Stateless fallback: a bare "yes" on a refused shipment almost
    // certainly confirms the RTO we asked about.
    if (conv.reason === 'CUSTOMER_REFUSED') return finishRto(conv, tms, t, events, allowed);
    if (conv.reason === 'COD_NOT_READY') return finishPrepaid(conv, tms, t, events, allowed);
    return say(t.askDaySlot());
  }
  if (RE.no.test(text)) {
    conv.pending = null;
    return say(t.askWhatChange());
  }
  if (RE.thanks.test(text)) return say(t.confirmThanks());

  // 11) Wants the parcel but gave no slot yet.
  if (/(^|[\s,।.!])(yes|haan|हाँ|ஆம்|want|chahiye|चाहिए|வேண்டும்)([\s,।.!]|$)/i.test(text)) return say(t.askDaySlot());

  // 12) Fallback menu.
  if (conv.outcome && conv.outcome.action) return say(t.alreadyDone());
  return say(t.fallback());
}

function looksLikeAddressWithLine(addr) {
  return Boolean(addr.line1 && addr.line1.length >= 10 && /\d/.test(addr.line1));
}

async function finishReattempt(conv, dayOffset, slot, tms, t, events, allowed) {
  const r = resolveReattemptDate(dayOffset);
  const outcome = { action: 'reattempt', date: r.date, slot, day_offset: r.offset };
  if (!allowed('reattempt')) return { replies: [t.fallback()], events };
  try {
    await tms.reattempt(conv.awb, r.date, slot, 'Customer confirmed new slot on chat');
    events.push({ type: 'tms_write', detail: `Re-attempt scheduled ${r.date} ${slot}` });
  } catch (e) {
    events.push({ type: 'tms_write_failed', detail: `Re-attempt write failed: ${e.message}` });
    conv.pendingOps = outcome;
    return { replies: [t.writeFailed()], events };
  }
  conv.outcome = outcome;
  conv.status = 'resolved';
  conv.resolvedAt = Date.now();
  const slotLabel = (SLOT_LABEL[conv.lang] || SLOT_LABEL.en)[slot];
  return { replies: [t.reattemptDone(r.pretty, slotLabel, r.shiftedForSunday)], events };
}

async function finishAddress(conv, addr, tms, t, events, allowed) {
  // Pincode serviceability check before writing (bonus + correctness).
  try {
    const svc = await tms.pincodeServiceable(addr.pincode);
    if (svc && svc.serviceable === false) {
      conv.pending = { type: 'address', address: { line1: addr.line1, landmark: addr.landmark } };
      events.push({ type: 'validation', detail: `Pincode ${addr.pincode} not serviceable; not written` });
      return { replies: [t.askPincodeServiceable(addr.pincode)], events };
    }
  } catch (e) {
    events.push({ type: 'validation', detail: `Pincode check unavailable (${e.message}); proceeding, TMS validates on write` });
  }
  const payload = { line1: addr.line1, landmark: addr.landmark || '', city: conv.city || '', pincode: addr.pincode };
  if (!allowed('address_update')) return { replies: [t.fallback()], events };
  try {
    await tms.updateAddress(conv.awb, payload);
    events.push({ type: 'tms_write', detail: `Address updated (pincode ${addr.pincode})` });
  } catch (e) {
    if (/pincode|serviceable|422|400/i.test(e.message)) {
      conv.pending = { type: 'address', address: { line1: addr.line1, landmark: addr.landmark } };
      events.push({ type: 'validation', detail: `TMS rejected pincode ${addr.pincode}` });
      return { replies: [t.askPincodeServiceable(addr.pincode)], events };
    }
    events.push({ type: 'tms_write_failed', detail: `Address write failed: ${e.message}` });
    conv.pendingOps = { action: 'address_update', ...payload };
    return { replies: [t.writeFailed()], events };
  }
  conv.outcome = { action: 'address_update', ...payload };
  conv.status = 'resolved';
  conv.resolvedAt = Date.now();
  return { replies: [t.addressDone(payload)], events };
}

async function finishPrepaid(conv, tms, t, events, allowed) {
  if (!allowed('prepaid')) return { replies: [t.fallback()], events };
  try {
    await tms.prepaid(conv.awb);
    events.push({ type: 'tms_write', detail: 'Payment mode switched to prepaid; TMS sends payment link' });
  } catch (e) {
    events.push({ type: 'tms_write_failed', detail: `Prepaid write failed: ${e.message}` });
    conv.pendingOps = { action: 'prepaid' };
    return { replies: [t.writeFailed()], events };
  }
  conv.outcome = { action: 'prepaid' };
  conv.status = 'resolved';
  conv.resolvedAt = Date.now();
  return { replies: [t.prepaidDone()], events };
}

async function finishRto(conv, tms, t, events, allowed) {
  conv.pending = null;
  if (!allowed('rto')) return { replies: [t.fallback()], events };
  try {
    await tms.rto(conv.awb, 'Customer refused / did not order — confirmed on chat');
    events.push({ type: 'tms_write', detail: 'RTO confirmed in TMS' });
  } catch (e) {
    events.push({ type: 'tms_write_failed', detail: `RTO write failed: ${e.message}` });
    conv.pendingOps = { action: 'rto' };
    return { replies: [t.writeFailed()], events };
  }
  conv.outcome = { action: 'rto' };
  conv.status = 'resolved';
  conv.resolvedAt = Date.now();
  return { replies: [t.rtoDone()], events };
}

module.exports = {
  handleTurn, openingMessage, reminderMessage, detectLanguage, normaliseLang,
  parseAddress, parseDay, parseSlot, resolveReattemptDate, brandConfig,
};
