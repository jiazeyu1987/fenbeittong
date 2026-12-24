import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMockTemplate } from '../src/mock-template.js';
import { buildExpenseReimbursementPreview } from '../src/expense-reimbursement-mapper.js';

test('maps Fenbeitong detail directly to ER_ExpReimbursement', () => {
  const config = buildMockTemplate();
  const preview = buildExpenseReimbursementPreview({
    fixedJson: config.mockFixedJson,
    documentDate: '2026-01-26',
    sourceTypeValue: '线下报销 · 费用明细',
    config
  });
  const model = preview.payload.Model;
  assert.equal(preview.documentSummary.formId, 'ER_ExpReimbursement');
  assert.equal(model.FOrgID.FNumber, '886');
  assert.equal(model.FProposerID.FStaffNumber, 'PH022');
  assert.equal(model.FRequestDeptID.FNumber, 'BM000006');
  const modelKeys = Object.keys(model);
  assert.ok(modelKeys.indexOf('FOrgID') < modelKeys.indexOf('FProposerID'));
  assert.ok(modelKeys.indexOf('FOrgID') < modelKeys.indexOf('FRequestDeptID'));
  assert.ok(modelKeys.indexOf('FExpenseOrgId') < modelKeys.indexOf('FExpenseDeptID'));
  assert.equal(model.FBillTypeID.FNumber, 'FYBXD001_SYS');
  assert.equal(model.FRequestType, '1');
  assert.equal(model.FRealPay, true);
  assert.equal(model.FIsNegtiv, false);
  assert.equal(model.FCONTACTUNITTYPE, 'BD_Empinfo');
  assert.equal(model.FCONTACTUNIT.FNumber, 'PH022');
  assert.equal(model.FPaySettlleTypeID.FNumber, '10');
  assert.ok(model.FEntity.every((entry) => entry.FSettlleTypeID.FNumber === 'JSFS04_SYS'));
  assert.equal(model.FBillNo, 'MOCK-BX-001');
  assert.equal(model.FDate, '2026-07-11');
  assert.equal(model.FReqAmountSum, 228);
  assert.equal(model.FReqPayReFoundAmountSum, 228);
  assert.equal(model.FEntity.length, 2);
  assert.equal(model.F_ora_Text_qtr, '线下报销 · 费用明细');
  assert.equal(model.FEntity[0].FInvoiceType, '1');
  assert.equal(model.FEntity[1].FInvoiceType, '1');
  assert.equal(model.FEntity[0].F_ora_Decimal_qtr, 101.89);
  assert.equal(model.FEntity[0].FExpenseAmount, 108);
  assert.equal(Object.hasOwn(model.FEntity[0], 'FReimbNotPayAmount'), false);
  assert.ok(model.FEntity.every((entry) => !Object.hasOwn(entry, 'FPayedAmount')));
  assert.equal(model.FEntity[0].FTaxSubmitAmt, 101.89);
  assert.equal(model.FEntity[0].FLOCNOTAXAMOUNT, 101.89);
  assert.ok(model.FEntity.every((entry) => (
    Math.sign(entry.FTaxSubmitAmt) === Math.sign(entry.FExpenseAmount)
    && Math.sign(entry.FLOCNOTAXAMOUNT) === Math.sign(entry.FExpenseAmount)
  )));
  assert.deepEqual(model.FEntity.map((entry) => entry.FExpID.FNumber), ['CI011', 'CI032']);
  assert.equal(model.FExpAmountSum, 228);
  assert.equal(preview.payload.ValidateFlag, 'false');
  assert.equal(preview.payload.IsAutoAdjustField, 'true');
  assert.ok(model.FEntity.every((entry) => entry.FRequestAmount > 0 && entry.FReqSubmitAmount > 0));
  assert.ok(model.FEntity.every((entry) => entry.F_PAEZ_Text === '' && entry.F_ora_Text === ''));
  assert.doesNotMatch(JSON.stringify(preview.payload), /GL_VOUCHER|FAccountBookID|FVOUCHERGROUPID|FDEBIT|FCREDIT|FVOUCHERID/);
});

test('maps offline final approval date and submission date to separate Kingdee fields', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.final_approve_time = '2026-07-12 16:30:00';
  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    config
  });

  assert.equal(preview.payload.Model.FDate, '2026-07-12');
  assert.equal(preview.payload.Model.FEntity[0].F_ora_Date_83g, '2026-07-11');
  assert.equal(preview.sourceSummary.finalReviewDate, '2026-07-12');
});

test('maps ERP employee bank details to header and every payment entry without changing other fields', () => {
  const config = buildMockTemplate();
  config.expenseReimbursementSettlementTypeNumber = 'OTHER';
  const preview = buildExpenseReimbursementPreview({
    fixedJson: config.mockFixedJson,
    documentDate: '2026-01-26',
    employeeBankDetails: {
      openBank: 'Test Bank Branch',
      accountName: 'Test Employee',
      bankAccount: '6222000000000000'
    },
    config
  });
  const model = preview.payload.Model;
  assert.equal(model.FBankBranchT, 'Test Bank Branch');
  assert.equal(model.FBankAccountNameT, 'Test Employee');
  assert.equal(model.FBankAccountT, '6222000000000000');
  const withoutBank = structuredClone(model);
  delete withoutBank.FBankBranchT;
  delete withoutBank.FBankAccountNameT;
  delete withoutBank.FBankAccountT;
  for (const entry of withoutBank.FEntity) {
    assert.equal(entry.FBankBranch, 'Test Bank Branch');
    assert.equal(entry.FBankAccountName, 'Test Employee');
    assert.equal(entry.FBankAccount, '6222000000000000');
    delete entry.FBankBranch;
    delete entry.FBankAccountName;
    delete entry.FBankAccount;
  }
  assert.deepEqual(withoutBank, buildExpenseReimbursementPreview({
    fixedJson: config.mockFixedJson, documentDate: '2026-01-26', config
  }).payload.Model);
  assert.equal(model.FPaySettlleTypeID.FNumber, '10');
});

