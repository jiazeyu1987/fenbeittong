import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLogFile } from '../src/log-export.js';

test('incomplete or duplicate history pages never produce a download', async () => {
  const first = { snapshot: 12, total: 2, failed: 1, logs: [{ id: 'a', status: 'FAILED' }], next: 10 };
  for (const second of [
    { logs: [] }, { logs: first.logs }, { snapshot: 14 }, { next: 10 }, { logs: [{ id: 'b', status: 'FAILED' }] }
  ]) {
    await assert.rejects(makeLogFile({
      first, format: 'json', progress() {},
      fetchPage: async () => ({ snapshot: 12, logs: [{ id: 'b', status: 'SUCCESS' }], next: null, ...second })
    }), /未生成文件/);
  }
});
