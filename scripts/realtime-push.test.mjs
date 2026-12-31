import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function compileTs(relPath) {
  const source = fs.readFileSync(path.resolve(relPath), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function runModule(code, extraRequire = {}) {
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id in extraRequire) return extraRequire[id];
      return require(id);
    },
    console,
    Date,
    Number,
    String,
    Array,
    Set,
    Map,
    Math,
    Object,
    Boolean,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  vm.runInNewContext(code, sandbox);
  return /** @type {any} */ (mod.exports);
}

const roomGroupsMod = runModule(compileTs('src/services/roomGroups.ts'), {
  '@react-native-async-storage/async-storage': {
    getItem: async () => null,
    setItem: async () => {},
  },
  zustand: {
    create: (fn) => {
      let state = {};
      const set = (patch) => {
        state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
      };
      const get = () => state;
      state = fn(set, get);
      const hook = () => state;
      hook.getState = () => state;
      return hook;
    },
  },
});

const realtimePushMod = runModule(compileTs('src/services/realtimePush.ts'), {
  '../api/pocketHeaders': { resolveBoundPocketDeviceId: async () => 'dev-123' },
  '../native/PushNotify': {
    isPushNotifyAvailable: false,
    configureAndSyncPush: async () => null,
    getPushStatus: async () => null,
    setPushForegroundContext: () => {},
    setPushPendingFlipsState: () => {},
    stopPushService: async () => true,
    stopPushServiceAndClear: async () => true,
  },
  '../store': {
    useMemberStore: { getState: () => ({ members: [] }) },
    useSettingsStore: { getState: () => ({ settings: {}, setSettings: () => {} }) },
  },
  '../utils/notifications': {
    ensureNotificationPermission: async () => true,
  },
  '../utils/pocketToken': { normalizePocketToken: (raw) => String(raw || '').trim() },
  './flipCache': { readFlipCache: async () => null },
  './pocketSharedData': {
    peekFollowedIdsShared: () => new Set(),
    hydrateFollowedIdsShared: async () => ({ ids: [], cached: false }),
    fetchFollowedIdsShared: async () => [],
  },
  './pocketNim/credentials': {
    loadNimCredentials: async () => null,
    peekNimCredentials: () => null,
  },
  './pocketNim/types': { NIM_APP_KEY: 'test-app-key' },
  './roomGroups': roomGroupsMod,
  './settings': {
    saveSettings: async () => {},
  },
});

const {
  normalizeFlipPollIntervalSec,
  normalizeLivePushScope,
  countPendingFlips,
  resolveWatchedPushRooms,
  resolveMemberRoomPushScope,
  buildRealtimePushConfigPayload,
  getMemberPushWatchState,
} = realtimePushMod;

// 0. normalizeLivePushScope
assert.equal(normalizeLivePushScope('followed'), 'followed');
assert.equal(normalizeLivePushScope('watched'), 'watched');
assert.equal(normalizeLivePushScope('all'), 'all');
assert.equal(normalizeLivePushScope(undefined), 'followed');
assert.equal(normalizeLivePushScope(''), 'followed');
assert.equal(normalizeLivePushScope('ALL'), 'followed');
assert.equal(normalizeLivePushScope('invalid'), 'followed');

// 1. normalizeFlipPollIntervalSec clamping & defaults
assert.equal(normalizeFlipPollIntervalSec(60), 60);
assert.equal(normalizeFlipPollIntervalSec(120), 120);
assert.equal(normalizeFlipPollIntervalSec(300), 300);
assert.equal(normalizeFlipPollIntervalSec(undefined), 120);
assert.equal(normalizeFlipPollIntervalSec(0), 120);
assert.equal(normalizeFlipPollIntervalSec(45), 60);
assert.equal(normalizeFlipPollIntervalSec(100), 120);
assert.equal(normalizeFlipPollIntervalSec(999), 300);
assert.equal(normalizeFlipPollIntervalSec('invalid'), 120);

// 2. countPendingFlips
assert.equal(countPendingFlips([]), 0);
assert.equal(
  countPendingFlips([
    { status: 1, answerTime: 0 },
    { status: '1', answerTime: undefined },
    { status: 1, answerTime: 1700000000000 },
    { status: 2, answerTime: 0 },
    null,
  ]),
  2,
);

// 3. resolveWatchedPushRooms: direct + group expansion + dedupe + invalid serverId filtering
const members = [
  {
    id: 'm1',
    userId: 'u1',
    serverId: '10001',
    channelId: '',
    yklzId: '30001',
    ownerName: '甲',
    accId: '',
  },
  {
    id: 'm1-dup',
    userId: 'u1',
    serverId: '10001',
    channelId: '20001',
    yklzId: '30001',
    ownerName: '甲',
    accId: 'acc-1',
  },
  {
    id: 'm2',
    userId: 'u2',
    memberId: 'mem2',
    serverId: '10002',
    channelId: '20002',
    yklzId: '30002',
    ownerName: '乙',
    accId: 'acc-2',
  },
  {
    id: 'm3-bad-empty',
    serverId: '',
    channelId: '20003',
    ownerName: '丙',
  },
  {
    id: 'm4-bad-zero',
    serverId: '0',
    channelId: '20004',
    ownerName: '丁',
  },
  {
    id: 'm5-bad-alpha',
    serverId: 'abc123',
    channelId: '20005',
    ownerName: '戊',
  },
  {
    id: 'm6-unselected',
    serverId: '10006',
    channelId: '20006',
    ownerName: '己',
  },
];

const groups = [
  { id: 'grp_257', memberIds: ['u2', 'm3-bad-empty'] },
  { id: 'grp_other', memberIds: ['m6-unselected'] },
];

const rooms = resolveWatchedPushRooms(
  members,
  groups,
  ['m1', 'm1-dup', 'm4-bad-zero', 'm5-bad-alpha'],
  ['grp_257'],
);

assert.equal(rooms.length, 2, 'should contain deduplicated 10001 and group-expanded 10002');

const r1 = rooms.find((r) => r.serverId === '10001');
assert.ok(r1);
assert.equal(r1.channelId, '20001', 'dedupe should prefer non-empty channelId');
assert.equal(r1.smallChannelId, '30001', 'should populate smallChannelId from yklzId');
assert.equal(r1.notifyBigRoom, true, 'notifyBigRoom should default to true');
assert.equal(r1.notifySmallRoom, true, 'notifySmallRoom should default to true');
assert.equal(r1.memberId, 'm1', 'dedupe should keep first non-empty canonical memberId');
assert.equal(r1.memberName, '甲');
assert.equal(r1.ownerId, 'u1');
assert.equal(r1.ownerAccId, 'acc-1', 'dedupe should prefer non-empty ownerAccId');

const r2 = rooms.find((r) => r.serverId === '10002');
assert.ok(r2);
assert.equal(r2.channelId, '20002');
assert.equal(r2.smallChannelId, '30002');
assert.equal(r2.notifyBigRoom, true);
assert.equal(r2.notifySmallRoom, true);
assert.equal(r2.memberId, 'm2');
assert.equal(r2.memberName, '乙');
assert.equal(r2.ownerId, 'u2');
assert.equal(r2.ownerAccId, 'acc-2');

// Per-member big/small room scopes
const scopedRooms = resolveWatchedPushRooms(members, groups, ['m1', 'm6-unselected'], ['grp_257'], {
  m1: { big: true, small: false },
  mem2: { big: false, small: true }, // alias match
  'm6-unselected': { big: false, small: false }, // both off -> skipped
});
assert.equal(scopedRooms.length, 2, 'member with both big and small off should be skipped');
const sr1 = scopedRooms.find((r) => r.serverId === '10001');
assert.equal(sr1.notifyBigRoom, true);
assert.equal(sr1.notifySmallRoom, false);
const sr2 = scopedRooms.find((r) => r.serverId === '10002');
assert.equal(sr2.notifyBigRoom, false);
assert.equal(sr2.notifySmallRoom, true);
const defaultScope = resolveMemberRoomPushScope(members[0], undefined);
assert.equal(defaultScope.notifyBigRoom, true);
assert.equal(defaultScope.notifySmallRoom, true);

