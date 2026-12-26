import { NativeModules, Platform } from 'react-native';
import { useSettingsStore } from '../store';
import { requestJson } from '../utils/network';

const BILIBILI_WEB_API = 'https://api.bilibili.com';
const BILIBILI_LIVE_API = 'https://api.live.bilibili.com';
const ANON_COOKIE_TTL_MS = 6 * 60 * 60 * 1000;
const ANON_COOKIE_FAIL_BACKOFF_MS = 30 * 1000;

let cachedAnonCookie = '';
let cachedAnonCookieAt = 0;
let anonCookieFailAt = 0;
let anonCookieGen = 0;
let inflightAnonCookie: Promise<string> | null = null;

function getCookie(): string {
  return String(useSettingsStore.getState().settings.bilibiliCookie || '').trim();
}

function mergeBiliCookies(userCookie: string, anonCookie: string): string {
  const u = String(userCookie || '').trim();
  const a = String(anonCookie || '').trim();
  if (!u) return a;
  if (!a) return u;
  if (/\bbuvid3=/i.test(u)) return u;
  return `${u.replace(/;\s*$/, '')}; ${a}`;
}

function getEffectiveCookieSync(): string {
  return mergeBiliCookies(getCookie(), cachedAnonCookie);
}

async function ensureAnonBiliCookie(force = false): Promise<string> {
  const userCookie = getCookie();
  if (/\bbuvid3=/i.test(userCookie)) return userCookie;
  const now = Date.now();
  if (!force && cachedAnonCookie && now - cachedAnonCookieAt < ANON_COOKIE_TTL_MS) {
    return mergeBiliCookies(userCookie, cachedAnonCookie);
  }
  if (!force && anonCookieFailAt > 0 && now - anonCookieFailAt < ANON_COOKIE_FAIL_BACKOFF_MS) {
    return mergeBiliCookies(userCookie, cachedAnonCookie);
  }
  if (!force && inflightAnonCookie) {
    const anon = await inflightAnonCookie;
    return mergeBiliCookies(userCookie, anon);
  }
  const gen = ++anonCookieGen;
  const req = (async () => {
    try {
      const res = await requestJson<any>(`${BILIBILI_WEB_API}/x/frontend/finger/spi`, {
        headers: biliHeaders('', 'https://www.bilibili.com/'),
        timeout: 6000,
      });
      if (gen !== anonCookieGen) return cachedAnonCookie;
      const b3 = String(res?.data?.b_3 || '').trim();
      const b4 = String(res?.data?.b_4 || '').trim();
      if (b3) {
        cachedAnonCookie = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`;
        cachedAnonCookieAt = Date.now();
        anonCookieFailAt = 0;
      } else {
        anonCookieFailAt = Date.now();
      }
    } catch {
      if (gen === anonCookieGen) {
        anonCookieFailAt = Date.now();
      }
      // Keep previous cachedAnonCookie if available.
    }
    return cachedAnonCookie;
  })().finally(() => {
    if (gen === anonCookieGen && inflightAnonCookie === req) {
      inflightAnonCookie = null;
    }
  });
  inflightAnonCookie = req;
  const anon = await req;
  return mergeBiliCookies(userCookie, anon);
}

function isBiliBannedError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '');
  return /\b412\b|-412|request was banned|请求被拦截/i.test(msg);
}

async function biliLiveRequest(url: string, referer: string, fallback: string) {
  const run = async (forceRefreshAnon: boolean) => {
    const cookie = await ensureAnonBiliCookie(forceRefreshAnon);
    const res = await requestJson<any>(url, {
      headers: biliHeaders(cookie, referer),
    });
    return assertBiliOk(res, fallback);
  };
  try {
    return await run(false);
  } catch (err) {
    if (isBiliBannedError(err) && !/\bbuvid3=/i.test(getCookie())) {
      try {
        return await run(true);
      } catch (retryErr) {
        if (isBiliBannedError(retryErr)) {
          throw new Error('B站接口请求被拦截，请登录 B站账号或稍后再试');
        }
        throw retryErr;
      }
    }
    if (isBiliBannedError(err)) {
      throw new Error('B站接口请求被拦截，请登录 B站账号或稍后再试');
    }
    throw err;
  }
}

function biliHeaders(
  cookie = getEffectiveCookieSync(),
  referer = 'https://live.bilibili.com/',
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    Referer: referer,
  };
  if (referer.includes('live.bilibili.com')) headers.Origin = 'https://live.bilibili.com';
  if (cookie) headers.Cookie = cookie;
  return headers;
}

function assertBiliOk(res: any, fallback: string) {
  if (res?.code === 0) return res;
  if (res?.code === -412 || /request was banned/i.test(String(res?.message || ''))) {
    throw new Error('B站接口请求被拦截，请登录 B站账号或稍后再试');
  }
  throw new Error(res?.message || res?.msg || fallback);
}

function candidateScore(item: any): number {
  let score = 0;
  const format = String(item.formatName || '').toLowerCase();
  const protocol = String(item.protocolName || '').toLowerCase();
  const codec = String(item.codecName || '').toLowerCase();

  if (format === 'fmp4' || format === 'ts' || protocol.includes('hls')) score += 100000;
  score += Number(item.currentQn || 0) * 2;
  if (codec === 'avc') score += 1;
  return score;
}

function liveCandidates(playInfo: any, realRoomId = ''): any[] {
  const playurl = playInfo?.data?.playurl_info?.playurl;
  const candidates: any[] = [];

  for (const stream of playurl?.stream || []) {
    for (const format of stream.format || []) {
      for (const codec of format.codec || []) {
        const baseUrl = String(codec.base_url || '').trim();
        if (!baseUrl) continue;
        for (const info of codec.url_info || []) {
          const host = String(info.host || '').trim();
          if (!host) continue;
          candidates.push({
            url: `${host}${baseUrl}${String(info.extra || '').trim()}`,
            host,
            realRoomId,
            protocolName: String(stream.protocol_name || '').trim(),
            formatName: String(format.format_name || '').trim(),
            codecName: String(codec.codec_name || '').trim(),
            currentQn: Number(codec.current_qn || 0),
          });
        }
      }
    }
  }

  const seen = new Set<string>();
  return candidates
    .filter((item) => item.url && !seen.has(item.url) && seen.add(item.url))
    .sort((a, b) => candidateScore(b) - candidateScore(a));
}

export interface BiliQuality {
  qn: number;
  label: string;
}

function buildQualities(playInfo: any, candidates: any[]): BiliQuality[] {
  const descList = playInfo?.data?.playurl_info?.playurl?.g_qn_desc || [];
  const labelByQn = new Map<number, string>();
  for (const q of descList) {
    if (q && Number(q.qn) > 0) labelByQn.set(Number(q.qn), String(q.desc || `qn${q.qn}`));
  }
  const qns = new Set<number>();
  for (const c of candidates) {
    if (Number(c.currentQn) > 0) {
      qns.add(Number(c.currentQn));
      if (!labelByQn.has(Number(c.currentQn)))
        labelByQn.set(Number(c.currentQn), `qn${c.currentQn}`);
    }
  }
  return [...qns].sort((a, b) => b - a).map((qn) => ({ qn, label: labelByQn.get(qn) || '原画' }));
}

export interface BiliRoomBaseSummary {
  roomId: string;
  live: boolean;
  title: string;
  cover: string;
  hidden?: boolean;
  locked?: boolean;
  encrypted?: boolean;
}

/**
 * Bilibili rooms doing private rehearsal / encrypted test streams still report `live_status === 1`
 * while setting `hidden_status: 1` / `is_hidden: true`, `lock_status > 0` / `is_locked: true`, or
 * `is_encrypted: true` / `encrypted: true` (with `pwd_verified !== true`) and returning no playurl.
 */
export function isBiliRoomPubliclyLive(room: any): boolean {
  if (!room || typeof room !== 'object') return false;
  if (Number(room.live_status) !== 1) return false;
  if (room.is_hidden === true || Number(room.hidden_status) > 0) return false;
  if (room.is_locked === true || Number(room.lock_status) > 0) return false;
  const encrypted = room.is_encrypted === true || room.encrypted === true;
  if (encrypted && room.pwd_verified !== true) return false;
  return true;
}

export function mapRoomBaseInfoEntries(
  byRoomIds: Record<string, any> | null | undefined,
  requestedIds: string[],
): Record<string, BiliRoomBaseSummary> {
  const out: Record<string, BiliRoomBaseSummary> = {};
  if (!byRoomIds || typeof byRoomIds !== 'object') return out;
  const byKey = new Map<string, any>();
  for (const [k, v] of Object.entries(byRoomIds)) {
    if (!v || typeof v !== 'object') continue;
    if (k) byKey.set(String(k), v);
    if (v.room_id) byKey.set(String(v.room_id), v);
    if (Number(v.short_id) > 0) byKey.set(String(v.short_id), v);
  }
  for (const rawId of requestedIds) {
    const id = String(rawId || '').trim();
    if (!id) continue;
    const hit = byKey.get(id);
    if (!hit) continue;
    out[id] = {
      roomId: String(hit.room_id || id),
      live: isBiliRoomPubliclyLive(hit),
      title: String(hit.title || ''),
      cover: String(hit.cover || hit.user_cover || ''),
      hidden: hit.is_hidden === true || Number(hit.hidden_status) > 0,
      locked: hit.is_locked === true || Number(hit.lock_status) > 0,
      encrypted: hit.is_encrypted === true || hit.encrypted === true,
    };
  }
  return out;
}

export const bilibiliApi = {
  headers(roomId?: string) {
    return biliHeaders(
      getEffectiveCookieSync(),
      roomId ? `https://live.bilibili.com/${roomId}` : 'https://live.bilibili.com/',
    );
  },

  async checkLoginStatus(cookie?: string) {
    const res = await requestJson<any>(`${BILIBILI_WEB_API}/x/web-interface/nav`, {
      headers: biliHeaders(cookie, 'https://www.bilibili.com/'),
    });
    return assertBiliOk(res, 'B站登录状态检查失败');
  },

  async generateQrCode() {
    const res = await requestJson<any>(
      'https://passport.bilibili.com/x/passport-login/web/qrcode/generate',
      {
        headers: biliHeaders('', 'https://passport.bilibili.com/'),
      },
    );
    return assertBiliOk(res, 'B站二维码获取失败');
  },

  async pollQrCode(qrcodeKey: string) {
    const res = await requestJson<any>(
      `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}`,
      { headers: biliHeaders('', 'https://passport.bilibili.com/') },
    );
    return assertBiliOk(res, 'B站扫码状态获取失败');
  },

  async exchangeTicket(crossDomainUrl: string) {
    const M: any = (NativeModules as any)?.BiliLoginModule;
    if ((Platform.OS !== 'android' && Platform.OS !== 'ios') || !M?.fetchTicket) {
      throw new Error('当前环境不支持 B站 ticket 换 cookie（需原生模块）');
    }
    const raw = await M.fetchTicket(String(crossDomainUrl));
    return String(raw || '');
  },

  async getRoomsBaseInfo(roomIds: string[]): Promise<Record<string, BiliRoomBaseSummary>> {
    const cleanIds = Array.from(
      new Set(roomIds.map((id) => String(id || '').trim()).filter((id) => /^\d+$/.test(id))),
    );
    if (!cleanIds.length) return {};
    const qs = cleanIds.map((id) => `room_ids=${encodeURIComponent(id)}`).join('&');
    const res = await biliLiveRequest(
      `${BILIBILI_LIVE_API}/xlive/web-room/v1/index/getRoomBaseInfo?req_biz=web_room_componet&${qs}`,
      'https://live.bilibili.com/',
      'B站房间批量状态获取失败',
    );
    return mapRoomBaseInfoEntries(res?.data?.by_room_ids, cleanIds);
  },

  async getRoomInit(roomId: string) {
    return biliLiveRequest(
      `${BILIBILI_LIVE_API}/room/v1/Room/room_init?id=${encodeURIComponent(roomId)}`,
      `https://live.bilibili.com/${roomId}`,
      'B站房间信息获取失败',
    );
  },

  async getRoomInfo(roomId: string) {
    const res = await biliLiveRequest(
      `${BILIBILI_LIVE_API}/room/v1/Room/get_info?room_id=${encodeURIComponent(roomId)}`,
      `https://live.bilibili.com/${roomId}`,
      'B站房间详情获取失败',
    );
    return res.data || {};
  },

  async getRoomPlayInfo(roomId: string) {
    const query = new URLSearchParams({
      room_id: String(roomId),
      protocol: '0,1',
      format: '0,1,2',
      codec: '0,1',

      qn: '10000',
      fourk: '1',
      fnval: '4048',
      platform: 'web',
      ptype: '8',
    });
    return biliLiveRequest(
      `${BILIBILI_LIVE_API}/xlive/web-room/v2/index/getRoomPlayInfo?${query.toString()}`,
      `https://live.bilibili.com/${roomId}`,
      'B站直播流获取失败',
    );
  },

  async getDanmuInfo(roomId: string) {
    try {
      const res = await biliLiveRequest(
        `${BILIBILI_LIVE_API}/xlive/web-room/v1/index/getDanmuInfo?id=${encodeURIComponent(roomId)}&type=0`,
        `https://live.bilibili.com/${roomId}`,
        'B站弹幕信息获取失败',
      );
      return res.data || {};
    } catch {
      const conf = await biliLiveRequest(
        `${BILIBILI_LIVE_API}/room/v1/Danmu/getConf?room_id=${encodeURIComponent(roomId)}&platform=pc&player=web`,
        `https://live.bilibili.com/${roomId}`,
        'B站弹幕配置获取失败',
      );
      const data = conf.data || {};
      const hosts = (data.host_server_list || data.server_list || [])
        .map((h: any) => ({ host: h.host, wss_port: Number(h.wss_port) || 443 }))
        .filter((h: any) => h.host);
      return {
        token: data.token || '',
        host_list: hosts.length
          ? hosts
          : [{ host: data.host || 'broadcastlv.chat.bilibili.com', wss_port: 443 }],
      };
    }
  },

  async resolveLive(roomId: string) {
    const init = await this.getRoomInit(roomId);
    const initData = init.data || {};
    const realRoomId = String(initData.room_id || roomId);
    if (Number(initData.live_status) !== 1) throw new Error('该直播间当前未开播');
    if (initData.is_locked === true || Number(initData.lock_status) > 0) {
      throw new Error('该直播间已被锁定，暂无法观看');
    }
    if (initData.is_hidden === true || Number(initData.hidden_status) > 0) {
      throw new Error('该直播间当前为隐藏/测试状态，尚未正式开播');
    }
    if (
      (initData.encrypted === true || initData.is_encrypted === true) &&
      initData.pwd_verified !== true
    ) {
      throw new Error('该直播间当前为加密房间，暂无法直接播放');
    }

    const playInfo = await this.getRoomPlayInfo(realRoomId);
    const candidates = liveCandidates(playInfo, realRoomId);
    if (!candidates.length) {
      const playData = playInfo?.data || {};
      if (playData.is_locked === true) throw new Error('该直播间已被锁定，暂无法观看');
      if (playData.is_hidden === true) {
        throw new Error('该直播间当前为隐藏/测试状态，尚未正式开播');
      }
      if (
        (playData.encrypted === true || playData.is_encrypted === true) &&
        playData.pwd_verified !== true
      ) {
        throw new Error('该直播间当前为加密房间，暂无法直接播放');
      }
      throw new Error('未找到可用的直播播放地址');
    }

    return {
      realRoomId,
      streamUrl: candidates[0].url,
      streamCandidates: candidates,
      qualities: buildQualities(playInfo, candidates),
      title: playInfo.data?.room_info?.title || `B站直播 ${realRoomId}`,
    };
  },

  async resolveLiveUrl(roomId: string): Promise<string | null> {
    const info = await this.resolveLive(roomId);
    return info.streamUrl || null;
  },
};

export default bilibiliApi;
