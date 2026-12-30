import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

export const PUSH_CHANNEL_FLIP = 'yaya_push_flip_reply';
export const PUSH_CHANNEL_ROOM = 'yaya_push_room_msg';
export const PUSH_CHANNEL_PM = 'yaya_push_pm';
export const PUSH_CHANNEL_LIVE = 'yaya_push_live';
export const PUSH_CHANNEL_KEEPALIVE = 'yaya_push_keepalive';

export interface PushWatchedRoom {
  serverId: string;
  channelId: string;
  smallChannelId: string;
  notifyBigRoom: boolean;
  notifySmallRoom: boolean;
  memberId: string;
  memberName: string;
  ownerId: string;
  ownerAccId: string;
}

export interface PushConfigPayload {
  enabled: boolean;
  bootAutostart: boolean;
  roomNotifyEnabled: boolean;
  includeGuestIdols: boolean;
  flipNotifyEnabled: boolean;
  pmNotifyEnabled: boolean;
  liveNotifyEnabled: boolean;
  liveNotifyScope: 'followed' | 'watched' | 'all';
  followedUserIds: string[];
  flipPollIntervalSec: number;
  flipPollOnlyWhenPending: boolean;
  hasPendingFlips?: boolean;
  pendingFlipCount?: number;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  nimAppKey: string;
  nimAccount: string;
  nimToken: string;
  pocketToken: string;
  pocketDeviceId: string;
  pocketClientProfile: string;
  selfAccountId: string;
  selfUserId: string;
  watchedRooms: PushWatchedRoom[];
}

export interface PushRuntimeStatus {
  running: boolean;
  qchatConnected: boolean;
  nimConnected: boolean;
  qchatState?: string;
  qchatDetail?: string;
  nimState?: string;
  nimDetail?: string;
  globalFeedConnected?: boolean;
  globalFeedState?: string;
  globalFeedDetail?: string;
  lastFlipCheckAt: number;
  lastFlipError: string;
  pendingFlipCount: number;
  lastPmCheckAt?: number;
  lastPmError?: string;
  unreadPmCount?: number;
  lastLiveCheckAt?: number;
  lastLiveError?: string;
  ongoingLiveCount?: number;
  lastReviveAt?: number;
  keepAliveGuarded?: boolean;
  flipChannelImportance?: number;
  roomChannelImportance?: number;
  pmChannelImportance?: number;
  liveChannelImportance?: number;
  watchedRoomCount: number;
  enabled: boolean;
  stoppedByNotification?: boolean;
}

export type PushOemBrandKey =
  'xiaomi' | 'coloros' | 'vivo' | 'huawei' | 'honor' | 'samsung' | 'meizu' | 'generic';

export interface PushDiagnostics extends PushRuntimeStatus {
  manufacturer: string;
  brandLabel: string;
  brandKey?: PushOemBrandKey;
  sdkInt: number;
  notificationsEnabled: boolean;
  postNotificationsGranted: boolean;
  flipChannelImportance: number;
  roomChannelImportance: number;
  pmChannelImportance?: number;
  liveChannelImportance?: number;
  ignoringBatteryOptimizations: boolean;
  canScheduleExactAlarms?: boolean;
  miuiAutostartState?: 'allowed' | 'denied' | 'unknown';
  hasOemAutostartEntry: boolean;
  hasOemBatteryEntry: boolean;
  hasOemPowerDetailEntry?: boolean;
}

export interface PushFlipCheckResult {
  ok: boolean;
  checkedAt: number;
  pendingCount: number;
  error: string;
  skipped?: boolean;
  pmChecked?: boolean;
  unreadPmCount?: number;
  pmError?: string;
  liveChecked?: boolean;
  ongoingLiveCount?: number;
  liveError?: string;
}

export interface PushNavigationPayload {
  target: 'flip' | 'room' | 'pm' | 'live' | 'settings';
  memberId?: string;
  serverId?: string;
  channelId?: string;
  targetUserId?: string;
  targetName?: string;
  liveId?: string;
  liveTitle?: string;
  liveCover?: string;
}

export interface NativeGlobalFeedSpoolItem {
  uuid: string;
  serverId: string;
  channelId: string;
  ownerId: string;
  starName: string;
  msg: string;
  msgType: number;
  time: number;
}