// getMemberPushWatchState
const wsDirect = getMemberPushWatchState(
  members[0],
  {
    yaya_realtime_push_enabled: true,
    yaya_realtime_push_room: true,
    yaya_realtime_push_room_ids: ['m1'],
    yaya_realtime_push_group_ids: [],
  },
  groups,
);
assert.equal(wsDirect.directlySelected, true);
assert.equal(wsDirect.coveredByGroupName, '');
assert.equal(wsDirect.isWatched, true);
assert.equal(wsDirect.isActive, true);

const wsGroup = getMemberPushWatchState(
  members[2],
  {
    yaya_realtime_push_enabled: true,
    yaya_realtime_push_room: false,
    yaya_realtime_push_room_ids: [],
    yaya_realtime_push_group_ids: ['grp_257'],
  },
  [{ id: 'grp_257', name: '主力组', memberIds: ['u2'] }],
);
assert.equal(wsGroup.directlySelected, false);
assert.equal(wsGroup.coveredByGroupName, '主力组');
assert.equal(wsGroup.isWatched, true);
assert.equal(wsGroup.isActive, false);

// Canonical matching when group stores alias memberId
const aliasRooms = resolveWatchedPushRooms(members, groups, ['mem2'], []);
assert.equal(aliasRooms.length, 1);
assert.equal(aliasRooms[0].serverId, '10002');

// Empty selection yields empty array
assert.equal(resolveWatchedPushRooms(members, groups, [], []).length, 0);

// 4. buildRealtimePushConfigPayload defaults and clamping
const defaultPayload = buildRealtimePushConfigPayload({
  settings: { yaya_realtime_push_enabled: true },
  watchedRooms: rooms,
  pendingFlipCount: 3,
  nimAppKey: ' appkey ',
  nimAccount: ' acc ',
  nimToken: ' tok ',
  pocketToken: ' ptok ',
  pocketDeviceId: ' dev ',
});

assert.equal(defaultPayload.enabled, true);
assert.equal(defaultPayload.flipNotifyEnabled, true);
assert.equal(defaultPayload.pmNotifyEnabled, true);
assert.equal(defaultPayload.liveNotifyEnabled, false);
assert.equal(defaultPayload.liveNotifyScope, 'followed');
assert.deepEqual(defaultPayload.followedUserIds, []);
assert.equal(defaultPayload.flipPollOnlyWhenPending, true);
assert.equal(defaultPayload.flipPollIntervalSec, 120);
assert.equal(defaultPayload.roomNotifyEnabled, false);
assert.equal(defaultPayload.includeGuestIdols, false);
assert.equal(Object.prototype.hasOwnProperty.call(defaultPayload, 'includeSmallRoom'), false);
assert.equal(defaultPayload.bootAutostart, false);
assert.equal(defaultPayload.quietHoursEnabled, false);
assert.equal(defaultPayload.quietStartHour, 0);
assert.equal(defaultPayload.quietEndHour, 8);
assert.equal(defaultPayload.hasPendingFlips, true);
assert.equal(defaultPayload.pendingFlipCount, 3);
assert.equal(defaultPayload.pocketClientProfile, 'pocket48');
assert.equal(defaultPayload.nimAppKey, 'appkey');
assert.equal(defaultPayload.nimAccount, 'acc');
assert.equal(defaultPayload.nimToken, 'tok');
assert.equal(defaultPayload.pocketToken, 'ptok');
assert.equal(defaultPayload.pocketDeviceId, 'dev');
assert.equal(defaultPayload.selfAccountId, 'acc');
assert.equal(defaultPayload.selfUserId, '');
assert.equal(defaultPayload.watchedRooms.length, 2);

const clampedPayload = buildRealtimePushConfigPayload({
  settings: {
    yaya_realtime_push_enabled: true,
    yaya_realtime_push_flip: false,
    yaya_realtime_push_flip_interval_sec: 10,
    yaya_realtime_push_flip_pending_only: false,
    yaya_realtime_push_room: true,
    yaya_realtime_push_include_guest_idols: true,
    yaya_realtime_push_boot_autostart: true,
    yaya_realtime_push_quiet_hours: true,
    p48ClientProfile: 'seine48',
  },
  watchedRooms: [],
  pendingFlipCount: -5,
  nimAppKey: 'k',
  nimAccount: 'a',
  nimToken: 't',
  pocketToken: 'p',
  pocketDeviceId: 'd',
  selfUserId: '987654',
});

assert.equal(clampedPayload.flipNotifyEnabled, false);
assert.equal(clampedPayload.pmNotifyEnabled, true);
assert.equal(clampedPayload.flipPollIntervalSec, 60);
assert.equal(clampedPayload.flipPollOnlyWhenPending, false);
assert.equal(clampedPayload.roomNotifyEnabled, true);
assert.equal(clampedPayload.includeGuestIdols, true);
assert.equal(clampedPayload.bootAutostart, true);
assert.equal(clampedPayload.quietHoursEnabled, true);
assert.equal(clampedPayload.hasPendingFlips, false);
assert.equal(clampedPayload.pendingFlipCount, 0);
assert.equal(clampedPayload.pocketClientProfile, 'seine48');
assert.equal(clampedPayload.selfUserId, '987654');

const pmOnlyPayload = buildRealtimePushConfigPayload({
  settings: {
    yaya_realtime_push_enabled: true,
    yaya_realtime_push_flip: false,
    yaya_realtime_push_pm: true,
    yaya_realtime_push_room: false,
  },
  watchedRooms: [],
  pendingFlipCount: 0,
  nimAppKey: 'k',
  nimAccount: 'a',
  nimToken: 't',
  pocketToken: 'p',
  pocketDeviceId: 'd',
});
assert.equal(pmOnlyPayload.enabled, true, 'PM-only should keep enabled=true');
assert.equal(pmOnlyPayload.pmNotifyEnabled, true);
assert.equal(pmOnlyPayload.flipNotifyEnabled, false);
assert.equal(pmOnlyPayload.roomNotifyEnabled, false);

const allOffPayload = buildRealtimePushConfigPayload({
  settings: {
    yaya_realtime_push_enabled: true,
    yaya_realtime_push_flip: false,
    yaya_realtime_push_pm: false,
    yaya_realtime_push_room: false,
    yaya_realtime_push_live: false,
  },
  watchedRooms: [],
  pendingFlipCount: 0,
  nimAppKey: 'k',
  nimAccount: 'a',
  nimToken: 't',
  pocketToken: 'p',
  pocketDeviceId: 'd',
});
assert.equal(allOffPayload.enabled, false, 'all sub-features off should disable payload');
assert.equal(allOffPayload.pmNotifyEnabled, false);
assert.equal(allOffPayload.liveNotifyEnabled, false);

const liveOnlyPayload = buildRealtimePushConfigPayload({
  settings: {
    yaya_realtime_push_enabled: true,
    yaya_realtime_push_flip: false,
    yaya_realtime_push_pm: false,
    yaya_realtime_push_room: false,
    yaya_realtime_push_live: true,
    yaya_realtime_push_live_scope: 'watched',
  },
  watchedRooms: rooms,
  followedUserIds: [' u1 ', '', 'u2', 'u1'],
  pendingFlipCount: 0,
  nimAppKey: 'k',
  nimAccount: 'a',
  nimToken: 't',
  pocketToken: 'p',
  pocketDeviceId: 'd',
});
assert.equal(liveOnlyPayload.enabled, true, 'live-only should keep enabled=true');
assert.equal(liveOnlyPayload.liveNotifyEnabled, true);
assert.equal(liveOnlyPayload.liveNotifyScope, 'watched');
assert.equal(liveOnlyPayload.roomNotifyEnabled, false);
assert.deepEqual(Array.from(liveOnlyPayload.followedUserIds), ['u1', 'u2']);

