import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(join(root, 'src/utils/runtimeLog.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;

const storage = {
  getItem: async () =>
    JSON.stringify([{ id: 'old', t: 0, level: 'warn', msg: 'SESSDATA=MOCK_OLD_COOKIE' }]),
  setItem: async () => {},
  removeItem: async () => {},
};
const moduleObject = { exports: {} };
const imports = {
  '@react-native-async-storage/async-storage': { __esModule: true, default: storage },
  'react-native': { Platform: { OS: 'test', Version: '0' } },
  '../constants': { APP_VERSION: 'test' },
  '../constants/buildChannel': { BUILD_CHANNEL: 'plus', BUILD_TAG: 'test-build' },
  '../native/NativeCrash': {
    consumeNativeCrashReports: async () => [],
    getNativeDeviceSummary: async () => '',
  },
};
const fakeConsole = { debug() {}, error() {}, warn() {}, info() {}, log() {} };
vm.runInNewContext(compiled, {
  module: moduleObject,
  exports: moduleObject.exports,
  require: (id) =>
    imports[id] ??
    (() => {
      throw new Error(`Unexpected import: ${id}`);
    })(),
  console: fakeConsole,
  setTimeout: () => 1,
  clearTimeout() {},
});
const api = moduleObject.exports;
await api.initRuntimeLog();
api.logWarn(
  'ticket=MOCK_TICKET&token=MOCK_TOKEN appSign=MOCK_APPSIGN apiKey=MOCK_APIKEY Authorization: Bearer MOCK_BEARER',
);
fakeConsole.log(
  '{"p48Token":"MOCK_JSON_TOKEN","wsSecret":"MOCK_WS_SECRET","bilibiliCookie":"SESSDATA=MOCK_BILI_SESS; DedeUserID=99887766; ac_time_value=MOCK_AC_TIME"}',
);
fakeConsole.warn('InteractionManager has been deprecated and will be removed in a future release.');
fakeConsole.warn('InteractionManager has been deprecated and will be removed in a future release.');
fakeConsole.warn('real warning should remain warn');
const text = api.exportLogText();
assert.ok(text.includes('test-build'), '导出日志应标明当前构建');
for (const secret of [
  'MOCK_OLD_COOKIE',
  'MOCK_TICKET',
  'MOCK_TOKEN',
  'MOCK_APPSIGN',
  'MOCK_APIKEY',
  'MOCK_BEARER',
  'MOCK_JSON_TOKEN',
  'MOCK_WS_SECRET',
  'MOCK_BILI_SESS',
  '99887766',
  'MOCK_AC_TIME',
]) {
  assert.equal(text.includes(secret), false, `导出日志包含测试凭证: ${secret}`);
}
const entries = api.getLogEntries();
assert.equal(
  entries.some((entry) => entry.msg.includes('MOCK_OLD_COOKIE')),
  false,
);
const deprecationEntries = entries.filter((entry) =>
  entry.msg.includes('InteractionManager has been deprecated'),
);
assert.equal(deprecationEntries.length, 0, '良性 InteractionManager 弃用提示应被静默忽略');
assert.ok(
  entries.some(
    (entry) => entry.level === 'warn' && entry.msg.includes('real warning should remain warn'),
  ),
  '正常 console.warn 应保持 warn 级别',
);
console.log('  ✓ 运行日志写入、历史读取、导出脱敏与噪声降级均通过');
