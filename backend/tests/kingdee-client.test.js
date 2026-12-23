import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMockTemplate } from '../src/mock-template.js';
import { previewExpenseReimbursement } from '../src/services/expense-reimbursement-workflow.js';
import {
  clearKingdeeDepartmentNumberCacheForTest,
  clearKingdeeEmployeeNumberCacheForTest,
  findKingdeeDepartmentNumberByName,
  findKingdeeEmployeeNumberByName,
  resolveKingdeeExpenseReimbursementFid,
  extractKingdeeEmployeeBankDetails,
  queryKingdeeSuccessfulExpensePaymentBills,
  expenseReimbursementWithoutRequestPaymentForTest,
  validateExpensePaymentBankFields,
  saveKingdeeExpenseReimbursement
} from '../src/adapters/kingdee-client.js';

test('local and production saves use their environment business-line fields and detect dropped values', async () => {
  const restore = forceKingdeeEnv({ NODE_ENV: 'development' });
  const previousFetch = globalThis.fetch;
  const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
  source.data.source_contract = 'BUSINESS_BILL_LIST_AND_DETAIL';
  let field = 'F_ora_Text_83g';
  let savedModel;
  let dropBusinessLine = false;
  let saveCount = 0;
  clearKingdeeEmployeeNumberCacheForTest();
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true } } });
    const wrapper = JSON.parse(options.body);
    const data = JSON.parse(wrapper.data);
    if (path.includes('QueryBusinessInfo')) return jsonResponse({ Result: {
      ResponseStatus: { IsSuccess: true }, NeedReturnData: { Entrys: [{ Key: 'FEntity', Fields: [{
        Key: 'F_ora_Date_83g', PropertyName: 'F_ora_Date_83g', FieldType: 61,
        Name: [{ Key: 2052, Value: '提交日期' }]
      }, {
        Key: 'F_ora_Decimal_qtr', PropertyName: 'F_ora_Decimal_qtr', FieldType: 106, Name: '不含税金额'
      }] }] }
    } });
    if (path.includes('ExecuteBillQuery')) {
      if (data.FormId === 'FIN_OTHERS') return jsonResponse([[10, 'CONTACT-01', '北京分贝通科技有限公司', '886']]);
      if (data.FormId === 'BD_Empinfo') return jsonResponse([[11, 'EMP-01', source.data.order.employee_name, '886']]);
      assert.equal(data.FormId, 'ER_ExpReimbursement');
      return jsonResponse([]);
    }
    if (path.includes('DynamicFormService.Save')) {
      assert.equal(wrapper.formid, 'ER_ExpReimbursement');
      assert.equal(data.Model.FEntity[0][field], '用车');
      const otherField = field === 'F_WSGV_Text_qtr' ? 'F_ora_Text_83g' : 'F_WSGV_Text_qtr';
      assert.equal(Object.hasOwn(data.Model.FEntity[0], otherField), false);
      savedModel = structuredClone(data.Model);
      saveCount++;
      return jsonResponse({ Result: { Id: 701, Number: savedModel.FBillNo, ResponseStatus: { IsSuccess: true } } });
    }
    if (path.includes('DynamicFormService.View')) {
      if (wrapper.formid === 'BD_Empinfo') return jsonResponse({ Result: { Result: {} } });
      assert.equal(wrapper.formid, 'ER_ExpReimbursement');
      const model = structuredClone(savedModel);
      model.Id = 701;
      if (dropBusinessLine) {
        model.FEntity[0][field] = '';
        model.FEntity[0].F_ora_Text_83g = '用车';
      }
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true }, Result: model } });
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    for (const [environment, expectedField] of [
      ['development', 'F_ora_Text_83g'], ['production', 'F_WSGV_Text_qtr']
    ]) {
      process.env.NODE_ENV = environment;
      field = expectedField;
      const preview = await previewExpenseReimbursement({ fixedJson: JSON.stringify(source), config: buildMockTemplate() });
      assert.equal(preview.payload.Model.FEntity[0][field], '用车');
      const result = await saveKingdeeExpenseReimbursement(preview.payload);
      assert.equal(result.erpFid, '701');
      assert.equal(result.verificationWarning, '');
    }
    const preview = await previewExpenseReimbursement({ fixedJson: JSON.stringify(source), config: buildMockTemplate() });
    dropBusinessLine = true;
    await assert.rejects(saveKingdeeExpenseReimbursement(preview.payload), (error) => (
      error.code === 'KINGDEE_BUSINESS_LINE_MISMATCH'
      && error.detail.savedResult.erpFid === '701'
      && error.detail.mismatches[0].field === 'FEntity[0].F_WSGV_Text_qtr'
    ));
    assert.equal(saveCount, 3);
  } finally {
    globalThis.fetch = previousFetch;
    clearKingdeeEmployeeNumberCacheForTest();
    restore();
  }
});

