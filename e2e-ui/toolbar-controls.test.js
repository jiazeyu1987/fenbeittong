import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { handleApi } from '../backend/src/routes.js';
import { recordOperation, resetRepository, saveSyncedDocument } from '../backend/src/repository.js';
import { archiveOperations } from '../backend/src/operation-history.js';
import { clearKingdeeEmployeeNumberCacheForTest } from '../backend/src/adapters/kingdee-client.js';

function startTestServer() {
  const root = new URL('../frontend/src/', import.meta.url);
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname.startsWith('/api/')) return handleApi(request, response, { standalone: true });
    const path = pathname === '/' ? 'index.html' : pathname.slice(1);
    try {
      const file = await import('node:fs/promises');
      const data = await file.readFile(new URL(path, root));
      const contentType = path.endsWith('.js')
        ? 'application/javascript; charset=utf-8'
        : path.endsWith('.css')
          ? 'text/css; charset=utf-8'
          : 'text/html; charset=utf-8';
      response.writeHead(200, { 'Content-Type': contentType });
      response.end(data);
    } catch {
      response.writeHead(404);
      response.end('not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

test('finance toolbar controls each produce observable E2E effects', async () => {
  const restoreEnv = forceMockExternalEnv();
  const removedErpIds = new Set();
  const restoreFetch = stubKingdeeFetch(removedErpIds);
  resetRepository();
  const { server, baseUrl } = await startTestServer();
  const processUrl = `${baseUrl}/api/fenbeitong-expense-reimbursement/process`;
  const ledgerTotal = 201;
  let browser;

  try {
    browser = await launchTestBrowser();
    const page = await browser.newPage({ acceptDownloads: true });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
    });
    await page.goto(baseUrl);
    await page.waitForSelector('#syncFenbeitongButton');
    await page.waitForSelector('#kingdeeAccountSelect');
    assert.equal(await page.locator('#kingdeeAccountSelect option').count(), 1);
    await page.selectOption('#kingdeeAccountSelect', 'current');

    await page.click('#syncFenbeitongButton');
    await expectTotal(page, `Total ${ledgerTotal}`);
    assert.equal(await rowCount(page), 20);
    assert.equal(await page.locator('th[data-column-key="operationPanel"]').innerText(), '\u64cd\u4f5c\u9762\u677f');
    assert.equal(await page.locator('button.row-generate-expense-reimbursement').count(), 20);

    const selectedBeforeRowAction = await page.locator('input.row-checkbox:checked').count();
    const singleRowAction = page.locator('button.row-generate-expense-reimbursement').nth(1);
    const singleRowSourceId = await singleRowAction.getAttribute('data-source-id');
    await singleRowAction.click();
    await waitForApiCondition(
      processUrl,
      (body) => body.data.filter((record) => record.processStage === 'EXPENSE_REIMBURSEMENT_PREPARED').length === 1
        && body.data.some((record) => record.sourceId === singleRowSourceId && record.processStage === 'EXPENSE_REIMBURSEMENT_PREPARED')
    );
    await page.waitForSelector('#operationFeedback:not([hidden])');
    assert.match(await page.locator('#operationFeedback').innerText(), /已生成待保存费用报销单/);
    await page.waitForFunction((sourceId) => {
      const output = document.querySelector('#resultOutput')?.textContent || '';
      return output.includes(sourceId) && output.includes('EXPENSE_REIMBURSEMENT_PREPARED');
    }, singleRowSourceId);
    assert.equal(await page.locator('input.row-checkbox:checked').count(), selectedBeforeRowAction);

    const requester = await firstCellText(page, 'requester');
    const requesterInput = page.locator('#requesterFilterInput');
    const requesterOptions = page.locator('#requesterSuggestions');
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 1920, height: 900 });
    await requesterInput.focus();
    assert.ok(await requesterOptions.isHidden());
    await requesterInput.fill([...requester][0]);
    await expectTotal(page, `Total ${ledgerTotal}`);
    const matchedNames = await requesterOptions.locator('[role="option"]').allTextContents();
    assert.ok(matchedNames.includes(requester));
    assert.ok(matchedNames.every((name) => name.includes([...requester][0])));
    const firstOption = requesterOptions.getByRole('option').first();
    assert.equal(await firstOption.evaluate((option) => {
      const box = option.getBoundingClientRect();
      return [0.15, 0.5, 0.85].every((fraction) =>
        option.contains(document.elementFromPoint(box.left + box.width * 0.5, box.top + box.height * fraction)));
    }), true);
    await requesterOptions.getByRole('option', { name: requester, exact: true }).click();
    await page.setViewportSize(viewport);
    await waitForTotalNot(page, ledgerTotal);
    assert.ok((await columnTexts(page, 'requester')).every((value) => value === requester));
    assert.ok(await requesterOptions.isHidden());
    assert.equal(await requesterInput.getAttribute('list'), null);
    await page.click('#resetButton');
    assert.equal(await page.inputValue('#dateFilterField'), 'finalReviewDate');
    const expenseDate = (await columnTexts(page, 'time')).find(value => /^\d{4}-\d{2}-\d{2}/.test(value)).slice(0, 10);
    await page.fill('#dateFilterStart', expenseDate);
    await page.fill('#dateFilterEnd', expenseDate);
    await expectTotal(page, `Total ${ledgerTotal}`);
    await page.click('#applyDateFilterButton');
    await waitForTotalNot(page, ledgerTotal);
    assert.ok((await columnTexts(page, 'time')).every((value) => value.startsWith(expenseDate)));
    await page.fill('#dateFilterEnd', '2000-01-01');
    await page.click('#applyDateFilterButton');
    assert.equal(await page.locator('#dateFilterEnd').evaluate(input => input.validity.customError), true);
    assert.ok((await columnTexts(page, 'time')).every((value) => value.startsWith(expenseDate)));
    await page.click('#resetButton');

    await page.selectOption('#sourceTypeFilterSelect', 'ONLINE_MONTHLY_BILL');
    await expectTotal(page, 'Total 1 ·');
    const applicationDate = await firstCellText(page, 'applicationDate');
    const billExpenseDate = (await firstCellText(page, 'time')).slice(0, 10);
    assert.notEqual(applicationDate, billExpenseDate);
    await page.fill('#dateFilterStart', applicationDate);
    await page.fill('#dateFilterEnd', applicationDate);
    await page.click('#applyDateFilterButton');
    await expectTotal(page, 'Total 1 ·');
    assert.equal(await firstCellText(page, 'finalReviewDate'), applicationDate);
    await page.selectOption('#dateFilterField', 'applicationDate');
    await expectTotal(page, 'Total 1 ·');
    await page.click('#applyDateFilterButton');
    await expectTotal(page, 'Total 1 ·');
    assert.equal(await firstCellText(page, 'applicationDate'), applicationDate);
    assert.ok((await firstCellText(page, 'time')).startsWith(billExpenseDate));
    await page.click('#resetButton');
    await expectTotal(page, `Total ${ledgerTotal}`);
    assert.equal(await page.inputValue('#dateFilterField'), 'finalReviewDate');

    await page.selectOption('#searchFieldSelect', 'requester');
    await page.selectOption('#matchModeSelect', 'contains');
    await page.fill('#sourceSearchInput', requester);
    await page.click('#queryLedgerButton');
    const containsTotal = await waitForTotalNot(page, ledgerTotal);
    assert.ok(containsTotal > 0 && containsTotal < ledgerTotal);
    assert.ok((await columnTexts(page, 'requester')).every((value) => value.includes(requester)));

    await page.selectOption('#matchModeSelect', 'equals');
    await page.fill('#sourceSearchInput', requester);
    await page.click('#queryLedgerButton');
    const equalsTotal = await waitForTotalValue(page, containsTotal);
    assert.ok(equalsTotal > 0);
    assert.ok((await columnTexts(page, 'requester')).every((value) => value === requester));

    await page.selectOption('#matchModeSelect', 'notEquals');
    await page.fill('#sourceSearchInput', requester);
    await page.click('#queryLedgerButton');
    await expectTotal(page, `Total ${ledgerTotal - equalsTotal}`);
    assert.ok((await columnTexts(page, 'requester')).every((value) => value !== requester));

    await page.click('#resetButton');
    await expectTotal(page, `Total ${ledgerTotal}`);
    assert.equal(await page.inputValue('#sourceSearchInput'), '');
    assert.equal(await page.locator('#searchFieldSelect').inputValue(), 'sourceCode');
    assert.equal(await page.locator('#matchModeSelect').inputValue(), 'contains');

    await page.click('button[data-sort-field="sourceCode"]');
    assertSorted(await columnTexts(page, 'sourceCode'), 'asc');
    await page.click('button[data-sort-field="sourceCode"]');
    assertSorted(await columnTexts(page, 'sourceCode'), 'desc');

    await page.click('button[data-sort-field="totalAmount"]');
    assertNumberSorted(await amountValues(page), 'asc');

    await page.click('#columnSettingsButton');
    await page.uncheck('input[data-column-toggle="requester"]');
    assert.equal(await page.locator('th[data-column-key="requester"]').isHidden(), true);
    await page.check('input[data-column-toggle="requester"]');
    assert.equal(await page.locator('th[data-column-key="requester"]').isVisible(), true);

    await clearCheckedRows(page);
    const offlineRows = page.locator('#sourceQueueBody tr').filter({ hasText: '线下报销' });
    const offlineIds = await offlineRows.locator('input.row-checkbox').evaluateAll((checkboxes) =>
      [...new Set(checkboxes.map((checkbox) => checkbox.dataset.sourceId))]
    );
    const selectedSourceIds = offlineIds.filter((id) => id !== singleRowSourceId).slice(0, 2);
    assert.equal(selectedSourceIds.length, 2);
    for (const sourceId of selectedSourceIds) {
      await page.locator(`input.row-checkbox[data-source-id="${sourceId}"]`).first().check();
    }
    await page.waitForFunction(() => document.querySelector('#resultSummary')?.textContent.includes('已选择 2 张来源单据'));

    assert.equal(await page.locator('#generateVoucherButton').innerText(), '生成费用报销单');
    assert.equal(await page.locator('#saveErpButton').innerText(), '保存费用报销单');
    const previewRoute = '**/api/fenbeitong-expense-reimbursement/preview';
    await page.route(previewRoute, async (route) => {
      if (route.request().postDataJSON()?.sourceId !== selectedSourceIds[0]) {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 400,
        json: {
          success: false,
          error: {
            code: 'KINGDEE_DEPARTMENT_MAPPING_MISSING',
            message: '金蝶部门映射缺失：测试部门'
          }
        }
      });
    });
    await page.click('#generateVoucherButton');
    await page.waitForFunction(() => document.querySelector('#resultSummary')?.textContent.includes('已生成 1 张，失败 1 张'));
    assert.match(await page.locator('#resultSummary').innerText(), /金蝶部门映射缺失：测试部门/);
    const details = page.getByRole('region', { name: '操作明细' });
    assert.match(await details.innerText(), /金蝶部门映射缺失：测试部门/);
    const summary = page.locator('#operationFeedbackSummary');
    assert.match(await summary.innerText(), /已生成 1 张，失败 1 张/);
    const layout = await details.evaluate((box) => {
      const row = box.textContent.split('\n').at(-1);
      const fill = (count) => {
        box.textContent = Array.from({ length: count }, (_, i) => `${i + 1}. ${row}`).join('\n');
        return document.documentElement.scrollHeight;
      };
      const height = fill(40);
      const longHeight = fill(308);
      return { height, longHeight, visible: box.clientHeight, full: box.scrollHeight };
    });
    assert.equal(layout.height, layout.longHeight);
    assert.ok(layout.visible > 0 && layout.visible <= 240 && layout.full > layout.visible);
    await details.focus();
    const summaryBefore = await summary.boundingBox();
    await details.press('End');
    await page.waitForFunction(() => {
      const box = document.querySelector('#operationFeedbackDetails');
      return box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
    });
    assert.deepEqual(await summary.boundingBox(), summaryBefore);
    const partiallyPrepared = await fetchJson(processUrl);
    assert.ok(partiallyPrepared.data.some((record) =>
      record.sourceId === selectedSourceIds[1] && record.processStage === 'EXPENSE_REIMBURSEMENT_PREPARED'
    ));
    assert.equal(partiallyPrepared.data.some((record) => record.sourceId === selectedSourceIds[0]), false);
    await page.unroute(previewRoute);
    await page.click('#generateVoucherButton');
    await waitForApiCondition(
      processUrl,
      (body) => selectedSourceIds.every((sourceId) =>
        body.data.some((record) => record.sourceId === sourceId && record.processStage === 'EXPENSE_REIMBURSEMENT_PREPARED')
      )
    );
    await page.waitForFunction(() => document.querySelector('#operationFeedback')?.textContent.includes('已按员工和月份生成 2 张待保存费用报销单'));
    assert.match(await page.locator('#operationFeedback').innerText(), /已按员工和月份生成 2 张待保存费用报销单/);
    assert.equal(await details.isHidden(), true);
    await waitForApiCondition(
      processUrl,
      (body) => body.data.filter((record) => record.processStage === 'EXPENSE_REIMBURSEMENT_PREPARED').length === 3
    );
    await page.click('#saveErpButton');
    await waitForApiCondition(
      processUrl,
      (body) => selectedSourceIds.every((sourceId) =>
        body.data.some((record) => record.sourceId === sourceId && record.processStage === 'ERP_EXPENSE_REIMBURSEMENT_SAVED')
      )
    );
    await page.waitForFunction(() => document.querySelector('#resultSummary')?.textContent === '全部 2 张费用报销单保存成功');
    assert.equal(await page.locator('#resultSummary').innerText(), '全部 2 张费用报销单保存成功');
    const pushedRecords = await fetchJson(processUrl);
    assert.equal(pushedRecords.data.filter((record) => record.processStage === 'ERP_EXPENSE_REIMBURSEMENT_SAVED').length, 2);

    await page.click('#viewVoucherButton');
    await page.waitForFunction(() => document.querySelector('#resultOutput')?.textContent.includes('ERP_EXPENSE_REIMBURSEMENT_SAVED'));

    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportButton')]);
    assert.match(download.suggestedFilename(), /\.csv$/);
    const localPath = await download.path();
    assert.equal(existsSync(localPath), true);
    assert.match(readFileSync(localPath, 'utf8'), /"=""MOCK-BX-001"""/);
    const exportResult = JSON.parse(await page.locator('#resultOutput').innerText());
    assert.equal(exportResult.filename, download.suggestedFilename());
    assert.equal(exportResult.destination, 'browser-download');

    await page.locator('#selectAllRowsCheckbox').check();
    assert.equal(await page.locator('input.row-checkbox:checked').count(), 20);
    assert.equal(
      await page.locator('#operationFeedback').innerText(),
      `已全选当前筛选结果，共 ${ledgerTotal} 张来源单据。`
    );
    await page.click('#nextPageButton');
    assert.equal(await page.locator('input.row-checkbox:checked').count(), 20);
    assert.equal(await page.locator('#selectAllRowsCheckbox').isChecked(), true);

    const savedFilter = page.locator('#saveStatusFilterSelect');
    await page.locator('#saveStatusToolbarFilterSelect').selectOption('saved');
    assert.equal(await savedFilter.inputValue(), 'saved');
    const savedStatuses = await columnTexts(page, 'status');
    assert.ok(savedStatuses.length >= 2 && savedStatuses.every((text) => text === '已保存ERP'));
    await page.selectOption('#sourceTypeFilterSelect', 'OFFLINE_REIMBURSEMENT');
    const combinedStatuses = await columnTexts(page, 'status');
    assert.ok(combinedStatuses.length > 0 && combinedStatuses.every((text) => text === '已保存ERP'));
    assert.ok((await columnTexts(page, 'sourceType')).every((text) => text.includes('线下报销')));
    await page.selectOption('#sourceTypeFilterSelect', '');
    const beforeDeletion = await rowCount(page);
    const removed = pushedRecords.data.find(record => record.processStage === 'ERP_EXPENSE_REIMBURSEMENT_SAVED');
    removedErpIds.add(String(removed.erpFid));
    await page.reload();
    await page.waitForSelector('#sourceQueueBody input.row-checkbox');
    await savedFilter.selectOption('saved');
    assert.ok(await rowCount(page) < beforeDeletion);
    await savedFilter.selectOption('unsaved');
    assert.ok((await columnTexts(page, 'status')).every((text) => text !== '已保存ERP'));
    assert.ok((await fetchJson(processUrl)).data.some(record => record.erpFid === removed.erpFid));
  } finally {
    if (browser) {
      await browser.close();
    }
    await new Promise((resolve) => server.close(resolve));
    restoreFetch();
    restoreEnv();
  }
});

