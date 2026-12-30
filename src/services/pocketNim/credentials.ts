import pocketApi from '../../api/pocket48';
import { ALLOW_CUSTOM_SENDER_PROFILE } from '../../constants/identityFeatures';
import { decryptSecret, encryptSecret, isSecureVaultAvailable } from '../../native/SecureVault';
import { getSetting } from '../settings';
import { useSettingsStore } from '../../store';
import { logInfo, logWarn } from '../../utils/runtimeLog';
import { credentialsToProfile, normalizeCredentials } from './runtime';
import { NimCredentials, NimSelfProfile } from './types';

let cached: NimCredentials | null = null;
let inflight: Promise<NimCredentials | null> | null = null;
let inflightToken = '';
let generation = 0;

let cachedToken = '';
let lastLoadErrText = '';
let lastLoadErrLoggedAt = 0;
const LOAD_ERR_LOG_COOLDOWN_MS = 30_000;

let selfProfileCache: NimSelfProfile | null = null;
let selfProfileCacheToken = '';
let selfProfileCacheExpiresAt = 0;
let selfProfileInflight: Promise<NimSelfProfile | null> | null = null;
let selfProfileInflightToken = '';

const SELF_PROFILE_FALLBACK_TTL_MS = 60_000;
const PERSISTED_CREDS_STORAGE_KEY = 'yaya_nim_creds_cache_v1';
const PERSISTED_CREDS_ENC_PREFIX = 'v1:';

type AsyncStorageLike = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

function getAsyncStorage(): AsyncStorageLike | null {
  try {
    const mod = require('@react-native-async-storage/async-storage');
    const storage = mod?.default ?? mod;
    if (
      storage &&
      typeof storage.getItem === 'function' &&
      typeof storage.setItem === 'function' &&
      typeof storage.removeItem === 'function'
    ) {
      return storage as AsyncStorageLike;
    }
  } catch {
    // Graceful no-op in isolated unit-test sandboxes without AsyncStorage mock
  }
  return null;
}

