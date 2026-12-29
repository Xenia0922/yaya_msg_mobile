import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function load(relPath, imports = {}) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (name) => {
      if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
      return imports[name];
    },
    setTimeout,
    clearTimeout,
    Date,
    console,
  });
  return module.exports;
}

const membersMod = load('../src/utils/members.ts');
const typesMod = load('../src/services/pocketNim/types.ts');
const htmlMod = load('../src/utils/html.ts');
const runtimeLogMod = { logInfo: () => {}, logWarn: () => {}, logError: () => {} };
const codecMod = load('../src/services/pocketNim/codec.ts', {
  './types': typesMod,
  '../../utils/html': htmlMod,
  '../../utils/members': membersMod,
  '../../utils/runtimeLog': runtimeLogMod,
});

// 1. Official team colors normalization + WCAG-AA light/dark badge colors
assert.equal(membersMod.normalizeHexColor('a1d5ed'), '#a1d5ed');
assert.equal(membersMod.normalizeHexColor('#F39800'), '#f39800');
assert.equal(membersMod.normalizeHexColor('invalid'), '');
const lightColors = membersMod.resolveTeamBadgeColors('#91ccff', false);
const darkColors = membersMod.resolveTeamBadgeColors('#91ccff', true);
assert.ok(lightColors && lightColors.bg.includes('rgba(145, 204, 255'));
assert.ok(darkColors && darkColors.text.startsWith('rgb('));

// 2. allstaraccid + userId star-drop-in detection in codec.ts
const sampleMember = membersMod.normalizeMember({
  id: '601234',
  ownerName: 'SNH48-测试成员',
  serverId: '33543161',
  channelId: '41570757',
  team: 'TEAM SII',
  groupName: 'SNH48',
  teamColor: '#a1d5ed',
  accId: 'acc_star_601234',
});
membersMod.indexMembers([sampleMember]);

assert.equal(membersMod.findMemberByAccId('acc_star_601234')?.ownerName, 'SNH48-测试成员');
assert.equal(membersMod.findMemberByUserId('601234')?.teamColor, '#a1d5ed');

const dropInByAccId = codecMod.parseChatroomMessage({
  type: 'text',
  uuid: 'u1',
  fromAccount: 'acc_star_601234',
  fromNick: '某马甲',
  text: '空降直播间啦',
  time: 1730000000000,
  ext: JSON.stringify({
    messageType: 'BARRAGE_NORMAL',
    text: '空降直播间啦',
    user: { nickName: '某马甲' },
  }),
});
assert.equal(dropInByAccId?.isMemberStar, true);
assert.equal(dropInByAccId?.starTeam, 'TEAM SII');
assert.equal(dropInByAccId?.starTeamColor, '#a1d5ed');

const normalFan = codecMod.parseChatroomMessage({
  type: 'text',
  uuid: 'u2',
  fromAccount: 'fan_999',
  fromNick: '普通粉丝',
  text: '晚上好',
  time: 1730000001000,
  ext: JSON.stringify({
    messageType: 'BARRAGE_NORMAL',
    text: '晚上好',
    user: { userId: '9999999', nickName: '普通粉丝' },
  }),
});
assert.equal(Boolean(normalFan?.isMemberStar), false);

// 3. Global room 59260116 parser + deterministic ID + session reset isolation
let fakeEpoch = 1;
const sessionListeners = new Set();
let disconnectCalls = 0;
let onMessageCb = null;

