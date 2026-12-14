import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySubmissionDateField, resolveSubmissionDateField, sourceDateMismatches } from '../src/kingdee-submission-date.js';

function metadata(fields) {
  return { Result: { ResponseStatus: { IsSuccess: true }, NeedReturnData: {
    Entrys: [{ Key: 'FEntity', Fields: fields }]
  } } };
}

function dateField(key = 'F_TargetSubmissionDate', extra = {}) {
  return { Key: key, PropertyName: key, FieldType: 61,
    Name: [{ Key: 2052, Value: '提交日期' }], ...extra };
}

test('submission date follows target metadata instead of the local date field', () => {
  const field = resolveSubmissionDateField(metadata([dateField()]));
  const payload = { Model: { FDate: '2026-12-07', FEntity: [
    { F_ora_Date_83g: '2026-12-01', F_WSGV_Text_qtr: '机票' },
    { F_ora_Date_83g: '2026-12-01', F_WSGV_Text_qtr: '火车' }
  ] } };
  const mapped = applySubmissionDateField(payload, field);
  assert.equal(mapped.Model.FDate, '2026-12-07');
  assert.ok(mapped.Model.FEntity.every((entry) => entry.F_TargetSubmissionDate === '2026-12-01'
    && !Object.hasOwn(entry, 'F_ora_Date_83g')));
  assert.deepEqual(mapped.Model.FEntity.map((entry) => entry.F_WSGV_Text_qtr), ['机票', '火车']);
  assert.equal(payload.Model.FEntity[0].F_ora_Date_83g, '2026-12-01');
});

test('header submission date uses its actual View property and preserves the final review date', () => {
  const field = resolveSubmissionDateField(metadata([dateField('FSubmission', {
    EntityKey: 'FBillHead', PropertyName: 'Submission'
  })]));
  const payload = applySubmissionDateField({ Model: { FDate: '2026-12-07',
    FEntity: [{ F_ora_Date_83g: '2026-12-01' }] } }, field);
  assert.equal(payload.Model.FSubmission, '2026-12-01');
  assert.equal(payload.Model.FEntity[0].F_ora_Date_83g, undefined);
  assert.deepEqual(sourceDateMismatches(payload, { Result: { Result: {
    Date: '2026-12-07T00:00:00', Submission: '2026-12-01T00:00:00'
  } } }, field), []);
});

test('missing, duplicate, locked, wrong type and unsupported entity fields fail before saving', () => {
  for (const fields of [[], [dateField(), dateField('FSecond')], [dateField('FLocked', { IsEditLock: true })],
    [dateField('FText', { FieldType: 101 })], [dateField('FDate')],
    [dateField('FOther', { EntityKey: 'FOther' })]]) {
    assert.throws(() => resolveSubmissionDateField(metadata(fields)), { code: 'KINGDEE_SUBMISSION_DATE_FIELD_INVALID' });
  }
  assert.throws(() => resolveSubmissionDateField({ Result: { ResponseStatus: { IsSuccess: false } } }),
    { code: 'KINGDEE_SUBMISSION_DATE_METADATA_FAILED' });
});

test('readback checks every detail date and reports expected, actual and exact field', () => {
  const field = { key: 'FSubmission', property: 'Submission', entity: 'FEntity' };
  const payload = { Model: { FDate: '2026-12-07', FEntity: [
    { FSubmission: '2026-12-01' }, { FSubmission: '2026-12-01' }
  ] } };
  const mismatches = sourceDateMismatches(payload, { Result: { Result: {
    Date: '2026-12-07', ER_ExpenseReimbEntry: [{ Submission: '2026-12-01' }, {}]
  } } }, field);
  assert.deepEqual(mismatches, [{ field: 'FEntity[1].FSubmission', label: '第2条明细提交日期',
    expected: '2026-12-01', actual: '' }]);
});

test('conflicting source submission dates never overwrite each other', () => {
  assert.throws(() => applySubmissionDateField({ Model: { FEntity: [
    { F_ora_Date_83g: '2026-12-01' }, { F_ora_Date_83g: '2026-12-02' }
  ] } }, { key: 'FSubmission', entity: 'FEntity' }), { code: 'KINGDEE_SUBMISSION_DATE_CONFLICT' });
});
