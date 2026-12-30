import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadTs(relPath, mocks = {}) {
  const fullPath = path.resolve(rootDir, relPath);
  const src = readFileSync(fullPath, 'utf8');
  const code = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const fn = vm.runInNewContext(`(function(exports, require, module) {\n${code}\n})`, {});
  fn(
    mod.exports,
    (id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected import ${id} in ${relPath}`);
    },
    mod,
  );
  return mod.exports;
}

const htmlMod = loadTs('src/utils/html.ts');
const jsonMod = loadTs('src/utils/json.ts');
const dataMod = loadTs('src/utils/data.ts', {
  '../i18n': { translate: (s) => s },
  './html': htmlMod,
  './imageThumb': { normalizeImageHost: (u) => u },
  './json': jsonMod,
  './emojiMap': { default: {} },
});
const formatMod = loadTs('src/utils/format.ts');
const membersMod = loadTs('src/utils/members.ts');
const durationMod = loadTs('src/utils/duration.ts');
const mediaUrlMod = loadTs('src/utils/mediaUrl.ts');
const parserMod = loadTs('src/utils/privateMessageParser.ts', {
  '../i18n': { translate: (s) => s },
  './data': dataMod,
  './duration': durationMod,
  './mediaUrl': mediaUrlMod,
});
const flipCacheMergeMod = loadTs('src/utils/flipCacheMerge.ts', {
  './data': dataMod,
  './format': formatMod,
  './members': membersMod,
});
const flipPmSyncMod = loadTs('src/utils/flipPmSync.ts', {
  './data': dataMod,
  './format': formatMod,
  './flipCacheMerge': flipCacheMergeMod,
  './privateMessageParser': parserMod,
});
const {
  mergeFlipPageRefresh,
  appendFlipPage,
  flipRecordKey,
  shouldProbeMoreFlips,
  extractFlipTargetIds,
  extractFlipMemberId,
  getFlipOperationMode,
  buildFlipQuickMemberGroups,
  describeFlipRecency,
  isFlipWithdrawStatus,
  removeFlipRecordById,
} = flipCacheMergeMod;
const {
  isPrivateFlipQuestionMessage,
  extractPmFlipQuestionMeta,
  upsertSyncedFlipEntry,
  filterSyncedFlips,
  resolvePmFlipStates,
} = flipPmSyncMod;

function makeFlip(idx, extra = {}) {
  return {
    questionId: `q-${idx}`,
    qtime: 1700000000000 - idx * 60000,
    memberId: `m-${idx % 5}`,
    status: 2,
    content: `问题 ${idx}`,
    ...extra,
  };
}

// 1. 已有 320 条完整历史（hasMore = false），刷新第 1 页新增 2 条且更新状态，历史不得回退成 100 条
{
  const prev = Array.from({ length: 320 }, (_, i) =>
    makeFlip(i + 1, i === 0 ? { status: 1, answer: '' } : {}),
  );
  const incoming = [
    makeFlip(-1, { status: 1 }),
    makeFlip(0, { status: 1 }),
    makeFlip(1, { status: 2, answer: '回复啦' }),
    ...Array.from({ length: 97 }, (_, i) => makeFlip(i + 2)),
  ];
  const merged = mergeFlipPageRefresh(prev, incoming, false, 100);
  assert.equal(merged.bridged, true);
  assert.equal(merged.items.length, 322, '应保留全部 320 条历史并合入 2 条新记录');
  assert.equal(merged.hasMore, false, '全量抓取完成后刷新不得重置 hasMore');
  assert.equal(merged.pageCount, 3, '下次翻页起点应向下取整避免漏项');
  assert.equal(merged.items[2].status, 2, '第 1 页最新状态应覆盖缓存旧状态');
  assert.equal(merged.items[2].answer, '回复啦');
}

// 2. 分页加载中（仅加载了 200 条，hasMore = true），刷新第 1 页后保持分页接续
{
  const prev = Array.from({ length: 200 }, (_, i) => makeFlip(i + 1));
  const incoming = [makeFlip(0), ...Array.from({ length: 99 }, (_, i) => makeFlip(i + 1))];
  const merged = mergeFlipPageRefresh(prev, incoming, true, 100);
  assert.equal(merged.items.length, 201);
  assert.equal(merged.hasMore, true);
  assert.equal(merged.pageCount, 2);

  // 追加第 3 页（beginLimit = 200）时与边界第 200 条重叠应自动去重
  const page3 = Array.from({ length: 50 }, (_, i) => makeFlip(200 + i));
  const appended = appendFlipPage(merged.items, page3);
  assert.equal(appended.length, 250);
  assert.equal(flipRecordKey(appended[0]), 'q-0');
}

// 3. 本地为空时首次加载 1 页不足 100 条
{
  const first = Array.from({ length: 42 }, (_, i) => makeFlip(i + 1));
  const merged = mergeFlipPageRefresh([], first, true, 100);
  assert.equal(merged.items.length, 42);
  assert.equal(merged.hasMore, false);
}

// 4. 服务端返回与本地完全无交集的整页 100 条（中间存在 >100 条未拉取跨度）时重置为最新页避免中间漏数
{
  const prev = Array.from({ length: 120 }, (_, i) => makeFlip(i + 500));
  const incoming = Array.from({ length: 100 }, (_, i) => makeFlip(i + 1));
  const merged = mergeFlipPageRefresh(prev, incoming, false, 100);
  assert.equal(merged.bridged, false);
  assert.equal(merged.items.length, 100);
  assert.equal(merged.hasMore, true);
  assert.equal(merged.pageCount, 1);
}

// 4b. 服务端单页上限低于 100（20 / 50）或近 100（98）时，仍应判定需探测下一页；桌面端 20 页宽 < 20 即终止
{
  assert.equal(shouldProbeMoreFlips(0, 100), false);
  assert.equal(shouldProbeMoreFlips(20, 100), true);
  assert.equal(shouldProbeMoreFlips(50, 100), true);
  assert.equal(shouldProbeMoreFlips(98, 100), true);
  assert.equal(shouldProbeMoreFlips(100, 100), true);
  assert.equal(shouldProbeMoreFlips(42, 100), false);
  assert.equal(shouldProbeMoreFlips(20, 20), true);
  assert.equal(shouldProbeMoreFlips(19, 20), false);

  const ninetyEight = Array.from({ length: 98 }, (_, i) => makeFlip(i + 1));
  const merged98 = mergeFlipPageRefresh([], ninetyEight, true, 100);
  assert.equal(merged98.hasMore, true, '第 1 页返回 98 条（略少于 100）时不应直接封死分页');
}

const { tokenHash } = loadTs('src/utils/tokenHash.ts');
const fakeStore = new Map();
const fakeAsyncStorage = {
  __esModule: true,
  default: {
    getItem: async (k) => (fakeStore.has(k) ? fakeStore.get(k) : null),
    setItem: async (k, v) => {
      fakeStore.set(k, v);
    },
    removeItem: async (k) => {
      fakeStore.delete(k);
    },
    multiRemove: async (keys) => {
      for (const k of keys || []) fakeStore.delete(k);
    },
    getAllKeys: async () => [...fakeStore.keys()],
  },
};
const flipCacheMod = loadTs('src/services/flipCache.ts', {
  '@react-native-async-storage/async-storage': fakeAsyncStorage,
  '../utils/flipCacheMerge': flipCacheMergeMod,
  '../utils/tokenHash': { tokenHash },
});
const {
  FLIP_CACHE_MAX_BYTES,
  FLIP_CACHE_MAX_ITEMS,
  readFlipCache,
  writeFlipCache,
  clearFlipCache,
} = flipCacheMod;
const {
  peekFlipSyncEntries,
  readFlipSyncEntries,
  recordSyncedFlipOperation,
  subscribeFlipSync,
  clearFlipSyncEntries,
  pruneFlipSyncEntries,
} = loadTs('src/services/flipOperationSync.ts', {
  '@react-native-async-storage/async-storage': fakeAsyncStorage,
  '../utils/flipCacheMerge': flipCacheMergeMod,
  '../utils/flipPmSync': flipPmSyncMod,
  '../utils/tokenHash': { tokenHash },
  './flipCache': flipCacheMod,
});

// 5. 超条数/超字节写入 flipCache 时自动截断，并重置 hasMore/pageCount 以支持继续分页
(async () => {
  const overItems = Array.from({ length: FLIP_CACHE_MAX_ITEMS + 250 }, (_, i) => makeFlip(i + 1));
  await writeFlipCache('tok-cap-items', {
    items: overItems,
    hasMore: false,
    pageCount: 13,
  });
  const snapItems = await readFlipCache('tok-cap-items');
  assert.ok(snapItems);
  assert.equal(snapItems.items.length, FLIP_CACHE_MAX_ITEMS);
  assert.equal(snapItems.hasMore, true, '被上限截断后必须保留 hasMore=true 以便继续加载历史');
  assert.equal(snapItems.pageCount, Math.floor(FLIP_CACHE_MAX_ITEMS / 100));

  // 超大单条正文触发字节上限裁剪，不能写入超过 SQLite CursorWindow 预算的巨型 JSON
  const heavyItems = Array.from({ length: 240 }, (_, i) =>
    makeFlip(i + 1, { answer: 'a'.repeat(5000) }),
  );
  await writeFlipCache('tok-cap-bytes', {
    items: heavyItems,
    hasMore: false,
    pageCount: 3,
  });
  const storedKey = [...fakeStore.keys()].find((k) => k.endsWith(tokenHash('tok-cap-bytes')));
  assert.ok(storedKey, '应写入裁剪后的翻牌缓存');
  const rawBytes = Buffer.byteLength(fakeStore.get(storedKey), 'utf8');
  assert.ok(
    rawBytes <= FLIP_CACHE_MAX_BYTES,
    `缓存大小 ${rawBytes} 不得超过预算 ${FLIP_CACHE_MAX_BYTES}`,
  );
  const snapBytes = await readFlipCache('tok-cap-bytes');
  assert.ok(snapBytes && snapBytes.items.length < 240 && snapBytes.items.length >= 100);
  assert.equal(snapBytes.hasMore, true);

  // tokenHash 64 位双哈希对相近 token 无碰撞
  const hA = tokenHash('user-token-001');
  const hB = tokenHash('user-token-002');
  assert.notEqual(hA, hB);
  assert.ok(hA.includes('_'));

  // 多账号翻牌缓存互不干扰且切号不删除旧账号快照
  await writeFlipCache('tok-acct-a', {
    items: [makeFlip(1, { content: 'A账号翻牌' })],
    hasMore: false,
    pageCount: 1,
  });
  await writeFlipCache('tok-acct-b', {
    items: [makeFlip(2, { content: 'B账号翻牌' })],
    hasMore: false,
    pageCount: 1,
  });
  const snapA = await readFlipCache('tok-acct-a');
  const snapB = await readFlipCache('tok-acct-b');
  assert.equal(snapA?.items[0]?.content, 'A账号翻牌');
  assert.equal(snapB?.items[0]?.content, 'B账号翻牌');

  await clearFlipCache('tok-cap-items');
  assert.equal(await readFlipCache('tok-cap-items'), null);

  // 6. 最近翻牌目标提取：兼容 baseUserInfo.userId / starId / 姓名回退，并按最新发送倒序+统计次数+去重关注
  const mockMembers = [
    {
      id: '1001',
      userId: '1001',
      ownerName: '成员甲',
      isInGroup: true,
      groupName: 'SNH48',
      team: 'TEAM SII',
    },
    {
      id: '1002',
      memberId: '2002',
      ownerName: 'SNH48-成员乙',
      isInGroup: true,
      groupName: 'SNH48',
      team: 'TEAM NII',
    },
    {
      id: '1003',
      userId: '1003',
      ownerName: '成员丙',
      isInGroup: true,
      groupName: 'GNZ48',
      team: 'TEAM G',
    },
    {
      id: '1004',
      userId: '1004',
      ownerName: '成员丁',
      isInGroup: true,
      groupName: 'SNH48',
      team: 'TEAM HII',
    },
    {
      id: '1005',
      userId: '1005',
      ownerName: '毕业成员',
      isInGroup: false,
      state: 'graduated',
      groupName: 'SNH48',
      team: 'TEAM X',
    },
  ];
  const baseNow = new Date(2026, 10, 29, 20, 30, 0).getTime();
  const sampleFlips = [
    // 口袋48 真实结构：目标成员仅在 baseUserInfo.userId 下，无顶层 memberId
    {
      questionId: 'qf-1',
      qtime: baseNow - 2 * 3600_000,
      baseUserInfo: { userId: 1001, nickname: 'SNH48-成员甲' },
    },
    {
      questionId: 'qf-2',
      qtime: baseNow - 24 * 3600_000,
      baseUserInfo: { userId: 1001, nickname: 'SNH48-成员甲' },
    },
    // ID 不同但昵称可匹配到成员乙
    {
      questionId: 'qf-3',
      qtime: baseNow - 30 * 60_000,
      baseUserInfo: { userId: '99999', nickname: 'SNH48-成员乙' },
    },
    // 毕业成员不应被推荐用于发送新翻牌
    {
      questionId: 'qf-4',
      qtime: baseNow - 5 * 60_000,
      baseUserInfo: { userId: '1005', nickname: '毕业成员' },
    },
  ];
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(extractFlipTargetIds(sampleFlips[0])), ['1001']);

  const groups1 = buildFlipQuickMemberGroups({
    members: mockMembers,
    flips: sampleFlips,
    followedIds: ['1001', '1003', '1004'],
  });
  assert.deepEqual(
    plain(groups1.recentMembers.map((x) => [x.member.id, x.count])),
    [
      ['1002', 1],
      ['1001', 2],
    ],
    '应识别 baseUserInfo.userId 与姓名回退并按最新翻牌时间倒序排列',
  );
  assert.deepEqual(
    plain(groups1.followedMembers.map((m) => m.id)),
    ['1003', '1004'],
    '关注列表应剔除已在最近翻牌中展示的成员避免重复',
  );

  // 本地刚发送一条（尚未同步进服务端列表）应立即顶到第 1 且次数 +1；若时间差 <=5s 视为同一条不重复计数
  const groupsWithLocalSame = buildFlipQuickMemberGroups({
    members: mockMembers,
    flips: sampleFlips,
    followedIds: ['1001', '1003'],
    localRecentTargets: [{ memberId: '1002', sentAt: baseNow - 30 * 60_000 + 2000 }],
  });
  assert.equal(groupsWithLocalSame.recentMembers[0].member.id, '1002');
  assert.equal(groupsWithLocalSame.recentMembers[0].count, 1, '已同步翻牌不重复叠加次数');

  const groupsWithLocalNew = buildFlipQuickMemberGroups({
    members: mockMembers,
    flips: sampleFlips,
    followedIds: ['1001', '1003'],
    localRecentTargets: [{ memberId: '1003', sentAt: baseNow - 10_000, name: '成员丙' }],
  });
  assert.deepEqual(plain(groupsWithLocalNew.recentMembers.map((x) => [x.member.id, x.count])), [
    ['1003', 1],
    ['1002', 1],
    ['1001', 2],
  ]);

  // 7. 最近翻牌持久化模块：写入/读取/切号清理
  const asyncMock = {
    __esModule: true,
    default: {
      getItem: async (k) => (fakeStore.has(k) ? fakeStore.get(k) : null),
      setItem: async (k, v) => {
        fakeStore.set(k, v);
      },
      removeItem: async (k) => {
        fakeStore.delete(k);
      },
      getAllKeys: async () => [...fakeStore.keys()],
      multiRemove: async (ks) => {
        for (const k of ks) fakeStore.delete(k);
      },
    },
  };
  const {
    peekFlipRecentTargets,
    readFlipRecentTargets,
    recordFlipRecentTarget,
    clearFlipRecentTargets,
    pruneFlipRecentTargets,
  } = loadTs('src/services/flipRecentTargets.ts', {
    '@react-native-async-storage/async-storage': asyncMock,
    '../utils/tokenHash': { tokenHash },
  });
  await recordFlipRecentTarget('tok-a', mockMembers[0], 1000);
  await recordFlipRecentTarget('tok-a', mockMembers[2], 2000);
  await recordFlipRecentTarget('tok-b', mockMembers[1], 3000);
  assert.deepEqual(plain(peekFlipRecentTargets('tok-a').map((x) => x.memberId)), ['1003', '1001']);
  assert.deepEqual(plain((await readFlipRecentTargets('tok-a')).map((x) => x.memberId)), [
    '1003',
    '1001',
  ]);
  await pruneFlipRecentTargets('tok-a');
  assert.deepEqual(plain(await readFlipRecentTargets('tok-b')), []);
  await clearFlipRecentTargets('tok-a');
  assert.deepEqual(plain(await readFlipRecentTargets('tok-a')), []);

  // 8. 最近时间描述函数输出与 i18n 键覆盖校验
  assert.deepEqual(plain(describeFlipRecency(baseNow - 60_000, baseNow)), { i18nKey: '刚刚' });
  assert.deepEqual(plain(describeFlipRecency(baseNow - 25 * 60_000, baseNow)), {
    i18nKey: '{n}分钟前',
    params: { n: 25 },
  });
  assert.deepEqual(plain(describeFlipRecency(baseNow - 2 * 3600_000, baseNow)), {
    i18nKey: '{n}小时前',
    params: { n: 2 },
  });
  assert.deepEqual(plain(describeFlipRecency(new Date(2026, 10, 29, 8, 0, 0).getTime(), baseNow)), {
    i18nKey: '今天',
  });
  assert.deepEqual(
    plain(describeFlipRecency(new Date(2026, 10, 28, 22, 0, 0).getTime(), baseNow)),
    { i18nKey: '昨天' },
  );
  assert.deepEqual(
    plain(describeFlipRecency(new Date(2026, 10, 25, 12, 0, 0).getTime(), baseNow)),
    { i18nKey: '{n}天前', params: { n: 4 } },
  );

  // 9. 翻牌撤回/删除状态判定与缓存列表移除
  assert.equal(isFlipWithdrawStatus(1), true, '等待回复中(1)应走撤回');
  assert.equal(isFlipWithdrawStatus(5), true, '翻牌中(5)应走撤回');
  assert.equal(isFlipWithdrawStatus(2), false, '已翻牌(2)不走撤回');
  assert.equal(isFlipWithdrawStatus(3), false, '已退款(3)不走撤回');
  assert.equal(getFlipOperationMode(1), 'withdraw');
  assert.equal(getFlipOperationMode(5), 'withdraw');
  assert.equal(getFlipOperationMode(3), 'delete');
  assert.equal(getFlipOperationMode(4), 'delete');
  assert.equal(getFlipOperationMode(2), null, '已回复(2)不允许删除');
  assert.equal(getFlipOperationMode(0), null);
  assert.equal(
    extractFlipMemberId({ userId: 'fan-999', baseUserInfo: { userId: 1001, nickname: '成员甲' } }),
    '1001',
    '应提取成员 ID 并排除提问粉丝自身 userId',
  );
  const beforeRemove = [makeFlip(1), makeFlip(2, { questionId: '', qid: 'qid-2' }), makeFlip(3)];
  assert.equal(removeFlipRecordById(beforeRemove, 'missing-id'), beforeRemove);
  const afterRemove1 = removeFlipRecordById(beforeRemove, 'q-1');
  assert.deepEqual(plain(afterRemove1.map(flipRecordKey)), ['qid-2', 'q-3']);
  const afterRemove2 = removeFlipRecordById(afterRemove1, 'qid-2');
  assert.deepEqual(plain(afterRemove2.map(flipRecordKey)), ['q-3']);

  // 10. 私信翻牌状态匹配、撤回保留文字与 FlipScreen / PM 双向同步
  {
    const baseT = 1730000000000;
    const makePmQuestion = (id, text, ts, extraBody = {}) => ({
      messageId: id,
      msgTime: ts,
      messageType: 'FLIPCARD_QUESTION',
      content: {
        messageType: 'FLIPCARD_QUESTION',
        question: text,
        text,
        ...extraBody,
      },
    });
    const pmMsgs = [
      {
        msgKey: 'm-1',
        isMine: true,
        item: makePmQuestion('srv-1', '早安吗', baseT),
      },
      {
        msgKey: 'm-2',
        isMine: true,
        item: makePmQuestion('srv-2', '早安吗', baseT + 30 * 60_000),
      },
      {
        msgKey: 'm-3',
        isMine: true,
        item: makePmQuestion('srv-3', '今天吃什么', baseT + 60 * 60_000),
      },
      {
        msgKey: 'm-4',
        isMine: true,
        item: makePmQuestion('srv-4', '旧问题', baseT + 90 * 60_000),
      },
      {
        msgKey: 'm-5',
        isMine: true,
        item: makePmQuestion('srv-5', '进行中', baseT + 120 * 60_000),
      },
      {
        msgKey: 'm-ans',
        isMine: false,
        item: {
          messageId: 'srv-ans',
          msgTime: baseT + 91 * 60_000,
          messageType: 'FLIPCARD_ANSWER',
          content: {
            messageType: 'FLIPCARD',
            questionId: 'q-ans',
            question: '旧问题',
            answer: '吃火锅',
          },
        },
      },
      {
        msgKey: 'm-text',
        isMine: true,
        item: { messageId: 'srv-txt', msgTime: baseT + 10_000, body: '普通私信' },
      },
    ];
    assert.equal(isPrivateFlipQuestionMessage(pmMsgs[0].item), true);
    assert.equal(isPrivateFlipQuestionMessage(pmMsgs[6].item), false);
    assert.equal(extractPmFlipQuestionMeta(pmMsgs[0].item).questionText, '早安吗');

    const flipItems = [
      {
        questionId: 'q-early-answered',
        memberId: '1001',
        status: 2,
        content: '早安吗',
        qtime: baseT + 1500,
      },
      {
        questionId: 'q-late-pending',
        memberId: '1001',
        status: 1,
        content: '早安吗',
        qtime: baseT + 30 * 60_000 + 2000,
      },
      {
        questionId: 'q-refunded',
        memberId: '1001',
        status: 4,
        content: '今天吃什么',
        qtime: baseT + 60 * 60_000 + 1000,
      },
      {
        questionId: 'q-ans',
        memberId: '1001',
        status: 2,
        content: '旧问题',
        qtime: baseT + 90 * 60_000 + 500,
      },
      {
        questionId: 'q-proc',
        memberId: '1001',
        status: 5,
        content: '进行中',
        qtime: baseT + 120 * 60_000 + 800,
      },
    ];

    const resolved1 = resolvePmFlipStates({
      messages: pmMsgs,
      memberId: '1001',
      flipItems,
      syncEntries: [],
    });
    assert.equal(resolved1.get('m-1').statusKind, 'answered');
    assert.equal(resolved1.get('m-1').actionMode, null, '同文较早一条已回复不得误配为可撤回');
    assert.equal(resolved1.get('m-2').statusKind, 'pending');
    assert.equal(resolved1.get('m-2').actionMode, 'withdraw', '同文较晚未回复应允许撤回');
    assert.equal(resolved1.get('m-2').questionId, 'q-late-pending');
    assert.equal(resolved1.get('m-3').statusKind, 'refunded');
    assert.equal(resolved1.get('m-3').actionMode, 'delete');
    assert.equal(resolved1.get('m-3').hasServerFlipRecord, true);
    assert.equal(resolved1.get('m-4').statusKind, 'answered');
    assert.equal(resolved1.get('m-4').actionMode, null);
    assert.equal(resolved1.get('m-5').statusKind, 'processing');
    assert.equal(resolved1.get('m-5').actionMode, 'withdraw');

    await writeFlipCache('tok-sync', {
      items: flipItems,
      hasMore: false,
      pageCount: 1,
    });
    let observedSync = [];
    const off = subscribeFlipSync('tok-sync', (entries) => {
      observedSync = entries;
    });

    // 在私信中撤回 m-2：应保留私信文字（变为已撤回/可删），并同步移出翻牌页等待列表与缓存
    const entriesAfterWithdraw = await recordSyncedFlipOperation({
      token: 'tok-sync',
      state: 'withdrawn',
      questionId: 'q-late-pending',
      memberId: '1001',
      questionText: '早安吗',
      qtimeMs: baseT + 30 * 60_000,
      msgId: 'srv-2',
    });
    assert.equal(observedSync.length, 1);
    assert.equal(peekFlipSyncEntries('tok-sync').length, 1);
    assert.deepEqual(
      plain(filterSyncedFlips(flipItems, entriesAfterWithdraw).map((x) => x.questionId)),
      ['q-early-answered', 'q-refunded', 'q-ans', 'q-proc'],
    );
    const cacheAfterWithdraw = await readFlipCache('tok-sync');
    assert.ok(
      cacheAfterWithdraw &&
        !cacheAfterWithdraw.items.some((x) => x.questionId === 'q-late-pending'),
    );

    const resolved2 = resolvePmFlipStates({
      messages: pmMsgs,
      memberId: '1001',
      flipItems,
      syncEntries: entriesAfterWithdraw,
    });
    assert.equal(resolved2.get('m-2').hiddenDeleted, false, '撤回后私信必须保留原提问气泡');
    assert.equal(resolved2.get('m-2').statusKind, 'withdrawn');
    assert.equal(resolved2.get('m-2').actionMode, 'delete', '已撤回气泡再次长按可删除');

    // 在 FlipScreen 或 PM 删除 m-3 (已退款)：两端均隐藏/移除
    const entriesAfterDelete = await recordSyncedFlipOperation({
      token: 'tok-sync',
      state: 'deleted',
      questionId: 'q-refunded',
      memberId: '1001',
      questionText: '今天吃什么',
      qtimeMs: baseT + 60 * 60_000 + 1000,
    });
    assert.deepEqual(
      plain(filterSyncedFlips(flipItems, entriesAfterDelete).map((x) => x.questionId)),
      ['q-early-answered', 'q-ans', 'q-proc'],
    );
    const resolved3 = resolvePmFlipStates({
      messages: pmMsgs,
      memberId: '1001',
      flipItems,
      syncEntries: entriesAfterDelete,
    });
    assert.equal(
      resolved3.get('m-3').hiddenDeleted,
      true,
      'FlipScreen 删除退款记录后私信应同步隐藏',
    );

    // 11. 历史已撤回（服务端 question/list 已无记录、且无本地 sync 记录）的翻牌提问：在完成覆盖扫描后允许删除
    const historicalMsgs = [
      {
        msgKey: 'm-old-withdrawn',
        isMine: true,
        item: makePmQuestion('srv-old-w', '以前在官方端撤回的问题', baseT - 2 * 86_400_000),
      },
      {
        msgKey: 'm-old-answered-by-bubble',
        isMine: true,
        item: makePmQuestion('srv-old-a', '很早之前问的问题', baseT - 30 * 86_400_000),
      },
      {
        msgKey: 'm-old-answer-card',
        isMine: false,
        item: {
          messageId: 'srv-old-ans',
          msgTime: baseT - 30 * 86_400_000 + 3600_000,
          messageType: 'FLIPCARD_ANSWER',
          content: {
            messageType: 'FLIPCARD',
            question: '很早之前问的问题',
            answer: '以前回复过啦',
          },
        },
      },
      {
        msgKey: 'm-just-sent',
        isMine: true,
        item: makePmQuestion('srv-fresh', '刚刚发出的问题', baseT - 10_000),
      },
    ];

    // 未覆盖到该时间点且未穷举时，不得误判历史未匹配记录
    const partialRes = resolvePmFlipStates({
      messages: historicalMsgs,
      memberId: '1001',
      flipItems: [],
      syncEntries: [],
      flipCoverage: {
        loaded: true,
        exhausted: false,
        oldestTimeMs: baseT - 86_400_000,
        nowMs: baseT,
      },
    });
    assert.equal(partialRes.get('m-old-withdrawn').actionMode, null);
    assert.equal(partialRes.get('m-old-answered-by-bubble').statusKind, 'answered');
    assert.equal(
      partialRes.get('m-old-answered-by-bubble').actionMode,
      null,
      '有对应 FLIPCARD_ANSWER 气泡的旧提问即使超出分页也不能删',
    );
    assert.equal(partialRes.get('m-just-sent').actionMode, null, '刚发出60秒内不得误判已撤回');

    // 当服务端列表已覆盖/穷举（exhausted = true），历史已撤回无回复气泡的提问自动可删并标为已撤回
    const exhaustedRes = resolvePmFlipStates({
      messages: historicalMsgs,
      memberId: '1001',
      flipItems: [],
      syncEntries: [],
      flipCoverage: {
        loaded: true,
        exhausted: true,
        oldestTimeMs: 0,
        nowMs: baseT,
      },
    });
    assert.equal(exhaustedRes.get('m-old-withdrawn').statusKind, 'withdrawn');
    assert.equal(exhaustedRes.get('m-old-withdrawn').actionMode, 'delete');
    assert.equal(exhaustedRes.get('m-old-withdrawn').hasServerFlipRecord, false);
    assert.equal(exhaustedRes.get('m-old-answered-by-bubble').statusKind, 'answered');
    assert.equal(exhaustedRes.get('m-old-answered-by-bubble').actionMode, null);
    assert.equal(exhaustedRes.get('m-just-sent').actionMode, null);

    // 回归：questionId 或服务端 msgId 冲突时不得回退到 memberId+文本+时间窗模糊合并
    const distinctByQid = upsertSyncedFlipEntry(
      [
        {
          questionId: 'q-101',
          memberId: '1001',
          questionText: '同样的提问内容',
          qtimeMs: baseT,
          state: 'withdrawn',
        },
      ],
      {
        questionId: 'q-102',
        memberId: '1001',
        questionText: '同样的提问内容',
        qtimeMs: baseT + 1000,
        state: 'deleted',
      },
    );
    assert.equal(distinctByQid.length, 2, '不同 questionId 不应模糊合并');

    const distinctByMsgId = upsertSyncedFlipEntry(
      [
        {
          questionId: '',
          msgId: 'srv-msg-1',
          memberId: '1001',
          questionText: '同样的提问内容',
          qtimeMs: baseT,
          state: 'withdrawn',
        },
      ],
      {
        questionId: '',
        msgId: 'srv-msg-2',
        memberId: '1001',
        questionText: '同样的提问内容',
        qtimeMs: baseT + 1000,
        state: 'deleted',
      },
    );
    assert.equal(distinctByMsgId.length, 2, '不同服务端 msgId 不应模糊合并');

    off();
    await recordSyncedFlipOperation({
      token: 'tok-other-sync',
      state: 'withdrawn',
      questionId: 'q-x',
    });
    await pruneFlipSyncEntries('tok-sync');
    assert.equal((await readFlipSyncEntries('tok-other-sync')).length, 0);
    await clearFlipSyncEntries('tok-sync');
    assert.equal((await readFlipSyncEntries('tok-sync')).length, 0);
  }

  console.log('翻牌本地缓存增量合并与去重测试通过');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
