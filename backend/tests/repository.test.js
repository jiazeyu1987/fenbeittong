import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { buildConfigTemplate, buildMockTemplate } from '../src/mock-template.js';
import { buildExpenseReimbursementPreview } from '../src/expense-reimbursement-mapper.js';
import { resolveExpenseReimbursementInputForTest } from '../src/services/expense-reimbursement-workflow.js';

const buildVoucherPreview = ({ voucherDate, ...input }) => buildExpenseReimbursementPreview({
  ...input,
  documentDate: voucherDate
});
import {
  findPreparedRecord,
  findSyncedDocument,
  clearStateCacheForTest,
  getConfig,
  getIntegrationSelection,
  getIntegrationSettings,
  getKingdeeAccountSelection,
  getKingdeeAcctIdSelection,
  getDashboardSummary,
  listFenbeitongRequesterCatalog,
  listSyncedDocuments,
  listOperationLogs,
  listProcessRecords,
  isRealPushedRecord,
  hasFenbeitongPaymentTime,
  markPushedToErp,
  preserveKingdeeSaveVerificationFailure,
  markPaymentStatusSyncBatch,
  recordOperation,
  renameStateFileWithRetryForTest,
  resetRepository,
  restoreErpPushAfterRetryFailure,
  saveConfig,
  saveFenbeitongRequesterCatalog,
  savePreparedRecord,
  saveIntegrationSelection,
  saveSyncedDocument,
  saveSyncedDocuments,
  settlementCycleMonthForTest
} from '../src/repository.js';

test('repository validates a cross-month settlement against its end month', () => {
  assert.equal(settlementCycleMonthForTest('2026/03/20-2026/04/19'), '202604');
});

test('retries a transient Windows state-file rename lock', () => {
  let attempts = 0;
  const delays = [];
  renameStateFileWithRetryForTest(
    'state.tmp',
    'state.json',
    () => {
      attempts += 1;
      if (attempts < 3) {
        const error = new Error('operation not permitted');
        error.code = 'EPERM';
        throw error;
      }
    },
    (milliseconds) => delays.push(milliseconds)
  );

  assert.equal(attempts, 3);
  assert.deepEqual(delays, [25, 50]);
});

test('a source without a prepared record is not treated as pushed to ERP', () => {
  assert.equal(isRealPushedRecord(null), false);
  assert.equal(isRealPushedRecord(undefined), false);
});

const previousAppDataDir = process.env.APP_DATA_DIR;
const previousFenbeitongMode = process.env.FENBEITONG_MODE;
const previousKingdeeEnv = {
  KINGDEE_ACCT_ID: process.env.KINGDEE_ACCT_ID,
  KINGDEE_ACCT_ID_KEY: process.env.KINGDEE_ACCT_ID_KEY,
  KINGDEE_ACCT_ID_LABEL: process.env.KINGDEE_ACCT_ID_LABEL,
  KINGDEE_USERNAME: process.env.KINGDEE_USERNAME,
  KINGDEE_PASSWORD: process.env.KINGDEE_PASSWORD,
  KINGDEE_ACCOUNT_CURRENT_LABEL: process.env.KINGDEE_ACCOUNT_CURRENT_LABEL,
  KINGDEE_ACCOUNT_JIAZEYU_ENABLED: process.env.KINGDEE_ACCOUNT_JIAZEYU_ENABLED,
  KINGDEE_ACCOUNT_JIAZEYU_LABEL: process.env.KINGDEE_ACCOUNT_JIAZEYU_LABEL,
  KINGDEE_ACCOUNT_JIAZEYU_USERNAME: process.env.KINGDEE_ACCOUNT_JIAZEYU_USERNAME,
  KINGDEE_ACCOUNT_JIAZEYU_PASSWORD: process.env.KINGDEE_ACCOUNT_JIAZEYU_PASSWORD
};

before(() => {
  process.env.APP_DATA_DIR = 'runtime-data/backend-repository-test';
  process.env.FENBEITONG_MODE = 'mock';
  process.env.KINGDEE_ACCT_ID = '6977227150362f';
  process.env.KINGDEE_ACCT_ID_KEY = 'puhui-6977227150362f';
  process.env.KINGDEE_ACCT_ID_LABEL = 'Puhui 6977227150362f';
  process.env.KINGDEE_USERNAME = 'int-user';
  process.env.KINGDEE_PASSWORD = 'test-password';
  process.env.KINGDEE_ACCOUNT_CURRENT_LABEL = 'int';
  process.env.KINGDEE_ACCOUNT_JIAZEYU_ENABLED = 'true';
  process.env.KINGDEE_ACCOUNT_JIAZEYU_LABEL = 'Jia Zeyu';
  process.env.KINGDEE_ACCOUNT_JIAZEYU_USERNAME = 'jia-user';
  process.env.KINGDEE_ACCOUNT_JIAZEYU_PASSWORD = 'test-password';
  resetRepository();
});

