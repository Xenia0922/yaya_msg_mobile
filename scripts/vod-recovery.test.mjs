import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');

const compiled = ts.transpileModule(
  readFileSync(join(root, 'src/player/resolve/vodRecovery.ts'), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  },
).outputText;

const mod = { exports: {} };
vm.runInNewContext(compiled, {
  module: mod,
  exports: mod.exports,
  URL,
  AbortController,
  setTimeout,
  clearTimeout,
  Response,
  fetch,
});

const { normalizeVodPlaybackUrl, probeVodRecovery } = mod.exports;

function makeResponse(status, body = '') {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
  };
}

// 1. URL normalization & HTTPS upgrades for legacy Pocket48 / Sina hosts
assert.equal(
  normalizeVodPlaybackUrl('http://live.us.sinaimg.cn/live/abc.m3u8'),
  'https://live.us.sinaimg.cn/live/abc.m3u8',
);
assert.equal(
  normalizeVodPlaybackUrl('http://cychengyuan-vod.48.cn/vod/2025/a.m3u8'),
  'https://cychengyuan-vod.48.cn/vod/2025/a.m3u8',
);
assert.equal(
  normalizeVodPlaybackUrl('//idol-vod.48.cn/vod/2025/b.m3u8'),
  'https://idol-vod.48.cn/vod/2025/b.m3u8',
);
assert.equal(
  normalizeVodPlaybackUrl('http:\\/\\/live.us.sinaimg.cn\\/a\\/b.m3u8'),
  'https://live.us.sinaimg.cn/a/b.m3u8',
);

// 2. probeVodRecovery: HTTPS upgrade short-circuit
{
  const outcome = await probeVodRecovery({
    url: 'http://live.us.sinaimg.cn/live/abc.m3u8',
    headers: { Referer: 'https://h5.48.cn/' },
    errorDetail: 'CLEARTEXT',
  });
  assert.equal(outcome.action, 'switch_url');
  assert.equal(outcome.url, 'https://live.us.sinaimg.cn/live/abc.m3u8');
  assert.equal(outcome.reason, 'https-upgrade');
}

// 3. probeVodRecovery: headerless retry on 403
{
  const manifest = '#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST\n';
  const fetchImpl = async (url, init = {}) => {
    const hasHeaders = init.headers && Object.keys(init.headers).length > 0;
    if (String(url).endsWith('a.m3u8')) {
      return hasHeaders ? makeResponse(403) : makeResponse(200, manifest);
    }
    if (String(url).endsWith('seg0.ts')) {
      return makeResponse(200);
    }
    return makeResponse(404);
  };
  const outcome = await probeVodRecovery({
    url: 'https://cychengyuan-vod.48.cn/a.m3u8',
    headers: { Referer: 'https://h5.48.cn/' },
    errorDetail: 'Response code: 403',
    fetchImpl,
  });
  assert.equal(outcome.action, 'switch_url');
  assert.equal(outcome.url, 'https://cychengyuan-vod.48.cn/a.m3u8');
  assert.deepEqual(Object.keys(outcome.headers || {}), []);
  assert.equal(outcome.reason, 'headerless-retry');
}

// 4. probeVodRecovery: sibling-host failover idol-vod.48.cn -> cychengyuan-vod.48.cn
{
  const manifest = '#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST\n';
  const fetchImpl = async (url) => {
    const s = String(url);
    if (s.startsWith('https://idol-vod.48.cn/')) return makeResponse(404);
    if (s === 'https://cychengyuan-vod.48.cn/vod/x.m3u8') return makeResponse(200, manifest);
    if (s === 'https://cychengyuan-vod.48.cn/vod/seg0.ts') return makeResponse(200);
    return makeResponse(404);
  };
  const outcome = await probeVodRecovery({
    url: 'https://idol-vod.48.cn/vod/x.m3u8',
    errorDetail: 'Response code: 404',
    fetchImpl,
  });
  assert.equal(outcome.action, 'switch_url');
  assert.equal(outcome.url, 'https://cychengyuan-vod.48.cn/vod/x.m3u8');
  assert.equal(outcome.reason, 'sibling-host');
}

