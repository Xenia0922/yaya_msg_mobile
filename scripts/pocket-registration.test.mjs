import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
function load(path, imports) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (id) => imports[id],
    setTimeout,
    clearTimeout,
    console,
  });
  return { exports: module.exports, source };
}

const util = load('../src/utils/pocketRegistration.ts', { 'node-forge': require('node-forge') });
const protocolKey = /const PROTOCOL_KEY = '([^']+)'/.exec(util.source)?.[1];
assert.ok(protocolKey);
for (const input of ['test-pass', 'abcdefghabcdefgh', '测试用密码123']) {
  const cipher = createCipheriv('aes-128-ecb', Buffer.from(protocolKey), null);
  const expected = Buffer.concat([cipher.update(input, 'utf8'), cipher.final()]).toString('base64');
  assert.ok(
    util.exports.encryptPocketPassword(input) === expected,
    '密码协议与标准 AES-ECB 不一致',
  );
}
assert.ok(util.exports.validateRegistrationPassword('short', 'short'));
assert.ok(util.exports.validateRegistrationPassword('test-pass', 'different'));
assert.equal(util.exports.validateRegistrationPassword('test-pass', 'test-pass'), '');

const calls = [];
let response = { status: 200, success: true, content: {} };
const mockedSettings = { p48Token: 'existing-session' };
const storageMock = {
  __esModule: true,
  default: { getItem: async () => null, setItem: async () => {} },
};
const pocketToken = load('../src/utils/pocketToken.ts', {}).exports;
const roomCacheLogic = load('../src/utils/roomCacheLogic.ts', {}).exports;
const roomGate = load('../src/utils/roomGate.ts', {
  './roomCacheLogic': roomCacheLogic,
}).exports;
const pocketHeaders = load('../src/api/pocketHeaders.ts', {
  '../store': { useSettingsStore: { getState: () => ({ settings: mockedSettings }) } },
  '../utils/pocketToken': pocketToken,
  '@react-native-async-storage/async-storage': storageMock,
}).exports;
const codec = load('../src/services/pocketNim/codec.ts', {
  './types': load('../src/services/pocketNim/types.ts', {}).exports,
  '../../utils/html': load('../src/utils/html.ts', {}).exports,
  '../../utils/members': load('../src/utils/members.ts', {}).exports,
  '../../utils/runtimeLog': { logInfo: () => {}, logWarn: () => {}, logError: () => {} },
}).exports;
const api = load('../src/api/pocket48.ts', {
  '../store': { useSettingsStore: { getState: () => ({ settings: mockedSettings }) } },
  '../auth': { initWasm: async () => {}, generatePaAsync: async () => 'mock-signature' },
  '../utils/network': {
    xhrPost: async (url, body, headers) => {
      calls.push({ url, body, headers });
      return response;
    },
  },
  '../utils/data': { pickText: () => '' },
  '../utils/pocketToken': pocketToken,
  '../utils/roomGate': roomGate,
  './pocketHeaders': pocketHeaders,
  '../services/pocketNim/codec': codec,
  '@react-native-async-storage/async-storage': storageMock,
}).exports.pocketApi;
await api.loginSendSms('000000', '86');
assert.ok(calls[0].url.endsWith('/user/api/v2/sms/send_sms'));
assert.equal(calls[0].body.businessCode, 1);
assert.equal(calls[0].headers.token, undefined);
response = { status: 10001, success: false };
assert.equal((await api.loginByCode('000000', '1234', '86')).status, 10001);
assert.ok(calls[1].url.endsWith('/user/api/v2/login/app/app_login'));
assert.equal(calls[1].body.mobileCodeLogin.area, '86');
response = { status: 200, success: true, content: {} };
await api.registerByCode('000000', '1234', '86', 'mock-encrypted');
assert.ok(calls[2].url.endsWith('/user/api/v1/register/mobile'));
assert.equal(calls[2].body.mobilePwd, 'mock-encrypted');
await api.loginByPassword('000000', 'mock-encrypted');
assert.ok(calls[3].url.endsWith('/user/api/v2/login/app/app_login'));
assert.equal(calls[3].body.loginType, 'MOBILE_PWD');
assert.equal(calls[3].body.loginMobile?.mobile, '000000');
assert.equal(calls[3].headers.token, undefined);

// 塞纳河48 登录已合并：旧设置残留也统一按口袋48身份发送
response = { status: 200, success: true, content: {} };
mockedSettings.p48ClientProfile = 'seine48';
await api.loginSendSms('000000', '86');
const unifiedCall = calls[calls.length - 1];
const unifiedInfo = JSON.parse(unifiedCall.headers.appInfo);
assert.equal(unifiedInfo.appName, 'pocket48');
assert.equal(unifiedCall.headers['X-Custom-Device-Type'], undefined);
assert.ok(unifiedCall.headers['User-Agent'].startsWith('PocketFans201807/7.1.45_26102701'));

