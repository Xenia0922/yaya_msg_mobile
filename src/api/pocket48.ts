import { useMemberStore, useSettingsStore } from '../store';
import { generatePa, generatePaAsync, getWasmError, initWasm, invalidatePaCache } from '../auth';
import { requestJson, xhrPost, fetchWithTimeout } from '../utils/network';
import { unwrapList, normalizeUrl, parseMaybeJson, pickText } from '../utils/data';
import { normalizePocketToken } from '../utils/pocketToken';
import { visibleMicUsers } from '../services/pocketNim/codec';
import {
  isRoomChannelMissingError,
  isRoomPermissionDeniedError,
  parseRoomGateResponse,
  type RoomGateInfo,
} from '../utils/roomGate';
import type { ApiEnvelope, WireRecord } from '../types';
import {
  BASE,
  type HeadersMap,
  createArea48Headers,
  createCheckinHeaders,
  createHeaders,
  createInvoiceHeaders,
  createMeet48Headers,
  createPocketAndroidHeaders,
  createPocketLoginHeaders,
  createPocketProfileHeaders,
  createSeineIosHeaders,
  createWeiboHeaders,
  ensureDeviceId,
} from './pocketHeaders';

function tokenFromStore(): string {
  return normalizePocketToken(useSettingsStore.getState().settings.p48Token);
}

function requireToken(): string {
  const token = tokenFromStore();
  if (!token) throw new Error('缺少 Token，请先登录口袋48或粘贴 Token');
  return token;
}

function responseOk(data: unknown): boolean {
  const d = (data ?? {}) as ApiEnvelope;
  if (!d) return false;
  if (d.success === false) return false;
  if (typeof d.status === 'number' && d.status !== 200) return false;
  if (typeof d.code === 'number' && d.code !== 0) return false;
  if (d.success === true) return true;
  if (d.status === 200) return true;
  if (d.code === 0) return true;

  if (d.content !== undefined || d.data !== undefined || d.list !== undefined) return true;
  return false;
}

function responseMessage(data: unknown, fallback: string): string {
  const d = (data ?? {}) as ApiEnvelope;
  return String(d.message || d.msg || d.error || d.statusDesc || fallback);
}

export function isPocketAuthError(value: unknown): boolean {
  const rec = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  const status = Number(rec?.apiStatus ?? rec?.status ?? NaN);
  if (status === 401 || (status >= 401000 && status <= 401999)) return true;
  const text =
    value instanceof Error
      ? value.message
      : rec && typeof rec.message === 'string'
        ? rec.message
        : String(value || '');
  if (!text) return false;
  if (/token/i.test(text) && /(解析|parse|invalid|expired|失效|过期|无效)/i.test(text)) {
    return true;
  }
  if (/(非法授权|未授权|unauthorized)/i.test(text)) return true;
  if (/\b4010\d{2}\b|\(401\)/.test(text)) return true;
  return /登录.*(失效|过期|无效)|login.*(expired|invalid|required)/i.test(text);
}

function assertPocketOk<T = ApiEnvelope>(
  data: T | null | undefined,
  fallback = 'pocket api request failed',
  checkAuthError = true,
): T {
  const detail = responseMessage(data, fallback);
  const status = (data as ApiEnvelope | null | undefined)?.status ?? (data as ApiEnvelope)?.code;
  const formatted =
    status !== undefined && status !== 200 && status !== 0 ? `${detail} (${status})` : detail;
  if (checkAuthError && (isPocketAuthError(detail) || isPocketAuthError(formatted))) {
    const err = new Error(formatted) as Error & {
      apiStatus?: number;
      rawMessage?: string;
    };
    if (typeof status === 'number') err.apiStatus = status;
    err.rawMessage = detail;
    throw err;
  }
  if (responseOk(data)) return data as T;
  if (/\bpa\b|签名|signature/i.test(detail)) {
    invalidatePaCache();
  }
  const err = new Error(status !== undefined ? `${detail} (${status})` : detail) as Error & {
    apiStatus?: number;
    rawMessage?: string;
  };
  if (typeof status === 'number') err.apiStatus = status;
  err.rawMessage = detail;
  throw err;
}

const emptyDeviceTokens = new Set<string>();
const EMPTY_DEVICE_TOKENS_MAX = 32;

function rememberEmptyDeviceToken(token: string) {
  if (!token) return;
  if (emptyDeviceTokens.has(token)) {
    emptyDeviceTokens.delete(token);
  }
  while (emptyDeviceTokens.size >= EMPTY_DEVICE_TOKENS_MAX) {
    const oldest = emptyDeviceTokens.values().next().value;
    if (oldest === undefined) break;
    emptyDeviceTokens.delete(oldest);
  }
  emptyDeviceTokens.add(token);
}

function isTerminalAuthExpiryError(value: unknown): boolean {
  const text = String(value || '');
  if (!text || /token.*(解析|parse)/i.test(text)) return false;
  return (
    (/token/i.test(text) && /(expired|失效|过期)/i.test(text)) ||
    /登录.*(失效|过期)|login.*(expired|required)/i.test(text)
  );
}

function isDeviceMismatchTokenError(data: ApiEnvelope | null | undefined): boolean {
  if (!data || responseOk(data)) return false;
  return /token.*(解析|parse)/i.test(responseMessage(data, ''));
}

async function createSignedHeaders(
  token?: string,
  modern = false,
  patch: HeadersMap = {},
  preservePatch = false,
  deviceIdOverride?: string,
  profile: 'pocket48' | 'seine48' = 'pocket48',
) {
  await initWasm();
  const pa = await generatePaAsync();
  if (!pa) {
    const reason = getWasmError();
    throw new Error(reason ? `签名模块未就绪：${reason}` : '签名模块未就绪，无法请求口袋接口');
  }
  const deviceId = await ensureDeviceId();
  const base = {
    ...createHeaders(token, pa, modern, deviceId),
    ...patch,
  };

  if (token && !preservePatch && (profile === 'seine48' || !patch['X-Custom-Device-Type'])) {
    const resolvedDeviceOverride =
      deviceIdOverride !== undefined
        ? deviceIdOverride
        : emptyDeviceTokens.has(token)
          ? ''
          : undefined;
    const profileHeaders = await createPocketProfileHeaders(
      profile,
      token,
      pa,
      resolvedDeviceOverride,
    );
    return {
      ...base,
      ...profileHeaders,
    };
  }
  return base;
}

async function rawPost(
  url: string,
  data: unknown,
  options: {
    token?: string;
    modern?: boolean;
    headers?: HeadersMap;
    preserveHeaders?: boolean;
    signed?: boolean;
    timeout?: number;
    deviceIdOverride?: string;
    profile?: 'pocket48' | 'seine48';
  } = {},
): Promise<ApiEnvelope> {
  const token = options.token ?? tokenFromStore();
  const headers =
    options.signed === false
      ? {
          ...createHeaders(token, null, !!options.modern, await ensureDeviceId()),
          ...(options.headers || {}),
        }
      : await createSignedHeaders(
          token,
          !!options.modern,
          options.headers || {},
          !!options.preserveHeaders,
          options.deviceIdOverride,
          options.profile || 'pocket48',
        );
  const res = await xhrPost(url, data, headers, options.timeout);
  if (
    token &&
    options.signed !== false &&
    !options.preserveHeaders &&
    options.deviceIdOverride !== '' &&
    isDeviceMismatchTokenError(res)
  ) {
    const retryHeaders = await createSignedHeaders(
      token,
      !!options.modern,
      options.headers || {},
      false,
      '',
      options.profile || 'pocket48',
    );
    const retryRes = await xhrPost(url, data, retryHeaders, options.timeout);
    if (responseOk(retryRes)) {
      rememberEmptyDeviceToken(token);
      return retryRes;
    }
    if ((options.profile || 'pocket48') === 'pocket48' && isDeviceMismatchTokenError(retryRes)) {
      const seineHeaders = await createSignedHeaders(
        token,
        !!options.modern,
        options.headers || {},
        false,
        '',
        'seine48',
      );
      const seineRes = await xhrPost(url, data, seineHeaders, options.timeout);
      if (responseOk(seineRes)) {
        rememberEmptyDeviceToken(token);
        return seineRes;
      }
      return seineRes ?? retryRes ?? res;
    }
    return retryRes ?? res;
  }
  return res;
}

async function signedHeaders(token?: string, modern = false, patch: HeadersMap = {}) {
  return createSignedHeaders(token ?? tokenFromStore(), modern, patch);
}

async function pocketPost(
  url: string,
  data: unknown,
  options: {
    token?: string;
    deviceIdOverride?: string;
    tokenRequired?: boolean;
    modern?: boolean;
    headers?: HeadersMap;
    preserveHeaders?: boolean;
    fallback?: string;
    signed?: boolean;
    timeout?: number;
    profile?: 'pocket48' | 'seine48';
  } = {},
): Promise<ApiEnvelope> {
  const token =
    options.token !== undefined
      ? String(options.token).trim()
      : options.tokenRequired === false
        ? ''
        : requireToken();
  const res = await rawPost(url, data, {
    token,
    deviceIdOverride: options.deviceIdOverride,
    modern: options.modern,
    headers: options.headers,
    preserveHeaders: options.preserveHeaders,
    signed: options.signed !== false,
    timeout: options.timeout,
    profile: options.profile,
  });
  return assertPocketOk(res, options.fallback, options.tokenRequired !== false);
}

async function pocketGet(
  url: string,
  options: {
    modern?: boolean;
    fallback?: string;
    token?: string;
    profile?: 'pocket48' | 'seine48';
  } = {},
) {
  const token = options.token !== undefined ? String(options.token).trim() : requireToken();
  const profile = options.profile || 'pocket48';
  const headers = await createSignedHeaders(token, !!options.modern, {}, false, undefined, profile);
  const res = await requestJson<ApiEnvelope>(url, { method: 'GET', headers, timeout: 15000 });
  if (token && isDeviceMismatchTokenError(res)) {
    const retryHeaders = await createSignedHeaders(token, !!options.modern, {}, false, '', profile);
    const retryRes = await requestJson<ApiEnvelope>(url, {
      method: 'GET',
      headers: retryHeaders,
      timeout: 15000,
    });
    if (responseOk(retryRes)) {
      rememberEmptyDeviceToken(token);
      return assertPocketOk(retryRes, options.fallback);
    }
    return assertPocketOk(retryRes ?? res, options.fallback);
  }
  return assertPocketOk(res, options.fallback);
}

function pushUniqueId(target: string[], value: unknown) {
  const text = String(value || '');
  if (!text || text === '0' || target.includes(text)) return;
  target.push(text);
}

function collectServerIdsForChannel(
  node: unknown,
  channelId: string,
  target: string[],
  depth = 0,
): void {
  if (!node || depth > 6) return;
  if (Array.isArray(node)) {
    node.forEach((item) => collectServerIdsForChannel(item, channelId, target, depth + 1));
    return;
  }
  if (typeof node !== 'object') return;
  const record = node as WireRecord;

  const nodeChannel = String(
    record.channelId ||
      record.roomId ||
      record.teamInfo?.channelId ||
      record.teamInfo?.roomId ||
      '',
  );
  if (nodeChannel === String(channelId)) {
    pushUniqueId(
      target,
      record.serverId || record.serverID || record.teamInfo?.serverId || record.teamInfo?.serverID,
    );
  }

  Object.entries(record).forEach(([key, value]) => {
    if (String(key) === String(channelId)) pushUniqueId(target, value);
    collectServerIdsForChannel(value, channelId, target, depth + 1);
  });
}

async function resolveServerIds(channelId: string): Promise<string[]> {
  const ids: string[] = [];
  const cleanCid = String(channelId || '').trim();
  if (cleanCid) {
    const storeMembers = useMemberStore.getState?.()?.members || [];
    const hit = storeMembers.find(
      (m) => String(m?.channelId || '') === cleanCid || String(m?.yklzId || '') === cleanCid,
    );
    if (hit) {
      pushUniqueId(ids, hit.serverId);
      if (ids.length > 0) return ids;
    }
  }
  try {
    const res = await pocketPost(`${BASE}/im/api/v1/im/team/room/info`, {
      channelId: String(channelId),
    });
    pushUniqueId(
      ids,
      res?.content?.serverId ||
        res?.content?.teamInfo?.serverId ||
        res?.data?.serverId ||
        res?.serverId,
    );
    if (ids.length > 0) return ids;
  } catch {}
  try {
    const res = await pocketPost(
      `${BASE}/im/api/v1/team/star/server/map/get`,
      {},
      {
        modern: true,
        fallback: 'get room server map failed',
      },
    );
    collectServerIdsForChannel(res, channelId, ids);
  } catch {}
  return ids;
}

async function resolveServerId(channelId: string): Promise<string> {
  const ids = await resolveServerIds(channelId);
  return ids[0] || '';
}

function rememberServerId(channelId: string, serverId: string) {
  if (!channelId || !serverId || serverId === '0') return;
  useMemberStore.getState().updateMemberRoomIds(channelId, { serverId });
}

