import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');

function compileModule(relPath, customRequire) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: customRequire,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    JSON,
    decodeURIComponent,
  });
  return module.exports;
}

const rulesMod = compileModule('../src/utils/netfaceRules.ts', () => ({}));
const stateMod = compileModule('../src/utils/netfaceStateMachine.ts', (id) => {
  if (id.includes('netfaceRules')) return rulesMod;
  throw new Error(`Unexpected require: ${id}`);
});

const {
  createCallSession,
  receiveEntryCall,
  expireEntryCalls,
  reconcileEntryCallsAfterRefresh,
  enqueuePendingSignal,
  applyNetfaceControlSignal,
  replayPendingSignals,
  computeAudioAudible,
  computeRemainingSeconds,
  isSessionHardExpired,
  isRemoteMicUnavailable,
  isNetfaceRoomErrorFatal,
  isNetfacePlayerTransientError,
  evaluateMemberAudioHealth,
  NETFACE_PENDING_MAX,
  NETFACE_AUDIO_STALL_MS,
  NETFACE_ZEGO_ERR_ROOM_TEMP_BROKEN,
  NETFACE_ZEGO_ERR_PLAYER_NET_INTERRUPT,
} = stateMod;

const baseEvent = rulesMod.netfaceEvents({
  alreadyReservations: [
    {
      eventId: '101',
      status: 2,
      reservationId: '9001',
      starInfo: { userId: '501', name: '成员A' },
    },
  ],
});

// 1. Entry call (15s) + duplicate signTime ignored + expiry moves status to 5
const calls = new Map();
const r1 = receiveEntryCall({
  calls,
  events: baseEvent,
  signal: {
    messageType: 'NETFACE_NEXT_FANS',
    eventId: '101',
    targetId: '800',
    reservationId: '9001',
    signTime: 1000,
  },
  userId: '800',
  receivedAt: 10000,
});
assert.equal(r1.accepted, true);
assert.equal(r1.events[0].status, 3);
assert.equal(r1.entryCall.deadline, 25000);

// Older or duplicate call while active is rejected
const rDup = receiveEntryCall({
  calls,
  events: r1.events,
  signal: {
    messageType: 'NETFACE_NEXT_FANS',
    eventId: '101',
    targetId: '800',
    reservationId: '9001',
    signTime: 1200,
  },
  userId: '800',
  receivedAt: 12000,
});
assert.equal(rDup.accepted, false);

// After 15s -> expired & status becomes 5
const exp = expireEntryCalls({ calls, events: r1.events, now: 25000 });
assert.equal(exp.changed, true);
assert.equal(exp.events[0].status, 5);

// Newer call after expiration IS accepted
const rNew = receiveEntryCall({
  calls,
  events: exp.events,
  signal: {
    messageType: 'NETFACE_NEXT_FANS',
    eventId: '101',
    targetId: '800',
    reservationId: '9001',
    signTime: 2600,
  },
  userId: '800',
  receivedAt: 26000,
});
assert.equal(rNew.accepted, true);
assert.equal(rNew.events[0].status, 3);

// Reconcile keeps called item arriving after refresh started
const reconciled = reconcileEntryCallsAfterRefresh({
  calls,
  events: [],
  prevOrderedItems: baseEvent,
  refreshStartedAt: 20000,
});
assert.equal(reconciled.length, 1);
assert.equal(reconciled[0].status, 3);

// 2. Call session lifecycle + pendingSignals replay + PAUSE / CONTINUE + END / deadline+5s
const initSession = createCallSession({
  eventId: '101',
  info: {
    imRoomId: '777',
    reservationId: '9001',
    duration: 60,
    joinStatus: 0,
    remainingTime: 0,
    eventPauseStatus: 0,
    starInfo: { userId: '501', name: '成员A' },
  },
  room: {
    roomId: 'netface-501',
    streamId: 'netface-800-501',
    starStreamId: 'netface-501',
    userId: '800',
    userName: '粉丝',
  },
  sessionState: { started: false, paused: false, remainingTime: 0, deadline: 0 },
});

