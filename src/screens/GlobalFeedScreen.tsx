import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import Clipboard from '@react-native-clipboard/clipboard';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { AppRefreshControl } from '../components/AppRefreshControl';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { HeaderAction } from '../components/HeaderAction';
import { GlassSurface } from '../components/GlassSurface';
import { PerfFlatList } from '../components/PerfFlatList';
import { GlassSegmented } from '../components/GlassSegmented';
import { SearchBar } from '../components/SearchBar';
import { NetworkImage } from '../components/NetworkImage';
import { EmptyState } from '../components/StateViews';
import { ListBottomSpacer } from '../components/ListBottomSpacer';
import { showDialog } from '../components/AppDialog';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { usePalette, fontFamily, radii, spacing } from '../theme';
import { useI18n } from '../i18n';
import pocketApi from '../api/pocket48';
import {
  fetchFollowedIdsShared,
  hydrateFollowedIdsShared,
  subscribeFollowedIds,
} from '../services/pocketSharedData';
import {
  clearGlobalFeedHistory,
  formatFeedRealName,
  getGlobalFeedSnapshot,
  inferFeedMsgType,
  loadMoreGlobalRoomFeedHistory,
  refreshGlobalRoomFeed,
  retainGlobalRoomFeed,
  subscribeGlobalRoomFeed,
  subscribeGlobalRoomFeedRealtime,
  type GlobalFeedItem,
  type GlobalFeedSnapshot,
} from '../services/globalRoomFeed';
import { enqueueGlobalFeedRoomCache } from '../services/globalFeedRoomCacher';
import { collectMemberCandidateIds, useRoomGroupsStore } from '../services/roomGroups';
import { resolveTeamBadgeColors } from '../utils/members';

const FALLBACK_GROUPS = ['SNH48', 'GNZ48', 'BEJ48', 'CKG48', 'CGT48'];

type MsgTypeFilterKey = 'all' | 'text' | 'image' | 'voice' | 'flip' | 'live';

type EnrichedFeedItem = GlobalFeedItem & {
  displayName: string;
  roomKind?: 'big' | 'small';
};

type FeedListRow =
  | { kind: 'section'; key: string; label: string; count: number }
  | { kind: 'item'; key: string; item: EnrichedFeedItem };

interface SavedFeedUiState {
  scope: 'all' | 'followed';
  selectedTab: string;
  selectedRoomGroupId: string;
  msgTypeFilter: MsgTypeFilterKey;
  keyword: string;
  scrollOffset: number;
  active: boolean;
}

const savedFeedUiState: SavedFeedUiState = {
  scope: 'all',
  selectedTab: 'ALL',
  selectedRoomGroupId: 'ALL',
  msgTypeFilter: 'all',
  keyword: '',
  scrollOffset: 0,
  active: false,
};

function toSourceUrl(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://source.48.cn${s.startsWith('/') ? '' : '/'}${s}`;
}

function formatFeedTime(ts: number): string {
  if (!ts || ts <= 0) return '—';
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}:${ss}`;
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mm}`;
}

function getDateSectionMeta(
  ts: number,
  nowMs: number,
  t: (k: string) => string,
): { key: string; label: string } {
  if (!ts || ts <= 0) {
    return { key: 'unknown', label: t('未知时间') };
  }
  const d = new Date(ts);
  const now = new Date(nowMs);
  const y = d.getFullYear();
  const m = d.getMonth();
  const day = d.getDate();

  if (y === now.getFullYear() && m === now.getMonth() && day === now.getDate()) {
    return { key: 'today', label: t('今天') };
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (y === yesterday.getFullYear() && m === yesterday.getMonth() && day === yesterday.getDate()) {
    return { key: 'yesterday', label: t('昨天') };
  }
  const mo = String(m + 1).padStart(2, '0');
  const da = String(day).padStart(2, '0');
  const label = y === now.getFullYear() ? `${mo}-${da}` : `${y}-${mo}-${da}`;
  return { key: `${y}-${mo}-${da}`, label };
}

function resolveGroupTag(item: GlobalFeedItem): string {
  if (item.groupName) return item.groupName.toUpperCase();
  const prefix = item.starName.split('-')[0]?.trim().toUpperCase() || '';
  if (/^(SNH48|GNZ48|BEJ48|CKG48|CGT48|SHY48)$/.test(prefix)) return prefix;
  return '';
}

function matchesMsgTypeFilter(msgType: number, filter: MsgTypeFilterKey): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'text':
      return msgType === 0 || msgType === 5 || msgType === 7;
    case 'image':
      return msgType === 1;
    case 'voice':
      return msgType === 2;
    case 'flip':
      return msgType === 4;
    case 'live':
      return msgType === 6;
    default:
      return true;
  }
}

