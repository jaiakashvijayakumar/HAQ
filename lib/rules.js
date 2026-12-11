// Deterministic eligibility rules for elderly and physically challenged citizens.
// The LLM NEVER decides eligibility: it only understands answers and explains results.
// Schemes are DATA, not code: adding a scheme means adding one entry here, no app change.
// Rules are versioned so every decision in the audit log can be replayed.
// NOTE: simplified demo criteria, not the official scheme rules.

const RULES_VERSION = 'elderly-disabled-rules-v1.0-demo';

function ageFromDob(dob) {
  const d = new Date(dob), now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  if (now < new Date(now.getFullYear(), d.getMonth(), d.getDate())) age--;
  return age;
}

// Normalised Levenshtein similarity (0..1) for matching names across registries.
function similarity(a, b) {
  a = a.toLowerCase().replace(/[^a-z ]/g, '').trim();
  b = b.toLowerCase().replace(/[^a-z ]/g, '').trim();
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return 1 - dp[m][n] / Math.max(m, n);
}
const NAME_MATCH_THRESHOLD = 0.85;
const BPL = (f) => [['PHH', 'AAY'].includes(f.cardType), `ration card ${f.cardType} (PDS)`];

const PENSION_OFFICE = 'Special Tahsildar (Social Security Schemes)';
const DISABILITY_OFFICE = 'District Differently Abled Welfare Officer';
const HEALTH_OFFICE = 'District PM-JAY Coordinator';

// group 'pension': a citizen gets ONE monthly pension; the first eligible in this order is chosen.
const SCHEMES = [
  { id: 'IGNDPS', group: 'pension', office: PENSION_OFFICE,
    name: { en: 'National Disability Pension (IGNDPS)', hi: 'राष्ट्रीय दिव्यांग पेंशन (IGNDPS)', ta: 'தேசிய மாற்றுத்திறனாளி ஓய்வூதியம் (IGNDPS)' },
    check: (f) => [[f.disabilityPct >= 80, `disability ${f.disabilityPct}% ≥ 80 (UDID)`], [f.age >= 18 && f.age <= 79, `age ${f.age} in 18–79`], BPL(f)] },
  { id: 'IGNWPS', group: 'pension', office: PENSION_OFFICE,
    name: { en: 'National Widow Pension (IGNWPS)', hi: 'राष्ट्रीय विधवा पेंशन (IGNWPS)', ta: 'தேசிய விதவை ஓய்வூதியம் (IGNWPS)' },
    check: (f) => [[f.declaredMarital === 'widowed', 'declared widowed'], [!!f.spouseDeathRecord, f.spouseDeathRecord ? `spouse death ${f.spouseDeathRecord.regNo} (CRS)` : 'no spouse death record (CRS)'],
      [f.age >= 40 && f.age <= 79, `age ${f.age} in 40–79`], BPL(f)] },
  { id: 'IGNOAPS', group: 'pension', office: PENSION_OFFICE,
    name: { en: 'National Old Age Pension (IGNOAPS)', hi: 'राष्ट्रीय वृद्धावस्था पेंशन (IGNOAPS)', ta: 'தேசிய முதியோர் ஓய்வூதியம் (IGNOAPS)' },
    check: (f) => [[f.age >= 60, `age ${f.age} ≥ 60 (Aadhaar DOB)`], BPL(f)] },
  { id: 'TN_DA', group: 'pension', office: DISABILITY_OFFICE,
    name: { en: 'Differently Abled Maintenance Allowance (Tamil Nadu)', hi: 'दिव्यांग भरण-पोषण भत्ता (तमिलनाडु)', ta: 'மாற்றுத்திறனாளி பராமரிப்பு உதவித்தொகை (தமிழ்நாடு)' },
    check: (f) => [[f.disabilityPct >= 40, `disability ${f.disabilityPct}% ≥ 40 (UDID)`]] },
  { id: 'ADIP', office: DISABILITY_OFFICE,
    name: { en: 'Free assistive device (ADIP): ', hi: 'मुफ़्त सहायक उपकरण (ADIP): ', ta: 'இலவச உதவி உபகரணம் (ADIP): ' },
    device: (f) => ({ 'Low vision': { en: 'low-vision kit', hi: 'कम दृष्टि किट', ta: 'பார்வை உதவிக் கருவி' },
      'Locomotor disability': { en: 'motorised tricycle', hi: 'मोटर ट्राइसाइकिल', ta: 'மோட்டார் மூன்று சக்கர வாகனம்' },
      'Hearing impairment': { en: 'hearing aid', hi: 'श्रवण यंत्र', ta: 'காது கேட்கும் கருவி' } })[f.disabilityType],
    check: (f) => [[f.disabilityPct >= 40, `disability ${f.disabilityPct}% ≥ 40 (UDID)`], BPL(f)] },
  { id: 'VAY_VANDANA', office: HEALTH_OFFICE,
    name: { en: 'Ayushman Vay Vandana health cover (70+)', hi: 'आयुष्मान वय वंदना स्वास्थ्य बीमा (70+)', ta: 'ஆயுஷ்மான் வய வந்தனா மருத்துவக் காப்பீடு (70+)' },
    check: (f) => [[f.age >= 70, `age ${f.age} ≥ 70 (no income test)`]] },
  { id: 'UDID_ASSIST', office: DISABILITY_OFFICE,
    name: { en: 'Help to get a disability ID (UDID card)', hi: 'दिव्यांग पहचान पत्र (UDID) बनवाने में मदद', ta: 'மாற்றுத்திறனாளி அடையாள அட்டை (UDID) பெற உதவி' },
    check: (f) => [[f.declaredDisability && f.declaredDisability !== 'none', `declared difficulty: ${f.declaredDisability}`], [!f.hasUdid, f.hasUdid ? 'already has UDID' : 'no UDID on record → book assessment camp']] },
];

