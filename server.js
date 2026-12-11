// Haq: welfare entitlement agent for elderly and differently abled citizens (Round 1 prototype).
// Zero dependencies: `node server.js` then open http://localhost:3000
// All data is synthetic. No API keys needed. A local LLM is optional (set OLLAMA_MODEL).

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { understand } = require('./lib/nlu');
const { evaluate, RULES_VERSION } = require('./lib/rules');
const { fetchRecords, RegistryDownError, PERSONAS } = require('./lib/registries');
const { P, SMS, OFFICIAL, SENDER } = require('./lib/prompts');
const ai = require('./lib/ai');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');
const KEY_FILE = path.join(DATA_DIR, 'signing.key');

// ---------- store ----------
function freshStore() {
  return { sessions: {}, applications: [], tickets: [], sms: [], audit: [], outbound: [], toggles: { registryDown: false, nameMismatch: false, asrNoise: false }, idem: {}, seq: 4820 };
}
let db = freshStore();
try { db = { ...freshStore(), ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) }; } catch {}
fs.mkdirSync(DATA_DIR, { recursive: true });
// Signing key for application packets. In production: an HSM / KMS key held by the state, never in code.
let SIGNING_KEY;
try { SIGNING_KEY = fs.readFileSync(KEY_FILE, 'utf8'); } catch { SIGNING_KEY = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(KEY_FILE, SIGNING_KEY); }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 1)), 200);
}

const now = () => new Date().toISOString();
const mask = (phone) => 'XXXXXX' + String(phone).slice(-4);
const nextRef = () => 'HQ-' + ++db.seq;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- tamper-evident audit log (hash chain; no names stored) ----------
function audit(actor, action, details = {}) {
  const prev = db.audit.length ? db.audit[db.audit.length - 1].hash : 'GENESIS';
  const entry = { i: db.audit.length, ts: now(), actor, action, details, prev };
  entry.hash = sha(prev + JSON.stringify({ ...entry, hash: undefined })).slice(0, 16);
  db.audit.push(entry);
}
function verifyAudit() {
  let prev = 'GENESIS';
  for (const e of db.audit) {
    const h = sha(prev + JSON.stringify({ ...e, hash: undefined })).slice(0, 16);
    if (e.prev !== prev || e.hash !== h) return { ok: false, brokenAt: e.i };
    prev = e.hash;
  }
  return { ok: true, entries: db.audit.length };
}

// ---------- signed application packets: any edit after collection is detected ----------
function canonical(app) {
  return JSON.stringify({ id: app.id, phone: app.phone, answers: app.answers, records: app.records ? sha(JSON.stringify(app.records)) : null,
    eligible: app.evaluation ? app.evaluation.eligible.map((r) => r.id) : [], rulesVersion: app.evaluation?.rulesVersion || null });
}
const sign = (app) => { app.signature = crypto.createHmac('sha256', SIGNING_KEY).update(canonical(app)).digest('hex'); };
const signatureOk = (app) => !app.signature || !app.answers ? true :
  crypto.timingSafeEqual(Buffer.from(app.signature, 'hex'), crypto.createHmac('sha256', SIGNING_KEY).update(canonical(app)).digest());

function sendSms(phone, text) {
  db.sms.push({ id: crypto.randomUUID(), ts: now(), phone, dir: 'out', from: SENDER, text });
  audit('system', 'sms.sent', { to: mask(phone), from: SENDER, chars: text.length });
}

function ticket(phone, reason, ctx, note) {
  const t = { id: 'TK-' + (db.tickets.length + 101), ts: now(), phone, lang: ctx?.lang || 'ta', reason, note, mode: ctx?.mode, status: 'OPEN', slaHours: reason === 'SCAM_REPORT' ? 2 : 24 };
  db.tickets.push(t);
  audit('agent', reason === 'SCAM_REPORT' ? 'scam.reported' : 'handoff.human', { ticket: t.id, reason, phone: mask(phone) });
  return t;
}

// ---------- the conversation engine ----------
const QUESTIONS = ['AGE', 'MARITAL', 'DISABILITY', 'PENSION'];
const SLOT = { AGE: 'age', MARITAL: 'marital', DISABILITY: 'disability', PENSION: 'pension', CONSENT: 'consent', CONFIRM: 'confirm', RECORDS_CONSENT: 'recordsConsent', APPLY: 'apply', STATUS_MENU: 'consent' };
const ANSWER_KEY = { AGE: 'age', MARITAL: 'marital', DISABILITY: 'disability', PENSION: 'pension' };