test('uses the synchronized source document number as the ERP bill number verbatim', () => {
  const config = buildMockTemplate();
  const preview = buildExpenseReimbursementPreview({
    fixedJson: config.mockFixedJson,
    sourceCodeValue: '0013808520260801',
    config
  });

  assert.equal(preview.payload.Model.FBillNo, '0013808520260801');
  assert.equal(preview.sourceCode, '0013808520260801');
  assert.equal(preview.sourceSummary.sourceCode, '0013808520260801');
  assert.equal(preview.marker, 'FBT-0013808520260801');
});

test('does not invent incomplete ERP employee bank details', () => {
  const config = buildMockTemplate();
  const preview = buildExpenseReimbursementPreview({
    fixedJson: config.mockFixedJson,
    documentDate: '2026-01-26',
    employeeBankDetails: {
      openBank: 'Test Bank Branch',
      accountName: '',
      bankAccount: ''
    },
    config
  });
  const model = preview.payload.Model;
  assert.equal(Object.hasOwn(model, 'FBankBranchT'), false);
  assert.equal(preview.payload.ValidateFlag, 'false');
  assert.equal(Object.hasOwn(model, 'FBankAccountNameT'), false);
  assert.equal(Object.hasOwn(model, 'FBankAccountT'), false);
});

test('keeps expense tax over invoice tax and corrects a one-cent difference', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  const deductibleTax = source.data.expenses[0].cost_custom_fields
    .find((field) => field.field_code === 'deductible_tax');
  deductibleTax.detail = '6.10';

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-01-26',
    config
  });
  assert.equal(preview.payload.Model.FEntity[0].FTaxAmt, 6.1);
  assert.equal(preview.payload.Model.FEntity[0].FTaxSubmitAmt, 101.9);
  assert.equal(preview.payload.Model.FEntity[0].FLOCNOTAXAMOUNT, 101.9);
  assert.equal(preview.expenseEntries[0].excludingTaxAmountSource, 'calculated');
  assert.equal(
    preview.expenseEntries[0].taxSplitSource,
    'FENBEITONG_GROSS_MINUS_TAX'
  );
  assert.equal(preview.expenseEntries[0].sourceSplitTaxAmount, 6.1);
  assert.equal(preview.expenseEntries[0].sourceSplitExcludingTaxAmount, 101.89);
});

test('maps local and production business-line fields and preserves blank source values', () => {
  const previousEnvironment = process.env.NODE_ENV;
  const config = buildMockTemplate();
  try {
    for (const [environment, field, otherField] of [
      ['development', 'F_ora_Text_83g', 'F_WSGV_Text_qtr'],
      ['production', 'F_WSGV_Text_qtr', 'F_ora_Text_83g']
    ]) {
      process.env.NODE_ENV = environment;
      const online = buildExpenseReimbursementPreview({
        fixedJson: readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'),
        documentDate: '2026-01-01',
        config
      });
      assert.equal(online.payload.Model.FEntity[0][field], '用车');
      assert.equal(Object.hasOwn(online.payload.Model.FEntity[0], otherField), false);
      const offline = buildExpenseReimbursementPreview({
        fixedJson: config.mockFixedJson,
        documentDate: '2026-01-01',
        config
      });
      assert.ok(offline.payload.Model.FEntity.every((entry) => entry[field] === ''));
    }
  } finally {
    if (previousEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnvironment;
  }
});

test('maps online monthly bill fields and preserves intentional blanks', () => {
  const config = buildMockTemplate();
  const preview = buildExpenseReimbursementPreview({
    fixedJson: readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'),
    documentDate: '2026-01-01',
    sourceTypeValue: '线上月结 · 企业账单',
    config
  });
  const model = preview.payload.Model;
  assert.equal(preview.sourceKind, 'ONLINE_MONTHLY_BILL');
  assert.equal(preview.sourceSummary.sourceForm, '企业账单');
  assert.equal(preview.sourceSummary.businessLine, '用车');
  assert.equal(model.FBillNo, 'MOCK-BILL-202607-0000000000001');
  assert.equal(
    model.F_ora_Text_qtr,
    `${preview.sourceSummary.sourceKindName} · ${preview.sourceSummary.sourceForm}`
  );
  assert.equal(model.FCausa.startsWith('MOCK-BILL-202607 '), true);
  assert.equal(preview.sourceCode, 'MOCK-BILL-202607');
  assert.equal(preview.payload.ValidateFlag, 'false');
  assert.equal(model.FDate, '2026-07-01');
  assert.equal(model.FReqAmountSum, 0);
  assert.equal(model.FReqPayReFoundAmountSum, 0);
  assert.equal(model.FRequestType, '0');
  assert.equal(model.FRealPay, true);
  assert.equal(model.FCONTACTUNITTYPE, 'FIN_OTHERS');
  assert.equal(model.FCONTACTUNIT.FNumber, '01.03.034');
  assert.equal(preview.documentSummary.contactUnitName, '北京分贝通科技有限公司');
  assert.equal(model.FPaySettlleTypeID.FNumber, '10');
  assert.equal(model.FEntity[0].FSettlleTypeID.FNumber, 'JSFS04_SYS');
  assert.equal(model.FEntity[0].FRequestAmount, 0);
  assert.equal(model.FEntity[0].FTaxAmt, 100);
  assert.equal(model.FEntity[0].FTaxSubmitAmt, 900);
  assert.equal(model.FEntity[0].FLOCNOTAXAMOUNT, 900);
  assert.equal(model.FEntity[0].FExpenseAmount, 1000);
  assert.equal(Object.hasOwn(model.FEntity[0], 'FReimbNotPayAmount'), false);
  assert.ok(model.FEntity.every((entry) => !Object.hasOwn(entry, 'FPayedAmount')));
  assert.equal(model.FEntity[0].FOriginalAmount, 1000);
  assert.equal(model.FEntity[0].F_ora_Decimal_qtr, 900);
  assert.equal(model.FEntity[0].F_ora_Text_83g, '用车');
  assert.equal(model.FEntity[0].F_PAEZ_Text, '上海市');
  assert.equal(model.FEntity[0].F_ora_Text, '苏州市');
  assert.equal(model.FEntity[0].F_PAEZ_Text1, '用车');
  assert.equal(model.FEntity[0].FRemark, '商务洽谈');
  assert.equal(model.FEntity[0].FInvoiceType, '1');
  assert.equal(model.FEntity[0].FExpenseDeptEntryID.FNumber, 'BM000006');
  assert.equal(preview.expenseEntries[0].purpose, '商务洽谈');
  assert.equal(preview.expenseEntries[0].sourceReason, '客户拜访用车');
  assert.equal(preview.expenseEntries[0].trafficType, '用车');
});

test('online bill number uses the resolved employee number instead of a CSV placeholder', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.order.third_employee_id = 'CSVEMP-080';
  source.data.order.employee_name = '李雄';

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    sourceCodeValue: '0013808520260801',
    config
  });

  assert.equal(preview.payload.Model.FBillNo, '0013808520260801-0000000000001');
  assert.doesNotMatch(preview.payload.Model.FBillNo, /CSVEMP/i);
});

