import { dependencyError } from './errors.js';

export const LOCAL_UNTAXED_FIELD = Object.freeze({
  key: 'F_ora_Decimal_qtr', property: 'F_ora_Decimal_qtr'
});

// Only form metadata can establish that an account has no custom net column.
// A missing value in View is still a verification failure for any mapped column.
export function resolveUntaxedAmountField(body) {
  const fields = (body?.Result?.NeedReturnData?.Entrys || []).flatMap((entity) =>
    (entity.Fields || []).filter((field) => (field.EntityKey || entity.Key) === 'FEntity'));
  const matches = fields.filter((field) => {
    const names = Array.isArray(field.Name) ? field.Name.map((item) => item.Value) : [field.Name];
    return names.some((name) => String(name || '').trim() === '不含税金额');
  });
  const hasStandardAmounts = ['FTaxSubmitAmt', 'FLOCNOTAXAMOUNT'].every((key) =>
    fields.some((field) => field.Key === key && Number(field.FieldType) === 106));
  if (body?.Result?.ResponseStatus?.IsSuccess && !matches.length && hasStandardAmounts
    && !fields.some((field) => field.Key === LOCAL_UNTAXED_FIELD.key)) return null;
  const [field] = matches;
  if (!body?.Result?.ResponseStatus?.IsSuccess || matches.length !== 1
    || Number(field.FieldType) !== 106 || !/^F_\w+$/.test(field.Key)
    || !/^[A-Za-z]\w*$/.test(field.PropertyName || '') || field.IsNewLock === true || field.IsEditLock === true
    || ['TaxSubmitAmt', 'LOCNOTAXAMOUNT', 'FTaxSubmitAmt', 'FLOCNOTAXAMOUNT'].includes(field.PropertyName)) {
    throw dependencyError('KINGDEE_UNTAXED_FIELD_INVALID',
      '无法确定目标金蝶账套报销明细的可写“不含税金额”字段，请核对表单配置。已停止保存。');
  }
  return { key: field.Key, property: field.PropertyName };
}

export function applyUntaxedAmountField(payload, field = LOCAL_UNTAXED_FIELD) {
  const local = LOCAL_UNTAXED_FIELD.key;
  if (field?.key === local || !payload.Model.FEntity?.some((row) => Object.hasOwn(row, local))) return payload;
  const mapped = structuredClone(payload);
  for (const entry of mapped.Model.FEntity) {
    if (!Object.hasOwn(entry, local)) continue;
    if (field && Object.hasOwn(entry, field.key)) {
      throw dependencyError('KINGDEE_UNTAXED_FIELD_INVALID', '不含税金额字段与其他报销明细字段冲突，已停止保存。');
    }
    if (field) entry[field.key] = entry[local];
    delete entry[local];
  }
  return mapped;
}