// Buffer signals arriving during RTC join and replay in order
const pending = [];
for (let i = 0; i < NETFACE_PENDING_MAX; i += 1) {
  const res = enqueuePendingSignal(
    pending,
    { messageType: 'NETFACE_ADMIN_MSG', text: `msg-${i}` },
    1000 + i,
  );
  assert.equal(res.overflow, false);
}
assert.equal(
  enqueuePendingSignal(pending, { messageType: 'NETFACE_ADMIN_MSG', text: 'overflow' }, 2000)
    .overflow,
  true,
);

const replayQueue = [
  {
    signal: {
      messageType: 'NETFACE_ADMIN_MSG',
      sourceId: '101',
      targetId: '800',
      text: '准备好了',
      signTime: 10,
    },
    receivedAt: 1000,
  },
  {
    signal: {
      messageType: 'NETFACE_START',
      sourceId: '101',
      targetId: '800',
      reservationId: '9001',
      duration: 30,
      signTime: 20,
    },
    receivedAt: 2000,
  },
];
let cur = replayPendingSignals(initSession, replayQueue);
assert.equal(cur.staffMessage, '准备好了');
assert.equal(cur.started, true);
assert.equal(cur.deadline, 32000);
assert.equal(computeAudioAudible(cur, true, 12000), true);
assert.equal(computeAudioAudible(cur, false, 12000), false); // signal drop mutes immediately
assert.equal(computeRemainingSeconds(cur, 12000), 20);

// Mismatched reservationId is rejected
const mismatched = applyNetfaceControlSignal(
  cur,
  {
    messageType: 'NETFACE_END',
    sourceId: '101',
    targetId: '800',
    reservationId: 'OTHER',
    signTime: 30,
  },
  15000,
);
assert.equal(mismatched.applied, false);

// Stale signTime is ignored
const staleSig = applyNetfaceControlSignal(
  cur,
  {
    messageType: 'NETFACE_PAUSE',
    sourceId: '101',
    targetId: '800',
    reservationId: '9001',
    signTime: 15,
  },
  15000,
);
assert.equal(staleSig.applied, false);

// PAUSE computes exact remaining seconds & mutes
const paused = applyNetfaceControlSignal(
  cur,
  {
    messageType: 'NETFACE_PAUSE',
    sourceId: '101',
    targetId: '800',
    reservationId: '9001',
    signTime: 30,
  },
  12000,
);
assert.equal(paused.applied, true);
cur = paused.session;
assert.equal(cur.paused, true);
assert.equal(cur.remainingTime, 20);
assert.equal(computeAudioAudible(cur, true, 15000), false);
assert.equal(isSessionHardExpired(cur, 999999), false);

// CONTINUE shifts deadline using saved remainingTime
const resumed = applyNetfaceControlSignal(
  cur,
  {
    messageType: 'NETFACE_CONTINUE',
    sourceId: '101',
    targetId: '800',
    reservationId: '9001',
    signTime: 40,
  },
  20000,
);
assert.equal(resumed.applied, true);
cur = resumed.session;
assert.equal(cur.paused, false);
assert.equal(cur.deadline, 40000);
assert.equal(isSessionHardExpired(cur, 44999), false);
assert.equal(isSessionHardExpired(cur, 45000), true);

// END stops call cleanly
const ended = applyNetfaceControlSignal(
  cur,
  {
    messageType: 'NETFACE_END',
    sourceId: '101',
    targetId: '800',
    reservationId: '9001',
    signTime: 50,
  },
  25000,
);
assert.equal(ended.applied, true);
assert.equal(ended.session.finishedReason, '互动已结束');
assert.equal(computeAudioAudible(ended.session, true, 26000), false);

// 3. ZEGO room & player error classification (1002051 while CONNECTING / 1004020 must never kick user out)
assert.equal(isNetfaceRoomErrorFatal(1, NETFACE_ZEGO_ERR_ROOM_TEMP_BROKEN), false);
assert.equal(isNetfaceRoomErrorFatal(0, NETFACE_ZEGO_ERR_ROOM_TEMP_BROKEN), true);
assert.equal(isNetfaceRoomErrorFatal(1, 1002052), false);
assert.equal(isNetfaceRoomErrorFatal(0, 1002052), true);
assert.equal(isNetfaceRoomErrorFatal(0, 1002053), true);
assert.equal(isNetfaceRoomErrorFatal(0, 0), false);

