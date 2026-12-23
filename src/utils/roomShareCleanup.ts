import type { RoomMessageWire } from '../types';
import { messagePayload, parseMaybeJson } from './data';
import { extractRoomMessageTimeMs } from './roomCacheLogic';

export interface RoomShareDeleteSpec {
  channelId: string;
  serverId?: string;
  msgIdClient: string;
  msgTime: number;
  summary: string;
  postId: string;
  /** 卡片类型：SHARE_POSTS（社区帖子）/ SHARE_LIVE（直播或直播回放） */
  shareKind?: 'SHARE_POSTS' | 'SHARE_LIVE';
}

export interface RoomSelfIdentity {
  userId?: string;
  accId?: string;
}

export interface ShareExpTimePoint {
  timeMs: number;
  sourceName: string;
  addExp: number;
}

export interface MemberRoomAccessRecord {
  memberKey: string;
  memberName: string;
  bigChannelId?: string;
  smallChannelId?: string;
  bigStatus?: 'ok' | '403' | 'other';
  smallStatus?: 'ok' | '403' | 'other';
  reason?: string;
}

export type RoomScanDepth = '100' | '300' | '1000' | 'unlimited';

export function getTargetMsgLimitForDepth(depth: RoomScanDepth): number {
  if (depth === 'unlimited') return Number.POSITIVE_INFINITY;
  if (depth === '1000') return 1000;
  if (depth === '300') return 300;
  return 100;
}

/**
 * 计算房间历史消息翻页下一页 nextTime 游标：
 * - 服务端显式返回 nextTime = 0 或空页 → 已拉到底（返回 0）
 * - 不再因为单页条数 < 20 就提前截断，支持 1000 条与无限查完整翻到底
 * - 自动防游标倒退/停滞/重复死循环
 */
export function resolveNextRoomScanCursor(params: {
  prevNextTime: number;
  respNextTime: unknown;
  oldestMsgTime: number;
  pageCount: number;
  seenCursors: ReadonlySet<number>;
}): number {
  const { prevNextTime, respNextTime, oldestMsgTime, pageCount, seenCursors } = params;
  if (pageCount <= 0) return 0;

  const hasExplicitResp =
    respNextTime !== undefined && respNextTime !== null && String(respNextTime).trim() !== '';
  const parsedResp = hasExplicitResp ? Number(respNextTime) : Number.NaN;
  if (hasExplicitResp && Number.isFinite(parsedResp) && parsedResp <= 0) {
    return 0;
  }

  let candidate = 0;
  if (Number.isFinite(parsedResp) && parsedResp > 0) {
    if (prevNextTime > 0 && parsedResp >= prevNextTime) {
      candidate = oldestMsgTime > 0 && oldestMsgTime < prevNextTime ? oldestMsgTime - 1 : 0;
    } else {
      candidate = Math.floor(parsedResp);
    }
  } else if (oldestMsgTime > 0 && (prevNextTime === 0 || oldestMsgTime < prevNextTime)) {
    candidate = Math.floor(oldestMsgTime) - 1;
  }

  if (!candidate || candidate <= 0 || candidate === prevNextTime || seenCursors.has(candidate)) {
    return 0;
  }
  return candidate;
}

export interface SuspectedBlockedRoom {
  channelId: string;
  roomName: string;
  reason: string;
}

function asObj(value: unknown): Record<string, any> | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const parsed = parseMaybeJson(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, any>;
    }
    return null;
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, any>;
  }
  return null;
}

function cleanNonZeroId(value: unknown): string {
  const s = String(value ?? '').trim();
  return s && s !== '0' && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'undefined' ? s : '';
}

function getMsgParts(item: RoomMessageWire | Record<string, any> | null | undefined) {
  const rec = (item && typeof item === 'object' ? item : {}) as Record<string, any>;
  const ext = asObj(rec.extInfo) || asObj(rec.ext) || {};
  const rawBody =
    asObj(rec.bodys) ||
    asObj(rec.body) ||
    asObj(rec.msgContent) ||
    asObj(rec.attachment) ||
    asObj(messagePayload(rec)) ||
    asObj(ext.bodys) ||
    asObj(ext.body) ||
    {};
  const shareInfo = asObj(rawBody.shareInfo) || asObj(ext.shareInfo) || asObj(rec.shareInfo) || {};
  return { rec, ext, body: rawBody, shareInfo };
}

/**
 * 提取房间消息发送者数字 UID（对齐 FollowedRoomsScreen/roomDomain.ts，严格排除 0）。
 */
