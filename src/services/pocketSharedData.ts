import pocketApi from '../api/pocket48';
import { unwrapList } from '../utils/data';
import { readFollowedIdsCache, writeFollowedIdsCache } from './followedIds';

const DEFAULT_FOLLOWED_TTL_MS = 15_000;
const DEFAULT_LIVE_TTL_MS = 10_000;

let sharedGeneration = 0;
let followedMutationSeq = 0;

let memToken = '';
let memFollowedIds = new Set<string>();
let memFollowedLoadedAt = 0;
let memFollowedNetworkFresh = false;
const followedInflight = new Map<string, Promise<string[]>>();
const followedListeners = new Set<(ids: Set<string>, token: string) => void>();

let liveCacheData: any = null;
let liveCacheAt = 0;
let liveInflight: Promise<any> | null = null;

function normToken(token?: string | null): string {
  return String(token || '').trim();
}

function ensureFollowedToken(token: string): void {
  if (token === memToken) return;
  memToken = token;
  memFollowedIds = new Set();
  memFollowedLoadedAt = 0;
  memFollowedNetworkFresh = false;
}

function emitFollowedIds(ids: Set<string>, token: string): void {
  const copy = new Set(ids);
  followedListeners.forEach((listener) => {
    try {
      listener(copy, token);
    } catch {}
  });
}

export function subscribeFollowedIds(
  listener: (ids: Set<string>, token: string) => void,
): () => void {
  followedListeners.add(listener);
  return () => {
    followedListeners.delete(listener);
  };
}

export function peekFollowedIdsShared(token?: string | null): Set<string> {
  const tk = normToken(token);
  if (!tk || tk !== memToken) return new Set();
  return new Set(memFollowedIds);
}

export async function hydrateFollowedIdsShared(
  token?: string | null,
): Promise<{ ids: string[]; cached: boolean }> {
  const tk = normToken(token);
  if (!tk) return { ids: [], cached: false };
  ensureFollowedToken(tk);
  if (memFollowedLoadedAt > 0 || memFollowedIds.size > 0) {
    return { ids: Array.from(memFollowedIds), cached: true };
  }
  const gen = sharedGeneration;
  const cached = await readFollowedIdsCache(tk);
  if (gen !== sharedGeneration || tk !== memToken) {
    return { ids: [], cached: false };
  }
  if (cached.cached && !memFollowedNetworkFresh && memFollowedLoadedAt === 0) {
    memFollowedIds = new Set(cached.ids);
    emitFollowedIds(memFollowedIds, tk);
  }
  return cached;
}

export async function fetchFollowedIdsShared(
  token?: string | null,
  opts?: { force?: boolean; ttlMs?: number },
): Promise<string[]> {
  const tk = normToken(token);
  if (!tk) return [];
  ensureFollowedToken(tk);
  const ttlMs = opts?.ttlMs ?? DEFAULT_FOLLOWED_TTL_MS;
  if (
    !opts?.force &&
    memFollowedNetworkFresh &&
    memFollowedLoadedAt > 0 &&
    Date.now() - memFollowedLoadedAt < ttlMs
  ) {
    return Array.from(memFollowedIds);
  }

  const inflight = followedInflight.get(tk);
  if (inflight) return inflight;

  const gen = sharedGeneration;
  const startSeq = followedMutationSeq;
  const task = pocketApi
    .getFollowedIds(tk)
    .then((res: any) => {
      const ids = unwrapList(res, ['content.data', 'content', 'data', 'list']).map(String);
      if (gen === sharedGeneration && tk === memToken && followedMutationSeq === startSeq) {
        memFollowedIds = new Set(ids);
        memFollowedLoadedAt = Date.now();
        memFollowedNetworkFresh = true;
        emitFollowedIds(memFollowedIds, tk);
        void writeFollowedIdsCache(tk, ids);
      }
      return ids;
    })
    .finally(() => {
      if (followedInflight.get(tk) === task) {
        followedInflight.delete(tk);
      }
    });

  followedInflight.set(tk, task);
  return task;
}

