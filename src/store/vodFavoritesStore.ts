import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import type { VODItem } from '../types';

export const VOD_FAVORITES_STORAGE_KEY = 'yaya_vod_favorites_v1';
export const MAX_VOD_FAVORITES = 500;
export const DEFAULT_VOD_FAVORITES_ACCOUNT = 'guest';

export type VodFavoriteMediaType = 'all' | 'video' | 'radio';

export interface VodFavoriteRecord {
  liveId: string;
  title: string;
  coverPath: string;
  nickname: string;
  memberId: string;
  userId: string;
  groupName: string;
  teamName: string;
  starTeam: string;
  starTeamColor: string;
  startTime: number;
  endTime: number;
  liveType: number;
  liveMode: number;
  onlineNum: number;
  playStreamPath?: string;
  playUrl?: string;
  playPath?: string;
  savedAt: number;
}

export interface VodFavoriteFilterOptions {
  groupId?: number;
  groupMatch?: string;
  mediaType?: VodFavoriteMediaType;
  search?: string;
  followedIds?: Set<string>;
  followedNames?: Set<string>;
}

const GROUP_ID_TO_NAME: Record<number, string> = {
  1: 'SNH48',
  2: 'BEJ48',
  3: 'GNZ48',
  4: 'CKG48',
  6: 'CGT48',
};

const KNOWN_GROUP_NAMES = ['SNH48', 'BEJ48', 'GNZ48', 'CKG48', 'CGT48'] as const;

type PersistedFavoritesMap = Record<string, VodFavoriteRecord[]>;

type PersistedFavoritesEnvelope = {
  version: 1;
  accounts: PersistedFavoritesMap;
};

function asText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function hashAccountToken(token: string): string {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function normalizeFollowName(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:snh48|gnz48|bej48|ckg48|cgt48)[-_ ]/i, '');
}

function inferGroupName(
  rawGroupName: string,
  groupId: number,
  nickname: string,
  title: string,
): string {
  if (rawGroupName) return rawGroupName;
  if (GROUP_ID_TO_NAME[groupId]) return GROUP_ID_TO_NAME[groupId];
  const combined = `${nickname} ${title}`.toUpperCase();
  for (const name of KNOWN_GROUP_NAMES) {
    if (combined.includes(name)) return name;
  }
  return '';
}

export function normalizeVodFavoriteId(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim();
}

export function normalizeVodFavoriteAccountKey(raw: unknown): string {
  const cleaned = asText(raw);
  return cleaned || DEFAULT_VOD_FAVORITES_ACCOUNT;
}

export function deriveVodFavoriteAccountKey(token: unknown): string {
  const trimmed = asText(token);
  if (!trimmed) return DEFAULT_VOD_FAVORITES_ACCOUNT;
  return `acct_${hashAccountToken(trimmed)}`;
}

