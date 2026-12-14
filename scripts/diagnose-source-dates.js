import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Offline diagnosis for the date fields sent by release 3a173f9. This reads
// existing Save/View snapshots only; it never logs in or writes ERP/state data.
const options = {};
for (let index = 2; index < process.argv.length; index += 2) {
  const option = process.argv[index];
  if (!['--state', '--bill'].includes(option) || !process.argv[index + 1]) {
    throw new Error('Usage: node scripts/diagnose-source-dates.js [--state path/to/state.json] [--bill sourceBillNumber]');
  }
  options[option] = process.argv[index + 1];
}
const state = JSON.parse(readFileSync(resolve(options['--state'] || 'runtime-data/state.json'), 'utf8'));
const records = Object.values(state.voucherRecords || {})
  .filter((record) => !options['--bill'] || record.sourceCode === options['--bill']);
const summary = { records: records.length, matched: 0, mismatched: 0, unavailable: 0,
  applicationDateMismatches: 0, submissionDateMismatches: 0 };
const details = [];
const day = (value) => String(value ?? '').trim().slice(0, 10);

for (const record of records) {
  let expected;
  let actual;
  try {
    expected = JSON.parse(record.expenseReimbursementPayload || '{}').Model;
    actual = JSON.parse(record.erpRawResponse || '{}').view?.Result?.Result;
  } catch {
    // Report unavailable evidence, without claiming that the dates match.
  }
  if (!expected || !actual) {
    summary.unavailable += 1;
    continue;
  }
  const mismatches = [];
  const check = (field, sent, received, present) => {
    if (sent && day(sent) !== day(received)) {
      mismatches.push({ field, expected: day(sent), actual: day(received),
        actualType: received === null ? 'null' : typeof received, actualPropertyPresent: present });
    }
  };
  check('FDate', expected.FDate, actual.Date ?? actual.FDate,
    Object.hasOwn(actual, 'Date') || Object.hasOwn(actual, 'FDate'));
  const entries = actual.ER_ExpenseReimbEntry || actual.FEntity || [];
  for (const [index, entry] of (expected.FEntity || []).entries()) {
    check(`FEntity[${index}].F_ora_Date_83g`, entry.F_ora_Date_83g, entries[index]?.F_ora_Date_83g,
      Object.hasOwn(entries[index] || {}, 'F_ora_Date_83g'));
  }
  if (!mismatches.length) {
    summary.matched += 1;
    continue;
  }
  summary.mismatched += 1;
  if (mismatches.some((item) => item.field === 'FDate')) summary.applicationDateMismatches += 1;
  if (mismatches.some((item) => item.field !== 'FDate')) summary.submissionDateMismatches += 1;
  details.push({ sourceBillNumber: record.sourceCode, erpFid: record.erpFid, erpNumber: record.erpNumber,
    errorCode: record.lastErpRetryErrorCode || '', mismatches,
    expectedEntryCount: expected.FEntity?.length || 0, actualEntryCount: entries.length,
    headerDateProperties: Object.keys(actual).filter((key) => /date/i.test(key)),
    detailDateProperties: [...new Set(entries.flatMap((entry) => Object.keys(entry).filter((key) => /date/i.test(key))))]
  });
}
console.log(JSON.stringify({ mode: 'offline-read-only', validatorRelease: '3a173f9', summary, details }, null, 2));
