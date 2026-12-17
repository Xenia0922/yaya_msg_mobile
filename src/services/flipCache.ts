import AsyncStorage from '@react-native-async-storage/async-storage';
import { dedupeFlips, FLIP_PAGE_SIZE } from '../utils/flipCacheMerge';
import { tokenHash } from '../utils/tokenHash';

const CACHE_PREFIX = 'yaya_flip_records_v1';
/** 本地翻牌快照有效期：7 天，过期后重新拉取，避免展示过旧的翻牌状态 */
export const FLIP_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface FlipCacheSnapshot {
  savedAt: number;
  hasMore: boolean;
  pageCount: number;
  items: any[];
}

function cacheKey(token: string): string {
  return `${CACHE_PREFIX}_${tokenHash(token)}`;
}

export async function readFlipCache(token: string): Promise<FlipCacheSnapshot | null> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return null;
  const key = cacheKey(trimmed);
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FlipCacheSnapshot>;
    if (!parsed || !Array.isArray(parsed.items)) return null;
    const savedAt = Number(parsed.savedAt) || 0;
    if (!savedAt || Date.now() - savedAt > FLIP_CACHE_TTL_MS) {
      // 过期快照主动清掉，避免反复读取
      void AsyncStorage.removeItem(key).catch(() => {});
      return null;
    }
    const items = dedupeFlips(parsed.items);
    if (!items.length) return null;
    const pageCount = Math.max(
      1,
      Number(parsed.pageCount) || Math.floor(items.length / FLIP_PAGE_SIZE) || 1,
    );
    return {
      savedAt,
      hasMore: Boolean(parsed.hasMore),
      pageCount,
      items,
    };
  } catch {
    return null;
  }
}

export const FLIP_CACHE_MAX_ITEMS = 1000;
export const FLIP_CACHE_MAX_BYTES = 750 * 1024;

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export async function writeFlipCache(
  token: string,
  payload: Omit<FlipCacheSnapshot, 'savedAt'>,
): Promise<void> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return;
  try {
    const deduped = dedupeFlips(payload.items);
    let kept =
      deduped.length > FLIP_CACHE_MAX_ITEMS ? deduped.slice(0, FLIP_CACHE_MAX_ITEMS) : deduped;

    const buildJson = (list: any[]) => {
      const truncated = list.length < deduped.length;
      const entry: FlipCacheSnapshot = {
        savedAt: Date.now(),
        hasMore: truncated ? true : Boolean(payload.hasMore),
        pageCount: truncated
          ? Math.max(1, Math.floor(list.length / FLIP_PAGE_SIZE) || (list.length > 0 ? 1 : 0))
          : Math.max(1, Number(payload.pageCount) || 1),
        items: list,
      };
      return JSON.stringify(entry);
    };

    let json = buildJson(kept);
    let jsonBytes = utf8ByteLength(json);
    while (kept.length > 0 && jsonBytes > FLIP_CACHE_MAX_BYTES) {
      const ratio = (FLIP_CACHE_MAX_BYTES / jsonBytes) * 0.9;
      let nextLen = Math.min(kept.length - 1, Math.floor(kept.length * ratio));
      if (nextLen >= FLIP_PAGE_SIZE) {
        nextLen = Math.floor(nextLen / FLIP_PAGE_SIZE) * FLIP_PAGE_SIZE;
      }
      if (nextLen <= 0) {
        kept = [];
        return;
      }
      kept = kept.slice(0, nextLen);
      json = buildJson(kept);
      jsonBytes = utf8ByteLength(json);
    }

    await AsyncStorage.setItem(cacheKey(trimmed), json);
  } catch {}
}

/** 清除指定 token 的翻牌快照（例如账号退出时主动清理） */
export async function clearFlipCache(token: string): Promise<void> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return;
  try {
    await AsyncStorage.removeItem(cacheKey(trimmed));
  } catch {}
}

/**
 * 清理其它账号遗留的翻牌快照，只保留 currentToken 对应的缓存。
 * currentToken 为空时（未登录/退出）删除全部翻牌快照。
 */
export async function pruneFlipCaches(currentToken: string): Promise<void> {
  const trimmed = String(currentToken || '').trim();
  const keepKey = trimmed ? cacheKey(trimmed) : '';
  try {
    const keys = await AsyncStorage.getAllKeys();
    const targets = keys.filter(
      (key): key is string =>
        typeof key === 'string' && key.startsWith(`${CACHE_PREFIX}_`) && key !== keepKey,
    );
    if (targets.length > 0) {
      await AsyncStorage.multiRemove(targets);
    }
  } catch {}
}