test('ledger totals include signed amounts across pages and identify missing tax splits', async () => {
  const restoreEnv = forceMockExternalEnv();
  resetRepository();
  const { server, baseUrl } = await startTestServer();
  let browser;
  try {
    browser = await launchTestBrowser();
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const records = Array.from({ length: 25 }, (_, index) => ({
      sourceId: `TOTAL-${index}`, sourceCode: `TOTAL-${index}`, sourceType: 'ONLINE_MONTHLY_BILL',
      requesterName: '合计验证', departmentAttributionAmount: 110,
      splitTaxAmount: 10, splitExcludingTaxAmount: 100, taxMappingComplete: true,
      fixedJson: JSON.stringify({ data: { source_kind: 'ONLINE_MONTHLY_BILL' } })
    }));
    records.push({ ...records[0], sourceId: 'REFUND', sourceCode: 'REFUND',
      departmentAttributionAmount: -55, splitTaxAmount: -5, splitExcludingTaxAmount: -50 });
    records.push({ ...records[0], sourceId: 'MISSING', sourceCode: 'MISSING',
      departmentAttributionAmount: 20, splitTaxAmount: null,
      splitExcludingTaxAmount: null, taxMappingComplete: false });
    records.push({ ...records[0], sourceId: 'NET-MISSING', sourceCode: 'NET-MISSING',
      departmentAttributionAmount: 30, splitTaxAmount: 2,
      splitExcludingTaxAmount: null, taxMappingComplete: false });
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (value) => { window.copiedLedgerNumbers = value; } }
      });
    });
    await page.route('**/synced-documents', (route) => route.fulfill({
      json: { success: true, data: records }
    }));
    await page.goto(baseUrl);
    await expectTotal(page, 'Total 28');
    const total = (key) => page.locator(`#sourceQueueTotals td[data-column-key="${key}"]`);
    assert.equal(await rowCount(page), 20);
    assert.equal(await total('totalAmount').innerText(), '2,745.00');
    assert.match(await total('splitTaxAmount').innerText(), /^247\.00\s*已知合计 · 缺1条$/);
    assert.match(await total('splitExcludingTaxAmount').innerText(), /^2,450\.00\s*已知合计 · 缺2条$/);
    assert.match(await total('splitTaxAmount').locator('span').getAttribute('title'), /仅合计已取得的金额/);
    const panel = page.locator('#missingBillPanel');
    const list = panel.locator('textarea');
    const missing = (key) => total(key).locator('.ledger-total-incomplete');
    await missing('splitTaxAmount').hover();
    assert.equal(await list.isVisible(), true);
    assert.equal(await list.inputValue(), 'MISSING');
    await missing('splitExcludingTaxAmount').hover();
    assert.equal(await list.inputValue(), 'MISSING\nNET-MISSING');
    await panel.locator('button').click();
    assert.equal(await page.evaluate(() => window.copiedLedgerNumbers), 'MISSING\nNET-MISSING');
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), false);
    await page.click('#nextPageButton');
    assert.equal(await rowCount(page), 8);
    assert.match(await total('splitTaxAmount').innerText(), /^247\.00/);
    await page.fill('#sourceSearchInput', 'TOTAL-');
    await page.click('#queryLedgerButton');
    await expectTotal(page, 'Total 25');
    assert.equal(await total('splitTaxAmount').innerText(), '250.00');
    assert.equal(await total('splitExcludingTaxAmount').innerText(), '2,500.00');
    await page.fill('#sourceSearchInput', 'REFUND');
    await page.click('#queryLedgerButton');
    await expectTotal(page, 'Total 1 ·');
    assert.equal(await total('splitTaxAmount').innerText(), '-5.00');
    assert.equal(await total('splitExcludingTaxAmount').innerText(), '-50.00');
    await page.fill('#sourceSearchInput', 'MISSING');
    await page.click('#queryLedgerButton');
    await expectTotal(page, 'Total 2 ·');
    assert.match(await total('splitTaxAmount').innerText(), /^2\.00\s*已知合计 · 缺1条$/);
    assert.match(await total('splitExcludingTaxAmount').innerText(), /^—\s*缺2条$/);
    await missing('splitExcludingTaxAmount').hover();
    assert.equal(await list.inputValue(), 'MISSING\nNET-MISSING');
    await page.fill('#sourceSearchInput', 'NO-MATCH');
    await page.click('#queryLedgerButton');
    await expectTotal(page, 'Total 0 ·');
    assert.equal(await total('splitTaxAmount').innerText(), '0.00');
    assert.equal(await total('splitExcludingTaxAmount').innerText(), '0.00');

    const expenseRecord = (id, amount, customFields, invoices = [], attributed = amount) => ({
      sourceId: id, sourceCode: id, sourceType: 'OFFLINE_REIMBURSEMENT',
      fixedJson: JSON.stringify({ data: { expenses: [{
        id, total_amount: amount, cost_category: { code: 'OFFICE', name: '办公费' },
        cost_attributions: [{ type: 1, details: [{ amount: attributed }] }],
        cost_custom_fields: customFields, invoices
      }] } })
    });
    records.splice(0, records.length,
      expenseRecord('FULL', 3500, [], [{ tax_amount: 198.11, exclude_tax_amount: 3301.89 }]),
      expenseRecord('PARTIAL', 499, [], [{ total_amount: 540, used_amount: 499,
        tax_amount: 30.57, exclude_tax_amount: 509.43 }]),
      expenseRecord('TAX-ONLY', 20, [{ field_code: 'deductible_tax', detail: '0' }]),
      expenseRecord('NO-INVOICE', 770, []),
      expenseRecord('NEGATIVE', -10, [{ field_code: 'deductible_tax', detail: '-1.1' },
        { field_code: 'untaxed_amount', detail: '-8.9' }]),
      expenseRecord('CONFLICT', 147.27, [{ field_code: 'deductible_tax', detail: '0' },
        { field_code: 'untaxed_amount', detail: '330.35' }],
        [{ tax_amount: 10, exclude_tax_amount: 90 }], 330.35),
      expenseRecord('OFFICE', 118, [], [{ tax_amount: 6.68, exclude_tax_amount: 111.32 }])
    );
    await page.goto(baseUrl);
    await expectTotal(page, 'Total 7 ·');
    const row = (id) => page.locator('#sourceQueueBody tr').filter({ has: page.locator(`input[data-source-id="${id}"]`) });
    const cell = (id, key) => row(id).locator(`[data-column-key="${key}"]`);
    assert.match(await cell('PARTIAL', 'splitTaxAmount').innerText(), /^30\.57\s*发票金额$/);
    assert.match(await cell('PARTIAL', 'splitExcludingTaxAmount').innerText(), /^468\.43\s*已计算$/);
    assert.equal(await cell('TAX-ONLY', 'splitTaxAmount').innerText(), '0.00');
    assert.match(await cell('TAX-ONLY', 'splitExcludingTaxAmount').innerText(), /^20\.00\s*已计算$/);
    assert.match(await cell('NO-INVOICE', 'splitTaxAmount').innerText(), /^0\.00\s*默认零税额$/);
    assert.match(await cell('NO-INVOICE', 'splitExcludingTaxAmount').innerText(), /^770\.00\s*已计算$/);
    assert.equal(await cell('NEGATIVE', 'splitTaxAmount').innerText(), '-1.10');
    assert.equal(await cell('NEGATIVE', 'splitExcludingTaxAmount').innerText(), '-8.90');
    assert.equal(await cell('CONFLICT', 'totalAmount').innerText(), '147.27');
    assert.equal(await cell('CONFLICT', 'splitTaxAmount').innerText(), '0.00');
    assert.match(await cell('CONFLICT', 'splitExcludingTaxAmount').innerText(), /^147\.27\s*已计算$/);
    assert.match(await cell('OFFICE', 'splitTaxAmount').innerText(), /^6\.68\s*发票金额$/);
    assert.match(await cell('OFFICE', 'splitExcludingTaxAmount').innerText(), /^111\.32\s*发票金额$/);
    assert.equal(await total('totalAmount').innerText(), '5,044.27');
    assert.match(await total('splitTaxAmount').innerText(), /^234\.26\s*含发票金额3条$/);
    assert.match(await total('splitExcludingTaxAmount').innerText(), /^4,810\.01\s*含发票金额2条$/);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportButton')]);
    const csv = readFileSync(await download.path(), 'utf8');
    assert.match(csv, /CONFLICT.*"147\.27","0\.00","147\.27"/);
    assert.match(csv, /OFFICE.*"118\.00","6\.68","111\.32"/);
    assert.match(csv, /NO-INVOICE.*"770\.00","0\.00","770\.00"/);
    assert.equal(await missing('splitExcludingTaxAmount').count(), 0);
    await page.fill('#sourceSearchInput', 'PARTIAL');
    await page.click('#queryLedgerButton');
    await expectTotal(page, 'Total 1 ·');
    assert.match(await total('splitTaxAmount').innerText(), /^30\.57\s*含发票金额1条$/);
    assert.equal(await total('splitExcludingTaxAmount').innerText(), '468.43');
    assert.equal(await total('totalAmount').innerText(), '499.00');
    await page.fill('#sourceSearchInput', 'TAX-ONLY');
    await page.click('#queryLedgerButton');
    await expectTotal(page, 'Total 1 ·');
    assert.equal(await panel.isVisible(), false);
    assert.equal(await missing('splitTaxAmount').count(), 0);
    assert.equal(await missing('splitExcludingTaxAmount').count(), 0);

    // Invoice-only values and genuinely missing amounts must remain distinct.
    records.splice(0, records.length,
      expenseRecord('INVOICE-A', 118, [], [{ tax_amount: 6.68, exclude_tax_amount: 111.32 }]),
      expenseRecord('INVOICE-B', 154.74, [], [{ tax_amount: 6.44, exclude_tax_amount: 148.30 }]),
      expenseRecord('ABSENT', 70, [], [{ total_amount: 70 }]));
    await page.goto(baseUrl);
    await expectTotal(page, 'Total 3 ·');
    assert.match(await total('splitTaxAmount').innerText(), /^13\.12\s*已知合计 · 缺1条\s*含发票金额2条$/);
    assert.match(await total('splitExcludingTaxAmount').innerText(), /^259\.62\s*已知合计 · 缺1条\s*含发票金额2条$/);
    for (const key of ['splitTaxAmount', 'splitExcludingTaxAmount']) {
      await missing(key).hover();
      assert.equal(await list.inputValue(), 'ABSENT');
    }
    assert.equal(await total('invoiceTaxAmount').innerText(), '13.12');
    assert.equal(await total('invoiceExcludingTaxAmount').innerText(), '259.62');

    // Reconcile the two invoice rows against the original workbench totals.
    records[2] = expenseRecord('OTHER-EXPENSES', 161616.67, [
      { field_code: 'deductible_tax', detail: '1051.11' },
      { field_code: 'untaxed_amount', detail: '160565.56' }
    ]);
    await page.goto(baseUrl);
    await expectTotal(page, 'Total 3 ·');
    assert.match(await total('splitTaxAmount').innerText(), /^1,064\.23\s*含发票金额2条$/);
    assert.match(await total('splitExcludingTaxAmount').innerText(), /^160,825\.18\s*含发票金额2条$/);

    // A previously synchronized document can still have the old request total cached.
    const amounts = [219.90, 222.51, 310.32, 147.27, 15, 154.67];
    records.splice(0, records.length, {
      sourceId: 'SIX', sourceCode: 'SIX', sourceType: 'OFFLINE_REIMBURSEMENT',
      requestPaymentAmount: 1252.75, totalAmount: 1069.67, departmentAttributionAmount: 1252.75,
      fixedJson: JSON.stringify({ data: { expenses: amounts.map((amount, i) => ({
        id: 'FEE-' + i, total_amount: amount, cost_category: { code: 'TRAVEL' },
        cost_attributions: [{ type: 1, details: [{ amount: i === 3 ? 330.35 : amount }] }]
      })) } })
    });
    await page.goto(baseUrl);
    await expectTotal(page, 'Total 6 ·');
    assert.deepEqual(await columnTexts(page, 'requestPaymentAmount'), await columnTexts(page, 'totalAmount'));
    assert.equal(await total('requestPaymentAmount').innerText(), '1,069.67');
    const [sixDownload] = await Promise.all([page.waitForEvent('download'), page.click('#exportButton')]);
    const [header, ...lines] = readFileSync(await sixDownload.path(), 'utf8').trim().split('\n');
    const requestIndex = header.split('","').indexOf('申请退/付款金额');
    assert.ok(requestIndex > 0);
    assert.deepEqual(lines.map((line) => line.split('","')[requestIndex]).sort(),
      amounts.map((amount) => amount.toFixed(2)).sort());

    records.splice(0, records.length, expenseRecord('MISSING-GROSS', '', [], [], 330.35));
    await page.goto(baseUrl);
    await expectTotal(page, 'Total 1 ·');
    assert.equal(await cell('MISSING-GROSS', 'totalAmount').innerText(), '');
    assert.equal(await cell('MISSING-GROSS', 'requestPaymentAmount').innerText(), '');
    assert.match(await total('requestPaymentAmount').innerText(), /^—\s*缺1条$/);
    assert.match(await total('totalAmount').innerText(), /^—\s*缺1条$/);
    const [missingDownload] = await Promise.all([page.waitForEvent('download'), page.click('#exportButton')]);
    const missingCsv = readFileSync(await missingDownload.path(), 'utf8');
    assert.match(missingCsv, /MISSING-GROSS/);
    assert.doesNotMatch(missingCsv, /330\.35/);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    restoreEnv();
  }
});

