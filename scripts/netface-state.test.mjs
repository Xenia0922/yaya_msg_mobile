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
  NETFACE_PENDING_MAX,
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

console.log('云握手实时信令与会话状态机测试通过');
