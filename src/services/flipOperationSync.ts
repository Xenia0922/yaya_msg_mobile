import AsyncStorage from '@react-native-async-storage/async-storage';
import { removeFlipRecordById } from '../utils/flipCacheMerge';
import {
  normalizeFlipQuestionCompareText,
  type SyncedFlipEntry,
  upsertSyncedFlipEntry,
} from '../utils/flipPmSync';
import { tokenHash } from '../utils/tokenHash';
import { clearFlipCache, readFlipCache, writeFlipCache } from './flipCache';

const SYNC_PREFIX = 'yaya_flip_op_sync_v1';

const memByToken = new Map<string, SyncedFlipEntry[]>();
const listenersByTokenHash = new Map<string, Set<(entries: SyncedFlipEntry[]) => void>>();

function storageKey(token: string): string {
  return `${SYNC_PREFIX}_${tokenHash(token)}`;
}

function normalizeStoredEntry(raw: any): SyncedFlipEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const state =
    raw.state === 'deleted' ? 'deleted' : raw.state === 'withdrawn' ? 'withdrawn' : null;
  if (!state) return null;
  const questionId = String(raw.questionId || '').trim();
  const memberId = String(raw.memberId || '').trim();
  const questionText = normalizeFlipQuestionCompareText(raw.questionText);
  const qtimeMs = Number(raw.qtimeMs) || 0;
  const msgId = String(raw.msgId || '').trim();
  const updatedAt = Number(raw.updatedAt) || 0;
  if (!questionId && !msgId && !(questionText && qtimeMs > 0)) return null;
  return {
    questionId,
    memberId,
    questionText,
    qtimeMs,
    ...(msgId ? { msgId } : {}),
    state,
    updatedAt: updatedAt || Date.now(),
  };
}

function notifyListeners(token: string, entries: SyncedFlipEntry[]) {
  const hash = tokenHash(token);
  const set = listenersByTokenHash.get(hash);
  if (!set) return;
  for (const listener of Array.from(set)) {
    try {
      listener(entries);
    } catch {}
  }
}

export function peekFlipSyncEntries(token?: string | null): SyncedFlipEntry[] {
  const trimmed = String(token || '').trim();
  if (!trimmed) return [];
  return memByToken.get(trimmed) || [];
}

export function subscribeFlipSync(
  token: string | null | undefined,
  listener: (entries: SyncedFlipEntry[]) => void,
): () => void {
  const trimmed = String(token || '').trim();
  if (!trimmed) return () => {};
  const hash = tokenHash(trimmed);
  let set = listenersByTokenHash.get(hash);
  if (!set) {
    set = new Set();
    listenersByTokenHash.set(hash, set);
  }
  set.add(listener);
  return () => {
    const cur = listenersByTokenHash.get(hash);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) listenersByTokenHash.delete(hash);
  };
}

export async function readFlipSyncEntries(token?: string | null): Promise<SyncedFlipEntry[]> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return [];
  const inMem = memByToken.get(trimmed);
  try {
    const raw = await AsyncStorage.getItem(storageKey(trimmed));
    if (!raw) return inMem || [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return inMem || [];
    let normalized = parsed.map(normalizeStoredEntry).filter(Boolean) as SyncedFlipEntry[];
    if (inMem && inMem.length > 0) {
      for (const entry of inMem) {
        normalized = upsertSyncedFlipEntry(normalized, entry);
      }
    }
    memByToken.set(trimmed, normalized);
    return normalized;
  } catch {
    return inMem || [];
  }
}

async function applyFlipCacheRemoval(token: string, questionId: string): Promise<void> {
  if (!questionId) return;
  try {
    const snap = await readFlipCache(token);
    if (!snap || !snap.items.length) return;
    const next = removeFlipRecordById(snap.items, questionId);
    if (next === snap.items) return;
    if (next.length > 0) {
      await writeFlipCache(token, {
        items: next,
        hasMore: snap.hasMore,
        pageCount: snap.pageCount,
      });
    } else {
      await clearFlipCache(token);
    }
  } catch {}
}

export async function recordSyncedFlipOperation(params: {
  token: string | null | undefined;
  state: 'withdrawn' | 'deleted';
  questionId?: string;
  memberId?: string;
  questionText?: string;
  qtimeMs?: number;
  msgId?: string;
  syncFlipCache?: boolean;
}): Promise<SyncedFlipEntry[]> {
  const trimmed = String(params.token || '').trim();
  if (!trimmed) return [];

  const payload = {
    questionId: String(params.questionId || '').trim(),
    memberId: String(params.memberId || '').trim(),
    questionText: normalizeFlipQuestionCompareText(params.questionText),
    qtimeMs: Number(params.qtimeMs) || 0,
    ...(params.msgId ? { msgId: String(params.msgId).trim() } : {}),
    state: params.state,
    updatedAt: Date.now(),
  };

  const immediate = upsertSyncedFlipEntry(memByToken.get(trimmed) || [], payload);
  memByToken.set(trimmed, immediate);
  notifyListeners(trimmed, immediate);

  if (params.syncFlipCache !== false && payload.questionId) {
    void applyFlipCacheRemoval(trimmed, payload.questionId);
  }

  try {
    const stored = await readFlipSyncEntries(trimmed);
    const merged = upsertSyncedFlipEntry(stored, payload);
    memByToken.set(trimmed, merged);
    await AsyncStorage.setItem(storageKey(trimmed), JSON.stringify(merged));
    notifyListeners(trimmed, merged);
    return merged;
  } catch {
    return immediate;
  }
}

export async function clearFlipSyncEntries(token?: string | null): Promise<void> {
  const trimmed = String(token || '').trim();
  if (!trimmed) return;
  memByToken.delete(trimmed);
  notifyListeners(trimmed, []);
  try {
    await AsyncStorage.removeItem(storageKey(trimmed));
  } catch {}
}

export async function pruneFlipSyncEntries(currentToken?: string | null): Promise<void> {
  const trimmed = String(currentToken || '').trim();
  const keepKey = trimmed ? storageKey(trimmed) : '';
  for (const key of Array.from(memByToken.keys())) {
    if (!trimmed || key !== trimmed) {
      memByToken.delete(key);
    }
  }
  try {
    const keys = await AsyncStorage.getAllKeys();
    const staleKeys = keys.filter(
      (k) => k.startsWith(`${SYNC_PREFIX}_`) && (!keepKey || k !== keepKey),
    );
    if (staleKeys.length > 0) {
      await AsyncStorage.multiRemove(staleKeys);
    }
  } catch {}
}
