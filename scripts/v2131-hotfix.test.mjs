/**
 * Regression tests for v2.13.1 hotfix:
 *  1. PlayerScreen external-close watcher must read live zustand state (not stale closure `!storeSource`).
 *  2. openLiveBridge must prioritize free playable streams (标清/高清) over VIP-only streams (超清, vipShow=true).
 *  3. openLiveBridge inferOpenLiveGroupTag must resolve groupTag from teamList[].groupId & TEAM names (e.g. TEAM SII -> SNH48).
 *  4. bilibiliApi mapRoomBaseInfoEntries must map both room_id and short_id (e.g. 48 -> 63727).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadTs(relPath, mocks = {}) {
  const full = path.join(ROOT, relPath);
  const src = fs.readFileSync(full, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
    },
    fileName: full,
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (spec) => {
    if (spec in mocks) return mocks[spec];
    if (spec.startsWith('.')) {
      const resolvedBase = path.resolve(path.dirname(full), spec);
      for (const ext of ['.ts', '.tsx', '.js', '/index.ts']) {
        if (fs.existsSync(resolvedBase + ext)) {
          return loadTs(path.relative(ROOT, resolvedBase + ext), mocks);
        }
      }
    }
    return require(spec);
  };
  const fn = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname){${transpiled}\n})`,
    {
      filename: full,
    },
  );
  fn(mod.exports, localRequire, mod, full, path.dirname(full));
  return mod.exports;
}

// 1. PlayerScreen must read live store state (live.source), not stale `!storeSource`
{
  const psSrc = fs.readFileSync(path.join(ROOT, 'src/player/PlayerScreen.tsx'), 'utf8');
  assert.ok(
    /const live = usePlayerStore\.getState\(\);/.test(psSrc) &&
      /!live\.source/.test(psSrc) &&
      !/\|\|\s*!storeSource\b/.test(psSrc),
    'PlayerScreen external-close effect must inspect live usePlayerStore.getState().source, not stale !storeSource',
  );
  const navSrc = fs.readFileSync(path.join(ROOT, 'src/navigation/index.tsx'), 'utf8');
  const tabOptsMatch = navSrc.match(/const MAIN_TAB_SCREEN_OPTIONS\s*=\s*\{[\s\S]*?\}/);
  assert.ok(
    !/TabFreezeGate|INFINITE_THENABLE/.test(navSrc) &&
      tabOptsMatch &&
      /freezeOnBlur:\s*false/.test(tabOptsMatch[0]),
    'Bottom tab navigator must not suspend mounted tabs via Suspense/freezeOnBlur (causes Fabric viewState crash on Home -> Media LiveExoView)',
  );
  console.log('[PASS] 1. PlayerScreen live store check + no Fabric TabFreezeGate suspension');
}

// 2 & 3. openLiveBridge: free streams MUST beat VIP-only streams on both Android (RTMP/FLV) and iOS (HLS),
// and TEAM SII / teamList[].groupId=10 must map to SNH48.
for (const os of ['android', 'ios']) {
  const bridge = loadTs('src/services/openLiveBridge.ts', {
    'react-native': { Platform: { OS: os } },
    '../api/pocket48': { default: {} },
    '../utils/data': {
      normalizeUrl: (u) => String(u || '').trim(),
      pickText: (obj, keys, fallback = '') => {
        for (const k of keys) {
          if (obj && obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '') {
            return String(obj[k]).trim();
          }
        }
        return fallback;
      },
      unwrapList: () => [],
    },
  });

  // Live Pocket48 payload shape (default RTMP response on Android)
  const rtmpStreams = bridge.extractOpenLiveStreams({
    content: {
      playStreams: [
        {
          streamName: '标清',
          streamPath: 'rtmp://cyflv.48.cn/liuchang/9999?k=1',
          streamType: 1,
          vipShow: false,
        },
        {
          streamName: '高清',
          streamPath: 'rtmp://cyflv.48.cn/gaoqing/9999?k=2',
          streamType: 2,
          vipShow: false,
        },
        { streamName: '超清', streamPath: '', streamType: 3, vipShow: true },
      ],
    },
  });
  assert.equal(rtmpStreams.length, 3);
  assert.equal(rtmpStreams[0].vipShow, false, `${os} RTMP: first stream must be non-VIP`);
  assert.equal(rtmpStreams[0].streamType, 2, `${os} RTMP: should prefer free 高清 over 标清`);
  assert.equal(rtmpStreams[2].vipShow, true, `${os} RTMP: VIP-only 超清 must sort last`);

  // Live Pocket48 payload shape (HTTPS FLV response)
  const flvStreams = bridge.extractOpenLiveStreams({
    content: {
      playStreams: [
        {
          streamName: '标清',
          streamPath: 'https://cyflv.48.cn/liuchang/9999.flv?k=1',
          streamType: 1,
          vipShow: false,
        },
        {
          streamName: '高清',
          streamPath: 'https://cyflv.48.cn/gaoqing/9999.flv?k=2',
          streamType: 2,
          vipShow: false,
        },
        { streamName: '超清', streamPath: '', streamType: 3, vipShow: true },
      ],
    },
  });
  assert.equal(flvStreams[0].vipShow, false, `${os} FLV: first stream must be non-VIP`);
  assert.equal(flvStreams[0].streamType, 2, `${os} FLV: should prefer free 高清`);

  // Live Pocket48 payload shape (HLS response on iOS)
  const hlsStreams = bridge.extractOpenLiveStreams({
    content: {
      playStreams: [
        {
          streamName: '标清',
          streamPath: 'https://cyflv.48.cn/liuchang/9999/playlist.m3u8',
          streamType: 1,
          vipShow: false,
        },
        {
          streamName: '高清',
          streamPath: 'https://cyflv.48.cn/gaoqing/9999/playlist.m3u8',
          streamType: 2,
          vipShow: false,
        },
        { streamName: '超清', streamPath: '', streamType: 3, vipShow: true },
      ],
    },
  });
  assert.equal(hlsStreams[0].vipShow, false, `${os} HLS: first stream must be non-VIP`);
  assert.equal(hlsStreams[0].streamType, 2, `${os} HLS: should prefer free 高清`);

  // Group tag inference from teamList[].groupId and TEAM name
  assert.equal(
    bridge.inferOpenLiveGroupTag({
      title: '《48Hz》公演',
      subTitle: 'Team SII 剧场公演',
      teamList: [{ teamId: 1001, groupId: 10, teamName: 'TEAM SII' }],
    }),
    'SNH48',
  );
  assert.equal(
    bridge.inferOpenLiveGroupTag({
      title: '剧场公演',
      subTitle: 'Team NIII 公演',
      teamList: [],
    }),
    'GNZ48',
  );
}
console.log(
  '[PASS] 2 & 3. openLiveBridge prioritizes free streams & maps teamList groupId/TEAM names',
);

// 4. bilibili.ts mapRoomBaseInfoEntries short_id & room_id mapping
{
  const biliMod = loadTs('src/api/bilibili.ts', {
    'react-native': { NativeModules: {}, Platform: { OS: 'android' } },
    '../store': { useSettingsStore: { getState: () => ({ settings: { bilibiliCookie: '' } }) } },
    '../utils/network': { requestJson: async () => ({}) },
  });
  const mapped = biliMod.mapRoomBaseInfoEntries(
    {
      63727: {
        room_id: 63727,
        short_id: 48,
        live_status: 1,
        title: 'SNH48 SII《48Hz》公演',
        cover: 'https://c/1.jpg',
      },
      391199: {
        room_id: 391199,
        short_id: 0,
        live_status: 1,
        title: '偶像研究计划I组',
        cover: 'https://c/2.jpg',
      },
      383045: {
        room_id: 383045,
        short_id: 0,
        live_status: 2,
        title: '轮播',
        cover: 'https://c/3.jpg',
      },
      63728: {
        room_id: 63728,
        short_id: 49,
        live_status: 1,
        hidden_status: 1,
        lock_status: 0,
        is_encrypted: true,
        title: '彩排加密房',
        cover: 'https://c/4.jpg',
      },
      63729: {
        room_id: 63729,
        short_id: 0,
        live_status: 1,
        hidden_status: 0,
        lock_status: 1,
        is_encrypted: false,
        title: '锁定房',
        cover: 'https://c/5.jpg',
      },
    },
    ['48', '391199', '383045', '49', '63729'],
  );
  assert.equal(mapped['48'].live, true);
  assert.equal(mapped['48'].roomId, '63727');
  assert.equal(mapped['48'].title, 'SNH48 SII《48Hz》公演');
  assert.equal(mapped['391199'].live, true);
  assert.equal(mapped['383045'].live, false);
  assert.equal(mapped['49'].live, false);
  assert.equal(mapped['49'].hidden, true);
  assert.equal(mapped['49'].encrypted, true);
  assert.equal(mapped['63729'].live, false);
  assert.equal(mapped['63729'].locked, true);
  assert.equal(
    biliMod.isBiliRoomPubliclyLive({
      live_status: 1,
      is_hidden: true,
      is_locked: false,
      encrypted: true,
      pwd_verified: false,
    }),
    false,
  );
  assert.equal(
    biliMod.isBiliRoomPubliclyLive({
      live_status: 1,
      is_hidden: false,
      is_locked: false,
      encrypted: true,
      pwd_verified: true,
    }),
    true,
  );
  console.log(
    '[PASS] 4. bilibili mapRoomBaseInfoEntries maps short_id (48 -> 63727) and excludes hidden/encrypted/locked rooms',
  );
}

console.log('ALL v2.13.1 hotfix regression assertions passed!');
