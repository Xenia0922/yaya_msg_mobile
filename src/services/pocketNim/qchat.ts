import pocketApi from '../../api/pocket48';
import { ALLOW_VIP_STICKERS } from '../../constants/identityFeatures';
import {
  isPocketNimQChatAvailable,
  qchatConnect,
  qchatDisconnect,
  qchatGetHistoryMessages,
  qchatGetRTCChannelOnlineMembers,
  qchatSend,
  qchatSendCustom,
  qchatStatus,
  qchatSubscribe,
  qchatSubscribeBatch,
  onQChatMessage,
  onQChatNimStatus,
  onQChatStatus,
  type QChatNativeMessage,
  type QChatRtcOnlineMember,
} from '../../native/PocketNimQChat';

export type { QChatRtcOnlineMember };
import { loadNimCredentials, loadSelfProfile, peekNimCredentials } from './credentials';
import { logInfo, logWarn } from '../../utils/runtimeLog';
import { NimModule } from './types';
import type { NimSelfProfile } from './types';

export interface RoomMessageTarget {
  serverId: string | number;
  channelId: string | number;

  channelRole?: number;

  bubbleId?: string;
}

let qchatNativeLogins = new Map<string, Promise<void>>();
let qchatLastRequestedAccid = '';

let qchatLiveState = 'idle';
let qchatStatusWatched = false;

let observeRefCount = 0;

let observeRefGeneration = -1;

const pendingSubscribeServerIds = new Set<string>();

const subscribedInSession = new Set<string>();

let flushPendingPromise: Promise<boolean> | null = null;

async function flushPendingSubscriptions(): Promise<boolean> {
  if (!isPocketNimQChatAvailable() || pendingSubscribeServerIds.size === 0) return false;
  if (flushPendingPromise) {
    await flushPendingPromise;
  }
  const toSend = Array.from(pendingSubscribeServerIds).filter(
    (sid) => !subscribedInSession.has(sid),
  );
  if (!toSend.length) return true;
  const gen = qchatGeneration;
  const run = qchatSubscribeBatch(toSend).then((ok) => {
    if (ok && gen === qchatGeneration && qchatLiveState === 'connected') {
      for (const sid of toSend) subscribedInSession.add(sid);
    }
    return ok;
  });
  flushPendingPromise = run;
  try {
    return await run;
  } finally {
    if (flushPendingPromise === run) flushPendingPromise = null;
  }
}

function maskAccid(accid: string): string {
  const s = String(accid || '');
  if (!s) return '';
  return s.length <= 4 ? '****' : `***${s.slice(-4)}`;
}

let qchatGeneration = 0;
const generationAbortCallbacks = new Set<() => void>();