function resolveMsgTypeBadge(
  msgType: number,
  t: (k: string) => string,
  isDark: boolean,
): { icon: string; label: string; color: string; bg: string } {
  switch (msgType) {
    case 1:
      return {
        icon: 'image-outline',
        label: t('图片'),
        color: isDark ? '#30D158' : '#248A3D',
        bg: isDark ? 'rgba(48, 209, 88, 0.16)' : 'rgba(52, 199, 89, 0.14)',
      };
    case 2:
      return {
        icon: 'microphone-outline',
        label: t('语音'),
        color: isDark ? '#FF9F0A' : '#C97A00',
        bg: isDark ? 'rgba(255, 159, 10, 0.16)' : 'rgba(255, 159, 10, 0.14)',
      };
    case 3:
      return {
        icon: 'video-outline',
        label: t('视频'),
        color: isDark ? '#BF5AF2' : '#8944AB',
        bg: isDark ? 'rgba(191, 90, 242, 0.16)' : 'rgba(175, 82, 222, 0.12)',
      };
    case 4:
      return {
        icon: 'comment-question-outline',
        label: t('翻牌'),
        color: isDark ? '#FF8FA8' : '#D9436A',
        bg: isDark ? 'rgba(255, 143, 168, 0.18)' : 'rgba(255, 111, 145, 0.14)',
      };
    case 5:
      return {
        icon: 'emoticon-outline',
        label: t('表情'),
        color: isDark ? '#64D2FF' : '#007AFF',
        bg: isDark ? 'rgba(100, 210, 255, 0.16)' : 'rgba(0, 122, 255, 0.12)',
      };
    case 6:
      return {
        icon: 'broadcast',
        label: t('直播'),
        color: isDark ? '#FF453A' : '#D70015',
        bg: isDark ? 'rgba(255, 69, 58, 0.18)' : 'rgba(255, 59, 48, 0.13)',
      };
    case 7:
      return {
        icon: 'reply-outline',
        label: t('回复'),
        color: isDark ? '#5AC8FA' : '#0A84FF',
        bg: isDark ? 'rgba(90, 200, 250, 0.16)' : 'rgba(10, 132, 255, 0.12)',
      };
    default:
      return {
        icon: 'chat-processing-outline',
        label: t('文字'),
        color: isDark ? '#98989D' : '#636366',
        bg: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.05)',
      };
  }
}

