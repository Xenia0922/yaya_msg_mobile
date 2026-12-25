import { resolveBoundPocketDeviceId } from '../api/pocketHeaders';
import {
  configureAndSyncPush,
  getPushStatus,
  isPushNotifyAvailable,
  setPushForegroundContext,
  setPushForegroundLive,
  setPushForegroundRoom,
  setPushPendingFlipsState,
  stopPushService,
  stopPushServiceAndClear,
  type PushConfigPayload,
  type PushRuntimeStatus,
  type PushWatchedRoom,
} from '../native/PushNotify';
import { useMemberStore, useSettingsStore } from '../store';
import type { AppSettings, Member } from '../types';
import { ensureNotificationPermission } from '../utils/notifications';
import { normalizePocketToken } from '../utils/pocketToken';
import { readFlipCache } from './flipCache';
import {
  fetchFollowedIdsShared,
  hydrateFollowedIdsShared,
  peekFollowedIdsShared,
} from './pocketSharedData';
import { loadNimCredentials, peekNimCredentials } from './pocketNim/credentials';
import { NIM_APP_KEY } from './pocketNim/types';
import {
  canonicalMemberGroupId,
  collectMemberCandidateIds,
  memberMatchesGroupIds,
  useRoomGroupsStore,
  type RoomGroup,
} from './roomGroups';
import { saveSettings } from './settings';

const ALLOWED_INTERVALS = [60, 120, 300] as const;
export type FlipPollIntervalSec = (typeof ALLOWED_INTERVALS)[number];
export type LivePushScope = 'followed' | 'watched' | 'all';

export function normalizeLivePushScope(raw: unknown): LivePushScope {
  if (raw === 'followed' || raw === 'watched' || raw === 'all') return raw;
  return 'followed';
}

export interface MemberRoomPushScope {
  big?: boolean;
  small?: boolean;
}

export interface MemberPushWatchState {
  directlySelected: boolean;
  coveredByGroupName: string;
  isWatched: boolean;
  isActive: boolean;
}

export type ToggleMemberRoomPushResult =
  | { action: 'enabled'; masterAutoEnabled: boolean }
  | { action: 'disabled' }
  | { action: 'covered_by_group'; groupName: string }
  | { action: 'permission_denied' }
  | { action: 'unavailable' };

let syncChain: Promise<PushRuntimeStatus | null> = Promise.resolve(null);
let scheduledSyncTimer: ReturnType<typeof setTimeout> | null = null;
let lastKnownPendingFlipCount: number | null = null;
let lastKnownPendingFlipToken = '';

export function normalizeFlipPollIntervalSec(raw: unknown): FlipPollIntervalSec {
  const n = Number(raw);
  if (n === 60 || n === 120 || n === 300) return n;
  if (!Number.isFinite(n) || n <= 0) return 120;
  return ALLOWED_INTERVALS.reduce((best, cand) =>
    Math.abs(cand - n) < Math.abs(best - n) ? cand : best,
  );
}

export function countPendingFlips(flips: ReadonlyArray<any> | null | undefined): number {
  if (!Array.isArray(flips) || flips.length === 0) return 0;
  let count = 0;
  for (const item of flips) {
    if (!item) continue;
    const st = Number(item.status);
    if ((st === 1 || st === 5) && !(Number(item.answerTime) > 0)) {
      count += 1;
    }
  }
  return count;
}

function isValidServerId(value: string): boolean {
  const s = value.trim();
  return /^\d+$/.test(s) && s !== '0';
}

export function resolveMemberRoomPushScope(
  member: Partial<Member> | null | undefined,
  roomScopes: Record<string, MemberRoomPushScope> | null | undefined,
): { notifyBigRoom: boolean; notifySmallRoom: boolean } {
  if (!roomScopes || typeof roomScopes !== 'object' || !member) {
    return { notifyBigRoom: true, notifySmallRoom: true };
  }
  const canonicalId = canonicalMemberGroupId(undefined, member);
  const candidates = [canonicalId, ...collectMemberCandidateIds(undefined, member)].filter(Boolean);
  for (const id of candidates) {
    if (Object.prototype.hasOwnProperty.call(roomScopes, id)) {
      const scope = roomScopes[id];
      if (scope && typeof scope === 'object') {
        return {
          notifyBigRoom: scope.big !== false,
          notifySmallRoom: scope.small !== false,
        };
      }
    }
  }
  return { notifyBigRoom: true, notifySmallRoom: true };
}

