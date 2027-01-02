import pocketApi from '../api/pocket48';
import { fetchQChatRoomHistory } from './pocketNim/qchat';
import { mutateCachedRoomMessages, readCachedRoomMessages } from './roomMessageCache';
import { unwrapList } from '../utils/data';
import { logInfo } from '../utils/runtimeLog';
import type { Member, RoomMessage, RoomMessageWire } from '../types';
import {
  getMessageTime,
  getNextTime,
  qchatToRoomMessage,
  sortMessagesNewestFirst,
} from '../screens/followedRooms/messageUtils';
import { filterVisibleRoomMessages, senderProfile } from '../screens/followedRooms/roomDomain';
import { useMemberStore, useSettingsStore } from '../store';
import { mergeIncrementalRoomMessages } from '../utils/roomCacheLogic';

const QCHAT_POSITIVE_ID_RE = /^[1-9]\d{0,18}$/;

function isValidQChatIdPair(serverId: unknown, channelId: unknown): boolean {
  return (
    QCHAT_POSITIVE_ID_RE.test(String(serverId ?? '').trim()) &&
    QCHAT_POSITIVE_ID_RE.test(String(channelId ?? '').trim())
  );
}

function isQChatMemberMessage(
  msg: RoomMessageWire,
  ownerIds: Set<string>,
  allMemberIds: Set<string>,
  fallbackRoom: Member,
): boolean {
  const profile = senderProfile(msg, fallbackRoom);
  const senderId = String(profile.id || '').trim();
  if (senderId && ownerIds.has(senderId)) return true;
  const rec = msg as Record<string, unknown>;
  const extInfo = rec?.extInfo as Record<string, unknown> | undefined;
  const extUser = extInfo?.user as Record<string, unknown> | undefined;
  const roleId = Number(extUser?.roleId ?? rec?.roleId ?? 0) || 0;
  if (roleId > 1) return true;
  if (senderId && allMemberIds.has(senderId)) return true;
  return false;
}

export interface GlobalFeedRoomCacheJob {
  token: string;
  limitMb: number;
  channelId: string;
  serverId?: string;
  memberId?: string;
}

export interface GlobalFeedRoomCachedEvent {
  token: string;
  channelId: string;
  serverId?: string;
  memberId?: string;
  latestMsg: RoomMessageWire;
  count: number;
}

type GlobalFeedRoomCachedListener = (ev: GlobalFeedRoomCachedEvent) => void;
const roomCachedListeners = new Set<GlobalFeedRoomCachedListener>();

export function subscribeGlobalFeedRoomCached(listener: GlobalFeedRoomCachedListener): () => void {
  roomCachedListeners.add(listener);
  return () => {
    roomCachedListeners.delete(listener);
  };
}

function emitRoomCached(ev: GlobalFeedRoomCachedEvent): void {
  roomCachedListeners.forEach((listener) => {
    try {
      listener(ev);
    } catch {}
  });
}

const DEBOUNCE_MS = 2_500;
const PER_CHANNEL_COOLDOWN_MS = 18_000;
const QUEUE_PACE_MS = 1_100;
const MAX_QUEUE_SIZE = 32;

const lastSyncedAt = new Map<string, number>();
const pendingDebounce = new Map<string, ReturnType<typeof setTimeout>>();
const queuedJobs = new Map<string, GlobalFeedRoomCacheJob>();
let draining = false;
let queueGeneration = 0;

