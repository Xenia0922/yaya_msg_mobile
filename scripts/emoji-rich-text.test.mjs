import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function compileTs(relPath) {
  const source = fs.readFileSync(path.resolve(relPath), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function runModule(code, extraRequire = {}) {
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id in extraRequire) return extraRequire[id];
      return require(id);
    },
  };
  vm.runInNewContext(code, sandbox);
  return /** @type {any} */ (mod.exports);
}

const { buildRichEmojiLines, coalesceRichEmojiTokens, estimateRichEmojiLineWidth } = runModule(
  compileTs('src/utils/emojiRichText.ts'),
);
const plain = (v) => JSON.parse(JSON.stringify(v));

function run() {
  // 1. 短中文 + 口袋 emoji 保留在同一行且标点自然附着
  const l1 = buildRichEmojiLines(['怎么惹', { emoji: '[可怜]', source: 51 }]);
  assert.equal(l1.length, 1);
  assert.deepEqual(
    plain(l1[0].tokens.map((/** @type {any} */ t) => (t.kind === 'emoji' ? t.emoji : t.text))),
    ['怎', '么', '惹', '[可怜]'],
  );

  // 2. 换行符保留为多行，空行保留占位行
  const l2 = buildRichEmojiLines(['第一行\n\n第二行！', { emoji: '[太阳]', source: 75 }]);
  assert.equal(l2.length, 3);
  assert.deepEqual(plain(l2[0].tokens.map((/** @type {any} */ t) => t.text)), ['第', '一', '行']);
  assert.equal(l2[1].tokens.length, 0);
  assert.deepEqual(
    plain(l2[2].tokens.map((/** @type {any} */ t) => (t.kind === 'emoji' ? t.emoji : t.text))),
    ['第', '二', '行！', '[太阳]'],
  );

  // 3. 保留完整代理对 Unicode 表情不被拆成半个码元
  const l3 = buildRichEmojiLines(['怎么啦🥺', { emoji: '[可怜]', source: 51 }]);
  assert.deepEqual(
    plain(l3[0].tokens.map((/** @type {any} */ t) => (t.kind === 'emoji' ? t.emoji : t.text))),
    ['怎', '么', '啦', '🥺', '[可怜]'],
  );

  // 4. 英文单词/数字不拆分，检索高亮精准映射
  const l4 = buildRichEmojiLines(['SNH48 怎么惹', { emoji: '[微笑]', source: 23 }], '怎么');
  assert.equal(l4.length, 1);
  assert.deepEqual(
    plain(
      l4[0].tokens.map((/** @type {any} */ t) =>
        t.kind === 'emoji' ? { e: t.emoji } : { t: t.text, h: t.highlighted },
      ),
    ),
    [
      { t: 'SNH48 ', h: false },
      { t: '怎', h: true },
      { t: '么', h: true },
      { t: '惹', h: false },
      { e: '[微笑]' },
    ],
  );

  // 5. 纯口袋表情序列保持在同一行
  const l5 = buildRichEmojiLines([
    { emoji: '[微笑]', source: 23 },
    { emoji: '[偷笑]', source: 3 },
  ]);
  assert.equal(l5.length, 1);
  assert.equal(l5[0].tokens.length, 2);
  assert.equal(l5[0].tokens[0].kind, 'emoji');
  assert.equal(l5[0].tokens[1].kind, 'emoji');

  // 6. 单行合并相邻非高亮文本 + 宽度估算（防止短消息 + 表情触发 Yoga flexWrap 像素舍入掉行）
  const l6 = buildRichEmojiLines(['怀念一下', { emoji: '[微笑]', source: 23 }]);
  const merged6 = coalesceRichEmojiTokens(l6[0].tokens);
  assert.deepEqual(
    plain(merged6.map((/** @type {any} */ t) => (t.kind === 'emoji' ? t.emoji : t.text))),
    ['怀念一下', '[微笑]'],
  );
  const w6 = estimateRichEmojiLineWidth(l6[0].tokens, 15, 22);
  assert.ok(w6 > 70 && w6 < 110, `expected short line width ~85dp, got ${w6}`);

  // 7. 保留搜索高亮边界不误合并
  const merged4 = coalesceRichEmojiTokens(l4[0].tokens);
  assert.deepEqual(
    plain(
      merged4.map((/** @type {any} */ t) =>
        t.kind === 'emoji' ? { e: t.emoji } : { t: t.text, h: t.highlighted },
      ),
    ),
    [{ t: 'SNH48 ', h: false }, { t: '怎么', h: true }, { t: '惹', h: false }, { e: '[微笑]' }],
  );

  console.log('✅ emoji-rich-text tests passed');
}

run();
