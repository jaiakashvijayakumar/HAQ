// Generative AI layer: drafts text for humans, never makes decisions.
//  - caseSummary(): a 3-line brief for the block officer
//  - explain():     a plain-language explanation for the citizen, in their language
// Uses a local open model through Ollama (privacy: no citizen data leaves the state data centre).
// If the model is absent, slow, or its output fails the grounding check, a deterministic template is used.

async function llm(prompt, maxMs = 8000) {
  const model = process.env.OLLAMA_MODEL;
  if (!model) return null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), maxMs);
    const r = await fetch((process.env.OLLAMA_URL || 'http://127.0.0.1:11434') + '/api/generate', {
      method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, options: { temperature: 0.2, num_predict: 160 } }),
    });
    clearTimeout(t);
    return ((await r.json()).response || '').trim() || null;
  } catch { return null; }
}

// Grounding check: the draft may only name schemes the rules engine marked eligible.
function grounded(text, ev) {
  const notEligible = ev.results.filter((r) => !r.eligible);
  const words = { IGNOAPS: /old.?age|IGNOAPS/i, IGNWPS: /widow|IGNWPS/i, IGNDPS: /disability pension|IGNDPS/i, TN_DA: /maintenance allowance/i,
    ADIP: /ADIP|assistive|tricycle|hearing aid|low.?vision/i, VAY_VANDANA: /vay vandana|health cover/i, UDID_ASSIST: /UDID/i };
  return !notEligible.some((r) => words[r.id] && words[r.id].test(text) && !/not|नहीं/i.test(text));
}

function facts(app) {
  const ev = app.evaluation;
  return {
    eligible: ev.eligible.map((r) => r.name.en),
    reasons: ev.eligible.flatMap((r) => r.reasons),
    flags: [...ev.flags, ...(app.fraudFlags || [])],
    channel: { kiosk: `assisted at e-Sevai centre by ${app.operator}`, sms: 'SMS (text-only user)' }[app.mode] || 'voice call',
  };
}

async function caseSummary(app) {
  const f = facts(app);
  const prompt = `You are drafting a case note for a welfare officer in Tamil Nadu. Use ONLY these facts, do not add any.\n` +
    `Eligible (decided by rules engine): ${f.eligible.join('; ')}\nEvidence: ${f.reasons.join('; ')}\nIssues: ${f.flags.join('; ') || 'none'}\nChannel: ${f.channel}\n` +
    `Write at most 3 short sentences: what is recommended, what evidence supports it, and what the officer must check. No greeting.`;
  const out = await llm(prompt);
  if (out && grounded(out, app.evaluation)) return { text: out, by: 'llm:' + process.env.OLLAMA_MODEL };
  const t = `Rules engine recommends ${f.eligible.join(', ')}. Evidence pulled from registries: ${f.reasons.map((r) => r.replace(/^✓ /, '')).join('; ')}. ` +
    (f.flags.length ? `Check before approving: ${f.flags.join('; ')}.` : 'No conflicts found between declared answers and records.');
  return { text: t, by: 'template (LLM off)' };
}

async function explain(app, decision, reason) {
  const lang = { hi: 'simple Hindi (Devanagari)', ta: 'simple Tamil (Tamil script)' }[app.lang] || 'simple English';
  const f = facts(app);
  const prompt = `Explain to a rural citizen with little schooling, in ${lang}, in at most 2 short sentences suitable for SMS. ` +
    `Their welfare application was ${decision === 'approve' ? 'APPROVED' : 'NOT APPROVED'}. ` +
    (decision === 'approve' ? `Schemes: ${f.eligible.join('; ')}. Money comes by DBT to their Aadhaar-linked bank account; they must never pay anyone.` : `Officer's reason: "${reason}". Tell them they can appeal by giving a missed call.`) +
    ` Do not add facts. No greeting.`;
  const out = await llm(prompt, 6000);
  if (out && out.length < 400) return { text: out, by: 'llm:' + process.env.OLLAMA_MODEL };
  return null; // caller uses fixed template SMS
}

module.exports = { caseSummary, explain };
