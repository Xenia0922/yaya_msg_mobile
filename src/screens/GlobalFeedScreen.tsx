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
import { SpringDisclosure } from '../components/Motion';
import { ListBottomSpacer } from '../components/ListBottomSpacer';
import { showDialog } from '../components/AppDialog';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { usePalette, fontFamily, radii, spacing } from '../theme';
import { useI18n } from '../i18n';
import {
  fetchFollowedIdsShared,
  hydrateFollowedIdsShared,
  subscribeFollowedIds,
} from '../services/pocketSharedData';
import {
  backfillFollowedGlobalFeedFromQChat,
  clearGlobalFeedHistory,
  formatFeedRealName,
  getGlobalFeedSnapshot,
  inferFeedMsgType,
  loadMoreGlobalRoomFeedHistory,
  refreshGlobalRoomFeed,
  retainGlobalRoomFeed,
  subscribeGlobalRoomFeed,
  subscribeGlobalRoomFeedRealtime,
  type GlobalFeedSnapshot,
} from '../services/globalRoomFeed';
import { enqueueGlobalFeedRoomCache } from '../services/globalFeedRoomCacher';
import { collectMemberCandidateIds, useRoomGroupsStore } from '../services/roomGroups';
import {
  buildActiveGlobalFeedGroups,
  buildActiveTeamsForGroup,
  enrichGlobalFeedItem,
  matchesGlobalFeedGroupAndTeam,
  matchesGlobalFeedMsgType,
  resolveGlobalFeedGroupTag,
  type EnrichedGlobalFeedItem,
  type GlobalFeedMsgTypeFilterKey,
} from '../utils/globalFeedFilter';
import { resolveTeamBadgeColors } from '../utils/members';

type MsgTypeFilterKey = GlobalFeedMsgTypeFilterKey;

type EnrichedFeedItem = EnrichedGlobalFeedItem;

type FeedListRow =
  | { kind: 'section'; key: string; label: string; count: number }
  | { kind: 'item'; key: string; item: EnrichedFeedItem };

interface SavedFeedUiState {
  scope: 'all' | 'followed';
  selectedGroup: string;
  selectedTeam: string;
  selectedRoomGroupId: string;
  msgTypeFilter: MsgTypeFilterKey;
  keyword: string;
  scrollOffset: number;
  active: boolean;
}