function notifyGenerationChanged(): void {
  generationAbortCallbacks.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

function safeQChatDisconnect(): void {
  try {
    void Promise.resolve(qchatDisconnect()).catch(() => {});
  } catch {}
}

function getCurrentPocketToken(): string | null {
  try {
    const storeMod = require('../../store');
    if (typeof storeMod?.useSettingsStore?.getState !== 'function') return null;
    const raw = storeMod.useSettingsStore.getState()?.settings?.p48Token;
    return String(raw ?? '').trim();
  } catch {
    return null;
  }
}

function isPocketSessionLoggedOut(): boolean {
  const token = getCurrentPocketToken();
  return token !== null && token === '';
}

function isStaleLoginState(generation: number): boolean {
  return generation !== qchatGeneration || isPocketSessionLoggedOut();
}

let qchatLoginCooldownUntil = 0;
let lastConnectError = '';
const QCHAT_LOGIN_COOLDOWN_MS = 10_000;
const QCHAT_LOGIN_TIMEOUT_MS = 22_000;

export interface EnsureQChatConnectionOptions {
  requireNim?: boolean;
}

export function getLastQChatConnectError(): string {
  return lastConnectError;
}

export function isQChatConnected(): boolean {
  return qchatLiveState === 'connected';
}

const qchatConnectListeners = new Set<() => void>();

export function onQChatConnected(listener: () => void): () => void {
  qchatConnectListeners.add(listener);
  return () => {
    qchatConnectListeners.delete(listener);
  };
}

function isQChatCancellation(error: unknown): boolean {
  const message = String((error as any)?.message || error || '');
  return /已断开|E_CANCELLED|取消|cancel/i.test(message);
}

function isQChatTransientSocketAbort(error: unknown): boolean {
  const message = String((error as any)?.message || error || '');
  return /Software caused connection abort|Connection reset by peer|Broken pipe|ECONNABORTED|ECONNRESET|EPIPE|Socket closed|Connection closed/i.test(
    message,
  );
}

function watchQChatStatus(): void {
  if (qchatStatusWatched) return;
  qchatStatusWatched = true;
  try {
    onQChatStatus((status) => {
      const nextState = status.state || 'idle';
      const prevState = qchatLiveState;
      qchatLiveState = nextState;
      if (qchatLiveState === 'disconnected' || qchatLiveState === 'error') {
        subscribedInSession.clear();
      } else if (nextState === 'connected') {
        subscribedInSession.clear();
        if (pendingSubscribeServerIds.size > 0) {
          void flushPendingSubscriptions();
        }
        if (prevState !== 'connected') {
          qchatConnectListeners.forEach((fn) => {
            try {
              fn();
            } catch {}
          });
        }
      }
    });
  } catch {}
}

export function resetQChatSession(reason = ''): void {
  qchatGeneration += 1;
  notifyGenerationChanged();
  qchatLastRequestedAccid = '';
  qchatLiveState = 'idle';
  qchatNativeLogins = new Map();

  qchatLoginCooldownUntil = 0;
  lastConnectError = '';

  observeRefCount = 0;
  observeRefGeneration = qchatGeneration;
  pendingSubscribeServerIds.clear();
  subscribedInSession.clear();
  flushPendingPromise = null;
  qchatKeepAliveOwners.clear();
  safeQChatDisconnect();
  logInfo(`[nim] qchat session reset${reason ? ` (${reason})` : ''}`, 'nim');
}

const qchatKeepAliveOwners = new Set<string>();

export function acquireQChatKeepAlive(owner: string): () => void {
  const key = String(owner || '').trim();
  if (key) qchatKeepAliveOwners.add(key);
  return () => {
    if (key) qchatKeepAliveOwners.delete(key);
  };
}

export function releaseQChatKeepAlive(owner: string): void {
  const key = String(owner || '').trim();
  if (key) qchatKeepAliveOwners.delete(key);
}

export async function ensureQChatNimConnected(
  options?: EnsureQChatConnectionOptions,
): Promise<boolean> {
  if (!isPocketNimQChatAvailable()) return false;
  const requireNim = options?.requireNim !== false;
  try {
    const st0 = await qchatStatus();
    if (st0.nimConnected) return true;
  } catch {}
  const ok = await ensureGlobalQChatConnection(true, { requireNim });
  try {
    const st = await qchatStatus();
    return requireNim ? !!st.nimConnected : !!st.nimConnected || !!st.connected;
  } catch {
    return ok;
  }
}

async function waitForNativeNimReady(
  timeoutMs = 5_000,
  abortOnTerminal = false,
  expectedGeneration?: number,
): Promise<boolean> {
  if (!isPocketNimQChatAvailable()) return false;
  if (expectedGeneration !== undefined && qchatGeneration !== expectedGeneration) return false;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let off: (() => void) | null = null;
    const isStale = () =>
      expectedGeneration !== undefined && qchatGeneration !== expectedGeneration;
    const onGenAbort = () => {
      if (isStale()) finish(false);
    };
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pollTimer) clearInterval(pollTimer);
      if (off) off();
      generationAbortCallbacks.delete(onGenAbort);
      resolve(ok);
    };
    const checkStatus = () => {
      if (isStale()) {
        finish(false);
        return;
      }
      void qchatStatus()
        .then((st) => {
          if (isStale()) {
            finish(false);
            return;
          }
          if (st.nimConnected) finish(true);
          else if (abortOnTerminal && (st.nimState === 'disconnected' || st.nimState === 'error')) {
            finish(false);
          }
        })
        .catch(() => {});
    };
    if (expectedGeneration !== undefined) {
      generationAbortCallbacks.add(onGenAbort);
    }
    try {
      if (typeof onQChatNimStatus === 'function') {
        off = onQChatNimStatus((st) => {
          if (isStale()) {
            finish(false);
            return;
          }
          if (st.state === 'connected') finish(true);
          else if (abortOnTerminal && (st.state === 'disconnected' || st.state === 'error')) {
            finish(false);
          }
        });
      }
    } catch {}
    timer = setTimeout(() => finish(false), timeoutMs);
    pollTimer = setInterval(checkStatus, 250);
    checkStatus();
  });
}

async function waitForNativeQChatReady(
  timeoutMs = 5_000,
  expectedGeneration?: number,
): Promise<boolean> {
  if (!isPocketNimQChatAvailable()) return false;
  if (expectedGeneration !== undefined && qchatGeneration !== expectedGeneration) return false;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let off: (() => void) | null = null;
    const isStale = () =>
      expectedGeneration !== undefined && qchatGeneration !== expectedGeneration;
    const onGenAbort = () => {
      if (isStale()) finish(false);
    };
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (off) off();
      generationAbortCallbacks.delete(onGenAbort);
      resolve(ok);
    };
    if (expectedGeneration !== undefined) {
      generationAbortCallbacks.add(onGenAbort);
    }
    try {
      off = onQChatStatus((st) => {
        if (isStale()) {
          finish(false);
          return;
        }
        if (st.state === 'connected') finish(true);
        else if (st.state === 'disconnected' || st.state === 'error') finish(false);
      });
    } catch {}
    timer = setTimeout(() => finish(false), timeoutMs);
    void qchatStatus()
      .then((st) => {
        if (isStale()) {
          finish(false);
          return;
        }
        if (st.connected) finish(true);
        else if (st.state === 'disconnected' || st.state === 'error') finish(false);
      })
      .catch(() => {});
  });
}