export function resolveWatchedPushRooms(
  members: ReadonlyArray<Partial<Member>> | null | undefined,
  groups: ReadonlyArray<Pick<RoomGroup, 'id' | 'memberIds'>> | null | undefined,
  selectedMemberIds: ReadonlyArray<string> | null | undefined,
  selectedGroupIds: ReadonlyArray<string> | null | undefined,
  roomScopes?: Record<string, MemberRoomPushScope> | null,
): PushWatchedRoom[] {
  if (!Array.isArray(members) || members.length === 0) return [];

  const directIds = new Set(
    (Array.isArray(selectedMemberIds) ? selectedMemberIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean),
  );
  const groupIdSet = new Set(
    (Array.isArray(selectedGroupIds) ? selectedGroupIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean),
  );

  const expandedGroupMemberIds: string[] = [];
  if (groupIdSet.size > 0 && Array.isArray(groups)) {
    for (const grp of groups) {
      if (!grp || !groupIdSet.has(String(grp.id || '').trim())) continue;
      if (!Array.isArray(grp.memberIds)) continue;
      for (const mid of grp.memberIds) {
        const clean = String(mid || '').trim();
        if (clean) expandedGroupMemberIds.push(clean);
      }
    }
  }

  if (directIds.size === 0 && expandedGroupMemberIds.length === 0) return [];

  const directList = Array.from(directIds);
  const byServerId = new Map<string, PushWatchedRoom>();

  for (const member of members) {
    if (!member) continue;
    const serverId = String(member.serverId ?? '').trim();
    if (!isValidServerId(serverId)) continue;

    const matchedDirect =
      directList.length > 0 && memberMatchesGroupIds(directList, undefined, member);
    const matchedGroup =
      expandedGroupMemberIds.length > 0 &&
      memberMatchesGroupIds(expandedGroupMemberIds, undefined, member);
    if (!matchedDirect && !matchedGroup) continue;

    const { notifyBigRoom, notifySmallRoom } = resolveMemberRoomPushScope(member, roomScopes);
    if (!notifyBigRoom && !notifySmallRoom) continue;

    const channelId = String(member.channelId ?? '').trim();
    const smallChannelId = String(member.yklzId ?? '').trim();
    const memberId = canonicalMemberGroupId(undefined, member);
    const memberName = String(member.ownerName ?? '').trim();
    const ownerId = String(member.userId ?? member.memberId ?? member.id ?? '').trim();
    const ownerAccId = String(member.accId ?? '').trim();

    const prev = byServerId.get(serverId);
    if (!prev) {
      byServerId.set(serverId, {
        serverId,
        channelId,
        smallChannelId,
        notifyBigRoom,
        notifySmallRoom,
        memberId,
        memberName,
        ownerId,
        ownerAccId,
      });
    } else {
      if (!prev.channelId && channelId) prev.channelId = channelId;
      if (!prev.smallChannelId && smallChannelId) prev.smallChannelId = smallChannelId;
      if (!prev.memberId && memberId) prev.memberId = memberId;
      if (!prev.memberName && memberName) prev.memberName = memberName;
      if (!prev.ownerId && ownerId) prev.ownerId = ownerId;
      if (!prev.ownerAccId && ownerAccId) prev.ownerAccId = ownerAccId;
    }
  }

  return Array.from(byServerId.values());
}

export interface BuildPushConfigInput {
  settings: Partial<AppSettings>;
  watchedRooms: PushWatchedRoom[];
  followedUserIds?: ReadonlyArray<string>;
  pendingFlipCount?: number | null;
  nimAppKey: string;
  nimAccount: string;
  nimToken: string;
  pocketToken: string;
  pocketDeviceId: string;
  selfAccountId?: string;
  selfUserId?: string;
}

