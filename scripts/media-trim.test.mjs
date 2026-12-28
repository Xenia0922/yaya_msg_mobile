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
const {
  formatClipSize,
  formatClockMs,
  formatZoomLabel,
  getClipZoomLevels,
  loopRestartAt,
  nudgeTrimMs,
  parseClockToMs,
  validateTrimInput,
  validateTrimWindow,
} = /** @type {any} */ (mod.exports);

assert.equal(loopRestartAt(0, 0.5, 0.5), 0);
assert.equal(loopRestartAt(1.125, 1.625, 1.626), 1.125);
assert.equal(loopRestartAt(1, 1.499, 2), null);
assert.equal(loopRestartAt(1, 2, 1.999), null);
assert.equal(loopRestartAt(null, 1, 2), null);
assert.equal(loopRestartAt(8, 10.3, 10, 10), 8);
assert.equal(loopRestartAt(9.8, 10.3, 10, 10), 9.8);
assert.equal(loopRestartAt(8, 10.3, 9.9, 10), null);
assert.equal(loopRestartAt(8, 10.6, 10, 10), null);
assert.equal(loopRestartAt(5, 8, 8, 10), 5);
assert.equal(loopRestartAt(5, 8, 7.9, 10), null);
assert.equal(loopRestartAt(0, 2, 2, Number.NaN), 0);
assert.equal(loopRestartAt(Number.NaN, 2, 3), null);
assert.equal(loopRestartAt(0, Number.NaN, 3), null);
assert.equal(loopRestartAt(0, 2, Number.NaN), null);
assert.equal(loopRestartAt(0, Number.POSITIVE_INFINITY, 10), null);
assert.equal(loopRestartAt(-1, 2, 2), null);
assert.equal(formatClockMs(Number.NaN), '00:00');
assert.equal(formatClockMs(-500), '00:00');
assert.equal(nudgeTrimMs(Number.NaN, Number.NaN, 1000, 10_000), 1000);
assert.equal(validateTrimWindow(Number.NaN, 5000, 10_000).ok, false);
assert.equal(validateTrimWindow(0, Number.POSITIVE_INFINITY, 10_000).ok, false);

for (const ms of [500, 1234, 65000, 3665120]) {
  assert.equal(parseClockToMs(formatClockMs(ms)), ms);
}
for (const [a, b] of [
  ['', '5'],
  ['1', '01:'],
  ['1', '01:60'],
  ['2', '2.3'],
  ['0', '10.1'],
  ['10', '12'],
]) {
  assert.equal(validateTrimInput(a, b, 10000).ok, false);
}
const precise = validateTrimInput('00:01.125', '1.625', 10000);
assert.equal(precise.ok, true);
assert.equal(precise.startMs, 1125);
assert.equal(precise.endMs, 1625);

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

// 5. Smart zoom levels & labels (copy out of vm realm for strict array prototype equality)
assert.deepEqual([...getClipZoomLevels(0)], [0]);
assert.deepEqual([...getClipZoomLevels(-5000)], [0]);
assert.deepEqual([...getClipZoomLevels(Number.NaN)], [0]);
assert.deepEqual([...getClipZoomLevels(20_000)], [0]);
assert.deepEqual([...getClipZoomLevels(25_000)], [0]);
assert.deepEqual([...getClipZoomLevels(40_000)], [0, 20_000]);
assert.deepEqual([...getClipZoomLevels(180_000)], [0, 60_000, 20_000]);
assert.deepEqual([...getClipZoomLevels(600_000)], [0, 300_000, 60_000, 20_000]);

assert.equal(formatZoomLabel(0), '全片');
assert.equal(formatZoomLabel(-1000), '全片');
assert.equal(formatZoomLabel(300_000), '5m');
assert.equal(formatZoomLabel(60_000), '1m');
assert.equal(formatZoomLabel(20_000), '20s');
assert.equal(formatZoomLabel(90_000), '1m30s');

// 预览不得覆盖续播位置，也不能把旧视频的循环或暂停状态带到新视频。
const player = {};
vm.runInNewContext(
  ts.transpileModule(fs.readFileSync('src/player/store/playerStore.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText,
  {
    exports: player,
    require: (id) =>
      ({
        zustand: require('zustand'),
        'react-native': { Platform: { OS: 'android' } },
        '../resolve/streamResolver': { isRtmpUrl: () => false },
        '../../services/settings': { clampVodPlaybackRate: () => 1 },
        '../../store': { useSettingsStore: { getState: () => ({ settings: {} }) } },
      })[id] ?? {},
  },
);
const state = player.usePlayerStore.getState;
state().open({ kind: 'vod', url: 'first.mp4' });
const first = state().openToken;
state().setPosition(72);
state().setState('paused');
state().setAbLoopStart(65);
state().setAbLoopEnd(82);
state().beginClipPreview();
state().markSeekIssued(12);
state().setState('playing');
state().clearAbLoop();
state().beginClipPreview();
assert.equal(state().clipPreview.position, 72);
state().endClipPreview(first);
assert.equal(state().state, 'paused');
assert.equal(state().position, 72);
assert.equal(state().seekTarget, 72);
assert.equal(state().abLoopStart, 65);
assert.equal(state().abLoopEnd, 82);
state().beginClipPreview();
state().open({ kind: 'vod', url: 'second.mp4' });
assert.equal(state().clipPreview, null);
assert.equal(state().stickyUntil, 0);
state().beginClipPreview();
state().endClipPreview(first);
assert.equal(state().clipPreview.position, 0);
assert.equal(state().abLoopStart, null);
state().close();
assert.equal(state().clipPreview, null);
console.log('录播切片时间、预览和续播隔离测试通过');