after(() => {
  resetRepository();
  if (previousAppDataDir === undefined) {
    delete process.env.APP_DATA_DIR;
  } else {
    process.env.APP_DATA_DIR = previousAppDataDir;
  }
  if (previousFenbeitongMode === undefined) {
    delete process.env.FENBEITONG_MODE;
  } else {
    process.env.FENBEITONG_MODE = previousFenbeitongMode;
  }
  for (const [name, value] of Object.entries(previousKingdeeEnv)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

test('a synchronized real reimbursement uses the latest source data and mappings even when an open tab sends old values', () => {
  resetRepository();
  const template = buildMockTemplate();
  const source = saveSyncedDocument(JSON.parse(template.mockFixedJson), '', { sourceMode: 'real' });
  const oldConfig = { expenseItemNumberMappings: {}, departmentDetailNumberMappings: {} };
  const savedConfig = {
    expenseItemNumberMappings: { 10047: 'CI016' },
    departmentDetailNumberMappings: { 3206075902462: 'BM000003' }
  };
  saveConfig(savedConfig);
  const oldDocument = JSON.parse(template.mockFixedJson);
  oldDocument.data.reimb_reason = '旧页面事由';
  const input = resolveExpenseReimbursementInputForTest({
    sourceId: source.sourceId, config: oldConfig, fixedJson: JSON.stringify(oldDocument)
  });
  assert.deepEqual(input.config, savedConfig);
  assert.equal(input.fixedJson, source.fixedJson);
});

test('the release fills Puhui mappings in an older configuration without overwriting explicit settings', () => {
  resetRepository();
  const departments = {
    '9565056221672': 'BM000008',
    '2433062989041': 'BM000131',
    '7619241770966': 'BM000006',
    '3206075902462': 'BM000003',
    '3320131902999': 'BM000007'
  };
  const expenseItems = { 10046: 'CI008', 10047: 'CI016', 10048: 'FYXM14_SYS', CI01501: 'CI015', CI01502: 'CI015', CI01503: 'CI015', CI01504: 'CI015' };
  const template = buildConfigTemplate('puhui');
  const old = {
    expenseReimbursementOrgNumber: '886',
    departmentDetailNumberMappings: { '7619241770966': 'BM-OVERRIDE' },
    expenseItemNumberMappings: { 'CUSTOM-ITEM': 'CI-CUSTOM' }
  };
  assert.deepEqual(getConfig({ fallback: old }).expenseItemNumberMappings, {
    ...expenseItems, ...old.expenseItemNumberMappings
  });

  saveConfig(old);
  clearStateCacheForTest();
  const current = getConfig();
  assert.deepEqual(current.departmentDetailNumberMappings, { ...departments, ...old.departmentDetailNumberMappings });
  assert.deepEqual(current.expenseItemNumberMappings, { ...expenseItems, ...old.expenseItemNumberMappings });
  assert.equal(current.employeeDepartmentOverrides['11'].departmentNumber, 'BM000003');
  for (const [key, number] of Object.entries(departments)) {
    assert.equal(template.departmentDetailNumberMappings[key], number);
  }
  for (const [key, number] of Object.entries(expenseItems)) {
    assert.equal(template.expenseItemNumberMappings[key], number);
  }
  assert.deepEqual(getConfig({ tenantKey: 'yingtai' }), old);
  const otherOrg = { ...old, expenseReimbursementOrgNumber: '887' };
  assert.deepEqual(saveConfig(otherOrg), otherOrg);
});

test('a removed reimbursement cannot be resolved from an open tab with cached data', () => {
  resetRepository();
  const template = buildMockTemplate();
  const source = saveSyncedDocument(JSON.parse(template.mockFixedJson), '', { sourceMode: 'real' });
  saveSyncedDocuments([], 'UPDATED-SYNC', { sourceMode: 'real', tenantKey: 'puhui' });

  assert.equal(findSyncedDocument(source.sourceId), null);
  assert.throws(() => resolveExpenseReimbursementInputForTest({
    sourceId: source.sourceId, fixedJson: source.fixedJson, config: template
  }), { code: 'FENBEITONG_SOURCE_NOT_CURRENT', statusCode: 409 });
  assert.equal(resolveExpenseReimbursementInputForTest({
    fixedJson: template.mockFixedJson, config: template
  }).fixedJson, template.mockFixedJson);
});

test('prepare stores a local prepared record without ERP identifiers', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });

  const record = savePreparedRecord(preview);
  assert.equal(record.processStatus, 15);
  assert.equal(record.processStage, 'EXPENSE_REIMBURSEMENT_PREPARED');
  assert.equal(record.erpDocumentStatus, 'Z');
  assert.equal(record.erpFid, undefined);
  assert.ok(findPreparedRecord('MOCK-REIMB-001'));
});