export function buildRealtimePushConfigPayload(input: BuildPushConfigInput): PushConfigPayload {
  const s = input.settings || {};
  const flipNotifyEnabled = s.yaya_realtime_push_flip !== false;
  const pmNotifyEnabled = s.yaya_realtime_push_pm !== false;
  const roomNotifyEnabled = Boolean(s.yaya_realtime_push_room);
  const liveNotifyEnabled = Boolean(s.yaya_realtime_push_live);
  const liveNotifyScope = normalizeLivePushScope(s.yaya_realtime_push_live_scope);
  const enabled =
    Boolean(s.yaya_realtime_push_enabled) &&
    (flipNotifyEnabled || pmNotifyEnabled || roomNotifyEnabled || liveNotifyEnabled);
  const followedUserIds = Array.from(
    new Set(
      (Array.isArray(input.followedUserIds) ? input.followedUserIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean),
    ),
  );
  const includeGuestIdols = Boolean(s.yaya_realtime_push_include_guest_idols);
  const flipPollOnlyWhenPending = s.yaya_realtime_push_flip_pending_only !== false;
  const bootAutostart = Boolean(s.yaya_realtime_push_boot_autostart);
  const quietHoursEnabled = Boolean(s.yaya_realtime_push_quiet_hours);
  const hasKnownPending =
    input.pendingFlipCount !== undefined &&
    input.pendingFlipCount !== null &&
    Number.isFinite(input.pendingFlipCount);
  const pendingCount = hasKnownPending
    ? Math.max(0, Math.floor(Number(input.pendingFlipCount)))
    : undefined;
  const profile = s.p48ClientProfile === 'seine48' ? 'seine48' : 'pocket48';

  return {
    enabled,
    bootAutostart,
    roomNotifyEnabled,
    includeGuestIdols,
    flipNotifyEnabled,
    pmNotifyEnabled,
    liveNotifyEnabled,
    liveNotifyScope,
    followedUserIds,
    flipPollIntervalSec: normalizeFlipPollIntervalSec(s.yaya_realtime_push_flip_interval_sec),
    flipPollOnlyWhenPending,
    ...(pendingCount !== undefined
      ? {
          hasPendingFlips: pendingCount > 0,
          pendingFlipCount: pendingCount,
        }
      : {}),
    quietHoursEnabled,
    quietStartHour: 0,
    quietEndHour: 8,
    nimAppKey: String(input.nimAppKey || '').trim(),
    nimAccount: String(input.nimAccount || '').trim(),
    nimToken: String(input.nimToken || '').trim(),
    pocketToken: String(input.pocketToken || '').trim(),
    pocketDeviceId: String(input.pocketDeviceId || '').trim(),
    pocketClientProfile: profile,
    selfAccountId: String(input.selfAccountId ?? input.nimAccount ?? '').trim(),
    selfUserId: String(input.selfUserId ?? '').trim(),
    watchedRooms: Array.isArray(input.watchedRooms) ? input.watchedRooms : [],
  };
}

async function resolveFollowedUserIdsForPush(token: string): Promise<string[]> {
  try {
    const peeked = peekFollowedIdsShared?.(token);
    if (peeked && peeked.size > 0) {
      return Array.from(peeked);
    }
    const hydrated = await hydrateFollowedIdsShared?.(token).catch(() => null);
    if (hydrated?.ids?.length) {
      return hydrated.ids;
    }
    const fetched = await fetchFollowedIdsShared?.(token).catch(() => []);
    return Array.isArray(fetched) ? fetched : [];
  } catch {
    return [];
  }
}

