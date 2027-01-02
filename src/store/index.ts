import { create } from 'zustand';
import { parseMaybeJson } from '../utils/json';
import { fetchWithTimeout } from '../utils/network';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppSettings, Member } from '../types';
import { APP_VERSION } from '../constants';
import { IS_PLUS_BUILD } from '../constants/channel';
import { DEFAULT_SETTINGS } from '../services/settings';
import { fetchLatestUpdateManifest, UPDATE_DOWNLOAD_PAGE } from '../utils/appUpdate';
import { parseAnnouncementSeenStorage } from '../utils/announcement';
import {
  UpdateCache,
  evaluateUpdateFromCache,
  isNewerVersion,
  isSameVersion,
  localTodayKey,
  parseUpdateCache,
  shouldPromptDailyUpdate,
} from '../utils/updateCache';

export { localTodayKey, parseUpdateCache, isNewerVersion, isSameVersion };

interface SettingsState {
  settings: AppSettings;
  hydrated: boolean;
  setSettings: (patch: Partial<AppSettings>) => void;
  setHydrated: (hydrated: boolean) => void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  settings: { ...DEFAULT_SETTINGS },
  hydrated: false,
  setSettings: (patch) => set((state) => ({ settings: { ...state.settings, ...patch } })),
  setHydrated: (hydrated) => set({ hydrated }),
}));

interface MemberState {
  members: Member[];
  membersLoaded: boolean;
  setMembers: (members: Member[]) => void;
  updateMemberRoomIds: (
    channelId: string,
    patch: Partial<Pick<Member, 'serverId' | 'channelId' | 'yklzId'>>,
  ) => void;

  batchUpdateSmallRooms: (updates: Array<{ channelId: string; yklzId: string }>) => void;

  patchMemberByUserId: (
    memberId: string,
    patch: Partial<Pick<Member, 'serverId' | 'channelId' | 'yklzId' | 'roomId' | 'liveRoomId'>>,
  ) => void;
}

function applyMemberPatch<K extends keyof Member>(
  member: Member,
  patch: Partial<Pick<Member, K>>,
): Member {
  let changed = false;
  const definedPatch: Partial<Pick<Member, K>> = {};
  for (const key of Object.keys(patch) as K[]) {
    const nextVal = patch[key];
    if (nextVal !== undefined) {
      definedPatch[key] = nextVal;
      if (member[key] !== nextVal) changed = true;
    }
  }
  return changed ? { ...member, ...definedPatch } : member;
}

export const useMemberStore = create<MemberState>((set) => ({
  members: [],
  membersLoaded: false,
  setMembers: (members) => set({ members, membersLoaded: true }),
  updateMemberRoomIds: (channelId, patch) =>
    set((state) => {
      const targetChannelId = String(channelId);
      let changed = false;
      const nextMembers = state.members.map((member) => {
        if (String(member.channelId) !== targetChannelId) return member;
        const updated = applyMemberPatch(member, patch);
        if (updated !== member) changed = true;
        return updated;
      });
      return changed ? { members: nextMembers } : state;
    }),
  batchUpdateSmallRooms: (updates) => {
    if (!updates.length) return;
    const byChannel = new Map<string, string>();
    for (const item of updates) {
      if (item.channelId && item.yklzId) byChannel.set(String(item.channelId), item.yklzId);
    }
    if (!byChannel.size) return;
    set((state) => {
      let changed = false;
      const nextMembers = state.members.map((member) => {
        const yklzId = byChannel.get(String(member.channelId));
        if (yklzId && member.yklzId !== yklzId) {
          changed = true;
          return { ...member, yklzId };
        }
        return member;
      });
      return changed ? { members: nextMembers } : state;
    });
  },
  patchMemberByUserId: (memberId, patch) =>
    set((state) => {
      const targetMemberId = String(memberId);
      let changed = false;
      const nextMembers = state.members.map((member) => {
        if (String(member.id) !== targetMemberId) return member;
        const updated = applyMemberPatch(member, patch);
        if (updated !== member) changed = true;
        return updated;
      });
      return changed ? { members: nextMembers } : state;
    }),
}));

export function toastDurationMs(message: string): number {
  return Math.min(5000, Math.max(2200, 1500 + message.length * 28));
}

export function shouldRenderToast(params: {
  message: string;
  toastId: number;
  passive: boolean;
  mountedToastId: number;
}): boolean {
  return Boolean(params.message) && (!params.passive || params.toastId > params.mountedToastId);
}

