import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../src/utils/updateCache.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(code, { module, exports: module.exports });
const {
  localTodayKey,
  parseUpdateCache,
  isSameVersion,
  isNewerVersion,
  shouldPromptDailyUpdate,
  evaluateUpdateFromCache,
  formatReleaseNotesForDisplay,
} = module.exports;

const appUpdateSource = readFileSync(new URL('../src/utils/appUpdate.ts', import.meta.url), 'utf8');
const appUpdateCode = ts.transpileModule(appUpdateSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const appUpdateMod = { exports: {} };
/** @type {(...args: any[]) => Promise<any>} */
let mockFetchWithTimeout = async () => {
  throw new Error('unused');
};
vm.runInNewContext(appUpdateCode, {
  module: appUpdateMod,
  exports: appUpdateMod.exports,
  AbortController,
  setTimeout,
  clearTimeout,
  require: (id) => {
    if (id === './json') {
      return {
        parseMaybeJson: (raw) => {
          try {
            return JSON.parse(raw);
          } catch {
            return null;
          }
        },
      };
    }
    if (id === './network')
      return {
        fetchWithTimeout: (/** @type {any[]} */ ...args) => mockFetchWithTimeout(...args),
      };
    if (id === './updateCache') return module.exports;
    throw new Error(`Unexpected require: ${id}`);
  },
});
const {
  parseLatestManifest,
  fetchLatestUpdateManifest,
  buildApkAsset,
  resolveApkDownloadUrlsFromManifest,
} = appUpdateMod.exports;

assert.equal(localTodayKey(new Date(2026, 10, 5, 9, 30)), '2026-11-05');
assert.equal(isNewerVersion('v2.10.0', '2.9.0'), true);
assert.equal(isNewerVersion('v2.11', '2.10.0'), true);
assert.equal(isNewerVersion('v2.11.0', '2.11'), false);
assert.equal(isNewerVersion('v2.11.1', '2.11'), true);
assert.equal(isNewerVersion('v2.9.0', '2.9.0'), false);
assert.equal(isNewerVersion('2.8.9', '2.9.0'), false);
assert.equal(isNewerVersion('2.15.0.2', '2.15'), true);
assert.equal(isNewerVersion('2.15.1', '2.15.0.2'), true);
assert.equal(isNewerVersion('2.15.1', '2.15.1-beta.1'), true);
assert.equal(isNewerVersion('2.15.1-beta.1', '2.15.1'), false);
assert.equal(isNewerVersion('2.15.1', '2.15.1-rc1'), true);
assert.equal(isNewerVersion('2.15.1-beta.10', '2.15.1-beta.2'), true);
assert.equal(isNewerVersion('2.15.1+build.1', '2.15.1'), false);
assert.equal(isSameVersion('v2.15.1-rc1', '2.15.1'), false);
assert.equal(isSameVersion('v2.15.1+build.1', '2.15.1'), true);

const legacy = parseUpdateCache('1732200000000');
assert.equal(legacy.checkedDate, '');
assert.equal(legacy.checkedAt, 1732200000000);
assert.equal(legacy.latestTag, '');

const corrupt = parseUpdateCache('{bad-json');
assert.equal(corrupt.checkedDate, '');
assert.equal(corrupt.latestTag, '');

const cached = parseUpdateCache(
  JSON.stringify({
    checkedDate: '2026-11-22',
    checkedAt: 1795320000000,
    latestTag: 'v2.9.1',
    latestUrl: '',
    releaseNotes: '- 修复若干问题',
  }),
);

const sameDayFirstPrompt = evaluateUpdateFromCache(
  cached,
  '2.9.0',
  '',
  '2026-11-22',
  'https://gnz48.tech/app/',
);
assert.equal(sameDayFirstPrompt.hasUpdate, true);
assert.equal(sameDayFirstPrompt.latestVersion, 'v2.9.1');
assert.equal(sameDayFirstPrompt.latestUrl, 'https://gnz48.tech/app/');
assert.equal(sameDayFirstPrompt.releaseNotes, '- 修复若干问题');
assert.equal(sameDayFirstPrompt.pendingDailyPrompt, true);

const sameDayRepeat = evaluateUpdateFromCache(
  cached,
  '2.9.0',
  '2026-11-22',
  '2026-11-22',
  'https://gnz48.tech/app/',
);
assert.equal(sameDayRepeat.hasUpdate, true);
assert.equal(sameDayRepeat.pendingDailyPrompt, false);

const nextDayUnupdated = evaluateUpdateFromCache(
  cached,
  '2.9.0',
  '2026-11-22',
  '2026-11-23',
  'https://gnz48.tech/app/',
);
assert.equal(nextDayUnupdated.hasUpdate, true);
assert.equal(nextDayUnupdated.pendingDailyPrompt, true);

const afterUpgrade = evaluateUpdateFromCache(
  cached,
  '2.9.1',
  '2026-11-22',
  '2026-11-23',
  'https://gnz48.tech/app/',
);
assert.equal(afterUpgrade.hasUpdate, false);
assert.equal(afterUpgrade.latestVersion, '');
assert.equal(afterUpgrade.pendingDailyPrompt, false);

assert.equal(
  shouldPromptDailyUpdate({ hasUpdate: true, force: true, promptedDate: '', today: '2026-11-22' }),
  false,
);
assert.equal(
  shouldPromptDailyUpdate({
    hasUpdate: false,
    force: false,
    promptedDate: '',
    today: '2026-11-22',
  }),
  false,
);

assert.equal(
  formatReleaseNotesForDisplay('# v2.10.0\n\n新增A\n修复B\n'),
  '新增A\n修复B',
  '应剥离发布说明首行 Markdown 标题避免弹窗重复显示标题',
);
assert.equal(formatReleaseNotesForDisplay('新增A\n修复B'), '新增A\n修复B');
assert.equal(formatReleaseNotesForDisplay('   '), '');

assert.equal(isSameVersion('v2.11', '2.11.0'), true, 'v2.11 与 2.11.0 应视为同一版本');

const manifest = parseLatestManifest(
  JSON.stringify({
    version: 'v2.11',
    releasedAt: '2026-11-30',
    notes: ['新增：云握手接入', '修改：翻牌七天乐倒计时'],
    packages: [
      {
        arch: 'v8a',
        name: 'yaya-msg-mobile-v2.11-v8a.apk',
        url: 'https://dl.seine48.com/releases/v2.11/yaya-msg-mobile-v2.11-v8a.apk',
        githubUrl:
          'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.11/yaya-msg-mobile-v2.11-v8a.apk',
      },
      {
        arch: 'universal',
        name: 'yaya-msg-mobile-v2.11-universal.apk',
        url: 'https://dl.seine48.com/releases/v2.11/yaya-msg-mobile-v2.11-universal.apk',
        githubUrl:
          'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.11/yaya-msg-mobile-v2.11-universal.apk',
      },
    ],
  }),
);
assert.ok(manifest);
assert.equal(manifest.version, 'v2.11');
assert.equal(manifest.notes, '新增：云握手接入\n修改：翻牌七天乐倒计时');

const v8aAsset = buildApkAsset('v2.11', 'arm64-v8a', 'public');
assert.equal(
  v8aAsset.primaryUrl,
  'https://dl.seine48.com/releases/v2.11/yaya-msg-mobile-v2.11-v8a.apk',
);
assert.equal(
  v8aAsset.fallbackUrl,
  'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.11/yaya-msg-mobile-v2.11-v8a.apk',
);

// 1. public 版正常匹配 R2 对应架构包，GitHub 作为兜底
const resolvedV8a = resolveApkDownloadUrlsFromManifest(v8aAsset, 'v2.11', manifest, 'public');
assert.equal(
  resolvedV8a.primaryUrl,
  'https://dl.seine48.com/releases/v2.11/yaya-msg-mobile-v2.11-v8a.apk',
);
assert.equal(
  resolvedV8a.fallbackUrl,
  'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.11/yaya-msg-mobile-v2.11-v8a.apk',
);

// 2. 清单缺少 v7a 包时自动优先使用 R2 universal 包避免 404
const v7aAsset = buildApkAsset('v2.11', 'armeabi-v7a', 'public');
const resolvedV7a = resolveApkDownloadUrlsFromManifest(v7aAsset, 'v2.11', manifest, 'public');
assert.equal(
  resolvedV7a.primaryUrl,
  'https://dl.seine48.com/releases/v2.11/yaya-msg-mobile-v2.11-universal.apk',
);
assert.equal(
  resolvedV7a.fallbackUrl,
  'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.11/yaya-msg-mobile-v2.11-universal.apk',
);

// 3. 若 GitHub 已先发布 v2.12 而 R2 清单仍在 v2.11，不得误下载旧版 R2 包
const nextAsset = buildApkAsset('v2.12', 'arm64-v8a', 'public');
const resolvedAhead = resolveApkDownloadUrlsFromManifest(nextAsset, 'v2.12', manifest, 'public');
assert.equal(
  resolvedAhead.primaryUrl,
  'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.12/yaya-msg-mobile-v2.12-v8a.apk',
);

// 4. plus 私有渠道不接入公开 R2 源
const plusAsset = buildApkAsset('v2.11', 'arm64-v8a', 'plus');
const resolvedPlus = resolveApkDownloadUrlsFromManifest(plusAsset, 'v2.11', manifest, 'plus');
assert.equal(
  resolvedPlus.primaryUrl,
  'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.11/yaya-msg-mobile-plus-v2.11-v8a.apk',
);

// 5. 清单只有 githubUrl（没有 R2 url）时仍应直接使用 GitHub 同架构包
const githubOnlyManifest = parseLatestManifest(
  JSON.stringify({
    version: 'v2.11',
    packages: [
      {
        arch: 'v8a',
        name: 'yaya-msg-mobile-v2.11-v8a.apk',
        githubUrl:
          'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.11/yaya-msg-mobile-v2.11-v8a.apk',
      },
    ],
  }),
);
const githubOnly = resolveApkDownloadUrlsFromManifest(
  v8aAsset,
  'v2.11',
  githubOnlyManifest,
  'public',
);
assert.equal(
  githubOnly.primaryUrl,
  'https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.11/yaya-msg-mobile-v2.11-v8a.apk',
);

// 6. 60s 清单缓存与 bypassCache: true 手动刷新行为
let fetchCalls = 0;
let remoteManifestVersion = 'v2.11';
mockFetchWithTimeout = async () => {
  fetchCalls += 1;
  return {
    ok: true,
    text: async () => JSON.stringify({ version: remoteManifestVersion, packages: [] }),
  };
};
const firstManifest = await fetchLatestUpdateManifest(1000);
assert.equal(firstManifest?.version, 'v2.11');
assert.equal(fetchCalls, 1);

remoteManifestVersion = 'v2.12';
const cachedManifest = await fetchLatestUpdateManifest(1000);
assert.equal(cachedManifest?.version, 'v2.11', '60 秒内非强制请求应命中内存缓存');
assert.equal(fetchCalls, 1);

const forcedManifest = await fetchLatestUpdateManifest(1000, { bypassCache: true });
assert.equal(forcedManifest?.version, 'v2.12', 'bypassCache: true 必须跳过缓存拉取最新清单');
assert.equal(fetchCalls, 2);

// 7. 主源失败时立刻切换备源并返回有效清单（不等待主源超时）
let primaryFailedCalls = 0;
mockFetchWithTimeout = async (url) => {
  primaryFailedCalls += 1;
  if (String(url).includes('dl.seine48.com')) {
    throw new Error('network error');
  }
  return {
    ok: true,
    text: async () => JSON.stringify({ version: 'v2.13', packages: [] }),
  };
};
const fallbackManifest = await fetchLatestUpdateManifest(1000, { bypassCache: true });
assert.equal(fallbackManifest?.version, 'v2.13', '主源失败时应由备源接管返回最新清单');
assert.equal(primaryFailedCalls, 2);

console.log('每日更新检测与弹窗频控测试通过');
