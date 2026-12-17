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

interface IndexedRoomMessage {
  kind: TimelineMessageKind;
  isVoice: boolean;
  isGift: boolean;
  isImage: boolean;
  timeMs: number;
  localDateKey: string;
}

const roomMessageIndexCache = new WeakMap<object, IndexedRoomMessage>();

const VOICE_URL_RE = /\.(amr|aac|m4a|mp3|wav)(\?|$)/i;
const VOICE_EXT_RE = /^(mp3|m4a|aac|amr|wav|ogg|opus)$/;
const VIDEO_URL_RE = /\.(mp4|mov|m4v)(\?|$)/i;
const VIDEO_EXT_RE = /^(mp4|mov|m4v|3gp|mkv|webm)$/;
const IMAGE_URL_RE = /\.(jpg|jpeg|png|gif|webp)(\?|$)/i;
const IMAGE_EXT_RE = /^(jpe?g|png|gif|webp|bmp|heic|heif)$/;

function parseMessageMeta(msg: RoomMessageWire): ParsedMessageMeta {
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

function indexRoomMessage(msg: RoomMessageWire): IndexedRoomMessage {
  const cached = roomMessageIndexCache.get(msg as object);
  if (cached) return cached;

  const meta = parseMessageMeta(msg);
  const { r, ext, bodyObj, replyInfo, msgType, rawText } = meta;
  const bodyUrl = String(bodyObj?.url || '');
  const bodyExtName = String(bodyObj?.ext || '')
    .trim()
    .replace(/^\./, '')
    .toLowerCase();
  const bodyW = Number(bodyObj?.w ?? bodyObj?.imgWidth ?? bodyObj?.width ?? 0) || 0;
  const bodyH = Number(bodyObj?.h ?? bodyObj?.imgHeight ?? bodyObj?.height ?? 0) || 0;
  const bodyDur = Number(bodyObj?.dur ?? bodyObj?.duration ?? 0) || 0;

  let kind: TimelineMessageKind;
  if (msgType.includes('LIVE') || ext?.liveId || bodyObj?.liveId) {
    kind = 'live';
  } else if (
    msgType.includes('FLIP') ||
    ext?.questionId ||
    ext?.flipId ||
    bodyObj?.flipCardInfo ||
    bodyObj?.questionId
  ) {
    kind = 'flip';
  } else if (
    msgType === 'AUDIO' ||
    msgType.includes('VOICE') ||
    msgType.includes('AUDIO') ||
    ext?.voiceInfo ||
    bodyObj?.voiceInfo ||
    bodyObj?.audioInfo ||
    replyInfo?.voiceInfo ||
    VOICE_URL_RE.test(bodyUrl) ||
    (Boolean(bodyUrl) && VOICE_EXT_RE.test(bodyExtName))
  ) {
    kind = 'voice';
  } else if (
    msgType === 'VIDEO' ||
    msgType.includes('VIDEO') ||
    ext?.videoUrl ||
    VIDEO_URL_RE.test(bodyUrl) ||
    (Boolean(bodyUrl) && VIDEO_EXT_RE.test(bodyExtName))
  ) {
    kind = 'video';
  } else if (
    msgType.includes('EXPRESS') ||
    msgType.includes('EMOTION') ||
    ext?.emotionName ||
    bodyObj?.expressImgInfo
  ) {
    kind = 'sticker';
  } else if (
    msgType === 'IMAGE' ||
    msgType.includes('PIC') ||
    ext?.imgUrl ||
    IMAGE_URL_RE.test(bodyUrl) ||
    (Boolean(bodyUrl) &&
      (IMAGE_EXT_RE.test(bodyExtName) || (bodyW > 0 && bodyH > 0 && !(bodyDur > 0))))
  ) {
    kind = 'image';
  } else if (!replyInfo && (msgType.includes('GIFT') || r.giftInfo)) {
    kind = 'gift';
  } else if (rawText) {
    kind = 'text';
  } else if (bodyUrl) {
    kind = 'media';
  } else {
    kind = 'text';
  }

  let bodyExtObj: Record<string, any> | null | undefined;
  const getBodyExtObj = () => {
    if (bodyExtObj === undefined) bodyExtObj = parseJsonSafe(bodyObj?.extInfo);
    return bodyExtObj;
  };

  let isVoice = kind === 'voice';
  if (!isVoice) {
    const flipCard = parseJsonSafe(bodyObj?.flipCardInfo) || parseJsonSafe(ext?.flipCardInfo);
    isVoice = Boolean(
      ext?.voiceInfo ||
      bodyObj?.voiceInfo ||
      bodyObj?.audioInfo ||
      getBodyExtObj()?.voiceInfo ||
      replyInfo?.voiceInfo ||
      replyInfo?.replyGiftInfo?.voiceInfo ||
      flipCard?.answerAudio ||
      flipCard?.voiceUrl ||
      flipCard?.voiceInfo ||
      VOICE_URL_RE.test(bodyUrl) ||
      (Boolean(bodyUrl) && VOICE_EXT_RE.test(bodyExtName)),
    );
  }

  const isGift =
    kind === 'gift' ||
    Boolean(
      msgType.includes('GIFT') ||
      r.giftInfo ||
      bodyObj?.giftInfo ||
      ext?.giftInfo ||
      bodyObj?.giftReplyInfo ||
      ext?.giftReplyInfo,
    );

  let isImage = kind === 'image';
  if (!isImage && kind !== 'sticker') {
    isImage = Boolean(
      getBodyExtObj()?.imgUrl ||
      IMAGE_URL_RE.test(bodyUrl) ||
      (Boolean(bodyUrl) &&
        (IMAGE_EXT_RE.test(bodyExtName) || (bodyW > 0 && bodyH > 0 && !(bodyDur > 0)))),
    );
  }

  const timeMs = extractRoomMessageTimeMs(msg);
  const localDateKey = timeMs > 0 ? formatLocalDateKey(timeMs) : '';

  const entry: IndexedRoomMessage = {
    kind,
    isVoice,
    isGift,
    isImage,
    timeMs,
    localDateKey,
  };
  roomMessageIndexCache.set(msg as object, entry);
  return entry;
}

export function classifyRoomMessageKind(
  msg: RoomMessageWire | null | undefined,
): TimelineMessageKind {
  if (!msg || typeof msg !== 'object') return 'text';
  return indexRoomMessage(msg).kind;
}

export function matchesRoomMessageTypeFilter(
  msg: RoomMessageWire | null | undefined,
  filter: RoomMessageTypeFilter,
): boolean {
  if (filter === 'all') return true;
  if (!msg || typeof msg !== 'object') return false;
  const idx = indexRoomMessage(msg);
  if (filter === 'voice') return idx.isVoice;
  if (filter === 'gift') return idx.isGift;
  if (filter === 'image') return idx.isImage;
  return idx.kind === filter;
}

export function matchesRoomMessageTypeFilters(
  msg: RoomMessageWire | null | undefined,
  filters: ReadonlyArray<RoomMessageNonAllType>,
): boolean {
  if (!filters || filters.length === 0) return true;
  if (!msg || typeof msg !== 'object') return false;
  const idx = indexRoomMessage(msg);
  for (let i = 0; i < filters.length; i += 1) {
    const f = filters[i];
    if (f === 'voice') {
      if (idx.isVoice) return true;
    } else if (f === 'gift') {
      if (idx.isGift) return true;
    } else if (f === 'image') {
      if (idx.isImage) return true;
    } else if (idx.kind === f) {
      return true;
    }
  }
  return false;
}

export function computeRoomMessageTypeCounts(
  messages: ReadonlyArray<RoomMessageWire | null | undefined>,
): Record<RoomMessageTypeFilter, number> {
  const counts: Record<RoomMessageTypeFilter, number> = {
    all: messages.length,
    text: 0,
    image: 0,
    voice: 0,
    video: 0,
    flip: 0,
    live: 0,
    gift: 0,
  };
  for (let i = 0; i < messages.length; i += 1) {
    const item = messages[i];
    if (!item || typeof item !== 'object') continue;
    const idx = indexRoomMessage(item);
    if (idx.kind === 'text') counts.text += 1;
    else if (idx.kind === 'video') counts.video += 1;
    else if (idx.kind === 'live') counts.live += 1;
    else if (idx.kind === 'flip') counts.flip += 1;
    if (idx.isImage) counts.image += 1;
    if (idx.isVoice) counts.voice += 1;
    if (idx.isGift) counts.gift += 1;
  }
  return counts;
}

export function getIndexedRoomMessageDateKey(msg: RoomMessageWire | null | undefined): string {
  if (!msg || typeof msg !== 'object') return '';
  return indexRoomMessage(msg).localDateKey;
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

let cachedLocalDayRef = -1;
let cachedLocalDayStart = 0;

function localDayStartMs(ms: number): number {
  // Fast path: most calls within the same minute share the exact same local day start
  const minuteBucket = Math.floor(ms / 60000);
  if (minuteBucket === cachedLocalDayRef) return cachedLocalDayStart;
  const d = new Date(ms);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  cachedLocalDayRef = minuteBucket;
  cachedLocalDayStart = start;
  return start;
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
  if (!msg || typeof msg !== 'object') return false;
  const idx = indexRoomMessage(msg);
  if (idx.timeMs <= 0) return false;
  if (filter === 'today' || filter === '7d' || filter === '30d') {
    return idx.timeMs >= getRoomDateFilterFloorMs(filter, nowMs);
  }
  const clean = String(filter).trim();
  if (DATE_KEY_RE.test(clean)) {
    return idx.localDateKey === clean;
  }
  return true;
}