export function extractRoomSenderUserId(
  item: RoomMessageWire | Record<string, any> | null | undefined,
): string {
  if (!item || typeof item !== 'object') return '';
  const { rec, ext, body } = getMsgParts(item);
  const extUser = asObj(ext.user) || {};
  const bodyUser = asObj(body.user) || {};
  const recUser = asObj(rec.user) || {};
  const recSender = asObj(rec.sender) || {};
  const bodySender = asObj(body.sender) || {};

  const candidates = [
    extUser.userId,
    extUser.id,
    rec.senderUserId,
    rec.senderId,
    rec.fromUserId,
    body.senderUserId,
    body.senderId,
    body.fromUserId,
    recSender.userId,
    recSender.id,
    bodySender.userId,
    bodySender.id,
    recUser.userId,
    recUser.id,
    bodyUser.userId,
    bodyUser.id,
    ext.userId,
    rec.userId,
    body.userId,
  ];
  for (const c of candidates) {
    const id = cleanNonZeroId(c);
    if (id) return id;
  }
  return '';
}

export function extractRoomSenderName(
  item: RoomMessageWire | Record<string, any> | null | undefined,
): string {
  if (!item || typeof item !== 'object') return '';
  const { rec, ext, body } = getMsgParts(item);
  const extUser = asObj(ext.user) || {};
  const bodyUser = asObj(body.user) || {};
  const recUser = asObj(rec.user) || {};
  const recSender = asObj(rec.sender) || {};
  const candidates = [
    extUser.nickName,
    extUser.nickname,
    recSender.nickName,
    recSender.nickname,
    rec.senderName,
    rec.fromNick,
    recUser.nickName,
    recUser.nickname,
    bodyUser.nickName,
    bodyUser.nickname,
  ];
  for (const c of candidates) {
    const s = String(c ?? '').trim();
    if (s) return s;
  }
  return '';
}

/**
 * 判定是否为「转发类卡片」房间消息（会由用户账号主动发到房间的分享卡片）。
 *
 * 覆盖全部已实测存在的转发卡片类型：
 *   - SHARE_POSTS：转发社区帖子到房间（本次事故的主要形态）
 *   - SHARE_LIVE ：转发直播 / 直播回放到房间（曾被漏检，谭思慧等房间出现）
 *
 * 绝不匹配普通发言 / 图片 / 语音 / 视频 / 官方直播开播推送（LIVEPUSH 由成员侧发出）。
 */
export function isSharePostRoomMessage(
  item: RoomMessageWire | Record<string, any> | null | undefined,
): boolean {
  if (!item || typeof item !== 'object') return false;
  const { rec, ext, body, shareInfo } = getMsgParts(item);

  const typeCandidates = [
    rec.msgType,
    rec.extMsgType,
    ext.messageType,
    ext.msgType,
    body.messageType,
    body.msgType,
    body.shareType,
    ext.shareType,
    rec.shareType,
    shareInfo.shareType,
    shareInfo.innerShareType,
  ]
    .map((v) =>
      String(v ?? '')
        .trim()
        .toUpperCase(),
    )
    .filter(Boolean);

  if (typeCandidates.some((t) => t === 'SHARE_POSTS' || t === 'SHARE_LIVE')) return true;

  const jumpPath = String(shareInfo.jumpPath ?? body.jumpPath ?? ext.jumpPath ?? rec.jumpPath ?? '')
    .trim()
    .toLowerCase();
  if (
    jumpPath.startsWith('post/detail') ||
    jumpPath.startsWith('post/') ||
    jumpPath.startsWith('posts/detail') ||
    jumpPath.startsWith('posts/')
  ) {
    return true;
  }
  // 转发直播 / 直播回放卡片：必须带 shareInfo（jumpPath 形如 live/playdetail?id=xxx）。
  // 注意：官方成员开播推送 LIVEPUSH 用的是 livePushInfo.shortPath，绝不能误判为转发卡。
  if (jumpPath.startsWith('live/playdetail') || jumpPath.startsWith('live/')) {
    return Boolean(shareInfo.jumpPath ?? body.shareInfo ?? ext.shareInfo ?? rec.shareInfo);
  }
  return false;
}

export function isOwnRoomMessage(
  item: RoomMessageWire | Record<string, any> | null | undefined,
  self: RoomSelfIdentity,
): boolean {
  if (!item || typeof item !== 'object') return false;
  const selfUserId = cleanNonZeroId(self.userId);
  const selfAccId = cleanNonZeroId(self.accId);
  if (!selfUserId && !selfAccId) return false;

  const { rec, ext, body } = getMsgParts(item);
  const extUser = asObj(ext.user) || {};
  const bodyUser = asObj(body.user) || {};
  const recUser = asObj(rec.user) || {};

  if (selfUserId) {
    const senderUserIds = [
      extractRoomSenderUserId(item),
      cleanNonZeroId(extUser.userId),
      cleanNonZeroId(extUser.id),
      cleanNonZeroId(rec.userId),
      cleanNonZeroId(rec.senderId),
      cleanNonZeroId(rec.senderUserId),
      cleanNonZeroId(ext.userId),
      cleanNonZeroId(body.userId),
      cleanNonZeroId(bodyUser.userId),
      cleanNonZeroId(recUser.userId),
    ].filter(Boolean);
    if (senderUserIds.includes(selfUserId)) return true;
  }

  if (selfAccId) {
    const senderAccIds = [
      rec.fromAccount,
      rec.accId,
      rec.accid,
      ext.accId,
      ext.accid,
      ext.fromAccount,
      extUser.accId,
      extUser.accid,
      body.accId,
      bodyUser.accId,
    ]
      .map(cleanNonZeroId)
      .filter(Boolean);
    if (senderAccIds.includes(selfAccId)) return true;
  }
  return false;
}

