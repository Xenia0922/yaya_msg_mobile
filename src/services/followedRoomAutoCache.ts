import {
  drainGlobalFeedSpool,
  getPushStatus,
  isPushNotifyAvailable,
  onPushGlobalFeedItem,
  type NativeGlobalFeedSpoolItem,
} from '../native/PushNotify';
import { useMemberStore, useSettingsStore } from '../store';
import type { Member } from '../types';
import { readFollowedIdsCache } from './followedIds';
import { clearGlobalFeedRoomCacheQueue, enqueueGlobalFeedRoomCache } from './globalFeedRoomCacher';
import {
  ingestExternalGlobalFeedItems,
  syncGlobalFeedHistorySnapshotOnce,
  type GlobalFeedItem,
} from './globalRoomFeed';
import { peekFollowedIdsShared, subscribeFollowedIds } from './pocketSharedData';

export type AutoCacheSyncReason = 'boot' | 'foreground' | 'followed' | 'members';

export interface FollowedRoomCacheTarget {
  channelId: string;
  serverId?: string;
  memberId: string;
  time: number;
}

const MAX_SPOOL_BACKFILL_CHANNELS = 20;
const MAX_FALLBACK_BACKFILL_CHANNELS = 12;
const SPOOL_MIN_COOLDOWN_MS = 30_000;
const FALLBACK_MIN_COOLDOWN_MS = 60_000;
const FALLBACK_SYNC_COOLDOWN_MS = 180_000;
const FALLBACK_TIMEOUT_MS = 7_000;
const SYNC_DEBOUNCE_MS = 250;

let started = false;
let boundToken = '';
let syncGeneration = 0;
let followedSet = new Set<string>();
let lastFallbackSyncAt = 0;
let lastFallbackSyncToken = '';
let syncInFlight: Promise<void> | null = null;
let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let deferredSpoolItems: GlobalFeedItem[] = [];
let offFollowed: (() => void) | null = null;
let offPushItem: (() => void) | null = null;
let offSettings: (() => void) | null = null;
let offMembers: (() => void) | null = null;

function readCurrentToken(): string {
  return String(useSettingsStore.getState().settings.p48Token || '').trim();
}

function readCurrentRoomCacheLimitMb(): number {
  return Number(useSettingsStore.getState().settings.yaya_room_cache_limit_mb ?? 50);
}

function matchesFollowedMember(member: Member | undefined, set: Set<string>): boolean {
  if (!member || set.size === 0) return false;
  const candidates = [member.id, member.userId, member.memberId];
  for (const id of candidates) {
    const clean = String(id || '').trim();
    if (clean && set.has(clean)) return true;
  }
  return false;
}

function findMemberForTarget(
  members: Member[],
  entry: { memberId?: string; ownerId?: string; channelId?: string; serverId?: string },
): Member | undefined {
  if (!members.length) return undefined;
  const mid = String(entry.memberId || entry.ownerId || '').trim();
  const cid = String(entry.channelId || '').trim();
  const sid = String(entry.serverId || '').trim();
  if (mid) {
    const byId = members.find(
      (m) =>
        String(m.id || '') === mid ||
        String(m.userId || '') === mid ||
        String(m.memberId || '') === mid,
    );
    if (byId) return byId;
  }
  if (cid) {
    const byChannel = members.find(
      (m) => String(m.channelId || '').trim() === cid || String(m.yklzId || '').trim() === cid,
    );
    if (byChannel) return byChannel;
  }
  if (sid) {
    const byServer = members.find((m) => String(m.serverId || '').trim() === sid);
    if (byServer) return byServer;
  }
  return undefined;
}

