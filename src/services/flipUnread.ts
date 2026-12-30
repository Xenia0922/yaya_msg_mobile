import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { pocketApi } from '../api/pocket48';
import { useSettingsStore, useUiStore } from '../store';
import { unwrapList } from '../utils/data';
import { toMs } from '../utils/format';
import { tokenHash } from '../utils/tokenHash';

export interface FlipSeenState {
  seenIds: string[];
  seededAt: number;
}

export interface FlipUnreadUpdateResult {
  unreadCount: number;
  nextState: FlipSeenState;
  seeded: boolean;
}

export const FLIP_UNREAD_POLL_INTERVAL_MS = 60000;
export const FLIP_UNREAD_SYNC_COOLDOWN_MS = 5000;
export const FLIP_UNREAD_MAX_SEEN_IDS = 200;

const FLIP_UNREAD_SYNC_TIMEOUT_MS = 10000;
const STORAGE_KEY_PREFIX = 'yaya_flip_unread_seen_v1:';

let stateEpoch = 0;
let cachedStateToken = '';
let cachedState: FlipSeenState | null = null;
let cachedStateLoaded = false;

let lastAnsweredIdsToken = '';
let lastAnsweredIds: string[] = [];

let inFlightSync: Promise<number | null> | null = null;
let inFlightToken = '';
let lastSyncAt = 0;
let lastSyncToken = '';

let persistChain: Promise<void> = Promise.resolve();

let activeGlobalHolders = 0;
let stopGlobalSyncImpl: (() => void) | null = null;

function storageKeyForToken(token: string): string {
  return `${STORAGE_KEY_PREFIX}${tokenHash(token)}`;
}

function getCurrentToken(): string {
  return String(useSettingsStore.getState().settings.p48Token ?? '').trim();
}

function isBadgeEnabled(): boolean {
  return useSettingsStore.getState().settings.yaya_pm_unread_badge !== false;
}

function isAppForeground(): boolean {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

function normalizeFlipId(value: unknown): string {
  if (value === undefined || value === null) return '';
  const clean = String(value).trim();
  if (!clean || clean === '0' || clean === 'null' || clean === 'undefined') return '';
  return clean;
}

function trimSeenIds(ids: Iterable<string>, max = FLIP_UNREAD_MAX_SEEN_IDS): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const clean = normalizeFlipId(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

function hasNonEmptyAnswerValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(
      (v) => v !== undefined && v !== null && String(v).trim().length > 0,
    );
  }
  return false;
}

export function extractFlipAnswerTimeMs(item: unknown): number {
  if (!item || typeof item !== 'object') return 0;
  const rec = item as Record<string, unknown>;
  for (const candidate of [rec.answerTime, rec.replyTime, rec.atime]) {
    const ms = toMs(candidate as number | string | null | undefined);
    if (ms > 0) return ms;
  }
  return 0;
}

export function extractAnsweredFlipId(item: unknown): string {
  if (!item || typeof item !== 'object') return '';
  const rec = item as Record<string, unknown>;
  for (const candidate of [rec.questionId, rec.id, rec.qid, rec.answerId]) {
    const clean = normalizeFlipId(candidate);
    if (clean) return clean;
  }
  return '';
}

export function isAnsweredFlip(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const rec = item as Record<string, unknown>;
  const statusNum = Number(rec.status);
  if (statusNum === 2) return true;
  if (statusNum === 3 || statusNum === 4) return false;
  if (hasNonEmptyAnswerValue(rec.answerContent) || hasNonEmptyAnswerValue(rec.answer)) {
    return true;
  }
  return extractFlipAnswerTimeMs(rec) > 0;
}

function extractAnsweredFlipIds(items: unknown): string[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!isAnsweredFlip(item)) continue;
    const id = extractAnsweredFlipId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function normalizeFlipList(res: unknown): unknown[] {
  return unwrapList(res, [
    'content.questions',
    'content.questionList',
    'content.list',
    'content.data',
    'data.questions',
    'data.questionList',
    'data.list',
    'questions',
    'list',
  ]);
}