export function extractRoomDeleteSpec(
  item: RoomMessageWire | Record<string, any> | null | undefined,
  fallbackChannelId = '',
  fallbackServerId = '',
): RoomShareDeleteSpec | null {
  if (!item || typeof item !== 'object') return null;
  const { rec, ext, body, shareInfo } = getMsgParts(item);

  const msgIdClient = String(
    rec.msgidClient ?? rec.msgIdClient ?? rec.clientMsgId ?? rec.uuid ?? rec.msgId ?? '',
  ).trim();
  const msgTime = extractRoomMessageTimeMs(rec as RoomMessageWire);
  const channelId = cleanNonZeroId(rec.channelId ?? rec.roomId ?? fallbackChannelId);
  if (!msgIdClient || !msgTime || !channelId) return null;

  const jumpPath = String(
    shareInfo.jumpPath ?? body.jumpPath ?? ext.jumpPath ?? rec.jumpPath ?? '',
  ).trim();
  const postMatch = jumpPath.match(/id=([^&\s]+)/i);
  const postId = postMatch ? postMatch[1] : '';
  const rawType = String(rec.msgType ?? ext.messageType ?? body.messageType ?? body.shareType ?? '')
    .trim()
    .toUpperCase();
  const shareKind: 'SHARE_POSTS' | 'SHARE_LIVE' =
    rawType === 'SHARE_LIVE' || jumpPath.toLowerCase().startsWith('live/')
      ? 'SHARE_LIVE'
      : 'SHARE_POSTS';

  const title = String(
    shareInfo.shareTitle ?? body.shareTitle ?? ext.shareTitle ?? body.title ?? '',
  ).trim();
  const desc = String(
    shareInfo.shareDesc ?? body.shareDesc ?? ext.shareDesc ?? body.text ?? rec.bodys ?? '',
  ).trim();
  const cleanDesc = desc.startsWith('{') ? '' : desc;
  const summary =
    [title, cleanDesc].filter(Boolean).join(' · ').slice(0, 80) ||
    (postId
      ? `${shareKind === 'SHARE_LIVE' ? '直播/回放' : '帖子'} #${postId}`
      : shareKind === 'SHARE_LIVE'
        ? '转发直播/回放卡片'
        : '转发帖子卡片');

  const serverId = cleanNonZeroId(rec.serverId ?? fallbackServerId);
  return {
    channelId,
    ...(serverId ? { serverId } : {}),
    msgIdClient,
    msgTime,
    summary,
    postId,
    shareKind,
  };
}

export function formatDeleteSpecToken(spec: {
  channelId: string | number;
  msgIdClient: string;
  msgTime: number;
}): string {
  return `yaya-del:${String(spec.channelId).trim()}|${String(spec.msgIdClient).trim()}|${Math.floor(Number(spec.msgTime) || 0)}`;
}

export function formatDeleteSpecBatch(
  specs: ReadonlyArray<{ channelId: string | number; msgIdClient: string; msgTime: number }>,
): string {
  return specs.map(formatDeleteSpecToken).join('\n');
}

