import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../src/services/memberData.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const cacheKey = 'yaya_member_data_cache_v7';
const newTime = Date.parse('2026-10-31T09:00:00Z');
const oldTime = Date.parse('2026-10-28T09:00:00Z');
const members = (count) =>
  Array.from({ length: count }, (_, i) => ({
    id: String(i + 1),
    ownerName: `Member ${i + 1}`,
    channelId: String(100 + i),
  }));
let values = new Map([
  [
    cacheKey,
    JSON.stringify({
      members: members(10),
      savedAt: Date.now(),
      count: 10,
      sourceUpdatedAt: newTime,
    }),
  ],
]);
let responses = [];
let requests = [];
let requestHeaders = [];
let shown = [];
let blockNextRead;
const storage = {
  async getItem(key) {
    if (key === cacheKey && blockNextRead) {
      const block = blockNextRead;
      blockNextRead = undefined;
      return block;
    }
    return values.get(key) ?? null;
  },
  async setItem(key, value) {
    values.set(key, value);
  },
  async multiRemove(keys) {
    for (const key of keys) values.delete(key);
  },
};
let roomMapEntries = new Map();
const imports = {
  '@react-native-async-storage/async-storage': { __esModule: true, default: storage },
  '../utils/data': { parseMaybeJson: JSON.parse },
  '../utils/members': {
    loadMembers: async (items) => items.map((item) => ({ ...item })),
    normalizeMember: (item) => item,
    appendOfficialGroupMembers: (items) => items,
    classifyMemberState: () => 'active',
  },
  '../store': {
    useMemberStore: {
      getState: () => ({ setMembers: (items) => shown.push(items.map((item) => item.id)) }),
    },
  },
  '../constants': { MEMBERS_URL: 'upstream', MEMBERS_URL_SELF_LIST: ['mirror1', 'mirror2'] },
  '../utils/network': {
    fetchWithTimeout: async (url, init) => {
      requests.push(url.split('?')[0]);
      requestHeaders.push(init?.headers || {});
      const value = responses.shift();
      if (value instanceof Error) throw value;
      return { ok: true, text: async () => JSON.stringify(value) };
    },
  },
  '../api/pocket48': {
    __esModule: true,
    default: {
      getGroupTeamStar: async () => ({ content: { starInfo: [] } }),
      getStarServerMap: async () => ({ content: {} }),
      getFollowedIds: async () => ({ content: {} }),
    },
  },
  '../utils/runtimeLog': { logInfo() {}, logWarn() {}, logError() {} },
  './roomMapCache': {
    hydrateRoomMap: async () => {},
    seedRoomMapFromMembers() {},
    getRoomMapEntry: (id) => roomMapEntries.get(String(id)),
  },
};
const moduleObject = { exports: {} };
vm.runInNewContext(compiled, {
  module: moduleObject,
  exports: moduleObject.exports,
  require: (id) => {
    if (!(id in imports)) throw new Error(`Unexpected import: ${id}`);
    return imports[id];
  },
  Date,
  console,
  setTimeout,
  clearTimeout,
});
const api = moduleObject.exports;

const oldResponse = { updatedAt: new Date(oldTime).toISOString(), members: members(9) };
const newResponse = { updatedAt: new Date(newTime).toISOString(), members: members(10) };

// 1. 实时 yk1z 上游成功：直连上游优先（不带 updatedAt 也能立即同步，且携带 WAF 所需 Referer/UA）
requests = [];
requestHeaders = [];
responses = [{ members: members(11) }];
const liveRes = await api.updateMemberData();
assert.equal(liveRes.updated, true);
assert.equal(requests.join(','), 'upstream', '应优先请求实时上游 yk1z');
assert.equal(requestHeaders[0]?.Referer, 'https://gnz.hk/database');
assert.ok(String(requestHeaders[0]?.['User-Agent'] || '').includes('Mozilla/5.0'));
assert.equal(JSON.parse(values.get(cacheKey)).count, 11);

// 2. 上游失败时回退自建镜像 CDN，并跳过版本早于缓存的旧节点
values.set(
  cacheKey,
  JSON.stringify({
    members: members(10),
    savedAt: Date.now(),
    count: 10,
    sourceUpdatedAt: newTime,
  }),
);
requests = [];
responses = [new Error('upstream blocked'), oldResponse, newResponse];
await api.updateMemberData();
assert.equal(requests.join(','), 'upstream,mirror1,mirror2', '上游失败后应回退镜像并跳过旧 CDN');
assert.equal(JSON.parse(values.get(cacheKey)).count, 10);
assert.equal(JSON.parse(values.get(cacheKey)).sourceUpdatedAt, newTime);

// 3. 所有源均失败时应保留缓存
requests = [];
responses = [new Error('upstream offline'), oldResponse, oldResponse];
const rejected = await api.updateMemberData();
assert.equal(rejected.updated, false, '全部源失败时应保留缓存');
assert.equal(JSON.parse(values.get(cacheKey)).count, 10);

const newerTime = newTime + 1000;
responses = [{ updatedAt: new Date(newerTime).toISOString(), members: members(9) }];
await api.updateMemberData();
assert.equal(JSON.parse(values.get(cacheKey)).count, 9, '真正的新版本允许正常删除成员');

let unblock;
const delayedCache = JSON.stringify({
  members: members(9),
  savedAt: Date.now(),
  count: 9,
  sourceUpdatedAt: newerTime,
});
blockNextRead = new Promise((resolve) => {
  unblock = () => resolve(delayedCache);
});
shown = [];
const boot = api.ensureMemberData();
responses = [{ updatedAt: new Date(newerTime + 1000).toISOString(), members: members(10) }];
await api.updateMemberData();
unblock();
await boot;
assert.equal(shown[0].length, 10);
assert.ok(
  shown.every((ids) => ids.length === 10),
  '启动缓存读取不能覆盖已完成的新更新',
);

// 4. 直连上游（updatedAt=0）遇到更大 numeric yklzId 时：超过 10 分钟的旧 roomMap 不应回退，10 分钟内的新验真仍保留
values.clear();
const directMembers = [
  ...members(8),
  {
    id: '867891',
    ownerName: '方琪',
    serverId: '1148118',
    channelId: '1230636',
    yklzId: '42062791',
  },
  { id: '999002', ownerName: '测试2', serverId: '2000', channelId: '2001', yklzId: '30002' },
];
roomMapEntries = new Map([
  [
    '867891',
    {
      channelId: '1230636',
      serverId: '1148118',
      yklzId: '41538066',
      verifiedAt: Date.now() - 20 * 60 * 1000,
    },
  ],
  [
    '999002',
    {
      channelId: '2001',
      serverId: '2000',
      yklzId: '29999',
      verifiedAt: Date.now() - 2 * 60 * 1000,
    },
  ],
]);
responses = [{ members: directMembers }];
await api.updateMemberData();
const savedList = JSON.parse(values.get(cacheKey)).members;
const fqSaved = savedList.find((m) => String(m.id) === '867891');
const freshSaved = savedList.find((m) => String(m.id) === '999002');
assert.equal(fqSaved?.yklzId, '42062791', '直连上游的新小房间号不应被超过10分钟的旧缓存回滚');
assert.equal(freshSaved?.yklzId, '29999', '10分钟内刚直连验真过的小房间号仍应优先保留');

console.log('成员数据直连优先与镜像兜底测试通过');