// 4b. syncRealtimePushService starts on PM-only, live-only, and stops when all features are off
let mockSettings = {
  p48Token: 'tok-pm',
  yaya_realtime_push_enabled: true,
  yaya_realtime_push_flip: false,
  yaya_realtime_push_pm: true,
  yaya_realtime_push_room: false,
  yaya_realtime_push_live: false,
  yaya_realtime_push_live_scope: 'followed',
  yaya_realtime_push_room_ids: ['m1'],
};
let mockPeekFollowed = new Set();
let mockHydrateFollowed = async () => ({ ids: ['u1', 'u2', 'u1', ''], cached: true });
let mockFetchFollowed = async () => ['u3'];
const configureCalls = [];
let stopCalls = 0;
const syncPushMod = runModule(compileTs('src/services/realtimePush.ts'), {
  '../api/pocketHeaders': { resolveBoundPocketDeviceId: async () => 'dev-123' },
  '../native/PushNotify': {
    isPushNotifyAvailable: true,
    configureAndSyncPush: async (payload) => {
      configureCalls.push(payload);
      return {
        running: true,
        qchatConnected: false,
        nimConnected: false,
        lastFlipCheckAt: 0,
        lastFlipError: '',
        pendingFlipCount: 0,
        watchedRoomCount: 0,
        enabled: payload.enabled,
      };
    },
    getPushStatus: async () => null,
    setPushForegroundContext: () => {},
    setPushPendingFlipsState: () => {},
    stopPushService: async () => {
      stopCalls += 1;
      return true;
    },
    stopPushServiceAndClear: async () => {
      stopCalls += 1;
      return true;
    },
  },
  '../store': {
    useMemberStore: { getState: () => ({ members }) },
    useSettingsStore: { getState: () => ({ settings: mockSettings, setSettings: () => {} }) },
  },
  '../utils/notifications': {
    ensureNotificationPermission: async () => true,
  },
  '../utils/pocketToken': { normalizePocketToken: (raw) => String(raw || '').trim() },
  './flipCache': { readFlipCache: async () => null },
  './pocketSharedData': {
    peekFollowedIdsShared: () => mockPeekFollowed,
    hydrateFollowedIdsShared: () => mockHydrateFollowed(),
    fetchFollowedIdsShared: () => mockFetchFollowed(),
  },
  './pocketNim/credentials': {
    loadNimCredentials: async () => null,
    peekNimCredentials: () => null,
  },
  './pocketNim/types': { NIM_APP_KEY: 'test-app-key' },
  './roomGroups': roomGroupsMod,
  './settings': {
    saveSettings: async () => {},
  },
});

await syncPushMod.syncRealtimePushService();
assert.equal(configureCalls.length, 1, 'PM-only should start push service');
assert.equal(stopCalls, 0);
assert.equal(configureCalls[0].enabled, true);
assert.equal(configureCalls[0].pmNotifyEnabled, true);
assert.equal(configureCalls[0].flipNotifyEnabled, false);
assert.equal(configureCalls[0].roomNotifyEnabled, false);
assert.equal(configureCalls[0].liveNotifyEnabled, false);

mockSettings = {
  ...mockSettings,
  yaya_realtime_push_pm: false,
  yaya_realtime_push_live: true,
  yaya_realtime_push_live_scope: 'followed',
};
await syncPushMod.syncRealtimePushService();
assert.equal(configureCalls.length, 2, 'live-only (followed) should start push service');
assert.equal(stopCalls, 0);
assert.equal(configureCalls[1].enabled, true);
assert.equal(configureCalls[1].liveNotifyEnabled, true);
assert.equal(configureCalls[1].liveNotifyScope, 'followed');
assert.deepEqual(Array.from(configureCalls[1].followedUserIds), ['u1', 'u2']);
assert.equal(
  configureCalls[1].watchedRooms.length,
  1,
  'watchedRooms should still sync when roomNotifyEnabled is false',
);

mockHydrateFollowed = async () => ({ ids: [], cached: false });
await syncPushMod.syncRealtimePushService();
assert.equal(configureCalls.length, 3);
assert.deepEqual(
  Array.from(configureCalls[2].followedUserIds),
  ['u3'],
  'should fallback to fetchFollowedIdsShared when peek and hydrate are empty',
);

mockPeekFollowed = new Set(['u9', ' u10 ']);
await syncPushMod.syncRealtimePushService();
assert.equal(configureCalls.length, 4);
assert.deepEqual(
  Array.from(configureCalls[3].followedUserIds),
  ['u9', 'u10'],
  'should prefer peekFollowedIdsShared when available',
);

mockSettings = {
  ...mockSettings,
  yaya_realtime_push_live_scope: 'watched',
};
await syncPushMod.syncRealtimePushService();
assert.equal(configureCalls.length, 5);
assert.equal(configureCalls[4].liveNotifyScope, 'watched');
assert.deepEqual(Array.from(configureCalls[4].followedUserIds), []);
assert.equal(configureCalls[4].watchedRooms.length, 1);

mockSettings = {
  ...mockSettings,
  yaya_realtime_push_live: false,
};
await syncPushMod.syncRealtimePushService();
assert.equal(configureCalls.length, 5, 'all features off should not configure/start service');
assert.equal(stopCalls, 1, 'all features off should stop push service');