test('uses the enterprise non-deductible total when deductible amount is zero', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.order.order_id = 'OMS260722100113898106295';
  source.data.order.source_detail_id = 'OMS260722100113898106295';
  source.data.order.repayment_total_amount = 33.15;
  source.data.order.reference_deductible_total_amount = 0;
  source.data.order.reference_non_deductible_amount = 33.15;

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-22',
    config
  });
  const entry = preview.payload.Model.FEntity[0];
  assert.equal(entry.FTaxAmt, 0);
  assert.equal(entry.FTaxSubmitAmt, 33.15);
  assert.equal(entry.FLOCNOTAXAMOUNT, 33.15);
  assert.equal(entry.FExpSubmitAmount, 33.15);
});

test('keeps a signed zero-net change order and drops only an all-zero helper row', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  const common = {
    ...source.data.order,
    order_category: 15,
    business_line_name: '火车',
    expense_category_code: 'CI00802',
    start_city_name: '潍坊市',
    end_city_name: '青岛市'
  };
  source.data.orders = [{
    ...common,
    order_id: 'SIGNED-ZERO-NET-CHANGE',
    source_detail_id: 'SIGNED-ZERO-NET-CHANGE',
    order_state: '改签成功',
    repayment_total_amount: 0,
    reference_deductible_total_amount: -0.03,
    reference_non_deductible_amount: 0.03
  }, {
    ...common,
    order_id: 'ALL-ZERO-HELPER',
    source_detail_id: 'ALL-ZERO-HELPER',
    repayment_total_amount: 0,
    reference_deductible_total_amount: 0,
    reference_non_deductible_amount: 0
  }];
  delete source.data.order;

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-05-25',
    config
  });
  const entries = preview.payload.Model.FEntity;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].FExpenseAmount, 0);
  assert.equal(entries[0].FTaxAmt, -0.03);
  assert.equal(entries[0].FExpSubmitAmount, 0);
  assert.equal(preview.totalAmount, 0);
});

test('keeps both entries and their original tax amounts when a refund offsets the gross total', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  const common = {
    ...source.data.order,
    order_category: 15,
    business_line_name: '火车',
    expense_category_code: 'CI00802',
    root_order_id: 'CHANGE-GROUP'
  };
  source.data.orders = [{
    ...common,
    order_id: 'CHANGE-GROUP',
    source_detail_id: 'CHANGE-POSITIVE',
    repayment_total_amount: 100,
    reference_deductible_total_amount: 9.01,
    reference_non_deductible_amount: 90.99
  }, {
    ...common,
    order_id: 'CHANGE-REFUND',
    source_detail_id: 'CHANGE-REFUND',
    repayment_total_amount: -100,
    reference_deductible_total_amount: -9,
    reference_non_deductible_amount: -91
  }];
  delete source.data.order;

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-05-25',
    config
  });

  const entries = preview.payload.Model.FEntity;
  assert.deepEqual(entries.map((entry) => entry.FExpSubmitAmount), [100, -100]);
  assert.deepEqual(entries.map((entry) => entry.FTaxAmt), [9.01, -9]);
  assert.deepEqual(entries.map((entry) => entry.FTaxSubmitAmt), [90.99, -91]);
  assert.deepEqual(entries.map((entry) => entry.FLOCNOTAXAMOUNT), [90.99, -91]);
  assert.deepEqual(entries.map((entry) => entry.F_ora_Decimal_qtr), [90.99, -91]);
  assert.equal(preview.taxAmount, 0.01);
  assert.equal(preview.excludingTaxAmount, -0.01);
  assert.equal(preview.totalAmount, 0);
});

test('uses the organization-verified online contact unit supplied by the workflow', () => {
  const config = buildMockTemplate();
  const preview = buildExpenseReimbursementPreview({
    fixedJson: readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'),
    sourceTypeValue: '线上月结 · 企业账单',
    onlineContactUnit: {
      type: 'FIN_OTHERS',
      number: 'QTWL-886-VERIFIED',
      name: '北京分贝国际旅行社有限公司'
    },
    config
  });

  assert.equal(preview.payload.Model.FCONTACTUNITTYPE, 'FIN_OTHERS');
  assert.equal(preview.payload.Model.FCONTACTUNIT.FNumber, 'QTWL-886-VERIFIED');
  assert.equal(preview.documentSummary.contactUnitNumber, 'QTWL-886-VERIFIED');
  assert.equal(preview.documentSummary.contactUnitName, '北京分贝国际旅行社有限公司');
});

test('keeps a genuinely missing online location blank', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  const order = source.data.order;
  order.order_id = 'ORDER-WITHOUT-LOCATION';
  order.source_detail_id = 'ORDER-WITHOUT-LOCATION';
  for (const field of [
    'departure_city_name', 'departure_city', 'start_city_name', 'start_city',
    'from_city_name', 'from_city', 'order_city_name', 'order_city',
    'pickup_city_name', 'pick_up_city_name', 'pickup_city', 'arrival_name',
    'arrival_city_name', 'arrival_city', 'to_city_name', 'to_city',
    'destination_city_name', 'destination_city', 'return_city_name',
    'return_car_city_name', 'return_city'
  ]) delete order[field];

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-15',
    config
  });
  const entry = preview.payload.Model.FEntity[0];
  assert.equal(entry.F_PAEZ_Text, '');
  assert.equal(entry.F_ora_Text, '');
  assert.equal(preview.payload.ValidateFlag, 'false');
});