export function toVodFavoriteRecord(
  item: (Partial<VODItem> & Record<string, any>) | null | undefined,
  savedAt = Date.now(),
): VodFavoriteRecord | null {
  if (!item || typeof item !== 'object') return null;
  const liveId = normalizeVodFavoriteId(item.liveId ?? item.id);
  if (!liveId) return null;

  const userInfo =
    item.userInfo && typeof item.userInfo === 'object'
      ? (item.userInfo as Record<string, any>)
      : {};
  const memberInfo =
    item.memberInfo && typeof item.memberInfo === 'object'
      ? (item.memberInfo as Record<string, any>)
      : {};

  const title = asText(item.title || item.liveRoomTitle);
  const coverPath = asText(item.coverPath || item.liveCover);
  const nickname = asText(item.nickname || item.nickName || userInfo.nickname || userInfo.nickName);
  const memberId = asText(
    item.memberId || userInfo.memberId || memberInfo.memberId || item.ownerMemberId,
  );
  const userId = asText(
    item.userId || item.ownerId || userInfo.userId || userInfo.id || memberInfo.userId,
  );
  const groupId = Math.trunc(asFiniteNumber(item.groupId, 0));
  const rawGroupName = asText(item.groupName || userInfo.groupName || memberInfo.groupName);
  const groupName = inferGroupName(rawGroupName, groupId, nickname, title);
  const teamName = asText(item.teamName || userInfo.teamName || memberInfo.teamName);
  const starTeam = asText(item.starTeam || userInfo.starTeam || teamName);
  const starTeamColor = asText(
    item.starTeamColor || userInfo.starTeamColor || memberInfo.teamColor,
  );
  const startTime = Math.max(0, asFiniteNumber(item.startTime ?? item.ctime, 0));
  const endTime = Math.max(0, asFiniteNumber(item.endTime, 0));
  const liveType = Math.trunc(asFiniteNumber(item.liveType, 1)) || 1;
  const liveMode = Math.trunc(asFiniteNumber(item.liveMode, 0));
  const onlineNum = Math.max(0, Math.trunc(asFiniteNumber(item.onlineNum, 0)));
  const playStreamPath = asText(item.playStreamPath);
  const playUrl = asText(item.playUrl);
  const playPath = asText(item.playPath);
  const normalizedSavedAt =
    Number.isFinite(Number(savedAt)) && Number(savedAt) > 0
      ? Math.trunc(Number(savedAt))
      : Date.now();

  const record: VodFavoriteRecord = {
    liveId,
    title,
    coverPath,
    nickname,
    memberId,
    userId,
    groupName,
    teamName,
    starTeam,
    starTeamColor,
    startTime,
    endTime,
    liveType,
    liveMode,
    onlineNum,
    savedAt: normalizedSavedAt,
  };
  if (playStreamPath) record.playStreamPath = playStreamPath;
  if (playUrl) record.playUrl = playUrl;
  if (playPath) record.playPath = playPath;
  return record;
}

export function toVodItemFromFavorite(record: VodFavoriteRecord): VODItem & Record<string, any> {
  let groupId = 0;
  const upperGroup = record.groupName.toUpperCase();
  for (const [idStr, name] of Object.entries(GROUP_ID_TO_NAME)) {
    if (upperGroup.includes(name)) {
      groupId = Number(idStr);
      break;
    }
  }
  return {
    liveId: record.liveId,
    title: record.title,
    liveRoomTitle: record.title,
    screenDirection: 0,
    liveType: record.liveType || 1,
    liveMode: record.liveMode || 0,
    startTime: record.startTime || 0,
    endTime: record.endTime || 0,
    playUrl: record.playUrl || '',
    playPath: record.playPath || '',
    ...(record.playStreamPath ? { playStreamPath: record.playStreamPath } : {}),
    liveCover: record.coverPath,
    coverPath: record.coverPath,
    nickname: record.nickname,
    isRecording: false,
    clubId: '',
    groupId,
    groupName: record.groupName,
    teamName: record.teamName,
    starTeam: record.starTeam,
    starTeamColor: record.starTeamColor,
    memberId: record.memberId,
    userId: record.userId,
    onlineNum: record.onlineNum,
    savedAt: record.savedAt,
  };
}

export function buildVodFavoriteIdsSet(items: readonly VodFavoriteRecord[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    const id = normalizeVodFavoriteId(item?.liveId);
    if (id) ids.add(id);
  }
  return ids;
}

export function sanitizeVodFavoriteList(
  rawList: unknown,
  maxItems = MAX_VOD_FAVORITES,
): VodFavoriteRecord[] {
  if (!Array.isArray(rawList)) return [];
  const cap = Math.max(1, Math.trunc(Number(maxItems) || MAX_VOD_FAVORITES));
  const seen = new Set<string>();
  const out: VodFavoriteRecord[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const savedAt = asFiniteNumber((raw as Record<string, any>).savedAt, Date.now());
    const record = toVodFavoriteRecord(raw as Record<string, any>, savedAt);
    if (!record || seen.has(record.liveId)) continue;
    seen.add(record.liveId);
    out.push(record);
    if (out.length >= cap) break;
  }
  return out;
}

