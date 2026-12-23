import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

const labels = {
  CONFIG_SAVE: '保存配置', SOURCE_SYNC: '同步来源单据', SOURCE_SYNC_BATCH: '批量同步来源单据',
  SOURCE_UNPAID_PRUNE: '清理未支付单据', SYNC_START: '开始同步', SYNC_FINISH: '同步完成', SYNC_ERROR: '同步失败',
  EXPENSE_REIMBURSEMENT_PREPARE: '生成费用报销单', ERP_EXPENSE_REIMBURSEMENT_SAVE: '保存费用报销单',
  ERP_SAVE_VERIFY: '保存后核对', ERP_PAYMENT_BANK_VERIFY: '核对银行信息', ERP_RECEIPT_LINK_VERIFY: '核对发票关联',
  ERP_SOURCE_DATES_VERIFY: '核对来源日期', ERP_BUSINESS_LINE_VERIFY: '核对业务线',
  ERP_DELETED_REIMBURSEMENT_UNLINK: '解除已删除单据关联', ERP_EXPENSE_REIMBURSEMENT_RETRY: '更新费用报销单',
  ERP_EXPENSE_REIMBURSEMENT_RETRY_PREPARE: '准备更新费用报销单',
  KINGDEE_ACCOUNT_SELECT: '切换ERP账号', INTEGRATION_SELECTION_SAVE: '保存连接配置',
  SCHEDULER_RUN_START: '定时任务开始', SCHEDULER_RUN_FINISH: '定时任务完成',
  SCHEDULER_RUN_ERROR: '定时任务失败', SCHEDULER_DISABLED: '定时任务关闭',
  PAYMENT_STATUS_SYNC_START: '开始同步付款状态', PAYMENT_STATUS_SYNC_ERROR: '付款状态同步失败',
  ERP_PAYMENT_STATUS_SYNC_FINISH: '付款状态同步完成', ERP_PAYMENT_STATUS_TO_FENBEITONG: '回写分贝通付款状态'
};

function withHistory(directory, run) {
  const db = new DatabaseSync(join(directory, 'operation-history.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS operations (
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, createdAt TEXT NOT NULL,
        action TEXT NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS operations_time ON operations(createdAt);
      CREATE INDEX IF NOT EXISTS operations_action ON operations(action);
      CREATE INDEX IF NOT EXISTS operations_status ON operations(status);`);
    return run(db);
  } finally {
    db.close();
  }
}

// Replaying the recent records after a crash or an upgrade must not duplicate them.
export function archiveOperations(directory, entries) {
  withHistory(directory, (db) => {
    const insert = db.prepare(`INSERT INTO operations(id, createdAt, action, status, detail)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
    db.exec('BEGIN IMMEDIATE');
    for (const entry of entries) {
      insert.run(entry.id, entry.createdAt, entry.action, entry.status, JSON.stringify(entry.detail ?? {}));
    }
    db.exec('COMMIT');
  });
}

export function resetOperationHistory(directory) {
  withHistory(directory, (db) => db.exec('DELETE FROM operations'));
}

function cursor(value, fallback) {
  if (value == null) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('无效的日志分页参数');
  return Number(value);
}

export function queryHistory(directory, params) {
  return withHistory(directory, (db) => {
    const snapshot = cursor(params.get('snapshot'), db.prepare('SELECT max(seq) AS n FROM operations').get().n ?? 0);
    const before = cursor(params.get('before'), null);
    const where = ['seq <= ?'];
    const args = [snapshot];
    for (const field of ['action', 'status']) {
      if (!params.get(field)) continue;
      where.push(field + ' = ?');
      args.push(params.get(field));
    }
    for (const [field, op] of [['start', '>='], ['end', '<=']]) {
      if (!params.get(field)) continue;
      where.push('createdAt ' + op + ' ?');
      args.push(new Date(params.get(field)).toISOString());
    }
    const keyword = params.get('keyword')?.trim().toLowerCase();
    if (keyword) {
      const matching = Object.keys(labels).filter((key) => labels[key].toLowerCase().includes(keyword));
      const byLabel = matching.length ? ' OR action IN (' + matching.map(() => '?').join(',') + ')' : '';
      where.push(`(instr(lower(action), ?) OR instr(lower(status), ?) OR instr(lower(detail), ?) ${byLabel})`);
      args.push(keyword, keyword, keyword, ...matching);
    }
    const result = { snapshot };
    if (before === null) {
      const stats = db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE status='FAILED') AS failed
        FROM operations WHERE ${where.join(' AND ')}`).get(...args);
      Object.assign(result, stats);
      result.actions = db.prepare('SELECT DISTINCT action FROM operations WHERE seq <= ? ORDER BY action')
        .all(snapshot).map(({ action }) => ({ action, label: labels[action] || action }));
    } else {
      where.push('seq < ?');
      args.push(before);
    }
    const rows = db.prepare(`SELECT * FROM operations WHERE ${where.join(' AND ')} ORDER BY seq DESC LIMIT 201`).all(...args);
    result.next = rows.length > 200 ? rows[199].seq : null;
    result.logs = rows.slice(0, 200).map(({ seq, detail, ...entry }) => ({
      ...entry, label: labels[entry.action] || entry.action, detail: JSON.parse(detail)
    }));
    return result;
  });
}