test('maps Mao Yun style positive, refund, zero-tax and value-added bill rows exactly', () => {
  const config = buildMockTemplate();
  config.employeeDetailNumberMappings = { ...config.employeeDetailNumberMappings, X022: 'PL-MAO' };
  config.departmentDetailNumberMappings = { ...config.departmentDetailNumberMappings, '西南战区': 'BM-SW' };
  const common = {
    employee_name: '毛云',
    employee_code: 'X022',
    booker_department_name: '西南战区',
    booker_department_code: '西南战区',
    custom_field1: '璞慧医疗器械',
    reason: '日常出差（含参会的“个人消费）',
    travel_approval_reason: '商务洽谈'
  };
  const fixedJson = JSON.stringify({
    code: 0,
    data: {
      source_kind: 'ONLINE_MONTHLY_BILL',
      source_origin: 'SETTLEMENT_POSTING',
      bill_no: 'MAO-YUN-JUNE',
      settlement_month: '202606',
      orders: [
        { ...common, order_id: 'HOTEL-1', order_category: 11, business_line_name: '酒店', expense_category_code: 'CI009', repayment_total_amount: 293, reference_deductible_total_amount: 16.58, reference_non_deductible_amount: 276.42 },
        { ...common, order_id: 'RIDE-1', order_category: 3, business_line_name: '用车', expense_category_code: 'CI008', repayment_total_amount: 28.77, reference_deductible_total_amount: 0, reference_non_deductible_amount: 28.77 },
        { ...common, order_id: 'TRAIN-1', root_order_id: 'TRAIN-1', ticket_number: 'TRAIN-TICKET-1', source_detail_id: 'TRAIN-TICKET-1', order_category: 15, business_line_name: '火车', expense_category_code: 'CI00802', repayment_total_amount: 159, reference_deductible_total_amount: 13.13, reference_non_deductible_amount: 145.87 },
        { ...common, order_id: 'TRAIN-REFUND-1', root_order_id: 'TRAIN-1', ticket_number: 'TRAIN-TICKET-1', source_detail_id: 'TRAIN-TICKET-1:TRAIN-REFUND-1', order_category: 15, business_line_name: '火车', expense_category_code: 'CI00802', repayment_total_amount: -151, reference_deductible_total_amount: -12.68, reference_non_deductible_amount: -138.32 },
        { ...common, order_id: 'SERVICE-1', order_category: 99, business_line_name: '增值服务', expense_category_code: 'CI013', expense_category_name: '餐费-个人', repayment_total_amount: 0.59, reference_deductible_total_amount: 0.03, reference_non_deductible_amount: 0.56 }
      ]
    }
  });

  const preview = buildExpenseReimbursementPreview({ fixedJson, documentDate: '2026-06-30', config });
  assert.equal(preview.documentSummary.entryCount, 5);
  assert.equal(preview.totalAmount, 330.36);
  assert.equal(preview.taxAmount, 17.06);
  assert.equal(preview.excludingTaxAmount, 313.3);
  assert.deepEqual(preview.expenseEntries.map((entry) => entry.businessLine), ['酒店', '用车', '火车', '火车', '增值服务']);
  assert.deepEqual(preview.expenseEntries.map((entry) => entry.amount), [293, 28.77, 159, -151, 0.59]);
  assert.deepEqual(preview.expenseEntries.map((entry) => entry.taxAmount), [16.58, 0, 13.13, -12.68, 0.03]);
  assert.deepEqual(preview.expenseEntries.map((entry) => entry.excludingTaxAmount), [276.42, 28.77, 145.87, -138.32, 0.56]);
  assert.deepEqual(preview.payload.Model.FEntity.map((entry) => entry.FTaxSubmitAmt), [276.42, 28.77, 145.87, -138.32, 0.56]);
  assert.deepEqual(preview.payload.Model.FEntity.map((entry) => entry.FLOCNOTAXAMOUNT), [276.42, 28.77, 145.87, -138.32, 0.56]);
  assert.ok(preview.payload.Model.FEntity.every((entry) => entry.FInvoiceType === '1'));
});

test('keeps a prior-period refund separate from unrelated expenses in the same category', () => {
  const config = buildMockTemplate();
  config.employeeDetailNumberMappings = { ...config.employeeDetailNumberMappings, X022: 'PL-MAO' };
  config.departmentDetailNumberMappings = { ...config.departmentDetailNumberMappings, '西南战区': 'BM-SW' };
  const common = {
    employee_name: '毛云',
    employee_code: 'X022',
    booker_department_name: '西南战区',
    booker_department_code: '西南战区',
    order_category: 11,
    business_line_name: '酒店',
    expense_category_code: 'CI009',
    expense_category_name: '住宿费-个人'
  };
  const fixedJson = JSON.stringify({
    code: 0,
    data: {
      source_kind: 'ONLINE_MONTHLY_BILL',
      source_origin: 'SETTLEMENT_POSTING',
      bill_no: 'REFUND-FALLBACK-BILL',
      settlement_month: '202605',
      orders: [
        { ...common, order_id: 'CURRENT-HOTEL-1', source_detail_id: 'CURRENT-HOTEL-1', repayment_total_amount: 400, reference_deductible_total_amount: 22.64, reference_non_deductible_amount: 377.36 },
        { ...common, order_id: 'CURRENT-HOTEL-2', source_detail_id: 'CURRENT-HOTEL-2', repayment_total_amount: 400, reference_deductible_total_amount: 22.64, reference_non_deductible_amount: 377.36 },
        { ...common, order_id: 'LATER-REFUND', root_order_id: 'PRIOR-BILL-HOTEL', source_detail_id: 'LATER-REFUND', repayment_total_amount: -700, reference_deductible_total_amount: -39.62, reference_non_deductible_amount: -660.38 }
      ]
    }
  });

  const preview = buildExpenseReimbursementPreview({
    fixedJson,
    documentDate: '2026-05-31',
    config
  });

  assert.equal(preview.documentSummary.entryCount, 3);
  assert.equal(preview.totalAmount, 100);
  assert.equal(preview.taxAmount, 5.66);
  assert.equal(preview.excludingTaxAmount, 94.34);
  assert.deepEqual(preview.payload.Model.FEntity.map((entry) => entry.FExpenseAmount), [400, 400, -700]);
  assert.deepEqual(preview.payload.Model.FEntity.map((entry) => entry.FTaxSubmitAmt), [377.36, 377.36, -660.38]);
  assert.deepEqual(preview.payload.Model.FEntity.map((entry) => entry.F_ora_Decimal_qtr), [377.36, 377.36, -660.38]);
  assert.deepEqual(preview.payload.Model.FEntity.map((entry) => entry.FLOCNOTAXAMOUNT), [377.36, 377.36, -660.38]);
});