const globalFeedMod = load('../src/services/globalRoomFeed.ts', {
  '../native/PocketNimChatroom': {
    chatroomConnectChannelAuto: async () => {},
    chatroomDisconnectChannel: () => {
      disconnectCalls += 1;
    },
    chatroomFetchChannelHistory: async () => [
      {
        uuid: 'seed-1',
        msgType: 100,
        text: '',
        fromNick: 'sys',
        time: 1730000005000,
        ext: JSON.stringify({
          serverId: 33543161,
          channelId: 41570757,
          starName: 'SNH48-测试成员',
          msg: '历史首条',
          msgType: 0,
        }),
        customRaw: '',
      },
    ],
    isPocketNimChatroomAvailable: () => true,
    onChatroomChannelMessage: (_key, cb) => {
      onMessageCb = cb;
      return () => {
        onMessageCb = null;
      };
    },
    onChatroomChannelStatus: () => () => {},
  },
  './pocketNim/credentials': {
    loadNimCredentials: async () => ({ accid: 'acc_user_1', token: 'tok_1' }),
  },
  './pocketNim/session': {
    getNimSessionEpoch: () => fakeEpoch,
    subscribeNimSession: (fn) => {
      sessionListeners.add(fn);
      return () => sessionListeners.delete(fn);
    },
  },
  '../store': {
    useMemberStore: { getState: () => ({ members: [sampleMember] }) },
    useSettingsStore: { getState: () => ({ settings: { p48Token: 'tok-test' } }) },
  },
  '../utils/pocketToken': { normalizePocketToken: (raw) => String(raw || '').trim() },
  '../utils/runtimeLog': runtimeLogMod,
});

const parsedFeed = globalFeedMod.parseGlobalFeedMessage(
  {
    uuid: 'feed-1',
    msgType: 100,
    text: '',
    fromNick: 'system',
    time: 1730000005000,
    ext: JSON.stringify({
      serverId: 33543161,
      channelId: 41570757,
      starName: 'SNH48-测试成员',
      msg: '今天公演结束啦！',
      msgType: 0,
    }),
    customRaw: '',
  },
  [sampleMember],
);
assert.ok(parsedFeed);
assert.equal(parsedFeed.memberId, '601234');
assert.equal(parsedFeed.teamColor, '#a1d5ed');
assert.equal(parsedFeed.msg, '今天公演结束啦！');

// Missing uuid + missing timestamp must still yield stable identical ID across re-parses
const noUuidA = globalFeedMod.parseGlobalFeedMessage(
  {
    uuid: '',
    msgType: 100,
    text: '',
    fromNick: '',
    time: 0,
    ext: JSON.stringify({
      serverId: 33543161,
      channelId: 41570757,
      starName: 'SNH48-测试成员',
      msg: '无时间戳去重测试',
      msgType: 0,
    }),
    customRaw: '',
  },
  [sampleMember],
);
const noUuidB = globalFeedMod.parseGlobalFeedMessage(
  {
    uuid: '',
    msgType: 100,
    text: '',
    fromNick: '',
    time: 0,
    ext: JSON.stringify({
      serverId: 33543161,
      channelId: 41570757,
      starName: 'SNH48-测试成员',
      msg: '无时间戳去重测试',
      msgType: 0,
    }),
    customRaw: '',
  },
  [sampleMember],
);
assert.equal(noUuidA?.id, noUuidB?.id);

// Verify start -> seed -> session reset clears stale items and disconnects
await globalFeedMod.startGlobalRoomFeed();
assert.equal(globalFeedMod.getGlobalFeedSnapshot().items.length, 1);
assert.ok(typeof onMessageCb === 'function');
fakeEpoch += 1;
for (const fn of sessionListeners) fn(fakeEpoch);
assert.equal(globalFeedMod.getGlobalFeedSnapshot().items.length, 0);
assert.ok(disconnectCalls >= 1);

// 4. roomBubbles hydrateOfficialBubbleCatalog + status=0 filter
const kvStore = new Map();
kvStore.set(
  'yaya_bubble_db_v1',
  JSON.stringify({
    clientTime: 1700000000000,
    entries: {
      101: {
        bubbleId: '101',
        bubbleName: '樱花气泡',
        androidUrl: '/bubble/101.png',
        iosUrl: '',
        status: 1,
        updateTime: 1700000000000,
      },
      102: {
        bubbleId: '102',
        bubbleName: '已下架气泡',
        androidUrl: '/bubble/102.png',
        iosUrl: '',
        status: 0,
        updateTime: 1700000000000,
      },
    },
  }),
);
const asyncStorageMock = {
  getItem: async (k) => kvStore.get(k) ?? null,
  setItem: async (k, v) => {
    kvStore.set(k, v);
  },
};
const bubblesMod = load('../src/services/roomBubbles.ts', {
  '@react-native-async-storage/async-storage': {
    __esModule: true,
    default: asyncStorageMock,
    ...asyncStorageMock,
  },
  '../api/pocket48': {
    default: {
      getRoomBubbles: async () => ({ content: [] }),
      getBubbleDbClient: async () => ({ content: [] }),
    },
  },
});
await bubblesMod.hydrateOfficialBubbleCatalog();
assert.equal(bubblesMod.resolveBubbleById('101')?.bubbleName, '樱花气泡');
assert.equal(bubblesMod.resolveBubbleById('102'), null);