// 5. probeVodRecovery: heal playlist by skipping dead leading segments
{
  const manifest = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:5',
    '#EXTINF:4.0,',
    'seg0.ts',
    '#EXTINF:4.0,',
    'seg1.ts',
    '#EXTINF:4.0,',
    'seg2.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const fetchImpl = async (url) => {
    const s = String(url);
    if (s === 'https://idol-vod.48.cn/vod/list.m3u8') return makeResponse(200, manifest);
    if (s === 'https://idol-vod.48.cn/vod/seg0.ts') return makeResponse(478);
    if (s === 'https://idol-vod.48.cn/vod/seg1.ts') return makeResponse(200);
    if (s === 'https://idol-vod.48.cn/vod/seg2.ts') return makeResponse(200);
    return makeResponse(404);
  };
  const outcome = await probeVodRecovery({
    url: 'https://idol-vod.48.cn/vod/list.m3u8',
    errorDetail: 'Response code: 478',
    fetchImpl,
  });
  assert.equal(outcome.action, 'healed_m3u8');
  assert.equal(outcome.reason, 'skip-dead-leading-segments');
  assert.equal(outcome.manifestText.includes('seg0.ts'), false);
  assert.equal(outcome.manifestText.includes('https://idol-vod.48.cn/vod/seg1.ts'), true);
  assert.equal(outcome.manifestText.includes('https://idol-vod.48.cn/vod/seg2.ts'), true);
}

// 6. probeVodRecovery: terminal HTTP 478 when all sampled segments return 478 & sibling 404
{
  const manifest = [
    '#EXTM3U',
    '#EXTINF:4.0,',
    'seg0.ts',
    '#EXTINF:4.0,',
    'seg1.ts',
    '#EXTINF:4.0,',
    'seg2.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const fetchImpl = async (url) => {
    const s = String(url);
    if (s === 'https://idol-vod.48.cn/vod/dead.m3u8') return makeResponse(200, manifest);
    if (s.startsWith('https://idol-vod.48.cn/vod/seg')) return makeResponse(478);
    return makeResponse(404);
  };
  const outcome = await probeVodRecovery({
    url: 'https://idol-vod.48.cn/vod/dead.m3u8',
    errorDetail: 'Response code: 478',
    fetchImpl,
  });
  assert.equal(outcome.action, 'diagnose');
  assert.equal(outcome.diagnosis.code, 'HTTP_478_ORIGIN_LOST');
  assert.equal(outcome.diagnosis.terminal, true);
  assert.equal(outcome.diagnosis.statusCode, 478);
}

// 7. probeVodRecovery: terminal defunct xiaoka.tv domain
{
  const outcome = await probeVodRecovery({
    url: 'http://alcdn.hls.xiaoka.tv/2018/abc.m3u8',
    errorDetail: 'UnknownHostException',
  });
  assert.equal(outcome.action, 'diagnose');
  assert.equal(outcome.diagnosis.code, 'LEGACY_CDN_DEAD');
  assert.equal(outcome.diagnosis.terminal, true);
  assert.equal(outcome.diagnosis.allowWebFallback, false);
}

// 8. probeVodRecovery: terminal empty m3u8 playlist
{
  const fetchImpl = async () => makeResponse(200, '#EXTM3U\n#EXT-X-ENDLIST\n');
  const outcome = await probeVodRecovery({
    url: 'https://cychengyuan-vod.48.cn/empty.m3u8',
    errorDetail: 'ParserException',
    fetchImpl,
  });
  assert.equal(outcome.action, 'diagnose');
  assert.equal(outcome.diagnosis.code, 'EMPTY_PLAYLIST');
  assert.equal(outcome.diagnosis.terminal, true);
  assert.equal(outcome.diagnosis.allowWebFallback, false);
}

console.log('VOD 录播恢复与诊断测试通过');