test('workbench shows saved dates pending verification and retries the same ERP FID', async () => {
  const restoreEnv = forceMockExternalEnv();
  const diagnostic = { dropSubmissionDate: true, saveIds: [] };
  const restoreFetch = stubKingdeeFetch(new Set(), diagnostic);
  clearKingdeeEmployeeNumberCacheForTest();
  resetRepository();
  const { server, baseUrl } = await startTestServer();
  let browser;
  try {
    browser = await launchTestBrowser();
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(baseUrl);
    await page.click('#syncFenbeitongButton');
    await expectTotal(page, 'Total 201');
    await page.selectOption('#sourceTypeFilterSelect', 'OFFLINE_REIMBURSEMENT');
    await page.locator('input.row-checkbox').first().check();
    await page.click('#saveErpButton');
    await page.waitForFunction(() => document.querySelector('#resultSummary')?.textContent.includes('已保存ERP·待核对 1 张'));
    assert.match(await page.locator('#resultSummary').innerText(), /未保存 0 张/);
    await page.waitForFunction(() => document.querySelector('#sourceQueueBody')?.textContent.includes('已保存ERP·待核对'));
    const pending = (await fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/process`)).data[0];
    assert.equal(pending.erpVerificationPending, true);
    assert.equal(pending.lastErpRetryErrorCode, 'KINGDEE_SOURCE_DATES_MISMATCH');
    assert.ok(pending.erpVerificationMismatches.length > 0);
    diagnostic.dropSubmissionDate = false;
    await page.click('#retryFailedSaveButton');
    await page.waitForFunction(() => document.querySelector('#resultSummary')?.textContent.includes('已全部重试保存成功'));
    const confirmed = (await fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/process`)).data[0];
    assert.equal(confirmed.erpFid, pending.erpFid);
    assert.equal(confirmed.erpVerificationPending, false);
    assert.deepEqual(diagnostic.saveIds, [pending.erpFid, pending.erpFid]);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    restoreFetch();
    restoreEnv();
    clearKingdeeEmployeeNumberCacheForTest();
  }
});

