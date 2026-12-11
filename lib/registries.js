// Mock government registries. ALL DATA IS SYNTHETIC: no real person, Aadhaar or phone number.
// In production these are consented API calls: Aadhaar e-KYC via DigiLocker / API Setu, TN PDS smart card,
// UDID (disability ID) portal, Civil Registration System, NSAP-PPS (existing pensions), NPCI mapper (DBT bank seeding).

const CITIZENS = {
  // Murugan, 71: partially blind farm labourer. Old-age pension + low-vision aid + 70+ health cover.
  '9000000001': {
    aadhaar: { maskedId: 'XXXX-XXXX-4417', name: 'Murugan Kandasamy', dob: '1955-06-14', gender: 'M', district: 'Villupuram', taluk: 'Vikravandi', bankSeeded: true },
    pds: { cardNo: 'TN-VPM-0213-7781', headName: 'Murugan Kandaswamy', type: 'PHH', members: 2 },
    udid: { id: 'TN0310219550061', type: 'Low vision', percent: 60 },
    crs: { spouseDeathRecord: null },
    nsap: { existingPension: null },
  },
  // Selvi, 34: wheelchair user (locomotor disability 85%). Disability pension + motorised tricycle.
  '9000000002': {
    aadhaar: { maskedId: 'XXXX-XXXX-9083', name: 'Selvi Rajendran', dob: '1992-02-03', gender: 'F', district: 'Villupuram', taluk: 'Gingee', bankSeeded: true },
    pds: { cardNo: 'TN-VPM-0451-1290', headName: 'Selvi Rajendran', type: 'AAY', members: 3 },
    udid: { id: 'TN0310219920114', type: 'Locomotor disability', percent: 85 },
    crs: { spouseDeathRecord: null },
    nsap: { existingPension: null },
  },
  // Lakshmi, 66: widow with hearing loss and no disability ID yet. Uses the SMS path.
  '9000000003': {
    aadhaar: { maskedId: 'XXXX-XXXX-2265', name: 'Lakshmi Arumugam', dob: '1960-09-21', gender: 'F', district: 'Villupuram', taluk: 'Tindivanam', bankSeeded: false },
    pds: { cardNo: 'TN-VPM-0388-5521', headName: 'Lakshmi Arumugam', type: 'PHH', members: 1 },
    udid: null,
    crs: { spouseDeathRecord: { regNo: 'CRS-VPM-2021-30877', year: 2021 } },
    nsap: { existingPension: null },
  },
};

const PERSONAS = [
  { phone: '9000000001', label: 'Murugan (71, partially blind): happy path' },
  { phone: '9000000002', label: 'Selvi (34, wheelchair user)' },
  { phone: '9000000003', label: 'Lakshmi (66, widow, hearing loss): use SMS' },
  { phone: '9000000099', label: 'Unknown number: no records' },
];

class RegistryDownError extends Error {}

function fetchRecords(phone, toggles) {
  if (toggles.registryDown) throw new RegistryDownError('PDS / UDID API timeout after 8s');
  const c = CITIZENS[phone];
  if (!c) return null;
  const copy = JSON.parse(JSON.stringify(c));
  if (toggles.nameMismatch && phone === '9000000001') copy.pds.headName = 'K. Murukan Velu';
  return copy;
}

module.exports = { fetchRecords, RegistryDownError, PERSONAS };
