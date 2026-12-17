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

interface RoomGroupsState {
  loaded: boolean;
  groups: RoomGroup[];
  hydrate: () => Promise<void>;
  createGroup: (name: string) => Promise<RoomGroup | null>;
  renameGroup: (id: string, name: string) => Promise<void>;
  deleteGroup: (id: string) => Promise<void>;
  toggleMemberInGroup: (groupId: string, memberId: string) => Promise<void>;
  setGroups: (groups: RoomGroup[]) => Promise<void>;
}

let hydratedOnce = false;
let hydratePromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();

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
    const rawIds: string[] = Array.isArray((g as any).memberIds)
      ? (g as any).memberIds.map((m: unknown) => String(m || '').trim()).filter(Boolean)
      : [];
    const memberIds: string[] = Array.from(new Set<string>(rawIds));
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
      try {
        const raw = await AsyncStorage.getItem(ROOM_GROUPS_KEY);
        if (hydratedOnce) return;
        if (raw) {
          const valid = sanitizeGroups(JSON.parse(raw));
          set({ groups: valid, loaded: true });
          hydratedOnce = true;
          return;
        }
      } catch {}
      if (hydratedOnce) return;
      set({ loaded: true });
      hydratedOnce = true;
    })();
    try {
      await hydratePromise;
    } finally {
      hydratePromise = null;
    }
  },

  createGroup: async (name) => {
    const clean = String(name || '')
      .trim()
      .slice(0, 24);
    if (!clean) return null;
    await get().hydrate();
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
    return created;
  },

  renameGroup: async (id, name) => {
    const clean = String(name || '')
      .trim()
      .slice(0, 24);
    if (!clean) return;
    await get().hydrate();
    const next = get().groups.map((g) => (g.id === id ? { ...g, name: clean } : g));
    set({ groups: next });
    await persistGroups(next);
  },

  deleteGroup: async (id) => {
    await get().hydrate();
    const next = get().groups.filter((g) => g.id !== id);
    set({ groups: next });
    await persistGroups(next);
  },

  toggleMemberInGroup: async (groupId, memberId) => {
    const cleanMember = String(memberId || '').trim();
    if (!cleanMember) return;
    await get().hydrate();
    const next = get().groups.map((g) => {
      if (g.id !== groupId) return g;
      const has = g.memberIds.includes(cleanMember);
      return {
        ...g,
        memberIds: has
          ? g.memberIds.filter((id) => id !== cleanMember)
          : [...g.memberIds, cleanMember],
      };
    });
    set({ groups: next });
    await persistGroups(next);
  },

  setGroups: async (groups) => {
    const valid = sanitizeGroups(groups);
    hydratedOnce = true;
    set({ groups: valid, loaded: true });
    await persistGroups(valid);
  },
}));