let toastFailsafeTimer: ReturnType<typeof setTimeout> | null = null;
function clearToastFailsafeTimer() {
  if (toastFailsafeTimer) {
    clearTimeout(toastFailsafeTimer);
    toastFailsafeTimer = null;
  }
}

export interface ToastAction {
  label: string;
  onPress: () => void;
}

interface UiState {
  tabBarHiddenByRoute: { Media: boolean; Rooms: boolean };
  toastMessage: string;
  toastTone: 'success' | 'error' | 'info' | null;
  toastAction: ToastAction | null;
  toastId: number;

  screenBackdrop: { uri: string; scrim: string } | null;
  pmUnread: number;
  flipUnread: number;
  setTabBarHidden: (hidden: boolean, route: 'Media' | 'Rooms') => void;
  showToast: (message: string, tone?: 'success' | 'error' | 'info', action?: ToastAction) => void;
  hideToast: (expectedId?: number) => void;
  setScreenBackdrop: (v: { uri: string; scrim: string } | null) => void;
  setPmUnread: (count: number) => void;
  setFlipUnread: (count: number) => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  tabBarHiddenByRoute: { Media: false, Rooms: false },
  toastMessage: '',
  toastTone: null,
  toastAction: null,
  toastId: 0,
  screenBackdrop: null,
  pmUnread: 0,
  flipUnread: 0,
  setTabBarHidden: (hidden, route) =>
    set((state) =>
      state.tabBarHiddenByRoute[route] === hidden
        ? state
        : { tabBarHiddenByRoute: { ...state.tabBarHiddenByRoute, [route]: hidden } },
    ),
  showToast: (message, tone, action) => {
    clearToastFailsafeTimer();
    const text = String(message || '').trim();
    if (!text) {
      set({ toastMessage: '', toastTone: null, toastAction: null });
      return;
    }
    const nextId = get().toastId + 1;
    const validAction =
      action && action.label && typeof action.onPress === 'function' ? action : null;
    set({
      toastMessage: text,
      toastTone: tone ?? null,
      toastAction: validAction,
      toastId: nextId,
    });
    toastFailsafeTimer = setTimeout(
      () => {
        toastFailsafeTimer = null;
        get().hideToast(nextId);
      },
      toastDurationMs(text) + (validAction ? 1400 : 600),
    );
    if (typeof (toastFailsafeTimer as any)?.unref === 'function') {
      (toastFailsafeTimer as any).unref();
    }
  },
  hideToast: (expectedId) => {
    if (expectedId !== undefined && get().toastId !== expectedId) return;
    clearToastFailsafeTimer();
    set({ toastMessage: '', toastTone: null, toastAction: null });
  },
  setScreenBackdrop: (v) =>
    set((state) => {
      const prev = state.screenBackdrop;
      if (prev === v) return state;
      if (prev && v && prev.uri === v.uri && prev.scrim === v.scrim) return state;
      return { screenBackdrop: v };
    }),
  setPmUnread: (count) =>
    set((state) => {
      const normalized = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
      return state.pmUnread === normalized ? state : { pmUnread: normalized };
    }),
  setFlipUnread: (count) =>
    set((state) => {
      const normalized = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
      return state.flipUnread === normalized ? state : { flipUnread: normalized };
    }),
}));

const ANNOUNCEMENT_SEEN_KEY = 'yaya_announcement_seen';

interface AnnouncementState {
  seenIds: string[];
  seenCounts: Record<string, number>;
  lastFetched: number;
  hydrated: boolean;
  markSeen: (id: string) => void;
  recordShow: (key: string) => void;
  setLastFetched: (ts: number) => void;
}

function persistAnnouncementSeen(seenIds: string[], seenCounts: Record<string, number>) {
  AsyncStorage.setItem(
    ANNOUNCEMENT_SEEN_KEY,
    JSON.stringify({ version: 2, seenIds, seenCounts }),
  ).catch(() => {});
}

