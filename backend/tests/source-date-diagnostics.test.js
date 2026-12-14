import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('offline date diagnosis isolates header and detail errors without changing the state file', () => {
  const directory = mkdtempSync(join(tmpdir(), 'fbt-date-diagnostic-'));
  const path = join(directory, 'state.json');
  const record = (actual) => ({ sourceCode: 'BILL', erpFid: '123',
    expenseReimbursementPayload: JSON.stringify({ Model: {
      FDate: '2026-11-01', FEntity: [{ F_ora_Date_83g: '2026-11-01' }]
    } }), erpRawResponse: JSON.stringify({ view: { Result: { Result: actual } } }) });
  const state = JSON.stringify({ voucherRecords: {
    match: record({ Date: '2026-11-01T00:00:00', ER_ExpenseReimbEntry: [{ F_ora_Date_83g: '2026-11-01' }] }),
    headerError: record({ Date: '2026-12-01', ER_ExpenseReimbEntry: [{ F_ora_Date_83g: '2026-11-01' }] }),
    detailError: record({ Date: '2026-11-01', ER_ExpenseReimbEntry: [{}] }),
    unavailable: { sourceCode: 'BILL', erpRawResponse: 'bad-json' },
    unrelated: { sourceCode: 'OTHER' }
  }, password: 'diagnostic-secret' });
  try {
    writeFileSync(path, state);
    const output = execFileSync(process.execPath, ['scripts/diagnose-source-dates.js', '--state', path, '--bill', 'BILL'], { encoding: 'utf8' });
    const result = JSON.parse(output);
    assert.deepEqual(result.summary, { records: 4, matched: 1, mismatched: 2, unavailable: 1,
      applicationDateMismatches: 1, submissionDateMismatches: 1 });
    assert.equal(result.details[1].mismatches[0].actualPropertyPresent, false);
    assert.equal(readFileSync(path, 'utf8'), state);
    assert.doesNotMatch(output, /diagnostic-secret|password/);
  } finally {
    rmSync(path);
    rmdirSync(directory);
  }
});