test('keeps a negative online refund when the original expense is outside the bill', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.order.order_id = 'UNPAIRED-REFUND';
  source.data.order.source_detail_id = 'UNPAIRED-REFUND-TICKET';
  source.data.order.order = { root_ticket_id: 'MISSING-ORIGINAL-TICKET' };
  source.data.order.repayment_total_amount = -10;
  source.data.order.reference_deductible_total_amount = 0;
  source.data.order.reference_non_deductible_amount = -10;

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-15',
    config
  });
  assert.equal(preview.totalAmount, -10);
  assert.equal(preview.payload.Model.FIsNegtiv, false);
  assert.equal(preview.payload.Model.FRequestType, '0');
  assert.equal(preview.payload.Model.FRealPay, true);
  assert.deepEqual(preview.payload.Model.FEntity.map((entry) => entry.FExpenseAmount), [-10]);
  assert.equal(preview.payload.Model.FEntity[0].FTaxSubmitAmt, -10);
  assert.equal(preview.payload.Model.FEntity[0].FLOCNOTAXAMOUNT, -10);
  assert.equal(preview.payload.Model.FEntity[0].F_ora_Decimal_qtr, -10);
  assert.equal(Math.sign(preview.payload.Model.FEntity[0].FTaxSubmitAmt), Math.sign(preview.payload.Model.FEntity[0].FExpenseAmount));
  assert.equal(Math.sign(preview.payload.Model.FEntity[0].FLOCNOTAXAMOUNT), Math.sign(preview.payload.Model.FEntity[0].FExpenseAmount));
  assert.equal(preview.payload.Model.FBillTypeID.FNumber, 'FYBXD001_SYS');
  assert.equal(preview.documentSummary.billTypeNumber, 'FYBXD001_SYS');
});

test('a negative reimbursement preserves positive and negative detail signs in untaxed fields', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  const common = { ...source.data.order, order_category: 3, business_line_name: '用车', expense_category_code: 'CI008' };
  source.data.orders = [{
    ...common,
    order_id: 'NEGATIVE-DOCUMENT-POSITIVE-LINE',
    source_detail_id: 'NEGATIVE-DOCUMENT-POSITIVE-LINE',
    repayment_total_amount: 5,
    reference_deductible_total_amount: 0,
    reference_non_deductible_amount: 5
  }, {
    ...common,
    order_id: 'NEGATIVE-DOCUMENT-REFUND-LINE',
    source_detail_id: 'NEGATIVE-DOCUMENT-REFUND-LINE',
    repayment_total_amount: -10,
    reference_deductible_total_amount: 0,
    reference_non_deductible_amount: -10
  }];
  delete source.data.order;

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-15',
    config
  });
  const entries = preview.payload.Model.FEntity;
  assert.equal(preview.totalAmount, -5);
  assert.equal(preview.payload.Model.FIsNegtiv, false);
  assert.equal(preview.payload.Model.FRequestType, '0');
  assert.equal(preview.payload.Model.FRealPay, true);
  assert.equal(preview.payload.Model.FBillTypeID.FNumber, 'FYBXD001_SYS');
  assert.deepEqual(entries.map((entry) => entry.FExpenseAmount), [5, -10]);
  assert.deepEqual(entries.map((entry) => entry.FTaxSubmitAmt), [5, -10]);
  assert.deepEqual(entries.map((entry) => entry.FLOCNOTAXAMOUNT), [5, -10]);
  assert.deepEqual(entries.map((entry) => entry.F_ora_Decimal_qtr), [5, -10]);
});

test('maps offline transport subcategory, employee, tax and route fields', () => {
  const document = {
    code: 0,
    data: {
      reimb_id: 'TEST-TRAIN-REIMBURSEMENT',
      reimb_code: 'TEST-TRAIN-001',
      currency_code: 'CNY',
      total_amount: 358,
      payment_amount: 358,
      user: { code: 'X025', name: '测试员工', department_code: 'BM000006', department_name: '销售部' },
      expenses: [{
        id: 'TEST-TRAIN-EXPENSE',
        cost_category: { code: 'CI00802', name: '交通费-个人（火车）' },
        total_amount: 358,
        cost_custom_fields: [
          { field_code: 'date_of_expense', detail: '2026-06-29 08:45:00' },
          { field_code: 'start_location', detail: [{ name: '湖南省' }, { name: '长沙市' }] },
          { field_code: 'arrival_location', detail: [{ name: '广东省' }, { name: '广州市' }] },
          { field_code: 'deductible_tax', detail: '29.56' },
          { field_code: 'untaxed_amount', detail: '328.44' }
        ]
      }]
    }
  };
  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(document),
    documentDate: '2026-06-30',
    config: buildMockTemplate()
  });
  assert.equal(preview.documentSummary.employeeNumber, 'PL0098');
  const train = preview.expenseEntries.find((entry) => entry.sourceCategoryCode === 'CI00802');
  assert.equal(train.expenseItemNumber, 'CI008');
  assert.equal(train.expenseDate, '2026-06-29');
  assert.equal(train.startLocation, '长沙市');
  assert.equal(train.arrivalLocation, '广州市');
  assert.equal(train.taxAmount, 29.56);
  assert.equal(train.excludingTaxAmount, 328.44);
});

test('blocks an unmapped X employee instead of falling back to another person', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.user.code = 'X999';
  source.data.user.name = '未建档员工';
  assert.throws(() => buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-01-26',
    config
  }), /金蝶员工映射缺失/);
});

test('a live account employee mapping overrides the legacy account mapping', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.user.code = 'X012';
  source.data.user.name = '刘昊';
  config.disableRequiredEmployeeNumberMappings = true;
  config.employeeDetailNumberMappings = { X012: 'X012' };

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-01-26',
    config
  });

  assert.equal(preview.documentSummary.employeeNumber, 'X012');
  assert.equal(preview.payload.Model.FProposerID.FStaffNumber, 'X012');
  assert.equal(preview.payload.Model.FCONTACTUNIT.FNumber, 'X012');
});