const savedFeedUiState: SavedFeedUiState = {
  scope: 'all',
  selectedGroup: 'ALL',
  selectedTeam: 'ALL',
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
  const [selectedGroup, setSelectedGroup] = useState<string>(() =>
    savedFeedUiState.active ? savedFeedUiState.selectedGroup : 'ALL',
  );
  const [selectedTeam, setSelectedTeam] = useState<string>(() =>
    savedFeedUiState.active ? savedFeedUiState.selectedTeam : 'ALL',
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
  const [qchatLoadingMore, setQchatLoadingMore] = useState(false);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [followedSet, setFollowedSet] = useState<Set<string>>(() => new Set());
  const [unseenCount, setUnseenCount] = useState(0);
  const activeGroupTabs = useMemo(() => buildActiveGlobalFeedGroups(members), [members]);
  const activeTeamTabs = useMemo(
    () => buildActiveTeamsForGroup(selectedGroup, members),
    [members, selectedGroup],
  );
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
    selectedGroup,
    selectedTeam,
    selectedRoomGroupMemberSet,
    memberById,
    msgTypeFilter,
    keyword,
    followedSet,
  });
  filterStateRef.current = {
    scope,
    selectedGroup,
    selectedTeam,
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

  useEffect(() => {
    if (selectedGroup !== 'ALL' && !activeGroupTabs.includes(selectedGroup)) {
      setSelectedGroup('ALL');
      setSelectedTeam('ALL');
    } else if (selectedTeam !== 'ALL' && !activeTeamTabs.includes(selectedTeam)) {
      setSelectedTeam('ALL');
    }
  }, [activeGroupTabs, activeTeamTabs, selectedGroup, selectedTeam]);

  const filterMountedRef = useRef(false);
  useEffect(() => {
    if (!filterMountedRef.current) {
      filterMountedRef.current = true;
      return;
    }
    setUnseenCount(0);
    isScrolledDownRef.current = false;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [scope, selectedGroup, selectedTeam, selectedRoomGroupId, msgTypeFilter]);

  useEffect(() => {
    if (scope !== 'followed' || !p48Token || followedSet.size === 0) return;
    void backfillFollowedGlobalFeedFromQChat(followedSet);
  }, [followedSet, p48Token, scope]);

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
      const enriched = enrichGlobalFeedItem(item, rt, formatFeedRealName, inferFeedMsgType);
      const cur = filterStateRef.current;
      if (
        cur.scope === 'followed' &&
        (!enriched.memberId || !cur.followedSet.has(enriched.memberId))
      ) {
        return;
      }
      if (cur.selectedRoomGroupMemberSet) {
        const mid = enriched.memberId ? String(enriched.memberId) : '';
        const m = mid ? cur.memberById.get(mid) : undefined;
        const matched =
          (mid && cur.selectedRoomGroupMemberSet.has(mid)) ||
          (m &&
            [m.id, m.userId, m.memberId].some(
              (id) => id && cur.selectedRoomGroupMemberSet?.has(String(id)),
            ));
        if (!matched) return;
      }
      if (
        (cur.selectedGroup !== 'ALL' || cur.selectedTeam !== 'ALL') &&
        !matchesGlobalFeedGroupAndTeam(enriched, cur.selectedGroup, cur.selectedTeam)
      ) {
        return;
      }
      if (!matchesGlobalFeedMsgType(enriched.msgType, cur.msgTypeFilter)) {
        return;
      }
      const kw = cur.keyword.trim().toLowerCase();
      if (kw) {
        const hay =
          `${enriched.displayName} ${enriched.starName} ${enriched.team || ''} ${enriched.msg}`.toLowerCase();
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

  const enrichedItems = useMemo<EnrichedFeedItem[]>(() => {
    const lookup = { memberById, memberByChannelId, memberByServerId };
    return snapshot.items.map((item) =>
      enrichGlobalFeedItem(item, lookup, formatFeedRealName, inferFeedMsgType),
    );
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
      if (
        (selectedGroup !== 'ALL' || selectedTeam !== 'ALL') &&
        !matchesGlobalFeedGroupAndTeam(item, selectedGroup, selectedTeam)
      ) {
        return false;
      }
      if (!matchesGlobalFeedMsgType(item.msgType, msgTypeFilter)) {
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
    selectedGroup,
    selectedRoomGroupMemberSet,
    selectedTeam,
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
      const wantQChatBackfill = Boolean(p48Token && followedSet.size > 0);
      if (scope === 'followed' && wantQChatBackfill) {
        const [feedRes, qchatRes] = await Promise.allSettled([
          refreshGlobalRoomFeed(),
          backfillFollowedGlobalFeedFromQChat(followedSet, { force: true }),
        ]);
        setUnseenCount(0);
        const qchatOk = qchatRes.status === 'fulfilled';
        if (feedRes.status === 'rejected' && !qchatOk) {
          throw feedRes.reason;
        }
        return;
      }
      try {
        await refreshGlobalRoomFeed();
        setUnseenCount(0);
      } catch (err) {
        if (wantQChatBackfill) {
          const added = await backfillFollowedGlobalFeedFromQChat(followedSet, {
            force: true,
          }).catch(() => 0);
          if (added > 0) {
            setUnseenCount(0);
            return;
          }
        }
        throw err;
      }
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
      showToast(msg ? t('加载失败：{msg}', { msg }) : t('加载失败，请稍后重试'));
    } finally {
      setRefreshing(false);
    }
  }, [followedSet, p48Token, scope, showToast, t]);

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
    if (snapshot.loadingMore || qchatLoadingMore) return;
    if (snapshot.hasMoreHistory && snapshot.status === 'connected' && snapshot.items.length > 0) {
      void loadMoreGlobalRoomFeedHistory().then((added) => {
        if (added === 0 && scope === 'followed' && p48Token && followedSet.size > 0) {
          let oldestFollowed = 0;
          for (const it of filteredItems) {
            if (it.time > 0 && (oldestFollowed === 0 || it.time < oldestFollowed)) {
              oldestFollowed = it.time;
            }
          }
          if (oldestFollowed > 0) {
            setQchatLoadingMore(true);
            void backfillFollowedGlobalFeedFromQChat(followedSet, {
              force: true,
              beforeTime: oldestFollowed,
            }).finally(() => setQchatLoadingMore(false));
          }
        }
      });
      return;
    }
    if (scope === 'followed' && p48Token && followedSet.size > 0 && filteredItems.length > 0) {
      let oldestFollowed = 0;
      for (const it of filteredItems) {
        if (it.time > 0 && (oldestFollowed === 0 || it.time < oldestFollowed)) {
          oldestFollowed = it.time;
        }
      }
      if (oldestFollowed > 0) {
        setQchatLoadingMore(true);
        void backfillFollowedGlobalFeedFromQChat(followedSet, {
          force: true,
          beforeTime: oldestFollowed,
        }).finally(() => setQchatLoadingMore(false));
      }
    }
  }, [
    filteredItems,
    followedSet,
    p48Token,
    qchatLoadingMore,
    scope,
    snapshot.hasMoreHistory,
    snapshot.items.length,
    snapshot.loadingMore,
    snapshot.status,
  ]);

  const handleOpenRoom = useCallback(
    (item: EnrichedFeedItem) => {
      if (item.channelId || item.memberId) {
        jumpingToRoomRef.current = true;
        savedFeedUiState.scope = filterStateRef.current.scope;
        savedFeedUiState.selectedGroup = filterStateRef.current.selectedGroup;
        savedFeedUiState.selectedTeam = filterStateRef.current.selectedTeam;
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
      { key: 'video' as const, label: t('视频'), icon: 'video-outline' },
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
      const shortTeam = item.team || resolveGlobalFeedGroupTag(item);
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
    (selectedGroup !== 'ALL' ? 1 : 0) +
    (selectedTeam !== 'ALL' ? 1 : 0) +
    (selectedRoomGroupId !== 'ALL' ? 1 : 0) +
    (msgTypeFilter !== 'all' ? 1 : 0);

  const hasSearchOrFilter = activeFilterCount > 0 || keyword.trim().length > 0;

  const handleResetFilters = useCallback(() => {
    setSelectedGroup('ALL');
    setSelectedTeam('ALL');
    setSelectedRoomGroupId('ALL');
    setMsgTypeFilter('all');
    setKeyword('');
  }, []);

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
          <SpringDisclosure style={styles.filterDrawer}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.chipRow}
            >
              {['ALL', ...activeGroupTabs].map((grp) => {
                const active = selectedGroup === grp;
                return (
                  <Pressable
                    key={grp}
                    onPress={() => {
                      setSelectedGroup(grp);
                      setSelectedTeam('ALL');
                    }}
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
                      {grp === 'ALL' ? t('全部') : grp}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {selectedGroup !== 'ALL' && activeTeamTabs.length > 0 ? (
              <SpringDisclosure>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={styles.chipRow}
                >
                  {['ALL', ...activeTeamTabs].map((team) => {
                    const active = selectedTeam === team;
                    return (
                      <Pressable
                        key={team}
                        onPress={() => setSelectedTeam(team)}
                        style={[
                          styles.typeFilterChip,
                          {
                            backgroundColor: active ? palette.tintSoft : palette.fill2,
                            borderColor: active ? palette.tintBorder : palette.hairline,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.filterChipText,
                            { color: active ? palette.tint : palette.labelSecondary },
                          ]}
                        >
                          {team === 'ALL' ? t('全部队伍') : team}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </SpringDisclosure>
            ) : null}

            {roomGroups.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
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
              keyboardShouldPersistTaps="handled"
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
          </SpringDisclosure>
        ) : null}
      </View>
    ),
    [
      activeFilterCount,
      activeGroupTabs,
      activeTeamTabs,
      filteredItems.length,
      filtersExpanded,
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
      selectedGroup,
      selectedRoomGroupId,
      selectedTeam,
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
          snapshot.loadingMore || qchatLoadingMore ? (
            <View style={styles.footerLoadingRow}>
              <ActivityIndicator size="small" color={palette.tint} />
              <Text style={[styles.footerMutedText, { color: palette.labelSecondary }]}>
                {t('加载中…')}
              </Text>
            </View>
          ) : snapshot.hasMoreHistory || (scope === 'followed' && followedSet.size > 0) ? (
            <Pressable
              onPress={handleLoadMore}
              disabled={snapshot.status !== 'connected' && scope !== 'followed'}
              style={({ pressed }) => [
                styles.loadMoreBtn,
                {
                  backgroundColor: palette.fill1,
                  borderColor: palette.hairline,
                  opacity:
                    snapshot.status !== 'connected' && scope !== 'followed'
                      ? 0.5
                      : pressed
                        ? 0.8
                        : 1,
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
      followedSet.size,
      handleLoadMore,
      palette.fill1,
      palette.hairline,
      palette.labelSecondary,
      palette.labelTertiary,
      palette.tint,
      qchatLoadingMore,
      scope,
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
          <View
            accessible={false}
            style={[
              styles.headerDotHalo,
              {
                backgroundColor:
                  snapshot.status === 'connected' ? palette.successSoft : 'transparent',
              },
            ]}
          >
            <View style={[styles.statusDot, { backgroundColor: statusMeta.dot }]} />
          </View>
        }
        right={
          <View style={styles.headerActions}>
            <HeaderAction
              icon={Platform.OS === 'android' ? 'bell-outline' : 'broadcast'}
              label={Platform.OS === 'android' ? t('实时提醒') : statusMeta.label}
              onPress={() => {
                if (Platform.OS === 'android') {
                  navigation.navigate('RealtimeNotifyScreen' as never);
                } else {
                  showToast(statusMeta.label);
                }
              }}
            />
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
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            snapshot.items.length > 0 && hasSearchOrFilter ? (
              <EmptyState
                icon="filter-off-outline"
                title={t('当前筛选暂无内容')}
                hint={t('没有匹配的消息')}
                actionLabel={t('重置筛选')}
                onAction={handleResetFilters}
                style={styles.emptyWrap}
              />
            ) : (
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
                  snapshot.error
                    ? snapshot.error
                    : t('保持页面开启即可实时接收全团成员房间最新发言')
                }
                actionLabel={
                  snapshot.items.length > 0 &&
                  snapshot.hasMoreHistory &&
                  snapshot.status === 'connected'
                    ? snapshot.loadingMore
                      ? t('加载中…')
                      : t('加载更早消息')
                    : t('重新同步')
                }
                onAction={
                  snapshot.items.length > 0 &&
                  snapshot.hasMoreHistory &&
                  snapshot.status === 'connected'
                    ? handleLoadMore
                    : () => void handleRefresh()
                }
                style={styles.emptyWrap}
              />
            )
          }
          ListFooterComponent={footerComponent}
          contentContainerStyle={[styles.listContent, { paddingTop: headerOffset + 6 }]}
          onScroll={handleListScroll}
          scrollEventThrottle={100}
          onEndReached={filteredItems.length > 0 ? handleLoadMore : undefined}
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
          removeClippedSubviews={false}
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
    justifyContent: 'center',
    gap: 4,
    minWidth: 78,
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
    fontVariant: ['tabular-nums'],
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