export function parseFlexibleTimeMs(raw: string | number): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw < 10_000_000_000 ? Math.floor(raw * 1000) : Math.floor(raw);
  }
  const s = String(raw || '').trim();
  if (!s) return 0;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return n < 10_000_000_000 ? Math.floor(n * 1000) : Math.floor(n);
  }
  const parsed = Date.parse(s.replace(/\//g, '-').replace(' ', 'T'));
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

export function parseDeleteSpecToken(raw: string): {
  channelId: string;
  msgIdClient: string;
  msgTime: number;
} | null {
  const text = String(raw || '').trim();
  if (!text) return null;

  if (text.startsWith('{')) {
    const obj = asObj(text);
    if (!obj) return null;
    const channelId = cleanNonZeroId(obj.channelId ?? obj.roomId);
    const msgIdClient = String(obj.msgIdClient ?? obj.msgidClient ?? obj.uuid ?? '').trim();
    const msgTime = parseFlexibleTimeMs(obj.msgTime ?? obj.time ?? 0);
    if (channelId && msgIdClient && msgTime > 0) {
      return { channelId, msgIdClient, msgTime };
    }
    return null;
  }

  const stripped = text.replace(/^yaya-del:/i, '').trim();
  const parts = stripped.split('|').map((p) => p.trim());
  if (parts.length >= 3) {
    const channelId = parts[0];
    const msgIdClient = parts[1];
    const msgTime = parseFlexibleTimeMs(parts[2]);
    if (/^\d+$/.test(channelId) && msgIdClient && msgTime > 0) {
      return { channelId, msgIdClient, msgTime };
    }
  }
  return null;
}

export function parseDeleteSpecBatch(
  raw: string,
): Array<{ channelId: string; msgIdClient: string; msgTime: number }> {
  const text = String(raw || '').trim();
  if (!text) return [];
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: Array<{ channelId: string; msgIdClient: string; msgTime: number }> = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const parsed = parseDeleteSpecToken(line);
    if (!parsed) continue;
    const key = `${parsed.channelId}|${parsed.msgIdClient}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
  }
  if (!out.length) {
    const single = parseDeleteSpecToken(text);
    if (single) out.push(single);
  }
  return out;
}

/**
 * 从成长经验流水（getUserExpLog 多页原始返回）提取「分享/转发」行为的精确时间戳，
 * 用于对房间历史消息按 nextTime 精准时空跳跃，绕过最新几千条普通聊天消息。
 */
export function extractShareExpTimestamps(
  logPages: ReadonlyArray<any>,
  mergeWindowMs = 90_000,
): ShareExpTimePoint[] {
  const rawPoints: ShareExpTimePoint[] = [];
  for (const page of logPages || []) {
    const root = page?.content ?? page?.data ?? page ?? {};
    const list: any[] = Array.isArray(root?.list)
      ? root.list
      : Array.isArray(root?.data)
        ? root.data
        : Array.isArray(page)
          ? page
          : [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const sourceName = String(item.sourceName ?? item.subject ?? item.title ?? '').trim();
      if (!sourceName || !/分享|转发|转赞/.test(sourceName)) continue;
      const timeMs = parseFlexibleTimeMs(item.createAt ?? item.ctime ?? item.createTime ?? 0);
      if (!timeMs) continue;
      rawPoints.push({
        timeMs,
        sourceName,
        addExp: Number(item.addExp ?? item.exp ?? 0) || 0,
      });
    }
  }

  rawPoints.sort((a, b) => b.timeMs - a.timeMs);
  const merged: ShareExpTimePoint[] = [];
  for (const pt of rawPoints) {
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.timeMs - pt.timeMs) <= mergeWindowMs) {
      continue;
    }
    merged.push(pt);
  }
  return merged;
}

/**
 * 精准筛选疑似被拉黑房间：
 * - 大房间可通（ok）、小房间 403：只是没有小房间粉丝门槛权限，直接略过不显示；
 * - 大小房间均 403（或无小房间且大房间 403）：真正疑似被成员拉黑，保留显示；
 * - 无关联大房间的独立频道返回 403：保留显示。
 */
export function filterSuspectedBlacklistedRooms(
  records: ReadonlyArray<MemberRoomAccessRecord>,
): SuspectedBlockedRoom[] {
  const out: SuspectedBlockedRoom[] = [];
  const seen = new Set<string>();
  for (const r of records || []) {
    const bigCid = cleanNonZeroId(r.bigChannelId);
    const smallCid = cleanNonZeroId(r.smallChannelId);

    // 大房间可通但小房间 403 → 纯门槛权限限制，直接略过
    if (r.bigStatus === 'ok' && r.smallStatus === '403') {
      continue;
    }

    if (bigCid && r.bigStatus === '403') {
      if (smallCid && r.smallStatus === 'ok') {
        if (!seen.has(bigCid)) {
          seen.add(bigCid);
          out.push({
            channelId: bigCid,
            roomName: `${r.memberName}（大房间 403）`,
            reason: r.reason || '403',
          });
        }
        continue;
      }
      if (!smallCid || r.smallStatus === '403') {
        if (!seen.has(bigCid)) {
          seen.add(bigCid);
          out.push({
            channelId: bigCid,
            roomName: smallCid
              ? `${r.memberName}（大小房间均 403）`
              : `${r.memberName}（大房间 403）`,
            reason: r.reason || '403',
          });
        }
        continue;
      }
    }

    if (!bigCid && smallCid && r.smallStatus === '403' && !seen.has(smallCid)) {
      seen.add(smallCid);
      out.push({
        channelId: smallCid,
        roomName: r.memberName,
        reason: r.reason || '403',
      });
    }
  }
  return out;
}
