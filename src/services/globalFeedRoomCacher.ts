import pocketApi from '../api/pocket48';
import { mutateCachedRoomMessages } from './roomMessageCache';
import { unwrapList } from '../utils/data';
import { logInfo } from '../utils/runtimeLog';
import type { RoomMessage, RoomMessageWire } from '../types';
import { getNextTime, sortMessagesNewestFirst } from '../screens/followedRooms/messageUtils';
import { filterVisibleRoomMessages } from '../screens/followedRooms/roomDomain';
import { useMemberStore, useSettingsStore } from '../store';
import { mergeIncrementalRoomMessages } from '../utils/roomCacheLogic';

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

export function subscribeGlobalFeedRoomCached(
  listener: GlobalFeedRoomCachedListener,
): () => void {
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
): Promise<void> {
  const { token, limitMb, channelId, serverId, memberId } = job;
  if (!token || !channelId || limitMb <= 0) return;
  if (queueGeneration !== startGen || readCurrentToken() !== token) return;

  const res = await pocketApi.getRoomMessages({
    channelId,
    serverId: serverId || '',
    nextTime: 0,
    fetchAll: false,
  });
  if (queueGeneration !== startGen || readCurrentToken() !== token) return;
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
  const { visible } = filterVisibleRoomMessages(list.filter(Boolean) as RoomMessage[]);
  if (!visible.length) return;

  const sorted = tagChannel(sortMessagesNewestFirst(visible), channelId);
  const freshNextTime = getNextTime(res, sorted);

  if (queueGeneration !== startGen || readCurrentToken() !== token) return;
  await mutateCachedRoomMessages(token, channelId, 'idol', limitMb, (existing) => {
    const existingMsgs = (existing?.messages || []) as RoomMessageWire[];
    const { messages: merged, hasGap } = mergeIncrementalRoomMessages(
      existingMsgs,
      sorted as unknown as RoomMessageWire[],
      {
        isTopRefresh: true,
        pageLimit: 20,
        maxPerRoom: 400,
      },
    );
    if (!merged.length) return null;
    const nextTime =
      !hasGap && existing?.nextTime && existing.nextTime > 0 ? existing.nextTime : freshNextTime;
    const hasMore =
      !hasGap && existing && typeof existing.hasMore === 'boolean'
        ? existing.hasMore
        : freshNextTime > 0;
    return {
      memberId: memberId || existing?.memberId,
      nextTime,
      hasMore,
      messages: merged,
      previewMsg: merged[0] || null,
      previewIsIdol: Boolean(merged[0]),
    };
  });

  if (queueGeneration !== startGen || readCurrentToken() !== token) return;
  lastSyncedAt.set(cacheJobKey(token, channelId), Date.now());
  emitRoomCached({
    token,
    channelId,
    serverId,
    memberId,
    latestMsg: sorted[0] as unknown as RoomMessageWire,
    count: sorted.length,
  });

  // Remember newly discovered small room yklzId on the matched member
  const memberState = useMemberStore.getState();
  const members = memberState.members;
  if (members.length > 0 && channelId && channelId !== '0') {
    const cleanMid = String(memberId || '').trim();
    const cleanSid = String(serverId || '').trim();
    const isBigRoomOfAnyMember = members.some((m) => String(m.channelId || '').trim() === channelId);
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

  logInfo(
    `[globalFeedCache] 已自动缓存关注房间 channelId=${channelId} 条数=${sorted.length}`,
    'room.cache',
  );
}

async function drainQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  const loopGen = queueGeneration;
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
        await syncSingleFollowedRoom(job, loopGen);
      } catch {
        // Silent best-effort background cache; never disturb GlobalFeed UX
      }
      if (queueGeneration !== loopGen) break;
      if (queuedJobs.size > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, QUEUE_PACE_MS));
      }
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