test('one monthly prepared record is associated with every source order', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });
  preview.sourceId = 'ONLINE-MONTH:puhui:X001:202607';
  preview.sourceIds = ['ORDER-SOURCE-1', 'ORDER-SOURCE-2'];
  preview.sourceCode = 'FBT202607X001';

  const record = savePreparedRecord(preview);
  assert.deepEqual(record.sourceIds, ['ORDER-SOURCE-1', 'ORDER-SOURCE-2']);
  assert.equal(findPreparedRecord('ORDER-SOURCE-1').sourceId, preview.sourceId);
  assert.equal(findPreparedRecord('ORDER-SOURCE-2').sourceId, preview.sourceId);
});

test('recalculates incomplete offline snapshots without rewriting the original sync', () => {
  resetRepository();
  const source = JSON.parse(buildMockTemplate().mockFixedJson);
  Object.assign(source.data.expenses[0], { invoices: [], cost_custom_fields: [] });
  const { sourceId } = saveSyncedDocument(source);
  const file = process.env.APP_DATA_DIR + '/state.json';
  const state = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(state.syncedDocuments[sourceId], {
    taxMappingComplete: false, splitTaxAmount: null, splitExcludingTaxAmount: null
  });
  writeFileSync(file, JSON.stringify(state));
  clearStateCacheForTest();
  for (const updated of [findSyncedDocument(sourceId), listSyncedDocuments()[0]]) {
    assert.equal(updated.taxMappingComplete, true);
    assert.equal(updated.splitTaxAmount, 0);
    assert.equal(updated.splitExcludingTaxAmount, 228);
  }
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).syncedDocuments[sourceId].splitTaxAmount, null);
});

test('sync stores a Fenbeitong source record before ERP push', () => {
  resetRepository();
  const template = buildMockTemplate();
  const synced = saveSyncedDocument(JSON.parse(template.mockFixedJson));

  assert.equal(synced.processStatus, 10);
  assert.equal(synced.processStage, 'SYNCED');
  assert.equal(synced.sourceCode, 'MOCK-BX-001');
  assert.equal(synced.paymentDate, '2026-07-11');
  assert.equal(synced.totalAmount, 228);
  assert.equal(synced.splitTaxAmount, 6.11);
  assert.equal(synced.splitExcludingTaxAmount, 221.89);
  assert.equal(synced.departmentAttributionAmount, 228);
  assert.equal(synced.requesterName, '吴立珠');
  assert.equal(synced.expenseTypes, 'Travel / Office');
  assert.equal(synced.startLocation, '');
  assert.equal(synced.arrivalLocation, '');
  assert.equal(synced.trafficType, '');
  assert.equal(synced.purpose, 'Mock travel expense / Mock office expense');
  assert.equal(findSyncedDocument('MOCK-REIMB-001').sourceCode, 'MOCK-BX-001');
  assert.equal(findPreparedRecord('MOCK-REIMB-001'), null);
});

test('sync stores the five ERP detail columns for an online bill', () => {
  resetRepository();
  const document = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  const synced = saveSyncedDocument(document);

  assert.equal(synced.startLocation, '上海市');
  assert.equal(synced.arrivalLocation, '苏州市');
  assert.equal(synced.trafficType, '用车');
  assert.equal(synced.purpose, '商务洽谈');
  assert.equal(synced.expenseDepartment, '技术部');
  assert.equal(synced.applicationDate, '2026-07-01');
  assert.equal(synced.paymentDate, '2026-07-15');
  assert.equal(synced.expenseDateTime, '2026-07-15 09:30:00');
});

test('sync maps Fenbeitong payment, amount, submitter, expense type, and reimbursement number', () => {
  resetRepository();
  const document = JSON.parse(buildMockTemplate().mockFixedJson);
  document.data.reimb_code = 'FBT-REIMB-20260717';
  document.data.payment_time = '2026/07/16 18:20:30';
  document.data.total_amount = '228.00';
  document.data.payment_amount = '999.00';
  document.data.expenses[0].cost_attributions = [{
    type: 1,
    details: [{ amount: 66.38 }]
  }];
  document.data.expenses[1].cost_attributions = [{
    type: 1,
    details: [{ amount: 120 }]
  }];
  document.data.submitter = {
    code: 'SUBMIT-001',
    name: '提交人甲',
    department_code: 'DEPT-001',
    department_name: '财务部'
  };
  document.data.user = { code: 'OTHER', name: '不应采用' };
  document.data.expenses[0].cost_category = { code: 'TRAVEL', name: '差旅费' };
  document.data.expenses[1].cost_category = { code: 'OFFICE', name: '办公费' };

  const synced = saveSyncedDocument(document);

  assert.equal(synced.sourceCode, 'FBT-REIMB-20260717');
  assert.equal(synced.paymentDate, '2026-07-11');
  assert.equal(synced.totalAmount, 228);
  assert.equal(synced.splitTaxAmount, 6.11);
  assert.equal(synced.splitExcludingTaxAmount, 221.89);
  assert.equal(synced.departmentAttributionAmount, 186.38);
  assert.equal(synced.paymentAmount, 999);
  assert.equal(synced.requestPaymentAmount, 228);
  assert.equal(findSyncedDocument(synced.sourceId).requestPaymentAmount, 228);
  assert.equal(listSyncedDocuments()[0].requestPaymentAmount, 228);
  assert.equal(synced.requesterName, '提交人甲');
  assert.equal(synced.requesterCode, 'SUBMIT-001');
  assert.equal(synced.departmentName, '财务部');
  assert.equal(synced.expenseTypes, '差旅费 / 办公费');
});