export function resolveFollowedRoomTargets(
  feedItems: Array<{
    memberId?: string;
    ownerId?: string;
    channelId?: string;
    serverId?: string;
    time?: number;
  }>,
  options?: {
    members?: Member[];
    followedIds?: Set<string>;
    maxChannels?: number;
    persistDiscoveredSmallRooms?: boolean;
  },
): FollowedRoomCacheTarget[] {
  const memberStore = useMemberStore.getState();
  const members = options?.members ?? memberStore.members;
  const activeFollowed = options?.followedIds ?? followedSet;
  const maxChannels = options?.maxChannels ?? MAX_SPOOL_BACKFILL_CHANNELS;
  const shouldPersistSmall = options?.persistDiscoveredSmallRooms !== false;

  if (!feedItems.length || !activeFollowed.size || maxChannels <= 0) return [];

  const bigRoomOwnerSet = new Set<string>();
  for (const m of members) {
    const bigCid = String(m.channelId || '').trim();
    if (bigCid && bigCid !== '0') bigRoomOwnerSet.add(bigCid);
  }

  const ordered = feedItems.slice().sort((a, b) => (Number(b?.time) || 0) - (Number(a?.time) || 0));

  const seenChannels = new Set<string>();
  const targets: FollowedRoomCacheTarget[] = [];

  for (const entry of ordered) {
    if (targets.length >= maxChannels) break;
    if (!entry) continue;

    const matched = findMemberForTarget(members, entry);
    const directMid = String(entry.memberId || entry.ownerId || '').trim();
    const isFollowed =
      matchesFollowedMember(matched, activeFollowed) ||
      Boolean(directMid && activeFollowed.has(directMid));
    if (!isFollowed) continue;

    const rawChannelId = String(entry.channelId || '').trim();
    // Critical: keep exact channelId from feed item so small rooms (yklzId) are never overwritten by member.channelId
    const resolvedChannelId = rawChannelId || String(matched?.channelId || '').trim();
    if (!resolvedChannelId || resolvedChannelId === '0' || seenChannels.has(resolvedChannelId)) {
      continue;
    }

    if (
      shouldPersistSmall &&
      matched &&
      rawChannelId &&
      rawChannelId !== '0' &&
      !bigRoomOwnerSet.has(rawChannelId)
    ) {
      const matchedBigCid = String(matched.channelId || '').trim();
      const matchedSmallCid = String(matched.yklzId || '').trim();
      if (
        matchedBigCid &&
        matchedBigCid !== '0' &&
        matchedBigCid !== rawChannelId &&
        !matchedSmallCid
      ) {
        memberStore.updateMemberRoomIds(matchedBigCid, { yklzId: rawChannelId });
      }
    }

    seenChannels.add(resolvedChannelId);
    targets.push({
      channelId: resolvedChannelId,
      serverId: String(entry.serverId || matched?.serverId || '').trim() || undefined,
      memberId: String(matched?.id || directMid).trim(),
      time: Number(entry.time) || 0,
    });
  }

  return targets;
}

async function ensureFollowedSetForToken(token: string): Promise<Set<string>> {
  if (!token) {
    followedSet = new Set();
    return followedSet;
  }
  const shared = peekFollowedIdsShared(token);
  if (shared.size > 0) {
    followedSet = new Set(Array.from(shared).map(String));
    return followedSet;
  }
  if (token === boundToken && followedSet.size > 0) {
    return followedSet;
  }
  try {
    const cached = await readFollowedIdsCache(token);
    if (readCurrentToken() === token && cached.ids.length > 0) {
      followedSet = new Set(cached.ids.map(String));
    }
  } catch {
    // Ignore storage read failure
  }
  return followedSet;
}

function enqueueTargets(
  token: string,
  limitMb: number,
  targets: FollowedRoomCacheTarget[],
  minCooldownMs: number,
): void {
  if (!token || limitMb <= 0 || !targets.length) return;
  for (const target of targets) {
    enqueueGlobalFeedRoomCache(
      {
        token,
        limitMb,
        channelId: target.channelId,
        serverId: target.serverId,
        memberId: target.memberId || undefined,
      },
      { immediate: true, minCooldownMs },
    );
  }
}

function handleRealtimePushItem(raw: NativeGlobalFeedSpoolItem): void {
  const ingested = ingestExternalGlobalFeedItems([raw], { emitRealtime: true });
  const token = readCurrentToken();
  const limitMb = readCurrentRoomCacheLimitMb();
  if (!token || limitMb <= 0) return;
  const targets = resolveFollowedRoomTargets(
    ingested.length
      ? ingested
      : [
          {
            ownerId: raw.ownerId,
            channelId: raw.channelId,
            serverId: raw.serverId,
            time: raw.time,
          },
        ],
    { maxChannels: 4 },
  );
  enqueueTargets(token, limitMb, targets, SPOOL_MIN_COOLDOWN_MS);
}

function scheduleDebouncedSync(reason: AutoCacheSyncReason): void {
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    void triggerFollowedRoomAutoCacheSync(reason);
  }, SYNC_DEBOUNCE_MS);
  (syncDebounceTimer as { unref?: () => void }).unref?.();
}

function handleTokenTransition(nextToken: string): void {
  if (nextToken === boundToken) return;
  syncGeneration += 1;
  const gen = syncGeneration;
  boundToken = nextToken;
  followedSet = new Set();
  lastFallbackSyncAt = 0;
  lastFallbackSyncToken = '';
  deferredSpoolItems = [];
  clearGlobalFeedRoomCacheQueue();
  if (nextToken) {
    void ensureFollowedSetForToken(nextToken).then((set) => {
      if (syncGeneration === gen && set.size > 0 && readCurrentToken() === nextToken) {
        scheduleDebouncedSync('followed');
      }
    });
  }
}