interface PushNotifyNative {
  configureAndSync(configJson: string): Promise<PushRuntimeStatus>;
  stopService(): Promise<boolean>;
  stopServiceAndClear?(): Promise<boolean>;
  setForegroundContext(
    inForeground: boolean,
    routeName: string,
    memberId: string,
    serverId: string,
  ): void;
  setForegroundRoom?(memberId: string, ownerId: string, serverId: string, channelId: string): void;
  setForegroundLive?(liveId: string, memberId: string): void;
  setPendingFlipsState(hasPending: boolean, pendingCount: number): void;
  triggerFlipCheckNow(): Promise<PushFlipCheckResult>;
  getStatus(): Promise<PushRuntimeStatus>;
  getDiagnostics(): Promise<PushDiagnostics>;
  openNotificationSettings(channelId: string | null): Promise<boolean>;
  openOemAutostartSettings(): Promise<boolean>;
  openOemBatterySettings(): Promise<boolean>;
  openExactAlarmSettings?(): Promise<boolean>;
  openOemPowerDetailSettings?(): Promise<boolean>;
  sendTestNotification(): Promise<boolean>;
  consumePendingNavigation(): Promise<PushNavigationPayload | null>;
  drainGlobalFeedSpool?(): Promise<unknown[]>;
  setExcludeFromRecents?(excluded: boolean): Promise<boolean>;
  reconnectChannels?(): Promise<PushRuntimeStatus>;
}

const nativeMod: PushNotifyNative | undefined =
  Platform.OS === 'android'
    ? (NativeModules.PushNotify as PushNotifyNative | undefined)
    : undefined;

export const isPushNotifyAvailable = Platform.OS === 'android' && Boolean(nativeMod);

export const PUSH_EVENT_NAVIGATE = 'YayaPush:navigate';
export const PUSH_EVENT_STATUS = 'YayaPush:status';
export const PUSH_EVENT_GLOBAL_FEED_ITEM = 'YayaPushGlobalFeedItem';

function sanitizeGlobalFeedSpoolItem(raw: unknown): NativeGlobalFeedSpoolItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const channelId = String(obj.channelId ?? obj.targetId ?? '').trim();
  const serverId = String(obj.serverId ?? '').trim();
  const ownerId = String(obj.ownerId ?? obj.memberId ?? '').trim();
  const starName = String(obj.starName ?? '').trim();
  if (!channelId && !serverId && !ownerId && !starName) return null;
  const rawType = Number(obj.msgType ?? 0);
  const rawTime = Number(obj.time ?? 0);
  return {
    uuid: String(obj.uuid ?? '').trim(),
    serverId,
    channelId,
    ownerId,
    starName,
    msg: String(obj.msg ?? ''),
    msgType: Number.isFinite(rawType) ? rawType : 0,
    time: Number.isFinite(rawTime) && rawTime > 0 ? Math.floor(rawTime) : 0,
  };
}

export async function configureAndSyncPush(
  config: PushConfigPayload,
): Promise<PushRuntimeStatus | null> {
  if (!isPushNotifyAvailable || !nativeMod?.configureAndSync) return null;
  try {
    return await nativeMod.configureAndSync(JSON.stringify(config));
  } catch {
    return null;
  }
}

export async function stopPushService(): Promise<boolean> {
  if (!isPushNotifyAvailable || !nativeMod?.stopService) return false;
  try {
    return Boolean(await nativeMod.stopService());
  } catch {
    return false;
  }
}

export async function stopPushServiceAndClear(): Promise<boolean> {
  if (!isPushNotifyAvailable) return false;
  if (typeof nativeMod?.stopServiceAndClear === 'function') {
    try {
      return Boolean(await nativeMod.stopServiceAndClear());
    } catch {
      return false;
    }
  }
  return stopPushService();
}

export function setPushForegroundContext(
  inForeground: boolean,
  routeName: string,
  memberId = '',
  serverId = '',
): void {
  const fg = Boolean(inForeground);
  const route = String(routeName || '');
  const mid = String(memberId || '');
  const sid = String(serverId || '');
  if (Platform.OS === 'ios') {
    const iosReminder = NativeModules?.LocalReminder as
      | {
          setForegroundContext?: (
            inForeground: boolean,
            routeName: string,
            memberId: string,
            serverId: string,
          ) => void;
        }
      | undefined;
    try {
      iosReminder?.setForegroundContext?.(fg, route, mid, sid);
    } catch {}
    return;
  }
  if (!isPushNotifyAvailable || !nativeMod?.setForegroundContext) return;
  try {
    nativeMod.setForegroundContext(fg, route, mid, sid);
  } catch {}
}