test('real Fenbeitong mode hides previously synchronized mock documents', () => {
  resetRepository();
  saveSyncedDocument(JSON.parse(buildMockTemplate().mockFixedJson), '', { sourceMode: 'mock' });
  process.env.FENBEITONG_MODE = 'real';
  try {
    assert.equal(listSyncedDocuments().length, 0);
    assert.equal(getDashboardSummary().counts.syncedDocuments, 0);
  } finally {
    process.env.FENBEITONG_MODE = 'mock';
  }
});

test('real Fenbeitong mode hides online documents not verified as settlement bill detail', () => {
  resetRepository();
  const unverified = {
    code: 0,
    data: {
      source_kind: 'ONLINE_MONTHLY_BILL',
      group_id: 'LEGACY-ONLINE-ID',
      group_bill_no: 'LEGACY-ONLINE-CODE',
      bill_no: 'BILL-202606',
      settlement_month: '2026-06',
      order: {
        order_id: 'ORDER-LEGACY-1',
        order_category: 3,
        order_create_time: '2026-06-01 08:00:00',
        employee_name: '测试人员',
        business_line_name: '用车',
        repayment_total_amount: 100,
        reference_deductible_total_amount: 0,
        reference_non_deductible_amount: 100
      }
    }
  };
  saveSyncedDocument(unverified, '', { sourceMode: 'real' });

  const verified = structuredClone(unverified);
  verified.data.group_id = 'SETTLEMENT-ONLINE-ID';
  verified.data.group_bill_no = 'SETTLEMENT-ONLINE-CODE';
  verified.data.source_origin = 'SETTLEMENT_POSTING';
  verified.data.source_contract = 'SETTLEMENT_BILL_DETAIL_V2';
  verified.data.bill_cycle = '2026/06/01-2026/06/30';
  verified.data.bill_state = 4;
  saveSyncedDocument(verified, '', { sourceMode: 'real' });

  const unissued = structuredClone(verified);
  unissued.data.group_id = 'UNISSUED-ONLINE-ID';
  unissued.data.group_bill_no = 'UNISSUED-ONLINE-CODE';
  unissued.data.bill_state = 5;
  saveSyncedDocument(unissued, '', { sourceMode: 'real' });

  const emptyBusinessLine = structuredClone(verified);
  emptyBusinessLine.data.group_id = 'EMPTY-LINE-ONLINE-ID';
  emptyBusinessLine.data.group_bill_no = 'EMPTY-LINE-ONLINE-CODE';
  emptyBusinessLine.data.order.business_line_name = '';
  saveSyncedDocument(emptyBusinessLine, '', { sourceMode: 'real' });

  process.env.FENBEITONG_MODE = 'real';
  try {
    assert.equal(findSyncedDocument('LEGACY-ONLINE-ID'), null);
    assert.equal(findSyncedDocument('UNISSUED-ONLINE-ID'), null);
    assert.equal(findSyncedDocument('EMPTY-LINE-ONLINE-ID'), null);
    assert.deepEqual(
      listSyncedDocuments().map((record) => record.sourceId),
      ['SETTLEMENT-ONLINE-ID']
    );
  } finally {
    process.env.FENBEITONG_MODE = 'mock';
  }
});

test('real sync prunes stale details only for online bills whose details were fetched', () => {
  resetRepository();
  const onlineDocument = (id, billNumber, orderId, amount) => ({
    code: 0,
    data: {
      source_kind: 'ONLINE_MONTHLY_BILL',
      source_origin: 'SETTLEMENT_POSTING',
      source_contract: 'BUSINESS_BILL_LIST_AND_DETAIL',
      group_id: id,
      group_bill_no: billNumber,
      bill_no: billNumber,
      bill_cycle: '2026/06/01-2026/06/30',
      bill_state: 4,
      settlement_month: '202606',
      order: {
        order_id: orderId,
        order_category: 3,
        order_create_time: '2026-06-01 08:00:00',
        employee_name: '测试人员',
        business_line_name: '用车',
        repayment_total_amount: amount,
        reference_deductible_total_amount: 0,
        reference_non_deductible_amount: amount
      }
    }
  });
  const options = { sourceMode: 'real', tenantKey: 'puhui' };
  saveSyncedDocuments([
    onlineDocument('OLD-CURRENT-BILL', 'BILL-CURRENT', 'ORDER-OLD', 10),
    onlineDocument('OTHER-BILL', 'BILL-OTHER', 'ORDER-OTHER', 20),
    onlineDocument('EMPTY-BILL', 'BILL-EMPTY', 'ORDER-EMPTY', 40)
  ], 'BATCH-1', options);

  saveSyncedDocuments([
    onlineDocument('NEW-CURRENT-BILL', 'BILL-CURRENT', 'ORDER-NEW', 30)
  ], 'BATCH-2', { ...options, coveredOnlineBillNumbers: ['BILL-CURRENT', 'BILL-EMPTY'] });

  assert.equal(findSyncedDocument('OLD-CURRENT-BILL'), null);
  assert.equal(findSyncedDocument('NEW-CURRENT-BILL').reimbursementAmount, 30);
  assert.equal(findSyncedDocument('OTHER-BILL').reimbursementAmount, 20);
  assert.equal(findSyncedDocument('EMPTY-BILL'), null);
  saveSyncedDocuments([], 'OFFLINE-ONLY', options);
  assert.equal(findSyncedDocument('NEW-CURRENT-BILL').reimbursementAmount, 30);
});