async function ensureQChatNativeLogin(
  force = false,
  bypassCooldown = false,
  requireNim = false,
): Promise<void> {
  let activeGen = qchatGeneration;
  watchQChatStatus();
  const creds = await loadNimCredentials();
  if (isStaleLoginState(activeGen)) {
    throw new Error('QChat 登录已取消');
  }
  if (!creds) {
    const errMsg = '未取到云信登录凭证，请重新登录口袋48账号';
    if (activeGen === qchatGeneration) {
      lastConnectError = errMsg;
    }
    throw new Error(errMsg);
  }

  if (qchatLastRequestedAccid && qchatLastRequestedAccid !== creds.accid) {
    logInfo(
      `[nim] 检测到云信账号切换 (${maskAccid(qchatLastRequestedAccid)} -> ${maskAccid(creds.accid)})，清理旧连接`,
      'nim',
    );
    qchatGeneration += 1;
    activeGen = qchatGeneration;
    notifyGenerationChanged();
    qchatNativeLogins = new Map();
    qchatLiveState = 'idle';
    qchatLoginCooldownUntil = 0;
    lastConnectError = '';
    subscribedInSession.clear();
    safeQChatDisconnect();
  }

  if (!force) {
    const existing = qchatNativeLogins.get(creds.accid);
    if (existing) {
      if (!requireNim) return existing;
      try {
        await existing;
      } catch (existingErr) {
        if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
        const afterErrSt = await qchatStatus().catch(() => null);
        if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
        if (afterErrSt?.nimConnected) {
          lastConnectError = '';
          return;
        }
        throw existingErr;
      }
      if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
      const afterExistingSt = await qchatStatus().catch(() => null);
      if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
      if (afterExistingSt?.nimConnected) {
        lastConnectError = '';
        return;
      }
      if (
        afterExistingSt &&
        (afterExistingSt.nimState === 'connecting' || afterExistingSt.nimState === 'reconnecting')
      ) {
        const waited = await waitForNativeNimReady(4_000, true, activeGen);
        if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
        if (waited) {
          const confirmSt = await qchatStatus().catch(() => null);
          if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
          if (confirmSt?.nimConnected) {
            lastConnectError = '';
            return;
          }
        }
      }
    }

    // 每次复用前以原生实际会话为准，避免 JS qchatLiveState 滞后或遗留「连接已断开」误判。
    const nativeSt = await qchatStatus().catch(() => null);
    if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
    if (nativeSt && qchatLastRequestedAccid === creds.accid) {
      const isReady = requireNim ? !!nativeSt.nimConnected : !!nativeSt.connected;
      if (isReady) {
        if (nativeSt.connected) qchatLiveState = 'connected';
        qchatLoginCooldownUntil = 0;
        lastConnectError = '';
        return;
      }
      if (requireNim) {
        if (nativeSt.nimState === 'connecting' || nativeSt.nimState === 'reconnecting') {
          const waited = await waitForNativeNimReady(3_000, true, activeGen);
          if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
          if (waited) {
            const confirmSt = await qchatStatus().catch(() => null);
            if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
            if (confirmSt?.nimConnected) {
              if (confirmSt.connected) qchatLiveState = 'connected';
              qchatLoginCooldownUntil = 0;
              lastConnectError = '';
              return;
            }
          }
        }
        if (nativeSt.connected && !nativeSt.nimConnected) {
          logWarn(
            `[nim] QChat 已连接但 NIM 自定义通知连接未就绪 (nimState=${nativeSt.nimState})，尝试唤醒/重连`,
            'nim',
          );
        }
      } else if (nativeSt.state === 'connecting' || nativeSt.state === 'reconnecting') {
        const waited = await waitForNativeQChatReady(5_000, activeGen);
        if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
        if (waited) {
          const confirmSt = await qchatStatus().catch(() => null);
          if (isStaleLoginState(activeGen)) throw new Error('QChat 登录已取消');
          if (confirmSt?.connected) {
            qchatLiveState = 'connected';
            qchatLoginCooldownUntil = 0;
            lastConnectError = '';
            return;
          }
        }
      }
    }
  }

  if (isStaleLoginState(activeGen)) {
    throw new Error('QChat 登录已取消');
  }

  if (!force && !bypassCooldown && Date.now() < qchatLoginCooldownUntil) {
    throw new Error('QChat 登录冷却中');
  }

  if (force) {
    qchatGeneration += 1;
    activeGen = qchatGeneration;
    notifyGenerationChanged();
    qchatLiveState = 'idle';
    subscribedInSession.clear();
    qchatNativeLogins.delete(creds.accid);
    safeQChatDisconnect();
  } else {
    const existing = qchatNativeLogins.get(creds.accid);
    if (existing && !requireNim) return existing;
  }

  const generation = activeGen;
  const isPostConnectStale = () => {
    const latestCreds = peekNimCredentials();
    return (
      generation !== qchatGeneration ||
      isPocketSessionLoggedOut() ||
      !latestCreds ||
      latestCreds.accid !== creds.accid
    );
  };
  qchatLastRequestedAccid = creds.accid;
  const task: Promise<void> = (async () => {
    if (isPostConnectStale()) {
      logInfo(
        '[nim] native qchat connect aborted before start (session reset or account change)',
        'nim',
      );
      throw new Error('QChat 登录已取消');
    }

    logInfo(`[nim] native qchat connect account = ${maskAccid(creds.accid)}`, 'nim');

    let timeout: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        qchatConnect(pocketImAppKeyCompat(), creds.accid, creds.token),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('QChat 登录超时')), QCHAT_LOGIN_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      if (isQChatCancellation(err)) throw err;
      if (generation !== qchatGeneration) {
        throw new Error('QChat 登录已取消');
      }
      const postErrSt = await qchatStatus().catch(() => null);
      if (isStaleLoginState(generation)) {
        safeQChatDisconnect();
        throw new Error('QChat 登录已取消');
      }
      if (requireNim && postErrSt?.nimConnected) {
        logWarn(
          `[nim] QChat 建连异常但 NIM 主链已就绪，保留连接：${String((err as any)?.message || err)}`,
          'nim',
        );
        if (postErrSt.connected) qchatLiveState = 'connected';
        lastConnectError = '';
        return;
      }
      if (!requireNim || (!postErrSt?.connected && !postErrSt?.nimConnected)) {
        safeQChatDisconnect();
      }
      throw err;
    } finally {
      if (timeout) clearTimeout(timeout);
    }

    if (isPostConnectStale()) {
      logInfo(
        '[nim] native qchat connect finished after session reset or account change → discard',
        'nim',
      );
      safeQChatDisconnect();
      throw new Error('QChat 登录已取消');
    }

    if (requireNim) {
      let postOkSt = await qchatStatus().catch(() => null);
      if (isPostConnectStale()) {
        safeQChatDisconnect();
        throw new Error('QChat 登录已取消');
      }
      if (!postOkSt?.nimConnected) {
        await waitForNativeNimReady(8_000, false, generation);
        if (isPostConnectStale()) {
          safeQChatDisconnect();
          throw new Error('QChat 登录已取消');
        }
        postOkSt = await qchatStatus().catch(() => null);
        if (isPostConnectStale()) {
          safeQChatDisconnect();
          throw new Error('QChat 登录已取消');
        }
      }
      if (!postOkSt?.nimConnected) {
        if (postOkSt?.connected && generation === qchatGeneration) qchatLiveState = 'connected';
        const stateDetail = postOkSt?.nimState
          ? `nimState=${postOkSt.nimState}, qchatState=${postOkSt.state}`
          : '未取到原生状态';
        throw new Error(`NIM 自定义通知连接未就绪（${stateDetail}）`);
      }
      if (postOkSt.connected) qchatLiveState = 'connected';
      lastConnectError = '';
      logInfo('[nim] native NIM custom notification CONNECTED', 'nim');
      return;
    }

    qchatLiveState = 'connected';
    lastConnectError = '';
    logInfo('[nim] native qchat CONNECTED', 'nim');
  })();
  qchatNativeLogins.set(creds.accid, task);
  try {
    await task;
    if (generation === qchatGeneration) {
      qchatLoginCooldownUntil = 0;
    }
  } catch (e) {
    if (generation !== qchatGeneration) {
      throw new Error('QChat 登录已取消');
    }
    if (!isQChatCancellation(e)) {
      const msg = String((e as any)?.message || e || '').trim();
      if (msg && !(msg === 'QChat 登录冷却中' && lastConnectError)) {
        lastConnectError = msg;
      }
      qchatLoginCooldownUntil = Date.now() + QCHAT_LOGIN_COOLDOWN_MS;
    }
    throw e;
  } finally {
    if (qchatNativeLogins.get(creds.accid) === task) {
      qchatNativeLogins.delete(creds.accid);
    }
  }
  return task;
}

