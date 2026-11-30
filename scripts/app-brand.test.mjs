import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../src/utils/appBrand.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(compiled, { module, exports: module.exports });

const {
  DEFAULT_APP_NAME,
  MAX_CUSTOM_APP_NAME_LENGTH,
  sanitizeCustomAppName,
  resolveCustomAppName,
} = module.exports;

assert.equal(DEFAULT_APP_NAME, '牙牙消息');
assert.equal(MAX_CUSTOM_APP_NAME_LENGTH, 20);
assert.equal(sanitizeCustomAppName(undefined), '');
assert.equal(sanitizeCustomAppName(null), '');
assert.equal(sanitizeCustomAppName('   \n\t  '), '');
assert.equal(sanitizeCustomAppName('  小蓝\n\t消息  '), '小蓝 消息');
assert.equal(sanitizeCustomAppName('a'.repeat(30)).length, 20);
assert.equal(resolveCustomAppName('', 'YayaMsg'), 'YayaMsg');
assert.equal(resolveCustomAppName('   ', '牙牙消息'), '牙牙消息');
assert.equal(resolveCustomAppName('  定制首页  ', '牙牙消息'), '定制首页');

console.log('自定义软件名称规范化与回退测试通过');
