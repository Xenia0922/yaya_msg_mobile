import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');

function loadNetfaceRules() {
  const source = readFileSync(new URL('../src/utils/netfaceRules.ts', import.meta.url), 'utf8');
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

const {
  netfaceStatusText,
  parseNetfaceTicketInput,
  netfaceTickets,
  netfaceEvents,
  applyNetfaceWaitTimes,
  netfaceReservationSummary,
  netfaceSignal,
  netfaceSession,
  netfaceRoomInfo,
  netfaceTimeText,
  netfaceBalance,
  isRealNameRequiredError,
} = loadNetfaceRules();

// 1. statusText guards against null/empty coercions
assert.equal(netfaceStatusText(0), '不可预约');
assert.equal(netfaceStatusText(1), '可预约');
assert.equal(netfaceStatusText(2), '排队中');
assert.equal(netfaceStatusText(3), '等待进入');
assert.equal(netfaceStatusText(4), '等待进入');
assert.equal(netfaceStatusText(5), '超时未入场');
assert.equal(netfaceStatusText(null), '状态待确认');
assert.equal(netfaceStatusText(''), '状态待确认');
assert.equal(netfaceStatusText(undefined), '状态待确认');

// 2. parseNetfaceTicketInput (URL, deep link, numeric ID, validation)
assert.equal(parseNetfaceTicketInput(''), '0');
assert.equal(parseNetfaceTicketInput('123456'), '123456');
assert.equal(
  parseNetfaceTicketInput('https://h5.48.cn/netface/detail?ticketId=987654321&from=share'),
  '987654321',
);
assert.equal(
  parseNetfaceTicketInput('https://pocket.48.cn/web/netface/index.html?id=556677'),
  '556677',
);
assert.equal(parseNetfaceTicketInput('pocket48://netface?ticketId=424242'), '424242');
assert.throws(() => parseNetfaceTicketInput('https://evil.example.com/?ticketId=123'));
assert.throws(() => parseNetfaceTicketInput('https://h5.48.cn/netface/?foo=bar'));

// 3. tickets & events merging (including queneNumber spelling typo and waitTimeResps)
const tickets = netfaceTickets([
  { ticketId: '0', ticketName: 'invalid' },
  { ticketId: 1001, ticketName: '2026 秋季云握手', ticketTime: 30, maxTpNum: 3 },
]);
assert.equal(tickets.length, 1);
assert.equal(tickets[0].ticketId, '1001');
assert.equal(tickets[0].ticketTime, 30);
assert.equal(tickets[0].maxTpNum, 3);

const merged = netfaceEvents({
  groupInfos: [{ groupId: 10, groupName: 'SNH48' }],
  reservations: [
    {
      eventId: '777',
      status: 1,
      groupId: 10,
      waitTime: 125,
      starInfo: { userId: '888', name: '成员甲' },
    },
  ],
  alreadyReservations: [
    {
      eventId: '777',
      status: 2,
      orderNum: 2,
      queneNumber: '19',
      imRoomId: '999001',
      reservationId: '666001',
      starInfo: { userId: '888', name: '成员甲', teamName: 'TEAM SII' },
    },
  ],
  eventIds: [{ eventId: '777', queueNumber: '20', duration: 60 }],
});
assert.equal(merged.length, 1);
assert.equal(merged[0].ordered, true);
assert.equal(merged[0].queueNumber, '20');
assert.equal(merged[0].orderNum, 2);
assert.equal(merged[0].imRoomId, '999001');
assert.equal(merged[0].waitText, '2分5秒');

const waited = applyNetfaceWaitTimes(merged, {
  waitTimeResps: [{ eventId: '777', time: '约3分钟', queueSize: 12 }],
});
assert.equal(waited[0].waitText, '约3分钟');
assert.equal(waited[0].queueSize, '12');

// 4. reservationSummary bidirectional calculation
assert.deepEqual({ ...netfaceReservationSummary({ orderNum: 3 }, 30) }, { count: 3, duration: 90 });
assert.deepEqual(
  { ...netfaceReservationSummary({ orderedTime: 60 }, 30) },
  { count: 2, duration: 60 },
);

// 5. signal parsing preserves 15+ digit integers as strings
const sig = netfaceSignal({
  customRaw:
    '{"messageType":"NETFACE_START","eventId":1234567890123456789,"targetId":98765432109876543,"reservationId":"5550001","duration":60}',
});
assert.equal(sig?.messageType, 'NETFACE_START');
assert.equal(sig?.eventId, '1234567890123456789');
assert.equal(sig?.targetId, '98765432109876543');
assert.equal(netfaceSignal({ customRaw: '{"messageType":"TEXT"}' }), null);

// 6. roomInfo, session, time formatting (UTC+8), balance, real-name check
const room = netfaceRoomInfo(
  { starInfo: { userId: '222' }, reservationId: 'res1' },
  { userId: '111', nickname: '粉丝' },
);
assert.deepEqual(
  { ...room },
  {
    roomId: 'netface-222',
    streamId: 'netface-111-222',
    starStreamId: 'netface-222',
    userId: '111',
    userName: '粉丝',
  },
);
assert.throws(() => netfaceRoomInfo({ starInfo: { userId: '222' } }, { userId: '111' }));

const sess = netfaceSession({ joinStatus: 1, remainingTime: 45, eventPauseStatus: 0 }, 10000);
assert.equal(sess.started, true);
assert.equal(sess.paused, false);
assert.equal(sess.deadline, 55000);

assert.equal(netfaceTimeText(1764201600000), '2025-11-27 08:00');
assert.equal(netfaceBalance({ tpNum: 4 }), 4);
assert.equal(isRealNameRequiredError('请先完成实名认证'), true);

console.log('云握手规则与解析单元测试通过');
