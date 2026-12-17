import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const source = readFileSync(new URL('../src/utils/roomCacheLogic.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = { exports: {} };
vm.runInNewContext(compiled, { module: mod, exports: mod.exports });
const {
  roomMessageStableKey,
  mergeIncrementalRoomMessages,
  planRoomCacheEviction,
  stripPollutedSmallRoomMessages,
} = /** @type {any} */ (mod.exports);

// 1. 稳定去重键识别
assert.equal(roomMessageStableKey({ msgId: 'm1', msgTime: 1000 }), 'm1');
assert.equal(roomMessageStableKey({ uuid: 'u1', msgTime: 1000 }), 'u1');
assert.equal(roomMessageStableKey({ msgidClient: 'lower-c1', msgTime: 1000 }), 'lower-c1');

// 1b. HTTP 小写 msgidClient/msgidServer 与 QChat 驼峰 msgIdClient/msgIdServer 跨源去重
const crossSourceMerged = mergeIncrementalRoomMessages(
  [{ msgIdClient: 'gift-abc-1', msgIdServer: 'srv-901', msgTime: 5000, bodys: 'live' }],
  [{ msgidClient: 'gift-abc-1', msgidServer: 'srv-901', msgTime: 5000, bodys: 'http' }],
);
assert.equal(crossSourceMerged.messages.length, 1);
assert.equal(crossSourceMerged.messages[0].bodys, 'http');

// 2. 增量合并：保留历史 + 去重覆盖 + 撤回剔除 + 倒序排列
const cached = [
  { msgId: '2', msgTime: 2000, bodys: 'old-2' },
  { msgId: '1', msgTime: 1000, bodys: 'old-1' },
];
const incoming = [
  { msgId: '3', msgTime: 3000, bodys: 'new-3' },
  { msgId: '2', msgTime: 2000, bodys: 'updated-2' },
  { msgType: 'DELETE_MSG', deleteMsgId: '1', msgTime: 2500 },
];
const merged = mergeIncrementalRoomMessages(cached, incoming, {
  isTopRefresh: true,
  pageLimit: 20,
});
assert.equal(merged.hasGap, false);
assert.equal(merged.messages.length, 2);
assert.equal(merged.messages[0].msgId, '3');
assert.equal(merged.messages[1].bodys, 'updated-2');

// 3. 断层检测：离线太久导致最新一页（满页）和旧缓存无重叠且时间更晚 -> hasGap=true，丢弃旧断层
const oldCached = [
  { msgId: 'old1', msgTime: 1000 },
  { msgId: 'old2', msgTime: 900 },
];
const farNew = Array.from({ length: 20 }, (_, i) => ({
  msgId: `new-${i}`,
  msgTime: 10000 - i * 10,
}));
const gapRes = mergeIncrementalRoomMessages(oldCached, farNew, {
  isTopRefresh: true,
  pageLimit: 20,
});
assert.equal(gapRes.hasGap, true);
assert.equal(gapRes.messages.length, 20);
assert.equal(gapRes.messages[0].msgId, 'new-0');

// 4. LRU 容量淘汰与保护键
const entries = [
  {
    cacheKey: 'r1',
    channelId: '1',
    scope: 'idol',
    lastAccessedAt: 100,
    updatedAt: 100,
    messageCount: 10,
    bytes: 400,
    latestMsgTime: 100,
  },
  {
    cacheKey: 'r2',
    channelId: '2',
    scope: 'idol',
    lastAccessedAt: 300,
    updatedAt: 300,
    messageCount: 10,
    bytes: 400,
    latestMsgTime: 300,
  },
  {
    cacheKey: 'r3',
    channelId: '3',
    scope: 'idol',
    lastAccessedAt: 50,
    updatedAt: 50,
    messageCount: 10,
    bytes: 400,
    latestMsgTime: 50,
  },
];
const evict = planRoomCacheEviction(entries, 850, 'r3');
assert.deepEqual([...evict], ['r1'], '优先淘汰非保护且最久未访问的房间缓存');

const evictOff = planRoomCacheEviction(entries, 0);
assert.deepEqual([...evictOff], ['r1', 'r2', 'r3'], '上限设为 0 时清空全部缓存');

// 5. 房间列表缓存预览只读取偶像发言（兼容旧版 scope=idol 与新标记 previewIsIdol=true，忽略旧 scope=all）
const { selectRoomCachePreviews } = /** @type {any} */ (mod.exports);
const previewMap = selectRoomCachePreviews([
  {
    cacheKey: 'c1_idol',
    channelId: 'c1',
    scope: 'idol',
    lastAccessedAt: 100,
    updatedAt: 100,
    messageCount: 1,
    bytes: 100,
    latestMsgTime: 1000,
    previewMsg: { msgId: 'idol-old', msgTime: 1000, bodys: { text: '成员旧消息' } },
  },
  {
    cacheKey: 'c1_all',
    channelId: 'c1',
    scope: 'all',
    lastAccessedAt: 200,
    updatedAt: 200,
    messageCount: 2,
    bytes: 200,
    latestMsgTime: 5000,
    previewMsg: { msgId: 'fan-new', msgTime: 5000, bodys: { text: '旧缓存粉丝发言' } },
  },
  {
    cacheKey: 'c2_all',
    channelId: 'c2',
    scope: 'all',
    lastAccessedAt: 300,
    updatedAt: 300,
    messageCount: 2,
    bytes: 200,
    latestMsgTime: 6000,
    previewMsg: { msgId: 'idol-marked', msgTime: 6000, bodys: { text: '含粉丝下提取的成员消息' } },
    previewIsIdol: true,
  },
]);
assert.equal(previewMap.c1?.msgId, 'idol-old', '旧版无标记 all 缓存粉丝预览不得覆盖 idol 预览');
assert.equal(
  previewMap.c2?.msgId,
  'idol-marked',
  '带 previewIsIdol=true 的 all 缓存可提供成员预览',
);

// 6. roomMessageCache 内存索引 + LRU 热读 + 延迟索引刷盘与清理一致性
function loadTs(relPath, extraRequire = {}) {
  const src = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const m = { exports: {} };
  vm.runInNewContext(out, {
    module: m,
    exports: m.exports,
    require: (id) => {
      if (id in extraRequire) return extraRequire[id];
      throw new Error(`Unexpected require("${id}") in ${relPath}`);
    },
    setTimeout,
    clearTimeout,
    console,
  });
  return /** @type {any} */ (m.exports);
}

await (async () => {
  const fsFiles = new Map();
  const fsDirs = new Set(['file:///doc/']);
  const counters = { read: 0, write: 0, info: 0, del: 0 };
  const fileSystemMock = {
    documentDirectory: 'file:///doc/',
    async getInfoAsync(p) {
      counters.info += 1;
      return { exists: fsFiles.has(p) || fsDirs.has(p) };
    },
    async makeDirectoryAsync(dir) {
      fsDirs.add(dir);
    },
    async readAsStringAsync(p) {
      counters.read += 1;
      if (!fsFiles.has(p)) throw new Error(`ENOENT ${p}`);
      return fsFiles.get(p);
    },
    async writeAsStringAsync(p, content) {
      counters.write += 1;
      fsFiles.set(p, String(content));
    },
    async deleteAsync(p) {
      counters.del += 1;
      if (fsFiles.has(p)) fsFiles.delete(p);
      for (const k of Array.from(fsFiles.keys())) {
        if (k.startsWith(p)) fsFiles.delete(k);
      }
      for (const d of Array.from(fsDirs)) {
        if (d.startsWith(p)) fsDirs.delete(d);
      }
    },
  };

  const tokenHashMod = loadTs('../src/utils/tokenHash.ts');
  const roomCacheMod = loadTs('../src/services/roomMessageCache.ts', {
    'expo-file-system/legacy': fileSystemMock,
    '../utils/tokenHash': tokenHashMod,
    '../utils/roomCacheLogic': mod.exports,
  });

  // 6a. write 后 read 命中内存 LRU，不再重复读盘或同步写回 index
  await roomCacheMod.writeCachedRoomMessages(
    'tok-lru-1',
    '2770185',
    'idol',
    {
      memberId: '89653530',
      nextTime: 0,
      hasMore: true,
      messages: [
        { msgId: 'm2', msgTime: 2000, bodys: { text: '二' } },
        { msgId: 'm1', msgTime: 1000, bodys: { text: '一' } },
      ],
    },
    50,
  );
  const afterWriteReads = counters.read;
  const afterWriteWrites = counters.write;
  const hit1 = await roomCacheMod.readCachedRoomMessages('tok-lru-1', '2770185', 'idol');
  const hit2 = await roomCacheMod.readCachedRoomMessages('tok-lru-1', '2770185', 'idol');
  assert.equal(hit1?.messages?.length, 2);
  assert.equal(hit2?.messages?.length, 2);
  assert.equal(counters.read, afterWriteReads, '写入后热读应直接命中内存 LRU，0 读盘');
  assert.equal(counters.write, afterWriteWrites, '热读不应立即同步写回磁盘 index');

  // 6b. 冷启动首读落入 LRU：第二次读取 0 读盘，且不会立刻同步写回 index.json
  const coldTok = 'tok-cold-1';
  const coldDir = `file:///doc/room_msg_cache/${tokenHashMod.tokenHash(coldTok)}/`;
  fsDirs.add(coldDir);
  fsFiles.set(
    `${coldDir}999_idol.json`,
    JSON.stringify({
      channelId: '999',
      scope: 'idol',
      updatedAt: 10,
      nextTime: 0,
      hasMore: false,
      messages: [{ msgId: 'cold-1', msgTime: 1000, bodys: { text: '冷盘消息' } }],
    }),
  );
  fsFiles.set(
    `${coldDir}index.json`,
    JSON.stringify({
      version: 1,
      entries: {
        '999_idol': {
          cacheKey: '999_idol',
          channelId: '999',
          scope: 'idol',
          lastAccessedAt: 1,
          updatedAt: 1,
          messageCount: 1,
          bytes: 100,
          latestMsgTime: 1000,
        },
      },
    }),
  );
  const beforeColdReads = counters.read;
  const beforeColdWrites = counters.write;
  const cold1 = await roomCacheMod.readCachedRoomMessages(coldTok, '999', 'idol');
  assert.equal(cold1?.messages?.[0]?.msgId, 'cold-1');
  assert.equal(counters.write, beforeColdWrites, '冷读更新 lastAccessedAt 应延迟防抖写盘');
  const readsAfterColdFirst = counters.read;
  assert.ok(readsAfterColdFirst > beforeColdReads);
  const cold2 = await roomCacheMod.readCachedRoomMessages(coldTok, '999', 'idol');
  assert.equal(cold2?.messages?.[0]?.msgId, 'cold-1');
  assert.equal(counters.read, readsAfterColdFirst, '第二次读取同一缓存应完全命中内存');

  // clearRoomCache 必须同步清理内存 LRU 与索引缓存
  await roomCacheMod.clearRoomCache('tok-lru-1');
  const afterClear = await roomCacheMod.readCachedRoomMessages('tok-lru-1', '2770185', 'idol');
  assert.equal(afterClear, null, 'clearRoomCache 后不得再从内存返回已清除缓存');

  // 7. qchatRoomCache：隐藏控制消息直接跳过、多条合批写盘、重复消息无变更时不写盘
  const htmlMod = loadTs('../src/utils/html.ts');
  const imageThumbMod = loadTs('../src/utils/imageThumb.ts');
  const jsonMod = loadTs('../src/utils/json.ts');
  const dataMod = loadTs('../src/utils/data.ts', {
    '../i18n': { translate: (/** @type {any} */ s) => s },
    './html': htmlMod,
    './imageThumb': imageThumbMod,
    './json': jsonMod,
    './emojiMap': { __esModule: true, default: {} },
  });
  const formatMod = loadTs('../src/utils/format.ts');
  const messageUtilsMod = loadTs('../src/screens/followedRooms/messageUtils.ts', {
    '../../i18n': { t: (/** @type {any} */ s) => s },
    '../../utils/data': dataMod,
    '../../utils/format': formatMod,
  });
  const roomDomainMod = loadTs('../src/screens/followedRooms/roomDomain.ts', {
    '../../i18n': { t: (/** @type {any} */ s) => s },
    '../../utils/data': dataMod,
    './messageUtils': messageUtilsMod,
  });
  const qchatCacheMod = loadTs('../src/services/qchatRoomCache.ts', {
    '../screens/followedRooms/messageUtils': messageUtilsMod,
    '../screens/followedRooms/roomDomain': roomDomainMod,
    '../utils/data': dataMod,
    '../utils/roomCacheLogic': mod.exports,
    './roomMessageCache': roomCacheMod,
  });

  const smallMember = {
    id: '89653513',
    userId: '89653513',
    channelId: '2769985',
    yklzId: '7063542',
    ownerName: '谭思慧',
  };
  const qchatToken = 'tok-qchat-batch';
  const writesBeforeQChat = counters.write;

  qchatCacheMod.queueQChatSmallRoomMessage({
    token: qchatToken,
    member: smallMember,
    scope: 'idol',
    limitMb: 50,
    message: {
      uuid: 'ctl-1',
      serverId: 2262216,
      channelId: 7063542,
      fromAccount: 'sys',
      fromNick: '',
      time: 3000,
      text: '',
      messageType: 'TEAM_VOICE',
      attachment: {},
      ext: { user: { userId: 89653513, nickName: '谭思慧' } },
    },
  });
  qchatCacheMod.queueQChatSmallRoomMessage({
    token: qchatToken,
    member: smallMember,
    scope: 'idol',
    limitMb: 50,
    message: {
      uuid: 'q-1',
      msgIdClient: 'q-1',
      serverId: 2262216,
      channelId: 7063542,
      fromAccount: 'star',
      fromNick: '谭思慧',
      time: 4000,
      text: '第一条',
      messageType: 'TEXT',
      attachment: {},
      ext: { user: { userId: 89653513, nickName: '谭思慧' } },
    },
  });
  qchatCacheMod.queueQChatSmallRoomMessage({
    token: qchatToken,
    member: smallMember,
    scope: 'idol',
    limitMb: 50,
    message: {
      uuid: 'q-2',
      msgIdClient: 'q-2',
      serverId: 2262216,
      channelId: 7063542,
      fromAccount: 'star',
      fromNick: '谭思慧',
      time: 5000,
      text: '第二条',
      messageType: 'TEXT',
      attachment: {},
      ext: { user: { userId: 89653513, nickName: '谭思慧' } },
    },
  });

  await qchatCacheMod.flushQChatSmallRoomCache();
  const cachedQChat = await roomCacheMod.readCachedRoomMessages(qchatToken, '7063542', 'idol');
  assert.equal(cachedQChat?.messages?.length, 2, 'TEAM_VOICE 控制消息应跳过且两条突发合批落盘');
  assert.equal(
    counters.write - writesBeforeQChat,
    2,
    '合批一次写入应只产生 1 次消息文件 + 1 次 index 写入',
  );

  // 重复投递完全相同消息时应跳过写盘
  const writesBeforeDup = counters.write;
  qchatCacheMod.queueQChatSmallRoomMessage({
    token: qchatToken,
    member: smallMember,
    scope: 'idol',
    limitMb: 50,
    message: {
      uuid: 'q-2',
      msgIdClient: 'q-2',
      serverId: 2262216,
      channelId: 7063542,
      fromAccount: 'star',
      fromNick: '谭思慧',
      time: 5000,
      text: '第二条',
      messageType: 'TEXT',
      attachment: {},
      ext: { user: { userId: 89653513, nickName: '谭思慧' } },
    },
  });
  await qchatCacheMod.flushQChatSmallRoomCache();
  assert.equal(counters.write, writesBeforeDup, '无新增/变更消息时不应重复写盘');
  await roomCacheMod.clearRoomCache(qchatToken);
  // 8. 小房间大房间污染自愈：剔除带大房间 channelId 或无 channelId 但命大房间消息 ID 的脏缓存，保留真小房间消息
  {
    const bigMsgs = [
      { msgIdServer: 'srv-big-1', msgIdClient: 'cli-big-1', msgTime: 1000, bodys: '困死我了现在' },
      { msgIdServer: 'srv-big-2', msgIdClient: 'cli-big-2', msgTime: 900, bodys: '去练舞了' },
    ];
    const mixedSmallCache = [
      // 带大房间 channelId 的污染消息
      { msgIdServer: 'srv-big-tagged', channelId: '1230636', msgTime: 1200, bodys: '亲子时间' },
      // 无 channelId 的旧版 HTTP 污染消息（靠大房间稳定 ID 命中剔除）
      { msgIdClient: 'cli-big-1', msgTime: 1000, bodys: '困死我了现在' },
      // 真正属于小房间的历史消息（应完整保留）
      { msgIdClient: 'cli-small-real', channelId: '41538066', msgTime: 1100, bodys: '小房间晚安' },
      { msgIdClient: 'cli-small-untagged', msgTime: 800, bodys: '仅小房间有的消息' },
    ];
    const res = stripPollutedSmallRoomMessages(mixedSmallCache, {
      smallChannelId: '41538066',
      bigChannelId: '1230636',
      bigMessages: bigMsgs,
    });
    assert.equal(res.removedCount, 2, '应剔除 2 条大房间污染消息');
    assert.deepEqual(
      res.cleaned.map((m) => m.msgIdClient),
      ['cli-small-real', 'cli-small-untagged'],
      '真小房间消息必须保留',
    );
  }
})();

console.log('房间消息本地缓存核心逻辑测试通过');
