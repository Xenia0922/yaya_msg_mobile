import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function loadTsModule(relPath, mocks = {}, globals = {}) {
  const src = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(transpiled, {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected require("${id}") in ${relPath}`);
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Promise,
    ...globals,
  });
  return mod.exports;
}

const privateUnreadMod = loadTsModule('../src/utils/privateUnread.ts');
const {
  getConversationUnreadCount,
  clearConversationUnread,
  privateUnreadCount,
  sumPrivateConversationUnread,
  resolvePrivateUnreadCount,
} = privateUnreadMod;

// getConversationUnreadCount
assert.equal(getConversationUnreadCount(null), 0);
assert.equal(getConversationUnreadCount(undefined), 0);
assert.equal(getConversationUnreadCount('bad'), 0);
assert.equal(getConversationUnreadCount({}), 0);
assert.equal(getConversationUnreadCount({ noreadNum: 5 }), 5);
assert.equal(getConversationUnreadCount({ noreadNum: '3' }), 3);
assert.equal(getConversationUnreadCount({ noreadNum: 2.9 }), 2);
assert.equal(getConversationUnreadCount({ noreadNum: -2 }), 0);
assert.equal(getConversationUnreadCount({ noreadNum: 0, unreadNum: 4 }), 0);
assert.equal(getConversationUnreadCount({ noreadNum: null, unreadNum: '4' }), 4);
assert.equal(getConversationUnreadCount({ noreadNum: '   ', unreadCount: 6.7 }), 6);
assert.equal(getConversationUnreadCount({ unread: '7' }), 7);
assert.equal(getConversationUnreadCount({ noreadNum: true, unreadNum: 2 }), 2);
assert.equal(getConversationUnreadCount({ noreadNum: Number.POSITIVE_INFINITY }), 0);

// clearConversationUnread
{
  const orig = { targetUserId: '101', noreadNum: 3, user: { nickname: 'Alice' } };
  const cleared = clearConversationUnread(orig);
  assert.notEqual(cleared, orig, 'clearConversationUnread 应返回新对象');
  assert.equal(orig.noreadNum, 3, 'clearConversationUnread 不得修改原对象');
  assert.deepEqual(
    { ...cleared },
    { targetUserId: '101', noreadNum: 0, user: { nickname: 'Alice' } },
  );
  assert.equal('unreadNum' in cleared, false, '原对象不含 unreadNum 时不应新增该键');
  assert.equal('unreadCount' in cleared, false, '原对象不含 unreadCount 时不应新增该键');
  assert.equal('unread' in cleared, false, '原对象不含 unread 时不应新增该键');
  assert.equal(getConversationUnreadCount(cleared), 0);

  const altOrig = { targetUserId: '102', unreadNum: 2, unreadCount: '5', unread: 1 };
  const altCleared = clearConversationUnread(altOrig);
  assert.deepEqual(
    { ...altCleared },
    {
      targetUserId: '102',
      unreadNum: 0,
      unreadCount: 0,
      unread: 0,
      noreadNum: 0,
    },
  );
  assert.equal(getConversationUnreadCount(altCleared), 0);
}

assert.equal(privateUnreadCount({ content: { noreadNum: 7 } }), 7);
assert.equal(privateUnreadCount({ content: { unreadNum: '3' } }), 3);
assert.equal(privateUnreadCount({ content: { userMessageNum: 4 } }), 4);
assert.equal(
  privateUnreadCount({ content: { userMessageList: [{ noreadNum: 2 }, { unreadNum: '3' }] } }),
  5,
);
assert.equal(
  sumPrivateConversationUnread([
    { noreadNum: 1 },
    { noreadNum: '2' },
    { noreadNum: -1 },
    { unreadCount: '4' },
    { unread: 2 },
  ]),
  9,
);
assert.equal(privateUnreadCount({ content: 0 }), 0);
assert.equal(privateUnreadCount({ data: '5' }), 5);
assert.equal(privateUnreadCount({ content: { messageNum: 9 } }), 9);
assert.equal(privateUnreadCount({ content: { unreadMessageNum: '2' } }), 2);
assert.equal(privateUnreadCount({ content: {} }), null);
assert.equal(privateUnreadCount({ content: { unreadNum: -1 } }), null);
assert.equal(
  privateUnreadCount({ content: { atme: 3, comment: 2, notice: 1, user: 4 } }),
  4,
  '官方 MsgBoxUnRead.user 应作为私信未读数优先读取',
);
assert.equal(
  privateUnreadCount({ content: { atme: 3, user: 0 } }),
  0,
  '官方 MsgBoxUnRead.user 为 0 时不得回退其他字段',
);
assert.equal(
  privateUnreadCount({ content: { user: { id: 'u1' }, num: 5 } }),
  5,
  'content.user 为对象时不得被当作未读数字段',
);

// resolvePrivateUnreadCount
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, success: true, content: { userMessageList: [] } },
    { status: 200, success: true, content: { unreadNum: 3 } },
  ),
  3,
  '空列表不得覆盖正数 getUnreadMessageCount()',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, success: true, content: { userMessageList: [] } },
    { status: 200, success: true, content: { atme: 3, comment: 2, notice: 1, user: 4 } },
  ),
  4,
  '显式 user 字段应覆盖空列表',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, success: true, content: { userMessageList: [] } },
    { status: 200, success: true, content: { num: 9 } },
  ),
  0,
  '泛化回退字段不得覆盖有效空私信列表 (listUnread === 0)',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, success: true, content: { userMessageList: [] } },
    { status: 200, success: true, content: { messageNum: 6, total: 8 } },
  ),
  0,
  'messageNum/total 等非私信专属字段不得在有效空列表上制造红点',
);
assert.equal(
  resolvePrivateUnreadCount({ status: 200, content: {} }, { status: 200, content: { num: 7 } }),
  7,
  '列表缺少数组字段 (listUnread === null) 时仍可使用泛化回退字段',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 500, success: false, content: { userMessageList: [{ noreadNum: 9 }] } },
    { status: 200, content: { unreadNum: 4 } },
  ),
  4,
  '失败的列表响应应忽略并采用有效计数响应',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, content: {} },
    { status: 200, content: { userMessageNum: 6 } },
  ),
  6,
  '缺少数组字段的列表响应不得被当成 0',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, content: { userMessageList: [{ noreadNum: 2 }, { unreadNum: 3 }] } },
    { status: 200, content: { unreadNum: 2 } },
  ),
  5,
  '两者都有效时应取较大值（列表大于计数）',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, content: { list: [{ noreadNum: 1 }] } },
    { status: 200, content: { unreadNum: 7 } },
  ),
  7,
  '两者都有效时应取较大值（计数大于列表）',
);
assert.equal(
  resolvePrivateUnreadCount(
    { content: { data: [{ unreadCount: 2 }] } },
    { status: 502, success: false, content: { unreadNum: 9 } },
  ),
  2,
  '计数失败时应返回有效列表未读数',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, content: { userMessageList: [] } },
    { status: 200, content: { unreadNum: 0 } },
  ),
  0,
);
assert.equal(
  resolvePrivateUnreadCount({ success: false }, { status: 401, content: { unreadNum: 5 } }),
  null,
  '两者都失败时应返回 null',
);
assert.equal(resolvePrivateUnreadCount(null, undefined), null);

// pocket48.ts: getPrivateMessageList & getPrivateMessageDetail payload parity
{
  const posted = [];
  const noop = () => ({});
  const pocketMod = loadTsModule('../src/api/pocket48.ts', {
    '../store': {
      useMemberStore: { getState: () => ({ members: [], updateMemberRoomIds: () => {} }) },
      useSettingsStore: { getState: () => ({ settings: { p48Token: 'test-token' } }) },
    },
    '../auth': {
      generatePa: () => 'pa-sig',
      generatePaAsync: async () => 'pa-sig',
      getWasmError: () => '',
      initWasm: async () => {},
      invalidatePaCache: () => {},
    },
    '../utils/network': {
      requestJson: async () => ({ status: 200, success: true, content: {} }),
      xhrPost: async (url, data) => {
        posted.push({ url, data });
        return { status: 200, success: true, content: { userMessageList: [] } };
      },
      fetchWithTimeout: async () => ({ ok: true, text: async () => '{}' }),
    },
    '../utils/data': {
      unwrapList: () => [],
      normalizeUrl: (u) => u,
      parseMaybeJson: (v) => v,
      pickText: () => '',
    },
    '../utils/pocketToken': { normalizePocketToken: (v) => String(v || '').trim() },
    '../services/pocketNim/codec': { visibleMicUsers: () => [] },
    '../utils/roomGate': {
      isRoomChannelMissingError: () => false,
      isRoomPermissionDeniedError: () => false,
      parseRoomGateResponse: () => null,
    },
    './pocketHeaders': {
      BASE: 'https://pocketapi.48.cn',
      createArea48Headers: noop,
      createCheckinHeaders: noop,
      createHeaders: noop,
      createInvoiceHeaders: noop,
      createMeet48Headers: noop,
      createPocketAndroidHeaders: noop,
      createPocketLoginHeaders: noop,
      createPocketProfileHeaders: async () => ({}),
      createSeineIosHeaders: noop,
      createWeiboHeaders: noop,
      ensureDeviceId: async () => 'dev-1',
    },
  });

  await pocketMod.pocketApi.getPrivateMessageList();
  assert.equal(posted[0].url, 'https://pocketapi.48.cn/message/api/v1/user/message/list');
  assert.deepEqual(
    { ...posted[0].data },
    { lastTime: 0, limit: 20 },
    'getPrivateMessageList 默认应传 lastTime: 0, limit: 20（对齐官方 APK）',
  );

  await pocketMod.pocketApi.getPrivateMessageList(0);
  assert.deepEqual({ ...posted[1].data }, { lastTime: 0, limit: 20 });

  await pocketMod.pocketApi.getPrivateMessageList(-5, 0);
  assert.deepEqual({ ...posted[2].data }, { lastTime: 0, limit: 20 });

  await pocketMod.pocketApi.getPrivateMessageList(1712345678901.9, 30.8);
  assert.deepEqual({ ...posted[3].data }, { lastTime: 1712345678901, limit: 30 });

  await pocketMod.pocketApi.getPrivateMessageDetail('998877');
  assert.equal(posted[4].url, 'https://pocketapi.48.cn/message/api/v1/user/message/info');
  assert.deepEqual({ ...posted[4].data }, { lastTime: 0, limit: 20, targetUserId: '998877' });

  await pocketMod.pocketApi.getPrivateMessageDetail('998877', 1712345000123.7, 10.2);
  assert.deepEqual(
    { ...posted[5].data },
    { lastTime: 1712345000123, limit: 10, targetUserId: '998877' },
  );
}

// pmUnreadSync.ts: global sync, dedup, cooldown, retry, push bridge, teardown
{
  let nowMs = 1_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms, interval: false, at: nowMs + ms });
    return id;
  };
  const fakeClearTimeout = (id) => {
    timers.delete(id);
  };
  const fakeSetInterval = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms, interval: true, at: nowMs + ms });
    return id;
  };
  const fakeClearInterval = (id) => {
    timers.delete(id);
  };
  class FakeDate extends Date {
    static now() {
      return nowMs;
    }
  }

  let settings = { p48Token: 'tok-A', yaya_pm_unread_badge: true };
  const settingsListeners = new Set();
  const appStateListeners = new Set();
  const pushListeners = new Set();
  const appState = {
    currentState: 'active',
    addEventListener: (_evt, cb) => {
      appStateListeners.add(cb);
      return { remove: () => appStateListeners.delete(cb) };
    },
  };
  let pmUnread = 0;
  const setPmUnreadCalls = [];
  let listCalls = 0;
  let numCalls = 0;
  /** @type {(...args: any[]) => Promise<any>} */
  let listImpl = async () => ({
    status: 200,
    success: true,
    content: { userMessageList: [{ noreadNum: 2 }] },
  });
  /** @type {() => Promise<any>} */
  let numImpl = async () => ({
    status: 200,
    success: true,
    content: { user: 3 },
  });

  const syncMod = loadTsModule(
    '../src/services/pmUnreadSync.ts',
    {
      'react-native': { AppState: appState, Platform: { OS: 'android' } },
      '../api/pocket48': {
        pocketApi: {
          getPrivateMessageList: (...args) => {
            listCalls += 1;
            assert.deepEqual([...args], [0, 20]);
            return listImpl(...args);
          },
          getUnreadMessageCount: () => {
            numCalls += 1;
            return numImpl();
          },
        },
      },
      '../native/PushNotify': {
        onPushStatus: (cb) => {
          pushListeners.add(cb);
          return () => pushListeners.delete(cb);
        },
      },
      '../store': {
        useSettingsStore: {
          getState: () => ({ settings }),
          subscribe: (cb) => {
            settingsListeners.add(cb);
            return () => settingsListeners.delete(cb);
          },
        },
        useUiStore: {
          getState: () => ({
            pmUnread,
            setPmUnread: (v) => {
              pmUnread = Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
              setPmUnreadCalls.push(pmUnread);
            },
          }),
        },
      },
      '../utils/privateUnread': privateUnreadMod,
    },
    {
      Date: FakeDate,
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      setInterval: fakeSetInterval,
      clearInterval: fakeClearInterval,
    },
  );

  assert.equal(syncMod.PM_UNREAD_POLL_INTERVAL_MS, 45000);
  assert.equal(syncMod.PM_UNREAD_FOCUS_COOLDOWN_MS, 3000);

  // Concurrent deduplication + cooldown + force + reset
  const [r1, r2] = await Promise.all([syncMod.syncPmUnreadNow(), syncMod.syncPmUnreadNow()]);
  assert.equal(r1, 3);
  assert.equal(r2, 3);
  assert.equal(pmUnread, 3);
  assert.equal(listCalls, 1, '并发 syncPmUnreadNow 应复用 in-flight Promise');
  assert.equal(numCalls, 1);

  // Within 3s cooldown -> skipped unless force
  nowMs += 1000;
  assert.equal(await syncMod.syncPmUnreadNow(), null);
  assert.equal(listCalls, 1);
  assert.equal(await syncMod.syncPmUnreadNow({ force: true }), 3);
  assert.equal(listCalls, 2);

  // Reset allows immediate non-forced sync
  syncMod.resetPmUnreadSyncState();
  assert.equal(await syncMod.syncPmUnreadNow(), 3);
  assert.equal(listCalls, 3);

  // Background skips non-forced, allows force
  nowMs += 5000;
  appState.currentState = 'background';
  assert.equal(await syncMod.syncPmUnreadNow(), null);
  assert.equal(listCalls, 3);
  assert.equal(await syncMod.syncPmUnreadNow({ force: true }), 3);
  assert.equal(listCalls, 4);
  appState.currentState = 'active';

  // Regression (Bug #4): force: true starts a fresh fetch instead of reusing an older in-flight poll,
  // and stale pre-read poll completion must not overwrite newer post-read pmUnread
  {
    nowMs += 5000;
    /** @type {(v: any) => void} */
    let resolveStaleList = () => {};
    /** @type {(v: any) => void} */
    let resolveStaleNum = () => {};
    listImpl = () =>
      new Promise((resolve) => {
        resolveStaleList = resolve;
      });
    numImpl = () =>
      new Promise((resolve) => {
        resolveStaleNum = resolve;
      });
    const stalePollPromise = syncMod.syncPmUnreadNow();
    const callsAfterStaleStart = listCalls;

    listImpl = async () => ({
      status: 200,
      success: true,
      content: { userMessageList: [{ noreadNum: 1 }] },
    });
    numImpl = async () => ({
      status: 200,
      success: true,
      content: { user: 1 },
    });
    const forcedResult = await syncMod.syncPmUnreadNow({ force: true });
    assert.equal(forcedResult, 1, 'force: true 应发起最新请求并返回最新未读数');
    assert.equal(listCalls, callsAfterStaleStart + 1, 'force: true 不得复用旧的 in-flight 请求');
    assert.equal(pmUnread, 1);

    resolveStaleList({
      status: 200,
      success: true,
      content: { userMessageList: [{ noreadNum: 4 }] },
    });
    resolveStaleNum({
      status: 200,
      success: true,
      content: { user: 4 },
    });
    const staleResult = await stalePollPromise;
    assert.equal(staleResult, null, '被 force 覆盖的旧请求完成时应丢弃结果');
    assert.equal(pmUnread, 1, '旧请求结果不得覆盖更新后的 pmUnread');
  }

  // Both fail -> no lastSyncedAt stamp, schedules single 4000ms retry up to 2 retries
  nowMs += 5000;
  listImpl = async () => {
    throw new Error('net down');
  };
  numImpl = async () => {
    throw new Error('net down');
  };
  assert.equal(await syncMod.syncPmUnreadNow({ force: true }), null);
  const retryTimers1 = [...timers.values()].filter((t) => !t.interval && t.ms === 4000);
  assert.equal(retryTimers1.length, 1, '双接口失败应调度一次 4000ms 重试');

  // Fire retry #1 (still fails) -> schedules retry #2
  nowMs += 4000;
  const retry1Entry = [...timers.entries()].find(([, t]) => !t.interval && t.ms === 4000);
  assert.ok(retry1Entry);
  timers.delete(retry1Entry[0]);
  retry1Entry[1].fn();
  await new Promise((r) => setImmediate(r));
  const retryTimers2 = [...timers.values()].filter((t) => !t.interval && t.ms === 4000);
  assert.equal(retryTimers2.length, 1, '第 1 次重试失败应调度第 2 次重试');

  // Fire retry #2 (still fails) -> no 3rd retry
  nowMs += 4000;
  const retry2Entry = [...timers.entries()].find(([, t]) => !t.interval && t.ms === 4000);
  assert.ok(retry2Entry);
  timers.delete(retry2Entry[0]);
  retry2Entry[1].fn();
  await new Promise((r) => setImmediate(r));
  const retryTimers3 = [...timers.values()].filter((t) => !t.interval && t.ms === 4000);
  assert.equal(retryTimers3.length, 0, '最多重试 2 次后应停止重试');

  // Restore healthy API and test startGlobalPmUnreadSync + Android push bridge + teardown
  listImpl = async () => ({
    status: 200,
    success: true,
    content: { userMessageList: [{ noreadNum: 1 }] },
  });
  numImpl = async () => ({ status: 200, success: true, content: { user: 1 } });
  syncMod.resetPmUnreadSyncState();
  const teardown = syncMod.startGlobalPmUnreadSync();
  await new Promise((r) => setImmediate(r));
  assert.equal(pmUnread, 1);
  assert.equal(settingsListeners.size, 1);
  assert.equal(appStateListeners.size, 1);
  assert.equal(pushListeners.size, 1);

  // Android push status raises pmUnread immediately; lower value must not clobber
  for (const cb of pushListeners) cb({ unreadPmCount: 5 });
  assert.equal(pmUnread, 5, '原生推送状态上报更大未读数时应立即点亮红点');
  for (const cb of pushListeners) cb({ unreadPmCount: 0 });
  assert.equal(pmUnread, 5, '原生推送状态上报较小未读数时不得覆盖当前未读数');

  // Disable setting clears unread & stops polling
  settings = { p48Token: 'tok-A', yaya_pm_unread_badge: false };
  for (const cb of settingsListeners) cb({ settings });
  assert.equal(pmUnread, 0);
  assert.equal(
    [...timers.values()].filter((t) => t.interval).length,
    0,
    '关闭红点开关后应停止 45s 轮询',
  );

  // Teardown removes all listeners and timers
  teardown();
  assert.equal(settingsListeners.size, 0);
  assert.equal(appStateListeners.size, 0);
  assert.equal(pushListeners.size, 0);
  assert.equal(timers.size, 0);
}

console.log('私信未读数解析测试通过');
