import * as FileSystem from 'expo-file-system/legacy';
import { USER_AGENT } from '../constants';
import { buildR2MusicRequestHeaders } from '../services/musicRemoteConfig';
import { isPocket48ImageHost, normalizeImageHost } from './imageThumb';

export function isR2MusicCoverHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'music.gnz.hk' ||
      host === 'gnz.hk' ||
      host.endsWith('.r2.dev') ||
      host.endsWith('.r2.cloudflarestorage.com')
    );
  } catch {
    return false;
  }
}

const coverDataCache = new Map<string, string>();
const inflightDownloads = new Map<string, Promise<string>>();
const failedCoverUntil = new Map<string, number>();
const diskR2FileNames = new Set<string>();

const COVER_CACHE_MAX = 300;
const R2_COVER_CACHE_MAX = 800;
const FAILED_COVER_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_CONCURRENT_R2_DOWNLOADS = 4;

let coverDirReady: Promise<boolean> | null = null;
let r2CoverDirReady: Promise<boolean> | null = null;
let r2IndexHydrated = false;
let r2IndexHydratePromise: Promise<void> | null = null;
let coverPrunePending = false;
let r2CoverPrunePending = false;

let activeR2Downloads = 0;
const pendingR2Queue: Array<() => void> = [];

function acquireR2Slot(): Promise<void> {
  if (activeR2Downloads < MAX_CONCURRENT_R2_DOWNLOADS) {
    activeR2Downloads += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    pendingR2Queue.push(() => {
      activeR2Downloads += 1;
      resolve();
    });
  });
}

function releaseR2Slot(): void {
  activeR2Downloads = Math.max(0, activeR2Downloads - 1);
  const next = pendingR2Queue.shift();
  if (next) next();
}

function coverDirPath(): string {
  return `${FileSystem.cacheDirectory || ''}cover/`;
}

function r2CoverDirPath(): string {
  return `${FileSystem.documentDirectory || FileSystem.cacheDirectory || ''}r2_covers/`;
}

function ensureCoverDir(): Promise<boolean> {
  if (!coverDirReady) {
    coverDirReady = (async () => {
      try {
        await FileSystem.makeDirectoryAsync(coverDirPath(), { intermediates: true });
        return true;
      } catch {
        return false;
      }
    })();
  }
  return coverDirReady;
}

function ensureR2CoverDir(): Promise<boolean> {
  if (!r2CoverDirReady) {
    r2CoverDirReady = (async () => {
      try {
        await FileSystem.makeDirectoryAsync(r2CoverDirPath(), { intermediates: true });
        return true;
      } catch {
        return false;
      }
    })();
  }
  return r2CoverDirReady;
}

export function hydrateR2CoverIndex(): Promise<void> {
  if (r2IndexHydrated) return Promise.resolve();
  if (r2IndexHydratePromise) return r2IndexHydratePromise;
  r2IndexHydratePromise = (async () => {
    try {
      await ensureR2CoverDir();
      const files = await FileSystem.readDirectoryAsync(r2CoverDirPath());
      for (const f of files) {
        if (f && !f.endsWith('.tmp')) {
          diskR2FileNames.add(f);
        }
      }
    } catch {
    } finally {
      r2IndexHydrated = true;
      r2IndexHydratePromise = null;
    }
  })();
  return r2IndexHydratePromise;
}

