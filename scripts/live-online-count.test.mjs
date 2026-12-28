import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
let runTimeout;
function load(path, imports) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) => {
      if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
      return imports[name];
    },
    console: { log() {} },
    setTimeout: (fn) => {
      runTimeout = fn;
      return fn;
    },
    clearTimeout: (fn) => {
      if (runTimeout === fn) runTimeout = null;
    },
  });
  return module.exports;
}
let callback;
const adapter = load('../src/native/PocketNimChatroom.ts', {
  'react-native': {
    Platform: { OS: 'android' },
    NativeModules: { PocketNimChatroom: {} },
    DeviceEventEmitter: {
      addListener: (_name, cb) => {
        callback = cb;
        return { remove() {} };
      },
    },
  },
});
const counts = [];
adapter.onChatroomOnline((count) => counts.push(count));
callback({ count: 123 });
callback({ count: 0 });
callback({});
callback({ count: -1 });
callback({ count: 'bad' });
assert.equal(counts.join(','), '123,0', '只有有效人数可进入播放器');

let online;
let completeProfile;
let disconnects = 0;
let sent = 0;
const noopSubscription = () => () => {};
const native = {
  isPocketNimChatroomAvailable: () => true,
  chatroomConnect: async () => {},
  chatroomDisconnect() {
    disconnects++;
  },
  chatroomSend: async () => {
    sent++;
  },
  onChatroomMessage: noopSubscription,
  onChatroomStatus: noopSubscription,
  onChatroomOnline: (cb) => {
    online = cb;
    return () => {};
  },
};
const { LiveChatroom } = load('../src/services/pocketNim/chatroom.ts', {
  './codec': { buildLiveBarrageExt: () => ({}) },
  '../../native/PocketNimChatroom': native,
  './runtime': { NIM_CHATROOM_ADDRESSES: [], NIM_APP_KEY: 'test' },
  './credentials': {
    loadSelfProfile: () =>
      new Promise((resolve) => {
        completeProfile = resolve;
      }),
  },
  './types': { NimModule: { LIVE: 'live' } },
});
const received = [];
const room = new LiveChatroom({
  roomId: '1',
  credentials: {},
  onMessages() {},
  onOnlineCount: (count) => received.push(count),
});
room.connect();
online(42);
room.dispose();
online(99);
assert.equal(received.join(','), '42', '聊天室在线人数应转发，关闭后不得继续转发');
const second = new LiveChatroom({ roomId: '2', credentials: {}, onMessages() {} });
second.connect();
await new Promise(setImmediate);
assert.equal(disconnects, 1, '旧连接完成时不能再次断开默认通道');
const sending = second.send('test');
second.dispose();
const third = new LiveChatroom({ roomId: '3', credentials: {}, onMessages() {} });
third.connect();
completeProfile({});
await assert.rejects(sending, /弹幕通道尚未连接/);
assert.equal(sent, 0, '切换房间后不得发送上一房间的弹幕');
second.dispose();
assert.equal(disconnects, 2);
third.dispose();

const slow = new LiveChatroom({ roomId: '4', credentials: {}, onMessages() {} });
slow.connect();
runTimeout();
await new Promise(setImmediate);
assert.equal(slow.currentStatus, 'error', '迟到的连接成功回调不能撤销超时状态');
slow.dispose();
assert.equal(disconnects, 4, '已超时的通道只断开一次');

const ios = load('../src/native/PocketNimChatroom.ts', {
  'react-native': {
    Platform: { OS: 'ios' },
    NativeModules: { PocketNimChatroom: {} },
    NativeEventEmitter: class {
      addListener(_name, cb) {
        callback = cb;
        return { remove() {} };
      }
    },
  },
});
for (const bridge of [adapter, ios]) {
  const scoped = [];
  bridge.onChatroomOnline((count) => scoped.push(count), '2');
  callback({ roomId: '1', count: 90 });
  callback({ roomId: '2', count: 20 });
  callback({ count: 21 });
  assert.equal(scoped.join(','), '20,21');
  const messages = [];
  bridge.onChatroomMessage((m) => messages.push(m.uuid), '2');
  callback({ roomId: '1', uuid: 'old' });
  callback({ roomId: '2', uuid: 'new' });
  assert.equal(messages.join(','), 'new');
  const states = [];
  bridge.onChatroomStatus((s) => states.push(s.state), '2');
  callback({ roomId: '1', state: 'disconnected' });
  callback({ roomId: '2', state: 'connected' });
  assert.equal(states.join(','), 'connected');
}
console.log('聊天室人数、切房隔离和延迟发送测试通过');