function questionPrompt(s) {
  const p = P[s.lang];
  return { AGE: p.age, MARITAL: p.marital, DISABILITY: p.disability, PENSION: p.pension, CONFIRM: p.confirm(s.answers, p.labels), RECORDS_CONSENT: p.recordsConsent }[s.state];
}

function activeApp(phone) {
  return [...db.applications].reverse().find((a) => a.phone === phone && a.status !== 'WITHDRAWN');
}

function startCall({ phone, lang = 'ta', mode = 'ivr', operator }) {
  const p = P[lang] || P.ta;
  lang = P[lang] ? lang : 'ta';
  if (mode === 'ivr') db.outbound.push({ phone, ts: now(), from: OFFICIAL }); // Haq only ever calls back from the official number
  const existing = Object.values(db.sessions).find((s) => s.phone === phone && s.state !== 'DONE');
  if (existing && QUESTIONS.concat(['CONFIRM', 'RECORDS_CONSENT']).includes(existing.state)) {
    Object.assign(existing, { lang, mode, operator, dropped: false });
    audit('citizen', 'session.resumed', { session: existing.id, atState: existing.state, phone: mask(phone) });
    const step = Math.min(QUESTIONS.indexOf(existing.state) + 1 || 4, 4);
    return reply(existing, p.resumed(step) + ' ' + questionPrompt(existing));
  }
  const s = { id: crypto.randomUUID().slice(0, 8), phone, lang, mode, operator, state: 'CONSENT', answers: {}, fails: 0, startedAt: now() };
  db.sessions[s.id] = s;
  audit('citizen', { kiosk: 'kiosk.session.start', sms: 'sms.session.start' }[mode] || 'missed_call.callback', { session: s.id, phone: mask(phone), mode, from: mode === 'ivr' ? OFFICIAL : null, operator: operator || null });
  const app = activeApp(phone);
  if (app && mode !== 'kiosk') {
    s.state = 'STATUS_MENU';
    return reply(s, p.status(app.id, p.statusLabel[app.status] || app.status));
  }
  return reply(s, { kiosk: p.welcomeAssisted(operator || 'the operator'), sms: p.welcomeSms }[mode] || p.welcome);
}

function reply(s, prompt, extra = {}) {
  s.lastPrompt = prompt;
  if (s.mode === 'sms') db.sms.push({ id: crypto.randomUUID(), ts: now(), phone: s.phone, dir: 'out', from: SENDER, text: prompt });
  save();
  return { sessionId: s.id, state: s.state, prompt, answers: s.answers, done: s.state === 'DONE', ...extra };
}

function scamReport(phone, ctx, note) {
  const t = ticket(phone, 'SCAM_REPORT', ctx, note || 'Citizen pressed 9: suspicious caller claiming to be Haq. Forwarded to cyber crime helpline 1930.');
  sendSms(phone, SMS[ctx?.lang || 'ta'].scam(t.id));
  return t;
}

