import { summarizeExpenseInvoices } from './invoice-fields.js';

// Display the source values independently. A missing partner or a difference
// from the reimbursement amount must not hide or recalculate a returned value.
export function expenseDisplayAmounts(expense) {
  const fields = Array.isArray(expense?.cost_custom_fields) ? expense.cost_custom_fields : [];
  const invoices = summarizeExpenseInvoices(expense);
  const tax = customAmount(fields, ['deductible_tax'], ['可抵扣税额', '税额']);
  const untaxed = customAmount(fields, ['untaxed_amount'], ['未税金额', '不含税金额']);
  const taxAmount = tax ?? invoices.invoiceTaxAmount;
  const excludingTaxAmount = untaxed ?? invoices.invoiceExcludingTaxAmount;
  return {
    taxAmount,
    excludingTaxAmount,
    taxSource: tax !== null ? 'expense' : taxAmount !== null ? 'invoice' : '',
    excludingTaxSource: untaxed !== null ? 'expense' : excludingTaxAmount !== null ? 'invoice' : '',
    resolved: taxAmount !== null && excludingTaxAmount !== null
  };
}

function customAmount(fields, codes, titles) {
  const field = fields.find((item) => codes.includes(String(item?.field_code || '').trim())
    || titles.includes(String(item?.title || item?.name || '').trim()));
  return sourceAmount(field?.detail);
}

export function sourceAmount(value) {
  if (!['string', 'number'].includes(typeof value) || String(value).trim() === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}
