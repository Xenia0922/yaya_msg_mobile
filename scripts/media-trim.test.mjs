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
const { formatClockMs, parseClockToMs, validateTrimWindow } = /** @type {any} */ (mod.exports);

// 1. Format clock
assert.equal(formatClockMs(0), '00:00');
assert.equal(formatClockMs(65_000), '01:05');
assert.equal(formatClockMs(3_665_000), '1:01:05');

// 2. Parse MM:SS, HH:MM:SS, decimal & plain seconds
assert.equal(parseClockToMs('01:25'), 85_000);
assert.equal(parseClockToMs('01:02:03'), 3_723_000);
assert.equal(parseClockToMs('95.5'), 95_500);
assert.equal(parseClockToMs('01:75'), null);
assert.equal(parseClockToMs('bad'), null);
assert.equal(parseClockToMs(''), null);

// 3. Validate trim window
const valid = validateTrimWindow(1000, 12_000, 10_000);
assert.equal(valid.ok, true);
assert.equal(valid.startMs, 1000);
assert.equal(valid.endMs, 10_000);

const tooShort = validateTrimWindow(5000, 5400, 10_000);
assert.equal(tooShort.ok, false);

const negative = validateTrimWindow(-100, 5000, 10_000);
assert.equal(negative.ok, false);

console.log('录播无损切片时间解析与校验测试通过');