// 5. AccountCenter parsers against real live Pocket48 response fixtures
const acMod = load('../src/utils/accountCenter.ts');

// 5a. user/exp exact level progress math (Lv.1, exp=13, levelExpInfo[0]=148 -> 9%, remaining=135)
const expParsed = acMod.parseExpPayload({
  content: {
    exp: 13,
    level: 1,
    levelExpInfo: [148, 348, 848, 1848],
    taskList: [
      { title: '每日礼包', content: '+1点/次' },
      { title: '充值', content: '+1点/10鸡腿' },
    ],
  },
});
assert.equal(expParsed.level, 1);
assert.equal(expParsed.nextLevelTarget, 148);
assert.equal(expParsed.remainingExp, 135);
assert.equal(expParsed.progressPercent, 9);
assert.equal(expParsed.rules.length, 2);
assert.equal(expParsed.rules[0].reward, '+1点/次');

// Lv.2 exp=248 -> floor=148, target=348, remaining=100, progress=50%
const expLv2 = acMod.parseExpPayload({
  content: { exp: 248, level: 2, levelExpInfo: [148, 348, 848] },
});
assert.equal(expLv2.currentLevelFloor, 148);
assert.equal(expLv2.nextLevelTarget, 348);
assert.equal(expLv2.remainingExp, 100);
assert.equal(expLv2.progressPercent, 50);

// 5b. user/money/log empty list with non-zero next must NOT advertise hasMore
const emptyMoney = acMod.parseMoneyLogPayload(
  { content: { list: [], next: '1338120818260967400' } },
  '0',
  20,
);
assert.equal(emptyMoney.entries.length, 0);
assert.equal(emptyMoney.nextCursor, null);

// DrumstickSourceBean operateType 0=income(+), 1=expense(-), details/tag mapping
const filledMoney = acMod.parseMoneyLogPayload(
  {
    content: {
      list: [
        {
          logId: '1001',
          details: '充值鸡腿',
          tag: '充值',
          money: 100,
          operateType: 0,
          createAt: 1796950547150,
        },
        {
          logId: '1002',
          details: '翻牌提问',
          tag: '消费',
          money: 50,
          operateType: 1,
          createAt: 1796950547150,
        },
      ],
      next: '1002',
    },
  },
  '0',
  2,
);
assert.equal(filledMoney.entries[0].deltaText, '+100');
assert.equal(filledMoney.entries[1].deltaText, '-50');
assert.equal(filledMoney.entries[1].title, '翻牌提问');
assert.equal(filledMoney.nextCursor, '1002');

// 5c. user/support/log page 1 sets balance, page 2 ignores balance=0 and pages by last logId
const supP1 = acMod.parseSupportLogPayload(
  {
    content: {
      balance: 13,
      log: [
        {
          subject: '每日礼包',
          supportNum: 1,
          createAt: 1796950547156,
          logId: '1338070832246493200',
        },
        {
          subject: '观看直播',
          supportNum: 1,
          createAt: 1796908258288,
          logId: '1337893459811176400',
        },
      ],
    },
  },
  '0',
  true,
  2,
);
assert.equal(supP1.balance, 13);
assert.equal(supP1.nextCursor, '1337893459811176400');

const supP2 = acMod.parseSupportLogPayload(
  {
    content: {
      balance: 0,
      log: [
        {
          subject: '每日礼包',
          supportNum: 1,
          createAt: 1796832293009,
          logId: '1337574837427441700',
        },
      ],
    },
  },
  '1337893459811176400',
  false,
  2,
);
assert.equal(supP2.balance, null);
assert.equal(supP2.nextCursor, null);

