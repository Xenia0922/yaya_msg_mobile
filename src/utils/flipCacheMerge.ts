import type { Member } from '../types';
import { pickText } from './data';
import { toMs } from './format';
import { isRoomMember } from './members';

export const FLIP_PAGE_SIZE = 100;
export const FLIP_COMPACT_PAGE_SIZE = 20;

export function shouldProbeMoreFlips(listLength: number, requestLimit = FLIP_PAGE_SIZE): boolean {
  if (listLength <= 0) return false;
  if (requestLimit <= FLIP_COMPACT_PAGE_SIZE) return listLength >= FLIP_COMPACT_PAGE_SIZE;
  return (
    listLength >= requestLimit ||
    listLength === FLIP_COMPACT_PAGE_SIZE ||
    listLength === 50 ||
    listLength >= 90
  );
}

export interface FlipMergeResult {
  items: any[];
  hasMore: boolean;
  pageCount: number;
  bridged: boolean;
}

function isValidIdCandidate(value: unknown): string {
  const clean = String(value ?? '').trim();
  if (!clean || clean === '0' || clean === 'null' || clean === 'undefined') return '';
  return clean;
}

function normalizeNameCandidate(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function stripTeamPrefix(value: string): string {
  return value.replace(/^(?:snh48|gnz48|bej48|ckg48|cgt48|shy48)[-_·\s]+/i, '').trim();
}

/**
 * 提取翻牌记录中的目标成员 ID 列表：
 * 口袋48 `/user/question/list` 返回的条目通常将偶像信息放在 `baseUserInfo.userId`，
 * 也兼容顶层 `memberId` / `userId` / `starId` / `starInfo` 等字段。
 */
export function extractFlipTargetIds(item: any): string[] {
  if (!item || typeof item !== 'object') return [];
  const raw = [
    item.memberId,
    item.userId,
    item.starId,
    item.idolId,
    item.targetUserId,
    item.toUserId,
    item.receiverId,
    item.ownerId,
    item.baseUserInfo?.userId,
    item.baseUserInfo?.memberId,
    item.baseUserInfo?.starId,
    item.baseUserInfo?.id,
    item.starInfo?.userId,
    item.starInfo?.starId,
    item.starInfo?.id,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const cand of raw) {
    const clean = isValidIdCandidate(cand);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/** 提取翻牌记录中的成员名称候选（包含去团名前缀形式），用于 ID 不一致时兜底匹配成员库 */
export function extractFlipTargetNames(item: any): string[] {
  if (!item || typeof item !== 'object') return [];
  const raw = [
    item.memberName,
    item.starName,
    item.baseUserInfo?.nickname,
    item.baseUserInfo?.nickName,
    item.baseUserInfo?.realNickName,
    item.starInfo?.starName,
    item.starInfo?.nickname,
    item.nickname,
    item.nickName,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const cand of raw) {
    const norm = normalizeNameCandidate(cand);
    if (!norm) continue;
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
    const short = stripTeamPrefix(norm);
    if (short && !seen.has(short)) {
      seen.add(short);
      out.push(short);
    }
  }
  return out;
}

export function collectDirectFlipIds(item: any): string[] {
  if (!item || typeof item !== 'object') return [];
  const out: string[] = [];
  for (const raw of [item.questionId, item.id, item.qid]) {
    if (raw === undefined || raw === null) continue;
    const trimmed = String(raw).trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

/** 提取翻牌记录对应的成员 ID（跳过粉丝自身 userId 字段） */
export function extractFlipMemberId(item: any): string {
  if (!item || typeof item !== 'object') return '';
  const candidates = [
    item.starId,
    item.baseUserInfo?.userId,
    item.baseUserInfo?.memberId,
    item.baseUserInfo?.starId,
    item.memberId,
    item.idolId,
    item.starInfo?.starId,
    item.starInfo?.userId,
    item.targetUserId,
    item.toUserId,
    item.receiverId,
  ];
  for (const cand of candidates) {
    const clean = isValidIdCandidate(cand);
    if (clean) return clean;
  }
  return '';
}

export function flipRecordKey(item: any): string {
  const direct = collectDirectFlipIds(item)[0];
  if (direct) return direct;
  const qMs = toMs(item?.qtime || item?.createTime || 0);
  const memberId = extractFlipTargetIds(item)[0] || extractFlipTargetNames(item)[0] || '';
  const qText = pickText(
    item,
    ['content', 'questionContent', 'question', 'questionText', 'text'],
    '',
  );
  return `${qMs}-${memberId}-${qText.slice(0, 48)}`;
}

export type FlipOperationMode = 'withdraw' | 'delete';

/** 翻牌页/私信统一的翻牌操作类型：待回答(1)/翻牌中(5) 走撤回，已退款(3/4) 走删除，已回复(2) 不操作 */
export function getFlipOperationMode(status: unknown): FlipOperationMode | null {
  const num = Number(status);
  if (num === 1 || num === 5) return 'withdraw';
  if (num === 3 || num === 4) return 'delete';
  return null;
}

export function isFlipWithdrawStatus(status: unknown): boolean {
  return getFlipOperationMode(status) === 'withdraw';
}

export function removeFlipRecordById(items: any[], targetQuestionId: string): any[] {
  const target = String(targetQuestionId || '').trim();
  if (!target || !Array.isArray(items) || !items.length) return Array.isArray(items) ? items : [];
  const next = items.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    if (collectDirectFlipIds(item).includes(target)) return false;
    return flipRecordKey(item) !== target;
  });
  return next.length === items.length ? items : next;
}

export function dedupeFlips(items: any[]): any[] {
  if (!Array.isArray(items) || !items.length) return [];
  const seen = new Set<string>();
  const out: any[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const key = flipRecordKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * 增量合并第 1 页最新翻牌与已加载/已缓存的历史记录：
 * - 第 1 页数据永远以服务端最新状态覆盖同 key 旧记录（更新待回复 -> 已翻牌/已退款等状态）
 * - 只要与已有历史存在交集（或不足一页），就保留后续全部历史页与全量加载完成标记，不再回退成 100 条
 * - pageCount 表示“已完整加载的页数”（floor），FlipScreen 以 pageCount+1 作为下次翻页起点，避免漏项
 */
export function mergeFlipPageRefresh(
  prev: any[],
  incoming: any[],
  prevHasMore: boolean,
  pageSize = FLIP_PAGE_SIZE,
): FlipMergeResult {
  const fresh = dedupeFlips(incoming);
  const existing = Array.isArray(prev) ? prev : [];

  if (!existing.length) {
    const hasMore = shouldProbeMoreFlips(fresh.length, pageSize);
    return {
      items: fresh,
      hasMore,
      pageCount: Math.max(1, Math.floor(fresh.length / pageSize) || (fresh.length > 0 ? 1 : 1)),
      bridged: false,
    };
  }

  if (!fresh.length) {
    return {
      items: existing,
      hasMore: prevHasMore,
      pageCount: Math.max(1, Math.floor(existing.length / pageSize) || 1),
      bridged: true,
    };
  }

  const freshKeys = new Set(fresh.map(flipRecordKey));
  const tail: any[] = [];
  let overlapCount = 0;
  for (const item of existing) {
    if (!item || typeof item !== 'object') continue;
    const key = flipRecordKey(item);
    if (freshKeys.has(key)) {
      overlapCount += 1;
      continue;
    }
    tail.push(item);
  }

  if (overlapCount > 0) {
    const items = [...fresh, ...tail];
    return {
      items,
      hasMore: prevHasMore,
      pageCount: Math.max(1, Math.floor(items.length / pageSize)),
      bridged: true,
    };
  }

  // 若服务端最新页与本地完全无交集，说明期间新增了超过一页，重置为最新页以免中间出现静默断层
  return {
    items: fresh,
    hasMore: shouldProbeMoreFlips(fresh.length, pageSize),
    pageCount: 1,
    bridged: false,
  };
}

export function appendFlipPage(prev: any[], incoming: any[]): any[] {
  const existing = Array.isArray(prev) ? prev : [];
  const next = Array.isArray(incoming) ? incoming : [];
  if (!next.length) return existing;
  if (!existing.length) return dedupeFlips(next);

  const seen = new Set(existing.map(flipRecordKey));
  const appended: any[] = [];
  for (const item of next) {
    if (!item || typeof item !== 'object') continue;
    const key = flipRecordKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    appended.push(item);
  }
  return appended.length ? [...existing, ...appended] : existing;
}

export interface FlipRecentTargetEntry {
  memberId: string;
  sentAt: number;
  userId?: string;
  name?: string;
}

export interface FlipQuickMemberItem {
  member: Member;
  lastSentAt: number;
  count: number;
}

export interface FlipQuickMemberGroups {
  recentMembers: FlipQuickMemberItem[];
  followedMembers: Member[];
  quickMembers: Member[];
}

export interface MemberLookupIndex {
  byId: Map<string, Member>;
  byExactName: Map<string, Member>;
  byUniqueShortName: Map<string, Member>;
}

export function buildMemberLookupIndex(members: Member[], activeOnly = true): MemberLookupIndex {
  const byId = new Map<string, Member>();
  const byExactName = new Map<string, Member>();
  const shortCounts = new Map<string, number>();
  const shortLast = new Map<string, Member>();
  const byUniqueShortName = new Map<string, Member>();

  for (const m of members) {
    if (!m || (activeOnly && !isRoomMember(m))) continue;
    for (const rawId of [m.id, m.userId, m.memberId, (m as any).starId]) {
      const key = isValidIdCandidate(rawId);
      if (key && !byId.has(key)) byId.set(key, m);
    }
    for (const rawName of [m.ownerName, (m as any).starName]) {
      const exact = normalizeNameCandidate(rawName);
      if (!exact) continue;
      if (!byExactName.has(exact)) byExactName.set(exact, m);
      const stripped = stripTeamPrefix(exact);
      if (stripped) {
        if (!byExactName.has(stripped)) byExactName.set(stripped, m);
      }
      const dashShort = normalizeNameCandidate(String(rawName).split('-').pop());
      if (dashShort) {
        shortCounts.set(dashShort, (shortCounts.get(dashShort) || 0) + 1);
        shortLast.set(dashShort, m);
      }
    }
  }
  for (const [k, count] of shortCounts.entries()) {
    if (count === 1) {
      const member = shortLast.get(k);
      if (member) byUniqueShortName.set(k, member);
    }
  }
  return { byId, byExactName, byUniqueShortName };
}

export function resolveFlipTargetMember(item: any, lookup: MemberLookupIndex): Member | undefined {
  for (const id of extractFlipTargetIds(item)) {
    const matched = lookup.byId.get(id);
    if (matched) return matched;
  }
  for (const name of extractFlipTargetNames(item)) {
    const exact = lookup.byExactName.get(name);
    if (exact) return exact;
    const uniqueShort = lookup.byUniqueShortName.get(name);
    if (uniqueShort) return uniqueShort;
  }
  return undefined;
}

export function buildFlipQuickMemberGroups(params: {
  members: Member[];
  flips: any[];
  followedIds: Iterable<string>;
  localRecentTargets?: FlipRecentTargetEntry[];
  activeOnly?: boolean;
  recentLimit?: number;
  followLimit?: number;
}): FlipQuickMemberGroups {
  const {
    members,
    flips,
    followedIds,
    localRecentTargets = [],
    activeOnly = true,
    recentLimit = 12,
    followLimit = 12,
  } = params;

  const lookup = buildMemberLookupIndex(members, activeOnly);
  const recentAcc = new Map<
    string,
    {
      member: Member;
      lastSentAt: number;
      maxFlipAt: number;
      count: number;
      minIndex: number;
    }
  >();

  if (Array.isArray(flips)) {
    for (let idx = 0; idx < flips.length; idx += 1) {
      const f = flips[idx];
      if (!f || typeof f !== 'object') continue;
      const member = resolveFlipTargetMember(f, lookup);
      if (!member) continue;
      const qMs = Math.max(toMs(f.qtime), toMs(f.createTime), 0);
      const key = String(member.id);
      const cur = recentAcc.get(key);
      if (!cur) {
        recentAcc.set(key, {
          member,
          lastSentAt: qMs,
          maxFlipAt: qMs,
          count: 1,
          minIndex: idx,
        });
      } else {
        cur.count += 1;
        if (qMs > cur.lastSentAt) cur.lastSentAt = qMs;
        if (qMs > cur.maxFlipAt) cur.maxFlipAt = qMs;
      }
    }
  }

  for (let i = 0; i < localRecentTargets.length; i += 1) {
    const entry = localRecentTargets[i];
    if (!entry) continue;
    const member = resolveFlipTargetMember(
      {
        memberId: entry.memberId,
        userId: entry.userId,
        memberName: entry.name,
      },
      lookup,
    );
    if (!member) continue;
    const sentAt = Number(entry.sentAt) || 0;
    const key = String(member.id);
    const cur = recentAcc.get(key);
    if (!cur) {
      recentAcc.set(key, {
        member,
        lastSentAt: sentAt,
        maxFlipAt: 0,
        count: 1,
        minIndex: -localRecentTargets.length + i,
      });
    } else {
      if (sentAt > cur.maxFlipAt + 5000) {
        cur.count += 1;
        cur.maxFlipAt = sentAt;
      }
      if (sentAt > cur.lastSentAt) {
        cur.lastSentAt = sentAt;
        cur.minIndex = -localRecentTargets.length + i;
      }
    }
  }

  const recentMembers: FlipQuickMemberItem[] = [...recentAcc.values()]
    .sort((a, b) => {
      const hasTsDiff = (b.lastSentAt > 0 ? 1 : 0) - (a.lastSentAt > 0 ? 1 : 0);
      if (hasTsDiff !== 0) return hasTsDiff;
      if (b.lastSentAt !== a.lastSentAt) return b.lastSentAt - a.lastSentAt;
      if (a.minIndex !== b.minIndex) return a.minIndex - b.minIndex;
      return b.count - a.count;
    })
    .slice(0, recentLimit)
    .map(({ member, lastSentAt, count }) => ({ member, lastSentAt, count }));

  const recentIds = new Set(recentMembers.map((x) => String(x.member.id)));
  const followedMembers: Member[] = [];
  const seenFollowed = new Set<string>();
  for (const rawFid of followedIds) {
    const fid = isValidIdCandidate(rawFid);
    if (!fid) continue;
    const member = lookup.byId.get(fid);
    if (!member) continue;
    const mid = String(member.id);
    if (recentIds.has(mid) || seenFollowed.has(mid)) continue;
    seenFollowed.add(mid);
    followedMembers.push(member);
    if (followedMembers.length >= followLimit) break;
  }

  return {
    recentMembers,
    followedMembers,
    quickMembers: [...recentMembers.map((x) => x.member), ...followedMembers],
  };
}

export interface FlipRecencyDescription {
  i18nKey?: string;
  params?: Record<string, string | number>;
  literal?: string;
}

export function describeFlipRecency(
  sentAt: number,
  now = Date.now(),
): FlipRecencyDescription | null {
  if (!sentAt || !Number.isFinite(sentAt) || sentAt <= 0) return null;
  const diff = Math.max(0, now - sentAt);
  if (diff < 10 * 60_000) return { i18nKey: '刚刚' };
  if (diff < 60 * 60_000) {
    return { i18nKey: '{n}分钟前', params: { n: Math.max(1, Math.floor(diff / 60_000)) } };
  }
  const sentDate = new Date(sentAt);
  const nowDate = new Date(now);
  const sameDay =
    sentDate.getFullYear() === nowDate.getFullYear() &&
    sentDate.getMonth() === nowDate.getMonth() &&
    sentDate.getDate() === nowDate.getDate();
  if (sameDay && diff < 6 * 3_600_000) {
    return { i18nKey: '{n}小时前', params: { n: Math.max(1, Math.floor(diff / 3_600_000)) } };
  }
  if (sameDay) return { i18nKey: '今天' };

  const startSent = new Date(
    sentDate.getFullYear(),
    sentDate.getMonth(),
    sentDate.getDate(),
  ).getTime();
  const startNow = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const dayDiff = Math.round((startNow - startSent) / 86_400_000);
  if (dayDiff === 1) return { i18nKey: '昨天' };
  if (dayDiff > 1 && dayDiff <= 30) {
    return { i18nKey: '{n}天前', params: { n: dayDiff } };
  }

  const mm = String(sentDate.getMonth() + 1).padStart(2, '0');
  const dd = String(sentDate.getDate()).padStart(2, '0');
  if (sentDate.getFullYear() === nowDate.getFullYear()) {
    return { literal: `${mm}-${dd}` };
  }
  return { literal: `${String(sentDate.getFullYear()).slice(-2)}-${mm}-${dd}` };
}
