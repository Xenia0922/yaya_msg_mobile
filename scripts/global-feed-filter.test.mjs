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
  buildActiveGlobalFeedGroups,
  buildActiveTeamsForGroup,
  buildGlobalFeedTabs,
  enrichGlobalFeedItem,
  matchesGlobalFeedGroupAndTeam,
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

// 2. buildGlobalFeedTabs & two-level active group/team builders drop dead/inactive groups
const sampleMembers = [
  { id: '1', ownerName: '陈韵佳', groupName: 'CKG48', team: 'TEAM K', state: 'active' },
  { id: '2', ownerName: '郭兆媛', groupName: 'CGT48', team: 'TEAM CII', state: 'active' },
  { id: '3', ownerName: '蔡佩宸', groupName: 'CGT48', team: 'TEAM GII', state: 'active' },
  { id: '4', ownerName: '旧成员', groupName: 'SNH48', team: 'TEAM XII', state: 'graduated' },
  { id: '5', ownerName: '毕业生', groupName: 'SNH48', team: '荣誉毕业生', state: 'graduated' },
  { id: '6', ownerName: '在役成员', groupName: 'SNH48', team: 'TEAM SII', state: 'active' },
  { id: '7', ownerName: '北芭成员', groupName: 'BEJ48', team: 'TEAM B', state: 'active' },
  { id: '8', ownerName: '北芭旧队', groupName: 'BEJ48', team: 'TEAM J', state: 'graduated' },
  { id: '9', ownerName: '沈阳旧团', groupName: 'SHY48', team: 'TEAM SIII', state: 'graduated' },
  { id: '10', ownerName: '综艺项目', groupName: '燃烧吧团魂', team: '燃烧吧团魂', state: 'active' },
  { id: '11', ownerName: 'IDFT挂名', groupName: 'IDFT', team: 'IDFT', state: 'active' },
];
const activeGroups = Array.from(buildActiveGlobalFeedGroups(sampleMembers));
assert.deepEqual(activeGroups, ['SNH48', 'BEJ48', 'CKG48', 'CGT48']);
assert.ok(!activeGroups.includes('SHY48'));
assert.ok(!activeGroups.includes('IDFT'));
assert.ok(!activeGroups.includes('燃烧吧团魂'));

const bejTeams = Array.from(buildActiveTeamsForGroup('BEJ48', sampleMembers));
assert.deepEqual(bejTeams, ['TEAM B']);
const cgtTeams = Array.from(buildActiveTeamsForGroup('CGT48', sampleMembers));
assert.deepEqual(cgtTeams, ['TEAM CII', 'TEAM GII']);

assert.equal(
  matchesGlobalFeedGroupAndTeam(
    { groupName: 'SNH48', team: '预备生', starName: 'SNH48-甲' },
    'SNH48',
    '预备生',
  ),
  true,
);
assert.equal(
  matchesGlobalFeedGroupAndTeam(
    { groupName: 'GNZ48', team: '预备生', starName: 'GNZ48-乙' },
    'SNH48',
    '预备生',
  ),
  false,
);

const mergedTabs = Array.from(
  buildGlobalFeedTabs(
    [
      '全部',
      '推荐',
      'SNH48',
      'GNZ48',
      'BEJ48',
      'CKG48',
      'CGT48',
      'SHY48',
      'IDFT',
      '明星殿堂',
      'TEAM G',
      'TEAM C',
      'TEAM J',
    ],
    sampleMembers,
  ),
);
assert.ok(mergedTabs.includes('TEAM K'), 'active TEAM K must appear in GlobalFeed tabs');
assert.ok(mergedTabs.includes('TEAM CII'), 'active TEAM CII must appear in GlobalFeed tabs');
assert.ok(mergedTabs.includes('TEAM GII'), 'active TEAM GII must appear in GlobalFeed tabs');
assert.ok(!mergedTabs.includes('TEAM XII'), 'graduated-only historical teams must not be added');
assert.ok(!mergedTabs.includes('TEAM J'), 'disbanded TEAM J must be dropped');
assert.ok(!mergedTabs.includes('SHY48') && !mergedTabs.includes('明星殿堂'));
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