// 5d. user/badge parses userHas boolean + levelBadgeShow + achievementBadge
const badgeParsed = acMod.parseBadgesPayload({
  content: {
    levelBadgeShow: 1,
    achievementBadgeShow: 0,
    levelBadge: [
      {
        badgeId: 1,
        badgeName: '吃瓜聚聚',
        description: '测试描述',
        condition: 'Level 1',
        smallPic: '/mediasource/badge/small/cgjj_1_s.png',
        bigPic: '/mediasource/badge/big/cgjj_1_l.png',
        greyPic: '/mediasource/badge/grey/cgjj_1_g.png',
        userHas: true,
        createAt: 1795085962419,
      },
      {
        badgeId: 2,
        badgeName: '萌新聚聚',
        smallPic: '/mediasource/badge/small/mxjj_1_s.png',
        bigPic: '/mediasource/badge/big/mxjj_1_l.png',
        greyPic: '/mediasource/badge/grey/mxjj_1_g.png',
        userHas: false,
        createAt: 0,
      },
    ],
    achievementBadge: [
      {
        badgeId: 99,
        badgeName: '成就测试',
        greyPic: '/mediasource/badge/grey/a.png',
        userHas: false,
        createAt: 0,
      },
    ],
  },
});
assert.equal(badgeParsed.unlockedCount, 1);
assert.equal(badgeParsed.totalCount, 3);
assert.equal(badgeParsed.levelBadges[0].unlocked, true);
assert.equal(badgeParsed.levelBadges[0].isShown, true);
assert.equal(
  badgeParsed.levelBadges[0].imageUrl,
  'https://source.48.cn/mediasource/badge/big/cgjj_1_l.png',
);
assert.equal(badgeParsed.levelBadges[1].unlocked, false);
assert.equal(
  badgeParsed.levelBadges[1].imageUrl,
  'https://source.48.cn/mediasource/badge/grey/mxjj_1_g.png',
);

// 6. 架构加固回归：零依赖 json.ts + 断开 store/appUpdate ↔ utils/data ↔ i18n 循环依赖
const jsonMod = load('../src/utils/json.ts');
const bigParsed = jsonMod.parseMaybeJson('{"id":1338120818260967425,"nested":{"ok":true}}');
assert.equal(bigParsed.id, '1338120818260967425');
assert.equal(bigParsed.nested.ok, true);
assert.equal(jsonMod.parseMaybeJson('not-json'), null);