export function syncRealtimePushService(options?: {
  forceLoadCreds?: boolean;
  membersOverride?: Member[];
}): Promise<PushRuntimeStatus | null> {
  const task = syncChain
    .catch(() => null)
    .then(async (): Promise<PushRuntimeStatus | null> => {
      if (!isPushNotifyAvailable) return null;

      const settings = useSettingsStore.getState().settings;
      const startToken = normalizePocketToken(settings.p48Token);
      const masterEnabled = Boolean(settings.yaya_realtime_push_enabled);
      const flipEnabled = settings.yaya_realtime_push_flip !== false;
      const pmEnabled = settings.yaya_realtime_push_pm !== false;
      const roomEnabled = Boolean(settings.yaya_realtime_push_room);
      const liveEnabled = Boolean(settings.yaya_realtime_push_live);
      const startLiveScope = normalizeLivePushScope(settings.yaya_realtime_push_live_scope);
      const hasAnyFeature = flipEnabled || pmEnabled || roomEnabled || liveEnabled;

      if (!startToken) {
        fgActiveLives.clear();
        await stopPushServiceAndClear();
        return getPushStatus();
      }
      if (!masterEnabled || !hasAnyFeature) {
        await stopPushService();
        return getPushStatus();
      }

      const roomGroupsStore = useRoomGroupsStore.getState();
      if (!roomGroupsStore.loaded) {
        await roomGroupsStore.hydrate().catch(() => {});
      }

      let pendingFlipCount: number | undefined;
      if (lastKnownPendingFlipCount !== null && lastKnownPendingFlipToken === startToken) {
        pendingFlipCount = lastKnownPendingFlipCount;
      } else {
        const cachedFlips = await readFlipCache(startToken).catch(() => null);
        if (
          normalizePocketToken(useSettingsStore.getState().settings.p48Token) === startToken &&
          cachedFlips?.items &&
          cachedFlips.items.length > 0
        ) {
          const cachedPending = countPendingFlips(cachedFlips.items);
          if (cachedPending > 0) {
            pendingFlipCount = cachedPending;
            lastKnownPendingFlipCount = cachedPending;
            lastKnownPendingFlipToken = startToken;
          }
        }
      }

      let followedUserIds: string[] = [];
      if (liveEnabled && startLiveScope === 'followed') {
        followedUserIds = await resolveFollowedUserIdsForPush(startToken);
      }

      const deviceId = await resolveBoundPocketDeviceId().catch(() => '');
      let creds = options?.forceLoadCreds ? null : peekNimCredentials();
      if (!creds) {
        creds = await loadNimCredentials(Boolean(options?.forceLoadCreds)).catch(() => null);
      }

      // Re-read latest settings after all awaits so stale config/token never restarts or contaminates push
      const latestSettings = useSettingsStore.getState().settings;
      const latestToken = normalizePocketToken(latestSettings.p48Token);
      const latestMaster = Boolean(latestSettings.yaya_realtime_push_enabled);
      const latestLiveEnabled = Boolean(latestSettings.yaya_realtime_push_live);
      const latestLiveScope = normalizeLivePushScope(latestSettings.yaya_realtime_push_live_scope);
      const latestHasAny =
        latestSettings.yaya_realtime_push_flip !== false ||
        latestSettings.yaya_realtime_push_pm !== false ||
        Boolean(latestSettings.yaya_realtime_push_room) ||
        latestLiveEnabled;

      if (!latestToken) {
        await stopPushServiceAndClear();
        return getPushStatus();
      }
      if (!latestMaster || !latestHasAny) {
        await stopPushService();
        return getPushStatus();
      }
      if (latestToken !== startToken) {
        return getPushStatus();
      }

      if (latestLiveEnabled && latestLiveScope === 'followed') {
        if (liveEnabled && startLiveScope === 'followed') {
          try {
            const latestPeek = peekFollowedIdsShared?.(latestToken);
            if (latestPeek && latestPeek.size > 0) {
              followedUserIds = Array.from(latestPeek);
            }
          } catch {}
        } else {
          followedUserIds = await resolveFollowedUserIdsForPush(latestToken);
        }
      } else {
        followedUserIds = [];
      }

      const groups = useRoomGroupsStore.getState().groups;
      const members = options?.membersOverride ?? useMemberStore.getState().members;
      const watchedRooms = resolveWatchedPushRooms(
        members,
        groups,
        latestSettings.yaya_realtime_push_room_ids,
        latestSettings.yaya_realtime_push_group_ids,
        latestSettings.yaya_realtime_push_room_scopes,
      );

      const effectivePendingFlipCount =
        lastKnownPendingFlipCount !== null && lastKnownPendingFlipToken === latestToken
          ? lastKnownPendingFlipCount
          : pendingFlipCount;

      const selfUserIdRaw = creds?.userId != null ? String(creds.userId).trim() : '';
      const selfUserId = selfUserIdRaw && selfUserIdRaw !== '0' ? selfUserIdRaw : '';

      const payload = buildRealtimePushConfigPayload({
        settings: latestSettings,
        watchedRooms,
        followedUserIds,
        pendingFlipCount: effectivePendingFlipCount,
        nimAppKey: NIM_APP_KEY,
        nimAccount: creds?.accid || '',
        nimToken: creds?.token || '',
        pocketToken: latestToken,
        pocketDeviceId: deviceId,
        selfAccountId: creds?.accid || '',
        selfUserId,
      });

      return configureAndSyncPush(payload);
    });

  syncChain = task;
  return task;
}