export function setPushForegroundRoom(
  memberId = '',
  ownerId = '',
  serverId = '',
  channelId = '',
): void {
  if (!isPushNotifyAvailable || !nativeMod?.setForegroundRoom) return;
  try {
    nativeMod.setForegroundRoom(
      String(memberId || ''),
      String(ownerId || ''),
      String(serverId || ''),
      String(channelId || ''),
    );
  } catch {}
}

export function setPushForegroundLive(liveId = '', memberId = ''): void {
  if (!isPushNotifyAvailable || !nativeMod?.setForegroundLive) return;
  try {
    nativeMod.setForegroundLive(String(liveId || ''), String(memberId || ''));
  } catch {}
}

export function setPushPendingFlipsState(hasPending: boolean, pendingCount: number): void {
  if (!isPushNotifyAvailable || !nativeMod?.setPendingFlipsState) return;
  const count = Number.isFinite(pendingCount) && pendingCount > 0 ? Math.floor(pendingCount) : 0;
  try {
    nativeMod.setPendingFlipsState(Boolean(hasPending) && count > 0, count);
  } catch {}
}

export async function triggerFlipCheckNow(): Promise<PushFlipCheckResult> {
  if (!isPushNotifyAvailable || !nativeMod?.triggerFlipCheckNow) {
    return { ok: false, checkedAt: 0, pendingCount: 0, error: '当前平台或版本不支持' };
  }
  try {
    const res = await nativeMod.triggerFlipCheckNow();
    return {
      ok: Boolean(res?.ok),
      checkedAt: Number(res?.checkedAt) || 0,
      pendingCount: Number(res?.pendingCount) || 0,
      error: String(res?.error || ''),
      skipped: Boolean(res?.skipped),
      pmChecked: typeof res?.pmChecked === 'boolean' ? res.pmChecked : undefined,
      unreadPmCount:
        res?.unreadPmCount != null && Number.isFinite(Number(res.unreadPmCount))
          ? Math.max(0, Math.floor(Number(res.unreadPmCount)))
          : undefined,
      pmError: typeof res?.pmError === 'string' ? res.pmError : undefined,
      liveChecked: typeof res?.liveChecked === 'boolean' ? res.liveChecked : undefined,
      ongoingLiveCount:
        res?.ongoingLiveCount != null && Number.isFinite(Number(res.ongoingLiveCount))
          ? Math.max(0, Math.floor(Number(res.ongoingLiveCount)))
          : undefined,
      liveError: typeof res?.liveError === 'string' ? res.liveError : undefined,
    };
  } catch (err: any) {
    return {
      ok: false,
      checkedAt: Date.now(),
      pendingCount: 0,
      error: String(err?.message || err || '检查失败'),
    };
  }
}

export async function getPushStatus(): Promise<PushRuntimeStatus | null> {
  if (!isPushNotifyAvailable || !nativeMod?.getStatus) return null;
  try {
    return await nativeMod.getStatus();
  } catch {
    return null;
  }
}

export async function getPushDiagnostics(): Promise<PushDiagnostics | null> {
  if (!isPushNotifyAvailable || !nativeMod?.getDiagnostics) return null;
  try {
    return await nativeMod.getDiagnostics();
  } catch {
    return null;
  }
}

export async function reconnectPushChannels(): Promise<PushRuntimeStatus | null> {
  if (!isPushNotifyAvailable || !nativeMod?.reconnectChannels) return null;
  try {
    return await nativeMod.reconnectChannels();
  } catch {
    return null;
  }
}

export async function openPushNotificationSettings(channelId: string | null): Promise<boolean> {
  if (!isPushNotifyAvailable || !nativeMod?.openNotificationSettings) return false;
  try {
    return Boolean(await nativeMod.openNotificationSettings(channelId ?? null));
  } catch {
    return false;
  }
}

export async function openOemAutostartSettings(): Promise<boolean> {
  if (!isPushNotifyAvailable || !nativeMod?.openOemAutostartSettings) return false;
  try {
    return Boolean(await nativeMod.openOemAutostartSettings());
  } catch {
    return false;
  }
}

export async function openOemBatterySettings(): Promise<boolean> {
  if (!isPushNotifyAvailable || !nativeMod?.openOemBatterySettings) return false;
  try {
    return Boolean(await nativeMod.openOemBatterySettings());
  } catch {
    return false;
  }
}

