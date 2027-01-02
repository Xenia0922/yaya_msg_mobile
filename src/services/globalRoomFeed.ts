import {
  chatroomConnectChannelAuto,
  chatroomDisconnectChannel,
  chatroomFetchChannelHistory,
  isPocketNimChatroomAvailable,
  onChatroomChannelMessage,
  onChatroomChannelStatus,
  type ChatroomChannelNativeMessage,
  type ChatroomNativeState,
} from '../native/PocketNimChatroom';
import type { NativeGlobalFeedSpoolItem } from '../native/PushNotify';
import { loadNimCredentials } from './pocketNim/credentials';
import { getNimSessionEpoch, subscribeNimSession } from './pocketNim/session';
import { useMemberStore, useSettingsStore } from '../store';
import { normalizePocketToken } from '../utils/pocketToken';
import { logInfo, logWarn } from '../utils/runtimeLog';
import type { Member } from '../types';

export const GLOBAL_FEED_ROOM_ID = '59260116';
export const GLOBAL_FEED_CHANNEL_KEY = 'global:59260116';
const POCKET_NIM_APP_KEY = '632feff1f4c838541ab75195d1ceb3fa';
const STORAGE_KEY = 'yaya_global_feed_cache_v1';
const MAX_FEED_ITEMS = 1200;
const PERSIST_MAX_FEED_ITEMS = 300;
const SEED_HISTORY_LIMIT = 35;
const SEED_RETRY_LIMIT = 20;
const LOAD_MORE_HISTORY_LIMIT = 40;
const PERSIST_DEBOUNCE_MS = 3000;
const QCHAT_BACKFILL_MAX_ROOMS = 12;
const QCHAT_BACKFILL_PER_ROOM_LIMIT = 15;
const QCHAT_BACKFILL_CONCURRENCY = 3;
const QCHAT_BACKFILL_COOLDOWN_MS = 30_000;
const SEMANTIC_DEDUP_WINDOW_MS = 4_000;

export interface GlobalFeedItem {
  id: string;
  serverId: string;
  channelId: string;
  starName: string;
  memberName?: string;
  memberId?: string;
  avatar?: string;
  team?: string;
  groupName?: string;
  teamColor?: string;
  msg: string;
  msgType: number;
  time: number;
}

const FEED_GROUP_PREFIX_RE = /^(?:SNH48|GNZ48|BEJ48|CKG48|CGT48|SHY48|IDFT)[-_ ]+/i;

export function formatFeedRealName(rawName: string | undefined | null): string {
  const cleaned = String(rawName || '').trim();
  if (!cleaned) return '';
  const stripped = cleaned.replace(FEED_GROUP_PREFIX_RE, '').trim();
  return stripped || cleaned;
}

export interface GlobalFeedSnapshot {
  items: GlobalFeedItem[];
  status: ChatroomNativeState;
  error: string;
  lastUpdatedAt: number;
  loadingMore: boolean;
  hasMoreHistory: boolean;
}

export interface ParseGlobalFeedOptions {
  isRealtime?: boolean;
}

type SnapshotListener = (snapshot: GlobalFeedSnapshot) => void;
type RealtimeItemListener = (item: GlobalFeedItem) => void;

type AsyncStorageLike = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

function getAsyncStorage(): AsyncStorageLike | null {
  try {
    const mod = require('@react-native-async-storage/async-storage');
    const storage = mod?.default ?? mod;
    if (
      storage &&
      typeof storage.getItem === 'function' &&
      typeof storage.setItem === 'function' &&
      typeof storage.removeItem === 'function'
    ) {
      return storage as AsyncStorageLike;
    }
  } catch {
    // Graceful no-op in isolated unit-test sandboxes without AsyncStorage mock
  }
  return null;
}

type AppStateLike = {
  currentState?: string;
  addEventListener?: (
    type: 'change',
    listener: (nextState: string) => void,
  ) => { remove?: () => void } | void;
};

function getAppState(): AppStateLike | null {
  try {
    const mod = require('react-native');
    const appState = mod?.AppState;
    if (appState && typeof appState.addEventListener === 'function') {
      return appState as AppStateLike;
    }
  } catch {
    // Graceful no-op in isolated unit-test sandboxes without react-native mock
  }
  return null;
}

export function formatGlobalFeedSnippet(msg: string, msgType: number): string {
  const cleaned = String(msg || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned) return cleaned;
  switch (msgType) {
    case 1:
      return '[图片]';
    case 2:
      return '[语音]';
    case 3:
      return '[视频]';
    case 4:
      return '[翻牌回复]';
    case 5:
      return '[表情]';
    case 6:
      return '[直播通知]';
    case 7:
      return '[回复消息]';
    default:
      return '[房间动态]';
  }
}

