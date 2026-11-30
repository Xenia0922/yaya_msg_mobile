import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadTs(relPath, mocks = {}) {
  const src = readFileSync(path.resolve(rootDir, relPath), 'utf8');
  const code = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const fn = vm.runInNewContext(`(function(exports, require, module) {\n${code}\n})`, {});
  fn(
    mod.exports,
    (id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected import ${id}`);
    },
    mod,
  );
  return mod.exports;
}

const formatMod = loadTs('src/utils/format.ts');
const { computeFlipDeadlineMs } = loadTs('src/utils/flipDeadline.ts', {
  './format': formatMod,
});

// 确认 FlipScreen 与 flipStats 均复用同一截止时间实现
const flipScreenSrc = readFileSync(path.resolve(rootDir, 'src/screens/FlipScreen.tsx'), 'utf8');
const flipStatsSrc = readFileSync(path.resolve(rootDir, 'src/utils/flipStats.ts'), 'utf8');
assert.ok(flipScreenSrc.includes('computeFlipDeadlineMs'));
assert.ok(flipStatsSrc.includes('computeFlipDeadlineMs'));

// 发送日期 2026-11-01（北京时间），7 天后为 2026-11-08，到期时刻为 2026-11-08 24:00（即 2026-11-09 00:00:00 +08:00）
const expectedDeadline = new Date('2026-11-09T00:00:00+08:00').getTime();

const morningAsk = new Date('2026-11-01T00:00:00+08:00').getTime();
const afternoonAsk = new Date('2026-11-01T14:30:25+08:00').getTime();
const lateNightAsk = new Date('2026-11-01T23:59:59+08:00').getTime();
const nextDayAsk = new Date('2026-11-02T00:00:00+08:00').getTime();

assert.equal(computeFlipDeadlineMs(morningAsk), expectedDeadline);
assert.equal(computeFlipDeadlineMs(afternoonAsk), expectedDeadline);
assert.equal(computeFlipDeadlineMs(lateNightAsk), expectedDeadline);
assert.equal(computeFlipDeadlineMs(Math.floor(afternoonAsk / 1000)), expectedDeadline);
assert.equal(computeFlipDeadlineMs(nextDayAsk), new Date('2026-11-10T00:00:00+08:00').getTime());
assert.equal(computeFlipDeadlineMs(0), 0);
console.log('翻牌七天后次日零点（第7天晚上12点）期限测试通过');