// 4c. Mid-await master switch off / token change guard + scheduleRealtimePushSync + resume stop reconciliation
{
  let s = {
    p48Token: 'tok-A',
    yaya_realtime_push_enabled: true,
    yaya_realtime_push_flip: true,
    yaya_realtime_push_pm: true,
    yaya_realtime_push_room: false,
  };
  let savedPatches = [];
  let conf = [];
  let stops = 0;
  let stopClears = 0;
  let pendingStates = [];
  let nativeStatus = {
    running: false,
    enabled: false,
    qchatConnected: false,
    nimConnected: false,
    lastFlipCheckAt: 0,
    lastFlipError: '',
    pendingFlipCount: 0,
    watchedRoomCount: 0,
  };
  let onCredLoad = null;
  const mod = runModule(compileTs('src/services/realtimePush.ts'), {
    '../api/pocketHeaders': { resolveBoundPocketDeviceId: async () => 'dev-1' },
    '../native/PushNotify': {
      isPushNotifyAvailable: true,
      configureAndSyncPush: async (p) => {
        conf.push(p);
        return { ...nativeStatus, running: true, enabled: p.enabled };
      },
      getPushStatus: async () => nativeStatus,
      setPushForegroundContext: () => {},
      setPushForegroundRoom: () => {},
      setPushPendingFlipsState: (has, cnt) => pendingStates.push({ has, cnt }),
      stopPushService: async () => {
        stops += 1;
        return true;
      },
      stopPushServiceAndClear: async () => {
        stopClears += 1;
        return true;
      },
    },
    '../store': {
      useMemberStore: { getState: () => ({ members: [] }) },
      useSettingsStore: {
        getState: () => ({
          settings: s,
          setSettings: (patch) => {
            s = { ...s, ...patch };
          },
        }),
      },
    },
    '../utils/notifications': { ensureNotificationPermission: async () => true },
    '../utils/pocketToken': { normalizePocketToken: (raw) => String(raw || '').trim() },
    './flipCache': { readFlipCache: async () => null },
    './pocketSharedData': {
      peekFollowedIdsShared: () => new Set(),
      hydrateFollowedIdsShared: async () => ({ ids: [], cached: false }),
      fetchFollowedIdsShared: async () => [],
    },
    './pocketNim/credentials': {
      loadNimCredentials: async () => {
        if (onCredLoad) onCredLoad();
        return null;
      },
      peekNimCredentials: () => null,
    },
    './pocketNim/types': { NIM_APP_KEY: 'test-app-key' },
    './roomGroups': roomGroupsMod,
    './settings': {
      saveSettings: async (patch) => {
        savedPatches.push(patch);
      },
    },
  });

  // Turning off master switch mid-await must stop service instead of configuring stale enabled=true
  onCredLoad = () => {
    s = { ...s, yaya_realtime_push_enabled: false };
  };
  await mod.syncRealtimePushService();
  assert.equal(conf.length, 0, 'mid-await master off must not configure service');
  assert.equal(stops, 1, 'mid-await master off must stop service');

  // Switching token mid-await must abort stale configure
  s = { ...s, p48Token: 'tok-A', yaya_realtime_push_enabled: true };
  onCredLoad = () => {
    s = { ...s, p48Token: 'tok-B' };
  };
  await mod.syncRealtimePushService();
  assert.equal(conf.length, 0, 'mid-await token switch must not configure stale token');
  onCredLoad = null;

  // Flip snapshot guard rejects wrong token and reset clears state
  mod.notifyRealtimePushFlipSnapshot([{ status: 1, answerTime: 0 }], 'tok-WRONG');
  assert.equal(pendingStates.length, 0, 'flip snapshot with mismatched token must be ignored');
  mod.notifyRealtimePushFlipSnapshot([{ status: 1, answerTime: 0 }], 'tok-B');
  assert.equal(pendingStates.length, 1);
  assert.equal(pendingStates[0].has, true);
  assert.equal(pendingStates[0].cnt, 1);
  mod.resetRealtimePushFlipSnapshot();
  assert.equal(pendingStates[1].has, false);
  assert.equal(pendingStates[1].cnt, 0);

  // scheduleRealtimePushSync runs even when master switch is OFF so native service stops
  s = { ...s, yaya_realtime_push_enabled: false };
  const stopsBeforeSchedule = stops;
  mod.scheduleRealtimePushSync(0);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(stops, stopsBeforeSchedule + 1, 'scheduleRealtimePushSync must stop when disabled');

  // syncRealtimePushOnResume respects explicit stop from notification (running=false, enabled=false)
  s = { ...s, p48Token: 'tok-B', yaya_realtime_push_enabled: true };
  nativeStatus = { ...nativeStatus, running: false, enabled: false };
  const res = await mod.syncRealtimePushOnResume(true);
  assert.equal(res, 'reconciled_stopped');
  assert.equal(s.yaya_realtime_push_enabled, false, 'should sync JS master switch to false');
  assert.equal(savedPatches.length, 1);
  assert.deepEqual({ ...savedPatches[0] }, { yaya_realtime_push_enabled: false });
  assert.equal(conf.length, 0, 'must not silently restart service after notification stop');

  // stoppedByNotification=true must reconcile even when wasSyncedForCurrentToken is false (mid-session enable)
  s = { ...s, p48Token: 'tok-B', yaya_realtime_push_enabled: true };
  nativeStatus = { ...nativeStatus, running: false, enabled: false, stoppedByNotification: true };
  const resMidSession = await mod.syncRealtimePushOnResume(false);
  assert.equal(resMidSession, 'reconciled_stopped');
  assert.equal(s.yaya_realtime_push_enabled, false);
  assert.equal(savedPatches.length, 2);

  // Logout (empty p48Token) must call stopPushServiceAndClear instead of stopPushService
  s = { ...s, p48Token: '', yaya_realtime_push_enabled: true };
  const stopsBeforeLogout = stops;
  await mod.syncRealtimePushService();
  assert.equal(stopClears, 1, 'logout must wipe native credentials via stopPushServiceAndClear');
  assert.equal(stops, stopsBeforeLogout, 'logout should not fall back to plain stopPushService');
}

// 5. GlobalFeed spool ingest: preserves small room channelId (yklzId), dedupes, formats real names
const feedMembers = [
  {
    id: '101',
    userId: '101',
    memberId: '101',
    serverId: '5001',
    channelId: '6001',
    yklzId: '7001',
    ownerName: 'SNH48-测试甲',
    avatar: 'https://example.com/a.jpg',
    team: 'SII',
    groupName: 'SNH48',
  },
];
const globalFeedMod = runModule(compileTs('src/services/globalRoomFeed.ts'), {
  '../native/PocketNimChatroom': {
    chatroomConnectChannelAuto: async () => {},
    chatroomDisconnectChannel: () => {},
    chatroomFetchChannelHistory: async () => [],
    isPocketNimChatroomAvailable: () => false,
    onChatroomChannelMessage: () => () => {},
    onChatroomChannelStatus: () => () => {},
  },
  './pocketNim/credentials': { loadNimCredentials: async () => null },
  './pocketNim/session': {
    getNimSessionEpoch: () => 0,
    subscribeNimSession: () => () => {},
  },
  '../store': {
    useMemberStore: { getState: () => ({ members: feedMembers }) },
    useSettingsStore: { getState: () => ({ settings: { p48Token: 'tok-test' } }) },
  },
  '../utils/pocketToken': { normalizePocketToken: (raw) => String(raw || '').trim() },
  '../utils/runtimeLog': { logInfo: () => {}, logWarn: () => {} },
});

const realtimeSeen = [];
const offRt = globalFeedMod.onGlobalFeedRealtimeItem((item) => realtimeSeen.push(item));

const ingested1 = globalFeedMod.ingestExternalGlobalFeedItems(
  [
    {
      uuid: 'spool-small-1',
      serverId: '5001',
      channelId: '7001',
      ownerId: '101',
      starName: 'SNH48-测试甲',
      msg: '小房间测试消息',
      msgType: 0,
      time: 1700000005000,
    },
    {
      uuid: 'spool-big-1',
      serverId: '5001',
      channelId: '6001',
      ownerId: '101',
      starName: 'SNH48-测试甲',
      msg: '大房间测试消息',
      msgType: 0,
      time: 1700000004000,
    },
  ],
  { emitRealtime: true },
);

assert.equal(ingested1.length, 2);
const smallItem = ingested1.find((it) => it.id === 'spool-small-1');
assert.ok(smallItem);
assert.equal(
  smallItem.channelId,
  '7001',
  'must preserve small room yklzId instead of member.channelId',
);
assert.equal(smallItem.memberName, '测试甲', 'should strip group prefix for real member name');
assert.equal(smallItem.memberId, '101');
assert.equal(smallItem.avatar, 'https://example.com/a.jpg');

// Dedupe check: re-ingesting same uuid must not duplicate or re-emit realtime
const ingested2 = globalFeedMod.ingestExternalGlobalFeedItems(
  [
    {
      uuid: 'spool-small-1',
      serverId: '5001',
      channelId: '7001',
      ownerId: '101',
      starName: 'SNH48-测试甲',
      msg: '小房间测试消息',
      msgType: 0,
      time: 1700000005000,
    },
  ],
  { emitRealtime: true },
);
assert.equal(ingested2.length, 1);
assert.equal(globalFeedMod.getGlobalFeedSnapshot().items.length, 2, 'should dedupe by uuid');
assert.equal(realtimeSeen.length, 2, 'duplicate uuid must not trigger realtime listener again');
offRt();

