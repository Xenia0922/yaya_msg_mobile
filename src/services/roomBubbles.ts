import AsyncStorage from '@react-native-async-storage/async-storage';
import pocketApi from '../api/pocket48';

const BUBBLE_DB_CACHE_KEY = 'yaya_bubble_db_v1';

export interface OfficialBubbleDbEntry {
  bubbleId: string;
  bubbleName: string;
  androidUrl: string;
  iosUrl: string;
  status: number;
  updateTime: number;
}

interface BubbleDbCachePayload {
  clientTime: number;
  entries: Record<string, OfficialBubbleDbEntry>;
}

let bubbleDbMemory: Record<string, OfficialBubbleDbEntry> | null = null;
let bubbleDbSyncInFlight: Promise<Record<string, OfficialBubbleDbEntry>> | null = null;

export async function hydrateOfficialBubbleCatalog(): Promise<
  Record<string, OfficialBubbleDbEntry>
> {
  if (bubbleDbMemory) return bubbleDbMemory;
  try {
    const raw = await AsyncStorage.getItem(BUBBLE_DB_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.entries === 'object' && parsed.entries !== null) {
        const loaded: Record<string, OfficialBubbleDbEntry> = { ...parsed.entries };
        bubbleDbMemory = loaded;
        return loaded;
      }
    }
  } catch {}
  return bubbleDbMemory ?? {};
}

export async function syncOfficialBubbleCatalog(): Promise<Record<string, OfficialBubbleDbEntry>> {
  if (bubbleDbSyncInFlight) return bubbleDbSyncInFlight;
  bubbleDbSyncInFlight = (async () => {
    let cached: BubbleDbCachePayload = { clientTime: 0, entries: {} };
    try {
      const raw = await AsyncStorage.getItem(BUBBLE_DB_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.entries === 'object' && parsed.entries !== null) {
          cached = {
            clientTime: Number(parsed.clientTime) || 0,
            entries: { ...parsed.entries },
          };
        }
      }
    } catch {}

    try {
      const res = await pocketApi.getBubbleDbClient(cached.clientTime);
      const list = Array.isArray(res?.content)
        ? res.content
        : Array.isArray(res?.data)
          ? res.data
          : [];
      let maxTime = cached.clientTime;
      let changed = false;
      for (const raw of list) {
        const bid = String(raw?.bubbleId ?? raw?.id ?? '').trim();
        if (!bid) continue;
        const ut = Number(raw?.updateTime ?? 0);
        if (Number.isFinite(ut) && ut > maxTime) maxTime = ut;
        cached.entries[bid] = {
          bubbleId: bid,
          bubbleName: String(raw?.bubbleName || raw?.title || raw?.name || '').trim() || '官方气泡',
          androidUrl: String(raw?.androidUrl || '').trim(),
          iosUrl: String(raw?.iosUrl || '').trim(),
          status: Number(raw?.status ?? 1),
          updateTime: ut,
        };
        changed = true;
      }
      if (changed || maxTime > cached.clientTime) {
        if (maxTime > cached.clientTime) cached.clientTime = maxTime;
        try {
          await AsyncStorage.setItem(BUBBLE_DB_CACHE_KEY, JSON.stringify(cached));
        } catch {}
      }
    } catch {}

    bubbleDbMemory = cached.entries;
    return cached.entries;
  })().finally(() => {
    bubbleDbSyncInFlight = null;
  });
  return bubbleDbSyncInFlight;
}

export function resolveBubbleById(
  bubbleId: string | number | undefined | null,
): OfficialBubbleDbEntry | null {
  const key = String(bubbleId ?? '').trim();
  if (!key || !bubbleDbMemory) return null;
  const entry = bubbleDbMemory[key];
  return entry && entry.status !== 0 ? entry : null;
}

export type OfficialRoomBubble = {
  id: string;

  serverId: string;
  name: string;
  previewPath: string;

  owned: boolean;

  inUse: boolean;

  isDefault: boolean;
};

let catalog: OfficialRoomBubble[] | null = null;
let catalogRequest: Promise<OfficialRoomBubble[]> | null = null;
let catalogGeneration = 0;

