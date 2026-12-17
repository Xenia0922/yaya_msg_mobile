import pocketApi from '../api/pocket48';
import { mutateCachedRoomMessages } from './roomMessageCache';
import { unwrapList } from '../utils/data';
import { logInfo } from '../utils/runtimeLog';
import type { RoomMessage, RoomMessageWire } from '../types';
import { getNextTime, sortMessagesNewestFirst } from '../screens/followedRooms/messageUtils';
import { filterVisibleRoomMessages } from '../screens/followedRooms/roomDomain';
import { mergeIncrementalRoomMessages } from '../utils/roomCacheLogic';

export interface GlobalFeedRoomCacheJob {
  token: string;
  limitMb: number;
  channelId: string;
  serverId?: string;
  memberId?: string;
}

const DEBOUNCE_MS = 2_500;
const PER_CHANNEL_COOLDOWN_MS = 18_000;
const QUEUE_PACE_MS = 1_100;
const MAX_QUEUE_SIZE = 32;

const lastSyncedAt = new Map<string, number>();
const pendingDebounce = new Map<string, ReturnType<typeof setTimeout>>();
const queuedJobs = new Map<string, GlobalFeedRoomCacheJob>();
let draining = false;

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

async function syncSingleFollowedRoom(job: GlobalFeedRoomCacheJob): Promise<void> {
  const { token, limitMb, channelId, serverId, memberId } = job;
  if (!token || !channelId || limitMb <= 0) return;

  const res = await pocketApi.getRoomMessages({
    channelId,
    serverId: serverId || '',
    nextTime: 0,
    fetchAll: false,
  });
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

  lastSyncedAt.set(channelId, Date.now());
  logInfo(
    `[globalFeedCache] 已自动缓存关注房间 channelId=${channelId} 条数=${sorted.length}`,
    'room.cache',
  );
}

async function drainQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (queuedJobs.size > 0) {
      const nextKey = queuedJobs.keys().next().value;
      if (!nextKey) break;
      const job = queuedJobs.get(nextKey);
      queuedJobs.delete(nextKey);
      if (!job) continue;
      const last = lastSyncedAt.get(job.channelId) || 0;
      if (Date.now() - last < PER_CHANNEL_COOLDOWN_MS) continue;
      try {
        await syncSingleFollowedRoom(job);
      } catch {
        // Silent best-effort background cache; never disturb GlobalFeed UX
      }
      if (queuedJobs.size > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, QUEUE_PACE_MS));
      }
    }
  } finally {
    draining = false;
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

  const cooldown = options?.minCooldownMs ?? PER_CHANNEL_COOLDOWN_MS;
  const last = lastSyncedAt.get(channelId) || 0;
  if (Date.now() - last < cooldown) return;

  const normalized: GlobalFeedRoomCacheJob = {
    token,
    limitMb,
    channelId,
    serverId: String(job.serverId || '').trim() || undefined,
    memberId: String(job.memberId || '').trim() || undefined,
  };

  const pushToQueue = () => {
    pendingDebounce.delete(channelId);
    if (queuedJobs.size >= MAX_QUEUE_SIZE && !queuedJobs.has(channelId)) {
      const oldest = queuedJobs.keys().next().value;
      if (oldest) queuedJobs.delete(oldest);
    }
    queuedJobs.set(channelId, normalized);
    void drainQueue();
  };

  if (options?.immediate) {
    const existingTimer = pendingDebounce.get(channelId);
    if (existingTimer) clearTimeout(existingTimer);
    pushToQueue();
    return;
  }

  const existingTimer = pendingDebounce.get(channelId);
  if (existingTimer) clearTimeout(existingTimer);
  pendingDebounce.set(channelId, setTimeout(pushToQueue, DEBOUNCE_MS));
}

export function clearGlobalFeedRoomCacheQueue(): void {
  pendingDebounce.forEach((timer) => clearTimeout(timer));
  pendingDebounce.clear();
  queuedJobs.clear();
}