test('payment status fields from one monthly ERP voucher are copied to every source row', () => {
  resetRepository();
  const template = buildMockTemplate();
  const sourceDocument = JSON.parse(template.mockFixedJson);
  sourceDocument.data.reimb_id = 'ORDER-SOURCE-1';
  saveSyncedDocument(sourceDocument);
  const secondDocument = structuredClone(sourceDocument);
  secondDocument.data.id = 'ORDER-SOURCE-2';
  secondDocument.data.reimb_id = 'ORDER-SOURCE-2';
  saveSyncedDocument(secondDocument);

  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    config: template
  });
  preview.sourceId = 'ONLINE-MONTH:puhui:X001:202607';
  preview.sourceIds = ['ORDER-SOURCE-1', 'ORDER-SOURCE-2'];
  preview.sourceCode = 'FBT202607X001';
  savePreparedRecord(preview);

  markPaymentStatusSyncBatch([{
    sourceId: preview.sourceId,
    patch: {
      erpPaymentBillType: '费用报销付款单（手工）',
      erpPaymentBillNumber: 'FKD001',
      erpPaymentDate: '2026-07-10',
      erpBankProcessingStatus: '银行交易成功',
      erpBankProcessingStatusCode: 'C'
    }
  }]);

  for (const sourceId of preview.sourceIds) {
    const record = findSyncedDocument(sourceId);
    assert.equal(record.erpPaymentBillType, '费用报销付款单（手工）');
    assert.equal(record.erpPaymentDate, '2026-07-10');
    assert.equal(record.erpBankProcessingStatus, '银行交易成功');
  }
});

test('real full sync removes stale offline rows that no longer pass source filters', () => {
  resetRepository();
  const offlineDocument = (id, code) => {
    const document = JSON.parse(buildMockTemplate().mockFixedJson);
    document.data.reimb_id = id;
    document.data.reimb_code = code;
    document.data.apply_state = 4;
    return document;
  };
  const options = { sourceMode: 'real', tenantKey: 'puhui' };

  saveSyncedDocuments([
    offlineDocument('OFFLINE-KEEP', 'OFFLINE-KEEP-CODE'),
    offlineDocument('OFFLINE-STALE', 'OFFLINE-STALE-CODE')
  ], 'BATCH-1', options);

  saveSyncedDocuments([
    offlineDocument('OFFLINE-KEEP', 'OFFLINE-KEEP-CODE')
  ], 'BATCH-2', options);

  assert.equal(findSyncedDocument('OFFLINE-STALE'), null);
  assert.equal(findSyncedDocument('OFFLINE-KEEP').sourceCode, 'OFFLINE-KEEP-CODE');
});

test('requester catalog keeps the complete employee reimbursement proposer list', () => {
  resetRepository();

  saveFenbeitongRequesterCatalog([
    { name: 'Employee C', code: 'C' },
    { name: 'Employee A', code: 'A' },
    { name: 'Employee B', code: 'B' },
    { name: 'Employee A', code: 'DUPLICATE' }
  ], 'puhui');

  assert.deepEqual(listFenbeitongRequesterCatalog('puhui'), [
    { name: 'Employee A', code: 'A' },
    { name: 'Employee B', code: 'B' },
    { name: 'Employee C', code: 'C' }
  ]);
});

test('sync accepts real Fenbeitong order-only reimbursement fields', () => {
  resetRepository();
  const document = JSON.parse(buildMockTemplate().mockFixedJson);
  document.data.reimb_id = 'REAL-ORDER-ONLY-ID';
  document.data.reimb_code = 'REAL-ORDER-ONLY-CODE';
  document.data.payment_time = '2026-07-16 11:46:26';
  document.data.expenses = [];
  document.data.orders = [{ id: 'ORDER-1', type: '3' }];

  const synced = saveSyncedDocument(document, '', { sourceMode: 'real' });

  assert.equal(synced.paymentDate, '2026-07-11');
  assert.equal(synced.expenseTypes, '订单费用');
  assert.equal(synced.sourceCode, 'REAL-ORDER-ONLY-CODE');
});