assert.equal(isNetfacePlayerTransientError(1, NETFACE_ZEGO_ERR_PLAYER_NET_INTERRUPT), true);
assert.equal(isNetfacePlayerTransientError(0, NETFACE_ZEGO_ERR_PLAYER_NET_INTERRUPT), true);
assert.equal(isNetfacePlayerTransientError(1, 1004002), true);
assert.equal(isNetfacePlayerTransientError(0, 1004002), false);
assert.equal(isNetfacePlayerTransientError(2, 0), false);

// 4. Member audio health diagnostics & recovery triggers
assert.equal(isRemoteMicUnavailable(null), false);
assert.equal(isRemoteMicUnavailable(-1), false);
assert.equal(isRemoteMicUnavailable(0), false);
assert.equal(isRemoteMicUnavailable(15), false);
assert.equal(isRemoteMicUnavailable(9), true);
assert.equal(isRemoteMicUnavailable(10), true);

const joinedWaiting = { ...initSession, joined: true };
assert.equal(
  evaluateMemberAudioHealth({
    session: joinedWaiting,
    signalHealthy: true,
    now: 5000,
    starStreamActive: true,
    playerState: 2,
    audioFirstFrameAt: 0,
    audibleSince: 0,
    remoteMicState: null,
    quality: null,
    outputVolumeZero: false,
  }).status,
  'waiting_start',
);
assert.equal(
  evaluateMemberAudioHealth({
    session: initSession,
    signalHealthy: true,
    now: 5000,
    starStreamActive: false,
    playerState: 0,
    audioFirstFrameAt: 0,
    audibleSince: 0,
    remoteMicState: null,
    quality: null,
    outputVolumeZero: false,
  }).severity,
  'none',
);
assert.equal(
  evaluateMemberAudioHealth({
    session: cur,
    signalHealthy: false,
    now: 21000,
    starStreamActive: true,
    playerState: 2,
    audioFirstFrameAt: 10000,
    audibleSince: 20000,
    remoteMicState: 0,
    quality: null,
    outputVolumeZero: false,
  }).status,
  'signal_degraded',
);
assert.equal(
  evaluateMemberAudioHealth({
    session: { ...cur, paused: true },
    signalHealthy: true,
    now: 21000,
    starStreamActive: true,
    playerState: 2,
    audioFirstFrameAt: 10000,
    audibleSince: 0,
    remoteMicState: 0,
    quality: null,
    outputVolumeZero: false,
  }).status,
  'paused',
);
assert.equal(
  evaluateMemberAudioHealth({
    session: cur,
    signalHealthy: true,
    now: 25000,
    starStreamActive: true,
    playerState: 2,
    audioFirstFrameAt: 10000,
    audibleSince: 20000,
    remoteMicState: 0,
    quality: null,
    outputVolumeZero: true,
  }).status,
  'local_volume_zero',
);
assert.equal(
  evaluateMemberAudioHealth({
    session: cur,
    signalHealthy: true,
    now: 25000,
    starStreamActive: true,
    playerState: 2,
    audioFirstFrameAt: 0,
    audibleSince: 20000,
    remoteMicState: 10,
    quality: null,
    outputVolumeZero: false,
  }).status,
  'remote_mic_off',
);

// Audio stalled: before threshold is ok, after threshold triggers auto-recover
assert.equal(
  evaluateMemberAudioHealth({
    session: cur,
    signalHealthy: true,
    now: 20000 + NETFACE_AUDIO_STALL_MS - 100,
    starStreamActive: true,
    playerState: 2,
    audioFirstFrameAt: 0,
    audibleSince: 20000,
    remoteMicState: 0,
    quality: null,
    outputVolumeZero: false,
  }).status,
  'ok',
);
const stalledHealth = evaluateMemberAudioHealth({
  session: cur,
  signalHealthy: true,
  now: 20000 + NETFACE_AUDIO_STALL_MS,
  starStreamActive: true,
  playerState: 2,
  audioFirstFrameAt: 0,
  audibleSince: 20000,
  remoteMicState: 0,
  quality: null,
  outputVolumeZero: false,
});
assert.equal(stalledHealth.status, 'audio_stalled');
assert.equal(stalledHealth.canRecover, true);
assert.equal(stalledHealth.shouldAutoRecover, true);

