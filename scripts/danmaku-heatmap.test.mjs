import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const srcPath = path.resolve('src/utils/danmakuHeatmap.ts');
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
const { buildDanmakuHeatmap, findDanmakuPeaks, searchReplayDanmaku } = /** @type {any} */ (
  mod.exports
);

// 1. Empty and invalid duration
const empty = buildDanmakuHeatmap([], 0, 10);
assert.equal(empty.maxCount, 0);
assert.deepEqual([...empty.buckets], new Array(10).fill(0));
assert.deepEqual([...findDanmakuPeaks(empty)], []);

// 2. Bucket distribution & invalid time filtering
const items = [
  { time: -5, text: 'bad' },
  { time: Number.NaN, text: 'nan' },
  { time: 10, text: 'hello' },
  { time: 12, text: 'hype', nick: 'Alice' },
  { time: 15, text: 'hype!', nick: 'Bob' },
  { time: 20, text: 'mid' }, // right next to bucket 1 -> shouldn't double-pick
  { time: 85, text: 'encore', nick: 'Carol' },
  { time: 88, text: 'encore!', nick: 'Dave' },
  { time: 100, text: 'end' },
];
const heatmap = buildDanmakuHeatmap(items, 100, 10);
assert.equal(heatmap.buckets.length, 10);
assert.equal(heatmap.bucketDurationSec, 10);
assert.equal(heatmap.buckets[1], 3);
assert.equal(heatmap.buckets[2], 1);
assert.equal(heatmap.buckets[8], 2);
assert.equal(heatmap.buckets[9], 1);
assert.equal(heatmap.maxCount, 3);

// 3. Peak separation (±1 bucket excluded) & sort ascending
const peaks = findDanmakuPeaks(heatmap, 5, 0.3);
assert.equal(peaks[0].bucketIndex, 1);
assert.equal(peaks[0].count, 3);
// Bucket 2 (count=1, ratio=0.333) would pass minRatio=0.3 but must be skipped because it's adjacent to bucket 1!
assert.equal(
  peaks.some((p) => p.bucketIndex === 2),
  false,
);
assert.equal(peaks[1].bucketIndex, 8);
assert.equal(peaks[1].count, 2);

// 4. Keyword search over text and nick, sorted ascending by time
const hits = searchReplayDanmaku(items, 'HYP');
assert.equal(hits.length, 2);
assert.equal(hits[0].time, 12);
assert.equal(hits[1].time, 15);

const nickHits = searchReplayDanmaku(items, 'carol');
assert.equal(nickHits.length, 1);
assert.equal(nickHits[0].time, 85);

const allValid = searchReplayDanmaku(items, '', 3);
assert.equal(allValid.length, 3);
assert.deepEqual(
  Array.from(allValid, (x) => x.time),
  [10, 12, 15],
);

console.log('录播弹幕热力图与关键词搜索跳转测试通过');