export function notifyRealtimePushFlipSnapshot(
  flips: ReadonlyArray<any> | null | undefined,
  expectedToken?: string,
): void {
  const pocketToken = normalizePocketToken(useSettingsStore.getState().settings.p48Token);
  if (!pocketToken) return;
  if (expectedToken !== undefined && normalizePocketToken(expectedToken) !== pocketToken) return;
  const pendingCount = countPendingFlips(flips);
  lastKnownPendingFlipCount = pendingCount;
  lastKnownPendingFlipToken = pocketToken;
  setPushPendingFlipsState(pendingCount > 0, pendingCount);
}

export function notifyRealtimePushFlipSubmitted(expectedToken?: string): void {
  const pocketToken = normalizePocketToken(useSettingsStore.getState().settings.p48Token);
  if (!pocketToken) return;
  if (expectedToken !== undefined && normalizePocketToken(expectedToken) !== pocketToken) return;
  const base =
    lastKnownPendingFlipToken === pocketToken && lastKnownPendingFlipCount !== null
      ? lastKnownPendingFlipCount
      : 0;
  const nextCount = Math.max(1, base + 1);
  lastKnownPendingFlipCount = nextCount;
  lastKnownPendingFlipToken = pocketToken;
  setPushPendingFlipsState(true, nextCount);
}

export function resetRealtimePushFlipSnapshot(): void {
  lastKnownPendingFlipCount = null;
  lastKnownPendingFlipToken = '';
  setPushPendingFlipsState(false, 0);
}

export function scheduleRealtimePushSync(delayMs = 450): void {
  if (scheduledSyncTimer) {
    clearTimeout(scheduledSyncTimer);
    scheduledSyncTimer = null;
  }
  const wait = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 450;
  scheduledSyncTimer = setTimeout(() => {
    scheduledSyncTimer = null;
    void syncRealtimePushService();
  }, wait);
}

/**
 * Reconcile push service state when the app returns to foreground.
 * If the user tapped the notification "停止" button (which sets native config enabled=false),
 * reflect that in JS settings instead of silently restarting the foreground service.
 */
export async function syncRealtimePushOnResume(
  wasSyncedForCurrentToken: boolean,
): Promise<'reconciled_stopped' | 'synced' | 'noop'> {
  if (!isPushNotifyAvailable) return 'noop';
  const startSettings = useSettingsStore.getState().settings;
  if (!startSettings.yaya_realtime_push_enabled) return 'noop';
  const startToken = normalizePocketToken(startSettings.p48Token);
  if (!startToken) return 'noop';

  const st = await getPushStatus().catch(() => null);
  if (!st) return 'noop';

  const latestSettings = useSettingsStore.getState().settings;
  const latestToken = normalizePocketToken(latestSettings.p48Token);
  if (!latestSettings.yaya_realtime_push_enabled || latestToken !== startToken) {
    return 'noop';
  }

  if (
    st.stoppedByNotification === true ||
    (!st.running && st.enabled === false && wasSyncedForCurrentToken)
  ) {
    const patch: Partial<AppSettings> = { yaya_realtime_push_enabled: false };
    useSettingsStore.getState().setSettings(patch);
    await saveSettings(patch).catch(() => {});
    return 'reconciled_stopped';
  }

  if (!st.running) {
    void syncRealtimePushService();
    return 'synced';
  }
  return 'noop';
}

