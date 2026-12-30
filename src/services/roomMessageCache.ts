import * as FileSystem from 'expo-file-system/legacy';
import type { RoomMessageWire } from '../types';
import { tokenHash } from '../utils/tokenHash';
import {
  collectStableIds,
  extractRoomMessageTimeMs,
  planRoomCacheEviction,
  roomMessageStableKey,
  selectRoomCachePreviews,
  type RoomCacheEntryMeta,
} from '../utils/roomCacheLogic';

const ROOT_FOLDER = 'room_msg_cache';
const INDEX_FILE = 'index.json';
const MAX_MESSAGES_PER_ROOM = 400;
const PAYLOAD_CACHE_MAX = 12;
const INDEX_TOUCH_FLUSH_MS = 5_000;
// v2 起仅在经由无断层校验写入时才签发连续水位，旧版（含 v2.15 / v2.15.0.1）缓存首次进房自动触发一次干净重建自愈
const CONTIGUOUS_WATERMARK_VERSION = 2;

export type RoomCacheScope = 'idol' | 'all';

export interface CachedRoomPayload {
  channelId: string;
  scope: RoomCacheScope;
  memberId?: string;
  updatedAt: number;
  nextTime: number;
  hasMore: boolean;
  contiguousNewestMs?: number;
  contiguousVersion?: number;
  messages: RoomMessageWire[];
}

interface RoomCacheIndex {
  version: 1;
  entries: Record<string, RoomCacheEntryMeta>;
}

const accountChains = new Map<string, Promise<unknown>>();
const indexMemoryCache = new Map<string, RoomCacheIndex>();
const ensuredDirs = new Set<string>();
const payloadMemoryCache = new Map<string, CachedRoomPayload>();
const indexFlushTimers = new Map<string, ReturnType<typeof setTimeout>>();
const indexFlushDirs = new Map<string, string>();

function payloadMemKey(accountKey: string, cacheKey: string): string {
  return `${accountKey}\u0000${cacheKey}`;
}

function clonePayload(payload: CachedRoomPayload): CachedRoomPayload {
  return {
    ...payload,
    messages: payload.messages.slice(),
  };
}

function touchPayloadCache(accountKey: string, cacheKey: string, payload: CachedRoomPayload): void {
  const memKey = payloadMemKey(accountKey, cacheKey);
  if (payloadMemoryCache.has(memKey)) {
    payloadMemoryCache.delete(memKey);
  }
  payloadMemoryCache.set(memKey, payload);
  while (payloadMemoryCache.size > PAYLOAD_CACHE_MAX) {
    const oldest = payloadMemoryCache.keys().next().value;
    if (oldest === undefined) break;
    payloadMemoryCache.delete(oldest);
  }
}

function evictAccountPayloads(accountKey: string, cacheKey?: string): void {
  if (cacheKey) {
    payloadMemoryCache.delete(payloadMemKey(accountKey, cacheKey));
    return;
  }
  const prefix = `${accountKey}\u0000`;
  for (const key of Array.from(payloadMemoryCache.keys())) {
    if (key.startsWith(prefix)) {
      payloadMemoryCache.delete(key);
    }
  }
}

function cancelPendingIndexFlush(accountKey: string): void {
  const timer = indexFlushTimers.get(accountKey);
  if (timer) {
    clearTimeout(timer);
    indexFlushTimers.delete(accountKey);
  }
  indexFlushDirs.delete(accountKey);
}

function withAccountLock<T>(accountKey: string, task: () => Promise<T>): Promise<T> {
  const prev = accountChains.get(accountKey) || Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  accountChains.set(
    accountKey,
    next.catch(() => undefined),
  );
  return next;
}

function accountDirFor(token: string): { accountKey: string; dir: string } | null {
  const clean = String(token || '').trim();
  const base = FileSystem.documentDirectory;
  if (!clean || !base) return null;
  const key = tokenHash(clean);
  return {
    accountKey: key,
    dir: `${base}${ROOT_FOLDER}/${key}/`,
  };
}

