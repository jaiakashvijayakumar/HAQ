// End-to-end journey + failure drill against a running server.
// Run: node server.js   (in one terminal)   then   node test/e2e.test.js
const assert = require('assert');
const BASE = process.env.BASE || 'http://localhost:3000';
const post = (u, b) => fetch(BASE + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const get = (u) => fetch(BASE + u).then((r) => r.json());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function run(phone, answers, opts = {}) {
  let r = await post('/api/call', { phone, lang: 'ta', mode: 'ivr', ...opts });
  for (const a of answers) r = await post('/api/turn', { sessionId: r.sessionId, input: a });
  return r;
}
const appsOf = async (phone) => (await get('/api/state')).applications.filter((a) => a.phone === phone);

(async () => {
  await post('/api/reset', {});
  let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('  ✓', m); };

  // 1. Happy path in Tamil: Murugan
  let r = await run('9000000001', ['1', '71', 'திருமணம் ஆனது', 'கண் சரியாக தெரியாது', 'இல்லை', '1', '1', '1']);
  ok(/HQ-\d+/.test(r.prompt) && r.done, 'Tamil voice journey ends with a reference number');
  let [app] = await appsOf('9000000001');
  ok(app.status === 'UNDER_REVIEW' && app.signatureOk, 'application is under review and signed');
  ok(app.evaluation.eligible.map((x) => x.id).sort().join() === 'ADIP,IGNOAPS,VAY_VANDANA', 'Murugan gets old-age pension + ADIP + Vay Vandana');

  // 2. Anti-scam: fake caller → verification says fake → report
  let v = await post('/api/verify-call', { phone: '9000000001', lang: 'ta', callerNumber: '+91 XXXXX 00000' });
  ok(v.genuine === false && /போலி/.test(v.prompt), 'call from an unofficial number is declared fake');
  v = await post('/api/verify-call', { phone: '9000000001', lang: 'en', callerNumber: '1800-000-4242' });
  ok(v.genuine === true, 'a real Haq callback from the official number verifies as genuine');
  const rep = await post('/api/scam-report', { phone: '9000000001', lang: 'ta', callerNumber: '+91 XXXXX 00000', note: 'asked OTP' });
  ok(/TK-/.test(rep.ticket), 'scam report creates a 1930 ticket');
  // pressing 9 mid-call reports and continues
  r = await post('/api/call', { phone: '9000000099', lang: 'en' });
  r = await post('/api/turn', { sessionId: r.sessionId, input: '1' });
  r = await post('/api/turn', { sessionId: r.sessionId, input: '9' });
  ok(r.scamReport && r.state === 'AGE', 'pressing 9 mid-call files a report and keeps the call going');
  await post('/api/hangup', { sessionId: r.sessionId });

  // 3. Insider tampering is caught by the signature
  await post('/api/app/tamper', { appId: app.id });
  [app] = await appsOf('9000000001');
  ok(app.signatureOk === false, 'editing stored answers breaks the signature');
  let d = await post('/api/officer/decide', { appId: app.id, decision: 'approve', reason: 'ok' });
  ok(/Signature check FAILED/.test(d.error || ''), 'officer cannot approve a tampered application');

  // 4. Name mismatch → needs verification, approval needs a note
  await post('/api/sms', { phone: '9000000001', text: 'STOP' });
  await post('/api/toggles', { nameMismatch: true });
  r = await run('9000000001', ['1', '71', '1', '1', '2', '1', '1', '1']);
  await post('/api/toggles', { nameMismatch: false });
  app = (await appsOf('9000000001')).pop();
  ok(app.status === 'NEEDS_VERIFICATION', 'name mismatch is flagged, never auto-rejected');
  d = await post('/api/officer/decide', { appId: app.id, decision: 'approve' });
  ok(/verified/.test(d.error || ''), 'approving a flagged case requires a verification note');
  d = await post('/api/officer/decide', { appId: app.id, decision: 'approve', reason: 'Checked smart card at e-Sevai: same person' });
  ok(d.ok, 'approved after verification note');

  // 5. SMS path (deaf user): Lakshmi
  r = await run('9000000003', ['1', '66', 'கணவர் இல்லை', 'காது கேட்காது', '2', '1', '1', '1'], { mode: 'sms', lang: 'ta' });
  app = (await appsOf('9000000003')).pop();
  ok(app && app.mode === 'sms' && app.evaluation.eligible.some((x) => x.id === 'IGNWPS'), 'SMS-only journey works: widow pension found');
  ok(app.status === 'NEEDS_VERIFICATION', 'unseeded bank account flags the case (payment held)');

  // 6. Bad line → human handoff
  await post('/api/toggles', { asrNoise: true });
  r = await run('9000000002', ['1', 'thirty four', 'thirty four']);
  await post('/api/toggles', { asrNoise: false });
  ok(r.handoff && r.done, 'after 2 misunderstandings the caller is handed to a human');

  // 7. Dropped call resumes
  r = await post('/api/call', { phone: '9000000002', lang: 'en' });
  r = await post('/api/turn', { sessionId: r.sessionId, input: '1' });
  r = await post('/api/turn', { sessionId: r.sessionId, input: '34' });
  await post('/api/hangup', { sessionId: r.sessionId });
  r = await post('/api/call', { phone: '9000000002', lang: 'en' });
  ok(/continue from question 2/.test(r.prompt), 'a dropped call resumes at the same question');

  // 8. Registry down → saved → auto-sync
  r = await post('/api/turn', { sessionId: r.sessionId, input: '1' });
  for (const a of ['3', '2']) r = await post('/api/turn', { sessionId: r.sessionId, input: a });
  await post('/api/toggles', { registryDown: true });
  r = await post('/api/turn', { sessionId: r.sessionId, input: '1' });
  r = await post('/api/turn', { sessionId: r.sessionId, input: '1' });
  ok(/saved/.test(r.prompt), 'registry down: request saved, citizen told no need to call again');
  await post('/api/toggles', { registryDown: false });
  await wait(9000);
  app = (await appsOf('9000000002')).pop();
  ok(['UNDER_REVIEW', 'NEEDS_VERIFICATION'].includes(app.status) && app.evaluation.eligible.some((x) => x.id === 'IGNDPS'), 'auto-sync after recovery: Selvi gets disability pension');

  // 9. Fraud velocity: one operator files 3 applications quickly
  for (let i = 0; i < 3; i++) await run('9000000002', ['1', '34', '1', '3', '2', '1', '1', '1'], { mode: 'kiosk', operator: 'Agent X' });
  app = (await get('/api/state')).applications.filter((a) => a.operator === 'Agent X').pop();
  ok(app.fraudFlags.some((f) => /Unusual volume/.test(f)), 'many applications by one operator raise a fraud signal');

  // 10. Audit chain intact
  ok((await get('/api/audit/verify')).ok, 'audit hash chain verifies');
  console.log(`\n✓ ${n} end-to-end checks passed`);
})().catch((e) => { console.error('✗', e.message); process.exit(1); });