const storeSrc = readFileSync(new URL('../src/store/index.ts', import.meta.url), 'utf8');
const appUpdateSrc = readFileSync(new URL('../src/utils/appUpdate.ts', import.meta.url), 'utf8');
assert.ok(
  !/from\s+['"]\.\.\/utils\/data['"]/.test(storeSrc),
  'store/index.ts 不得再依赖 utils/data',
);
assert.ok(
  !/from\s+['"]\.\/data['"]/.test(appUpdateSrc),
  'utils/appUpdate.ts 不得再依赖 utils/data',
);

// 7. useGlobalFeedBridge 纯函数回归：深链解析与全服预览增量更新
const bridgeMod = load('../src/screens/followedRooms/useGlobalFeedBridge.ts', {
  react: { useEffect: () => {}, useRef: (v) => ({ current: v }) },
  '@react-navigation/native': { useRoute: () => ({ params: undefined }) },
  '../../services/globalRoomFeed': {
    onGlobalFeedRealtimeItem: () => () => {},
    retainGlobalRoomFeed: () => () => {},
  },
  '../../services/roomBubbles': { hydrateOfficialBubbleCatalog: async () => {} },
  '../../store': { useMemberStore: { getState: () => ({ members: [] }) } },
  './messageUtils': { getMessageTime: (m) => Number(m?.msgTime || 0) },
});
const deepSmall = bridgeMod.resolveDeepLinkRoomTarget({ openChannelId: '990022' }, [
  { id: '1', name: 'M1', channelId: '990011', yklzId: '990022', serverId: '8800' },
]);
assert.equal(deepSmall?.member?.id, '1');
assert.equal(deepSmall?.mode, 'small');

const initFollowed = [
  {
    memberId: '1',
    member: { id: '1', name: 'M1', channelId: '990011', yklzId: '990022', serverId: '8800' },
    lastMessage: { msgTime: 1000 },
    lastSmallMessage: { msgTime: 1000 },
  },
];
const feedItem = {
  id: 'g1',
  channelId: '990011',
  serverId: '8800',
  starName: 'M1',
  memberId: '1',
  msg: '新消息',
  time: 2000,
};
const synth = bridgeMod.buildSyntheticGlobalRoomMessage(feedItem);
const updatedFollowed = bridgeMod.applyGlobalFeedItemToFollowed(
  initFollowed,
  feedItem,
  synth,
  (m) => Number(m?.msgTime || 0),
);
assert.notEqual(updatedFollowed, initFollowed);
assert.equal(updatedFollowed[0].lastMessage.bodys, '新消息');
const noopFollowed = bridgeMod.applyGlobalFeedItemToFollowed(
  updatedFollowed,
  { ...feedItem, time: 1500 },
  synth,
  (m) => Number(m?.msgTime || 0),
);
assert.equal(noopFollowed, updatedFollowed, '旧时间戳不应触发列表引用重建');

// 7. GlobalFeed msgType placeholder auto-inference
assert.equal(globalFeedMod.inferFeedMsgType(0, '[图片消息]'), 1);
assert.equal(globalFeedMod.inferFeedMsgType(0, '[语音消息]'), 2);
assert.equal(globalFeedMod.inferFeedMsgType(0, '[视频消息]'), 3);
assert.equal(globalFeedMod.inferFeedMsgType(0, '[翻牌回复]'), 4);
assert.equal(globalFeedMod.inferFeedMsgType(0, '[礼物回复]'), 7);
assert.equal(globalFeedMod.inferFeedMsgType(0, '[回复消息]'), 7);
assert.equal(globalFeedMod.inferFeedMsgType(4, '回复 小明：哈哈'), 7);
assert.equal(globalFeedMod.inferFeedMsgType(4, '[翻牌回复]'), 4);
assert.equal(globalFeedMod.inferFeedMsgType(0, '[表情消息]'), 5);
assert.equal(globalFeedMod.inferFeedMsgType(0, '[直播通知]'), 6);
assert.equal(globalFeedMod.inferFeedMsgType(0, '晚上好呀'), 0);
assert.equal(globalFeedMod.inferFeedMsgType(2, '普通文字'), 2);

// 8. Room image / video adaptive bounded aspect layout
const mediaAspectMod = load('../src/utils/mediaAspect.ts', {});
const landBox = mediaAspectMod.computeBoundedMediaSize(1920, 1080);
assert.equal(landBox.width, 224);
assert.ok(
  landBox.height >= 120 && landBox.height <= 135,
  `expected ~126h for 16:9, got ${landBox.height}`,
);
assert.equal(landBox.isLongImage, false);
const portBox = mediaAspectMod.computeBoundedMediaSize(1080, 1440);
assert.equal(portBox.height, 236);
assert.ok(
  portBox.width >= 170 && portBox.width <= 185,
  `expected ~177w for 3:4, got ${portBox.width}`,
);
assert.equal(portBox.isLongImage, false);
const longShot = mediaAspectMod.computeBoundedMediaSize(1080, 2600);
assert.equal(longShot.height, 236);
assert.equal(longShot.width, 132);
assert.equal(longShot.isLongImage, true);
const parsedDims = mediaAspectMod.extractMediaDimensions([{ w: '1080', h: '2340' }]);
assert.equal(parsedDims.width, 1080);
assert.equal(parsedDims.height, 2340);

// 9. Room short-video portrait default + Douyin-style vertical swipe feed
const videoFeedMod = load('../src/screens/followedRooms/roomVideoFeed.ts', {});
assert.equal(
  videoFeedMod.isPlainRoomVideoMedia({ type: 'video', url: 'https://a.mp4', title: 'v' }),
  true,
);
assert.equal(
  videoFeedMod.isPlainRoomVideoMedia({
    type: 'video',
    url: 'https://a.mp4',
    title: 'v',
    isLive: true,
  }),
  false,
);
assert.equal(
  videoFeedMod.isPlainRoomVideoMedia({
    type: 'video',
    url: 'https://a.mp4',
    title: 'v',
    liveId: '123',
  }),
  false,
);
assert.equal(
  videoFeedMod.isPlainRoomVideoMedia({ type: 'image', url: 'https://a.jpg', title: 'i' }),
  false,
);

// Messages arrive newest-first; buildRoomVideoFeed orders oldest -> newest and dedupes URLs
const rawMsgs = [
  {
    id: 'm4',
    media: { type: 'video', url: 'https://v3.mp4', title: '视频' },
    name: '谭思慧',
    time: 3000,
    caption: '第三个',
  },
  {
    id: 'm3',
    media: { type: 'video', url: 'https://v2.mp4', title: '视频' },
    name: '谭思慧',
    time: 2000,
    caption: '',
  },
  {
    id: 'm2_dup',
    media: { type: 'video', url: 'https://v2.mp4', title: '视频' },
    name: '谭思慧',
    time: 1800,
    caption: 'dup',
  },
  {
    id: 'm_live',
    media: { type: 'video', url: 'https://live.flv', title: '直播', liveId: '999' },
    name: '谭思慧',
    time: 1500,
    caption: '',
  },
  {
    id: 'm1',
    media: { type: 'video', url: 'https://v1.mp4', title: '视频' },
    name: '谭思慧',
    time: 1000,
    caption: '第一个',
  },
];
const builtFeed = videoFeedMod.buildRoomVideoFeed(rawMsgs, (m) => ({
  key: m.id,
  media: m.media,
  senderName: m.name,
  senderAvatar: '',
  timeMs: m.time,
  caption: m.caption,
}));
assert.equal(builtFeed.length, 3);
assert.equal(builtFeed[0].media.url, 'https://v1.mp4');
assert.equal(builtFeed[1].media.url, 'https://v2.mp4');
assert.equal(builtFeed[2].media.url, 'https://v3.mp4');
assert.equal(videoFeedMod.findRoomVideoIndex(builtFeed, 'https://v2.mp4'), 1);
assert.equal(videoFeedMod.findRoomVideoIndex(builtFeed, 'https://missing.mp4'), -1);

const stepNext = videoFeedMod.stepRoomVideoIndex(1, 3, 'next');
assert.equal(stepNext.nextIndex, 2);
assert.equal(stepNext.boundary, null);
const stepEnd = videoFeedMod.stepRoomVideoIndex(2, 3, 'next');
assert.equal(stepEnd.nextIndex, 2);
assert.equal(stepEnd.boundary, 'end');
const stepPrev = videoFeedMod.stepRoomVideoIndex(1, 3, 'prev');
assert.equal(stepPrev.nextIndex, 0);
assert.equal(stepPrev.boundary, null);
const stepStart = videoFeedMod.stepRoomVideoIndex(0, 3, 'prev');
assert.equal(stepStart.nextIndex, 0);
assert.equal(stepStart.boundary, 'start');

const fmtSameDay = videoFeedMod.formatRoomVideoTime(
  new Date(2026, 11, 16, 16, 6).getTime(),
  new Date(2026, 11, 16, 22, 0).getTime(),
);
assert.equal(fmtSameDay, '16:06');
const fmtSameYear = videoFeedMod.formatRoomVideoTime(
  new Date(2026, 10, 5, 9, 4).getTime(),
  new Date(2026, 11, 16, 22, 0).getTime(),
);
assert.equal(fmtSameYear, '11-05 09:04');

// Source-level regression guards: room short videos NEVER auto-force landscape & always mount RoomVideoSwipeDeck
const playerScreenSrc = readFileSync(
  new URL('../src/player/PlayerScreen.tsx', import.meta.url),
  'utf8',
);
assert.ok(
  playerScreenSrc.includes('if (features.autoLandscape === false) return;'),
  'PlayerScreen must honor features.autoLandscape === false',
);
const roomsSrc = readFileSync(
  new URL('../src/screens/FollowedRoomsScreen.tsx', import.meta.url),
  'utf8',
);
assert.ok(
  roomsSrc.includes('autoLandscape: isRoomLiveStream'),
  'FollowedRoomsScreen must disable autoLandscape for plain room videos',
);
assert.ok(
  roomsSrc.includes('coverPortrait: isRoomLiveStream'),
  'FollowedRoomsScreen must keep plain room videos uncropped contain in portrait',
);
assert.ok(
  roomsSrc.includes('<RoomVideoSwipeDeck'),
  'FollowedRoomsScreen must wrap room video player in RoomVideoSwipeDeck',
);

console.log('✅ v2.12.5 升级及架构边界/成长资产中心真机报文回归单测全部通过');
