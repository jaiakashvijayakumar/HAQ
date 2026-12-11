// Haq demo client. Plain JS, no build step.
const $ = (s) => document.querySelector(s);
const api = async (url, data) => {
  const r = await fetch(url, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {});
  return r.json();
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let mode = 'ivr';
let session = null; // { sessionId, state }
let buffer = '';
let state = null;
const MENU_STATES = ['CONSENT', 'MARITAL', 'DISABILITY', 'PENSION', 'CONFIRM', 'RECORDS_CONSENT', 'APPLY', 'STATUS_MENU'];
const QUEUE_KEY = 'haq-offline-queue';
const LANG_CODE = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };

// ---------- speech ----------
function speak(text) {
  if (!$('#speak').checked || mode === 'sms' || !window.speechSynthesis) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = LANG_CODE[$('#lang').value];
  const v = speechSynthesis.getVoices().find((v) => v.lang === u.lang);
  if (v) u.voice = v;
  u.rate = 0.95;
  speechSynthesis.speak(u);
}
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
$('#mic').onclick = () => {
  if (!SR) return addMsg('warn', 'Voice input is not available in this browser. Open the page in Google Chrome, or type / use the keypad.');
  const rec = new SR();
  rec.lang = LANG_CODE[$('#lang').value];
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  let heard = false;
  $('#mic').textContent = '⏺';
  addMsg('sys', '🎤 Listening… speak now');
  rec.onresult = (e) => { heard = true; $('#say').value = e.results[0][0].transcript; sendAnswer(); };
  rec.onerror = (e) => {
    heard = true;
    const why = {
      'not-allowed': 'Microphone permission was blocked. Allow the mic for localhost (lock icon in the address bar) and try again.',
      'service-not-allowed': 'Microphone permission was blocked. Allow the mic for localhost and try again.',
      'network': 'This browser cannot reach the speech service. Open http://localhost:3000 in Google Chrome (not the built-in preview), or type / use the keypad.',
      'no-speech': 'No speech heard. Press 🎤 and speak right away.',
      'audio-capture': 'No microphone found. Check your mic, or type / use the keypad.',
      'language-not-supported': 'This browser cannot recognise this language. Try Chrome, or type / use the keypad.',
    }[e.error] || `Voice input failed (${e.error}). Type the answer or use the keypad.`;
    addMsg('warn', '🎤 ' + why);
  };
  rec.onend = () => { $('#mic').textContent = '🎤'; if (!heard) addMsg('warn', '🎤 Nothing recognised. Try again, or type the answer.'); };
  try { rec.start(); } catch (err) { $('#mic').textContent = '🎤'; addMsg('warn', '🎤 Could not start voice input: ' + err.message); }
};

// ---------- phone screen ----------
function addMsg(kind, text, heard) {
  const screen = $('#screen');
  screen.querySelector('.idle')?.remove();
  const d = document.createElement('div');
  d.className = 'msg ' + kind;
  d.innerHTML = esc(text) + (heard ? `<span class="heard">Heard: “${esc(heard)}”</span>` : '');
  screen.appendChild(d);
  screen.scrollTop = screen.scrollHeight;
  return d;
}

function handle(r) {
  if (r.error && !r.prompt) return addMsg('warn', r.error);
  session = r.done ? null : { sessionId: r.sessionId, state: r.state };
  if (r.replayed) addMsg('sys', 'Synced from offline queue (duplicate safely ignored by server)');
  if (r.lowConfidence) addMsg('sys', 'Low confidence: Haq re-asks instead of guessing');
  if (r.handoff) addMsg('sys', `Handed to a human helper → ticket ${r.handoff}`);
  if (r.scamReport) addMsg('sys', `🚨 Scam report ${r.scamReport} → cyber crime helpline 1930`);
  addMsg(r.lowConfidence || r.handoff ? 'warn' : 'haq', r.prompt);
  speak(r.prompt);
  if (r.done) { addMsg('sys', mode === 'sms' ? 'Conversation ended' : 'Call ended'); setCallUi(false); }
  refresh();
}

function setCallUi(on) {
  $('#call').disabled = on;
  $('#hang').disabled = !on;
  buffer = ''; $('#buffer').textContent = '';
}

