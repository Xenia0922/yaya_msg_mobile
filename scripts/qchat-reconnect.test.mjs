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
    hasCreds: true,
    connected: false,
    nimConnected: false,
    nativeState: 'idle',
    loadNimCredentialsHandler: /** @type {null | (() => Promise<any>)} */ (null),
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
  const logs = [];
  const mocks = {
    '../../api/pocket48': { default: { deleteTeamMsg: async () => ({}) } },
    '../../constants/identityFeatures': { ALLOW_VIP_STICKERS: false },
    '../../native/PocketNimQChat': qchatNativeMock,
    './credentials': {
      loadNimCredentials: async () => {
        if (state.loadNimCredentialsHandler) return state.loadNimCredentialsHandler();
        return state.hasCreds ? { accid: state.accid, token: state.token } : null;
      },
      peekNimCredentials: () =>
        state.hasCreds ? { accid: state.accid, token: state.token } : null,
      loadSelfProfile: async () => ({
        userId: '9001',
        nickName: '测试粉丝',
        avatar: '',
        level: 1,
        roleId: 1,
        vip: false,
      }),
    },
    '../../utils/runtimeLog': {
      logInfo: (msg, ctx) => logs.push({ level: 'info', msg, ctx }),
      logWarn: (msg, ctx) => logs.push({ level: 'warn', msg, ctx }),
    },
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

  return { qchat: qchatMod.exports, state, calls, logs, emitStatus, emitMessage };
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
    assert.equal(received[0].msgIdClient, 'c-1');
    assert.equal(received[0].msgIdServer, 's-1');
    off();
  }

  // 6. 原生模块静态守卫：listener 必须绑定 generation/owner client，防止旧 NimQChatClient.destroy() 误杀新 connectPromise
  {
    const moduleKt = readFileSync(
      path.resolve(
        rootDir,
        'android/app/src/main/java/com/yk1z/yayamsg/nim/PocketNimQChatModule.kt',
      ),
      'utf8',
    );
    const hubKt = readFileSync(
      path.resolve(rootDir, 'android/app/src/main/java/com/yk1z/yayamsg/nim/NimQChatHub.kt'),
      'utf8',
    );
    assert.match(moduleKt, /private inner class ClientListener/);
    assert.match(moduleKt, /generation != sessionGeneration/);
    assert.match(moduleKt, /isQChatConnected\(\)/);
    assert.match(hubKt, /currentOwner !== client/);
    const clientKt = readFileSync(
      path.resolve(rootDir, 'android/app/src/main/java/com/yk1z/yayamsg/nim/NimQChatClient.kt'),
      'utf8',
    );
    assert.match(clientKt, /isTransientNimError/);
    assert.match(clientKt, /qchatLinkSeq/);
  }

  // 7. 账号切换场景：即便未经手动 reset，只要凭证变为新 accid 应先断开旧长连并用新 accid 建连
  {
    const { qchat, state, calls } = loadQChatWithMock();
    await qchat.ensureGlobalQChatConnection(true);
    assert.equal(calls.filter((c) => c.op === 'connect' && c.accid === 'acc-1').length, 1);

    calls.length = 0;
    state.accid = 'acc-2';
    state.token = 'tok-2';
    const ok2 = await qchat.ensureGlobalQChatConnection(true);
    assert.equal(ok2, true);
    assert.ok(
      calls.some((c) => c.op === 'disconnect'),
      '切号检测到 accid 变化时应断开旧连接',
    );
    assert.equal(
      calls.filter((c) => c.op === 'connect' && c.accid === 'acc-2').length,
      1,
      '切号后应立刻使用新 accid 建立长连',
    );
  }

  // 8. 串门/原生 QChat 媒体类型映射：type=1/2/3 与无后缀 NOSDN 附件应正确解析为 IMAGE/AUDIO/VIDEO
  {
    const { qchat, state, emitMessage } = loadQChatWithMock();
    state.connected = true;
    state.nimConnected = true;
    state.nativeState = 'connected';
    const received = [];
    const off = await qchat.observeRoomMessages((msgs) => received.push(...msgs));
    const now = Date.now();
    const visitingExt = JSON.stringify({
      module: 'QCHAT',
      channelRole: '3',
      user: { userId: 89653513, nickName: 'SNH48-谭思慧', roleId: 3 },
    });

    emitMessage({
      serverId: '2312098',
      channelId: '2770185',
      fromAccount: '20221009034056_idr46zdqlz1pk21',
      fromNick: 'SNH48-谭思慧',
      time: now,
      type: 1,
      msgType: 'IMAGE',
      body: '',
      attachment: JSON.stringify({
        size: 63422,
        ext: 'jpg',
        w: 971,
        h: 1109,
        url: 'https://kd48-nosdn.yunxinsvr.com/NDA5MzEwOA==/bmltYV8xMTMz',
      }),
      ext: visitingExt,
      msgIdClient: 'visit-img-1',
      msgIdServer: 'srv-visit-1',
    });
    emitMessage({
      serverId: '2312098',
      channelId: '2770185',
      fromAccount: 'acc-star',
      fromNick: '成员A',
      time: now + 1,
      type: 2,
      msgType: 'AUDIO',
      body: '',
      attachment: JSON.stringify({
        ext: 'aac',
        dur: 4200,
        url: 'https://kd48-nosdn.yunxinsvr.com/NDA5MzEwOA==/audio_hash',
      }),
      ext: visitingExt,
      msgIdClient: 'visit-aud-1',
      msgIdServer: 'srv-visit-2',
    });
    emitMessage({
      serverId: '2312098',
      channelId: '2770185',
      fromAccount: 'acc-star',
      fromNick: '成员A',
      time: now + 2,
      type: 3,
      msgType: 'VIDEO',
      body: '',
      attachment: JSON.stringify({
        ext: 'mp4',
        w: 720,
        h: 1280,
        dur: 5000,
        url: 'https://kd48-nosdn.yunxinsvr.com/NDA5MzEwOA==/video_hash',
      }),
      ext: visitingExt,
      msgIdClient: 'visit-vid-1',
      msgIdServer: 'srv-visit-3',
    });
    emitMessage({
      serverId: '2312098',
      channelId: '2770185',
      fromAccount: 'acc-star',
      fromNick: '成员A',
      time: now + 3,
      type: 100,
      msgType: 'qchatCustom',
      body: JSON.stringify({ replyInfo: { replyName: '粉丝', replyText: '晚安' } }),
      attachment: JSON.stringify({ messageType: 'REPLY' }),
      ext: visitingExt,
      msgIdClient: 'custom-reply-1',
      msgIdServer: 'srv-visit-4',
    });
    emitMessage({
      serverId: '2312098',
      channelId: '2770185',
      fromAccount: 'acc-star',
      fromNick: '成员A',
      time: now + 4,
      type: 0,
      msgType: 'text',
      body: '连多拍一张都懒之',
      attachment: '',
      ext: visitingExt,
      msgIdClient: 'plain-text-1',
      msgIdServer: 'srv-visit-5',
    });
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(received.length, 5);
    assert.equal(received[0].messageType, 'IMAGE');
    assert.equal(received[1].messageType, 'AUDIO');
    assert.equal(received[2].messageType, 'VIDEO');
    assert.equal(received[3].messageType, 'REPLY');
    assert.equal(received[4].messageType, 'TEXT');

    assert.equal(
      qchat.resolveQChatMessageType(
        { type: 0, msgType: '0' },
        { url: 'https://kd48-nosdn.yunxinsvr.com/x', ext: '.JPG' },
        {},
      ),
      'IMAGE',
    );
    assert.equal(
      qchat.resolveQChatMessageType(
        { type: 100, msgType: 'qchatCustom' },
        {},
        { messageType: 'EXPRESSIMAGE' },
      ),
      'EXPRESSIMAGE',
    );
    assert.equal(
      qchat.resolveQChatMessageType(
        { type: 100, msgType: 'qchatCustom' },
        { messageType: 'TEAM_VOICE' },
        {},
      ),
      'TEAM_VOICE',
    );
    assert.equal(
      qchat.resolveQChatMessageType({ type: 100, msgType: 'qchatCustom' }, {}, {}),
      'TEXT',
    );
    off();
  }

  // 9. 切后台/切网引起的常规 socket 中断（Software caused connection abort / ECONNABORTED 等）应降级为 info，非瞬态错误保持 warn
  {
    const { qchat, state, logs } = loadQChatWithMock();
    state.connectHandler = async () => {
      throw new Error('QChat/NIM: Software caused connection abort');
    };
    const ok1 = await qchat.ensureGlobalQChatConnection(true);
    assert.equal(ok1, false);
    assert.ok(
      logs.some((l) => l.level === 'info' && l.msg.includes('Software caused connection abort')),
      '常规 socket 中断应记录为 info',
    );
    assert.equal(
      logs.some((l) => l.level === 'warn' && l.msg.includes('Software caused connection abort')),
      false,
      '常规 socket 中断不应刷屏 warn',
    );

    logs.length = 0;
    state.connectHandler = async () => {
      throw new Error('QChat/NIM: 403 forbidden');
    };
    const ok2 = await qchat.ensureGlobalQChatConnection(true);
    assert.equal(ok2, false);
    assert.ok(
      logs.some((l) => l.level === 'warn' && l.msg.includes('403 forbidden')),
      '非瞬态建连失败应保持 warn',
    );
  }

  // 10. 登出/切号后在途 qchatConnect 完成：必须调用 qchatDisconnect 并丢弃连接，且不得设 connected
  {
    const { qchat, state, calls } = loadQChatWithMock();
    let resolveConnect = /** @type {(value?: any) => void} */ (() => {});
    state.connectHandler = () =>
      new Promise((resolve) => {
        resolveConnect = resolve;
      });
    const pending = qchat.ensureGlobalQChatConnection(true);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls.filter((c) => c.op === 'connect').length, 1);
    calls.length = 0;

    // 模拟登出：resetQChatSession + 清空凭证
    state.hasCreds = false;
    qchat.resetQChatSession('logout');
    const disconnectsAfterReset = calls.filter((c) => c.op === 'disconnect').length;
    assert.equal(disconnectsAfterReset, 1);

    // 延迟的旧连接此时才 resolve
    resolveConnect();
    const ok = await pending;
    assert.equal(ok, false, '登出后的旧建连完成必须返回 false');
    assert.equal(qchat.isQChatConnected(), false, '登出后的旧建连不得将状态置为 connected');
    assert.ok(
      calls.filter((c) => c.op === 'disconnect').length >= 2,
      '登出后旧 qchatConnect resolve 必须再次调用 qchatDisconnect',
    );
  }

  // 11. 登出发生在 await loadNimCredentials() 期间：不得继续发起 qchatConnect
  {
    const { qchat, state, calls } = loadQChatWithMock();
    let resolveCreds = /** @type {(value?: any) => void} */ (() => {});
    state.loadNimCredentialsHandler = () =>
      new Promise((resolve) => {
        resolveCreds = resolve;
      });
    const pending = qchat.ensureGlobalQChatConnection(true);
    await new Promise((r) => setTimeout(r, 10));
    state.hasCreds = false;
    qchat.resetQChatSession('logout-during-creds');
    resolveCreds({ accid: 'acc-stale', token: 'tok-stale' });
    const ok = await pending;
    assert.equal(ok, false);
    assert.equal(calls.filter((c) => c.op === 'connect').length, 0, '旧凭证返回不得发起建连');
  }

  // 12. 切号/登出中断 waitForNativeNimReady 必须立即返回，且旧失败不得写入全局错误或污染冷却期
  {
    const { qchat, state } = loadQChatWithMock();
    state.connectHandler = async () => {
      state.nativeState = 'connected';
      state.connected = true;
      state.nimConnected = false; // 触发 waitForNativeNimReady(8_000)
    };
    const started = Date.now();
    const pending = qchat.ensureGlobalQChatConnection({ requireNim: true });
    await new Promise((r) => setTimeout(r, 30));

    // 切换到账号 B 并重置会话
    state.accid = 'acc-b';
    state.token = 'tok-b';
    state.connectHandler = async () => {
      state.nativeState = 'connected';
      state.connected = true;
      state.nimConnected = true;
    };
    qchat.resetQChatSession('switch-to-b');
    const okA = await pending;
    const elapsed = Date.now() - started;
    assert.equal(okA, false);
    assert.ok(elapsed < 1000, `waitForNativeNimReady 应在切号后立即中断，实际耗时 ${elapsed}ms`);
    assert.equal(qchat.getLastQChatConnectError(), '', '旧会话中断不得污染 lastConnectError');

    const okB = await qchat.ensureGlobalQChatConnection(false);
    assert.equal(okB, true, '账号 A 被中断不得导致账号 B 进入 10s 登录冷却期');
  }

  console.log('QChat 断线恢复与成员房间连接防竞态测试通过');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
