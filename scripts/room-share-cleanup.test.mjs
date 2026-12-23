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

function loadTsModule(relPath, mocks = {}) {
  const mod = { exports: {} };
  vm.runInNewContext(transpile(relPath), {
    exports: mod.exports,
    module: mod,
    URL,
    Date,
    require: (id) => {
      if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
      throw new Error(`unexpected require: ${id}`);
    },
  });
  return mod.exports;
}

const roomCacheMod = loadTsModule('src/utils/roomCacheLogic.ts');
const cleanupMod = loadTsModule('src/utils/roomShareCleanup.ts', {
  './data': {
    parseMaybeJson: (raw) => {
      if (typeof raw !== 'string') return raw;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
    messagePayload: (m) => {
      if (!m || typeof m !== 'object') return null;
      if (typeof m.extInfo === 'string') {
        try {
          return JSON.parse(m.extInfo);
        } catch {
          return null;
        }
      }
      return m.extInfo || null;
    },
  },
  './roomCacheLogic': roomCacheMod,
});

const {
  isSharePostRoomMessage,
  isOwnRoomMessage,
  extractRoomSenderUserId,
  extractRoomSenderName,
  extractRoomDeleteSpec,
  formatDeleteSpecToken,
  formatDeleteSpecBatch,
  parseDeleteSpecToken,
  parseDeleteSpecBatch,
  parseFlexibleTimeMs,
  extractShareExpTimestamps,
  filterSuspectedBlacklistedRooms,
  getTargetMsgLimitForDepth,
  resolveNextRoomScanCursor,
} = cleanupMod;

// 1. Only SHARE_POSTS / post/detail messages match — regular chat/live/image messages never match
const shareMsg = {
  msgidClient: 'uuid-share-001',
  msgTime: 1797504057000,
  channelId: '555666',
  msgType: 'SHARE_POSTS',
  extInfo: JSON.stringify({
    messageType: 'SHARE_POSTS',
    shareType: 'SHARE_POSTS',
    shareTitle: '社区动态',
    shareDesc: '今天公演好棒',
    jumpPath: 'post/detail?id=987654',
    user: { userId: 123456, nickName: '测试账号' },
  }),
};
const normalTextMsg = {
  msgidClient: 'uuid-text-002',
  msgTime: 1797504058000,
  channelId: '555666',
  msgType: 'TEXT',
  bodys: '哈哈哈哈',
  extInfo: JSON.stringify({
    messageType: 'TEXT',
    user: { userId: 123456, nickName: '测试账号' },
  }),
};
// 旧 fixture：msgType 标 SHARE_LIVE 的原生直播分享，现在同样属于转发类卡片，必须命中
const liveShareMsg = {
  msgidClient: 'uuid-live-003',
  msgTime: 1797504059000,
  channelId: '555666',
  msgType: 'SHARE_LIVE',
  extInfo: JSON.stringify({
    messageType: 'SHARE_LIVE',
    shareType: 'SHARE_LIVE',
    user: { userId: 123456 },
  }),
};

assert.equal(isSharePostRoomMessage(shareMsg), true);
assert.equal(isSharePostRoomMessage(normalTextMsg), false);
assert.equal(isSharePostRoomMessage(liveShareMsg), true);

// 1b. SHARE_LIVE（转发直播 / 直播回放到房间）必须命中——这是之前漏检的卡片类型
const shareLiveMsg = {
  msgidClient: 'uuid-sharelive-004',
  msgTime: 1797504060000,
  channelId: '7047113',
  msgType: 'SHARE_LIVE',
  bodys: JSON.stringify({
    shareInfo: {
      shareTitle: '我偷偷告诉你一个秘密',
      shareDesc: '2026-12-12 20:37:30',
      jumpType: 'APP_PAGE',
      jumpPath: 'live/playdetail?id=1338609813409304576',
      liveUserName: 'CGT48-程妤涵',
    },
    messageType: 'SHARE_LIVE',
  }),
  extInfo: JSON.stringify({
    module: 'SESSION',
    channelRole: '0',
    user: { userId: 120062923, nickName: '禧运楼老板', roleId: 1 },
  }),
};
assert.equal(isSharePostRoomMessage(shareLiveMsg), true);
assert.equal(isOwnRoomMessage(shareLiveMsg, { userId: '120062923' }), true);
assert.equal(isOwnRoomMessage(shareLiveMsg, { userId: '999999' }), false);
const liveSpec = extractRoomDeleteSpec(shareLiveMsg, '7047113', '1148119');
assert.ok(liveSpec);
assert.equal(liveSpec.shareKind, 'SHARE_LIVE');
assert.equal(liveSpec.postId, '1338609813409304576');
assert.equal(liveSpec.msgIdClient, 'uuid-sharelive-004');

// 官方成员开播推送（LIVEPUSH）不是转发卡，绝不能误命中
const livePushMsg = {
  msgidClient: 'uuid-livepush-005',
  msgTime: 1797504061000,
  msgType: 'LIVEPUSH',
  bodys: JSON.stringify({
    livePushInfo: {
      liveId: '1341884664785997824',
      liveTitle: 'Hi！',
      shortPath: 'live/playdetail?id=1341884664785997824',
    },
    messageType: 'LIVEPUSH',
  }),
  extInfo: JSON.stringify({ module: 'QCHAT', channelRole: '2', user: { userId: 6431, roleId: 3 } }),
};
assert.equal(isSharePostRoomMessage(livePushMsg), false);

// SHARE_POSTS 仍标记为 SHARE_POSTS
const postSpec = extractRoomDeleteSpec(shareMsg);
assert.ok(postSpec);
assert.equal(postSpec.shareKind, 'SHARE_POSTS');

// Fallback summary distinguishes SHARE_LIVE vs SHARE_POSTS when title/desc are empty
const liveFallbackSpec = extractRoomDeleteSpec({
  msgidClient: 'uuid-live-fallback-1',
  msgTime: 1797504062000,
  channelId: '7047113',
  msgType: 'SHARE_LIVE',
  bodys: JSON.stringify({ shareInfo: { jumpPath: 'live/playdetail' } }),
});
assert.ok(liveFallbackSpec);
assert.equal(liveFallbackSpec.shareKind, 'SHARE_LIVE');
assert.equal(liveFallbackSpec.summary, '转发直播/回放卡片');

const liveFallbackWithId = extractRoomDeleteSpec({
  msgidClient: 'uuid-live-fallback-2',
  msgTime: 1797504063000,
  channelId: '7047113',
  msgType: 'SHARE_LIVE',
  bodys: JSON.stringify({ shareInfo: { jumpPath: 'live/playdetail?id=42' } }),
});
assert.ok(liveFallbackWithId);
assert.equal(liveFallbackWithId.summary, '直播/回放 #42');

const postFallbackSpec = extractRoomDeleteSpec({
  msgidClient: 'uuid-post-fallback-1',
  msgTime: 1797504064000,
  channelId: '555666',
  msgType: 'SHARE_POSTS',
  bodys: JSON.stringify({ shareInfo: { jumpPath: 'post/detail' } }),
});
assert.ok(postFallbackSpec);
assert.equal(postFallbackSpec.shareKind, 'SHARE_POSTS');
assert.equal(postFallbackSpec.summary, '转发帖子卡片');

// 2. Ownership matching strictly checks userId or accId and rejects '0'
assert.equal(extractRoomSenderUserId(shareMsg), '123456');
assert.equal(extractRoomSenderName(shareMsg), '测试账号');
assert.equal(isOwnRoomMessage(shareMsg, { userId: '123456' }), true);
assert.equal(isOwnRoomMessage(shareMsg, { userId: '999999' }), false);
assert.equal(isOwnRoomMessage(shareMsg, { userId: '0' }), false);
assert.equal(
  isOwnRoomMessage(
    { msgType: 'SHARE_POSTS', extInfo: JSON.stringify({ user: { userId: 0 } }) },
    { userId: '0' },
  ),
  false,
);
assert.equal(isOwnRoomMessage(shareMsg, {}), false);

// 3. Extract delete spec & round-trip token formatting
const spec = extractRoomDeleteSpec(shareMsg);
assert.ok(spec);
assert.equal(spec.channelId, '555666');
assert.equal(spec.msgIdClient, 'uuid-share-001');
assert.equal(spec.msgTime, 1797504057000);
assert.equal(spec.postId, '987654');

const tokenStr = formatDeleteSpecToken(spec);
assert.equal(tokenStr, 'yaya-del:555666|uuid-share-001|1797504057000');
const parsed = parseDeleteSpecToken(tokenStr);
assert.ok(parsed);
assert.equal(parsed.channelId, '555666');
assert.equal(parsed.msgIdClient, 'uuid-share-001');
assert.equal(parsed.msgTime, 1797504057000);
assert.equal(parseFlexibleTimeMs('1797504057'), 1797504057000);
assert.ok(parseFlexibleTimeMs('2026-12-21 10:30:00') > 1700000000000);

// 4. Batch token export/import for alt-account proxy scanning
const batchStr = formatDeleteSpecBatch([
  spec,
  { channelId: '777888', msgIdClient: 'uuid-share-002', msgTime: 1797505000000 },
]);
const batchParsed = parseDeleteSpecBatch(batchStr);
assert.equal(batchParsed.length, 2);
assert.equal(batchParsed[1].channelId, '777888');
assert.equal(batchParsed[1].msgIdClient, 'uuid-share-002');

// 5. Extract share timestamps from exp log & deduplicate close timestamps
const expPoints = extractShareExpTimestamps([
  {
    content: {
      list: [
        { sourceName: '评论', addExp: 5, createAt: 1797506000000 },
        { sourceName: '分享', addExp: 5, createAt: 1797505000000 },
        { sourceName: '分享', addExp: 5, createAt: 1797504960000 },
        { sourceName: '社区转发', addExp: 5, createAt: 1797400000000 },
      ],
    },
  },
]);
assert.equal(expPoints.length, 2);
assert.equal(expPoints[0].timeMs, 1797505000000);
assert.equal(expPoints[1].timeMs, 1797400000000);

// 6. Big-ok + small-403 skipped; both-403 or big-only-403 shown
const filteredBlocked = filterSuspectedBlacklistedRooms([
  {
    memberKey: 'm1',
    memberName: '成员A',
    bigChannelId: '101',
    smallChannelId: '102',
    bigStatus: 'ok',
    smallStatus: '403',
  },
  {
    memberKey: 'm2',
    memberName: '成员B',
    bigChannelId: '201',
    smallChannelId: '202',
    bigStatus: '403',
    smallStatus: '403',
  },
  {
    memberKey: 'm3',
    memberName: '成员C',
    bigChannelId: '301',
    bigStatus: '403',
  },
]);
assert.equal(filteredBlocked.length, 2);
assert.equal(filteredBlocked[0].channelId, '201');
assert.ok(filteredBlocked[0].roomName.includes('大小房间均 403'));
assert.equal(filteredBlocked[1].channelId, '301');

// 7. Depth targets (100 / 300 / 1000 / unlimited) and robust pagination cursor resolution
assert.equal(getTargetMsgLimitForDepth('100'), 100);
assert.equal(getTargetMsgLimitForDepth('300'), 300);
assert.equal(getTargetMsgLimitForDepth('1000'), 1000);
assert.equal(getTargetMsgLimitForDepth('unlimited'), Number.POSITIVE_INFINITY);

const seen = new Set();
// Small page (< 20 items) with valid respNextTime MUST continue (no premature cutoff)
const next1 = resolveNextRoomScanCursor({
  prevNextTime: 0,
  respNextTime: '1797500000000',
  oldestMsgTime: 1797500000100,
  pageCount: 12,
  seenCursors: seen,
});
assert.equal(next1, 1797500000000);
seen.add(next1);

// Explicit nextTime = 0 means server reached history bottom
assert.equal(
  resolveNextRoomScanCursor({
    prevNextTime: 1797500000000,
    respNextTime: 0,
    oldestMsgTime: 1797400000000,
    pageCount: 50,
    seenCursors: seen,
  }),
  0,
);

// Non-decreasing respNextTime falls back to oldestMsgTime - 1 instead of looping
assert.equal(
  resolveNextRoomScanCursor({
    prevNextTime: 1797500000000,
    respNextTime: 1797500000000,
    oldestMsgTime: 1797490000000,
    pageCount: 100,
    seenCursors: seen,
  }),
  1797489999999,
);

// Already-seen cursor stops immediately
assert.equal(
  resolveNextRoomScanCursor({
    prevNextTime: 1797600000000,
    respNextTime: 1797500000000,
    oldestMsgTime: 1797500000000,
    pageCount: 100,
    seenCursors: seen,
  }),
  0,
);

console.log('✅ room-share-cleanup.test.mjs passed');
