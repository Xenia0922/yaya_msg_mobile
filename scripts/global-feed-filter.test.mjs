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

const membersMod = { exports: {} };
vm.runInNewContext(transpile('src/utils/members.ts'), {
  exports: membersMod.exports,
  module: membersMod,
  require: () => {
    throw new Error('unexpected require');
  },
});

const catalogMod = { exports: {} };
vm.runInNewContext(transpile('src/utils/memberCatalog.ts'), {
  exports: catalogMod.exports,
  module: catalogMod,
  Intl,
  require: (id) => {
    if (id === './members') return membersMod.exports;
    throw new Error(`unexpected require: ${id}`);
  },
});

const filterMod = { exports: {} };
vm.runInNewContext(transpile('src/utils/globalFeedFilter.ts'), {
  exports: filterMod.exports,
  module: filterMod,
  require: (id) => {
    if (id === './memberCatalog') return catalogMod.exports;
    throw new Error(`unexpected require: ${id}`);
  },
});

const {
  buildGlobalFeedTabs,
  enrichGlobalFeedItem,
  matchesGlobalFeedMsgType,
  matchesGlobalFeedTab,
  normalizeGlobalFeedTeamName,
} = filterMod.exports;

// 1. Exact team matching without substring bleed
assert.equal(normalizeGlobalFeedTeamName('TEAM G'), 'TEAM G');
assert.equal(normalizeGlobalFeedTeamName('G队'), 'TEAM G');
assert.equal(normalizeGlobalFeedTeamName('GNZ48-TEAM G'), 'TEAM G');
assert.equal(normalizeGlobalFeedTeamName('TEAM GII'), 'TEAM GII');
assert.equal(normalizeGlobalFeedTeamName('K队'), 'TEAM K');

const teamPairs = [
  ['TEAM G', 'TEAM GII', 'GNZ48', 'CGT48'],
  ['TEAM C', 'TEAM CII', 'CKG48', 'CGT48'],
  ['TEAM X', 'TEAM XII', 'SNH48', 'SNH48'],
  ['TEAM NII', 'TEAM NIII', 'SNH48', 'GNZ48'],
  ['TEAM SII', 'TEAM SIII', 'SNH48', 'SHY48'],
  ['TEAM HII', 'TEAM HIII', 'SNH48', 'SHY48'],
];

for (const [shortTeam, longTeam, shortGroup, longGroup] of teamPairs) {
  const shortItem = { groupName: shortGroup, team: shortTeam, starName: `${shortGroup}-甲` };
  const longItem = { groupName: longGroup, team: longTeam, starName: `${longGroup}-乙` };

  assert.equal(matchesGlobalFeedTab(shortItem, shortTeam), true, `${shortTeam} should match self`);
  assert.equal(
    matchesGlobalFeedTab(longItem, shortTeam),
    false,
    `${shortTeam} must not match ${longTeam}`,
  );
  assert.equal(matchesGlobalFeedTab(longItem, longTeam), true, `${longTeam} should match self`);
  assert.equal(
    matchesGlobalFeedTab(shortItem, longTeam),
    false,
    `${longTeam} must not match ${shortTeam}`,
  );
}

const teamKItem = { groupName: 'CKG48', team: 'TEAM K', starName: 'CKG48-陈韵佳' };
assert.equal(matchesGlobalFeedTab(teamKItem, 'TEAM K'), true);
assert.equal(matchesGlobalFeedTab(teamKItem, 'K队'), true);
assert.equal(matchesGlobalFeedTab(teamKItem, 'CKG48'), true);
assert.equal(matchesGlobalFeedTab(teamKItem, 'TEAM C'), false);
assert.equal(
  matchesGlobalFeedTab({ groupName: '', team: '', starName: 'CKG48-陈韵佳' }, 'CKG48'),
  true,
);
assert.equal(
  matchesGlobalFeedTab({ groupName: 'CGT48', team: 'TEAM GII', starName: 'CGT48-蔡佩宸' }, 'G队'),
  false,
);