// ---------- offline-tolerant sender (kiosk) ----------
const queue = () => JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
const setQueue = (q) => { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); showQueue(); };
function showQueue() {
  const n = queue().length;
  $('#queued').classList.toggle('hidden', !n);
  $('#queued').textContent = `${n} answer${n > 1 ? 's' : ''} saved offline, will sync`;
}
async function post(url, data) {
  data.idemKey = crypto.randomUUID();
  if (mode === 'kiosk' && $('#offline').checked) {
    setQueue([...queue(), { url, data }]);
    addMsg('sys', 'No network: answer saved on this kiosk and will sync automatically');
    return null;
  }
  return api(url, data);
}
async function flushQueue() {
  let q = queue();
  while (q.length) {
    const item = q[0];
    if (item.url === '/api/turn' && session) item.data.sessionId = session.sessionId;
    handle(await api(item.url, item.data));
    if (item.url === '/api/turn') await api(item.url, item.data).then((dup) => dup.replayed && addMsg('sys', 'Duplicate retry ignored: idempotency key matched'));
    q = q.slice(1); setQueue(q);
  }
}
$('#offline').onchange = () => { if (!$('#offline').checked) flushQueue(); };

// ---------- call controls ----------
$('#call').onclick = async () => {
  $('#screen').innerHTML = '';
  setCallUi(true);
  addMsg('sys', { ivr: `Missed call received → Haq calls back from ${state?.official || 'the official number'} (free for the citizen)`, kiosk: 'Kiosk session started by operator', sms: `SMS "HAQ" sent → reply from ${state?.sender || 'HAQGOV'}` }[mode]);
  const r = await post('/api/call', { phone: $('#persona').value, lang: $('#lang').value, mode, operator: mode === 'kiosk' ? $('#operator').value : undefined });
  if (r) handle(r);
};
$('#hang').onclick = async () => {
  if (session) await api('/api/hangup', { sessionId: session.sessionId });
  addMsg('sys', 'Call cut. Answers so far are saved; calling again resumes.');
  session = null; setCallUi(false); refresh();
};

async function sendAnswer(text) {
  const input = text ?? $('#say').value.trim();
  if (!input) return;
  if (!session && !(mode === 'kiosk' && $('#offline').checked)) return addMsg('sys', 'Press Call first');
  $('#say').value = ''; buffer = ''; $('#buffer').textContent = '';
  addMsg('me', input);
  const r = await post('/api/turn', { sessionId: session?.sessionId, input });
  if (r) handle(r);
}
$('#send').onclick = () => sendAnswer();
$('#say').onkeydown = (e) => { if (e.key === 'Enter') sendAnswer(); };

const KEYS = [['1', ''], ['2', 'abc'], ['3', 'def'], ['4', 'ghi'], ['5', 'jkl'], ['6', 'mno'], ['7', 'pqrs'], ['8', 'tuv'], ['9', 'report scam'], ['*', 'back'], ['0', ''], ['#', 'send']];
$('#keypad').innerHTML = KEYS.map(([k, s]) => `<button data-k="${k}">${k}<small>${s || '&nbsp;'}</small></button>`).join('');
$('#keypad').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const k = b.dataset.k;
  if (k === '*') buffer = buffer.slice(0, -1);
  else if (k === '#') return sendAnswer(buffer);
  else {
    buffer += k;
    if (session && (MENU_STATES.includes(session.state) || buffer === '9')) return sendAnswer(buffer);
  }
  $('#buffer').textContent = buffer ? `${buffer}   (press # to send)` : '';
};

document.querySelectorAll('.tab').forEach((t) => t.onclick = () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  mode = t.dataset.mode;
  $('#kioskBar').classList.toggle('hidden', mode !== 'kiosk');
  $('#smsBar').classList.toggle('hidden', mode !== 'sms');
  $('#keypad').classList.toggle('hidden', mode === 'sms');
  $('#mic').classList.toggle('hidden', mode === 'sms');
  $('#call').innerHTML = mode === 'sms' ? '💬 Send "HAQ" by SMS' : '📞 Call';
  $('#hang').textContent = mode === 'sms' ? 'End' : 'Hang up';
  if (mode === 'sms') $('#persona').value = '9000000003';
});