test('keeps a missing source purpose blank and bypasses only Kingdee generic validation', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.order.purpose = '';
  source.data.order.public_payment_use = '';
  source.data.order.travel_approval_reason = '';
  source.data.order.reference_deductible_total_amount = 0;
  source.data.order.reference_non_deductible_amount =
    source.data.order.repayment_total_amount;

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-05-25',
    config
  });

  assert.equal(preview.payload.Model.FEntity[0].FRemark, '');
  assert.equal(preview.payload.ValidateFlag, 'false');
});

test('constrains long courier addresses only in the Kingdee custom text fields', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  const longAddress = '贵州省贵阳市观山湖区观山街道观山街道西二环235号贵阳火车北站北大资源项目北大资源梦想城一号地块一栋一单元十二层二十三号';
  source.data.order.order_city_name = longAddress;
  source.data.order.destination_city_name = longAddress;

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-05-25',
    config
  });
  const entry = preview.payload.Model.FEntity[0];

  assert.equal([...entry.F_PAEZ_Text].length, 50);
  assert.equal([...entry.F_ora_Text].length, 50);
  assert.equal(preview.expenseEntries[0].startLocation, longAddress);
  assert.equal(preview.expenseEntries[0].arrivalLocation, longAddress);
});

test('Puhui maps the technical department to R&D without changing other expense departments', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  const technical = { code: '9565056221672', name: '技术部' };
  source.data.custom_controls = [{ field_code: 'apply_dept_or_project', detail: [technical] }];
  source.data.expenses[0].cost_attributions = [{ type: 1, details: [{ ...technical, amount: 108 }] }];
  source.data.expenses[1].cost_attributions = [{ type: 1, details: [{ name: '市场技术部', amount: 120 }] }];
  const { Model } = buildExpenseReimbursementPreview({
    config, tenantKey: 'puhui', documentDate: '2026-12-11', fixedJson: JSON.stringify(source)
  }).payload;
  assert.equal(Model.FRequestDeptID.FNumber, 'BM000008');
  assert.equal(Model.FExpenseDeptID.FNumber, 'BM000008');
  assert.deepEqual(Model.FEntity.map((entry) => entry.FExpenseDeptEntryID.FNumber), ['BM000008', 'BM000006']);
});

test('maps the expense department independently for each detail row', () => {
  const config = buildMockTemplate();
  config.departmentDetailNumberMappings = {
    ...config.departmentDetailNumberMappings,
    'SOURCE-DEPT-1': 'ERP-DEPT-1',
    'SOURCE-DEPT-2': 'ERP-DEPT-2'
  };
  const source = JSON.parse(config.mockFixedJson);
  source.data.expenses[0].cost_attributions = [{
    type: 1,
    details: [{ code: 'SOURCE-DEPT-1', name: '来源部门一', amount: 108 }]
  }];
  source.data.expenses[1].cost_attributions = [{
    type: 1,
    details: [{ code: 'SOURCE-DEPT-2', name: '来源部门二', amount: 120 }]
  }];

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-11',
    config
  });
  assert.deepEqual(
    preview.payload.Model.FEntity.map((entry) => entry.FExpenseDeptEntryID.FNumber),
    ['ERP-DEPT-1', 'ERP-DEPT-2']
  );
  delete config.departmentDetailNumberMappings['SOURCE-DEPT-1'];
  assert.throws(() => buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source), documentDate: '2026-07-11', config
  }), { code: 'KINGDEE_DEPARTMENT_MAPPING_MISSING', detail: {
    departmentCode: 'SOURCE-DEPT-1', departmentName: '来源部门一'
  } });
});

test('applies the approved employee department rule to the current settlement and future reimbursements only', () => {
  const config = buildMockTemplate();
  const preview = (source, tenantKey = 'puhui') => buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source), documentDate: '2026-12-03', tenantKey, config
  }).payload.Model;
  const assertAdministration = (model) => {
    assert.equal(model.FRequestDeptID.FNumber, 'BM000003');
    assert.equal(model.FExpenseDeptID.FNumber, 'BM000003');
    assert.ok(model.FEntity.length > 0);
    assert.ok(model.FEntity.every((entry) => entry.FExpenseDeptEntryID.FNumber === 'BM000003'));
  };

  const online = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  online.data.order.employee_code = '11';
  online.data.order.expense_category_code = 'CI01504';
  online.data.settlement_month = '202611';
  const current = preview(online);
  assertAdministration(current);
  assert.equal(current.FEntity[0].FExpID.FNumber, 'CI015');
  assert.equal(preview(online, 'yingtai').FRequestDeptID.FNumber, 'BM000006');
  online.data.settlement_month = '202701';
  assertAdministration(preview(online));
  online.data.settlement_month = '202610';
  assert.equal(preview(online).FRequestDeptID.FNumber, 'BM000006');
  online.data.settlement_month = '202612';
  online.data.order.employee_code = 'X040';
  assert.equal(preview(online).FRequestDeptID.FNumber, 'BM000006');

  const offline = JSON.parse(config.mockFixedJson);
  offline.data.user.code = '11';
  offline.data.submit_time = '2026-12-03 09:00:00';
  assertAdministration(preview(offline));
  offline.data.submit_time = '2026-12-02 09:00:00';
  assert.equal(preview(offline).FRequestDeptID.FNumber, 'BM000006');
});

test('maps the confirmed Fenbeitong sales department id to Kingdee BM000006', () => {
  const config = buildMockTemplate();
  config.departmentDetailNumberMappings = {};
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.order.third_department_id = '6463471272514';
  source.data.order.department_name = '\u9500\u552e\u90e8';
  source.data.order.booker_department_code = '6463471272514';
  source.data.order.booker_department_name = '\u9500\u552e\u90e8';

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-15',
    config
  });

  assert.equal(preview.payload.Model.FRequestDeptID.FNumber, 'BM000006');
  assert.equal(preview.payload.Model.FExpenseOrgId.FNumber, '886');
  assert.equal(preview.payload.Model.FEntity[0].FExpenseDeptEntryID.FNumber, 'BM000006');
});