export function getMemberPushWatchState(
  member: Partial<Member> | null | undefined,
  settings: Partial<AppSettings> | null | undefined,
  groups: ReadonlyArray<Pick<RoomGroup, 'id' | 'name' | 'memberIds'>> | null | undefined,
): MemberPushWatchState {
  if (!member) {
    return {
      directlySelected: false,
      coveredByGroupName: '',
      isWatched: false,
      isActive: false,
    };
  }
  const s = settings || {};
  const directIds = Array.isArray(s.yaya_realtime_push_room_ids)
    ? s.yaya_realtime_push_room_ids.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const selectedGroupIdSet = new Set(
    (Array.isArray(s.yaya_realtime_push_group_ids) ? s.yaya_realtime_push_group_ids : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean),
  );
  const directlySelected =
    directIds.length > 0 && memberMatchesGroupIds(directIds, undefined, member);

  let coveredByGroupName = '';
  if (selectedGroupIdSet.size > 0 && Array.isArray(groups)) {
    for (const grp of groups) {
      if (!grp || !selectedGroupIdSet.has(String(grp.id || '').trim())) continue;
      if (Array.isArray(grp.memberIds) && memberMatchesGroupIds(grp.memberIds, undefined, member)) {
        coveredByGroupName = String(grp.name || grp.id || '').trim();
        break;
      }
    }
  }

  const isWatched = directlySelected || Boolean(coveredByGroupName);
  const isActive = Boolean(s.yaya_realtime_push_enabled && s.yaya_realtime_push_room && isWatched);
  return {
    directlySelected,
    coveredByGroupName,
    isWatched,
    isActive,
  };
}

export async function toggleMemberRoomPush(
  member: Partial<Member> | null | undefined,
  options?: { autoEnable?: boolean },
): Promise<ToggleMemberRoomPushResult> {
  const canonicalId = canonicalMemberGroupId(undefined, member);
  if (!member || !canonicalId) return { action: 'unavailable' };

  const roomGroupsStore = useRoomGroupsStore.getState();
  if (!roomGroupsStore.loaded) {
    await roomGroupsStore.hydrate().catch(() => {});
  }
  const groups = useRoomGroupsStore.getState().groups;
  const settingsStore = useSettingsStore.getState();
  const settings = settingsStore.settings;
  const watch = getMemberPushWatchState(member, settings, groups);
  const autoEnable = options?.autoEnable !== false;
  const masterAndRoomActive = Boolean(
    settings.yaya_realtime_push_enabled && settings.yaya_realtime_push_room,
  );

  if (!watch.directlySelected && watch.coveredByGroupName && masterAndRoomActive) {
    return { action: 'covered_by_group', groupName: watch.coveredByGroupName };
  }

  const currentIds = Array.isArray(settings.yaya_realtime_push_room_ids)
    ? settings.yaya_realtime_push_room_ids.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const aliasSet = new Set([canonicalId, ...collectMemberCandidateIds(undefined, member)]);

  const shouldTurnOff = watch.directlySelected && (masterAndRoomActive || !autoEnable);
  if (shouldTurnOff) {
    const nextIds = currentIds.filter((id) => !aliasSet.has(id));
    const patch: Partial<AppSettings> = { yaya_realtime_push_room_ids: nextIds };
    settingsStore.setSettings(patch);
    await saveSettings(patch);
    void syncRealtimePushService();
    return { action: 'disabled' };
  }

  const wasMasterEnabled = Boolean(settings.yaya_realtime_push_enabled);
  if (autoEnable && !wasMasterEnabled) {
    const granted = await ensureNotificationPermission();
    if (!granted) {
      return { action: 'permission_denied' };
    }
  }

  const latestSettingsStore = useSettingsStore.getState();
  const latestSettings = latestSettingsStore.settings;
  const latestIds = Array.isArray(latestSettings.yaya_realtime_push_room_ids)
    ? latestSettings.yaya_realtime_push_room_ids
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    : [];
  const nextIds = latestIds.some((id) => aliasSet.has(id))
    ? latestIds
    : [...latestIds, canonicalId];
  const patch: Partial<AppSettings> = autoEnable
    ? {
        yaya_realtime_push_enabled: true,
        yaya_realtime_push_room: true,
        yaya_realtime_push_room_ids: nextIds,
      }
    : {
        yaya_realtime_push_room_ids: nextIds,
      };
  latestSettingsStore.setSettings(patch);
  await saveSettings(patch);
  void syncRealtimePushService({ forceLoadCreds: true });
  return { action: 'enabled', masterAutoEnabled: autoEnable && !wasMasterEnabled };
}

interface ActivePushRoomContext {
  memberId: string;
  ownerId: string;
  serverId: string;
  channelId: string;
}

let fgAppInForeground = true;
let fgCurrentRoute = '';
let fgActiveRoom: ActivePushRoomContext | null = null;
const MAX_FG_ACTIVE_LIVES = 120;
const fgActiveLives = new Map<string, { liveId: string; memberId: string }>();