test('a regenerated monthly bill pending verification can be inspected and updated once after reload', async () => {
  const restoreEnv = forceMockExternalEnv();
  const removed = new Set();
  const diagnostic = { saveIds: [], dropBusinessLine: true };
  const restoreFetch = stubKingdeeFetch(removed, diagnostic);
  clearKingdeeEmployeeNumberCacheForTest();
  resetRepository();
  const { server, baseUrl } = await startTestServer();
  let browser;
  try {
    const extra = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
    extra.data.order.order_id = extra.data.order.source_order_id = 'EXTRA-ORDER';
    saveSyncedDocument(extra, '', { sourceMode: 'mock', tenantKey: 'puhui' });
    browser = await launchTestBrowser();
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const selectMonthly = async () => {
      await page.selectOption('#sourceTypeFilterSelect', 'ONLINE_MONTHLY_BILL');
      await expectTotal(page, 'Total 2 ·');
      await page.check('#selectAllRowsCheckbox');
    };
    const waitForStatus = (status) => page.waitForFunction((expected) => {
      const cells = [...document.querySelectorAll('#sourceQueueBody [data-column-key="status"]')];
      return cells.length === 2 && cells.every((cell) => cell.textContent.trim() === expected);
    }, status);
    const update = page.locator('#resaveErpButton');
    await page.goto(baseUrl);
    for (let i = 0; i < 2; i += 1) {
      await page.click('#syncFenbeitongButton');
      await page.waitForSelector('#syncFenbeitongButton[aria-busy="false"]');
      await selectMonthly();
      assert.equal(await update.isDisabled(), true);
      await page.click('#generateVoucherButton');
      await waitForStatus('已生成');
      await page.click('#saveErpButton');
      await waitForStatus('已保存ERP·待核对');
      assert.equal(diagnostic.saveIds.length, i + 1);
      if (i === 0) removed.add(diagnostic.saveIds[0]);
    }
    const [deletedFid, pendingFid] = diagnostic.saveIds;
    assert.notEqual(pendingFid, deletedFid);
    await page.reload();
    await expectTotal(page, 'Total 202');
    await selectMonthly();
    await waitForStatus('已保存ERP·待核对');
    assert.equal(await update.isEnabled(), true);
    await page.click('#viewVoucherButton');
    const feedback = page.locator('#operationFeedbackMessage');
    await page.waitForFunction(() => document.querySelector('#operationFeedbackMessage')
      .textContent.includes('KINGDEE_BUSINESS_LINE_MISMATCH'));
    assert.match(await feedback.innerText(), /FEntity\[0\]\.F_ora_Text_83g/);
    assert.ok((await feedback.innerText()).includes(pendingFid));
    diagnostic.dropBusinessLine = false;
    const request = page.waitForRequest('**/api/fenbeitong-expense-reimbursement/save-erp');
    await update.click();
    assert.equal((await request).postDataJSON().forceRetry, true);
    await waitForStatus('已保存ERP');
    assert.match(await feedback.innerText(), /首次保存 0 张，更新 1 张/);
    assert.deepEqual(diagnostic.saveIds, [deletedFid, pendingFid, pendingFid]);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    restoreFetch();
    restoreEnv();
    clearKingdeeEmployeeNumberCacheForTest();
  }
});

