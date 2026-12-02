import type { RoomMessageWire } from '../types';
import { extractRoomMessageTimeMs } from './roomCacheLogic';

export type TimelineMessageKind =
  'text' | 'image' | 'voice' | 'video' | 'live' | 'flip' | 'sticker' | 'gift' | 'media';

export type RoomMessageTypeFilter =
  'all' | 'text' | 'image' | 'voice' | 'video' | 'flip' | 'live' | 'gift';

export type RoomMessageNonAllType = Exclude<RoomMessageTypeFilter, 'all'>;

export type RoomMessageDateFilter = 'all' | 'today' | '7d' | '30d' | string;

function parseJsonSafe(raw: unknown): Record<string, any> | null {
  if (raw && typeof raw === 'object') return raw as Record<string, any>;
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s.startsWith('{') && !s.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(s);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}

interface ParsedMessageMeta {
  r: Record<string, any>;
  ext: Record<string, any> | null;
  bodyObj: Record<string, any> | null;
  replyInfo: Record<string, any> | null;
  msgType: string;
  rawText: string;
}

function parseMessageMeta(msg: RoomMessageWire | null | undefined): ParsedMessageMeta | null {
  if (!msg || typeof msg !== 'object') return null;
  const r = msg as Record<string, any>;
  const ext = parseJsonSafe(r.extInfo);
  const bodyObj = parseJsonSafe(r.body) || parseJsonSafe(r.bodys);
  const replyInfo =
    parseJsonSafe(bodyObj?.replyInfo) ||
    parseJsonSafe(bodyObj?.giftReplyInfo) ||
    parseJsonSafe(bodyObj?.reply) ||
    parseJsonSafe(ext?.replyInfo) ||
    parseJsonSafe(ext?.giftReplyInfo) ||
    parseJsonSafe(bodyObj?.flipCardInfo) ||
    parseJsonSafe(ext?.flipCardInfo) ||
    parseJsonSafe(r.replyInfo) ||
    parseJsonSafe(r.giftReplyInfo);

  const rawText = String(
    ext?.text ||
      bodyObj?.text ||
      bodyObj?.content ||
      replyInfo?.text ||
      r.msgContent ||
      (typeof r.text === 'string' ? r.text : '') ||
      (typeof r.bodys === 'string' && !bodyObj ? r.bodys : '') ||
      (typeof r.body === 'string' && !bodyObj ? r.body : '') ||
      '',
  ).trim();

  const msgType = String(
    r.msgType || r.extMsgType || ext?.messageType || bodyObj?.messageType || bodyObj?.msgType || '',
  ).toUpperCase();

  return { r, ext, bodyObj, replyInfo, msgType, rawText };
}

export function classifyRoomMessageKind(
  msg: RoomMessageWire | null | undefined,
): TimelineMessageKind {
  const meta = parseMessageMeta(msg);
  if (!meta) return 'text';
  const { r, ext, bodyObj, replyInfo, msgType, rawText } = meta;
  const bodyUrl = String(bodyObj?.url || '');
  const bodyExt = String(bodyObj?.ext || '')
    .trim()
    .replace(/^\./, '')
    .toLowerCase();
  const bodyW = Number(bodyObj?.w ?? bodyObj?.imgWidth ?? bodyObj?.width ?? 0) || 0;
  const bodyH = Number(bodyObj?.h ?? bodyObj?.imgHeight ?? bodyObj?.height ?? 0) || 0;
  const bodyDur = Number(bodyObj?.dur ?? bodyObj?.duration ?? 0) || 0;

  if (msgType.includes('LIVE') || ext?.liveId || bodyObj?.liveId) {
    return 'live';
  }
  if (
    msgType.includes('FLIP') ||
    ext?.questionId ||
    ext?.flipId ||
    bodyObj?.flipCardInfo ||
    bodyObj?.questionId
  ) {
    return 'flip';
  }
  if (
    msgType === 'AUDIO' ||
    msgType.includes('VOICE') ||
    msgType.includes('AUDIO') ||
    ext?.voiceInfo ||
    bodyObj?.voiceInfo ||
    bodyObj?.audioInfo ||
    replyInfo?.voiceInfo ||
    /\.(amr|aac|m4a|mp3|wav)(\?|$)/i.test(bodyUrl) ||
    (Boolean(bodyUrl) && /^(mp3|m4a|aac|amr|wav|ogg|opus)$/.test(bodyExt))
  ) {
    return 'voice';
  }
  if (
    msgType === 'VIDEO' ||
    msgType.includes('VIDEO') ||
    ext?.videoUrl ||
    /\.(mp4|mov|m4v)(\?|$)/i.test(bodyUrl) ||
    (Boolean(bodyUrl) && /^(mp4|mov|m4v|3gp|mkv|webm)$/.test(bodyExt))
  ) {
    return 'video';
  }
  if (
    msgType.includes('EXPRESS') ||
    msgType.includes('EMOTION') ||
    ext?.emotionName ||
    bodyObj?.expressImgInfo
  ) {
    return 'sticker';
  }
  if (
    msgType === 'IMAGE' ||
    msgType.includes('PIC') ||
    ext?.imgUrl ||
    /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(bodyUrl) ||
    (Boolean(bodyUrl) &&
      (/^(jpe?g|png|gif|webp|bmp|heic|heif)$/.test(bodyExt) ||
        (bodyW > 0 && bodyH > 0 && !(bodyDur > 0))))
  ) {
    return 'image';
  }
  if (!replyInfo && (msgType.includes('GIFT') || r.giftInfo)) {
    return 'gift';
  }
  if (rawText) return 'text';
  if (bodyUrl) return 'media';
  return 'text';
}