function coverFileNameFor(url: string, isR2: boolean): string {
  let h1 = 0;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    h1 = (h1 * 31 + c) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x01000193) >>> 0;
  }
  const ext = /\.png([?#]|$)/i.test(url) ? 'png' : 'jpg';
  return isR2
    ? `r2_${h1.toString(36)}_${h2.toString(36)}.${ext}`
    : `art_v2_${h1.toString(36)}.${ext}`;
}

function coverFileFor(url: string, isR2: boolean): { path: string; name: string } {
  const name = coverFileNameFor(url, isR2);
  const dir = isR2 ? r2CoverDirPath() : coverDirPath();
  return { path: `${dir}${name}`, name };
}

function recordMemoryCover(coverUrl: string, local: string): void {
  coverDataCache.delete(coverUrl);
  coverDataCache.set(coverUrl, local);
  if (coverDataCache.size > R2_COVER_CACHE_MAX) {
    const keys = Array.from(coverDataCache.keys());
    keys.slice(0, keys.length - R2_COVER_CACHE_MAX).forEach((k) => coverDataCache.delete(k));
  }
}

async function pruneCoverDir(isR2: boolean): Promise<void> {
  if (isR2) {
    if (r2CoverPrunePending) return;
    r2CoverPrunePending = true;
  } else {
    if (coverPrunePending) return;
    coverPrunePending = true;
  }
  try {
    const dir = isR2 ? r2CoverDirPath() : coverDirPath();
    const limit = isR2 ? R2_COVER_CACHE_MAX : COVER_CACHE_MAX;
    const files = await FileSystem.readDirectoryAsync(dir);
    if (files.length <= limit) return;
    const stats = await Promise.all(
      files.map(async (f) => {
        const p = `${dir}${f}`;
        try {
          const info: any = await FileSystem.getInfoAsync(p);
          return { f, p, t: info?.modificationTime ? Number(info.modificationTime) : 0 };
        } catch {
          return { f, p, t: 0 };
        }
      }),
    );
    stats.sort((a, b) => a.t - b.t);
    const excess = stats.slice(0, stats.length - limit);
    const evictedNames = new Set<string>();
    await Promise.all(
      excess.map(async (x) => {
        await FileSystem.deleteAsync(x.p, { idempotent: true });
        if (isR2) {
          diskR2FileNames.delete(x.f);
        }
        evictedNames.add(x.f);
      }),
    );
    if (evictedNames.size > 0) {
      for (const [key, val] of coverDataCache.entries()) {
        const slashIdx = val.lastIndexOf('/');
        const name = slashIdx >= 0 ? val.slice(slashIdx + 1) : val;
        if (evictedNames.has(name)) {
          coverDataCache.delete(key);
        }
      }
    }
  } catch {
  } finally {
    if (isR2) r2CoverPrunePending = false;
    else coverPrunePending = false;
  }
}

export function peekCoverFile(coverUrl: string): string {
  if (!coverUrl) return '';
  if (coverUrl.startsWith('file://') || coverUrl.startsWith('data:')) return coverUrl;
  const mem = coverDataCache.get(coverUrl);
  if (mem) return mem;
  if (isR2MusicCoverHost(coverUrl)) {
    const { path, name } = coverFileFor(coverUrl, true);
    if (diskR2FileNames.has(name)) {
      recordMemoryCover(coverUrl, path);
      return path;
    }
  }
  return '';
}

export async function fetchCoverToFile(coverUrl: string): Promise<string> {
  if (!coverUrl) return '';
  if (coverUrl.startsWith('file://') || coverUrl.startsWith('data:')) return coverUrl;
  const hit = peekCoverFile(coverUrl);
  if (hit) return hit;

  const isR2Music = isR2MusicCoverHost(coverUrl);
  const failUntil = failedCoverUntil.get(coverUrl) || 0;
  if (failUntil > Date.now()) {
    return isR2Music ? '' : coverUrl;
  }

  const existingPromise = inflightDownloads.get(coverUrl);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    let slotAcquired = false;
    try {
      if (isR2Music) {
        await ensureR2CoverDir();
      } else {
        await ensureCoverDir();
      }
      const { path: local, name } = coverFileFor(coverUrl, isR2Music);
      try {
        const existingInfo: any = await FileSystem.getInfoAsync(local);
        if (existingInfo?.exists && Number(existingInfo.size || 0) > 256) {
          if (isR2Music) diskR2FileNames.add(name);
          recordMemoryCover(coverUrl, local);
          return local;
        }
      } catch {}

      if (isR2Music) {
        await acquireR2Slot();
        slotAcquired = true;
        // Re-check after waiting in queue in case another caller completed or disk index loaded.
        const postWaitHit = peekCoverFile(coverUrl);
        if (postWaitHit) return postWaitHit;
      }

      const needsPocketRef =
        !isR2Music &&
        (isPocket48ImageHost(coverUrl) || /(?:^|\/\/)[^/]*snh48\.com\//i.test(coverUrl));
      const tmpLocal = `${local}.tmp`;
      const downloadOnce = async (headers?: Record<string, string>) => {
        const options = headers && Object.keys(headers).length ? { headers } : {};
        return Promise.race([
          FileSystem.downloadAsync(coverUrl, tmpLocal, options),
          new Promise((_, rej) => setTimeout(() => rej(new Error('cover timeout')), 7000)),
        ]);
      };
      const initialHeaders = isR2Music
        ? buildR2MusicRequestHeaders(USER_AGENT)
        : needsPocketRef
          ? { Referer: 'https://h5.48.cn/' }
          : undefined;
      let res: any = await downloadOnce(initialHeaders);
      if (res && res.status === 403 && needsPocketRef) {
        await FileSystem.deleteAsync(tmpLocal, { idempotent: true }).catch(() => {});
        res = await downloadOnce(undefined);
      }
      if (res && (res.status === 200 || res.status === undefined)) {
        const savedInfo: any = await FileSystem.getInfoAsync(tmpLocal).catch(() => null);
        if (savedInfo?.exists && Number(savedInfo.size || 0) > 256) {
          await FileSystem.deleteAsync(local, { idempotent: true }).catch(() => {});
          await FileSystem.moveAsync({ from: tmpLocal, to: local });
          failedCoverUntil.delete(coverUrl);
          if (isR2Music) diskR2FileNames.add(name);
          recordMemoryCover(coverUrl, local);
          void pruneCoverDir(isR2Music);
          return local;
        }
      }
      await FileSystem.deleteAsync(tmpLocal, { idempotent: true }).catch(() => {});
      failedCoverUntil.set(coverUrl, Date.now() + FAILED_COVER_COOLDOWN_MS);
    } catch {
      failedCoverUntil.set(coverUrl, Date.now() + FAILED_COVER_COOLDOWN_MS);
    } finally {
      if (slotAcquired) releaseR2Slot();
    }
    return isR2Music ? '' : coverUrl;
  })();

  inflightDownloads.set(coverUrl, task);
  try {
    return await task;
  } finally {
    inflightDownloads.delete(coverUrl);
  }
}

export function normalizeCoverUrl(raw: string): string {
  let cover = String(raw || '').trim();
  if (!cover) return '';
  if (!/^https?:\/\//i.test(cover)) {
    cover = `https://source.48.cn${cover.startsWith('/') ? cover : '/' + cover}`;
  }
  cover = normalizeImageHost(cover);
  if (/resize_\d+x\d+/i.test(cover)) {
    cover = cover.replace(/resize_\d+x\d+/i, 'resize_500x500');
  }
  return cover;
}
