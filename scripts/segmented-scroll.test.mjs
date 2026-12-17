import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(import.meta.dirname, '..');

function transpile(relPath) {
  const source = fs.readFileSync(path.join(root, relPath), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

const mod = { exports: {} };
vm.runInNewContext(transpile('src/utils/segmentedScrollLayout.ts'), {
  exports: mod.exports,
  module: mod,
});

const { computeScrollSegmentRects, computeSegmentedScrollTarget, resolveScrollPillTransition } =
  mod.exports;

// 未收齐全部选项宽度时保持未就绪，避免渲染半截胶囊或旧偏移
const partial = computeScrollSegmentRects(
  ['replay', 'onmic', 'video', 'image', 'other'],
  { replay: 50, onmic: 76, video: 76, image: 70 },
  3,
);
assert.equal(partial.ready, false);

// 全部就绪后按前缀和递增，每格精确紧邻无错位
const full = computeScrollSegmentRects(
  ['replay', 'onmic', 'video', 'image', 'other'],
  { replay: 50, onmic: 76, video: 76, image: 70, other: 81 },
  3,
);
assert.equal(full.ready, true);
assert.deepEqual(JSON.parse(JSON.stringify(full.rects)), {
  replay: { x: 3, w: 50 },
  onmic: { x: 53, w: 76 },
  video: { x: 129, w: 76 },
  image: { x: 205, w: 70 },
  other: { x: 275, w: 81 },
});
assert.equal(full.contentW, 359);

// 滚动目标计算：全量可容纳时不滚动，超宽时居中并钳位到 [0, maxScroll]
assert.equal(computeSegmentedScrollTarget(full.rects.image, 380, full.contentW), 0);
assert.equal(computeSegmentedScrollTarget(full.rects.replay, 320, full.contentW), 0);
assert.equal(computeSegmentedScrollTarget(full.rects.other, 320, full.contentW), 39);
assert.equal(computeSegmentedScrollTarget({ x: 140, w: 60 }, 200, 400), 70);

// 首次就位走 snap，切页与次帧选中字重引起的微调均走 spring，不中断进行中的动画
assert.equal(resolveScrollPillTransition(false, null, full.rects.replay), 'snap');
assert.equal(resolveScrollPillTransition(true, full.rects.video, full.rects.image), 'spring');
assert.equal(
  resolveScrollPillTransition(true, full.rects.image, {
    x: full.rects.image.x,
    w: full.rects.image.w + 1.2,
  }),
  'spring',
);
assert.equal(
  resolveScrollPillTransition(true, full.rects.image, {
    x: full.rects.image.x + 0.1,
    w: full.rects.image.w + 0.2,
  }),
  'noop',
);

// NetfaceScreen filterRow wraps GlassSegmented without explicit width/flex; must not be flexDirection: 'row'
const netfaceSrc = fs.readFileSync(path.join(root, 'src/screens/NetfaceScreen.tsx'), 'utf8');
const filterRowMatch = netfaceSrc.match(/filterRow:\s*\{([\s\S]*?)\}/);
assert.ok(filterRowMatch, 'NetfaceScreen filterRow style exists');
assert.equal(/flexDirection\s*:\s*'row'/.test(filterRowMatch[1]), false);

// GlassSegmented must use Pressable cells so taps also work inside Android <Modal> (outside GestureHandlerRootView)
const segSrc = fs.readFileSync(path.join(root, 'src/components/GlassSegmented.tsx'), 'utf8');
assert.equal(/<Pressable[\s\S]*?onPress=\{\(\)\s*=>\s*handleCellPress/.test(segSrc), true);

console.log('横滑分段控件坐标与滚动目标测试通过');
