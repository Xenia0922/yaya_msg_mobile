import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'yaya_resume_positions_v1';

type PositionMap = Record<string, number>;

async function readAll(): Promise<PositionMap> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as PositionMap) : {};
  } catch {
    return {};
  }
}

async function writeAll(map: PositionMap): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

const lastWrite = new Map<string, { ts: number; value: number }>();
const WRITE_THROTTLE_MS = 30000;
const WRITE_THROTTLE_DELTA = 15;

const MAX_ENTRIES = 200;

let writeChain: Promise<void> = Promise.resolve();

export function saveResumePosition(id: string, seconds: number, force = false): Promise<void> {
  if (!id || !Number.isFinite(seconds) || seconds < 2) return Promise.resolve();
  const now = Date.now();
  const prev = lastWrite.get(id);
  if (
    !force &&
    prev &&
    now - prev.ts < WRITE_THROTTLE_MS &&
    Math.abs(seconds - prev.value) < WRITE_THROTTLE_DELTA
  ) {
    return Promise.resolve();
  }
  lastWrite.set(id, { ts: now, value: seconds });
  writeChain = writeChain.then(async () => {
    const map = await readAll();
    map[id] = seconds;
    const keys = Object.keys(map);
    if (keys.length > MAX_ENTRIES) {
      keys.slice(0, keys.length - MAX_ENTRIES).forEach((k) => delete map[k]);
    }
    await writeAll(map);
  });
  return writeChain;
}

export async function getResumePosition(id: string): Promise<number> {
  if (!id) return 0;
  const map = await readAll();
  const v = map[id];
  return Number.isFinite(v) ? v : 0;
}

export function clearResumePosition(id: string): Promise<void> {
  if (!id) return Promise.resolve();
  writeChain = writeChain.then(async () => {
    const map = await readAll();
    if (id in map) {
      delete map[id];
      await writeAll(map);
    }
  });
  return writeChain;
}

const RECENT_WATCH_KEY = 'yaya_recent_watch_v1';
const MAX_RECENT_WATCHES = 10;

export interface RecentWatchEntry {
  id: string;
  sourceType: 'download' | 'replay';
  title: string;
  memberName?: string;
  cover?: string;
  positionSec: number;
  durationSec: number;
  downloadId?: string;
  liveId?: string;
  streamUrl?: string;
  updatedAt: number;
}

const recentWatchListeners = new Set<() => void>();
let recentWatchChain: Promise<void> = Promise.resolve();

function emitRecentWatchChange(): void {
  recentWatchListeners.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

export function subscribeRecentWatches(listener: () => void): () => void {
  recentWatchListeners.add(listener);
  return () => {
    recentWatchListeners.delete(listener);
  };
}

export async function getRecentWatches(): Promise<RecentWatchEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(RECENT_WATCH_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && typeof x.id === 'string' && Number(x.positionSec) >= 2)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  } catch {
    return [];
  }
}

const lastRecentWatchWrite = new Map<string, { ts: number; pos: number; finished: boolean }>();
const RECENT_WATCH_THROTTLE_MS = 25_000;
const RECENT_WATCH_THROTTLE_DELTA = 15;

export function saveRecentWatch(
  entry: Omit<RecentWatchEntry, 'updatedAt'>,
  force = false,
): Promise<void> {
  const id = String(entry?.id || '').trim();
  if (!id) return Promise.resolve();
  const pos = Number(entry.positionSec) || 0;
  const dur = Number(entry.durationSec) || 0;
  const finished = pos < 3 || (dur > 10 && pos >= dur - 8);
  const now = Date.now();
  const prevWrite = lastRecentWatchWrite.get(id);
  if (
    !force &&
    !finished &&
    prevWrite &&
    !prevWrite.finished &&
    now - prevWrite.ts < RECENT_WATCH_THROTTLE_MS &&
    Math.abs(pos - prevWrite.pos) < RECENT_WATCH_THROTTLE_DELTA
  ) {
    return Promise.resolve();
  }
  lastRecentWatchWrite.set(id, { ts: now, pos, finished });
  recentWatchChain = recentWatchChain.then(async () => {
    const prev = await getRecentWatches();
    const rest = prev.filter((item) => item.id !== id);
    const next = finished
      ? rest
      : [
          {
            ...entry,
            id,
            positionSec: Math.round(pos),
            durationSec: Math.round(dur),
            updatedAt: Date.now(),
          },
          ...rest,
        ].slice(0, MAX_RECENT_WATCHES);
    try {
      await AsyncStorage.setItem(RECENT_WATCH_KEY, JSON.stringify(next));
    } catch {}
    emitRecentWatchChange();
  });
  return recentWatchChain;
}

export function removeRecentWatch(id: string): Promise<void> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return Promise.resolve();
  recentWatchChain = recentWatchChain.then(async () => {
    const prev = await getRecentWatches();
    const next = prev.filter((item) => item.id !== cleanId);
    try {
      await AsyncStorage.setItem(RECENT_WATCH_KEY, JSON.stringify(next));
    } catch {}
    emitRecentWatchChange();
  });
  return recentWatchChain;
}

export async function replaceRecentWatches(entries: RecentWatchEntry[]): Promise<void> {
  recentWatchChain = recentWatchChain.then(async () => {
    const valid = (Array.isArray(entries) ? entries : [])
      .filter((x) => x && typeof x.id === 'string' && typeof x.title === 'string')
      .slice(0, MAX_RECENT_WATCHES);
    try {
      await AsyncStorage.setItem(RECENT_WATCH_KEY, JSON.stringify(valid));
    } catch {}
    emitRecentWatchChange();
  });
  return recentWatchChain;
}
