// Understanding what the citizen said, typed or pressed.
// Layer 1: keypad digits + keyword rules in Tamil, Hindi and English (offline, free, instant).
// Layer 2 (optional): a local open LLM via Ollama for free-form answers the rules miss.
// Layer 3: if both fail twice, hand off to a human. The AI never guesses.
// Pilot: speech arrives as text from Bhashini ASR in any of the 22 scheduled languages.

const END = '(?=[\\s,.!?]|$)';
const YES = new RegExp('^(1|yes|y|ha+n?|haan|han|ji|ok|okay|theek|thik|sahi|correct|aam|aama|aamaa|aamam|sari|seri|हाँ|हां|जी|ठीक|सही|ஆம்|ஆமா|ஆமாம்|சரி)' + END, 'i');
const NO = new RegExp('^(2|no|n|nahi|nahin|na|nope|illai|illa|venda|vendam|नहीं|ना|गलत|இல்லை|இல்ல|வேண்டாம்)' + END, 'i');

const WORD_NUM = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  pachas: 50, saath: 60, sattar: 70, assi: 80, 'पचास': 50, 'साठ': 60, 'सत्तर': 70, 'अस्सी': 80,
  'ஐம்பது': 50, 'அறுபது': 60, 'எழுபது': 70, 'எண்பது': 80, aimbathu: 50, arubathu: 60, ezhubathu: 70, enbathu: 80,
  'ஒன்று': 1, 'இரண்டு': 2, 'மூன்று': 3, 'நான்கு': 4, 'ஐந்து': 5,
};

function parseNumber(text) {
  const t = text.toLowerCase();
  const d = t.match(/\d+(\.\d+)?/);
  if (d) return parseFloat(d[0]);
  let total = null;
  for (const w of t.split(/[\s-]+/)) if (w in WORD_NUM) total = (total || 0) + WORD_NUM[w];
  return total;
}

function yesNo(text) {
  if (YES.test(text)) return { value: true, confidence: 0.98 };
  if (NO.test(text)) return { value: false, confidence: 0.98 };
  return null;
}

const rules = {
  consent: yesNo, confirm: yesNo, recordsConsent: yesNo, apply: yesNo, pension: yesNo,
  age(text) {
    const n = parseNumber(text);
    if (n != null && n >= 18 && n <= 110) return { value: Math.round(n), confidence: /\d/.test(text) ? 0.95 : 0.8 };
    return null;
  },
  marital(text) {
    const t = text.toLowerCase();
    if (/^2$|widow|vidhwa|vidhva|vidhava|विधवा|विधुर|vidhur|pati nahi|पति नहीं|husband (died|passed|is dead|expired|no more)|wife (died|passed)|guzar|gujar|गुजर|मृत्यु|मौत|मर गए|नहीं रहे|स्वर्ग|nahi rahe|விதவை|கைம்பெண்|கணவர் இல்லை|கணவன் இல்லை|இறந்து|இறந்த|kanavar illai|purushan illa|irandhu|iranthu/.test(t)) return { value: 'widowed', confidence: 0.95 };
    if (/^3$|single|unmarried|never married|avivahit|अविवाहित|kunwara|कुंवारा|திருமணமாகாத|கல்யாணம் ஆகல|kalyanam aagala|kalyanam agala/.test(t)) return { value: 'single', confidence: 0.92 };
    if (/^1$|married|shaadi|shadi|शादी|vivahit|विवाहित|திருமணம்|திருமணமான|கல்யாணம் ஆச்சு|kalyanam aachu|kalyanam achu/.test(t)) return { value: 'married', confidence: 0.92 };
    return null;
  },
  disability(text) {
    const t = text.toLowerCase().trim();
    if (/^1$|blind|see|eye|vision|sight|andha|अंधा|दिख|आंख|आँख|கண்|பார்வை|kan theriy|paarvai/.test(t)) return { value: 'seeing', confidence: 0.93 };
    if (/^2$|deaf|hear|\bears?\b|behra|बहरा|सुन|कान|காது|கேட்க|kaathu|kadhu|ketka/.test(t)) return { value: 'hearing', confidence: 0.93 };
    if (/^3$|walk|leg|wheelchair|crutch|paralys|chal nahi|चल|पैर|लकवा|நடக்க|கால்|சக்கர நாற்காலி|nadakka|kaal/.test(t)) return { value: 'walking', confidence: 0.93 };
    if (/^4$|other|दूसरा|अन्य|வேறு|veru/.test(t)) return { value: 'other', confidence: 0.85 };
    if (/^0$|^none|^no\b|nothing|no problem|koi nahi|कोई नहीं|^नहीं|^இல்லை|எதுவும் இல்லை|^illai|ethuvum illai|^nahi/.test(t)) return { value: 'none', confidence: 0.92 };
    return null;
  },
};

const LLM_TASK = {
  age: "the person's age in years as an integer",
  marital: 'marital status: one of "married", "widowed", "single"',
  disability: 'main physical difficulty: one of "seeing", "hearing", "walking", "other", "none"',
  pension: 'whether they already receive a monthly pension: true or false',
  consent: 'whether the person agreed: true or false',
  confirm: 'whether the person confirmed: true or false',
  recordsConsent: 'whether the person agreed: true or false',
  apply: 'whether the person agreed: true or false',
};

async function llmExtract(slot, text) {
  const model = process.env.OLLAMA_MODEL;
  if (!model) return null;
  const url = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434') + '/api/generate';
  const prompt = `A citizen answered a government welfare helpline question. The answer may be in Tamil, Hindi, English or any Indian language, possibly mixed.\n` +
    `Extract ${LLM_TASK[slot]}.\nAnswer: """${text.slice(0, 300)}"""\n` +
    `Reply ONLY with JSON: {"value": <value or null>, "confidence": <0 to 1>}. Use null if unsure.`;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const r = await fetch(url, {
      method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, format: 'json', options: { temperature: 0 } }),
    });
    clearTimeout(timer);
    const j = JSON.parse((await r.json()).response);
    if (j.value === null || j.value === undefined || typeof j.confidence !== 'number') return null;
    return { value: j.value, confidence: Math.min(j.confidence, 0.85), via: 'llm:' + model };
  } catch {
    return null; // LLM down or slow: fall through to human handoff, never block the citizen
  }
}

const CONFIDENCE_FLOOR = 0.7;
// Hindi text arrives in different Unicode forms (ज़ as one code point, or ज + nukta). Strip the nukta.
const normalise = (t) => t.normalize('NFD').replace(/़/g, '').normalize('NFC').trim();

async function understand(slot, text, { asrNoise } = {}) {
  text = normalise(text);
  if (asrNoise) text = text.split('').reverse().join('').replace(/[aeiou0-9]/gi, '~'); // simulate a bad line / dialect miss
  const r = rules[slot] ? rules[slot](text) : null;
  if (r && r.confidence >= CONFIDENCE_FLOOR) return { ...r, via: 'rules', heard: text };
  const l = await llmExtract(slot, text);
  if (l && l.confidence >= CONFIDENCE_FLOOR) return { ...l, heard: text };
  return { value: null, confidence: r ? r.confidence : 0, via: 'none', heard: text };
}

module.exports = { understand };
