import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const source = readFileSync(new URL('../src/services/roomMapCache.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
let token = 'test-account';
let members = [
  { id: '1', serverId: '10', channelId: '11', yklzId: '12', isInGroup: true },
  { id: '2', serverId: '20', channelId: '21', yklzId: '41161491', isInGroup: true },
  { id: '3', serverId: '30', channelId: '31', yklzId: '', isInGroup: false },
];
const calls = [];
let customSeineResponder = null;
const store = {
  getState: () => ({
    members,
    setMembers: (value) => {
      members = value;
    },
    patchMemberByUserId: (memberId, patch) => {
      members = members.map((m) => (String(m.id) === String(memberId) ? { ...m, ...patch } : m));
    },
  }),
};
const imports = {
  '@react-native-async-storage/async-storage': {
    __esModule: true,
    default: { getItem: async () => null, setItem: async () => {} },
  },
  '../store': {
    useMemberStore: store,
    useSettingsStore: { getState: () => ({ settings: { p48Token: token } }) },
  },
  '../utils/members': { isRoomMember: (m) => m.isInGroup !== false },
  '../utils/runtimeLog': { logInfo() {}, logWarn() {} },
  './roomMetaCache': { cacheRoomMetasFromSeineDetail() {} },
  '../api/pocket48': {
    __esModule: true,
    default: {
      getStarServerMap: async () => ({ content: { userServerMap: { 1: '10', 2: '20', 3: '30' } } }),
      getSeineServerDetail: async (id) => {
        calls.push(id);
        if (customSeineResponder) {
          const override = customSeineResponder(id);
          if (override !== undefined) return override;
        }
        if (id === 20) throw new Error('offline');
        return {
          content: {
            chatServerInfo: { serverId: id },
            channelInfoList: [{ channelId: '111' }, { channelId: '112' }],
          },
        };
      },
    },
  },
};
const module = { exports: {} };
vm.runInNewContext(compiled, {
  module,
  exports: module.exports,
  require: (id) => imports[id],
  setTimeout: (fn) => {
    fn();
    return 0;
  },
  console,
});
await module.exports.refreshActiveRoomMappings();
assert.equal(members[0].channelId, '111', '官方有效映射应更新');
assert.equal(members[0].yklzId, '112');
assert.equal(members[1].channelId, '21', '请求失败时保留原映射');
assert.equal(calls.includes(30), false, '离团成员不应请求');
assert.ok(module.exports.getRoomMapEntry('1').verifiedAt);

// 1. parseSeineDetail 应从多个小房间中挑最新且未删除的 channelId（如方琪新小房间）
const multiSmall = module.exports.parseSeineDetail(
  {
    chatServerInfo: { serverId: 1148118 },
    channelInfoList: [
      { channelId: '1230636', channelName: '大房间' },
      { channelId: '41161491', channelName: '旧小房间' },
      { channelId: '41538066', channelName: '新小房间' },
    ],
  },
  { knownChannelId: '1230636' },
);
assert.equal(multiSmall.channelId, '1230636');
assert.equal(multiSmall.yklzId, '41538066', '应优先选择最新的小房间号而非 list[1]');

const deletedNewest = module.exports.parseSeineDetail({
  chatServerInfo: { serverId: 1148118 },
  channelInfoList: [
    { channelId: '1230636', channelName: '大房间' },
    { channelId: '41538066', channelName: '有效小房间', createTime: 1000 },
    { channelId: '41999999', channelName: '已删小房间', isDelete: 1, createTime: 2000 },
  ],
});
assert.equal(deletedNewest.yklzId, '41538066', '应跳过已标记删除的小房间');

const createTimeWinner = module.exports.parseSeineDetail({
  chatServerInfo: { serverId: 1148118 },
  channelInfoList: [
    { channelId: '1230636', channelName: '大房间' },
    { channelId: '50000001', channelName: '旧小房间', createTime: 1000 },
    { channelId: '41538066', channelName: '较新小房间', createTime: 2000 },
  ],
});
assert.equal(createTimeWinner.yklzId, '41538066', '存在明确 createTime 时应选创建时间最新者');

// 2. refreshMemberRoomMapping 应能刷新已有旧 yklzId 并尊重 TTL 与 force 参数
calls.length = 0;
customSeineResponder = (id) => {
  if (id === 20) {
    return {
      content: {
        chatServerInfo: { serverId: 20 },
        channelInfoList: [
          { channelId: '21' },
          { channelId: '41161491' },
          { channelId: '42000001' },
        ],
      },
    };
  }
  return undefined;
};
const refreshed = await module.exports.refreshMemberRoomMapping(members[1], { force: true });
assert.equal(refreshed?.yklzId, '42000001');
assert.equal(refreshed?.changed, true);
assert.equal(members[1].yklzId, '42000001', '应通过 patchMemberByUserId 回写最新小房间号');
assert.equal(calls.length, 1);

const cachedAgain = await module.exports.refreshMemberRoomMapping(members[1], {
  force: false,
  ttlMs: 60_000,
});
assert.equal(cachedAgain?.changed, false);
assert.equal(calls.length, 1, 'TTL 内不应重复请求');

const forcedAgain = await module.exports.refreshMemberRoomMapping(members[1], { force: true });
assert.equal(forcedAgain?.changed, false);
assert.equal(calls.length, 2, 'force: true 应强制向服务端核验最新小房间号');

// 2b. 当服务端已删除小房间时，传入 droppedYklzId 应清空失效 yklzId 并标记 clearedYklz=true
calls.length = 0;
customSeineResponder = (id) => {
  if (id === 20) {
    return {
      content: {
        chatServerInfo: { serverId: 20 },
        channelInfoList: [{ channelId: '21' }],
      },
    };
  }
  return undefined;
};
const passiveNoSmall = await module.exports.refreshMemberRoomMapping(members[1], { force: true });
assert.equal(passiveNoSmall?.yklzId, '42000001', '被动刷新缺少小房间时保留原映射');
assert.equal(passiveNoSmall?.clearedYklz, false);

const clearedDeleted = await module.exports.refreshMemberRoomMapping(members[1], {
  force: true,
  droppedYklzId: '42000001',
});
assert.equal(clearedDeleted?.yklzId, '', 'droppedYklzId 命中已删除小房间时应彻底清空 yklzId');
assert.equal(clearedDeleted?.changed, true);
assert.equal(clearedDeleted?.clearedYklz, true);
assert.equal(members[1].yklzId, '', 'useMemberStore 中的失效 yklzId 应同步清空');

// 3. priorityIds 应优先于普通成员刷新
calls.length = 0;
await module.exports.refreshActiveRoomMappings({ priorityIds: ['2'] });
assert.equal(calls[0], 20, 'priorityIds 指定的成员应排在队列最前刷新');

token = '';
const countBeforeLogout = calls.length;
await module.exports.refreshActiveRoomMappings();
assert.equal(calls.length, countBeforeLogout, '未登录时不请求');
console.log('启动房间映射更新和失败回退测试通过');