// 跨设备纯 token 遭遇 401005 token解析失败 时，自动带空 deviceId 重试并记住该 token
calls.length = 0;
mockedSettings.p48Token = 'cross-device-bare-token';
let crossAttempt = 0;
const origXhrPost = calls;
const apiWithFallback = load('../src/api/pocket48.ts', {
  '../store': { useSettingsStore: { getState: () => ({ settings: mockedSettings }) } },
  '../auth': { initWasm: async () => {}, generatePaAsync: async () => 'mock-signature' },
  '../utils/network': {
    xhrPost: async (url, body, headers) => {
      origXhrPost.push({ url, body, headers });
      crossAttempt += 1;
      if (crossAttempt === 1) return { status: 401005, success: false, message: 'token解析失败' };
      return { status: 200, success: true, content: { data: [63] } };
    },
  },
  '../utils/data': {},
  '../utils/pocketToken': pocketToken,
  '../utils/roomGate': roomGate,
  './pocketHeaders': pocketHeaders,
  '../services/pocketNim/codec': codec,
  '@react-native-async-storage/async-storage': storageMock,
}).exports.pocketApi;

const followed = await apiWithFallback.getFollowedIds();
assert.equal(followed.content.data[0], 63);
assert.equal(origXhrPost.length, 2);
assert.notEqual(JSON.parse(origXhrPost[0].headers.appInfo).deviceId, '');
assert.equal(JSON.parse(origXhrPost[1].headers.appInfo).deviceId, '');
assert.equal(JSON.parse(origXhrPost[1].headers.appInfo).IMEI, '');

// 后续同 token 请求直接跳过失败首包，1 次即发空 deviceId
await apiWithFallback.getUserRenameCount();
assert.equal(origXhrPost.length, 3);
assert.equal(JSON.parse(origXhrPost[2].headers.appInfo).deviceId, '');

// 验证码登录请求依然必须带上本机持久化非空 deviceId
await apiWithFallback.loginSendSms('000000', '86');
assert.notEqual(JSON.parse(origXhrPost[3].headers.appInfo).deviceId, '');

// 直播详情允许游客访问，但已登录观众不能丢失身份。
response = { status: 200, success: true, content: { roomId: '42' } };
for (const getDetail of [api.getLiveOne, api.getOpenLiveOne]) {
  const previous = mockedSettings.p48Token;
  await getDetail('42');
  assert.equal(calls.at(-1).headers.token, undefined, '后台详情查询不携带观看身份');
  await getDetail('42', true);
  assert.ok(calls.at(-1).headers.token === previous, '已登录观看需携带当前账号身份');
  mockedSettings.p48Token = '';
  await getDetail('42', true);
  assert.equal(calls.at(-1).headers.token, undefined);
  mockedSettings.p48Token = previous;
}

await api.getLiveChatroom('42');
assert.ok(calls.at(-1).headers.token === mockedSettings.p48Token, '进入直播间需关联当前账号');

const linkedUsers = [
  { userId: 'a', scoreSwitch: 1, score: 0 },
  { userId: 'b', scoreSwitch: 1, score: 5 },
];
response.content = { roomId: '42', multiMicUserInfoList: linkedUsers };
assert.equal((await api.getLiveChatroom('42'))?.micUsers?.length, 2);
response.content.pkInfo = { inMicrophonePkConnection: true, pkUserInfoList: [] };
assert.equal((await api.getLiveChatroom('42'))?.pkInfo?.users.length, 2);
response.content.multiMicUserInfoList = [
  { userId: 'a', scoreSwitch: 0, score: 99, teamNo: 1 },
  { userId: 'b', scoreSwitch: 1, score: 5, teamNo: 2 },
];
const sanitizedPk = (await api.getLiveChatroom('42'))?.pkInfo?.users;
assert.equal(sanitizedPk?.[0]?.pkValue, null, '回退连麦名单时必须按 scoreSwitch 清洗分数');
assert.equal(sanitizedPk?.[0]?.teamNo, undefined, '回退连麦名单时不得混入未清洗的 teamNo');
assert.equal(sanitizedPk?.[1]?.pkValue, 5);
response.content.multiMicUserInfoList = [];
assert.equal((await api.getLiveChatroom('42'))?.pkInfo?.active, true);
response.content.multiMicUserInfoList = linkedUsers;
response.content.pkInfo.inMicrophonePkConnection = 'false';
assert.equal((await api.getLiveChatroom('42'))?.pkInfo, undefined);

console.log('注册、密码协议和登录请求测试通过');
