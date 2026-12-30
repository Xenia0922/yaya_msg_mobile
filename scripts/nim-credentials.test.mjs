import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(join(root, 'src/services/pocketNim/credentials.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;

let token = 'MOCK_ACCOUNT_A';
let vaultAvailable = true;
let vaultEncryptFail = false;
const requests = [];
const warnLogs = [];
const checkTokensSeen = [];
const asyncStore = new Map();
const moduleObject = { exports: {} };
const imports = {
  '@react-native-async-storage/async-storage': {
    __esModule: true,
    default: {
      getItem: async (k) => asyncStore.get(k) ?? null,
      setItem: async (k, v) => {
        asyncStore.set(k, v);
      },
      removeItem: async (k) => {
        asyncStore.delete(k);
      },
    },
  },
  '../../native/SecureVault': {
    __esModule: true,
    get isSecureVaultAvailable() {
      return vaultAvailable;
    },
    encryptSecret: async (plain) => {
      if (!vaultAvailable || vaultEncryptFail) return null;
      return Buffer.from(plain, 'utf8').toString('base64');
    },
    decryptSecret: async (payload) => {
      if (!vaultAvailable) return null;
      try {
        return Buffer.from(payload, 'base64').toString('utf8');
      } catch {
        return null;
      }
    },
  },
  '../../api/pocket48': {
    __esModule: true,
    default: {
      getNimLoginInfo: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
      loginCheckToken: async (tok) => {
        checkTokensSeen.push(tok);
        return {
          content: {
            userInfo: {
              userId: `UID_${tok}`,
              baseUserInfo: { nickname: `NICK_${tok}` },
            },
          },
        };
      },
    },
  },
  '../../constants/identityFeatures': {
    ALLOW_CUSTOM_IDENTITY_ROLES: false,
    ALLOW_CUSTOM_SENDER_PROFILE: false,
    ALLOW_CUSTOM_TEAM_LOGO: false,
  },
  '../settings': { getSetting: async () => null },
  '../../store': { useSettingsStore: { getState: () => ({ settings: { p48Token: token } }) } },
  '../../utils/runtimeLog': {
    logInfo() {},
    logWarn(msg) {
      warnLogs.push(String(msg));
    },
  },
  './runtime': { normalizeCredentials: (value) => value, credentialsToProfile: (value) => value },
};
vm.runInNewContext(compiled, {
  module: moduleObject,
  exports: moduleObject.exports,
  require: (id) =>
    imports[id] ??
    (() => {
      throw new Error(`Unexpected import: ${id}`);
    })(),
  console: { log() {} },
});

const api = moduleObject.exports;
const old = api.loadNimCredentials();
token = 'MOCK_ACCOUNT_B';
const next = api.loadNimCredentials();
assert.equal(requests.length, 2, '切号后必须发起新请求');
requests[1].resolve({ accid: 'MOCK_USER_B', token: 'MOCK_CREDENTIAL_B' });
assert.equal((await next)?.accid, 'MOCK_USER_B');
requests[0].resolve({ accid: 'MOCK_USER_A', token: 'MOCK_CREDENTIAL_A' });
assert.equal(await old, null, '旧请求应作废');
assert.equal(api.peekNimCredentials()?.accid, 'MOCK_USER_B', '旧请求不能覆盖新缓存');

api.clearNimCredentials();
const beforeLogout = api.loadNimCredentials();
api.clearNimCredentials();
requests[2].resolve({ accid: 'MOCK_USER_B', token: 'MOCK_CREDENTIAL_B' });
assert.equal(await beforeLogout, null, '登出后的在途请求应作废');
assert.equal(api.peekNimCredentials(), null);
token = 'MOCK_ACCOUNT_C';
const profileRequest = api.loadSelfProfile();
requests[3].resolve({
  accid: 'MOCK_USER_C',
  token: 'MOCK_CREDENTIAL_C',
  userId: 'UID_MOCK_ACCOUNT_C',
  nickName: 'Mock',
  avatar: 'https://example.test/avatar',
});
const profileC = await profileRequest;
assert.equal(profileC?.accid, 'MOCK_USER_C', '切号后的首次自身资料请求应成功');
assert.equal(profileC?.nickName, 'NICK_MOCK_ACCOUNT_C', '自身资料应带上当前账号传入 token 的昵称');

// 连切 1 -> 2 -> 3 号时，selfProfileCache 绝不能跨账号命中
token = 'MOCK_ACCOUNT_D';
const profileDReq = api.loadSelfProfile();
requests[4].resolve({
  accid: 'MOCK_USER_D',
  token: 'MOCK_CREDENTIAL_D',
  userId: 'UID_MOCK_ACCOUNT_D',
  nickName: 'MockD',
  avatar: 'https://example.test/avatar-d',
});
const profileD = await profileDReq;
assert.equal(profileD?.accid, 'MOCK_USER_D');
assert.equal(profileD?.nickName, 'NICK_MOCK_ACCOUNT_D');
assert.deepEqual(checkTokensSeen, ['MOCK_ACCOUNT_C', 'MOCK_ACCOUNT_D']);

// 401004 非法授权失败时应记录带底层原因的告警，并在冷却窗口内去重
api.clearNimCredentials();
token = 'MOCK_EXPIRED_TOKEN';
const expiredReq1 = api.loadNimCredentials();
const authErr = Object.assign(new Error('非法授权 (401004)'), { apiStatus: 401004 });
requests[5].reject(authErr);
assert.equal(await expiredReq1, null);
assert.equal(warnLogs.length, 1, '首次拉取凭证失败应输出底层告警日志');
assert.match(warnLogs[0], /口袋登录凭证可能已失效/);
assert.match(warnLogs[0], /401004/);
const expiredReq2 = api.loadNimCredentials();
requests[6].reject(authErr);
assert.equal(await expiredReq2, null);
assert.equal(warnLogs.length, 1, '相同错误在冷却窗口内不应重复刷屏');

// 非 401 网络抖动时应回退本地同账号缓存的云信凭证，避免 QChat 报未取到凭证
api.clearNimCredentials();
token = 'MOCK_NETWORK_FLAKY_TOKEN';
const goodReq = api.loadNimCredentials();
requests[7].resolve({ accid: 'MOCK_USER_NET', token: 'MOCK_CRED_NET' });
assert.equal((await goodReq)?.accid, 'MOCK_USER_NET');
await new Promise((r) => setTimeout(r, 0));
const persistedRaw = asyncStore.get('yaya_nim_creds_cache_v1');
assert.ok(persistedRaw?.startsWith('v1:'), '持久化云信凭证必须使用 v1: 加密前缀');
assert.equal(
  persistedRaw.includes('MOCK_CRED_NET') || persistedRaw.includes('MOCK_USER_NET'),
  false,
  'AsyncStorage 中不得包含明文云信凭证',
);
// 模拟进程重启（仅内存清空，保留 AsyncStorage 持久化）
const freshMod = { exports: {} };
vm.runInNewContext(compiled, {
  module: freshMod,
  exports: freshMod.exports,
  require: (id) =>
    imports[id] ??
    (() => {
      throw new Error(`Unexpected import: ${id}`);
    })(),
  console: { log() {} },
});
const netErrReq = freshMod.exports.loadNimCredentials();
requests[8].reject(new Error('Network request failed'));
assert.equal((await netErrReq)?.accid, 'MOCK_USER_NET', '非 401 网络失败应回退同 token 持久化凭证');
// 若遇到 401 鉴权失效则立刻清空内存与持久化缓存并返回 null
const authAfterFallback = freshMod.exports.loadNimCredentials(true);
requests[9].reject(Object.assign(new Error('非法授权 (401004)'), { apiStatus: 401004 }));
assert.equal(await authAfterFallback, null, '401 失效必须清除持久化凭证并返回 null');
assert.equal(asyncStore.size, 0, '401 失效后持久化凭证必须已被清除');
assert.equal(freshMod.exports.peekNimCredentials(), null, '401 失效后内存凭证缓存必须已被清除');
const refetchAfterAuthErr = freshMod.exports.loadNimCredentials(false);
assert.equal(
  requests.length,
  11,
  '401 失效后 loadNimCredentials(false) 必须重新拉取而非命中旧内存缓存',
);
requests[10].reject(new Error('Network request failed'));
assert.equal(await refetchAfterAuthErr, null, '401 失效后重新拉取失败不得返回旧缓存凭证');
assert.equal(freshMod.exports.peekNimCredentials(), null, '401 失效后内存凭证缓存仍应为空');

// 旧版明文缓存条目必须被忽略并清理，防止明文残留
asyncStore.set(
  'yaya_nim_creds_cache_v1',
  JSON.stringify({ tokenFp: 'legacy', creds: { accid: 'LEGACY_USER', token: 'LEGACY_PWD' } }),
);
const legacyReq = freshMod.exports.loadNimCredentials(true);
requests[11].reject(new Error('Network request failed'));
assert.equal(await legacyReq, null, '旧版明文持久化缓存不得被信任');
assert.equal(asyncStore.size, 0, '发现旧版明文持久化缓存后必须立即清除');

// SecureVault 不可用或加密失败时必须拒绝明文回退
vaultEncryptFail = true;
token = 'MOCK_NO_VAULT_TOKEN';
const noVaultReq = freshMod.exports.loadNimCredentials(true);
requests[12].resolve({ accid: 'NO_VAULT_USER', token: 'NO_VAULT_PWD' });
assert.equal((await noVaultReq)?.accid, 'NO_VAULT_USER');
await new Promise((r) => setTimeout(r, 0));
assert.equal(asyncStore.size, 0, '加密失败时严禁将云信凭证以明文写入 AsyncStorage');
vaultEncryptFail = false;

console.log('  ✓ 云信凭证切号、登出隔离与弱网持久化兜底正确');
