import { createServer } from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi } from '../backend/src/routes.js';
import { resetRepository } from '../backend/src/repository.js';

function startServer() {
  const server = createServer(handleApi);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}
test('user path previews and saves a Kingdee expense reimbursement', async () => {
  const restoreEnv = forceMockExternalEnv();
  const { restore: restoreFetch, deleteSavedBill, replaceSavedBill } = stubKingdeeFetch();
  resetRepository();
  const { server, baseUrl } = await startServer();
  try {
    const templateResponse = await fetch(`${baseUrl}/api/fenbeitong-expense-reimbursement/config/mock-template`);
    const templateBody = await templateResponse.json();
    assert.equal(templateBody.success, true);

    const statusResponse = await fetch(`${baseUrl}/api/system/status`);
    const statusBody = await statusResponse.json();
    assert.equal(statusBody.data.mode.fenbeitong, 'mock');
    assert.equal(statusBody.data.config.fenbeitong.credentialStore, 'sqlite');
    assert.equal(Object.hasOwn(statusBody.data.config.fenbeitong.tenants[0], 'appKey'), false);
    assert.equal(statusBody.data.config.kingdee.accounts.some((account) => account.key === 'jia-zeyu'), true);
    assert.equal(statusBody.data.config.kingdee.acctIds.some((acctId) => acctId.key === 'puhui-6977227150362f'), true);
    assert.equal(statusBody.data.config.integrationSelection.tenantKey, 'puhui');

    const settingsResponse = await fetch(`${baseUrl}/api/integration-settings`);
    const settingsBody = await settingsResponse.json();
    assert.equal(settingsBody.success, true);
    assert.equal(settingsBody.data.selection.tenantKey, 'puhui');
    assert.equal(settingsBody.data.selection.kingdeeAccountKey, 'current');
    assert.equal(settingsBody.data.selection.kingdeeAcctIdKey, 'puhui-6977227150362f');
    assert.equal(settingsBody.data.kingdeeAccounts.some((account) => account.key === 'jia-zeyu'), true);
    assert.equal(settingsBody.data.kingdeeAcctIds.some((acctId) => acctId.key === 'puhui-6977227150362f'), true);
    assert.equal(JSON.stringify(settingsBody.data).includes('test-password'), false);

    const savedSettingsBody = await postJson(`${baseUrl}/api/integration-settings`, {
      tenantKey: 'yingtai',
      kingdeeAccountKey: 'current',
      kingdeeAcctIdKey: 'puhui-6977227150362f'
    }, 'PUT');
    assert.equal(savedSettingsBody.success, true);
    assert.equal(savedSettingsBody.data.selection.tenantKey, 'yingtai');
    assert.equal(savedSettingsBody.data.selection.kingdeeAccountKey, 'current');
    assert.equal(savedSettingsBody.data.selection.kingdeeAcctIdKey, 'puhui-6977227150362f');
    const restoredSettingsBody = await postJson(`${baseUrl}/api/integration-settings`, {
      tenantKey: 'puhui',
      kingdeeAccountKey: 'current',
      kingdeeAcctIdKey: 'puhui-6977227150362f'
    }, 'PUT');
    assert.equal(restoredSettingsBody.data.selection.tenantKey, 'puhui');

    const readyResponse = await fetch(`${baseUrl}/api/ready`);
    const readyBody = await readyResponse.json();
    assert.equal(readyBody.data.ready, true);

    const schedulerStatusResponse = await fetch(`${baseUrl}/api/scheduler/status`);
    const schedulerStatusBody = await schedulerStatusResponse.json();
    assert.equal(schedulerStatusBody.data.enabled, false);
    assert.equal(schedulerStatusBody.data.autoPushErp, false);

    const template = templateBody.data;
    const request = {
      fixedJson: template.mockFixedJson,
      documentDate: template.mockDocumentDate,
      config: template
    };

    const previewBody = await postJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/preview`, request);
    assert.equal(previewBody.data.documentSummary.formId, 'ER_ExpReimbursement');
    assert.ok(previewBody.data.expenseEntries.length >= 2);
    assert.equal(previewBody.data.sourceSummary.requester, '吴立珠');
    assert.equal(previewBody.data.taxSummary.taxAmount, 6.11);
    assert.equal(previewBody.data.expenseEntries[0].expenseItemNumber, 'CI011');
    assert.equal(previewBody.data.documentSummary.documentStatus, 'Z');

    const syncBody = await postJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/sync`, {});
    assert.equal(syncBody.data.batch.status, 'SUCCESS');
    assert.equal(syncBody.data.batch.mockReplacement, true);
    assert.equal(syncBody.data.records.length, 101);
    assert.equal(syncBody.data.records[0].processStage, 'SYNCED');
    assert.equal(syncBody.data.records[0].mockReplacement, true);
    const sourceId = syncBody.data.records[0].sourceId;

    const syncedDocumentsResponse = await fetch(`${baseUrl}/api/fenbeitong-expense-reimbursement/synced-documents`);
    const syncedDocumentsBody = await syncedDocumentsResponse.json();
    assert.equal(syncedDocumentsBody.data.length, 101);
    assert.equal(syncedDocumentsBody.data[0].batchId, syncBody.data.batch.batchId);
    assert.equal(syncedDocumentsBody.data[0].mockReplacement, true);

    const schedulerRunBody = await postJson(`${baseUrl}/api/scheduler/run-once`, {});
    assert.equal(schedulerRunBody.data.sync.batch.status, 'SUCCESS');
    assert.equal(schedulerRunBody.data.sync.records[0].processStage, 'SYNCED');

    const undated = JSON.parse(syncBody.data.records[0].fixedJson);
    for (const expense of undated.data.expenses) expense.cost_custom_fields = [];
    const blocked = await postJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, {
      sourceId, config: template, fixedJson: JSON.stringify(undated)
    });
    assert.equal(blocked.success, false);
    assert.equal(blocked.error.code, 'FENBEITONG_EXPENSE_DATE_MISSING');
    assert.match(blocked.error.message, /MOCK-BX-001.*人工处理/);

    const pushBody = await postJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, {
      sourceId,
      documentDate: template.mockDocumentDate,
      config: template,
      kingdeeAccountKey: 'current',
      kingdeeAcctIdKey: 'puhui-6977227150362f'
    });
    assert.equal(pushBody.success, true, JSON.stringify(pushBody));
    assert.equal(pushBody.data.processStage, 'ERP_EXPENSE_REIMBURSEMENT_SAVED');
    assert.equal(pushBody.data.erpFid, '100033');
    assert.equal(pushBody.data.erpMockReplacement, false);

    const duplicatePushBody = await postJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, {
      sourceId,
      documentDate: template.mockDocumentDate,
      config: template
    });
    assert.equal(duplicatePushBody.success, true);
    assert.equal(duplicatePushBody.data.idempotentReplay, true);
    assert.equal(duplicatePushBody.data.erpFid, '100033');
    assert.equal(duplicatePushBody.data.erpNumber, '23');

    const queryResponse = await fetch(`${baseUrl}/api/fenbeitong-expense-reimbursement/process/${sourceId}`);
    const queryBody = await queryResponse.json();
    assert.equal(queryBody.data.sourceId, sourceId);

    const recordsResponse = await fetch(`${baseUrl}/api/fenbeitong-expense-reimbursement/process`);
    const recordsBody = await recordsResponse.json();
    assert.equal(recordsBody.data.length, 1);

    const logsResponse = await fetch(`${baseUrl}/api/operations/logs`);
    const logsBody = await logsResponse.json();
    assert.ok(logsBody.data.some((log) => log.action === 'ERP_EXPENSE_REIMBURSEMENT_SAVE'));

    for (const [index, forceRetry] of [false, true].entries()) {
      deleteSavedBill();
      const recreated = await postJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, {
        sourceId,
        documentDate: template.mockDocumentDate,
        config: template,
        forceRetry
      });
      assert.equal(recreated.success, true, JSON.stringify(recreated));
      assert.equal(recreated.data.erpFid, String(100034 + index));
      assert.equal(recreated.data.erpNumber, '23');
      assert.equal(recreated.data.processStage, 'ERP_EXPENSE_REIMBURSEMENT_SAVED');
    }

    const retryRequest = { sourceId, documentDate: template.mockDocumentDate, config: template };
    replaceSavedBill();
    const relinked = await postJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, retryRequest);
    assert.equal(relinked.success, true, JSON.stringify(relinked));
    assert.equal(relinked.data.erpFid, '100036');

    replaceSavedBill(1);
    const mismatch = await postJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, retryRequest);
    assert.equal(mismatch.error?.code || mismatch.code, 'KINGDEE_EXISTING_BILL_MISMATCH', JSON.stringify(mismatch));
    const kept = await (await fetch(`${baseUrl}/api/fenbeitong-expense-reimbursement/process/${sourceId}`)).json();
    assert.equal(kept.data.erpFid, '100036');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    restoreFetch();
    restoreEnv();
  }
});