// 5. globalRoomFeed: immediate refresh notify, metadata preservation, >300 pagination & cap termination, QChat backfill & semantic dedup
/** @type {(key: string, limit: number, anchor: number) => Promise<any[]>} */
let fetchHistoryHandler = async (_key, _limit, _anchor) => [];
/** @type {() => Promise<void>} */
let connectAutoHandler = async () => {};
let disconnectCount = 0;
/** @type {(params: any) => Promise<any[]>} */
let qchatHistoryHandler = async (_params) => [];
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
    if (id === '../native/PushNotify') {
      return { drainGlobalFeedSpool: async () => [] };
    }
    if (id === './pocketNim/qchat') {
      return { fetchQChatRoomHistory: (params) => qchatHistoryHandler(params) };
    }
    if (id === '../native/PocketNimChatroom') {
      return {
        chatroomConnectChannelAuto: () => connectAutoHandler(),
        chatroomDisconnectChannel: () => {
          disconnectCount += 1;
        },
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

// QChat backfill merges member messages, ignores fan/control messages, and deduplicates against 59260116
await feedApi.clearGlobalFeedHistory();
feedApi.ingestExternalGlobalFeedItems(
  [
    {
      uuid: 'broadcast-1',
      serverId: '5001',
      channelId: '7079249',
      ownerId: '105710061',
      starName: 'CKG48-陈韵佳',
      msg: '大家晚安呀',
      msgType: 0,
      time: baseTs,
    },
  ],
  { emitRealtime: false },
);
qchatHistoryHandler = async () => [
  // Duplicate of broadcast-1 within 1.5s -> must dedup cleanly
  {
    msgIdServer: 'qc-dup',
    serverId: 5001,
    channelId: 7079249,
    time: baseTs + 1500,
    text: '大家晚安呀',
    messageType: 'TEXT',
    ext: { user: { userId: '105710061', roleId: 3, isStar: true } },
  },
  // Distinct member message -> must be added
  {
    msgIdServer: 'qc-new',
    serverId: 5001,
    channelId: 7079249,
    time: baseTs - 60_000,
    text: '刚排练完',
    messageType: 'TEXT',
    ext: { user: { userId: '105710061', roleId: 3, isStar: true } },
  },
  // Fan message -> must be skipped
  {
    msgIdServer: 'qc-fan',
    serverId: 5001,
    channelId: 7079249,
    time: baseTs - 30_000,
    text: '粉丝弹幕',
    messageType: 'TEXT',
    ext: { user: { userId: '999999', roleId: 1, isStar: false } },
  },
  // Control message -> must be skipped
  {
    msgIdServer: 'qc-ctrl',
    serverId: 5001,
    channelId: 7079249,
    time: baseTs - 10_000,
    text: '',
    messageType: 'ESSENCE_OPERATE',
    ext: { user: { userId: '105710061', roleId: 3, isStar: true } },
  },
];
const qchatAdded = await feedApi.backfillFollowedGlobalFeedFromQChat(['105710061'], {
  force: true,
});
assert.equal(qchatAdded, 1, 'QChat backfill should add only the distinct member message');
assert.equal(feedApi.getGlobalFeedSnapshot().items.length, 2);

// Bug 6: loadMoreGlobalRoomFeedHistory computes anchorTime only from non-qchat: items
const capturedAnchors = [];
fetchHistoryHandler = async (_key, _limit, anchor) => {
  capturedAnchors.push(anchor);
  return [];
};
await feedApi.clearGlobalFeedHistory();
feedApi.ingestExternalGlobalFeedItems(
  [
    {
      uuid: 'bc-anchor',
      serverId: '5001',
      channelId: '7079249',
      ownerId: '105710061',
      starName: 'CKG48-陈韵佳',
      msg: '广播锚点',
      msgType: 0,
      time: baseTs - 10_000,
    },
    {
      uuid: 'qchat:old-backfill',
      serverId: '5001',
      channelId: '7079249',
      ownerId: '105710061',
      starName: 'CKG48-陈韵佳',
      msg: '旧回填',
      msgType: 0,
      time: baseTs - 5_000_000,
    },
  ],
  { emitRealtime: false },
);
await feedApi.loadMoreGlobalRoomFeedHistory();
assert.equal(
  capturedAnchors[0],
  baseTs - 10_000,
  'loadMoreGlobalRoomFeedHistory must ignore qchat: items when computing 13/9 anchorTime',
);

capturedAnchors.length = 0;
await feedApi.clearGlobalFeedHistory();
feedApi.ingestExternalGlobalFeedItems(
  [
    {
      uuid: 'qchat:only-backfill',
      serverId: '5001',
      channelId: '7079249',
      ownerId: '105710061',
      starName: 'CKG48-陈韵佳',
      msg: '唯一旧回填',
      msgType: 0,
      time: baseTs - 5_000_000,
    },
  ],
  { emitRealtime: false },
);
await feedApi.loadMoreGlobalRoomFeedHistory();
assert.equal(
  capturedAnchors[0],
  0,
  'when only qchat: items exist, anchorTime must fall back to 0 cleanly',
);

// Bug 8: distinct non-placeholder messages with same msgType > 0 within 2s must NOT collapse
await feedApi.clearGlobalFeedHistory();
feedApi.ingestExternalGlobalFeedItems(
  [
    {
      uuid: 'flip-1',
      serverId: '5001',
      channelId: '7079249',
      ownerId: '105710061',
      starName: 'CKG48-陈韵佳',
      msg: '谢谢宝宝',
      msgType: 10,
      time: baseTs,
    },
    {
      uuid: 'flip-2',
      serverId: '5001',
      channelId: '7079249',
      ownerId: '105710061',
      starName: 'CKG48-陈韵佳',
      msg: '晚上见呀',
      msgType: 10,
      time: baseTs + 800,
    },
    {
      uuid: 'flip-placeholder',
      serverId: '5001',
      channelId: '7079249',
      ownerId: '105710061',
      starName: 'CKG48-陈韵佳',
      msg: '[翻牌回复]',
      msgType: 10,
      time: baseTs + 1000,
    },
  ],
  { emitRealtime: false },
);
assert.equal(
  feedApi.getGlobalFeedSnapshot().items.length,
  2,
  'distinct non-placeholder texts with same msgType > 0 within 2s must be kept, placeholder collapses',
);

// Bug 7: refreshGlobalRoomFeed replaces hanging connectInFlight instead of awaiting aborted promise
feedApi.stopGlobalRoomFeed();
let connectCalls = 0;
/** @type {() => void} */
let releaseFirstConnect = () => {};
connectAutoHandler = () => {
  connectCalls += 1;
  if (connectCalls === 1) {
    return new Promise((resolve) => {
      releaseFirstConnect = resolve;
    });
  }
  return Promise.resolve();
};
const firstStart = feedApi.startGlobalRoomFeed();
await new Promise((r) => setTimeout(r, 10));
assert.equal(connectCalls, 1);
const disconnectsBefore = disconnectCount;
const refreshPromise = feedApi.refreshGlobalRoomFeed();
await refreshPromise;
assert.equal(connectCalls, 2, 'refreshGlobalRoomFeed must start a fresh connection');
assert.ok(disconnectCount > disconnectsBefore);
assert.equal(feedApi.getGlobalFeedSnapshot().status, 'connected');
releaseFirstConnect();
await firstStart;
assert.equal(feedApi.getGlobalFeedSnapshot().status, 'connected');
connectAutoHandler = async () => {};

// 6. Contract checks across screens & native headroom
const globalFeedScreenSrc = fs.readFileSync(
  path.join(root, 'src/screens/GlobalFeedScreen.tsx'),
  'utf8',
);
assert.match(globalFeedScreenSrc, /key:\s*'video'\s+as\s+const/);
assert.match(globalFeedScreenSrc, /matchesGlobalFeedGroupAndTeam/);
assert.match(globalFeedScreenSrc, /buildActiveGlobalFeedGroups/);
assert.match(globalFeedScreenSrc, /backfillFollowedGlobalFeedFromQChat/);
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