test('real sync uses submit date and accepts reimbursement without payment_time', () => {
  resetRepository();
  const document = JSON.parse(buildMockTemplate().mockFixedJson);
  document.data.reimb_id = 'REAL-UNPAID-ID';
  document.data.reimb_code = 'REAL-UNPAID-CODE';
  document.data.reimburse_time = '2026-07-16 11:46:26';
  delete document.data.payment_time;

  assert.equal(hasFenbeitongPaymentTime(document), false);
  const synced = saveSyncedDocument(document, '', { sourceMode: 'real' });
  assert.equal(synced.applicationDate, '2026-07-16');
  assert.equal(synced.paymentDate, '2026-07-16');
  assert.equal(synced.applicationDateSource, 'FENBEITONG_SUBMISSION_DATE');
  assert.equal(findSyncedDocument('REAL-UNPAID-ID').sourceCode, 'REAL-UNPAID-CODE');
});

test('sync keeps real reimbursement even when detail has no expense lines', () => {
  resetRepository();
  const document = JSON.parse(buildMockTemplate().mockFixedJson);
  document.data.reimb_id = 'REAL-NO-LINES-ID';
  document.data.reimb_code = 'REAL-NO-LINES-CODE';
  document.data.expenses = [];
  document.data.orders = [];

  const synced = saveSyncedDocument(document, '', { sourceMode: 'real' });

  assert.equal(synced.expenseTypes, '');
  assert.equal(synced.totalAmount, 228);
});

test('ERP push marks prepared record with real ERP identifiers', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });
  savePreparedRecord(preview);

  const pushed = markPushedToErp('MOCK-REIMB-001', {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '100033',
    erpNumber: '23',
    documentStatus: 'Z'
  });

  assert.equal(pushed.processStatus, 30);
  assert.equal(pushed.processStage, 'ERP_EXPENSE_REIMBURSEMENT_SAVED');
  assert.equal(pushed.erpFid, '100033');
  assert.equal(pushed.simulatedErp, false);
  assert.equal(pushed.erpMode, 'real');
});

test('switching ERP account sets archives the old push instead of retrying its FID', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });
  savePreparedRecord(preview, { kingdeeAcctIdKey: 'old-acct-id' });
  markPushedToErp('MOCK-REIMB-001', {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '100033',
    erpNumber: '23',
    documentStatus: 'Z'
  }, { kingdeeAcctIdKey: 'old-acct-id' });

  const preparedForNewAccountSet = savePreparedRecord(preview, {
    kingdeeAcctIdKey: 'new-acct-id'
  });

  assert.equal(preparedForNewAccountSet.processStage, 'EXPENSE_REIMBURSEMENT_PREPARED');
  assert.equal(preparedForNewAccountSet.kingdeeAcctIdKey, 'new-acct-id');
  assert.equal(preparedForNewAccountSet.erpFid, undefined);
  assert.equal(preparedForNewAccountSet.erpNumber, undefined);
  assert.equal(preparedForNewAccountSet.previousErpPushes.at(-1).kingdeeAcctIdKey, 'old-acct-id');
  assert.equal(preparedForNewAccountSet.previousErpPushes.at(-1).erpFid, '100033');
  assert.equal(preparedForNewAccountSet.previousErpPushes.at(-1).erpRawResponse, undefined);
});

test('ERP push rejects simulated Kingdee save results', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });
  savePreparedRecord(preview);

  assert.throws(() => markPushedToErp('MOCK-REIMB-001', {
    simulated: true,
    mode: 'mock',
    mockReplacement: true,
    erpFid: 'MOCK-KINGDEE-FID',
    erpNumber: 'MOCK-KINGDEE-NUMBER',
    documentStatus: 'Z'
  }), /real Kingdee save result is required/);
});

test('duplicate ERP push for the same source is blocked', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });
  savePreparedRecord(preview);
  markPushedToErp('MOCK-REIMB-001', {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '100033',
    erpNumber: '23',
    documentStatus: 'Z'
  });

  assert.throws(() => markPushedToErp('MOCK-REIMB-001', {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '100034',
    erpNumber: '24',
    documentStatus: 'Z'
  }), /already saved to ERP/);
});

test('repeated ERP confirmation with the same FID and number is idempotent', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });
  savePreparedRecord(preview);
  markPushedToErp('MOCK-REIMB-001', {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '100033',
    erpNumber: '23',
    documentStatus: 'Z'
  });
  const restored = restoreErpPushAfterRetryFailure('MOCK-REIMB-001', findPreparedRecord('MOCK-REIMB-001'), {
    code: 'KINGDEE_SAVE_FAILED',
    message: 'retry rejected'
  });
  assert.equal(restored.lastErpRetryErrorCode, 'KINGDEE_SAVE_FAILED');

  const replay = markPushedToErp('MOCK-REIMB-001', {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '100033',
    erpNumber: '23',
    documentStatus: 'Z'
  });

  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.erpFid, '100033');
  assert.equal(replay.erpNumber, '23');
  assert.equal(replay.lastErpRetryErrorCode, '');
});

