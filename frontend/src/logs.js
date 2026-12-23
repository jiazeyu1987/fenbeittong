import { api } from './api.js?v=20261223-log-history';
import { makeLogFile } from './log-export.js';

const byId = (id) => document.getElementById(id);
const queryInput = byId('logQueryInput');
const statusSelect = byId('logStatusSelect');
const actionSelect = byId('logActionSelect');
const startDate = byId('logStartDate');
const endDate = byId('logEndDate');
const tableBody = byId('logTableBody');
const summary = byId('logQuerySummary');
const feedback = byId('logFeedback');
const controls = document.querySelectorAll('.log-center-shell :is(input, select, button)');
let first;
let current;
let filters;
let cursors = [];
let busy = false;

byId('queryLogsButton').onclick = byId('refreshLogCenterButton').onclick = () => run(() => query());
byId('resetLogsButton').onclick = () => {
  for (const input of [queryInput, statusSelect, actionSelect, startDate, endDate]) input.value = '';
  run(() => query());
};
queryInput.onkeydown = (event) => {
  if (event.key === 'Enter') run(() => query());
};
byId('previousLogs').onclick = () => run(() => showPage(cursors.slice(0, -1)));
byId('nextLogs').onclick = () => run(() => showPage([...cursors, current.next]));
byId('exportLogJson').onclick = () => run(() => exportLogs('json'));
byId('exportLogHtml').onclick = () => run(() => exportLogs('html'));

async function run(task) {
  if (busy) return;
  busy = true;
  controls.forEach((control) => { control.disabled = true; });
  feedback.classList.remove('log-error');
  feedback.textContent = '正在读取日志…';
  try {
    await task();
  } catch (error) {
    feedback.classList.add('log-error');
    feedback.textContent = error.message;
    if (!first) {
      tableBody.replaceChildren();
      summary.textContent = '读取失败，请重新查询';
    }
  } finally {
    busy = false;
    controls.forEach((control) => { control.disabled = false; });
    byId('previousLogs').disabled = !cursors.length;
    byId('nextLogs').disabled = current?.next == null;
    byId('exportLogJson').disabled = byId('exportLogHtml').disabled = !first?.total;
  }
}

function readFilters() {
  if (startDate.value && endDate.value && startDate.value > endDate.value) throw new Error('开始日期不能晚于结束日期');
  return {
    keyword: queryInput.value.trim(), status: statusSelect.value, action: actionSelect.value,
    start: startDate.value ? new Date(startDate.value + 'T00:00:00').toISOString() : '',
    end: endDate.value ? new Date(endDate.value + 'T23:59:59.999').toISOString() : ''
  };
}

async function query(nextFilters = readFilters()) {
  const response = await api.logHistory(nextFilters);
  const result = Array.isArray(response) ? recentOnly(response, nextFilters) : response;
  if (!Array.isArray(result?.logs)) throw new Error('日志格式异常，请刷新后重试。');
  filters = nextFilters;
  first = result;
  actionSelect.replaceChildren(new Option('全部操作', ''));
  for (const { action, label } of first.actions) actionSelect.add(new Option(label, action));
  actionSelect.value = filters.action;
  await showPage([]);
}

// During a rolling update an older API ignores view=history and returns an array.
function recentOnly(entries, selected) {
  const labels = {
    ERP_SAVE_VERIFY: '保存后核对', EXPENSE_REIMBURSEMENT_PREPARE: '生成费用报销单',
    ERP_EXPENSE_REIMBURSEMENT_SAVE: '保存费用报销单', ERP_DELETED_REIMBURSEMENT_UNLINK: '解除已删除单据关联',
    SYNC_START: '开始同步', SYNC_FINISH: '同步完成', SYNC_ERROR: '同步失败', SOURCE_SYNC_BATCH: '批量同步来源单据'
  };
  const actions = [...new Set(entries.map(log => log.action))].sort().map(action => ({ action, label: labels[action] || action }));
  const logs = entries.map(log => ({ ...log, label: labels[log.action] || log.action })).filter(log =>
    (!selected.status || selected.status === log.status) && (!selected.action || selected.action === log.action)
    && (!selected.start || log.createdAt >= selected.start) && (!selected.end || log.createdAt <= selected.end)
    && (!selected.keyword || JSON.stringify(log).toLowerCase().includes(selected.keyword.toLowerCase())));
  return { actions, logs, total: logs.length, failed: logs.filter(log => log.status === 'FAILED').length,
    snapshot: null, next: null, recentOnly: true };
}

function fetchPage(before) {
  return api.logHistory({ ...filters, snapshot: first.snapshot, before });
}

async function showPage(path) {
  current = path.length ? await fetchPage(path.at(-1)) : first;
  cursors = path;
  const scope = first.recentOnly ? '旧版服务仅提供最近 200 条 · ' : '';
  summary.textContent = scope + `匹配 ${first.total} 条 · 失败 ${first.failed} 条 · 本页 ${current.logs.length} 条`;
  byId('logPage').textContent = first.total ? `第 ${path.length + 1} / ${Math.ceil(first.total / 200)} 页` : '暂无记录';
  feedback.textContent = '文件包含业务明细，请妥善保管。';
  tableBody.replaceChildren();
  if (!current.logs.length) {
    const cell = tableBody.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = '没有符合查询条件的日志。';
  }
  for (const log of current.logs) {
    const row = tableBody.insertRow();
    row.insertCell().textContent = new Date(log.createdAt).toLocaleString('zh-CN');
    const badge = document.createElement('span');
    badge.className = 'log-status ' + (log.status === 'FAILED' ? 'failed' : 'success');
    badge.textContent = log.status === 'FAILED' ? '失败' : '成功';
    row.insertCell().append(badge);
    row.insertCell().textContent = log.action;
    row.insertCell().textContent = log.label;
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(log.detail, null, 2);
    row.insertCell().append(pre);
  }
  tableBody.closest('.log-table-wrap').scrollTop = 0;
}

async function exportLogs(format) {
  const selected = readFilters();
  if (JSON.stringify(selected) !== JSON.stringify(filters)) await query(selected);
  if (!first.total) {
    feedback.textContent = '当前条件无匹配日志，未导出文件。';
    return;
  }
  const exportedAt = new Date().toISOString();
  const file = await makeLogFile({ first, filters, format, exportedAt, fetchPage, progress(count) {
    feedback.textContent = `正在导出 ${count} / ${first.total} 条…`;
  } });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = `操作日志_${exportedAt.replace(/[-:]/g, '').slice(0, 15)}Z_${first.total}条.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  feedback.textContent = `已生成 ${first.total} 条日志，含 ${first.failed} 条失败记录。请妥善保管下载文件。`;
}

await run(() => query());