async function postJson(url, body, method = 'POST') {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return response.json();
}

function forceMockExternalEnv() {
  const previous = {
    APP_DATA_DIR: process.env.APP_DATA_DIR,
    FENBEITONG_MODE: process.env.FENBEITONG_MODE,
    KINGDEE_MODE: process.env.KINGDEE_MODE,
    KINGDEE_BASE_URL: process.env.KINGDEE_BASE_URL,
    KINGDEE_ACCT_ID: process.env.KINGDEE_ACCT_ID,
    KINGDEE_ACCT_ID_KEY: process.env.KINGDEE_ACCT_ID_KEY,
    KINGDEE_ACCT_ID_LABEL: process.env.KINGDEE_ACCT_ID_LABEL,
    KINGDEE_USERNAME: process.env.KINGDEE_USERNAME,
    KINGDEE_PASSWORD: process.env.KINGDEE_PASSWORD,
    KINGDEE_ACCOUNT_JIAZEYU_ENABLED: process.env.KINGDEE_ACCOUNT_JIAZEYU_ENABLED,
    KINGDEE_ACCOUNT_JIAZEYU_ACCT_ID: process.env.KINGDEE_ACCOUNT_JIAZEYU_ACCT_ID,
    KINGDEE_ACCOUNT_JIAZEYU_USERNAME: process.env.KINGDEE_ACCOUNT_JIAZEYU_USERNAME,
    KINGDEE_ACCOUNT_JIAZEYU_PASSWORD: process.env.KINGDEE_ACCOUNT_JIAZEYU_PASSWORD
  };
  process.env.APP_DATA_DIR = 'runtime-data/e2e-flow';
  process.env.FENBEITONG_MODE = 'mock';
  process.env.KINGDEE_MODE = 'real';
  process.env.KINGDEE_BASE_URL = 'http://kingdee.test';
  process.env.KINGDEE_ACCT_ID = '6977227150362f';
  process.env.KINGDEE_ACCT_ID_KEY = 'puhui-6977227150362f';
  process.env.KINGDEE_ACCT_ID_LABEL = 'Puhui verified acctID';
  process.env.KINGDEE_USERNAME = 'test-user';
  process.env.KINGDEE_PASSWORD = 'test-password';
  process.env.KINGDEE_ACCOUNT_JIAZEYU_ENABLED = 'true';
  process.env.KINGDEE_ACCOUNT_JIAZEYU_ACCT_ID = '6977227150362f';
  process.env.KINGDEE_ACCOUNT_JIAZEYU_USERNAME = 'jia-user';
  process.env.KINGDEE_ACCOUNT_JIAZEYU_PASSWORD = 'jia-password';
  return () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  };
}

