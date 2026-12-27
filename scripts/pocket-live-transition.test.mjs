import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
function load(path, imports = {}) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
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
  });
  return module.exports;
}

const { pkScores } = load('../src/utils/pkScores.ts');
const sides = pkScores(
  [
    { userId: 1, teamNo: 2, pkValue: '22', score: 100 },
    { userId: 2, teamNo: 2, pkValue: 4 },
    { userId: 2, teamNo: 2, pkValue: 5 },
    { userId: 3, teamNo: 1, pkValue: 0 },
  ],
  '1',
);
assert.equal(sides.red.total, 27);
assert.equal(sides.blue.total, 0);
assert.equal(sides.red.rows.length, 2);
assert.equal(pkScores([{ userId: 1, teamNo: 1, score: 42 }], '').red.total, null);

// 口袋允许 2~6 位成员，分队顺序不等于画面顺序。
for (let size = 2; size <= 6; size++) {
  const users = Array.from({ length: size }, (_, i) => ({
    userId: String(100 + i),
    nickname: '成员' + i,
    teamNo: (i % 2) + 1,
    pkValue: 10 + i,
  }));
  const scores = pkScores(users, '101');
  assert.equal(scores.grouped, true);
  assert.equal(scores.red.rows.length, Math.floor(size / 2));
  assert.equal(scores.blue.rows.length, Math.ceil(size / 2));
  assert.equal(
    scores.red.total + scores.blue.total,
    users.reduce((sum, u) => sum + u.pkValue, 0),
  );
  assert.equal(pkScores(users, '100').red.total, scores.blue.total);
  assert.equal(pkScores(users, '').grouped, false);
}
const unassigned = pkScores(
  [
    { nickname: '甲', userId: 1, pkValue: 9 },
    { userId: 2, nickname: '乙', teamNo: 2, pkValue: 30 },
  ],
  '1',
);
assert.equal(unassigned.grouped, false);
assert.equal(unassigned.members.length, 2);
assert.equal(unassigned.members[0].value, 30);
assert.equal(unassigned.ranked[0].rank, 1);
assert.equal(unassigned.ranked[1].rank, 2);
assert.equal(unassigned.leaderValue, 30);
assert.equal(unassigned.hostRank, 2);

// 降序排列、null 排在 0 之后、并列竞争排名、头像与房主标识
const rankedTest = pkScores(
  [
    { userId: 'a', nickname: '甲', teamNo: 1, pkValue: null, userAvatar: '/avatar/a.jpg' },
    { userId: 'b', nickname: '乙', teamNo: 2, pkValue: 0 },
    { userId: 'c', nickname: '丙', teamNo: 1, pkValue: 500, avatar: '/avatar/c.jpg' },
    { userId: 'd', nickname: '丁', teamNo: 2, pkValue: 500 },
    { userId: 'e', nickname: '戊', teamNo: 1, pkValue: 120 },
  ],
  'e',
);
assert.equal(rankedTest.ranked.map((m) => m.id).join(','), 'c,d,e,b,a');
assert.equal(rankedTest.ranked.map((m) => m.rank).join(','), '1,1,3,4,5');
assert.equal(rankedTest.ranked[0].tied, true);
assert.equal(rankedTest.ranked[1].tied, true);
assert.equal(rankedTest.ranked[2].tied, false);
assert.equal(rankedTest.ranked[2].isHost, true);
assert.equal(rankedTest.hostRank, 3);
assert.equal(rankedTest.ranked[0].avatar, '/avatar/c.jpg');
assert.equal(rankedTest.ranked[4].avatar, '/avatar/a.jpg');
assert.equal(rankedTest.ranked[3].value, 0);
assert.equal(rankedTest.ranked[4].value, null);
assert.equal(rankedTest.leaderValue, 500);
assert.equal(rankedTest.grouped, true);