function parseJsonObject(raw: string | undefined | null): Record<string, any> | null {
  const text = String(raw || '').trim();
  if (!text || text === '{}' || !text.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function resolveFeedTimestamp(
  payload: Record<string, any>,
  rawTime: unknown,
  isRealtime: boolean,
): number {
  const candidates: unknown[] = [
    payload.msgTime,
    payload.time,
    payload.commentTime,
    payload.ctime,
    rawTime,
  ];
  const upperBound = Date.now() + 300_000;

  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    if (typeof candidate === 'number') {
      if (Number.isFinite(candidate)) {
        if (candidate > 1e12 && candidate < upperBound) return Math.floor(candidate);
        if (candidate > 1e9 && candidate < 1e11) return Math.floor(candidate * 1000);
      }
      continue;
    }
    if (typeof candidate === 'string') {
      const s = candidate.trim();
      if (!s) continue;
      if (/^-?\d+(?:\.\d+)?$/.test(s)) {
        const n = Number(s);
        if (Number.isFinite(n)) {
          if (n > 1e12 && n < upperBound) return Math.floor(n);
          if (n > 1e9 && n < 1e11) return Math.floor(n * 1000);
        }
        continue;
      }
      if (s.includes('-') || s.includes('/') || s.includes('T')) {
        let parsed = Date.parse(s.replace(' ', 'T'));
        if (!Number.isFinite(parsed)) {
          parsed = Date.parse(s);
        }
        if (Number.isFinite(parsed) && parsed > 1_500_000_000_000) {
          return Math.floor(parsed);
        }
      }
    }
  }

  return isRealtime ? Date.now() : 0;
}

export function inferFeedMsgType(msgType: number, msg: string): number {
  const text = String(msg || '').trim();
  // 成员回复粉丝消息 / 礼物回复（非翻牌）：区分于真正的付费翻牌（msgType=4）
  if (/^\[(?:回复|礼物回复)(?:消息)?\]$/i.test(text)) return 7;
  if (
    (msgType === 0 || msgType === 4) &&
    text &&
    !/翻牌/.test(text) &&
    /^(?:\[回复|\[礼物回复|回复[\s:：]|@)/i.test(text)
  ) {
    return 7;
  }
  if (typeof msgType === 'number' && Number.isFinite(msgType) && msgType > 0) {
    return msgType;
  }
  if (!text) return 0;
  if (/^\[(?:图片|照片|相片|图)(?:消息|分享)?\]$/i.test(text)) return 1;
  if (/^\[(?:语音|音频)(?:消息|分享)?\]$/i.test(text)) return 2;
  if (/^\[(?:视频|小视频|短视频)(?:消息|分享)?\]$/i.test(text)) return 3;
  if (/^\[(?:翻牌|付费翻牌)[^\]]*\]$/i.test(text)) return 4;
  if (/^\[(?:表情|动画表情|贴纸)(?:消息)?\]$/i.test(text)) return 5;
  if (/^\[(?:直播|电台|开播)[^\]]*\]$/i.test(text)) return 6;
  return 0;
}

function normalizeFeedMsgType(rawType: unknown): number {
  if (typeof rawType === 'number' && Number.isFinite(rawType)) return rawType;
  const str = String(rawType ?? '').trim();
  if (!str) return 0;
  const num = Number(str);
  if (Number.isFinite(num)) return num;
  const upper = str.toUpperCase();
  if (upper.includes('IMAGE') || upper.includes('PIC') || upper.includes('PHOTO')) return 1;
  if (upper.includes('VOICE') || upper.includes('AUDIO')) return 2;
  if (upper.includes('VIDEO')) return 3;
  if (upper.includes('FLIP')) return 4;
  if (upper.includes('REPLY') || upper.includes('COMMENT')) return 7;
  if (upper.includes('EXPRESS') || upper.includes('EMOJI') || upper.includes('STICKER')) return 5;
  if (upper.includes('LIVE')) return 6;
  return 0;
}

export function resolveMemberForFeed(
  members: Member[],
  serverId: string,
  channelId: string,
  starName: string,
  ownerId?: string,
): Member | undefined {
  if (!members.length) return undefined;
  const cleanOwnerId = String(ownerId || '').trim();
  if (cleanOwnerId) {
    const byOwner = members.find((m) => String(m.id) === cleanOwnerId);
    if (byOwner) return byOwner;
  }
  if (channelId) {
    const byChannel = members.find(
      (m) => String(m.channelId) === channelId || String(m.yklzId) === channelId,
    );
    if (byChannel) return byChannel;
  }
  if (serverId) {
    const byServer = members.find((m) => String(m.serverId) === serverId);
    if (byServer) return byServer;
  }
  if (starName) {
    const exact = members.find((m) => m.ownerName === starName);
    if (exact) return exact;
    const shortName = starName.includes('-') ? starName.split('-').pop() || '' : starName;
    if (shortName) {
      return members.find(
        (m) => m.ownerName === shortName || m.ownerName.endsWith(`-${shortName}`),
      );
    }
  }
  return undefined;
}

export function parseGlobalFeedMessage(
  raw: Pick<
    ChatroomChannelNativeMessage,
    'uuid' | 'text' | 'ext' | 'customRaw' | 'time' | 'fromNick' | 'msgType'
  >,
  members: Member[] = [],
  options?: ParseGlobalFeedOptions,
): GlobalFeedItem | null {
  const payload = parseJsonObject(raw.ext) || parseJsonObject(raw.customRaw);
  if (!payload) return null;

  const ownerId = String(payload.ownerId || payload.owner_id || payload.memberId || '').trim();
  const serverId = String(payload.serverId || payload.server_id || '').trim();
  const channelId = String(
    payload.targetId || payload.channelId || payload.channel_id || '',
  ).trim();
  const starName = String(payload.starName || payload.star_name || raw.fromNick || '').trim();
  const rawMsg = String(payload.msg ?? payload.body ?? payload.content ?? raw.text ?? '').trim();
  const msgType = inferFeedMsgType(
    normalizeFeedMsgType(payload.msgType ?? payload.msg_type ?? raw.msgType ?? 0),
    rawMsg,
  );

  if (!starName && !channelId && !serverId && !ownerId) return null;

  const matched = resolveMemberForFeed(members, serverId, channelId, starName, ownerId);
  const stableTimePart = resolveFeedTimestamp(payload, raw.time, false);
  const time = stableTimePart > 0 ? stableTimePart : options?.isRealtime ? Date.now() : 0;
  const id =
    String(raw.uuid || '').trim() ||
    `${serverId || 's'}-${channelId || 'c'}-${stableTimePart}-${starName}-${rawMsg.slice(0, 24)}`;

  const realMemberName = formatFeedRealName(matched?.ownerName) || formatFeedRealName(starName);

  return {
    id,
    serverId: serverId || String(matched?.serverId || ''),
    channelId: channelId || String(matched?.channelId || ''),
    starName: starName || matched?.ownerName || '',
    memberName: realMemberName || undefined,
    memberId: matched?.id ? String(matched.id) : ownerId || undefined,
    avatar: matched?.avatar || undefined,
    team: matched?.team || undefined,
    groupName: matched?.groupName || undefined,
    teamColor: matched?.teamColor || matched?.groupColor || undefined,
    msg: formatGlobalFeedSnippet(rawMsg, msgType),
    msgType,
    time,
  };
}

let items: GlobalFeedItem[] = [];
let status: ChatroomNativeState = 'idle';
let errorMessage = '';
let lastUpdatedAt = 0;
let loadingMore = false;
let hasMoreHistory = true;

let retainerCount = 0;
let connectInFlight: Promise<void> | null = null;
let connectSeq = 0;
let loadMoreCooldownUntil = 0;
let loadMoreFailStreak = 0;
let hydrateInFlight: Promise<void> | null = null;
let loadMoreInFlight: Promise<number> | null = null;
let qchatBackfillInFlight: Promise<number> | null = null;
let lastQChatBackfillAt = 0;
let lastQChatBackfillKey = '';
let hasHydrated = false;
let offMessage: (() => void) | null = null;
let offStatus: (() => void) | null = null;
let stopTimer: ReturnType<typeof setTimeout> | null = null;
let bgStopTimer: ReturnType<typeof setTimeout> | null = null;
let seedRetryTimer: ReturnType<typeof setTimeout> | null = null;
let seedRetryResolve: (() => void) | null = null;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function clearSeedRetryTimer(): void {
  if (seedRetryTimer) {
    clearTimeout(seedRetryTimer);
    seedRetryTimer = null;
  }
  if (seedRetryResolve) {
    const fn = seedRetryResolve;
    seedRetryResolve = null;
    fn();
  }
}
let boundAccid = '';
let sessionBound = false;
let appStateBound = false;

const snapshotListeners = new Set<SnapshotListener>();
const realtimeListeners = new Set<RealtimeItemListener>();

function buildSnapshot(): GlobalFeedSnapshot {
  return {
    items,
    status,
    error: errorMessage,
    lastUpdatedAt,
    loadingMore,
    hasMoreHistory,
  };
}

function notifySnapshotNow(): void {
  if (notifyTimer) {
    clearTimeout(notifyTimer);
    notifyTimer = null;
  }
  const snap = buildSnapshot();
  snapshotListeners.forEach((cb) => {
    try {
      cb(snap);
    } catch {}
  });
}

function notifySnapshot(immediate = false): void {
  if (immediate) {
    notifySnapshotNow();
    return;
  }
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    notifySnapshotNow();
  }, 120);
}

