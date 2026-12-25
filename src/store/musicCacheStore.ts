import { create } from 'zustand';
import {
  exoGetCachedMusicSnapshot,
  exoPrecacheTracks,
  exoRemoveCachedTrack,
  type MusicCacheSnapshot,
} from '../native/RadioExo';

let inflightRefresh: Promise<MusicCacheSnapshot> | null = null;
let lastRefreshAt = 0;

export function normalizeCachedUrlKey(raw: unknown): string {
  return String(raw || '').trim();
}

export interface MusicCacheState {
  fullyCachedUrls: string[];
  fullyCachedSet: Set<string>;
  partialUrls: string[];
  partialSet: Set<string>;
  usedBytes: number;
  limitMb: number;
  activeUrl: string;
  queuedCount: number;
  hydrated: boolean;
  revision: number;
  cacheRevision: number;
  applySnapshot: (snap: MusicCacheSnapshot) => void;
  refreshSnapshot: (force?: boolean) => Promise<MusicCacheSnapshot>;
  applyNativeCacheEvent: (payload: Record<string, unknown>) => void;
  cacheUrls: (
    urls: string[],
    headers?: Record<string, string>,
  ) => Promise<{ queued: number; skipped: number }>;
  removeCachedUrl: (url: string) => Promise<MusicCacheSnapshot>;
}

export const useMusicCacheStore = create<MusicCacheState>((set, get) => ({
  fullyCachedUrls: [],
  fullyCachedSet: new Set<string>(),
  partialUrls: [],
  partialSet: new Set<string>(),
  usedBytes: 0,
  limitMb: 300,
  activeUrl: '',
  queuedCount: 0,
  hydrated: false,
  revision: 0,
  cacheRevision: 0,

  applySnapshot: (snap: MusicCacheSnapshot) => {
    const fullList = (snap.fullyCachedUrls || []).map(normalizeCachedUrlKey).filter(Boolean);
    const partialList = (snap.partialUrls || []).map(normalizeCachedUrlKey).filter(Boolean);
    set((state) => ({
      fullyCachedUrls: fullList,
      fullyCachedSet: new Set(fullList),
      partialUrls: partialList,
      partialSet: new Set(partialList),
      usedBytes: Math.max(0, Number(snap.usedBytes) || 0),
      limitMb: Math.max(100, Number(snap.limitMb) || 300),
      activeUrl: normalizeCachedUrlKey(snap.activeUrl),
      queuedCount: Math.max(0, Math.floor(Number(snap.queuedCount) || 0)),
      hydrated: true,
      revision: state.revision + 1,
      cacheRevision: state.cacheRevision + 1,
    }));
  },

  refreshSnapshot: async (force = false) => {
    const now = Date.now();
    if (!force && get().hydrated && now - lastRefreshAt < 1500) {
      const s = get();
      return {
        usedBytes: s.usedBytes,
        limitMb: s.limitMb,
        fullyCachedUrls: s.fullyCachedUrls,
        partialUrls: s.partialUrls,
        activeUrl: s.activeUrl,
        queuedCount: s.queuedCount,
      };
    }
    if (inflightRefresh) return inflightRefresh;
    inflightRefresh = (async () => {
      try {
        const snap = await exoGetCachedMusicSnapshot();
        lastRefreshAt = Date.now();
        get().applySnapshot(snap);
        return snap;
      } finally {
        inflightRefresh = null;
      }
    })();
    return inflightRefresh;
  },

  applyNativeCacheEvent: (payload: Record<string, unknown>) => {
    const cleared = !!payload?.cleared;
    const removed = !!payload?.removed;
    const full = !!payload?.full;
    const url = normalizeCachedUrlKey(payload?.url);
    const activeUrl = normalizeCachedUrlKey(payload?.activeUrl);
    const usedBytes = Math.max(0, Number(payload?.usedBytes) || 0);
    const queuedCount = Math.max(0, Math.floor(Number(payload?.queuedCount) || 0));

    set((state) => {
      if (cleared) {
        return {
          fullyCachedUrls: [],
          fullyCachedSet: new Set<string>(),
          partialUrls: [],
          partialSet: new Set<string>(),
          usedBytes,
          activeUrl: '',
          queuedCount: 0,
          hydrated: true,
          revision: state.revision + 1,
          cacheRevision: state.cacheRevision + 1,
        };
      }

      const nextFull = new Set(state.fullyCachedSet);
      const nextPartial = new Set(state.partialSet);
      let membershipChanged = false;

      if (removed && url) {
        if (nextFull.delete(url)) membershipChanged = true;
        if (nextPartial.delete(url)) membershipChanged = true;
      } else if (full && url) {
        if (!nextFull.has(url)) {
          nextFull.add(url);
          membershipChanged = true;
        }
        if (nextPartial.delete(url)) membershipChanged = true;
      }

      return {
        ...(membershipChanged
          ? {
              fullyCachedUrls: Array.from(nextFull),
              fullyCachedSet: nextFull,
              partialUrls: Array.from(nextPartial),
              partialSet: nextPartial,
            }
          : null),
        usedBytes,
        activeUrl,
        queuedCount,
        hydrated: true,
        revision: membershipChanged ? state.revision + 1 : state.revision,
        cacheRevision: membershipChanged ? state.cacheRevision + 1 : state.cacheRevision,
      };
    });
  },

  cacheUrls: async (urls: string[], headers?: Record<string, string>) => {
    const res = await exoPrecacheTracks(urls, headers);
    void get().refreshSnapshot(true);
    return res;
  },

  removeCachedUrl: async (url: string) => {
    const snap = await exoRemoveCachedTrack(url);
    get().applySnapshot(snap);
    return snap;
  },
}));