test('failed forced regeneration restores the previous ERP voucher', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });
  savePreparedRecord(preview);
  const pushed = markPushedToErp('MOCK-REIMB-001', {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '100033',
    erpNumber: '23',
    documentStatus: 'A'
  });

  const retry = savePreparedRecord(preview, { forceRetry: true });
  assert.equal(retry.erpFid, '');
  assert.equal(retry.previousErpPushes.at(-1).erpFid, '100033');
  assert.equal(retry.previousErpPushes.at(-1).erpRawResponse, undefined);

  const restored = restoreErpPushAfterRetryFailure('MOCK-REIMB-001', pushed, {
    code: 'KINGDEE_SAVE_FAILED',
    message: 'retry rejected'
  });
  assert.equal(restored.processStage, 'ERP_EXPENSE_REIMBURSEMENT_SAVED');
  assert.equal(restored.erpFid, '100033');
  assert.equal(restored.lastErpRetryErrorCode, 'KINGDEE_SAVE_FAILED');
});

for (const code of ['KINGDEE_PAYMENT_BANK_FIELDS_MISMATCH', 'KINGDEE_BUSINESS_LINE_MISMATCH',
  'KINGDEE_SOURCE_DATES_MISMATCH', 'KINGDEE_SAVE_VERIFICATION_UNAVAILABLE', 'KINGDEE_SAVE_TARGET_MISMATCH',
  'KINGDEE_SAVE_LINE_MISMATCH', 'KINGDEE_SAVE_SOURCE_TYPE_MISMATCH', 'KINGDEE_SAVE_PAYMENT_CHECKBOX_MISMATCH']) {
test(`${code} retains the saved ID without marking success and retry completes the same bill`, () => {
  resetRepository();
  const config = buildMockTemplate();
  const preview = buildVoucherPreview({ fixedJson: config.mockFixedJson, config });
  savePreparedRecord(preview);
  const result = { simulated: false, mockReplacement: false, mode: 'real', erpFid: '77', erpNumber: 'BANK-TEST', documentStatus: 'A' };
  const diagnostic = { stage: 'correction_rejected', correctionAttempted: true,
    initialMismatches: [{ field: 'FEntity[0].FLOCNOTAXAMOUNT', expected: -9, actual: 9 }],
    response: { success: false, errors: [{ message: '字段不允许更新' }] } };
  const error = { code, message: '保存后字段校验失败', detail: { savedResult: result, untaxedDiagnostic: diagnostic } };
  preserveKingdeeSaveVerificationFailure(preview.sourceId, error);
  clearStateCacheForTest();
  const pending = findPreparedRecord(preview.sourceId);
  assert.equal(pending.erpFid, '77');
  assert.equal(isRealPushedRecord(pending), false);
  assert.equal(pending.lastErpRetryErrorCode, error.code);
  assert.equal(pending.erpVerificationPending, true);
  assert.deepEqual(pending.erpUntaxedDiagnostic, diagnostic);
  savePreparedRecord(preview, { forceRetry: true });
  assert.equal(findPreparedRecord(preview.sourceId).erpFid, '77');
  assert.throws(() => markPushedToErp(preview.sourceId, { ...result, erpFid: '78' }), /original Kingdee bill/);
  const saved = markPushedToErp(preview.sourceId, result);
  assert.equal(isRealPushedRecord(saved), true);
  assert.equal(saved.erpFid, '77');
  assert.equal(saved.lastErpRetryErrorCode, '');
  assert.equal(saved.erpVerificationPending, false);
  assert.equal(saved.erpUntaxedDiagnostic, null);
});
}

test('monthly save replaces one earlier per-order process record without leaving a duplicate', () => {
  resetRepository();
  const template = buildMockTemplate();
  const oldPreview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    config: template
  });
  oldPreview.sourceId = 'ORDER-SOURCE-1';
  oldPreview.sourceIds = ['ORDER-SOURCE-1'];
  savePreparedRecord(oldPreview);
  const oldSaved = markPushedToErp('ORDER-SOURCE-1', {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '127392',
    erpNumber: '0013808500000000',
    documentStatus: 'Z'
  });

  const monthlyPreview = {
    ...oldPreview,
    sourceId: 'ONLINE-MONTH:puhui:X001:202607',
    sourceIds: ['ORDER-SOURCE-1', 'ORDER-SOURCE-2'],
    sourceCode: 'FBT202607X001'
  };
  savePreparedRecord(monthlyPreview, { forceRetry: true, previousRecord: oldSaved });
  const monthlySaved = markPushedToErp(monthlyPreview.sourceId, {
    simulated: false,
    mode: 'real',
    mockReplacement: false,
    erpFid: '127392',
    erpNumber: 'FBT202607X001',
    documentStatus: 'Z'
  }, { replacesSourceId: oldSaved.sourceId });

  assert.equal(listProcessRecords().length, 1);
  assert.equal(monthlySaved.sourceId, monthlyPreview.sourceId);
  assert.equal(findPreparedRecord('ORDER-SOURCE-1').sourceId, monthlyPreview.sourceId);
  assert.equal(findPreparedRecord('ORDER-SOURCE-2').sourceId, monthlyPreview.sourceId);
});