test('rebuilt same-number bill retains its new FID when date verification fails', async () => {
  const restoreEnv = forceMockExternalEnv();
  const diagnostic = { saveIds: [] };
  const restoreFetch = stubKingdeeFetch(new Set(), diagnostic);
  clearKingdeeEmployeeNumberCacheForTest();
  resetRepository();
  const { server, baseUrl } = await startTestServer();
  try {
    const config = (await fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/config/mock-template`)).data;
    const record = saveSyncedDocument(JSON.parse(config.mockFixedJson), '', { sourceMode: 'mock', tenantKey: 'puhui' });
    const save = () => fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceId: record.sourceId, config, forceRetry: true })
    });
    const first = await save();
    assert.equal(first.success, true, JSON.stringify(first));
    diagnostic.rebuilt = { oldFid: first.data.erpFid, fid: '200099', number: first.data.erpNumber };
    diagnostic.dropSubmissionDate = true;
    const failed = await save();
    assert.equal(failed.error.code, 'KINGDEE_SOURCE_DATES_MISMATCH', JSON.stringify(failed));
    const pending = (await fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/process`)).data[0];
    assert.equal(pending.erpFid, '200099');
    assert.equal(pending.erpNumber, first.data.erpNumber);
    assert.equal(pending.erpVerificationPending, true);
    diagnostic.dropSubmissionDate = false;
    const retried = await save();
    assert.equal(retried.success, true, JSON.stringify(retried));
    assert.equal(retried.data.erpFid, '200099');
    assert.equal(retried.data.erpVerificationPending, false);
    assert.deepEqual(diagnostic.saveIds, [first.data.erpFid, '200099', '200099']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    restoreFetch();
    restoreEnv();
    clearKingdeeEmployeeNumberCacheForTest();
  }
});

