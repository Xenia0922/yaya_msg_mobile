import AsyncStorage from '@react-native-async-storage/async-storage';
import { Member } from '../types';
import type { FlipRecentTargetEntry } from '../utils/flipCacheMerge';
import { tokenHash } from '../utils/tokenHash';

const RECENT_TARGETS_PREFIX = 'yaya_flip_recent_targets_v1';
const MAX_RECENT_TARGETS = 24;

const memByToken = new Map<string, FlipRecentTargetEntry[]>();

function storageKey(token: string): string {
  return `${RECENT_TARGETS_PREFIX}_${tokenHash(token)}`;
}

function normalizeEntry(raw: any): FlipRecentTargetEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const memberId = String(raw.memberId ?? '').trim();
  const userId = String(raw.userId ?? '').trim();
  const name = String(raw.name ?? '').trim();
  const sentAt = Number(raw.sentAt) || 0;
  if (!memberId && !userId && !name) return null;
  return {
    memberId: memberId || userId,
    sentAt,
    ...(userId ? { userId } : {}),
    ...(name ? { name } : {}),
  };
}

function upsertEntries(
  list: FlipRecentTargetEntry[],
  incoming: FlipRecentTargetEntry,
): FlipRecentTargetEntry[] {
  const keys = new Set(
    [incoming.memberId, incoming.userId].map((v) => String(v || '').trim()).filter(Boolean),
  );
  const filtered = list.filter((item) => {
    const existingKeys = [item.memberId, item.userId]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    if (existingKeys.some((k) => keys.has(k))) return false;
    if (!keys.size && incoming.name && item.name === incoming.name) return false;
    return true;
  });
  return [incoming, ...filtered]
    .sort((a, b) => (Number(b.sentAt) || 0) - (Number(a.sentAt) || 0))
    .slice(0, MAX_RECENT_TARGETS);
}

export function peekFlipRecentTargets(token?: string | null): FlipRecentTargetEntry[] {
  const trimmed = String(token || '').trim();
  if (!trimmed) return [];
  return memByToken.get(trimmed) || [];
}

export async function readFlipRecentTargets(
  token?: string | null,
): Promise<FlipRecentTargetEntry[]> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return [];
  const inMem = memByToken.get(trimmed);
  try {
    const raw = await AsyncStorage.getItem(storageKey(trimmed));
    if (!raw) return inMem || [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return inMem || [];
    let normalized = parsed.map(normalizeEntry).filter(Boolean) as FlipRecentTargetEntry[];
    // 保留内存中更新但尚未完成异步落盘的发送记录
    if (inMem && inMem.length > 0) {
      for (const m of inMem) {
        normalized = upsertEntries(normalized, m);
      }
    }
    memByToken.set(trimmed, normalized);
    return normalized;
  } catch {
    return inMem || [];
  }
}

export async function recordFlipRecentTarget(
  token: string | null | undefined,
  member: Pick<Member, 'id' | 'ownerName'> & { userId?: string; memberId?: string },
  sentAt = Date.now(),
): Promise<FlipRecentTargetEntry[]> {
  const trimmed = String(token || '').trim();
  if (!trimmed || !member) return [];
  const entry = normalizeEntry({
    memberId: member.id || member.memberId || member.userId || '',
    userId: member.userId || member.memberId || '',
    name: member.ownerName || '',
    sentAt,
  });
  if (!entry) return peekFlipRecentTargets(trimmed);

  const immediate = upsertEntries(memByToken.get(trimmed) || [], entry);
  memByToken.set(trimmed, immediate);

  try {
    const stored = await readFlipRecentTargets(trimmed);
    const merged = upsertEntries(stored, entry);
    memByToken.set(trimmed, merged);
    await AsyncStorage.setItem(storageKey(trimmed), JSON.stringify(merged));
    return merged;
  } catch {
    return immediate;
  }
}

export async function clearFlipRecentTargets(token?: string | null): Promise<void> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return;
  memByToken.delete(trimmed);
  try {
    await AsyncStorage.removeItem(storageKey(trimmed));
  } catch {}
}

export async function pruneFlipRecentTargets(currentToken?: string | null): Promise<void> {
  const trimmed = String(currentToken || '').trim();
  const keepKey = trimmed ? storageKey(trimmed) : '';
  for (const key of memByToken.keys()) {
    if (key !== trimmed) memByToken.delete(key);
  }
  try {
    const keys = await AsyncStorage.getAllKeys();
    const targets = keys.filter(
      (key): key is string =>
        typeof key === 'string' && key.startsWith(`${RECENT_TARGETS_PREFIX}_`) && key !== keepKey,
    );
    if (targets.length > 0) {
      await AsyncStorage.multiRemove(targets);
    }
  } catch {}
}