export function upsertVodFavorite(
  items: readonly VodFavoriteRecord[],
  record: VodFavoriteRecord,
  maxItems = MAX_VOD_FAVORITES,
): VodFavoriteRecord[] {
  const id = normalizeVodFavoriteId(record?.liveId);
  if (!id) return items.slice(0, maxItems);
  const cap = Math.max(1, Math.trunc(Number(maxItems) || MAX_VOD_FAVORITES));
  const nextEntry: VodFavoriteRecord = { ...record, liveId: id };
  const rest = items.filter((it) => normalizeVodFavoriteId(it?.liveId) !== id);
  return [nextEntry, ...rest].slice(0, cap);
}

export function parseVodFavoritesStorage(raw: string | null | undefined): PersistedFavoritesMap {
  if (!raw || typeof raw !== 'string') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};

  const obj = parsed as Record<string, unknown>;
  const sourceAccounts =
    obj.accounts && typeof obj.accounts === 'object' && !Array.isArray(obj.accounts)
      ? (obj.accounts as Record<string, unknown>)
      : obj;

  const out: PersistedFavoritesMap = {};
  for (const [key, value] of Object.entries(sourceAccounts)) {
    if (key === 'version') continue;
    if (!Array.isArray(value)) continue;
    const normalizedKey = normalizeVodFavoriteAccountKey(key);
    out[normalizedKey] = sanitizeVodFavoriteList(value, MAX_VOD_FAVORITES);
  }
  return out;
}

export function filterVodFavorites(
  items: readonly VodFavoriteRecord[],
  options: VodFavoriteFilterOptions = {},
): VodFavoriteRecord[] {
  const groupId = options.groupId ?? 0;
  const groupMatch = asText(options.groupMatch).toUpperCase();
  const mediaType: VodFavoriteMediaType = options.mediaType ?? 'all';
  const query = asText(options.search).toLowerCase();
  const queryDigits = query.replace(/[^0-9]/g, '');
  const followedIds = options.followedIds;
  const followedNames = options.followedNames;

  return items.filter((item) => {
    if (!item || !item.liveId) return false;

    if (mediaType === 'radio' && item.liveType !== 2) return false;
    if (mediaType === 'video' && item.liveType === 2) return false;

    if (groupId === -1) {
      const ownerId = asText(item.userId || item.memberId);
      const nickNorm = normalizeFollowName(item.nickname);
      const hitId = Boolean(ownerId && followedIds?.has(ownerId));
      const hitName = Boolean(nickNorm && followedNames?.has(nickNorm));
      if (!hitId && !hitName) return false;
    } else if (groupMatch) {
      const hay =
        `${item.groupName} ${item.teamName} ${item.starTeam} ${item.nickname} ${item.title}`.toUpperCase();
      if (!hay.includes(groupMatch)) return false;
    }

    if (query) {
      const text =
        `${item.nickname} ${item.title} ${item.groupName} ${item.teamName} ${item.starTeam}`.toLowerCase();
      const digits = `${item.liveId} ${item.memberId} ${item.userId}`;
      const matchDigits = queryDigits.length >= 3 && digits.includes(queryDigits);
      if (!text.includes(query) && !matchDigits) return false;
    }

    return true;
  });
}

let accountsCache: PersistedFavoritesMap | null = null;
let loadStoragePromise: Promise<PersistedFavoritesMap> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let hydrateGeneration = 0;
let activeHydrateKey: string | null = null;
const accountMutationVersions = new Map<string, number>();

function bumpAccountMutationVersion(accountKey: string): number {
  const key = normalizeVodFavoriteAccountKey(accountKey);
  const next = (accountMutationVersions.get(key) ?? 0) + 1;
  accountMutationVersions.set(key, next);
  return next;
}

async function ensureStorageLoaded(): Promise<PersistedFavoritesMap> {
  if (accountsCache) return accountsCache;
  if (loadStoragePromise) return loadStoragePromise;
  loadStoragePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(VOD_FAVORITES_STORAGE_KEY);
      accountsCache = parseVodFavoritesStorage(raw);
    } catch {
      accountsCache = {};
    } finally {
      loadStoragePromise = null;
    }
    return accountsCache;
  })();
  return loadStoragePromise;
}