export async function ensureGlobalQChatConnection(
  bypassCooldownOrOptions: boolean | EnsureQChatConnectionOptions = false,
  maybeOptions?: EnsureQChatConnectionOptions,
): Promise<boolean> {
  if (!isPocketNimQChatAvailable()) return false;
  const optsFirst = typeof bypassCooldownOrOptions === 'object' && bypassCooldownOrOptions !== null;
  const options = optsFirst ? bypassCooldownOrOptions : maybeOptions;
  const bypassCooldown = optsFirst ? true : Boolean(bypassCooldownOrOptions);
  const requireNim = options?.requireNim === true;
  try {
    await ensureQChatNativeLogin(false, bypassCooldown, requireNim);
    if (pendingSubscribeServerIds.size > 0 && (!requireNim || qchatLiveState === 'connected')) {
      await flushPendingSubscriptions();
    }
    return true;
  } catch (e) {
    if (!isQChatCancellation(e)) {
      const msg = String((e as any)?.message || e || '').trim();
      if (msg && !(msg === 'QChat 登录冷却中' && lastConnectError)) {
        lastConnectError = msg;
      }
      const detail = msg || lastConnectError;
      if (isQChatTransientSocketAbort(detail) || msg === 'QChat 登录冷却中') {
        logInfo(`[qchat] 全局常驻连接待重试：${detail}`, 'nim');
      } else {
        logWarn(`[qchat] 全局常驻连接待重试：${detail}`, 'nim');
      }
    }
    return false;
  }
}