export const useAnnouncementStore = create<AnnouncementState>((set) => ({
  seenIds: [],
  seenCounts: {},
  lastFetched: 0,
  hydrated: false,
  markSeen: (id) =>
    set((state) => {
      const key = String(id || '').trim();
      if (!key) return state;
      const alreadySeen = state.seenIds.includes(key) && (state.seenCounts[key] || 0) >= 1;
      if (alreadySeen) return state;
      const nextIds = state.seenIds.includes(key) ? state.seenIds : [...state.seenIds, key];
      const nextCounts = {
        ...state.seenCounts,
        [key]: Math.max(state.seenCounts[key] || 0, 1),
      };
      persistAnnouncementSeen(nextIds, nextCounts);
      return { seenIds: nextIds, seenCounts: nextCounts };
    }),
  recordShow: (key) =>
    set((state) => {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) return state;
      const nextIds = state.seenIds.includes(cleanKey)
        ? state.seenIds
        : [...state.seenIds, cleanKey];
      const nextCounts = {
        ...state.seenCounts,
        [cleanKey]: Math.max(state.seenCounts[cleanKey] || 0, 0) + 1,
      };
      persistAnnouncementSeen(nextIds, nextCounts);
      return { seenIds: nextIds, seenCounts: nextCounts };
    }),
  setLastFetched: (ts) => set({ lastFetched: ts }),
}));

AsyncStorage.getItem(ANNOUNCEMENT_SEEN_KEY)
  .then((raw) => {
    const { seenIds, seenCounts } = parseAnnouncementSeenStorage(raw);
    if (seenIds.length || Object.keys(seenCounts).length) {
      useAnnouncementStore.setState({ seenIds, seenCounts });
    }
  })
  .catch(() => {})
  .finally(() => {
    useAnnouncementStore.setState({ hydrated: true });
  });

const GITHUB_RELEASES_URL =
  'https://api.github.com/repos/Xenia0922/yaya_msg_mobile/releases/latest';

const GITHUB_RELEASES_PAGE = 'https://github.com/Xenia0922/yaya_msg_mobile/releases/latest';

const UPDATE_TIMEOUT = 4500;
const UPDATE_STALE_R2_GH_TIMEOUT = 3500;

const UPDATE_LAST_CHECK_KEY = 'yaya_update_last_check';
const UPDATE_PROMPT_DATE_KEY = 'yaya_update_prompt_date';

export type UpdateCheckStatus = 'idle' | 'checking' | 'done' | 'error';

interface UpdateState {
  hasUpdate: boolean;

  latestVersion: string;

  latestUrl: string;

  releaseNotes: string;

  lastCheckedAt: number;

  lastCheckedDate: string;

  checkStatus: UpdateCheckStatus;

  pendingDailyPrompt: boolean;
  checkUpdate: (force?: boolean) => Promise<boolean>;
  markDailyPromptShown: () => Promise<void>;
}

let updateChecking = false;
let updateCheckSeq = 0;