test('save verification checks the production business line even when the legacy field has a value', async () => {
  const restore = forceKingdeeEnv();
  const previousFetch = globalThis.fetch;
  const payload = networkConflictPayload();
  delete payload.Model.FEntity[0].F_ora_Text_83g;
  payload.Model.FEntity[0].F_WSGV_Text_qtr = '用车';
  const transport = networkConflictFetch({ purpose: '客户拜访' });
  let actualLine = '';
  globalThis.fetch = async (url) => {
    const response = await transport(url);
    if (!String(url).includes('DynamicFormService.View')) return response;
    const body = await response.json();
    body.Result.Result.ER_ExpenseReimbEntry[0].F_WSGV_Text_qtr = actualLine;
    return jsonResponse(body);
  };
  try {
    await assert.rejects(saveKingdeeExpenseReimbursement(payload), { code: 'KINGDEE_NETWORK_CONTROL_CONFLICT' });
    actualLine = '用车';
    assert.equal((await saveKingdeeExpenseReimbursement(payload)).erpFid, '127388');
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('payment bank verification reads View property names and ignores non-payment bills', () => {
  const payload = { Model: { FRequestType: '1', FBankBranchT: 'Bank', FBankAccountNameT: 'Employee', FBankAccountT: '123' } };
  const view = { Result: { Result: { BankBranchT: 'Bank', BankAccountNameT: 'Employee', BankAccountT: '123' } } };
  assert.doesNotThrow(() => validateExpensePaymentBankFields(payload, view));
  view.Result.Result.BankAccountT = '';
  assert.throws(() => validateExpensePaymentBankFields(payload, view), (error) =>
    error.code === 'KINGDEE_PAYMENT_BANK_FIELDS_MISMATCH'
    && error.detail.mismatches.length === 1
    && error.detail.mismatches[0].field === 'FBankAccountT');
  payload.Model.FRequestType = '0';
  assert.doesNotThrow(() => validateExpensePaymentBankFields(payload, view));
});

test('payment verification checks every entry even when header and first entry match', () => {
  const entry = { FBankBranch: 'Bank', FBankAccountName: 'Employee', FBankAccount: '123' };
  const actual = { BankBranch: 'Bank', BankAccountName: 'Employee', BankAccount: '123' };
  const payload = { Model: { FRequestType: '1', FEntity: [entry, entry] } };
  const view = { Result: { Result: { ER_ExpenseReimbEntry: [actual, { ...actual, BankAccount: ' ' }] } } };
  assert.throws(() => validateExpensePaymentBankFields(payload, view), (error) =>
    error.code === 'KINGDEE_PAYMENT_BANK_FIELDS_MISMATCH'
    && error.detail.mismatches[0].field === 'FEntity[1].FBankAccount');
  view.Result.Result.ER_ExpenseReimbEntry[1] = actual;
  assert.doesNotThrow(() => validateExpensePaymentBankFields(payload, view));
  payload.Model.FRequestType = '0';
  view.Result.Result.ER_ExpenseReimbEntry = [];
  assert.doesNotThrow(() => validateExpensePaymentBankFields(payload, view));
});

test('entry bank-only differences require updating the existing bill and retain its ID on failed verification', async () => {
  const restore = forceKingdeeEnv();
  const previousFetch = globalThis.fetch;
  let saved = false;
  let persistBank = false;
  const payload = { Model: { FID: 0, FBillNo: 'BANK-TEST', FOrgID: { FNumber: '886' }, FRequestType: '1', FExpAmountSum: 100, FEntity: [], FBankBranchT: 'Bank', FBankAccountNameT: 'Employee', FBankAccountT: '123' } };
  payload.Model.FEntity = [{ FExpenseAmount: 100, FTaxSubmitAmt: 100, FExpSubmitAmount: 100,
    FBankBranch: 'Bank', FBankAccountName: 'Employee', FBankAccount: '123' }];
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('DynamicFormService.SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true } } });
    if (path.includes('DynamicFormService.ExecuteBillQuery')) return jsonResponse([[77, 'BANK-TEST']]);
    if (path.includes('DynamicFormService.Save')) {
      assert.equal(JSON.parse(JSON.parse(options.body).data).Model.FID, 77);
      saved = true;
      return jsonResponse({ Result: { Id: 77, Number: 'BANK-TEST', ResponseStatus: { IsSuccess: true } } });
    }
    if (path.includes('DynamicFormService.View')) return jsonResponse({ Result: {
      ResponseStatus: { IsSuccess: true }, Result: {
        Id: 77, BillNo: 'BANK-TEST', OrgID: { Number: '886' }, RequestType: '1', ExpAmountSum: 100,
        ER_ExpenseReimbEntry: [{ ExpenseAmount: 100, TaxSubmitAmt: 100, ExpSubmitAmount: 100,
          BankBranch: 'Bank', BankAccountName: 'Employee', BankAccount: saved && persistBank ? '123' : ' ' }],
        BankBranchT: 'Bank', BankAccountNameT: 'Employee', BankAccountT: '123'
      }
    } });
    throw new Error('unexpected request');
  };
  try {
    await assert.rejects(() => saveKingdeeExpenseReimbursement(payload), (error) => (
      error.code === 'KINGDEE_EXISTING_BILL_MISMATCH' && /请先在金蝶核对原单/.test(error.message)
    ));
    assert.equal(saved, false);
    await assert.rejects(() => saveKingdeeExpenseReimbursement(payload, { allowExistingBillOverwrite: true }), (e) =>
      e.code === 'KINGDEE_PAYMENT_BANK_FIELDS_MISMATCH' && String(e.detail.savedResult.erpFid) === '77');
    persistBank = true;
    const result = await saveKingdeeExpenseReimbursement(payload, { allowExistingBillOverwrite: true });
    assert.equal(result.erpFid, '77');
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('extracts the preferred complete bank row from an ERP employee profile', () => {
  const details = extractKingdeeEmployeeBankDetails({
    EmpinfoBank: [{
      OpenBankName: [{ Key: 2052, Value: 'Bank A' }],
      BankHolder: 'Employee A',
      BankCode: '111',
      IsDefault: false
    }, {
      OpenBankName: [{ Key: 2052, Value: 'Bank B' }],
      BankHolder: 'Employee B',
      BankCode: '222',
      IsDefault: true
    }]
  });
  assert.deepEqual(details, {
    openBank: 'Bank B',
    accountName: 'Employee B',
    bankAccount: '222',
    isDefault: true
  });
});

test('returns blank bank fields when the ERP employee profile is incomplete', () => {
  assert.deepEqual(extractKingdeeEmployeeBankDetails({
    EmpinfoBank: [{ OpenBankName: [], BankHolder: null, BankCode: null }]
  }), {
    openBank: '',
    accountName: '',
    bankAccount: '',
    isDefault: false
  });
});

test('bank-data fallback disables request payment but keeps real payment', () => {
  const payload = {
    Model: {
      FRequestType: '1',
      FRealPay: true,
      FReqAmountSum: 100,
      FLocReqAmountSum: 100,
      FReqPayReFoundAmountSum: 100,
      FEntity: [{
        FRequestAmount: 100,
        FReqSubmitAmount: 100,
        FLocReqSubmitAmount: 100,
        FExpenseAmount: 100
      }]
    }
  };
  const adjusted = expenseReimbursementWithoutRequestPaymentForTest(payload);
  assert.equal(adjusted.Model.FRequestType, '0');
  assert.equal(adjusted.Model.FRealPay, true);
  assert.equal(adjusted.Model.FReqAmountSum, 0);
  assert.equal(adjusted.Model.FEntity[0].FRequestAmount, 0);
  assert.equal(adjusted.Model.FEntity[0].FExpenseAmount, 100);
  assert.equal(payload.Model.FRequestType, '1');
});

test('resolves a Fenbeitong department by exact Kingdee department name', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  clearKingdeeDepartmentNumberCacheForTest();
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=dept; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.ExecuteBillQuery')) {
      const query = JSON.parse(JSON.parse(String(options.body)).data);
      assert.equal(query.FormId, 'BD_Department');
      assert.equal(query.FilterString[0].Value, '质检');
      return jsonResponse([
        [6000, 'BM-OTHER', '质检', '892'],
        [6001, 'BM000118', '质检', '886']
      ]);
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    assert.equal(await findKingdeeDepartmentNumberByName('质检'), 'BM000118');
  } finally {
    globalThis.fetch = previousFetch;
    clearKingdeeDepartmentNumberCacheForTest();
    restore();
  }
});

test('queries only expense payment bills whose every bank entry succeeded', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=pay; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.ExecuteBillQuery')) {
      const query = JSON.parse(JSON.parse(String(options.body)).data);
      assert.equal(query.FormId, 'AP_PAYBILL');
      assert.equal(query.FilterString, "FPAYORGID.FNumber = '892'");
      assert.deepEqual(query.FieldKeys.split(',').slice(-4), ['FLastFinishTime', 'FFinishTime', 'FSRCBILLNO', 'FPAYBILLENTRY_FEntryID']);
      return jsonResponse([
        [1, 'FKD0001', 'SGBXD', '费用报销付款单', '2026-08-01', 'X001', '测试员工', 100, 100, '', '', '', 'C', '', '', 40, 'R1', null, '2026-08-02T10:30:00', 'SRC-1', 91],
        [1, 'FKD0001', 'SGBXD', '费用报销付款单', '2026-08-01', 'X001', '测试员工', 100, 100, '', '', '', 'C', '', '', 40, 'R1', null, '2026-08-02T10:30:00', 'SRC-2', 91],
        [1, 'FKD0001', 'SGBXD', '费用报销付款单', '2026-08-01', 'X001', '测试员工', 100, 100, '', '', '', 'C', '', '', 60, 'R2', null, '2026-08-02T02:31:45.000Z', 'SRC-2', 92],
        [2, 'FKD0002', 'SGBXD', '费用报销付款单', '2026-08-01', 'X002', '未成功员工', 50, 50, '', '', '', 'A', '处理中', '', 50, 'R3'],
        [3, 'FKD0003', 'OTHER', '其他付款单', '2026-08-01', 'X003', '其他员工', 20, 20, '', '', '', 'C', '', '', 20, 'R4']
      ]);
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    const bills = await queryKingdeeSuccessfulExpensePaymentBills({ orgNumber: '892' });
    assert.equal(bills.length, 1);
    assert.equal(bills[0].billNumber, 'FKD0001');
    assert.equal(bills[0].billTypeName, '费用报销付款单');
    assert.equal(bills[0].bankStatusName, '银行交易成功');
    assert.equal(bills[0].entryPaymentAmount, 100);
    assert.equal(bills[0].paymentTime, '2026-08-02 10:31:45');
    assert.deepEqual(bills[0].sourceBillNumbers, ['SRC-1', 'SRC-2']);
    assert.equal(bills[0].entries.length, 2);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('Kingdee expense reimbursement save rejects mock mode', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'mock' });
  try {
    await assert.rejects(
      () => saveKingdeeExpenseReimbursement({ Model: {} }),
      /expense reimbursement save requires KINGDEE_MODE=real/
    );
  } finally {
    restore();
  }
});

test('resolves a Fenbeitong employee by exact Kingdee employee name', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  clearKingdeeEmployeeNumberCacheForTest();
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.ExecuteBillQuery')) {
      const query = JSON.parse(JSON.parse(String(options.body)).data);
      assert.equal(query.FormId, 'BD_Empinfo');
      assert.equal(query.FilterString[0].Value, '任向阳');
      return jsonResponse([[5093315, 'PL0228', '任向阳', '892']]);
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    assert.equal(await findKingdeeEmployeeNumberByName('任向阳'), 'PL0228');
  } finally {
    globalThis.fetch = previousFetch;
    clearKingdeeEmployeeNumberCacheForTest();
    restore();
  }
});