export async function triggerFollowedRoomAutoCacheSync(
  _reason: AutoCacheSyncReason,
): Promise<void> {
  if (syncInFlight) return syncInFlight;

  const task = (async () => {
    const startGen = syncGeneration;
    const token = readCurrentToken();
    const limitMb = readCurrentRoomCacheLimitMb();
    if (!token || limitMb <= 0) return;
    const isStale = () => syncGeneration !== startGen || readCurrentToken() !== token;

    await ensureFollowedSetForToken(token);
    if (isStale()) return;

    let drainedCount = 0;
    if (isPushNotifyAvailable) {
      const spooled = await drainGlobalFeedSpool();
      if (isStale()) return;
      if (spooled.length > 0) {
        drainedCount = spooled.length;
        const ingested = ingestExternalGlobalFeedItems(spooled, { emitRealtime: false });
        if (ingested.length > 0) {
          deferredSpoolItems = [...ingested, ...deferredSpoolItems].slice(0, 200);
        }
      }
    }

    const membersReady = useMemberStore.getState().members.length > 0;
    if (deferredSpoolItems.length > 0 && followedSet.size > 0 && membersReady) {
      const toProcess = deferredSpoolItems;
      deferredSpoolItems = [];
      const targets = resolveFollowedRoomTargets(toProcess, {
        maxChannels: MAX_SPOOL_BACKFILL_CHANNELS,
      });
      if (isStale()) return;
      enqueueTargets(token, limitMb, targets, SPOOL_MIN_COOLDOWN_MS);
    }

    if (followedSet.size === 0 || !membersReady || drainedCount > 0) return;

    const now = Date.now();
    if (lastFallbackSyncToken === token && now - lastFallbackSyncAt < FALLBACK_SYNC_COOLDOWN_MS) {
      return;
    }

    if (isPushNotifyAvailable) {
      const pushStatus = await getPushStatus();
      if (isStale()) return;
      if (pushStatus?.running && pushStatus.globalFeedConnected) {
        return;
      }
    }

    lastFallbackSyncToken = token;
    lastFallbackSyncAt = now;

    const snapshotItems = await syncGlobalFeedHistorySnapshotOnce(FALLBACK_TIMEOUT_MS);
    if (isStale() || !snapshotItems.length) return;
    const latestLimitMb = readCurrentRoomCacheLimitMb();
    if (latestLimitMb <= 0) return;

    const targets = resolveFollowedRoomTargets(snapshotItems, {
      maxChannels: MAX_FALLBACK_BACKFILL_CHANNELS,
    });
    if (isStale()) return;
    enqueueTargets(token, latestLimitMb, targets, FALLBACK_MIN_COOLDOWN_MS);
  })();

  syncInFlight = task;
  try {
    await task;
  } finally {
    if (syncInFlight === task) {
      syncInFlight = null;
    }
  }
}

export function startFollowedRoomAutoCache(): () => void {
  if (started) {
    return () => {
      stopFollowedRoomAutoCache();
    };
  }
  started = true;
  boundToken = readCurrentToken();
  if (boundToken) {
    void ensureFollowedSetForToken(boundToken);
  }

  offFollowed = subscribeFollowedIds((ids, tk) => {
    const curToken = readCurrentToken();
    if (!curToken || tk !== curToken) return;
    const next = new Set(Array.from(ids).map(String));
    const becameNonEmpty = followedSet.size === 0 && next.size > 0;
    followedSet = next;
    if (becameNonEmpty) {
      scheduleDebouncedSync('followed');
    }
  });

  offPushItem = onPushGlobalFeedItem((raw) => {
    handleRealtimePushItem(raw);
  });

  offSettings = useSettingsStore.subscribe((state) => {
    const nextToken = String(state.settings.p48Token || '').trim();
    handleTokenTransition(nextToken);
  });

  let prevMemberCount = useMemberStore.getState().members.length;
  offMembers = useMemberStore.subscribe((state) => {
    const count = state.members.length;
    if (prevMemberCount === 0 && count > 0) {
      scheduleDebouncedSync('members');
    }
    prevMemberCount = count;
  });

  return () => {
    stopFollowedRoomAutoCache();
  };
}

function stopFollowedRoomAutoCache(): void {
  if (!started) return;
  started = false;
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  offFollowed?.();
  offFollowed = null;
  offPushItem?.();
  offPushItem = null;
  offSettings?.();
  offSettings = null;
  offMembers?.();
  offMembers = null;
}
