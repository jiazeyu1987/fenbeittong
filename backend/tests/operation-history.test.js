import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  clearStateCacheForTest, listOperationLogs, queryOperationHistory, recordOperation
} from '../src/repository.js';

test('upgrade, write failure and restart retain the entire queue exactly once', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'operation-history-'));
  const oldDir = process.env.APP_DATA_DIR;
  process.env.APP_DATA_DIR = directory;
  t.after(() => {
    clearStateCacheForTest();
    if (oldDir === undefined) delete process.env.APP_DATA_DIR;
    else process.env.APP_DATA_DIR = oldDir;
  });
  const stateFile = join(directory, 'state.json');
  const operationLogs = Array.from({ length: 200 }, (_, i) => ({
    id: 'old-' + i, createdAt: '2026-12-22T15:59:59.999Z',
    action: 'ERP_SAVE_VERIFY', status: 'FAILED',
    detail: { sourceId: '0013808', nested: { assistantSession: 'private', appKey: 'private' } }
  }));
  writeFileSync(stateFile, JSON.stringify({ operationLogs }));
  const db = join(directory, 'operation-history.sqlite');
  mkdirSync(db);
  const warn = t.mock.method(console, 'error', () => {});
  recordOperation('SYNC_START', 'SUCCESS', { batchId: 'A', cookie: 'private' });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(JSON.parse(readFileSync(stateFile)).operationLogs.length, 201);
  rmdirSync(db);
  clearStateCacheForTest();
  const query = (args = {}) => queryOperationHistory(new URLSearchParams(args));
  const page = query();
  assert.equal(page.total, 201);
  assert.equal(page.failed, 200);
  assert.equal(page.logs[0].detail.cookie, '[REDACTED]');
  assert.equal(page.logs[1].detail.nested.appKey, '[REDACTED]');
  assert.equal(page.logs[1].detail.nested.assistantSession, '[REDACTED]');
  recordOperation('SYNC_FINISH', 'SUCCESS');
  clearStateCacheForTest();
  assert.equal(query().total, 202);
  assert.equal(listOperationLogs(200).length, 200);
  const second = query({ before: page.next, snapshot: page.snapshot });
  assert.deepEqual(second.logs.map(log => log.id), ['old-199']);
  assert.equal(second.next, null);
  assert.equal(query({ snapshot: page.snapshot }).total, 201);
  assert.equal(query({ keyword: '保存后核对', status: 'FAILED', end: '2026-12-22T15:59:59.999Z' }).total, 200);
  assert.equal(query({ action: 'ERP_SAVE_VERIFY', start: '2026-12-22T16:00:00Z' }).total, 0);
  assert.equal(query({ keyword: '0013808' }).total, 200);
  assert.equal(query({ keyword: '%' }).total, 0);
  assert.throws(() => query({ before: '-1' }), /分页/);
});
