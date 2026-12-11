// Run: node test/nlu.test.js
const assert = require('assert');
const { understand } = require('../lib/nlu');
const { evaluate, similarity } = require('../lib/rules');

const cases = [
  // age
  ['age', '71', 71], ['age', 'sixty two', 62], ['age', 'मैं 70 साल की हूँ', 70], ['age', 'எனக்கு 68 வயது', 68], ['age', 'எழுபது', 70],
  // marital: Tamil, Hindi, English
  ['marital', 'திருமணம் ஆனது', 'married'], ['marital', 'என் கணவர் இறந்துவிட்டார்', 'widowed'], ['marital', 'கணவர் இல்லை', 'widowed'],
  ['marital', 'திருமணமாகாதவர்', 'single'], ['marital', 'kalyanam aagala', 'single'],
  ['marital', 'मेरे पति गुज़र गए', 'widowed'], ['marital', 'मेरे पति गुजर गए', 'widowed'], ['marital', '2', 'widowed'],
  ['marital', 'I am married', 'married'], ['marital', 'unmarried', 'single'],
  // disability
  ['disability', 'கண் சரியாக தெரியாது', 'seeing'], ['disability', 'காது கேட்காது', 'hearing'], ['disability', 'நடக்க முடியாது', 'walking'],
  ['disability', 'எதுவும் இல்லை', 'none'], ['disability', 'I cannot walk, I use a wheelchair', 'walking'], ['disability', 'मुझे सुनाई नहीं देता, कान खराब है', 'hearing'],
  ['disability', '0', 'none'], ['disability', '1', 'seeing'], ['disability', 'no', 'none'],
  // yes / no
  ['pension', 'இல்லை', false], ['pension', 'ஆமாம்', true], ['consent', 'சரி', true], ['consent', 'हाँ', true], ['consent', 'haan ji', true],
  ['consent', 'nahi', false], ['consent', '2', false], ['apply', 'aama', true],
];
const gibberish = [['age', 'banana'], ['marital', 'kal baarish hogi'], ['disability', 'hmm maybe'], ['consent', 'what?']];

const rec = (o = {}) => ({
  aadhaar: { name: 'Murugan Kandasamy', dob: '1955-01-01', gender: 'M', bankSeeded: true },
  pds: { headName: 'Murugan Kandaswamy', type: 'PHH' }, udid: { type: 'Low vision', percent: 60 },
  crs: { spouseDeathRecord: null }, nsap: { existingPension: null }, ...o,
});

(async () => {
  let n = 0;
  for (const [slot, input, want] of cases) {
    const r = await understand(slot, input);
    assert.deepStrictEqual(r.value, want, `${slot} "${input}" → ${r.value}, want ${want}`); n++;
  }
  for (const [slot, input] of gibberish) {
    assert.strictEqual((await understand(slot, input)).value, null, `${slot} "${input}" should NOT be understood`); n++;
  }
  // name matching
  assert(similarity('Murugan Kandasamy', 'Murugan Kandaswamy') > 0.85); n++;
  assert(similarity('Murugan Kandasamy', 'K. Murukan Velu') < 0.85); n++;

  // Murugan, 71+, 60% low vision: old-age pension chosen (not combined with TN allowance), ADIP, Vay Vandana
  let ev = evaluate({ age: 71, marital: 'married', disability: 'seeing', pension: false }, rec());
  assert.deepStrictEqual(ev.eligible.map((r) => r.id).sort(), ['ADIP', 'IGNOAPS', 'VAY_VANDANA']); n++;
  assert(ev.results.find((r) => r.id === 'TN_DA').reasons.some((x) => /only one monthly pension/.test(x)), 'pension stacking must be blocked'); n++;
  assert.strictEqual(ev.flags.length, 0); n++;

  // Selvi, 34, 85% locomotor: disability pension + ADIP tricycle
  ev = evaluate({ age: 34, marital: 'married', disability: 'walking', pension: false },
    rec({ aadhaar: { name: 'Selvi R', dob: '1992-01-01', gender: 'F', bankSeeded: true }, pds: { headName: 'Selvi R', type: 'AAY' }, udid: { type: 'Locomotor disability', percent: 85 } }));
  assert.deepStrictEqual(ev.eligible.map((r) => r.id).sort(), ['ADIP', 'IGNDPS']); n++;
  assert(/tricycle/.test(ev.eligible.find((r) => r.id === 'ADIP').name.en)); n++;

  // Lakshmi: widow, hearing loss, no UDID, bank not seeded → widow pension + UDID help, flagged for bank seeding
  ev = evaluate({ age: 66, marital: 'widowed', disability: 'hearing', pension: false },
    rec({ aadhaar: { name: 'Lakshmi A', dob: '1960-01-01', gender: 'F', bankSeeded: false }, pds: { headName: 'Lakshmi A', type: 'PHH' }, udid: null, crs: { spouseDeathRecord: { regNo: 'X' } } }));
  assert.deepStrictEqual(ev.eligible.map((r) => r.id).sort(), ['IGNWPS', 'UDID_ASSIST']); n++;
  assert(ev.flags.some((f) => /not Aadhaar-seeded/.test(f))); n++;

  // Already on a pension → no new pension; conflict flagged
  ev = evaluate({ age: 75, marital: 'married', disability: 'none', pension: false }, rec({ udid: null, nsap: { existingPension: 'IGNOAPS since 2018' } }));
  assert(!ev.eligible.some((r) => r.id === 'IGNOAPS')); n++;
  assert(ev.flags.some((f) => /NSAP/.test(f))); n++;

  console.log(`✓ ${n} checks passed`);
})().catch((e) => { console.error('✗', e.message); process.exit(1); });