function isValidFlipListResponse(res: unknown): boolean {
  if (!res || typeof res !== 'object') return false;
  const rec = res as Record<string, unknown>;
  if (rec.success === false) return false;
  if (rec.status !== undefined && rec.status !== null && Number(rec.status) !== 200) {
    return false;
  }
  return true;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    if (typeof (timer as any)?.unref === 'function') {
      (timer as any).unref();
    }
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

function enqueuePersist<T>(task: () => Promise<T>): Promise<T> {
  const next = persistChain.then(task, task);
  persistChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function loadSeenState(token: string, expectedEpoch: number): Promise<FlipSeenState | null> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return null;
  if (cachedStateLoaded && cachedStateToken === trimmed) {
    return cachedState;
  }
  let parsedState: FlipSeenState | null = null;
  try {
    const raw = await AsyncStorage.getItem(storageKeyForToken(trimmed));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FlipSeenState> | null;
      if (parsed && Array.isArray(parsed.seenIds)) {
        parsedState = {
          seenIds: trimSeenIds(parsed.seenIds, FLIP_UNREAD_MAX_SEEN_IDS),
          seededAt: Number(parsed.seededAt) || 0,
        };
      }
    }
  } catch {
    parsedState = null;
  }
  if (expectedEpoch === stateEpoch) {
    cachedStateToken = trimmed;
    cachedState = parsedState;
    cachedStateLoaded = true;
  }
  return parsedState;
}

async function saveSeenState(
  token: string,
  state: FlipSeenState,
  expectedEpoch: number,
): Promise<FlipSeenState> {
  const trimmed = String(token || '').trim();
  const normalized: FlipSeenState = {
    seenIds: trimSeenIds(state.seenIds, FLIP_UNREAD_MAX_SEEN_IDS),
    seededAt: Number(state.seededAt) || Date.now(),
  };
  if (expectedEpoch === stateEpoch) {
    cachedStateToken = trimmed;
    cachedState = normalized;
    cachedStateLoaded = true;
  }
  if (trimmed) {
    try {
      await AsyncStorage.setItem(storageKeyForToken(trimmed), JSON.stringify(normalized));
    } catch {}
  }
  return normalized;
}

export function computeFlipUnreadUpdate(
  items: unknown[],
  prevState: FlipSeenState | null,
  now = Date.now(),
): FlipUnreadUpdateResult {
  const answeredIds = extractAnsweredFlipIds(items);

  if (prevState === null) {
    return {
      unreadCount: 0,
      nextState: {
        seenIds: trimSeenIds(answeredIds, FLIP_UNREAD_MAX_SEEN_IDS),
        seededAt: now,
      },
      seeded: true,
    };
  }

  const boundedSeen = trimSeenIds(prevState.seenIds || [], FLIP_UNREAD_MAX_SEEN_IDS);
  const seenSet = new Set(boundedSeen);
  let unreadCount = 0;
  for (const id of answeredIds) {
    if (!seenSet.has(id)) {
      unreadCount += 1;
    }
  }

  return {
    unreadCount,
    nextState: {
      seenIds: boundedSeen,
      seededAt: Number(prevState.seededAt) || now,
    },
    seeded: false,
  };
}

export function resetFlipUnreadState(): void {
  stateEpoch += 1;
  cachedStateToken = '';
  cachedState = null;
  cachedStateLoaded = false;
  lastAnsweredIdsToken = '';
  lastAnsweredIds = [];
  inFlightSync = null;
  inFlightToken = '';
  lastSyncAt = 0;
  lastSyncToken = '';
}

const CONSUME_UNSEEN_WINDOW = 20;

export async function consumeUnseenFlipIds(token: string, items?: unknown[]): Promise<string[]> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return [];
  const epoch = stateEpoch;
  const topWindowItems = Array.isArray(items) ? items.slice(0, CONSUME_UNSEEN_WINDOW) : [];
  const itemAnsweredIds = extractAnsweredFlipIds(topWindowItems);
  const answerTimeById = new Map<string, number>();
  for (const item of topWindowItems) {
    if (!isAnsweredFlip(item)) continue;
    const id = extractAnsweredFlipId(item);
    if (!id) continue;
    const ansMs = extractFlipAnswerTimeMs(item);
    if (ansMs > 0) answerTimeById.set(id, ansMs);
  }

  const currentBefore = getCurrentToken();
  if (!currentBefore || currentBefore === trimmed) {
    useUiStore.getState().setFlipUnread(0);
  }

  return await enqueuePersist(async () => {
    const prevState = await loadSeenState(trimmed, epoch);
    const trackedIds = lastAnsweredIdsToken === trimmed ? lastAnsweredIds : [];
    const trackedSet = new Set(trackedIds);
    const candidateIds = trimSeenIds([...itemAnsweredIds, ...trackedIds], FLIP_UNREAD_MAX_SEEN_IDS);
    let unseenIds: string[] = [];
    if (prevState !== null) {
      const prevSeenSet = new Set(prevState.seenIds);
      const seededAt = Number(prevState.seededAt) || 0;
      unseenIds = candidateIds.filter((id) => {
        if (prevSeenSet.has(id)) return false;
        if (trackedSet.has(id)) return true;
        const ansMs = answerTimeById.get(id) || 0;
        // 避免历史上早于基线建档时间的旧翻牌被误标「新回复」
        if (ansMs > 0 && seededAt > 0 && ansMs < seededAt) return false;
        return true;
      });
    }
    const mergedSeenIds = trimSeenIds(
      [...candidateIds, ...(prevState?.seenIds ?? [])],
      FLIP_UNREAD_MAX_SEEN_IDS,
    );
    await saveSeenState(
      trimmed,
      {
        seenIds: mergedSeenIds,
        seededAt: prevState?.seededAt || Date.now(),
      },
      epoch,
    );
    const currentAfter = getCurrentToken();
    if (epoch === stateEpoch && (!currentAfter || currentAfter === trimmed)) {
      useUiStore.getState().setFlipUnread(0);
    }
    return epoch === stateEpoch ? unseenIds : [];
  });
}