async function persistFeedItemsNow(): Promise<void> {
  const storage = getAsyncStorage();
  if (!storage) return;
  try {
    await storage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, PERSIST_MAX_FEED_ITEMS)));
  } catch {}
}

function schedulePersist(): void {
  if (!getAsyncStorage()) return;
  if (persistTimer) {
    clearTimeout(persistTimer);
  }
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistFeedItemsNow();
  }, PERSIST_DEBOUNCE_MS);
}

function isValidStoredItem(raw: unknown): raw is GlobalFeedItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    item.id.trim().length > 0 &&
    typeof item.starName === 'string' &&
    typeof item.msg === 'string' &&
    typeof item.msgType === 'number' &&
    Number.isFinite(item.msgType) &&
    typeof item.time === 'number' &&
    Number.isFinite(item.time) &&
    item.time >= 0
  );
}

export async function hydrateGlobalRoomFeed(): Promise<void> {
  if (hasHydrated) return;
  if (hydrateInFlight) return hydrateInFlight;
  const storage = getAsyncStorage();
  if (!storage) {
    hasHydrated = true;
    return;
  }
  const epoch = getNimSessionEpoch();
  hydrateInFlight = (async () => {
    try {
      const raw = await storage.getItem(STORAGE_KEY);
      if (epoch !== getNimSessionEpoch() || !raw) {
        hasHydrated = true;
        return;
      }
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.items)
          ? parsed.items
          : [];
      const valid = list.filter(isValidStoredItem);
      if (valid.length) {
        mergeItems(valid, false, false);
      }
      hasHydrated = true;
    } catch {
      hasHydrated = true;
    } finally {
      hydrateInFlight = null;
    }
  })();
  return hydrateInFlight;
}

function ensureAppStateBinding(): void {
  if (appStateBound) return;
  const appState = getAppState();
  if (!appState?.addEventListener) return;
  appStateBound = true;
  try {
    appState.addEventListener('change', (nextState: string) => {
      if (nextState === 'background') {
        if (!bgStopTimer && retainerCount > 0) {
          bgStopTimer = setTimeout(() => {
            bgStopTimer = null;
            stopGlobalRoomFeed();
          }, 5_000);
          (bgStopTimer as { unref?: () => void }).unref?.();
        }
      } else if (nextState === 'active') {
        if (bgStopTimer) {
          clearTimeout(bgStopTimer);
          bgStopTimer = null;
        }
        if (retainerCount > 0) {
          void startGlobalRoomFeed();
        }
      }
    });
  } catch {
    appStateBound = false;
  }
}

function ensureSessionBinding(): void {
  ensureAppStateBinding();
  if (sessionBound) return;
  sessionBound = true;
  subscribeNimSession(() => {
    connectSeq += 1;
    clearSeedRetryTimer();
    items = [];
    status = 'idle';
    errorMessage = '';
    lastUpdatedAt = 0;
    loadingMore = false;
    hasMoreHistory = true;
    boundAccid = '';
    connectInFlight = null;
    loadMoreInFlight = null;
    qchatBackfillInFlight = null;
    lastQChatBackfillAt = 0;
    lastQChatBackfillKey = '';
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (bgStopTimer) {
      clearTimeout(bgStopTimer);
      bgStopTimer = null;
    }
    detachNativeListeners();
    chatroomDisconnectChannel(GLOBAL_FEED_CHANNEL_KEY);
    notifySnapshot(true);
    if (retainerCount > 0 && normalizePocketToken(useSettingsStore.getState().settings.p48Token)) {
      void startGlobalRoomFeed();
    }
  });
}

function normalizeFeedDedupBody(msg: string, msgType: number): string {
  const cleaned = String(msg || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (msgType >= 1 && msgType <= 6 && (!cleaned || /^\[[^\]]+\]$/.test(cleaned))) {
    return `__type:${msgType}`;
  }
  return cleaned.slice(0, 64);
}