// 6. Verify PushNotify TS bridge & Android Kotlin contract (if sibling edit landed)
const pushNotifySrc = fs.readFileSync(path.resolve('src/native/PushNotify.ts'), 'utf8');
assert.match(pushNotifySrc, /export const PUSH_CHANNEL_PM = 'yaya_push_pm';/);
assert.match(pushNotifySrc, /export const PUSH_CHANNEL_LIVE = 'yaya_push_live';/);
assert.match(pushNotifySrc, /stopServiceAndClear\?\(\): Promise<boolean>;/);
assert.match(pushNotifySrc, /export async function stopPushServiceAndClear\b/);
assert.match(pushNotifySrc, /pmNotifyEnabled: boolean;/);
assert.match(pushNotifySrc, /liveNotifyEnabled: boolean;/);
assert.match(pushNotifySrc, /liveNotifyScope: 'followed' \| 'watched' \| 'all';/);
assert.match(pushNotifySrc, /followedUserIds: string\[\];/);
assert.match(pushNotifySrc, /target: 'flip' \| 'room' \| 'pm' \| 'live' \| 'settings';/);
assert.match(pushNotifySrc, /targetUserId\?: string;/);
assert.match(pushNotifySrc, /targetName\?: string;/);
assert.match(pushNotifySrc, /liveId\?: string;/);
assert.match(pushNotifySrc, /liveTitle\?: string;/);
assert.match(pushNotifySrc, /liveCover\?: string;/);
assert.match(pushNotifySrc, /pmChannelImportance\?: number;/);
assert.match(pushNotifySrc, /liveChannelImportance\?: number;/);
assert.match(pushNotifySrc, /keepAliveGuarded\?: boolean;/);
assert.match(pushNotifySrc, /lastPmCheckAt\?: number;/);
assert.match(pushNotifySrc, /lastPmError\?: string;/);
assert.match(pushNotifySrc, /unreadPmCount\?: number;/);
assert.match(pushNotifySrc, /lastLiveCheckAt\?: number;/);
assert.match(pushNotifySrc, /lastLiveError\?: string;/);
assert.match(pushNotifySrc, /ongoingLiveCount\?: number;/);
assert.match(pushNotifySrc, /lastReviveAt\?: number;/);
assert.match(pushNotifySrc, /pmChecked\?: boolean;/);
assert.match(pushNotifySrc, /pmError\?: string;/);
assert.match(pushNotifySrc, /liveChecked\?: boolean;/);
assert.match(pushNotifySrc, /liveError\?: string;/);
assert.match(pushNotifySrc, /export interface NativeGlobalFeedSpoolItem\b/);
assert.match(pushNotifySrc, /export async function drainGlobalFeedSpool\b/);
assert.match(pushNotifySrc, /export function onPushGlobalFeedItem\b/);
assert.match(pushNotifySrc, /YayaPushGlobalFeedItem/);

const pushModuleKtPath = path.resolve(
  'android/app/src/main/java/com/yayamsg/push/PushNotifyModule.kt',
);
const pushServiceKtPath = path.resolve(
  'android/app/src/main/java/com/yayamsg/push/PushKeepAliveService.kt',
);
if (fs.existsSync(pushModuleKtPath) && fs.existsSync(pushServiceKtPath)) {
  const pushKtCombined =
    fs.readFileSync(pushModuleKtPath, 'utf8') + '\n' + fs.readFileSync(pushServiceKtPath, 'utf8');
  if (pushKtCombined.includes('drainGlobalFeedSpool')) {
    assert.ok(
      pushKtCombined.includes('YayaPushGlobalFeedItem'),
      'Kotlin push bridge should emit YayaPushGlobalFeedItem alongside drainGlobalFeedSpool',
    );
  }
}

// 7. Verify resolveFollowedRoomTargets keeps small room yklzId and records newly discovered small rooms
const updatedRoomIds = [];
const autoCacheMod = runModule(compileTs('src/services/followedRoomAutoCache.ts'), {
  '../native/PushNotify': {
    drainGlobalFeedSpool: async () => [],
    getPushStatus: async () => null,
    isPushNotifyAvailable: false,
    onPushGlobalFeedItem: () => () => {},
  },
  '../store': {
    useMemberStore: {
      getState: () => ({
        members: [
          {
            id: '201',
            userId: '201',
            serverId: '8001',
            channelId: '9001',
            yklzId: '',
            ownerName: 'SNH48-测试乙',
          },
        ],
        updateMemberRoomIds: (bigCid, patch) => updatedRoomIds.push({ bigCid, patch }),
      }),
      subscribe: () => () => {},
    },
    useSettingsStore: {
      getState: () => ({ settings: { p48Token: 'tok', yaya_room_cache_limit_mb: 50 } }),
      subscribe: () => () => {},
    },
  },
  './followedIds': { readFollowedIdsCache: async () => ({ ids: [], cached: false }) },
  './globalFeedRoomCacher': {
    clearGlobalFeedRoomCacheQueue: () => {},
    enqueueGlobalFeedRoomCache: () => {},
  },
  './globalRoomFeed': {
    ingestExternalGlobalFeedItems: () => [],
    syncGlobalFeedHistorySnapshotOnce: async () => [],
  },
  './pocketSharedData': {
    peekFollowedIdsShared: () => new Set(),
    subscribeFollowedIds: () => () => {},
  },
});

const targets = autoCacheMod.resolveFollowedRoomTargets(
  [
    { memberId: '201', serverId: '8001', channelId: '9999', time: 200 },
    { memberId: '201', serverId: '8001', channelId: '9001', time: 100 },
  ],
  {
    followedIds: new Set(['201']),
    maxChannels: 10,
  },
);
assert.equal(targets.length, 2);
assert.equal(targets[0].channelId, '9999', 'newest small room channelId must be preserved');
assert.equal(targets[1].channelId, '9001', 'big room channelId must also be included');
assert.equal(updatedRoomIds.length, 1);
assert.equal(updatedRoomIds[0].bigCid, '9001');
assert.equal(updatedRoomIds[0].patch.yklzId, '9999');

// 7. Historical flip recency & baseline guard contract in FlipReplyPoller.kt
const pollerKt = fs.readFileSync(
  new URL('../android/app/src/main/java/com/yk1z/yayamsg/push/FlipReplyPoller.kt', import.meta.url),
  'utf8',
);
assert.match(pollerKt, /MAX_FLIP_NOTIFY_AGE_MS/);
assert.match(pollerKt, /isStaleHistoricalFlip/);
assert.match(pollerKt, /getFlipBaselineSeededAt/);
assert.match(pollerKt, /getKnownPendingFlipIds/);

// 8. Optional Kotlin contract checks for PM poller & revive guards (when present)
const pushKtDir = new URL('../android/app/src/main/java/com/yk1z/yayamsg/push/', import.meta.url);
const pmPollerPath = new URL('PrivateMessagePoller.kt', pushKtDir);
if (fs.existsSync(pmPollerPath)) {
  const pmPollerKt = fs.readFileSync(pmPollerPath, 'utf8');
  assert.match(pmPollerKt, /class PrivateMessagePoller|object PrivateMessagePoller/);
}
const reviveReceiverPath = new URL('PushReviveReceiver.kt', pushKtDir);
if (fs.existsSync(reviveReceiverPath)) {
  const reviveReceiverKt = fs.readFileSync(reviveReceiverPath, 'utf8');
  assert.match(reviveReceiverKt, /class PushReviveReceiver/);
}
const reviveJobPath = new URL('PushReviveJobService.kt', pushKtDir);
if (fs.existsSync(reviveJobPath)) {
  const reviveJobKt = fs.readFileSync(reviveJobPath, 'utf8');
  assert.match(reviveJobKt, /class PushReviveJobService/);
}

