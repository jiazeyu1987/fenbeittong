import { dependencyError } from './errors.js';

export function resolveSubmissionDateField(body) {
  const status = body?.Result?.ResponseStatus;
  if (!status?.IsSuccess) {
    throw dependencyError('KINGDEE_SUBMISSION_DATE_METADATA_FAILED', '无法读取目标金蝶账套的提交日期字段，已停止保存。');
  }
  const fields = (body.Result.NeedReturnData?.Entrys || []).flatMap((entity) =>
    (entity.Fields || []).filter((field) => {
      const names = Array.isArray(field.Name) ? field.Name.map((item) => item.Value) : [field.Name];
      return names.includes('提交日期');
    }).map((field) => ({ ...field, EntityKey: field.EntityKey || entity.Key })));
  if (fields.length !== 1) {
    throw dependencyError('KINGDEE_SUBMISSION_DATE_FIELD_INVALID',
      `目标金蝶账套找到 ${fields.length} 个“提交日期”字段，无法唯一确定写入位置，已停止保存。`);
  }
  const field = fields[0];
  if (!['FBillHead', 'FEntity'].includes(field.EntityKey)
    || Number(field.FieldType) !== 61 || !field.Key || !field.PropertyName || field.Key === 'FDate'
    || field.IsNewLock === true || field.IsEditLock === true) {
    throw dependencyError('KINGDEE_SUBMISSION_DATE_FIELD_INVALID',
      '目标金蝶账套的提交日期字段不是可写的单据头或报销明细日期字段，已停止保存。');
  }
  return { key: field.Key, property: field.PropertyName, entity: field.EntityKey };
}

export function applySubmissionDateField(payload, field) {
  const model = payload.Model;
  const dates = [model.F_ora_Date_83g, model[field.key],
    ...(model.FEntity || []).flatMap((entry) => [entry.F_ora_Date_83g, entry[field.key]])]
    .filter((date) => date !== undefined && date !== null && date !== '');
  const distinct = [...new Set(dates.map((date) => String(date).slice(0, 10)))];
  if (distinct.length > 1) {
    throw dependencyError('KINGDEE_SUBMISSION_DATE_CONFLICT', '同一费用报销单存在多个提交日期，已停止保存。');
  }
  if (!distinct.length) return payload;
  const next = structuredClone(payload);
  delete next.Model.F_ora_Date_83g;
  delete next.Model[field.key];
  for (const entry of next.Model.FEntity || []) {
    delete entry.F_ora_Date_83g;
    delete entry[field.key];
    if (field.entity === 'FEntity') entry[field.key] = distinct[0];
  }
  if (field.entity === 'FBillHead') next.Model[field.key] = distinct[0];
  return next;
}

export function sourceDateMismatches(payload, viewBody, field) {
  const expected = payload.Model || {};
  const actual = viewBody?.Result?.Result || {};
  const mismatches = [];
  const check = (path, label, sent, received) => {
    if (sent && String(sent).slice(0, 10) !== String(received || '').slice(0, 10)) {
      mismatches.push({ field: path, label, expected: sent, actual: received || '' });
    }
  };
  check('FDate', '申请日期（终审日期）', expected.FDate, actual.Date ?? actual.FDate);
  if (field?.entity === 'FBillHead') {
    check(field.key, '提交日期', expected[field.key], actual[field.property] ?? actual[field.key]);
  } else if (field) {
    const actualEntries = actual.ER_ExpenseReimbEntry || actual.FEntity || [];
    (expected.FEntity || []).forEach((entry, index) => check(
      `FEntity[${index}].${field.key}`, `第${index + 1}条明细提交日期`,
      entry[field.key], actualEntries[index]?.[field.property] ?? actualEntries[index]?.[field.key]
    ));
  }
  return mismatches;
}