test('maps the Fenbeitong company-level department placeholder to the valid Kingdee sales department', () => {
  const config = buildMockTemplate();
  config.departmentDetailNumberMappings = {};
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.order.third_department_id = '3867759050639';
  source.data.order.department_name = '上海璞慧医疗器械有限公司';
  source.data.order.booker_department_code = '3867759050639';
  source.data.order.booker_department_name = '上海璞慧医疗器械有限公司';

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-15',
    config
  });

  assert.equal(preview.payload.Model.FRequestDeptID.FNumber, 'BM000006');
  assert.equal(preview.payload.Model.FEntity[0].FExpenseDeptEntryID.FNumber, 'BM000006');
});

test('maps the Fenbeitong personal flight subcategory to the Kingdee transport expense item', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.order.expense_category_code = 'CI00803';
  source.data.order.expense_category_name = '交通费-个人（机票）';

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-15',
    config
  });

  assert.equal(preview.payload.Model.FEntity[0].FExpID.FNumber, 'CI008');
});

test('maps the meeting train category CI01502 to the Kingdee CI015 expense item', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.order.expense_category_code = 'CI01502';
  source.data.order.expense_category_name = '交通费-会议（火车）';

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-15',
    config
  });

  assert.equal(preview.payload.Model.FEntity[0].FExpID.FNumber, 'CI015');
});

test('maps a detailed sales hierarchy to the configured top-level sales department', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.user.department_name = '销售部/中大区/华东战区';
  source.data.expenses[0].cost_attributions = [{
    type: 1,
    details: [{ name: '销售部/中大区/华东战区', amount: 108 }]
  }];

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-11',
    config
  });

  assert.equal(preview.payload.Model.FRequestDeptID.FNumber, 'BM000006');
  assert.equal(preview.payload.Model.FEntity[0].FExpenseDeptEntryID.FNumber, 'BM000006');
});

test('falls back to the application department when the attribution is the document company name without a department code', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.user.department_name = '销售部/中大区/华东战区';
  source.data.company = { name: '上海璞慧医疗器械有限公司' };
  source.data.expenses[0].cost_attributions = [{
    type: 1,
    details: [{ name: '上海璞慧医疗器械有限公司', amount: 108 }]
  }];

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    documentDate: '2026-07-11',
    config
  });

  assert.equal(preview.payload.Model.FEntity[0].FExpenseDeptEntryID.FNumber, 'BM000006');
});

test('maps direct Fenbeitong CI011 and CI032 codes without changing other payload fields', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.expenses[0].cost_category = { code: 'CI011', name: '交通费-个人（火车）' };
  source.data.expenses[1].cost_category = { code: 'CI032', name: '通讯费-个人' };

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    sourceTypeValue: '线下报销 · 费用明细',
    config
  });
  const model = preview.payload.Model;

  assert.deepEqual(model.FEntity.map((entry) => entry.FExpID.FNumber), ['CI011', 'CI032']);
  assert.equal(model.FBillNo, 'MOCK-BX-001');
  assert.equal(model.FRequestDeptID.FNumber, 'BM000006');
  assert.equal(model.FRequestType, '1');
  assert.equal(model.FPaySettlleTypeID.FNumber, '10');
  assert.equal(model.F_ora_Text_qtr, '线下报销 · 费用明细');
  assert.ok(model.FEntity.every((entry) => !Object.hasOwn(entry, 'FReimbNotPayAmount')));
});

test('rejects an unknown expense code instead of falling back to another item', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.expenses[0].cost_category = { code: 'UNKNOWN-CODE', name: '未知费用' };

  assert.throws(
    () => buildExpenseReimbursementPreview({ fixedJson: JSON.stringify(source), config }),
    /金蝶费用项目映射缺失：UNKNOWN-CODE\/未知费用/
  );
});

test('maps Fenbeitong team-building subcategories to the Kingdee team activity item', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  const expense = source.data.expenses[0];
  expense.cost_category = { code: '10039', name: '住宿费-团建' };

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    config
  });

  assert.equal(preview.payload.Model.FEntity[0].FExpID.FNumber, 'FYXM13_SYS');
});

test('uses expense gross over attribution and supplements missing office tax from the invoice', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  const [travel, office] = source.data.expenses;
  source.data.total_amount = source.data.payment_amount = 265.27;
  travel.total_amount = 147.27;
  travel.cost_attributions = [{ type: 1, details: [{ amount: 330.35 }] }];
  travel.cost_custom_fields = [
    { field_code: 'date_of_expense', detail: '2026-07-08' },
    { field_code: 'deductible_tax', detail: '0.00' },
    { field_code: 'untaxed_amount', detail: '330.35' }
  ];
  office.total_amount = 118;
  office.cost_custom_fields = [];
  office.invoices = [{ id: 'OFFICE-INV', total_amount: 118, used_amount: 118,
    tax_amount: 6.68, exclude_tax_amount: 111.32 }];
  const preview = buildExpenseReimbursementPreview({ fixedJson: JSON.stringify(source), config });
  const entries = preview.payload.Model.FEntity;
  assert.equal(preview.totalAmount, 265.27);
  assert.equal(preview.taxAmount, 6.68);
  assert.equal(entries[0].FRequestAmount, 147.27);
  assert.equal(preview.sourceSummary.requestPaymentAmount, 265.27);
  assert.deepEqual(entries.map((e) => [
    e.FExpenseAmount, e.FExpSubmitAmount, e.FTaxAmt, e.FTaxSubmitAmt, e.FLOCNOTAXAMOUNT, e.FInvoiceType
  ]), [
    [147.27, 147.27, 0, 147.27, 147.27, '1'],
    [118, 118, 6.68, 111.32, 111.32, '1']
  ]);
  assert.equal(preview.expenseEntries[1].taxAmountSource, 'invoice');
});

