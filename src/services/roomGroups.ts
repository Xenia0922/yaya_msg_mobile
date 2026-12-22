import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

const ROOM_GROUPS_KEY = 'yaya_room_groups_v1';
const MAX_GROUPS = 24;

export interface RoomGroup {
  id: string;
  name: string;
  memberIds: string[];
  createdAt: number;
}

export type MemberIdLike = {
  id?: unknown;
  userId?: unknown;
  memberId?: unknown;
} | null;

function normalizeId(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

export function collectMemberCandidateIds(
  memberId?: string | number | null,
  member?: MemberIdLike,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown) => {
    const id = normalizeId(raw);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  push(memberId);
  push(member?.id);
  push(member?.userId);
  push(member?.memberId);
  return out;
}

export function canonicalMemberGroupId(
  memberId?: string | number | null,
  member?: MemberIdLike,
): string {
  const ordered = [member?.id, memberId, member?.userId, member?.memberId];
  for (const raw of ordered) {
    const id = normalizeId(raw);
    if (id) return id;
  }
  return '';
}

export function memberMatchesGroupIds(
  groupMemberIds: readonly string[],
  memberId?: string | number | null,
  member?: MemberIdLike,
): boolean {
  if (!groupMemberIds.length) return false;
  const candidates = collectMemberCandidateIds(memberId, member);
  if (!candidates.length) return false;
  const groupSet = new Set(groupMemberIds.map((id) => normalizeId(id)).filter(Boolean));
  return candidates.some((id) => groupSet.has(id));
}

interface RoomGroupsState {
  loaded: boolean;
  groups: RoomGroup[];
  hydrate: () => Promise<void>;
  createGroup: (name: string) => Promise<RoomGroup | null>;
  renameGroup: (id: string, name: string) => Promise<void>;
  deleteGroup: (id: string) => Promise<void>;
  toggleMemberInGroup: (groupId: string, memberId: string, aliasIds?: string[]) => Promise<boolean>;
  setGroupMembers: (groupId: string, memberIds: string[]) => Promise<void>;
  pruneGroupMembers: (groupId: string, keepIds: Iterable<string>) => Promise<number>;
  setGroups: (groups: RoomGroup[]) => Promise<void>;
}

let hydratedOnce = false;
let hydratePromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let mutationChain: Promise<unknown> = Promise.resolve();

type RoomGroupsMutatedListener = () => void;
const roomGroupsMutatedListeners = new Set<RoomGroupsMutatedListener>();

export function onRoomGroupsMutated(listener: RoomGroupsMutatedListener): () => void {
  roomGroupsMutatedListeners.add(listener);
  return () => {
    roomGroupsMutatedListeners.delete(listener);
  };
}

function notifyRoomGroupsMutated(): void {
  for (const listener of roomGroupsMutatedListeners) {
    try {
      listener();
    } catch {}
  }
}

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = mutationChain.catch(() => undefined).then(fn);
  mutationChain = next;
  return next;
}