test('two source orders grouped into one ERP bill share the save lock', async () => {
  const restoreEnv = forceMockExternalEnv();
  const diagnostic = { saveIds: [] };
  const restoreFetch = stubKingdeeFetch(new Set(), diagnostic);
  clearKingdeeEmployeeNumberCacheForTest();
  resetRepository();
  const { server, baseUrl } = await startTestServer();
  try {
    const records = [1, 2].map((index) => {
      const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
      source.data.order.order_id = `GROUP-ORDER-${index}`;
      source.data.order.source_order_id = `GROUP-ORDER-${index}`;
      return saveSyncedDocument(source, '', { sourceMode: 'mock', tenantKey: 'puhui' });
    });
    const config = (await fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/config/mock-template`)).data;
    const results = await Promise.all(records.map((record) => fetchJson(
      `${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId: record.sourceId, config })
      }
    )));
    assert.ok(results.every((result) => result.success), JSON.stringify(results));
    assert.equal(results[0].data.erpFid, results[1].data.erpFid);
    assert.equal(diagnostic.saveIds.length, 1);
    assert.deepEqual(results[0].data.sourceIds.sort(), records.map((record) => record.sourceId).sort());
  } finally {
    await new Promise((resolve) => server.close(resolve));
    restoreFetch();
    restoreEnv();
    clearKingdeeEmployeeNumberCacheForTest();
  }
});

