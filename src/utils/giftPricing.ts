import { POCKET_GIFT_DATA } from '../constants';

export type GiftPriceSource = 'bundled' | 'remote' | 'official';

export type GiftPriceEntry = {
  id: string;
  name: string;
  cost: number;
  source?: GiftPriceSource;
  requiresDateReview?: boolean;
};

export type GiftPriceSnapshot = {
  updatedAt: string;
  prices: GiftPriceEntry[];
};

export type GiftLookupInput = {
  giftId?: string | number | null;
  id?: string | number | null;
  giftName?: string | null;
  name?: string | null;
  isVote?: boolean | number | string | null;
  isScore?: boolean | number | string | null;
  isFree?: boolean | number | string | null;
  typeId?: string | number | null;
  giftType?: string | number | null;
  score?: string | number | null;
  voteNum?: string | number | null;
  money?: string | number | null;
  cost?: string | number | null;
};

export const GIFT_PRICE_SEED_UPDATED_AT = '2025-01-01T00:00:00.000Z';

const POSITIVE_ID_RE = /^[1-9]\d{0,31}$/;
const NON_NEG_INT_RE = /^\d+$/;
const SCORING_NAME_RE =
  /(应援票|助力票|星梦票|投票券|积分券|打call票|选票|投票|票券|积分|免费|score|vote|ticket)/i;

function normalizeGiftId(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number' && !Number.isSafeInteger(raw)) return '';
  const text = String(raw).trim();
  return POSITIVE_ID_RE.test(text) ? text : '';
}

function normalizeGiftName(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const text = String(raw).trim();
  return text && text.length <= 200 ? text : '';
}

function normalizeNonNegInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  const text = String(raw).trim();
  if (!NON_NEG_INT_RE.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function isTruthyFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed === '1' || trimmed === 'true';
  }
  return false;
}

/**
 * Detects scoring, vote, ticket, or free non-chicken-leg gifts so they are
 * excluded from chicken-leg price catalogs and cost calculations.
 */
export function isScoringGift(gift: GiftLookupInput | null | undefined): boolean {
  if (!gift || typeof gift !== 'object') return false;
  if (isTruthyFlag(gift.isVote) || isTruthyFlag(gift.isScore) || isTruthyFlag(gift.isFree)) {
    return true;
  }
  if (Number(gift.typeId) === 888) return true;
  if (Number(gift.giftType) === 2) return true;

  const rawMoney = gift.money ?? gift.cost;
  if (rawMoney !== null && rawMoney !== undefined && rawMoney !== '') {
    const numeric = Number(rawMoney);
    if (Number.isFinite(numeric) && numeric === 0) return true;
  }

  const name = String(gift.giftName ?? gift.name ?? '').trim();
  if (name && SCORING_NAME_RE.test(name)) return true;
  return false;
}

/**
 * Extracts validated official catalog price rows from Pocket48 `/gift/api/v1/gift/list`
 * response groups. Mirrors desktop v3.9 `catalogRows`: skips `typeId === 888`,
 * backpack items (`isPocketGift !== 0`), scoring gifts, invalid/unsafe IDs or costs,
 * and drops ambiguous entries whose `id:name` maps to conflicting costs.
 */
export function extractOfficialCatalogRows(groups: unknown): GiftPriceEntry[] {
  const rows = new Map<string, GiftPriceEntry | null>();
  const groupList = Array.isArray(groups) ? groups : groups != null ? [groups] : [];

  for (const group of groupList) {
    if (!group || typeof group !== 'object') continue;
    const groupObj = group as Record<string, unknown>;
    if (Number(groupObj.typeId) === 888) continue;

    const gifts = Array.isArray(groupObj.giftList) ? groupObj.giftList : [groupObj];
    for (const item of gifts) {
      if (!item || typeof item !== 'object') continue;
      const g = item as Record<string, unknown>;
      if (
        Number(g.typeId) === 888 ||
        Number(g.isPocketGift || 0) !== 0 ||
        isScoringGift(g as GiftLookupInput)
      ) {
        continue;
      }

      const id = normalizeGiftId(g.giftId ?? g.id);
      const name = normalizeGiftName(g.giftName ?? g.name);
      const cost = normalizeNonNegInt(g.money ?? g.cost);
      if (!id || !name || cost === null) continue;

      const key = `${id}:${name}`;
      if (rows.has(key)) {
        const existing = rows.get(key);
        if (existing && existing.cost !== cost) {
          rows.set(key, null);
        }
      } else {
        rows.set(key, { id, name, cost, source: 'official' });
      }
    }
  }

  return Array.from(rows.values()).filter((row): row is GiftPriceEntry => row !== null);
}

export function createSeedGiftPriceSnapshot(): GiftPriceSnapshot {
  const prices: GiftPriceEntry[] = [];
  for (const item of POCKET_GIFT_DATA) {
    const id = normalizeGiftId(item.id);
    const name = normalizeGiftName(item.name);
    const cost = normalizeNonNegInt(item.cost);
    if (!id || !name || cost === null) continue;
    prices.push({ id, name, cost, source: 'bundled' });
  }
  return {
    updatedAt: GIFT_PRICE_SEED_UPDATED_AT,
    prices,
  };
}