function schedulePersist(accountKey: string, list: VodFavoriteRecord[]): void {
  const key = normalizeVodFavoriteAccountKey(accountKey);
  const snapshot = list.slice(0, MAX_VOD_FAVORITES);
  if (accountsCache) {
    accountsCache[key] = snapshot;
  }
  persistChain = persistChain
    .then(async () => {
      const map = await ensureStorageLoaded();
      map[key] = snapshot;
      const payload: PersistedFavoritesEnvelope = {
        version: 1,
        accounts: map,
      };
      await AsyncStorage.setItem(VOD_FAVORITES_STORAGE_KEY, JSON.stringify(payload));
    })
    .catch(() => {});
}

interface VodFavoritesState {
  accountKey: string;
  hydrated: boolean;
  items: VodFavoriteRecord[];
  favoriteIds: Set<string>;
  hydrateForAccount: (accountKey: string) => Promise<void>;
  toggleFavorite: (item: Partial<VODItem> & Record<string, any>) => boolean;
  removeFavorite: (liveId: string) => void;
  isFavorited: (liveId: string) => boolean;
  clearFavorites: () => void;
}

function resolveTargetAccountKey(
  state: Pick<VodFavoritesState, 'accountKey' | 'hydrated'>,
): string {
  return state.hydrated
    ? state.accountKey
    : normalizeVodFavoriteAccountKey(activeHydrateKey || state.accountKey);
}

function hydrateIfLatestMutation(
  get: () => VodFavoritesState,
  set: (partial: Partial<VodFavoritesState>) => void,
  targetKey: string,
  mutVer: number,
  merged: VodFavoriteRecord[],
): void {
  const latest = get();
  if (
    (activeHydrateKey || latest.accountKey) === targetKey &&
    !latest.hydrated &&
    (accountMutationVersions.get(targetKey) ?? 0) === mutVer
  ) {
    set({
      accountKey: targetKey,
      hydrated: true,
      items: merged,
      favoriteIds: buildVodFavoriteIdsSet(merged),
    });
  }
}