function stubKingdeeFetch() {
  const previousFetch = globalThis.fetch;
  let savedModel;
  let savedFid;
  let nextFid = 100033;
  globalThis.fetch = async (url, options = {}) => {
    const text = String(url);
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.AuthService.ValidateUser.common.kdsvc')) {
      assert.match(String(options.body), /acctID=6977227150362f/);
      assert.match(String(options.body), /username=test-user/);
      return new Response(JSON.stringify({ LoginResultType: 1 }), {
        status: 200,
        headers: { 'Set-Cookie': 'kdservice-sessionid=e2e123; Path=/K3Cloud' }
      });
    }
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.SwitchOrg.common.kdsvc')) {
      assert.equal(options.headers.Cookie, 'kdservice-sessionid=e2e123');
      const data = JSON.parse(new URLSearchParams(String(options.body)).get('data'));
      assert.deepEqual(data, { OrgNumber: '886' });
      return new Response(JSON.stringify({
        Result: {
          ResponseStatus: {
            IsSuccess: true,
            Errors: [],
            SuccessEntitys: [{ Id: 238131, Number: '886', DIndex: 0 }]
          }
        }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (text.includes('DynamicFormService.QueryBusinessInfo')) {
      return new Response(JSON.stringify({ Result: { ResponseStatus: { IsSuccess: true },
        NeedReturnData: { Entrys: [{ Key: 'FEntity', Fields: [{
          Key: 'F_ora_Date_83g', PropertyName: 'F_ora_Date_83g', FieldType: 61,
          Name: [{ Key: 2052, Value: '提交日期' }]
        }, {
          Key: 'F_ora_Decimal_qtr', PropertyName: 'F_ora_Decimal_qtr', FieldType: 106, Name: '不含税金额'
        }] }] }
      } }), { headers: { 'Content-Type': 'application/json' } });
    }
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.ExecuteBillQuery.common.kdsvc')) {
      const body = JSON.parse(String(options.body));
      const query = JSON.parse(body.data);
      let rows;
      if (query.FormId === 'BD_Empinfo') {
        rows = [[5093315, 'PH022', '吴立珠', '886']];
      } else if (query.FormId === 'BD_Department') {
        rows = [[6001, 'BM000006', query.FilterString?.[0]?.Value || '销售部', '886']];
      } else if (query.FormId === 'ER_ExpReimbursement') {
        rows = savedFid && query.FilterString?.[0]?.Value === '23' ? [[savedFid, '23']] : [];
      } else {
        throw new Error(`unexpected Kingdee query form: ${query.FormId}`);
      }
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.Save.common.kdsvc')) {
      assert.equal(options.headers.Cookie, 'kdservice-sessionid=e2e123');
      const body = JSON.parse(String(options.body));
      assert.equal(body.formid, 'ER_ExpReimbursement');
      const payload = JSON.parse(body.data);
      assert.equal(Number(payload.Model.FID || 0), 0);
      savedModel = payload.Model;
      savedFid = nextFid++;
      assert.equal(payload.Model.FOrgID.FNumber, '886');
      assert.ok(payload.Model.FEntity.length >= 2);
      assert.deepEqual(payload.Model.FEntity.map((entry) => entry.F_PAEZ_Date), ['2026-07-01', '2026-07-01']);
      return new Response(JSON.stringify({
        Result: {
          Id: String(savedFid),
          Number: '23',
          ResponseStatus: { IsSuccess: true, Errors: [] }
        }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.View.common.kdsvc')) {
      const body = JSON.parse(String(options.body));
      if (body.formid === 'BD_Empinfo') {
        return new Response(JSON.stringify({
          Result: {
            ResponseStatus: { IsSuccess: true, Errors: [] },
            Result: {
              EmpinfoBank: [{
                OpenBankName: [{ Key: 2052, Value: '测试银行' }],
                BankHolder: '吴立珠',
                BankCode: '6222000000000000',
                IsDefault: true
              }]
            }
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      assert.equal(body.formid, 'ER_ExpReimbursement');
      if (JSON.parse(body.data).Id !== String(savedFid)) {
        return new Response(JSON.stringify({
          Result: { ResponseStatus: { IsSuccess: false, Errors: [{
            Message: '数据在系统中不存在，可能已经被删除 [TableName=t_ER_ExpenseReimb]'
          }] } }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: {
            FID: savedFid,
            FBillNo: '23',
            FOrgID: savedModel.FOrgID,
            FProposerID: savedModel.FProposerID,
            FRequestDeptID: savedModel.FRequestDeptID,
            FBillTypeID: savedModel.FBillTypeID,
            FExpAmountSum: savedModel.FExpAmountSum,
            Date: savedModel.FDate,
            F_ora_Text_qtr: savedModel.F_ora_Text_qtr,
            FRequestType: savedModel.FRequestType,
            FRealPay: savedModel.FRealPay,
            BankBranchT: savedModel.FBankBranchT,
            BankAccountNameT: savedModel.FBankAccountNameT,
            BankAccountT: savedModel.FBankAccountT,
            ER_ExpenseReimbEntry: savedModel.FEntity.map((entry) => ({
              ...entry,
              BankBranch: entry.FBankBranch,
              BankAccountName: entry.FBankAccountName,
              BankAccount: entry.FBankAccount
            })),
            FDocumentStatus: 'Z'
          }
        }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (new URL(text).hostname === 'kingdee.test') throw new Error(`Unexpected Kingdee endpoint: ${text}`);
    return previousFetch(url, options);
  };
  return {
    restore() {
      globalThis.fetch = previousFetch;
    },
    deleteSavedBill() {
      savedFid = undefined;
    },
    replaceSavedBill(amountDifference = 0) {
      savedFid = nextFid++;
      savedModel.FExpAmountSum += amountDifference;
    }
  };
}