const types = load('../src/services/pocketNim/types.ts');
const htmlMod = load('../src/utils/html.ts');
const membersMod = load('../src/utils/members.ts');
const runtimeLogMod = { logInfo: () => {}, logWarn: () => {}, logError: () => {} };
const {
  readExt,
  parseChatroomMessage,
  isLiveStreamTransition,
  parseLiveUpdate,
  parseLivePkEvent,
  reduceLivePkState,
} = load('../src/services/pocketNim/codec.ts', {
  './types': types,
  '../../utils/html': htmlMod,
  '../../utils/members': membersMod,
  '../../utils/runtimeLog': runtimeLogMod,
});
for (const type of [
  'MULTI_MIC_PK_SUCCESS',
  'MULTI_MIC_PK_FINISH',
  'MICROPHONE_CONNECTION_START',
  'MICROPHONE_CONNECTION_FINISH_V2',
]) {
  assert.equal(isLiveStreamTransition(type), true, `${type} 应触发切流`);
  const message = parseChatroomMessage({
    type: 'custom',
    idClient: type,
    remoteExtension: { messageType: type },
  });
  assert.equal(message?.messageType, type, `${type} 无正文时仍应通知播放器`);
}
for (const event of [
  'MULTI_MIC_PK_START',
  'MULTI_MIC_PK_AGREE',
  'MULTI_MIC_PK_REFUSE',
  'MULTI_MIC_PK_TIMEOUT',
  'MICROPHONE_CONNECTION_START_V2',
  'MICROPHONE_CONNECTION_APPLY',
  'MICROPHONE_CONNECTION_AGREE_V2',
  'MICROPHONE_CONNECTION_SETTLEMENT',
  'PK_SCORE',
]) {
  assert.equal(isLiveStreamTransition(event), false, event);
}
assert.equal(isLiveStreamTransition('MULTI_MIC_PK_SCORE'), false, 'PK 分数变化不应反复重载');
assert.equal(
  parseChatroomMessage({ type: 'custom', remoteExtension: { messageType: 'MULTI_MIC_PK_SCORE' } }),
  null,
);
const bigIdsExt = readExt({
  remoteExtension:
    '{"messageType":"MULTI_MIC_PK_SCORE","pkId":1234567890123456789,"liveId":9876543210987654321}',
});
assert.equal(bigIdsExt.pkId, '1234567890123456789', 'readExt 必须保真 16+ 位 pkId');
assert.equal(bigIdsExt.liveId, '9876543210987654321', 'readExt 必须保真 16+ 位 liveId');
const message = parseChatroomMessage({
  type: 'custom',
  idClient: 'a',
  remoteExtension: {
    messageType: 'BARRAGE_NORMAL',
    text: '你好',
    userInfo: { userId: 123, userName: 'A', userAvatar: 'avatar/a', userLevel: 8 },
  },
});
assert.equal(message.avatar, 'avatar/a');
assert.equal(message.userId, '123');
const longIds = parseChatroomMessage({
  type: 'custom',
  remoteExtension:
    '{"messageType":"PRESENT","user":{"userId":12345678901234567,"nickName":"A"},"giftInfo":{"acceptUser":{"userId":98765432109876543}}}',
});
assert.equal(longIds?.userId, '12345678901234567', '保留发送者的完整 ID，不能取礼物接收者 ID');
assert.equal(
  parseChatroomMessage({
    type: 'custom',
    remoteExtension: {
      messageType: 'BARRAGE_NORMAL',
      text: 'hi',
      user: { userId: 12345678901234567 },
    },
  })?.userId,
  '',
  '已损坏的数字 ID 不能用于查询',
);
assert.equal(message.level, 8);
// 官方富文本模板：未知类型的 HTML 消息不能被当成弹幕（用户实测「公屏显示 <div> 标签」）
const htmlTpl =
  '<div><span style="color:#fff">欢迎</span><span>黄宣绮</span><img src="/backstage/x.webp" /></div>';
assert.equal(
  parseChatroomMessage({
    type: 'custom',
    remoteExtension: { messageType: 'SOME_UNKNOWN_RICH', text: htmlTpl },
  }),
  null,
  '未知富文本模板应丢弃',
);
const giftHtml = parseChatroomMessage({
  type: 'custom',
  remoteExtension: {
    messageType: 'PRESENT_TEXT',
    text: htmlTpl,
    user: { userId: 1, nickName: 'A' },
    giftInfo: { giftName: '心动', giftNum: 2 },
  },
});
assert.ok(giftHtml && !giftHtml.text.includes('<'), '礼物富文本应回退为自动文案');
assert.ok(giftHtml.text.includes('心动'), '礼物文案含礼物名');

const update = parseLiveUpdate({
  type: 'custom',
  remoteExtension: {
    messageType: 'LIVEUPDATE',
    liveUpdateInfo: {
      online: 281,
      topList: [{ user: { userAvatar: 'avatar/a' } }, { user: { userAvatar: 'avatar/b' } }],
    },
  },
});
assert.equal(update.audience, '281');
assert.equal(update.rankAvatars.join(','), 'avatar/a,avatar/b');
assert.equal(parseLiveUpdate({ remoteExtension: { messageType: 'BARRAGE_NORMAL' } }), null);