async function turn(s, input) {
  const p = P[s.lang];
  input = String(input || '').trim();
  if (s.mode === 'sms') db.sms.push({ id: crypto.randomUUID(), ts: now(), phone: s.phone, dir: 'in', text: input });

  // Anti-scam: "9" at any point reports a scam and the conversation continues where it was.
  if (input === '9') {
    const t = scamReport(s.phone, s);
    return reply(s, p.scamAck(t.id) + ' ' + (questionPrompt(s) || ''), { scamReport: t.id });
  }

  const slot = SLOT[s.state];
  if (!slot) return reply(s, p.declined);
  const u = await understand(slot, input, { asrNoise: db.toggles.asrNoise && s.mode !== 'sms' && QUESTIONS.includes(s.state) });
  audit('agent', 'nlu', { session: s.id, state: s.state, via: u.via, confidence: +u.confidence.toFixed(2), understood: u.value !== null });

  if (u.value === null) {
    s.fails++;
    if (s.fails >= 2) {
      s.state = 'DONE';
      const t = ticket(s.phone, 'LOW_CONFIDENCE', s, `Could not understand answer at step ${Object.keys(s.answers).length + 1}/4 after 2 tries. Saved answers kept.`);
      sendSms(s.phone, SMS[s.lang].handoff(t.id));
      return reply(s, p.handoff, { handoff: t.id, heard: u.heard });
    }
    return reply(s, p.retry + ' ' + (questionPrompt(s) || s.lastPrompt), { lowConfidence: true, heard: u.heard });
  }
  s.fails = 0;

  switch (s.state) {
    case 'STATUS_MENU':
      if (!u.value) { s.state = 'DONE'; return reply(s, p.declined); }
      s.state = 'CONSENT';
      return reply(s, s.mode === 'sms' ? p.welcomeSms : p.welcome);

    case 'CONSENT':
      if (!u.value) {
        s.state = 'DONE';
        audit('citizen', 'consent.refused', { session: s.id });
        delete db.sessions[s.id];
        return reply(s, p.stopped);
      }
      audit('citizen', 'consent.given', { session: s.id, purpose: 'welfare-eligibility-check', scope: ['age', 'marital', 'disability', 'pension'], channel: s.mode, assistedBy: s.operator || null, retention: '90 days' });
      s.state = 'AGE';
      return reply(s, questionPrompt(s));

    case 'AGE': case 'MARITAL': case 'DISABILITY': case 'PENSION': {
      s.answers[ANSWER_KEY[s.state]] = u.value;
      const i = QUESTIONS.indexOf(s.state);
      s.state = i < 3 ? QUESTIONS[i + 1] : 'CONFIRM';
      return reply(s, questionPrompt(s), { heard: u.heard });
    }

    case 'CONFIRM':
      if (!u.value) { s.answers = {}; s.state = 'AGE'; return reply(s, questionPrompt(s)); }
      s.state = 'RECORDS_CONSENT';
      return reply(s, questionPrompt(s));

    case 'RECORDS_CONSENT': {
      if (!u.value) {
        s.state = 'DONE';
        audit('citizen', 'consent.records.refused', { session: s.id });
        ticket(s.phone, 'RECORDS_CONSENT_DENIED', s, 'Prefers in-person document check. Answers: ' + JSON.stringify(s.answers));
        return reply(s, p.recordsDenied);
      }
      audit('citizen', 'consent.records.given', { session: s.id, sources: ['UIDAI e-KYC (name, DOB, bank seeding)', 'TN PDS smart card', 'UDID disability ID', 'CRS death record', 'NSAP pension list'], purpose: 'verify eligibility for this application only', validFor: '30 days' });
      let records;
      try {
        records = fetchRecords(s.phone, db.toggles);
      } catch (e) {
        if (!(e instanceof RegistryDownError)) throw e;
        const app = createApp(s, null, 'PENDING_SYNC');
        app.syncAttempts = 1; app.lastError = e.message;
        audit('system', 'registry.timeout', { app: app.id, error: e.message, action: 'queued for retry' });
        sendSms(s.phone, SMS[s.lang].pending(app.id));
        s.state = 'DONE';
        return reply(s, p.pendingSync(app.id), { appId: app.id });
      }
      if (!records) {
        s.state = 'DONE';
        ticket(s.phone, 'NO_RECORDS', s, 'No registry match for this phone. Needs enrolment help at e-Sevai centre.');
        return reply(s, p.noRecords);
      }
      const ev = evaluate(s.answers, records);
      s.records = records; s.evaluation = ev;
      audit('agent', 'eligibility.evaluated', { session: s.id, rulesVersion: RULES_VERSION, eligible: ev.eligible.map((r) => r.id), flags: ev.flags.length, nameMatch: +ev.nameScore.toFixed(2) });
      if (!ev.eligible.length) {
        s.state = 'DONE';
        ticket(s.phone, 'NONE_ELIGIBLE', s, 'No scheme matched; helper to explain and explore other options.');
        return reply(s, p.noneEligible, { evaluation: ev });
      }
      s.state = 'APPLY';
      return reply(s, (ev.flags.length ? p.flagged + ' ' : '') + p.result(ev.eligible.map((r) => r.name[s.lang])), { evaluation: ev });
    }

    case 'APPLY': {
      s.state = 'DONE';
      if (!u.value) { audit('citizen', 'apply.declined', { session: s.id }); return reply(s, p.declined); }
      const app = createApp(s, s.evaluation, 'UNDER_REVIEW');
      sendSms(s.phone, SMS[s.lang].submitted(app.id));
      return reply(s, p.submitted(app.id), { appId: app.id });
    }
  }
  return reply(s, p.declined);
}