test('retries a transient network failure during a safe employee query', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  clearKingdeeEmployeeNumberCacheForTest();
  let authAttempts = 0;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      authAttempts += 1;
      if (authAttempts === 1) {
        const error = new Error('transient timeout');
        error.cause = { code: 'ETIMEDOUT' };
        throw error;
      }
      return jsonResponse({ LoginResultType: 1 }, {
        'Set-Cookie': 'kdservice-sessionid=retry; Path=/'
      });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.ExecuteBillQuery')) {
      return jsonResponse([[5093315, 'PL0999', 'Test User', '892']]);
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    assert.equal(await findKingdeeEmployeeNumberByName('Test User'), 'PL0999');
    assert.equal(authAttempts, 2);
  } finally {
    globalThis.fetch = previousFetch;
    clearKingdeeEmployeeNumberCacheForTest();
    restore();
  }
});

test('save and verification both use ER_ExpReimbursement and never GL_VOUCHER', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  const formIds = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.endsWith('/Kingdee.BOS.WebApi.ServicesStub.AuthService.ValidateUser.common.kdsvc')) {
      return jsonResponse({ LoginResultType: 1, Context: { SessionId: 's1' } }, {
        'Set-Cookie': 'kdservice-sessionid=abc; Path=/K3Cloud'
      });
    }
    if (path.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.SwitchOrg.common.kdsvc')) {
      assert.deepEqual(JSON.parse(new URLSearchParams(String(options.body)).get('data')), { OrgNumber: '886' });
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.Save.common.kdsvc')) {
      const wrapper = JSON.parse(String(options.body));
      formIds.push(wrapper.formid);
      assert.equal(JSON.parse(wrapper.data).Model.FProposerID.FNumber, 'PL0098');
      return jsonResponse({
        Result: {
          Id: '127500',
          Number: 'FYBX20260721000001',
          ResponseStatus: {
            IsSuccess: true,
            Errors: [],
            SuccessEntitys: [{ Id: 127500, Number: 'FYBX20260721000001' }]
          }
        }
      });
    }
    if (path.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.View.common.kdsvc')) {
      const wrapper = JSON.parse(String(options.body));
      formIds.push(wrapper.formid);
      assert.deepEqual(JSON.parse(wrapper.data), { Number: '', Id: '127500', CreateOrgId: 0 });
      return jsonResponse({
        Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: {
            FID: 127500,
            FBillNo: 'FYBX20260721000001',
            FDocumentStatus: 'Z',
            FOrgID: { FNumber: '886' },
            FProposerID: { FNumber: 'PL0098' },
            FRequestDeptID: { FNumber: 'BM000006' },
            FBillTypeID: { FNumber: 'FYBXD001_SYS' },
            FExpAmountSum: 100
          }
        }
      });
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  const payload = {
    Model: {
      FOrgID: { FNumber: '886' },
      FProposerID: { FNumber: 'PL0098' },
      FRequestDeptID: { FNumber: 'BM000006' },
      FBillTypeID: { FNumber: 'FYBXD001_SYS' },
      FExpAmountSum: 100
    }
  };
  try {
    const result = await saveKingdeeExpenseReimbursement(payload);
    assert.equal(result.erpFid, '127500');
    assert.equal(result.erpNumber, 'FYBX20260721000001');
    assert.deepEqual(formIds, ['ER_ExpReimbursement', 'ER_ExpReimbursement']);
    assert.doesNotMatch(JSON.stringify(formIds), /GL_VOUCHER/);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('network-control conflict is accepted when ERP already contains the requested values', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = networkConflictFetch({ purpose: '客户拜访' });
  try {
    const result = await saveKingdeeExpenseReimbursement(networkConflictPayload());
    assert.equal(result.erpFid, '127388');
    assert.equal(result.erpNumber, 'B1IELSHBX26053100003');
    assert.equal(result.recoveredNetworkControlConflict, true);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('network-control conflict gives an actionable error when ERP values differ', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = networkConflictFetch({ purpose: '旧用途' });
  try {
    await assert.rejects(
      () => saveKingdeeExpenseReimbursement(networkConflictPayload()),
      (error) => error.code === 'KINGDEE_NETWORK_CONTROL_CONFLICT'
        && /关闭该单据的编辑页面/.test(error.message)
        && error.detail.lockOwner === 'int'
    );
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('an unchanged existing bill with a signed refund is accepted without calling save again', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  const expense = { FExpenseAmount: 210, FExpSubmitAmount: 210, FTaxAmt: 21, FTaxSubmitAmt: 189, F_ora_Decimal_qtr: 189 };
  const refund = { FExpenseAmount: -10, FExpSubmitAmount: -10, FTaxAmt: -1, FTaxSubmitAmt: -9, FLOCNOTAXAMOUNT: -9, F_ora_Decimal_qtr: -9 };
  const savedRefund = { ...refund };
  let saveCount = 0;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('QueryBusinessInfo')) return localAmountMetadata();
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.ExecuteBillQuery')) {
      const query = JSON.parse(JSON.parse(String(options.body)).data);
      assert.equal(query.FilterString[0].Value, 'B1IELSHBX26070100003');
      return jsonResponse([[127430, 'B1IELSHBX26070100003']]);
    }
    if (path.includes('DynamicFormService.View')) {
      return jsonResponse({
        Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: {
            FID: 127430,
            FBillNo: 'B1IELSHBX26070100003',
            FDocumentStatus: 'Z',
            FOrgID: { FNumber: '886' },
            FProposerID: { FStaffNumber: 'PL-MAO' },
            FRequestDeptID: { FNumber: 'BM000006' },
            FBillTypeID: { FNumber: 'FYBXD001_SYS' },
            FExpAmountSum: 200,
            FEntity: [expense, savedRefund]
          }
        }
      });
    }
    if (path.includes('DynamicFormService.Save')) {
      saveCount += 1;
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    const payload = {
      Model: {
        FID: 0,
        FBillNo: 'B1IELSHBX26070100003',
        FOrgID: { FNumber: '886' },
        FProposerID: { FStaffNumber: 'PL-MAO' },
        FRequestDeptID: { FNumber: 'BM000006' },
        FBillTypeID: { FNumber: 'FYBXD001_SYS' },
        FExpAmountSum: 200,
        FEntity: [expense, refund]
      }
    };
    const result = await saveKingdeeExpenseReimbursement(payload);
    assert.equal(result.recoveredExistingBill, true);
    assert.equal(result.erpFid, '127430');
    assert.equal(result.erpNumber, 'B1IELSHBX26070100003');
    savedRefund.FTaxSubmitAmt = 9;
    assert.equal((await saveKingdeeExpenseReimbursement(payload)).recoveredExistingBill, true);
    savedRefund.FTaxSubmitAmt = 10;
    await assert.rejects(saveKingdeeExpenseReimbursement(payload), { code: 'KINGDEE_EXISTING_BILL_MISMATCH' });
    savedRefund.FTaxSubmitAmt = -9;
    savedRefund.FLOCNOTAXAMOUNT = 9;
    await assert.rejects(saveKingdeeExpenseReimbursement(payload), { code: 'KINGDEE_EXISTING_BILL_MISMATCH' });
    savedRefund.FLOCNOTAXAMOUNT = -9;
    savedRefund.F_ora_Decimal_qtr = 9;
    await assert.rejects(saveKingdeeExpenseReimbursement(payload), { code: 'KINGDEE_EXISTING_BILL_MISMATCH' });
    savedRefund.F_ora_Decimal_qtr = -9;
    savedRefund.FExpenseAmount = 10;
    await assert.rejects(saveKingdeeExpenseReimbursement(payload), { code: 'KINGDEE_EXISTING_BILL_MISMATCH' });
    assert.equal(saveCount, 0);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('refunds allow positive Kingdee expense magnitude only, rejecting changed gross, tax, net or flags', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  const payload = { Model: {
    FID: 140342,
    FBillNo: 'TEST-NEGATIVE-UNTAXED',
    FOrgID: { FNumber: '886' },
    FExpAmountSum: -110,
    FIsNegtiv: false,
    FRequestType: '0',
    FRealPay: true,
    FEntity: [{ FExpenseAmount: -110, FExpSubmitAmount: -110, FTaxAmt: -10,
      FTaxSubmitAmt: -100, FLOCNOTAXAMOUNT: -100, F_ora_Decimal_qtr: -100 }]
  } };
  const actualEntry = { ...payload.Model.FEntity[0] };
  let negativeFlag = false;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.includes('QueryBusinessInfo')) return localAmountMetadata();
    if (path.includes('ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true } } });
    if (path.includes('DynamicFormService.Save')) return jsonResponse({ Result: {
      ResponseStatus: { IsSuccess: true }, Id: 140342, Number: payload.Model.FBillNo
    } });
    if (path.includes('DynamicFormService.View')) return jsonResponse({ Result: {
      ResponseStatus: { IsSuccess: true }, Result: {
        ...payload.Model, FIsNegtiv: negativeFlag, DocumentStatus: 'A', FEntity: [actualEntry]
      }
    } });
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    assert.equal((await saveKingdeeExpenseReimbursement(payload)).verificationWarning, '');
    actualEntry.FTaxSubmitAmt = 100;
    assert.equal((await saveKingdeeExpenseReimbursement(payload)).verificationWarning, '');
    for (const field of ['FExpenseAmount', 'FExpSubmitAmount', 'FTaxAmt']) {
      actualEntry[field] *= -1;
      await assert.rejects(saveKingdeeExpenseReimbursement(payload), (error) => (
        error.code === 'KINGDEE_SAVE_LINE_MISMATCH' && error.detail.savedResult.erpFid === '140342'
      ));
      actualEntry[field] *= -1;
    }
    actualEntry.FTaxSubmitAmt = 101;
    await assert.rejects(saveKingdeeExpenseReimbursement(payload), (error) => (
      error.code === 'KINGDEE_SAVE_TARGET_MISMATCH'
      && error.detail.savedResult.erpFid === '140342'
      && error.detail.mismatches.some((item) => item.field === 'FEntity[0].FTaxSubmitAmt')
    ));
    actualEntry.FTaxSubmitAmt = -100;
    for (const field of ['FLOCNOTAXAMOUNT', 'F_ora_Decimal_qtr']) {
      actualEntry[field] = 100;
      await assert.rejects(saveKingdeeExpenseReimbursement(payload), (error) => (
        error.code === 'KINGDEE_SAVE_TARGET_MISMATCH'
        && error.detail.savedResult.erpFid === '140342'
        && error.detail.mismatches.some((item) => item.field === `FEntity[0].${field}`)
      ));
      actualEntry[field] = -100;
    }
    negativeFlag = true;
    await assert.rejects(saveKingdeeExpenseReimbursement(payload), (error) => (
      error.code === 'KINGDEE_SAVE_TARGET_MISMATCH'
      && error.detail.mismatches.some((item) => item.field === 'FIsNegtiv')
    ));
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('corrects sign reversals in either untaxed field and verifies both after the second save', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  const payload = { Model: {
    FID: 102, FBillNo: 'SIGNED-LOCAL-UNTAXED', FOrgID: { FNumber: '886' },
    FBillTypeID: { FNumber: 'FYBXD001_SYS' }, FIsNegtiv: false,
    FExpAmountSum: 180, FRequestType: '0', FRealPay: true,
    FEntity: [
      { FExpenseAmount: 210, FExpSubmitAmount: 210, FTaxAmt: 21, FTaxSubmitAmt: 189, FLOCNOTAXAMOUNT: 189, F_ora_Decimal_qtr: 189 },
      { FExpenseAmount: -10, FExpSubmitAmount: -10, FTaxAmt: -1, FTaxSubmitAmt: -9, FLOCNOTAXAMOUNT: -9, F_ora_Decimal_qtr: -9 },
      { FExpenseAmount: -20, FExpSubmitAmount: -20, FTaxAmt: -2, FTaxSubmitAmt: -18, FLOCNOTAXAMOUNT: -18, F_ora_Decimal_qtr: -18 }
    ]
  } };
  let mode;
  let actualEntries;
  let patches;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('QueryBusinessInfo')) return localAmountMetadata();
    if (path.includes('ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true } } });
    if (path.includes('DynamicFormService.Save')) {
      const request = JSON.parse(JSON.parse(options.body).data);
      if (request.NeedUpDateFields?.length) {
        patches += 1;
        const fields = mode === 'normalized-custom' ? ['F_ora_Decimal_qtr']
          : ['normalized-both', 'partial-both'].includes(mode)
            ? ['FLOCNOTAXAMOUNT', 'F_ora_Decimal_qtr']
            : ['FLOCNOTAXAMOUNT'];
        assert.deepEqual(request, {
          NeedUpDateFields: ['FEntity', ...fields], IsDeleteEntry: 'false',
          IsAutoAdjustField: 'false', IsEntryBatchFill: 'false', ValidateFlag: 'false',
          Model: { FID: 102, FEntity: [202, 203].map((entryId, index) => ({
            FEntryID: entryId, ...Object.fromEntries(fields.map((field) => [field, [-9, -18][index]]))
          })) }
        });
        if (mode === 'transport-error') throw new Error('test connection interrupted');
        if (mode === 'rejected') return jsonResponse({ Result: { ResponseStatus: {
          IsSuccess: false, Errors: [{ FieldName: 'FLOCNOTAXAMOUNT', Message: '测试：字段不允许更新' }]
        } } });
        if (mode !== 'ignored') {
          for (const entry of request.Model.FEntity) {
            const actual = actualEntries.find((row) => row.Id === entry.FEntryID);
            for (const field of fields) {
              if (mode !== 'partial-both' || field !== 'F_ora_Decimal_qtr') actual[field] = entry[field];
            }
          }
        }
      } else {
        actualEntries = payload.Model.FEntity.map((entry, index) => ({
          ...entry, Id: 201 + index,
          FTaxSubmitAmt: Math.abs(entry.FTaxSubmitAmt),
          FLOCNOTAXAMOUNT: mode === 'normalized-custom' ? entry.FLOCNOTAXAMOUNT : Math.abs(entry.FLOCNOTAXAMOUNT),
          F_ora_Decimal_qtr: ['normalized-custom', 'normalized-both', 'partial-both'].includes(mode)
            ? Math.abs(entry.F_ora_Decimal_qtr) : entry.F_ora_Decimal_qtr
        }));
        if (mode === 'wrong-magnitude') actualEntries[1].FLOCNOTAXAMOUNT = 10;
        if (mode === 'wrong-gross') actualEntries[1].FExpenseAmount = 10;
        if (mode === 'wrong-custom') actualEntries[1].F_ora_Decimal_qtr = 10;
        if (mode === 'missing-entry-id') delete actualEntries[1].Id;
      }
      return jsonResponse({ Result: { Id: 102, Number: payload.Model.FBillNo, ResponseStatus: { IsSuccess: true } } });
    }
    if (path.includes('DynamicFormService.View')) return jsonResponse({ Result: {
      ResponseStatus: { IsSuccess: true }, Result: {
        ...payload.Model, Id: 102, BillNo: payload.Model.FBillNo, DocumentStatus: 'A', FEntity: actualEntries
      }
    } });
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    for (mode of ['correct', 'normalized-both', 'normalized-custom']) {
      patches = 0;
      const saved = await saveKingdeeExpenseReimbursement(payload);
      assert.equal(saved.correctedLocalUntaxedAmounts, true);
      assert.equal(saved.verificationWarning, '');
      assert.equal(patches, 1);
      assert.deepEqual(actualEntries.map((entry) => entry.FTaxSubmitAmt), [189, 9, 18]);
      assert.deepEqual(actualEntries.map((entry) => entry.FExpenseAmount), [210, -10, -20]);
      assert.deepEqual(actualEntries.map((entry) => entry.FLOCNOTAXAMOUNT), [189, -9, -18]);
      assert.deepEqual(actualEntries.map((entry) => entry.F_ora_Decimal_qtr), [189, -9, -18]);
    }
    for (mode of ['ignored', 'partial-both', 'rejected', 'transport-error', 'wrong-magnitude', 'wrong-gross', 'wrong-custom', 'missing-entry-id']) {
      patches = 0;
      await assert.rejects(saveKingdeeExpenseReimbursement(payload), (error) => {
        assert.ok(['KINGDEE_SAVE_TARGET_MISMATCH', 'KINGDEE_SAVE_LINE_MISMATCH', 'KINGDEE_NETWORK_FAILED'].includes(error.code), error.code);
        assert.equal(error.detail.savedResult.erpFid, '102');
        const diagnostic = error.detail.untaxedDiagnostic;
        const stage = { ignored: 'correction_readback', 'partial-both': 'correction_readback', rejected: 'correction_rejected',
          'transport-error': 'correction_request', 'wrong-magnitude': 'initial_readback',
          'wrong-gross': 'correction_precheck', 'wrong-custom': 'initial_readback',
          'missing-entry-id': 'correction_precheck' }[mode];
        assert.equal(diagnostic.stage, stage);
        assert.equal(diagnostic.correctionAttempted, ['ignored', 'partial-both', 'rejected', 'transport-error'].includes(mode));
        assert.ok(diagnostic.initialMismatches.length);
        assert.match(error.message, mode === 'partial-both'
          ? /第2行不含税金额：发送 -9，回读 9/
          : /第2行(?:费用金额|不含税金额本位币|不含税金额)：发送 -9，回读/);
        if (mode === 'rejected') {
          assert.equal(diagnostic.response.success, false);
          assert.match(error.message, /字段不允许更新/);
        }
        return true;
      });
      assert.equal(patches, ['ignored', 'partial-both', 'rejected', 'transport-error'].includes(mode) ? 1 : 0);
    }
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('a changed existing bill number is not overwritten by normal save', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  let saveCount = 0;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.ExecuteBillQuery')) {
      return jsonResponse([[127429, 'B1IELSHBX26071900003']]);
    }
    if (path.includes('DynamicFormService.View')) {
      return jsonResponse({
        Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: {
            FID: 127429,
            FBillNo: 'B1IELSHBX26071900003',
            FOrgID: { FNumber: '886' },
            FProposerID: { FStaffNumber: 'PL-WRONG' },
            FRequestDeptID: { FNumber: 'BM000006' },
            FBillTypeID: { FNumber: 'FYBXD001_SYS' },
            FExpAmountSum: 100,
            FEntity: []
          }
        }
      });
    }
    if (path.includes('DynamicFormService.Save')) saveCount += 1;
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    await assert.rejects(
      () => saveKingdeeExpenseReimbursement({
        Model: {
          FID: 0,
          FBillNo: 'B1IELSHBX26071900003',
          FOrgID: { FNumber: '886' },
          FProposerID: { FStaffNumber: 'PL-CURRENT' },
          FRequestDeptID: { FNumber: 'BM000006' },
          FBillTypeID: { FNumber: 'FYBXD001_SYS' },
          FExpAmountSum: 100,
          FEntity: []
        }
      }),
      (error) => error.code === 'KINGDEE_EXISTING_BILL_MISMATCH'
    );
    assert.equal(saveCount, 0);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('an explicit retry updates a changed existing bill and preserves its prior view', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  let savedModel;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.ExecuteBillQuery')) {
      return jsonResponse([[127429, 'B1IELSHBX26071900003']]);
    }
    if (path.includes('DynamicFormService.View')) {
      if (savedModel) {
        return jsonResponse({
          Result: {
            ResponseStatus: { IsSuccess: true, Errors: [] },
            Result: {
              FID: 127429,
              FBillNo: 'B1IELSHBX26071900003',
              FOrgID: { FNumber: '886' },
              FProposerID: { FStaffNumber: 'PL-CURRENT' },
              FRequestDeptID: { FNumber: 'BM000006' },
              FBillTypeID: { FNumber: 'FYBXD001_SYS' },
              FExpAmountSum: 100,
              FEntity: []
            }
          }
        });
      }
      return jsonResponse({
        Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: {
            FID: 127429,
            FBillNo: 'B1IELSHBX26071900003',
            FOrgID: { FNumber: '886' },
            FProposerID: { FStaffNumber: 'PL-WRONG' },
            FRequestDeptID: { FNumber: 'BM000006' },
            FBillTypeID: { FNumber: 'FYBXD001_SYS' },
            FExpAmountSum: 100,
            FEntity: []
          }
        }
      });
    }
    if (path.includes('DynamicFormService.Save')) {
      savedModel = JSON.parse(JSON.parse(String(options.body)).data).Model;
      return jsonResponse({
        Result: {
          ResponseStatus: {
            IsSuccess: true,
            SuccessEntitys: [{ Id: 127429, Number: 'B1IELSHBX26071900003' }]
          }
        }
      });
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  const payload = {
    Model: {
      FID: 0,
      FBillNo: 'B1IELSHBX26071900003',
      FOrgID: { FNumber: '886' },
      FProposerID: { FStaffNumber: 'PL-CURRENT' },
      FRequestDeptID: { FNumber: 'BM000006' },
      FBillTypeID: { FNumber: 'FYBXD001_SYS' },
      FExpAmountSum: 100,
      FEntity: []
    }
  };
  try {
    const result = await saveKingdeeExpenseReimbursement(payload, {
      allowExistingBillOverwrite: true
    });
    assert.equal(savedModel.FID, 127429);
    assert.equal(result.erpFid, '127429');
    assert.equal(result.erpNumber, 'B1IELSHBX26071900003');
    assert.equal(result.overwroteExistingBill, true);
    assert.equal(
      result.rawResponse.existingBeforeOverwrite.Result.Result.FProposerID.FStaffNumber,
      'PL-WRONG'
    );
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('verification rejects a different employee target', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.Save')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, SuccessEntitys: [{ Id: 1, Number: 'FY1' }] } } });
    }
    return jsonResponse({
      Result: {
        ResponseStatus: { IsSuccess: true, Errors: [] },
        Result: {
          FOrgID: { FNumber: '886' },
          FProposerID: { FNumber: 'WRONG' },
          FRequestDeptID: { FNumber: 'BM000006' },
          FBillTypeID: { FNumber: 'FYBXD001_SYS' },
          FExpAmountSum: 100
        }
      }
    });
  };
  try {
    await assert.rejects(() => saveKingdeeExpenseReimbursement({ Model: {
      FOrgID: { FNumber: '886' },
      FProposerID: { FNumber: 'PL0098' },
      FRequestDeptID: { FNumber: 'BM000006' },
      FBillTypeID: { FNumber: 'FYBXD001_SYS' },
      FExpAmountSum: 100
    } }), (error) => {
      assert.match(error.message, /expense reimbursement save target mismatch/);
      assert.equal(error.detail.savedResult?.erpFid, '1');
      assert.equal(error.detail.savedResult?.erpNumber, 'FY1');
      return true;
    });
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('retry safely recreates an expense reimbursement after its saved FID was deleted', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  let saveCount = 0;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.ExecuteBillQuery')) {
      const query = JSON.parse(JSON.parse(String(options.body)).data);
      assert.equal(query.FormId, 'ER_ExpReimbursement');
      assert.equal(query.FilterString[0].Value, 'B1IELSHBX26053100003');
      return jsonResponse([]);
    }
    if (path.includes('DynamicFormService.Save')) {
      saveCount += 1;
      const model = JSON.parse(JSON.parse(String(options.body)).data).Model;
      if (saveCount === 1) {
        assert.equal(model.FID, 127383);
        return jsonResponse({
          Result: {
            ResponseStatus: {
              IsSuccess: false,
              Errors: [{
                Message: '您要读取的数据在系统中不存在,可能已经被删除！[ID=127383,Type=BillHead,TableName=t_ER_ExpenseReimb]'
              }]
            }
          }
        });
      }
      assert.equal(model.FID, 0);
      return jsonResponse({
        Result: {
          ResponseStatus: {
            IsSuccess: true,
            SuccessEntitys: [{ Id: 127390, Number: 'B1IELSHBX26053100003' }]
          }
        }
      });
    }
    if (path.includes('DynamicFormService.View')) {
      return jsonResponse({
        Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: {
            OrgID: { Number: '886' },
            ProposerID: { FStaffNumber: 'PL0205' },
            RequestDeptID: { Number: 'BM000006' },
            BillTypeID: { Number: 'FYBXD001_SYS' },
            ExpAmountSum: 3188.76
          }
        }
      });
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  const payload = {
    Model: {
      FID: 127383,
      FBillNo: 'B1IELSHBX26053100003',
      FOrgID: { FNumber: '886' },
      FProposerID: { FStaffNumber: 'PL0205' },
      FRequestDeptID: { FNumber: 'BM000006' },
      FBillTypeID: { FNumber: 'FYBXD001_SYS' },
      FExpAmountSum: 3188.76
    }
  };
  try {
    const result = await saveKingdeeExpenseReimbursement(payload);
    assert.equal(saveCount, 2);
    assert.equal(result.erpFid, '127390');
    assert.equal(result.erpNumber, 'B1IELSHBX26053100003');
    assert.equal(result.recoveredMissingTarget, true);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('save reports when the Kingdee organization has not initialized expense management', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    return jsonResponse({
      Result: {
        ResponseStatus: {
          IsSuccess: false,
          Errors: [{ Message: '组织未启用费用管理' }]
        }
      }
    });
  };
  try {
    await assert.rejects(
      () => saveKingdeeExpenseReimbursement({ Model: { FOrgID: { FNumber: '886' } } }),
      (error) => error.code === 'KINGDEE_EXPENSE_MANAGEMENT_NOT_ENABLED'
        && error.message.includes('设置该申请组织的启用日期')
    );
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('save classifies an application date before the Kingdee organization enable date as a business skip', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_MODE: 'real' });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.Save')) {
      return jsonResponse({
        Result: {
          ResponseStatus: {
            IsSuccess: false,
            Errors: [{
              Message: 'ResolveFiled_InnerEx解析字段(Key:FDate,name:申请日期)时发生异常，异常信息:申请日期应大于申请组织启用日期2026-06-01 00:00:00'
            }]
          }
        }
      });
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
  try {
    await assert.rejects(
      () => saveKingdeeExpenseReimbursement({
        Model: {
          FDate: '2026-05-31',
          FOrgID: { FNumber: '886' }
        }
      }),
      (error) => error.code === 'KINGDEE_APPLICATION_DATE_BEFORE_ENABLE_DATE'
        && error.detail.applicationDate === '2026-05-31'
        && error.detail.enableDate === '2026-06-01'
        && error.message.includes('程序保留了分贝通申请日期')
        && !error.message.includes('ResolveFiled_InnerEx')
    );
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('requires individual receipts, leaves a missing buyer blank and resolves the invoice type from Kingdee', async () => {
  const restore = forceKingdeeEnv({
    KINGDEE_RECEIPT_INVOICE_TYPES: '{}'
  });
  const previousFetch = globalThis.fetch;
  let savedReceipt;
  let savedReimbursement;
  let receiptSaves = 0;
  let receiptIdQueries = 0;
  const invoice = {
    code: 'TEST-CODE', number: '26000000000000000001', typeName: '电子发票（增值税普通发票）', issuedDate: '2026-10-23',
    sellerName: '测试销方', buyerName: '', taxAmount: 0, excludingTaxAmount: 100, totalAmount: 100
  };
  const payload = { Model: { FBillNo: 'TEST-REIMB', FOrgID: { FNumber: '886' }, FExpAmountSum: 100 } };
  const status = { IsSuccess: true };
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: status } });
    const wrapper = JSON.parse(String(options.body));
    const data = JSON.parse(wrapper.data);
    if (path.includes('QueryBusinessInfo')) {
      return jsonResponse({ Result: { NeedReturnData: { Entrys: [{ Fields: [{
        Key: 'FINVOICETYPE', Extends: [{ Caption: '全电普通发票', Value: '26', Invalid: false }]
      }] }] } } });
    }
    if (path.includes('ExecuteBillQuery')) {
      if (data.FormId !== 'IV_ReceivedInvoice') return jsonResponse(savedReimbursement ? [[102, 'TEST-REIMB']] : []);
      const fields = data.FieldKeys.split(',').slice(2);
      if (data.FilterString.startsWith('FID = ')) {
        assert.equal(data.FilterString, "FID = '101'");
        receiptIdQueries += 1;
        if (receiptIdQueries === 1) return jsonResponse([]);
      }
      return jsonResponse(savedReceipt ? [[101, '886', ...fields.map((field) => savedReceipt[field])]] : []);
    }
    if (path.includes('DynamicFormService.Save')) {
      if (wrapper.formid === 'IV_ReceivedInvoice') {
        receiptSaves += 1;
        savedReceipt = data.Model;
        assert.equal(savedReceipt.FINVOICETYPE, '26');
        assert.equal(Object.hasOwn(savedReceipt, 'FPURNAME'), false);
        assert.equal(savedReceipt.FSUMTAXAMOUNT, 0);
        return jsonResponse({ Result: { ResponseStatus: status, Id: 101 } });
      }
      assert.deepEqual(data.Model.FRecInvInfo, [{ FRecInv: { FID: 101 } }]);
      savedReimbursement = data.Model;
      return jsonResponse({ Result: { ResponseStatus: status, Id: 102, Number: data.Model.FBillNo } });
    }
    if (path.includes('DynamicFormService.View')) {
      return jsonResponse({ Result: { ResponseStatus: status, Result: {
        ...savedReimbursement,
        FID: 102,
        RecInvInfo: (savedReimbursement.FRecInvInfo || []).map((row) => ({ RecInv_Id: row.FRecInv.FID }))
      } } });
    }
    throw new Error(`unexpected test operation: ${path}`);
  };
  try {
    const options = { receiptInvoices: [
      invoice, { ...invoice }, { number: '0001 / 0002' },
      { ...invoice, number: 'TEST-MISSING-SELLER', sellerName: '' }
    ] };
    const result = await saveKingdeeExpenseReimbursement(payload, options);
    assert.equal(result.erpFid, '102');
    assert.match(result.receiptWarnings[0], /收票信息待补/);
    assert.match(result.receiptWarnings[1], /销售方名称/);
    const replay = await saveKingdeeExpenseReimbursement(payload, options);
    assert.equal(replay.recoveredExistingBill, true);
    assert.deepEqual(replay.receiptWarnings, result.receiptWarnings);
    assert.equal(receiptSaves, 1);
    assert.equal(receiptIdQueries, 2);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('recovers an existing receipt after the uniqueness error only when its organization and invoice fields match', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_RECEIPT_INVOICE_TYPES: '{"TEST-TYPE":"26"}' });
  const previousFetch = globalThis.fetch;
  const status = { IsSuccess: true };
  const payload = { Model: { FBillNo: 'TEST-DUPLICATE', FOrgID: { FNumber: '886' }, FExpAmountSum: 100 } };
  const options = { receiptInvoices: [{
    code: 'TEST-CODE', number: 'TEST-NUMBER', typeCode: 'TEST-TYPE', issuedDate: '2026-10-23',
    sellerName: '测试销方', taxAmount: 0, excludingTaxAmount: 100, totalAmount: 100
  }] };
  let scenario;
  let detailReads;
  let organizationLookups;
  let receiptAttempts;
  let submittedReceipt;
  let savedReimbursement;
  globalThis.fetch = async (url, request = {}) => {
    const path = String(url);
    if (path.includes('ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: status } });
    const wrapper = JSON.parse(String(request.body));
    const data = JSON.parse(wrapper.data);
    if (path.includes('ExecuteBillQuery')) {
      if (data.FormId === 'ORG_Organizations') {
        organizationLookups += 1;
        assert.equal(data.FilterString, scenario.viewOrgId
          ? `FORGID = ${scenario.viewOrgId}` : `FNumber = '${payload.Model.FOrgID.FNumber}'`);
        return jsonResponse(scenario.orgMissing ? [] : [[scenario.viewOrgId || 987,
          scenario.lookupNumber || payload.Model.FOrgID.FNumber, scenario.companyName || '测试公司']]);
      }
      if (data.FormId !== 'IV_ReceivedInvoice' || data.FilterString.includes('FSOURCEORGID.FNumber =')) {
        return jsonResponse([]);
      }
      assert.ok(submittedReceipt, 'the broader lookup must follow the unique-constraint response');
      const fields = data.FieldKeys.split(',').slice(2);
      const existing = { ...submittedReceipt, FSUMALLAMOUNT: submittedReceipt.FSUMALLAMOUNT + (scenario.amountDifference || 0) };
      return jsonResponse([[101, scenario.org, ...fields.map((field) => existing[field])]]);
    }
    if (path.includes('DynamicFormService.Save')) {
      if (wrapper.formid === 'IV_ReceivedInvoice') {
        receiptAttempts += 1;
        submittedReceipt = data.Model;
        return jsonResponse({ Result: { ResponseStatus: {
          IsSuccess: false, Errors: [{ Message: '发票代码+发票号码唯一' }]
        } } });
      }
      assert.deepEqual(data.Model.FRecInvInfo, [{ FRecInv: { FID: 101 } }]);
      savedReimbursement = data.Model;
      return jsonResponse({ Result: { ResponseStatus: status, Id: 102, Number: data.Model.FBillNo } });
    }
    if (path.includes('DynamicFormService.View')) {
      if (wrapper.formid === 'IV_ReceivedInvoice') {
        detailReads += 1;
        assert.equal(data.Id, '101');
        if (scenario.viewDenied) return jsonResponse({ Result: { ResponseStatus: { IsSuccess: false } } });
        const fields = Object.fromEntries(Object.entries(submittedReceipt).map(([field, value]) => [field.slice(1), value]));
        return jsonResponse({ Result: { ResponseStatus: status, Result: {
          ...fields,
          Id: 101,
          IVNUMBER: scenario.viewNumber || submittedReceipt.FIVNUMBER,
          PURNAME: scenario.buyerName,
          SOURCEORGID_Id: scenario.viewOrgId || 0,
          SOURCEORGID: scenario.viewOrg ? { Number: scenario.viewOrg } : null,
          SUMALLAMOUNT: fields.SUMALLAMOUNT + (scenario.viewAmountDifference || 0)
        } } });
      }
      return jsonResponse({ Result: { ResponseStatus: status, Result: {
        ...savedReimbursement, FID: 102, RecInvInfo: [{ RecInv_Id: 101 }]
      } } });
    }
    throw new Error(`unexpected test operation: ${path}`);
  };
  try {
    for (const testCase of [
      { org: '881', error: 'KINGDEE_RECEIPT_ORG_MISMATCH' },
      { org: '886', amountDifference: 1, error: 'KINGDEE_RECEIPT_CONFLICT' },
      { org: '886' },
      { org: '', viewOrg: '886' },
      { org: '', viewOrg: '' },
      { org: '', buyerName: '测试公司' },
      { org: '', buyerName: '另一测试公司', targetOrg: '889' },
      { org: '', buyerName: '别的公司' },
      { org: '', sourceBuyerName: '测试公司' },
      { org: '', viewOrgId: 987, lookup: true },
      { org: '', viewOrgId: 987, lookupNumber: '881', lookup: true, error: 'KINGDEE_RECEIPT_ORG_MISMATCH' },
      { org: '', buyerName: '测试公司', viewOrgId: 987, orgMissing: true, lookup: true,
        error: 'KINGDEE_RECEIPT_ORG_MISMATCH', diagnostic: /按组织内码 987/ },
      { org: '', buyerName: '别的公司', sourceBuyerName: '测试公司', error: 'KINGDEE_RECEIPT_CONFLICT' },
      { org: '', buyerName: '测试公司', viewOrg: '881', error: 'KINGDEE_RECEIPT_ORG_MISMATCH' },
      { org: '', buyerName: '测试公司', viewAmountDifference: 1, error: 'KINGDEE_RECEIPT_CONFLICT' },
      { org: '', viewOrg: '886', viewAmountDifference: 1, error: 'KINGDEE_RECEIPT_CONFLICT' },
      { org: '', viewOrg: '886', viewNumber: 'ANOTHER-NUMBER', error: 'KINGDEE_RECEIPT_ORG_UNVERIFIED' },
      { org: '', viewDenied: true, error: 'KINGDEE_RECEIPT_ORG_UNVERIFIED' }
    ]) {
      scenario = testCase;
      payload.Model.FOrgID.FNumber = scenario.targetOrg || '886';
      detailReads = 0;
      organizationLookups = 0;
      receiptAttempts = 0;
      submittedReceipt = undefined;
      savedReimbursement = undefined;
      const save = saveKingdeeExpenseReimbursement(payload, {
        receiptInvoices: [{ ...options.receiptInvoices[0], buyerName: scenario.sourceBuyerName }]
      });
      if (scenario.error) {
        await assert.rejects(save, {
          code: scenario.error,
          ...(scenario.error.startsWith('KINGDEE_RECEIPT_ORG_') ? {
            message: scenario.diagnostic || /收票单 ID (?:为 )?101/
          } : {})
        });
        assert.equal(savedReimbursement, undefined);
      } else {
        assert.equal((await save).erpFid, '102');
      }
      assert.equal(receiptAttempts, 1);
      assert.equal(detailReads, scenario.org ? 0 : 1);
      assert.equal(organizationLookups, scenario.lookup ? 1 : 0);
    }
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('recovers an already linked invoice on a locked reimbursement without attempting a write', async () => {
  const restore = forceKingdeeEnv({ KINGDEE_RECEIPT_INVOICE_TYPES: '{"TEST-TYPE":"26"}' });
  const previousFetch = globalThis.fetch;
  const status = { IsSuccess: true };
  const number = 'TEST-LOCKED-RECEIPT';
  const model = { FBillNo: number, FOrgID: { FNumber: '886' }, FExpAmountSum: 100 };
  const receiptInvoices = [{ code: 'TEST-CODE', number: 'TEST-INVOICE', typeCode: 'TEST-TYPE',
    issuedDate: '2026-12-01', sellerName: '测试销方', taxAmount: 0, excludingTaxAmount: 100, totalAmount: 100 }];
  let linked = true;
  let writes = 0;
  globalThis.fetch = async (url, request = {}) => {
    const path = String(url);
    if (path.includes('ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: status } });
    const wrapper = JSON.parse(String(request.body));
    const data = JSON.parse(wrapper.data);
    if (path.includes('ExecuteBillQuery')) {
      if (data.FormId === 'ER_ExpReimbursement') return jsonResponse([[102, number]]);
      if (data.FilterString.includes('FSOURCEORGID.FNumber')) return jsonResponse([]);
      return jsonResponse([[101, '886', 'TEST-CODE', 'TEST-INVOICE', '2026-12-01', '测试销方', 0, 100, 100, '26']]);
    }
    if (path.includes('DynamicFormService.View')) {
      return jsonResponse({ Result: { ResponseStatus: status, Result: {
        ...model, FID: 102, FDocumentStatus: 'C', RecInvInfo: linked ? [{ RecInv_Id: 101 }] : []
      } } });
    }
    if (path.includes('DynamicFormService.Save')) writes += 1;
    throw new Error(`unexpected test operation: ${path}`);
  };
  try {
    const recovered = await saveKingdeeExpenseReimbursement({ Model: { ...model, FID: 0 } }, { receiptInvoices });
    assert.equal(recovered.recoveredExistingBill, true);
    assert.equal(recovered.erpFid, '102');
    const update = { Model: { ...model, FID: 102 } };
    const replay = await saveKingdeeExpenseReimbursement(update, { receiptInvoices, receiptOnly: true });
    assert.equal(replay.recoveredExistingBill, true);
    linked = false;
    await assert.rejects(saveKingdeeExpenseReimbursement(update, { receiptInvoices, receiptOnly: true }), {
      code: 'KINGDEE_RECEIPT_REIMBURSEMENT_LOCKED', message: /尚未关联发票 TEST-INVOICE/
    });
    assert.equal(writes, 0);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('saves a reimbursement with combined invoice numbers and recovers an identical original without another write', async () => {
  const restore = forceKingdeeEnv();
  const previousFetch = globalThis.fetch;
  const status = { IsSuccess: true };
  const entry = { FExpenseAmount: 100, FExpSubmitAmount: 100, FExpenseDeptEntryID: null };
  const payload = { Model: { FID: 0, FBillNo: 'MERGED-REIMB', FOrgID: { FNumber: '886' }, FExpAmountSum: 100, FEntity: [entry] } };
  const receiptInvoices = [{ number: '0001 / 0002' }, { number: '0003' }];
  let writeCount = 0;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: status } });
    if (path.includes('ExecuteBillQuery')) {
      const wrapper = JSON.parse(String(options.body));
      assert.equal(JSON.parse(wrapper.data).FormId, 'ER_ExpReimbursement');
      return jsonResponse(writeCount ? [[102, 'MERGED-REIMB']] : []);
    }
    if (path.includes('DynamicFormService.Save')) {
      const wrapper = JSON.parse(String(options.body));
      assert.equal(wrapper.formid, 'ER_ExpReimbursement');
      assert.equal(Object.hasOwn(JSON.parse(wrapper.data).Model, 'FRecInvInfo'), false);
      writeCount += 1;
      return jsonResponse({ Result: { Id: 102, Number: 'MERGED-REIMB', ResponseStatus: status } });
    }
    if (path.includes('DynamicFormService.View')) return jsonResponse({ Result: { ResponseStatus: status, Result: {
      ...payload.Model, Id: 102, BillNo: 'MERGED-REIMB', DocumentStatus: 'A',
      ER_ExpenseReimbEntry: [{ ...entry, TaxSubmitAmt: 100, ExpenseDeptEntryID: { Number: 'DEPT-01' } }]
    } } });
    throw new Error(`unexpected test operation: ${path}`);
  };
  try {
    const result = await saveKingdeeExpenseReimbursement(payload, { receiptInvoices });
    assert.equal(result.erpFid, '102');
    assert.match(result.receiptWarnings[0], /收票信息待补/);
    const replay = await saveKingdeeExpenseReimbursement(payload, { receiptInvoices });
    assert.equal(replay.recoveredExistingBill, true);
    assert.deepEqual(replay.receiptWarnings, result.receiptWarnings);
    const retry = await saveKingdeeExpenseReimbursement(
      { Model: { ...payload.Model, FID: 102 } }, { receiptInvoices, receiptOnly: true }
    );
    assert.equal(retry.erpFid, '102');
    assert.deepEqual(retry.receiptWarnings, result.receiptWarnings);
    assert.equal(writeCount, 1);
    await assert.rejects(saveKingdeeExpenseReimbursement({
      Model: { ...payload.Model, FEntity: [{ ...entry, FTaxSubmitAmt: 99 }] }
    }, { receiptInvoices }), { code: 'KINGDEE_EXISTING_BILL_MISMATCH' });
    assert.equal(writeCount, 1);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

test('checks for a same-number replacement before confirming a deleted reimbursement', async () => {
  const restore = forceKingdeeEnv();
  const previousFetch = globalThis.fetch;
  let lookup = [[102, 'TEST-REIMB']];
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.includes('ValidateUser')) return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'session=test' });
    if (path.includes('SwitchOrg')) return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true } } });
    if (path.includes('DynamicFormService.View')) {
      return jsonResponse({ Result: { ResponseStatus: {
        IsSuccess: false, Errors: [{ Message: '数据在系统中不存在，可能已经被删除 [TableName=t_ER_ExpenseReimb]' }]
      } } });
    }
    if (path.includes('ExecuteBillQuery')) return jsonResponse(lookup);
    assert.fail('核对原单只能调用只读接口');
  };
  try {
    const options = { orgNumber: '886' };
    assert.equal(await resolveKingdeeExpenseReimbursementFid('101', 'TEST-REIMB', options), 102);
    lookup = { unexpected: true };
    await assert.rejects(resolveKingdeeExpenseReimbursementFid('101', 'TEST-REIMB', options), {
      code: 'KINGDEE_BILL_QUERY_RESPONSE_INVALID'
    });
    lookup = [];
    assert.equal(await resolveKingdeeExpenseReimbursementFid('101', 'TEST-REIMB', options), 0);
  } finally {
    globalThis.fetch = previousFetch;
    restore();
  }
});

function localAmountMetadata() {
  return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true }, NeedReturnData: {
    Entrys: [{ Key: 'FEntity', Fields: [
      { Key: 'F_ora_Date_83g', PropertyName: 'F_ora_Date_83g', FieldType: 61, Name: '提交日期' },
      { Key: 'F_ora_Decimal_qtr', PropertyName: 'F_ora_Decimal_qtr', FieldType: 106, Name: '不含税金额' }
    ] }]
  } } });
}

function jsonResponse(body, headers = {}) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } });
}