export function findGiftPriceIdentity(
  prices: readonly GiftPriceEntry[],
  target: Pick<GiftPriceEntry, 'id' | 'name'>,
): GiftPriceEntry | undefined {
  const id = normalizeGiftId(target.id);
  const name = normalizeGiftName(target.name);
  if (!id || !name) return undefined;
  return prices.find((entry) => entry.id === id && entry.name === name);
}

export function validateGiftPriceSnapshot(
  raw: unknown,
  defaultSource: GiftPriceSource = 'remote',
): GiftPriceSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('价格快照格式无效');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.prices)) {
    throw new Error('价格快照缺少 prices 数组');
  }
  const rawUpdatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt.trim() : '';
  const parsedTime = rawUpdatedAt ? Date.parse(rawUpdatedAt) : NaN;
  if (!Number.isFinite(parsedTime)) {
    throw new Error('价格快照 updatedAt 无效');
  }

  const map = new Map<string, GiftPriceEntry>();
  for (const item of obj.prices) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const id = normalizeGiftId(entry.id ?? entry.giftId);
    const name = normalizeGiftName(entry.name ?? entry.giftName);
    const cost = normalizeNonNegInt(entry.cost ?? entry.money);
    if (!id || !name || cost === null) continue;

    const rawSource = entry.source;
    const source: GiftPriceSource =
      rawSource === 'bundled' || rawSource === 'remote' || rawSource === 'official'
        ? rawSource
        : defaultSource;
    const normalized: GiftPriceEntry = {
      id,
      name,
      cost,
      source,
      ...(entry.requiresDateReview === true ? { requiresDateReview: true } : {}),
    };
    map.set(`${id}:${name}`, normalized);
  }

  return {
    updatedAt: new Date(parsedTime).toISOString(),
    prices: Array.from(map.values()),
  };
}

/**
 * Merges official catalog rows into a base snapshot. Leaves `base` referentially
 * unchanged if no new rows or cost updates were detected.
 */
export function mergeGiftPriceSnapshot(
  base: GiftPriceSnapshot,
  rows: unknown,
  updatedAt?: string | number,
): GiftPriceSnapshot {
  const prices = new Map<string, GiftPriceEntry>(
    base.prices.map((entry) => [`${entry.id}:${entry.name}`, entry]),
  );
  let changed = false;

  for (const row of extractOfficialCatalogRows(rows)) {
    const key = `${row.id}:${row.name}`;
    const previous = prices.get(key);
    if (previous?.cost === row.cost) continue;
    prices.set(
      key,
      previous ? { ...previous, ...row, requiresDateReview: true } : row,
    );
    changed = true;
  }

  if (!changed) return base;

  const baseTime = Date.parse(base.updatedAt);
  const incomingTime =
    typeof updatedAt === 'number'
      ? updatedAt
      : typeof updatedAt === 'string'
        ? Date.parse(updatedAt)
        : NaN;
  const effectiveTime = Math.max(
    Number.isFinite(baseTime) ? baseTime : 0,
    Number.isFinite(incomingTime) ? incomingTime : Date.now(),
  );

  return {
    updatedAt: new Date(effectiveTime).toISOString(),
    prices: Array.from(prices.values()),
  };
}

function uniqueCost(matches: readonly GiftPriceEntry[]): number | null {
  if (matches.length === 0) return null;
  const firstCost = matches[0].cost;
  if (matches.length === 1 || matches.every((entry) => entry.cost === firstCost)) {
    return firstCost;
  }
  return null;
}

function lookupCostInEntries(
  entries: readonly GiftPriceEntry[],
  id: string,
  name: string,
): number | null {
  if (id && name) {
    const exact = entries.find((entry) => entry.id === id && entry.name === name);
    if (exact) return exact.cost;
  }
  if (id) {
    const byId = uniqueCost(entries.filter((entry) => entry.id === id));
    if (byId !== null) return byId;
  }
  if (name) {
    const byName = uniqueCost(entries.filter((entry) => entry.name === name));
    if (byName !== null) return byName;
  }
  return null;
}

/**
 * Resolves a gift's unit chicken-leg cost from the given snapshot by matching:
 * 1. exact `id + name`
 * 2. unique `id`
 * 3. exact `name`
 * Falls back to `POCKET_GIFT_DATA` using the same priority order.
 */
export function resolveGiftUnitCostFromSnapshot(
  snapshot: GiftPriceSnapshot | null | undefined,
  giftInfo: GiftLookupInput | null | undefined,
): number | null {
  if (!giftInfo || typeof giftInfo !== 'object') return null;
  if (isScoringGift(giftInfo)) return null;

  const id = normalizeGiftId(giftInfo.giftId ?? giftInfo.id);
  const name = normalizeGiftName(giftInfo.giftName ?? giftInfo.name);
  if (!id && !name) return null;

  if (snapshot && Array.isArray(snapshot.prices) && snapshot.prices.length > 0) {
    const resolved = lookupCostInEntries(snapshot.prices, id, name);
    if (resolved !== null) return resolved;
  }

  const fallbackEntries: GiftPriceEntry[] = [];
  for (const item of POCKET_GIFT_DATA) {
    const itemId = normalizeGiftId(item.id);
    const itemName = normalizeGiftName(item.name);
    const cost = normalizeNonNegInt(item.cost);
    if (!itemId || !itemName || cost === null) continue;
    fallbackEntries.push({ id: itemId, name: itemName, cost, source: 'bundled' });
  }
  return lookupCostInEntries(fallbackEntries, id, name);
}