// 2. buildGlobalFeedTabs merges missing active teams (e.g. TEAM K) and excludes graduated-only teams
const mergedTabs = Array.from(
  buildGlobalFeedTabs(
    ['全部', '推荐', 'SNH48', 'GNZ48', 'CKG48', 'CGT48', 'TEAM G', 'TEAM C'],
    [
      { id: '1', ownerName: '陈韵佳', groupName: 'CKG48', team: 'TEAM K', state: 'active' },
      { id: '2', ownerName: '郭兆媛', groupName: 'CGT48', team: 'TEAM CII', state: 'active' },
      { id: '3', ownerName: '蔡佩宸', groupName: 'CGT48', team: 'TEAM GII', state: 'active' },
      { id: '4', ownerName: '旧成员', groupName: 'SNH48', team: 'TEAM XII', state: 'graduated' },
      { id: '5', ownerName: '毕业生', groupName: 'SNH48', team: '荣誉毕业生', state: 'graduated' },
    ],
  ),
);
assert.ok(mergedTabs.includes('TEAM K'), 'active TEAM K must appear in GlobalFeed tabs');
assert.ok(mergedTabs.includes('TEAM CII'), 'active TEAM CII must appear in GlobalFeed tabs');
assert.ok(mergedTabs.includes('TEAM GII'), 'active TEAM GII must appear in GlobalFeed tabs');
assert.ok(!mergedTabs.includes('TEAM XII'), 'graduated-only historical teams must not be added');
assert.ok(!mergedTabs.includes('全部') && !mergedTabs.includes('推荐'));

// 3. Video message type filter support
assert.equal(matchesGlobalFeedMsgType(3, 'video'), true);
assert.equal(matchesGlobalFeedMsgType(3, 'all'), true);
assert.equal(matchesGlobalFeedMsgType(3, 'image'), false);
assert.equal(matchesGlobalFeedMsgType(1, 'video'), false);

// 4. Realtime & list item enrichment consistency
const memberK = {
  id: '105710061',
  ownerName: 'CKG48-陈韵佳',
  groupName: 'CKG48',
  team: 'TEAM K',
  serverId: '5001',
  channelId: '7079249',
  yklzId: '9079249',
  avatar: '/a.jpg',
};
const enrichedRealtime = enrichGlobalFeedItem(
  {
    id: 'rt-1',
    serverId: '5001',
    channelId: '9079249',
    starName: 'CKG48-陈韵佳',
    msg: '[视频消息]',
    msgType: 0,
    time: 1700000001000,
  },
  {
    memberById: new Map([[memberK.id, memberK]]),
    memberByChannelId: new Map([
      [memberK.channelId, memberK],
      [memberK.yklzId, memberK],
    ]),
    memberByServerId: new Map([[memberK.serverId, memberK]]),
  },
  (s) => String(s || '').replace(/^CKG48-/, ''),
  (_t, msg) => (msg === '[视频消息]' ? 3 : 0),
);
assert.equal(enrichedRealtime.memberId, '105710061');
assert.equal(enrichedRealtime.team, 'TEAM K');
assert.equal(enrichedRealtime.roomKind, 'small');
assert.equal(enrichedRealtime.msgType, 3);
assert.equal(matchesGlobalFeedTab(enrichedRealtime, 'TEAM K'), true);
assert.equal(matchesGlobalFeedMsgType(enrichedRealtime.msgType, 'video'), true);

// 5. globalRoomFeed: immediate refresh notify, metadata preservation, >300 pagination & cap termination
/** @type {(key: string, limit: number, anchor: number) => Promise<any[]>} */
let fetchHistoryHandler = async (_key, _limit, _anchor) => [];
const stored = new Map();
const globalFeedMod = { exports: {} };
vm.runInNewContext(transpile('src/services/globalRoomFeed.ts'), {
  exports: globalFeedMod.exports,
  module: globalFeedMod,
  Date,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  console,
  require: (id) => {
    if (id === '@react-native-async-storage/async-storage') {
      return {
        default: {
          getItem: async (k) => stored.get(k) ?? null,
          setItem: async (k, v) => {
            stored.set(k, v);
          },
          removeItem: async (k) => {
            stored.delete(k);
          },
        },
      };
    }
    if (id === 'react-native') return { AppState: null };
    if (id === '../native/PocketNimChatroom') {
      return {
        chatroomConnectChannelAuto: async () => {},
        chatroomDisconnectChannel: () => {},
        chatroomFetchChannelHistory: (key, limit, anchor) =>
          fetchHistoryHandler(key, limit, anchor),
        isPocketNimChatroomAvailable: () => true,
        onChatroomChannelMessage: () => () => {},
        onChatroomChannelStatus: () => () => {},
      };
    }
    if (id === './pocketNim/credentials') {
      return { loadNimCredentials: async () => ({ accid: 'acc_1', token: 'tok_1' }) };
    }
    if (id === './pocketNim/session') {
      return {
        getNimSessionEpoch: () => 1,
        subscribeNimSession: () => () => {},
      };
    }
    if (id === '../store') {
      return {
        useMemberStore: { getState: () => ({ members: [memberK] }) },
        useSettingsStore: { getState: () => ({ settings: { p48Token: 'tok-test' } }) },
      };
    }
    if (id === '../utils/pocketToken') {
      return { normalizePocketToken: (raw) => String(raw || '').trim() };
    }
    if (id === '../utils/runtimeLog') {
      return { logInfo: () => {}, logWarn: () => {} };
    }
    throw new Error(`unexpected require: ${id}`);
  },
});