let calls = 0;
let resolveProfile;
const profile = new Promise((resolve) => {
  resolveProfile = resolve;
});
const { getLiveUserAvatar, normalizeLiveAvatar } = load('../src/services/liveAvatarCache.ts', {
  '../api/pocket48': {
    default: {
      getUserProfile: () => {
        calls += 1;
        return profile;
      },
    },
  },
  '../utils/data': {
    normalizeUrl: (x) => (x.startsWith('/') ? `https://source.48.cn${x}` : x),
    pickText: (x) => x.content.avatar,
  },
});
const first = getLiveUserAvatar('123');
const second = getLiveUserAvatar('123');
assert.equal(calls, 1, '并发请求应合并');
resolveProfile({ content: { avatar: 'https://example.invalid/avatar' } });
assert.equal(await first, 'https://example.invalid/avatar');
assert.equal(await second, 'https://example.invalid/avatar');
assert.equal(await getLiveUserAvatar('123'), 'https://example.invalid/avatar');
assert.equal(calls, 1, '重复打开应复用头像');
assert.equal(normalizeLiveAvatar('avatar/a'), 'https://source.48.cn/avatar/a');
assert.equal(normalizeLiveAvatar('invalid'), '', '无法解析为完整 URL 时不交给图片组件');
const nestedAvatar = load('../src/services/liveAvatarCache.ts', {
  '../api/pocket48': {
    default: {
      getUserProfile: async () => ({ content: { baseUserInfo: { avatar: '/avatar/test.png' } } }),
    },
  },
  '../utils/data': {
    normalizeUrl: (x) => (x.startsWith('/') ? `https://source.48.cn${x}` : x),
    pickText: (obj, paths) =>
      paths
        .map((path) => path.split('.').reduce((value, key) => value?.[key], obj))
        .find(Boolean) || '',
  },
});
assert.equal(
  await nestedAvatar.getLiveUserAvatar('456'),
  'https://source.48.cn/avatar/test.png',
  '识别资料接口 baseUserInfo 中的头像',
);

// ── PK vs 连麦状态机：仅 PK 正式开始后显示 PK 成员，连麦或 PK 结束后立即隐藏 ──
let pkState = { active: false, users: [] };
// 1) 普通连麦不激活 PK 成员浮层
pkState = reduceLivePkState(pkState, {
  messageType: 'MICROPHONE_CONNECTION_AGREE_V2',
  users: [{ nickname: 'A' }, { nickname: 'B' }],
});
assert.equal(pkState.active, false);
assert.equal(pkState.users.length, 0);

// 2) PK 邀请 / 同意阶段仍未正式开打
pkState = reduceLivePkState(pkState, {
  messageType: 'MULTI_MIC_PK_START',
  pkId: '1001',
  users: [{ nickname: 'A' }, { nickname: 'B' }],
});
assert.equal(pkState.active, false);
pkState = reduceLivePkState(pkState, {
  messageType: 'MULTI_MIC_PK_AGREE',
  pkId: '1001',
  users: [{ nickname: 'A' }, { nickname: 'B' }],
});
assert.equal(pkState.active, false);

// 3) MULTI_MIC_PK_SUCCESS 才是 PK 正式开始
const pkSuccessEv = parseLivePkEvent({
  type: 'custom',
  remoteExtension: {
    messageType: 'MULTI_MIC_PK_SUCCESS',
    pkId: 1001,
    userInfoList: [{ nickname: '成员甲' }, { nickname: '成员乙' }],
  },
});
assert.ok(pkSuccessEv && pkSuccessEv.users.length === 2);
pkState = reduceLivePkState(pkState, pkSuccessEv);
assert.equal(pkState.active, true);
assert.equal(pkState.users.map((u) => u.nickname).join(','), '成员甲,成员乙');

// 4) MULTI_MIC_PK_SCORE 在不切流的前提下可同步/更新 PK 成员
const pkScoreEv = parseLivePkEvent({
  type: 'custom',
  remoteExtension: {
    messageType: 'MULTI_MIC_PK_SCORE',
    pkId: '1001',
    pkUserInfoList: [{ nickname: '成员甲' }, { nickname: '成员丙' }],
  },
});
assert.ok(pkScoreEv);
pkState = reduceLivePkState(pkState, pkScoreEv);
assert.equal(pkState.active, true);
assert.equal(pkState.users.map((u) => u.nickname).join(','), '成员甲,成员丙');