function tokenFingerprint(token: string): string {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

async function readPersistedCredentials(tokenNow: string): Promise<NimCredentials | null> {
  if (!tokenNow) return null;
  const storage = getAsyncStorage();
  if (!storage) return null;
  try {
    const raw = await storage.getItem(PERSISTED_CREDS_STORAGE_KEY);
    if (!raw) return null;
    if (!raw.startsWith(PERSISTED_CREDS_ENC_PREFIX)) {
      removePersistedCredentials();
      return null;
    }
    if (!isSecureVaultAvailable) return null;
    const plain = await decryptSecret(raw.slice(PERSISTED_CREDS_ENC_PREFIX.length));
    if (plain == null || !plain) return null;
    const parsed = JSON.parse(plain) as { tokenFp?: string; creds?: NimCredentials } | null;
    if (!parsed || parsed.tokenFp !== tokenFingerprint(tokenNow) || !parsed.creds) return null;
    const { accid, token } = parsed.creds;
    if (!accid || !token) return null;
    return parsed.creds;
  } catch {
    return null;
  }
}

async function writePersistedCredentials(
  tokenNow: string,
  creds: NimCredentials,
  requestGeneration: number,
): Promise<void> {
  if (!tokenNow) return;
  const storage = getAsyncStorage();
  if (!storage) return;
  if (!isSecureVaultAvailable) {
    try {
      logWarn('[nim] 安全存储不可用，已拒绝明文缓存云信凭证', 'nim');
    } catch {}
    return;
  }
  try {
    const plain = JSON.stringify({ tokenFp: tokenFingerprint(tokenNow), creds });
    const enc = await encryptSecret(plain);
    if (enc == null) {
      try {
        logWarn('[nim] 安全存储加密失败，已拒绝明文缓存云信凭证', 'nim');
      } catch {}
      return;
    }
    if (requestGeneration !== generation || tokenNow !== currentPocketToken()) return;
    await storage.setItem(PERSISTED_CREDS_STORAGE_KEY, `${PERSISTED_CREDS_ENC_PREFIX}${enc}`);
  } catch {}
}

function removePersistedCredentials(): void {
  const storage = getAsyncStorage();
  if (!storage) return;
  void storage.removeItem(PERSISTED_CREDS_STORAGE_KEY).catch(() => {});
}

const normalizePocketTokenFn: (raw: unknown) => string = (() => {
  try {
    const mod = require('../../utils/pocketToken');
    if (typeof mod?.normalizePocketToken === 'function') {
      return mod.normalizePocketToken as (raw: unknown) => string;
    }
  } catch {
    // Graceful fallback in isolated unit-test sandboxes without ../../utils/pocketToken mock
  }
  return (raw: unknown) => String(raw || '').trim();
})();

function isAuthFailureError(err: unknown): boolean {
  const rec = (err && typeof err === 'object' ? err : null) as Record<string, any> | null;
  const status = Number(rec?.apiStatus ?? rec?.status ?? NaN);
  if (status === 401 || (status >= 401000 && status <= 401999)) return true;
  const text = String(rec?.message ?? err ?? '');
  if (!text) return false;
  if (/token/i.test(text) && /(解析|parse|invalid|expired|失效|过期|无效)/i.test(text)) {
    return true;
  }
  if (/(非法授权|未授权|unauthorized)|\b4010\d{2}\b/i.test(text)) return true;
  return /登录.*(失效|过期|无效)|login.*(expired|invalid|required)|401|未登录|请先登录/i.test(text);
}

function currentPocketToken(): string {
  try {
    return normalizePocketTokenFn(useSettingsStore.getState().settings.p48Token);
  } catch {
    return '';
  }
}

export function peekNimCredentials(): NimCredentials | null {
  return cachedToken === currentPocketToken() ? cached : null;
}

function invalidateChangedAccount(tokenNow: string): void {
  if (
    (cached && cachedToken !== tokenNow) ||
    (inflight && inflightToken !== tokenNow) ||
    (selfProfileCache && selfProfileCacheToken !== tokenNow) ||
    (selfProfileInflight && selfProfileInflightToken !== tokenNow)
  ) {
    logInfo('[nim] 检测到口袋 token 变化，云信凭证缓存作废并重取', 'nim');
    clearNimCredentials();
  }
}

function recordLoadCredentialError(err: unknown): void {
  const detail = String(
    err instanceof Error ? err.message : (err as Record<string, unknown>)?.message || err || '',
  ).trim();
  if (!detail) return;
  const now = Date.now();
  if (detail === lastLoadErrText && now - lastLoadErrLoggedAt < LOAD_ERR_LOG_COOLDOWN_MS) {
    return;
  }
  lastLoadErrText = detail;
  lastLoadErrLoggedAt = now;
  const tag = isAuthFailureError(err) ? '口袋登录凭证可能已失效' : '网络或接口异常';
  try {
    logWarn(`[nim] 拉取云信登录凭证失败（${tag}）：${detail}`, 'nim');
  } catch {}
}

export async function loadNimCredentials(force = false): Promise<NimCredentials | null> {
  const tokenNow = currentPocketToken();
  invalidateChangedAccount(tokenNow);
  if (!force && cached) return cached;
  if (!force && inflight) return inflight;
  const requestGeneration = generation;
  const requestRef: { current: Promise<NimCredentials | null> | null } = { current: null };
  const request = (async () => {
    try {
      const res = await pocketApi.getNimLoginInfo();
      if (requestGeneration !== generation || tokenNow !== currentPocketToken()) return null;
      const creds = normalizeCredentials(res);

      try {
        const content = (res && (res.content || res.data)) || {};
        // eslint-disable-next-line no-console
        console.log(
          '[nim] userinfo keys =',
          Object.keys(content).join(','),
          '| status =',
          (res && (res.status ?? res.code)) ?? '-',
        );
        // eslint-disable-next-line no-console
        console.log('[nim] creds valid =', Boolean(creds));
      } catch {}
      if (creds) {
        cached = creds;
        cachedToken = tokenNow;
        lastLoadErrText = '';
        lastLoadErrLoggedAt = 0;
        void writePersistedCredentials(tokenNow, creds, requestGeneration);
      } else {
        recordLoadCredentialError('接口返回中缺少 accid 或 token');
      }
      return creds;
    } catch (err) {
      if (requestGeneration === generation && tokenNow === currentPocketToken()) {
        if (isAuthFailureError(err)) {
          cached = null;
          cachedToken = '';
          selfProfileCache = null;
          selfProfileCacheToken = '';
          selfProfileCacheExpiresAt = 0;
          removePersistedCredentials();
          recordLoadCredentialError(err);
          return null;
        }
        // 非 401 的临时网络波动/超时，优先回退同口袋 token 下的持久化云信凭证，避免 QChat 断连吞消息
        const persisted = await readPersistedCredentials(tokenNow);
        if (persisted && requestGeneration === generation && tokenNow === currentPocketToken()) {
          cached = persisted;
          cachedToken = tokenNow;
          logInfo('[nim] 拉取云信凭证网络异常，已回退本地同账号缓存凭证维持 QChat 连接', 'nim');
          return persisted;
        }
        recordLoadCredentialError(err);
      }
      return null;
    } finally {
      if (inflight === requestRef.current) {
        inflight = null;
        inflightToken = '';
      }
    }
  })();
  requestRef.current = request;
  inflight = request;
  inflightToken = tokenNow;
  return request;
}

function absFrame(a: string): string {
  const v = String(a || '').trim();
  if (!v) return '';
  if (/^(https?:)?\/\//i.test(v)) return v.startsWith('//') ? `https:${v}` : v;
  if (v.startsWith('avatar/') || v.startsWith('mediasource/') || v.startsWith('backstage'))
    return `https://source1.48.cn/${v}`;
  return `https://source.48.cn${v.startsWith('/') ? v : `/${v}`}`;
}

function absAvatar(a: string): string {
  const v = String(a || '').trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  return `https://source.48.cn${v.startsWith('/') ? v : `/${v}`}`;
}

export async function loadSelfProfile(force = false): Promise<NimSelfProfile | null> {
  invalidateChangedAccount(currentPocketToken());
  const requestGeneration = generation;
  const requestToken = currentPocketToken();
  const resolvedProfile = await resolveSelfProfile(force);
  const profile = resolvedProfile ? { ...resolvedProfile } : null;
  if (!profile || requestGeneration !== generation || requestToken !== currentPocketToken())
    return null;

  if (!ALLOW_CUSTOM_SENDER_PROFILE) {
    return applySenderDecorations(profile, requestGeneration, requestToken);
  }

  try {
    const [nick, avatar, level, roleId, sessionRole, vip] = await Promise.all([
      getSetting('yaya_send_nickname'),
      getSetting('yaya_send_avatar'),
      getSetting('yaya_send_level'),
      getSetting('yaya_send_roleid'),
      getSetting('yaya_send_session_role'),
      getSetting('yaya_send_vip'),
    ]);
    if (requestGeneration !== generation || requestToken !== currentPocketToken()) return null;
    if (nick && nick.trim()) profile.nickName = nick.trim();
    if (avatar && avatar.trim()) profile.avatar = absAvatar(avatar.trim());
    if (level && level.trim() && Number.isFinite(Number(level))) profile.level = Number(level);
    if (roleId && roleId.trim() && Number.isFinite(Number(roleId))) profile.roleId = Number(roleId);
    if (sessionRole && sessionRole.trim() && Number.isFinite(Number(sessionRole))) {
      profile.sessionRole = Math.trunc(Number(sessionRole));
    }
    if (vip === 'on') profile.vip = true;
    else if (vip === 'off') profile.vip = false;
  } catch {}
  return applySenderDecorations(profile, requestGeneration, requestToken);
}

async function applySenderDecorations(
  profile: NimSelfProfile,
  requestGeneration: number,
  requestToken: string,
): Promise<NimSelfProfile | null> {
  try {
    const [pfUrl, badge] = await Promise.all([
      getSetting('yaya_send_pfurl'),
      getSetting('yaya_send_badge'),
    ]);
    if (requestGeneration !== generation || requestToken !== currentPocketToken()) return null;
    if (pfUrl && pfUrl.trim()) profile.pfUrl = absFrame(pfUrl.trim());
    if (badge && badge.trim()) {
      profile.badge = badge
        .split(',')
        .map((item: string) => absFrame(item.trim()))
        .filter(Boolean);
    }
  } catch {}
  return profile;
}

async function resolveSelfProfile(force: boolean): Promise<NimSelfProfile | null> {
  const requestGeneration = generation;
  const requestToken = currentPocketToken();
  const base = await loadNimCredentials(force).then((c) => (c ? credentialsToProfile(c) : null));
  if (requestGeneration !== generation || requestToken !== currentPocketToken()) return null;
  if (!base) return null;
  if (
    !force &&
    selfProfileCache &&
    selfProfileCacheToken === requestToken &&
    (selfProfileCacheExpiresAt === 0 || Date.now() < selfProfileCacheExpiresAt)
  ) {
    return selfProfileCache;
  }
  if (force || !selfProfileInflight || selfProfileInflightToken !== requestToken) {
    const requestRef: { current: Promise<NimSelfProfile | null> | null } = { current: null };
    const request = (async () => {
      try {
        const res = await pocketApi.loginCheckToken(requestToken || undefined);
        if (requestGeneration !== generation || requestToken !== currentPocketToken()) return null;
        const content = (res && (res.content || res.data)) || {};
        const u = (content.userInfo || content.user || content) as Record<string, any>;
        if (u && typeof u === 'object') {
          const baseInfo = (u.baseUserInfo || {}) as Record<string, unknown>;
          const nick = String(baseInfo.nickname || u.nickName || u.nickname || '').trim();
          if (nick) base.nickName = nick;
          const rawAvatar = baseInfo.avatar || u.avatar;
          if (rawAvatar) base.avatar = absAvatar(String(rawAvatar));

          base.level = Number(u.level) || 0;
          base.roleId = Number(u.roleId) || 0;
          base.vip = u.vip === true || u.vip === 1;
          base.pfUrl = String(u.pfUrl || '');
          base.teamLogo = String(u.teamLogo || '');
          const badge = Array.isArray(u.badge) && u.badge.length ? u.badge : u.seineBadge;
          if (Array.isArray(badge)) base.badge = badge;
        }
        if (requestGeneration === generation && requestToken === currentPocketToken()) {
          selfProfileCache = base;
          selfProfileCacheToken = requestToken;
          selfProfileCacheExpiresAt = 0;
        }
        return base;
      } catch (err) {
        if (requestGeneration !== generation || requestToken !== currentPocketToken()) return null;
        if (!isAuthFailureError(err)) {
          selfProfileCache = base;
          selfProfileCacheToken = requestToken;
          selfProfileCacheExpiresAt = Date.now() + SELF_PROFILE_FALLBACK_TTL_MS;
        }
        return base;
      } finally {
        if (selfProfileInflight === requestRef.current) {
          selfProfileInflight = null;
          selfProfileInflightToken = '';
        }
      }
    })();
    requestRef.current = request;
    selfProfileInflight = request;
    selfProfileInflightToken = requestToken;
    return request;
  }
  return selfProfileInflight;
}

export function clearNimCredentials(): void {
  generation += 1;
  cached = null;
  cachedToken = '';
  lastLoadErrText = '';
  lastLoadErrLoggedAt = 0;
  selfProfileCache = null;
  selfProfileCacheToken = '';
  selfProfileCacheExpiresAt = 0;
  selfProfileInflight = null;
  selfProfileInflightToken = '';
  inflight = null;
  inflightToken = '';
  removePersistedCredentials();
}