export const useUpdateStore = create<UpdateState>((set) => ({
  hasUpdate: false,
  latestVersion: '',
  latestUrl: '',
  releaseNotes: '',
  lastCheckedAt: 0,
  lastCheckedDate: '',
  checkStatus: 'idle',
  pendingDailyPrompt: false,

  markDailyPromptShown: async () => {
    const today = localTodayKey();
    set({ pendingDailyPrompt: false });
    await AsyncStorage.setItem(UPDATE_PROMPT_DATE_KEY, today).catch(() => {});
  },

  checkUpdate: async (force = false) => {
    if (IS_PLUS_BUILD) {
      set({
        hasUpdate: false,
        latestVersion: '',
        latestUrl: '',
        releaseNotes: '',
        lastCheckedAt: Date.now(),
        lastCheckedDate: localTodayKey(),
        checkStatus: 'done',
        pendingDailyPrompt: false,
      });
      return false;
    }

    if (updateChecking && !force) return false;

    updateChecking = true;
    const seq = ++updateCheckSeq;
    set({ checkStatus: 'checking' });
    const { lastCheckedAt } = useUpdateStore.getState();
    const today = localTodayKey();

    const pairs = await AsyncStorage.multiGet([
      UPDATE_LAST_CHECK_KEY,
      UPDATE_PROMPT_DATE_KEY,
    ]).catch(() => [] as [string, string | null][]);
    const cacheRaw = pairs.find(([k]) => k === UPDATE_LAST_CHECK_KEY)?.[1] ?? null;
    const promptedDate = pairs.find(([k]) => k === UPDATE_PROMPT_DATE_KEY)?.[1] ?? '';
    const cached = parseUpdateCache(cacheRaw);

    if (!force && cached.checkedDate === today) {
      const evaluated = evaluateUpdateFromCache(
        cached,
        APP_VERSION,
        promptedDate,
        today,
        UPDATE_DOWNLOAD_PAGE,
      );
      if (seq === updateCheckSeq) {
        set({
          ...evaluated,
          lastCheckedAt: cached.checkedAt || lastCheckedAt,
          lastCheckedDate: today,
          checkStatus: 'done',
        });
        updateChecking = false;
      }
      return evaluated.hasUpdate;
    }

    const commit = (
      has: boolean,
      tag: string,
      url: string,
      notes: string,
      persist: boolean,
      status: UpdateCheckStatus,
    ) => {
      if (seq !== updateCheckSeq) return;
      const now = Date.now();
      set({
        hasUpdate: has,
        latestVersion: has ? tag : '',
        latestUrl: has ? url : '',
        releaseNotes: has ? notes : '',
        lastCheckedAt: now,
        lastCheckedDate: persist ? today : cached.checkedDate,
        checkStatus: status,
        pendingDailyPrompt: shouldPromptDailyUpdate({
          hasUpdate: has,
          force,
          promptedDate,
          today,
        }),
      });
      if (persist) {
        const nextCache: UpdateCache = {
          checkedDate: today,
          checkedAt: now,
          latestTag: tag,
          latestUrl: url,
          releaseNotes: notes,
        };
        AsyncStorage.setItem(UPDATE_LAST_CHECK_KEY, JSON.stringify(nextCache)).catch(() => {});
      }
    };

    try {
      let tag = '';
      let notes = '';
      const r2Manifest = await fetchLatestUpdateManifest(4500, { bypassCache: force });
      if (r2Manifest?.version) {
        tag = r2Manifest.version;
        notes = r2Manifest.notes;
      }

      const r2HasNewer = !!tag && isNewerVersion(tag, APP_VERSION);
      const r2Aligned = !!tag && isSameVersion(tag, APP_VERSION);
      // 优先走 R2 清单实现国内直连秒开；仅当 R2 拉取失败或 R2 版本落后于本机时才回退 GitHub，
      // 避免手动点「检查更新」已是最新版时再阻塞等待 18 秒 GitHub 超时。
      if (!r2HasNewer && (!tag || !r2Aligned)) {
        try {
          let ghTag = '';
          let ghNotes = '';
          const apiTimeout = tag ? UPDATE_STALE_R2_GH_TIMEOUT : UPDATE_TIMEOUT;
          try {
            const res = await fetchWithTimeout(
              GITHUB_RELEASES_URL,
              {
                headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'yaya-msg-mobile' },
              },
              apiTimeout,
            );
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data: any = parseMaybeJson(await res.text());
            ghTag = String(data.tag_name || data.name || '');
            ghNotes = typeof data.body === 'string' ? data.body.trim() : '';
          } catch {
            // 仅在 R2 也完全失败时才回退 GitHub HTML 页，避免双次超时拖慢响应。
            if (!tag) {
              const UA =
                'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';
              const page = await fetchWithTimeout(
                GITHUB_RELEASES_PAGE,
                { headers: { 'User-Agent': UA } },
                UPDATE_TIMEOUT,
              );
              if (!page.ok) throw new Error(`HTTP ${page.status}`);
              const finalUrl = page.url || GITHUB_RELEASES_PAGE;
              const tagMatch = finalUrl.match(/\/releases\/tag\/([^/?#]+)/);
              ghTag = tagMatch ? decodeURIComponent(tagMatch[1]) : '';
              if (!ghTag) throw new Error('page missing tag');
            }
          }
          if (ghTag && (!tag || isNewerVersion(ghTag, tag))) {
            tag = ghTag;
            notes = ghNotes;
          }
        } catch (ghErr) {
          if (!tag) throw ghErr;
        }
      }

      const has = !!tag && isNewerVersion(tag, APP_VERSION);
      commit(has, tag, has ? UPDATE_DOWNLOAD_PAGE : '', has ? notes : '', true, 'done');
      return has;
    } catch {
      const cachedHas = !!cached.latestTag && isNewerVersion(cached.latestTag, APP_VERSION);
      if (cachedHas) {
        commit(
          true,
          cached.latestTag,
          cached.latestUrl || UPDATE_DOWNLOAD_PAGE,
          cached.releaseNotes,
          false,
          'done',
        );
        return true;
      }
      commit(false, '', '', '', false, 'error');
      return false;
    } finally {
      if (seq === updateCheckSeq) updateChecking = false;
    }
  },
}));
