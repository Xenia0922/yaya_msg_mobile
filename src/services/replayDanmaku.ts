import * as FileSystem from 'expo-file-system/legacy';
import pocketApi from '../api/pocket48';
import type { DownloadReplayMeta } from './downloads';
import { normalizeUrl, pickText } from '../utils/data';
import {
  type DanmakuItem,
  enrichReplayDanmaku,
  parseDanmaku,
  replayBarrageToDanmaku,
} from '../utils/danmaku';
import { fetchWithTimeout } from '../utils/network';
import { USER_AGENT } from '../constants';

const REPLAY_URL_LIVE_ID_RE =
  /(?:[/?=&_-]|^)(1[0-9]{15,21})(?:-[a-z0-9]+)?(?:\.(?:m3u8|mp4|flv|ts)|[/?&#]|$)/i;

/** 从录播流地址（如 idol-vod.48.cn/.../1339011387109478400-xxx.m3u8）反推 liveId，用于历史记录弹幕补拉。 */
export function extractLiveIdFromReplayUrl(url?: string | null): string | undefined {
  const s = String(url || '').trim();
  if (!s) return undefined;
  const m = REPLAY_URL_LIVE_ID_RE.exec(s);
  return m?.[1] || undefined;
}

export function extractReplayDownloadMeta(raw: any): DownloadReplayMeta {
  if (!raw || typeof raw !== 'object') return {};
  const liveId = String(raw.liveId || raw.id || '').trim() || undefined;
  const cover =
    normalizeUrl(
      pickText(raw, ['liveCover', 'coverPath', 'cover', 'coverUrl', 'picPath', 'picturePath']),
    ) || undefined;
  const nickname =
    pickText(raw, [
      'nickname',
      'nickName',
      'user.userName',
      'user.nickName',
      'userInfo.nickname',
      'userInfo.nickName',
      'ownerName',
    ]) || undefined;
  const avatar =
    normalizeUrl(
      pickText(raw, ['user.userAvatar', 'user.avatar', 'avatar', 'userInfo.avatar', 'headImg']),
    ) || undefined;
  const hostUserId =
    pickText(raw, [
      'user.userId',
      'user.id',
      'userId',
      'ownerId',
      'starId',
      'userInfo.userId',
      'userInfo.id',
    ]) || undefined;
  const startTime =
    raw.startTime ?? raw.stime ?? raw.start_time ?? raw.ctime ?? raw.liveStartTime ?? raw.msgTime;
  const rawDuration =
    raw.endTime && raw.startTime
      ? (Number(raw.endTime) - Number(raw.startTime)) / 1000
      : Number(raw.durationSec || raw.duration || 0);
  const durationSec =
    Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : undefined;
  const danmakuUrl =
    normalizeUrl(
      pickText(raw, [
        'msgFilePath',
        'lrcUrl',
        'content.msgFilePath',
        'content.lrcUrl',
        'data.msgFilePath',
        'data.lrcUrl',
      ]),
    ) || undefined;

  return {
    liveId,
    title: pickText(raw, ['title', 'liveTitle', 'liveRoomTitle', 'roomName']) || undefined,
    nickname,
    avatar,
    cover,
    startTime,
    durationSec,
    danmakuUrl,
    hostUserId,
  };
}

async function fetchLrcTextByUrl(lrcUrl: string): Promise<string | null> {
  const url = String(lrcUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const res = await fetchWithTimeout(
      url,
      {
        headers: {
          'User-Agent': USER_AGENT,
          Referer: 'https://h5.48.cn/',
        },
      },
      15000,
    );
    if (!res.ok) return null;
    const text = await res.text();
    return text && text.trim() ? text : null;
  } catch {
    return null;
  }
}

const DANMAKU_REQUEST_TIMEOUT_MS = 15000;
const DANMAKU_BARRAGE_ENRICH_TIMEOUT_MS = 2500;

/** 弹幕请求兜底超时：超时/失败都返回 fallback，避免页面或下载被网络请求卡住。 */
function resolveWithTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  const guarded = promise.catch(() => fallback);
  return Promise.race([guarded, timeout]).then((value) => {
    if (timer) clearTimeout(timer);
    return value;
  });
}

export async function fetchReplayDanmakuItems(params: {
  liveId?: string;
  lrcUrl?: string;
  onInitialItems?: (items: DanmakuItem[]) => void;
}): Promise<DanmakuItem[]> {
  const lid = String(params.liveId || '').trim();
  const lrcUrl = String(params.lrcUrl || '').trim();
  if (!lid && !lrcUrl) return [];

  const rowsPromise = lid
    ? resolveWithTimeout(pocketApi.getLiveBarrage(lid), DANMAKU_REQUEST_TIMEOUT_MS, [])
    : Promise.resolve([]);
  let text = lrcUrl
    ? await resolveWithTimeout(fetchLrcTextByUrl(lrcUrl), DANMAKU_REQUEST_TIMEOUT_MS, null)
    : null;
  if (!text && lid) {
    text = await resolveWithTimeout(pocketApi.getLiveLrc(lid), DANMAKU_REQUEST_TIMEOUT_MS, null);
  }

  if (!text) {
    const rows = await rowsPromise;
    const fallback = replayBarrageToDanmaku(rows);
    params.onInitialItems?.(fallback);
    return fallback;
  }

  const parsed = parseDanmaku(text);
  params.onInitialItems?.(parsed);
  const rows = await resolveWithTimeout(rowsPromise, DANMAKU_BARRAGE_ENRICH_TIMEOUT_MS, []);
  if (!rows.length) return parsed;
  return enrichReplayDanmaku(parsed, rows);
}

export async function loadLocalReplayDanmaku(uri?: string | null): Promise<DanmakuItem[]> {
  const target = String(uri || '').trim();
  if (!target) return [];
  try {
    const raw = await FileSystem.readAsStringAsync(target);
    if (!raw || !raw.trim()) return [];
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .filter(
            (item) => item && typeof item.text === 'string' && Number.isFinite(Number(item.time)),
          )
          .map((item) => ({
            time: Number(item.time),
            text: String(item.text),
            ...(item.nick ? { nick: String(item.nick) } : {}),
            ...(item.userId ? { userId: String(item.userId) } : {}),
            ...(item.avatar ? { avatar: String(item.avatar) } : {}),
            ...(Number.isFinite(Number(item.level)) ? { level: Number(item.level) } : {}),
          }))
          .sort((a, b) => a.time - b.time);
      }
    }
    return parseDanmaku(trimmed);
  } catch {
    return [];
  }
}