async function tryPocketPost(
  attempts: Array<{
    url: string;
    payload: unknown;
    modern?: boolean;
    tokenRequired?: boolean;
    signed?: boolean;
    headers?: HeadersMap;
    label: string;
  }>,
  fallback: string,
  opts: { perAttemptTimeout?: number; deadlineMs?: number; withViewerSession?: boolean } = {},
) {
  const errors: string[] = [];
  const startedAt = Date.now();
  const hasViewerToken = Boolean(opts.withViewerSession && tokenFromStore());
  let retriedAnonymous = false;
  for (let i = 0; i < attempts.length; i += 1) {
    const attempt = attempts[i];
    const remaining = opts.deadlineMs ? opts.deadlineMs - (Date.now() - startedAt) : undefined;
    if (remaining !== undefined && remaining <= 0) {
      errors.push(
        `[deadline] 超过 ${opts.deadlineMs}ms 预算，已停止（已试 ${i}/${attempts.length}）`,
      );
      break;
    }
    const timeout =
      remaining !== undefined
        ? Math.min(opts.perAttemptTimeout ?? 15000, Math.max(1000, remaining))
        : opts.perAttemptTimeout;
    try {
      const res = await pocketPost(attempt.url, attempt.payload, {
        token: opts.withViewerSession && !retriedAnonymous ? tokenFromStore() : undefined,
        modern: attempt.modern,
        tokenRequired: retriedAnonymous ? false : attempt.tokenRequired,
        signed: attempt.signed,
        headers: attempt.headers,
        fallback: `${fallback}: ${attempt.label}`,
        timeout,
      });
      return {
        ...res,
        _request: {
          label: attempt.label,
          payload: attempt.payload,
        },
      };
    } catch (error: unknown) {
      if (isRoomPermissionDeniedError(error) || isRoomChannelMissingError(error)) {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      errors.push(`${attempt.label}: ${msg}`);
      if (hasViewerToken && !retriedAnonymous && isPocketAuthError(msg)) {
        retriedAnonymous = true;
        try {
          const anonRes = await pocketPost(attempt.url, attempt.payload, {
            token: '',
            modern: attempt.modern,
            tokenRequired: false,
            signed: attempt.signed,
            headers: attempt.headers,
            fallback: `${fallback}: ${attempt.label}`,
            timeout,
          });
          return {
            ...anonRes,
            _request: {
              label: `${attempt.label}:anon`,
              payload: attempt.payload,
            },
          };
        } catch (anonError: unknown) {
          const anonMsg = anonError instanceof Error ? anonError.message : String(anonError);
          errors.push(`${attempt.label}:anon: ${anonMsg}`);
        }
      }
      if (attempt.tokenRequired !== false && isPocketAuthError(msg)) {
        break;
      }
    }
  }
  throw new Error(errors.join('\n') || fallback);
}

function safeNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export type GiftEntry = {
  giftId: string;
  giftName: string;
  money: number;
  isPocketGift: number;
  stock: number;
  picPath: string;
};

function parseGiftEntries(giftRes: ApiEnvelope): GiftEntry[] {
  const groups: WireRecord[] = Array.isArray(giftRes?.content)
    ? (giftRes.content as WireRecord[])
    : ([giftRes?.content || {}] as WireRecord[]);
  const gifts: GiftEntry[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    if (!group || Number(group.typeId) === 888) continue;
    const giftList: WireRecord[] = Array.isArray(group.giftList)
      ? (group.giftList as WireRecord[])
      : [];
    for (const g of giftList) {
      const giftId = String(g.giftId ?? '');
      const price = Number(g.money);
      const isPocketGift = Number(g.isPocketGift || 0);
      const stock = Number(g.giftTotal || 0);
      const key = `${giftId}:${isPocketGift}`;
      if (
        !/^\d+$/.test(giftId) ||
        seen.has(key) ||
        Number(g.typeId) === 888 ||
        g.isVote === true ||
        Number(g.isVote) === 1 ||
        !Number.isSafeInteger(price) ||
        price < 0 ||
        ![0, 1].includes(isPocketGift) ||
        (isPocketGift === 1 && !(stock > 0))
      )
        continue;
      seen.add(key);
      gifts.push({
        giftId,
        giftName: String(g.giftName || '礼物'),
        money: price,
        isPocketGift,
        stock,
        picPath: String(g.picPath || ''),
      });
    }
  }
  return gifts;
}

function isIosRuntime(): boolean {
  try {
    return (require('react-native') as { Platform?: { OS?: string } })?.Platform?.OS === 'ios';
  } catch {
    return false;
  }
}

function buildLiveOneAttempts(
  endpoint: string,
  liveId: string,
  labelPrefix: string,
  preferFlvOnAndroid = false,
) {
  const id = String(liveId);
  const url = `${BASE}/live/api/v1/live/${endpoint}`;
  const defaultAttempt = {
    url,
    payload: { liveId: id },
    tokenRequired: false,
    label: labelPrefix,
  };
  const flvAttempt = {
    url,
    payload: { liveId: id, streamProtocol: 'FLV' },
    tokenRequired: false,
    label: `${labelPrefix} flv`,
  };
  const hlsAttempt = {
    url,
    payload: { liveId: id, streamProtocol: 'HLS' },
    tokenRequired: false,
    label: `${labelPrefix} hls`,
  };
  if (isIosRuntime()) {
    return [hlsAttempt, defaultAttempt, flvAttempt];
  }
  return preferFlvOnAndroid
    ? [flvAttempt, defaultAttempt, hlsAttempt]
    : [defaultAttempt, flvAttempt, hlsAttempt];
}

export const pocketApi = {
  initWasm,
  generatePa,
  generatePaAsync,

  async loginSendSms(mobile: string, area = '86', answer?: string) {
    const cleanArea = String(area || '').replace(/[^0-9]/g, '') || '86';
    const payload: WireRecord = { mobile, area: cleanArea };
    if (answer !== undefined && String(answer).trim() !== '') {
      payload.answer = String(answer).trim();
    } else {
      payload.businessCode = 1;
      payload.intelligenceToken = '';
    }
    const data = await rawPost(`${BASE}/user/api/v2/sms/send_sms`, payload, {
      token: '',
      signed: true,
      headers: await createPocketLoginHeaders(),
    });
    if (data.status === 200 || data.success) return { success: true };
    if (data.status === 2001) {
      try {
        const verificationData = JSON.parse(String(data.message || ''));
        return {
          success: false,
          needVerification: true,
          question: verificationData.question,
          options: verificationData.answer,
        };
      } catch {
        return { success: false, msg: data.message || '需要安全验证' };
      }
    }
    return { success: false, msg: responseMessage(data, '验证码发送失败') };
  },

  async loginByCode(mobile: string, code: string, area = '86') {
    const cleanArea = String(area || '').replace(/[^0-9]/g, '') || '86';
    return rawPost(
      `${BASE}/user/api/v2/login/app/app_login`,
      {
        mobileCodeLogin: { mobile, code, area: cleanArea },
        loginType: 'MOBILE_SMS_CODE',
        deviceToken: '',
      },
      { token: '', signed: true, headers: await createPocketLoginHeaders() },
    );
  },

  async registerByCode(mobile: string, code: string, area: string, encryptedPassword: string) {
    return rawPost(
      `${BASE}/user/api/v1/register/mobile`,
      { mobile, code, area, mobilePwd: encryptedPassword },
      { token: '', signed: true, headers: await createPocketLoginHeaders() },
    );
  },

  async loginByPassword(mobile: string, encryptedPassword: string) {
    const result = await rawPost(
      `${BASE}/user/api/v2/login/app/app_login`,
      {
        loginMobile: { mobile, pwd: encryptedPassword },
        loginType: 'MOBILE_PWD',
        intelligenceToken: '',
        deviceToken: '',
      },
      { token: '', signed: true, headers: await createPocketLoginHeaders() },
    );
    return assertPocketOk(result, '登录失败');
  },

  async loginCheckToken(tokenOverride?: string, deviceIdOverride?: string) {
    const token = tokenOverride !== undefined ? normalizePocketToken(tokenOverride) : '';
    const activeToken = token || requireToken();
    const preferredDeviceId = emptyDeviceTokens.has(activeToken)
      ? ''
      : deviceIdOverride?.trim() || undefined;
    const candidates: Array<{
      url: string;
      payload: unknown;
      headers?: HeadersMap;
      emptyDevice?: boolean;
    }> = [
      {
        url: `${BASE}/user/api/v1/user/info/reload`,
        payload: { from: 'appstart' },
        headers: await createPocketProfileHeaders('pocket48', undefined, null, preferredDeviceId),
        emptyDevice: preferredDeviceId === '',
      },
      ...(preferredDeviceId !== ''
        ? [
            {
              url: `${BASE}/user/api/v1/user/info/reload`,
              payload: { from: 'appstart' },
              headers: await createPocketProfileHeaders('pocket48', undefined, null, ''),
              emptyDevice: true,
            },
          ]
        : []),
      {
        url: `${BASE}/user/api/v1/user/info/reload`,
        payload: { from: 'appstart' },
        headers: createCheckinHeaders(),
      },
      {
        url: `${BASE}/user/api/v1/user/info/reload`,
        payload: { from: 'appstart' },
      },
      {
        url: `${BASE}/user/api/v1/user/info/reload`,
        payload: { from: 'appstart' },
        headers: createPocketAndroidHeaders(),
      },
      {
        url: `${BASE}/user/api/v1/user/info/home`,
        payload: {},
        headers: createPocketAndroidHeaders(),
      },
      {
        url: `${BASE}/user/api/v1/user/info/home`,
        payload: {},
        headers: createCheckinHeaders(),
      },
      {
        url: `${BASE}/user/api/v1/user/info/reload`,
        payload: { from: 'appstart' },
        headers: await createPocketProfileHeaders('seine48', undefined, null, preferredDeviceId),
      },
    ];
    const deadlineMs = 18000;
    const startedAt = Date.now();
    let firstError: unknown = null;
    for (const attempt of candidates) {
      const remaining = deadlineMs - (Date.now() - startedAt);
      if (remaining <= 0) break;
      try {
        const res = await rawPost(attempt.url, attempt.payload, {
          token: activeToken,
          signed: true,
          preserveHeaders: true,
          headers: attempt.headers,
          timeout: Math.min(8000, Math.max(1000, remaining)),
        });
        const okRes = assertPocketOk(res, 'Token 无效', true);
        if (attempt.emptyDevice) {
          rememberEmptyDeviceToken(activeToken);
        }
        return okRes;
      } catch (err) {
        if (!firstError) firstError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (isTerminalAuthExpiryError(msg)) {
          throw err;
        }
      }
    }
    throw firstError instanceof Error ? firstError : new Error('Token 无效');
  },

  async deleteTeamMsg(params: {
    accId: string;
    msgIdClient: string;
    channelId: string;
    msgTime: number;
  }) {
    return pocketPost(
      `${BASE}/im/api/v1/team/msg/delete`,
      {
        accId: String(params.accId || ''),
        msgIdClient: String(params.msgIdClient || ''),
        channelId: String(params.channelId || ''),
        msgTime: Number(params.msgTime) || 0,
      },
      { fallback: '删除消息失败' },
    );
  },

  async editUserInfo(params: { key?: string; value?: string; nickName?: string; avatar?: string }) {
    const changes: Array<{ key: string; value: string }> = [];
    if (params.key) {
      changes.push({ key: String(params.key), value: String(params.value ?? '') });
    } else {
      if (params.nickName?.trim()) changes.push({ key: 'nickname', value: params.nickName.trim() });
      if (params.avatar?.trim()) changes.push({ key: 'avatar', value: params.avatar.trim() });
    }
    if (!changes.length) throw new Error('缺少修改字段');

    const results = [];
    for (const change of changes) {
      const res = await pocketPost(`${BASE}/user/api/v1/user/info/edit`, change, {
        modern: true,
        fallback: '修改资料失败',
      });
      results.push(res);
    }
    return results[results.length - 1];
  },

  async getUserRenameCount() {
    try {
      return await pocketPost(
        `${BASE}/user/api/v1/user/rename/count`,
        {},
        {
          modern: true,
          fallback: '获取改名次数失败',
        },
      );
    } catch {
      return pocketPost(
        `${BASE}/user/api/v1/user/rename/count`,
        {},
        {
          modern: true,
          preserveHeaders: true,
          fallback: '获取改名次数失败',
        },
      );
    }
  },

  async uploadUserAvatar(params: { uri: string; fileName?: string; mimeType?: string }) {
    const token = requireToken();
    const headers = await signedHeaders(token, true);
    delete headers['Content-Type'];
    delete headers.Host;
    const mimeType = params.mimeType || 'image/jpeg';
    const fileName =
      params.fileName || `avatar-${Date.now()}.${mimeType.includes('png') ? 'png' : 'jpg'}`;
    const formData = new FormData();
    formData.append('fromType', 'avatar');
    formData.append('file', {
      uri: params.uri,
      name: fileName,
      type: mimeType,
    } as unknown as Blob);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let response: Response;
    try {
      response = await fetch('https://pfile.48.cn/filesystem/upload/image', {
        method: 'POST',
        headers,
        body: formData,
        signal: controller.signal,
      });
    } catch (error: unknown) {
      throw new Error(
        error instanceof Error && error.name === 'AbortError' ? '上传头像超时' : '上传头像网络失败',
      );
    } finally {
      clearTimeout(timer);
    }
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? parseMaybeJson(await response.text())
      : null;
    if (response.ok && data && (data.status === 200 || data.success)) {
      const item = Array.isArray(data.content) ? data.content[0] : data.content;
      const path = item?.path || item?.url || item?.filePath || '';
      if (!path) throw new Error('上传头像成功但没有返回图片路径');
      return { success: true, content: item, path };
    }
    const source = (data || {}) as WireRecord;
    throw new Error(String(source.message || source.msg || `上传失败 HTTP ${response.status}`));
  },

  async checkIn(opts?: { token?: string; deviceIdOverride?: string }) {
    const res = await rawPost(
      `${BASE}/user/api/v1/checkin`,
      {},
      {
        token: opts?.token !== undefined ? String(opts.token).trim() : requireToken(),
        deviceIdOverride: opts?.deviceIdOverride,
        modern: true,
        headers: { 'P-Sign-Type': 'V0' },
        signed: true,
      },
    );
    if (responseOk(res)) return res;
    const message = responseMessage(res, '签到失败');
    if (
      /\u5df2\u7b7e\u5230|\u91cd\u590d\u7b7e\u5230|\u5df2\u7ecf\u7b7e\u5230|\u5df2\u9886\u53d6|\u660e\u5929\u518d\u6765/.test(
        message,
      )
    ) {
      return {
        success: true,
        status: res?.status ?? res?.code ?? 200,
        message,
        content: res?.content || null,
        alreadyChecked: true,
      };
    }
    throw new Error(
      res?.status !== undefined || res?.code !== undefined
        ? `${message} (${res?.status ?? res?.code})`
        : message,
    );
  },

  async getCheckinToday(opts?: { token?: string; deviceIdOverride?: string }) {
    return pocketPost(
      `${BASE}/user/api/v1/checkin/check/today`,
      {},
      {
        token: opts?.token,
        deviceIdOverride: opts?.deviceIdOverride,
        modern: true,
        fallback: '获取今日签到状态失败',
      },
    );
  },

  async getNimLoginInfo() {
    try {
      const res = await pocketPost(
        `${BASE}/im/api/v1/im/userinfo`,
        {},
        {
          headers: createCheckinHeaders(),
          fallback: '获取云信凭证失败',
          timeout: 8000,
        },
      );
      if (res?.content) return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isPocketAuthError(msg)) throw err;
    }
    return tryPocketPost(
      [
        {
          url: `${BASE}/user/api/v1/user/info/reload`,
          payload: { from: 'appstart' },
          modern: true,
          label: 'reload modern',
        },
        {
          url: `${BASE}/user/api/v1/user/info/reload`,
          payload: { from: 'appstart' },
          label: 'reload legacy',
        },
        {
          url: `${BASE}/user/api/v1/user/info/home`,
          payload: {},
          modern: true,
          label: 'info home modern',
        },
        {
          url: `${BASE}/user/api/v1/user/info/home`,
          payload: {},
          label: 'info home legacy',
        },
      ],
      'get self user info failed',
      { perAttemptTimeout: 8000, deadlineMs: 16000 },
    );
  },

  async getUserProfile(userId: string) {
    const id = Number(String(userId || '').trim());
    if (!Number.isFinite(id) || id <= 0) throw new Error('missing userId');

    return tryPocketPost(
      [
        {
          url: `${BASE}/user/api/v1/user/info/home`,
          payload: { userId: id },
          headers: createPocketAndroidHeaders(),
          label: 'user home',
        },
        {
          url: `${BASE}/user/api/v1/user/info/home`,
          payload: { userId: id },
          modern: true,
          label: 'user home(ios)',
        },
        {
          url: `${BASE}/user/api/v1/user/info`,
          payload: { userId: id },
          label: 'user info',
        },
      ],
      'get user profile failed',
    );
  },

  async switchBigSmall(targetUserId: string) {
    return pocketPost(
      `${BASE}/user/api/v1/bigsmall/switch/user`,
      { toUserId: String(targetUserId) },
      { fallback: '切换账号失败' },
    );
  },

  async getStarServerMap() {
    return pocketPost(
      `${BASE}/im/api/v1/team/star/server/map/get`,
      {},
      {
        modern: true,
        fallback: '获取成员房间映射失败',
      },
    );
  },

  async getUserMoney() {
    return pocketPost(
      `${BASE}/user/api/v1/user/money`,
      {},
      { modern: true, fallback: '获取余额失败' },
    );
  },

  async getGroupTeamStar(payload: WireRecord = {}) {
    return pocketPost(`${BASE}/user/api/v1/client/update/group_team_star`, payload || {}, {
      modern: true,
      tokenRequired: false,
      fallback: '获取官方成员列表失败',
    });
  },

  async getFollowedIds(token?: string) {
    const cleanToken = token !== undefined ? normalizePocketToken(token) : undefined;
    try {
      return await pocketPost(
        `${BASE}/user/api/v1/friendships/friends/id`,
        {},
        {
          ...(cleanToken !== undefined ? { token: cleanToken } : {}),
          headers: createCheckinHeaders(),
          fallback: '获取关注房间失败',
        },
      );
    } catch {
      return pocketPost(
        `${BASE}/user/api/v1/friendships/friends/id`,
        {},
        {
          ...(cleanToken !== undefined ? { token: cleanToken } : {}),
          headers: createCheckinHeaders(),
          preserveHeaders: true,
          fallback: '获取关注房间失败',
        },
      );
    }
  },

  async followMember(memberId: string) {
    return pocketPost(
      `${BASE}/user/api/v2/friendships/friends/add`,
      { toSourceId: safeNumber(memberId), toType: 1 },
      { headers: createCheckinHeaders(), fallback: '关注失败' },
    );
  },

  async unfollowMember(memberId: string) {
    return pocketPost(
      `${BASE}/user/api/v2/friendships/friends/remove`,
      { toSourceId: safeNumber(memberId), toType: 1 },
      { headers: createCheckinHeaders(), fallback: '取消关注失败' },
    );
  },

  async getFollowingList(nextId: string | number = 0, limit = 30) {
    const cursor = safeNumber(nextId || 0);
    const size = Math.max(1, Math.min(100, Number(limit) || 30));
    return tryPocketPost(
      [
        {
          url: `${BASE}/user/api/v1/friendships/friends`,
          payload: { limit: size, nextId: cursor },
          modern: true,
          label: 'friends modern',
        },
        {
          url: `${BASE}/user/api/v1/friendships/friends`,
          payload: { limit: size, nextId: cursor },
          headers: createPocketAndroidHeaders(),
          label: 'friends android',
        },
      ],
      '获取关注列表失败',
      { perAttemptTimeout: 10000, deadlineMs: 18000 },
    );
  },

  async getFollowersList(nextId: string | number = 0, limit = 30) {
    const cursor = safeNumber(nextId || 0);
    const size = Math.max(1, Math.min(100, Number(limit) || 30));
    return tryPocketPost(
      [
        {
          url: `${BASE}/user/api/v1/friendships/followers`,
          payload: { limit: size, nextId: cursor },
          modern: true,
          label: 'followers modern',
        },
        {
          url: `${BASE}/user/api/v1/friendships/followers`,
          payload: { limit: size, nextId: cursor },
          headers: createPocketAndroidHeaders(),
          label: 'followers android',
        },
      ],
      '获取粉丝列表失败',
      { perAttemptTimeout: 10000, deadlineMs: 18000 },
    );
  },

  async getLastMessages(serverIdList: number[]) {
    return pocketPost(
      `${BASE}/im/api/v1/team/classic/last/message/get`,
      {
        serverIdList: serverIdList.map(Number).filter((item) => Number.isFinite(item) && item > 0),
      },
      { fallback: '获取最新消息失败' },
    );
  },

  async getEssenceMessages(params: { channelId: string }) {
    const channelId = String(params.channelId || '');
    if (!channelId) throw new Error('missing channelId');
    return pocketPost(
      `${BASE}/im/api/v1/team/essence/message/list`,
      { channelId: String(channelId) },
      { fallback: '获取精华消息失败' },
    );
  },

  async getRoomMessages(params: {
    channelId: string;
    serverId: string;
    nextTime?: number;
    fetchAll?: boolean;
    limit?: number;
    fallbackChannelId?: string;
  }) {
    const channelId = String(params.channelId || '');
    const fallbackCid = params.fallbackChannelId ? String(params.fallbackChannelId) : '';
    const originalServerId = String(params.serverId || '');
    if (!channelId) throw new Error('missing channelId');

    const resolvedServerId =
      originalServerId && originalServerId !== '0' ? '' : await resolveServerId(channelId);
    const serverIds = [originalServerId, resolvedServerId]
      .map((item) => String(item || ''))
      .filter((item, index, arr) => item && item !== '0' && arr.indexOf(item) === index);
    if (serverIds.length) rememberServerId(channelId, serverIds[0]);

    const urls = params.fetchAll
      ? [
          { url: `${BASE}/im/api/v1/team/message/list/all`, mode: 'all' },
          { url: `${BASE}/im/api/v1/team/message/list/homeowner`, mode: 'owner-fallback' },
        ]
      : [{ url: `${BASE}/im/api/v1/team/message/list/homeowner`, mode: 'owner' }];
    const attempts: Array<{
      url: string;
      payload: WireRecord;
      modern?: boolean;
      signed?: boolean;
      label: string;
    }> = [];
    const limit = params.limit || 100;
    const next = params.nextTime || 0;

    const cids = [channelId, ...(fallbackCid && fallbackCid !== channelId ? [fallbackCid] : [])];
    for (const cid of cids) {
      const svrs = serverIds;
      for (const serverId of svrs.length ? svrs : ['']) {
        const sid = String(serverId || '');
        if (!sid || sid === '0') continue;
        for (const entry of urls) {
          attempts.push({
            url: entry.url,
            payload: {
              channelId: safeNumber(cid),
              serverId: safeNumber(sid),
              nextTime: next,
              limit,
            },
            label: `${entry.mode} num ch=${cid} srv=${sid}`,
          });
          attempts.push({
            url: entry.url,
            payload: { channelId: String(cid), serverId: String(sid), nextTime: next, limit },
            label: `${entry.mode} str ch=${cid} srv=${sid}`,
          });
          attempts.push({
            url: entry.url,
            payload: {
              channelId: safeNumber(cid),
              serverId: safeNumber(sid),
              nextTime: next,
              limit,
            },
            modern: true,
            label: `${entry.mode} mod ch=${cid} srv=${sid}`,
          });
        }
      }
    }
    if (!attempts.length) throw new Error('missing serverId');

    return tryPocketPost(attempts, 'get room messages failed', {
      perAttemptTimeout: 8000,
      deadlineMs: 24000,
    });
  },

  /**
   * 严格仅请求 /im/api/v1/team/message/list/all（包含粉丝与本人消息），绝不静默降级到 /homeowner。
   * 用于转发消息排查与拉黑（403）房间识别。
   */
  async getRoomAllMessagesStrict(params: {
    channelId: string;
    serverId: string;
    nextTime?: number;
    limit?: number;
  }) {
    const channelId = String(params.channelId || '').trim();
    const originalServerId = String(params.serverId || '').trim();
    if (!channelId || channelId === '0') throw new Error('missing channelId');
    const resolvedServerId =
      originalServerId && originalServerId !== '0'
        ? originalServerId
        : await resolveServerId(channelId);
    if (!resolvedServerId || resolvedServerId === '0') throw new Error('missing serverId');
    rememberServerId(channelId, resolvedServerId);

    const url = `${BASE}/im/api/v1/team/message/list/all`;
    const limit = params.limit || 100;
    const next = params.nextTime || 0;
    return tryPocketPost(
      [
        {
          url,
          payload: {
            channelId: safeNumber(channelId),
            serverId: safeNumber(resolvedServerId),
            nextTime: next,
            limit,
          },
          label: `all-strict num ch=${channelId} srv=${resolvedServerId}`,
        },
        {
          url,
          payload: {
            channelId: String(channelId),
            serverId: String(resolvedServerId),
            nextTime: next,
            limit,
          },
          label: `all-strict str ch=${channelId} srv=${resolvedServerId}`,
        },
      ],
      'get room all messages failed',
      {
        perAttemptTimeout: 8000,
        deadlineMs: 16000,
      },
    );
  },

  async getLatestRoomMessage(params: {
    channelId: string;
    serverId: string;
    fetchAll?: boolean;
    timeout?: number;
  }) {
    const channelId = String(params.channelId || '').trim();
    if (!channelId || channelId === '0') return null;
    const originalServerId = String(params.serverId || '').trim();
    const resolvedServerId =
      originalServerId && originalServerId !== '0'
        ? originalServerId
        : await resolveServerId(channelId);
    if (!resolvedServerId || resolvedServerId === '0') return null;
    if (!originalServerId || originalServerId === '0') {
      rememberServerId(channelId, resolvedServerId);
    }
    const url = params.fetchAll
      ? `${BASE}/im/api/v1/team/message/list/all`
      : `${BASE}/im/api/v1/team/message/list/homeowner`;
    return pocketPost(
      url,
      {
        channelId: safeNumber(channelId),
        serverId: safeNumber(resolvedServerId),
        nextTime: 0,
        limit: 1,
      },
      {
        timeout: params.timeout ?? 4500,
        fallback: 'get latest room message failed',
      },
    );
  },

  async resolveRoomServerId(channelId: string | number): Promise<string> {
    const cid = String(channelId || '');
    if (!cid) return '';
    try {
      const sid = await resolveServerId(cid);
      if (sid && sid !== '0') {
        rememberServerId(cid, sid);
        return sid;
      }
    } catch {}
    return '';
  },

  async getRoomInfo(channelId: string) {
    return pocketPost(
      `${BASE}/im/api/v1/im/team/room/info`,
      { channelId: String(channelId) },
      { fallback: '获取房间信息失败' },
    );
  },

  async getRoomGateInfo(channelId: string): Promise<RoomGateInfo> {
    const token = requireToken();
    const res = await rawPost(
      `${BASE}/im/api/v1/im/team/room/info`,
      { channelId: String(channelId) },
      { token },
    );
    const status = Number(
      (res as ApiEnvelope | null | undefined)?.status ??
        (res as ApiEnvelope | null | undefined)?.code ??
        NaN,
    );
    const detail = responseMessage(res, '');
    if (
      res &&
      (status === 401 || (status >= 401000 && status <= 401999) || isPocketAuthError(detail))
    ) {
      const err = new Error(
        Number.isFinite(status) && status !== 200 && status !== 0
          ? `${detail || '登录已失效'} (${status})`
          : detail || '登录已失效',
      ) as Error & { apiStatus?: number };
      if (Number.isFinite(status)) err.apiStatus = status;
      throw err;
    }
    return parseRoomGateResponse(res);
  },

  async verifyRoomQuestionAnswer(questionId: string, answer: string) {
    const qid = String(questionId || '').trim();
    const ans = String(answer || '').trim();
    if (!qid) throw new Error('缺少验证问题 ID');
    if (!ans) throw new Error('请输入暗号答案');
    return pocketPost(
      `${BASE}/im/api/v1/team/channel/question/answer/verify`,
      {
        questionId: qid,
        answer: ans,
      },
      { fallback: '暗号验证失败' },
    );
  },

  async getRoomMeta(
    channelId: string | number,
    fallbackChannelId?: string | number,
    serverId?: string | number,
  ): Promise<{
    name: string;
    bg: string;
    ok: boolean;
    bgAuthoritative: boolean;
    siblings: Record<string, { name: string; bg: string }>;
  }> {
    const cid = String(channelId || '').trim();
    const fbCid =
      fallbackChannelId !== undefined && fallbackChannelId !== null
        ? String(fallbackChannelId).trim()
        : '';

    let resolvedSid = serverId;
    if (!resolvedSid || String(resolvedSid) === '0' || String(resolvedSid) === '') {
      try {
        const s = await resolveServerId(cid);
        if (s && s !== '0') {
          resolvedSid = s;
          rememberServerId(cid, s);
        }
      } catch {}
    }

    const normBg = (raw: unknown): string => {
      const s = String(raw ?? '')
        .trim()
        .replace(/\\\//g, '/');
      if (!s) return '';
      if (/^(?:https?:)?\/\//i.test(s) || s.startsWith('/')) return normalizeUrl(s);
      return normalizeUrl(`/${s}`);
    };

    const pickBg = (o: WireRecord | null | undefined): string => {
      if (!o || typeof o !== 'object') return '';
      return String(
        o.bgImg ||
          o.bgImgUrl ||
          o.backgroundImg ||
          o.backgroundImgUrl ||
          o.backImg ||
          o.backImgUrl ||
          o.homeBgImg ||
          o.homeBgImgUrl ||
          o.bannerUrl ||
          o.serverBgWallImg ||
          o.bgWallImg ||
          o.roomBgImg ||
          o.bgPath ||
          o.bgUrl ||
          '',
      );
    };

    const siblings: Record<string, { name: string; bg: string }> = {};
    const recordSibling = (sibCid: unknown, name: string, bg: string) => {
      const key = String(sibCid ?? '').trim();
      if (!key || key === '0' || key === 'undefined') return;
      const n = String(name || '').trim();
      const b = normBg(bg);
      if (!n && !b) return;
      const prev = siblings[key];
      siblings[key] = { name: n || prev?.name || '', bg: b || prev?.bg || '' };
    };

    const tryRoomInfo = async (
      target: string,
    ): Promise<{ name: string; bg: string; ok: boolean }> => {
      const res = await this.getRoomInfo(target).catch(() => null);
      const ok = Boolean(res) && (!res?.status || Number(res.status) === 200);
      if (!ok) return { name: '', bg: '', ok: false };
      const content = (res?.content || res?.data || {}) as WireRecord;
      const ci = (content.channelInfo || {}) as WireRecord;
      const list = Array.isArray(content.channelInfoList)
        ? (content.channelInfoList as WireRecord[])
        : [];
      const hit = list.find((c) => String(c?.channelId) === target);
      const name = String(ci.channelName || hit?.channelName || '').trim();
      const rawBg =
        pickBg(ci) ||
        pickBg(hit) ||
        pickBg(content.userChatConfig as WireRecord) ||
        pickBg(content.roomInfo as WireRecord) ||
        pickBg(content.chatServerInfo as WireRecord) ||
        pickBg(content.serverInfo as WireRecord) ||
        pickBg(content);
      for (let i = 0; i < list.length; i += 1) {
        const c = list[i];
        recordSibling(c?.channelId, String(c?.channelName || ''), pickBg(c));
      }
      return { name, bg: normBg(rawBg), ok: true };
    };

    const primary = cid ? await tryRoomInfo(cid) : { name: '', bg: '', ok: false };
    let meta = { name: primary.name, bg: primary.bg };
    let seineOk = false;
    let fallbackOk = false;

    if (
      (!meta.bg || !meta.name) &&
      resolvedSid !== undefined &&
      resolvedSid !== null &&
      String(resolvedSid) !== '' &&
      String(resolvedSid) !== '0'
    ) {
      try {
        const res = await this.getSeineServerDetail(Number(resolvedSid)).catch(() => null);
        seineOk = Boolean(res) && (!res?.status || Number(res.status) === 200);
        if (seineOk) {
          const content = (res?.content || res?.data || {}) as WireRecord;
          const list: WireRecord[] = Array.isArray(content.channelInfoList)
            ? (content.channelInfoList as WireRecord[])
            : [];
          const si = (content.chatServerInfo || {}) as WireRecord;
          const serverBg = pickBg(si);
          for (let i = 0; i < list.length; i += 1) {
            const c = list[i];
            recordSibling(c?.channelId, String(c?.channelName || ''), pickBg(c));
          }
          const exactHit = list.find((c) => String(c?.channelId) === cid);
          const fallbackHit =
            fbCid && fbCid !== cid ? list.find((c) => String(c?.channelId) === fbCid) : undefined;
          const isSmallFallback = Boolean(fbCid && fbCid !== cid);
          const bg =
            meta.bg ||
            normBg(
              pickBg(exactHit) || (isSmallFallback ? pickBg(fallbackHit) || serverBg : serverBg),
            );
          const name = meta.name || (exactHit ? String(exactHit.channelName || '').trim() : '');
          meta = { name, bg };
        }
      } catch {}
    }

    if (!meta.bg && fbCid && fbCid !== cid) {
      const fb = await tryRoomInfo(fbCid).catch(() => ({ name: '', bg: '', ok: false }));
      fallbackOk = fb.ok;
      if (fb.name || fb.bg) recordSibling(fbCid, fb.name, fb.bg);
      if (fb.bg) meta = { name: meta.name, bg: fb.bg };
    }

    const ok = primary.ok || seineOk || fallbackOk;
    const bgAuthoritative =
      primary.ok && (Boolean(meta.bg) || !fbCid || fbCid === cid || fallbackOk || seineOk);
    return { name: meta.name, bg: meta.bg, ok, bgAuthoritative, siblings };
  },

  async getRoomAlbum(params: { channelId: string; nextTime?: number }) {
    return pocketPost(
      `${BASE}/im/api/v1/team/msg/list/img`,
      {
        channelId: String(params.channelId),
        nextTime: params.nextTime || 0,
      },
      { fallback: '获取房间相册失败' },
    );
  },

  async getPrivateMessageList(lastTime = 0, limit = 20) {
    const parsedLastTime = Number(lastTime);
    const parsedLimit = Number(limit);
    return pocketPost(
      `${BASE}/message/api/v1/user/message/list`,
      {
        lastTime:
          Number.isFinite(parsedLastTime) && parsedLastTime > 0 ? Math.floor(parsedLastTime) : 0,
        limit: Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.floor(parsedLimit) : 20,
      },
      { modern: true, fallback: '获取私信列表失败' },
    );
  },

  async getRoomExpressionList(ownerId: string, serverType: number) {
    return pocketPost(
      `${BASE}/im/api/v2/auth/manager/getExpressionList`,
      {
        ownerId: String(ownerId),
        serverType: Number(serverType) || 0,
      },
      { modern: true, fallback: '获取房间表情包失败' },
    );
  },

  async getPrivateMessageDetail(targetUserId: string, lastTime = 0, limit = 20) {
    const parsedLastTime = Number(lastTime);
    const parsedLimit = Number(limit);
    return pocketPost(
      `${BASE}/message/api/v1/user/message/info`,
      {
        lastTime:
          Number.isFinite(parsedLastTime) && parsedLastTime > 0 ? Math.floor(parsedLastTime) : 0,
        limit: Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.floor(parsedLimit) : 20,
        targetUserId: String(targetUserId),
      },
      { modern: true, fallback: '获取私信详情失败' },
    );
  },

  async sendPrivateMessageReply(targetUserId: string, text: string) {
    return pocketPost(
      `${BASE}/message/api/v1/user/message/reply`,
      {
        messageType: 'TEXT',
        text: String(text),
        targetUserId: String(targetUserId),
      },
      { modern: true, fallback: '发送私信失败' },
    );
  },

  async getFlipList(beginLimit = 0, limit = 20, memberId = '', status = 0) {
    return pocketPost(
      `${BASE}/idolanswer/api/idolanswer/v1/user/question/list`,
      {
        status: Number(status) || 0,
        beginLimit,
        limit,
        memberId: String(memberId || '').trim(),
      },
      { fallback: '获取翻牌记录失败' },
    );
  },

  async getFlipPrices(memberId: string) {
    return pocketPost(
      `${BASE}/idolanswer/api/idolanswer/v2/custom/index`,
      {
        memberId: String(memberId),
      },
      { fallback: '获取翻牌类型失败' },
    );
  },

  async sendFlipQuestion(payload: WireRecord) {
    return pocketPost(`${BASE}/idolanswer/api/idolanswer/v1/user/question`, payload, {
      fallback: '发送翻牌失败',
    });
  },

  async operateFlipQuestion(questionId: string, opType = 1, memberId = '') {
    const trimmedMemberId = String(memberId || '').trim();
    return pocketPost(
      `${BASE}/idolanswer/api/idolanswer/v1/user/question/operate`,
      {
        questionId: String(questionId),
        ...(trimmedMemberId ? { memberId: trimmedMemberId } : {}),
        opType,
        operateType: opType,
      },
      { fallback: '操作翻牌失败' },
    );
  },

  async getStarArchives(memberId: number): Promise<any> {
    return pocketPost(
      `${BASE}/user/api/v1/user/star/archives`,
      { memberId: Number(memberId) },
      { tokenRequired: false, fallback: '获取成员档案失败' },
    );
  },

  async getStarHistory(memberId: number) {
    return pocketPost(
      `${BASE}/user/api/v1/user/star/history`,
      {
        memberId: Number(memberId),
        limit: 100,
        lastTime: 0,
      },
      { tokenRequired: false, fallback: '获取成员历史失败' },
    );
  },

  async getOpenLive(params: { memberId: string; nextTime?: number }) {
    const memberId = String(params.memberId || '');
    if (!memberId) throw new Error('missing memberId');
    return tryPocketPost(
      [
        {
          url: `${BASE}/im/api/v1/chatroom/msg/list/aim/type`,
          payload: {
            extMsgType: 'OPEN_LIVE',
            roomId: '',
            ownerId: memberId,
            nextTime: Number(params.nextTime) || 0,
          },
          label: 'openlive',
        },
        {
          url: `${BASE}/im/api/v1/chatroom/msg/list/aim/type`,
          payload: {
            extMsgType: 'OPEN_LIVE',
            roomId: '',
            ownerId: memberId,
            nextTime: Number(params.nextTime) || 0,
          },
          signed: false,
          label: 'openlive unsigned',
        },
      ],
      '获取成员公演失败',
    );
  },

  async getOpenLiveOne(liveId: string, withViewerSession = false) {
    return tryPocketPost(
      buildLiveOneAttempts('getOpenLiveOne', liveId, 'open live one', true),
      '获取公演详情失败',
      { withViewerSession },
    );
  },

  async getRoomFlipUser(questionId: string, answerId: string) {
    if (!/^[1-9]\d{0,31}$/.test(questionId) || !/^[1-9]\d{0,31}$/.test(answerId))
      throw new Error('翻牌编号无效');
    return pocketPost(
      `${BASE}/idolanswer/api/idolanswer/v1/question_answer/detail`,
      { questionId, answerId },
      { fallback: '获取翻牌提问者失败' },
    );
  },

  async getOpenLiveMemberRank(liveId: string) {
    if (!liveId) throw new Error('缺少公演 ID');
    return pocketPost(
      `${BASE}/live/api/v1/live/getOpenLiveMemberRank`,
      { liveId },
      { fallback: '获取公演成员失败' },
    );
  },

  async getOpenLiveStream(liveId: string, streamType: number, streamProtocol?: 'HLS' | 'FLV') {
    const id = String(liveId || '').trim();
    if (!id) throw new Error('缺少公演 ID');
    const protocol = streamProtocol || (isIosRuntime() ? 'HLS' : 'FLV');
    return tryPocketPost(
      [
        {
          url: `${BASE}/live/api/v1/live/getlivestream`,
          payload: {
            liveId: id,
            streamType: Number(streamType),
            streamProtocol: protocol,
          },
          tokenRequired: false,
          label: 'open live stream',
        },
      ],
      '获取公演直播流失败',
      { withViewerSession: true },
    );
  },

  async getLiveOne(liveId: string, withViewerSession = false) {
    return tryPocketPost(
      buildLiveOneAttempts('getLiveOne', liveId, 'live one'),
      '获取直播详情失败',
      { withViewerSession },
    );
  },

  async getLiveChatroom(liveId: string): Promise<{
    roomId: string;
    sourceId: string;
    title: string;
    audience?: string;
    rankAvatars?: string[];
    hostId?: string;
    hostName?: string;
    hostAvatar?: string;
    micUsers?: any[];
    hasPkSnapshot?: boolean;
    pkInfo?: { active: boolean; pkId?: string; users: any[]; countdownMs?: number };
  } | null> {
    const id = String(liveId || '');
    if (!id) return null;
    try {
      // 仅进入直播间时关联观看账号，后台探测直播状态仍使用公开详情。
      const res = await pocketApi.getLiveOne(id, true);
      const content = ((res && (res.content || res.data)) || {}) as WireRecord;
      const roomId = String(content.roomId || content.chatroomId || content.chatRoomId || '');
      const rawPk =
        content.pkInfo && typeof content.pkInfo === 'object'
          ? (content.pkInfo as WireRecord)
          : null;
      const micUsers = Array.isArray(content.multiMicUserInfoList)
        ? content.multiMicUserInfoList
        : [];
      const pkUsers =
        Array.isArray(rawPk?.pkUserInfoList) && rawPk.pkUserInfoList.length
          ? rawPk.pkUserInfoList
          : visibleMicUsers(micUsers);
      const pkIdRaw =
        rawPk?.pkId !== undefined && rawPk?.pkId !== null ? String(rawPk.pkId).trim() : '';
      const rawCountdown = rawPk?.countdown ?? rawPk?.pkCountdown ?? rawPk?.endTime;
      const countdownNum =
        rawCountdown !== null && rawCountdown !== undefined && rawCountdown !== ''
          ? Number(rawCountdown)
          : NaN;
      const countdownMs =
        Number.isFinite(countdownNum) && countdownNum > 0
          ? countdownNum < 86_400
            ? Date.now() + Math.round(countdownNum * 1000)
            : countdownNum < 1_000_000_000
              ? Date.now() + Math.round(countdownNum)
              : countdownNum < 100_000_000_000
                ? Math.round(countdownNum * 1000)
                : Math.round(countdownNum)
          : undefined;
      const flag = rawPk?.inMicrophonePkConnection ?? content.inMicrophonePkConnection;
      const pkActive = flag === true || flag === 1 || flag === '1' || flag === 'true';
      return {
        roomId,
        sourceId: id,
        title: String(content.title || content.liveTitle || ''),
        hostId:
          pickText(content, ['user.userId', 'user.id', 'userId', 'ownerId', 'starId']) || undefined,
        hostName:
          pickText(content, [
            'user.userName',
            'user.nickName',
            'user.nickname',
            'nickname',
            'ownerName',
          ]) || undefined,
        hostAvatar:
          pickText(content, ['user.userAvatar', 'user.avatar', 'avatar', 'headImg']) || undefined,
        audience:
          pickText(content, ['onlineNum', 'onlineCount', 'onlineUserCount', 'viewerCount']) ||
          undefined,
        rankAvatars: Array.isArray(content.topUser)
          ? (content.topUser as WireRecord[])
              .slice(0, 3)
              .map((row) =>
                normalizeUrl(
                  pickText(row, ['user.userAvatar', 'user.avatar', 'userInfo.avatar', 'avatar']),
                ),
              )
              .filter(Boolean)
          : undefined,
        ...(Array.isArray(content.multiMicUserInfoList) || content.inMicrophoneConnection === false
          ? { micUsers }
          : {}),
        hasPkSnapshot: flag !== undefined || content.pkInfo === null,
        ...(pkActive
          ? {
              pkInfo: {
                active: true,
                pkId: pkIdRaw && pkIdRaw !== '0' ? pkIdRaw : undefined,
                users: pkUsers,
                ...(countdownMs ? { countdownMs } : {}),
              },
            }
          : {}),
      };
    } catch {
      return null;
    }
  },

  async getLiveBarrage(liveId: string): Promise<
    Array<{
      messageId: string;
      content: string;
      color: string;
      time: number;
      user: string;
      userId?: string;
      avatar?: string;
      level?: number;
    }>
  > {
    const id = String(liveId || '');
    if (!id) return [];
    try {
      const res = await tryPocketPost(
        [
          {
            url: `${BASE}/live/api/v1/live/barrage/list`,
            payload: { liveId: id, time: 0 },
            tokenRequired: false,
            label: 'barrage',
          },
          {
            url: `${BASE}/live/api/v1/live/barrage/list`,
            payload: { liveId: id, lastTime: 0 },
            tokenRequired: false,
            label: 'barrage lastTime',
          },
        ],
        '获取弹幕失败',
      );
      const infos = unwrapList(res, [
        'content.barrageInfos',
        'content.list',
        'content.data',
        'barrageInfos',
        'data.barrageInfos',
        'list',
      ]) as WireRecord[];
      return infos.map((b) => ({
        messageId: String(b.messageId || b.id || ''),
        content: String(b.content || b.msg || b.text || ''),
        color: String(b.color || ''),
        time: Number(b.time || b.t || 0) || 0,
        user:
          pickText(b, [
            'user.nickName',
            'user.nickname',
            'user.userName',
            'userInfo.nickName',
            'userInfo.nickname',
            'userInfo.userName',
            'nickName',
            'userName',
            'name',
          ]) || (typeof b.user === 'string' ? b.user : ''),
        userId:
          pickText(b, [
            'user.userId',
            'user.id',
            'userInfo.userId',
            'userInfo.id',
            'userId',
            'uid',
          ]) || undefined,
        avatar:
          pickText(b, [
            'user.avatar',
            'user.userAvatar',
            'user.avatarUrl',
            'user.headImg',
            'userInfo.avatar',
            'userInfo.userAvatar',
            'userInfo.avatarUrl',
            'userInfo.headImg',
            'avatar',
            'userAvatar',
            'avatarUrl',
            'headImg',
          ]) || undefined,
        level:
          Number(
            b.user?.level ??
              b.user?.userLevel ??
              b.userInfo?.level ??
              b.userInfo?.userLevel ??
              b.level ??
              b.userLevel,
          ) || undefined,
      }));
    } catch {
      return [];
    }
  },

  async getLiveLrc(liveId: string): Promise<string | null> {
    const id = String(liveId || '');
    if (!id) return null;
    try {
      const one: ApiEnvelope = await pocketApi.getLiveOne(id);
      const content = ((one && (one.content || one)) || {}) as WireRecord;
      const lrcUrl: string = String(content.msgFilePath || content.lrcUrl || '');
      if (!lrcUrl) return null;
      const normalizedLrc = normalizeUrl(lrcUrl);
      const url = /^https?:\/\//i.test(normalizedLrc)
        ? normalizedLrc
        : `${BASE}${lrcUrl.startsWith('/') ? '' : '/'}${lrcUrl}`;
      const res = await fetchWithTimeout(url, {}, 10000);
      if (!res.ok) return null;
      const text = await res.text();
      return text && text.trim() ? text : null;
    } catch {
      return null;
    }
  },

  async getOpenLivePublicList(params: { groupId?: number; next?: number; record?: boolean }) {
    return pocketPost(
      `${BASE}/live/api/v1/live/getOpenLiveList`,
      {
        groupId: params.groupId ?? 0,
        debug: false,
        next: params.next ?? 0,
        record: !!params.record,
      },
      { tokenRequired: false, fallback: '获取公演列表失败' },
    );
  },

  async getMemberPhotos(memberId: string, page = 0, size = 20) {
    return pocketPost(
      `${BASE}/idolanswer/api/idolanswer/v1/user/nft/user_nft_list`,
      {
        starId: safeNumber(memberId),
        size,
        page,
      },
      { tokenRequired: false, fallback: '获取个人相册失败' },
    );
  },

  async getLiveList(params: {
    groupId?: number;
    liveType?: number;
    page?: number;
    record?: boolean;
    debug?: boolean;
    next?: number;
    size?: number;
    userId?: number | string;
  }) {
    const payload: WireRecord = {
      groupId: params.groupId ?? 0,
      debug: params.debug ?? false,
      liveType: params.liveType ?? 0,
      next: params.next ?? 0,
      record: params.record ?? false,
    };

    if (params.userId !== undefined && params.userId !== null && params.userId !== '') {
      payload.userId = Number(params.userId) || String(params.userId);
    }
    if (params.page !== undefined) payload.page = params.page;
    if (params.size !== undefined) payload.size = params.size;
    return pocketPost(`${BASE}/live/api/v1/live/getLiveList`, payload, {
      tokenRequired: false,
      fallback: '获取直播列表失败',
    });
  },

  async serverSearch(searchContent: string) {
    return pocketPost(
      `${BASE}/im/api/v1/im/server/search`,
      { searchContent: String(searchContent || '').trim() },
      { fallback: '搜索失败' },
    );
  },

  async serverJump(starId: number | string) {
    return pocketPost(
      `${BASE}/im/api/v1/im/server/jump`,
      { starId: Number(starId), targetType: 1 },
      { fallback: '获取房间信息失败' },
    );
  },

  async operateRoomVoice(params: { channelId: string; serverId: string }) {
    const channelId = String(params.channelId || '');
    const hadServerId = Boolean(params.serverId && String(params.serverId) !== '0');
    let serverId = String(params.serverId || '');
    if (!hadServerId) {
      serverId = await resolveServerId(channelId);
      rememberServerId(channelId, serverId);
    }
    return pocketPost(
      `${BASE}/im/api/v1/team/voice/operate`,
      {
        channelId: safeNumber(channelId),
        serverId: safeNumber(serverId),
        operateCode: 2,
      },
      { fallback: '获取房间电台失败' },
    );
  },

  async sendGift(params: {
    giftId: string;
    liveId: string;
    acceptUserId: string;
    giftNum?: number;
    crm?: string;
    sendToRoomId?: string;
    businessCode?: number;
    isPocketGift?: number | boolean;
  }) {
    const crm = String(params.crm || '').trim();
    const sendToRoomId = String(params.sendToRoomId || '').trim();
    return pocketPost(
      `${BASE}/gift/api/v1/gift/send`,
      {
        giftId: String(params.giftId),
        acceptUserId: String(params.acceptUserId),
        giftNum: Number(params.giftNum) || 1,
        businessCode: Number(params.businessCode ?? 0),
        businessId: String(params.liveId),
        isPocketGift: params.isPocketGift ? 1 : 0,
        ...(crm ? { crm } : sendToRoomId ? { sendToRoomId } : {}),
      },
      { modern: true, fallback: '送礼失败' },
    );
  },

  async getGiftList(liveId: string) {
    return pocketPost(
      `${BASE}/gift/api/v1/gift/list`,
      {
        businessId: String(liveId),
        giftType: 1,
      },
      { fallback: '获取礼物列表失败' },
    );
  },

  async getLiveGiftList(liveId: string, memberId: string) {
    return pocketPost(
      `${BASE}/gift/api/v1/gift/list`,
      {
        memberId: String(memberId),
        businessCode: 1,
        liveId: Number(liveId) || String(liveId),
      },
      { fallback: '获取礼物列表失败' },
    );
  },

  async getScoreGiftListByMember(memberId: string) {
    return pocketPost(
      `${BASE}/gift/api/v1/gift/list`,
      {
        memberId: String(memberId),
        businessCode: 5,
        giftType: 2,
      },
      { fallback: '获取礼物列表失败' },
    );
  },

  async getGiftListByType(liveId: string, giftType = 1) {
    return pocketPost(
      `${BASE}/gift/api/v1/gift/list`,
      {
        businessId: String(liveId),
        giftType,
      },
      { fallback: '获取礼物列表失败' },
    );
  },

  async getGiftListByMember(memberId: string) {
    return pocketPost(
      `${BASE}/gift/api/v1/gift/list`,
      {
        memberId: String(memberId),
        businessCode: 5,
      },
      { fallback: '获取礼物列表失败' },
    );
  },

  async getOfficialGiftCatalog(memberId: string, businessCode: 0 | 5) {
    const cleanId = String(memberId ?? '').trim();
    if (!/^[1-9]\d{0,31}$/.test(cleanId) || (businessCode !== 0 && businessCode !== 5)) {
      throw new Error('缺少礼物目录参数');
    }
    return pocketPost(
      `${BASE}/gift/api/v1/gift/list`,
      {
        memberId: cleanId,
        businessCode,
      },
      { fallback: '获取礼物目录失败' },
    );
  },

  async getMemberRoomGiftContext(params: {
    serverId: string;
    channelId: string;
    bigChannelId?: string;
    memberId?: string;
  }) {
    const serverId = String(params.serverId || '');
    const channelId = String(params.channelId || '');
    if (!/^\d+$/.test(serverId) || !/^\d+$/.test(channelId)) throw new Error('缺少有效的房间 ID');

    const infoChannelId = String(params.bigChannelId || '') || channelId;
    let info: WireRecord | null = null;
    let sendGiftOk = true;
    try {
      const room: ApiEnvelope = await pocketPost(
        `${BASE}/im/api/v1/im/team/room/info`,
        { channelId: infoChannelId },
        { fallback: '获取房间信息失败' },
      );
      info = (room?.content?.channelInfo || null) as WireRecord | null;
      if (info) {
        if (String(info.serverId) !== serverId) throw new Error('房间信息已变化，请重新打开房间');
        if (Number(info.serverType) === 0)
          throw new Error('队伍房间暂不支持选择收礼成员，请进入成员房间送礼');
        sendGiftOk = room?.content?.userFunction?.sendGift !== false;
      }
    } catch (e: unknown) {
      if (!params.memberId) throw e;
      info = null;
    }
    if (!sendGiftOk) throw new Error('当前账号在此房间暂不能送礼');
    const memberId = String(info?.ownerId || params.memberId || '');
    if (!/^\d+$/.test(memberId)) throw new Error('缺少有效的收礼成员 ID');
    const account: ApiEnvelope = await pocketPost(
      `${BASE}/user/api/v1/user/info/reload`,
      { from: 'appstart' },
      { fallback: '获取账号信息失败' },
    );
    const userRole = Number(
      account?.content?.userInfo?.userRole ?? account?.content?.userRole ?? 0,
    );
    const [giftRes, receiveRes, moneyRes] = await Promise.all([
      pocketPost(
        `${BASE}/gift/api/v1/gift/list`,
        { memberId, businessCode: 5 },
        { fallback: '获取礼物列表失败' },
      ),
      pocketPost(
        `${BASE}/gift/api/v1/gift/get_receive_gift_state`,
        {
          moduleType: 2,
          starIds: memberId,
          msgType: [2, 3, 4, 5].includes(userRole) ? 2 : 1,
        },
        { fallback: '获取收礼状态失败' },
      ),
      pocketPost(`${BASE}/user/api/v1/user/money`, {}, { fallback: '获取余额失败' }),
    ]);
    const receive = receiveRes?.content || {};
    if (Number(receive.receiveGiftStatus) !== 1) {
      throw new Error(String(receive.receiveGiftTips || '该成员暂不能接收礼物'));
    }
    const moneyTotal = Number(moneyRes?.content?.moneyTotal);
    const gifts = parseGiftEntries(giftRes);
    return {
      target: {
        serverId,
        channelId,
        memberId,
        memberName: String(info?.ownerName || params.memberId || ''),
      },
      gifts,
      balance: Number.isFinite(moneyTotal) && moneyTotal >= 0 ? moneyTotal : null,
    };
  },

  async sendMemberRoomGift(params: {
    serverId: string;
    channelId: string;
    giftId: string;
    giftNum: number;
    isPocketGift?: number;
    unitPrice?: number;
    acceptUserId?: string;
    bigChannelId?: string;
    memberId?: string;
  }) {
    const ctx = await this.getMemberRoomGiftContext({
      serverId: params.serverId,
      channelId: params.channelId,
      bigChannelId: String(params.bigChannelId || '') || params.channelId,
      memberId: String(params.memberId || '') || params.acceptUserId || '',
    });
    if (params.acceptUserId && String(params.acceptUserId) !== ctx.target.memberId) {
      throw new Error('收礼成员已变化，请重新选择礼物');
    }
    const gift = ctx.gifts.find(
      (g) =>
        String(g.giftId) === String(params.giftId) &&
        Number(g.isPocketGift) === Number(params.isPocketGift || 0),
    );
    if (!gift) throw new Error('该礼物已不可用，请重新打开礼物面板');
    if (gift.money !== Number(params.unitPrice)) throw new Error('礼物价格已变化，请重新选择');
    if (
      gift.isPocketGift === 1
        ? params.giftNum > gift.stock
        : gift.money * params.giftNum > (ctx.balance ?? Number.POSITIVE_INFINITY)
    ) {
      throw new Error(gift.isPocketGift === 1 ? '背包礼物数量不足' : '鸡腿余额不足');
    }
    const res: ApiEnvelope = await pocketPost(
      `${BASE}/gift/api/v1/gift/send`,
      {
        acceptUserId: ctx.target.memberId,
        giftId: gift.giftId,
        giftNum: Number(params.giftNum),
        businessCode: 5,
        businessId: ctx.target.serverId,
        sendToRoomId: ctx.target.channelId,
        isPocketGift: gift.isPocketGift,
      },
      { modern: true, fallback: '送礼未成功，请检查余额和房间记录' },
    );
    const content = res?.content || {};
    const explicitEmpty = content.giftNum != null && !(Number(content.giftNum) > 0);
    if (explicitEmpty) throw new Error('官方未确认有效赠送，请检查余额和房间记录');
    return {
      balance:
        content.money != null && Number.isFinite(Number(content.money))
          ? Number(content.money)
          : null,
      target: ctx.target,
    };
  },

  async getOpenLiveGiftContext(liveId: string, acceptUserId: string) {
    const id = String(liveId || '').trim();
    const memberId = String(acceptUserId || '').trim();
    if (!id || !memberId) throw new Error('缺少有效的公演或成员 ID');
    const [giftRes, receiveRes, moneyRes] = await Promise.all([
      pocketPost(
        `${BASE}/gift/api/v1/gift/list`,
        {
          memberId,
          businessCode: 1,
          liveId: Number(id) || id,
        },
        { fallback: '获取礼物列表失败' },
      ),
      pocketPost(
        `${BASE}/gift/api/v1/gift/get_receive_gift_state`,
        {
          moduleType: 1,
          starIds: memberId,
          msgType: 1,
        },
        { fallback: '获取收礼状态失败' },
      ),
      pocketPost(`${BASE}/user/api/v1/user/money`, {}, { fallback: '获取余额失败' }),
    ]);
    const receive = (receiveRes?.content || {}) as WireRecord;
    const receiveEnabled = Number(receive.receiveGiftStatus) === 1;
    const receiveTips = String(receive.receiveGiftTips || '').trim();
    const moneyTotal = Number(moneyRes?.content?.moneyTotal);
    const balance = Number.isFinite(moneyTotal) && moneyTotal >= 0 ? moneyTotal : 0;
    const gifts = parseGiftEntries(giftRes);
    return {
      gifts,
      balance,
      receiveEnabled,
      ...(receiveTips ? { receiveTips } : {}),
    };
  },

  async sendOpenLiveGift(params: {
    liveId: string;
    acceptUserId: string;
    giftId: string;
    giftNum: number;
    unitPrice: number;
    isPocketGift?: boolean;
    crm?: string;
    sendToRoomId?: string;
  }) {
    const giftNum = Math.floor(Number(params.giftNum));
    if (!Number.isFinite(giftNum) || giftNum <= 0) {
      throw new Error('送礼数量无效');
    }
    const ctx = await this.getOpenLiveGiftContext(params.liveId, params.acceptUserId);
    if (!ctx.receiveEnabled) {
      throw new Error(ctx.receiveTips || '该成员暂不能接收礼物');
    }
    const wantPocket = params.isPocketGift ? 1 : 0;
    const gift = ctx.gifts.find(
      (g) => String(g.giftId) === String(params.giftId) && Number(g.isPocketGift) === wantPocket,
    );
    if (!gift) throw new Error('该礼物已不可用，请重新打开礼物面板');
    if (gift.money !== Number(params.unitPrice)) throw new Error('礼物价格已变化，请重新选择');
    if (gift.isPocketGift === 1 ? giftNum > gift.stock : gift.money * giftNum > ctx.balance) {
      throw new Error(gift.isPocketGift === 1 ? '背包礼物数量不足' : '鸡腿余额不足');
    }
    const res = await this.sendGift({
      giftId: gift.giftId,
      liveId: String(params.liveId),
      acceptUserId: String(params.acceptUserId),
      giftNum,
      businessCode: 1,
      isPocketGift: gift.isPocketGift,
      crm: params.crm,
      sendToRoomId: params.sendToRoomId,
    });
    const content = (res?.content || {}) as WireRecord;
    const explicitEmpty = content.giftNum != null && !(Number(content.giftNum) > 0);
    if (explicitEmpty) throw new Error('官方未确认有效赠送，请检查余额和送礼记录');
    return {
      balance:
        content.money != null && Number.isFinite(Number(content.money))
          ? Number(content.money)
          : null,
      response: res,
    };
  },

  async getLiveRank(liveId: string) {
    return pocketPost(
      `${BASE}/live/api/v2/live/getLiveRank`,
      {
        type: 1,
        liveId: String(liveId),
      },
      { fallback: '获取直播榜单失败' },
    );
  },

  async getLiveResult(liveId: string) {
    return pocketPost(
      `${BASE}/live/api/v1/live/result`,
      {
        liveId: String(liveId),
      },
      { tokenRequired: false, fallback: '获取直播结果失败' },
    );
  },

  async getTripList(
    params: {
      groupId?: number;
      memberId?: string;
      userId?: string;
      lastTime?: string;
      isMore?: boolean;
    } = {},
  ) {
    const payload: WireRecord = {
      lastTime: String(params.lastTime || '0'),
      groupId: Number(params.groupId) || 0,
      isMore: !!params.isMore,
    };
    if (params.memberId) payload.memberId = String(params.memberId);
    if (params.userId) payload.userId = String(params.userId);
    return pocketPost(`${BASE}/trip/api/trip/v1/list`, payload, { fallback: '获取行程失败' });
  },

  async getMeleeWeekRank(rankId: number, nextId?: string) {
    const payload: WireRecord = { rankId: Number(rankId) || 0 };
    if (nextId) payload.nextId = nextId;
    return pocketPost(`${BASE}/gift/api/v1/melee/rank/getMeleeWeekRank`, payload, {
      fallback: '获取乱斗周榜失败',
    });
  },

  async getMeleeRankPage(rankId?: number, nextId?: string) {
    const payload: WireRecord = {};
    if (rankId !== undefined && rankId !== null) payload.rankid = Number(rankId) || 0;
    if (nextId) payload.nextId = nextId;
    return pocketPost(`${BASE}/gift/api/v1/melee/rank/getMeleeRankPage`, payload, {
      fallback: '获取乱斗榜单失败',
    });
  },

  async getPersonMeleeRankPage(resId: number) {
    return pocketPost(
      `${BASE}/gift/api/v1/melee/rank/getPersonMeleeRankPage`,
      {
        resId: Number(resId) || 0,
      },
      { fallback: '获取成员鸡腿贡献榜失败' },
    );
  },

  async getMemberDynamic(params: { ownerId: string; nextTime?: number; roomId?: string }) {
    return pocketPost(
      `${BASE}/im/api/v1/chatroom/msg/list/aim/type`,
      {
        extMsgType: 'POST_INFO',
        roomId: String(params.roomId || ''),
        ownerId: String(params.ownerId),
        nextTime: Number(params.nextTime) || 0,
      },
      { fallback: '获取成员动态失败', headers: createWeiboHeaders(requireToken()) },
    );
  },

  async getMemberWeibo(params: { ownerId: string; nextTime?: number; roomId?: string }) {
    return pocketPost(
      `${BASE}/im/api/v1/chatroom/msg/list/aim/type`,
      {
        extMsgType: 'WEI_BO',
        roomId: String(params.roomId || ''),
        ownerId: String(params.ownerId),
        nextTime: Number(params.nextTime) || 0,
      },
      { fallback: '获取成员微博失败', headers: createWeiboHeaders(requireToken()) },
    );
  },

  async getMemberPostImages(userId: string, nextTime = 0) {
    return pocketPost(
      `${BASE}/posts/api/v1/posts/img/list`,
      {
        userId: String(userId),
        nextTime: Number(nextTime) || 0,
      },
      { fallback: '获取成员图片动态失败' },
    );
  },

  async getConversationPage(nextTime = 0, limit = 20) {
    return pocketPost(
      `${BASE}/im/api/v1/conversation/page`,
      {
        nextTime: Number(nextTime) || 0,
        limit: Number(limit) || 20,
      },
      { modern: true, fallback: '获取会话列表失败' },
    );
  },

  async getUserHomeInfo(userId?: string | number) {
    const payload: WireRecord = {};
    if (userId !== undefined && userId !== null && userId !== '') payload.userId = String(userId);
    return pocketPost(`${BASE}/user/api/v1/user/info/home`, payload, {
      modern: true,
      fallback: '获取用户主页信息失败',
    });
  },

  async getUnreadMessageCount() {
    return pocketPost(
      `${BASE}/message/api/v1/unread/message/num`,
      {},
      {
        modern: true,
        fallback: '获取未读消息数失败',
      },
    );
  },

  async getUserPictureFrames() {
    return pocketPost(
      `${BASE}/user/api/v1/user/get/picture/frame`,
      {},
      {
        modern: true,
        fallback: '获取头像框失败',
      },
    );
  },

  async setUserPictureFrame(pfId: number) {
    return pocketPost(
      `${BASE}/user/api/v1/user/modify/picture/frame`,
      { pfId },
      {
        modern: true,
        fallback: '设置口袋账号头像框失败',
      },
    );
  },

  async getUserBadges() {
    return pocketPost(
      `${BASE}/user/api/v1/user/badge`,
      {},
      {
        modern: true,
        fallback: '获取勋章失败',
      },
    );
  },

  async showUserBadge(badgeId: string | number) {
    return pocketPost(
      `${BASE}/user/api/v1/user/badge/show`,
      { badgeId: Number(badgeId) || 0 },
      {
        modern: true,
        fallback: '设置展示徽章失败',
      },
    );
  },

  async hideUserBadge(badgeId: string | number) {
    return pocketPost(
      `${BASE}/user/api/v1/user/badge/hidden`,
      { badgeId: Number(badgeId) || 0 },
      {
        modern: true,
        fallback: '取消展示徽章失败',
      },
    );
  },

  async getRoomBubbles() {
    return pocketPost(
      `${BASE}/im/api/v1/room/bubbleList`,
      {},
      {
        modern: true,
        fallback: '获取口袋官方消息气泡失败',
      },
    );
  },

  async getBubbleDbClient(clientTime = 0) {
    const ts =
      Number.isFinite(Number(clientTime)) && Number(clientTime) > 0
        ? Math.floor(Number(clientTime))
        : 0;
    return pocketGet(`${BASE}/im/api/v1/bubble/db/client?clientTime=${ts}`, {
      fallback: '同步官方气泡库失败',
    });
  },

  async getStarMemberList() {
    return pocketPost(
      `${BASE}/user/api/v1/star/member/list`,
      {},
      {
        tokenRequired: false,
        modern: true,
        fallback: '获取官方成员分队配色失败',
      },
    );
  },

  async getTeamTabList() {
    return pocketPost(
      `${BASE}/im/api/v1/im/team/tab/list`,
      {},
      {
        tokenRequired: false,
        modern: true,
        fallback: '获取官方分队标签失败',
      },
    );
  },

  async getAllStarAccids(clientTime = 0) {
    const ts =
      Number.isFinite(Number(clientTime)) && Number(clientTime) > 0
        ? Math.floor(Number(clientTime))
        : 0;
    return pocketGet(`${BASE}/im/api/v1/allstaraccid?clientTime=${ts}`, {
      fallback: '同步成员云信账号映射失败',
    });
  },

  async getOngoingLiveInfo() {
    return pocketPost(
      `${BASE}/live/api/v1/live/get/all/ongoing/live/info`,
      {},
      {
        tokenRequired: false,
        modern: true,
        fallback: '获取实时直播列表失败',
      },
    );
  },

  async getUserExp() {
    return pocketPost(
      `${BASE}/user/api/v1/user/exp`,
      {},
      {
        modern: true,
        fallback: '获取成长经验与规则失败',
      },
    );
  },

  async getUserExpLog(nextId: string | number = '0', limit = 20) {
    const cursor = String(nextId ?? '0').trim() || '0';
    return pocketPost(
      `${BASE}/user/api/v1/user/exp/log`,
      { nextId: cursor, limit: Number(limit) || 20 },
      {
        modern: true,
        fallback: '获取经验明细失败',
      },
    );
  },

  async getUserMoneyLog(nextId: string | number = '0', limit = 20) {
    const cursor = String(nextId ?? '0').trim() || '0';
    return pocketPost(
      `${BASE}/user/api/v1/user/money/log`,
      { nextId: cursor, limit: Number(limit) || 20 },
      {
        modern: true,
        fallback: '获取鸡腿流水失败',
      },
    );
  },

  async getUserSupportLog(clientNextId: string | number = '0', limit = 20) {
    const cursor = String(clientNextId ?? '0').trim() || '0';
    return pocketPost(
      `${BASE}/user/api/v1/user/support/log`,
      { clientNextId: cursor, limit: Number(limit) || 20 },
      {
        modern: true,
        fallback: '获取鸡翅流水失败',
      },
    );
  },

  async getPrivacyList() {
    return pocketPost(
      `${BASE}/user/api/v1/user/getprivacylist`,
      {},
      {
        modern: true,
        fallback: '获取隐私设置失败',
      },
    );
  },

  async setPrivacy(type: string | number, value: boolean) {
    return pocketPost(
      `${BASE}/user/api/v1/user/setprivacy`,
      { type: String(type), value: Boolean(value) },
      {
        modern: true,
        fallback: '更新隐私设置失败',
      },
    );
  },

  async setRoomBubble(bubbleId: string) {
    return pocketPost(
      `${BASE}/im/api/v1/room/chooseBubble`,
      { bubbleId: String(bubbleId) },
      {
        modern: true,
        fallback: '设置口袋官方消息气泡失败',
      },
    );
  },

  async getLiveAllSpecialEffects() {
    return pocketGet(`${BASE}/live/api/v1/live/get/all/specialeffects`, {
      fallback: '获取直播进场特效失败',
    });
  },

  async setLiveSpecialEffect(specialEffectsId: string, enabled = true) {
    return pocketPost(
      `${BASE}/live/api/v1/live/update/user/use/specialeffect`,
      {
        operation: enabled ? 1 : 0,
        specialEffectId: String(specialEffectsId),
      },
      { fallback: '设置直播进场特效失败' },
    );
  },

  async getLiveAllBubbles() {
    return pocketGet(`${BASE}/live/api/v1/live/get_live_all_bubble`, {
      fallback: '获取直播弹幕气泡失败',
    });
  },

  async setLiveBubble(bubbleId: string) {
    return pocketPost(
      `${BASE}/live/api/v1/live/edit_live_my_bubble`,
      { bubbleId: String(bubbleId) },
      {
        fallback: '设置直播弹幕气泡失败',
      },
    );
  },

  async getMediaCollectionTotalCount() {
    return pocketPost(
      `${BASE}/media/api/media/v1/getCollectionTotalCount`,
      {},
      {
        modern: true,
        fallback: '获取收藏统计失败',
      },
    );
  },

  async getFlipCustomIndexV1(memberId: string) {
    return pocketPost(
      `${BASE}/idolanswer/api/idolanswer/v1/custom/index`,
      {
        memberId: String(memberId),
      },
      { tokenRequired: false, fallback: '获取翻牌配置失败' },
    );
  },

  async getInvoiceTips() {
    const res = await requestJson<ApiEnvelope>(`${BASE}/invoice/api/v1/invoice/tips`, {
      method: 'GET',
      headers: createInvoiceHeaders(),
    });
    return assertPocketOk(res, '获取开票提示失败');
  },

  async getInvoiceConfig() {
    const res = await requestJson<ApiEnvelope>(`${BASE}/invoice/api/v1/invoice/config`, {
      method: 'POST',
      body: {},
      headers: createInvoiceHeaders(requireToken(), { tokenHeader: true }),
    });
    return assertPocketOk(res, '获取开票配置失败');
  },

  async getInvoiceOrderList(nextTime = '', yearMonth = '') {
    const token = requireToken();
    const res = await requestJson<ApiEnvelope>(`${BASE}/invoice/api/v1/order/list`, {
      method: 'POST',
      body: {
        nextTime: String(nextTime || '0'),
        token,
        yearMonth: String(yearMonth || ''),
      },
      headers: createInvoiceHeaders(),
    });
    return assertPocketOk(res, '获取可开票订单失败');
  },

  /** 官方已申请电子发票记录列表：POST /invoice/api/v1/invoice/list */
  async getInvoiceRecordList(nextInvoiceId = '0') {
    const token = requireToken();
    const res = await requestJson<ApiEnvelope>(`${BASE}/invoice/api/v1/invoice/list`, {
      method: 'POST',
      body: {
        nextInvoiceId: String(nextInvoiceId || '0'),
        token,
      },
      headers: createInvoiceHeaders(),
    });
    return assertPocketOk(res, '获取开票记录失败');
  },

  async applyElectronicInvoice(params: {
    buyerType?: number;
    buyerName?: string;
    buyerTaxNo?: string;
    buyerAddress?: string;
    buyerPhone?: string;
    buyerBankName?: string;
    buyerBankAccount?: string;
    notifyEmail?: string;
    notifyMobile?: string;
    orderDataId?: string[];
  }) {
    const token = requireToken();
    const ids = (params.orderDataId || []).map((item) => String(item || '').trim()).filter(Boolean);
    if (!ids.length) throw new Error('请选择要开票的订单');
    const payload: WireRecord = {
      buyerType: Number(params.buyerType) === 1 ? 1 : 0,
      buyerName: String(params.buyerName || '').trim(),
      notifyEmail: String(params.notifyEmail || '').trim(),
      notifyMobile: String(params.notifyMobile || '').trim(),
      orderDataId: ids,
      token,
    };
    if (payload.buyerType === 1) {
      Object.assign(payload, {
        buyerAddress: String(params.buyerAddress || '').trim(),
        buyerBankAccount: String(params.buyerBankAccount || '').trim(),
        buyerBankName: String(params.buyerBankName || '').trim(),
        buyerPhone: String(params.buyerPhone || '').trim(),
        buyerTaxNo: String(params.buyerTaxNo || '').trim(),
      });
    }
    const res = await requestJson<ApiEnvelope>(`${BASE}/invoice/api/v1/invoice/apply/electronic`, {
      method: 'POST',
      body: payload,
      headers: createInvoiceHeaders(),
    });
    return assertPocketOk(res, '提交开票申请失败');
  },

  async getMeet48LiveList(params: { next?: number; record?: boolean } = {}) {
    const res = await requestJson<ApiEnvelope>(
      'https://meetapi-v2.meet48.xyz/meet48-api/live/api/v1/live/getLiveList',
      {
        method: 'POST',
        body: { title: null, next: params.next || 0, record: !!params.record },
        headers: createMeet48Headers(),
      },
    );
    return assertPocketOk(res, 'Meet48 API 错误');
  },

  async getMeet48LiveOne(liveId: string) {
    const res = await requestJson<ApiEnvelope>(
      'https://meetapi-v2.meet48.xyz/meet48-api/live/api/v1/live/getLiveOne',
      {
        method: 'POST',
        body: { liveId: String(liveId), streamProtocol: 'RTMP' },
        headers: createMeet48Headers(),
      },
    );
    return assertPocketOk(res, 'Meet48 API 错误');
  },

  async deletePrivateMessage(msgId: string) {
    return pocketPost(
      `${BASE}/message/api/v1/user/message/delete/msg`,
      {
        msgId: String(msgId),
      },
      { fallback: '删除私信失败', headers: createPocketAndroidHeaders() },
    );
  },

  async sendPrivateImageMessage(
    targetUserId: string,
    image: {
      imgUrl: string;
      imgWidth?: number;
      imgHeight?: number;
      imgSize?: number;
      text?: string;
    },
  ) {
    return pocketPost(
      `${BASE}/message/api/v1/user/message/reply`,
      {
        messageType: 'IMAGE',
        imgUrl: String(image.imgUrl),
        imgWidth: Number(image.imgWidth || 0),
        imgHeight: Number(image.imgHeight || 0),
        imgSize: Number(image.imgSize || 0),
        targetUserId: String(targetUserId),
        text: String(image.text || ''),
      },
      { modern: true, fallback: '发送图片私信失败' },
    );
  },

  async uploadPocketImage(params: {
    uri: string;
    fileName?: string;
    mimeType?: string;
    fromType?: string;
  }) {
    const token = requireToken();
    const headers = await signedHeaders(token, true);
    delete headers['Content-Type'];
    delete headers.Host;
    const mimeType = params.mimeType || 'image/jpeg';
    const fileName =
      params.fileName || `image-${Date.now()}.${mimeType.includes('png') ? 'png' : 'jpg'}`;
    const formData = new FormData();
    if (params.fromType) formData.append('fromType', params.fromType);
    formData.append('file', {
      uri: params.uri,
      name: fileName,
      type: mimeType,
    } as unknown as Blob);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let response: Response;
    try {
      response = await fetch('https://pfile.48.cn/filesystem/upload/image', {
        method: 'POST',
        headers,
        body: formData,
        signal: controller.signal,
      });
    } catch (error: unknown) {
      throw new Error(
        error instanceof Error && error.name === 'AbortError' ? '上传图片超时' : '上传图片网络失败',
      );
    } finally {
      clearTimeout(timer);
    }
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : null;
    if (response.ok && data && (data.status === 200 || data.success)) {
      const item = Array.isArray(data.content) ? data.content[0] : data.content;
      const path = item?.path || item?.url || item?.filePath || '';
      if (!path) throw new Error('上传成功但没有返回图片路径');
      return { success: true, content: item, path };
    }
    const source = (data || {}) as WireRecord;
    throw new Error(String(source.message || source.msg || `上传失败 HTTP ${response.status}`));
  },

  async getPostImageList(userId: string, nextId = 0, limit = 20) {
    return pocketPost(
      `${BASE}/posts/api/v1/posts/img/list`,
      {
        nextId: Number(nextId || 0),
        limit: Number(limit) || 20,
        userId: Number(userId) || 0,
      },
      { fallback: '获取主页相册失败', headers: createPocketAndroidHeaders() },
    );
  },

  async getPostVideoList(userId: string, nextId = 0, limit = 20) {
    return pocketPost(
      `${BASE}/posts/api/v2/posts/video/list`,
      {
        nextId: Number(nextId) || 0,
        limit: Number(limit) || 20,
        userId: Number(userId) || 0,
      },
      { fallback: '获取主页视频失败', headers: createPocketAndroidHeaders() },
    );
  },

  async getPostTimelineHome(userId: string, nextId = 0, limit = 20) {
    return pocketPost(
      `${BASE}/posts/api/v1/posts/timeline/home`,
      {
        nextId: Number(nextId) || 0,
        limit: Number(limit) || 20,
        userId: Number(userId) || 0,
      },
      { fallback: '获取主页动态失败', headers: createPocketAndroidHeaders() },
    );
  },

  async getSeinePerformanceList(groupId = 0, next = 0) {
    return requestJson<ApiEnvelope>(
      'https://snhapi-v1.ckg48.cn/home/api/seine/home/interaction/list',
      {
        method: 'POST',
        body: {
          type: 2,
          groupId: String(groupId || 0),
          next: String(next || 0),
        },
        headers: createSeineIosHeaders(),
        timeout: 15000,
      },
    ).then((res) => assertPocketOk(res, '获取公演列表失败'));
  },

  async getSeineServerDetail(serverId: number) {
    return pocketPost(
      `${BASE}/im/api/seine/server/detail`,
      {
        serverId: Number(serverId),
      },
      { fallback: '获取频道详情失败', profile: 'seine48' },
    );
  },

  async getLastMessageByServerId(serverId: number) {
    return pocketPost(
      `${BASE}/im/api/v1/team/last/message/get`,
      {
        serverId: Number(serverId),
      },
      { fallback: '获取最新消息失败' },
    );
  },

  async getArea48Newest(nextId = 0) {
    return pocketPost(
      `${BASE}/posts/api/v1/area48/data/newest/new`,
      {
        nextId: Number(nextId) || 0,
      },
      { fallback: '获取社区动态失败', headers: createArea48Headers() },
    );
  },

  async getArea48Recommend(nextId = 0) {
    return pocketPost(
      `${BASE}/posts/api/v1/area48/data/recommend/new`,
      {
        nextId: Number(nextId) || 0,
      },
      { fallback: '获取社区推荐失败', headers: createArea48Headers() },
    );
  },

  async getArea48PostDetails(postId: string) {
    return pocketPost(
      `${BASE}/posts/api/v1/posts/details`,
      {
        needViewer: true,
        needComment: true,
        postId: String(postId),
      },
      { fallback: '获取帖子详情失败', headers: createArea48Headers() },
    );
  },

  async getArea48Comments(resourceId: string, next = 0) {
    return pocketPost(
      `${BASE}/comment/api/v1/comment/level1/getCommentList`,
      {
        next: next ? String(next) : 0,
        resourceId: String(resourceId),
        resourceMd: 'md',
        resourceType: 1002,
      },
      { fallback: '获取评论失败', headers: createArea48Headers() },
    );
  },

  async addArea48Comment(resourceId: string, commentMsg: string, commentUrl = '') {
    return pocketPost(
      `${BASE}/comment/api/v1/comment/addComment`,
      {
        resourceId: String(resourceId),
        commentMsg: String(commentMsg).trim(),
        commentUrl: String(commentUrl || ''),
        resourceMd: 'md',
        resourceType: 1002,
      },
      { fallback: '发送评论失败', headers: createArea48Headers() },
    );
  },

  async createArea48Post(params: {
    title?: string;
    content: string;
    topicArray?: string;
    extInfo?: string;
  }) {
    return pocketPost(
      `${BASE}/posts/api/v1/posts/create`,
      {
        topicArray: String(params.topicArray || ''),
        postSource: '1',
        title: String(params.title || '').trim(),
        content: String(params.content).trim(),
        extInfo: String(params.extInfo || ''),
      },
      { fallback: '发布动态失败', headers: createArea48Headers() },
    );
  },

  /** 社区帖子点赞/取消点赞：POST /praise/api/v1/praise/source（sourceType=POST, action=1/0） */
  async likeArea48Post(sourceId: string, liked = true) {
    return pocketPost(
      `${BASE}/praise/api/v1/praise/source`,
      {
        sourceId: String(sourceId),
        sourceType: 'POST',
        action: liked ? 1 : 0,
      },
      { fallback: '点赞失败', headers: createArea48Headers() },
    );
  },

  /** 社区帖子分享上报：POST /praise/api/v1/share/source */
  async shareArea48Post(sourceId: string, taskCode = '') {
    const payload: WireRecord = {
      sourceId: String(sourceId),
      sourceType: 'POST',
    };
    if (taskCode) payload.taskCode = taskCode;
    return pocketPost(`${BASE}/praise/api/v1/share/source`, payload, {
      fallback: '分享失败',
      headers: createArea48Headers(),
    });
  },

  /** 社区分享到群聊的候选列表：GET/POST /im/api/v1/team/channel/share/list */
  async getArea48ShareTargets() {
    return pocketPost(
      `${BASE}/im/api/v1/team/channel/share/list`,
      {},
      {
        fallback: '获取分享目标失败',
      },
    );
  },

  /**
   * @deprecated 已永久停用：历史上该接口会把社区帖子以 SHARE_POSTS 卡片形式发送到成员房间，
   * 曾造成用户被成员误解/拉黑的事故。现已彻底移除，任何调用都会直接抛错，绝不再向房间发任何内容。
   * 如需清理历史误发的转发卡片，请使用「成长与资产中心 → 清理房间转发消息」或 tools/share-cleanup-desktop.mjs。
   */
  async sendArea48ShareMessage(..._args: unknown[]): Promise<never> {
    throw new Error('转发到房间功能已永久停用（防止误发与被拉黑）');
  },

  /** 社区帖子点赞列表：POST /praise/api/v1/area48/data/praiselist */
  async getArea48PraiseList(postId: string, nextTime: string | number = 0) {
    return pocketPost(
      `${BASE}/praise/api/v1/area48/data/praiselist`,
      {
        postId: String(postId),
        nextTime: String(nextTime || 0),
      },
      { fallback: '获取点赞列表失败', headers: createArea48Headers() },
    );
  },

  async getPocketMaskWords(clientTime = 0) {
    try {
      const res = await requestJson<ApiEnvelope>(
        `${BASE}/home/api/check/maskword?clientTime=${Number(clientTime) || 0}`,
        {
          method: 'GET',
          headers: createArea48Headers(),
          timeout: 10000,
        },
      );
      if (res?.status === 200 || res?.success) return { success: true, content: res.content || {} };
      return { success: false, content: {} };
    } catch {
      return { success: false, content: {} };
    }
  },

  async getOpenLiveParticipants(liveId: string, _title = '', _dateHint = '') {
    const pageHeaders: HeadersMap = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
      Referer: 'https://live.48.cn/',
    };

    try {
      const livePageUrl = `https://live.48.cn/Index/inlive/id/${encodeURIComponent(liveId)}`;
      const html = await requestJson<string>(livePageUrl, {
        method: 'GET',
        headers: pageHeaders,
      });

      const extractInput = (inputId: string) => {
        const pattern = new RegExp(
          `<input[^>]+id=["']${inputId}["'][^>]+value=["']([^"']*)["']`,
          'i',
        );
        const match = String(html || '').match(pattern);
        return match ? String(match[1] || '').trim() : '';
      };

      const videoId = extractInput('vedio_id');
      const clubId = extractInput('club_id');
      const pageToken = extractInput('param');

      if (videoId && clubId && pageToken) {
        try {
          const payload = new URLSearchParams({
            act: 'default',
            video_id: videoId,
            token: pageToken,
            club_id: clubId,
          }).toString();

          const memberRes = await requestJson<ApiEnvelope>(
            'https://live.48.cn/Index/ajax_getmemberhot/',
            {
              method: 'POST',
              body: payload,
              bodyType: 'raw',
              headers: {
                ...pageHeaders,
                Origin: 'https://live.48.cn',
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'X-Requested-With': 'XMLHttpRequest',
              },
            },
          );

          const rows: WireRecord[] = Array.isArray(memberRes?.desc)
            ? (memberRes.desc as WireRecord[])
            : [];
          const participants = rows
            .map((item) => ({
              name: String(item?.memberName || '').trim(),
              memberId: String(item?.memberId || '').trim(),
              avatar: String(item?.avatar || '').trim(),
              hot: item?.hot ?? '',
            }))
            .filter((item) => item.name);

          if (participants.length) {
            return { success: true, content: { participants, source: 'memberhot' } };
          }
        } catch {}
      }

      const nameMatches = String(html || '').matchAll(
        /<p class="listname">\s*([^<\r\n]+?)\s*(?:<em|<\/p>)/gi,
      );
      const names: string[] = [];
      for (const match of nameMatches) {
        const name = String(match[1] || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (name && !names.includes(name)) names.push(name);
      }
      const htmlParticipants = names.map((name) => ({ name, memberId: '', avatar: '', hot: '' }));
      if (htmlParticipants.length) {
        return { success: true, content: { participants: htmlParticipants, source: 'html' } };
      }
    } catch {}

    return { success: false, msg: '未找到参与成员' };
  },

  async getNetfaceActivities() {
    return pocketPost(
      `${BASE}/netface/api/v1/user/tp/ticket_info`,
      {},
      { fallback: '获取云握手活动失败' },
    );
  },

  async getNetfaceEvents(ticketId: string | number = '0') {
    return pocketPost(
      `${BASE}/netface/api/v1/user/reservation/info`,
      { ticketId: validateNetfaceId(ticketId ?? '0', '活动 ID') },
      { fallback: '获取云握手场次失败' },
    );
  },

  async getNetfaceBalance(ticketId: string | number = '0') {
    return pocketPost(
      `${BASE}/netface/api/v1/user/tp/balance`,
      { ticketId: validateNetfaceId(ticketId ?? '0', '活动 ID') },
      { fallback: '获取云握手资格失败' },
    );
  },

  async getNetfaceWait(eventIds: Array<string | number>) {
    if (!Array.isArray(eventIds) || !eventIds.length || eventIds.length > 100) {
      throw new Error('请选择有效的预约');
    }
    const res = await pocketPost(
      `${BASE}/netface/api/v1/user/batch/balancetime`,
      { eventIds: eventIds.map((v) => validateNetfaceId(v, '场次 ID')) },
      { fallback: '获取云握手排队信息失败' },
    );
    const content = res?.content ?? res?.data;
    if (content && typeof content === 'object' && !Array.isArray(content)) {
      const record = content as Record<string, any>;
      if (!Array.isArray(record.waitTimeResps) && Array.isArray(record.infos)) {
        record.waitTimeResps = record.infos;
      } else if (!Array.isArray(record.infos) && Array.isArray(record.waitTimeResps)) {
        record.infos = record.waitTimeResps;
      }
    }
    return res;
  },

  async reserveNetface(eventId: string | number, tpNum: number) {
    const count = Math.trunc(Number(tpNum));
    if (!Number.isInteger(count) || count < 1 || count > 999) {
      throw new Error('握手资格数量须为 1–999 的整数');
    }
    return pocketPost(
      `${BASE}/netface/api/v1/user/reservation`,
      { eventId: validateNetfaceId(eventId, '场次 ID'), tpNum: count },
      { fallback: '预约云握手失败' },
    );
  },

  async cancelNetface(eventId: string | number) {
    return pocketPost(
      `${BASE}/netface/api/v1/user/reservation/cancel`,
      { eventId: validateNetfaceId(eventId, '场次 ID') },
      { fallback: '取消预约失败' },
    );
  },

  async joinNetface(eventId: string | number) {
    return pocketPost(
      `${BASE}/netface/api/v1/user/join/room`,
      { eventId: validateNetfaceId(eventId, '场次 ID') },
      { fallback: '进入云握手房间失败' },
    );
  },

  async quitNetface(eventId: string | number, tokenOverride?: string) {
    const cleanToken = tokenOverride ? normalizePocketToken(tokenOverride) : '';
    return pocketPost(
      `${BASE}/netface/api/v1/user/quit`,
      { eventId: validateNetfaceId(eventId, '场次 ID') },
      { fallback: '退出云握手失败', ...(cleanToken ? { token: cleanToken } : {}) },
    );
  },

  async activateNetfaceKey(ticketId: string | number, tpKey: string) {
    const cleanKey = String(tpKey || '').trim();
    if (!cleanKey || cleanKey.length > 256) {
      throw new Error('请输入有效的兑换码');
    }
    const token = requireToken();
    const headers = await createSignedHeaders(token);
    return pocketPost(
      `${BASE}/netface/api/v1/user/act/key`,
      {
        ticketId: validateNetfaceId(ticketId ?? '0', '活动 ID'),
        tpKey: cleanKey,
        appInfo: headers.appInfo,
      },
      { headers, preserveHeaders: true, fallback: '兑换握手资格失败' },
    );
  },

  async getNetfaceHistory(ticketId: string | number, next = 0) {
    return pocketPost(
      `${BASE}/netface/api/v1/user/act/log`,
      {
        ticketId: validateNetfaceId(ticketId ?? '0', '活动 ID'),
        next: Math.max(0, Math.trunc(Number(next) || 0)),
      },
      { fallback: '获取兑换记录失败' },
    );
  },

  async getNetfaceRtcConfig() {
    return pocketGet(`${BASE}/netface/api/v1/zego/config?sdkVer=v2`, {
      fallback: '获取音视频配置失败',
    });
  },
};

export {
  createSignedHeaders as createPocketSignedHeaders,
  pocketGet as pocketRawGet,
  rawPost as pocketRawPost,
  requireToken as requirePocketToken,
  responseOk as isPocketResponseOk,
};

function validateNetfaceId(value: unknown, name: string): string {
  const result = String(value ?? '').trim();
  if (!/^\d{1,32}$/.test(result)) throw new Error(`无效的${name}`);
  return result;
}

export default pocketApi;
