import AsyncStorage from '@react-native-async-storage/async-storage';
import { tokenHash } from '../utils/tokenHash';

export interface FlipDraftEntry {
  memberId: string;
  content: string;
  answerType: number | null;
  privacyType: '1' | '2' | '3';
  cost: string;
  updatedAt: number;
}

type FlipTier = {
  answerType: number;
  normalCost: number;
  privateCost: number;
  anonymityCost: number;
};

export function priceFor(
  config: FlipTier | undefined,
  privacyType: FlipDraftEntry['privacyType'],
): number {
  if (!config) return 0;
  if (privacyType === '2') return config.privateCost;
  if (privacyType === '3') return config.anonymityCost;
  return config.normalCost;
}

export function restoreFlipSelection(draft: FlipDraftEntry | null, tiers: FlipTier[]) {
  const tier = draft ? tiers.find((item) => item.answerType === draft.answerType) : tiers[0];
  const minimum = priceFor(tier, draft?.privacyType ?? '1');
  if (!tier || (draft && minimum <= 0)) return { answerType: null, cost: '' };
  return { answerType: tier.answerType, cost: draft ? draft.cost : String(minimum || '') };
}

export const FLIP_DRAFT_MAX_ENTRIES = 50;
const STORAGE_PREFIX = 'yaya_flip_drafts_v1:';

export function buildFlipDraftKey(token: string): string {
  const clean = String(token || '').trim();
  return `${STORAGE_PREFIX}${clean ? tokenHash(clean) : 'anon'}`;
}

export function pruneFlipDrafts(
  map: Record<string, FlipDraftEntry>,
  maxEntries = FLIP_DRAFT_MAX_ENTRIES,
): Record<string, FlipDraftEntry> {
  const entries = Object.entries(map || {}).filter(
    ([, v]) =>
      typeof v?.content === 'string' &&
      v.content.trim().length > 0 &&
      ['1', '2', '3'].includes(v.privacyType),
  );
  entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
  const out: Record<string, FlipDraftEntry> = {};
  for (let i = 0; i < Math.min(entries.length, maxEntries); i += 1) {
    const [k, v] = entries[i];
    out[k] = v;
  }
  return out;
}

export function getFlipDraft(
  map: Record<string, FlipDraftEntry>,
  memberId: string,
): FlipDraftEntry | null {
  const key = String(memberId || '').trim();
  if (!key) return null;
  const found = map?.[key];
  if (!found || !found.content.trim()) return null;
  return found;
}

export function upsertFlipDraft(
  map: Record<string, FlipDraftEntry>,
  entry: Omit<FlipDraftEntry, 'updatedAt'> & { updatedAt?: number },
  maxEntries = FLIP_DRAFT_MAX_ENTRIES,
): Record<string, FlipDraftEntry> {
  const key = String(entry.memberId || '').trim();
  if (!key) return pruneFlipDrafts(map, maxEntries);
  if (!String(entry.content || '').trim()) {
    return removeFlipDraft(map, key);
  }
  const next: Record<string, FlipDraftEntry> = {
    ...(map || {}),
    [key]: {
      memberId: key,
      content: String(entry.content),
      answerType: entry.answerType ?? null,
      privacyType: entry.privacyType || '1',
      cost: String(entry.cost || ''),
      updatedAt: entry.updatedAt ?? Date.now(),
    },
  };
  return pruneFlipDrafts(next, maxEntries);
}

export function removeFlipDraft(
  map: Record<string, FlipDraftEntry>,
  memberId: string,
): Record<string, FlipDraftEntry> {
  const key = String(memberId || '').trim();
  if (!key || !map?.[key]) return map || {};
  const next = { ...map };
  delete next[key];
  return next;
}

export async function loadFlipDrafts(token: string): Promise<Record<string, FlipDraftEntry>> {
  const clean = String(token || '').trim();
  if (!clean) return {};
  try {
    const raw = await AsyncStorage.getItem(buildFlipDraftKey(clean));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return pruneFlipDrafts(parsed as Record<string, FlipDraftEntry>);
  } catch {
    return {};
  }
}

export async function saveFlipDrafts(
  token: string,
  map: Record<string, FlipDraftEntry>,
): Promise<void> {
  const clean = String(token || '').trim();
  if (!clean) return;
  const pruned = pruneFlipDrafts(map);
  try {
    await AsyncStorage.setItem(buildFlipDraftKey(clean), JSON.stringify(pruned));
  } catch {}
}