function networkConflictPayload() {
  return {
    Model: {
      FID: 127388,
      FBillNo: 'B1IELSHBX26053100003',
      FOrgID: { FNumber: '886' },
      FExpAmountSum: 100,
      FEntity: [{
        FExpID: { FNumber: 'CI008' },
        FExpenseAmount: 95,
        FTaxAmt: 5,
        FTaxSubmitAmt: 95,
        FExpSubmitAmount: 100,
        F_PAEZ_Date: '2026-07-21',
        F_PAEZ_Text: '上海市',
        F_ora_Text: '苏州市',
        F_PAEZ_Text1: '用车',
        FRemark: '客户拜访',
        FExpenseDeptEntryID: { FNumber: 'BM000006' },
        F_ora_Text_83g: '用车'
      }]
    }
  };
}

function networkConflictFetch({ purpose }) {
  return async (url) => {
    const path = String(url);
    if (path.includes('AuthService.ValidateUser')) {
      return jsonResponse({ LoginResultType: 1 }, { 'Set-Cookie': 'kdservice-sessionid=abc; Path=/' });
    }
    if (path.includes('DynamicFormService.SwitchOrg')) {
      return jsonResponse({ Result: { ResponseStatus: { IsSuccess: true, Errors: [] } } });
    }
    if (path.includes('DynamicFormService.Save')) {
      return jsonResponse({
        Result: {
          ResponseStatus: {
            IsSuccess: false,
            ErrorCode: 13,
            Errors: [{ Message: '“int”使用业务单据：“费用报销单-1”业务操作-“修改”冲突，请稍候再使用。' }]
          }
        }
      });
    }
    if (path.includes('DynamicFormService.View')) {
      return jsonResponse({
        Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: {
            Id: 127388,
            BillNo: 'B1IELSHBX26053100003',
            DocumentStatus: 'A',
            OrgID: { Number: '886' },
            ExpAmountSum: 100,
            ER_ExpenseReimbEntry: [{
              ExpID: { Number: 'CI008' },
              ExpenseAmount: 95,
              TaxAmt: 5,
              TaxSubmitAmt: 95,
              ExpSubmitAmount: 100,
              F_PAEZ_Date: '2026-07-21T00:00:00',
              F_PAEZ_Text: '上海市',
              F_ora_Text: '苏州市',
              F_PAEZ_Text1: '用车',
              Remark: purpose,
              ExpenseDeptEntryID: { Number: 'BM000006' },
              F_ora_Text_83g: '用车'
            }]
          }
        }
      });
    }
    throw new Error(`unexpected Kingdee URL: ${url}`);
  };
}

function forceKingdeeEnv(overrides = {}) {
  const names = ['KINGDEE_MODE', 'KINGDEE_BASE_URL', 'KINGDEE_ACCT_ID', 'KINGDEE_USERNAME', 'KINGDEE_PASSWORD',
    ...Object.keys(overrides)];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    KINGDEE_MODE: 'real',
    KINGDEE_BASE_URL: 'http://172.30.30.8',
    KINGDEE_ACCT_ID: '6977227150362f',
    KINGDEE_USERNAME: 'test-user',
    KINGDEE_PASSWORD: 'test-password',
    ...overrides
  });
  return () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}