test('offline request fields use six expense amounts even when department attribution and header differ', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  const amounts = [219.90, 222.51, 310.32, 147.27, 15, 154.67];
  source.data.total_amount = 5633.84;
  source.data.payment_amount = 1069.67;
  source.data.expenses = amounts.map((amount, i) => {
    const attributed = i === 3 ? 330.35 : amount;
    return {
      id: 'DETAIL-' + i,
      cost_category: { code: 'TRAVEL' },
      total_amount: amount,
      cost_attributions: [{ type: 1, details: [{ amount: attributed }] }],
      cost_custom_fields: [
        { field_code: 'date_of_expense', detail: '2026-07-08' },
        { field_code: 'deductible_tax', detail: i === 4 ? 0.85 : 0 },
        { field_code: 'untaxed_amount', detail: i === 4 ? 14.15 : attributed }
      ]
    };
  });
  const preview = buildExpenseReimbursementPreview({ fixedJson: JSON.stringify(source), config });
  const model = preview.payload.Model;
  assert.equal(preview.sourceSummary.requestPaymentAmount, 1069.67);
  assert.equal(model.FRequestType, '1');
  for (const field of ['FReqAmountSum', 'FLocReqAmountSum', 'FReqPayReFoundAmountSum', 'FExpAmountSum', 'FReqReimbAmountSum']) {
    assert.equal(model[field], 1069.67, field);
  }
  for (const field of ['FRequestAmount', 'FReqSubmitAmount', 'FLocReqSubmitAmount', 'FExpenseAmount']) {
    assert.deepEqual(model.FEntity.map((entry) => entry[field]), amounts, field);
  }
  assert.equal(model.FEntity[3].FTaxSubmitAmt, 147.27);
  assert.equal(model.FEntity[4].FTaxSubmitAmt, 14.15);
});

test('writes zero tax and gross net to all Kingdee fields when no invoice or split is present', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  source.data.expenses[0].invoices = [];
  source.data.expenses[0].cost_custom_fields = source.data.expenses[0].cost_custom_fields
    .filter((field) => !['deductible_tax', 'untaxed_amount', 'date_of_expense'].includes(field.field_code));

  const preview = buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source),
    config
  });
  const entry = preview.payload.Model.FEntity[0];

  assert.equal(entry.FExpenseAmount, Number(source.data.expenses[0].total_amount));
  assert.equal(entry.FInvoiceType, '0');
  assert.equal(entry.FTaxAmt, 0);
  assert.equal(entry.FLOCTAXAMOUNT, 0);
  assert.equal(entry.FTaxSubmitAmt, entry.FExpenseAmount);
  assert.equal(entry.FLOCNOTAXAMOUNT, entry.FExpenseAmount);
  assert.equal(entry.F_ora_Decimal_qtr, entry.FExpenseAmount);
  assert.equal(entry.F_PAEZ_Date, '2026-07-09');
  assert.equal(preview.expenseEntries[0].taxSplitSource, 'NO_INVOICE_ZERO_TAX');
  assert.equal(preview.expenseEntries[0].taxAmount, 0);
  assert.equal(preview.expenseEntries[0].excludingTaxAmount, entry.FExpenseAmount);
  assert.equal(preview.expenseEntries[1].taxAmount, 0);
  assert.deepEqual(preview.taxSummary, { grossAmount: 228, taxAmount: 0, excludingTaxAmount: 228 });
});

test('offline Kingdee dates use the row, its first valid invoice, then the nearest original expense date', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  const row = (id, date, ...issued) => ({
    id, total_amount: 1, cost_category: { code: 'OFFICE' },
    cost_custom_fields: [{ field_code: 'date_of_expense', detail: date }],
    invoices: issued.map((issued_time, i) => ({ id: `${id}-${i}`, issued_time }))
  });
  source.data.expenses = [
    row('before', ''),
    row('both', '2026-08-01 12:00:00', '2026-07-01'),
    row('invoice', '2026-02-30', '', '2026-08-17', '2026-08-18'),
    row('tie', ''),
    row('closer-to-next', ''),
    row('next', '2026/8/5'),
    row('after', '')
  ];
  source.data.total_amount = source.data.payment_amount = source.data.expenses.length;
  const preview = buildExpenseReimbursementPreview({ fixedJson: JSON.stringify(source), config });
  const expected = ['2026-08-01', '2026-08-01', '2026-08-17', '2026-08-01',
    '2026-08-05', '2026-08-05', '2026-08-05'];
  assert.deepEqual(preview.payload.Model.FEntity.map((entry) => entry.F_PAEZ_Date), expected);
  assert.deepEqual(preview.expenseEntries.map((entry) => entry.expenseDate), expected);
  assert.equal(preview.payload.Model.FDate, '2026-07-11');
});

test('invalid date prefixes and placeholder dates fall back to the matching invoice detail', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  const [travel, office] = source.data.expenses;
  travel.cost_custom_fields.find((field) => field.field_code === 'date_of_expense').detail = '2026-08-177';
  travel.invoices[0].issued_time = '0000-00-00';
  travel.cost_custom_fields.push({ field_code: 'invoice_info', detail: { invoiceList: [
    { fbInvId: 'OTHER', issuedDate: '2026-08-16' },
    { fbInvId: travel.invoices[0].id, issuedDate: '2026-08-17T00:00:00+08:00' }
  ] } });
  office.cost_custom_fields.find((field) => field.field_code === 'date_of_expense').detail = '2026-08-18';
  const preview = buildExpenseReimbursementPreview({ fixedJson: JSON.stringify(source), config });
  assert.deepEqual(preview.expenseEntries.map((entry) => entry.expenseDate), ['2026-08-17', '2026-08-18']);
  assert.equal(preview.payload.Model.FEntity[0].FTaxAmt, 6.11);
  assert.equal(preview.payload.Model.FEntity[0].FTaxSubmitAmt, 101.89);
});

test('an invoice date cannot supply another row or be replaced by the application date', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  for (const expense of source.data.expenses) {
    expense.cost_custom_fields = expense.cost_custom_fields.filter((field) => field.field_code !== 'date_of_expense');
  }
  source.data.expenses[0].invoices[0].issued_time = '2026-08-17';
  assert.throws(() => buildExpenseReimbursementPreview({
    fixedJson: JSON.stringify(source), config, sourceCodeValue: 'SYNC-BX-001'
  }), {
    code: 'FENBEITONG_EXPENSE_DATE_MISSING', statusCode: 422, message: /SYNC-BX-001.*EXP-002.*人工处理/
  });
});

test('rejects blank offline expenses before they can be dropped as zero or replaced by attribution', () => {
  const config = buildMockTemplate();
  const source = JSON.parse(config.mockFixedJson);
  const expense = source.data.expenses[0];
  expense.cost_attributions = [{ type: 1, details: [{ amount: 330.35 }] }];
  for (const value of [null, undefined, '', ' ', false]) {
    expense.total_amount = value;
    assert.throws(() => buildExpenseReimbursementPreview({ fixedJson: JSON.stringify(source), config }),
      /data\.expenses\[0\]\.total_amount must be numeric/);
  }
});
