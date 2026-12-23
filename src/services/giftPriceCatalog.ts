import AsyncStorage from '@react-native-async-storage/async-storage';
import pocketApi from '../api/pocket48';
import { useSettingsStore } from '../store';
import { fetchWithTimeout } from '../utils/network';
import { normalizePocketToken } from '../utils/pocketToken';
import {
  createSeedGiftPriceSnapshot,
  extractOfficialCatalogRows,
  findGiftPriceIdentity,
  isScoringGift,
  mergeGiftPriceSnapshot,
  resolveGiftUnitCostFromSnapshot,
  validateGiftPriceSnapshot,
  type GiftLookupInput,
  type GiftPriceEntry,
  type GiftPriceSnapshot,
} from '../utils/giftPricing';

export const GIFT_PRICE_STORAGE_KEY = 'yaya_gift_prices_v2';
export const GIFT_PRICE_REMOTE_URL = 'https://gnz.hk/api/gift/prices';

const DEFAULT_OFFICIAL_RECEIVER_ID = '113443136';
const CACHE_TTL_MS = 60 * 60 * 1000;
const REMOTE_TIMEOUT_MS = 8000;
const MAX_REMOTE_BYTES = 5_000_000;
const CACHE_VERSION = 2;

type PersistedGiftPriceCache = {
  version: number;
  checkedAt: number;
  snapshot: GiftPriceSnapshot;
};

let currentSnapshot: GiftPriceSnapshot = createSeedGiftPriceSnapshot();
let checkedAt = 0;
let lastAttemptAt = 0;
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let inflightSync: Promise<GiftPriceSnapshot> | null = null;
const listeners = new Set<() => void>();

function notifySubscribers() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore subscriber errors
    }
  }
}

function snapshotsEqual(a: GiftPriceSnapshot, b: GiftPriceSnapshot): boolean {
  if (a === b) return true;
  if (a.updatedAt !== b.updatedAt || a.prices.length !== b.prices.length) return false;
  for (let i = 0; i < a.prices.length; i += 1) {
    const x = a.prices[i];
    const y = b.prices[i];
    if (x.id !== y.id || x.name !== y.name || x.cost !== y.cost || x.source !== y.source) {
      return false;
    }
  }
  return true;
}

async function ensureHydrated(): Promise<void> {
  if (hydrated) return;
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(GIFT_PRICE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedGiftPriceCache>;
      if (!parsed || typeof parsed !== 'object' || !parsed.snapshot) return;
      const validated = validateGiftPriceSnapshot(parsed.snapshot, 'remote');
      if (Date.parse(validated.updatedAt) >= Date.parse(currentSnapshot.updatedAt)) {
        const changed = !snapshotsEqual(currentSnapshot, validated);
        currentSnapshot = validated;
        if (parsed.version === CACHE_VERSION && Number.isFinite(parsed.checkedAt)) {
          checkedAt = Number(parsed.checkedAt);
        }
        if (changed) notifySubscribers();
      }
    } catch {
      // Ignore corrupt cache and keep bundled seed snapshot.
    } finally {
      hydrated = true;
      hydratePromise = null;
    }
  })();
  return hydratePromise;
}