// Fraud signals: a middleman filing many applications, or repeat filings for one phone.
function fraudChecks(app) {
  const flags = [];
  const tenMin = Date.now() - 10 * 60 * 1000;
  if (app.operator) {
    const n = db.applications.filter((a) => a.operator === app.operator && new Date(a.ts).getTime() > tenMin).length;
    if (n >= 3) flags.push(`Unusual volume: ${n} applications by operator "${app.operator}" in 10 min (possible middleman)`);
  }
  const same = db.applications.filter((a) => a.phone === app.phone && a.id !== app.id && !['WITHDRAWN', 'REJECTED'].includes(a.status)).length;
  if (same) flags.push(`${same} other open application(s) for the same phone`);
  return flags;
}

function createApp(s, ev, status) {
  const app = {
    id: nextRef(), ts: now(), phone: s.phone, lang: s.lang, mode: s.mode, operator: s.operator || null,
    answers: { ...s.answers }, records: s.records || null, evaluation: ev, status, history: [],
  };
  db.applications.push(app);
  app.fraudFlags = fraudChecks(app);
  if (status === 'UNDER_REVIEW' && ((ev && ev.flags.length) || app.fraudFlags.length)) status = 'NEEDS_VERIFICATION';
  app.status = status;
  app.history.push({ ts: now(), status, by: 'agent' });
  sign(app);
  if (ev) attachSummary(app);
  audit('agent', 'application.created', { app: app.id, status, schemes: ev ? ev.eligible.map((r) => r.id) : [], fraudFlags: app.fraudFlags.length, signed: true, phone: mask(s.phone) });
  return app;
}

async function attachSummary(app) {
  const s = await ai.caseSummary(app);
  app.aiSummary = s;
  audit('agent', 'ai.case_summary', { app: app.id, by: s.by, note: 'draft for officer, not a decision' });
  save();
}

function setStatus(app, status, by, note) {
  app.status = status;
  app.history.push({ ts: now(), status, by, note });
}

// ---------- background retry for apps waiting on a registry (exponential backoff) ----------
setInterval(() => {
  for (const app of db.applications.filter((a) => a.status === 'PENDING_SYNC')) {
    const wait = Math.min(5000 * 2 ** ((app.syncAttempts || 1) - 1), 40000);
    if (Date.now() - new Date(app.lastTry || app.ts).getTime() < wait) continue;
    app.lastTry = now();
    try {
      const records = fetchRecords(app.phone, db.toggles);
      app.syncAttempts = (app.syncAttempts || 1) + 1;
      if (!records) { setStatus(app, 'WITHDRAWN', 'system', 'no records'); ticket(app.phone, 'NO_RECORDS', app); continue; }
      const ev = evaluate(app.answers, records);
      app.records = records; app.evaluation = ev;
      sign(app);
      if (!ev.eligible.length) {
        setStatus(app, 'REJECTED', 'system', 'no scheme matched');
        ticket(app.phone, 'NONE_ELIGIBLE', app, 'After sync: no scheme matched.');
      } else {
        attachSummary(app);
        setStatus(app, ev.flags.length || app.fraudFlags.length ? 'NEEDS_VERIFICATION' : 'UNDER_REVIEW', 'system', 'records synced');
        sendSms(app.phone, SMS[app.lang].synced(app.id, ev.eligible.map((r) => r.name[app.lang]).join(', ')));
      }
      audit('system', 'registry.sync.ok', { app: app.id, attempt: app.syncAttempts, eligible: ev.eligible.map((r) => r.id) });
    } catch (e) {
      app.syncAttempts = (app.syncAttempts || 1) + 1;
      app.lastError = e.message;
      audit('system', 'registry.sync.retry', { app: app.id, attempt: app.syncAttempts, error: e.message });
      if (app.syncAttempts === 4) ticket(app.phone, 'REGISTRY_STUCK', app, `Registry still failing after 4 tries for ${app.id}. Ops alerted.`);
    }
    save();
  }
}, 2000);

