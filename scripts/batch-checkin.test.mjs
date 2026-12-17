import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const srcPath = path.resolve('src/utils/batchCheckin.ts');
const source = fs.readFileSync(srcPath, 'utf8');
const transpiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;

const mod = { exports: {} };
const sandbox = {
  module: mod,
  exports: mod.exports,
  require,
};
vm.runInNewContext(transpiled, sandbox);
const { dedupeCheckinAccounts, runBatchCheckin } = /** @type {any} */ (mod.exports);

// 1. Dedupe accounts by trimmed token while preserving current account first
const accounts = dedupeCheckinAccounts('tok_1', '主号', [
  { id: 'v1', label: '主号副本', token: ' tok_1 ' },
  { id: 'v2', label: '小号A', token: 'tok_2', deviceId: 'dev_2' },
  { id: 'v3', label: '小号B', token: 'tok_3' },
  { id: 'v4', label: '无效', token: '' },
]);
assert.equal(accounts.length, 3);
assert.equal(accounts[0].id, 'current');
assert.equal(accounts[1].id, 'v2');
assert.equal(accounts[1].deviceId, 'dev_2');
assert.equal(accounts[2].token, 'tok_3');

// 2. Sequential run classifies success, already-checked (checkToday / error), and isolated failure
const summary = await runBatchCheckin(accounts, {
  delayMs: 0,
  checkToday: async (acc) => acc.token === 'tok_2',
  doCheckin: async (acc) => {
    if (acc.token === 'tok_3') throw new Error('Token 已失效');
    return { message: '每日签到 +鸡腿' };
  },
});

assert.equal(summary.total, 3);
assert.equal(summary.successCount, 1);
assert.equal(summary.alreadyCount, 1);
assert.equal(summary.failedCount, 1);
assert.equal(summary.items[0].status, 'success');
assert.equal(summary.items[1].status, 'already');
assert.equal(summary.items[2].status, 'failed');
assert.equal(summary.items[2].message, 'Token 已失效');

// 3. "已签到" error string counts as already
const alreadyErrSummary = await runBatchCheckin([{ id: 'a', label: 'A', token: 't1' }], {
  delayMs: 0,
  checkToday: async () => false,
  doCheckin: async () => {
    throw new Error('今日已签到过了');
  },
});
assert.equal(alreadyErrSummary.alreadyCount, 1);
assert.equal(alreadyErrSummary.failedCount, 0);

console.log('多账号一键批量签到逻辑测试通过');
