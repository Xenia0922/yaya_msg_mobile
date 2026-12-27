import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const srcPath = path.resolve('src/utils/mediaTrim.ts');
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
const { formatClipSize, formatClockMs, nudgeTrimMs, parseClockToMs, validateTrimWindow } =
  /** @type {any} */ (mod.exports);

// 1. Format clock & size
assert.equal(formatClockMs(0), '00:00');
assert.equal(formatClockMs(65_000), '01:05');
assert.equal(formatClockMs(3_665_000), '1:01:05');
assert.equal(formatClipSize(0), '0 KB');
assert.equal(formatClipSize(512), '1 KB');
assert.equal(formatClipSize(2 * 1024 * 1024), '2.0 MB');
assert.equal(formatClipSize(1.5 * 1024 * 1024 * 1024), '1.50 GB');

// 2. Parse MM:SS, HH:MM:SS, full-width colon, decimal & plain seconds
assert.equal(parseClockToMs('01:25'), 85_000);
assert.equal(parseClockToMs('01：25'), 85_000);
assert.equal(parseClockToMs('01:02:03'), 3_723_000);
assert.equal(parseClockToMs('1.5:30'), null);
assert.equal(parseClockToMs('95.5'), 95_500);
assert.equal(parseClockToMs('01:75'), null);
assert.equal(parseClockToMs('bad'), null);
assert.equal(parseClockToMs(''), null);

// 3. Validate trim window
const valid = validateTrimWindow(1000, 12_000, 10_000);
assert.equal(valid.ok, true);
assert.equal(valid.startMs, 1000);
assert.equal(valid.endMs, 10_000);

const pastEnd = validateTrimWindow(12_000, 15_000, 10_000);
assert.equal(pastEnd.ok, false);
assert.equal(pastEnd.reason, '开始时间不能超过视频时长');

const tooShort = validateTrimWindow(5000, 5400, 10_000);
assert.equal(tooShort.ok, false);

const negative = validateTrimWindow(-100, 5000, 10_000);
assert.equal(negative.ok, false);

// 4. Nudge clamping
assert.equal(nudgeTrimMs(2000, 0, -5000, 10_000), 0);
assert.equal(nudgeTrimMs(8000, 0, 5000, 10_000), 10_000);
assert.equal(nudgeTrimMs(null, 4000, 1000, 10_000), 5000);

console.log('录播无损切片时间解析与校验测试通过');