export function clearRoomBubblesCache(): void {
  catalogGeneration += 1;
  catalog = null;
  catalogRequest = null;
}

const LIST_KEYS = [
  'bubbles',
  'bubbleList',
  'list',
  'records',
  'rows',
  'items',
  'data',
  'result',
  'content',
];

function pickArray(node: any, depth = 0): any[] {
  if (!node || depth > 3) return [];
  if (Array.isArray(node)) {
    const flat = node.flatMap((item) =>
      item &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      !item.bubbleId &&
      !item.bubbleID &&
      !item.id
        ? pickArray(item, depth + 1)
        : [item],
    );
    return flat.filter((item) => item && typeof item === 'object');
  }
  if (typeof node !== 'object') return [];
  for (const key of LIST_KEYS) {
    if (Array.isArray(node[key])) return pickArray(node[key], depth + 1);
  }
  for (const key of LIST_KEYS) {
    const nested = pickArray(node[key], depth + 1);
    if (nested.length) return nested;
  }

  const values = Object.values(node).filter((value) => value && typeof value === 'object');
  if (
    values.length &&
    values.every((value: any) => value.bubbleId || value.bubbleID || value.bubbleName)
  )
    return values;
  return [];
}

function flag(value: any): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function normalizeBubble(item: any): OfficialRoomBubble | null {
  const serverId = String(item?.bubbleId ?? item?.bubbleID ?? item?.id ?? '').trim();
  if (!serverId) return null;
  const name = String(item?.title || item?.bubbleName || item?.name || '').trim() || '官方气泡';
  const isDefault =
    String(item?.ename || '')
      .trim()
      .toLowerCase() === 'default' || /默认气泡/.test(name);

  const previewPath = String(
    item?.previewPath ||
      item?.preview ||
      item?.androidUrl ||
      item?.rightBubble ||
      item?.androidRightPath ||
      '',
  ).trim();
  return {
    id: isDefault ? '0' : serverId,
    serverId,
    name,
    previewPath,
    owned: item?.canUse === undefined ? true : flag(item.canUse),
    inUse: flag(item?.useStatus) || flag(item?.isInUse),
    isDefault,
  };
}

function buildCatalog(response: any): OfficialRoomBubble[] {
  const seen = new Set<string>();
  const bubbles: OfficialRoomBubble[] = [];
  for (const raw of pickArray(response)) {
    const item = normalizeBubble(raw);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    bubbles.push(item);
  }

  if (!bubbles.some((item) => item.isDefault)) {
    bubbles.unshift({
      id: '0',
      serverId: '0',
      name: '默认气泡',
      previewPath: '',
      owned: true,
      inUse: false,
      isDefault: true,
    });
  }

  return bubbles.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    if (a.inUse !== b.inUse) return a.inUse ? -1 : 1;
    return 0;
  });
}

export function getOfficialRoomBubbles(force = false): Promise<OfficialRoomBubble[]> {
  if (force) {
    catalogGeneration += 1;
    catalog = null;
    catalogRequest = null;
  }
  if (catalog) return Promise.resolve(catalog);
  if (catalogRequest) return catalogRequest;
  const gen = catalogGeneration;
  const request = Promise.all([
    pocketApi.getRoomBubbles(),
    syncOfficialBubbleCatalog().catch(() => ({}) as Record<string, OfficialBubbleDbEntry>),
  ])
    .then(([response, dbEntries]) => {
      const bubbles = buildCatalog(response).map((item) => {
        const db = dbEntries[item.serverId] || dbEntries[item.id];
        if (!db) return item;
        return {
          ...item,
          name: item.name === '官方气泡' && db.bubbleName ? db.bubbleName : item.name,
          previewPath: item.previewPath || db.androidUrl || db.iosUrl || '',
        };
      });
      if (gen === catalogGeneration) {
        catalog = bubbles;
        if (catalogRequest === request) catalogRequest = null;
      }
      return bubbles;
    })
    .catch((error) => {
      if (gen === catalogGeneration && catalogRequest === request) {
        catalogRequest = null;
      }
      throw error;
    });
  catalogRequest = request;
  return request;
}