export const useVodFavoritesStore = create<VodFavoritesState>((set, get) => ({
  accountKey: DEFAULT_VOD_FAVORITES_ACCOUNT,
  hydrated: false,
  items: [],
  favoriteIds: new Set<string>(),

  hydrateForAccount: async (rawAccountKey) => {
    const nextKey = normalizeVodFavoriteAccountKey(rawAccountKey);
    const reqGen = ++hydrateGeneration;
    activeHydrateKey = nextKey;
    const startMutVer = accountMutationVersions.get(nextKey) ?? 0;
    await persistChain;
    const map = await ensureStorageLoaded();
    if (
      reqGen !== hydrateGeneration ||
      activeHydrateKey !== nextKey ||
      (accountMutationVersions.get(nextKey) ?? 0) !== startMutVer
    ) {
      return;
    }
    const list = sanitizeVodFavoriteList(map[nextKey] ?? [], MAX_VOD_FAVORITES);
    set({
      accountKey: nextKey,
      hydrated: true,
      items: list,
      favoriteIds: buildVodFavoriteIdsSet(list),
    });
  },

  toggleFavorite: (item) => {
    const record = toVodFavoriteRecord(item, Date.now());
    if (!record) return false;
    const { accountKey, hydrated, items, favoriteIds } = get();
    const targetKey = resolveTargetAccountKey({ accountKey, hydrated });
    const exists = favoriteIds.has(record.liveId);
    let nextItems: VodFavoriteRecord[];
    let favorited: boolean;
    if (exists) {
      nextItems = items.filter((it) => it.liveId !== record.liveId);
      favorited = false;
    } else {
      nextItems = upsertVodFavorite(items, record, MAX_VOD_FAVORITES);
      favorited = true;
    }
    const mutVer = bumpAccountMutationVersion(targetKey);
    set({
      items: nextItems,
      favoriteIds: buildVodFavoriteIdsSet(nextItems),
    });
    if (hydrated) {
      schedulePersist(targetKey, nextItems);
    } else {
      if (accountsCache) {
        const cachedBase = sanitizeVodFavoriteList(
          accountsCache[targetKey] ?? [],
          MAX_VOD_FAVORITES,
        );
        accountsCache[targetKey] = favorited
          ? upsertVodFavorite(cachedBase, record, MAX_VOD_FAVORITES)
          : cachedBase.filter((it) => it.liveId !== record.liveId);
      }
      const snapshotFav = favorited;
      const snapshotRecord = { ...record };
      persistChain = persistChain
        .then(async () => {
          const map = await ensureStorageLoaded();
          const base = sanitizeVodFavoriteList(map[targetKey] ?? [], MAX_VOD_FAVORITES);
          const merged = snapshotFav
            ? upsertVodFavorite(base, snapshotRecord, MAX_VOD_FAVORITES)
            : base.filter((it) => it.liveId !== snapshotRecord.liveId);
          map[targetKey] = merged;
          const payload: PersistedFavoritesEnvelope = {
            version: 1,
            accounts: map,
          };
          await AsyncStorage.setItem(VOD_FAVORITES_STORAGE_KEY, JSON.stringify(payload));
          hydrateIfLatestMutation(get, set, targetKey, mutVer, merged);
        })
        .catch(() => {});
    }
    return favorited;
  },

  removeFavorite: (rawLiveId) => {
    const liveId = normalizeVodFavoriteId(rawLiveId);
    if (!liveId) return;
    const { accountKey, hydrated, items, favoriteIds } = get();
    const targetKey = resolveTargetAccountKey({ accountKey, hydrated });
    if (hydrated && !favoriteIds.has(liveId)) return;
    const nextItems = items.filter((it) => it.liveId !== liveId);
    const mutVer = bumpAccountMutationVersion(targetKey);
    set({
      items: nextItems,
      favoriteIds: buildVodFavoriteIdsSet(nextItems),
    });
    if (hydrated) {
      schedulePersist(targetKey, nextItems);
    } else {
      if (accountsCache) {
        const cachedBase = sanitizeVodFavoriteList(
          accountsCache[targetKey] ?? [],
          MAX_VOD_FAVORITES,
        );
        accountsCache[targetKey] = cachedBase.filter((it) => it.liveId !== liveId);
      }
      persistChain = persistChain
        .then(async () => {
          const map = await ensureStorageLoaded();
          const base = sanitizeVodFavoriteList(map[targetKey] ?? [], MAX_VOD_FAVORITES);
          const merged = base.filter((it) => it.liveId !== liveId);
          map[targetKey] = merged;
          if (merged.length !== base.length) {
            const payload: PersistedFavoritesEnvelope = {
              version: 1,
              accounts: map,
            };
            await AsyncStorage.setItem(VOD_FAVORITES_STORAGE_KEY, JSON.stringify(payload));
          }
          hydrateIfLatestMutation(get, set, targetKey, mutVer, merged);
        })
        .catch(() => {});
    }
  },

  isFavorited: (rawLiveId) => {
    const liveId = normalizeVodFavoriteId(rawLiveId);
    if (!liveId) return false;
    return get().favoriteIds.has(liveId);
  },

  clearFavorites: () => {
    const { accountKey, hydrated, items } = get();
    if (hydrated && !items.length) return;
    const targetKey = resolveTargetAccountKey({ accountKey, hydrated });
    const mutVer = bumpAccountMutationVersion(targetKey);
    set({
      items: [],
      favoriteIds: new Set<string>(),
    });
    if (hydrated) {
      schedulePersist(targetKey, []);
    } else {
      if (accountsCache) {
        accountsCache[targetKey] = [];
      }
      persistChain = persistChain
        .then(async () => {
          const map = await ensureStorageLoaded();
          const base = sanitizeVodFavoriteList(map[targetKey] ?? [], MAX_VOD_FAVORITES);
          map[targetKey] = [];
          if (base.length > 0) {
            const payload: PersistedFavoritesEnvelope = {
              version: 1,
              accounts: map,
            };
            await AsyncStorage.setItem(VOD_FAVORITES_STORAGE_KEY, JSON.stringify(payload));
          }
          hydrateIfLatestMutation(get, set, targetKey, mutVer, []);
        })
        .catch(() => {});
    }
  },
}));

export default useVodFavoritesStore;