function findSemanticDuplicateKey(
  byId: Map<string, GlobalFeedItem>,
  candidate: GlobalFeedItem,
): string | null {
  const cid = String(candidate.channelId || '').trim();
  if (!cid || candidate.time <= 0) return null;
  const bodyKey = normalizeFeedDedupBody(candidate.msg, candidate.msgType);
  for (const [key, existing] of byId.entries()) {
    if (String(existing.channelId || '').trim() !== cid) continue;
    if (existing.time <= 0 || Math.abs(existing.time - candidate.time) > SEMANTIC_DEDUP_WINDOW_MS) {
      continue;
    }
    const existingBody = normalizeFeedDedupBody(existing.msg, existing.msgType);
    if (existingBody === bodyKey) return key;
    const isPlaceholderOrEmpty = (body: string) =>
      !body || /^__type:\d+$/.test(body) || /^\[[^\]]+\]$/.test(body);
    if (
      candidate.msgType === existing.msgType &&
      candidate.msgType > 0 &&
      Math.abs(existing.time - candidate.time) <= 2_000 &&
      (isPlaceholderOrEmpty(existingBody) || isPlaceholderOrEmpty(bodyKey))
    ) {
      return key;
    }
  }
  return null;
}

function mergeItems(
  incoming: GlobalFeedItem[],
  emitRealtime: boolean,
  shouldPersist = true,
  immediateNotify = false,
): number {
  if (!incoming.length) return 0;
  const byId = new Map<string, GlobalFeedItem>();
  const prevIds = new Set<string>();
  for (const existing of items) {
    byId.set(existing.id, existing);
    prevIds.add(existing.id);
  }
  const newlyAdded: GlobalFeedItem[] = [];
  for (const next of incoming) {
    const directPrev = byId.get(next.id);
    const semanticKey = directPrev ? null : findSemanticDuplicateKey(byId, next);
    const targetKey = semanticKey || next.id;
    const prev = directPrev || (semanticKey ? byId.get(semanticKey) : undefined);
    if (!prev) {
      byId.set(next.id, next);
      if (emitRealtime) newlyAdded.push(next);
    } else {
      const preferIncomingMsg =
        next.msg &&
        (!prev.msg ||
          (/^\[[^\]]+\]$/.test(prev.msg) && !/^\[[^\]]+\]$/.test(next.msg)) ||
          next.msg.length > prev.msg.length);
      byId.set(targetKey, {
        ...prev,
        ...next,
        id: prev.id,
        serverId: prev.serverId || next.serverId,
        channelId: prev.channelId || next.channelId,
        starName: prev.starName || next.starName,
        memberName: prev.memberName || next.memberName,
        msg: preferIncomingMsg ? next.msg : prev.msg || next.msg,
        msgType: next.msgType > 0 ? next.msgType : prev.msgType,
        time: prev.time > 0 ? prev.time : next.time,
        memberId: prev.memberId || next.memberId,
        avatar: prev.avatar || next.avatar,
        team: prev.team || next.team,
        groupName: prev.groupName || next.groupName,
        teamColor: prev.teamColor || next.teamColor,
      });
    }
  }
  items = Array.from(byId.values())
    .sort((a, b) => b.time - a.time)
    .slice(0, MAX_FEED_ITEMS);
  const retainedIds = new Set<string>();
  let retainedNewCount = 0;
  for (const it of items) {
    retainedIds.add(it.id);
    if (!prevIds.has(it.id)) retainedNewCount += 1;
  }
  lastUpdatedAt = Date.now();
  notifySnapshot(immediateNotify);
  if (shouldPersist) {
    schedulePersist();
  }

  if (emitRealtime && newlyAdded.length) {
    for (const item of newlyAdded) {
      if (!retainedIds.has(item.id)) continue;
      realtimeListeners.forEach((cb) => {
        try {
          cb(item);
        } catch {}
      });
    }
  }
  return retainedNewCount;
}

function attachNativeListeners(): void {
  if (!offMessage) {
    offMessage = onChatroomChannelMessage(GLOBAL_FEED_CHANNEL_KEY, (raw) => {
      const members = useMemberStore.getState().members;
      const parsed = parseGlobalFeedMessage(raw, members, { isRealtime: true });
      if (parsed) {
        mergeItems([parsed], true);
      }
    });
  }
  if (!offStatus) {
    offStatus = onChatroomChannelStatus(GLOBAL_FEED_CHANNEL_KEY, (st) => {
      status = st.state;
      errorMessage = st.state === 'error' ? st.detail || '连接中断' : '';
      notifySnapshot(true);
    });
  }
}

function detachNativeListeners(): void {
  offMessage?.();
  offMessage = null;
  offStatus?.();
  offStatus = null;
}

function getDrainGlobalFeedSpool(): (() => Promise<NativeGlobalFeedSpoolItem[]>) | null {
  try {
    const mod = require('../native/PushNotify');
    if (typeof mod?.drainGlobalFeedSpool === 'function') {
      return mod.drainGlobalFeedSpool as () => Promise<NativeGlobalFeedSpoolItem[]>;
    }
  } catch {
    // Optional in isolated test sandboxes
  }
  return null;
}

type FetchQChatRoomHistoryFn = (params: {
  serverId: string | number;
  channelId: string | number;
  beginTime?: number;
  endTime?: number;
  limit?: number;
  reverse?: boolean;
}) => Promise<Array<Record<string, any>>>;

function getFetchQChatRoomHistory(): FetchQChatRoomHistoryFn | null {
  try {
    const mod = require('./pocketNim/qchat');
    if (typeof mod?.fetchQChatRoomHistory === 'function') {
      return mod.fetchQChatRoomHistory as FetchQChatRoomHistoryFn;
    }
  } catch {
    // Optional in isolated test sandboxes
  }
  return null;
}