export function pauseQChatSession(reason = '切到后台'): void {
  if (qchatKeepAliveOwners.size > 0) {
    logInfo(
      `[nim] qchat pause skipped (${reason}) -> keepAlive=${Array.from(qchatKeepAliveOwners).join(',')}`,
      'nim',
    );
    return;
  }
  qchatGeneration += 1;
  notifyGenerationChanged();
  qchatLastRequestedAccid = '';
  qchatLiveState = 'idle';
  qchatNativeLogins = new Map();
  subscribedInSession.clear();
  if (isPocketNimQChatAvailable()) {
    safeQChatDisconnect();
  }
  if (reason) logInfo(`[nim] qchat pause (${reason})`, 'nim');
}

function pocketImAppKeyCompat(): string {
  return '632feff1f4c838541ab75195d1ceb3fa';
}

export function buildChannelExt(target: RoomMessageTarget, self: NimSelfProfile): string {
  return JSON.stringify({
    module: NimModule.QCHAT,
    channelRole: Math.trunc(Number(target.channelRole ?? 0)) || 0,
    user: {
      userId: self.userId,
      nickName: self.nickName,
      teamLogo: self.teamLogo || '',
      isStar: self.isStar === true,
      avatar: self.avatar,
      level: self.level ?? 0,
      roleId: self.roleId ?? 0,
      vip: self.vip === true,
      pfUrl: self.pfUrl || '',
      badge: Array.isArray(self.badge) ? self.badge : [],
    },
    bubbleId: String(target.bubbleId || '0'),
  });
}

export interface RoomReplyInfo {
  replyMessageId: string;

  replyName: string;

  replyText: string;
}

export interface RoomSticker {
  sourceName: string;
  sourcePath: string;
  width: number;
  height: number;
  vip: boolean;
}

async function runQChatSendWithRetry<T>(
  actionLabel: string,
  performSend: () => Promise<T>,
): Promise<T> {
  try {
    await ensureQChatNativeLogin(false, true);
  } catch (loginError: any) {
    const msg = String(loginError?.message || loginError || '');
    if (/未取到云信登录凭证|当前设备不支持|不支持原生|消息内容不能为空/.test(msg)) {
      throw loginError;
    }
    logWarn(`[nim] qchat ${actionLabel}前建连受阻，强制重连一次：${msg}`, 'nim');
    await ensureQChatNativeLogin(true, true);
  }

  try {
    return await performSend();
  } catch (error: any) {
    const detail = String(error?.message || error || '');
    if (/[（(](?:403|404|414|416)(?:[）)：:]|\b)/.test(detail)) {
      throw error;
    }
    logWarn(`[nim] qchat ${actionLabel}失败，重连后重试：${detail}`, 'nim');
    await ensureQChatNativeLogin(true, true);
    try {
      return await performSend();
    } catch (retryError: any) {
      throw new Error(
        `${actionLabel}失败（已重连重试）：${String(retryError?.message || retryError || detail)}`,
      );
    }
  }
}

export async function sendRoomSticker(
  target: RoomMessageTarget,
  sticker: RoomSticker,
): Promise<void> {
  if (sticker.vip && !ALLOW_VIP_STICKERS) throw new Error('当前版本不支持发送 VIP 表情包');
  const serverId = String(target.serverId || '');
  const channelId = String(target.channelId || '');
  if (
    !/^\d+$/.test(serverId) ||
    serverId === '0' ||
    !/^\d+$/.test(channelId) ||
    channelId === '0' ||
    !sticker.sourcePath
  )
    throw new Error('表情包或房间信息不完整');
  const self = await loadSelfProfile();
  if (!self) throw new Error('未取到云信登录凭证，请重新登录口袋48账号');
  if (!isPocketNimQChatAvailable()) throw new Error('当前设备不支持发送表情包');
  const attachment = JSON.stringify({
    messageType: 'EXPRESSIMAGE',
    expressImgInfo: {
      emotionName: sticker.sourceName,
      emotionPattern: sticker.sourcePath,
      emotionRemote: sticker.sourcePath,
      width: Math.max(0, Math.round(Number(sticker.width) || 0)),
      height: Math.max(0, Math.round(Number(sticker.height) || 0)),
    },
  });
  const ext = buildChannelExt(target, self);
  await runQChatSendWithRetry('表情包发送', () =>
    qchatSendCustom(serverId, channelId, attachment, ext).then(() => undefined),
  );
}

export async function subscribeRoomChannel(
  serverId: string | number,
  _channelId: string | number,
): Promise<boolean> {
  const sid = String(serverId ?? '').trim();
  if (!/^\d+$/.test(sid) || sid === '0') return false;
  if (isPocketNimQChatAvailable()) {
    pendingSubscribeServerIds.add(sid);
    const ok = await qchatSubscribe(sid);
    if (!ok) {
      // 进入/刷新具体成员房间时主动唤醒断开的 QChat 会话，不受首屏后台失败冷却限制。
      void ensureGlobalQChatConnection(true);
    } else if (qchatLiveState === 'connected') {
      subscribedInSession.add(sid);
    }
    return ok;
  }
  return false;
}