// ---------- anti-scam: simulate a fraudster calling the citizen ----------
const SCAM_LINES = {
  ta: 'வணக்கம் ஐயா, நான் ஹக் ஓய்வூதிய அலுவலகத்திலிருந்து பேசுகிறேன். உங்கள் ஓய்வூதியம் ஒப்புதல் ஆகிவிட்டது. செயலாக்கக் கட்டணம் ₹500 கட்டுங்கள், உங்கள் போனுக்கு வந்த OTP ஐச் சொல்லுங்கள்.',
  hi: 'नमस्ते जी, मैं हक़ पेंशन ऑफ़िस से बोल रहा हूँ। आपकी पेंशन मंज़ूर हो गई है। ₹500 प्रोसेसिंग फ़ीस भरिए और फ़ोन पर आया OTP बताइए।',
  en: 'Hello sir, I am calling from the Haq pension office. Your pension is approved. Pay a ₹500 processing fee and tell me the OTP you just received.',
};
const SCAM_NUMBER = '+91 79042 18837';
$('#scam').onclick = () => {
  $('#screen').querySelector('.idle')?.remove();
  const lang = $('#lang').value;
  const d = document.createElement('div');
  d.className = 'scamcall';
  d.innerHTML = `<div class="who">📞 Incoming call · ${SCAM_NUMBER} · "Haq office"</div><div>${esc(SCAM_LINES[lang])}</div>
    <div class="btns"><button id="verifyCall" class="green">Hang up &amp; check with official 1800 number</button><button id="reportCall" class="red">Press 9: report scam</button></div>`;
  $('#screen').appendChild(d);
  $('#screen').scrollTop = 1e6;
  speak(SCAM_LINES[lang]);
  $('#verifyCall').onclick = async () => {
    addMsg('sys', `Citizen hangs up and gives a missed call to ${state.official} to check`);
    const r = await api('/api/verify-call', { phone: $('#persona').value, lang, callerNumber: SCAM_NUMBER });
    addMsg(r.genuine ? 'haq' : 'warn', r.prompt); speak(r.prompt); refresh();
  };
  $('#reportCall').onclick = async () => {
    const r = await api('/api/scam-report', { phone: $('#persona').value, lang, callerNumber: SCAM_NUMBER, note: SCAM_LINES.en });
    addMsg('sys', `🚨 Scam report ${r.ticket} → cyber crime helpline 1930`); addMsg('haq', r.prompt); speak(r.prompt); refresh();
  };
};

// ---------- SMS ----------
document.querySelectorAll('[data-sms]').forEach((b) => b.onclick = async () => {
  await api('/api/sms', { phone: $('#persona').value, text: b.dataset.sms });
  refresh();
});

// ---------- toggles / misc ----------
document.querySelectorAll('[data-toggle]').forEach((c) => c.onchange = () => api('/api/toggles', { [c.dataset.toggle]: c.checked }).then(refresh));
$('#reset').onclick = async () => { await api('/api/reset', {}); localStorage.removeItem(QUEUE_KEY); location.reload(); };
$('#verify').onclick = async () => showVerify(await api('/api/audit/verify'));
$('#tamper').onclick = async () => showVerify(await api('/api/audit/tamper', {}));
function showVerify(v) {
  $('#verifyOut').innerHTML = v.ok ? `<span class="ok">✓ Chain intact: ${v.entries} entries</span>` : `<span class="bad">✗ Tampering detected at entry #${v.brokenAt}</span>`;
}

// ---------- officer dashboard ----------
const STATUS_TEXT = { UNDER_REVIEW: 'Under review', NEEDS_VERIFICATION: 'Needs verification', PENDING_SYNC: 'Waiting for registry', APPROVED: 'Approved', REJECTED: 'Rejected', WITHDRAWN: 'Withdrawn' };
const MODE_TEXT = { ivr: '📞 Voice call', kiosk: '🏪 Assisted by ', sms: '💬 SMS (text-only)' };
const LANG_TEXT = { ta: 'Tamil', hi: 'Hindi', en: 'English' };