function evaluate(answers, records) {
  const flags = [];
  const age = ageFromDob(records.aadhaar.dob);
  if (answers.age && Math.abs(answers.age - age) > 5) flags.push(`Declared age ${answers.age} differs from Aadhaar age ${age}`);
  if (answers.pension === false && records.nsap.existingPension) flags.push(`Says no pension, but NSAP shows ${records.nsap.existingPension}`);
  if (answers.disability === 'none' && records.udid) flags.push(`Says no disability, but UDID shows ${records.udid.type} ${records.udid.percent}%`);
  const nameScore = similarity(records.aadhaar.name, records.pds.headName);
  if (nameScore < NAME_MATCH_THRESHOLD)
    flags.push(`Name mismatch: Aadhaar "${records.aadhaar.name}" vs ration card "${records.pds.headName}" (match ${(nameScore * 100).toFixed(0)}%)`);

  const facts = {
    age, gender: records.aadhaar.gender, cardType: records.pds.type,
    disabilityPct: records.udid ? records.udid.percent : 0, disabilityType: records.udid ? records.udid.type : null, hasUdid: !!records.udid,
    spouseDeathRecord: records.crs.spouseDeathRecord, existingPension: records.nsap.existingPension,
    declaredMarital: answers.marital, declaredDisability: answers.disability, bankSeeded: records.aadhaar.bankSeeded,
  };

  let pensionChosen = null;
  const results = SCHEMES.map((s) => {
    const conds = s.check(facts);
    let eligible = conds.every(([ok]) => ok);
    const reasons = conds.map(([ok, why]) => (ok ? '✓ ' : '✗ ') + why);
    if (eligible && s.group === 'pension') {
      if (facts.existingPension) { eligible = false; reasons.push(`✗ already receives ${facts.existingPension} (NSAP)`); }
      else if (pensionChosen) { eligible = false; reasons.push(`✗ eligible, but only one monthly pension allowed: ${pensionChosen} chosen`); }
      else pensionChosen = s.id;
    }
    const name = { ...s.name };
    if (s.device) { const d = s.device(facts); for (const l of Object.keys(name)) name[l] += d ? d[l] : 'device'; }
    return { id: s.id, name, office: s.office, eligible, reasons };
  });
  if (!facts.bankSeeded && results.some((r) => r.eligible && r.office === PENSION_OFFICE))
    flags.push('Bank account not Aadhaar-seeded: payment held until CSC helps seed it at the bank (Haq never takes bank details)');

  return { rulesVersion: RULES_VERSION, nameScore, flags, facts, results, eligible: results.filter((r) => r.eligible) };
}

module.exports = { evaluate, similarity, RULES_VERSION, SCHEMES };
