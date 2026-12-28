import { translate } from '../i18n';
import type { PrivateMessageWire, WireRecord } from '../types';
import { messagePayload, messageText, parseMaybeJson, pickText } from './data';
import { parseDurationSeconds } from './duration';
import {
  COVER_URL_KEYS,
  IMAGE_URL_KEYS,
  MEDIA_INFO_KEYS,
  deepFindImageUrl,
  normalizePrivateMediaUrl,
} from './mediaUrl';

export type FlipPriceRow = { answerType: number; privateCost: number };

export function normalizePrivateFlipPrices(rows: WireRecord[]): FlipPriceRow[] {
  const prices: FlipPriceRow[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const answerType = Number(row.answerType ?? row.questionType ?? row.type);
    if (![1, 2, 3].includes(answerType)) continue;
    const cost = Number(row.privateCost ?? row.secretCost ?? row.price ?? row.cost);
    const privateCost = Number.isFinite(cost) && cost > 0 ? cost : 0;
    const existingIdx = prices.findIndex((p) => p.answerType === answerType);
    if (existingIdx >= 0) {
      if (prices[existingIdx].privateCost <= 0 && privateCost > 0) {
        prices[existingIdx] = { answerType, privateCost };
      }
      continue;
    }
    prices.push({ answerType, privateCost });
  }
  return prices;
}

export type PrivateMediaInfo = {
  url: string;
  type: 'audio' | 'video' | 'image';
  title: string;
  duration?: number;
  width?: number;
  height?: number;
  cover?: string;
} | null;

export type PrivateFlipCard = {
  question: string;
  answerText: string;
  answerType: number;
  cost?: number;
  media: PrivateMediaInfo;
};

const FLIP_CARD_KEYS = [
  'flipCardInfo',
  'filpCardInfo',
  'flipCardAudioInfo',
  'filpCardAudioInfo',
  'flipCardVideoInfo',
  'filpCardVideoInfo',
] as const;

const AUDIO_PRIORITY_KEYS = [
  'audioUrl',
  'voiceUrl',
  'voicePath',
  'audioPath',
  'url',
  'mediaUrl',
  'path',
  'message.url',
  'msg.url',
];

const VIDEO_PRIORITY_KEYS = [
  'videoUrl',
  'mp4Url',
  'playUrl',
  'url',
  'mediaUrl',
  'path',
  'message.url',
  'msg.url',
];

export function looksLikeAudioUrl(url: string): boolean {
  return /\.(mp3|m4a|aac|amr|wav|ogg)(\?|$)/i.test(String(url || '').toLowerCase());
}

export function looksLikeVideoUrl(url: string): boolean {
  const lower = String(url || '').toLowerCase();
  return (
    /\.(mp4|mov|m4v|3gp|webm)(\?|$)/i.test(lower) ||
    lower.includes('.m3u8') ||
    lower.includes('.flv')
  );
}

export function looksLikeImageUrl(url: string): boolean {
  return /\.(jpe?g|png|webp|gif|bmp|heic|avif)(\?|$)/i.test(String(url || '').toLowerCase());
}

export function answerTypeFromContext(source: unknown): number {
  if (!source || typeof source !== 'object') return 0;
  const src = source as WireRecord;
  const explicit = Number(src.answerType ?? src.answerTypeConfig ?? src.mediaAnswerType ?? 0);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  // 通用 type 可能是隐私类型（1 公开/2 私密/3 匿名）或消息类型，不能直接当 answerType。
  // 只有明确的媒体类型字符串才作为线索；IMAGE 不对应翻牌回复类型，返回 0。
  const genericType = typeof src.type === 'string' ? src.type.toUpperCase() : '';
  if (genericType.includes('AUDIO') || genericType.includes('VOICE')) return 2;
  if (genericType.includes('VIDEO')) return 3;
  return 0;
}

export function messageTypeOf(...sources: unknown[]): string {
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const record = source as WireRecord;
    const raw = record.messageType || record.msgType || record.contentType || record.type;
    const value = String(raw ?? '')
      .trim()
      .toUpperCase();
    if (value) return value;
  }
  return '';
}