const QCHAT_HIDDEN_CONTROL_TYPE_RE =
  /PERSONAL_VOICE|TEAM_VOICE|ESSENCE_OPERATE|DELETE|RECALL|WITHDRAW|MUTE|UNMUTE|BAN|KICK|SYSTEM|NOTIFICATION|TIP|NOTICE|RED_?PACKET|HALLOWEEN_CANDY_FALL|CHRISTMAS_PROGRESS/i;

function qchatMsgToGlobalFeedItem(
  raw: Record<string, any>,
  member: Member,
  channelId: string,
  serverId: string,
): GlobalFeedItem | null {
  const ext = (raw?.ext && typeof raw.ext === 'object' ? raw.ext : {}) as Record<string, any>;
  const attachment = (
    raw?.attachment && typeof raw.attachment === 'object' ? raw.attachment : {}
  ) as Record<string, any>;
  const user = (ext.user && typeof ext.user === 'object' ? ext.user : {}) as Record<string, any>;

  const upperType = String(raw?.messageType || raw?.msgType || attachment?.messageType || '')
    .trim()
    .toUpperCase();
  if (upperType && QCHAT_HIDDEN_CONTROL_TYPE_RE.test(upperType)) return null;

  // 仅保留成员本人发言（过滤粉丝普通消息）
  const roleId = Number(user.roleId ?? ext.roleId ?? 0) || 0;
  const senderUserId = String(user.userId ?? ext.userId ?? '').trim();
  const fromAcc = String(raw?.fromAccount || '')
    .trim()
    .toLowerCase();
  const ownerIds = new Set(
    [member.id, member.userId, member.memberId]
      .map((v) => String(v || '').trim())
      .filter((v) => v && v !== '0'),
  );
  const ownerAccs = new Set(
    [member.accId, member.account]
      .map((v) =>
        String(v || '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  const isMemberSender =
    user.isStar === true ||
    roleId > 1 ||
    (Boolean(senderUserId) && ownerIds.has(senderUserId)) ||
    (Boolean(fromAcc) && ownerAccs.has(fromAcc));
  if (!isMemberSender) return null;

  const ts = Number(raw?.time || 0) || 0;
  if (ts <= 0) return null;

  let textBody = String(raw?.text || '').trim();
  if (!textBody && upperType === 'REPLY') {
    textBody = String(attachment?.replyInfo?.text || attachment?.text || '').trim();
  }
  if (!textBody && upperType.includes('FLIP')) {
    textBody = String(
      attachment?.flipCardInfo?.answer ||
        attachment?.answer ||
        attachment?.question ||
        '[翻牌回复]',
    ).trim();
  }
  if (!textBody && upperType.includes('LIVE')) {
    textBody = String(attachment?.liveInfo?.liveTitle || attachment?.title || '[直播通知]').trim();
  }

  let msgType = normalizeFeedMsgType(upperType);
  if (msgType === 0 && (upperType === 'REPLY' || Boolean(attachment?.replyInfo))) {
    msgType = 7;
  }
  msgType = inferFeedMsgType(msgType, textBody);
  const formattedMsg = formatGlobalFeedSnippet(textBody, msgType);
  const rawId = String(raw?.msgIdClient || raw?.msgIdServer || raw?.uuid || '').trim();
  const id = rawId ? `qchat:${rawId}` : `qchat:${serverId}-${channelId}-${ts}`;
  const starName = member.ownerName || String(raw?.fromNick || user.nickName || '').trim();

  return {
    id,
    serverId,
    channelId,
    starName,
    memberName: formatFeedRealName(starName) || undefined,
    memberId: member.id ? String(member.id) : undefined,
    avatar: member.avatar || undefined,
    team: member.team || undefined,
    groupName: member.groupName || undefined,
    teamColor: member.teamColor || member.groupColor || undefined,
    msg: formattedMsg,
    msgType,
    time: ts,
  };
}

/**
 * 利用 QChat 24/32 直拉关注成员房间的最新成员发言，补齐「仅看关注」与 13/9 历史拉取超时场景。
 */
export async function backfillFollowedGlobalFeedFromQChat(
  followedIds: Iterable<string>,
  options?: { force?: boolean; maxRooms?: number; beforeTime?: number },
): Promise<number> {
  const fetcher = getFetchQChatRoomHistory();
  if (!fetcher) return 0;

  const followedSet = new Set<string>();
  for (const id of followedIds) {
    const clean = String(id || '').trim();
    if (clean) followedSet.add(clean);
  }
  if (followedSet.size === 0) return 0;

  const beforeTime =
    options?.beforeTime && Number.isFinite(options.beforeTime) && options.beforeTime > 0
      ? Math.floor(options.beforeTime)
      : 0;
  const force = options?.force === true;
  const cacheKey = `${Array.from(followedSet).sort().join(',')}:${beforeTime}`;
  const now = Date.now();
  if (
    !force &&
    beforeTime === 0 &&
    lastQChatBackfillKey === cacheKey &&
    now - lastQChatBackfillAt < QCHAT_BACKFILL_COOLDOWN_MS
  ) {
    return 0;
  }
  if (qchatBackfillInFlight) return qchatBackfillInFlight;

  const epoch = getNimSessionEpoch();
  const maxRooms = Math.max(1, Math.min(20, options?.maxRooms ?? QCHAT_BACKFILL_MAX_ROOMS));

  let task: Promise<number> | null = null;
  task = (async () => {
    try {
      const members = useMemberStore.getState().members;
      if (!members.length) return 0;

      // 按在当前动态流里的最近活跃时间 + 在役状态优先排序，挑出最多 maxRooms 个关注房间
      const latestByChannel = new Map<string, number>();
      for (const it of items) {
        const cid = String(it.channelId || '').trim();
        if (!cid) continue;
        const prev = latestByChannel.get(cid) || 0;
        if (it.time > prev) latestByChannel.set(cid, it.time);
      }

      const targets: Array<{ member: Member; serverId: string; channelId: string; score: number }> =
        [];
      const seenChannels = new Set<string>();
      for (const m of members) {
        const candIds = [m.id, m.userId, m.memberId].map((v) => String(v || '').trim());
        if (!candIds.some((id) => id && followedSet.has(id))) continue;
        const sid = String(m.serverId || '').trim();
        const cid = String(m.channelId || '').trim();
        if (!/^[1-9]\d{0,18}$/.test(sid) || !/^[1-9]\d{0,18}$/.test(cid)) continue;
        if (seenChannels.has(cid)) continue;
        seenChannels.add(cid);
        const recent = latestByChannel.get(cid) || 0;
        const activeBonus = m.state === 'active' ? 1 : 0;
        targets.push({ member: m, serverId: sid, channelId: cid, score: recent + activeBonus });
      }
      if (!targets.length) return 0;

      targets.sort((a, b) => b.score - a.score);
      const selected = targets.slice(0, maxRooms);
      const collected: GlobalFeedItem[] = [];
      let cursor = 0;

      const worker = async () => {
        while (cursor < selected.length) {
          if (epoch !== getNimSessionEpoch()) return;
          const idx = cursor;
          cursor += 1;
          const target = selected[idx];
          if (!target) continue;
          try {
            const rawList = await fetcher({
              serverId: target.serverId,
              channelId: target.channelId,
              beginTime: 0,
              endTime: beforeTime > 0 ? Math.max(0, beforeTime - 1) : 0,
              limit: QCHAT_BACKFILL_PER_ROOM_LIMIT,
              reverse: false,
            });
            if (epoch !== getNimSessionEpoch()) return;
            for (const raw of rawList) {
              const converted = qchatMsgToGlobalFeedItem(
                raw,
                target.member,
                target.channelId,
                target.serverId,
              );
              if (converted) collected.push(converted);
            }
          } catch {
            // 单房 QChat 拉取失败不影响其他关注房间
          }
        }
      };

      const workerCount = Math.min(QCHAT_BACKFILL_CONCURRENCY, selected.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      if (epoch !== getNimSessionEpoch()) return 0;

      if (beforeTime === 0) {
        lastQChatBackfillAt = Date.now();
        lastQChatBackfillKey = cacheKey;
      }
      if (!collected.length) return 0;
      const added = mergeItems(collected, false, true, true);
      if (added > 0) {
        logInfo(
          `[globalRoomFeed] QChat 直拉补齐关注成员动态：${added} 条（扫描 ${selected.length} 房）`,
          'nim',
        );
      }
      return added;
    } finally {
      if (qchatBackfillInFlight === task) {
        qchatBackfillInFlight = null;
      }
    }
  })();

  qchatBackfillInFlight = task;
  return task;
}

async function seedHistory(attempt = 0): Promise<{ ok: boolean; error?: unknown }> {
  const epoch = getNimSessionEpoch();
  const seq = connectSeq;
  const reqLimit = attempt === 0 ? SEED_HISTORY_LIMIT : SEED_RETRY_LIMIT;
  try {
    const history = await chatroomFetchChannelHistory(GLOBAL_FEED_CHANNEL_KEY, reqLimit, 0);
    if (epoch !== getNimSessionEpoch()) return { ok: true };
    if (!history.length) return { ok: true };
    const members = useMemberStore.getState().members;
    const parsed = history
      .map((msg) => parseGlobalFeedMessage(msg, members, { isRealtime: false }))
      .filter((x): x is GlobalFeedItem => Boolean(x));
    if (parsed.length) {
      mergeItems(parsed, false, true, true);
      logInfo(`[globalRoomFeed] 13/9 历史预热成功：${parsed.length} 条`, 'nim');
    }
    return { ok: true };
  } catch (e: any) {
    if (epoch !== getNimSessionEpoch() || seq !== connectSeq) {
      return { ok: true };
    }
    const msg = e?.message || String(e);
    const isTransientDisconnect =
      msg.includes('聊天室尚未连接') || msg.includes('聊天室连接已断开');
    const isTimeout = msg.includes('超时');
    if (attempt === 0 && (isTransientDisconnect || isTimeout)) {
      clearSeedRetryTimer();
      const retryDelayMs = isTimeout ? 2_500 : 1_000;
      await new Promise<void>((resolve) => {
        seedRetryResolve = resolve;
        const timer = setTimeout(() => {
          seedRetryTimer = null;
          if (seedRetryResolve === resolve) seedRetryResolve = null;
          resolve();
        }, retryDelayMs);
        seedRetryTimer = timer;
        (timer as { unref?: () => void }).unref?.();
      });
      if (epoch !== getNimSessionEpoch() || seq !== connectSeq) {
        return { ok: true };
      }
      if (status !== 'connected') {
        return { ok: false, error: e };
      }
      return seedHistory(1);
    }
    if (isTimeout) {
      logInfo(`[globalRoomFeed] 13/9 历史预热超时（不影响实时推送）：${msg}`, 'nim');
    } else if (isTransientDisconnect) {
      logInfo(`[globalRoomFeed] 13/9 历史预热中断（等待通道恢复）：${msg}`, 'nim');
    } else {
      logWarn(`[globalRoomFeed] 13/9 历史拉取失败：${msg}`, 'nim');
    }
    return { ok: false, error: e };
  } finally {
    if (attempt === 0 && epoch === getNimSessionEpoch()) {
      historySeedSeq += 1;
    }
  }
}

export async function loadMoreGlobalRoomFeedHistory(): Promise<number> {
  if (loadMoreInFlight) return loadMoreInFlight;
  if (!isPocketNimChatroomAvailable() || status !== 'connected' || !hasMoreHistory) {
    return 0;
  }
  if (Date.now() < loadMoreCooldownUntil) {
    return 0;
  }

  let anchorTime = 0;
  for (const it of items) {
    if (String(it.id || '').startsWith('qchat:')) continue;
    if (it.time > 0 && (anchorTime === 0 || it.time < anchorTime)) {
      anchorTime = it.time;
    }
  }

  loadingMore = true;
  notifySnapshot(true);

  const epoch = getNimSessionEpoch();
  let task: Promise<number> | null = null;
  task = (async () => {
    try {
      const history = await chatroomFetchChannelHistory(
        GLOBAL_FEED_CHANNEL_KEY,
        LOAD_MORE_HISTORY_LIMIT,
        anchorTime,
      );
      if (epoch !== getNimSessionEpoch()) return 0;
      loadMoreFailStreak = 0;
      loadMoreCooldownUntil = 0;
      if (!history.length) {
        hasMoreHistory = false;
        return 0;
      }
      const members = useMemberStore.getState().members;
      const parsed = history
        .map((msg) => parseGlobalFeedMessage(msg, members, { isRealtime: false }))
        .filter((x): x is GlobalFeedItem => Boolean(x));
      if (!parsed.length) {
        hasMoreHistory = false;
        return 0;
      }
      const added = mergeItems(parsed, false);
      if (added === 0) {
        hasMoreHistory = false;
      }
      return added;
    } catch (e: any) {
      if (epoch !== getNimSessionEpoch()) return 0;
      loadMoreFailStreak += 1;
      const backoffMs = loadMoreFailStreak >= 2 ? 120_000 : 30_000;
      loadMoreCooldownUntil = Date.now() + backoffMs;
      logWarn(`[globalRoomFeed] 加载更早历史失败：${e?.message || String(e)}`, 'nim');
      return 0;
    } finally {
      if (loadMoreInFlight === task) {
        loadMoreInFlight = null;
      }
      if (epoch === getNimSessionEpoch()) {
        loadingMore = false;
        notifySnapshot(true);
      }
    }
  })();
  loadMoreInFlight = task;

  return task;
}

export async function clearGlobalFeedHistory(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  items = [];
  lastUpdatedAt = 0;
  loadingMore = false;
  hasMoreHistory = true;
  hasHydrated = true;
  notifySnapshot(true);
  const storage = getAsyncStorage();
  if (storage) {
    try {
      await storage.removeItem(STORAGE_KEY);
    } catch {}
  }
}

let lastConnectSeedError: unknown = null;
let historySeedSeq = 0;
let syncHistorySnapshotInFlight: Promise<GlobalFeedItem[]> | null = null;

export async function startGlobalRoomFeed(): Promise<void> {
  ensureSessionBinding();
  if (!isPocketNimChatroomAvailable()) {
    status = 'error';
    errorMessage = '当前设备暂不支持全团实时通道';
    notifySnapshot(true);
    return;
  }
  if (stopTimer) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
  if (bgStopTimer) {
    clearTimeout(bgStopTimer);
    bgStopTimer = null;
  }
  attachNativeListeners();

  if (connectInFlight) return connectInFlight;

  const epoch = getNimSessionEpoch();
  const seq = connectSeq;
  const retainedAtStart = retainerCount > 0;
  const isStale = () =>
    epoch !== getNimSessionEpoch() ||
    seq !== connectSeq ||
    (retainedAtStart && retainerCount === 0);
  lastConnectSeedError = null;
  const task = (async () => {
    try {
      const creds = await loadNimCredentials();
      if (isStale()) return;
      if (!creds?.accid || !creds?.token) {
        status = 'error';
        errorMessage = '请先登录口袋48账号以连接全团实时动态';
        boundAccid = '';
        notifySnapshot(true);
        return;
      }
      if (status === 'connected' && !errorMessage && boundAccid === creds.accid) {
        if (!items.length) {
          const seedRes = await seedHistory();
          if (!seedRes.ok) lastConnectSeedError = seedRes.error;
        }
        return;
      }
      if (boundAccid && boundAccid !== creds.accid) {
        chatroomDisconnectChannel(GLOBAL_FEED_CHANNEL_KEY);
        items = [];
        hasMoreHistory = true;
      }
      status = 'connecting';
      errorMessage = '';
      notifySnapshot(true);
      await chatroomConnectChannelAuto(
        GLOBAL_FEED_CHANNEL_KEY,
        POCKET_NIM_APP_KEY,
        creds.accid,
        creds.token,
        GLOBAL_FEED_ROOM_ID,
        true,
      );
      if (isStale()) {
        if (seq !== connectSeq || (retainedAtStart && retainerCount === 0)) {
          chatroomDisconnectChannel(GLOBAL_FEED_CHANNEL_KEY);
        }
        return;
      }
      boundAccid = creds.accid;
      status = 'connected';
      errorMessage = '';
      notifySnapshot(true);
      const drainSpool = getDrainGlobalFeedSpool();
      if (drainSpool) {
        void drainSpool()
          .then((spooled) => {
            if (!isStale() && Array.isArray(spooled) && spooled.length) {
              ingestExternalGlobalFeedItems(spooled, { emitRealtime: false });
            }
          })
          .catch(() => {});
      }
      const seedRes = await seedHistory();
      if (isStale()) return;
      if (!seedRes.ok) lastConnectSeedError = seedRes.error;
    } catch (e: any) {
      if (isStale()) return;
      status = 'error';
      errorMessage = e?.message || '全团实时通道连接失败';
      notifySnapshot(true);
      logWarn(`[globalRoomFeed] 连接失败：${errorMessage}`, 'nim');
    }
  })();
  connectInFlight = task;
  void task.finally(() => {
    if (connectInFlight === task) {
      connectInFlight = null;
    }
  });
  return task;
}

export async function refreshGlobalRoomFeed(): Promise<void> {
  hasMoreHistory = true;
  if (status === 'connected' && !errorMessage && boundAccid) {
    const res = await seedHistory();
    if (!res.ok) {
      throw res.error instanceof Error ? res.error : new Error(String(res.error || '历史拉取失败'));
    }
    return;
  }
  connectSeq += 1;
  clearSeedRetryTimer();
  connectInFlight = null;
  chatroomDisconnectChannel(GLOBAL_FEED_CHANNEL_KEY);
  status = 'idle';
  errorMessage = '';
  await startGlobalRoomFeed();
  const snap = getGlobalFeedSnapshot();
  if (snap.status === 'error' || snap.error) {
    throw new Error(snap.error || '全团实时通道连接失败');
  }
  if (lastConnectSeedError) {
    throw lastConnectSeedError instanceof Error
      ? lastConnectSeedError
      : new Error(String(lastConnectSeedError));
  }
}

export function stopGlobalRoomFeed(): void {
  connectSeq += 1;
  clearSeedRetryTimer();
  connectInFlight = null;
  loadMoreFailStreak = 0;
  loadMoreCooldownUntil = 0;
  if (stopTimer) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
  if (bgStopTimer) {
    clearTimeout(bgStopTimer);
    bgStopTimer = null;
  }
  detachNativeListeners();
  chatroomDisconnectChannel(GLOBAL_FEED_CHANNEL_KEY);
  boundAccid = '';
  status = 'disconnected';
  errorMessage = '';
  loadingMore = false;
  notifySnapshot(true);
}

export function retainGlobalRoomFeed(): () => void {
  retainerCount += 1;
  if (stopTimer) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
  void hydrateGlobalRoomFeed();
  void startGlobalRoomFeed();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    retainerCount = Math.max(0, retainerCount - 1);
    if (retainerCount === 0 && !stopTimer) {
      stopTimer = setTimeout(() => {
        stopTimer = null;
        if (retainerCount === 0) {
          stopGlobalRoomFeed();
        }
      }, 15_000);
    }
  };
}

export function subscribeGlobalRoomFeed(listener: SnapshotListener): () => void {
  snapshotListeners.add(listener);
  listener(buildSnapshot());
  return () => {
    snapshotListeners.delete(listener);
  };
}

export function onGlobalFeedRealtimeItem(listener: RealtimeItemListener): () => void {
  realtimeListeners.add(listener);
  return () => {
    realtimeListeners.delete(listener);
  };
}

export const subscribeGlobalRoomFeedRealtime = onGlobalFeedRealtimeItem;

export function ingestExternalGlobalFeedItems(
  rawItems: NativeGlobalFeedSpoolItem[],
  options?: { emitRealtime?: boolean },
): GlobalFeedItem[] {
  ensureSessionBinding();
  if (!Array.isArray(rawItems) || !rawItems.length) return [];
  const members = useMemberStore.getState().members;
  const normalized: GlobalFeedItem[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const ownerId = String(raw.ownerId || '').trim();
    const serverId = String(raw.serverId || '').trim();
    // Preserve exact channelId from spool (including small room yklzId!)
    const channelId = String(raw.channelId || '').trim();
    const starName = String(raw.starName || '').trim();
    const rawMsg = String(raw.msg ?? '').trim();
    if (!starName && !channelId && !serverId && !ownerId) continue;

    const matched = resolveMemberForFeed(members, serverId, channelId, starName, ownerId);
    const msgType = inferFeedMsgType(normalizeFeedMsgType(raw.msgType), rawMsg);
    const numericTime = Number(raw.time);
    const time =
      Number.isFinite(numericTime) && numericTime > 0
        ? numericTime > 1e9 && numericTime < 1e11
          ? Math.floor(numericTime * 1000)
          : Math.floor(numericTime)
        : 0;
    const id =
      String(raw.uuid || '').trim() ||
      `${serverId || 's'}-${channelId || 'c'}-${time}-${starName}-${rawMsg.slice(0, 24)}`;
    const realMemberName = formatFeedRealName(matched?.ownerName) || formatFeedRealName(starName);

    normalized.push({
      id,
      serverId: serverId || String(matched?.serverId || ''),
      channelId: channelId || String(matched?.channelId || ''),
      starName: starName || matched?.ownerName || '',
      memberName: realMemberName || undefined,
      memberId: matched?.id ? String(matched.id) : ownerId || undefined,
      avatar: matched?.avatar || undefined,
      team: matched?.team || undefined,
      groupName: matched?.groupName || undefined,
      teamColor: matched?.teamColor || matched?.groupColor || undefined,
      msg: formatGlobalFeedSnippet(rawMsg, msgType),
      msgType,
      time,
    });
  }
  if (!normalized.length) return [];
  mergeItems(normalized, Boolean(options?.emitRealtime), true);
  notifySnapshot(true);
  return normalized;
}

export async function syncGlobalFeedHistorySnapshotOnce(
  timeoutMs = 8000,
): Promise<GlobalFeedItem[]> {
  if (syncHistorySnapshotInFlight) return syncHistorySnapshotInFlight;

  const task = (async () => {
    if (!isPocketNimChatroomAvailable()) {
      return getGlobalFeedSnapshot().items.slice();
    }
    if (status === 'connected' && !errorMessage && boundAccid && items.length > 0) {
      await seedHistory();
      return getGlobalFeedSnapshot().items.slice();
    }

    const startSeedSeq = historySeedSeq;
    const release = retainGlobalRoomFeed();
    try {
      await new Promise<void>((resolve) => {
        let settled = false;
        let pollTimer: ReturnType<typeof setInterval> | null = null;
        let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
        let unsub: (() => void) | null = null;

        const finish = () => {
          if (settled) return;
          settled = true;
          if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
          if (timeoutTimer) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          if (unsub) {
            unsub();
            unsub = null;
          }
          resolve();
        };

        const checkDone = (snap: GlobalFeedSnapshot) => {
          if (snap.status === 'error') {
            finish();
            return;
          }
          if (snap.status === 'connected' && historySeedSeq > startSeedSeq) {
            finish();
          }
        };

        unsub = subscribeGlobalRoomFeed((snap) => {
          checkDone(snap);
        });

        pollTimer = setInterval(() => {
          checkDone(getGlobalFeedSnapshot());
        }, 120);
        (pollTimer as { unref?: () => void }).unref?.();

        const safeTimeout =
          Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 8000;
        timeoutTimer = setTimeout(finish, safeTimeout);
        (timeoutTimer as { unref?: () => void }).unref?.();
      });
      return getGlobalFeedSnapshot().items.slice();
    } finally {
      release();
    }
  })();

  syncHistorySnapshotInFlight = task;
  void task.finally(() => {
    if (syncHistorySnapshotInFlight === task) {
      syncHistorySnapshotInFlight = null;
    }
  });
  return task;
}

export function getGlobalFeedSnapshot(): GlobalFeedSnapshot {
  return buildSnapshot();
}
