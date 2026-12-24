import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expenseDisplayAmounts, sourceAmount } from '../src/expense-display-amounts.js';

test('zero expense tax takes priority, net is corrected to match gross', () => {
  const expense = {
    total_amount: 100,
    cost_custom_fields: [
      { field_code: 'deductible_tax', detail: '0.00' },
      { field_code: 'untaxed_amount', detail: '-90.00' }
    ],
    invoices: [{ tax_amount: 10, exclude_tax_amount: 90 }]
  };
  assert.deepEqual(expenseDisplayAmounts(expense), {
    taxAmount: 0, excludingTaxAmount: 100,
    taxSource: 'expense', excludingTaxSource: 'calculated', resolved: true
  });
});

test('partial invoice use preserves tax and corrects net', () => {
  assert.deepEqual(expenseDisplayAmounts({
    total_amount: 499,
    invoices: [{ total_amount: 540, used_amount: 499, tax_amount: 30.57,
      exclude_tax_amount: 509.43, deductible_tax: 0 }]
  }), {
    taxAmount: 30.57, excludingTaxAmount: 468.43,
    taxSource: 'invoice', excludingTaxSource: 'calculated', resolved: true
  });
});

test('only derive the net when gross and tax are known', () => {
  assert.deepEqual(expenseDisplayAmounts({
    total_amount: 100,
    cost_custom_fields: [{ title: '税额', detail: '0' }]
  }), {
    taxAmount: 0, excludingTaxAmount: 100,
    taxSource: 'expense', excludingTaxSource: 'calculated', resolved: true
  });
  assert.deepEqual(expenseDisplayAmounts({
    total_amount: 100, invoices: [{ tax_amount: 10 }]
  }), {
    taxAmount: 10, excludingTaxAmount: 90,
    taxSource: 'invoice', excludingTaxSource: 'calculated', resolved: true
  });
});

test('default zero tax only for invoice-free expenses with both split fields absent', () => {
  for (const expense of [{ total_amount: 770 }, { total_amount: 672, invoices: [] }]) {
    assert.deepEqual(expenseDisplayAmounts(expense), {
      taxAmount: 0, excludingTaxAmount: expense.total_amount,
      taxSource: 'default', excludingTaxSource: 'calculated', resolved: true
    });
  }
  for (const expense of [
    { total_amount: '', invoices: [] },
    { total_amount: 770, cost_custom_fields: [{ field_code: 'deductible_tax', detail: 'invalid' }] },
    { total_amount: 770, cost_custom_fields: [{ field_code: 'invoice_info', detail: { invoiceList: [{}] } }] },
    { total_amount: 770, invoices: [{ total_amount: 770 }] },
    { total_amount: 770, cost_custom_fields: [{ field_code: 'untaxed_amount', detail: '750' }] }
  ]) {
    assert.equal(expenseDisplayAmounts(expense).resolved, false);
  }
});

test('multiple invoices sum exact returned fields independently, never missing values', () => {
  const expense = { invoices: [
    { tax_amount: 1.07, exclude_tax_amount: 106.93 },
    { tax_amount: 5.37, exclude_tax_amount: 41.37 }
  ] };
  assert.equal(expenseDisplayAmounts(expense).taxAmount, 6.44);
  assert.equal(expenseDisplayAmounts(expense).excludingTaxAmount, 148.3);
  delete expense.invoices[1].exclude_tax_amount;
  const display = expenseDisplayAmounts(expense);
  assert.equal(display.taxAmount, 6.44);
  assert.equal(display.excludingTaxAmount, null);
});

test('source amount parsing preserves blanks instead of coercing them to zero', () => {
  for (const value of [null, undefined, '', '  ', 'invalid', false, [], {}, Infinity]) {
    assert.equal(sourceAmount(value), null);
  }
  assert.equal(sourceAmount('0.00'), 0);
  assert.equal(sourceAmount('-1.02'), -1.02);
});