async function persistCache(snapshot: GiftPriceSnapshot, timestamp: number): Promise<void> {
  const payload: PersistedGiftPriceCache = {
    version: CACHE_VERSION,
    checkedAt: timestamp,
    snapshot,
  };
  try {
    await AsyncStorage.setItem(GIFT_PRICE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Best-effort persistence only.
  }
}

async function fetchRemoteGiftPrices(): Promise<GiftPriceSnapshot> {
  const res = await fetchWithTimeout(
    GIFT_PRICE_REMOTE_URL,
    {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
    },
    REMOTE_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw new Error(`价格同步接口不可用 (${res.status})`);
  }
  const declaredLen = Number(res.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_REMOTE_BYTES) {
    throw new Error('价格数据过大');
  }
  const raw = await res.text();
  if (raw.length > MAX_REMOTE_BYTES) {
    throw new Error('价格数据过大');
  }
  return validateGiftPriceSnapshot(JSON.parse(raw), 'remote');
}

async function fetchOfficialGiftCatalogRows(memberId?: string): Promise<GiftPriceEntry[]> {
  const token = normalizePocketToken(useSettingsStore.getState().settings.p48Token);
  if (!token) return [];
  const rawId = String(memberId ?? '').trim();
  const receiverId = /^[1-9]\d{0,19}$/.test(rawId) ? rawId : DEFAULT_OFFICIAL_RECEIVER_ID;
  const businessCodes: Array<0 | 5> = [5, 0];
  const results = await Promise.allSettled(
    businessCodes.map((code) => pocketApi.getOfficialGiftCatalog(receiverId, code)),
  );
  const rows: GiftPriceEntry[] = [];
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    const envelope = result.value as { content?: unknown; data?: { content?: unknown } } | null;
    const groups = envelope?.content ?? envelope?.data?.content ?? envelope;
    rows.push(...extractOfficialCatalogRows(groups));
  }
  return rows;
}

/**
 * Synchronizes gift prices from both remote (`gnz.hk/api/gift/prices`) and
 * official Pocket48 `/gift/api/v1/gift/list` catalogs in parallel.
 * Deduplicates concurrent in-flight requests and caches results for 1 hour.
 */
export async function syncGiftPriceCatalog(
  opts: { force?: boolean; memberId?: string } = {},
): Promise<GiftPriceSnapshot> {
  await ensureHydrated();
  const force = opts.force === true;

  if (inflightSync) return inflightSync;

  const now = Date.now();
  if (!force && checkedAt > 0 && now - checkedAt < CACHE_TTL_MS) {
    return currentSnapshot;
  }
  if (!force && lastAttemptAt > 0 && now - lastAttemptAt < CACHE_TTL_MS) {
    return currentSnapshot;
  }

  lastAttemptAt = now;
  const run = (async () => {
    const [remoteRes, officialRes] = await Promise.allSettled([
      fetchRemoteGiftPrices(),
      fetchOfficialGiftCatalogRows(opts.memberId),
    ]);

    const remote = remoteRes.status === 'fulfilled' ? remoteRes.value : null;
    const official = officialRes.status === 'fulfilled' ? officialRes.value : [];

    if (!remote && official.length === 0) {
      return currentSnapshot;
    }

    let next = currentSnapshot;
    if (remote && Date.parse(remote.updatedAt) >= Date.parse(next.updatedAt)) {
      const priorOfficial = next.prices.filter(
        (row) => row.source === 'official' && !findGiftPriceIdentity(remote.prices, row),
      );
      next = priorOfficial.length
        ? mergeGiftPriceSnapshot(remote, priorOfficial, Date.parse(remote.updatedAt))
        : remote;
    }

    const syncTime = Date.now();
    if (official.length > 0) {
      next = mergeGiftPriceSnapshot(next, official, syncTime);
    }

    const changed = !snapshotsEqual(currentSnapshot, next);
    currentSnapshot = next;
    checkedAt = syncTime;
    await persistCache(next, syncTime);
    if (changed) notifySubscribers();
    return currentSnapshot;
  })();

  inflightSync = run;
  try {
    return await run;
  } finally {
    if (inflightSync === run) {
      inflightSync = null;
    }
  }
}

export function hydrateGiftPriceCatalog(): Promise<void> {
  return ensureHydrated();
}

export function getGiftPriceSnapshot(): GiftPriceSnapshot {
  return currentSnapshot;
}

export function resolveGiftUnitCost(
  giftInfo: Pick<GiftLookupInput, 'giftId' | 'id' | 'giftName' | 'name'> &
    Partial<GiftLookupInput>,
): number | null {
  return resolveGiftUnitCostFromSnapshot(currentSnapshot, giftInfo);
}

export function subscribeGiftPriceCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export { isScoringGift };
export type { GiftLookupInput, GiftPriceEntry, GiftPriceSnapshot };