// 9. QChat visit-channel retry, 417 fallback & diagnostics contract
const nimKtDir = new URL('../android/app/src/main/java/com/yk1z/yayamsg/nim/', import.meta.url);
const qchatClientKt = fs.readFileSync(new URL('NimQChatClient.kt', nimKtDir), 'utf8');
assert.match(qchatClientKt, /handleLoginError/);
assert.match(qchatClientKt, /code == 417/);
assert.match(qchatClientKt, /requestNimAddresses/);
assert.match(qchatClientKt, /qchatLinkThread/);
const qchatHubKt = fs.readFileSync(new URL('NimQChatHub.kt', nimKtDir), 'utf8');
assert.match(qchatHubKt, /existingToSub\.nudgeReconnect\(resetBackoff = true\)/);
const pushModuleKt = fs.readFileSync(new URL('PushNotifyModule.kt', pushKtDir), 'utf8');
assert.match(pushModuleKt, /putString\("qchatState"/);
assert.match(pushModuleKt, /fun reconnectChannels/);

// 10. Flip pending discovery & status=5 regression checks
assert.equal(
  countPendingFlips([
    { status: 1, answerTime: 0 },
    { status: 5, answerTime: 0 },
    { status: 2, answerTime: 1700000000000 },
  ]),
  2,
  'status 1 and 5 without answerTime should both count as pending flips',
);
const unknownPendingPayload = buildRealtimePushConfigPayload({
  settings: { yaya_realtime_push_enabled: true, yaya_realtime_push_flip: true },
  watchedRooms: [],
  pendingFlipCount: undefined,
  nimAppKey: 'k',
  nimAccount: 'a',
  nimToken: 't',
  pocketToken: 'pt',
  pocketDeviceId: 'd',
});
assert.equal(
  'hasPendingFlips' in unknownPendingPayload,
  false,
  'unknown JS pending count must not overwrite native verified pending state with false',
);
assert.match(pollerKt, /IDLE_DISCOVERY_INTERVAL_MS/);
assert.match(pollerKt, /status == 1 \|\| status == 5/);

// 11. Active room foreground suppression must survive AppState resume and route refreshes
{
  /** @type {Array<{inForeground: boolean; routeName: string; memberId: string; serverId: string}>} */
  const fgCalls = [];
  /** @type {Array<{memberId: string; ownerId: string; serverId: string; channelId: string}>} */
  const roomCalls = [];
  const fgMod = runModule(compileTs('src/services/realtimePush.ts'), {
    '../api/pocketHeaders': { resolveBoundPocketDeviceId: async () => '' },
    '../native/PushNotify': {
      isPushNotifyAvailable: true,
      configureAndSyncPush: async () => null,
      getPushStatus: async () => null,
      setPushForegroundContext: (inForeground, routeName, memberId, serverId) => {
        fgCalls.push({ inForeground, routeName, memberId, serverId });
      },
      setPushForegroundRoom: (memberId, ownerId, serverId, channelId) => {
        roomCalls.push({ memberId, ownerId, serverId, channelId });
      },
      setPushPendingFlipsState: () => {},
      stopPushService: async () => true,
      stopPushServiceAndClear: async () => true,
    },
    '../store': {
      useMemberStore: { getState: () => ({ members: [] }) },
      useSettingsStore: { getState: () => ({ settings: {}, setSettings: () => {} }) },
    },
    '../utils/notifications': { ensureNotificationPermission: async () => true },
    '../utils/pocketToken': { normalizePocketToken: (raw) => String(raw || '').trim() },
    './flipCache': { readFlipCache: async () => null },
    './pocketSharedData': {
      peekFollowedIdsShared: () => new Set(),
      hydrateFollowedIdsShared: async () => ({ ids: [], cached: false }),
      fetchFollowedIdsShared: async () => [],
    },
    './pocketNim/credentials': {
      loadNimCredentials: async () => null,
      peekNimCredentials: () => null,
    },
    './pocketNim/types': { NIM_APP_KEY: 'k' },
    './roomGroups': roomGroupsMod,
    './settings': { saveSettings: async () => {} },
  });

  fgMod.setRealtimePushActiveRoom(
    { memberId: 'm100', ownerId: 'u100', serverId: 's100', channelId: 'c100' },
    true,
  );
  assert.deepEqual(roomCalls.at(-1), {
    memberId: 'm100',
    ownerId: 'u100',
    serverId: 's100',
    channelId: 'c100',
  });
  // Background -> Foreground AppState sync on Rooms tab MUST NOT wipe active room
  fgMod.syncRealtimePushForegroundContext(false, 'Rooms');
  fgMod.syncRealtimePushForegroundContext(true, 'Rooms');
  assert.deepEqual(fgCalls.at(-1), {
    inForeground: true,
    routeName: 'Rooms',
    memberId: 'm100',
    serverId: 's100',
  });
  // Switching to a non-room tab clears active room suppression
  fgMod.syncRealtimePushForegroundContext(true, 'Home');
  assert.deepEqual(fgCalls.at(-1), {
    inForeground: true,
    routeName: 'Home',
    memberId: '',
    serverId: '',
  });
  assert.deepEqual(roomCalls.at(-1), {
    memberId: '',
    ownerId: '',
    serverId: '',
    channelId: '',
  });
  assert.match(pushModuleKt, /fun setForegroundRoom\(/);
  assert.match(pushModuleKt, /foregroundChannelId/);
}

// 12. Foreground room route restoration, live DND, flip order, multi-page QChat catch-up, and NIM/PiP safety contracts
{
  const fgCalls = [];
  const roomCalls = [];
  const liveCalls = [];
  const mod = runModule(compileTs('src/services/realtimePush.ts'), {
    '../api/pocketHeaders': { resolveBoundPocketDeviceId: async () => '' },
    '../native/PushNotify': {
      isPushNotifyAvailable: true,
      configureAndSyncPush: async () => null,
      getPushStatus: async () => null,
      setPushForegroundContext: (inForeground, routeName, memberId, serverId) => {
        fgCalls.push({ inForeground, routeName, memberId, serverId });
      },
      setPushForegroundRoom: (memberId, ownerId, serverId, channelId) => {
        roomCalls.push({ memberId, ownerId, serverId, channelId });
      },
      setPushForegroundLive: (liveId, memberId) => {
        liveCalls.push({ liveId, memberId });
      },
      setPushPendingFlipsState: () => {},
      stopPushService: async () => true,
      stopPushServiceAndClear: async () => true,
    },
    '../store': {
      useMemberStore: { getState: () => ({ members: [] }) },
      useSettingsStore: { getState: () => ({ settings: {}, setSettings: () => {} }) },
    },
    '../utils/notifications': { ensureNotificationPermission: async () => true },
    '../utils/pocketToken': { normalizePocketToken: (raw) => String(raw || '').trim() },
    './flipCache': { readFlipCache: async () => null },
    './pocketSharedData': {
      peekFollowedIdsShared: () => new Set(),
      hydrateFollowedIdsShared: async () => ({ ids: [], cached: false }),
      fetchFollowedIdsShared: async () => [],
    },
    './pocketNim/credentials': {
      loadNimCredentials: async () => null,
      peekNimCredentials: () => null,
    },
    './pocketNim/types': { NIM_APP_KEY: 'k' },
    './roomGroups': roomGroupsMod,
    './settings': { saveSettings: async () => {} },
  });

  // Clearing room must restore the previous non-room route rather than pinning 'Rooms' forever
  mod.syncRealtimePushForegroundContext(true, 'Home');
  mod.setRealtimePushActiveRoom(
    { memberId: 'm200', ownerId: 'u200', serverId: 's200', channelId: 'c200' },
    true,
  );
  assert.equal(fgCalls.at(-1).routeName, 'Rooms');
  mod.setRealtimePushActiveRoom(null);
  assert.deepEqual(roomCalls.at(-1), {
    memberId: '',
    ownerId: '',
    serverId: '',
    channelId: '',
  });
  assert.deepEqual(fgCalls.at(-1), {
    inForeground: true,
    routeName: 'Home',
    memberId: '',
    serverId: '',
  });

  // Empty room identity must not pin 'Rooms'
  mod.setRealtimePushActiveRoom({ memberId: '', ownerId: '', serverId: '', channelId: '' }, true);
  assert.equal(fgCalls.at(-1).routeName, 'Home');

  // Foreground live tracking supports multiple sources without prematurely clearing the active live
  mod.setRealtimePushActiveLive({ liveId: 'live-1', memberId: 'mem-1' }, 'followed-rooms');
  assert.deepEqual(liveCalls.at(-1), { liveId: 'live-1', memberId: 'mem-1' });
  mod.setRealtimePushActiveLive({ liveId: 'live-1', memberId: 'mem-1' }, 'player-screen');
  mod.setRealtimePushActiveLive(null, 'player-screen');
  assert.deepEqual(liveCalls.at(-1), { liveId: 'live-1', memberId: 'mem-1' });
  mod.setRealtimePushActiveLive(null, 'followed-rooms');
  assert.deepEqual(liveCalls.at(-1), { liveId: '', memberId: '' });

  assert.match(pushNotifySrc, /setForegroundLive\?\(liveId: string, memberId: string\): void;/);
  assert.match(pushNotifySrc, /export function setPushForegroundLive\b/);
  assert.match(pushModuleKt, /fun setForegroundLive\(/);
  assert.match(pushModuleKt, /fun isViewingLive\(/);
  assert.match(pushModuleKt, /contains\("privatemessage"\)/);
  assert.doesNotMatch(
    pushModuleKt,
    /else if \(cleanMember\.isNotEmpty\(\) \|\| cleanServer\.isNotEmpty\(\)\)/,
    'setForegroundContext must be decoupled from setForegroundRoom',
  );

  const livePollerKt = fs.readFileSync(new URL('LiveStartPoller.kt', pushKtDir), 'utf8');
  assert.match(livePollerKt, /PushNotifyModule\.isViewingLive\(/);

  const pushSvcKt = fs.readFileSync(new URL('PushKeepAliveService.kt', pushKtDir), 'utf8');
  assert.match(pushSvcKt, /PushNotifyModule\.isViewingLive\(item\.liveId, item\.memberId\)/);
  assert.doesNotMatch(pushSvcKt, /\.addAction\(0, "停止"/);
  const settingsScreen = fs.readFileSync('src/screens/RealtimeNotifyScreen.tsx', 'utf8');
  assert.match(settingsScreen, /openPushNotificationSettings\(PUSH_CHANNEL_KEEPALIVE\)/);
  assert.match(pushSvcKt, /QCHAT_CATCHUP_MAX_PAGES = 4/);
  assert.match(pushSvcKt, /excludeMsgId = curExcludeMsgId/);
  assert.match(pushSvcKt, /scheduleQChatCatchUpRetryLocked/);
  assert.match(pushSvcKt, /suppressNotify = viewingRoom/);

  const sessionKt = fs.readFileSync(new URL('NimCommonlinkSession.kt', nimKtDir), 'utf8');
  assert.match(
    sessionKt,
    /if \(socket !== sock \|\| output !== out \|\| encryptor !== enc\) return/,
  );

  const pipJava = fs.readFileSync(
    new URL('../android/app/src/main/java/com/yk1z/yayamsg/PipModule.java', import.meta.url),
    'utf8',
  );
  assert.match(pipJava, /Math\.max\(0\.42f, Math\.min\(2\.38f, rawRatio\)\)/);
  assert.match(pipJava, /supportsPipFeature/);

  const mainActivityKt = fs.readFileSync(
    new URL('../android/app/src/main/java/com/yk1z/yayamsg/MainActivity.kt', import.meta.url),
    'utf8',
  );
  assert.match(mainActivityKt, /PipModule\.videoPlaying && isInPipOrTransitionWindow\(\)/);
  assert.match(mainActivityKt, /enterPipSafely failed:/);
}

// 13. Anti-kick-loop, HTTP 401 background disconnect, and explicit account logout contracts
{
  const qchatClientKt2 = fs.readFileSync(new URL('NimQChatClient.kt', nimKtDir), 'utf8');
  assert.match(qchatClientKt2, /fun onNimKicked\(/);
  assert.match(qchatClientKt2, /session\?\.applyKickBackoff\(backoffMs\)/);
  const handleSyncMatch = qchatClientKt2.match(
    /private fun handleSyncNimPacket[\s\S]*?fun nudgeReconnect/,
  );
  assert.ok(handleSyncMatch, 'handleSyncNimPacket must exist in NimQChatClient.kt');
  assert.doesNotMatch(
    handleSyncMatch[0],
    /session\?\.requestFastRetry\(\)/,
    'NimQChatClient.kt must never call session?.requestFastRetry() on 2/5 kick',
  );

  const sessionKt2 = fs.readFileSync(new URL('NimCommonlinkSession.kt', nimKtDir), 'utf8');
  assert.match(sessionKt2, /kickBackoffUntilMs/);
  assert.match(sessionKt2, /forceAfterKick/);

  const qchatHubKt2 = fs.readFileSync(new URL('NimQChatHub.kt', nimKtDir), 'utf8');
  assert.match(qchatHubKt2, /override fun onNimKicked\(/);

  assert.match(pollerKt, /401000\.\.401999/);
  assert.match(pollerKt, /internal fun probePocketTokenExpired\(/);

  const pushSvcKt2 = fs.readFileSync(new URL('PushKeepAliveService.kt', pushKtDir), 'utf8');
  assert.match(pushSvcKt2, /private fun detachNimQChatForAuthExpiry\(/);
  assert.match(pushSvcKt2, /private fun scheduleNimKickAuthProbe\(/);
  assert.match(pushSvcKt2, /override fun onNimKicked\(/);
  assert.match(pushSvcKt2, /private fun isAuthExpiredFor\(/);
  assert.match(pushSvcKt2, /private fun isHiddenControlMsgType\(/);
  assert.match(pushSvcKt2, /if \(isHiddenControlMsgType\(msgTypeStr\)\)/);

  const pocketApiSrc = fs.readFileSync('src/api/pocket48.ts', 'utf8');
  assert.match(pocketApiSrc, /非法授权\|未授权\|unauthorized/);
  const roomsScreenSrc = fs.readFileSync('src/screens/FollowedRoomsScreen.tsx', 'utf8');
  assert.match(roomsScreenSrc, /口袋登录已失效，请重新登录以恢复消息/);
  assert.match(roomsScreenSrc, /const \[roomMsgError, setRoomMsgError\] = useState\(''\)/);

  const sessionResetSrc = fs.readFileSync('src/services/sessionReset.ts', 'utf8');
  const loginScreenSrc = fs.readFileSync('src/screens/LoginScreen.tsx', 'utf8');
  const settingsScreenSrc = fs.readFileSync('src/screens/SettingsScreen.tsx', 'utf8');
  assert.match(sessionResetSrc, /export async function logoutPocketAccount\b/);
  assert.match(loginScreenSrc, /logoutPocketAccount/);
  assert.match(loginScreenSrc, /退出登录/);
  assert.match(settingsScreenSrc, /logoutPocketAccount/);
  assert.match(settingsScreenSrc, /退出当前账号/);

  const globalFeedSrc2 = fs.readFileSync('src/services/globalRoomFeed.ts', 'utf8');
  assert.match(globalFeedSrc2, /connectSeq \+= 1;\s*clearSeedRetryTimer\(\);/);
  assert.match(
    globalFeedSrc2,
    /normalizePocketToken\(useSettingsStore\.getState\(\)\.settings\.p48Token\)/,
  );
  assert.match(pocketApiSrc, /status === 401 \|\| \(status >= 401000 && status <= 401999\)/);
  assert.match(
    roomsScreenSrc,
    /if \(!usedQChatSource\) \{\s*setFollowedError\(\(prev\) => \(isPocketAuthError\(prev\) \? '' : prev\)\);\s*\}/,
  );
  const qchatFbBlock = roomsScreenSrc.match(/if \(allowQChatFallback\) \{[\s\S]{0,1800}return;/);
  assert.ok(qchatFbBlock, 'allowQChatFallback block must exist in FollowedRoomsScreen.tsx');
  assert.doesNotMatch(
    qchatFbBlock[0],
    /setFollowedError\(/,
    'QChat fallback must not clear 401004 followedError banner',
  );
}

// 14. Background keepalive interval, half-open socket probe, and message wake-lock contracts
{
  const globalFeedHubKt = fs.readFileSync(new URL('NimGlobalFeedHub.kt', nimKtDir), 'utf8');
  assert.match(globalFeedHubKt, /HEARTBEAT_BACKGROUND_MS = 40_000L/);
  assert.match(globalFeedHubKt, /fun probeAlive\(/);

  const qchatHubKt3 = fs.readFileSync(new URL('NimQChatHub.kt', nimKtDir), 'utf8');
  assert.match(qchatHubKt3, /HEARTBEAT_BACKGROUND_MS = 40_000L/);
  assert.match(qchatHubKt3, /fun probeAlive\(/);

  const schedulerKt = fs.readFileSync(new URL('PushKeepAliveScheduler.kt', pushKtDir), 'utf8');
  assert.match(schedulerKt, /REALTIME_HEARTBEAT_INTERVAL_MS = 3L \* 60L \* 1000L/);
  assert.match(schedulerKt, /fun canScheduleExactAlarms\(/);
  assert.match(schedulerKt, /setExactAndAllowWhileIdle\(/);

  const pushSvcKt3 = fs.readFileSync(new URL('PushKeepAliveService.kt', pushKtDir), 'utf8');
  assert.match(pushSvcKt3, /MSG_WAKELOCK_TAG/);
  assert.match(pushSvcKt3, /NimGlobalFeedHub\.probeAlive\(/);
  assert.match(pushSvcKt3, /ACTION_DEVICE_IDLE_MODE_CHANGED/);
  assert.match(pushSvcKt3, /NET_CAPABILITY_VALIDATED/);

  const oemHelperKt = fs.readFileSync(new URL('PushOemHelper.kt', pushKtDir), 'utf8');
  assert.match(oemHelperKt, /fun resolveBrandKey\(/);
  assert.match(oemHelperKt, /fun getMiuiAutostartState\(/);
  assert.match(oemHelperKt, /fun openOemPowerDetailSettings\(/);
  assert.match(oemHelperKt, /fun openExactAlarmSettings\(/);
}

// 15. Profile/empty-deviceId retry, persisted seenMsgIds, semantic dedup, and Android 11+ <queries>
{
  // FlipReplyPoller: seine48 profile, empty-deviceId retry, no false token-parse lockout
  assert.match(pollerKt, /UA_ANDROID_SEINE48/);
  assert.match(pollerKt, /X-Custom-Device-Type/);
  assert.match(pollerKt, /allowEmptyDeviceId/);
  assert.match(pollerKt, /isDeviceMismatchTokenError/);
  assert.match(pollerKt, /postPocketJsonWithRetry/);
  assert.match(pollerKt, /put\("appBuild", 26102601\)/);
  assert.match(pollerKt, /put\("appBuild", "26102701"\)/);
  assert.doesNotMatch(
    pollerKt,
    /lower\.contains\("parse"\)/,
    'isAuthExpiredError must not lock out on token parse/deviceId mismatch',
  );

  const pmPollerKt2 = fs.readFileSync(new URL('PrivateMessagePoller.kt', pushKtDir), 'utf8');
  const livePollerKt2 = fs.readFileSync(new URL('LiveStartPoller.kt', pushKtDir), 'utf8');
  assert.match(pmPollerKt2, /postPocketJsonWithRetry/);
  assert.match(livePollerKt2, /postPocketJsonWithRetry/);

  // PushConfigStore + PushKeepAliveService: persisted seenMsgIds + reset on p48Token change
  const storeKt = fs.readFileSync(new URL('PushConfigStore.kt', pushKtDir), 'utf8');
  assert.match(storeKt, /KEY_SEEN_ROOM_MSG_IDS/);
  assert.match(storeKt, /MAX_PERSISTED_SEEN_MSG_IDS = 100/);
  assert.match(storeKt, /fun getSeenRoomMsgIds\(/);
  assert.match(storeKt, /fun saveSeenRoomMsgIds\(/);
  assert.match(storeKt, /if \(pocketTokenChanged\)/);

  const pushSvcKt4 = fs.readFileSync(new URL('PushKeepAliveService.kt', pushKtDir), 'utf8');
  assert.match(pushSvcKt4, /seenMsgIds\.addAll\(PushConfigStore\.getSeenRoomMsgIds\(this\)\)/);
  assert.match(pushSvcKt4, /\(lastFeedTime \+ 1L\)\.coerceAtLeast/);
  assert.match(pushSvcKt4, /PushNotificationDeduplicator/);
  assert.match(pushSvcKt4, /isLiveCoveredByLivePoller/);
  assert.match(pushSvcKt4, /recentPostedLiveIds/);
  assert.match(pushSvcKt4, /handleRoomMessage\(msg, isCatchUp = true\)/);
  assert.match(pushSvcKt4, /if \(!isCatchUp && isOwner && NimGlobalFeedHub\.isConnected\(\)\)/);
  assert.match(pushSvcKt4, /msgTypeStr == "AUDIO" \|\| msg\.type == 2 -> "\[语音\]"/);
  assert.match(pushSvcKt4, /msgTypeStr == "VIDEO" \|\| msg\.type == 3 -> "\[视频\]"/);

  const deduperKt = fs.readFileSync(new URL('PushNotificationDeduplicator.kt', pushKtDir), 'utf8');
  assert.match(deduperKt, /SEMANTIC_DEDUPE_TTL_MS = 30L \* 60L \* 1000L/);
  assert.match(deduperKt, /LIVE_ROOM_DEDUPE_WINDOW_MS = 10L \* 60L \* 1000L/);
  assert.match(deduperKt, /p\.startsWith\("\[开播"\) \|\| p\.startsWith\("\[直播"\)/);

  // AndroidManifest: Android 11+ OEM package visibility <queries> & exact alarm permission
  const manifestXml = fs.readFileSync(
    new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url),
    'utf8',
  );
  assert.ok(
    manifestXml.includes('android.permission.SCHEDULE_EXACT_ALARM'),
    'AndroidManifest.xml missing SCHEDULE_EXACT_ALARM',
  );
  for (const pkg of [
    'com.miui.securitycenter',
    'com.miui.powerkeeper',
    'com.xiaomi.misettings',
    'com.oplus.battery',
    'com.oplus.safecenter',
    'com.coloros.safecenter',
    'com.coloros.oppoguardelf',
    'com.heytap.market',
    'com.iqoo.secure',
    'com.iqoo.powersaving',
    'com.vivo.permissionmanager',
    'com.vivo.abe',
    'com.huawei.systemmanager',
    'com.hihonor.systemmanager',
    'com.samsung.android.lool',
    'com.meizu.safe',
  ]) {
    assert.ok(
      manifestXml.includes(`<package android:name="${pkg}"/>`),
      `AndroidManifest.xml <queries> missing ${pkg}`,
    );
  }
}

console.log('✅ realtime-push.test.mjs passed');