export async function subscribeRoomChannelsBatch(
  serverIds: Array<string | number>,
): Promise<boolean> {
  if (!isPocketNimQChatAvailable()) return false;
  const valid = serverIds
    .map((v) => String(v ?? '').trim())
    .filter((s) => /^\d+$/.test(s) && s !== '0');
  if (!valid.length) return false;
  let added = false;
  for (const sid of valid) {
    if (!pendingSubscribeServerIds.has(sid)) {
      pendingSubscribeServerIds.add(sid);
      added = true;
    }
  }
  const hasUnsent = valid.some((sid) => !subscribedInSession.has(sid));
  if (!added && !hasUnsent) return true;
  const st = await qchatStatus().catch(() => null);
  if (st ? !st.connected : qchatLiveState !== 'connected') {
    void ensureGlobalQChatConnection(false);
    return false;
  }
  return flushPendingSubscriptions();
}

export async function sendRoomTextMessage(
  target: RoomMessageTarget,
  text: string,
  reply?: RoomReplyInfo | null,
): Promise<string> {
  const body = String(text || '').trim();
  if (!body) return '';

  const serverId = String(target.serverId ?? '').trim();
  const channelId = String(target.channelId ?? '').trim();
  if (
    !/^\d+$/.test(serverId) ||
    serverId === '0' ||
    !/^\d+$/.test(channelId) ||
    channelId === '0'
  ) {
    throw new Error('缺少房间 serverId / channelId');
  }

  const self = await loadSelfProfile();
  if (!self) throw new Error('未取到云信登录凭证，请重新登录口袋48账号');
  const ext = buildChannelExt(target, self);
  if (!isPocketNimQChatAvailable()) {
    throw new Error('房间发言需要云信圈组通道，当前构建未包含该原生模块');
  }

  if (reply?.replyMessageId) {
    const attachment = JSON.stringify({
      messageType: 'REPLY',
      replyInfo: {
        replyMessageId: String(reply.replyMessageId),
        replyName: String(reply.replyName || ''),
        replyText: String(reply.replyText || ''),
        text: body,
      },
    });
    return runQChatSendWithRetry('房间消息发送', () =>
      qchatSendCustom(serverId, channelId, attachment, ext),
    );
  }
  return runQChatSendWithRetry('房间消息发送', () => qchatSend(serverId, channelId, body, ext));
}

export function getQChatSelfAccount(): string {
  return String(qchatLastRequestedAccid || peekNimCredentials()?.accid || '').trim();
}

export async function deleteRoomMessage(params: {
  channelId: number | string;
  msgIdClient: string;
  msgTime: number;
  fromAccount?: string;
}): Promise<void> {
  const providedAccId = String(params.fromAccount || '').trim();
  const knownSelfAccId = String(
    peekNimCredentials()?.accid || qchatLastRequestedAccid || '',
  ).trim();
  let accId = '';
  if (providedAccId && knownSelfAccId && providedAccId === knownSelfAccId) {
    accId = providedAccId;
  } else {
    const creds = await loadNimCredentials();
    accId = String(creds?.accid || '').trim();
  }
  if (!accId) throw new Error('未取到云信登录凭证，请重新登录口袋48账号');
  if (!params.msgIdClient) throw new Error('缺少消息 ID');
  if (!params.msgTime || params.msgTime <= 0) throw new Error('缺少消息时间');
  await pocketApi.deleteTeamMsg({
    accId,
    msgIdClient: String(params.msgIdClient),
    channelId: String(params.channelId || ''),
    msgTime: Number(params.msgTime),
  });
}

export interface RoomLiveMessage {
  uuid: string;
  msgIdClient?: string;
  msgIdServer?: string;
  serverId: number;
  channelId: number;
  fromAccount: string;
  fromNick: string;
  time: number;
  text: string;
  messageType: string;
  msgType?: string;
  bodys?: string;
  attachment?: Record<string, any>;

  ext: Record<string, any>;
}

const QCHAT_GENERIC_WRAPPER_TYPES = new Set(['', 'CUSTOM', 'QCHATCUSTOM', '100', '0']);
const QCHAT_NATIVE_TYPE_MAP: Record<number, string> = {
  1: 'IMAGE',
  2: 'AUDIO',
  3: 'VIDEO',
  6: 'FILE',
};
const QCHAT_STRING_TYPE_MAP: Record<string, string> = {
  IMAGE: 'IMAGE',
  '1': 'IMAGE',
  AUDIO: 'AUDIO',
  '2': 'AUDIO',
  VIDEO: 'VIDEO',
  '3': 'VIDEO',
  FILE: 'FILE',
  '6': 'FILE',
};

/**
 * 解析云信 QChat 消息的业务类型，兼容原生图片/语音/视频消息及无后缀 NOSDN 附件。
 */