function isRoomPushRoute(routeName: string): boolean {
  const lower = String(routeName || '')
    .trim()
    .toLowerCase();
  return lower.includes('room') || lower.includes('chat');
}

export function setRealtimePushActiveLive(
  live: {
    liveId?: string;
    memberId?: string;
  } | null,
  source = 'default',
): void {
  if (!live) {
    fgActiveLives.delete(source);
  } else {
    const liveId = String(live.liveId || '').trim();
    const memberId = String(live.memberId || '').trim();
    if (liveId || memberId) {
      if (fgActiveLives.has(source)) {
        fgActiveLives.delete(source);
      }
      fgActiveLives.set(source, { liveId, memberId });
      while (fgActiveLives.size > MAX_FG_ACTIVE_LIVES) {
        const oldestKey = fgActiveLives.keys().next().value;
        if (oldestKey === undefined) break;
        fgActiveLives.delete(oldestKey);
      }
    } else {
      fgActiveLives.delete(source);
    }
  }
  const latest = Array.from(fgActiveLives.values()).at(-1) || null;
  setPushForegroundLive(latest?.liveId || '', latest?.memberId || '');
}

export function setRealtimePushActiveRoom(
  room: {
    memberId?: string;
    ownerId?: string;
    serverId?: string;
    channelId?: string;
  } | null,
  inForeground?: boolean,
): void {
  if (typeof inForeground === 'boolean') {
    fgAppInForeground = inForeground;
  }
  if (!room) {
    fgActiveRoom = null;
    setPushForegroundRoom('', '', '', '');
    setPushForegroundContext(fgAppInForeground, fgCurrentRoute, '', '');
    return;
  }
  const next: ActivePushRoomContext = {
    memberId: String(room.memberId || '').trim(),
    ownerId: String(room.ownerId || '').trim(),
    serverId: String(room.serverId || '').trim(),
    channelId: String(room.channelId || '').trim(),
  };
  const hasIdentity = Boolean(next.memberId || next.ownerId || next.serverId || next.channelId);
  if (!hasIdentity) {
    fgActiveRoom = null;
    setPushForegroundRoom('', '', '', '');
    setPushForegroundContext(fgAppInForeground, fgCurrentRoute, '', '');
    return;
  }
  fgActiveRoom = next;
  // Do not permanently overwrite fgCurrentRoute with 'Rooms' so clearing the room restores the real route.
  const routeName = isRoomPushRoute(fgCurrentRoute) ? fgCurrentRoute : 'Rooms';
  setPushForegroundRoom(next.memberId, next.ownerId, next.serverId, next.channelId);
  setPushForegroundContext(
    fgAppInForeground,
    routeName,
    next.memberId || next.ownerId || '',
    next.serverId || '',
  );
}

export function syncRealtimePushForegroundContext(
  inForeground: boolean,
  routeName: string,
  memberId?: string,
  serverId?: string,
): void {
  const cleanRoute = String(routeName || '').trim();
  fgAppInForeground = Boolean(inForeground);
  fgCurrentRoute = cleanRoute;
  const hasExplicitRoomArgs = memberId !== undefined || serverId !== undefined;
  if (!isRoomPushRoute(cleanRoute)) {
    fgActiveRoom = null;
    setPushForegroundRoom('', '', '', '');
    setPushForegroundContext(fgAppInForeground, cleanRoute, '', '');
    return;
  }
  if (hasExplicitRoomArgs) {
    const cleanMember = String(memberId || '').trim();
    const cleanServer = String(serverId || '').trim();
    fgActiveRoom =
      cleanMember || cleanServer
        ? {
            memberId: cleanMember,
            ownerId: fgActiveRoom?.ownerId || cleanMember,
            serverId: cleanServer,
            channelId: fgActiveRoom?.channelId || '',
          }
        : null;
    setPushForegroundRoom(
      fgActiveRoom?.memberId || '',
      fgActiveRoom?.ownerId || '',
      fgActiveRoom?.serverId || '',
      fgActiveRoom?.channelId || '',
    );
  }
  setPushForegroundContext(
    fgAppInForeground,
    cleanRoute,
    fgActiveRoom?.memberId || fgActiveRoom?.ownerId || '',
    fgActiveRoom?.serverId || '',
  );
}