function appCard(a) {
  const ev = a.evaluation, r = a.records, ans = a.answers || {};
  const flagged = ev && ev.flags.length;
  const cmp = r ? `
    <table class="cmp"><tr><th>Field</th><th>Citizen said</th><th>Government record</th></tr>
      <tr class="${Math.abs((ans.age || 0) - ev.facts.age) > 5 ? 'diff' : ''}"><td>Age</td><td>${esc(ans.age)}</td><td>${ev.facts.age} (Aadhaar DOB)</td></tr>
      <tr><td>Marital</td><td>${esc(ans.marital)}</td><td>${ev.facts.spouseDeathRecord ? 'Spouse death: ' + esc(ev.facts.spouseDeathRecord.regNo) + ' (CRS)' : 'No CRS death record'}</td></tr>
      <tr class="${ans.disability === 'none' && r.udid ? 'diff' : ''}"><td>Disability</td><td>${esc(ans.disability)}</td><td>${r.udid ? esc(r.udid.type) + ' ' + r.udid.percent + '% · ' + esc(r.udid.id) + ' (UDID)' : 'No UDID'}</td></tr>
      <tr><td>Pension</td><td>${ans.pension ? 'yes' : 'no'}</td><td>${r.nsap.existingPension ? esc(r.nsap.existingPension) : 'None (NSAP)'}</td></tr>
      <tr class="${ev.nameScore < 0.85 ? 'diff' : ''}"><td>Name</td><td>${esc(r.aadhaar.name)} (Aadhaar)</td><td>${esc(r.pds.headName)} (ration card) · ${(ev.nameScore * 100).toFixed(0)}% match</td></tr>
    </table>` : '';
  const schemes = ev ? ev.results.map((s) => `<div class="scheme ${s.eligible ? '' : 'no'}">${s.eligible ? '✅' : '▫️'} <b>${esc(s.name.en)}</b>${s.eligible ? `<span class="office">→ ${esc(s.office)}</span>` : ''}${s.reasons.map((x) => `<div class="r">${esc(x)}</div>`).join('')}</div>`).join('') : '';
  const canDecide = ['UNDER_REVIEW', 'NEEDS_VERIFICATION'].includes(a.status);
  const last = a.history[a.history.length - 1];
  const sig = a.answers ? (a.signatureOk ? '<span class="sig ok">🔏 Signed · unchanged since citizen gave it</span>' : '<span class="sig bad">⚠ SIGNATURE BROKEN: edited after collection</span>') : '';
  return `<div class="app ${(flagged || a.fraudFlags?.length) && canDecide ? 'flag' : ''}">
    <header><h4>${a.id} · ${r ? esc(r.aadhaar.name) : 'XXXXXX' + a.phone.slice(-4)}</h4><span>${sig} <span class="badge ${a.status}">${STATUS_TEXT[a.status]}</span></span></header>
    <div class="meta">${MODE_TEXT[a.mode]}${a.mode === 'kiosk' ? esc(a.operator) : ''} · ${LANG_TEXT[a.lang]} · ${new Date(a.ts).toLocaleTimeString()}${r ? ' · ' + esc(r.aadhaar.taluk) + ' taluk, ' + esc(r.aadhaar.district) : ''} · rules ${ev ? esc(ev.rulesVersion) : '-'}</div>
    ${a.status === 'PENDING_SYNC' ? `<div class="flags">⏳ Registry unavailable (${esc(a.lastError)}). Auto-retry attempt ${a.syncAttempts}. Citizen already told by SMS; nothing to re-enter.</div>` : ''}
    ${a.status === 'WITHDRAWN' ? `<div class="meta">Citizen withdrew consent. Personal data purged.</div>` : ''}
    ${a.fraudFlags?.length ? `<div class="fraud">🕵️ Fraud signal: ${a.fraudFlags.map(esc).join('<br>🕵️ ')}</div>` : ''}
    ${flagged ? `<div class="flags">⚠️ ${ev.flags.map(esc).join('<br>⚠️ ')}<br><b>Agent will not auto-reject.</b> Verify before approving.</div>` : ''}
    ${a.aiSummary ? `<div class="ai">🤖 <b>AI case summary</b> <span class="muted small">(${esc(a.aiSummary.by)} · draft, not a decision)</span><div>${esc(a.aiSummary.text)}</div></div>` : ''}
    ${schemes}${cmp}
    ${r ? `<div class="dbt">💰 Payment: DBT only to the ${r.aadhaar.bankSeeded ? 'Aadhaar-seeded bank account (NPCI mapper) ✓' : '<b>Aadhaar-seeded account: NOT SEEDED, payment held</b>'}. Haq never collects bank details, so nobody can redirect the money.</div>` : ''}
    ${canDecide ? `<div class="decide">
        <input id="reason-${a.id}" placeholder="${flagged || a.fraudFlags?.length ? 'How did you verify? (required)' : 'Reason / note (required to reject)'}">
        <button data-approve="${a.id}">Approve</button>
        <button class="ghost danger" data-reject="${a.id}">Reject</button>
        ${a.signatureOk ? `<button class="ghost danger tiny" data-tamper="${a.id}" title="Demo: an insider edits the stored answers">🔓 Simulate insider edit</button>` : ''}
      </div>` : last.note ? `<div class="meta">${esc(last.by)}: ${esc(last.note)}</div>` : ''}
  </div>`;
}

$('#apps').onclick = async (e) => {
  const t = e.target.dataset;
  if (t.tamper) { await api('/api/app/tamper', { appId: t.tamper }); return refresh(); }
  const id = t.approve || t.reject;
  if (!id) return;
  const r = await api('/api/officer/decide', { appId: id, decision: t.approve ? 'approve' : 'reject', reason: $('#reason-' + id).value });
  if (r.error) alert(r.error);
  refresh();
};
$('#tickets').onclick = async (e) => {
  if (!e.target.dataset.resolve) return;
  await api('/api/ticket/resolve', { id: e.target.dataset.resolve, note: 'handled' });
  refresh();
};