const feedApi = globalFeedMod.exports;
const makeWireMsg = (idx, time, overrides = {}) => ({
  uuid: `msg-${idx}`,
  msgType: 100,
  text: '',
  fromNick: 'sys',
  time,
  ext: JSON.stringify({
    serverId: '5001',
    channelId: '7079249',
    starName: 'CKG48-陈韵佳',
    msg: `消息 ${idx}`,
    msgType: 0,
    ...overrides,
  }),
  customRaw: '',
});

const baseTs = 1760000000000;
fetchHistoryHandler = async (_key, limit, anchor) => {
  if (anchor === 0) {
    return [makeWireMsg(1, baseTs)];
  }
  return [];
};
await feedApi.startGlobalRoomFeed();
assert.equal(feedApi.getGlobalFeedSnapshot().items.length, 1);

// Refresh notifies immediately and preserves existing metadata
let notifiedCount = 0;
let latestSnapLen = 0;
const unsub = feedApi.subscribeGlobalRoomFeed((snap) => {
  notifiedCount += 1;
  latestSnapLen = snap.items.length;
});
const beforeNotify = notifiedCount;
fetchHistoryHandler = async () => [makeWireMsg(2, baseTs + 1000)];
await feedApi.refreshGlobalRoomFeed();
assert.ok(notifiedCount > beforeNotify, 'refreshGlobalRoomFeed must notify listeners immediately');
assert.equal(latestSnapLen, 2);
unsub();

// Pagination past 300 works, and once 1200 in-memory cap is reached, older page terminates hasMoreHistory cleanly
const initial1200 = Array.from({ length: 1200 }, (_, i) => ({
  uuid: `bulk-${i}`,
  serverId: '5001',
  channelId: '7079249',
  ownerId: '105710061',
  starName: 'CKG48-陈韵佳',
  msg: `历史 ${i}`,
  msgType: 0,
  time: baseTs - i * 1000,
}));
feedApi.ingestExternalGlobalFeedItems(initial1200, { emitRealtime: false });
assert.equal(feedApi.getGlobalFeedSnapshot().items.length, 1200);

fetchHistoryHandler = async (_key, _limit, anchor) => [
  makeWireMsg(9991, anchor - 5000),
  makeWireMsg(9992, anchor - 6000),
];
const addedBeyondCap = await feedApi.loadMoreGlobalRoomFeedHistory();
assert.equal(addedBeyondCap, 0, 'items sliced off by MAX_FEED_ITEMS must not report added > 0');
assert.equal(
  feedApi.getGlobalFeedSnapshot().hasMoreHistory,
  false,
  'hasMoreHistory must flip false when older items cannot be retained past cap',
);

// 6. Contract checks across screens & native headroom
const globalFeedScreenSrc = fs.readFileSync(
  path.join(root, 'src/screens/GlobalFeedScreen.tsx'),
  'utf8',
);
assert.match(globalFeedScreenSrc, /key:\s*'video'\s+as\s+const/);
assert.match(globalFeedScreenSrc, /matchesGlobalFeedTab/);
assert.match(globalFeedScreenSrc, /removeClippedSubviews=\{false\}/);
assert.match(globalFeedScreenSrc, /t\('加载更早消息'\)/);

const followedRoomsSrc = fs.readFileSync(
  path.join(root, 'src/screens/FollowedRoomsScreen.tsx'),
  'utf8',
);
assert.match(
  followedRoomsSrc,
  /if\s*\(!includeFans\s*&&\s*qc\.list\.length\s*===\s*0\s*&&\s*qc\.hasMore\)/,
);

const pmSrc = fs.readFileSync(path.join(root, 'src/screens/PrivateMessagesScreen.tsx'), 'utf8');
assert.doesNotMatch(pmSrc, /\bisDeletedMessage\b/);
assert.match(pmSrc, /\bisHiddenControlMessage\b/);

const androidChatroomClient = fs.readFileSync(
  path.join(root, 'android/app/src/main/java/com/yk1z/yayamsg/nim/NimChatroomClient.kt'),
  'utf8',
);
assert.match(androidChatroomClient, /System\.currentTimeMillis\(\)\s*\+\s*60_000L/);

const iosChatroomClient = fs.readFileSync(
  path.join(root, 'ios-native/YayaNative/NimChatroomClient.swift'),
  'utf8',
);
assert.match(iosChatroomClient, /NimProtocol\.nowMs\(\)\s*\+\s*60_000/);

console.log(
  '[PASS] global-feed-filter, pagination cap, room fallback, PM control filter & 13/9 headroom',
);
