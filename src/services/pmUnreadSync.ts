import { AppState, Platform } from 'react-native';
import { pocketApi } from '../api/pocket48';
import { onPushStatus } from '../native/PushNotify';
import { useSettingsStore, useUiStore } from '../store';
import { resolvePrivateUnreadCount } from '../utils/privateUnread';

export const PM_UNREAD_POLL_INTERVAL_MS = 45000;
export const PM_UNREAD_FOCUS_COOLDOWN_MS = 3000;

const PM_UNREAD_SYNC_TIMEOUT_MS = 10000;
const PM_UNREAD_RETRY_DELAY_MS = 4000;
const PM_UNREAD_MAX_RETRIES = 2;

let activeToken = '';
let lastSyncedAt = 0;
let retryCount = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightPromise: Promise<number | null> | null = null;
let inFlightToken = '';
let syncEpoch = 0;
let syncSeq = 0;
let activeGlobalTeardown: (() => void) | null = null;

function getCurrentToken(): string {
  return String(useSettingsStore.getState().settings.p48Token ?? '').trim();
}

function isPmUnreadBadgeEnabled(): boolean {
  return useSettingsStore.getState().settings.yaya_pm_unread_badge !== false;
}

function isAppForeground(): boolean {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

function clearRetryTimer(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function resetPmUnreadSyncState(): void {
  syncEpoch += 1;
  syncSeq += 1;
  activeToken = '';
  lastSyncedAt = 0;
  retryCount = 0;
  inFlightPromise = null;
  inFlightToken = '';
  clearRetryTimer();
}

export async function syncPmUnreadNow(options?: {
  force?: boolean;
  tokenOverride?: string;
}): Promise<number | null> {
  const force = options?.force === true;
  const token = String(
    options?.tokenOverride ?? useSettingsStore.getState().settings.p48Token ?? '',
  ).trim();
  const enabled = isPmUnreadBadgeEnabled();

  if (!token || !enabled) {
    resetPmUnreadSyncState();
    useUiStore.getState().setPmUnread(0);
    return 0;
  }

  if (activeToken && activeToken !== token) {
    resetPmUnreadSyncState();
    useUiStore.getState().setPmUnread(0);
  }
  activeToken = token;

  if (!force && inFlightPromise && inFlightToken === token) {
    return inFlightPromise;
  }

  if (!force && !isAppForeground()) {
    return null;
  }

  if (!force && lastSyncedAt > 0 && Date.now() - lastSyncedAt < PM_UNREAD_FOCUS_COOLDOWN_MS) {
    return null;
  }

  const requestToken = token;
  const requestEpoch = syncEpoch;
  const requestSeq = ++syncSeq;

  const runPromise = (async (): Promise<number | null> => {
    try {
      const settled = await withTimeout(
        Promise.allSettled([
          pocketApi.getPrivateMessageList(0, 20),
          pocketApi.getUnreadMessageCount(),
        ]),
        PM_UNREAD_SYNC_TIMEOUT_MS,
      );

      const latestToken = getCurrentToken();
      const latestEnabled = isPmUnreadBadgeEnabled();
      const tokenStillMatches =
        options?.tokenOverride !== undefined
          ? latestToken === '' || latestToken === requestToken
          : latestToken === requestToken;

      if (
        requestEpoch !== syncEpoch ||
        requestSeq !== syncSeq ||
        activeToken !== requestToken ||
        !latestEnabled ||
        !tokenStillMatches
      ) {
        return null;
      }

      const nextUnread = settled
        ? resolvePrivateUnreadCount(
            settled[0].status === 'fulfilled' ? settled[0].value : null,
            settled[1].status === 'fulfilled' ? settled[1].value : null,
          )
        : null;

      if (nextUnread !== null) {
        clearRetryTimer();
        retryCount = 0;
        lastSyncedAt = Date.now();
        useUiStore.getState().setPmUnread(nextUnread);
        return nextUnread;
      }

      if (
        retryCount < PM_UNREAD_MAX_RETRIES &&
        !retryTimer &&
        isAppForeground() &&
        requestEpoch === syncEpoch &&
        requestSeq === syncSeq &&
        activeToken === requestToken
      ) {
        retryCount += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (
            requestEpoch !== syncEpoch ||
            requestSeq !== syncSeq ||
            activeToken !== requestToken ||
            !isAppForeground() ||
            !isPmUnreadBadgeEnabled()
          ) {
            return;
          }
          void syncPmUnreadNow({ force: true, tokenOverride: options?.tokenOverride });
        }, PM_UNREAD_RETRY_DELAY_MS);
      }

      return null;
    } catch {
      return null;
    }
  })();

  inFlightPromise = runPromise;
  inFlightToken = requestToken;
  try {
    return await runPromise;
  } finally {
    if (inFlightPromise === runPromise) {
      inFlightPromise = null;
      inFlightToken = '';
    }
  }
}