export async function markFlipsSeen(token: string, items?: unknown[]): Promise<void> {
  await consumeUnseenFlipIds(token, items);
}

export async function markFlipQuestionsSeen(token: string, questionIds: string[]): Promise<void> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return;
  const incomingIds = trimSeenIds(
    Array.isArray(questionIds) ? questionIds : [],
    FLIP_UNREAD_MAX_SEEN_IDS,
  );
  if (incomingIds.length === 0) return;

  const epoch = stateEpoch;
  await enqueuePersist(async () => {
    const prevState = await loadSeenState(trimmed, epoch);
    if (epoch !== stateEpoch || prevState === null) return;
    const mergedSeenIds = trimSeenIds(
      [...incomingIds, ...(prevState.seenIds ?? [])],
      FLIP_UNREAD_MAX_SEEN_IDS,
    );
    const saved = await saveSeenState(
      trimmed,
      {
        seenIds: mergedSeenIds,
        seededAt: prevState.seededAt || Date.now(),
      },
      epoch,
    );
    if (epoch !== stateEpoch) return;

    const seenSet = new Set(saved.seenIds);
    const trackedIds = lastAnsweredIdsToken === trimmed ? lastAnsweredIds : [];
    let remaining = 0;
    for (const id of trackedIds) {
      if (!seenSet.has(id)) {
        remaining += 1;
      }
    }

    const currentToken = getCurrentToken();
    const enabled = isBadgeEnabled();
    if (remaining === 0) {
      if (!currentToken || currentToken === trimmed) {
        useUiStore.getState().setFlipUnread(0);
      }
    } else if (currentToken === trimmed && enabled) {
      useUiStore.getState().setFlipUnread(remaining);
    }
  });
}