export function resolveQChatMessageType(
  message: Pick<QChatNativeMessage, 'type' | 'msgType'>,
  attachment: Record<string, any>,
  ext: Record<string, any>,
): string {
  const candidates = [attachment?.messageType, attachment?.msgType, ext?.messageType, ext?.msgType];
  for (const raw of candidates) {
    const upper = String(raw || '')
      .trim()
      .toUpperCase();
    if (upper && !QCHAT_GENERIC_WRAPPER_TYPES.has(upper)) return upper;
  }

  const mappedNumeric = QCHAT_NATIVE_TYPE_MAP[Number(message?.type)];
  if (mappedNumeric) return mappedNumeric;

  const mappedString =
    QCHAT_STRING_TYPE_MAP[
      String(message?.msgType || '')
        .trim()
        .toUpperCase()
    ];
  if (mappedString) return mappedString;

  if (typeof attachment?.url === 'string' && attachment.url.trim()) {
    const extStr = String(attachment.ext || '')
      .trim()
      .replace(/^\./, '')
      .toLowerCase();
    if (/^(jpe?g|png|gif|webp|bmp|heic|heif)$/.test(extStr)) return 'IMAGE';
    if (/^(mp3|m4a|aac|amr|wav|ogg|opus)$/.test(extStr)) return 'AUDIO';
    if (/^(mp4|mov|m4v|3gp|mkv|webm)$/.test(extStr)) return 'VIDEO';

    const w = Number(attachment.w ?? attachment.imgWidth ?? attachment.width ?? 0) || 0;
    const h = Number(attachment.h ?? attachment.imgHeight ?? attachment.height ?? 0) || 0;
    const dur = Number(attachment.dur ?? attachment.duration ?? 0) || 0;
    if (w > 0 && h > 0 && !(dur > 0)) return 'IMAGE';
    if (w > 0 && h > 0 && dur > 0) return 'VIDEO';
    if (dur > 0 && !(w > 0)) return 'AUDIO';
  }

  return 'TEXT';
}

const QCHAT_POSITIVE_ID_RE = /^[1-9]\d{0,18}$/;

function normalizeQChatMessage(message: QChatNativeMessage, fallbackTime: number): RoomLiveMessage {
  let ext: Record<string, any> = {};
  try {
    ext = message.ext ? JSON.parse(message.ext) : {};
  } catch {
    ext = {};
  }
  const user = (ext.user && typeof ext.user === 'object' ? ext.user : {}) as Record<string, any>;
  let attachment: Record<string, any> = {};
  try {
    attachment = message.attachment ? JSON.parse(message.attachment) : {};
  } catch {}
  const rawBody = String(message.body || '').trim();
  let parsedReplyBody: Record<string, any> | null = null;
  if (rawBody.startsWith('{') && rawBody.endsWith('}')) {
    try {
      const parsed = JSON.parse(rawBody);
      if (
        parsed &&
        typeof parsed === 'object' &&
        (parsed.replyInfo ||
          parsed.giftInfo ||
          parsed.messageType ||
          String(parsed.messageType || '').toUpperCase() === 'REPLY')
      ) {
        parsedReplyBody = parsed;
        attachment = { ...parsed, ...attachment };
      }
    } catch {}
  }
  const cleanText = parsedReplyBody
    ? String(attachment?.replyInfo?.text || attachment?.text || ext.text || '')
    : message.body || String(attachment?.replyInfo?.text || ext.text || '');
  const resolvedType = resolveQChatMessageType(message, attachment, ext);
  return {
    uuid: message.msgIdClient || message.msgIdServer || `${message.time}`,
    msgIdClient: message.msgIdClient || '',
    msgIdServer: message.msgIdServer || '',
    serverId: Number(message.serverId) || 0,
    channelId: Number(message.channelId) || 0,
    fromAccount: message.fromAccount || '',
    fromNick: message.fromNick || String(user.nickName || ''),
    time: message.time || fallbackTime,
    text: cleanText,
    messageType: resolvedType,
    msgType: message.msgType || resolvedType,
    bodys: message.body || '',
    attachment,
    ext,
  };
}

function compareQChatMsgId(a?: string, b?: string): number {
  const idA = String(a || '').trim();
  const idB = String(b || '').trim();
  if (idA === idB) return 0;
  const isDigitsA = /^\d+$/.test(idA);
  const isDigitsB = /^\d+$/.test(idB);
  if (isDigitsA && isDigitsB) {
    const normA = idA.replace(/^0+/, '') || '0';
    const normB = idB.replace(/^0+/, '') || '0';
    if (normA.length !== normB.length) return normA.length - normB.length;
    return normA === normB ? 0 : normA < normB ? -1 : 1;
  }
  if (isDigitsA) return 1;
  if (isDigitsB) return -1;
  return idA < idB ? -1 : 1;
}

export async function fetchQChatRoomHistory(params: {
  serverId: string | number;
  channelId: string | number;
  beginTime?: number;
  endTime?: number;
  excludeMsgId?: string;
  limit?: number;
  reverse?: boolean;
}): Promise<RoomLiveMessage[]> {
  const serverId = String(params.serverId ?? '').trim();
  const channelId = String(params.channelId ?? '').trim();
  if (!QCHAT_POSITIVE_ID_RE.test(serverId) || !QCHAT_POSITIVE_ID_RE.test(channelId)) {
    throw new Error('缺少有效的房间 serverId / channelId');
  }
  const beginTime = params.beginTime ?? 0;
  const endTime = params.endTime ?? 0;
  if (
    !Number.isSafeInteger(beginTime) ||
    beginTime < 0 ||
    !Number.isSafeInteger(endTime) ||
    endTime < 0 ||
    (endTime !== 0 && beginTime > endTime)
  ) {
    throw new Error('历史消息时间范围无效');
  }
  const rawExclude =
    params.excludeMsgId !== undefined && params.excludeMsgId !== null
      ? String(params.excludeMsgId).trim()
      : '';
  const excludeMsgId = rawExclude && rawExclude !== '0' ? rawExclude : undefined;
  if (excludeMsgId && !QCHAT_POSITIVE_ID_RE.test(excludeMsgId)) {
    throw new Error('excludeMsgId 参数无效');
  }
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(params.limit ?? 100) || 100)));
  const reverse = params.reverse === true;

  if (!isPocketNimQChatAvailable()) {
    throw new Error('当前平台不支持读取成员房间历史消息');
  }
  await ensureQChatNativeLogin(false, true);
  const raw = await qchatGetHistoryMessages({
    serverId,
    channelId,
    beginTime,
    endTime,
    excludeMsgId,
    limit,
    reverse,
  });
  const normalized = raw.map((msg) => normalizeQChatMessage(msg, 0));
  normalized.sort((a, b) => {
    const diff = a.time - b.time;
    if (diff !== 0) return reverse ? diff : -diff;
    const idDiff = compareQChatMsgId(a.msgIdServer, b.msgIdServer);
    return reverse ? idDiff : -idDiff;
  });
  return normalized;
}