function sanitizeMemberIds(rawIds: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawIds) {
    const id = normalizeId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function sanitizeGroups(raw: unknown): RoomGroup[] {
  if (!Array.isArray(raw)) return [];
  const out: RoomGroup[] = [];
  const seen = new Set<string>();
  for (const g of raw) {
    if (!g || typeof g !== 'object') continue;
    const id = String((g as any).id || '').trim();
    const name = String((g as any).name || '')
      .trim()
      .slice(0, 24);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const memberIds = Array.isArray((g as any).memberIds)
      ? sanitizeMemberIds((g as any).memberIds)
      : [];
    out.push({
      id,
      name,
      memberIds,
      createdAt: Number((g as any).createdAt) || Date.now(),
    });
    if (out.length >= MAX_GROUPS) break;
  }
  return out;
}

function persistGroups(groups: RoomGroup[]): Promise<void> {
  persistChain = persistChain
    .catch(() => undefined)
    .then(async () => {
      try {
        await AsyncStorage.setItem(ROOM_GROUPS_KEY, JSON.stringify(groups));
      } catch {}
    });
  return persistChain;
}

export const useRoomGroupsStore = create<RoomGroupsState>((set, get) => ({
  loaded: false,
  groups: [],

  hydrate: async () => {
    if (hydratedOnce) return;
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      let raw: string | null = null;
      try {
        raw = await AsyncStorage.getItem(ROOM_GROUPS_KEY);
      } catch {
        // Keep hydratedOnce = false on transient read failure so later calls retry
        // and mutations never overwrite persisted groups with an empty array.
        return;
      }
      if (hydratedOnce) return;
      if (raw) {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = null;
        }
        const valid = sanitizeGroups(parsed);
        set({ groups: valid, loaded: true });
        hydratedOnce = true;
        return;
      }
      set({ loaded: true });
      hydratedOnce = true;
    })();
    try {
      await hydratePromise;
    } finally {
      hydratePromise = null;
    }
  },

  createGroup: (name) =>
    runSerialized(async () => {
      const clean = String(name || '')
        .trim()
        .slice(0, 24);
      if (!clean) return null;
      await get().hydrate();
      if (!hydratedOnce) return null;
      const cur = get().groups;
      if (cur.length >= MAX_GROUPS) return null;
      const created: RoomGroup = {
        id: `grp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: clean,
        memberIds: [],
        createdAt: Date.now(),
      };
      const next = [...cur, created];
      set({ groups: next });
      await persistGroups(next);
      notifyRoomGroupsMutated();
      return created;
    }),

  renameGroup: (id, name) =>
    runSerialized(async () => {
      const clean = String(name || '')
        .trim()
        .slice(0, 24);
      if (!clean) return;
      await get().hydrate();
      if (!hydratedOnce) return;
      const next = get().groups.map((g) => (g.id === id ? { ...g, name: clean } : g));
      set({ groups: next });
      await persistGroups(next);
      notifyRoomGroupsMutated();
    }),

  deleteGroup: (id) =>
    runSerialized(async () => {
      await get().hydrate();
      if (!hydratedOnce) return;
      const next = get().groups.filter((g) => g.id !== id);
      set({ groups: next });
      await persistGroups(next);
      notifyRoomGroupsMutated();
    }),

  toggleMemberInGroup: (groupId, memberId, aliasIds) =>
    runSerialized(async () => {
      const cleanMember = normalizeId(memberId);
      const aliasSet = new Set(
        [cleanMember, ...(aliasIds || []).map((id) => normalizeId(id))].filter(Boolean),
      );
      if (!aliasSet.size) return false;
      const canonicalAddId = cleanMember || Array.from(aliasSet)[0];
      await get().hydrate();
      if (!hydratedOnce) return false;
      let added = false;
      let found = false;
      const next = get().groups.map((g) => {
        if (g.id !== groupId) return g;
        found = true;
        const cleanExisting = sanitizeMemberIds(g.memberIds);
        const hasAnyAlias = cleanExisting.some((id) => aliasSet.has(id));
        if (hasAnyAlias) {
          added = false;
          return {
            ...g,
            memberIds: cleanExisting.filter((id) => !aliasSet.has(id)),
          };
        }
        added = true;
        return {
          ...g,
          memberIds: [...cleanExisting, canonicalAddId],
        };
      });
      if (!found) return false;
      set({ groups: next });
      await persistGroups(next);
      notifyRoomGroupsMutated();
      return added;
    }),

  setGroupMembers: (groupId, memberIds) =>
    runSerialized(async () => {
      await get().hydrate();
      if (!hydratedOnce) return;
      const cleanIds = sanitizeMemberIds(memberIds);
      let found = false;
      const next = get().groups.map((g) => {
        if (g.id !== groupId) return g;
        found = true;
        return {
          ...g,
          memberIds: cleanIds,
        };
      });
      if (!found) return;
      set({ groups: next });
      await persistGroups(next);
      notifyRoomGroupsMutated();
    }),

  pruneGroupMembers: (groupId, keepIds) =>
    runSerialized(async () => {
      await get().hydrate();
      if (!hydratedOnce) return 0;
      const keepSet = new Set<string>();
      for (const raw of keepIds) {
        const id = normalizeId(raw);
        if (id) keepSet.add(id);
      }
      let removedCount = 0;
      let found = false;
      const next = get().groups.map((g) => {
        if (g.id !== groupId) return g;
        found = true;
        const filtered = sanitizeMemberIds(g.memberIds).filter((id) => keepSet.has(id));
        removedCount = Math.max(0, g.memberIds.length - filtered.length);
        return removedCount > 0 ? { ...g, memberIds: filtered } : g;
      });
      if (!found || removedCount === 0) return 0;
      set({ groups: next });
      await persistGroups(next);
      notifyRoomGroupsMutated();
      return removedCount;
    }),

  setGroups: (groups) =>
    runSerialized(async () => {
      const valid = sanitizeGroups(groups);
      hydratedOnce = true;
      set({ groups: valid, loaded: true });
      await persistGroups(valid);
      notifyRoomGroupsMutated();
    }),
}));