export async function openExactAlarmSettings(): Promise<boolean> {
  if (!isPushNotifyAvailable || !nativeMod?.openExactAlarmSettings) return false;
  try {
    return Boolean(await nativeMod.openExactAlarmSettings());
  } catch {
    return false;
  }
}

export async function openOemPowerDetailSettings(): Promise<boolean> {
  if (!isPushNotifyAvailable || !nativeMod?.openOemPowerDetailSettings) return false;
  try {
    return Boolean(await nativeMod.openOemPowerDetailSettings());
  } catch {
    return false;
  }
}

export async function setExcludeFromRecents(excluded: boolean): Promise<boolean> {
  if (!isPushNotifyAvailable || !nativeMod?.setExcludeFromRecents) return false;
  try {
    return Boolean(await nativeMod.setExcludeFromRecents(Boolean(excluded)));
  } catch {
    return false;
  }
}

export async function sendTestPushNotification(): Promise<boolean> {
  if (!isPushNotifyAvailable || !nativeMod?.sendTestNotification) return false;
  try {
    return Boolean(await nativeMod.sendTestNotification());
  } catch {
    return false;
  }
}

function sanitizePushNavigationPayload(raw: any): PushNavigationPayload | null {
  if (!raw || typeof raw !== 'object' || !raw.target) return null;
  if (
    raw.target !== 'flip' &&
    raw.target !== 'room' &&
    raw.target !== 'pm' &&
    raw.target !== 'live' &&
    raw.target !== 'settings'
  ) {
    return null;
  }
  return {
    target: raw.target,
    memberId: raw.memberId ? String(raw.memberId) : undefined,
    serverId: raw.serverId ? String(raw.serverId) : undefined,
    channelId: raw.channelId ? String(raw.channelId) : undefined,
    targetUserId: raw.targetUserId ? String(raw.targetUserId) : undefined,
    targetName: raw.targetName ? String(raw.targetName) : undefined,
    liveId: raw.liveId ? String(raw.liveId) : undefined,
    liveTitle: raw.liveTitle ? String(raw.liveTitle) : undefined,
    liveCover: raw.liveCover ? String(raw.liveCover) : undefined,
  };
}

export async function consumePendingPushNavigation(): Promise<PushNavigationPayload | null> {
  if (!isPushNotifyAvailable || !nativeMod?.consumePendingNavigation) return null;
  try {
    const raw = await nativeMod.consumePendingNavigation();
    return sanitizePushNavigationPayload(raw);
  } catch {
    return null;
  }
}

export function onPushNavigate(listener: (payload: PushNavigationPayload) => void): () => void {
  if (!isPushNotifyAvailable) return () => {};
  const sub = DeviceEventEmitter.addListener(PUSH_EVENT_NAVIGATE, (raw: any) => {
    const payload = sanitizePushNavigationPayload(raw);
    if (!payload) return;
    listener(payload);
  });
  return () => sub.remove();
}

export function onPushStatus(listener: (status: PushRuntimeStatus) => void): () => void {
  if (!isPushNotifyAvailable) return () => {};
  const sub = DeviceEventEmitter.addListener(PUSH_EVENT_STATUS, (raw: any) => {
    if (!raw || typeof raw !== 'object') return;
    listener(raw as PushRuntimeStatus);
  });
  return () => sub.remove();
}

export async function drainGlobalFeedSpool(): Promise<NativeGlobalFeedSpoolItem[]> {
  if (!isPushNotifyAvailable || typeof nativeMod?.drainGlobalFeedSpool !== 'function') {
    return [];
  }
  try {
    const rawList = await nativeMod.drainGlobalFeedSpool();
    if (!Array.isArray(rawList) || !rawList.length) return [];
    const out: NativeGlobalFeedSpoolItem[] = [];
    for (const raw of rawList) {
      const sanitized = sanitizeGlobalFeedSpoolItem(raw);
      if (sanitized) out.push(sanitized);
    }
    return out;
  } catch {
    return [];
  }
}

export function onPushGlobalFeedItem(
  listener: (item: NativeGlobalFeedSpoolItem) => void,
): () => void {
  if (!isPushNotifyAvailable) return () => {};
  const sub = DeviceEventEmitter.addListener(PUSH_EVENT_GLOBAL_FEED_ITEM, (raw: unknown) => {
    const sanitized = sanitizeGlobalFeedSpoolItem(raw);
    if (!sanitized) return;
    listener(sanitized);
  });
  return () => sub.remove();
}