export function extractDuration(source: unknown): number {
  const src = source as WireRecord | null | undefined;
  const v = parseDurationSeconds(
    src?.duration ||
      src?.time ||
      src?.second ||
      src?.audioTime ||
      src?.length ||
      src?.playTime ||
      src?.videoTime ||
      0,
  );
  return Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

export function isMediaPlaceholderText(value: string): boolean {
  const trimmed = String(value || '').trim();
  if (!trimmed) return true;
  return (
    /^[\[【]?(语音|视频|图片|媒体|链接|翻牌提问|翻牌回复)消息?[\]】]?$/.test(trimmed) ||
    trimmed === '[空消息]' ||
    trimmed === '空消息' ||
    trimmed === translate('[语音消息]') ||
    trimmed === translate('[视频消息]') ||
    trimmed === translate('[图片消息]') ||
    trimmed === translate('语音消息') ||
    trimmed === translate('视频消息') ||
    trimmed === translate('图片消息') ||
    trimmed === translate('媒体消息') ||
    trimmed === translate('链接消息') ||
    trimmed === translate('[空消息]')
  );
}

const MAX_MEDIA_CANDIDATE_DEPTH = 8;
const MAX_MEDIA_CANDIDATES = 128;

export function collectPrivateMessageMediaCandidates(msg: PrivateMessageWire): WireRecord[] {
  const content = msg?.content || {};
  const payload = messagePayload(msg) || {};
  const candidates: WireRecord[] = [];
  const seen = new Set<unknown>();

  function addCandidate(obj: unknown) {
    if (!obj || typeof obj !== 'object' || seen.has(obj)) return;
    if (candidates.length >= MAX_MEDIA_CANDIDATES) return;
    seen.add(obj);
    candidates.push(obj as WireRecord);
  }

  function pushBody(source: unknown, depth = 0) {
    if (!source || typeof source !== 'object') return;
    if (depth > MAX_MEDIA_CANDIDATE_DEPTH || candidates.length >= MAX_MEDIA_CANDIDATES) return;
    const record = source as WireRecord;
    addCandidate(record);

    for (const key of FLIP_CARD_KEYS) {
      if (!record[key]) continue;
      const parsed = parseMaybeJson(record[key]);
      if (parsed && typeof parsed === 'object') pushBody(parsed, depth + 1);
    }

    for (const key of MEDIA_INFO_KEYS) {
      if (!record[key]) continue;
      const parsed = parseMaybeJson(record[key]);
      if (parsed && typeof parsed === 'object') pushBody(parsed, depth + 1);
      else if (record[key] && typeof record[key] === 'object') addCandidate(record[key]);
    }

    for (const k of ['answer', 'answerContent', 'replyContent']) {
      const rawAns = record[k];
      if (typeof rawAns === 'string') {
        const parsed = parseMaybeJson(rawAns);
        if (parsed && typeof parsed === 'object') pushBody(parsed, depth + 1);
      } else if (rawAns && typeof rawAns === 'object') {
        pushBody(rawAns, depth + 1);
      }
    }

    for (const k of ['text', 'messageText', 'replyText', 'body', 'content']) {
      if (typeof record[k] === 'string') {
        const p = parseMaybeJson(record[k]);
        if (p && typeof p === 'object') pushBody(p, depth + 1);
      }
    }

    if (Array.isArray(record.bodys)) {
      for (const b of record.bodys) {
        const parsed = typeof b === 'string' ? parseMaybeJson(b) : b;
        if (parsed) pushBody(parsed, depth + 1);
      }
    } else if (record.bodys && typeof record.bodys === 'object') {
      pushBody(record.bodys, depth + 1);
    }
    if (record.body && typeof record.body === 'object') pushBody(record.body, depth + 1);
    if (record.content && typeof record.content === 'object') pushBody(record.content, depth + 1);
  }

  if (content && typeof content === 'object') pushBody(content);
  if (msg && typeof msg === 'object') pushBody(msg);
  if (payload && typeof payload === 'object') pushBody(payload);

  const bodyRawCandidates = [];
  if (typeof msg?.bodys === 'string') bodyRawCandidates.push(msg.bodys);
  if (typeof content?.bodys === 'string') bodyRawCandidates.push(content.bodys);
  if (typeof msg?.body === 'string') bodyRawCandidates.push(msg.body);
  if (typeof content?.body === 'string') bodyRawCandidates.push(content.body);
  if (typeof msg?.content === 'string') bodyRawCandidates.push(msg.content);
  if (typeof msg?.msgContent === 'string') bodyRawCandidates.push(msg.msgContent);
  if (typeof msg?.message === 'string') bodyRawCandidates.push(msg.message);
  for (const raw of bodyRawCandidates) {
    const parsed = parseMaybeJson(raw);
    if (parsed) pushBody(parsed);
  }

  return candidates.filter(Boolean);
}

function pickImageSize(sources: unknown[]): { width: number; height: number } {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    const record = src as WireRecord;
    const width = Number(
      record.imgWidth || record.width || record.imageWidth || record.picWidth || 0,
    );
    const height = Number(
      record.imgHeight || record.height || record.imageHeight || record.picHeight || 0,
    );
    if (width > 0 && height > 0) return { width, height };
  }
  return { width: 0, height: 0 };
}

