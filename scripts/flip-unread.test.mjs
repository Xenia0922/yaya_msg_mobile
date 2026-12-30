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
  const fn = vm.runInNewContext(
    `(function(exports, require, module, setTimeout, clearTimeout, setInterval, clearInterval) {\n${code}\n})`,
    {},
  );
  fn(
    mod.exports,
    (id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected import ${id} in ${relPath}`);
    },
    mod,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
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
const tokenHashMod = loadTs('src/utils/tokenHash.ts');

const storageMap = new Map();
const fakeAsyncStorage = {
  __esModule: true,
  default: {
    getItem: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: async (k, v) => {
      storageMap.set(k, v);
    },
    removeItem: async (k) => {
      storageMap.delete(k);
    },
  },
};

let appStateCurrent = 'active';
const appStateListeners = new Set();
const fakeReactNative = {
  AppState: {
    get currentState() {
      return appStateCurrent;
    },
    addEventListener: (_event, cb) => {
      appStateListeners.add(cb);
      return {
        remove: () => {
          appStateListeners.delete(cb);
        },
      };
    },
  },
};

let mockSettings = {
  p48Token: 'tok-user-1',
  yaya_pm_unread_badge: true,
};
const settingsListeners = new Set();
const fakeSettingsStore = {
  getState: () => ({ settings: mockSettings }),
  subscribe: (fn) => {
    settingsListeners.add(fn);
    return () => {
      settingsListeners.delete(fn);
    };
  },
  setSettings: (patch) => {
    mockSettings = { ...mockSettings, ...patch };
    for (const fn of settingsListeners) {
      fn({ settings: mockSettings });
    }
  },
};

let uiFlipUnread = 0;
const fakeUiStore = {
  getState: () => ({
    flipUnread: uiFlipUnread,
    setFlipUnread: (count) => {
      uiFlipUnread = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    },
  }),
};

/** @type {any} */
let mockFlipListResponse = { status: 200, success: true, content: { list: [] } };
let getFlipListCallCount = 0;
let lastGetFlipListArgs = null;
const fakePocketApi = {
  pocketApi: {
    getFlipList: async (...args) => {
      getFlipListCallCount += 1;
      lastGetFlipListArgs = args;
      return mockFlipListResponse;
    },
  },
};

const flipUnreadMod = loadTs('src/services/flipUnread.ts', {
  '@react-native-async-storage/async-storage': fakeAsyncStorage,
  'react-native': fakeReactNative,
  '../api/pocket48': fakePocketApi,
  '../store': {
    useSettingsStore: fakeSettingsStore,
    useUiStore: fakeUiStore,
  },
  '../utils/data': dataMod,
  '../utils/format': formatMod,
  '../utils/tokenHash': tokenHashMod,
});

const {
  FLIP_UNREAD_MAX_SEEN_IDS,
  computeFlipUnreadUpdate,
  consumeUnseenFlipIds,
  markFlipsSeen,
  markFlipQuestionsSeen,
  resetFlipUnreadState,
  syncFlipUnreadNow,
  startGlobalFlipUnreadSync,
} = flipUnreadMod;

const plain = (v) => JSON.parse(JSON.stringify(v));

// 1. Pure computeFlipUnreadUpdate: first-run seeding returns 0 (no false red dot for historical answered flips)
{
  const historicalItems = [
    { questionId: 'q-old-1', status: 2, answerContent: '早安', answerTime: 1700000001000 },
    { id: 'q-old-2', status: 2, answer: '晚安', answerTime: 1700000002000 },
    { questionId: 'q-pending', status: 1, content: '待回答' },
    { questionId: 'q-refunded', status: 3, content: '已退款' },
  ];
  const first = computeFlipUnreadUpdate(historicalItems, null, 1700001000000);
  assert.equal(first.seeded, true, '首次运行应标记 seeded=true');
  assert.equal(first.unreadCount, 0, '首次运行基线建档不得为历史已翻牌亮红点');
  assert.deepEqual(plain(first.nextState.seenIds), ['q-old-1', 'q-old-2']);
  assert.equal(first.nextState.seededAt, 1700001000000);

  // 2. Unanswered (status === 1), processing (5), refunded (3/4) flips do NOT trigger unread
  const withPendingOnly = computeFlipUnreadUpdate(
    [
      { questionId: 'q-new-pending', status: 1, content: '新问题' },
      { questionId: 'q-new-processing', status: 5, content: '翻牌中' },
      { questionId: 'q-new-refunded', status: 4, answerTime: 1700000009000 },
      ...historicalItems,
    ],
    first.nextState,
    1700002000000,
  );
  assert.equal(withPendingOnly.seeded, false);
  assert.equal(withPendingOnly.unreadCount, 0, '未回复/翻牌中/已退款翻牌不得触发未读红点');

  // 3. New answered flip triggers unreadCount = 1 (and does not silently swallow unseen IDs into seenIds)
  const withNewAnswer = computeFlipUnreadUpdate(
    [
      {
        questionId: 'q-fresh-1',
        status: 2,
        answerContent: '新回复来啦',
        answerTime: 1700003000000,
      },
      { questionId: 'q-new-pending', status: 1, content: '仍未回复' },
      ...historicalItems,
    ],
    first.nextState,
    1700003100000,
  );
  assert.equal(withNewAnswer.seeded, false);
  assert.equal(withNewAnswer.unreadCount, 1, '新回复的翻牌应触发未读计数 = 1');
  assert.deepEqual(
    plain(withNewAnswer.nextState.seenIds),
    ['q-old-1', 'q-old-2'],
    '轮询检查本身不得把未查看的新翻牌提前写入 seenIds',
  );

  // 4. Fallback answered detection (answerContent / answer / answerTime > 0) & fallback answerId
  const withFallbackFields = computeFlipUnreadUpdate(
    [
      { answerId: 'ans-only-1', answerContent: '无状态字段但有回复正文' },
      { questionId: 'q-time-only', answerTime: 1700004000000 },
      ...historicalItems,
    ],
    first.nextState,
  );
  assert.equal(withFallbackFields.unreadCount, 2);

  // 5. Bounded seenIds cap (max 200)
  const manyAnswered = Array.from({ length: FLIP_UNREAD_MAX_SEEN_IDS + 50 }, (_, i) => ({
    questionId: `q-cap-${i}`,
    status: 2,
    answerTime: 1700000000000 + i,
  }));
  const capped = computeFlipUnreadUpdate(manyAnswered, null, 1700005000000);
  assert.equal(capped.nextState.seenIds.length, FLIP_UNREAD_MAX_SEEN_IDS);
}

// Stateful AsyncStorage + store + syncFlipUnreadNow + markFlipQuestionsSeen + markFlipsSeen tests
(async () => {
  // 5b. Regression (Bug #2): markFlipQuestionsSeen before initial baseline seed must NOT persist a partial baseline
  resetFlipUnreadState();
  uiFlipUnread = 0;
  storageMap.clear();
  getFlipListCallCount = 0;

  const expectedKey = `yaya_flip_unread_seen_v1:${tokenHashMod.tokenHash('tok-user-1')}`;
  await markFlipQuestionsSeen('tok-user-1', ['q-100']);
  assert.equal(
    storageMap.has(expectedKey),
    false,
    '基线尚未建档前调用 markFlipQuestionsSeen 不得提前写入局部 seenIds',
  );

  // 6. First sync seeds full per-token AsyncStorage watermark and keeps flipUnread = 0 (no false unread for other historical flips)
  mockFlipListResponse = {
    status: 200,
    success: true,
    content: {
      questions: [
        { questionId: 'q-100', status: 2, answer: '历史翻牌1' },
        { questionId: 'q-102', status: 2, answer: '历史翻牌2' },
        { questionId: 'q-101', status: 1, content: '等待回答中' },
      ],
    },
  };
  const firstCount = await syncFlipUnreadNow({ force: true });
  assert.equal(firstCount, 0);
  assert.equal(uiFlipUnread, 0);
  assert.deepEqual(plain(lastGetFlipListArgs), [0, 20, '', 0]);

  assert.ok(storageMap.has(expectedKey), '应按 tokenHash 持久化翻牌已读基线');
  assert.deepEqual(
    plain(JSON.parse(storageMap.get(expectedKey)).seenIds),
    ['q-100', 'q-102'],
    '首次同步应将全部历史已回复翻牌写入基线，不产生误报未读',
  );

  // 7. Subsequent sync with 2 newly answered flips + 1 pending flip -> flipUnread = 2
  mockFlipListResponse = {
    status: 200,
    success: true,
    content: {
      questions: [
        {
          questionId: 'q-201',
          status: 2,
          answerContent: '刚回复的翻牌A',
          answerTime: 1700010000000,
        },
        {
          questionId: 'q-202',
          status: 2,
          answerContent: '刚回复的翻牌B',
          answerTime: 1700010005000,
        },
        { questionId: 'q-101', status: 1, content: '依然等待中' },
        { questionId: 'q-100', status: 2, answer: '历史翻牌1' },
      ],
    },
  };
  const secondCount = await syncFlipUnreadNow({ force: true });
  assert.equal(secondCount, 2);
  assert.equal(uiFlipUnread, 2);

  // 8. markFlipQuestionsSeen decrements unread from 2 -> 1, then clears to 0
  await markFlipQuestionsSeen('tok-user-1', ['q-201']);
  assert.equal(uiFlipUnread, 1, '查看其中 1 条私密翻牌后未读数应减为 1');
  const afterPartialSync = await syncFlipUnreadNow({ force: true });
  assert.equal(afterPartialSync, 1, '再次轮询应保持剩余未读 1 条');

  await markFlipQuestionsSeen('tok-user-1', ['q-202']);
  assert.equal(uiFlipUnread, 0, '查看全部未读问题后未读数应归零');

  // 9. New answered flip triggers unread = 1, then markFlipsSeen clears all & persists
  mockFlipListResponse = {
    status: 200,
    success: true,
    content: {
      questions: [
        { questionId: 'q-203', status: 2, answerContent: '最新翻牌C', answerTime: 1700020000000 },
        {
          questionId: 'q-202',
          status: 2,
          answerContent: '刚回复的翻牌B',
          answerTime: 1700010005000,
        },
        {
          questionId: 'q-201',
          status: 2,
          answerContent: '刚回复的翻牌A',
          answerTime: 1700010000000,
        },
        { questionId: 'q-100', status: 2, answer: '历史翻牌1' },
      ],
    },
  };
  const thirdCount = await syncFlipUnreadNow({ force: true });
  assert.equal(thirdCount, 1);
  assert.equal(uiFlipUnread, 1);

  await markFlipsSeen('tok-user-1', mockFlipListResponse.content.questions);
  assert.equal(uiFlipUnread, 0, '进入翻牌页调用 markFlipsSeen 后应立即清零红点');
  const afterMarkAllSync = await syncFlipUnreadNow({ force: true });
  assert.equal(afterMarkAllSync, 0, 'markFlipsSeen 持久化后再次同步不应复亮红点');

  // 10. Cooldown (5s) skips non-forced call, and background state skips non-forced call
  const callsBeforeCooldown = getFlipListCallCount;
  const skippedCooldown = await syncFlipUnreadNow();
  assert.equal(skippedCooldown, null, '5 秒冷却期内非强制同步应跳过');
  assert.equal(getFlipListCallCount, callsBeforeCooldown);

  resetFlipUnreadState();
  appStateCurrent = 'background';
  const skippedBg = await syncFlipUnreadNow();
  assert.equal(skippedBg, null, '后台状态下非强制同步应跳过');
  appStateCurrent = 'active';

  // 11. Setting disabled or empty token forces flipUnread = 0 without calling API
  uiFlipUnread = 3;
  fakeSettingsStore.setSettings({ yaya_pm_unread_badge: false });
  const callsWhenDisabled = getFlipListCallCount;
  const disabledRes = await syncFlipUnreadNow({ force: true });
  assert.equal(disabledRes, 0);
  assert.equal(uiFlipUnread, 0);
  assert.equal(getFlipListCallCount, callsWhenDisabled);

  fakeSettingsStore.setSettings({ yaya_pm_unread_badge: true, p48Token: '' });
  uiFlipUnread = 2;
  const noTokenRes = await syncFlipUnreadNow({ force: true });
  assert.equal(noTokenRes, 0);
  assert.equal(uiFlipUnread, 0);

  // 12. startGlobalFlipUnreadSync subscribes, syncs on token restore, and tears down cleanly
  resetFlipUnreadState();
  const stopGlobal = startGlobalFlipUnreadSync();
  assert.equal(appStateListeners.size, 1);
  assert.equal(settingsListeners.size, 1);

  mockFlipListResponse = {
    status: 200,
    success: true,
    content: {
      questions: [
        { questionId: 'q-204', status: 2, answerContent: '全局轮询发现新翻牌' },
        { questionId: 'q-203', status: 2, answerContent: '最新翻牌C' },
      ],
    },
  };
  fakeSettingsStore.setSettings({ p48Token: 'tok-user-1', yaya_pm_unread_badge: true });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(uiFlipUnread, 1, '恢复 token 后全局同步应立即检测未读翻牌');

  // 13. consumeUnseenFlipIds returns newly-replied IDs once and clears badge
  const consumed = await consumeUnseenFlipIds('tok-user-1', [
    { questionId: 'q-204', status: 2, answerContent: '全局轮询发现新翻牌' },
    { questionId: 'q-203', status: 2, answerContent: '最新翻牌C' },
  ]);
  assert.deepEqual(plain(consumed), ['q-204'], 'consumeUnseenFlipIds 应返回本次新回复的翻牌 ID');
  assert.equal(uiFlipUnread, 0, 'consumeUnseenFlipIds 后全局未读应归零');
  const consumedAgain = await consumeUnseenFlipIds('tok-user-1', [
    { questionId: 'q-204', status: 2, answerContent: '全局轮询发现新翻牌' },
  ]);
  assert.deepEqual(plain(consumedAgain), [], '二次进入同一翻牌列表不得重复返回已看 ID');

  // 14. consumeUnseenFlipIds ignores ancient historical replies (rank > 20 or answerTime < seededAt)
  const ancientList = [
    ...Array.from({ length: 20 }, () => ({
      questionId: 'q-204',
      status: 2,
      answerContent: 'seen',
      answerTime: Date.now(),
    })),
    { questionId: 'q-page2-old', status: 2, answerContent: '第二页历史旧翻牌', answerTime: 1000 },
  ];
  const consumedPage2 = await consumeUnseenFlipIds('tok-user-1', ancientList);
  assert.deepEqual(plain(consumedPage2), [], '第2页以后历史旧翻牌不得误标新回复');

  const consumedBeforeSeed = await consumeUnseenFlipIds('tok-user-1', [
    {
      questionId: 'q-ancient-untracked',
      status: 2,
      answerContent: '建档前旧翻牌',
      answerTime: 1000,
    },
  ]);
  assert.deepEqual(plain(consumedBeforeSeed), [], '早于基线建档时间的旧翻牌不得误标新回复');

  stopGlobal();
  assert.equal(appStateListeners.size, 0, '卸载全局同步应清理 AppState 监听');
  assert.equal(settingsListeners.size, 0, '卸载全局同步应清理 settings 订阅');

  console.log('翻牌未读红点同步与基线测试通过');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
