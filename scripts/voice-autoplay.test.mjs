import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const source = readFileSync(new URL('../src/utils/voicePlaylist.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = { exports: {} };
vm.runInNewContext(compiled, { module: mod, exports: mod.exports });
const { findNextVoiceItem, buildChronologicalVoiceQueue } = /** @type {any} */ (mod.exports);

const descMsgs = [
  { id: '3', url: 'https://mp4.48.cn/v3.amr', dur: 12 },
  { id: '2', url: '', dur: 0 },
  { id: '1', url: 'https://mp4.48.cn/v1.amr', dur: 5 },
  { id: '1-dup', url: 'https://mp4.48.cn/v1.amr', dur: 5 },
];

const qFromDesc = buildChronologicalVoiceQueue(descMsgs, 'desc', (m) =>
  m.url ? { url: m.url, duration: m.dur } : null,
);
assert.deepEqual(
  [...qFromDesc.map((x) => x.url)],
  ['https://mp4.48.cn/v1.amr', 'https://mp4.48.cn/v3.amr'],
  '倒序房间应按从旧到新构建连播队列并去重',
);

const next1 = findNextVoiceItem(qFromDesc, 'https://mp4.48.cn/v1.amr');
assert.equal(next1?.url, 'https://mp4.48.cn/v3.amr');
assert.equal(next1?.duration, 12);

const nextEnd = findNextVoiceItem(qFromDesc, 'https://mp4.48.cn/v3.amr');
assert.equal(nextEnd, null);

assert.equal(findNextVoiceItem(qFromDesc, 'https://mp4.48.cn/missing.amr'), null);

console.log('房间语音自动连播队列逻辑测试通过');