function pickVideoCover(sources: unknown[]): string {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    const raw = pickText(src, COVER_URL_KEYS);
    if (raw) return normalizePrivateMediaUrl(raw, 'source');
  }
  return '';
}

function makeMedia(
  url: string,
  type: 'audio' | 'video' | 'image',
  sources: unknown[] = [],
): PrivateMediaInfo {
  const d = sources.reduce<number>((best, src) => best || extractDuration(src), 0);
  const titleMap: Record<string, string> = {
    audio: translate('语音消息'),
    video: translate('视频消息'),
    image: translate('图片消息'),
  };
  const size = type === 'image' ? pickImageSize(sources) : { width: 0, height: 0 };
  const cover = type === 'video' ? pickVideoCover(sources) : '';
  return {
    url,
    type,
    title: titleMap[type] || translate('媒体消息'),
    ...(d > 0 ? { duration: d } : {}),
    ...(size.width > 0 && size.height > 0 ? { width: size.width, height: size.height } : {}),
    ...(cover ? { cover } : {}),
  };
}

function inferMessageFlipAnswerType(
  msg: PrivateMessageWire,
  content: WireRecord,
  payload: WireRecord,
): number {
  const fromRoot =
    answerTypeFromContext(msg) || answerTypeFromContext(content) || answerTypeFromContext(payload);
  if (fromRoot) return fromRoot;
  for (const key of FLIP_CARD_KEYS) {
    const raw = payload?.[key] || content?.[key] || msg?.[key];
    if (!raw) continue;
    const parsed = parseMaybeJson(raw);
    const at = answerTypeFromContext(parsed);
    if (at) return at;
    if (key.toLowerCase().includes('audio')) return 2;
    if (key.toLowerCase().includes('video')) return 3;
  }
  if (content?.flipCardAudioInfo || msg?.flipCardAudioInfo || content?.filpCardAudioInfo) return 2;
  if (content?.flipCardVideoInfo || msg?.flipCardVideoInfo || content?.filpCardVideoInfo) return 3;
  return 0;
}

