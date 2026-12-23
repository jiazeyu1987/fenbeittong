// Build a file only after all pages of the same snapshot have been checked.
// Escaping '<' keeps log text (including a literal closing script tag) inert.
export async function makeLogFile({ first, filters, exportedAt, format, fetchPage, progress }) {
  const html = format === 'html';
  const header = { exportedAt, filters, total: first.total, failed: first.failed, snapshot: first.snapshot,
    recentOnly: Boolean(first.recentOnly) };
  const encode = (text) => html ? text.replaceAll('<', '\\u003c') : text;
  const parts = html ? [offlineStart] : [];
  parts.push(encode(JSON.stringify(header).slice(0, -1)) + ',"logs":[');
  const ids = new Set();
  let failed = 0;
  let page = first;
  let before = Infinity;
  const incomplete = () => { throw new Error('日志分页不完整或重复，未生成文件。请刷新后重试。'); };
  while (true) {
    if (page.snapshot !== first.snapshot || !page.logs.length) incomplete();
    if (ids.size) parts.push(',');
    for (const log of page.logs) {
      if (!log.id || ids.has(log.id)) incomplete();
      ids.add(log.id);
      if (log.status === 'FAILED') failed++;
    }
    const serialized = JSON.stringify(page.logs, (key, value) =>
      /token|password|secret|authorization|authHeaderValue|cookie|sessionId|assistantSession|appKey|apiKey|bankAccount/i.test(key)
        ? '[REDACTED]' : value);
    parts.push(encode(serialized.slice(1, -1)));
    progress(ids.size);
    if (page.next === null) break;
    if (!Number.isSafeInteger(page.next) || page.next >= before || ids.size >= first.total) incomplete();
    before = page.next;
    page = await fetchPage(before);
  }
  if (ids.size !== first.total || failed !== first.failed) incomplete();
  parts.push(']}');
  if (html) parts.push(offlineEnd);
  return new Blob(parts, { type: html ? 'text/html;charset=utf-8' : 'application/json;charset=utf-8' });
}

const offlineStart = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>操作日志 · 离线查询</title>
<style>
body{font:14px/1.6 system-ui,sans-serif;background:#f3f6fc;color:#263958;margin:3vw auto;padding:0 3vw;max-width:1280px}
h1{font-size:24px;margin:0}p{color:#516380;overflow-wrap:anywhere}
nav,article{background:white;border:1px solid #dae3f0;border-radius:12px;padding:14px;margin:10px 0}
nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap;position:sticky;top:0}
input,select,button{font:inherit;color:inherit;border:1px solid #ccd5e5;border-radius:6px;padding:6px;max-width:100%;box-sizing:border-box}
button{background:#eff4fe;cursor:pointer}button:disabled{opacity:.45;cursor:default}
input[type=search]{flex:1;min-width:160px}b{color:#08766c}.bad{color:#ae3232}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.5 monospace}summary{cursor:pointer;overflow-wrap:anywhere}
</style></head><body>
<h1>操作日志 · 离线查询</h1><p id="scope"></p>
<nav><input id="keyword" type="search" placeholder="单号、错误码、字段…" aria-label="关键词">
<select id="status" aria-label="结果"><option value="">全部结果</option><option value="FAILED">失败</option><option value="SUCCESS">成功</option></select>
<select id="action" aria-label="操作类型"><option value="">全部操作</option></select>
<input id="start" type="date" aria-label="开始日期">至<input id="end" type="date" aria-label="结束日期">
<button id="reset">重置</button><button id="previous">上一页</button><span id="count"></span><button id="next">下一页</button>
</nav><main></main>
<script type="application/json" id="archive">`;

const offlineEnd = `</script>
<script>
const el = id => document.getElementById(id);
const archive = JSON.parse(el('archive').textContent);
const time = value => new Date(value).toLocaleString('zh-CN');
const filters = archive.filters;
el('scope').textContent = '导出于 ' + time(archive.exportedAt) + ' · 共 ' + archive.total + ' 条，失败 ' + archive.failed +
  ' 条 · ' + (archive.recentOnly ? '旧版服务仅提供最近 200 条 · ' : '') +
  '导出范围 ' + ([filters.keyword, filters.status, filters.action, filters.start && time(filters.start),
    filters.end && time(filters.end)].filter(Boolean).join(' / ') || '全部可用记录');
for (const [action, label] of new Map(archive.logs.map(log => [log.action, log.label]))) {
  el('action').add(new Option(label, action));
}
let page = 0;
let matches = [];
const size = 100;
function search() {
  const keyword = el('keyword').value.trim().toLowerCase();
  const status = el('status').value;
  const action = el('action').value;
  const start = el('start').value ? new Date(el('start').value + 'T00:00:00').getTime() : -Infinity;
  const end = el('end').value ? new Date(el('end').value + 'T23:59:59.999').getTime() : Infinity;
  matches = archive.logs.filter(log => {
    const date = Date.parse(log.createdAt);
    return (!status || status === log.status) && (!action || action === log.action) && date >= start && date <= end &&
      (!keyword || JSON.stringify(log).toLowerCase().includes(keyword));
  });
  page = 0;
  render();
}
function render() {
  const main = document.querySelector('main');
  main.replaceChildren();
  el('count').textContent = matches.length + ' 条 · ' + (matches.length ? page + 1 : 0) + '/' + Math.ceil(matches.length / size);
  el('previous').disabled = !page;
  el('next').disabled = (page + 1) * size >= matches.length;
  for (const log of matches.slice(page * size, (page + 1) * size)) {
    const article = document.createElement('article');
    const title = document.createElement('b');
    title.className = log.status === 'FAILED' ? 'bad' : '';
    title.textContent = time(log.createdAt) + (title.className ? ' · 失败 · ' : ' · 成功 · ') + log.label + ' · ' + log.action;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const d = log.detail;
    summary.textContent = [d.erpNumber || d.previousErpNumber || d.sourceId || d.batchId, d.code, d.message].filter(Boolean).join(' · ') || '详细信息';
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(log.detail, null, 2);
    details.append(summary, pre);
    article.append(title, details);
    main.append(article);
  }
  window.scrollTo(0, 0);
}
document.querySelector('nav').oninput = search;
el('reset').onclick = () => { document.querySelectorAll('input,select').forEach(input => input.value = ''); search(); };
el('previous').onclick = () => { page--; render(); };
el('next').onclick = () => { page++; render(); };
search();
</script></body></html>`;
