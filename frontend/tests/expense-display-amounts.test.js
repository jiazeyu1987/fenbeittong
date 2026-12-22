import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expenseDisplayAmounts, sourceAmount } from '../src/expense-display-amounts.js';

test('source expense values retain zero, signs and a mismatching reimbursement total', () => {
  const expense = {
    total_amount: 100,
    cost_custom_fields: [
      { field_code: 'deductible_tax', detail: '0.00' },
      { field_code: 'untaxed_amount', detail: '-90.00' }
    ],
    invoices: [{ tax_amount: 10, exclude_tax_amount: 90 }]
  };
  assert.deepEqual(expenseDisplayAmounts(expense), {
    taxAmount: 0, excludingTaxAmount: -90,
    taxSource: 'expense', excludingTaxSource: 'expense', resolved: true
  });
});

test('partial invoice use displays its exact returned amounts without proration', () => {
  assert.deepEqual(expenseDisplayAmounts({
    total_amount: 499,
    invoices: [{ total_amount: 540, used_amount: 499, tax_amount: 30.57,
      exclude_tax_amount: 509.43, deductible_tax: 0 }]
  }), {
    taxAmount: 30.57, excludingTaxAmount: 509.43,
    taxSource: 'invoice', excludingTaxSource: 'invoice', resolved: true
  });
});

test('missing amounts do not hide the partner field or become zero or gross minus tax', () => {
  assert.deepEqual(expenseDisplayAmounts({
    total_amount: 100,
    cost_custom_fields: [{ title: '税额', detail: '0' }]
  }), {
    taxAmount: 0, excludingTaxAmount: null,
    taxSource: 'expense', excludingTaxSource: '', resolved: false
  });
  assert.deepEqual(expenseDisplayAmounts({ total_amount: 770 }), {
    taxAmount: null, excludingTaxAmount: null,
    taxSource: '', excludingTaxSource: '', resolved: false
  });
  assert.deepEqual(expenseDisplayAmounts({
    total_amount: 100, invoices: [{ tax_amount: 10 }]
  }), {
    taxAmount: 10, excludingTaxAmount: null,
    taxSource: 'invoice', excludingTaxSource: '', resolved: false
  });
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
