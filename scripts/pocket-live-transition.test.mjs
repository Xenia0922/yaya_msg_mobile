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

const types = load('../src/services/pocketNim/types.ts');
const htmlMod = load('../src/utils/html.ts');
const membersMod = load('../src/utils/members.ts');
const runtimeLogMod = { logInfo: () => {}, logWarn: () => {}, logError: () => {} };
const {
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
  'MULTI_MIC_PK_START',
  'MULTI_MIC_PK_AGREE',
  'MULTI_MIC_PK_SUCCESS',
  'MULTI_MIC_PK_FINISH',
  'MICROPHONE_CONNECTION_START',
  'MICROPHONE_CONNECTION_AGREE_V2',
  'MICROPHONE_CONNECTION_FINISH_V2',
]) {
  assert.equal(isLiveStreamTransition(type), true);
  const message = parseChatroomMessage({
    type: 'custom',
    idClient: type,
    remoteExtension: { messageType: type },
  });
  assert.equal(message?.messageType, type, `${type} 无正文时仍应通知播放器`);
}
assert.equal(isLiveStreamTransition('MULTI_MIC_PK_SCORE'), false, 'PK 分数变化不应反复重载');
assert.equal(
  parseChatroomMessage({ type: 'custom', remoteExtension: { messageType: 'MULTI_MIC_PK_SCORE' } }),
  null,
);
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

// 5) MULTI_MIC_PK_FINISH 立即清空 PK 状态；随后到达的同 pkId 延迟 SCORE 不得复活
const pkFinishEv = parseLivePkEvent({
  type: 'custom',
  remoteExtension: {
    messageType: 'MULTI_MIC_PK_FINISH',
    pkId: '1001',
    pkStatus: 3,
    multiMicUserInfoList: [{ nickname: '成员甲' }, { nickname: '成员丙' }],
  },
});
pkState = reduceLivePkState(pkState, pkFinishEv);
assert.equal(pkState.active, false);
assert.equal(pkState.users.length, 0);

pkState = reduceLivePkState(pkState, pkScoreEv);
assert.equal(pkState.active, false, '已结束的同 pkId 延迟分数包不得再次拉起浮层');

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