export function privateMessageMedia(msg: PrivateMessageWire): PrivateMediaInfo {
  const content = (
    msg?.content && typeof msg.content === 'object' ? msg.content : {}
  ) as WireRecord;
  const payloadObj = messagePayload(msg);
  const p = (payloadObj && typeof payloadObj === 'object' ? payloadObj : {}) as WireRecord;
  const candidates = collectPrivateMessageMediaCandidates(msg);
  const rootType = messageTypeOf(msg, content, p);
  const rootAnswerType = inferMessageFlipAnswerType(msg, content, p);
  const sharedSources = [content, p, msg];

  // 第一优先级：语音（audio），避免含封面图的语音卡片被误认成图片
  for (const item of candidates) {
    const rawUrl = pickText(item, AUDIO_PRIORITY_KEYS);
    if (!rawUrl) continue;
    const itemType = messageTypeOf(item, msg, content, p);
    const answerType = answerTypeFromContext(item) || rootAnswerType;
    const imageLike = looksLikeImageUrl(rawUrl);
    const url = normalizePrivateMediaUrl(rawUrl, imageLike ? 'source' : 'mp4');
    const hasAudioField = Boolean(
      item.audioUrl || item.voiceUrl || item.audioPath || item.voicePath,
    );
    if (
      looksLikeAudioUrl(url) ||
      ((itemType.includes('AUDIO') || itemType.includes('VOICE') || rootType.includes('AUDIO')) &&
        !looksLikeVideoUrl(url) &&
        !imageLike) ||
      (answerType === 2 && !looksLikeVideoUrl(url) && !imageLike) ||
      (hasAudioField && !looksLikeVideoUrl(url) && !imageLike)
    ) {
      return makeMedia(url, 'audio', [item, ...sharedSources]);
    }
  }

  // 第二优先级：视频（video）— 优先取视频播放地址，决不把 cover/coverUrl 当成播放地址
  for (const item of candidates) {
    const rawUrl = pickText(item, VIDEO_PRIORITY_KEYS);
    if (!rawUrl) continue;
    const itemType = messageTypeOf(item, msg, content, p);
    const answerType = answerTypeFromContext(item) || rootAnswerType;
    const imageLike = looksLikeImageUrl(rawUrl);
    const url = normalizePrivateMediaUrl(rawUrl, imageLike ? 'source' : 'mp4');
    const hasVideoField = Boolean(item.videoUrl || item.mp4Url || item.playUrl);
    // cover/poster 只是封面字段，不能单独作为“这是视频”的证据：
    // 语音/图片卡片也可能带封面，若 url 是音频/图片更不能判成视频。
    if (
      looksLikeVideoUrl(url) ||
      ((itemType.includes('VIDEO') || itemType.includes('MOVIE') || rootType.includes('VIDEO')) &&
        !looksLikeAudioUrl(url) &&
        !imageLike) ||
      (answerType === 3 && !looksLikeAudioUrl(url) && !imageLike) ||
      (hasVideoField && !looksLikeAudioUrl(url) && !imageLike)
    ) {
      return makeMedia(url, 'video', [item, ...sharedSources]);
    }
  }

  // 第三优先级：图片（image）
  for (const item of candidates) {
    const rawUrl = pickText(item, IMAGE_URL_KEYS);
    if (!rawUrl) continue;
    const itemType = messageTypeOf(item, msg, content, p);
    const url = normalizePrivateMediaUrl(rawUrl, 'source');
    const isMediaUrl = looksLikeAudioUrl(url) || looksLikeVideoUrl(url);
    if (
      !isMediaUrl &&
      (looksLikeImageUrl(url) ||
        itemType.includes('IMAGE') ||
        itemType.includes('PIC') ||
        rootType.includes('IMAGE') ||
        Boolean(item.imgUrl || item.imageUrl || item.pictureUrl || item.picUrl || item.photoUrl))
    ) {
      return makeMedia(url, 'image', [item, ...sharedSources]);
    }
  }

  const rawText = String(
    msg?.body || msg?.bodys || msg?.msgContent || msg?.content || msg?.message || '',
  );
  const urlMatch = rawText.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) {
    const url3 = urlMatch[0];
    if (looksLikeAudioUrl(url3)) return makeMedia(url3, 'audio', [msg]);
    if (looksLikeVideoUrl(url3)) return makeMedia(url3, 'video', [msg]);
    if (looksLikeImageUrl(url3)) return makeMedia(url3, 'image', [msg, content]);
  }

  const deepImage = deepFindImageUrl(msg) || deepFindImageUrl(content) || deepFindImageUrl(p);
  if (deepImage) {
    return makeMedia(normalizePrivateMediaUrl(deepImage, 'source'), 'image', [msg, content, p]);
  }

  return null;
}

