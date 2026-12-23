import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runWithAssistantSession } from '../src/assistant-session-context.js';
import { buildMockTemplate } from '../src/mock-template.js';
import { buildExpenseReimbursementPreview } from '../src/expense-reimbursement-mapper.js';
import { resolveUntaxedAmountField } from '../src/kingdee-untaxed-amount.js';
import { saveKingdeeExpenseReimbursement, clearKingdeeEmployeeNumberCacheForTest } from '../src/adapters/kingdee-client.js';

const custom = {
  Key: 'F_TEST_Net', PropertyName: 'NetValue', FieldType: 106,
  Name: [{ Key: 2052, Value: '不含税金额' }]
};
const standard = [
  { Key: 'FTaxSubmitAmt', FieldType: 106, Name: '费用金额' },
  { Key: 'FLOCNOTAXAMOUNT', FieldType: 106, Name: '不含税金额本位币' }
];
function metadata(fields) {
  return { Result: { ResponseStatus: { IsSuccess: true }, NeedReturnData: { Entrys: [
    { Key: 'FBillHead', Fields: [custom] },
    { Key: 'FEntity', Fields: [
      { Key: 'F_ora_Date_83g', PropertyName: 'F_ora_Date_83g', FieldType: 61, Name: '提交日期' },
      ...fields
    ] }
  ] } } };
}

test('resolve the entry amount only, reject ambiguous, locked or incomplete metadata before saving', () => {
  assert.equal(resolveUntaxedAmountField(metadata(standard)), null);
  const field = resolveUntaxedAmountField(metadata([...standard, custom]));
  assert.deepEqual(field, { key: custom.Key, property: custom.PropertyName });
  for (const fields of [[], [standard[0]], [custom, custom], [{ ...custom, IsEditLock: true }],
    [{ ...custom, FieldType: 61 }], [{ ...custom, PropertyName: '' }]]) {
    assert.throws(() => resolveUntaxedAmountField(metadata(fields)), { code: 'KINGDEE_UNTAXED_FIELD_INVALID' });
  }
  const config = buildMockTemplate();
  const preview = (untaxedAmountField) => buildExpenseReimbursementPreview({
    config, fixedJson: config.mockFixedJson, untaxedAmountField
  });
  const mapped = preview(field);
  const standardOnly = preview(null);
  assert.notEqual(mapped.contentHash, standardOnly.contentHash);
  assert.equal(mapped.payload.Model.FEntity[0][custom.Key], 101.89);
  for (const record of [mapped, standardOnly]) {
    const entry = record.payload.Model.FEntity[0];
    assert.equal(Object.hasOwn(entry, 'F_ora_Decimal_qtr'), false);
    assert.equal(entry.FLOCNOTAXAMOUNT, 101.89);
  }
});

test('standard-only and renamed net fields support refund correction and reject missing or wrong mapped values', async () => {
  const originalFetch = globalThis.fetch;
  clearKingdeeEmployeeNumberCacheForTest();
  const payload = { Model: {
    FID: 102, FBillNo: 'NET-TEST', FOrgID: { FNumber: '886' }, FExpAmountSum: 59.23,
    FEntity: [75.23, -16].map((amount) => ({
      FExpenseAmount: amount, FExpSubmitAmount: amount, FTaxSubmitAmt: amount,
      FLOCNOTAXAMOUNT: amount, F_ora_Decimal_qtr: amount
    }))
  } };
  let renamed, mode, rows, patches;
  let queries = 0;
  const success = (result) => Response.json({ Result: { ResponseStatus: { IsSuccess: true }, ...result } });
  globalThis.fetch = async (url, options) => {
    const path = String(url);
    if (path.includes('ValidateUser')) return Response.json({ LoginResultType: 1 }, { headers: { 'Set-Cookie': 'session=test' } });
    if (path.includes('SwitchOrg')) return success({});
    if (path.includes('QueryBusinessInfo')) {
      queries++;
      return Response.json(metadata(renamed ? [...standard, custom] : standard));
    }
    if (path.includes('DynamicFormService.Save')) {
      const { Model, NeedUpDateFields } = JSON.parse(JSON.parse(options.body).data);
      assert.equal(Model.FID, 102);
      if (NeedUpDateFields?.length) {
        patches++;
        const expected = { FEntryID: 202, FLOCNOTAXAMOUNT: -16 };
        if (renamed) expected.F_TEST_Net = -16;
        assert.deepEqual(Model.FEntity, [expected]);
        assert.deepEqual(NeedUpDateFields, ['FEntity', ...Object.keys(expected).slice(1)]);
        if (mode !== 'ignored') {
          rows[1].LOCNOTAXAMOUNT = -16;
          if (renamed) rows[1].NetValue = -16;
        }
      } else {
        rows = Model.FEntity.map((entry, i) => {
          assert.equal(Object.hasOwn(entry, 'F_ora_Decimal_qtr'), false);
          assert.equal(entry.F_TEST_Net, renamed ? entry.FLOCNOTAXAMOUNT : undefined);
          const row = { Id: 201 + i, ExpenseAmount: entry.FExpenseAmount, ExpSubmitAmount: entry.FExpSubmitAmount,
            TaxSubmitAmt: Math.abs(entry.FTaxSubmitAmt), LOCNOTAXAMOUNT: Math.abs(entry.FLOCNOTAXAMOUNT) };
          if (renamed && mode !== 'dropped') row.NetValue = Math.abs(entry.F_TEST_Net);
          return row;
        });
        if (mode === 'wrong') rows[1].LOCNOTAXAMOUNT = 15;
        if (mode === 'no-local') delete rows[0].LOCNOTAXAMOUNT;
      }
      return success({ Id: 102, Number: 'NET-TEST' });
    }
    if (path.includes('DynamicFormService.View')) {
      return success({ Result: { Id: 102, BillNo: 'NET-TEST', DocumentStatus: 'A',
        OrgID: { Number: '886' }, ExpAmountSum: 59.23, ER_ExpenseReimbEntry: rows } });
    }
    assert.fail('unexpected Kingdee endpoint');
  };
  try {
    for (renamed of [false, true]) {
      const session = { kingdeeConfig: { baseUrl: 'http://mock.test', acctId: 'NET-' + renamed,
        username: 'test', password: 'test', lcid: 2052 } };
      const save = () => runWithAssistantSession(session, () => saveKingdeeExpenseReimbursement(payload));
      mode = 'correct';
      patches = 0;
      const saved = await save();
      assert.equal(saved.correctedLocalUntaxedAmounts, true);
      assert.equal(saved.erpFid, '102');
      assert.equal(patches, 1);
      for (mode of ['wrong', 'no-local', 'ignored', ...(renamed ? ['dropped'] : [])]) {
        patches = 0;
        await assert.rejects(save(), (error) => {
          assert.equal(error.code, 'KINGDEE_SAVE_TARGET_MISMATCH');
          assert.equal(error.detail.savedResult.erpFid, '102');
          if (mode === 'dropped') {
            assert.equal(error.detail.mismatches[0].field, 'FEntity[0].F_TEST_Net');
            assert.equal(error.detail.mismatches[0].actual, null);
          }
          return true;
        });
        assert.equal(patches, mode === 'ignored' ? 1 : 0);
      }
    }
    assert.equal(queries, 2);
  } finally {
    globalThis.fetch = originalFetch;
    clearKingdeeEmployeeNumberCacheForTest();
  }
});
