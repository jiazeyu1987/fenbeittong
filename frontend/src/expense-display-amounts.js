// Shared by the offline ledger, CSV export and Kingdee mapping.
export function expenseSourceAmounts(expense) {
  const fields = Array.isArray(expense?.cost_custom_fields) ? expense.cost_custom_fields : [];
  const tax = customValue(fields, 'deductible_tax', ['可抵扣税额', '税额']);
  const net = customValue(fields, 'untaxed_amount', ['未税金额', '不含税金额']);
  return {
    taxAmount: sourceAmount(tax),
    excludingTaxAmount: sourceAmount(net),
    bothBlank: [tax, net].every((v) => v == null || (typeof v === 'string' && !v.trim()))
  };
}

export function expenseDisplayAmounts(expense, direct = expenseSourceAmounts(expense)) {
  const amount = sourceAmount(expense?.total_amount);
  // Only default a wholly absent split on an expense with no linked invoices.
  // An incomplete invoice or a partial expense split still needs review.
  if (amount !== null && direct.bothBlank
    && (expense?.invoices == null || (Array.isArray(expense.invoices) && expense.invoices.length === 0))
    && !(Array.isArray(expense?.cost_custom_fields) && expense.cost_custom_fields.some(
      (field) => field?.field_code === 'invoice_info' && field.detail?.invoiceList?.length
    ))) {
    return {
      taxAmount: 0, excludingTaxAmount: amount,
      taxSource: 'default', excludingTaxSource: 'calculated', resolved: true
    };
  }
  const invoices = (Array.isArray(expense?.invoices) ? expense.invoices : [])
    .filter((invoice) => sourceAmount(invoice?.used_amount ?? invoice?.standard_trade_amt) !== 0);
  const taxAmount = direct.taxAmount ?? invoiceSum(invoices, 'tax_amount');
  let excludingTaxAmount = direct.excludingTaxAmount ?? invoiceSum(invoices, 'exclude_tax_amount');
  const taxSource = direct.taxAmount !== null ? 'expense' : taxAmount !== null ? 'invoice' : '';
  let excludingTaxSource = direct.excludingTaxAmount !== null ? 'expense' : excludingTaxAmount !== null ? 'invoice' : '';

  // Use cents to avoid rounding a valid pair into a spurious adjustment.
  if (amount !== null && taxAmount !== null) {
    const net = (Math.round(amount * 100) - Math.round(taxAmount * 100)) / 100;
    if (excludingTaxAmount !== net) {
      excludingTaxAmount = net;
      excludingTaxSource = 'calculated';
    }
  }
  return {
    taxAmount, excludingTaxAmount, taxSource, excludingTaxSource,
    resolved: taxAmount !== null && excludingTaxAmount !== null
  };
}

function invoiceSum(invoices, key) {
  if (!invoices.length) return null;
  let cents = 0;
  for (const invoice of invoices) {
    const value = sourceAmount(invoice?.[key]);
    if (value === null) return null;
    cents += Math.round(value * 100);
  }
  return cents / 100;
}

function customValue(fields, code, titles) {
  const field = fields.find((item) => String(item?.field_code || '').trim() === code)
    ?? fields.find((item) => titles.includes(String(item?.title || item?.name || '').trim()));
  return field?.detail;
}

export function sourceAmount(value) {
  if (!['string', 'number'].includes(typeof value) || String(value).trim() === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}