export function matchesRoomMessageTypeFilter(
  msg: RoomMessageWire | null | undefined,
  filter: RoomMessageTypeFilter,
): boolean {
  if (filter === 'all') return true;
  if (!msg || typeof msg !== 'object') return false;
  const kind = classifyRoomMessageKind(msg);
  if (filter === 'voice') {
    if (kind === 'voice') return true;
    const meta = parseMessageMeta(msg);
    const bodyUrl = String(meta?.bodyObj?.url || '');
    const bodyExt = parseJsonSafe(meta?.bodyObj?.extInfo);
    const bodyExtName = String(meta?.bodyObj?.ext || '')
      .trim()
      .replace(/^\./, '')
      .toLowerCase();
    const flipCard =
      parseJsonSafe(meta?.bodyObj?.flipCardInfo) || parseJsonSafe(meta?.ext?.flipCardInfo);
    return Boolean(
      meta?.ext?.voiceInfo ||
      meta?.bodyObj?.voiceInfo ||
      meta?.bodyObj?.audioInfo ||
      bodyExt?.voiceInfo ||
      meta?.replyInfo?.voiceInfo ||
      meta?.replyInfo?.replyGiftInfo?.voiceInfo ||
      flipCard?.answerAudio ||
      flipCard?.voiceUrl ||
      flipCard?.voiceInfo ||
      /\.(amr|aac|m4a|mp3|wav)(\?|$)/i.test(bodyUrl) ||
      (Boolean(bodyUrl) && /^(mp3|m4a|aac|amr|wav|ogg|opus)$/.test(bodyExtName)),
    );
  }
  if (filter === 'gift') {
    if (kind === 'gift') return true;
    const meta = parseMessageMeta(msg);
    return Boolean(
      meta?.msgType.includes('GIFT') ||
      meta?.r?.giftInfo ||
      meta?.bodyObj?.giftInfo ||
      meta?.ext?.giftInfo ||
      meta?.bodyObj?.giftReplyInfo ||
      meta?.ext?.giftReplyInfo,
    );
  }
  if (filter === 'image') {
    if (kind === 'image') return true;
    if (kind === 'sticker') return false;
    const meta = parseMessageMeta(msg);
    const bodyExt = parseJsonSafe(meta?.bodyObj?.extInfo);
    const bodyUrl = String(meta?.bodyObj?.url || '');
    const bodyExtName = String(meta?.bodyObj?.ext || '')
      .trim()
      .replace(/^\./, '')
      .toLowerCase();
    const w = Number(meta?.bodyObj?.w ?? meta?.bodyObj?.imgWidth ?? meta?.bodyObj?.width ?? 0) || 0;
    const h =
      Number(meta?.bodyObj?.h ?? meta?.bodyObj?.imgHeight ?? meta?.bodyObj?.height ?? 0) || 0;
    const dur = Number(meta?.bodyObj?.dur ?? meta?.bodyObj?.duration ?? 0) || 0;
    return Boolean(
      bodyExt?.imgUrl ||
      /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(bodyUrl) ||
      (Boolean(bodyUrl) &&
        (/^(jpe?g|png|gif|webp|bmp|heic|heif)$/.test(bodyExtName) ||
          (w > 0 && h > 0 && !(dur > 0)))),
    );
  }
  return kind === filter;
}

export function matchesRoomMessageTypeFilters(
  msg: RoomMessageWire | null | undefined,
  filters: ReadonlyArray<RoomMessageNonAllType>,
): boolean {
  if (!filters || filters.length === 0) return true;
  return filters.some((f) => matchesRoomMessageTypeFilter(msg, f));
}

const DAY_MS = 24 * 3600 * 1000;
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatLocalDateKey(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localDayStartMs(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function getRoomDateFilterFloorMs(
  filter: RoomMessageDateFilter,
  nowMs = Date.now(),
): number {
  if (!filter || filter === 'all') return 0;
  if (filter === 'today') return localDayStartMs(nowMs);
  if (filter === '7d') return localDayStartMs(nowMs) - 6 * DAY_MS;
  if (filter === '30d') return localDayStartMs(nowMs) - 29 * DAY_MS;
  const m = DATE_KEY_RE.exec(String(filter).trim());
  if (!m) return 0;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const day = Number(m[3]);
  const ts = new Date(y, mo, day).getTime();
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

export function matchesRoomDateFilter(
  msg: RoomMessageWire | null | undefined,
  filter: RoomMessageDateFilter,
  nowMs = Date.now(),
): boolean {
  if (!filter || filter === 'all') return true;
  const ts = extractRoomMessageTimeMs(msg);
  if (ts <= 0) return false;
  if (filter === 'today' || filter === '7d' || filter === '30d') {
    return ts >= getRoomDateFilterFloorMs(filter, nowMs);
  }
  const clean = String(filter).trim();
  if (DATE_KEY_RE.test(clean)) {
    return formatLocalDateKey(ts) === clean;
  }
  return true;
}