export function startGlobalPmUnreadSync(): () => void {
  if (activeGlobalTeardown) {
    activeGlobalTeardown();
  }

  let alive = true;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let prevToken = getCurrentToken();
  let prevEnabled = isPmUnreadBadgeEnabled();

  const stopPolling = () => {
    if (!pollTimer) return;
    clearInterval(pollTimer);
    pollTimer = null;
  };

  const startPolling = () => {
    if (!alive || pollTimer || !isAppForeground()) return;
    if (!getCurrentToken() || !isPmUnreadBadgeEnabled()) return;
    pollTimer = setInterval(() => {
      if (!alive || !isAppForeground()) return;
      void syncPmUnreadNow();
    }, PM_UNREAD_POLL_INTERVAL_MS);
  };

  if (!prevToken || !prevEnabled) {
    resetPmUnreadSyncState();
    useUiStore.getState().setPmUnread(0);
  } else if (isAppForeground()) {
    void syncPmUnreadNow({ force: true });
    startPolling();
  }

  const unsubSettings = useSettingsStore.subscribe((state) => {
    if (!alive) return;
    const nextToken = String(state.settings.p48Token ?? '').trim();
    const nextEnabled = state.settings.yaya_pm_unread_badge !== false;
    if (nextToken === prevToken && nextEnabled === prevEnabled) return;
    prevToken = nextToken;
    prevEnabled = nextEnabled;

    if (!nextToken || !nextEnabled) {
      stopPolling();
      resetPmUnreadSyncState();
      useUiStore.getState().setPmUnread(0);
      return;
    }

    resetPmUnreadSyncState();
    useUiStore.getState().setPmUnread(0);
    if (isAppForeground()) {
      void syncPmUnreadNow({ force: true });
      startPolling();
    }
  });

  const appStateSub = AppState.addEventListener('change', (nextState) => {
    if (!alive) return;
    if (nextState === 'active') {
      if (getCurrentToken() && isPmUnreadBadgeEnabled()) {
        void syncPmUnreadNow();
        startPolling();
      }
    } else {
      stopPolling();
      clearRetryTimer();
    }
  });

  const unsubPush =
    Platform.OS === 'android'
      ? onPushStatus((status) => {
          if (!alive) return;
          if (!getCurrentToken() || !isPmUnreadBadgeEnabled()) return;
          const rawUnread = status?.unreadPmCount;
          if (typeof rawUnread !== 'number' || !Number.isFinite(rawUnread)) return;
          const normalized = rawUnread > 0 ? Math.floor(rawUnread) : 0;
          const currentPmUnread = useUiStore.getState().pmUnread;
          if (normalized > currentPmUnread) {
            useUiStore.getState().setPmUnread(normalized);
            if (isAppForeground()) {
              void syncPmUnreadNow();
            }
          }
        })
      : () => {};

  const teardown = () => {
    if (!alive) return;
    alive = false;
    stopPolling();
    clearRetryTimer();
    unsubSettings();
    appStateSub.remove();
    unsubPush();
    if (activeGlobalTeardown === teardown) {
      activeGlobalTeardown = null;
    }
  };

  activeGlobalTeardown = teardown;
  return teardown;
}
