import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NetworkImage } from '../components/NetworkImage';
import { USER_AGENT } from '../constants';
import { LinearGradient } from 'expo-linear-gradient';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PerfFlatList } from '../components/PerfFlatList';
import { AppRefreshControl } from '../components/AppRefreshControl';

import {
  ActivityIndicator,
  AppState,
  DeviceEventEmitter,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { AppleBottomSheet } from '../components/AppleSheet';
import { IOS_MODAL_KB_DONE_ID } from '../components/IosKeyboardDoneAccessory';
import { FadeInView, ScalePressable, SpringDisclosure, SpringIconPop } from '../components/Motion';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import * as ScreenOrientation from 'expo-screen-orientation';
import {
  RouteProp,
  useFocusEffect,
  useNavigation,
  useRoute,
  useScrollToTop,
} from '@react-navigation/native';
import { TabParamList } from '../navigation/types';
import { useSettingsStore, useUiStore, useMemberStore } from '../store';
import {
  normalizeMediaDefaultScope,
  normalizeMediaLastGroupId,
  saveSettings,
} from '../services/settings';
import { useDiscoveredLivesStore } from '../store/discoveredLivesStore';
import {
  deriveVodFavoriteAccountKey,
  filterVodFavorites,
  toVodItemFromFavorite,
  useVodFavoritesStore,
  type VodFavoriteMediaType,
} from '../store/vodFavoritesStore';
import { hapticSelection, hapticSuccess } from '../utils/haptics';
import { setPipPlaying, setPipAspectLive } from '../utils/pip';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import {
  FLOATING_BAR_HEIGHT,
  FLOATING_SUB_BAR_HEIGHT,
  FloatingHeaderAction,
  FloatingTabHeader,
  getFloatingHeaderOffset,
  getFloatingTwoTabSegmentWidth,
} from '../components/FloatingTabHeader';
import { VODItem, Member } from '../types';
import { formatTimestamp, formatDuration } from '../utils/format';
import { errorMessage, normalizeUrl, pickText } from '../utils/data';
import { normalizeGiftList } from '../utils/giftList';
import { thumbUrl } from '../utils/imageThumb';
import { getResumePosition, saveRecentWatch, saveResumePosition } from '../utils/resumePosition';
import { logInfo, logWarn } from '../utils/runtimeLog';
import pocketApi from '../api/pocket48';
import { setLiveImmersiveMode } from '../native/LivePlayer';

import { needsNativeExo as streamNeedsProxy } from '../player/resolve/streamResolver';
import PlayerScreen from '../player';
import { usePlayerStore } from '../player/store/playerStore';
import {
  clearGiftEffectQueue,
  isGiftEffectSupported,
  playGiftEffect,
} from '../services/giftEffect';
import { PkScoreOverlay } from '../components/PkScoreOverlay';
import { LiveBarrageBoard } from '../components/LiveBarrageBoard';
import { useLiveBarrage } from '../hooks/useLiveBarrage';
import DanmakuSettingsSheet from '../components/DanmakuSettingsSheet';
import { MediaCalendarSheet } from '../components/MediaCalendarSheet';
import { formatMediaDateRange, type MediaDateRange } from '../utils/mediaCalendar';
import DanmakuListSheet, {
  type DanmakuListEntry,
  type DanmakuListSheetProps,
} from '../components/DanmakuListSheet';
import { DanmakuItem, parseDanmaku } from '../utils/danmaku';
import {
  extractReplayDownloadMeta,
  fetchReplayDanmakuItems,
  loadLocalReplayDanmaku,
} from '../services/replayDanmaku';
import { memberSearchText } from '../utils/members';
import { EmptyState } from '../components/StateViews';
import {
  fetchFollowedIdsShared,
  fetchLiveListShared,
  hydrateFollowedIdsShared,
  mutateFollowedIdShared,
  peekFollowedIdsShared,
  subscribeFollowedIds,
} from '../services/pocketSharedData';
import { matchFollowedMember } from './followedRooms/roomDomain';
import { LoginPrompt } from '../components/LoginPrompt';
import { Button } from '../components/Button';
import { Skeleton } from '../components/Skeleton';
import { Palettes, usePalette } from '../theme';
import type { Palette } from '../theme/colors';
import { styles } from './media/styles';
import {
  GRID_COVER_THUMB,
  buildMediaSearchText,
  matchesMediaDateFilter,
  matchesSelectedMember,
  pickPlayableUrls,
  liveStreamScore,
  streamScore,
  isSharePageUrl,
  resolveMediaPlayableUrls,
  resolveSharePlayableUrls,
  findLiveItemInLists,
  normalizeLiveList,
  mergeUniqueLiveItems,
  normalizeLiveRank,
  rankNameIsFallback,
  profileFromUserRes,
  giftName,
  giftCost,
  giftImage,
  acceptUserId,
  shouldAutoPaginateMedia,
} from './media/parsing';
import { showDialog } from '../components/AppDialog';
import {
  enqueueDownload,
  findDownloadByUrl,
  resolvePlayableUri,
  resumeDownloadItem,
} from '../services/downloads';
import { buildReplayDownloadName, pickDownloadableReplayUrls } from '../utils/hlsParse';
import { useI18n } from '../i18n';
import { GlassSegmented, GlassSegmentedScroll } from '../components/GlassSegmented';
import { SearchBar } from '../components/SearchBar';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { UserProfileSheet, type UserProfileTarget } from '../components/UserProfileSheet';
import { ListBottomSpacer } from '../components/ListBottomSpacer';

type MediaRouteProp = RouteProp<TabParamList, 'Media'>;

const liveSheetPalette = Palettes.dark;

const MEDIA_GROUPS: { label: string; id: number; match: string }[] = [
  { label: '全部', id: 0, match: '' },
  { label: 'SNH48', id: 1, match: 'SNH48' },
  { label: 'BEJ48', id: 2, match: 'BEJ48' },
  { label: 'GNZ48', id: 3, match: 'GNZ48' },
  { label: 'CKG48', id: 4, match: 'CKG48' },
  { label: 'CGT48', id: 6, match: 'CGT48' },
];

function normalizeFollowName(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:snh48|gnz48|bej48|ckg48|cgt48)[-_ ]/i, '');
}

function matchesFollowedMediaItem(
  item: any,
  followedIds: Set<string>,
  followedNames: Set<string>,
): boolean {
  if (!item) return false;
  const owner = String(
    item.userId ||
      item.ownerId ||
      item.memberId ||
      item.userInfo?.userId ||
      item.userInfo?.id ||
      item.user?.userId ||
      item.owner?.userId ||
      item.memberInfo?.userId ||
      item.hostId ||
      item.account ||
      '',
  );
  if (owner && followedIds.has(owner)) return true;
  const nick = normalizeFollowName(String(item.nickname || item.nickName || ''));
  return !!nick && followedNames.has(nick);
}

function selectedMemberIdOf(member: Member | null | undefined): string {
  if (!member) return '';
  return String(member.id || (member as any).userId || (member as any).memberId || '').trim();
}

const MEDIA_FOCUS_DEFER_MS = 240;
const MEDIA_FOCUS_COOLDOWN_MS = 20000;

function LivePulseDot({ size = 7 }: { size?: number }) {
  const haloSize = Math.round(size * 1.8);
  return (
    <View
      style={{
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 4,
      }}
    >
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          width: haloSize,
          height: haloSize,
          borderRadius: haloSize / 2,
          borderCurve: 'continuous',
          backgroundColor: '#ff4d4f',
          opacity: 0.28,
        }}
      />
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          borderCurve: 'continuous',
          backgroundColor: '#ff4d4f',
        }}
      />
    </View>
  );
}

function MediaGridSkeleton() {
  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 4 }}>
      <Skeleton width="100%" height={170} radius={16} style={{ marginBottom: 12 }} />
      {[0, 1, 2].map((row) => (
        <View key={row} style={{ flexDirection: 'row', gap: 10, marginBottom: 10 }}>
          <View style={{ flex: 1 }}>
            <Skeleton width="100%" height={110} radius={14} />
          </View>
          <View style={{ flex: 1 }}>
            <Skeleton width="100%" height={110} radius={14} />
          </View>
        </View>
      ))}
    </View>
  );
}

const PLAYER_ANNOUNCE_COLLAPSED_KEY = 'yaya_player_announce_collapsed_v1';

const LIVE_ANNOUNCEMENT_CACHE_TTL_MS = 60_000;
const LIVE_ANNOUNCEMENT_CACHE = new Map<string, { text: string; ts: number }>();

const MediaDanmakuSheet = React.memo(function MediaDanmakuSheet({
  active,
  ...rest
}: Omit<DanmakuListSheetProps, 'currentTime'> & { active: boolean }) {
  const danmakuClock = usePlayerStore((s) => (active ? s.position : 0));
  return <DanmakuListSheet {...rest} currentTime={danmakuClock} />;
});

const EMPTY_DANMAKU_ENTRIES: DanmakuListEntry[] = [];