const roster = Array.from({ length: 6 }, (_, i) => ({
  userId: String(i + 1),
  nickname: '成员' + i,
  teamNo: (i % 2) + 1,
  pkValue: 10,
}));
const full = reduceLivePkState(
  { active: false, users: [] },
  { messageType: 'MULTI_MIC_PK_SUCCESS', pkId: '2001', users: roster },
);
const delta = reduceLivePkState(full, {
  messageType: 'MULTI_MIC_PK_SCORE',
  pkId: '2001',
  users: [{ userId: 6, pkValue: 123 }],
});
assert.equal(delta.users.length, 6);
assert.equal(pkScores(delta.users, '1').blue.total, 143);
assert.equal(delta.users[5].nickname, '成员5');
assert.equal(
  reduceLivePkState(delta, { messageType: 'MULTI_MIC_PK_FINISH', pkId: '2000' }).active,
  true,
);
assert.equal(
  reduceLivePkState(delta, { messageType: 'MULTI_MIC_PK_SCORE', pkId: '2000', users: roster }),
  delta,
);

// 5) MULTI_MIC_PK_FINISH (pkStatus === 3) 进入 45s 结算态并锁定延迟 SCORE；非 3 或结算立即清空
const tNow = 1_700_000_000_000;
const pkFinishEv = parseLivePkEvent({
  type: 'custom',
  remoteExtension: {
    messageType: 'MULTI_MIC_PK_FINISH',
    pkId: '1001',
    pkStatus: 3,
    topUserInfo: { userName: 'MVP用户' },
    multiMicUserInfoList: [
      { nickname: '成员甲', pkValue: 100 },
      { nickname: '成员丙', pkValue: 50 },
    ],
  },
});
pkState = reduceLivePkState(pkState, { ...pkFinishEv, nowMs: tNow });
assert.equal(pkState.active, false);
assert.ok(pkState.result && pkState.result.untilMs === tNow + 45_000);
assert.equal(pkState.result.topUserInfo?.userName, 'MVP用户');
assert.equal(pkState.users.length, 2);

pkState = reduceLivePkState(pkState, { ...pkScoreEv, nowMs: tNow + 5_000 });
assert.equal(pkState.active, false, '已结束的同 pkId 延迟分数包不得再次拉起浮层');
assert.ok(pkState.result, '结算窗口内延迟分数包不得抹掉结果横幅');

const pkNoIdLateScore = reduceLivePkState(pkState, {
  messageType: 'MULTI_MIC_PK_SCORE',
  users: [{ nickname: '旧甲', pkValue: 999 }],
  nowMs: tNow + 5_000,
});
assert.equal(pkNoIdLateScore.active, false, '结算窗口内无 pkId 延迟分数包不得复活');

// 5b) 错过 FINISH 后新 pkId 的 SCORE 与 FINISH 均可正常接管，不永久卡死
const afterMissedFinish = reduceLivePkState(delta, {
  messageType: 'MULTI_MIC_PK_SCORE',
  pkId: '2002',
  users: [
    { userId: '10', nickname: '新甲', teamNo: 1, pkValue: 50 },
    { userId: '11', nickname: '新乙', teamNo: 2, pkValue: 60 },
  ],
});
assert.equal(afterMissedFinish.active, true);
assert.equal(afterMissedFinish.pkId, '2002');
assert.equal(afterMissedFinish.users.length, 2);
assert.equal(
  reduceLivePkState(afterMissedFinish, {
    messageType: 'MULTI_MIC_PK_FINISH',
    pkId: '2003',
    pkStatus: 1,
  }).active,
  false,
);

// 5c) 完整快照移除离场成员，且空字段/teamNo:0 不覆盖有效值
const deltaEmptyFields = reduceLivePkState(full, {
  messageType: 'MULTI_MIC_PK_SCORE',
  pkId: '2001',
  users: [{ userId: '1', nickname: '', avatar: '', teamNo: 0, pkValue: 99 }],
});
assert.equal(deltaEmptyFields.users[0].nickname, '成员0');
assert.equal(deltaEmptyFields.users[0].teamNo, 1);
assert.equal(deltaEmptyFields.users[0].pkValue, 99);
const snapshotDrop = reduceLivePkState(
  reduceLivePkState(
    { active: false, users: [] },
    {
      messageType: 'MULTI_MIC_PK_SUCCESS',
      pkId: '3001',
      users: [
        { userId: '1', nickname: '甲', avatar: '/a.jpg', teamNo: 1, pkValue: 10 },
        { userId: '2', nickname: '乙', avatar: '/b.jpg', teamNo: 2, pkValue: 20 },
        { userId: '3', nickname: '丙', avatar: '/c.jpg', teamNo: 1, pkValue: 30 },
        { userId: '4', nickname: '丁', avatar: '/d.jpg', teamNo: 2, pkValue: 40 },
      ],
    },
  ),
  {
    messageType: 'MULTI_MIC_PK_SCORE',
    pkId: '3001',
    users: [
      { userId: '1', nickname: '甲', teamNo: 1, pkValue: 15 },
      { userId: '2', nickname: '乙', teamNo: 2, pkValue: 25 },
    ],
  },
);
assert.equal(snapshotDrop.users.length, 2, '完整快照应移除已离场成员');
assert.equal(snapshotDrop.users[0].avatar, '/a.jpg', '快照缺头像时应保留原头像');