export default function GlobalFeedScreen() {
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);
  const isDark = palette.name === 'dark';
  const { t } = useI18n();
  const p48Token = useSettingsStore((s) => s.settings.p48Token);
  const roomCacheLimitMb = useSettingsStore((s) =>
    Number(s.settings.yaya_room_cache_limit_mb ?? 50),
  );
  const members = useMemberStore((s) => s.members);
  const showToast = useUiStore((s) => s.showToast);

  const restoredRef = useRef(savedFeedUiState.active);
  const [snapshot, setSnapshot] = useState<GlobalFeedSnapshot>(() => getGlobalFeedSnapshot());
  const [scope, setScope] = useState<'all' | 'followed'>(() =>
    savedFeedUiState.active ? savedFeedUiState.scope : 'all',
  );
  const [selectedTab, setSelectedTab] = useState<string>(() =>
    savedFeedUiState.active ? savedFeedUiState.selectedTab : 'ALL',
  );
  const [selectedRoomGroupId, setSelectedRoomGroupId] = useState<string>(() =>
    savedFeedUiState.active ? savedFeedUiState.selectedRoomGroupId : 'ALL',
  );
  const [msgTypeFilter, setMsgTypeFilter] = useState<MsgTypeFilterKey>(() =>
    savedFeedUiState.active ? savedFeedUiState.msgTypeFilter : 'all',
  );
  const [keyword, setKeyword] = useState(() =>
    savedFeedUiState.active ? savedFeedUiState.keyword : '',
  );
  const [refreshing, setRefreshing] = useState(false);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [followedSet, setFollowedSet] = useState<Set<string>>(() => new Set());
  const [groupTabs, setGroupTabs] = useState<string[]>(FALLBACK_GROUPS);
  const [unseenCount, setUnseenCount] = useState(0);
  const roomGroups = useRoomGroupsStore((s) => s.groups);
  const roomGroupsLoaded = useRoomGroupsStore((s) => s.loaded);
  const scrollOffsetRef = useRef(savedFeedUiState.active ? savedFeedUiState.scrollOffset : 0);
  const jumpingToRoomRef = useRef(false);

  const { memberById, memberByChannelId, memberByServerId } = useMemo(() => {
    const byId = new Map<string, (typeof members)[number]>();
    const byChan = new Map<string, (typeof members)[number]>();
    const bySrv = new Map<string, (typeof members)[number]>();
    for (const m of members) {
      if (m.id) byId.set(String(m.id), m);
      if (m.channelId) byChan.set(String(m.channelId), m);
      if (m.yklzId) byChan.set(String(m.yklzId), m);
      if (m.serverId) bySrv.set(String(m.serverId), m);
    }
    return { memberById: byId, memberByChannelId: byChan, memberByServerId: bySrv };
  }, [members]);

  const selectedRoomGroupMemberSet = useMemo(() => {
    if (selectedRoomGroupId === 'ALL') return null;
    const grp = roomGroups.find((g) => g.id === selectedRoomGroupId);
    if (!grp) return null;
    const set = new Set<string>();
    for (const rawId of grp.memberIds) {
      const id = String(rawId || '').trim();
      if (!id) continue;
      set.add(id);
      const member = memberById.get(id);
      if (member) {
        for (const candidateId of collectMemberCandidateIds(id, member)) {
          set.add(candidateId);
        }
      }
    }
    return set;
  }, [memberById, roomGroups, selectedRoomGroupId]);

  const listRef = useRef<FlatList<FeedListRow>>(null);
  const isScrolledDownRef = useRef(false);
  const filterStateRef = useRef({
    scope,
    selectedTab,
    selectedRoomGroupMemberSet,
    memberById,
    msgTypeFilter,
    keyword,
    followedSet,
  });
  filterStateRef.current = {
    scope,
    selectedTab,
    selectedRoomGroupMemberSet,
    memberById,
    msgTypeFilter,
    keyword,
    followedSet,
  };

  useEffect(() => {
    if (!restoredRef.current) return;
    restoredRef.current = false;
    savedFeedUiState.active = false;
    const offset = savedFeedUiState.scrollOffset;
    if (offset > 20) {
      const id = setTimeout(() => {
        listRef.current?.scrollToOffset({ offset, animated: false });
      }, 60);
      return () => clearTimeout(id);
    }
    return undefined;
  }, []);

  useEffect(() => {
    return () => {
      if (!jumpingToRoomRef.current) {
        savedFeedUiState.active = false;
        savedFeedUiState.scrollOffset = 0;
      }
    };
  }, []);

  useEffect(() => {
    const offFocus = navigation.addListener('focus', () => {
      jumpingToRoomRef.current = false;
    });
    return offFocus;
  }, [navigation]);

  useEffect(() => {
    void useRoomGroupsStore.getState().hydrate();
  }, []);

  useEffect(() => {
    if (
      roomGroupsLoaded &&
      selectedRoomGroupId !== 'ALL' &&
      !roomGroups.some((g) => g.id === selectedRoomGroupId)
    ) {
      setSelectedRoomGroupId('ALL');
    }
  }, [roomGroups, roomGroupsLoaded, selectedRoomGroupId]);

  const filterMountedRef = useRef(false);
  useEffect(() => {
    if (!filterMountedRef.current) {
      filterMountedRef.current = true;
      return;
    }
    setUnseenCount(0);
    isScrolledDownRef.current = false;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [scope, selectedTab, selectedRoomGroupId, msgTypeFilter]);

  useEffect(() => {
    const unsubSnap = subscribeGlobalRoomFeed(setSnapshot);
    const release = retainGlobalRoomFeed();
    return () => {
      unsubSnap();
      release();
    };
  }, []);

  const cacheRuntimeRef = useRef({
    token: p48Token || '',
    limitMb: roomCacheLimitMb,
    followedSet,
    memberById,
    memberByChannelId,
    memberByServerId,
  });
  cacheRuntimeRef.current = {
    token: p48Token || '',
    limitMb: roomCacheLimitMb,
    followedSet,
    memberById,
    memberByChannelId,
    memberByServerId,
  };

  useEffect(() => {
    const unsubRealtime = subscribeGlobalRoomFeedRealtime((item) => {
      // 全团动态挂机时，收到已关注成员房间的新动态自动在后台增量缓存该房间的完整真实消息
      const rt = cacheRuntimeRef.current;
      if (rt.token && rt.limitMb > 0 && rt.followedSet.size > 0) {
        const matchedMember =
          (item.memberId ? rt.memberById.get(String(item.memberId)) : undefined) ||
          (item.channelId ? rt.memberByChannelId.get(String(item.channelId)) : undefined) ||
          (item.serverId ? rt.memberByServerId.get(String(item.serverId)) : undefined);
        const mid = String(item.memberId || matchedMember?.id || '').trim();
        const cid = String(item.channelId || matchedMember?.channelId || '').trim();
        const sid = String(item.serverId || matchedMember?.serverId || '').trim();
        if (mid && cid && rt.followedSet.has(mid)) {
          enqueueGlobalFeedRoomCache({
            token: rt.token,
            limitMb: rt.limitMb,
            channelId: cid,
            serverId: sid || undefined,
            memberId: mid,
          });
        }
      }

      if (!isScrolledDownRef.current) return;
      const cur = filterStateRef.current;
      if (cur.scope === 'followed' && (!item.memberId || !cur.followedSet.has(item.memberId))) {
        return;
      }
      if (cur.selectedRoomGroupMemberSet) {
        const mid = item.memberId ? String(item.memberId) : '';
        const m = mid ? cur.memberById.get(mid) : undefined;
        const matched =
          (mid && cur.selectedRoomGroupMemberSet.has(mid)) ||
          (m &&
            [m.id, m.userId, m.memberId].some(
              (id) => id && cur.selectedRoomGroupMemberSet?.has(String(id)),
            ));
        if (!matched) return;
      }
      if (cur.selectedTab !== 'ALL') {
        const grp = resolveGroupTag(item);
        const tabUpper = cur.selectedTab.toUpperCase();
        const teamUpper = String(item.team || '').toUpperCase();
        const starUpper = item.starName.toUpperCase();
        if (
          grp !== tabUpper &&
          !teamUpper.includes(tabUpper) &&
          !starUpper.startsWith(`${tabUpper}-`)
        ) {
          return;
        }
      }
      const effectiveMsgType = inferFeedMsgType(item.msgType, item.msg);
      if (!matchesMsgTypeFilter(effectiveMsgType, cur.msgTypeFilter)) {
        return;
      }
      const kw = cur.keyword.trim().toLowerCase();
      if (kw) {
        const hay = `${item.starName} ${item.team || ''} ${item.msg}`.toLowerCase();
        if (!hay.includes(kw)) return;
      }
      setUnseenCount((prev) => prev + 1);
    });
    return () => {
      unsubRealtime();
    };
  }, []);

  // 进入全团动态后，自动将最近活跃的已关注房间加入后台低优先级缓存队列（最多 12 个，60s 冷却防重复）
  const initialSeededTokenRef = useRef('');
  useEffect(() => {
    const token = String(p48Token || '').trim();
    if (!token || roomCacheLimitMb <= 0 || followedSet.size === 0 || !snapshot.items.length) {
      return;
    }
    const seedKey = `${token}:${followedSet.size}`;
    if (initialSeededTokenRef.current === seedKey) return;
    initialSeededTokenRef.current = seedKey;

    const seenChannels = new Set<string>();
    for (let i = 0; i < snapshot.items.length && seenChannels.size < 12; i += 1) {
      const entry = snapshot.items[i];
      if (!entry) continue;
      const m =
        (entry.memberId ? memberById.get(String(entry.memberId)) : undefined) ||
        (entry.channelId ? memberByChannelId.get(String(entry.channelId)) : undefined) ||
        (entry.serverId ? memberByServerId.get(String(entry.serverId)) : undefined);
      const mid = String(entry.memberId || m?.id || '').trim();
      const cid = String(entry.channelId || m?.channelId || '').trim();
      const sid = String(entry.serverId || m?.serverId || '').trim();
      if (!mid || !cid || !followedSet.has(mid) || seenChannels.has(cid)) continue;
      seenChannels.add(cid);
      enqueueGlobalFeedRoomCache(
        {
          token,
          limitMb: roomCacheLimitMb,
          channelId: cid,
          serverId: sid || undefined,
          memberId: mid,
        },
        { immediate: true, minCooldownMs: 60_000 },
      );
    }
  }, [
    followedSet,
    memberByChannelId,
    memberById,
    memberByServerId,
    p48Token,
    roomCacheLimitMb,
    snapshot.items,
  ]);

  useEffect(() => {
    if (!p48Token) {
      setFollowedSet(new Set());
      return;
    }
    let alive = true;
    const unsub = subscribeFollowedIds((ids, tk) => {
      if (!alive || tk !== String(p48Token || '').trim()) return;
      setFollowedSet(new Set(Array.from(ids).map(String)));
    });
    hydrateFollowedIdsShared(p48Token)
      .then((res) => {
        if (!alive) return;
        const next = new Set(Array.from(res.ids).map(String));
        setFollowedSet(next);
        if (next.size === 0) {
          void fetchFollowedIdsShared(p48Token)
            .then((fresh) => {
              if (!alive) return;
              setFollowedSet(new Set(Array.from(fresh).map(String)));
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
      unsub();
    };
  }, [p48Token]);

  useEffect(() => {
    let alive = true;
    pocketApi
      .getTeamTabList()
      .then((res: any) => {
        if (!alive) return;
        const root = res?.content ?? res?.data ?? {};
        const list = Array.isArray(root?.serverTabList) ? root.serverTabList : [];
        const names = list
          .map((item: any) => String(item?.tabName || '').trim())
          .filter((n: string) => Boolean(n) && n !== '全部' && n !== '推荐');
        if (names.length) {
          setGroupTabs(Array.from(new Set(names)));
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const enrichedItems = useMemo<EnrichedFeedItem[]>(() => {
    return snapshot.items.map((item) => {
      const m =
        (item.memberId ? memberById.get(String(item.memberId)) : undefined) ||
        (item.channelId ? memberByChannelId.get(String(item.channelId)) : undefined) ||
        (item.serverId ? memberByServerId.get(String(item.serverId)) : undefined);
      const cid = String(item.channelId || '').trim();
      const isSmall = Boolean(
        m && cid && String(m.yklzId || '') === cid && String(m.channelId || '') !== cid,
      );
      const isBig = Boolean(m && cid && String(m.channelId || '') === cid);
      const displayName =
        formatFeedRealName(m?.ownerName) ||
        formatFeedRealName(item.memberName) ||
        formatFeedRealName(item.starName) ||
        item.starName ||
        '';
      const resolvedMsgType = inferFeedMsgType(item.msgType, item.msg);
      if (!m) {
        return {
          ...item,
          msgType: resolvedMsgType,
          displayName,
        };
      }
      return {
        ...item,
        msgType: resolvedMsgType,
        memberId: item.memberId || (m.id ? String(m.id) : undefined),
        displayName,
        roomKind: isSmall ? 'small' : isBig ? 'big' : undefined,
        avatar: item.avatar || m.avatar,
        team: item.team || m.team,
        groupName: item.groupName || m.groupName,
        teamColor: item.teamColor || m.teamColor || m.groupColor,
      };
    });
  }, [memberByChannelId, memberById, memberByServerId, snapshot.items]);

  const filteredItems = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return enrichedItems.filter((item) => {
      if (scope === 'followed') {
        if (!item.memberId || !followedSet.has(item.memberId)) return false;
      }
      if (selectedRoomGroupMemberSet) {
        const mid = item.memberId ? String(item.memberId) : '';
        const m = mid ? memberById.get(mid) : undefined;
        const matched =
          (mid && selectedRoomGroupMemberSet.has(mid)) ||
          (m &&
            [m.id, m.userId, m.memberId].some(
              (id) => id && selectedRoomGroupMemberSet.has(String(id)),
            ));
        if (!matched) return false;
      }
      if (selectedTab !== 'ALL') {
        const grp = resolveGroupTag(item);
        const tabUpper = selectedTab.toUpperCase();
        const teamUpper = String(item.team || '').toUpperCase();
        const starUpper = item.starName.toUpperCase();
        if (
          grp !== tabUpper &&
          !teamUpper.includes(tabUpper) &&
          !starUpper.startsWith(`${tabUpper}-`)
        ) {
          return false;
        }
      }
      if (!matchesMsgTypeFilter(item.msgType, msgTypeFilter)) {
        return false;
      }
      if (kw) {
        const hay =
          `${item.displayName} ${item.starName} ${item.team || ''} ${item.msg}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [
    enrichedItems,
    followedSet,
    keyword,
    memberById,
    msgTypeFilter,
    scope,
    selectedRoomGroupMemberSet,
    selectedTab,
  ]);

  const feedRows = useMemo<FeedListRow[]>(() => {
    if (!filteredItems.length) return [];
    const refNowMs = Date.now();
    const grouped: { key: string; label: string; items: EnrichedFeedItem[] }[] = [];
    for (const item of filteredItems) {
      const meta = getDateSectionMeta(item.time, refNowMs, t);
      const last = grouped[grouped.length - 1];
      if (last && last.key === meta.key) {
        last.items.push(item);
      } else {
        grouped.push({ key: meta.key, label: meta.label, items: [item] });
      }
    }
    const rows: FeedListRow[] = [];
    for (let i = 0; i < grouped.length; i += 1) {
      const group = grouped[i];
      rows.push({
        kind: 'section',
        key: `sec:${group.key}:${i}`,
        label: group.label,
        count: group.items.length,
      });
      for (const item of group.items) {
        rows.push({
          kind: 'item',
          key: `item:${item.id}`,
          item,
        });
      }
    }
    return rows;
  }, [filteredItems, t]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshGlobalRoomFeed();
      setUnseenCount(0);
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
      showToast(msg ? t('加载失败：{msg}', { msg }) : t('加载失败，请稍后重试'));
    } finally {
      setRefreshing(false);
    }
  }, [showToast, t]);

  const handleConfirmClear = useCallback(() => {
    showDialog(t('清除缓存'), undefined, [
      { text: t('取消'), style: 'cancel' },
      {
        text: t('清空'),
        style: 'destructive',
        onPress: () => {
          void clearGlobalFeedHistory().then(() => {
            setUnseenCount(0);
            showToast(t('已清空'));
          });
        },
      },
    ]);
  }, [showToast, t]);

  const handleScrollToTop = useCallback(() => {
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    setUnseenCount(0);
    isScrolledDownRef.current = false;
  }, []);

  const handleListScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = e.nativeEvent.contentOffset.y;
    scrollOffsetRef.current = offsetY;
    const scrolledDown = offsetY > 120;
    isScrolledDownRef.current = scrolledDown;
    if (offsetY <= 24) {
      setUnseenCount((prev) => (prev > 0 ? 0 : prev));
    }
  }, []);

  const handleLoadMore = useCallback(() => {
    if (
      snapshot.hasMoreHistory &&
      !snapshot.loadingMore &&
      snapshot.status === 'connected' &&
      filteredItems.length > 0
    ) {
      void loadMoreGlobalRoomFeedHistory();
    }
  }, [filteredItems.length, snapshot.hasMoreHistory, snapshot.loadingMore, snapshot.status]);

  const handleOpenRoom = useCallback(
    (item: EnrichedFeedItem) => {
      if (item.channelId || item.memberId) {
        jumpingToRoomRef.current = true;
        savedFeedUiState.scope = filterStateRef.current.scope;
        savedFeedUiState.selectedTab = filterStateRef.current.selectedTab;
        savedFeedUiState.selectedRoomGroupId = selectedRoomGroupId;
        savedFeedUiState.msgTypeFilter = filterStateRef.current.msgTypeFilter;
        savedFeedUiState.keyword = filterStateRef.current.keyword;
        savedFeedUiState.scrollOffset = scrollOffsetRef.current;
        savedFeedUiState.active = true;
        navigation.navigate('Main', {
          screen: 'Rooms',
          params: {
            openMemberId: item.memberId || undefined,
            openChannelId: item.channelId || undefined,
            openServerId: item.serverId || undefined,
            openMsgId: item.id || undefined,
            openMsgTime: item.time || undefined,
            openNonce: Date.now(),
            returnToGlobalFeed: true,
          },
        });
      }
    },
    [navigation, selectedRoomGroupId],
  );

  const handleOpenProfile = useCallback(
    (item: EnrichedFeedItem) => {
      if (!item.memberId) return;
      const member = memberById.get(item.memberId);
      navigation.navigate('ProfileScreen', {
        memberId: item.memberId,
        member,
        nonce: Date.now(),
      });
    },
    [memberById, navigation],
  );

  const handleCopyFeedItem = useCallback(
    (item: EnrichedFeedItem) => {
      const speaker = String(item.displayName || item.starName || t('成员')).trim();
      const body = String(item.msg || '').trim();
      const summary = body || `[${resolveMsgTypeBadge(item.msgType, t, isDark).label}]`;
      Clipboard.setString(`${speaker}：${summary}`);
      showToast(t('已复制'));
    },
    [isDark, showToast, t],
  );

  const statusMeta = useMemo(() => {
    switch (snapshot.status) {
      case 'connected':
        return { dot: palette.success, label: t('全团实时已连接') };
      case 'connecting':
      case 'reconnecting':
        return { dot: palette.warning, label: t('正在连接实时通道…') };
      case 'error':
        return { dot: palette.danger, label: snapshot.error || t('实时通道异常') };
      default:
        return { dot: palette.labelTertiary, label: t('尚未连接') };
    }
  }, [
    palette.danger,
    palette.labelTertiary,
    palette.success,
    palette.warning,
    snapshot.error,
    snapshot.status,
    t,
  ]);

  const scopeOptions = useMemo(
    () => [
      { key: 'all' as const, label: t('全团') },
      { key: 'followed' as const, label: t('仅看关注') },
    ],
    [t],
  );

  const msgTypeOptions = useMemo(
    () => [
      { key: 'all' as const, label: t('全部'), icon: 'format-list-bulleted' },
      { key: 'text' as const, label: t('文字'), icon: 'chat-processing-outline' },
      { key: 'image' as const, label: t('图片'), icon: 'image-outline' },
      { key: 'voice' as const, label: t('语音'), icon: 'microphone-outline' },
      { key: 'flip' as const, label: t('翻牌'), icon: 'comment-question-outline' },
      { key: 'live' as const, label: t('直播'), icon: 'broadcast' },
    ],
    [t],
  );

  const renderRow = useCallback(
    ({ item: row }: { item: FeedListRow }) => {
      if (row.kind === 'section') {
        return (
          <View style={styles.sectionHeaderRow}>
            <View
              style={[
                styles.sectionChip,
                {
                  backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)',
                  borderColor: palette.hairline,
                },
              ]}
            >
              <MaterialCommunityIcons
                name="calendar-blank-outline"
                size={12}
                color={palette.labelSecondary}
              />
              <Text style={[styles.sectionChipText, { color: palette.labelSecondary }]}>
                {row.label}
              </Text>
              <Text style={[styles.sectionCountText, { color: palette.labelTertiary }]}>
                {row.count}
              </Text>
            </View>
            <View style={[styles.sectionLine, { backgroundColor: palette.hairline }]} />
          </View>
        );
      }

      const { item } = row;
      const avatarUri = toSourceUrl(item.avatar);
      const teamColors = resolveTeamBadgeColors(item.teamColor, isDark);
      const isFollowed = Boolean(item.memberId && followedSet.has(item.memberId));
      const shortTeam = item.team || resolveGroupTag(item);
      const typeBadge = resolveMsgTypeBadge(item.msgType, t, isDark);
      const hasValidTime = item.time > 0;
      const clockText = formatFeedTime(item.time);
      const memberDisplayName = item.displayName || t('成员');

      return (
        <Pressable
          onPress={() => handleOpenRoom(item)}
          onLongPress={() => handleCopyFeedItem(item)}
          style={({ pressed }) => [styles.cardWrap, pressed && styles.pressed]}
        >
          <GlassSurface radius={18} role="card" frostedOnly style={styles.card}>
            <View style={styles.cardRow}>
              <Pressable
                onPress={() => handleOpenProfile(item)}
                hitSlop={6}
                style={[styles.avatarWrap, { backgroundColor: palette.tintSoft }]}
              >
                {avatarUri ? (
                  <NetworkImage
                    source={{ uri: avatarUri }}
                    style={styles.avatarImg}
                    resizeMode="cover"
                  />
                ) : (
                  <Text style={[styles.avatarFallback, { color: palette.tint }]}>
                    {(memberDisplayName || '?').slice(-1)}
                  </Text>
                )}
              </Pressable>

              <View style={styles.cardBody}>
                <View style={styles.cardTopRow}>
                  <View style={styles.nameCluster}>
                    <Text numberOfLines={1} style={[styles.starName, { color: palette.label }]}>
                      {memberDisplayName}
                    </Text>
                    {shortTeam ? (
                      <View
                        style={[
                          styles.teamPill,
                          teamColors
                            ? {
                                backgroundColor: teamColors.bg,
                                borderColor: teamColors.border,
                              }
                            : {
                                backgroundColor: palette.tintSoft,
                                borderColor: palette.hairline,
                              },
                        ]}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.teamPillText,
                            { color: teamColors ? teamColors.text : palette.tint },
                          ]}
                        >
                          {shortTeam}
                        </Text>
                      </View>
                    ) : null}
                    {isFollowed ? (
                      <MaterialCommunityIcons name="heart" size={12} color={palette.tint} />
                    ) : null}
                  </View>

                  <View style={styles.timeCluster}>
                    <Text
                      style={[
                        styles.clockText,
                        { color: hasValidTime ? palette.labelSecondary : palette.labelTertiary },
                      ]}
                    >
                      {clockText}
                    </Text>
                  </View>
                </View>

                <Text numberOfLines={4} style={[styles.msgText, { color: palette.labelSecondary }]}>
                  {item.msg}
                </Text>

                <View style={styles.cardMetaRow}>
                  <View style={styles.metaBadges}>
                    <View style={[styles.typeBadge, { backgroundColor: typeBadge.bg }]}>
                      <MaterialCommunityIcons
                        name={typeBadge.icon}
                        size={12}
                        color={typeBadge.color}
                      />
                      <Text style={[styles.typeBadgeText, { color: typeBadge.color }]}>
                        {typeBadge.label}
                      </Text>
                    </View>
                    {item.roomKind ? (
                      <View style={[styles.roomKindPill, { backgroundColor: palette.fill2 }]}>
                        <Text style={[styles.roomKindText, { color: palette.labelSecondary }]}>
                          {item.roomKind === 'small' ? t('小房间') : t('大房间')}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <MaterialCommunityIcons
                    name="chevron-right"
                    size={15}
                    color={palette.labelTertiary}
                  />
                </View>
              </View>
            </View>
          </GlassSurface>
        </Pressable>
      );
    },
    [followedSet, handleCopyFeedItem, handleOpenProfile, handleOpenRoom, isDark, palette, t],
  );

  const activeFilterCount =
    (selectedTab !== 'ALL' ? 1 : 0) +
    (selectedRoomGroupId !== 'ALL' ? 1 : 0) +
    (msgTypeFilter !== 'all' ? 1 : 0);

  const headerComponent = useMemo(
    () => (
      <View style={styles.listHeader}>
        {snapshot.status !== 'connected' ? (
          <View style={styles.statusStrip}>
            <View style={styles.statusLeft}>
              <View style={[styles.statusDot, { backgroundColor: statusMeta.dot }]} />
              <Text
                numberOfLines={1}
                style={[styles.statusText, { color: palette.labelSecondary }]}
              >
                {statusMeta.label}
              </Text>
            </View>
            <Text style={[styles.countText, { color: palette.labelTertiary }]}>
              {filteredItems.length} {t('条动态')}
            </Text>
          </View>
        ) : null}

        <GlassSegmented
          options={scopeOptions}
          value={scope}
          onChange={setScope}
          height={36}
          frostedOnly
        />

        <View style={styles.searchFilterRow}>
          <SearchBar
            value={keyword}
            onChangeText={setKeyword}
            placeholder={t('搜索成员或动态内容')}
            style={styles.searchFlex}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('筛选')}
            accessibilityState={{ expanded: filtersExpanded }}
            onPress={() => setFiltersExpanded((v) => !v)}
            style={({ pressed }) => [
              styles.filterToggleBtn,
              {
                backgroundColor:
                  filtersExpanded || activeFilterCount > 0 ? palette.tintSoft : palette.fill1,
                borderColor:
                  filtersExpanded || activeFilterCount > 0 ? palette.tintBorder : palette.hairline,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons
              name="filter-variant"
              size={15}
              color={
                filtersExpanded || activeFilterCount > 0 ? palette.tint : palette.labelSecondary
              }
            />
            <Text
              style={[
                styles.filterToggleText,
                {
                  color:
                    filtersExpanded || activeFilterCount > 0
                      ? palette.tint
                      : palette.labelSecondary,
                },
              ]}
            >
              {activeFilterCount > 0 ? `${t('筛选')} · ${activeFilterCount}` : t('筛选')}
            </Text>
          </Pressable>
        </View>

        {filtersExpanded ? (
          <View style={styles.filterDrawer}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipRow}
            >
              {['ALL', ...groupTabs].map((tab) => {
                const active = selectedTab === tab;
                return (
                  <Pressable
                    key={tab}
                    onPress={() => setSelectedTab(tab)}
                    style={[
                      styles.filterChip,
                      {
                        backgroundColor: active ? palette.tint : palette.fill1,
                        borderColor: active ? palette.tint : palette.hairline,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.filterChipText,
                        { color: active ? '#FFFFFF' : palette.labelSecondary },
                      ]}
                    >
                      {tab === 'ALL' ? t('全部') : tab}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {roomGroups.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chipRow}
              >
                {[
                  { id: 'ALL', name: t('全部分组') },
                  ...roomGroups.map((g) => ({ id: g.id, name: g.name })),
                ].map((grp) => {
                  const active = selectedRoomGroupId === grp.id;
                  return (
                    <Pressable
                      key={grp.id}
                      onPress={() => setSelectedRoomGroupId(grp.id)}
                      style={[
                        styles.typeFilterChip,
                        {
                          backgroundColor: active ? palette.tintSoft : palette.fill2,
                          borderColor: active ? palette.tintBorder : palette.hairline,
                        },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name="folder-account-outline"
                        size={13}
                        color={active ? palette.tint : palette.labelSecondary}
                      />
                      <Text
                        style={[
                          styles.filterChipText,
                          { color: active ? palette.tint : palette.labelSecondary },
                        ]}
                      >
                        {grp.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipRow}
            >
              {msgTypeOptions.map((opt) => {
                const active = msgTypeFilter === opt.key;
                return (
                  <Pressable
                    key={opt.key}
                    onPress={() => setMsgTypeFilter(opt.key)}
                    style={[
                      styles.typeFilterChip,
                      {
                        backgroundColor: active ? palette.tintSoft : palette.fill2,
                        borderColor: active ? palette.tintBorder : palette.hairline,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name={opt.icon}
                      size={13}
                      color={active ? palette.tint : palette.labelSecondary}
                    />
                    <Text
                      style={[
                        styles.filterChipText,
                        { color: active ? palette.tint : palette.labelSecondary },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        ) : null}
      </View>
    ),
    [
      activeFilterCount,
      filteredItems.length,
      filtersExpanded,
      groupTabs,
      keyword,
      msgTypeFilter,
      msgTypeOptions,
      palette.fill1,
      palette.fill2,
      palette.hairline,
      palette.labelSecondary,
      palette.labelTertiary,
      palette.tint,
      palette.tintBorder,
      palette.tintSoft,
      roomGroups,
      scope,
      scopeOptions,
      selectedRoomGroupId,
      selectedTab,
      snapshot.status,
      statusMeta.dot,
      statusMeta.label,
      t,
    ],
  );

  const footerComponent = useMemo(
    () => (
      <View style={styles.footerWrap}>
        {filteredItems.length > 0 ? (
          snapshot.loadingMore ? (
            <View style={styles.footerLoadingRow}>
              <ActivityIndicator size="small" color={palette.tint} />
              <Text style={[styles.footerMutedText, { color: palette.labelSecondary }]}>
                {t('加载中…')}
              </Text>
            </View>
          ) : snapshot.hasMoreHistory ? (
            <Pressable
              onPress={handleLoadMore}
              disabled={snapshot.status !== 'connected'}
              style={({ pressed }) => [
                styles.loadMoreBtn,
                {
                  backgroundColor: palette.fill1,
                  borderColor: palette.hairline,
                  opacity: snapshot.status !== 'connected' ? 0.5 : pressed ? 0.8 : 1,
                },
              ]}
            >
              <MaterialCommunityIcons name="history" size={15} color={palette.labelSecondary} />
              <Text style={[styles.loadMoreText, { color: palette.labelSecondary }]}>
                {t('加载更早消息')}
              </Text>
            </Pressable>
          ) : (
            <Text style={[styles.footerMutedText, { color: palette.labelTertiary }]}>
              {t('没有更多了')}
            </Text>
          )
        ) : null}
        <ListBottomSpacer hasDock={false} base={24} />
      </View>
    ),
    [
      filteredItems.length,
      handleLoadMore,
      palette.fill1,
      palette.hairline,
      palette.labelSecondary,
      palette.labelTertiary,
      palette.tint,
      snapshot.hasMoreHistory,
      snapshot.loadingMore,
      snapshot.status,
      t,
    ],
  );

  return (
    <View style={styles.container}>
      <ScreenHeader
        floating
        title={t('全团动态')}
        leading={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={statusMeta.label}
            hitSlop={10}
            onPress={() => {
              if (Platform.OS === 'android') {
                navigation.navigate('RealtimeNotifyScreen' as never);
              } else {
                showToast(statusMeta.label);
              }
            }}
            style={({ pressed }) => [
              styles.headerDotHalo,
              {
                backgroundColor:
                  snapshot.status === 'connected' ? palette.successSoft : 'transparent',
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <View style={[styles.statusDot, { backgroundColor: statusMeta.dot }]} />
          </Pressable>
        }
        right={
          <View style={styles.headerActions}>
            <HeaderAction
              icon="refresh"
              label={t('刷新')}
              onPress={() => void handleRefresh()}
              loading={refreshing}
            />
            <View style={[styles.headerActionDivider, { backgroundColor: palette.hairline }]} />
            <HeaderAction
              icon="trash-can-outline"
              label={t('清除缓存')}
              onPress={handleConfirmClear}
              disabled={snapshot.items.length === 0}
            />
          </View>
        }
      />

      <View style={styles.listContainer}>
        {unseenCount > 0 ? (
          <Pressable
            onPress={handleScrollToTop}
            style={({ pressed }) => [
              styles.newBannerWrap,
              { top: headerOffset + 8 },
              pressed && styles.pressed,
            ]}
          >
            <GlassSurface
              radius={radii.pill}
              role="toast"
              frostedOnly
              style={[styles.newBannerPill, { borderColor: palette.tintBorder }]}
            >
              <MaterialCommunityIcons name="arrow-up" size={14} color={palette.tint} />
              <Text style={[styles.newBannerText, { color: palette.tint }]}>
                {t('{count} 条新消息', { count: unseenCount })}
              </Text>
            </GlassSurface>
          </Pressable>
        ) : null}

        <PerfFlatList
          ref={listRef}
          data={feedRows}
          keyExtractor={(row) => row.key}
          renderItem={renderRow}
          ListHeaderComponent={headerComponent}
          ListEmptyComponent={
            <EmptyState
              icon="broadcast"
              title={
                snapshot.status === 'connecting'
                  ? t('正在接收全团动态…')
                  : scope === 'followed'
                    ? t('暂无关注成员的实时动态')
                    : t('暂无全团实时动态')
              }
              hint={
                snapshot.error ? snapshot.error : t('保持页面开启即可实时接收全团成员房间最新发言')
              }
              actionLabel={t('重新同步')}
              onAction={() => void handleRefresh()}
              style={styles.emptyWrap}
            />
          }
          ListFooterComponent={footerComponent}
          contentContainerStyle={[styles.listContent, { paddingTop: headerOffset + 6 }]}
          onScroll={handleListScroll}
          scrollEventThrottle={100}
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.35}
          refreshControl={
            <AppRefreshControl
              refreshing={refreshing}
              progressViewOffset={headerOffset}
              onRefresh={() => void handleRefresh()}
            />
          }
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={8}
          removeClippedSubviews={Platform.OS !== 'android'}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerDotHalo: {
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerActionDivider: {
    width: StyleSheet.hairlineWidth,
    height: 18,
    marginHorizontal: 2,
  },
  searchFilterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchFlex: {
    flex: 1,
  },
  filterToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 38,
    paddingHorizontal: 11,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  filterToggleText: {
    fontSize: 12,
    fontWeight: '600',
    fontFamily: fontFamily.system,
  },
  filterDrawer: {
    gap: 8,
  },
  listContainer: { flex: 1, position: 'relative' },
  listContent: { paddingHorizontal: spacing.md, paddingTop: 6 },
  listHeader: { gap: 9, marginBottom: 10 },
  statusStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  statusLeft: { flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 },
  statusDot: { width: 8, height: 8, borderRadius: 4, borderCurve: 'continuous' },
  statusText: { fontSize: 12, fontWeight: '600', fontFamily: fontFamily.system, flexShrink: 1 },
  countText: {
    fontSize: 12,
    fontWeight: '600',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
    marginLeft: 8,
  },
  chipRow: { flexDirection: 'row', gap: 7, paddingVertical: 1 },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  typeFilterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  filterChipText: { fontSize: 12, fontWeight: '600', fontFamily: fontFamily.system },
  newBannerWrap: {
    position: 'absolute',
    top: 10,
    alignSelf: 'center',
    zIndex: 20,
  },
  newBannerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  newBannerText: {
    fontSize: 13,
    fontWeight: '700',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
    marginBottom: 8,
  },
  sectionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  sectionChipText: { fontSize: 11, fontWeight: '700', fontFamily: fontFamily.system },
  sectionCountText: {
    fontSize: 11,
    fontWeight: '600',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  sectionLine: { flex: 1, height: StyleSheet.hairlineWidth },
  cardWrap: { marginBottom: 9 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.992 }] },
  card: { paddingHorizontal: 13, paddingVertical: 11 },
  cardRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  avatarWrap: {
    width: 42,
    height: 42,
    borderRadius: 14,
    borderCurve: 'continuous',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImg: { width: 42, height: 42 },
  avatarFallback: { fontSize: 16, fontWeight: '700', fontFamily: fontFamily.system },
  cardBody: { flex: 1, gap: 5 },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  nameCluster: { flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1, minWidth: 0 },
  starName: { fontSize: 14, fontWeight: '700', fontFamily: fontFamily.system, flexShrink: 1 },
  teamPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 88,
  },
  teamPillText: { fontSize: 10, fontWeight: '700', fontFamily: fontFamily.system },
  timeCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 0,
  },
  clockText: {
    fontSize: 11,
    fontWeight: '500',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  msgText: { fontSize: 14, lineHeight: 20, fontFamily: fontFamily.system },
  cardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 1,
  },
  metaBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  roomKindPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  roomKindText: {
    fontSize: 10,
    fontWeight: '600',
    fontFamily: fontFamily.system,
  },
  typeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  typeBadgeText: { fontSize: 10, fontWeight: '700', fontFamily: fontFamily.system },
  footerWrap: {
    alignItems: 'center',
    paddingTop: 6,
  },
  footerLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 12,
  },
  loadMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
  loadMoreText: { fontSize: 13, fontWeight: '600', fontFamily: fontFamily.system },
  footerMutedText: {
    fontSize: 12,
    fontWeight: '500',
    fontFamily: fontFamily.system,
    paddingVertical: 10,
  },
  emptyWrap: { paddingVertical: 44 },
});
