import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');
const compiled = ts.transpileModule(readFileSync(join(root, 'src/utils/hlsParse.ts'), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;

const mod = { exports: {} };
vm.runInNewContext(compiled, { module: mod, exports: mod.exports });
const api = mod.exports;

assert.equal(api.isHlsStreamUrl('https://cdn.example.com/a/b.m3u8?auth=1'), true);
assert.equal(api.isHlsStreamUrl('https://cdn.example.com/play?format=hls'), true);
assert.equal(api.isHlsStreamUrl('https://cdn.example.com/a/b.mp4'), false);
assert.equal(api.isHlsStreamUrl('rtmp://live.example.com/app/stream'), false);

assert.deepEqual(
  Array.from(
    api.pickDownloadableReplayUrls([
      'https://h5.48.cn/share/index.html?id=123',
      'rtmp://live.example.com/app/1',
      'https://cdn.example.com/stream.flv',
      'https://cdn.example.com/stream.m3u8?k=1',
      'https://cdn.example.com/stream.mp4?k=1',
      'https://cdn.example.com/stream.mp4?k=1',
      'file:///local/replay.mp4',
    ]),
  ),
  [
    'https://cdn.example.com/stream.mp4?k=1',
    'https://cdn.example.com/stream.m3u8?k=1',
    'https://cdn.example.com/stream.flv',
  ],
  '直链 mp4 应优先于 m3u8，且自动剔除分享页、rtmp 与本地 file:// 路径',
);

assert.equal(
  api.buildReplayDownloadName({
    nickname: 'SNH48-张三',
    startTime: '2026-11-28 20:15:30',
    title: '夜聊直播',
  }),
  'SNH48-张三_2026-11-28_夜聊直播',
);

assert.equal(
  api.applyDownloadedExtension('replay.m3u8', '.mp4'),
  'replay.mp4',
  '.m3u8 后缀应规范为 .mp4',
);
assert.equal(
  api.applyDownloadedExtension('replay_title', '.mp4'),
  'replay_title.mp4',
  '无扩展名应补上 .mp4',
);
assert.equal(
  api.applyDownloadedExtension('replay_title.mp4', '.ts'),
  'replay_title.ts',
  '回退 ts 时应替换 .mp4 为 .ts',
);

assert.equal(api.stripMediaExtension('成员_2026-11-28_直播.mp4'), '成员_2026-11-28_直播');
assert.equal(api.stripMediaExtension('video.ts'), 'video');

assert.equal(
  api.formatDownloadDateTimeTag('2026-12-05 21:30:45'),
  '2026-12-05_21-30',
  '翻牌/媒体下载日期标签应精确到分且无非法文件名字符',
);
assert.equal(
  api.buildMediaDownloadName({
    date: '2026-12-05 21:30:45',
    nickname: 'SNH48-段艺璇',
    kind: '语音翻牌',
    snippet: '今天公演\n辛苦啦  早点休息',
  }),
  '2026-12-05_21-30_SNH48-段艺璇_语音翻牌_今天公演 辛苦啦 早点休息',
  '翻牌语音命名应日期前置并携带成员、类型与问题摘要',
);
assert.equal(
  api.buildMediaDownloadName({
    date: undefined,
    nickname: 'SNH48-段艺璇',
    kind: '语音翻牌',
  }),
  'SNH48-段艺璇_语音翻牌',
  '缺失时间时应优雅省略日期段而不留空连接符',
);

console.log('  ✓ HLS URL 识别、候选排序、录播与翻牌语音命名及扩展名规范化通过');