export async function observeRoomMessages(
  handler: (messages: RoomLiveMessage[]) => void,
): Promise<() => void> {
  if (!isPocketNimQChatAvailable()) return () => undefined;
  const generation = qchatGeneration;
  let disposed = false;
  let observerAttached = false;
  let pendingBatch: RoomLiveMessage[] = [];
  let batchTimer: ReturnType<typeof setTimeout> | null = null;

  const flushBatch = () => {
    batchTimer = null;
    if (disposed || !pendingBatch.length) {
      pendingBatch = [];
      return;
    }
    const next = pendingBatch;
    pendingBatch = [];
    handler(next);
  };

  // 先挂载消息监听，即使首轮登录受挫走轮询，后续发消息或切房间重连恢复后仍可实时收消息。
  const rawOff = onQChatMessage((message) => {
    if (disposed) return;
    pendingBatch.push(normalizeQChatMessage(message, Date.now()));
    if (!batchTimer) {
      batchTimer = setTimeout(flushBatch, 48);
    }
  });

  const MAX_ATTACH_RETRIES = 4;
  const ATTACH_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 15_000];
  let retryCount = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attaching = false;

  const attach = async () => {
    if (disposed || observerAttached || attaching || generation !== qchatGeneration) return;
    attaching = true;
    try {
      await ensureQChatNativeLogin();
    } catch (e) {
      attaching = false;
      if (disposed || generation !== qchatGeneration) return;
      if (isQChatCancellation(e)) {
        logInfo('[qchat] 登录被房间切换取消，走轮询', 'nim');
      } else if (
        /超时|冷却中/.test(String((e as any)?.message || e)) ||
        isQChatTransientSocketAbort(e)
      ) {
        logInfo(`[qchat] 实时通道暂不可用，继续轮询：${String((e as any)?.message || e)}`, 'nim');
      } else {
        logWarn(
          `[qchat] 实时消息通道登录失败，降级为轮询：${String((e as any)?.message || e)}`,
          'nim',
        );
      }
      if (retryCount < MAX_ATTACH_RETRIES && !retryTimer) {
        const delayMs =
          ATTACH_RETRY_DELAYS_MS[Math.min(retryCount, ATTACH_RETRY_DELAYS_MS.length - 1)];
        retryCount += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!disposed && !observerAttached && generation === qchatGeneration) {
            void attach();
          }
        }, delayMs);
        (retryTimer as { unref?: () => void }).unref?.();
      }
      return;
    }
    attaching = false;
    if (disposed || observerAttached || generation !== qchatGeneration) return;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (observeRefGeneration !== generation) {
      observeRefCount = 0;
      observeRefGeneration = generation;
    }
    observeRefCount += 1;
    observerAttached = true;
    if (pendingSubscribeServerIds.size > 0) {
      void flushPendingSubscriptions();
    }
  };
  const offReconnect = onQChatConnected(() => {
    if (!disposed && !observerAttached && generation === qchatGeneration) {
      void attach();
    }
  });
  void attach();

  return () => {
    if (disposed) return;
    disposed = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    offReconnect();
    if (batchTimer) {
      clearTimeout(batchTimer);
      batchTimer = null;
    }
    pendingBatch = [];
    rawOff();
    if (!observerAttached) return;

    if (generation !== qchatGeneration) return;

    observeRefCount = Math.max(0, observeRefCount - 1);
  };
}

export async function getQChatRTCOnlineMembers(
  serverId: string | number,
  channelId: string | number,
): Promise<QChatRtcOnlineMember[]> {
  if (!isPocketNimQChatAvailable()) return [];
  const sid = String(serverId || '').trim();
  const cid = String(channelId || '').trim();
  if (!sid || !cid) return [];
  try {
    await ensureQChatNativeLogin();
    const list = await qchatGetRTCChannelOnlineMembers(sid, cid);
    return list.filter((m) => m.valid !== false && !!m.accid);
  } catch (e) {
    logInfo(
      `[qchat] 查询语音频道在线成员失败（${sid}/${cid}）：${String((e as any)?.message || e)}`,
      'nim',
    );
    return [];
  }
}