test('missing employees are rejected before any ERP save, including legacy non-X codes', async () => {
  const restoreEnv = forceMockExternalEnv();
  const diagnostic = { missingEmployees: true, saveIds: [] };
  const restoreFetch = stubKingdeeFetch(new Set(), diagnostic);
  clearKingdeeEmployeeNumberCacheForTest();
  resetRepository();
  const { server, baseUrl } = await startTestServer();
  try {
    const config = (await fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/config/mock-template`)).data;
    for (const code of ['PH022', 'X007']) {
      const source = JSON.parse(config.mockFixedJson);
      source.data.reimb_id = `MISSING-${code}`;
      source.data.reimb_code = `MISSING-${code}`;
      source.data.user.code = code;
      const record = saveSyncedDocument(source, '', { sourceMode: 'mock', tenantKey: 'puhui' });
      const result = await fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId: record.sourceId, config })
      });
      assert.equal(result.success, false);
      assert.equal(result.error.code, 'KINGDEE_EMPLOYEE_MAPPING_MISSING');
    }
    assert.deepEqual(diagnostic.saveIds, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    restoreFetch();
    restoreEnv();
    clearKingdeeEmployeeNumberCacheForTest();
  }
});

test('a failed grouped save releases its queue so the next source order can finish', async () => {
  const restoreEnv = forceMockExternalEnv();
  const diagnostic = { rejectNextSave: true, saveIds: [] };
  const restoreFetch = stubKingdeeFetch(new Set(), diagnostic);
  clearKingdeeEmployeeNumberCacheForTest();
  resetRepository();
  const { server, baseUrl } = await startTestServer();
  try {
    const records = [1, 2].map((index) => {
      const source = JSON.parse(readFileSync('mock-data/fenbeitong-online-bill-valid.json', 'utf8'));
      source.data.order.order_id = `RETRY-GROUP-${index}`;
      source.data.order.source_order_id = `RETRY-GROUP-${index}`;
      return saveSyncedDocument(source, '', { sourceMode: 'mock', tenantKey: 'puhui' });
    });
    const config = (await fetchJson(`${baseUrl}/api/fenbeitong-expense-reimbursement/config/mock-template`)).data;
    const results = await Promise.all(records.map((record) => fetchJson(
      `${baseUrl}/api/fenbeitong-expense-reimbursement/save-erp`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId: record.sourceId, config })
      }
    )));
    assert.equal(results[0].success, false);
    assert.equal(results[0].error.code, 'KINGDEE_SAVE_FAILED');
    assert.equal(results[1].success, true, JSON.stringify(results[1]));
    assert.equal(diagnostic.saveIds.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    restoreFetch();
    restoreEnv();
    clearKingdeeEmployeeNumberCacheForTest();
  }
});

test('log exports include every filtered page from one snapshot and work offline without network access', async () => {
  const restoreEnv = forceMockExternalEnv();
  resetRepository();
  archiveOperations(process.env.APP_DATA_DIR, Array.from({ length: 203 }, (_, i) => ({
    id: 'log-' + i, createdAt: '2026-12-23T01:00:00Z', action: 'ERP_SAVE_VERIFY',
    status: i < 201 ? 'FAILED' : 'SUCCESS',
    detail: { erpNumber: '00138085-' + i, message: '</script><img src=x onerror=alert(1)>', mismatches: [{ expected: -16, actual: 16 }] }
  })));
  const { server, baseUrl } = await startTestServer();
  let browser;
  try {
    browser = await launchTestBrowser();
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(baseUrl + '/logs.html');
    await page.getByText('匹配 203 条', { exact: false }).waitFor();
    await page.selectOption('#logStatusSelect', 'FAILED');
    await page.fill('#logQueryInput', '00138085');
    await page.click('#queryLogsButton');
    await page.getByText('匹配 201 条', { exact: false }).waitFor();
    recordOperation('ERP_SAVE_VERIFY', 'FAILED', { erpNumber: '00138085-later' });
    await page.click('#nextLogs');
    await page.getByText('第 2 / 2 页').waitFor();
    assert.equal(await page.locator('#logTableBody tr').count(), 1);
    const download = async (button) => {
      const pending = page.waitForEvent('download');
      await page.click(button);
      return pending;
    };
    const json = JSON.parse(readFileSync(await (await download('#exportLogJson')).path(), 'utf8'));
    assert.equal(json.total, 201);
    assert.equal(json.failed, 201);
    assert.equal(new Set(json.logs.map(log => log.id)).size, 201);
    assert.equal(json.logs[0].id, 'log-200');
    assert.equal(json.logs.at(-1).id, 'log-0');
    const html = await download('#exportLogHtml');
    const file = process.env.APP_DATA_DIR + '/offline-test.html';
    await html.saveAs(file);
    await page.route('**/api/operations/logs?*', route => route.fulfill({
      json: { success: true, data: json.logs.slice(0, 200) }
    }));
    await page.fill('#logQueryInput', '00138085-200');
    await page.click('#queryLogsButton');
    await page.getByText('旧版服务仅提供最近 200 条 · 匹配 1 条', { exact: false }).waitFor();
    const recent = JSON.parse(readFileSync(await (await download('#exportLogJson')).path(), 'utf8'));
    assert.equal(recent.recentOnly, true);
    assert.equal(recent.logs[0].id, 'log-200');
    await page.context().setOffline(true);
    await page.goto(pathToFileURL(file).href);
    await page.getByText('201 条 · 1/3').waitFor();
    await page.fill('#keyword', '00138085-0');
    assert.equal(await page.locator('article').count(), 1);
    assert.equal(await page.locator('img').count(), 0);
    await page.click('summary');
    assert.match(await page.innerText('pre'), /"expected": -16/);
    await page.click('#reset');
    await page.click('#next');
    assert.equal(await page.innerText('#count'), '201 条 · 2/3');
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    restoreEnv();
  }
});

async function launchTestBrowser() {
  try {
    return await chromium.launch();
  } catch (error) {
    if (!/Executable doesn't exist/.test(String(error?.message || error))) {
      throw error;
    }
    return chromium.launch({ channel: 'chrome' });
  }
}

async function expectTotal(page, text) {
  await page.waitForFunction((expected) => document.querySelector('#paginationSummary')?.textContent?.startsWith(expected), text);
}

async function waitForTotalNot(page, total) {
  await page.waitForFunction((value) => {
    const text = document.querySelector('#paginationSummary')?.textContent || '';
    const match = text.match(/Total (\d+)/);
    return match && Number(match[1]) !== value;
  }, total);
  return parseTotal(await page.locator('#paginationSummary').innerText());
}

async function waitForTotalValue(page, total) {
  await expectTotal(page, `Total ${total}`);
  return total;
}

async function clearCheckedRows(page) {
  while (await page.locator('input.row-checkbox:checked').count() > 0) {
    await page.locator('input.row-checkbox:checked').first().click();
  }
}

async function rowCount(page) {
  return page.locator('#sourceQueueBody tr').count();
}

async function firstCellText(page, key) {
  return page.locator(`#sourceQueueBody tr:first-child td[data-column-key="${key}"]`).innerText();
}

async function columnTexts(page, key) {
  return page.locator(`#sourceQueueBody td[data-column-key="${key}"]`).evaluateAll((cells) =>
    cells.map((cell) => cell.textContent.trim())
  );
}

async function amountValues(page) {
  const values = await columnTexts(page, 'totalAmount');
  return values.map((value) => Number(value.replace(/,/g, '')));
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  return response.json();
}

async function waitForApiCondition(url, predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let lastBody = null;
  while (Date.now() < deadline) {
    lastBody = await fetchJson(url);
    if (predicate(lastBody)) {
      return lastBody;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for API condition at ${url}; last body: ${JSON.stringify(lastBody)}`);
}

function parseTotal(text) {
  const match = text.match(/Total (\d+)/);
  return match ? Number(match[1]) : 0;
}

function assertSorted(values, direction) {
  const expected = [...values].sort((a, b) => a.localeCompare(b));
  if (direction === 'desc') {
    expected.reverse();
  }
  assert.deepEqual(values, expected);
}

function assertNumberSorted(values, direction) {
  const expected = [...values].sort((a, b) => a - b);
  if (direction === 'desc') {
    expected.reverse();
  }
  assert.deepEqual(values, expected);
}

function forceMockExternalEnv() {
  const previous = {
    APP_DATA_DIR: process.env.APP_DATA_DIR,
    FENBEITONG_MODE: process.env.FENBEITONG_MODE,
    KINGDEE_MODE: process.env.KINGDEE_MODE,
    KINGDEE_BASE_URL: process.env.KINGDEE_BASE_URL,
    KINGDEE_ACCT_ID: process.env.KINGDEE_ACCT_ID,
    KINGDEE_USERNAME: process.env.KINGDEE_USERNAME,
    KINGDEE_PASSWORD: process.env.KINGDEE_PASSWORD,
    KINGDEE_ACCOUNT_JIAZEYU_ENABLED: process.env.KINGDEE_ACCOUNT_JIAZEYU_ENABLED,
    KINGDEE_ACCOUNT_JIAZEYU_ACCT_ID: process.env.KINGDEE_ACCOUNT_JIAZEYU_ACCT_ID,
    KINGDEE_ACCOUNT_JIAZEYU_USERNAME: process.env.KINGDEE_ACCOUNT_JIAZEYU_USERNAME,
    KINGDEE_ACCOUNT_JIAZEYU_PASSWORD: process.env.KINGDEE_ACCOUNT_JIAZEYU_PASSWORD
  };
  process.env.APP_DATA_DIR = 'runtime-data/e2e-ui-toolbar';
  process.env.FENBEITONG_MODE = 'mock';
  process.env.KINGDEE_MODE = 'real';
  process.env.KINGDEE_BASE_URL = 'http://kingdee.test';
  process.env.KINGDEE_ACCT_ID = '6977227150362f';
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

function stubKingdeeFetch(removedErpIds, diagnostic = {}) {
  const previousFetch = globalThis.fetch;
  let nextId = 100033;
  const savedModels = new Map();
  globalThis.fetch = async (url, options = {}) => {
    const text = String(url);
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.AuthService.ValidateUser.common.kdsvc')) {
      assert.match(String(options.body), /acctID=6977227150362f/);
      assert.match(String(options.body), /username=test-user/);
      return new Response(JSON.stringify({ LoginResultType: 1 }), {
        status: 200,
        headers: { 'Set-Cookie': 'kdservice-sessionid=e2eui123; Path=/K3Cloud' }
      });
    }
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.SwitchOrg.common.kdsvc')) {
      assert.equal(options.headers.Cookie, 'kdservice-sessionid=e2eui123');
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
          Key: 'FTaxSubmitAmt', FieldType: 106, Name: '费用金额'
        }, {
          Key: 'FLOCNOTAXAMOUNT', FieldType: 106, Name: '不含税金额本位币'
        }] }] }
      } }), { headers: { 'Content-Type': 'application/json' } });
    }
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.ExecuteBillQuery.common.kdsvc')) {
      const query = JSON.parse(JSON.parse(String(options.body)).data);
      if (query.FormId === 'BD_Empinfo') {
        if (diagnostic.missingEmployees) return Response.json([]);
        return Response.json([[5093315, 'PH022', query.FilterString?.[0]?.Value, '886']]);
      }
      if (query.FormId === 'BD_Department') {
        return Response.json([[6001, 'BM000006', query.FilterString?.[0]?.Value || '销售部', '886']]);
      }
      if (query.FormId === 'FIN_OTHERS') {
        return Response.json([[10, 'CONTACT-01', '北京分贝通科技有限公司', '886']]);
      }
      assert.equal(query.FormId, 'ER_ExpReimbursement');
      if (diagnostic.rebuilt && Array.isArray(query.FilterString)
        && query.FilterString[0]?.Value === diagnostic.rebuilt.number) {
        return Response.json([[diagnostic.rebuilt.fid, diagnostic.rebuilt.number]]);
      }
      if (typeof query.FilterString === 'string' && query.FilterString.startsWith('FID in (')) {
        const fids = query.FilterString.slice(8, -1).split(',');
        return Response.json(fids.filter(id => savedModels.has(id) && !removedErpIds.has(id)).map(id => [id, id]));
      }
      return Response.json([]);
    }
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.Save.common.kdsvc')) {
      assert.equal(options.headers.Cookie, 'kdservice-sessionid=e2eui123');
      const body = JSON.parse(String(options.body));
      assert.equal(body.formid, 'ER_ExpReimbursement');
      const payload = JSON.parse(body.data);
      assert.equal(payload.Model.FOrgID.FNumber, '886');
      assert.ok(payload.Model.FEntity.length >= 2);
      assert.ok(payload.Model.FEntity.every((entry) => !Object.hasOwn(entry, 'F_ora_Decimal_qtr')));
      if (diagnostic.rebuilt && String(payload.Model.FID) === diagnostic.rebuilt.oldFid) {
        return Response.json({ Result: { ResponseStatus: { IsSuccess: false,
          Errors: [{ Message: '数据在系统中不存在，可能已经被删除 [TableName=t_ER_ExpenseReimb]' }] } } });
      }
      if (diagnostic.rejectNextSave) {
        diagnostic.rejectNextSave = false;
        return Response.json({ Result: { ResponseStatus: { IsSuccess: false,
          Errors: [{ Message: '测试保存失败' }] } } });
      }
      const currentId = payload.Model.FID ? String(payload.Model.FID) : String(nextId++);
      diagnostic.saveIds?.push(currentId);
      savedModels.set(currentId, payload.Model);
      return new Response(JSON.stringify({
        Result: {
          Id: currentId,
          Number: diagnostic.rebuilt?.fid === currentId ? diagnostic.rebuilt.number : currentId,
          ResponseStatus: { IsSuccess: true, Errors: [] }
        }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (text.endsWith('/Kingdee.BOS.WebApi.ServicesStub.DynamicFormService.View.common.kdsvc')) {
      const body = JSON.parse(String(options.body));
      if (body.formid === 'BD_Empinfo') {
        return Response.json({ Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: { EmpinfoBank: [{ OpenBankName: '测试银行', BankHolder: '测试员工', BankCode: '6222000000000000' }] }
        } });
      }
      assert.equal(body.formid, 'ER_ExpReimbursement');
      const id = JSON.parse(body.data).Id;
      if (removedErpIds.has(String(id))) {
        return Response.json({ Result: { ResponseStatus: { IsSuccess: false,
          Errors: [{ Message: '数据在系统中不存在，可能已经被删除 [TableName=t_ER_ExpenseReimb]' }] } } });
      }
      const model = savedModels.get(String(id));
      return new Response(JSON.stringify({
        Result: {
          ResponseStatus: { IsSuccess: true, Errors: [] },
          Result: {
            FID: id,
            FBillNo: diagnostic.rebuilt?.fid === String(id) ? diagnostic.rebuilt.number : id,
            FOrgID: model.FOrgID,
            FProposerID: model.FProposerID,
            FRequestDeptID: model.FRequestDeptID,
            FBillTypeID: model.FBillTypeID,
            FExpAmountSum: model.FExpAmountSum,
            Date: model.FDate,
            F_ora_Text_qtr: model.F_ora_Text_qtr,
            FRequestType: model.FRequestType,
            FRealPay: model.FRealPay,
            CONTACTUNITTYPE: model.FCONTACTUNITTYPE,
            CONTACTUNIT: { Number: model.FCONTACTUNIT?.FNumber,
              Name: model.FCONTACTUNITTYPE === 'FIN_OTHERS' ? '北京分贝通科技有限公司' : '测试员工' },
            BankBranchT: model.FBankBranchT,
            BankAccountNameT: model.FBankAccountNameT,
            BankAccountT: model.FBankAccountT,
            ER_ExpenseReimbEntry: model.FEntity.map((entry) => ({
              ...entry,
              F_ora_Date_83g: diagnostic.dropSubmissionDate ? null : entry.F_ora_Date_83g,
              F_ora_Text_83g: diagnostic.dropBusinessLine ? null : entry.F_ora_Text_83g,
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
  return () => {
    globalThis.fetch = previousFetch;
  };
}