export function mutateFollowedIdShared(
  token: string | null | undefined,
  memberId: string,
  following: boolean,
): string[] {
  const tk = normToken(token);
  const id = String(memberId || '').trim();
  if (!tk || !id) return [];
  ensureFollowedToken(tk);
  followedMutationSeq += 1;
  const next = new Set(memFollowedIds);
  if (following) next.add(id);
  else next.delete(id);
  memFollowedIds = next;
  memFollowedLoadedAt = Date.now();
  const list = Array.from(next);
  void writeFollowedIdsCache(tk, list);
  emitFollowedIds(next, tk);
  return list;
}

export async function fetchLiveListShared(opts?: {
  force?: boolean;
  ttlMs?: number;
  debug?: boolean;
}): Promise<any> {
  const ttlMs = opts?.ttlMs ?? DEFAULT_LIVE_TTL_MS;
  if (!opts?.force && liveCacheData && Date.now() - liveCacheAt < ttlMs) {
    return liveCacheData;
  }
  if (liveInflight) return liveInflight;

  const gen = sharedGeneration;
  const task = Promise.allSettled([
    pocketApi.getLiveList({
      groupId: 0,
      liveType: 0,
      next: 0,
      record: false,
      debug: opts?.debug ?? false,
      size: 100,
    }),
    typeof pocketApi.getOngoingLiveInfo === 'function'
      ? pocketApi.getOngoingLiveInfo()
      : Promise.resolve(null),
  ])
    .then(([mainSettled, ongoingSettled]) => {
      if (mainSettled.status !== 'fulfilled') {
        throw mainSettled.reason;
      }
      const res: any = mainSettled.value;
      const shellNode = res?.content ?? res?.data ?? res;
      const shellList = shellNode?.liveList;

      if (ongoingSettled.status === 'fulfilled' && Array.isArray(shellList)) {
        const ongoingRoot =
          ongoingSettled.value?.content ?? ongoingSettled.value?.data ?? ongoingSettled.value;
        const ongoingInfos: any[] = Array.isArray(ongoingRoot?.liveInfos)
          ? ongoingRoot.liveInfos
          : Array.isArray(ongoingRoot)
            ? ongoingRoot
            : [];
        if (ongoingInfos.length > 0) {
          const existingIds = new Set(
            shellList.map((item: any) => String(item?.liveId ?? '')).filter(Boolean),
          );
          const ongoingById = new Map<string, any>();
          for (const info of ongoingInfos) {
            const lid = String(info?.liveId ?? '').trim();
            if (lid) ongoingById.set(lid, info);
          }
          for (const item of shellList) {
            const lid = String(item?.liveId ?? '').trim();
            const match = lid ? ongoingById.get(lid) : undefined;
            if (match && typeof item === 'object' && item !== null) {
              if (!item.title && match.title) item.title = match.title;
              if (!item.coverPath && match.coverPath) item.coverPath = match.coverPath;
              if (!item.liveMode && match.liveMode != null) item.liveMode = match.liveMode;
            }
          }
          for (const info of ongoingInfos) {
            const lid = String(info?.liveId ?? '').trim();
            if (!lid || existingIds.has(lid) || !info?.userInfo) continue;
            const nickname = String(
              info.userInfo.nickname || info.userInfo.userName || info.userInfo.nickName || '',
            ).trim();
            if (!nickname) continue;
            shellList.push({
              ...info,
              liveId: lid,
              title: String(info.title || ''),
              coverPath: String(info.coverPath || info.coverUrl || info.userInfo.avatar || ''),
              liveType: Number(info.liveType ?? 1) || 1,
              ctime: String(info.ctime || info.startTime || Date.now()),
              userInfo: {
                ...info.userInfo,
                nickname,
              },
            });
            existingIds.add(lid);
          }
        }
      }

      if (gen === sharedGeneration && Array.isArray(shellList)) {
        liveCacheData = res;
        liveCacheAt = Date.now();
      }
      return res;
    })
    .finally(() => {
      if (liveInflight === task) {
        liveInflight = null;
      }
    });

  liveInflight = task;
  return task;
}

export function resetSharedPocketData(): void {
  sharedGeneration += 1;
  followedMutationSeq += 1;
  memToken = '';
  memFollowedIds = new Set();
  memFollowedLoadedAt = 0;
  memFollowedNetworkFresh = false;
  followedInflight.clear();
  liveCacheData = null;
  liveCacheAt = 0;
  liveInflight = null;
  emitFollowedIds(new Set(), '');
}