test('local repository persists dashboard state and operation logs', () => {
  resetRepository();
  const template = buildMockTemplate();
  const preview = buildVoucherPreview({
    fixedJson: template.mockFixedJson,
    voucherDate: template.mockDocumentDate,
    year: template.mockYear,
    period: template.mockPeriod,
    config: template
  });
  saveSyncedDocument(JSON.parse(template.mockFixedJson), 'BATCH-TEST');
  savePreparedRecord(preview);

  const summary = getDashboardSummary();
  assert.equal(summary.counts.syncedDocuments, 1);
  assert.equal(summary.counts.preparedExpenseReimbursements, 1);
  assert.equal(listProcessRecords().length, 1);
  assert.ok(listOperationLogs().some((log) => log.action === 'SOURCE_SYNC'));
});

test('local repository reloads persisted state after cache reset', () => {
  resetRepository();
  const template = buildMockTemplate();
  saveSyncedDocument(JSON.parse(template.mockFixedJson), 'BATCH-PERSIST', {
    sourceMode: 'mock',
    mockReplacement: true,
    mockReason: 'test mock data'
  });

  clearStateCacheForTest();
  assert.equal(findSyncedDocument('MOCK-REIMB-001').sourceCode, 'MOCK-BX-001');
  assert.equal(getDashboardSummary().counts.syncedDocuments, 1);
});

test('operation logs redact secret-like detail fields', () => {
  resetRepository();
  const secret = ['should', 'not', 'be', 'visible'].join('-');
  recordOperation('SECURITY_TEST', 'SUCCESS', {
    accessToken: secret,
    nested: { password: secret },
    safeField: 'visible'
  });

  const log = listOperationLogs()[0];
  assert.equal(log.detail.accessToken, '[REDACTED]');
  assert.equal(log.detail.nested.password, '[REDACTED]');
  assert.equal(log.detail.safeField, 'visible');
});

test('integration selections persist tenant and acctID with ERP creator locked to int', () => {
  resetRepository();

  const saved = saveIntegrationSelection({
    tenantKey: 'yingtai',
    kingdeeAccountKey: 'current',
    kingdeeAcctIdKey: 'puhui-6977227150362f'
  });
  clearStateCacheForTest();

  assert.deepEqual(getIntegrationSelection(), {
    tenantKey: 'yingtai',
    kingdeeAccountKey: 'current',
    kingdeeAcctIdKey: 'puhui-6977227150362f',
    updatedAt: saved.updatedAt
  });
  assert.equal(getKingdeeAccountSelection(), 'current');
  assert.equal(getKingdeeAcctIdSelection(), 'puhui-6977227150362f');

  const settings = getIntegrationSettings();
  assert.equal(settings.selection.tenantKey, 'yingtai');
  assert.equal(settings.selection.kingdeeAccountKey, 'current');
  assert.equal(settings.selection.kingdeeAcctIdKey, 'puhui-6977227150362f');
  assert.equal(settings.tenants.some((tenant) => tenant.key === 'puhui'), true);
  assert.equal(settings.kingdeeAccounts.some((account) => account.key === 'jia-zeyu'), true);
  assert.equal(settings.kingdeeAcctIds.some((acctId) => acctId.key === 'puhui-6977227150362f'), true);
  assert.equal(JSON.stringify(settings).includes('test-password'), false);
});

test('invalid integration selection is rejected without modifying previous settings', () => {
  resetRepository();
  const before = getIntegrationSelection();

  assert.throws(
    () => saveIntegrationSelection({
      tenantKey: 'missing-tenant',
      kingdeeAccountKey: 'current',
      kingdeeAcctIdKey: 'puhui-6977227150362f'
    }),
    /Fenbeitong tenant missing-tenant is not configured/
  );
  assert.deepEqual(getIntegrationSelection(), before);

  assert.throws(
    () => saveIntegrationSelection({
      tenantKey: 'puhui',
      kingdeeAccountKey: 'jia-zeyu',
      kingdeeAcctIdKey: 'puhui-6977227150362f'
    }),
    /Kingdee expense reimbursement integration is restricted to int/
  );
  assert.deepEqual(getIntegrationSelection(), before);

  assert.throws(
    () => saveIntegrationSelection({
      tenantKey: 'puhui',
      kingdeeAccountKey: 'missing-account',
      kingdeeAcctIdKey: 'puhui-6977227150362f'
    }),
    /Kingdee expense reimbursement integration is restricted to int/
  );
  assert.deepEqual(getIntegrationSelection(), before);

  assert.throws(
    () => saveIntegrationSelection({
      tenantKey: 'puhui',
      kingdeeAccountKey: 'current',
      kingdeeAcctIdKey: 'missing-acct-id'
    }),
    /Kingdee acctID missing-acct-id is not configured/
  );
  assert.deepEqual(getIntegrationSelection(), before);
});
