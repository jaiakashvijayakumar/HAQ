# Haq (ஹக் · हक़ · "your right")

**One free, scam-proof phone call that gets elderly and differently abled citizens every benefit they are entitled to: no form, no middleman, no fee.**

Code Relay 5.0 · Round 1 · Web2 track · AI for Bharat · Sub-track 01 Governance & Public Services
Team **Code Crackers**, Amrita Vishwa Vidyapeetham, Chennai Campus (B.Tech Cyber Security, 1st year):
Jaiakash V (lead) · Thirupathi S · Naresh S · Nithya Prasanth M

> All data in this repo is **synthetic**. No real person, Aadhaar number or record is used. No API keys are needed or committed.

## The problem

Murugan, 71, partially blind, farm labourer in Vikravandi taluk (Villupuram, Tamil Nadu), qualifies for an old-age pension, a free low-vision kit (ADIP) and Ayushman Vay Vandana health cover. He receives none of them: the forms need someone who can read, middlemen charge ₹200–500, and "pension office" scam callers ask elderly people for OTPs and fees.

## What Haq does

1. **Missed call** to the official number (or SMS "HAQ" if deaf, or walk into an e-Sevai centre).
2. **Official callback** in Tamil (Hindi, English in the demo; 22 languages via Bhashini in the pilot). Every call says: *Haq never asks for money, OTP or bank details. Press 9 to report a scam.*
3. **4 questions** by voice, keypad or SMS: age, marital status, disability, existing pension.
4. **Second consent**, then records are fetched (Aadhaar, TN PDS ration card, UDID disability ID, CRS death record, NSAP pension list). No uploads.
5. **Versioned rules decide** eligibility for every elderly/disability scheme (one monthly pension only). The AI only understands speech and writes explanations and a case summary.
6. **Officer says yes or no** (Special Tahsildar SSS / District Differently Abled Welfare Officer) on a digitally signed application, with reasons.
7. **SMS from HAQGOV**, money by DBT only to the Aadhaar-seeded account.

## Anti-scam shield

| Attack | Defence (all running in the prototype) |
|---|---|
| Fake "Haq" caller | Haq only calls back after the citizen's missed call, from one official number; citizen can verify any call by a missed call (`/api/verify-call`) |
| OTP / fee demand | Every call says Haq never asks for money or OTP; press 9 anywhere → report to 1930 |
| Money redirection | No bank details ever collected; DBT only to the Aadhaar-seeded account; unseeded → held and flagged |
| Fake SMS | Real SMS only from DLT sender `HAQGOV` |
| Middleman mass-filing | Fraud signal: 3+ applications by one operator in 10 min, or repeat filings per phone |
| Insider tampering | HMAC-signed application packet; any edit breaks the signature and blocks approval; hash-chained audit log |

## Failure drill (toggle live in the demo)

- **Bad line / dialect:** confidence < 0.7 → read back, keypad re-ask → after 2 misses, human handoff ticket + SMS.
- **Registry down:** request saved, "no need to call again", retry with backoff, auto-sync, ops alert after 4 failures.
- **Name mismatch:** never auto-rejected; "needs verification", officer must write how they verified.
- Also: dropped call resumes, kiosk offline queue with idempotency keys, SMS STOP purges data.

## Run it

Requires Node.js 18+. No `npm install`.

```
node server.js
```

Open http://localhost:3000 . Add `?autoplay=1` to replay Murugan's Tamil call.

Optional local LLM (for richer case summaries): install Ollama, `ollama pull llama3.2:3b`, then run with `OLLAMA_MODEL=llama3.2:3b`. Without it Haq uses templates; rules work the same either way.

Tests:

```
node test/nlu.test.js     # 47 unit checks (Tamil/Hindi/English understanding, rules)
node test/e2e.test.js     # 20 end-to-end checks (needs server running)
```

## Demo citizens (synthetic)

| Phone | Persona | Shows |
|---|---|---|
| 9000000001 | Murugan, 71, low vision 60% | Happy path: IGNOAPS + ADIP low-vision kit + Vay Vandana |
| 9000000002 | Selvi, 34, locomotor 85% | IGNDPS + motorised tricycle |
| 9000000003 | Lakshmi, 66, widow, hard of hearing | SMS path, widow pension, bank not seeded → payment held |
| 9000000099 | unknown | No records → helper desk |

## Architecture

`public/` web demo (phone, kiosk, SMS, officer dashboard, audit trail) → `server.js` orchestrator (state machine, consent, queue, signing, fraud checks) → `lib/nlu.js` (rules → optional LLM → human), `lib/rules.js` (schemes as data, versioned), `lib/registries.js` (synthetic registries), `lib/ai.js` (grounded summaries), `lib/prompts.js` (ta/hi/en).

Pilot stack: Bhashini (IndicConformer ASR, Indic-Parler-TTS), Llama 3.1 8B in the State Data Centre, PostgreSQL + Redis, state IVR, API Setu / DigiLocker / UDID.

## Honesty notes

Scheme rules are simplified for the demo. Costs and loads are estimates. Speech in the browser demo uses the Web Speech API; the pilot uses Bhashini.