export async function syncFlipUnreadNow(options?: {
  force?: boolean;
  tokenOverride?: string;
}): Promise<number | null> {
  const force = options?.force === true;
  const token = String(
    options?.tokenOverride ?? useSettingsStore.getState().settings.p48Token ?? '',
  ).trim();
  const enabled = isBadgeEnabled();

  if (!token || !enabled) {
    useUiStore.getState().setFlipUnread(0);
    return 0;
  }

  if (lastSyncToken && lastSyncToken !== token) {
    resetFlipUnreadState();
    useUiStore.getState().setFlipUnread(0);
  }

  if (inFlightSync && inFlightToken === token) {
    return inFlightSync;
  }

  if (!force && !isAppForeground()) {
    return null;
  }

  if (
    !force &&
    lastSyncToken === token &&
    lastSyncAt > 0 &&
    Date.now() - lastSyncAt < FLIP_UNREAD_SYNC_COOLDOWN_MS
  ) {
    return null;
  }

  const requestToken = token;
  const requestEpoch = stateEpoch;

  const runPromise = (async (): Promise<number | null> => {
    try {
      const res = await withTimeout(
        pocketApi.getFlipList(0, 20, '', 0),
        FLIP_UNREAD_SYNC_TIMEOUT_MS,
      );

      if (!isValidFlipListResponse(res)) {
        return null;
      }

      const items = normalizeFlipList(res);
      const answeredIds = extractAnsweredFlipIds(items);

      return await enqueuePersist(async () => {
        const latestToken = getCurrentToken();
        const latestEnabled = isBadgeEnabled();
        const tokenStillMatches =
          options?.tokenOverride !== undefined
            ? latestToken === '' || latestToken === requestToken
            : latestToken === requestToken;

        if (requestEpoch !== stateEpoch || !tokenStillMatches) {
          return null;
        }
        if (!latestEnabled) {
          useUiStore.getState().setFlipUnread(0);
          return 0;
        }

        const prevState = await loadSeenState(requestToken, requestEpoch);
        if (requestEpoch !== stateEpoch) return null;

        const update = computeFlipUnreadUpdate(items, prevState);
        lastAnsweredIdsToken = requestToken;
        lastAnsweredIds = answeredIds;
        lastSyncToken = requestToken;
        lastSyncAt = Date.now();

        if (update.seeded) {
          await saveSeenState(requestToken, update.nextState, requestEpoch);
        }

        const finalToken = getCurrentToken();
        const finalTokenMatches =
          options?.tokenOverride !== undefined
            ? finalToken === '' || finalToken === requestToken
            : finalToken === requestToken;
        if (requestEpoch !== stateEpoch || !finalTokenMatches) {
          return null;
        }
        if (!isBadgeEnabled()) {
          useUiStore.getState().setFlipUnread(0);
          return 0;
        }

        useUiStore.getState().setFlipUnread(update.unreadCount);
        return update.unreadCount;
      });
    } catch {
      return null;
    }
  })();

  inFlightSync = runPromise;
  inFlightToken = requestToken;
  try {
    return await runPromise;
  } finally {
    if (inFlightSync === runPromise) {
      inFlightSync = null;
      inFlightToken = '';
    }
  }
}

function mountGlobalFlipUnreadSync(): () => void {
  let alive = true;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let prevToken = getCurrentToken();
  let prevEnabled = isBadgeEnabled();

  const stopPolling = () => {
    if (!pollTimer) return;
    clearInterval(pollTimer);
    pollTimer = null;
  };

  const startPolling = () => {
    if (!alive || pollTimer || !isAppForeground()) return;
    if (!getCurrentToken() || !isBadgeEnabled()) return;
    pollTimer = setInterval(() => {
      if (!alive || !isAppForeground()) return;
      void syncFlipUnreadNow();
    }, FLIP_UNREAD_POLL_INTERVAL_MS);
    if (typeof (pollTimer as any)?.unref === 'function') {
      (pollTimer as any).unref();
    }
  };

  if (!prevToken || !prevEnabled) {
    useUiStore.getState().setFlipUnread(0);
  } else if (isAppForeground()) {
    void syncFlipUnreadNow({ force: true });
    startPolling();
  }

  const unsubSettings = useSettingsStore.subscribe((state) => {
    if (!alive) return;
    const nextToken = String(state.settings.p48Token ?? '').trim();
    const nextEnabled = state.settings.yaya_pm_unread_badge !== false;
    if (nextToken === prevToken && nextEnabled === prevEnabled) return;

    const tokenChanged = nextToken !== prevToken;
    prevToken = nextToken;
    prevEnabled = nextEnabled;

    if (tokenChanged) {
      resetFlipUnreadState();
      useUiStore.getState().setFlipUnread(0);
    }

    if (!nextToken || !nextEnabled) {
      stopPolling();
      useUiStore.getState().setFlipUnread(0);
      return;
    }

    if (isAppForeground()) {
      void syncFlipUnreadNow({ force: true });
      startPolling();
    }
  });

  const appStateSub = AppState.addEventListener('change', (nextState) => {
    if (!alive) return;
    if (nextState === 'active') {
      if (getCurrentToken() && isBadgeEnabled()) {
        void syncFlipUnreadNow();
        startPolling();
      }
    } else {
      stopPolling();
    }
  });

  return () => {
    if (!alive) return;
    alive = false;
    stopPolling();
    unsubSettings();
    appStateSub.remove();
  };
}

export function startGlobalFlipUnreadSync(): () => void {
  let released = false;
  activeGlobalHolders += 1;
  if (activeGlobalHolders === 1) {
    stopGlobalSyncImpl = mountGlobalFlipUnreadSync();
  }
  return () => {
    if (released) return;
    released = true;
    activeGlobalHolders = Math.max(0, activeGlobalHolders - 1);
    if (activeGlobalHolders === 0 && stopGlobalSyncImpl) {
      const stop = stopGlobalSyncImpl;
      stopGlobalSyncImpl = null;
      stop();
    }
  };
}