function getFlipCardRecord(msg: PrivateMessageWire): WireRecord | null {
  const payloadObj = messagePayload(msg);
  const payload = payloadObj && typeof payloadObj === 'object' ? (payloadObj as WireRecord) : null;
  const content =
    msg?.content && typeof msg.content === 'object' ? (msg.content as WireRecord) : null;
  for (const source of [content, payload, msg]) {
    if (!source) continue;
    for (const key of FLIP_CARD_KEYS) {
      const raw = source[key];
      if (!raw) continue;
      const candidate = typeof raw === 'string' ? parseMaybeJson(raw) : raw;
      if (candidate && typeof candidate === 'object') return candidate as WireRecord;
    }
  }
  return null;
}

function isPureJsonString(str: string): boolean {
  return (str.startsWith('{') && str.endsWith('}')) || (str.startsWith('[') && str.endsWith(']'));
}

function extractPlainAnswerText(
  raw: unknown,
  questionId: string,
  hasMedia: boolean,
  depth = 0,
): string {
  if (raw === null || raw === undefined || depth > 3) return '';
  if (typeof raw === 'number') {
    const s = String(raw);
    if (questionId && s === questionId) return '';
    if (hasMedia && /^\d{6,}$/.test(s)) return '';
    return s;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (isPureJsonString(trimmed)) {
      const parsed = parseMaybeJson(trimmed);
      if (parsed && typeof parsed === 'object') {
        return extractPlainAnswerText(parsed, questionId, hasMedia, depth + 1);
      }
      return '';
    }
    if (isMediaPlaceholderText(trimmed)) return '';
    if (questionId && trimmed === questionId) return '';
    if (hasMedia && (/^\d{6,}$/.test(trimmed) || /^https?:\/\//i.test(trimmed))) return '';
    return trimmed;
  }
  if (typeof raw === 'object') {
    const record = raw as WireRecord;
    for (const key of ['answerText', 'replyText', 'replyContent', 'text', 'content', 'answer']) {
      if (record[key] === undefined || record[key] === null) continue;
      const val = extractPlainAnswerText(record[key], questionId, hasMedia, depth + 1);
      if (val) return val;
    }
    return '';
  }
  return '';
}

function extractFlipQuestionText(
  msg: PrivateMessageWire,
  parsedCard: WireRecord | null,
  content: WireRecord | null,
  payload: WireRecord | null,
): string {
  for (const src of [parsedCard, content, payload, msg]) {
    if (!src) continue;
    for (const key of ['question', 'answerQuestion', 'askContent', 'questionContent']) {
      const val = src[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
  }
  return '';
}

function extractFlipQuestionId(
  msg: PrivateMessageWire,
  parsedCard: WireRecord | null,
  content: WireRecord | null,
  payload: WireRecord | null,
): string {
  for (const src of [parsedCard, content, payload, msg]) {
    if (!src) continue;
    const raw = src.questionId ?? src.qid;
    if (raw !== undefined && raw !== null && String(raw).trim()) return String(raw).trim();
  }
  return '';
}

function extractFlipAnswerText(
  msg: PrivateMessageWire,
  parsedCard: WireRecord | null,
  content: WireRecord | null,
  payload: WireRecord | null,
  questionId: string,
  hasMedia: boolean,
): { text: string; explicit: boolean } {
  const sources = [parsedCard, content, payload, msg].filter((s): s is WireRecord => Boolean(s));

  for (const src of sources) {
    for (const key of ['answer', 'answerContent', 'answerText', 'replyContent', 'replyText']) {
      const val = extractPlainAnswerText(src[key], questionId, hasMedia);
      if (val) return { text: val, explicit: true };
    }
  }

  for (const src of sources) {
    for (const key of ['text', 'messageText', 'body']) {
      const val = extractPlainAnswerText(src[key], questionId, hasMedia);
      if (val) return { text: val, explicit: false };
    }
  }

  const fallbackMsgText = extractPlainAnswerText(messageText(msg), questionId, hasMedia);
  if (fallbackMsgText) return { text: fallbackMsgText, explicit: false };

  return { text: '', explicit: false };
}

export function extractPrivateFlipCard(
  msg: PrivateMessageWire,
  resolvedMedia: PrivateMediaInfo,
  isMine = false,
): PrivateFlipCard | null {
  const content =
    msg?.content && typeof msg.content === 'object' ? (msg.content as WireRecord) : null;
  const payloadObj = messagePayload(msg);
  const payload = payloadObj && typeof payloadObj === 'object' ? (payloadObj as WireRecord) : null;
  const msgType = messageTypeOf(msg, content, payload);

  // 粉丝自己发出的翻牌提问不能渲染成带引用框的“翻牌回复卡片”
  if (msgType === 'FLIPCARD_QUESTION') return null;

  const parsedCard = getFlipCardRecord(msg);
  const qRaw = extractFlipQuestionText(msg, parsedCard, content, payload);
  const isAnswerType =
    msgType === 'FLIPCARD_ANSWER' ||
    msgType === 'FLIPCARD' ||
    msgType === 'FLIP' ||
    msgType === 'FLIPCARD_AUDIO' ||
    msgType === 'FLIPCARD_VIDEO';

  if (!parsedCard && !qRaw && !isAnswerType) return null;

  const questionId = extractFlipQuestionId(msg, parsedCard, content, payload);
  const { text: answerText, explicit } = extractFlipAnswerText(
    msg,
    parsedCard,
    content,
    payload,
    questionId,
    Boolean(resolvedMedia),
  );

  // 自己发出的消息若既没有显式回答、也没有媒体，且文本空或仅与原提问相同，说明只是普通提问气泡
  if (isMine && !explicit && !resolvedMedia && (!answerText || (qRaw && answerText === qRaw))) {
    return null;
  }
  if (!qRaw && !answerText && !resolvedMedia) return null;

  const inferType =
    resolvedMedia?.type === 'audio'
      ? 2
      : resolvedMedia?.type === 'video'
        ? 3
        : Number(
            parsedCard?.answerType ||
              answerTypeFromContext(msg) ||
              answerTypeFromContext(content) ||
              answerTypeFromContext(payload) ||
              answerTypeFromContext(parsedCard),
          ) || 1;

  const rawCost = Number(
    parsedCard?.cost || parsedCard?.price || content?.cost || payload?.cost || msg?.cost || 0,
  );

  return {
    question: qRaw,
    answerText,
    answerType: inferType,
    ...(Number.isFinite(rawCost) && rawCost > 0 ? { cost: rawCost } : null),
    media: resolvedMedia,
  };
}

export function privateMessageText(
  msg: PrivateMessageWire,
  precomputedMedia?: PrivateMediaInfo,
): string {
  const content =
    msg?.content && typeof msg.content === 'object' ? (msg.content as WireRecord) : null;
  const payloadObj = messagePayload(msg);
  const payload = payloadObj && typeof payloadObj === 'object' ? (payloadObj as WireRecord) : null;
  const msgType = messageTypeOf(msg, content, payload);
  const parsedCard = getFlipCardRecord(msg);
  const qRaw = extractFlipQuestionText(msg, parsedCard, content, payload);

  if (msgType === 'FLIPCARD_QUESTION') {
    const plain =
      qRaw ||
      extractPlainAnswerText(content?.text || msg?.text || messageText(msg), '', false) ||
      translate('[空消息]');
    return plain;
  }

  const resolvedMedia =
    precomputedMedia !== undefined ? precomputedMedia : privateMessageMedia(msg);
  const questionId = extractFlipQuestionId(msg, parsedCard, content, payload);
  const { text: flipAns } = extractFlipAnswerText(
    msg,
    parsedCard,
    content,
    payload,
    questionId,
    Boolean(resolvedMedia),
  );

  if (parsedCard || qRaw || msgType === 'FLIPCARD_ANSWER') {
    if (qRaw && flipAns) return translate('问：{q}\n答：{answer}', { q: qRaw, answer: flipAns });
    if (resolvedMedia?.type === 'audio') {
      return qRaw ? translate('问：{q}\n答：[语音消息]', { q: qRaw }) : translate('[语音消息]');
    }
    if (resolvedMedia?.type === 'video') {
      return qRaw ? translate('问：{q}\n答：[视频消息]', { q: qRaw }) : translate('[视频消息]');
    }
    if (resolvedMedia?.type === 'image') {
      return qRaw ? translate('问：{q}\n答：[图片消息]', { q: qRaw }) : translate('[图片消息]');
    }
    if (qRaw) return translate('问：{q}', { q: qRaw });
    if (flipAns) return flipAns;
  }

  const text =
    messageText(msg) ||
    pickText(msg, ['content.text', 'content.replyText', 'text', 'message', 'msg']) ||
    pickText(payload, ['text', 'replyText', 'content', 'message.text', 'msg.text']) ||
    '';

  const t = String(text).trim();
  if (isPureJsonString(t)) {
    if (resolvedMedia?.type === 'audio') return translate('[语音消息]');
    if (resolvedMedia?.type === 'video') return translate('[视频消息]');
    if (resolvedMedia?.type === 'image') return translate('[图片消息]');
  }
  return text || resolvedMedia?.title || translate('[空消息]');
}

function collapseSingleLine(value: string): string {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isGenericPrivatePreview(value: string): boolean {
  const trimmed = collapseSingleLine(value);
  if (!trimmed || isMediaPlaceholderText(trimmed)) return true;
  if (trimmed === translate('点击查看')) return true;
  return /^[\[【]?(私密翻牌|翻牌回复|翻牌提问|翻牌消息|翻牌|语音消息|语音回复|语音|视频消息|视频回复|视频|图片消息|图片|空消息|消息)[\]】]?$/.test(
    trimmed,
  );
}

export function formatPrivateMessageSummary(msg: PrivateMessageWire, isMine = false): string {
  const media = privateMessageMedia(msg);
  const card = extractPrivateFlipCard(msg, media, isMine);
  if (card) {
    const ans = collapseSingleLine(card.answerText);
    if (ans) return `${translate('私密翻牌')} · ${ans}`;
    if (media?.type === 'audio') return translate('私密翻牌 · 语音回复');
    if (media?.type === 'video') return translate('私密翻牌 · 视频回复');
    if (media?.type === 'image') return `${translate('私密翻牌')} · ${translate('图片消息')}`;
    const q = collapseSingleLine(card.question);
    if (q) return `${translate('私密翻牌')} · ${q}`;
  }
  return collapseSingleLine(privateMessageText(msg, media));
}

export function formatPrivateConversationPreview(
  conv: WireRecord | null | undefined,
  cachedRich?: { time?: number; text?: string } | null,
  convTimeMs = 0,
): string {
  const rawNewest = String(conv?.newestMessage ?? '').trim();
  const isJson = isPureJsonString(rawNewest);
  const isGeneric = isGenericPrivatePreview(rawNewest);

  if (rawNewest && !isJson && !isGeneric) {
    return collapseSingleLine(rawNewest);
  }

  if (conv && typeof conv === 'object') {
    const probe: PrivateMessageWire = isJson
      ? ({ ...conv, msgContent: rawNewest } as PrivateMessageWire)
      : (conv as PrivateMessageWire);
    const parsed = formatPrivateMessageSummary(probe, false);
    if (parsed && !isPureJsonString(parsed) && !isGenericPrivatePreview(parsed)) {
      return parsed;
    }
  }

  const cachedText = collapseSingleLine(cachedRich?.text || '');
  const cachedTime = Number(cachedRich?.time) || 0;
  if (
    cachedText &&
    !isGenericPrivatePreview(cachedText) &&
    (!cachedTime || !convTimeMs || convTimeMs <= cachedTime + 5000)
  ) {
    return cachedText;
  }

  if (rawNewest && !isJson) return collapseSingleLine(rawNewest);
  return translate('点击查看');
}