export default function MediaScreen() {
  const route = useRoute<MediaRouteProp>();
  const navigation = useNavigation<any>();
  const listRef = useRef<FlatList<any>>(null);
  useScrollToTop(listRef);
  const palette = usePalette();
  const { t } = useI18n();
  const setDockHidden = useUiStore((state) => state.setTabBarHidden);
  const setTabBarHidden = useCallback(
    (hidden: boolean) => setDockHidden(hidden, 'Media'),
    [setDockHidden],
  );
  const showToast = useUiStore((state) => state.showToast);
  const members = useMemberStore((state) => state.members);
  const [tab, setTab] = useState<'live' | 'vod' | 'fav'>(route.params?.mode ?? 'live');
  const lastBrowseTabRef = useRef<'live' | 'vod'>(route.params?.mode === 'vod' ? 'vod' : 'live');
  if (tab === 'live' || tab === 'vod') {
    lastBrowseTabRef.current = tab;
  }
  const [favMediaType, setFavMediaType] = useState<VodFavoriteMediaType>('all');
  const token = useSettingsStore((s) => s.settings.p48Token);
  const settingsHydrated = useSettingsStore((s) => s.hydrated);
  const mediaDefaultScope = useSettingsStore((s) =>
    normalizeMediaDefaultScope(s.settings.yaya_media_default_scope),
  );
  const mediaLastGroupId = useSettingsStore((s) =>
    normalizeMediaLastGroupId(s.settings.yaya_media_last_group_id),
  );
  const setSettings = useSettingsStore((s) => s.setSettings);
  const favAccountKey = useMemo(() => deriveVodFavoriteAccountKey(token), [token]);
  const vodFavorites = useVodFavoritesStore((s) => s.items);
  const vodFavoriteIds = useVodFavoritesStore((s) => s.favoriteIds);
  const vodFavoritesHydrated = useVodFavoritesStore((s) => s.hydrated);
  useEffect(() => {
    void useVodFavoritesStore.getState().hydrateForAccount(favAccountKey);
  }, [favAccountKey]);
  const [showSearch, setShowSearch] = useState(false);
  const [vodList, setVodList] = useState<VODItem[]>([]);
  const [liveList, setLiveList] = useState<VODItem[]>([]);
  const discoveredLives = useDiscoveredLivesStore((s) => s.items);
  const liveListRef = useRef<VODItem[]>([]);
  liveListRef.current = liveList;
  const vodListRef = useRef<VODItem[]>([]);
  vodListRef.current = vodList;
  const lastFocusFetchAtRef = useRef<Map<string, number>>(new Map());
  const lastFollowedFetchAtRef = useRef(0);

  const liveParamErrorStreakRef = useRef(0);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState<{ live: boolean; vod: boolean }>({
    live: false,
    vod: false,
  });
  const loadedOnceRef = useRef<{ live: boolean; vod: boolean }>({ live: false, vod: false });
  const [refreshing, setRefreshing] = useState(false);
  const nextCursorByTabRef = useRef<{ live: number; vod: number }>({ live: 0, vod: 0 });
  const hasMoreByTabRef = useRef<{ live: boolean; vod: boolean }>({ live: true, vod: true });
  const [pageVersion, setPageVersion] = useState(0);
  const [error, setError] = useState('');
  const [playerError, setPlayerError] = useState('');
  const [, setUseWebPlayer] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [isLandscape, setIsLandscape] = useState(false);

  const [, setVideoRotate] = useState(0);

  const manualOrientRef = useRef(false);
  const [playing, setPlaying] = useState<{
    url: string;
    urls: string[];
    title: string;
    cover?: string;
    item: any;
    isLive: boolean;
    needsVlc: boolean;
    resolving?: boolean;
    position?: number;
  } | null>(null);
  const playerOverlayVisible = Boolean(playing);

  const [liveEnded, setLiveEnded] = useState(false);
  const [liveSummary, setLiveSummary] = useState<null | {
    title: string;
    member: string;
    startTime: string;
    duration: string;
    top: { name: string; value: string }[];
  }>(null);
  const playRequestRef = useRef(0);
  const hidePlayerEffects = usePlayerStore((s) =>
    playing ? s.hideEffects || s.cleanScreen : false,
  );
  const cleanScreen = usePlayerStore((s) => (playing ? s.cleanScreen : false));

  const liveBarrageId = playing?.isLive
    ? String(playing.item?.liveId || playing.item?.id || '')
    : '';
  const showPkScores = usePlayerStore((s) => s.showPkScores);
  const liveBarrage = useLiveBarrage({
    showPkScores,
    liveId: liveBarrageId,
    enabled: !!liveBarrageId,
    module: 'live',
  });
  const liveBarrageReadyRef = useRef(false);
  liveBarrageReadyRef.current = liveBarrage.ready;
  const danmakuLiveIdRef = useRef('');

  const playedEffectsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isGiftEffectSupported()) return;
    const items = liveBarrage.items;
    if (!items.length) return;
    for (const item of items) {
      const zip = item.gift?.zipPath;
      if (!zip || playedEffectsRef.current.has(item.id)) continue;
      playedEffectsRef.current.add(item.id);
      if (!hidePlayerEffects)
        playGiftEffect({ zipPath: zip, zipMd5: item.gift?.zipMd5, giftName: item.gift?.giftName });
    }
    if (playedEffectsRef.current.size > 200) playedEffectsRef.current.clear();
  }, [liveBarrage.items, hidePlayerEffects]);

  useEffect(
    () => () => {
      clearGiftEffectQueue();
    },
    [],
  );

  useEffect(() => {
    if (liveBarrage.items.length) setShowDanmaku(true);
  }, [liveBarrage.items.length]);

  const [webResumeTime, setWebResumeTime] = useState(0);
  const [giftVisible, setGiftVisible] = useState(false);
  const giftKbHeight = useKeyboardHeight(giftVisible);
  const handleCloseGiftSheet = useCallback(() => {
    setGiftVisible(false);
  }, []);
  const [gifts, setGifts] = useState<any[]>([]);
  const [selectedGift, setSelectedGift] = useState<any | null>(null);
  const [giftNum, setGiftNum] = useState('1');

  const [giftSending, setGiftSending] = useState(false);
  const [giftStatus, setGiftStatus] = useState('');
  const [balance, setBalance] = useState('');
  const [hasMore, setHasMore] = useState(true);
  const [rankVisible, setRankVisible] = useState(false);
  const [rankRows, setRankRows] = useState<any[]>([]);

  const [rankProfile, setRankProfile] = useState<UserProfileTarget | null>(null);

  const resumeKey = React.useMemo(
    () => String(playing?.item?.liveId || playing?.item?.id || playing?.url || ''),
    [playing],
  );

  useEffect(() => {
    if (!playing?.url) {
      setWebResumeTime(0);
      return;
    }
    let alive = true;
    getResumePosition(resumeKey)
      .then((t) => {
        if (alive) setWebResumeTime(t);
      })
      .catch((e) => {
        logWarn('读取续播进度失败: ' + errorMessage(e), 'MediaScreen.resume');
      });
    return () => {
      alive = false;
    };
  }, [resumeKey, playing?.url]);

  useEffect(() => {
    if (!playing || playing.isLive) return;
    let lastKnownPos = 0;
    let lastKnownDur = Number(playing.item?.durationSec || playing.item?.duration || 0);
    const activeUrls = new Set<string>([playing.url, ...(playing.urls || [])].filter(Boolean));
    const save = (force = false) => {
      const st = usePlayerStore.getState();
      const stUrl = String((st as any)?.source?.url || '');
      const sameSource = !!stUrl && activeUrls.has(stUrl);
      if (!sameSource && !force) return;
      const pos = sameSource ? (st.clipPreview?.position ?? st.position) : lastKnownPos;
      if (sameSource && pos > 0) lastKnownPos = pos;
      const dur =
        (sameSource ? st.duration : 0) ||
        lastKnownDur ||
        Number(playing.item?.durationSec || playing.item?.duration || 0);
      if (dur > 0) lastKnownDur = dur;
      if (force && !sameSource && lastKnownPos <= 0) return;
      void saveResumePosition(resumeKey, pos, force);
      if (force || pos >= 3) {
        const memberName = pickText(playing.item, [
          'userInfo.nickname',
          'userInfo.nickName',
          'nickname',
          'nickName',
          'ownerName',
        ]);
        void saveRecentWatch({
          id: `replay:${resumeKey}`,
          sourceType: 'replay',
          liveId: String(playing.item?.liveId || playing.item?.id || '') || undefined,
          streamUrl: playing.url,
          title: playing.title || t('回放视频'),
          memberName: memberName || undefined,
          cover: playing.cover,
          positionSec: pos,
          durationSec: dur > 0 ? dur : 0,
        });
      }
    };
    const unsubscribe = usePlayerStore.subscribe((next, prev) => {
      if (next.source === prev.source || !prev.source || !activeUrls.has(prev.source.url)) return;
      lastKnownPos = prev.clipPreview?.position ?? prev.position;
      if (prev.duration > 0) lastKnownDur = prev.duration;
    });
    const timer = setInterval(() => {
      if (usePlayerStore.getState().state === 'playing') save();
    }, 10000);
    return () => {
      unsubscribe();
      clearInterval(timer);
      save(true);
    };
  }, [playing, resumeKey, t]);

  useEffect(() => {
    if (!playing) {
      setDanmaku([]);
      setShowDanmaku(false);
      return;
    }
    const lid = String(playing.item?.liveId || playing.item?.id || '');
    if (!lid) {
      setDanmaku([]);
      setShowDanmaku(false);
      return;
    }
    if (danmakuLiveIdRef.current !== lid) {
      danmakuLiveIdRef.current = lid;
      setDanmaku([]);
      setShowDanmaku(false);
    }
    let alive = true;
    const seenMsg = new Set<string>();
    const collect = (infos: any[]): DanmakuItem[] => {
      const flat: DanmakuItem[] = [];
      for (const b of infos) {
        const parsed = parseDanmaku(b.content);
        const sender = {
          ...(b.userId ? { userId: b.userId } : {}),
          ...(b.avatar ? { avatar: b.avatar } : {}),
          ...(b.level ? { level: b.level } : {}),
        };
        if (parsed.length) flat.push(...parsed.map((item) => ({ ...item, ...sender })));
        else
          flat.push({
            time: Number(b.time) || 0,
            text: String(b.content || ''),
            ...(b.user ? { nick: b.user } : {}),
            ...sender,
          });
      }
      const items = flat.filter((d) => d && d.text) as DanmakuItem[];
      if (!items.length) return items;

      const rangeOf = (arr: DanmakuItem[]) =>
        arr.reduce(
          (acc, d) => ({ max: Math.max(acc.max, d.time), min: Math.min(acc.min, d.time) }),
          { max: 0, min: Infinity },
        );
      let { max: maxT, min: minT } = rangeOf(items);
      if (maxT > 1e6) {
        items.forEach((d) => {
          d.time = d.time / 1000;
        });
        ({ max: maxT, min: minT } = rangeOf(items));
      }
      if (maxT > 1e7) {
        const base = minT;
        items.forEach((d) => {
          d.time = d.time - base;
        });
        ({ max: maxT } = rangeOf(items));
      }
      if (maxT <= 0) {
        items.forEach((d, i) => {
          d.time = i * 1.2;
        });
      }
      items.sort((a, b) => a.time - b.time);
      return items;
    };
    if (playing.isLive) {
      let pollId: ReturnType<typeof setInterval> | null = null;
      let polling = false;
      const startPoll = () => {
        if (!pollId) pollId = setInterval(poll, 5000);
      };
      const stopPoll = () => {
        if (pollId) {
          clearInterval(pollId);
          pollId = null;
        }
      };
      const poll = async () => {
        if (
          polling ||
          !alive ||
          AppState.currentState !== 'active' ||
          !navigation.isFocused() ||
          liveBarrageReadyRef.current
        )
          return;
        polling = true;
        try {
          const infos = await pocketApi.getLiveBarrage(lid);
          if (
            !alive ||
            AppState.currentState !== 'active' ||
            !navigation.isFocused() ||
            liveBarrageReadyRef.current
          )
            return;
          const fresh = infos.filter((it, index) => {
            const key =
              it.messageId || `${it.time}:${it.user}:${it.content}:${it.time ? '' : index}`;
            if (seenMsg.has(key)) return false;
            seenMsg.add(key);
            if (seenMsg.size > 3000) {
              seenMsg.clear();
              seenMsg.add(key);
            }
            return true;
          });
          const items = collect(fresh);
          if (!items.length) return;
          setDanmaku((prev) => {
            const merged = [...prev, ...items];
            merged.sort((a, b) => a.time - b.time);
            return merged.slice(-800);
          });
          setShowDanmaku(true);
        } catch {
        } finally {
          polling = false;
        }
      };

      if (AppState.currentState === 'active' && navigation.isFocused()) {
        poll();
        startPoll();
      }
      const sub = AppState.addEventListener('change', (next) => {
        if (next === 'active' && alive && navigation.isFocused()) {
          poll();
          startPoll();
        } else stopPoll();
      });
      const unsubFocus = navigation.addListener('focus', () => {
        if (alive && AppState.currentState === 'active') {
          poll();
          startPoll();
        }
      });
      const unsubBlur = navigation.addListener('blur', stopPoll);
      return () => {
        alive = false;
        sub.remove();
        unsubFocus();
        unsubBlur();
        stopPoll();
      };
    }

    const lrcUrl = extractReplayDownloadMeta(playing.item).danmakuUrl;
    void fetchReplayDanmakuItems({
      liveId: lid,
      lrcUrl,
      onInitialItems: (items) => {
        if (!alive) return;
        setDanmaku(items);
        setShowDanmaku(items.length > 0);
        showToast(
          items.length > 0 ? t('弹幕 {count} 条', { count: items.length }) : t('该视频暂无弹幕'),
        );
      },
    })
      .then(async (enriched) => {
        if (!alive) return;
        if (enriched.length > 0) {
          setDanmaku(enriched);
          setShowDanmaku(true);
          return;
        }
        const remote = playing.urls?.find((u) => /^https?:\/\//i.test(String(u)));
        const downloaded = remote ? await findDownloadByUrl(remote).catch(() => null) : null;
        if (!alive || !downloaded?.danmakuLocalUri) return;
        const offlineItems = await loadLocalReplayDanmaku(downloaded.danmakuLocalUri);
        if (!alive || !offlineItems.length) return;
        setDanmaku(offlineItems);
        setShowDanmaku(true);
        showToast(t('弹幕 {count} 条', { count: offlineItems.length }));
      })
      .catch(() => {
        if (alive) setDanmaku([]);
      });
    return () => {
      alive = false;
    };
  }, [playing, liveBarrageId, navigation, showToast, t]);

  const [rankStatus, setRankStatus] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [announceVisible, setAnnounceVisible] = useState(false);

  const [announceExpanded, setAnnounceExpanded] = useState(true);
  const announcePrefLoadedRef = useRef(false);
  useEffect(() => {
    if (announcePrefLoadedRef.current) return;
    announcePrefLoadedRef.current = true;
    AsyncStorage.getItem(PLAYER_ANNOUNCE_COLLAPSED_KEY)
      .then((v: string | null) => setAnnounceExpanded(v !== '1'))
      .catch(() => {});
  }, []);
  const setAnnounceExpandedPersisted = useCallback((v: boolean) => {
    setAnnounceExpanded(v);
    AsyncStorage.setItem(PLAYER_ANNOUNCE_COLLAPSED_KEY, v ? '0' : '1').catch(() => {});
  }, []);

  const announceAutoShownRef = useRef(false);
  const loadingRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const playingRef = useRef<typeof playing>(null);

  const [groupId, setGroupId] = useState(() => {
    const store = useSettingsStore.getState();
    if (!store.hydrated) return 0;
    const scope = normalizeMediaDefaultScope(store.settings.yaya_media_default_scope);
    const trimmed = String(store.settings.p48Token || '').trim();
    if (scope === 'all') return 0;
    if (scope === 'remember') {
      const saved = normalizeMediaLastGroupId(store.settings.yaya_media_last_group_id);
      if (saved === -1) {
        return trimmed && peekFollowedIdsShared(trimmed).size > 0 ? -1 : 0;
      }
      return saved;
    }
    if ((route.params?.mode ?? 'live') === 'vod') {
      return trimmed && peekFollowedIdsShared(trimmed).size > 0 ? -1 : 0;
    }
    return 0;
  });
  const groupIdRef = useRef(groupId);
  groupIdRef.current = groupId;
  const userPickedGroupRef = useRef(false);
  const defaultScopeAppliedRef = useRef(false);
  const prevScopePrefRef = useRef(mediaDefaultScope);
  const prevTokenForGroupRef = useRef(token);
  const prevTabForGroupRef = useRef(tab);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const clean = search.trim();
    if (!clean) {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 160);
    return () => clearTimeout(timer);
  }, [search]);

  const [danmaku, setDanmaku] = useState<DanmakuItem[]>([]);
  const [showDanmaku, setShowDanmaku] = useState(false);

  const [followedIds, setFollowedIds] = useState<Set<string>>(new Set());
  const [followedIdsReady, setFollowedIdsReady] = useState(false);
  const [, setDuration] = useState(0);

  const [selectedMember, setSelectedMember] = useState<Member | null>(null);
  const selectedMemberRef = useRef<Member | null>(null);
  selectedMemberRef.current = selectedMember;
  const [dateFilter, setDateFilter] = useState<MediaDateRange | null>(null);
  const [autoScanActive, setAutoScanActive] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false);
  const [showDanmakuSettings, setShowDanmakuSettings] = useState(false);

  const [showDanmakuList, setShowDanmakuList] = useState(false);

  const [danmakuProfile, setDanmakuProfile] = useState<UserProfileTarget | null>(null);
  const danmakuListEntries = useMemo<DanmakuListEntry[]>(() => {
    if (!showDanmakuList) return EMPTY_DANMAKU_ENTRIES;
    if (playing?.isLive) {
      return liveBarrage.items.map((item) => ({
        id: item.id,
        time: 0,
        nick: item.nick || '',
        text: item.text || '',
        kind: item.kind,

        userId: item.userId || undefined,
        avatar: item.avatar || undefined,
        isMemberStar: item.isMemberStar,
        starTeam: item.starTeam,
        starTeamColor: item.starTeamColor,
      }));
    }

    return danmaku.map((item, index) => ({
      id: `dm-${index}-${item.time}`,
      time: item.time,
      nick: item.nick || '',
      text: item.text,
      userId: item.userId,
      avatar: item.avatar,
    }));
  }, [showDanmakuList, playing?.isLive, liveBarrage.items, danmaku]);

  const insets = useSafeAreaInsets();

  const modeOptions = useMemo(
    () => [
      { key: 'live', label: t('直播') },
      { key: 'vod', label: t('录播') },
    ],
    [t],
  );
  const handleGroupChange = useCallback(
    (k: string) => {
      if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
      const nextGroup = normalizeMediaLastGroupId(Number(k));
      userPickedGroupRef.current = true;
      defaultScopeAppliedRef.current = true;
      setGroupId(nextGroup);
      setSettings({ yaya_media_last_group_id: nextGroup });
      void saveSettings({ yaya_media_last_group_id: nextGroup }).catch(() => {});
      if (selectedMemberRef.current) setSelectedMember(null);
    },
    [setSettings],
  );
  const groupChips = useMemo(() => [{ label: t('关注'), id: -1, match: '' }, ...MEDIA_GROUPS], [t]);
  const filterOptions = useMemo(
    () => groupChips.map((item) => ({ key: String(item.id), label: t(item.label) })),
    [groupChips, t],
  );
  const filterBarNode = useMemo(
    () => (
      <View style={styles.filterRow}>
        <View style={{ flex: 1 }}>
          <GlassSegmentedScroll
            options={filterOptions}
            value={String(groupId)}
            onChange={handleGroupChange}
            height={FLOATING_SUB_BAR_HEIGHT}
          />
        </View>
      </View>
    ),
    [filterOptions, groupId, handleGroupChange],
  );

  const followedNames = useMemo(() => {
    const names = new Set<string>();
    followedIds.forEach((id) => {
      const member = matchFollowedMember(members, id);
      const name = member?.ownerName;
      const normalized = normalizeFollowName(String(name || ''));
      if (normalized) names.add(normalized);
    });
    return names;
  }, [members, followedIds]);
  const allLiveItems = useMemo(
    () => (discoveredLives.length ? mergeUniqueLiveItems(liveList, discoveredLives) : liveList),
    [discoveredLives, liveList],
  );
  const hasFollowedLive = useMemo(() => {
    if (followedIds.size === 0 && followedNames.size === 0) return false;
    return allLiveItems.some((item: any) =>
      matchesFollowedMediaItem(item, followedIds, followedNames),
    );
  }, [allLiveItems, followedIds, followedNames]);

  const list = useMemo(() => {
    if (tab === 'fav') {
      const g = groupId > 0 ? MEDIA_GROUPS.find((x) => x.id === groupId) : undefined;
      let favItems = filterVodFavorites(vodFavorites, {
        groupId,
        groupMatch: g?.match,
        mediaType: favMediaType,
        search: debouncedSearch,
        followedIds,
        followedNames,
      }).map(toVodItemFromFavorite);
      if (selectedMember) {
        favItems = favItems.filter((item: any) => matchesSelectedMember(item, selectedMember));
      }
      if (dateFilter) {
        favItems = favItems.filter((item: any) =>
          matchesMediaDateFilter(item.startTime ?? item.ctime, dateFilter),
        );
      }
      return favItems;
    }
    let raw = tab === 'live' ? allLiveItems : vodList;

    if (selectedMember) {
      raw = raw.filter((item: any) => matchesSelectedMember(item, selectedMember));
    } else if (groupId === -1) {
      raw = raw.filter((item: any) => matchesFollowedMediaItem(item, followedIds, followedNames));
    } else if (groupId !== 0) {
      const g = MEDIA_GROUPS.find((x) => x.id === groupId);
      if (g && g.match) {
        raw = raw.filter(
          (item) =>
            (item.nickname || '').includes(g.match) ||
            (item.title || '').includes(g.match) ||
            (item.liveRoomTitle || '').includes(g.match),
        );
      }
    }

    if (dateFilter && tab === 'vod') {
      raw = raw.filter((item: any) =>
        matchesMediaDateFilter(item.startTime ?? item.ctime, dateFilter),
      );
    }
    if (!debouncedSearch.trim()) return raw;
    const q = debouncedSearch.trim().toLowerCase();
    const qDigits = q.replace(/[^0-9]/g, '');
    return raw.filter((item) => {
      const { text, digits } = buildMediaSearchText(item);

      if (qDigits.length >= 3 && digits.includes(qDigits)) return true;
      if (text.includes(q)) return true;
      return false;
    });
  }, [
    tab,
    favMediaType,
    vodFavorites,
    allLiveItems,
    vodList,
    selectedMember,
    debouncedSearch,
    groupId,
    dateFilter,
    followedIds,
    followedNames,
  ]);

  const vodRows = useMemo(() => {
    if (tab !== 'vod' && tab !== 'fav') return null;

    const flat: { type: 'header' | 'row'; key: string; title?: string; left?: any; right?: any }[] =
      [];
    for (let i = 0; i < list.length; i += 2) {
      const leftId = String(list[i]?.liveId || (list[i] as any)?.key || i);
      const rightId = list[i + 1]
        ? String(list[i + 1]?.liveId || (list[i + 1] as any)?.key || i + 1)
        : '';
      flat.push({
        type: 'row',
        key: `r-${leftId}::${rightId}`,
        left: list[i],
        right: list[i + 1],
      });
    }
    return flat;
  }, [tab, list]);

  const memberHits = useMemo(() => {
    if (selectedMember || !debouncedSearch.trim()) return [];
    const q = debouncedSearch.trim().toLowerCase();
    return members.filter((m) => memberSearchText(m).includes(q)).slice(0, 8);
  }, [members, debouncedSearch, selectedMember]);
  const selectedGiftTotal = useMemo(
    () => (selectedGift ? giftCost(selectedGift) * (Number(giftNum) || 1) : 0),
    [giftNum, selectedGift],
  );

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  const routeParamsRef = useRef(route.params);
  routeParamsRef.current = route.params;
  const tRef = useRef(t);
  tRef.current = t;
  const tabRef = useRef(tab);
  tabRef.current = tab;

  useEffect(() => {
    const lid = routeParamsRef.current?.playLiveId;
    const directUrl = routeParamsRef.current?.playUrl;
    if (!lid && !directUrl) return;
    const request = ++playRequestRef.current;
    const isLive = routeParamsRef.current?.mode !== 'vod';
    (async () => {
      try {
        if (directUrl) {
          const title = routeParamsRef.current?.playTitle || tRef.current('直播');
          const cover = routeParamsRef.current?.playCover || '';
          const shareResolved = await resolveSharePlayableUrls([directUrl], isLive);
          if (request !== playRequestRef.current) return;
          if (shareResolved.error) {
            setPlayerError(tRef.current('该录播暂时无法播放'));
            setPlaying((p) => (p ? { ...p, resolving: false } : p));
            return;
          }
          const playUrls = shareResolved.urls.length ? shareResolved.urls : [directUrl];
          const savedItem = routeParamsRef.current?.playItem;
          const restoredItem =
            savedItem && typeof savedItem === 'object'
              ? {
                  ...savedItem,
                  liveId: lid || savedItem.liveId || savedItem.id || '',
                  title: savedItem.title || title,
                  liveCover: savedItem.liveCover || cover,
                }
              : { liveId: lid || '', title, liveCover: cover };
          setPlaying({
            url: playUrls[0],
            urls: playUrls,
            title,
            cover: normalizeUrl(cover),
            item: restoredItem,
            isLive,
            needsVlc: streamNeedsProxy(directUrl),

            position: Number(routeParamsRef.current?.playPosition) || 0,
          });

          if (lid && isLive) {
            try {
              let detail: any = await pocketApi.getLiveOne(lid).catch(() => null);
              if (!detail) detail = await pocketApi.getOpenLiveOne(lid).catch(() => null);
              if (request !== playRequestRef.current) return;
              const d: any = (detail as any)?.content || (detail as any)?.data || detail || {};
              if (d && typeof d === 'object' && Object.keys(d).length > 0) {
                setPlaying((p) => {
                  if (!p || String(p.item?.liveId || p.item?.id || '') !== String(lid)) return p;
                  return {
                    ...p,
                    item: {
                      ...d,
                      ...p.item,
                      user: p.item?.user || d?.user,
                      userInfo: p.item?.userInfo || d?.userInfo,
                      userId: p.item?.userId || d?.userId || d?.user?.userId || d?.userInfo?.userId,
                      roomId: p.item?.roomId || d?.roomId,
                    },
                  };
                });
              }
              const annText = String(d?.announcement || '').trim();
              if (annText) {
                setAnnouncement(annText);
                setAnnounceVisible(true);
                LIVE_ANNOUNCEMENT_CACHE.set(String(lid), { text: annText, ts: Date.now() });
              }
            } catch {}
          }
          if (!isLive && tabRef.current !== 'vod') {
            setTab('vod');
            setHasMore(loadedOnceRef.current.vod ? hasMoreByTabRef.current.vod : true);
          }
          return;
        }
        if (!lid) return;

        const guessTitle = routeParamsRef.current?.playTitle || tRef.current('直播');
        const guessCover = routeParamsRef.current?.playCover || '';
        setPlaying({
          url: '',
          urls: [],
          title: guessTitle,
          cover: normalizeUrl(guessCover),
          item: { liveId: lid, title: guessTitle, liveCover: guessCover },
          isLive,
          needsVlc: false,
          resolving: true,
        });

        let detail: any = await pocketApi.getLiveOne(lid).catch(() => null);
        if (request !== playRequestRef.current) return;
        if (!detail) detail = await pocketApi.getOpenLiveOne(lid).catch(() => null);
        if (request !== playRequestRef.current) return;
        const item = (detail?.content || detail?.data || detail || {}) as any;

        const annText = String(item?.announcement || '').trim();
        if (annText) {
          setAnnouncement(annText);
          setAnnounceVisible(true);
          announceAutoShownRef.current = true;
        } else {
          void pocketApi
            .getOpenLiveOne(lid)
            .then((detail2: any) => {
              if (request !== playRequestRef.current) return;
              const d2 = (detail2?.content || detail2?.data || detail2 || {}) as any;
              const annText2 = String(d2?.announcement || '').trim();
              if (annText2) {
                setAnnouncement(annText2);
                setAnnounceVisible(true);
                announceAutoShownRef.current = true;
              }
            })
            .catch(() => {});
        }
        let urls = pickPlayableUrls(item, isLive);
        if (!urls.length) {
          const found = await findLiveItemInLists(lid, isLive).catch(() => null);
          if (request !== playRequestRef.current) return;
          if (found) urls = pickPlayableUrls(found, isLive);
        }
        const shareResolved = await resolveSharePlayableUrls(urls, isLive);
        if (request !== playRequestRef.current) return;
        if (shareResolved.error) {
          setPlayerError(tRef.current('该录播暂时无法播放'));
          setPlaying((p) => (p ? { ...p, resolving: false } : p));
          return;
        }
        urls = shareResolved.urls;
        const url = urls[0] || '';
        if (!url) {
          setPlayerError(tRef.current('未解析到播放地址，请点击重试。'));
          setPlaying((p) => (p ? { ...p, resolving: false } : p));
          return;
        }
        const title =
          routeParamsRef.current?.playTitle ||
          item.title ||
          item.liveRoomTitle ||
          tRef.current('直播');
        const cover = routeParamsRef.current?.playCover || item.liveCover || item.coverPath || '';
        setPlaying({
          url,
          urls,
          title,
          cover: normalizeUrl(cover),
          item: { ...item, liveId: lid, title, liveCover: cover },
          isLive,
          needsVlc: streamNeedsProxy(url),
          resolving: false,
        });

        if (!isLive && tabRef.current !== 'vod') {
          setTab('vod');
          setHasMore(loadedOnceRef.current.vod ? hasMoreByTabRef.current.vod : true);
        }
      } catch (e) {
        if (request !== playRequestRef.current) return;
        setPlayerError(errorMessage(e));
        setPlaying((p) => (p ? { ...p, resolving: false } : p));
      }
    })();
  }, [
    routeParamsRef.current?.playLiveId,
    routeParamsRef.current?.playUrl,
    routeParamsRef.current?.playNonce,
  ]);

  useFocusEffect(
    useCallback(() => {
      setTabBarHidden(!!playing);
    }, [playing, setTabBarHidden]),
  );

  const showSearchRef = useRef(showSearch);
  showSearchRef.current = showSearch;
  const prevShowSearchRef = useRef(showSearch);
  useEffect(() => {
    if (prevShowSearchRef.current && !showSearch) {
      Keyboard.dismiss();
    }
    prevShowSearchRef.current = showSearch;
  }, [showSearch]);
  useEffect(() => {
    return navigation.addListener('blur', () => {
      if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
    });
  }, [navigation]);
  const closePlayerRef = useRef<() => void>(() => {});
  useFocusedBackHandler(() => {
    if (playingRef.current) {
      if (usePlayerStore.getState().fullscreen) {
        usePlayerStore.getState().setFullscreen(false);
        return true;
      }
      closePlayerRef.current();
      return true;
    }
    if (showSearchRef.current) {
      Keyboard.dismiss();
      setShowSearch(false);
      setSearch('');
      return true;
    }
    if (selectedMemberRef.current) {
      setSelectedMember(null);
      return true;
    }
    return false;
  });

  const doFetch = useCallback(
    async (
      mode: 'live' | 'vod',
      cursor = 0,
      append = false,
      silent = false,
      userId?: string | number,
    ) => {
      if (append && loadingRef.current) return;
      const seq = ++fetchSeqRef.current;
      loadingRef.current = true;
      if (!silent) setLoading(true);
      setError('');
      try {
        let finalCursor = cursor;
        let res: any;
        const hasMemberId = userId !== undefined && userId !== null && userId !== '';

        if (hasMemberId && Number(cursor) === 0) {
          const directRes = await pocketApi
            .getLiveList({
              next: 0,
              record: mode === 'vod',
              debug: true,
              userId,
              size: 100,
            })
            .catch(() => null);
          if (seq !== fetchSeqRef.current) return;
          const directShell = (directRes?.content ?? directRes?.data ?? directRes)?.liveList;
          if (Array.isArray(directShell) && directShell.length > 0) {
            res = directRes;
          } else {
            const probe =
              mode === 'live'
                ? await fetchLiveListShared({ debug: true }).catch(() => null)
                : await pocketApi
                    .getLiveList({ next: 0, record: true, debug: true, size: 100 })
                    .catch(() => null);
            if (seq !== fetchSeqRef.current) return;
            const probeList = probe ? normalizeLiveList(probe) : [];
            const probeNext =
              Number((probe as any)?.content?.next ?? (probe as any)?.data?.next ?? 0) || 0;
            const fallbackCursor = Number(probeList[0]?.liveId || probeNext || 0);
            if (fallbackCursor > 0) {
              finalCursor = fallbackCursor;
              res = await pocketApi.getLiveList({
                next: finalCursor,
                record: mode === 'vod',
                debug: true,
                userId,
                size: 100,
              });
            } else {
              res = directRes;
            }
          }
        } else {
          res =
            mode === 'live' && Number(finalCursor) === 0 && !hasMemberId
              ? await fetchLiveListShared({ force: !silent, debug: true })
              : await pocketApi.getLiveList({
                  next: finalCursor,
                  record: mode === 'vod',
                  debug: true,
                  userId,
                  size: 100,
                });
        }
        if (seq !== fetchSeqRef.current) return;

        const shellList = (res?.content ?? res?.data ?? res)?.liveList;
        if (!Array.isArray(shellList)) {
          const paramErr = new Error(tRef.current('直播列表加载失败'));
          paramErr.name = 'LiveListParamError';
          throw paramErr;
        }
        const next = normalizeLiveList(res);
        if (cursor === 0 && !hasMemberId) {
          lastFocusFetchAtRef.current.set(mode, Date.now());
        }

        liveParamErrorStreakRef.current = 0;
        const nextToken =
          Number(
            (res as any)?.content?.next ?? (res as any)?.data?.next ?? (res as any)?.next ?? 0,
          ) || 0;
        nextCursorByTabRef.current[mode] = nextToken;

        const nextHasMore =
          next.length > 0 && nextToken > 0 && nextToken !== cursor && nextToken !== finalCursor;
        hasMoreByTabRef.current[mode] = nextHasMore;
        if (mode === tabRef.current) {
          setHasMore(nextHasMore);
        }

        if (mode === 'live')
          setLiveList((prev) => (append ? mergeUniqueLiveItems(prev, next) : next));
        else setVodList((prev) => (append ? mergeUniqueLiveItems(prev, next) : next));
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        const message = errorMessage(err);
        const isParamErr =
          (err instanceof Error && err.name === 'LiveListParamError') ||
          /参数|param|invalid|illegal|400|422|缺少|必填/i.test(message);
        if (isParamErr) {
          liveParamErrorStreakRef.current += 1;

          logWarn(
            `[liveList] 参数错误第 ${liveParamErrorStreakRef.current} 次，保留旧列表：${message}`,
            'live',
          );
        } else {
          liveParamErrorStreakRef.current = 0;
        }
        if (!silent) setError(message);
        if (!append || isParamErr) {
          hasMoreByTabRef.current[mode] = false;
          if (mode === tabRef.current) {
            setHasMore(false);
          }
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          loadingRef.current = false;
          if (cursor === 0) {
            loadedOnceRef.current[mode] = true;
            setLoadedOnce((prev) => (prev[mode] ? prev : { ...prev, [mode]: true }));
          }
          setLoading(false);
          setRefreshing(false);
          setPageVersion((v) => v + 1);
        }
      }
    },
    [],
  );

  const reloadList = useCallback(() => {
    if (tab === 'fav') {
      const favState = useVodFavoritesStore.getState();
      if (!favState.hydrated || favState.accountKey !== favAccountKey) {
        void favState.hydrateForAccount(favAccountKey);
      }
      return;
    }
    nextCursorByTabRef.current[tab] = 0;
    hasMoreByTabRef.current[tab] = true;
    setHasMore(true);
    const mid = tab === 'vod' ? selectedMemberIdOf(selectedMemberRef.current) : '';
    void doFetch(tab, 0, false, false, mid || undefined);
  }, [doFetch, favAccountKey, tab]);

  useFocusEffect(
    useCallback(() => {
      if (playingRef.current || tab === 'fav') return undefined;
      const existingCount = tab === 'live' ? liveListRef.current.length : vodListRef.current.length;
      const lastAt = lastFocusFetchAtRef.current.get(tab) || 0;
      const hasLoaded = loadedOnceRef.current[tab] || existingCount > 0 || lastAt > 0;
      if (hasLoaded && Date.now() - lastAt < MEDIA_FOCUS_COOLDOWN_MS) {
        return undefined;
      }
      const timer = setTimeout(() => {
        if (!navigation.isFocused() || AppState.currentState !== 'active' || playingRef.current) {
          return;
        }
        const silent =
          loadedOnceRef.current[tab] ||
          (tab === 'live' ? liveListRef.current.length : vodListRef.current.length) > 0 ||
          (lastFocusFetchAtRef.current.get(tab) || 0) > 0;
        const mid = tab === 'vod' ? selectedMemberIdOf(selectedMemberRef.current) : '';
        void doFetch(tab, 0, false, silent, mid || undefined);
      }, MEDIA_FOCUS_DEFER_MS);
      return () => clearTimeout(timer);
    }, [doFetch, navigation, tab]),
  );

  const selectedMemberId = selectedMemberIdOf(selectedMember);
  useEffect(() => {
    if (!selectedMemberId) return;
    loadedOnceRef.current.vod = false;
    setLoadedOnce((prev) => (prev.vod ? { ...prev, vod: false } : prev));
    setVodList([]);
    nextCursorByTabRef.current.vod = 0;
    hasMoreByTabRef.current.vod = true;
    setHasMore(true);
    setTab('vod');
    void doFetch('vod', 0, false, false, selectedMemberId);
  }, [selectedMemberId, doFetch]);

  const prevMemberIdRef = useRef<string>('');
  useEffect(() => {
    if (prevMemberIdRef.current && !selectedMemberId && tab === 'vod') {
      loadedOnceRef.current.vod = false;
      setLoadedOnce((prev) => (prev.vod ? { ...prev, vod: false } : prev));
      setVodList([]);
      nextCursorByTabRef.current.vod = 0;
      hasMoreByTabRef.current.vod = true;
      setHasMore(true);
      void doFetch('vod', 0);
    }
    prevMemberIdRef.current = selectedMemberId;
  }, [selectedMemberId, doFetch, tab]);

  const filterPages = useRef(0);
  const loadMoreRef = useRef<(silent?: boolean) => void>(() => {});

  const [pageModeOk, setPageModeOk] = useState<boolean | null>(null);
  const scanDoneRef = useRef(false);
  useEffect(() => {
    filterPages.current = 0;
  }, [search, selectedMember, groupId, dateFilter]);

  const followLoadingRef = useRef(false);
  const followVodSeqRef = useRef(0);
  const [followFetching, setFollowFetching] = useState(false);

  useEffect(() => {
    if (tab === 'fav') {
      setAutoScanActive(false);
      return undefined;
    }
    if (loadingRef.current || loading || followFetching) {
      setAutoScanActive(!!dateFilter && tab === 'vod');
      return;
    }
    const maxPages = groupId === -1 && !selectedMember ? 60 : selectedMember ? 20 : 30;
    const canPaginate = shouldAutoPaginateMedia({
      tab,
      hasMore,
      loading: false,
      search,
      dateFilter,
      selectedMember: !!selectedMember,
      groupId,
      followReadyForCursor: pageModeOk === false || scanDoneRef.current,
      items: vodList,
      scannedPages: filterPages.current,
      maxPages,
    });
    setAutoScanActive(canPaginate && !!dateFilter);
    if (!canPaginate) return;

    filterPages.current += 1;
    const id = setTimeout(() => loadMoreRef.current(groupId === -1 || !!dateFilter), 60);
    return () => clearTimeout(id);
  }, [
    search,
    selectedMember,
    dateFilter,
    hasMore,
    loading,
    followFetching,
    tab,
    groupId,
    pageVersion,
    pageModeOk,
    vodList,
  ]);

  useEffect(() => {
    if (groupId !== -1 || tab !== 'vod' || selectedMember) {
      followVodSeqRef.current += 1;
      followLoadingRef.current = false;
      setFollowFetching(false);
    }
  }, [groupId, tab, selectedMember]);

  useEffect(() => {
    followVodSeqRef.current += 1;
    followLoadingRef.current = false;
    setFollowFetching(false);
  }, [token]);

  const loadFollowVodFast = useCallback(async () => {
    if (
      followLoadingRef.current ||
      groupIdRef.current !== -1 ||
      tabRef.current !== 'vod' ||
      selectedMemberRef.current
    )
      return;
    if (!useSettingsStore.getState().settings.p48Token) {
      scanDoneRef.current = true;
      return;
    }
    const seq = ++followVodSeqRef.current;
    const isRunActive = () =>
      followVodSeqRef.current === seq &&
      groupIdRef.current === -1 &&
      tabRef.current === 'vod' &&
      !selectedMemberRef.current;
    followLoadingRef.current = true;
    setFollowFetching(true);
    const t0 = Date.now();
    const PAGE_SIZE = 100;
    const startTimeOf = (it: any) => Number(it?.startTime || it?.ctime || 0);
    const merge = (items: any[]) => {
      if (!isRunActive()) return;
      setVodList((prev) => {
        const merged = mergeUniqueLiveItems(prev, items);
        return merged.sort((a: any, b: any) => startTimeOf(b) - startTimeOf(a) || 0);
      });
    };
    try {
      const ids = await fetchFollowedIdsShared(useSettingsStore.getState().settings.p48Token).catch(
        () => [] as string[],
      );
      if (!isRunActive()) return;

      const userIds: string[] = [];
      const seen = new Set<string>();
      for (const m of members) {
        const mid = String((m as any).id || (m as any).userId || (m as any).memberId || '');
        if (mid && ids.includes(mid) && !seen.has(mid)) {
          seen.add(mid);
          userIds.push(mid);
        }
      }

      if (!userIds.length) {
        const page1 = await pocketApi
          .getLiveList({ next: 0, record: true, debug: true, size: PAGE_SIZE })
          .catch(() => null);
        if (!isRunActive()) return;
        if (page1) merge(normalizeLiveList(page1));
        scanDoneRef.current = true;
        return;
      }
      const BATCH = 8;
      for (let i = 0; i < userIds.length; i += BATCH) {
        if (!isRunActive()) return;
        const chunk = userIds.slice(i, i + BATCH);
        const results = await Promise.allSettled(
          chunk.map((uid) =>
            pocketApi.getLiveList({
              next: 0,
              record: true,
              debug: true,
              size: PAGE_SIZE,
              userId: uid,
            }),
          ),
        );
        if (!isRunActive()) return;
        let got = 0;
        const batchItems: any[] = [];
        for (const r of results) {
          if (r.status !== 'fulfilled') continue;
          const items = normalizeLiveList(r.value);
          if (items.length) {
            got += 1;
            batchItems.push(...items);
          }
        }
        if (batchItems.length) {
          merge(batchItems);
        }
        setPageVersion((v) => v + 1);
        logInfo(
          `[FollowVod] userId 直查批次 ${i / BATCH + 1}/${Math.ceil(userIds.length / BATCH)} 命中成员=${got}/${chunk.length}`,
        );
      }
      logInfo(
        `[FollowVod] userId 并发直查完成 members=${userIds.length} 耗时=${Date.now() - t0}ms`,
      );
    } catch (e) {
      if (!isRunActive()) return;
      logWarn(`[FollowVod] userId 直查失败，退回游标链 ${String(e)}`);
      setPageModeOk(false);
    } finally {
      if (followVodSeqRef.current === seq) {
        followLoadingRef.current = false;
        setFollowFetching(false);
        scanDoneRef.current = true;
      }
    }
  }, [members]);

  const [refreshTick, setRefreshTick] = useState(0);
  useEffect(() => {
    if (groupId === -1 && tab === 'vod' && token && !selectedMember) {
      scanDoneRef.current = false;
      void loadFollowVodFast();
    }
  }, [groupId, tab, token, refreshTick, selectedMember, members.length, loadFollowVodFast]);

  useEffect(() => {
    let alive = true;
    const trimmedToken = String(token || '').trim();
    setFollowedIds(peekFollowedIdsShared(trimmedToken));
    const offSub = subscribeFollowedIds((ids, tk) => {
      if (alive && tk === trimmedToken) {
        setFollowedIds(ids);
        setFollowedIdsReady(true);
      }
    });

    if (!trimmedToken) {
      setFollowedIdsReady(true);
      return () => {
        alive = false;
        offSub();
      };
    }

    void hydrateFollowedIdsShared(trimmedToken).then((cached) => {
      if (!alive || !cached.cached) return;
      setFollowedIds(new Set(cached.ids));
      setFollowedIdsReady(true);
    });
    let followDeferTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelFollowDefer = () => {
      if (followDeferTimer) {
        clearTimeout(followDeferTimer);
        followDeferTimer = null;
      }
    };
    const load = () => {
      if (AppState.currentState !== 'active' || !navigation.isFocused()) return;
      lastFollowedFetchAtRef.current = Date.now();
      fetchFollowedIdsShared(trimmedToken)
        .then((ids) => {
          if (!alive) return;
          setFollowedIds(new Set(ids));
          setFollowedIdsReady(true);
        })
        .catch(() => {
          if (alive) setFollowedIdsReady(true);
        });
    };
    const scheduleLoadOnFocus = () => {
      if (Date.now() - lastFollowedFetchAtRef.current < MEDIA_FOCUS_COOLDOWN_MS) return;
      cancelFollowDefer();
      followDeferTimer = setTimeout(() => {
        followDeferTimer = null;
        if (alive) load();
      }, MEDIA_FOCUS_DEFER_MS);
    };
    load();

    const offFocus = navigation.addListener('focus', scheduleLoadOnFocus);
    const offBlur = navigation.addListener('blur', cancelFollowDefer);
    return () => {
      alive = false;
      offSub();
      cancelFollowDefer();
      offFocus();
      offBlur();
    };
  }, [navigation, token]);

  useEffect(() => {
    const trimmed = String(token || '').trim();
    const peeked = peekFollowedIdsShared(trimmed);
    followLoadingRef.current = false;
    setFollowFetching(false);
    setFollowedIds(peeked);
    setFollowedIdsReady(!trimmed || peeked.size > 0);
    if (prevTokenForGroupRef.current !== token) {
      prevTokenForGroupRef.current = token;
      userPickedGroupRef.current = false;
      defaultScopeAppliedRef.current = false;
      if (!trimmed && groupIdRef.current === -1) {
        setGroupId(0);
      }
    }
  }, [token]);

  useEffect(() => {
    if (prevScopePrefRef.current !== mediaDefaultScope) {
      prevScopePrefRef.current = mediaDefaultScope;
      userPickedGroupRef.current = false;
      defaultScopeAppliedRef.current = false;
    }
  }, [mediaDefaultScope]);

  useEffect(() => {
    if (prevTabForGroupRef.current !== tab) {
      prevTabForGroupRef.current = tab;
      if (!userPickedGroupRef.current && mediaDefaultScope === 'followed') {
        defaultScopeAppliedRef.current = false;
      }
    }
  }, [mediaDefaultScope, tab]);

  useEffect(() => {
    if (!settingsHydrated || userPickedGroupRef.current || defaultScopeAppliedRef.current) return;
    const trimmedToken = String(token || '').trim();
    if (mediaDefaultScope === 'all') {
      defaultScopeAppliedRef.current = true;
      if (groupIdRef.current !== 0) setGroupId(0);
      return;
    }
    if (mediaDefaultScope === 'remember') {
      if (mediaLastGroupId === -1) {
        if (!trimmedToken) {
          defaultScopeAppliedRef.current = true;
          if (groupIdRef.current !== 0) setGroupId(0);
          return;
        }
        if (!followedIdsReady) return;
        defaultScopeAppliedRef.current = true;
        const target = followedIds.size > 0 ? -1 : 0;
        if (groupIdRef.current !== target) setGroupId(target);
        return;
      }
      defaultScopeAppliedRef.current = true;
      if (groupIdRef.current !== mediaLastGroupId) setGroupId(mediaLastGroupId);
      return;
    }
    if (!trimmedToken) {
      defaultScopeAppliedRef.current = true;
      if (groupIdRef.current !== 0) setGroupId(0);
      return;
    }
    if (!followedIdsReady) return;
    if (followedIds.size === 0) {
      defaultScopeAppliedRef.current = true;
      if (groupIdRef.current !== 0) setGroupId(0);
      return;
    }
    if (tab === 'live') {
      if (hasFollowedLive) {
        defaultScopeAppliedRef.current = true;
        if (groupIdRef.current !== -1) setGroupId(-1);
        return;
      }
      if (!loadedOnce.live || loading) return;
      defaultScopeAppliedRef.current = true;
      if (groupIdRef.current !== 0) setGroupId(0);
      return;
    }
    defaultScopeAppliedRef.current = true;
    if (groupIdRef.current !== -1) setGroupId(-1);
  }, [
    followedIds.size,
    followedIdsReady,
    hasFollowedLive,
    loadedOnce.live,
    loading,
    mediaDefaultScope,
    mediaLastGroupId,
    settingsHydrated,
    tab,
    token,
  ]);

  useEffect(() => {
    if (tab !== 'live' || playing) return;
    let id: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (id) {
        clearInterval(id);
        id = null;
      }
    };
    const sync = () => {
      if (AppState.currentState === 'active' && navigation.isFocused()) {
        if (!id) {
          id = setInterval(() => {
            if (AppState.currentState !== 'active' || !navigation.isFocused()) return;
            doFetch('live', 0, false, true);
          }, 60000);
        }
      } else {
        stop();
      }
    };
    sync();
    const offFocus = navigation.addListener('focus', sync);
    const offBlur = navigation.addListener('blur', stop);
    const appSub = AppState.addEventListener('change', sync);
    return () => {
      stop();
      offFocus();
      offBlur();
      appSub.remove();
    };
  }, [tab, playing, doFetch, navigation]);

  useEffect(
    () => () => {
      setLiveImmersiveMode(false);
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    },
    [],
  );

  const inSystemPipRef = useRef(false);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        if (!inSystemPipRef.current) {
          ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(
            () => {},
          );
        }
      } else if (state === 'active' && playing) {
        const wantLandscape = usePlayerStore.getState().fullscreen || isFullscreen || isLandscape;
        ScreenOrientation.lockAsync(
          wantLandscape
            ? ScreenOrientation.OrientationLock.LANDSCAPE
            : ScreenOrientation.OrientationLock.PORTRAIT_UP,
        ).catch(() => {});
      }
    });
    return () => sub.remove();
  }, [playing, isFullscreen, isLandscape]);

  const closePlayer = useCallback(() => {
    playRequestRef.current += 1;

    setIsFullscreen(false);
    setIsLandscape(false);
    setLiveImmersiveMode(false);
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    setPlaying(null);
    setAnnouncement('');
    setAnnounceVisible(false);

    announceAutoShownRef.current = false;

    if (route.params?.fromRoom) navigation.goBack();
  }, [navigation, route.params?.fromRoom]);
  closePlayerRef.current = closePlayer;

  const videoSizeRef = useRef<{ w: number; h: number } | null>(null);
  const handleMiniPlayer = useCallback(
    (audioOnly = false) => {
      const cur = playing;
      if (!cur?.url) return;
      const pst = usePlayerStore.getState();
      const useAudioOnly = audioOnly === true;
      useMiniPlayerStore.getState().open({
        url: cur.url,
        title: cur.title,
        cover: cur.cover,
        isLive: !!cur.isLive,
        ...(useAudioOnly ? { audioOnly: true } : {}),
        position: pst.position,
        aspectW: pst.detectedAspect?.w || videoSizeRef.current?.w,
        aspectH: pst.detectedAspect?.h || videoSizeRef.current?.h,
        isLandscape: pst.detectedAspect ? pst.detectedLandscape : undefined,
        backTo: {
          mode: cur.isLive ? 'live' : 'vod',
          playUrl: cur.url,
          playLiveId: String(cur.item?.liveId || cur.item?.id || '') || undefined,
          playTitle: cur.title,
          playCover: cur.cover,
          playItem: cur.item,
        },
      });
      closePlayer();
    },
    [playing, closePlayer],
  );

  useEffect(() => {
    setLiveEnded(false);
    setLiveSummary(null);
  }, [playing?.item?.liveId, playing?.url]);

  useEffect(() => {
    if (!liveBarrage.liveEnded || !playing?.isLive) return;
    const liveId = String(playing.item?.liveId || playing.item?.id || '');
    if (!liveId) {
      setLiveEnded(true);
      return;
    }
    let active = true;
    setLiveEnded(true);
    Promise.all([
      pocketApi.getLiveResult(liveId).catch(() => null),
      pocketApi.getLiveRank(liveId).catch(() => null),
    ]).then(([resultRes, rankRes]) => {
      if (!active) return;
      const result: any =
        (resultRes as any)?.content || (resultRes as any)?.data || resultRes || {};
      const item: any = playing.item || {};
      const liveMs = Number(result.liveTime || result.duration || result.liveDurationMs) || 0;
      const top = normalizeLiveRank(rankRes)
        .slice(0, 3)
        .map((row) => ({ name: row.name, value: String(row.value || '') }));
      setLiveSummary({
        title: String(result.title || result.liveTitle || item.title || playing.title || ''),
        member: String(
          result.userName ||
            result.nickname ||
            item.nickname ||
            item.ownerName ||
            item.user?.nickName ||
            '',
        ),
        startTime: String(result.startTime || result.liveStartTime || item.startTime || ''),
        duration:
          liveMs > 0 ? formatDuration(liveMs > 10000 ? Math.round(liveMs / 1000) : liveMs) : '',
        top,
      });
    });
    return () => {
      active = false;
    };
  }, [liveBarrage.liveEnded, playing?.isLive, playing?.item, playing?.title]);

  useEffect(() => {
    const u = String(playing?.url || '');
    if (!u || !isSharePageUrl(u)) return;
    let cancelled = false;
    (async () => {
      const resolved = await resolveSharePlayableUrls([u], !!playing?.isLive);
      if (cancelled) return;
      if (resolved.urls.length) {
        const nextUrl = resolved.urls[0];
        setPlaying((p) =>
          p && String(p.url || '') === u
            ? {
                ...p,
                url: nextUrl,
                urls: resolved.urls,
                needsVlc: streamNeedsProxy(nextUrl),
                resolving: false,
              }
            : p,
        );
      } else {
        setPlayerError(t('该录播暂时无法播放'));
        setPlaying((p) =>
          p && String(p.url || '') === u ? { ...p, url: '', urls: [], resolving: false } : p,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing?.url]);

  useEffect(() => {
    if (playing?.isLive) {
      // Respect user's persisted announcement collapse preference.
    }
  }, [playing?.item?.liveId, playing?.isLive]);

  const refreshAnnouncement = async () => {
    if (!playing || !playing.isLive) return;
    const reqSeq = playRequestRef.current;
    const liveId = String(playing.item?.liveId || '');
    if (!liveId) return;
    try {
      const detail = await pocketApi.getLiveOne(liveId).catch(() => null);
      if (reqSeq !== playRequestRef.current) return;
      const detail2 = !detail ? await pocketApi.getOpenLiveOne(liveId).catch(() => null) : null;
      if (reqSeq !== playRequestRef.current) return;
      const d = (detail || detail2 || {}) as any;
      const annText = String(
        d?.content?.announcement || d?.announcement || d?.data?.announcement || '',
      ).trim();
      if (!annText) {
        setAnnouncement('');
        setAnnounceVisible(false);
        return;
      }
      LIVE_ANNOUNCEMENT_CACHE.set(liveId, { text: annText, ts: Date.now() });
      setAnnouncement(annText);
      setAnnounceVisible(true);
    } catch {
      if (reqSeq === playRequestRef.current) {
        setAnnounceVisible(false);
      }
    }
  };

  useEffect(() => {
    if (!playing?.isLive) return;
    const liveId = String(playing.item?.liveId || '');
    if (!liveId) return;
    const cached = LIVE_ANNOUNCEMENT_CACHE.get(liveId);
    if (cached && cached.text && Date.now() - cached.ts < LIVE_ANNOUNCEMENT_CACHE_TTL_MS) {
      setAnnouncement(cached.text);
      setAnnounceVisible(true);
    } else {
      void refreshAnnouncement();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing?.item?.liveId, playing?.isLive]);

  const switchTab = (next: 'live' | 'vod' | 'fav') => {
    if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
    startTransition(() => {
      setTab(next);
      if (next === 'fav') {
        setHasMore(false);
        const favState = useVodFavoritesStore.getState();
        if (!favState.hydrated || favState.accountKey !== favAccountKey) {
          void favState.hydrateForAccount(favAccountKey);
        }
      } else {
        setHasMore(loadedOnceRef.current[next] ? hasMoreByTabRef.current[next] : true);
      }
    });
  };

  useEffect(() => {
    const mode = route.params?.mode;
    if (mode === 'live' || mode === 'vod') {
      if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
      setTab((prev) => (prev === mode ? prev : mode));
      setHasMore(loadedOnceRef.current[mode] ? hasMoreByTabRef.current[mode] : true);
    }
  }, [route.params?.mode]);

  const refreshList = () => {
    if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
    if (tab === 'fav') {
      const favState = useVodFavoritesStore.getState();
      if (!favState.hydrated || favState.accountKey !== favAccountKey) {
        setRefreshing(true);
        void favState.hydrateForAccount(favAccountKey).finally(() => setRefreshing(false));
      } else {
        setRefreshing(false);
      }
      return;
    }
    setRefreshing(true);
    if (tab === 'live') {
      void useDiscoveredLivesStore.getState().revalidate();
    }
    reloadList();

    setRefreshTick((v) => v + 1);
  };

  const refreshListRef = useRef(refreshList);
  refreshListRef.current = refreshList;
  const handleRefreshList = useCallback(() => refreshListRef.current(), []);
  const handleToggleFavorites = useCallback(() => {
    if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
    startTransition(() => {
      setTab((prev) => (prev === 'fav' ? lastBrowseTabRef.current : 'fav'));
    });
  }, []);
  const handleOpenCalendar = useCallback(() => {
    if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
    startTransition(() => setShowCalendar(true));
  }, []);
  const handleToggleSearch = useCallback(() => {
    if (showSearchRef.current) {
      Keyboard.dismiss();
    }
    startTransition(() => setShowSearch((v) => !v));
  }, []);
  const headerRight = useMemo(
    () => (
      <>
        <FloatingHeaderAction
          icon={tab === 'fav' ? 'heart' : 'heart-outline'}
          active={tab === 'fav'}
          accessibilityLabel={t('收藏')}
          onPress={handleToggleFavorites}
        />
        <FloatingHeaderAction
          icon="calendar-month"
          active={!!dateFilter || showCalendar}
          accessibilityLabel={t('日历')}
          onPress={handleOpenCalendar}
        />
        <FloatingHeaderAction
          icon={showSearch ? 'close' : 'magnify'}
          active={showSearch}
          accessibilityLabel={showSearch ? t('关闭搜索') : t('搜索')}
          onPress={handleToggleSearch}
        />
        <FloatingHeaderAction
          icon="refresh"
          accessibilityLabel={t('刷新')}
          onPress={handleRefreshList}
        />
      </>
    ),
    [
      dateFilter,
      handleOpenCalendar,
      handleRefreshList,
      handleToggleFavorites,
      handleToggleSearch,
      showCalendar,
      showSearch,
      t,
      tab,
    ],
  );

  const loadMore = (silent = false) => {
    if (tab === 'fav' || loading || loadingRef.current || !hasMore) return;
    const mid = selectedMember
      ? String(
          selectedMember.id ||
            (selectedMember as any).userId ||
            (selectedMember as any).memberId ||
            '',
        )
      : undefined;
    doFetch(tab, nextCursorByTabRef.current[tab], true, silent, mid || undefined);
  };
  loadMoreRef.current = loadMore;

  const startPlay = async (item: VODItem, forceLive = tab === 'live') => {
    if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
    const request = ++playRequestRef.current;
    setError('');
    setPlayerError('');
    setUseWebPlayer(false);
    setIsFullscreen(false);
    setIsLandscape(false);
    setVideoRotate(0);
    manualOrientRef.current = false;
    setLiveImmersiveMode(false);
    setDuration(0);
    setAnnouncement('');
    setAnnounceVisible(false);
    announceAutoShownRef.current = false;

    setPlaying({
      url: '',
      urls: [],
      title: item.title || item.liveRoomTitle || t('直播 / 回放'),
      cover: item.liveCover || item.coverPath,
      item,
      isLive: forceLive,
      needsVlc: false,
      resolving: true,
    });
    try {
      let urls = pickPlayableUrls(item, forceLive);

      {
        const shareResolved = await resolveSharePlayableUrls(urls, forceLive);
        if (request !== playRequestRef.current) return;
        if (shareResolved.error) {
          setPlayerError(t('该录播暂时无法播放'));
          setPlaying((p) => (p ? { ...p, url: '', urls: [], resolving: false } : p));
          return;
        }
        urls = shareResolved.urls;
      }
      let detail: any = item;
      const initialUrl = urls[0] || '';
      if (initialUrl) {
        setPlaying({
          url: initialUrl,
          urls,
          title: item.title || item.liveRoomTitle || t('直播 / 回放'),
          cover: item.liveCover || item.coverPath,
          item,
          isLive: forceLive,
          needsVlc: streamNeedsProxy(initialUrl),
        });
      }
      if (item.liveId) {
        detail = await pocketApi.getLiveOne(item.liveId).catch(() => null);
        if (request !== playRequestRef.current) return;
        urls = [...pickPlayableUrls(detail, forceLive), ...urls];
        const d = (detail || {}) as any;
        const annText = String(
          d?.content?.announcement || d?.announcement || d?.data?.announcement || '',
        ).trim();
        if (annText) {
          setAnnouncement(annText);
          if (item.liveId) {
            LIVE_ANNOUNCEMENT_CACHE.set(String(item.liveId), { text: annText, ts: Date.now() });
          }
          setAnnounceVisible(true);

          announceAutoShownRef.current = true;
        }
        if (!urls.filter(Boolean).length) {
          const detail2 = await pocketApi.getOpenLiveOne(item.liveId).catch(() => null);
          if (request !== playRequestRef.current) return;
          if (detail2) {
            detail = detail2;
            urls = [...pickPlayableUrls(detail2, forceLive), ...urls];
            const d2 = detail2 as any;
            const annText2 = String(
              d2?.content?.announcement || d2?.announcement || d2?.data?.announcement || '',
            ).trim();
            if (annText2 && !annText) {
              setAnnouncement(annText2);
              if (item.liveId) {
                LIVE_ANNOUNCEMENT_CACHE.set(String(item.liveId), {
                  text: annText2,
                  ts: Date.now(),
                });
              }
              setAnnounceVisible(true);
              announceAutoShownRef.current = true;
            }
          }
        } else if (!annText) {
          // 公告兜底查询放到后台，绝不阻塞播放器首帧启动
          const capturedLiveId = item.liveId;
          void pocketApi
            .getOpenLiveOne(capturedLiveId)
            .then((detail2) => {
              if (!detail2 || request !== playRequestRef.current) return;
              const d2 = detail2 as any;
              const annText2 = String(
                d2?.content?.announcement || d2?.announcement || d2?.data?.announcement || '',
              ).trim();
              if (annText2) {
                setAnnouncement(annText2);
                LIVE_ANNOUNCEMENT_CACHE.set(String(capturedLiveId), {
                  text: annText2,
                  ts: Date.now(),
                });
                setAnnounceVisible(true);
                announceAutoShownRef.current = true;
              }
            })
            .catch(() => {});
        }
        const detailShareResolved = await resolveSharePlayableUrls(urls, forceLive);
        if (request !== playRequestRef.current) return;
        if (detailShareResolved.error && !urls.some((u) => !isSharePageUrl(String(u)))) {
          setPlayerError(t('该录播暂时无法播放'));
          setPlaying((p) => (p ? { ...p, url: '', urls: [], resolving: false } : p));
          return;
        }
        urls = detailShareResolved.urls;
      }
      const scorer = forceLive ? liveStreamScore : streamScore;
      urls = Array.from(new Set(urls.filter(Boolean))).sort((a, b) => scorer(b) - scorer(a));
      const baseUrl = urls[0] || '';
      if (!baseUrl) {
        setPlayerError(t('未解析到播放地址，可点击重试'));
        setPlaying((p) => (p ? { ...p, resolving: false } : p));
        return;
      }
      let finalUrl = baseUrl;
      let finalUrls = urls;
      if (!forceLive) {
        const offlineUri = await resolvePlayableUri(baseUrl).catch(() => null);
        if (request !== playRequestRef.current) return;
        if (offlineUri && /^file:/i.test(offlineUri)) {
          finalUrl = offlineUri;
          finalUrls = Array.from(new Set([offlineUri, ...urls]));
        }
      }
      setPlaying({
        url: finalUrl,
        urls: finalUrls,
        title: item.title || item.liveRoomTitle || t('直播 / 回放'),
        cover: item.liveCover || item.coverPath,
        item: { ...item, ...(detail?.content || detail?.data || detail) },
        isLive: forceLive,
        needsVlc: streamNeedsProxy(finalUrl),
        resolving: false,
      });
    } catch (err) {
      if (request !== playRequestRef.current) return;

      try {
        const curUrl = String(playingRef.current?.url || '');
        if (/\.html(\?|$)/i.test(curUrl) || curUrl.includes('h5.48.cn')) setLiveEnded(true);
      } catch {}
      logWarn('[player] startPlay failed:', errorMessage(err));
      setError(t('播放失败，请重试'));
      setPlayerError(t('播放失败，请重试'));
      setPlaying((p) => (p ? { ...p, resolving: false } : p));
    }
  };

  const refreshLiveStream = async () => {
    const current = playingRef.current;
    if (!current?.isLive) return;
    const id = String(current.item?.liveId || current.item?.id || '');
    if (!id) {
      usePlayerStore.getState().requestKernelRebuild();
      return;
    }
    const request = ++playRequestRef.current;
    let detail = await pocketApi.getLiveOne(id).catch(() => null);
    if (request !== playRequestRef.current) return;
    let urls = pickPlayableUrls(detail, true);
    if (!urls.length) {
      detail = await pocketApi.getOpenLiveOne(id).catch(() => null);
      if (request !== playRequestRef.current) return;
      urls = pickPlayableUrls(detail, true);
    }
    if (playingRef.current !== current) return;
    const rawDetail = (detail?.content || detail?.data || detail || {}) as Record<string, any>;
    if (urls[0] && urls[0] !== current.url) {
      setPlaying({
        ...current,
        url: urls[0],
        urls,
        needsVlc: streamNeedsProxy(urls[0]),
        item: { ...current.item, ...rawDetail },
      });
      return;
    }
    if (!urls.length && Number(rawDetail.status) === 2) {
      setLiveEnded(true);
      return;
    }
    usePlayerStore.getState().requestKernelRebuild();
  };

  const openGiftPanel = async (source = playingRef.current || playing) => {
    if (!source?.item?.liveId) {
      setGiftStatus(t('当前直播缺少 liveId，不能送礼'));
      setGiftVisible(true);
      return;
    }
    setGiftVisible(true);
    setGiftStatus('');
    setSelectedGift(null);
    try {
      let anchorUserId = acceptUserId(source.item);
      if (!anchorUserId && source.item?.liveId) {
        const one = await pocketApi.getLiveOne(String(source.item.liveId)).catch(() => null);
        const d: any = (one as any)?.content || (one as any)?.data || one || {};
        anchorUserId = acceptUserId(d);
        if (anchorUserId) {
          setPlaying((p) =>
            p && String(p.item?.liveId || p.item?.id || '') === String(source.item.liveId)
              ? {
                  ...p,
                  item: {
                    ...d,
                    ...p.item,
                    user: p.item?.user || d?.user,
                    userInfo: p.item?.userInfo || d?.userInfo,
                    userId: p.item?.userId || anchorUserId,
                  },
                }
              : p,
          );
        }
      }
      const [moneyRes] = await Promise.all([pocketApi.getUserMoney().catch(() => null)]);
      let next: any[] = [];

      const liveSceneRes = anchorUserId
        ? await pocketApi
            .getLiveGiftList(String(source.item.liveId), String(anchorUserId))
            .catch(() => null)
        : null;
      next = normalizeGiftList(liveSceneRes);
      const liveGiftRes = next.length
        ? null
        : await pocketApi.getGiftList(String(source.item.liveId)).catch(() => null);
      if (!next.length) next = normalizeGiftList(liveGiftRes);

      const scoreRes = anchorUserId
        ? await pocketApi.getScoreGiftListByMember(String(anchorUserId)).catch(() => null)
        : null;
      const scoreGifts = normalizeGiftList(scoreRes);
      if (scoreGifts.length) {
        const seen = new Set(next.map((g: any) => String(g.giftId || g.id)));
        next = next.concat(scoreGifts.filter((g: any) => !seen.has(String(g.giftId || g.id))));
      }
      try {
        logInfo(
          `[gift.list] live type2 count=${scoreGifts.length} names=${scoreGifts
            .map((g: any) => String(g.giftName || g.name || ''))
            .join('|')
            .slice(0, 300)}`,
          'gift',
        );
      } catch {}
      if (!next.length) {
        logWarn(
          `[live-gift] 直播礼物列表为空 liveId=${String(source.item.liveId)} raw=${JSON.stringify(liveGiftRes)?.slice(0, 300)}`,
        );
        if (anchorUserId) {
          const byMember = await pocketApi
            .getGiftListByMember(String(anchorUserId))
            .catch(() => null);
          next = normalizeGiftList(byMember);
        }
      }

      try {
        const qin = next.filter((g: any) =>
          String(g.giftName || g.name || '').includes('琴音生花'),
        );
        if (qin.length) next = [...qin, ...next.filter((g: any) => !qin.includes(g))];
      } catch {}
      setGifts(next);
      try {
        const names = next.map((g: any) => String(g.giftName || g.name || '')).filter(Boolean);
        logInfo(
          `[gift.list] live count=${next.length} hasQinYin=${names.some((n) => n.includes('琴音生花')) ? 'yes' : 'no'} names=${names.slice(0, 40).join('|')}`,
          'gift',
        );
      } catch {}

      setBalance(
        moneyRes?.content?.moneyTotal !== undefined ? String(moneyRes.content.moneyTotal) : '',
      );
      setGiftStatus(
        next.length ? t('已加载 {count} 个礼物', { count: next.length }) : t('礼物列表为空'),
      );
    } catch (err) {
      setGifts([]);
      setGiftStatus(t('加载礼物失败：{error}', { error: errorMessage(err) }));
    }
  };

  const sendGift = async () => {
    if (giftSending) return;
    if (!playing || !selectedGift) {
      setGiftStatus(t('请先选择礼物'));
      return;
    }
    const num = Math.max(1, Math.floor(Number(giftNum) || 1));
    let targetUserId = acceptUserId(playing.item);
    let prefetchedCrm: string | null = null;
    if (!targetUserId && playing.item?.liveId) {
      setGiftSending(true);
      setGiftStatus(t('正在发送...'));
      try {
        const one = await pocketApi.getLiveOne(String(playing.item.liveId)).catch(() => null);
        const d: any = (one as any)?.content || (one as any)?.data || one || {};
        prefetchedCrm = String(d?.crm || '');
        targetUserId = acceptUserId(d);
        if (targetUserId) {
          setPlaying((p) =>
            p && String(p.item?.liveId || p.item?.id || '') === String(playing.item.liveId)
              ? {
                  ...p,
                  item: {
                    ...d,
                    ...p.item,
                    user: p.item?.user || d?.user,
                    userInfo: p.item?.userInfo || d?.userInfo,
                    userId: p.item?.userId || targetUserId,
                  },
                }
              : p,
          );
        }
      } catch {}
      if (!targetUserId) {
        setGiftSending(false);
        setGiftStatus(t('无法获取主播 ID，不能送礼'));
        return;
      }
    }
    if (!targetUserId) {
      setGiftStatus(t('无法获取主播 ID，不能送礼'));
      return;
    }
    setGiftSending(true);
    setGiftStatus(t('正在发送...'));
    try {
      let crm = prefetchedCrm ?? '';
      if (prefetchedCrm === null) {
        try {
          const one = await pocketApi.getLiveOne(String(playing.item.liveId));
          crm = String((one as any)?.content?.crm || '');
        } catch {}
      }

      const giftNameText = String(giftName(selectedGift) || '');
      const preferredCode = Number((selectedGift as any).businessCode ?? 0) || 0;
      const codes = Array.from(
        new Set([preferredCode, ...(giftNameText.includes('琴音生花') ? [5] : [])]),
      );
      let sent = false;
      let lastErr: any = null;
      for (const code of codes) {
        try {
          await pocketApi.sendGift({
            giftId: String(selectedGift.giftId || selectedGift.id),
            liveId: String(playing.item.liveId),
            acceptUserId: targetUserId,
            giftNum: num,
            crm,
            businessCode: code,
          });
          sent = true;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (!sent) throw lastErr || new Error(t('送礼失败'));
      setGiftStatus(t('已送出 {num} 个 {giftName}', { num, giftName: giftName(selectedGift) }));
      const money = await pocketApi.getUserMoney().catch(() => null);
      if (money?.content?.moneyTotal !== undefined) setBalance(String(money.content.moneyTotal));
    } catch (err) {
      setGiftStatus(t('送礼失败：{error}', { error: errorMessage(err) }));
    } finally {
      setGiftSending(false);
    }
  };

  const openRankPanel = async (source = playingRef.current || playing) => {
    if (!source?.item?.liveId) {
      setRankRows([]);
      setRankStatus(t('当前直播缺少 liveId，不能获取贡献榜'));
      setRankVisible(true);
      return;
    }
    setRankVisible(true);

    setRankRows([]);
    setRankStatus(t('加载中…'));
    try {
      const res = await pocketApi.getLiveRank(String(source.item.liveId));
      const rows = normalizeLiveRank(res);
      setRankRows(rows);
      if (
        rows.some((row, index) => row.userId && (!row.avatar || rankNameIsFallback(row, index)))
      ) {
        setRankStatus(t('正在补充 {count} 位贡献用户资料...', { count: rows.length }));
        const enriched = await Promise.all(
          rows.map(async (row, index) => {
            if (!row.userId || (row.avatar && !rankNameIsFallback(row, index))) return row;
            try {
              const profile = profileFromUserRes(
                await pocketApi.getUserProfile(String(row.userId)),
              );
              return {
                ...row,
                name: profile.name || row.name,
                avatar: profile.avatar || row.avatar,
              };
            } catch {
              return row;
            }
          }),
        );
        setRankRows(enriched);
        setRankStatus(
          enriched.length
            ? t('已加载 {count} 位贡献用户', { count: enriched.length })
            : t('贡献榜为空'),
        );
      } else {
        setRankStatus(
          rows.length ? t('已加载 {count} 位贡献用户', { count: rows.length }) : t('贡献榜为空'),
        );
      }
    } catch (err) {
      setRankRows([]);
      setRankStatus(t('贡献榜加载失败：{error}', { error: errorMessage(err) }));
    }
  };

  const screen = useWindowDimensions();

  useEffect(() => {
    if (usePlayerStore.getState().detectedAspect) return;
    if (screen.width > 0 && screen.height > 0) setPipAspectLive(screen.width > screen.height);
  }, [screen.width, screen.height]);

  const [inSystemPip, setInSystemPip] = useState(false);
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('PipEnteredChanged', (entered: boolean) => {
      inSystemPipRef.current = !!entered;
      setInSystemPip(!!entered);
    });
    return () => sub.remove();
  }, []);

  const startPlayRef = useRef(startPlay);
  startPlayRef.current = startPlay;
  const handlePlayCard = useCallback((it: VODItem) => {
    hapticSelection();
    void startPlayRef.current(it);
  }, []);

  const downloadVodCard = useCallback(
    async (it: VODItem) => {
      const displayTitle = String(it.title || it.liveRoomTitle || t('录播回放'));
      try {
        if (!pickPlayableUrls(it, false).length) {
          showToast(t('正在解析录播下载地址…'));
        }
        const resolved = await resolveMediaPlayableUrls(it, false);
        const candidates = pickDownloadableReplayUrls(resolved.urls);
        const targetUrl = candidates[0];
        if (!targetUrl) {
          showToast(t('未解析到可下载的录播地址'));
          return;
        }
        const merged = {
          ...it,
          ...(resolved.detail?.content || resolved.detail?.data || resolved.detail || {}),
        };
        const replayMeta = extractReplayDownloadMeta(merged);
        const downloadName = buildReplayDownloadName(merged);
        const startTask = () => {
          showToast(t('已开始后台下载，可在「下载管理」查看进度'), 'info', {
            label: t('查看'),
            onPress: () => navigation.navigate('DownloadScreen' as never),
          });
          enqueueDownload({
            url: targetUrl,
            type: 'replay',
            name: downloadName,
            replayMeta,
            resolveDanmaku: () =>
              fetchReplayDanmakuItems({
                liveId: replayMeta.liveId,
                lrcUrl: replayMeta.danmakuUrl,
              }),
          })
            .then((doneItem) => {
              if (doneItem?.status === 'done') {
                showToast(t('录播下载完成：{name}', { name: displayTitle }));
              }
            })
            .catch((err) => {
              showToast(t('下载失败：{msg}', { msg: errorMessage(err) }));
            });
        };

        const existing = await findDownloadByUrl(targetUrl).catch(() => null);
        if (existing?.status === 'downloading' || existing?.status === 'queued') {
          showToast(t('该录播正在下载中，可在下载管理查看进度'), 'info', {
            label: t('查看'),
            onPress: () => navigation.navigate('DownloadScreen' as never),
          });
          return;
        }
        if (existing?.status === 'paused') {
          showToast(t('已继续后台下载，可在「下载管理」查看进度'), 'info', {
            label: t('查看'),
            onPress: () => navigation.navigate('DownloadScreen' as never),
          });
          resumeDownloadItem(existing.id, {
            resolveDanmaku: () =>
              fetchReplayDanmakuItems({
                liveId: replayMeta.liveId,
                lrcUrl: replayMeta.danmakuUrl,
              }),
          })
            .then((doneItem) => {
              if (doneItem?.status === 'done') {
                showToast(t('录播下载完成：{name}', { name: displayTitle }));
              }
            })
            .catch((err) => {
              showToast(t('下载失败：{msg}', { msg: errorMessage(err) }));
            });
          return;
        }
        if (existing?.status === 'done') {
          const playable = await resolvePlayableUri(targetUrl).catch(() => null);
          if (playable) {
            showDialog(t('录播已下载'), t('该录播已保存在本地与系统下载目录，是否重新下载？'), [
              { text: t('取消'), style: 'cancel' },
              {
                text: t('下载管理'),
                onPress: () => navigation.navigate('DownloadScreen' as never),
              },
              { text: t('重新下载'), onPress: startTask },
            ]);
            return;
          }
        }
        startTask();
      } catch (err) {
        showToast(t('下载失败：{msg}', { msg: errorMessage(err) }));
      }
    },
    [navigation, showToast, t],
  );

  const handleLongPressVodCard = useCallback(
    (it: VODItem) => {
      const displayTitle = String(it.title || it.liveRoomTitle || t('录播回放'));
      const metaLine = [it.nickname, formatTimestamp(it.startTime).slice(0, 16)]
        .filter(Boolean)
        .join(' · ');
      const message = metaLine
        ? `${displayTitle}\n${metaLine}\n${t('将保存至下载管理与系统下载目录（牙牙消息）')}`
        : `${displayTitle}\n${t('将保存至下载管理与系统下载目录（牙牙消息）')}`;
      showDialog(t('下载录播回放'), message, [
        { text: t('取消'), style: 'cancel' },
        { text: t('开始下载'), onPress: () => void downloadVodCard(it) },
      ]);
    },
    [downloadVodCard, t],
  );

  const mediaKeyExtractor = useCallback((item: any, index: number) => {
    return String(item?.liveId || item?.key || index);
  }, []);

  const handleToggleFavorite = useCallback(
    (it: VODItem) => {
      const store = useVodFavoritesStore.getState();
      const liveId = String(it?.liveId ?? '');
      if (liveId && store.isFavorited(liveId)) {
        store.removeFavorite(liveId);
        hapticSelection();
        showToast(t('已取消收藏'));
        return;
      }
      const next = store.toggleFavorite(it);
      if (next) {
        hapticSuccess();
      } else {
        hapticSelection();
      }
      showToast(next ? t('已加入收藏夹') : t('已取消收藏'));
    },
    [showToast, t],
  );
  const handleToggleFavoriteRef = useRef(handleToggleFavorite);
  handleToggleFavoriteRef.current = handleToggleFavorite;

  const gridWidth = playerOverlayVisible ? Math.min(screen.width, screen.height) : screen.width;
  const gridCardSize = Math.max(120, Math.floor((gridWidth - 16) / 2) - 8);
  const headerSegStyle = useMemo(
    () => ({
      width: getFloatingTwoTabSegmentWidth(screen.width),
      alignSelf: 'auto' as const,
    }),
    [screen.width],
  );
  const headerSegFontSize = screen.width < 360 ? 11 : 12.5;
  const gridExtraData = useMemo(
    () => ({ gridCardSize, vodFavoriteIds }),
    [gridCardSize, vodFavoriteIds],
  );

  const renderMediaItem = useCallback(
    ({ item }: { item: any }) => {
      if (tab === 'vod' || tab === 'fav') {
        if (item.type === 'header') {
          return (
            <Text style={[styles.vodGroupTitle, { color: palette.labelTertiary }]}>
              {item.title}
            </Text>
          );
        }
        return (
          <View style={styles.vodRow}>
            <MediaGridCard
              item={item.left}
              isVod
              isFavorited={item.left ? vodFavoriteIds.has(String(item.left.liveId || '')) : false}
              cardSize={gridCardSize}
              palette={palette}
              t={t}
              onPlay={handlePlayCard}
              onLongPress={handleLongPressVodCard}
              onToggleFavorite={handleToggleFavorite}
            />
            <MediaGridCard
              item={item.right}
              isVod
              isFavorited={item.right ? vodFavoriteIds.has(String(item.right.liveId || '')) : false}
              cardSize={gridCardSize}
              palette={palette}
              t={t}
              onPlay={handlePlayCard}
              onLongPress={handleLongPressVodCard}
              onToggleFavorite={handleToggleFavorite}
            />
          </View>
        );
      }
      return (
        <MediaGridCard
          item={item}
          isVod={false}
          cardSize={gridCardSize}
          palette={palette}
          t={t}
          onPlay={handlePlayCard}
        />
      );
    },
    [
      gridCardSize,
      handleLongPressVodCard,
      handlePlayCard,
      handleToggleFavorite,
      palette,
      t,
      tab,
      vodFavoriteIds,
    ],
  );

  const isPlayingLive = Boolean(playing?.isLive);
  const playingLiveId = String(playing?.item?.liveId || playing?.item?.id || '').trim();
  const isPlayingFavorited = Boolean(
    !isPlayingLive && playingLiveId && vodFavoriteIds.has(playingLiveId),
  );
  const openGiftPanelRef = useRef(openGiftPanel);
  openGiftPanelRef.current = openGiftPanel;
  const openRankPanelRef = useRef(openRankPanel);
  openRankPanelRef.current = openRankPanel;
  const extraActions = useMemo(
    () => [
      ...(!isPlayingLive && playingLiveId
        ? [
            {
              key: 'favorite',
              icon: isPlayingFavorited ? 'heart' : 'heart-outline',
              label: isPlayingFavorited ? t('已收藏') : t('收藏'),
              active: isPlayingFavorited,
              onPress: () => {
                if (playingRef.current?.item) {
                  handleToggleFavoriteRef.current(playingRef.current.item);
                }
              },
            },
          ]
        : []),
      ...(isPlayingLive
        ? [
            {
              key: 'gift',
              icon: 'gift',
              label: t('礼物'),
              onPress: () => void openGiftPanelRef.current(),
            },
          ]
        : []),
      {
        key: 'rank',
        icon: 'trophy',
        label: t('贡献榜'),
        onPress: () => void openRankPanelRef.current(),
      },
      ...(announceVisible && announcement
        ? [
            {
              key: 'announce',
              icon: 'bullhorn',
              label: t('公告'),
              active: announceExpanded,
              onPress: () => setAnnounceExpandedPersisted(!announceExpanded),
            },
          ]
        : []),
      {
        key: 'danmaku',
        icon: 'cog',
        label: t('弹幕设置'),
        onPress: () => setShowDanmakuSettings(true),
      },
      {
        key: 'danmakuList',
        icon: 'format-list-bulleted',
        label: t('弹幕列表'),
        active: showDanmakuList,
        onPress: () => setShowDanmakuList((v) => !v),
      },
      {
        key: 'pip',
        icon: 'picture-in-picture-bottom-right-outline',
        label: t('小窗'),
        onPress: () => handleMiniPlayer(),
      },
      {
        key: 'audioOnly',
        icon: 'headphones',
        label: t('听播'),
        onPress: () => handleMiniPlayer(true),
      },
    ],
    [
      announceExpanded,
      setAnnounceExpandedPersisted,
      announceVisible,
      announcement,
      handleMiniPlayer,
      isPlayingFavorited,
      isPlayingLive,
      playingLiveId,
      showDanmakuList,
      t,
    ],
  );

  const isResolvingSharePage = Boolean(
    playing && playing.url && isSharePageUrl(String(playing.url)),
  );
  const headerOffset = getFloatingHeaderOffset(insets.top);
  const hasTopControls =
    showSearch || !!selectedMember || !!dateFilter || memberHits.length > 0 || !!error;

  const playerOverlay = isResolvingSharePage ? (
    <View style={styles.playerPage}>
      <View style={styles.player}>
        <ScalePressable
          onPress={closePlayer}
          pressedScale={0.92}
          activeOpacity={0.82}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel={t('返回')}
          style={[
            styles.resolvingBackBtn,
            { top: Math.max(insets.top + 10, 18), left: Math.max(insets.left + 12, 14) },
          ]}
        >
          <MaterialCommunityIcons name="arrow-left" size={22} color="#FFFFFF" />
        </ScalePressable>
        <View style={styles.resolvingWrap}>
          <ActivityIndicator size="large" color="#FFFFFF" />
          <Text style={styles.resolvingText}>{t('正在解析播放地址…')}</Text>
        </View>
      </View>
    </View>
  ) : playing ? (
    <View style={[styles.playerPage, isFullscreen && styles.playerPageFullscreen]}>
      {announceExpanded && announceVisible && announcement && !inSystemPip && !cleanScreen ? (
        <>
          <Pressable
            style={[StyleSheet.absoluteFillObject, { zIndex: 28 }]}
            onPress={() => setAnnounceExpandedPersisted(false)}
          />
          <SpringDisclosure style={[styles.announcePanel, { top: insets.top + 52 }]}>
            <View nativeID="yaya.pip.overlay" collapsable={false}>
              <View style={styles.announcePanelTop}>
                <View style={styles.announcePanelTitleRow}>
                  <MaterialCommunityIcons
                    name="bullhorn"
                    size={15}
                    color="#FFFFFF"
                    style={{ marginRight: 5 }}
                  />
                  <Text style={styles.announcePanelTitle} numberOfLines={1}>
                    {t('公告')}
                  </Text>
                </View>
                <View style={styles.announcePanelBtns}>
                  <ScalePressable
                    pressedScale={0.94}
                    onPress={refreshAnnouncement}
                    style={styles.announceSmallBtn}
                  >
                    <Text style={styles.announceSmallBtnText}>{t('刷新')}</Text>
                  </ScalePressable>
                  <ScalePressable
                    pressedScale={0.94}
                    onPress={() => setAnnounceExpandedPersisted(false)}
                    style={styles.announceSmallBtn}
                  >
                    <Text style={styles.announceSmallBtnText}>{t('收起')}</Text>
                  </ScalePressable>
                </View>
              </View>
              <ScrollView style={styles.announcePanelBody}>
                <Text style={styles.announcePanelText}>{announcement}</Text>
              </ScrollView>
            </View>
          </SpringDisclosure>
        </>
      ) : null}

      {!playing.url ? (
        <View style={styles.player}>
          <ScalePressable
            onPress={closePlayer}
            pressedScale={0.92}
            activeOpacity={0.82}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={t('返回')}
            style={[
              styles.resolvingBackBtn,
              { top: Math.max(insets.top + 10, 18), left: Math.max(insets.left + 12, 14) },
            ]}
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color="#FFFFFF" />
          </ScalePressable>
          {playerError ? (
            <View style={styles.resolvingWrap}>
              <MaterialCommunityIcons
                name="alert-circle-outline"
                size={34}
                color="rgba(255,255,255,0.72)"
              />
              <Text style={styles.resolvingText}>{playerError}</Text>
              <View style={styles.resolvingActions}>
                <ScalePressable
                  style={[styles.webFallbackBtn, { backgroundColor: palette.tint }]}
                  pressedScale={0.96}
                  activeOpacity={0.85}
                  onPress={() => startPlay(playing.item, playing.isLive)}
                >
                  <Text style={styles.webFallbackText}>{t('重试')}</Text>
                </ScalePressable>
                <ScalePressable
                  style={[styles.webFallbackBtn, styles.webFallbackSecondaryBtn]}
                  pressedScale={0.96}
                  activeOpacity={0.85}
                  onPress={closePlayer}
                >
                  <Text style={styles.webFallbackText}>{t('返回')}</Text>
                </ScalePressable>
              </View>
            </View>
          ) : (
            <View style={styles.resolvingWrap}>
              <ActivityIndicator size="large" color="#FFFFFF" />
              <Text style={styles.resolvingText}>{t('正在解析播放地址…')}</Text>
            </View>
          )}
        </View>
      ) : (
        <PlayerScreen
          dockTopExtra={announceVisible && announcement ? 36 : 0}
          topControlsSlot={
            announceVisible && announcement && !announceExpanded && !inSystemPip ? (
              <ScalePressable
                {...({ nativeID: 'yaya.pip.overlay', collapsable: false } as any)}
                pressedScale={0.94}
                activeOpacity={0.85}
                onPress={() => setAnnounceExpandedPersisted(true)}
                style={[styles.announceBadge, { top: insets.top + 52 }]}
              >
                <MaterialCommunityIcons name="bullhorn" size={14} color="#FFFFFF" />
                <Text style={styles.announceBadgeText}>{t('公告')}</Text>
              </ScalePressable>
            ) : null
          }
          source={{
            kind: playing.isLive ? 'live' : 'vod',
            url: playing.url,
            urls: playing.urls,
            liveId: String(playing.item?.liveId || playing.item?.id || ''),
            needsNativeExo: playing.needsVlc,
            coverPortrait: true,
            headers: {
              'User-Agent': USER_AGENT,
              Referer: 'https://h5.48.cn/',
              Origin: 'https://h5.48.cn',
            },
          }}
          meta={{
            title: playing.title,
            cover: playing.cover,
            downloadName: playing.isLive ? undefined : buildReplayDownloadName(playing.item || {}),
          }}
          pocket={{
            name:
              liveBarrage.liveInfo.hostName ||
              String(
                playing.item?.user?.userName ||
                  playing.item?.nickname ||
                  playing.item?.ownerName ||
                  playing.title,
              ),
            avatar: normalizeUrl(
              liveBarrage.liveInfo.hostAvatar ||
                pickText(playing.item, [
                  'user.userAvatar',
                  'avatar',
                  'userInfo.avatar',
                  'user.avatar',
                  'headImg',
                ]),
            ),
            liveId: String(playing.item?.liveId || playing.item?.id || ''),
            audience: playing.isLive ? liveBarrage.liveInfo.audience : undefined,
            startTime: playing.item?.startTime,
            durationSec: extractReplayDownloadMeta(playing.item).durationSec,
            danmakuUrl: extractReplayDownloadMeta(playing.item).danmakuUrl,
            hostUserId: extractReplayDownloadMeta(playing.item).hostUserId,
            rankAvatars: liveBarrage.liveInfo.rankAvatars,
            comments: playing.isLive
              ? liveBarrage.items.length
                ? liveBarrage.items
                    .slice()
                    .reverse()
                    .map((item) => ({
                      id: item.id,
                      text: item.text,
                      nick: item.nick,
                      level: item.level,
                      kind: item.kind,
                      userId: item.userId,
                      avatar: item.avatar,
                    }))
                : showDanmaku
                  ? danmaku.map((item, index) => ({
                      id: `${item.time}-${index}`,
                      text: item.text,
                      nick: item.nick,
                      userId: item.userId,
                      avatar: item.avatar,
                      level: item.level,
                    }))
                  : []
              : undefined,
            replayComments: playing.isLive ? undefined : danmaku,
            onRankPress: () => openRankPanel(),
            onHostPress: () => {
              const hostName =
                liveBarrage.liveInfo.hostName ||
                String(
                  playing.item?.user?.userName ||
                    playing.item?.nickname ||
                    playing.item?.ownerName ||
                    playing.title,
                );
              const hostAvatar = normalizeUrl(
                liveBarrage.liveInfo.hostAvatar ||
                  pickText(playing.item, [
                    'user.userAvatar',
                    'avatar',
                    'userInfo.avatar',
                    'user.avatar',
                    'headImg',
                  ]),
              );
              const rawHostId = String(
                liveBarrage.liveInfo.hostId ||
                  pickText(playing.item, [
                    'user.userId',
                    'user.id',
                    'userId',
                    'ownerId',
                    'starId',
                    'userInfo.userId',
                    'userInfo.id',
                  ]) ||
                  '',
              ).trim();
              const normHost = normalizeFollowName(hostName);
              const matched = members.find((m) => {
                const mids = [m.id, m.userId].map((v) => String(v ?? '').trim());
                if (rawHostId && mids.includes(rawHostId)) return true;
                return !!normHost && normalizeFollowName(m.ownerName) === normHost;
              });
              setDanmakuProfile({
                nick: hostName,
                avatar: hostAvatar,
                userId:
                  rawHostId || (matched ? String(matched.userId || matched.id || '') : undefined),
                memberId: matched?.id ? String(matched.id) : undefined,
                member: matched,
              });
            },
            onCommentPress: (item) =>
              setDanmakuProfile({
                nick: item.nick,
                avatar: item.avatar,
                userId: item.userId ? String(item.userId) : undefined,
                missingIdMessage: playing.isLive
                  ? undefined
                  : t('录播弹幕未提供用户 ID，无法加载完整资料'),
              }),
          }}
          onVideoSize={(w, h) => {
            if (w > 0 && h > 0) videoSizeRef.current = { w, h };
          }}
          danmaku={
            playing.isLive
              ? { type: 'poll', liveId: String(playing.item?.liveId || playing.item?.id || '') }
              : { type: 'lrc', lrcUrl: '' }
          }
          features={{
            rate: !playing.isLive,
            danmaku: true,
            kernelSwitch: true,
            resume: !playing.isLive,
          }}
          chromeHidden={inSystemPip}
          resumeAt={webResumeTime || playing?.position || 0}
          extraActions={extraActions}

          barrageInput={
            playing.isLive ? (
              <LiveBarrageBoard
                source={liveBarrage}
                liveId={String(playing.item?.liveId || playing.item?.id || '')}
                module="live"
                variant="pocket"
                inputOnly
              />
            ) : undefined
          }
          onClose={() => {
            setPipPlaying(false, 'mediascreen');
            closePlayer();
          }}

          onRetry={() =>
            playing.isLive ? void refreshLiveStream() : void startPlay(playing.item, false)
          }
          liveTransitionKey={liveBarrage.streamRevision}
          persistent
        >
          <MediaDanmakuSheet
            active={showDanmakuList && Boolean(playing) && !playing.isLive}
            visible={showDanmakuList && !inSystemPip}
            onClose={() => setShowDanmakuList(false)}
            entries={danmakuListEntries}
            onSeek={
              playing?.isLive ? undefined : (sec) => usePlayerStore.getState().setSeekTarget(sec)
            }
            live={!!playing?.isLive}
            loading={
              playing?.isLive
                ? liveBarrage.status === 'connecting' || liveBarrage.status === 'resolving'
                : false
            }

            onOpenProfile={(entry) =>
              setDanmakuProfile({
                nick: entry.nick,
                avatar: entry.avatar,
                userId: entry.userId != null ? String(entry.userId) : undefined,
              })
            }
          />
        </PlayerScreen>
      )}

      {playing?.isLive &&
      !liveEnded &&
      !inSystemPip &&
      !cleanScreen &&
      (liveBarrage.pkState === 'start' || (liveBarrage.pkState !== null && showPkScores)) &&
      (liveBarrage.multiMicUsers.length || liveBarrage.pkResult?.topUserInfo) ? (
        showPkScores ? (
          <PkScoreOverlay
            top={insets.top + 58 + (announceVisible && announcement ? 36 : 0)}
            users={liveBarrage.multiMicUsers}
            hostId={String(
              liveBarrage.liveInfo.hostId ||
                extractReplayDownloadMeta(playing.item).hostUserId ||
                '',
            )}
            countdownMs={liveBarrage.pkCountdownMs}
            status={liveBarrage.pkState === 'start' ? 'active' : (liveBarrage.pkState ?? 'active')}
            topUserInfo={liveBarrage.pkResult?.topUserInfo}
            onDismissResult={liveBarrage.dismissPkResult}
          />
        ) : (
          <View
            style={[
              styles.pkOverlay,
              { top: insets.top + 58 + (announceVisible && announcement ? 36 : 0) },
            ]}
            pointerEvents="none"
          >
            <Text style={styles.pkOverlayTitle}>{t('PK成员')}</Text>
            <Text style={styles.pkOverlayUsers} numberOfLines={3}>
              {liveBarrage.multiMicUsers
                .map(
                  (user: any) =>
                    user?.userName || user?.nickname || user?.nickName || user?.name || '',
                )
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
        )
      ) : null}

      {liveEnded && !cleanScreen ? (
        <View style={styles.liveEndedOverlay} pointerEvents="auto">
          <View style={styles.liveEndedCard}>
            <MaterialCommunityIcons name="broadcast-off" size={34} color="#FFFFFF" />
            <Text style={styles.liveEndedTitle}>
              {playing?.isLive ? t('直播已结束') : t('该录播暂时无法播放')}
            </Text>
            <Text style={styles.liveEndedSub} numberOfLines={2}>
              {playing.title}
            </Text>
            {liveSummary ? (
              <View style={styles.liveEndedSummary}>
                <Text style={styles.liveEndedMeta} numberOfLines={1}>
                  {[liveSummary.member, liveSummary.startTime, liveSummary.duration]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                {liveSummary.top.length ? (
                  <View style={styles.liveEndedTop}>
                    <Text style={styles.liveEndedTopTitle}>{t('贡献榜')}</Text>
                    {liveSummary.top.map((row, index) => (
                      <Text key={`${row.name}-${index}`} style={styles.liveEndedTopRow}>
                        {index + 1}. {row.name} {row.value}
                      </Text>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}
            <ScalePressable
              onPress={closePlayer}
              pressedScale={0.96}
              activeOpacity={0.85}
              style={[styles.liveEndedBtn, { backgroundColor: palette.tint }]}
            >
              <Text style={styles.liveEndedBtnText}>{t('返回')}</Text>
            </ScalePressable>
          </View>
        </View>
      ) : null}

      <UserProfileSheet
        visible={!!danmakuProfile}
        target={danmakuProfile}
        appearance="dark"
        onClose={() => setDanmakuProfile(null)}
        onOpenChat={({ id, name }) => {
          setDanmakuProfile(null);
          navigation.navigate('PrivateMessagesScreen', {
            targetUserId: id,
            targetName: name,
            nonce: Date.now(),
          });
        }}
        onOpenMemberPage={({ memberId, name, avatar, member }) => {
          if (usePlayerStore.getState().fullscreen) {
            usePlayerStore.getState().setFullscreen(false);
          }
          setDanmakuProfile(null);
          navigation.navigate('ProfileScreen', {
            memberId,
            memberName: name,
            memberAvatar: avatar,
            member,
            nonce: Date.now(),
          });
        }}
        onFollowChanged={(id, following) => {
          mutateFollowedIdShared(token, id, following);
        }}
      />

      {(() => {
        const isGiftLandscape = screen.width > screen.height;
        const giftGridMaxH = isGiftLandscape
          ? Math.max(108, Math.round(screen.height * 0.42))
          : Math.min(340, Math.round(screen.height * 0.42));
        return (
          <AppleBottomSheet
            visible={giftVisible}
            onClose={handleCloseGiftSheet}
            backdropColor="rgba(0,0,0,0.72)"
            showHandle={!isGiftLandscape}
            swipeToDismiss={!isGiftLandscape}
            handleColor="rgba(255,255,255,0.28)"
            sheetStyle={[
              styles.giftPanel,
              {
                backgroundColor: 'rgba(24,24,30,0.96)',
                maxHeight: isGiftLandscape ? '92%' : '82%',
                paddingTop: isGiftLandscape ? 10 : 0,
                paddingLeft: Math.max(16, insets.left + 12),
                paddingRight: Math.max(16, insets.right + 12),
                paddingBottom:
                  Platform.OS === 'ios' && giftKbHeight > 0
                    ? giftKbHeight + 10
                    : isGiftLandscape
                      ? Math.max(10, insets.bottom + 8)
                      : Math.max(18, insets.bottom + 12),
              },
            ]}
          >
            {giftVisible ? (
              <>
                <View style={styles.giftHeader}>
                  <Text style={[styles.giftTitle, { color: liveSheetPalette.label }]}>
                    {t('直播送礼')}
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    {isGiftLandscape ? (
                      <ScalePressable
                        pressedScale={0.96}
                        onPress={() => {
                          handleCloseGiftSheet();
                          (navigation as any).navigate('RechargeScreen');
                        }}
                        activeOpacity={0.82}
                      >
                        <Text style={[styles.rechargeText, { color: liveSheetPalette.tint }]}>
                          {t('余额不足？去充值鸡腿')}
                        </Text>
                      </ScalePressable>
                    ) : null}
                    <ScalePressable
                      onPress={handleCloseGiftSheet}
                      pressedScale={0.9}
                      activeOpacity={0.82}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      accessibilityRole="button"
                      accessibilityLabel={t('关闭')}
                      style={[styles.sheetCloseBtn, { backgroundColor: liveSheetPalette.fill2 }]}
                    >
                      <MaterialCommunityIcons
                        name="close"
                        size={18}
                        color={liveSheetPalette.labelSecondary}
                      />
                    </ScalePressable>
                  </View>
                </View>
                <Text style={[styles.giftStatus, { color: liveSheetPalette.labelSecondary }]}>
                  {balance ? `${t('余额：{balance} 鸡腿', { balance })} · ` : ''}
                  {giftStatus}
                </Text>
                {!(isGiftLandscape && Platform.OS === 'ios' && giftKbHeight > 0) ? (
                  <LiveGiftGrid
                    gifts={gifts}
                    selectedGiftId={String(selectedGift?.giftId || selectedGift?.id || '')}
                    isLandscape={isGiftLandscape}
                    maxHeight={giftGridMaxH}
                    palette={liveSheetPalette}
                    t={t}
                    onSelect={setSelectedGift}
                  />
                ) : null}
                <View style={styles.giftFooter}>
                  <TextInput
                    style={[
                      styles.giftNum,
                      {
                        color: liveSheetPalette.label,
                        borderColor: liveSheetPalette.hairline,
                        backgroundColor: liveSheetPalette.fill2,
                      },
                    ]}
                    keyboardType="numeric"
                    keyboardAppearance="dark"
                    returnKeyType="done"
                    inputAccessoryViewID={Platform.OS === 'ios' ? IOS_MODAL_KB_DONE_ID : undefined}
                    value={giftNum}
                    maxLength={3}
                    onChangeText={(s) => setGiftNum(String(s).replace(/\D/g, '').slice(0, 3))}
                  />
                  <ScalePressable
                    style={[
                      styles.sendGiftBtn,
                      {
                        backgroundColor:
                          selectedGift && !giftSending
                            ? liveSheetPalette.tint
                            : liveSheetPalette.fill3,
                      },
                    ]}
                    pressedScale={0.96}
                    onPress={sendGift}
                    disabled={!selectedGift || giftSending}
                    activeOpacity={0.85}
                  >
                    <Text
                      style={[
                        styles.sendGiftText,
                        {
                          color:
                            selectedGift && !giftSending
                              ? liveSheetPalette.onTint
                              : liveSheetPalette.labelTertiary,
                        },
                      ]}
                    >
                      {giftSending
                        ? t('发送中...')
                        : selectedGift
                          ? t('送出 · {count}', { count: selectedGiftTotal })
                          : t('选择礼物')}
                    </Text>
                  </ScalePressable>
                </View>
                {!isGiftLandscape ? (
                  <ScalePressable
                    style={styles.rechargeBtn}
                    pressedScale={0.96}
                    onPress={() => {
                      handleCloseGiftSheet();
                      (navigation as any).navigate('RechargeScreen');
                    }}
                    activeOpacity={0.82}
                  >
                    <Text style={[styles.rechargeText, { color: liveSheetPalette.tint }]}>
                      {t('余额不足？去充值鸡腿')}
                    </Text>
                  </ScalePressable>
                ) : null}
              </>
            ) : null}
          </AppleBottomSheet>
        );
      })()}
      {(() => {
        const isRankLandscape = screen.width > screen.height;
        const rankListMaxH = isRankLandscape
          ? Math.max(140, Math.round(screen.height * 0.56))
          : 430;
        return (
          <AppleBottomSheet
            visible={rankVisible}
            onClose={() => setRankVisible(false)}
            backdropColor="rgba(0,0,0,0.72)"
            showHandle={!isRankLandscape}
            swipeToDismiss={!isRankLandscape}
            handleColor="rgba(255,255,255,0.28)"
            sheetStyle={[
              styles.giftPanel,
              {
                backgroundColor: 'rgba(24,24,30,0.96)',
                maxHeight: isRankLandscape ? '92%' : '82%',
                paddingTop: isRankLandscape ? 10 : 0,
                paddingLeft: Math.max(16, insets.left + 12),
                paddingRight: Math.max(16, insets.right + 12),
                paddingBottom: isRankLandscape
                  ? Math.max(10, insets.bottom + 8)
                  : Math.max(18, insets.bottom + 12),
              },
            ]}
          >
            <View style={styles.giftHeader}>
              <Text style={[styles.giftTitle, { color: liveSheetPalette.label }]}>
                {t('贡献榜')}
              </Text>
              <ScalePressable
                onPress={() => setRankVisible(false)}
                pressedScale={0.9}
                activeOpacity={0.82}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={t('关闭')}
                style={[styles.sheetCloseBtn, { backgroundColor: liveSheetPalette.fill2 }]}
              >
                <MaterialCommunityIcons
                  name="close"
                  size={18}
                  color={liveSheetPalette.labelSecondary}
                />
              </ScalePressable>
            </View>
            <Text style={[styles.giftStatus, { color: liveSheetPalette.labelSecondary }]}>
              {rankStatus}
            </Text>
            <ScrollView
              style={[styles.rankList, { maxHeight: rankListMaxH }]}
              nestedScrollEnabled
              overScrollMode="never"
              showsVerticalScrollIndicator
            >
              {rankRows.map((row, index) => (
                <ScalePressable
                  key={String(row.userId || row.id || index)}
                  pressedScale={0.985}
                  activeOpacity={0.82}
                  onPress={() => {
                    hapticSelection();
                    setRankProfile({
                      userId: row.userId ? String(row.userId) : undefined,
                      nick: row.name,
                      avatar: row.avatar,
                      missingIdMessage: t('该用户没有可加载的口袋资料'),
                    });
                  }}
                  style={[styles.rankRow, { borderBottomColor: liveSheetPalette.hairline }]}
                >
                  <Text style={[styles.rankNo, { color: liveSheetPalette.tint }]}>
                    {row.rank || index + 1}
                  </Text>
                  {row.avatar ? (
                    <NetworkImage
                      source={{ uri: row.avatar }}
                      style={[styles.rankAvatar, { backgroundColor: liveSheetPalette.fill3 }]}
                      thumbnail={64}
                    />
                  ) : (
                    <View
                      style={[styles.rankAvatar, { backgroundColor: liveSheetPalette.fill3 }]}
                    />
                  )}
                  <View style={styles.rankInfo}>
                    <Text
                      style={[styles.rankName, { color: liveSheetPalette.label }]}
                      numberOfLines={1}
                    >
                      {row.name}
                    </Text>
                    <Text
                      style={[styles.rankValue, { color: liveSheetPalette.labelSecondary }]}
                      numberOfLines={1}
                    >
                      {row.value ? t('贡献 {value}', { value: row.value }) : t('贡献用户')}
                    </Text>
                  </View>
                  <MaterialCommunityIcons
                    name="chevron-right"
                    size={16}
                    color={liveSheetPalette.labelTertiary}
                  />
                </ScalePressable>
              ))}
            </ScrollView>
          </AppleBottomSheet>
        );
      })()}

      <UserProfileSheet
        visible={!!rankProfile}
        target={rankProfile}
        appearance="dark"
        onClose={() => setRankProfile(null)}
        onOpenChat={({ id, name }) => {
          setRankProfile(null);
          setRankVisible(false);
          navigation.navigate('PrivateMessagesScreen', {
            targetUserId: id,
            targetName: name,
            nonce: Date.now(),
          });
        }}
      />
      <DanmakuSettingsSheet
        staticFeed
        visible={showDanmakuSettings}
        onClose={() => setShowDanmakuSettings(false)}
      />
    </View>
  ) : null;

  return (
    <View style={[styles.container]}>
      <View
        style={{ flex: 1 }}
        pointerEvents={playerOverlayVisible ? 'none' : 'auto'}
        importantForAccessibility={playerOverlayVisible ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={playerOverlayVisible}
      >
        <FloatingTabHeader
          frostedOnly={playerOverlayVisible}
          hidden={playerOverlayVisible}
          leftFlush
          leftStyle={headerSegStyle}
          left={
            <GlassSegmented
              key="media-mode-seg"
              role="bar"
              bare
              frostedOnly={playerOverlayVisible}
              options={modeOptions}
              value={tab}
              onChange={(k) => switchTab(k as 'live' | 'vod' | 'fav')}
              height={FLOATING_BAR_HEIGHT}
              labelFontSize={headerSegFontSize}
              style={headerSegStyle}
            />
          }
          right={headerRight}
        />

        {hasTopControls ? (
          <View style={{ paddingTop: headerOffset }}>
            {showSearch ? (
              <View style={styles.searchWrap}>
                <SearchBar
                  value={search}
                  onChangeText={setSearch}
                  autoFocus
                  onSubmitEditing={() => Keyboard.dismiss()}
                  placeholder={
                    selectedMember
                      ? t('搜索该成员的标题 / 日期...')
                      : t('搜索成员名、标题、时间...')
                  }
                  style={{ flex: 1 }}
                />
              </View>
            ) : null}
            {selectedMember || dateFilter ? (
              <View style={styles.activeFilterRow}>
                {selectedMember ? (
                  <ScalePressable
                    pressedScale={0.95}
                    onPress={() => {
                      hapticSelection();
                      setSelectedMember(null);
                    }}
                    style={[styles.memberChip, { backgroundColor: palette.tint }]}
                    activeOpacity={0.85}
                  >
                    <Text
                      style={[styles.memberChipText, { color: palette.onTint }]}
                      numberOfLines={1}
                    >
                      {selectedMember.ownerName}
                    </Text>
                    <MaterialCommunityIcons
                      name="close"
                      size={15}
                      color={palette.onTint}
                      style={{ marginLeft: 5 }}
                    />
                  </ScalePressable>
                ) : null}
                {dateFilter ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <ScalePressable
                      pressedScale={0.95}
                      style={[
                        styles.dateChip,
                        { backgroundColor: palette.tintSoft, borderColor: palette.tint },
                      ]}
                      onPress={() => {
                        if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
                        hapticSelection();
                        setShowCalendar(true);
                      }}
                      activeOpacity={0.85}
                    >
                      <MaterialCommunityIcons
                        name="calendar-month"
                        size={14}
                        color={palette.tint}
                      />
                      <Text style={[styles.dateChipText, { color: palette.tint }]}>
                        {formatMediaDateRange(dateFilter)}
                      </Text>
                    </ScalePressable>
                    <ScalePressable
                      pressedScale={0.9}
                      onPress={() => {
                        hapticSelection();
                        setDateFilter(null);
                      }}
                      style={styles.dateChipClear}
                      activeOpacity={0.85}
                      accessibilityLabel={t('清除')}
                    >
                      <MaterialCommunityIcons
                        name="close-circle"
                        size={17}
                        color={palette.labelTertiary}
                      />
                    </ScalePressable>
                  </View>
                ) : null}
                {selectedMember && dateFilter ? (
                  <ScalePressable
                    pressedScale={0.95}
                    onPress={() => {
                      hapticSelection();
                      setSelectedMember(null);
                      setDateFilter(null);
                    }}
                    style={[styles.filterResetChip, { backgroundColor: palette.fill2 }]}
                    activeOpacity={0.85}
                  >
                    <Text style={[styles.filterResetText, { color: palette.labelSecondary }]}>
                      {t('重置')}
                    </Text>
                  </ScalePressable>
                ) : null}
              </View>
            ) : null}
            {memberHits.length ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                style={styles.memberHits}
                contentContainerStyle={styles.memberHitsContent}
              >
                {memberHits.map((m) => (
                  <ScalePressable
                    key={m.id}
                    pressedScale={0.95}
                    style={[
                      styles.memberHitChip,
                      { backgroundColor: palette.fill2, borderColor: palette.hairline },
                    ]}
                    onPress={() => {
                      if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
                      hapticSelection();
                      setSelectedMember(m);
                      setSearch('');
                    }}
                  >
                    <Text style={[styles.memberHitText, { color: palette.labelSecondary }]}>
                      {m.ownerName.split('-').pop()}
                    </Text>
                    {m.team ? (
                      <Text style={[styles.memberHitTeam, { color: palette.labelTertiary }]}>
                        {m.team}
                      </Text>
                    ) : null}
                  </ScalePressable>
                ))}
              </ScrollView>
            ) : null}
            {error ? (
              <View
                style={[
                  styles.errorRow,
                  {
                    backgroundColor: palette.surfaceGlass,
                    borderColor: palette.innerStroke,
                    borderWidth: StyleSheet.hairlineWidth,
                  },
                ]}
              >
                <Text style={[styles.error, { color: palette.labelSecondary }]} numberOfLines={2}>
                  {error}
                </Text>
                <Button title={t('重试')} variant="tinted" size="sm" onPress={reloadList} />
              </View>
            ) : null}
          </View>
        ) : null}

        <MediaCalendarSheet
          visible={showCalendar && !playerOverlayVisible}
          initialRange={dateFilter}
          onSelectRange={(range) => {
            setDateFilter(range);
            setShowCalendar(false);
            if (tab === 'live') {
              switchTab('vod');
            }
          }}
          onClear={() => {
            setDateFilter(null);
            setShowCalendar(false);
          }}
          onClose={() => setShowCalendar(false)}
        />

        <View style={{ paddingTop: hasTopControls ? 2 : headerOffset }}>
          {filterBarNode}
          {tab === 'fav' ? (
            <SpringDisclosure style={styles.favSubFilterRow}>
              <View style={styles.favTypePillGroup}>
                {(
                  [
                    { key: 'all', label: t('全部') },
                    { key: 'video', label: t('视频') },
                    { key: 'radio', label: t('电台') },
                  ] as const
                ).map((opt) => {
                  const active = favMediaType === opt.key;
                  return (
                    <ScalePressable
                      key={opt.key}
                      pressedScale={0.95}
                      activeOpacity={0.82}
                      onPress={() => {
                        if (favMediaType !== opt.key) {
                          hapticSelection();
                          setFavMediaType(opt.key);
                        }
                      }}
                      style={[
                        styles.favTypePill,
                        {
                          backgroundColor: active ? palette.tintSoft : palette.fill2,
                          borderColor: active ? palette.tint : palette.hairline,
                        },
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                    >
                      <Text
                        style={[
                          styles.favTypePillText,
                          { color: active ? palette.tint : palette.labelSecondary },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </ScalePressable>
                  );
                })}
              </View>
              <Text style={[styles.favCountText, { color: palette.labelTertiary }]}>
                {list.length === vodFavorites.length
                  ? `${vodFavorites.length}`
                  : `${list.length}/${vodFavorites.length}`}
              </Text>
            </SpringDisclosure>
          ) : null}
        </View>

        <View style={{ flex: 1 }}>
          <PerfFlatList
            ref={listRef}
            key={tab === 'live' ? 'live-2col' : 'vod-1col'}

            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"

            data={tab === 'live' ? list : ((vodRows ?? []) as any)}
            keyExtractor={mediaKeyExtractor}
            numColumns={tab === 'live' ? 2 : 1}
            columnWrapperStyle={tab === 'live' ? styles.vodGridRow : null}

            extraData={gridExtraData}
            removeClippedSubviews={false}

            updateCellsBatchingPeriod={40}
            renderItem={renderMediaItem}
            ListEmptyComponent={
              tab === 'fav' ? (
                !vodFavoritesHydrated ? (
                  <MediaGridSkeleton />
                ) : vodFavorites.length === 0 ? (
                  <EmptyState
                    icon="heart-outline"
                    title={t('暂无收藏')}
                    hint={t('点击录播卡片右上角或播放器内的心形按钮，即可收藏回放')}
                    actionLabel={t('录播')}
                    onAction={() => switchTab('vod')}
                  />
                ) : (
                  <EmptyState
                    icon="filter-remove-outline"
                    title={t('当前筛选暂无收藏')}
                    actionLabel={t('清除筛选')}
                    onAction={() => {
                      if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
                      setGroupId(0);
                      setFavMediaType('all');
                      setSelectedMember(null);
                      setDateFilter(null);
                      setSearch('');
                    }}
                  />
                )
              ) : !loadedOnce[tab] ||
                (groupId === -1 && !selectedMember && !!token && !followedIdsReady) ? (
                <MediaGridSkeleton />
              ) : groupId === -1 && !selectedMember && !token ? (
                <LoginPrompt hint={t('查看关注成员的直播/录播需要登录')} />
              ) : followFetching ? (
                <FadeInView duration={200} distance={4} style={styles.followScanWrap}>
                  <ActivityIndicator size="small" color={palette.tint} />
                  <Text style={[styles.followScanText, { color: palette.labelSecondary }]}>
                    {t('正在翻找关注成员的录播…')}
                  </Text>
                </FadeInView>
              ) : autoScanActive && dateFilter ? (
                <FadeInView duration={200} distance={4} style={styles.followScanWrap}>
                  <ActivityIndicator size="small" color={palette.tint} />
                  <Text style={[styles.followScanText, { color: palette.labelSecondary }]}>
                    {t('正在查找 {date} 的录播…', { date: formatMediaDateRange(dateFilter) })}
                  </Text>
                </FadeInView>
              ) : dateFilter ? (
                <EmptyState
                  icon="calendar-remove-outline"
                  title={
                    selectedMember
                      ? t('{name} 在 {date} 暂无录播', {
                          name: selectedMember.ownerName,
                          date: formatMediaDateRange(dateFilter),
                        })
                      : t('未找到 {date} 的录播', { date: formatMediaDateRange(dateFilter) })
                  }
                  actionLabel={t('清除筛选')}
                  onAction={() => {
                    if (showSearchRef.current || Keyboard.isVisible()) Keyboard.dismiss();
                    setDateFilter(null);
                    setSearch('');
                  }}
                />
              ) : (
                <EmptyState
                  icon={error ? 'cloud-alert-outline' : 'file-cancel-outline'}
                  title={
                    search.trim()
                      ? t('没有匹配的直播/录播')
                      : error
                        ? t('加载失败，请下拉重试')
                        : t('暂无数据')
                  }
                />
              )
            }
            onEndReached={() => {
              if (tab === 'fav') return;
              if (groupId === -1 && !selectedMember && followFetching) return;
              loadMore(groupId === -1);
            }}
            onEndReachedThreshold={0.35}
            refreshControl={
              <AppRefreshControl
                refreshing={refreshing}
                onRefresh={refreshList}
                progressViewOffset={0}
              />
            }
            ListFooterComponent={<ListBottomSpacer routeName="Media" />}
            contentContainerStyle={[
              list.length === 0 ? { flex: 1 } : styles.listContent,
              { paddingTop: 2 },
            ]}
            initialNumToRender={tab === 'live' ? 6 : 4}
            maxToRenderPerBatch={tab === 'live' ? 6 : 4}
            windowSize={7}
          />
        </View>
      </View>
      {playerOverlay}
    </View>
  );
}

const LiveGiftGrid = React.memo(function LiveGiftGrid({
  gifts,
  selectedGiftId,
  isLandscape,
  maxHeight,
  palette,
  t,
  onSelect,
}: {
  gifts: any[];
  selectedGiftId: string;
  isLandscape: boolean;
  maxHeight: number;
  palette: Palette;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onSelect: (gift: any) => void;
}) {
  return (
    <ScrollView
      style={[styles.giftGrid, { maxHeight, flexShrink: 1 }]}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.giftGridInner}>
        {gifts.map((gift) => {
          const gid = String(gift.giftId || gift.id || '');
          const active = !!selectedGiftId && selectedGiftId === gid;
          const img = giftImage(gift);
          return (
            <Pressable
              key={gid}
              pressRetentionOffset={16}
              onPress={() => {
                hapticSelection();
                onSelect(gift);
              }}
              style={({ pressed }) => [
                styles.giftItem,
                isLandscape && { width: '18.5%', padding: 6 },
                active && styles.giftItemActive,
                {
                  backgroundColor: active ? palette.tintSoft : palette.fill2,
                  borderColor: active ? palette.tint : palette.hairline,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              {img ? (
                <NetworkImage
                  source={{ uri: img }}
                  style={[
                    styles.giftImage,
                    isLandscape && { width: 34, height: 34, marginBottom: 4 },
                  ]}
                  thumbnail={96}
                />
              ) : (
                <View
                  style={[
                    styles.giftImage,
                    isLandscape && { width: 34, height: 34, marginBottom: 4 },
                    { backgroundColor: palette.fill3 },
                  ]}
                />
              )}
              <Text style={[styles.giftName, { color: palette.label }]} numberOfLines={1}>
                {giftName(gift)}
              </Text>
              <Text
                style={[styles.giftCost, { color: palette.tint }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.78}
              >
                {t('{count} 鸡腿', { count: giftCost(gift) })}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
});

const VOD_SHADE_COLORS = ['rgba(0,0,0,0)', 'rgba(0,0,0,0.45)', 'rgba(0,0,0,0.82)'] as const;
const VOD_SHADE_LOCATIONS = [0, 0.45, 1] as const;

const MediaGridCard = React.memo(function MediaGridCard({
  item,
  isVod,
  isFavorited = false,
  cardSize,
  palette,
  t,
  onPlay,
  onLongPress,
  onToggleFavorite,
}: {
  item: any;
  isVod: boolean;
  isFavorited?: boolean;
  cardSize: number;
  palette: Palette;
  t: (key: string) => string;
  onPlay: (item: VODItem) => void;
  onLongPress?: (item: VODItem) => void;
  onToggleFavorite?: (item: VODItem) => void;
}) {
  if (!item) return <View style={styles.vodGridItem} />;
  const coverUrl = item.liveCover || item.coverPath;
  const meta = [item.nickname, formatTimestamp(item.startTime).slice(0, 16)]
    .filter(Boolean)
    .join(' · ');
  return (
    <View style={styles.vodGridItem}>
      <ScalePressable
        style={[
          styles.vodGridCard,
          {
            backgroundColor: palette.surfaceGlassStrong,
            borderColor: palette.hairline,
            borderWidth: StyleSheet.hairlineWidth,
          },
        ]}
        pressedScale={0.975}
        onPress={() => onPlay(item)}
        onLongPress={isVod && onLongPress ? () => onLongPress(item) : undefined}
        delayLongPress={380}
        activeOpacity={0.88}
        accessibilityLabel={item.title || item.liveRoomTitle || t('播放')}
      >
        <View style={[styles.vodGridCover, { height: cardSize, backgroundColor: palette.fill3 }]}>
          {coverUrl ? (
            <NetworkImage
              source={{ uri: thumbUrl(coverUrl, GRID_COVER_THUMB) }}
              style={styles.vodGridCoverImg}
              resizeMode="cover"
            />
          ) : (
            <View style={styles.vodGridFallback}>
              <MaterialCommunityIcons name="video" size={30} color={palette.labelTertiary} />
            </View>
          )}
          <View
            style={[styles.v2Badge, styles.vodGridType, { backgroundColor: 'rgba(0,0,0,0.55)' }]}
          >
            <MaterialCommunityIcons
              name={item.liveType === 2 ? 'radio' : 'video'}
              size={10}
              color="#FFFFFF"
              style={{ marginRight: 3 }}
            />
            <Text style={styles.v2BadgeText} numberOfLines={1}>
              {item.liveType === 2 ? t('电台') : t('视频')}
            </Text>
          </View>

          <View style={styles.vodBadgeRow}>
            {isVod ? (
              <>
                {item.endTime && item.startTime ? (
                  <View style={[styles.v2Badge, { backgroundColor: 'rgba(0,0,0,0.55)' }]}>
                    <Text style={styles.v2BadgeText} numberOfLines={1}>
                      {formatDuration((item.endTime - item.startTime) / 1000)}
                    </Text>
                  </View>
                ) : null}
                {onToggleFavorite ? (
                  <ScalePressable
                    pressedScale={0.84}
                    activeOpacity={0.82}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    onPress={(e) => {
                      e.stopPropagation?.();
                      onToggleFavorite(item);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={isFavorited ? t('取消收藏') : t('收藏')}
                    accessibilityState={{ selected: isFavorited }}
                    style={[styles.cardFavBtn, isFavorited ? styles.cardFavBtnActive : null]}
                  >
                    <SpringIconPop active={isFavorited}>
                      <MaterialCommunityIcons
                        name={isFavorited ? 'heart' : 'heart-outline'}
                        size={15}
                        color={isFavorited ? '#FF4D6D' : '#FFFFFF'}
                      />
                    </SpringIconPop>
                  </ScalePressable>
                ) : null}
              </>
            ) : (
              <View style={[styles.v2Badge, { backgroundColor: 'rgba(0,0,0,0.55)' }]}>
                <LivePulseDot />
                <Text style={styles.v2BadgeText} numberOfLines={1}>
                  {t('直播中')}
                </Text>
              </View>
            )}
          </View>

          <LinearGradient
            pointerEvents="none"
            colors={VOD_SHADE_COLORS as unknown as [string, string, ...string[]]}
            locations={VOD_SHADE_LOCATIONS as unknown as [number, number, ...number[]]}
            style={styles.vodShade}
          />
          <View style={styles.vodInfoOverlay}>
            <Text style={styles.vodTitleOverlay} numberOfLines={2}>
              {item.title || item.liveRoomTitle || t('无标题')}
            </Text>
            {meta ? (
              <Text style={styles.vodMetaOverlay} numberOfLines={1}>
                {meta}
              </Text>
            ) : null}
          </View>
        </View>
      </ScalePressable>
    </View>
  );
});