// Network poor via high RTT/loss or playerNetInterrupted
const poorHealth = evaluateMemberAudioHealth({
  session: cur,
  signalHealthy: true,
  now: 25000,
  starStreamActive: true,
  playerState: 2,
  audioFirstFrameAt: 10000,
  audibleSince: 20000,
  remoteMicState: 0,
  quality: {
    audioRecvFPS: 45,
    audioRenderFPS: 45,
    audioKBPS: 48,
    audioBreakRate: 0,
    rtt: 520,
    packetLostRate: 0.22,
    level: 3,
    updatedAt: 24500,
  },
  outputVolumeZero: false,
});
assert.equal(poorHealth.status, 'network_poor');
assert.equal(poorHealth.rtt, 520);
assert.equal(poorHealth.lossPct, 22);
assert.equal(poorHealth.canRecover, true);
assert.equal(poorHealth.shouldAutoRecover, false);

const interruptedHealth = evaluateMemberAudioHealth({
  session: cur,
  signalHealthy: true,
  now: 25000,
  starStreamActive: true,
  playerState: 1,
  audioFirstFrameAt: 10000,
  audibleSince: 20000,
  remoteMicState: 0,
  quality: null,
  outputVolumeZero: false,
  playerNetInterrupted: true,
});
assert.equal(interruptedHealth.status, 'network_poor');
assert.equal(interruptedHealth.canRecover, true);

// Room stuck in 1002051 reconnect after 10s quality expiry still surfaces network_poor + recover
const stuckReconnectHealth = evaluateMemberAudioHealth({
  session: cur,
  signalHealthy: true,
  now: 35000,
  starStreamActive: true,
  playerState: 0,
  audioFirstFrameAt: 10000,
  audibleSince: 20000,
  remoteMicState: 0,
  quality: null,
  outputVolumeZero: false,
  roomReconnecting: true,
});
assert.equal(stuckReconnectHealth.status, 'network_poor');
assert.equal(stuckReconnectHealth.canRecover, true);
assert.equal(stuckReconnectHealth.shouldAutoRecover, false);

// Healthy active call
assert.equal(
  evaluateMemberAudioHealth({
    session: cur,
    signalHealthy: true,
    now: 25000,
    starStreamActive: true,
    playerState: 2,
    audioFirstFrameAt: 10000,
    audibleSince: 20000,
    remoteMicState: 0,
    quality: {
      audioRecvFPS: 50,
      audioRenderFPS: 50,
      audioKBPS: 48,
      audioBreakRate: 0,
      rtt: 45,
      packetLostRate: 0,
      level: 0,
      updatedAt: 24800,
    },
    outputVolumeZero: false,
  }).status,
  'ok',
);

// Skewed NETFACE_ADMIN_MSG must NOT advance lastSignalTime and drop a subsequent NETFACE_START
const skewedAdminRes = applyNetfaceControlSignal(
  initSession,
  {
    messageType: 'NETFACE_ADMIN_MSG',
    eventId: '101',
    targetId: '0',
    text: '请准备开始',
    signTime: 9999999,
  },
  50000,
);
assert.equal(skewedAdminRes.applied, true);
assert.equal(skewedAdminRes.session.lastSignalTime, initSession.lastSignalTime);
const startAfterAdmin = applyNetfaceControlSignal(
  skewedAdminRes.session,
  {
    messageType: 'NETFACE_START',
    eventId: '101',
    targetId: '800',
    reservationId: '9001',
    duration: 60,
    signTime: 5000,
  },
  51000,
);
assert.equal(startAfterAdmin.applied, true, '广播工作人员提示不应阻塞后续 NETFACE_START');
assert.equal(startAfterAdmin.session.started, true);

console.log('云握手实时信令与会话状态机测试通过');