function tokenFingerprint(token: string): string {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function cacheJobKey(token: string, channelId: string): string {
  return `${tokenFingerprint(token)}:${channelId}`;
}

function readCurrentToken(): string {
  return String(useSettingsStore.getState().settings.p48Token || '').trim();
}

function tagChannel(list: RoomMessage[], channelId: string): RoomMessage[] {
  const cid = String(channelId || '').trim();
  if (!cid || !list.length) return list;
  let dirty = false;
  const out = list.map((msg) => {
    if (!msg || typeof msg !== 'object') return msg;
    const rawCid = String((msg as unknown as Record<string, unknown>).channelId ?? '').trim();
    if (rawCid && rawCid !== '0') return msg;
    dirty = true;
    return { ...msg, channelId: cid };
  });
  return dirty ? out : list;
}

async function syncSingleFollowedRoom(
  job: GlobalFeedRoomCacheJob,
  startGen: number,
): Promise<boolean> {
  const { token, limitMb, channelId, serverId, memberId } = job;
  if (!token || !channelId || limitMb <= 0) return false;
  if (queueGeneration !== startGen || readCurrentToken() !== token) return false;

  const memberState = useMemberStore.getState();
  const members = memberState.members;
  const cleanMid = String(memberId || '').trim();
  const cleanSid = String(serverId || '').trim();

  let sorted: RoomMessage[] = [];
  const deletedIdsFound = new Set<string>();
  let freshNextTime = 0;
  let usedQChat = false;
  let sourceTruncated = false;
  let rawWindowOldestMs = 0;

  const existingSnapshot = await readCachedRoomMessages(token, channelId, 'idol').catch(() => null);
  if (queueGeneration !== startGen || readCurrentToken() !== token) return false;
  const cachedContiguousMs = Number(existingSnapshot?.contiguousNewestMs || 0);

  // 后台缓存固定只缓存成员本人消息（scope='idol'），优先走口袋官方 /homeowner 服务端直滤接口，
  // 彻底避免热闹大房 QChat 40 条原始窗被粉丝消息刷满截断；仅在 HTTP 不可用时降级 QChat。
  try {
    const res = await pocketApi.getRoomMessages({
      channelId,
      serverId: cleanSid,
      nextTime: 0,
      fetchAll: false,
    });
    if (queueGeneration !== startGen || readCurrentToken() !== token) return false;
    const list = unwrapList(res, [
      'content.messageList',
      'content.message',
      'content.messages',
      'content.list',
      'data.messageList',
      'data.message',
      'messageList',
      'message',
      'messages',
      'list',
    ]);
    const { visible, deletedIdsFound: httpDeleted } = filterVisibleRoomMessages(
      list.filter(Boolean) as RoomMessage[],
    );
    for (const did of httpDeleted) deletedIdsFound.add(did);
    if (visible.length) {
      sorted = tagChannel(sortMessagesNewestFirst(visible), channelId);
      freshNextTime = getNextTime(res, sorted);
      sourceTruncated = freshNextTime > 0;
      rawWindowOldestMs = 0;
    }
  } catch {
    // HTTP 不可用时降级 QChat
  }

  if (!sorted.length && isValidQChatIdPair(cleanSid, channelId)) {
    try {
      const rawList = await fetchQChatRoomHistory({
        serverId: cleanSid,
        channelId,
        beginTime: 0,
        endTime: 0,
        limit: 40,
        reverse: false,
      });
      if (queueGeneration !== startGen || readCurrentToken() !== token) return false;
      if (!rawList.length) {
        if (!deletedIdsFound.size) return false;
      } else {
        const mapped = rawList.map((raw) =>
          qchatToRoomMessage(raw, { live: false }),
        ) as RoomMessage[];
        const { visible, deletedIdsFound: qchatDeleted } = filterVisibleRoomMessages(mapped);
        for (const did of qchatDeleted) deletedIdsFound.add(did);

        const ownerIds = new Set<string>();
        if (cleanMid) ownerIds.add(cleanMid);
        const allMemberIds = new Set<string>();
        let matchedRoom: Member | undefined;
        let fallbackByMid: Member | undefined;
        for (const m of members) {
          const ids = [m.id, m.userId, m.memberId, m.accId, m.account]
            .map((v) => String(v || '').trim())
            .filter((v) => v && v !== '0');
          for (const id of ids) allMemberIds.add(id);
          if (
            !matchedRoom &&
            (String(m.channelId || '').trim() === channelId ||
              String(m.yklzId || '').trim() === channelId)
          ) {
            matchedRoom = m;
          } else if (!fallbackByMid && cleanMid && ids.includes(cleanMid)) {
            fallbackByMid = m;
          }
        }
        if (!matchedRoom) matchedRoom = fallbackByMid;
        if (matchedRoom) {
          const matchedIds = [
            matchedRoom.id,
            matchedRoom.userId,
            matchedRoom.memberId,
            matchedRoom.accId,
            matchedRoom.account,
          ]
            .map((v) => String(v || '').trim())
            .filter((v) => v && v !== '0');
          for (const id of matchedIds) ownerIds.add(id);
        }
        const fallbackRoom = matchedRoom || ({} as Member);
        const memberOnly = visible.filter((m) =>
          isQChatMemberMessage(m as RoomMessageWire, ownerIds, allMemberIds, fallbackRoom),
        );
        if (memberOnly.length) {
          const oldest = rawList[rawList.length - 1];
          const oldestTs =
            Number(oldest?.time || 0) || getMessageTime(memberOnly[memberOnly.length - 1]);
          const qchatTruncated = rawList.length >= 40 && oldestTs > 0;
          if (qchatTruncated && cachedContiguousMs > 0 && oldestTs > cachedContiguousMs) {
            // 降级 QChat 仍被截断且未触达旧水位，标记为截断交由 mergeIncrementalRoomMessages 处理
          }
          usedQChat = true;
          sorted = tagChannel(sortMessagesNewestFirst(memberOnly), channelId);
          rawWindowOldestMs = oldestTs;
          freshNextTime = qchatTruncated ? oldestTs : 0;
          sourceTruncated = qchatTruncated;
        }
      }
    } catch {
      if (!deletedIdsFound.size) return false;
    }
  }

  if (!sorted.length && !deletedIdsFound.size) return false;

  if (queueGeneration !== startGen || readCurrentToken() !== token) return false;
  const fetchedNewestMs = sorted.length ? getMessageTime(sorted[0]) : 0;
  let mutated = false;
  await mutateCachedRoomMessages(token, channelId, 'idol', limitMb, (existing) => {
    const existingMsgs = (existing?.messages || []) as RoomMessageWire[];
    if (!existingMsgs.length && !sorted.length) return null;
    const { messages: merged, hasGap } = mergeIncrementalRoomMessages(
      existingMsgs,
      sorted as unknown as RoomMessageWire[],
      {
        deletedIds: deletedIdsFound,
        isTopRefresh: sorted.length > 0,
        pageLimit: usedQChat ? 40 : 20,
        sourceTruncated,
        incomingWindowOldestMs: usedQChat && rawWindowOldestMs > 0 ? rawWindowOldestMs : undefined,
        cachedContiguousNewestMs: existing?.contiguousNewestMs,
        maxPerRoom: 400,
      },
    );
    if (!merged.length && !deletedIdsFound.size) return null;
    mutated = true;
    const nextTime = !sorted.length
      ? Number(existing?.nextTime || 0)
      : !hasGap && existing?.nextTime && existing.nextTime > 0
        ? existing.nextTime
        : freshNextTime;
    const hasMore = !sorted.length
      ? Boolean(existing?.hasMore)
      : !hasGap && existing && typeof existing.hasMore === 'boolean'
        ? existing.hasMore
        : freshNextTime > 0;
    const prevContig = Number(existing?.contiguousNewestMs || 0);
    const contiguousNewestMs = !sorted.length
      ? prevContig
      : hasGap
        ? fetchedNewestMs
        : Math.max(prevContig, fetchedNewestMs);
    return {
      memberId: memberId || existing?.memberId,
      nextTime,
      hasMore,
      contiguousNewestMs: contiguousNewestMs > 0 ? contiguousNewestMs : undefined,
      messages: merged,
      previewMsg: merged[0] || null,
      previewIsIdol: Boolean(merged[0]),
    };
  });

  if (queueGeneration !== startGen || readCurrentToken() !== token) return false;
  lastSyncedAt.set(cacheJobKey(token, channelId), Date.now());
  if (sorted.length > 0) {
    emitRoomCached({
      token,
      channelId,
      serverId,
      memberId,
      latestMsg: sorted[0] as unknown as RoomMessageWire,
      count: sorted.length,
    });
  }

  // Remember newly discovered small room yklzId on the matched member
  if (members.length > 0 && channelId && channelId !== '0') {
    const isBigRoomOfAnyMember = members.some(
      (m) => String(m.channelId || '').trim() === channelId,
    );
    if (!isBigRoomOfAnyMember) {
      const matched = members.find((m) => {
        if (cleanMid) {
          if (
            String(m.id || '') === cleanMid ||
            String(m.userId || '') === cleanMid ||
            String(m.memberId || '') === cleanMid
          ) {
            return true;
          }
        }
        return Boolean(cleanSid && String(m.serverId || '').trim() === cleanSid);
      });
      const bigCid = String(matched?.channelId || '').trim();
      if (
        matched &&
        bigCid &&
        bigCid !== '0' &&
        bigCid !== channelId &&
        String(matched.yklzId || '').trim() !== channelId
      ) {
        memberState.updateMemberRoomIds(bigCid, { yklzId: channelId });
      }
    }
  }
  return mutated;
}

async function drainQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  const loopGen = queueGeneration;
  let syncedCount = 0;
  try {
    while (queuedJobs.size > 0) {
      if (queueGeneration !== loopGen) break;
      const nextKey = queuedJobs.keys().next().value;
      if (!nextKey) break;
      const job = queuedJobs.get(nextKey);
      queuedJobs.delete(nextKey);
      if (!job) continue;
      if (readCurrentToken() !== job.token) continue;
      const last = lastSyncedAt.get(cacheJobKey(job.token, job.channelId)) || 0;
      if (Date.now() - last < PER_CHANNEL_COOLDOWN_MS) continue;
      try {
        const synced = await syncSingleFollowedRoom(job, loopGen);
        if (synced) syncedCount += 1;
      } catch {
        // Silent best-effort background cache; never disturb GlobalFeed UX
      }
      if (queueGeneration !== loopGen) break;
      if (queuedJobs.size > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, QUEUE_PACE_MS));
      }
    }
    if (syncedCount > 0) {
      logInfo(`[globalFeedCache] 本轮自动缓存关注房间 ${syncedCount} 个`, 'room.cache');
    }
  } finally {
    draining = false;
    if (queuedJobs.size > 0) {
      void drainQueue();
    }
  }
}