// 5d) 空 users 的新回合 SUCCESS 不得沿用上一回合名单
const newEmptySuccess = reduceLivePkState(full, {
  messageType: 'MULTI_MIC_PK_SUCCESS',
  pkId: '2099',
  users: [],
});
assert.equal(newEmptySuccess.active, false);
assert.equal(newEmptySuccess.users.length, 0);

// 5e) 无 pkId 的 FINISH 在 10s 宽限期内拦截无 pkId 延迟 SCORE
const noIdFinish = reduceLivePkState(
  { active: true, users: [{ userId: '1', nickname: '甲', pkValue: 10 }] },
  { messageType: 'MULTI_MIC_PK_FINISH', pkStatus: 1, nowMs: tNow },
);
assert.equal(noIdFinish.active, false);
assert.equal(
  reduceLivePkState(noIdFinish, {
    messageType: 'MULTI_MIC_PK_SCORE',
    users: [{ userId: '1', nickname: '甲', pkValue: 20 }],
    nowMs: tNow + 3_000,
  }).active,
  false,
);

// 6) MICROPHONE_CONNECTION_SETTLEMENT 不得在结束后把连麦列表当 PK 挂出来
const settlementEv = parseLivePkEvent({
  type: 'custom',
  remoteExtension: {
    messageType: 'MICROPHONE_CONNECTION_SETTLEMENT',
    multiMicUserInfoList: [{ nickname: '成员甲' }, { nickname: '成员丙' }],
  },
});
pkState = reduceLivePkState({ active: true, users: [{ nickname: '成员甲' }] }, settlementEv);
assert.equal(pkState.active, false);
assert.equal(pkState.users.length, 0);

// 7) 中途进房仅收到新一场 MULTI_MIC_PK_SCORE 也可显示进行中的 PK 成员
pkState = reduceLivePkState(pkState, {
  messageType: 'MULTI_MIC_PK_SCORE',
  pkId: '1002',
  users: [{ nickname: '成员丁' }, { nickname: '成员戊' }],
});
assert.equal(pkState.active, true);
assert.equal(pkState.users.length, 2);

// 8) useLiveBarrage roomKey 回归：effect 写入键与 render 返回比对键必须共用 buildLiveBarrageRoomKey，
//    否则无 explicitRoomId 时 `${module}:${id}:` 永不等于 `${module}:${id}`，导致全站弹幕永远卡在「弹幕连接中」且 liveInfo 被清空。
const barrageSource = readFileSync(
  new URL('../src/hooks/useLiveBarrage.ts', import.meta.url),
  'utf8',
);
const keyCalls = barrageSource.match(/buildLiveBarrageRoomKey\(/g) || [];
assert.ok(
  keyCalls.length >= 3,
  `useLiveBarrage.ts 必须在声明、effect 与 return 中共用 buildLiveBarrageRoomKey（当前仅 ${keyCalls.length} 处）`,
);
const { buildLiveBarrageRoomKey } = load('../src/hooks/useLiveBarrage.ts', {
  react: {
    useCallback: (f) => f,
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useState: () => [null, () => {}],
  },
  '../api/pocket48': { default: {} },
  '../services/pocketNim/chatroom': { LiveChatroom: class {} },
  '../services/pocketNim/credentials': {
    loadNimCredentials: async () => null,
    loadSelfProfile: async () => null,
  },
  '../services/pocketNim/session': {
    getNimSessionEpoch: () => 0,
    subscribeNimSession: () => () => {},
  },
  '../services/pocketNim/types': {},
  '../store': {
    useSettingsStore: { getState: () => ({ settings: { p48Token: '' } }) },
  },
  '../services/pocketNim/codec': {
    isLiveEndMessage: () => false,
    isLiveStreamTransition: () => false,
    reduceLivePkState: (s) => s,
  },
});
assert.equal(buildLiveBarrageRoomKey('live', '12345', undefined, true), 'live:12345:');
assert.equal(buildLiveBarrageRoomKey('live', '12345', '', true), 'live:12345:');
assert.equal(buildLiveBarrageRoomKey('public', '9999', '88888', true), 'public:9999:88888');
assert.equal(buildLiveBarrageRoomKey('live', '12345', '', false), '');

console.log('连麦切换消息识别与头像缓存测试通过');
