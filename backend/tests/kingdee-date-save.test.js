import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runWithAssistantSession } from '../src/assistant-session-context.js';
import { buildMockTemplate } from '../src/mock-template.js';
import { buildExpenseReimbursementPreview } from '../src/expense-reimbursement-mapper.js';
import { saveKingdeeExpenseReimbursement, clearKingdeeEmployeeNumberCacheForTest } from '../src/adapters/kingdee-client.js';

test('real save adapts submission fields per target account and retains FID on failed readback', async () => {
  const originalFetch = globalThis.fetch;
  clearKingdeeEmployeeNumberCacheForTest();
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.complete_time = '2026-12-07 12:00:00';
  const payload = buildExpenseReimbursementPreview({ fixedJson: JSON.stringify(source), config }).payload;
  let key;
  let entity;
  let behavior;
  let savedModel;
  let saveCount = 0;
  let queryCount = 0;
  const reply = (body) => new Response(JSON.stringify(body), {
    headers: { 'Set-Cookie': 'session=date-test', 'Content-Type': 'application/json' }
  });
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('ValidateUser')) return reply({ LoginResultType: 1 });
    if (path.includes('SwitchOrg')) return reply({ Result: { ResponseStatus: { IsSuccess: true } } });
    if (path.includes('QueryBusinessInfo')) {
      queryCount += 1;
      return reply({ Result: { ResponseStatus: { IsSuccess: true }, NeedReturnData: { Entrys: [{
        Key: entity, Fields: behavior === 'missing-metadata' ? [] : [{ Key: key, PropertyName: 'SubmissionDate',
          FieldType: 61, Name: [{ Key: 2052, Value: '提交日期' }] }]
      }, { Key: 'FEntity', Fields: [
        { Key: 'F_ora_Decimal_qtr', PropertyName: 'F_ora_Decimal_qtr', FieldType: 106, Name: '不含税金额' }
      ] }] } } });
    }
    if (path.includes('ExecuteBillQuery')) return reply([]);
    if (path.includes('DynamicFormService.Save')) {
      savedModel = JSON.parse(JSON.parse(options.body).data).Model;
      saveCount += 1;
      assert.equal(savedModel.FDate, '2026-12-07');
      assert.equal(savedModel.FEntity[0].F_ora_Date_83g, undefined);
      assert.equal(entity === 'FEntity' ? savedModel.FEntity[0][key] : savedModel[key], '2026-07-11');
      return reply({ Result: { Id: 901, Number: savedModel.FBillNo, ResponseStatus: { IsSuccess: true } } });
    }
    if (path.includes('DynamicFormService.View')) {
      if (behavior === 'view-failed') return reply({ Result: { ResponseStatus: { IsSuccess: false, Errors: [{ Message: '回读不可用' }] } } });
      const model = structuredClone(savedModel);
      const rows = entity === 'FEntity' ? model.FEntity : [model];
      for (const row of rows) {
        row.SubmissionDate = behavior === 'date-dropped' ? null : row[key];
        delete row[key];
      }
      return reply({ Result: { ResponseStatus: { IsSuccess: true }, Result: model } });
    }
    assert.fail(`unexpected endpoint ${path}`);
  };
  try {
    for (const [index, scenario] of ['entry', 'header', 'date-dropped', 'view-failed', 'missing-metadata'].entries()) {
      behavior = scenario;
      key = `F_TEST_Submission_${index}`;
      entity = scenario === 'header' ? 'FBillHead' : 'FEntity';
      const session = { kingdeeConfig: { baseUrl: 'http://kingdee-date.test', acctId: `ACCOUNT-${index}`,
        username: 'test', password: 'test', lcid: 2052 } };
      const before = saveCount;
      await runWithAssistantSession(session, async () => {
        if (scenario === 'missing-metadata') {
          await assert.rejects(saveKingdeeExpenseReimbursement(payload), { code: 'KINGDEE_SUBMISSION_DATE_FIELD_INVALID' });
          assert.equal(saveCount, before);
        } else if (scenario === 'date-dropped' || scenario === 'view-failed') {
          await assert.rejects(saveKingdeeExpenseReimbursement(payload), (error) => {
            assert.equal(error.detail.savedResult.erpFid, '901');
            assert.equal(error.code, scenario === 'date-dropped'
              ? 'KINGDEE_SOURCE_DATES_MISMATCH' : 'KINGDEE_SAVE_VERIFICATION_UNAVAILABLE');
            if (scenario === 'date-dropped') {
              assert.match(error.message, /F_TEST_Submission_2/);
              assert.match(error.message, /回读 空/);
            }
            return true;
          });
        } else {
          assert.equal((await saveKingdeeExpenseReimbursement(payload)).erpFid, '901');
        }
      });
    }
    assert.equal(queryCount, 5);
  } finally {
    globalThis.fetch = originalFetch;
    clearKingdeeEmployeeNumberCacheForTest();
  }
});