export function enqueueGlobalFeedRoomCache(
  job: GlobalFeedRoomCacheJob,
  options?: { immediate?: boolean; minCooldownMs?: number },
): void {
  const token = String(job.token || '').trim();
  const channelId = String(job.channelId || '').trim();
  const limitMb = Number(job.limitMb) || 0;
  if (!token || !channelId || limitMb <= 0) return;
  if (readCurrentToken() !== token) return;

  const key = cacheJobKey(token, channelId);
  const cooldown = options?.minCooldownMs ?? PER_CHANNEL_COOLDOWN_MS;
  const last = lastSyncedAt.get(key) || 0;
  if (Date.now() - last < cooldown) return;

  const normalized: GlobalFeedRoomCacheJob = {
    token,
    limitMb,
    channelId,
    serverId: String(job.serverId || '').trim() || undefined,
    memberId: String(job.memberId || '').trim() || undefined,
  };

  const pushToQueue = () => {
    pendingDebounce.delete(key);
    if (readCurrentToken() !== token) return;
    if (queuedJobs.size >= MAX_QUEUE_SIZE && !queuedJobs.has(key)) {
      const oldest = queuedJobs.keys().next().value;
      if (oldest) queuedJobs.delete(oldest);
    }
    queuedJobs.set(key, normalized);
    void drainQueue();
  };

  if (options?.immediate) {
    const existingTimer = pendingDebounce.get(key);
    if (existingTimer) clearTimeout(existingTimer);
    pushToQueue();
    return;
  }

  const existingTimer = pendingDebounce.get(key);
  if (existingTimer) clearTimeout(existingTimer);
  pendingDebounce.set(key, setTimeout(pushToQueue, DEBOUNCE_MS));
}

export function clearGlobalFeedRoomCacheQueue(): void {
  queueGeneration += 1;
  pendingDebounce.forEach((timer) => clearTimeout(timer));
  pendingDebounce.clear();
  queuedJobs.clear();
  lastSyncedAt.clear();
}
