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

function loadQChatWithMock() {
  const statusListeners = new Set();
  const messageListeners = new Set();
  const calls = [];
  const state = {
    accid: 'acc-1',
    token: 'tok-1',
    connected: false,
    nimConnected: false,
    nativeState: 'idle',
    connectHandler: async (..._args) => {
      state.nativeState = 'connected';
      state.connected = true;
      state.nimConnected = true;
      emitStatus('connected', '');
    },
    sendHandler: async (..._args) => 'msg-client-1',
    sendCustomHandler: async (..._args) => 'msg-custom-1',
    subscribeHandler: async (..._args) => state.connected,
  };

  function emitStatus(nextState, detail = '') {
    state.nativeState = nextState;
    if (nextState === 'connected') {
      state.connected = true;
      state.nimConnected = true;
    } else if (
      nextState === 'disconnected' ||
      nextState === 'error' ||
      nextState === 'reconnecting'
    ) {
      state.connected = false;
    }
    for (const fn of [...statusListeners]) {
      fn({ state: nextState, detail });
    }
  }

  function emitMessage(msg) {
    for (const fn of [...messageListeners]) {
      fn(msg);
    }
  }

  const qchatNativeMock = {
    isPocketNimQChatAvailable: () => true,
    qchatConnect: async (appKey, accid, token) => {
      calls.push({ op: 'connect', appKey, accid, token });
      return state.connectHandler(appKey, accid, token);
    },
    qchatDisconnect: () => {
      calls.push({ op: 'disconnect' });
      state.connected = false;
      state.nimConnected = false;
      state.nativeState = 'disconnected';
    },
    qchatSubscribe: async (sid) => {
      calls.push({ op: 'subscribe', sid });
      return state.subscribeHandler(sid);
    },
    qchatSubscribeBatch: async (sids) => {
      calls.push({ op: 'subscribeBatch', sids: [...sids] });
      return state.connected;
    },
    qchatSend: async (serverId, channelId, content, ext) => {
      calls.push({ op: 'send', serverId, channelId, content, ext });
      return state.sendHandler(serverId, channelId, content, ext);
    },
    qchatSendCustom: async (serverId, channelId, attachment, ext) => {
      calls.push({ op: 'sendCustom', serverId, channelId, attachment, ext });
      return state.sendCustomHandler(serverId, channelId, attachment, ext);
    },
    qchatStatus: async () => ({
      state: state.nativeState,
      nimState: state.nimConnected ? 'connected' : 'disconnected',
      connected: state.connected,
      nimConnected: state.nimConnected,
    }),
    onQChatStatus: (fn) => {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    },
    onQChatMessage: (fn) => {
      messageListeners.add(fn);
      return () => messageListeners.delete(fn);
    },
  };

  const typesCode = ts.transpileModule(
    readFileSync(path.resolve(rootDir, 'src/services/pocketNim/types.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const typesMod = { exports: {} };
  vm.runInNewContext(`(function(exports, require, module) {\n${typesCode}\n})`, {
    setTimeout,
    clearTimeout,
  })(typesMod.exports, () => ({}), typesMod);

  const qchatCode = ts.transpileModule(
    readFileSync(path.resolve(rootDir, 'src/services/pocketNim/qchat.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const qchatMod = { exports: {} };
  const mocks = {
    '../../api/pocket48': { default: { deleteTeamMsg: async () => ({}) } },
    '../../constants/identityFeatures': { ALLOW_VIP_STICKERS: false },
    '../../native/PocketNimQChat': qchatNativeMock,
    './credentials': {
      loadNimCredentials: async () => ({ accid: state.accid, token: state.token }),
      loadSelfProfile: async () => ({
        userId: '9001',
        nickName: '测试粉丝',
        avatar: '',
        level: 1,
        roleId: 1,
        vip: false,
      }),
    },
    '../../utils/runtimeLog': { logInfo: () => {}, logWarn: () => {} },
    './types': typesMod.exports,
  };
  vm.runInNewContext(`(function(exports, require, module) {\n${qchatCode}\n})`, {
    setTimeout,
    clearTimeout,
  })(
    qchatMod.exports,
    (id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected import ${id}`);
    },
    qchatMod,
  );

  return { qchat: qchatMod.exports, state, calls, emitStatus, emitMessage };
}

(async () => {
  // 1. 首次建连遭遇「QChat: 云信连接尚未就绪」时，sendRoomTextMessage 应自动强制重连一次并成功发出
  {
    const { qchat, state, calls } = loadQChatWithMock();
    let connectAttempt = 0;
    state.connectHandler = async () => {
      connectAttempt += 1;
      if (connectAttempt === 1) {
        throw new Error('QChat: 云信连接尚未就绪');
      }
      state.nativeState = 'connected';
      state.connected = true;
      state.nimConnected = true;
    };
    await qchat.sendRoomTextMessage({ serverId: '100', channelId: '200' }, '吃点东西');
    assert.equal(connectAttempt, 2, '第 1 次建连报「云信连接尚未就绪」应自动重连一次');
    assert.equal(
      calls.filter((c) => c.op === 'send').length,
      1,
      '重连成功后应立刻发送消息且不向 UI 透出首次建连异常',
    );
  }

  // 2. 首轮 qchatSend 报「成员房间尚未连接」/「成员房间连接已断开」时，重连重试应绕过冷却并发送成功（文本 + 表情包）
  {
    const { qchat, state, calls } = loadQChatWithMock();
    let textAttempts = 0;
    state.sendHandler = async () => {
      textAttempts += 1;
      if (textAttempts === 1) throw new Error('成员房间尚未连接');
      return 'ok-text';
    };
    await qchat.sendRoomTextMessage({ serverId: '100', channelId: '200' }, '我还有');
    assert.equal(textAttempts, 2);
    assert.equal(calls.filter((c) => c.op === 'connect').length, 2);

    let customAttempts = 0;
    state.sendCustomHandler = async () => {
      customAttempts += 1;
      if (customAttempts === 1) throw new Error('成员房间连接已断开');
      return 'ok-custom';
    };
    await qchat.sendRoomSticker(
      { serverId: '100', channelId: '200' },
      { sourceName: '比心', sourcePath: '/s.png', width: 100, height: 100, vip: false },
    );
    assert.equal(customAttempts, 2);
  }

  // 3. 原生处于 reconnecting 状态时，发送应等待后台重连完成，而不是破坏性地 disconnect + reconnect
  {
    const { qchat, state, calls, emitStatus } = loadQChatWithMock();
    await qchat.ensureGlobalQChatConnection(true);
    calls.length = 0;

    emitStatus('error', 'QChat: QChat 连接已断开');
    emitStatus('reconnecting', '');
    setTimeout(() => {
      emitStatus('connected', '');
    }, 35);

    await qchat.sendRoomTextMessage({ serverId: '100', channelId: '200' }, '重连中等待发送');
    assert.equal(
      calls.filter((c) => c.op === 'disconnect' || c.op === 'connect').length,
      0,
      '原生正在重连时应直接等待 connected，避免打断原生重连',
    );
    assert.equal(calls.filter((c) => c.op === 'send').length, 1);
  }

  // 4. 后台断开后原生悄然恢复 connected（即便之前 JS accid 被清空），发消息应直接复用当前健康连接
  {
    const { qchat, state, calls, emitStatus } = loadQChatWithMock();
    await qchat.ensureGlobalQChatConnection(true);
    calls.length = 0;
    emitStatus('disconnected', 'transient');
    state.connected = true;
    state.nimConnected = true;
    state.nativeState = 'connected';

    await qchat.sendRoomTextMessage({ serverId: '100', channelId: '200' }, '复用健康连接');
    assert.equal(
      calls.filter((c) => c.op === 'connect').length,
      0,
      '原生状态已 connected 时不应再重连以免误触发旧连接断开',
    );
    assert.equal(calls.filter((c) => c.op === 'send').length, 1);
  }

  // 5. subscribeRoomChannel 在断开时应触发后台重连；observeRoomMessages 首轮登录失败后恢复时仍能收到推送
  {
    const { qchat, state, calls, emitMessage } = loadQChatWithMock();
    let allowLogin = false;
    state.connectHandler = async () => {
      if (!allowLogin) throw new Error('网络暂不可用');
      state.nativeState = 'connected';
      state.connected = true;
      state.nimConnected = true;
    };
    const received = [];
    const off = await qchat.observeRoomMessages((msgs) => received.push(...msgs));
    await new Promise((r) => setTimeout(r, 30));

    allowLogin = true;
    const subOk = await qchat.subscribeRoomChannel('100', '200');
    assert.equal(subOk, false);
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(
      calls.filter((c) => c.op === 'connect').length >= 2,
      'subscribeRoomChannel 失败时应后台拉起 QChat 重连',
    );

    emitMessage({
      serverId: '100',
      channelId: '200',
      fromAccount: 'star-1',
      fromNick: '贾佳慧',
      time: Date.now(),
      type: 0,
      body: '恢复后的实时消息',
      attachment: '',
      ext: '',
      msgIdClient: 'c-1',
      msgIdServer: 's-1',
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(received.length, 1);
    assert.equal(received[0].text, '恢复后的实时消息');
    off();
  }

  // 6. 原生模块静态守卫：listener 必须绑定 owner client，防止旧 NimQChatClient.destroy() 误杀新 connectPromise
  {
    const moduleKt = readFileSync(
      path.resolve(
        rootDir,
        'android/app/src/main/java/com/yk1z/yayamsg/nim/PocketNimQChatModule.kt',
      ),
      'utf8',
    );
    assert.match(moduleKt, /private inner class ClientListener/);
    assert.match(moduleKt, /currentOwner !== client/);
    assert.match(moduleKt, /isQChatConnected\(\)/);
    const clientKt = readFileSync(
      path.resolve(rootDir, 'android/app/src/main/java/com/yk1z/yayamsg/nim/NimQChatClient.kt'),
      'utf8',
    );
    assert.match(clientKt, /isTransientNimError/);
    assert.match(clientKt, /qchatLinkSeq/);
  }

  console.log('QChat 断线恢复与成员房间连接防竞态测试通过');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