function makeCacheKey(channelId: string, scope: RoomCacheScope): string {
  const safeCid = String(channelId || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_');
  return `${safeCid}_${scope}`;
}

function utf8Bytes(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

async function ensureDir(dir: string): Promise<void> {
  if (ensuredDirs.has(dir)) return;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  ensuredDirs.add(dir);
}

async function readIndex(accountKey: string, dir: string): Promise<RoomCacheIndex> {
  const cached = indexMemoryCache.get(accountKey);
  if (cached) return cached;
  try {
    const path = `${dir}${INDEX_FILE}`;
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) {
      const empty: RoomCacheIndex = { version: 1, entries: {} };
      indexMemoryCache.set(accountKey, empty);
      return empty;
    }
    const raw = await FileSystem.readAsStringAsync(path);
    const parsed = JSON.parse(raw) as Partial<RoomCacheIndex>;
    const idx: RoomCacheIndex =
      !parsed || typeof parsed.entries !== 'object' || !parsed.entries
        ? { version: 1, entries: {} }
        : { version: 1, entries: parsed.entries };
    indexMemoryCache.set(accountKey, idx);
    return idx;
  } catch {
    const fallback: RoomCacheIndex = { version: 1, entries: {} };
    indexMemoryCache.set(accountKey, fallback);
    return fallback;
  }
}

async function writeIndex(accountKey: string, dir: string, index: RoomCacheIndex): Promise<void> {
  cancelPendingIndexFlush(accountKey);
  indexMemoryCache.set(accountKey, index);
  await ensureDir(dir);
  await FileSystem.writeAsStringAsync(`${dir}${INDEX_FILE}`, JSON.stringify(index));
}

function scheduleIndexFlush(accountKey: string, dir: string): void {
  indexFlushDirs.set(accountKey, dir);
  if (indexFlushTimers.has(accountKey)) return;
  const timer = setTimeout(() => {
    indexFlushTimers.delete(accountKey);
    indexFlushDirs.delete(accountKey);
    void withAccountLock(accountKey, async () => {
      const current = indexMemoryCache.get(accountKey);
      if (current) {
        await writeIndex(accountKey, dir, current).catch(() => {});
      }
    });
  }, INDEX_TOUCH_FLUSH_MS);
  (timer as { unref?: () => void }).unref?.();
  indexFlushTimers.set(accountKey, timer);
}

export async function flushRoomCacheIndexes(): Promise<void> {
  const pending = Array.from(indexFlushTimers.keys());
  if (pending.length === 0) return;
  await Promise.all(
    pending.map((accountKey) => {
      const dir = indexFlushDirs.get(accountKey);
      cancelPendingIndexFlush(accountKey);
      if (!dir) return Promise.resolve();
      return withAccountLock(accountKey, async () => {
        const current = indexMemoryCache.get(accountKey);
        if (current) {
          await writeIndex(accountKey, dir, current).catch(() => {});
        }
      });
    }),
  );
}

export type RoomCacheMutatePayload = {
  memberId?: string;
  nextTime: number;
  hasMore: boolean;
  contiguousNewestMs?: number;
  messages: RoomMessageWire[];
  previewMsg?: RoomMessageWire | null;
  previewIsIdol?: boolean;
};

async function readCachedPayloadUnlocked(
  target: { accountKey: string; dir: string },
  channelId: string,
  scope: RoomCacheScope,
  touchIndex = true,
): Promise<CachedRoomPayload | null> {
  const cacheKey = makeCacheKey(channelId, scope);
  const memHit = payloadMemoryCache.get(payloadMemKey(target.accountKey, cacheKey));
  if (memHit) {
    touchPayloadCache(target.accountKey, cacheKey, memHit);
    if (touchIndex) {
      const idx = await readIndex(target.accountKey, target.dir);
      const entry = idx.entries[cacheKey];
      const now = Date.now();
      if (entry && now - (entry.lastAccessedAt || 0) >= 60_000) {
        entry.lastAccessedAt = now;
        scheduleIndexFlush(target.accountKey, target.dir);
      }
    }
    return clonePayload(memHit);
  }

  const filePath = `${target.dir}${cacheKey}.json`;
  const info = await FileSystem.getInfoAsync(filePath);
  if (!info.exists) return null;
  const raw = await FileSystem.readAsStringAsync(filePath);
  const parsed = JSON.parse(raw) as Partial<CachedRoomPayload>;
  if (!parsed || !Array.isArray(parsed.messages)) return null;

  const result: CachedRoomPayload = {
    channelId: String(parsed.channelId || channelId),
    scope,
    memberId: parsed.memberId ? String(parsed.memberId) : undefined,
    updatedAt: Number(parsed.updatedAt) || Date.now(),
    nextTime: Number(parsed.nextTime) || 0,
    hasMore: Boolean(parsed.hasMore),
    ...(Number(parsed.contiguousVersion) >= CONTIGUOUS_WATERMARK_VERSION &&
    Number(parsed.contiguousNewestMs) > 0
      ? {
          contiguousNewestMs: Number(parsed.contiguousNewestMs),
          contiguousVersion: Number(parsed.contiguousVersion),
        }
      : null),
    messages: parsed.messages.filter(Boolean) as RoomMessageWire[],
  };
  touchPayloadCache(target.accountKey, cacheKey, result);

  if (touchIndex) {
    const idx = await readIndex(target.accountKey, target.dir);
    const entry = idx.entries[cacheKey];
    const now = Date.now();
    if (entry && now - (entry.lastAccessedAt || 0) >= 60_000) {
      entry.lastAccessedAt = now;
      scheduleIndexFlush(target.accountKey, target.dir);
    }
  }

  return clonePayload(result);
}

async function writeCachedPayloadUnlocked(
  target: { accountKey: string; dir: string },
  channelId: string,
  scope: RoomCacheScope,
  payload: RoomCacheMutatePayload,
  limitBytes: number,
): Promise<void> {
  const cacheKey = makeCacheKey(channelId, scope);
  const clipped = Array.isArray(payload.messages)
    ? payload.messages.filter(Boolean).slice(0, MAX_MESSAGES_PER_ROOM)
    : [];

  await ensureDir(target.dir);
  const now = Date.now();
  const bodyObj: CachedRoomPayload = {
    channelId: String(channelId),
    scope,
    memberId: payload.memberId,
    updatedAt: now,
    nextTime: Number(payload.nextTime) || 0,
    hasMore: Boolean(payload.hasMore),
    ...(Number(payload.contiguousNewestMs) > 0
      ? {
          contiguousNewestMs: Number(payload.contiguousNewestMs),
          contiguousVersion: CONTIGUOUS_WATERMARK_VERSION,
        }
      : null),
    messages: clipped,
  };
  const json = JSON.stringify(bodyObj);
  const bytes = utf8Bytes(json);
  const filePath = `${target.dir}${cacheKey}.json`;
  await FileSystem.writeAsStringAsync(filePath, json);
  touchPayloadCache(target.accountKey, cacheKey, bodyObj);

  const index = await readIndex(target.accountKey, target.dir);
  const latestMsgTime = clipped.length ? extractRoomMessageTimeMs(clipped[0]) : 0;
  const preview =
    payload.previewMsg !== undefined
      ? payload.previewMsg
      : scope === 'idol'
        ? clipped[0] || null
        : null;
  const previewIsIdol =
    payload.previewIsIdol !== undefined
      ? payload.previewIsIdol
      : scope === 'idol' && Boolean(preview);

  index.entries[cacheKey] = {
    cacheKey,
    channelId: String(channelId),
    scope,
    memberId: payload.memberId,
    lastAccessedAt: now,
    updatedAt: now,
    messageCount: clipped.length,
    bytes,
    latestMsgTime,
    previewMsg: preview,
    previewIsIdol,
  };

  const toEvict = planRoomCacheEviction(Object.values(index.entries), limitBytes, cacheKey);
  for (const dropKey of toEvict) {
    delete index.entries[dropKey];
    evictAccountPayloads(target.accountKey, dropKey);
    await FileSystem.deleteAsync(`${target.dir}${dropKey}.json`, { idempotent: true }).catch(
      () => {},
    );
  }

  await writeIndex(target.accountKey, target.dir, index);
}

export async function readCachedRoomMessages(
  token: string,
  channelId: string,
  scope: RoomCacheScope,
): Promise<CachedRoomPayload | null> {
  const target = accountDirFor(token);
  if (!target || !channelId) return null;
  return withAccountLock(target.accountKey, async () => {
    try {
      return await readCachedPayloadUnlocked(target, channelId, scope, true);
    } catch {
      return null;
    }
  });
}

export async function writeCachedRoomMessages(
  token: string,
  channelId: string,
  scope: RoomCacheScope,
  payload: RoomCacheMutatePayload,
  limitMb: number,
): Promise<void> {
  const target = accountDirFor(token);
  if (!target || !channelId) return;

  const limitBytes = Math.max(0, Number(limitMb) || 0) * 1024 * 1024;
  if (limitBytes <= 0) return;

  await withAccountLock(target.accountKey, async () => {
    try {
      await writeCachedPayloadUnlocked(target, channelId, scope, payload, limitBytes);
    } catch {}
  });
}

export async function mutateCachedRoomMessages(
  token: string,
  channelId: string,
  scope: RoomCacheScope,
  limitMb: number,
  updater: (existing: CachedRoomPayload | null) => RoomCacheMutatePayload | null | undefined,
): Promise<void> {
  const target = accountDirFor(token);
  if (!target || !channelId) return;

  const limitBytes = Math.max(0, Number(limitMb) || 0) * 1024 * 1024;
  if (limitBytes <= 0) return;

  await withAccountLock(target.accountKey, async () => {
    try {
      const existing = await readCachedPayloadUnlocked(target, channelId, scope, false);
      const nextPayload = updater(existing);
      if (!nextPayload) return;
      await writeCachedPayloadUnlocked(target, channelId, scope, nextPayload, limitBytes);
    } catch {}
  });
}

export async function removeCachedRoomMessages(
  token: string,
  channelId: string,
  messageIds: string[],
  limitMb: number,
): Promise<void> {
  const target = accountDirFor(token);
  const ids = new Set(messageIds.map((id) => String(id || '').trim()).filter(Boolean));
  if (!target || !channelId || !ids.size || Number(limitMb) <= 0) return;

  const matches = (message: RoomMessageWire): boolean => {
    const key = roomMessageStableKey(message);
    if (key && ids.has(key)) return true;
    return collectStableIds(message).some((id) => ids.has(id));
  };

  for (const scope of ['idol', 'all'] as const) {
    await mutateCachedRoomMessages(token, channelId, scope, limitMb, (payload) => {
      if (!payload?.messages?.length) return null;
      const next = payload.messages.filter((message) => !matches(message));
      if (next.length === payload.messages.length) return null;
      return {
        memberId: payload.memberId,
        nextTime: payload.nextTime,
        hasMore: payload.hasMore,
        contiguousNewestMs: payload.contiguousNewestMs,
        messages: next,
      };
    });
  }
}

export async function readRoomCachePreviews(
  token: string,
): Promise<Record<string, RoomMessageWire>> {
  const target = accountDirFor(token);
  if (!target) return {};
  return withAccountLock(target.accountKey, async () => {
    const index = await readIndex(target.accountKey, target.dir);
    return selectRoomCachePreviews(Object.values(index.entries));
  });
}

export async function getRoomCacheStats(token: string): Promise<{
  totalBytes: number;
  roomCount: number;
  messageCount: number;
}> {
  const target = accountDirFor(token);
  if (!target) return { totalBytes: 0, roomCount: 0, messageCount: 0 };
  return withAccountLock(target.accountKey, async () => {
    const index = await readIndex(target.accountKey, target.dir);
    const channels = new Set<string>();
    let totalBytes = 0;
    let messageCount = 0;
    for (const entry of Object.values(index.entries)) {
      if (!entry) continue;
      channels.add(entry.channelId);
      totalBytes += Math.max(0, Number(entry.bytes) || 0);
      messageCount += Math.max(0, Number(entry.messageCount) || 0);
    }
    return { totalBytes, roomCount: channels.size, messageCount };
  });
}

export async function pruneRoomCache(token: string, limitMb: number): Promise<void> {
  const target = accountDirFor(token);
  if (!target) return;
  const limitBytes = Math.max(0, Number(limitMb) || 0) * 1024 * 1024;
  await withAccountLock(target.accountKey, async () => {
    try {
      const index = await readIndex(target.accountKey, target.dir);
      const toEvict = planRoomCacheEviction(Object.values(index.entries), limitBytes);
      if (toEvict.length === 0) return;
      for (const dropKey of toEvict) {
        delete index.entries[dropKey];
        evictAccountPayloads(target.accountKey, dropKey);
        await FileSystem.deleteAsync(`${target.dir}${dropKey}.json`, { idempotent: true }).catch(
          () => {},
        );
      }
      await writeIndex(target.accountKey, target.dir, index);
    } catch {}
  });
}

export async function clearRoomCache(token: string, channelId?: string): Promise<void> {
  const target = accountDirFor(token);
  if (!target) return;
  await withAccountLock(target.accountKey, async () => {
    try {
      if (!channelId) {
        cancelPendingIndexFlush(target.accountKey);
        indexMemoryCache.delete(target.accountKey);
        evictAccountPayloads(target.accountKey);
        ensuredDirs.delete(target.dir);
        await FileSystem.deleteAsync(target.dir, { idempotent: true }).catch(() => {});
        return;
      }
      const index = await readIndex(target.accountKey, target.dir);
      const cleanCid = String(channelId).trim();
      let dirty = false;
      for (const [k, v] of Object.entries(index.entries)) {
        if (v?.channelId === cleanCid) {
          delete index.entries[k];
          evictAccountPayloads(target.accountKey, k);
          await FileSystem.deleteAsync(`${target.dir}${k}.json`, { idempotent: true }).catch(
            () => {},
          );
          dirty = true;
        }
      }
      if (dirty) {
        await writeIndex(target.accountKey, target.dir, index);
      }
    } catch {}
  });
}