// ---------- inbound SMS outside a session: STOP withdraws consent and purges data; STATUS replies ----------
function inboundSms(phone, text) {
  db.sms.push({ id: crypto.randomUUID(), ts: now(), phone, dir: 'in', text });
  const t = text.trim().toUpperCase();
  const app = activeApp(phone);
  const lang = app?.lang || 'ta';
  if (['STOP', 'ரத்து', 'रोको'].includes(t)) {
    let purged = 0;
    for (const a of db.applications.filter((a) => a.phone === phone && !['APPROVED', 'REJECTED', 'WITHDRAWN'].includes(a.status))) {
      a.answers = null; a.records = null; a.evaluation = null; a.aiSummary = null; setStatus(a, 'WITHDRAWN', 'citizen', 'consent withdrawn by SMS'); purged++;
    }
    for (const s of Object.values(db.sessions)) if (s.phone === phone) delete db.sessions[s.id];
    audit('citizen', 'consent.withdrawn', { phone: mask(phone), applicationsPurged: purged, note: 'personal data deleted; audit keeps only masked phone + hashes' });
    sendSms(phone, SMS[lang].withdrawn);
  } else if (t === 'STATUS') {
    sendSms(phone, app ? `Haq: ${app.id}: ${P[lang].statusLabel[app.status]}` : 'Haq: No application found. Give a missed call to start.');
  } else if (t === '9') {
    scamReport(phone, { lang });
  } else {
    sendSms(phone, 'Haq: Reply STATUS or STOP, or 9 to report a scam. Give a missed call to talk.');
  }
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }
async function body(req) {
  let b = '';
  for await (const c of req) { b += c; if (b.length > 1e5) throw new Error('too large'); }
  return b ? JSON.parse(b) : {};
}
// Idempotency: a kiosk that was offline may replay the same request; we answer once.
function idem(key, fn) {
  if (key && db.idem[key]) return { ...db.idem[key], replayed: true };
  const r = fn();
  const store = (v) => { if (key) { db.idem[key] = v; const ks = Object.keys(db.idem); if (ks.length > 500) delete db.idem[ks[0]]; } return v; };
  return r instanceof Promise ? r.then(store) : store(r);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      const f = path.join(__dirname, 'public', url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^([\\/])+/, ''));
      if (!f.startsWith(path.join(__dirname, 'public'))) return send(res, 403, {});
      return fs.readFile(f, (err, data) => {
        if (err) return send(res, 404, { error: 'not found' });
        res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
        res.end(data);
      });
    }
    const b = req.method === 'POST' ? await body(req) : {};
    switch (url.pathname) {
      case '/api/state':
        return send(res, 200, {
          applications: db.applications.map((a) => ({ ...a, signatureOk: signatureOk(a) })), tickets: db.tickets, sms: db.sms.slice(-80), audit: db.audit.slice(-80),
          toggles: db.toggles, personas: PERSONAS, llm: process.env.OLLAMA_MODEL || null, rulesVersion: RULES_VERSION, official: OFFICIAL, sender: SENDER,
        });
      case '/api/call':
        if (!/^\d{10}$/.test(b.phone || '')) return send(res, 400, { error: 'phone must be 10 digits' });
        return send(res, 200, await idem(b.idemKey, () => startCall(b)));
      case '/api/turn': {
        const s = db.sessions[b.sessionId];
        if (!s) return send(res, 404, { error: 'session ended', prompt: 'Session ended. Please call again.' });
        return send(res, 200, await idem(b.idemKey, () => turn(s, b.input)));
      }
      case '/api/hangup': {
        const s = db.sessions[b.sessionId];
        if (s && s.state !== 'DONE') { s.dropped = true; audit('citizen', 'call.dropped', { session: s.id, atState: s.state, answersKept: Object.keys(s.answers).length }); save(); }
        return send(res, 200, { ok: true });
      }
      case '/api/sms':
        inboundSms(b.phone, b.text || ''); save();
        return send(res, 200, { ok: true });
      // Citizen got a suspicious call and gives a missed call to the official number to check it.
      case '/api/verify-call': {
        const lang = P[b.lang] ? b.lang : 'ta';
        const recent = db.outbound.some((o) => o.phone === b.phone && Date.now() - new Date(o.ts).getTime() < 15 * 60 * 1000 && b.callerNumber === OFFICIAL);
        audit('citizen', 'call.verification', { phone: mask(b.phone), claimedCaller: b.callerNumber, genuine: recent });
        save();
        return send(res, 200, { genuine: recent, prompt: recent ? P[lang].verifyReal : P[lang].verifyFake });
      }
      case '/api/scam-report': {
        const t = scamReport(b.phone, { lang: P[b.lang] ? b.lang : 'ta' }, `Scam call from ${b.callerNumber || 'unknown number'}: "${(b.note || '').slice(0, 160)}"`);
        save();
        return send(res, 200, { ticket: t.id, prompt: P[P[b.lang] ? b.lang : 'ta'].scamAck(t.id) });
      }
      case '/api/officer/decide': {
        const app = db.applications.find((a) => a.id === b.appId);
        if (!app) return send(res, 404, { error: 'no such application' });
        if (!['UNDER_REVIEW', 'NEEDS_VERIFICATION'].includes(app.status)) return send(res, 409, { error: 'not awaiting decision' });
        if (!signatureOk(app)) return send(res, 409, { error: 'Signature check FAILED: this application was changed after the citizen gave it. Do not approve. Re-verify with the citizen and report to the security team.' });
        if (b.decision === 'reject' && !(b.reason || '').trim()) return send(res, 400, { error: 'A reason is required to reject' });
        if (b.decision === 'approve' && app.status === 'NEEDS_VERIFICATION' && !(b.reason || '').trim())
          return send(res, 400, { error: 'This case is flagged: write how you verified it before approving' });
        const officer = b.officer || 'Special Tahsildar (SSS), Vikravandi';
        setStatus(app, b.decision === 'approve' ? 'APPROVED' : 'REJECTED', officer, b.reason);
        audit('officer', 'application.' + (b.decision === 'approve' ? 'approved' : 'rejected'), { app: app.id, officer, reason: b.reason || null, agentRecommended: app.evaluation?.eligible.map((r) => r.id), signatureVerified: true });
        const aiText = await ai.explain(app, b.decision, b.reason);
        if (aiText) audit('agent', 'ai.citizen_explanation', { app: app.id, by: aiText.by });
        sendSms(app.phone, aiText ? 'Haq: ' + app.id + ': ' + aiText.text : b.decision === 'approve' ? SMS[app.lang].approved(app.id) : SMS[app.lang].rejected(app.id, b.reason));
        save();
        return send(res, 200, { ok: true });
      }
      // Demo of an insider attack: someone edits the collected answers directly in the database.
      case '/api/app/tamper': {
        const app = db.applications.find((a) => a.id === b.appId);
        if (app?.answers) { app.answers.age = (app.answers.age || 60) + 15; app.answers.disability = 'walking'; save(); }
        return send(res, 200, { signatureOk: app ? signatureOk(app) : null });
      }
      case '/api/ticket/resolve': {
        const t = db.tickets.find((x) => x.id === b.id);
        if (t) { t.status = 'RESOLVED'; t.resolution = b.note || 'handled'; audit('helper', 'ticket.resolved', { ticket: t.id }); save(); }
        return send(res, 200, { ok: true });
      }
      case '/api/toggles':
        Object.assign(db.toggles, b);
        audit('ops', 'toggles.changed', { ...db.toggles });
        save();
        return send(res, 200, db.toggles);
      case '/api/audit/verify':
        return send(res, 200, verifyAudit());
      case '/api/audit/tamper':
        if (db.audit.length > 1) { db.audit[1].details.tampered = true; save(); }
        return send(res, 200, verifyAudit());
      case '/api/reset':
        db = freshStore(); save();
        return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'unknown route' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'internal error', detail: e.message });
  }
});

server.listen(PORT, () => {
  console.log(`Haq prototype running at http://localhost:${PORT}`);
  console.log(process.env.OLLAMA_MODEL ? `LLM fallback: Ollama ${process.env.OLLAMA_MODEL}` : 'LLM fallback: off (rules + keypad only). Set OLLAMA_MODEL=llama3.2 to enable.');
});