const REASON = { LOW_CONFIDENCE: 'Could not understand caller', NO_RECORDS: 'No government record found', RECORDS_CONSENT_DENIED: 'Wants in-person document check', NONE_ELIGIBLE: 'No scheme matched: explain & explore', REGISTRY_STUCK: 'Registry failing repeatedly', SCAM_REPORT: '🚨 Scam call reported → cyber crime 1930' };

const lastHtml = {};
function setHtml(sel, html) {
  if (lastHtml[sel] === html) return; // keep typed text + focus when nothing changed
  const el = $(sel);
  const typed = {};
  el.querySelectorAll('input').forEach((i) => { typed[i.id] = i.value; });
  const focused = document.activeElement?.id;
  el.innerHTML = html;
  lastHtml[sel] = html;
  el.querySelectorAll('input').forEach((i) => { if (typed[i.id]) i.value = typed[i.id]; });
  if (focused && el.querySelector('#' + CSS.escape(focused))) $('#' + CSS.escape(focused)).focus();
}

function render() {
  const s = state;
  $('#llm').textContent = s.llm ? `LLM: ${s.llm} (local)` : 'LLM: off · rules + keypad';
  $('#officialNo').textContent = s.official; $('#senderId').textContent = s.sender;
  document.querySelectorAll('[data-toggle]').forEach((c) => c.checked = !!s.toggles[c.dataset.toggle]);
  if (!$('#persona').options.length) $('#persona').innerHTML = s.personas.map((p) => `<option value="${p.phone}">${p.phone} · ${esc(p.label)}</option>`).join('');
  const phone = $('#persona').value;
  const apps = [...s.applications].reverse();
  const count = (st) => s.applications.filter((a) => st.includes(a.status)).length;
  setHtml('#stats', [
    ['Awaiting decision', count(['UNDER_REVIEW', 'NEEDS_VERIFICATION'])],
    ['Flagged for check', count(['NEEDS_VERIFICATION'])],
    ['Waiting on registry', count(['PENDING_SYNC'])],
    ['Scam reports', s.tickets.filter((t) => t.reason === 'SCAM_REPORT').length],
  ].map(([l, n]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join(''));
  setHtml('#apps', apps.length ? apps.map(appCard).join('') : '<div class="empty">No applications yet. Make a call from the citizen panel.</div>');
  setHtml('#tickets', s.tickets.length ? [...s.tickets].reverse().map((t) => `<div class="ticket ${t.status} ${t.reason}">
      <div><b>${t.id}</b> · ${REASON[t.reason] || t.reason} · XXXXXX${t.phone.slice(-4)} · ${LANG_TEXT[t.lang] || t.lang} · SLA ${t.slaHours}h<div class="muted small">${esc(t.note || '')}</div></div>
      ${t.status === 'OPEN' ? `<button class="ghost" data-resolve="${t.id}">Mark handled</button>` : '✓'}
    </div>`).join('') : '<div class="empty">No handoffs.</div>');
  const sms = s.sms.filter((m) => m.phone === phone);
  setHtml('#sms', sms.length ? sms.map((m) => `<div class="s ${m.dir}">${m.dir === 'out' ? `<b>${esc(m.from || 'HAQGOV')}:</b> ` : ''}${esc(m.text)}<time>${new Date(m.ts).toLocaleTimeString()}</time></div>`).join('') : '<div class="empty">No SMS yet.</div>');
  $('#sms').scrollTop = 1e6;
  setHtml('#audit', [...s.audit].reverse().map((e) => `<div class="e"><span class="a actor-${e.actor}">${e.actor}</span> ${esc(e.action)} <span class="h">#${e.i} ${e.hash}</span><div>${esc(JSON.stringify(e.details))}</div></div>`).join(''));
}

async function refresh() { state = await api('/api/state'); render(); }
$('#persona').onchange = () => { lastHtml['#sms'] = null; render(); };
refresh(); showQueue();
setInterval(refresh, 2500);

// ?autoplay=1 replays Murugan's call in Tamil (handy for screenshots and rehearsing the demo)
if (new URLSearchParams(location.search).get('autoplay')) {
  (async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    $('#speak').checked = false;
    $('#lang').value = new URLSearchParams(location.search).get('lang') || 'ta';
    await wait(800);
    $('#persona').value = '9000000001';
    $('#call').click(); await wait(900);
    for (const a of ['1', '71', 'திருமணம் ஆனது', 'கண் சரியாக தெரியாது', 'இல்லை', '1', '1', '1']) { if (!session) break; await sendAnswer(a); await wait(700); }
  })();
}
