import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  AppState,
  Linking,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CompositeNavigationProp, useNavigation, useScrollToTop } from '@react-navigation/native';
import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { StackNavigationProp } from '@react-navigation/stack';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useDockInset } from '../hooks/useDockInset';
import { usePocketAccountSummary } from '../hooks/usePocketAccountSummary';
import { RootStackParamList, TabParamList } from '../navigation/types';
import { useSettingsStore, useMemberStore, useUiStore, useUpdateStore } from '../store';
import { useShallow } from 'zustand/react/shallow';
import { APP_VERSION } from '../constants';
import { IS_PLUS_BUILD } from '../constants/channel';
import { ALLOW_PRESENCE_PROBE } from '../constants/identityFeatures';
import { isApkUpdaterAvailable } from '../native/ApkUpdater';
import UpdateInstaller from '../components/UpdateInstaller';
import { useMusicPlayerStore } from '../store/musicPlayerStore';
import { MusicEngine } from '../services/musicPlayer';
import { usePalette, spacing, getPageBackground } from '../theme';
import { typography } from '../theme/typography';
import { AppRefreshControl } from '../components/AppRefreshControl';
import {
  FloatingHeaderAction,
  FloatingTabHeader,
  getTabScrollHeaderOffset,
} from '../components/FloatingTabHeader';
import { GlassCard } from '../components/GlassCard';
import { FadeInView, ScalePressable } from '../components/Motion';
import { hapticSelection } from '../utils/haptics';
import { useI18n } from '../i18n';
import {
  fetchFollowedIdsShared,
  fetchLiveListShared,
  hydrateFollowedIdsShared,
  peekFollowedIdsShared,
  subscribeFollowedIds,
} from '../services/pocketSharedData';
import { pocketApi } from '../api/pocket48';
import { externalApi } from '../api/external';
import bilibiliApi, { isBiliRoomPubliclyLive } from '../api/bilibili';
import { BilibiliLiveRoom } from '../types';
import { normalizeUrl, pickText, unwrapList } from '../utils/data';
import { privateUnreadCount, sumPrivateConversationUnread } from '../utils/privateUnread';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { resolveHomeModules } from './home/modules';
import { resolveCustomAppName } from '../utils/appBrand';
import {
  getRecentWatches,
  removeRecentWatch,
  subscribeRecentWatches,
  type RecentWatchEntry,
} from '../utils/resumePosition';
import LiveModule from './home/LiveModule';
import PerformancesModule, { type PerformanceRoomItem } from './home/PerformancesModule';
import { fetchActiveOpenLives, type ActiveOpenLiveItem } from '../services/openLiveBridge';
import QuickModule from './home/QuickModule';
import ResumeModule from './home/ResumeModule';
import ToolsModule from './home/ToolsModule';
import { styles } from './home/styles';
import { matchFollowedMember } from './followedRooms/roomDomain';
import { decideLivesUpdate } from '../utils/homeLivesRules';
import { useDiscoveredLivesStore } from '../store/discoveredLivesStore';
import type { LiveCardItem, NavItem } from './home/types';

type HomeNavProp = CompositeNavigationProp<
  BottomTabNavigationProp<TabParamList, 'Home'>,
  StackNavigationProp<RootStackParamList>
>;

const ICONS: Record<string, string> = {
  LiveRoom: 'video',
  Vod: 'play-box-multiple',
  RoomRadio: 'radio',
  Bilibili: 'broadcast',
  Rooms: 'message-text',
  PrivateMessages: 'email-outline',
  RoomAlbum: 'image-multiple',
  OpenLive: 'theater',
  FlipSend: 'comment-question-outline',
  FlipHistory: 'history',
  Analysis: 'chart-bar',
  Profile: 'account',
  MemberDynamic: 'star-circle',
  MemberWeibo: 'web',
  Trip: 'briefcase',
  VideoLibrary: 'play-box',
  MusicLibrary: 'music-note',
  AudioPrograms: 'podcast',
  MeleeRank: 'trophy',
  Database: 'database',
  Login: 'key-variant',
  Download: 'download',
  Invoice: 'file-document-outline',
  Settings: 'cog',
  Community: 'forum',
  OnMic: 'microphone',
  Netface: 'handshake-outline',
  GlobalFeed: 'broadcast',
  AccountCenter: 'chart-donut',
  PresenceProbe: 'radar',
};

const QUICK: NavItem[] = [
  { title: '上麦', desc: '', route: 'OnMicScreen', icon: ICONS.OnMic },
  { title: '翻牌', desc: '', route: 'FlipScreen', icon: ICONS.FlipSend },
  { title: '音乐', desc: '', route: 'MusicLibraryScreen', icon: ICONS.MusicLibrary },
  { title: '全团动态', desc: '', route: 'GlobalFeedScreen', icon: ICONS.GlobalFeed },
];

const TOOL_CHIPS: NavItem[] = [
  { title: '下载', desc: '', route: 'DownloadScreen', icon: ICONS.Download },
  { title: '行程', desc: '', route: 'TripScheduleScreen', icon: ICONS.Trip },
  { title: '相册', desc: '', route: 'RoomAlbumScreen', icon: ICONS.RoomAlbum },
  { title: '云握手', desc: '', route: 'NetfaceScreen', icon: ICONS.Netface },
  { title: '公演记录', desc: '', route: 'OpenLiveScreen', icon: ICONS.OpenLive },
  { title: '鸡腿榜', desc: '', route: 'MeleeRankScreen', icon: ICONS.MeleeRank },
  { title: '数据库', desc: '', route: 'DatabaseScreen', icon: ICONS.Database },
  { title: '发票', desc: '', route: 'InvoiceScreen', icon: ICONS.Invoice },
];

function normalizeFollowName(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:snh48|gnz48|bej48|ckg48|cgt48)[-_ ]/i, '');
}

function sortLivesByPreference(
  list: LiveCardItem[],
  followedIds: Set<string>,
  pinnedIds: string[],
  followedNames: Set<string> = new Set(),
) {
  const pinSet = new Set(pinnedIds);
  const isFollowed = (it: LiveCardItem) => {
    const uid = String(it.userId ?? '');
    if (followedIds.has(uid)) return true;
    const nick = normalizeFollowName(it.nickname);
    return !!nick && followedNames.has(nick);
  };
  const rank = (it: LiveCardItem) => {
    const uid = String(it.userId ?? '');
    if (isFollowed(it)) return pinSet.has(uid) ? 0 : 1;
    if (pinSet.has(uid)) return 2;
    return 3;
  };

  if (followedIds.size || followedNames.size) {
    const preferred = list.filter((it) => isFollowed(it) || pinSet.has(String(it.userId ?? '')));
    if (preferred.length) {
      const preferredSet = new Set(preferred);
      const rest = list.filter((it) => !preferredSet.has(it));
      return [
        ...preferred.sort((a, b) => rank(a) - rank(b)),
        ...rest.sort((a, b) => rank(a) - rank(b)),
      ];
    }
  }
  return [...list].sort((a, b) => rank(a) - rank(b));
}

const LIVES_CACHE_KEY = 'yaya_home_lives_cache_v1';

const GONGYAN_CACHE_KEY = 'yaya_home_gongyan_cache_v1';

const BILI_FAST_TIMEOUT = 6000;

const HOME_FOCUS_DEFER_MS = 260;

const HOME_FOCUS_COOLDOWN_MS = 20000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(null);
    }, ms);
    p.then(
      (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isAppForeground(): boolean {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

function normalizeLiveList(res: any): LiveCardItem[] {
  const source = unwrapList(res, [
    'content.liveList',
    'content.list',
    'content.data',
    'content.records',
    'data.liveList',
    'liveList',
    'list',
    'data',
  ]);
  return source
    .map((raw: any, index: number) => ({
      liveId: String(pickText(raw, ['liveId', 'id', 'live_id', 'roomId'], String(index))),
      title: pickText(raw, ['title', 'liveTitle', 'liveRoomTitle', 'roomName', 'subject'], ''),
      nickname: pickText(
        raw,
        ['nickname', 'nickName', 'userInfo.nickname', 'userInfo.nickName', 'ownerName'],
        '',
      ),
      cover: normalizeUrl(
        pickText(
          raw,
          [
            'liveCover',
            'coverPath',
            'cover',
            'coverUrl',
            'picPath',
            'picturePath',
            'imageUrl',
            'poster',
            'thumb',
            'userInfo.avatar',
          ],
          '',
        ),
      ),
      userId: String(
        pickText(
          raw,
          [
            'userId',
            'ownerId',
            'memberId',
            'hostId',
            'account',
            'userInfo.userId',
            'userInfo.id',
            'owner.userId',
            'memberInfo.userId',
            'user.userId',
          ],
          '',
        ),
      ),
    }))
    .filter((item: LiveCardItem) => item.title);
}

export default function HomeScreen() {
  const navigation = useNavigation<HomeNavProp>();
  const scrollRef = useRef<ScrollView>(null);
  useScrollToTop(scrollRef);
  const focusedRef = useRef(navigation.isFocused());
  useEffect(() => {
    focusedRef.current = navigation.isFocused();
    const offFocus = navigation.addListener('focus', () => {
      focusedRef.current = true;
    });
    const offBlur = navigation.addListener('blur', () => {
      focusedRef.current = false;
    });
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  const lastGongyanAtRef = useRef(0);
  const lastFollowedIdsAtRef = useRef(0);
  const lastLivesAtRef = useRef(0);
  const lastUnreadAtRef = useRef(0);
  const settings = useSettingsStore(
    useShallow((state) => ({
      home_modules_order: state.settings.home_modules_order,
      home_modules_hidden: state.settings.home_modules_hidden,
      p48Token: state.settings.p48Token,
      yaya_pm_unread_badge: state.settings.yaya_pm_unread_badge,
      customAppName: state.settings.customAppName,
    })),
  );

  const order = resolveHomeModules(settings.home_modules_order, settings.home_modules_hidden);
  const showLive = order.some((m) => m.key === 'live');
  const showPerformances = order.some((m) => m.key === 'performances');
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const bottomInset = useDockInset(24, true, 'Home');
  const { t } = useI18n();
  const token = settings.p48Token;
  const account = usePocketAccountSummary(token);

  const { width: winW } = useWindowDimensions();
  const stableWinWRef = useRef(winW >= 300 ? winW : 360);
  if (winW >= 300) {
    stableWinWRef.current = winW;
  }
  const effectiveWinW = winW >= 300 ? winW : stableWinWRef.current;
  const quickCellW = (effectiveWinW - spacing.md * 2 - 24) / 4;

  const [lives, setLives] = useState<LiveCardItem[]>([]);
  const [livesOk, setLivesOk] = useState(false);
  const [livesError, setLivesError] = useState('');
  const discoveredLives = useDiscoveredLivesStore((s) => s.items);

  const pmUnread = useUiStore((state) => state.pmUnread);
  const setPmUnread = useUiStore((state) => state.setPmUnread);
  const showToast = useUiStore((state) => state.showToast);
  const hasUpdate = useUpdateStore((state) => state.hasUpdate);
  const latestVersion = useUpdateStore((state) => state.latestVersion);
  const latestUrl = useUpdateStore((state) => state.latestUrl);
  const releaseNotes = useUpdateStore((state) => state.releaseNotes);
  const [updateVisible, setUpdateVisible] = useState(false);
  const [updateCardDismissed, setUpdateCardDismissed] = useState(false);
  const pmUnreadTokenRef = useRef('');
  const fetchedRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  const livesRetryRef = useRef(0);

  const livesRef = useRef<LiveCardItem[]>([]);

  const allLivesRef = useRef<LiveCardItem[]>([]);

  const emptyStreakRef = useRef(0);
  useEffect(() => {
    livesRef.current = lives;
  }, [lives]);

  const GONGYAN_ROOMS = useMemo(() => ['SNH48', 'GNZ48', 'BEJ48', 'CGT48', 'CKG48'], []);
  const [gongyanRooms, setGongyanRooms] = useState<BilibiliLiveRoom[]>([]);
  const [gongyanLive, setGongyanLive] = useState<Record<string, boolean>>({});
  const [gongyanInfo, setGongyanInfo] = useState<Record<string, { title: string; cover: string }>>(
    {},
  );
  const [openLiveTheaters, setOpenLiveTheaters] = useState<ActiveOpenLiveItem[]>([]);
  const openLiveTheatersRef = useRef<ActiveOpenLiveItem[]>([]);
  const [gongyanOk, setGongyanOk] = useState(false);
  const [gongyanError, setGongyanError] = useState('');
  const gongyanTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const gongyanRetryRef = useRef(0);
  const gongyanHasDataRef = useRef(false);

  const gongyanRoomsRef = useRef<BilibiliLiveRoom[]>([]);
  const gongyanLiveRef = useRef<Record<string, boolean>>({});

  const gongyanInfoRef = useRef<Record<string, { title: string; cover: string }>>({});
  useEffect(() => {
    gongyanRoomsRef.current = gongyanRooms;
  }, [gongyanRooms]);
  useEffect(() => {
    gongyanLiveRef.current = gongyanLive;
  }, [gongyanLive]);
  useEffect(() => {
    gongyanInfoRef.current = gongyanInfo;
  }, [gongyanInfo]);
  useEffect(() => {
    openLiveTheatersRef.current = openLiveTheaters;
  }, [openLiveTheaters]);

  const fetchGongyanStatus = useCallback(async () => {
    if (!focusedRef.current || !isAppForeground()) return;
    lastGongyanAtRef.current = Date.now();
    try {
      const [biliSettled, pocketSettled] = await Promise.allSettled([
        externalApi.fetchBilibiliConfig(),
        fetchActiveOpenLives(),
      ]);

      const nextOpenLives =
        pocketSettled.status === 'fulfilled' && Array.isArray(pocketSettled.value)
          ? pocketSettled.value
          : openLiveTheatersRef.current;

      if (biliSettled.status === 'rejected' && pocketSettled.status === 'rejected') {
        throw biliSettled.reason;
      }

      let filtered: BilibiliLiveRoom[] = [];
      let next: Record<string, boolean> = {};
      let infoMap: Record<string, { title: string; cover: string }> = {};

      if (biliSettled.status === 'fulfilled') {
        const rooms = biliSettled.value || [];
        filtered = GONGYAN_ROOMS.map((name) =>
          rooms.find((room) => String(room.name || '').trim() === name),
        ).filter((room): room is BilibiliLiveRoom => !!room);

        const prevLive = gongyanLiveRef.current;
        const prevInfo = gongyanInfoRef.current;
        const batchMap = await withTimeout(
          bilibiliApi.getRoomsBaseInfo(filtered.map((room) => room.roomId)),
          BILI_FAST_TIMEOUT,
        ).catch(() => null);
        if (batchMap && Object.keys(batchMap).length > 0) {
          filtered.forEach((room) => {
            const hit = batchMap[room.roomId];
            if (hit) {
              next[room.roomId] = hit.live;
              infoMap[room.roomId] = {
                title: hit.title || prevInfo[room.roomId]?.title || '',
                cover: normalizeUrl(hit.cover) || prevInfo[room.roomId]?.cover || '',
              };
            } else {
              next[room.roomId] = !!prevLive[room.roomId];
              infoMap[room.roomId] = prevInfo[room.roomId] || { title: '', cover: '' };
            }
          });
        } else {
          const results = await Promise.allSettled(
            filtered.map((room) =>
              withTimeout(bilibiliApi.getRoomInit(room.roomId), BILI_FAST_TIMEOUT),
            ),
          );
          filtered.forEach((room, index) => {
            const r = results[index];
            if (r.status === 'fulfilled' && r.value) {
              next[room.roomId] = isBiliRoomPubliclyLive(r.value?.data);
            } else {
              next[room.roomId] = !!prevLive[room.roomId];
            }
          });

          const liveIds = filtered.filter((room) => next[room.roomId]).map((room) => room.roomId);
          const infoResults = await Promise.allSettled(
            liveIds.map((id) => withTimeout(bilibiliApi.getRoomInfo(id), BILI_FAST_TIMEOUT)),
          );
          infoResults.forEach((r, index) => {
            const rid = liveIds[index];
            if (r.status === 'fulfilled' && r.value) {
              const d = r.value;
              infoMap[rid] = {
                title: String(d.title || ''),
                cover: normalizeUrl(String(d.cover || d.user_cover || '')),
              };
            } else {
              infoMap[rid] = prevInfo[rid] || { title: '', cover: '' };
            }
          });
        }
      } else {
        next = gongyanLiveRef.current;
        infoMap = gongyanInfoRef.current;
      }

      if (!focusedRef.current || !isAppForeground()) return;
      if (biliSettled.status === 'fulfilled') {
        setGongyanLive(next);
        setGongyanInfo(infoMap);
        setGongyanRooms(filtered);
      }
      if (pocketSettled.status === 'fulfilled') {
        setOpenLiveTheaters(nextOpenLives);
      }
      setGongyanOk(true);
      setGongyanError('');
      gongyanRetryRef.current = 0;
      gongyanHasDataRef.current = true;

      AsyncStorage.setItem(
        GONGYAN_CACHE_KEY,
        JSON.stringify({
          rooms: biliSettled.status === 'fulfilled' ? filtered : gongyanRoomsRef.current,
          live: next,
          info: infoMap,
          openLives: nextOpenLives,
        }),
      ).catch(() => {});
    } catch (e: any) {
      if (!focusedRef.current) return;

      if (!gongyanHasDataRef.current) setGongyanError(e?.message || String(e));

      if (gongyanRetryRef.current < 2) {
        gongyanRetryRef.current += 1;
        setTimeout(() => {
          if (!mountedRef.current || !focusedRef.current) return;
          if (isAppForeground()) fetchGongyanStatus();
        }, 5000);
      }
    }
  }, [GONGYAN_ROOMS]);

  useEffect(() => {
    AsyncStorage.getItem(GONGYAN_CACHE_KEY)
      .then((raw) => {
        if (!raw) return;
        try {
          const cached = JSON.parse(raw);
          const hasRooms = Array.isArray(cached?.rooms) && cached.rooms.length > 0;
          const validOpenLives = Array.isArray(cached?.openLives)
            ? cached.openLives.filter((x: any) => x && Number(x.status) === 2 && x.liveId)
            : [];
          const hasOpenLives = validOpenLives.length > 0;
          if (hasRooms) {
            setGongyanRooms(cached.rooms);
            setGongyanLive(cached.live || {});
            setGongyanInfo(cached.info || {});
          }
          if (hasOpenLives) {
            setOpenLiveTheaters(validOpenLives);
          }
          if (hasRooms || hasOpenLives) {
            setGongyanOk(true);
            gongyanHasDataRef.current = true;
          }
        } catch {}
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!showPerformances) return;
    let deferTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelDefer = () => {
      if (deferTimer) {
        clearTimeout(deferTimer);
        deferTimer = null;
      }
    };
    const scheduleGongyan = (delayMs: number) => {
      cancelDefer();
      deferTimer = setTimeout(() => {
        deferTimer = null;
        if (focusedRef.current && isAppForeground()) {
          void fetchGongyanStatus();
        }
      }, delayMs);
    };
    const startGongyanTimer = () => {
      if (gongyanTimer.current || !focusedRef.current || !isAppForeground()) return;
      gongyanTimer.current = setInterval(
        () => {
          if (!focusedRef.current || !isAppForeground()) return;
          void fetchGongyanStatus();
        },
        2 * 60 * 1000,
      );
    };
    const stopGongyanTimer = () => {
      if (gongyanTimer.current) {
        clearInterval(gongyanTimer.current);
        gongyanTimer.current = null;
      }
    };
    if (navigation.isFocused()) {
      focusedRef.current = true;
      if (!gongyanHasDataRef.current) void fetchGongyanStatus();
      else if (Date.now() - lastGongyanAtRef.current >= HOME_FOCUS_COOLDOWN_MS) {
        scheduleGongyan(HOME_FOCUS_DEFER_MS);
      }
      startGongyanTimer();
    }
    const offFocus = navigation.addListener('focus', () => {
      focusedRef.current = true;
      startGongyanTimer();
      if (
        !gongyanHasDataRef.current ||
        Date.now() - lastGongyanAtRef.current >= HOME_FOCUS_COOLDOWN_MS
      ) {
        scheduleGongyan(HOME_FOCUS_DEFER_MS);
      }
    });
    const offBlur = navigation.addListener('blur', () => {
      focusedRef.current = false;
      cancelDefer();
      stopGongyanTimer();
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && focusedRef.current) {
        startGongyanTimer();
        if (
          !gongyanHasDataRef.current ||
          Date.now() - lastGongyanAtRef.current >= HOME_FOCUS_COOLDOWN_MS
        ) {
          scheduleGongyan(HOME_FOCUS_DEFER_MS);
        }
      } else {
        stopGongyanTimer();
        cancelDefer();
      }
    });
    return () => {
      cancelDefer();
      stopGongyanTimer();
      offFocus();
      offBlur();
      sub.remove();
    };
  }, [fetchGongyanStatus, navigation, showPerformances]);

  const { liveGongyanRooms, mergedGongyanInfo } = useMemo(() => {
    const liveOpenTheaters = openLiveTheaters.filter((ol) => Number(ol?.status) === 2);
    const usedOpenIds = new Set<string>();
    const usedRoomKeys = new Set<string>();
    const infoOut: Record<string, { title: string; cover: string }> = { ...gongyanInfo };
    const list: PerformanceRoomItem[] = [];

    for (const room of gongyanRooms) {
      if (!gongyanLive[room.roomId]) continue;
      const roomName = String(room.name || '')
        .trim()
        .toUpperCase();
      const matched = liveOpenTheaters.find(
        (ol) =>
          !usedOpenIds.has(ol.liveId) &&
          (ol.groupTag.toUpperCase() === roomName ||
            ol.teamNames.some((n) => n.toUpperCase().includes(roomName)) ||
            ol.title.toUpperCase().includes(roomName)),
      );
      if (matched) usedOpenIds.add(matched.liveId);
      usedRoomKeys.add(room.roomId);
      list.push({
        ...room,
        ...(matched
          ? {
              openLiveId: matched.liveId,
              openLiveTitle: matched.title,
              openLiveCover: matched.cover,
            }
          : {}),
        initialSource: 'bilibili',
      });
    }

    for (const ol of liveOpenTheaters) {
      if (usedOpenIds.has(ol.liveId)) continue;
      const groupUpper = ol.groupTag.toUpperCase();
      const matchedBiliRoom = groupUpper
        ? gongyanRooms.find(
            (r) =>
              String(r.name || '')
                .trim()
                .toUpperCase() === groupUpper && !usedRoomKeys.has(r.roomId),
          )
        : undefined;
      const roomKey = matchedBiliRoom ? matchedBiliRoom.roomId : `pocket:${ol.liveId}`;
      if (usedRoomKeys.has(roomKey)) continue;
      usedRoomKeys.add(roomKey);
      const displayName = matchedBiliRoom?.name || ol.groupTag || ol.teamNames[0] || t('口袋公演');
      if (!infoOut[roomKey]?.title) {
        infoOut[roomKey] = {
          title: ol.title || ol.subTitle || displayName,
          cover: ol.cover,
        };
      }
      list.push({
        roomId: roomKey,
        name: displayName,
        isLive: true,
        openLiveId: ol.liveId,
        openLiveTitle: ol.title,
        openLiveCover: ol.cover,
        initialSource: 'pocket',
      });
    }

    return { liveGongyanRooms: list, mergedGongyanInfo: infoOut };
  }, [gongyanInfo, gongyanLive, gongyanRooms, openLiveTheaters, t]);

  const [followedIds, setFollowedIds] = useState<Set<string>>(new Set());
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const members = useMemberStore((state) => state.members);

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
  const followedIdsRef = useRef(followedIds);
  followedIdsRef.current = followedIds;
  const pinnedIdsRef = useRef(pinnedIds);
  pinnedIdsRef.current = pinnedIds;
  const followedNamesRef = useRef(followedNames);
  followedNamesRef.current = followedNames;
  const activeTokenRef = useRef('');
  activeTokenRef.current = String(token || '').trim();

  const refreshFollowedIds = useCallback(
    async (force = false) => {
      const trimmedToken = String(token || '').trim();
      if (!trimmedToken) {
        if (mountedRef.current) setFollowedIds(new Set());
        return;
      }
      lastFollowedIdsAtRef.current = Date.now();
      try {
        const ids = await withTimeout(
          fetchFollowedIdsShared(trimmedToken, force ? { force: true } : undefined),
          10000,
        );
        if (ids && mountedRef.current && activeTokenRef.current === trimmedToken) {
          setFollowedIds(new Set(ids));
        }
      } catch {}
    },
    [token],
  );

  useEffect(() => {
    AsyncStorage.getItem('yaya_pinned_rooms')
      .then((v) => {
        try {
          const a = JSON.parse(v || '[]');
          if (Array.isArray(a)) setPinnedIds(a.map(String));
        } catch {}
      })
      .catch(() => {});
    if (!token) {
      setFollowedIds(new Set());
      return;
    }
    let alive = true;
    const trimmedToken = String(token || '').trim();
    setFollowedIds(peekFollowedIdsShared(trimmedToken));
    const offSub = subscribeFollowedIds((ids, tk) => {
      if (alive && tk === trimmedToken) setFollowedIds(ids);
    });

    void hydrateFollowedIdsShared(trimmedToken).then((cached) => {
      if (alive && cached.cached) setFollowedIds(new Set(cached.ids));
    });
    let deferTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelDefer = () => {
      if (deferTimer) {
        clearTimeout(deferTimer);
        deferTimer = null;
      }
    };
    const scheduleFollowedIds = () => {
      if (Date.now() - lastFollowedIdsAtRef.current < HOME_FOCUS_COOLDOWN_MS) return;
      cancelDefer();
      deferTimer = setTimeout(() => {
        deferTimer = null;
        if (alive && focusedRef.current && isAppForeground()) void refreshFollowedIds();
      }, HOME_FOCUS_DEFER_MS);
    };
    void refreshFollowedIds();
    const offFocus = navigation.addListener('focus', scheduleFollowedIds);
    const offBlur = navigation.addListener('blur', cancelDefer);
    const appSub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && focusedRef.current) scheduleFollowedIds();
      else cancelDefer();
    });
    return () => {
      alive = false;
      offSub();
      cancelDefer();
      offFocus();
      offBlur();
      appSub.remove();
    };
  }, [navigation, refreshFollowedIds, token]);

  const fetchLives = useCallback((options?: { authoritative?: boolean }) => {
    if (!focusedRef.current || !isAppForeground()) return;
    lastLivesAtRef.current = Date.now();
    const authoritative = !!options?.authoritative;

    if (!fetchedRef.current) {
      AsyncStorage.getItem(LIVES_CACHE_KEY)
        .then((raw) => {
          if (!raw || !focusedRef.current) return;
          try {
            const cached = JSON.parse(raw);
            if (Array.isArray(cached) && cached.length && !fetchedRef.current) {
              allLivesRef.current = cached;
              setLives(
                sortLivesByPreference(
                  cached,
                  followedIdsRef.current,
                  pinnedIdsRef.current,
                  followedNamesRef.current,
                ).slice(0, 8),
              );
              setLivesOk(true);
            }
          } catch {}
        })
        .catch(() => {});
    }
    return withTimeout(fetchLiveListShared({ force: authoritative }), 10000)
      .then((res: any) => {
        if (!focusedRef.current || !isAppForeground()) return;
        if (!res) throw new Error('timeout');

        const rawList = (res?.content ?? res?.data ?? res)?.liveList;
        if (!Array.isArray(rawList)) throw new Error('live list empty shell');
        const allLives = normalizeLiveList(res);
        allLivesRef.current = allLives;
        const list = sortLivesByPreference(
          allLives,
          followedIdsRef.current,
          pinnedIdsRef.current,
          followedNamesRef.current,
        ).slice(0, 8);

        const decision = decideLivesUpdate({
          prevCount: livesRef.current.length,
          rawLen: rawList.length,
          nextLen: list.length,
          emptyStreak: emptyStreakRef.current,
          authoritative,
        });
        emptyStreakRef.current = decision.emptyStreak;
        fetchedRef.current = true;
        setLivesOk(true);
        setLivesError('');
        livesRetryRef.current = 0;
        if (decision.action === 'replace') {
          setLives(list);
          AsyncStorage.setItem(LIVES_CACHE_KEY, JSON.stringify(list)).catch(() => {});
        } else if (decision.action === 'clear') {
          setLives([]);
          AsyncStorage.removeItem(LIVES_CACHE_KEY).catch(() => {});
        }
      })
      .catch((e: any) => {
        if (!focusedRef.current) return;

        if (livesRef.current.length === 0) {
          setLivesError(e?.message || String(e));
          if (livesRetryRef.current < 3) {
            livesRetryRef.current += 1;
            setTimeout(() => {
              if (!mountedRef.current || !focusedRef.current) return;
              if (isAppForeground()) fetchLives();
            }, 5000);
          }
        }
      });
  }, []);

  useEffect(() => {
    const base = allLivesRef.current.length ? allLivesRef.current : livesRef.current;
    const seen = new Set(base.map((it) => String(it.liveId)));
    const extra: LiveCardItem[] = discoveredLives
      .filter((it) => it.liveId && !seen.has(String(it.liveId)))
      .map((it) => ({
        liveId: String(it.liveId),
        title: it.title || it.nickname || '',
        nickname: it.nickname || '',
        cover: it.liveCover || it.coverPath || '',
        userId: String(it.userId || ''),
      }));
    const merged = extra.length ? [...base, ...extra] : base;
    if (merged.length) {
      setLives(sortLivesByPreference(merged, followedIds, pinnedIds, followedNames).slice(0, 8));
    }
  }, [discoveredLives, followedIds, pinnedIds, followedNames]);

  useEffect(() => {
    if (!showLive) return;
    let deferTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelDefer = () => {
      if (deferTimer) {
        clearTimeout(deferTimer);
        deferTimer = null;
      }
    };
    const scheduleLives = (authoritative: boolean, delayMs: number) => {
      cancelDefer();
      deferTimer = setTimeout(() => {
        deferTimer = null;
        if (focusedRef.current && isAppForeground()) {
          fetchLives({ authoritative });
        }
      }, delayMs);
    };
    let id: ReturnType<typeof setInterval> | null = null;
    const startLivesTimer = () => {
      if (id || !focusedRef.current || !isAppForeground()) return;
      id = setInterval(() => {
        if (focusedRef.current && isAppForeground()) fetchLives();
      }, 60 * 1000);
    };
    const stopLivesTimer = () => {
      if (id) {
        clearInterval(id);
        id = null;
      }
    };
    if (navigation.isFocused() && isAppForeground()) {
      focusedRef.current = true;
      if (!fetchedRef.current) fetchLives({ authoritative: true });
      else if (Date.now() - lastLivesAtRef.current >= HOME_FOCUS_COOLDOWN_MS) {
        scheduleLives(true, HOME_FOCUS_DEFER_MS);
      }
      startLivesTimer();
    }
    const offFocus = navigation.addListener('focus', () => {
      focusedRef.current = true;
      startLivesTimer();
      if (!fetchedRef.current || Date.now() - lastLivesAtRef.current >= HOME_FOCUS_COOLDOWN_MS) {
        scheduleLives(true, HOME_FOCUS_DEFER_MS);
      }
    });
    const offBlur = navigation.addListener('blur', () => {
      focusedRef.current = false;
      cancelDefer();
      stopLivesTimer();
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && focusedRef.current) {
        startLivesTimer();
        if (Date.now() - lastLivesAtRef.current >= HOME_FOCUS_COOLDOWN_MS) {
          scheduleLives(false, HOME_FOCUS_DEFER_MS);
        }
      } else {
        stopLivesTimer();
        cancelDefer();
      }
    });
    return () => {
      cancelDefer();
      stopLivesTimer();
      offFocus();
      offBlur();
      sub.remove();
    };
  }, [fetchLives, navigation, showLive]);

  const currentTrack = useMusicPlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const musicPlaybackState = useMusicPlayerStore((s) => s.playbackState);
  const [recentWatch, setRecentWatch] = useState<RecentWatchEntry | null>(null);

  const refreshRecentWatch = useCallback(() => {
    void getRecentWatches()
      .then((list) => {
        if (mountedRef.current) setRecentWatch(list[0] ?? null);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshRecentWatch();
    let deferTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelDefer = () => {
      if (deferTimer) {
        clearTimeout(deferTimer);
        deferTimer = null;
      }
    };
    const unsubWatch = subscribeRecentWatches(refreshRecentWatch);
    const offFocus = navigation.addListener('focus', () => {
      cancelDefer();
      deferTimer = setTimeout(() => {
        deferTimer = null;
        if (mountedRef.current && focusedRef.current) refreshRecentWatch();
      }, HOME_FOCUS_DEFER_MS);
    });
    const offBlur = navigation.addListener('blur', cancelDefer);
    return () => {
      cancelDefer();
      unsubWatch();
      offFocus();
      offBlur();
    };
  }, [navigation, refreshRecentWatch]);

  const handleOpenRecentWatch = useCallback(
    (entry: RecentWatchEntry) => {
      if (entry.sourceType === 'download' && entry.downloadId) {
        (navigation as any).navigate('DownloadScreen', {
          playDownloadId: entry.downloadId,
          playNonce: Date.now(),
        });
        return;
      }
      (navigation as any).navigate('Media', {
        mode: 'vod',
        playLiveId: entry.liveId,
        playUrl: entry.streamUrl,
        playTitle: entry.title,
        playCover: entry.cover,
        playPosition: entry.positionSec,
        playNonce: Date.now(),
      });
    },
    [navigation],
  );

  const handleDismissRecentWatch = useCallback((id: string) => {
    setRecentWatch((prev) => (prev?.id === id ? null : prev));
    void removeRecentWatch(id);
  }, []);

  const handleNav = useCallback(
    (item: NavItem) => {
      if (item.params) (navigation as any).navigate(item.route, item.params);
      else (navigation as any).navigate(item.route);
    },
    [navigation],
  );

  const openMusicLibrary = useCallback(() => {
    handleNav({ title: '', desc: '', route: 'MusicLibraryScreen', icon: '' });
  }, [handleNav]);

  const openMusicPlayer = useCallback(() => {
    useMusicPlayerStore.getState().openFullScreen('none');
  }, []);

  const handleMusicPrev = useCallback(() => {
    void MusicEngine.prev();
  }, []);
  const handleMusicNext = useCallback(() => {
    void MusicEngine.next();
  }, []);
  const handleMusicToggle = useCallback(() => {
    const s = useMusicPlayerStore.getState();
    if (!s.queue[s.currentIndex]) return;
    if (s.playbackState === 'idle') {
      void MusicEngine.resume().catch(() => {});
      return;
    }
    MusicEngine.togglePause();
  }, []);

  const handleStopMusic = useCallback(() => {
    const s = useMusicPlayerStore.getState();
    if (!s.queue.length || s.playbackState === 'idle') return;

    MusicEngine.stop();
  }, []);

  const hour = new Date().getHours();
  const greeting =
    hour < 5
      ? t('夜深了')
      : hour < 11
        ? t('早上好')
        : hour < 14
          ? t('中午好')
          : hour < 18
            ? t('下午好')
            : t('晚上好');

  const quick = useMemo(() => QUICK.map((i) => ({ ...i, title: t(i.title) })), [t]);

  const pmUnreadFetchingRef = useRef(false);
  const refreshPmUnread = useCallback(async () => {
    if (!token || settings.yaya_pm_unread_badge === false) {
      pmUnreadTokenRef.current = '';
      setPmUnread(0);
      return;
    }
    if (pmUnreadFetchingRef.current || !focusedRef.current || !isAppForeground()) return;
    pmUnreadFetchingRef.current = true;
    lastUnreadAtRef.current = Date.now();
    const requestToken = token;
    try {
      const settled = await withTimeout(
        Promise.allSettled([
          pocketApi.getPrivateMessageList(Date.now()),
          pocketApi.getUnreadMessageCount(),
        ]),
        10000,
      );
      if (!settled || !mountedRef.current || pmUnreadTokenRef.current !== requestToken) return;
      const [listSettled, numSettled] = settled;
      if (listSettled.status === 'fulfilled') {
        const list = unwrapList(listSettled.value, [
          'content.userMessageList',
          'content.list',
          'content.data',
          'data.userMessageList',
          'userMessageList',
          'list',
        ]);
        const listUnread = sumPrivateConversationUnread(list);
        if (listUnread !== null) {
          setPmUnread(listUnread);
          return;
        }
      }
      if (numSettled.status === 'fulfilled') {
        const count = privateUnreadCount(numSettled.value);
        if (count !== null) setPmUnread(count);
      }
    } catch {
    } finally {
      pmUnreadFetchingRef.current = false;
    }
  }, [setPmUnread, settings.yaya_pm_unread_badge, token]);

  useEffect(() => {
    if (!token || settings.yaya_pm_unread_badge === false) {
      pmUnreadTokenRef.current = '';
      setPmUnread(0);
      return;
    }
    if (pmUnreadTokenRef.current !== token) {
      pmUnreadTokenRef.current = token;
      setPmUnread(0);
    }
    let alive = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    let deferTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelDefer = () => {
      if (deferTimer) {
        clearTimeout(deferTimer);
        deferTimer = null;
      }
    };
    const scheduleUnread = () => {
      if (Date.now() - lastUnreadAtRef.current < HOME_FOCUS_COOLDOWN_MS) return;
      cancelDefer();
      deferTimer = setTimeout(() => {
        deferTimer = null;
        if (alive) void refreshPmUnread();
      }, 320);
    };
    const startPolling = () => {
      if (!alive || timer) return;
      timer = setInterval(() => {
        if (alive) void refreshPmUnread();
      }, 60000);
    };
    const stopPolling = () => {
      cancelDefer();
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    };
    if (navigation.isFocused() && isAppForeground()) {
      void refreshPmUnread();
      startPolling();
    }
    const offFocus = navigation.addListener('focus', () => {
      scheduleUnread();
      startPolling();
    });
    const offBlur = navigation.addListener('blur', stopPolling);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && focusedRef.current) {
        scheduleUnread();
        startPolling();
      } else {
        stopPolling();
      }
    });
    return () => {
      alive = false;
      stopPolling();
      offFocus();
      offBlur();
      sub.remove();
    };
  }, [navigation, refreshPmUnread, token, settings.yaya_pm_unread_badge, setPmUnread]);
  const toolChips = useMemo(() => {
    const base = TOOL_CHIPS.map((i) => ({ ...i, title: t(i.title) }));
    if (ALLOW_PRESENCE_PROBE) {
      base.push({
        title: '上下线探针',
        desc: '',
        route: 'PresenceProbeScreen',
        icon: ICONS.PresenceProbe,
      });
    }
    return base;
  }, [t]);

  const trackTitle = currentTrack?.title || '';
  const trackArtist = currentTrack?.artist || currentTrack?.joinMemberNames || '';

  const resumeLabel =
    musicPlaybackState === 'playing'
      ? t('播放中')
      : musicPlaybackState === 'loading'
        ? t('加载中')
        : t('继续播放');

  const openLive = useCallback(
    (item: LiveCardItem) => {
      (navigation as any).navigate('Media', {
        mode: 'live',
        playLiveId: item.liveId,
        playTitle: item.title,
        playCover: item.cover,
        playNonce: Date.now(),
      });
    },
    [navigation],
  );

  const openLivesAll = useCallback(() => {
    hapticSelection();
    handleNav({ title: '', desc: '', route: 'Media', icon: '' });
  }, [handleNav]);

  const retryGongyan = useCallback(() => {
    hapticSelection();
    setGongyanError('');
    void fetchGongyanStatus();
  }, [fetchGongyanStatus]);

  const openGongyanAll = useCallback(() => {
    hapticSelection();
    handleNav({ title: '', desc: '', route: 'BilibiliLiveScreen', icon: '' });
  }, [handleNav]);
  const openGongyanRoom = useCallback(
    (room: PerformanceRoomItem) => {
      hapticSelection();
      const rawRoomId = String(room.roomId || '');
      const isPocketOnly = rawRoomId.startsWith('pocket:');
      const info = mergedGongyanInfo[rawRoomId];
      (navigation as any).navigate('BilibiliLiveScreen', {
        ...(isPocketOnly ? {} : { roomId: rawRoomId }),
        roomName: room.name,
        name: room.name,
        title: room.openLiveTitle || info?.title || room.name,
        cover: room.openLiveCover || info?.cover || '',
        ...(room.openLiveId ? { openLiveId: room.openLiveId } : {}),
        initialSource: room.initialSource || 'bilibili',
      });
    },
    [mergedGongyanInfo, navigation],
  );

  const headerOffset = getTabScrollHeaderOffset(insets.top);
  const homeBrandTitle = resolveCustomAppName(settings.customAppName, t('牙牙消息'));
  const showPmUnreadBadge = settings.yaya_pm_unread_badge !== false && pmUnread > 0;
  const openMessagesScreen = useCallback(() => {
    handleNav({ title: '', desc: '', route: 'PrivateMessagesScreen', icon: '' });
  }, [handleNav]);
  const openAccountScreen = useCallback(() => {
    handleNav({ title: '', desc: '', route: 'LoginScreen', icon: '' });
  }, [handleNav]);
  const headerLeft = useMemo(
    () => (
      <View style={styles.headerBrandRow}>
        <Text style={[styles.headerBrandTitle, { color: palette.label }]} numberOfLines={1}>
          {homeBrandTitle}
        </Text>
        <View style={[styles.headerBrandDivider, { backgroundColor: palette.separator }]} />
        <Text style={[styles.headerBrandSub, { color: palette.labelSecondary }]} numberOfLines={1}>
          {greeting}
        </Text>
      </View>
    ),
    [greeting, homeBrandTitle, palette.label, palette.labelSecondary, palette.separator],
  );
  const headerRight = useMemo(
    () => (
      <>
        <FloatingHeaderAction
          icon="email-outline"
          badge={showPmUnreadBadge ? pmUnread : false}
          accessibilityLabel={t('私信')}
          onPress={openMessagesScreen}
        />
        <FloatingHeaderAction
          icon="account-outline"
          avatarUri={account?.avatar}
          badge={!token}
          accessibilityLabel={account?.name ? `${t('账号')} · ${account.name}` : t('账号')}
          onPress={openAccountScreen}
        />
      </>
    ),
    [
      account?.avatar,
      account?.name,
      openAccountScreen,
      openMessagesScreen,
      pmUnread,
      showPmUnreadBadge,
      t,
      token,
    ],
  );

  const [homeRefreshing, setHomeRefreshing] = useState(false);
  const handleHomeRefresh = useCallback(async () => {
    if (homeRefreshing) return;
    setHomeRefreshing(true);
    void Promise.allSettled([refreshPmUnread(), refreshFollowedIds(true)]).catch(() => {});
    try {
      await Promise.allSettled([fetchLives({ authoritative: true }), fetchGongyanStatus()]);
    } finally {
      if (mountedRef.current) setHomeRefreshing(false);
    }
  }, [fetchGongyanStatus, fetchLives, homeRefreshing, refreshFollowedIds, refreshPmUnread]);

  return (
    <View style={[styles.outer, { backgroundColor: getPageBackground() }]}>
      <FloatingTabHeader left={headerLeft} right={headerRight} />
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingTop: headerOffset,
          paddingBottom: Platform.OS === 'web' ? 116 : bottomInset,
        }}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <AppRefreshControl
            refreshing={homeRefreshing}
            onRefresh={() => void handleHomeRefresh()}
            tintColor={palette.tint}
            colors={[palette.tint]}
            progressViewOffset={headerOffset}
          />
        }
      >
        {hasUpdate && !IS_PLUS_BUILD && !updateCardDismissed ? (
          <FadeInView duration={220} distance={4} style={{ paddingHorizontal: spacing.md }}>
            <GlassCard
              strong
              padding={12}
              radius={20}
              style={{ marginBottom: spacing.lg, borderColor: palette.tintSoft }}
            >
              <View style={styles.updateCardRow}>
                <ScalePressable
                  style={styles.updateCardMain}
                  pressedScale={0.98}
                  onPress={() => {
                    hapticSelection();
                    if (isApkUpdaterAvailable) {
                      setUpdateVisible(true);
                    } else if (latestUrl) {
                      Linking.openURL(latestUrl).catch(() => {});
                    } else {
                      showToast(t('检查更新失败，请稍后重试'));
                    }
                  }}
                >
                  <View style={[styles.updateBadgeIcon, { backgroundColor: palette.tintSoft }]}>
                    <MaterialCommunityIcons
                      name="cellphone-arrow-down"
                      color={palette.tint}
                      size={20}
                    />
                  </View>
                  <View style={styles.updateTextCol}>
                    <Text style={[typography.headline, { color: palette.label }]} numberOfLines={1}>
                      {latestVersion ? t('发现新版本 {v}', { v: latestVersion }) : t('有新版本')}
                    </Text>
                    <Text
                      style={[typography.footnote, { color: palette.labelSecondary, marginTop: 2 }]}
                      numberOfLines={1}
                    >
                      {t('当前为 v{v}，点击即可直接下载升级', { v: APP_VERSION })}
                    </Text>
                  </View>
                  <View style={[styles.updateCtaPill, { backgroundColor: palette.tint }]}>
                    <Text
                      style={[styles.updateCtaText, { color: palette.onTint }]}
                      numberOfLines={1}
                    >
                      {t('立即更新')}
                    </Text>
                  </View>
                </ScalePressable>
                <ScalePressable
                  onPress={() => {
                    hapticSelection();
                    setUpdateCardDismissed(true);
                  }}
                  pressedScale={0.86}
                  hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={t('关闭')}
                  style={styles.updateDismissBtn}
                >
                  <MaterialCommunityIcons name="close" size={16} color={palette.labelSecondary} />
                </ScalePressable>
              </View>
            </GlassCard>
          </FadeInView>
        ) : null}

        {!token ? (
          <FadeInView duration={220} distance={4} style={{ paddingHorizontal: spacing.md }}>
            <ScalePressable
              style={{ marginBottom: spacing.xl }}
              onPress={() => {
                hapticSelection();
                handleNav({ title: '', desc: '', route: 'LoginScreen', icon: '' });
              }}
              pressedScale={0.98}
            >
              <GlassCard
                strong
                padding={14}
                radius={20}
                style={{ borderColor: palette.tintBorder }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <View style={[styles.loginBadge, { backgroundColor: palette.tintSoft }]}>
                    <MaterialCommunityIcons name="key-variant" color={palette.tint} size={20} />
                  </View>
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={[typography.headline, { color: palette.label }]}>
                      {t('未登录口袋账号')}
                    </Text>
                    <Text
                      style={[
                        typography.footnote,
                        { color: palette.labelSecondary, marginTop: 3, lineHeight: 18 },
                      ]}
                    >
                      {t('消息、私信、翻牌需要登录；点此粘贴 token')}
                    </Text>
                  </View>
                  <MaterialCommunityIcons
                    name="chevron-right"
                    color={palette.labelSecondary}
                    size={20}
                  />
                </View>
              </GlassCard>
            </ScalePressable>
          </FadeInView>
        ) : null}

        {order.map((mod) => {
          switch (mod.key) {
            case 'live':
              return (
                <LiveModule
                  key={mod.key}
                  lives={lives}
                  livesOk={livesOk}
                  livesError={livesError}
                  onRetry={fetchLives}
                  onPressAll={openLivesAll}
                  onPressLive={openLive}
                />
              );
            case 'performances':
              return (
                <PerformancesModule
                  key={mod.key}
                  gongyanOk={gongyanOk}
                  gongyanError={gongyanError}
                  liveRooms={liveGongyanRooms}
                  gongyanInfo={mergedGongyanInfo}
                  onRetry={retryGongyan}
                  onPressAll={openGongyanAll}
                  onPressRoom={openGongyanRoom}
                />
              );
            case 'quick':
              return (
                <QuickModule
                  key={mod.key}
                  quick={quick}
                  quickCellW={quickCellW}
                  onPressItem={handleNav}
                />
              );
            case 'resume':
              return (
                <ResumeModule
                  key={mod.key}
                  currentTrack={currentTrack}
                  trackTitle={trackTitle}
                  trackArtist={trackArtist}
                  resumeLabel={resumeLabel}
                  playbackState={musicPlaybackState}
                  recentWatch={recentWatch}
                  onOpenRecentWatch={handleOpenRecentWatch}
                  onDismissRecentWatch={handleDismissRecentWatch}
                  onOpenPlayer={openMusicPlayer}
                  onOpenLibrary={openMusicLibrary}
                  onPrev={handleMusicPrev}
                  onNext={handleMusicNext}
                  onToggle={handleMusicToggle}
                  onStop={handleStopMusic}
                />
              );
            case 'tools':
              return (
                <ToolsModule
                  key={mod.key}
                  toolChips={toolChips}
                  quickCellW={quickCellW}
                  onPressItem={handleNav}
                />
              );
            default:
              return null;
          }
        })}

        <Text
          style={[
            typography.caption1,
            {
              color: palette.labelSecondary,
              textAlign: 'center',
              marginTop: spacing.xl,
              marginBottom: 24,
            },
          ]}
        >
          {t('Presented by Xenia')}
        </Text>
      </ScrollView>
      <UpdateInstaller
        visible={updateVisible}
        version={latestVersion}
        notes={releaseNotes}
        onClose={() => setUpdateVisible(false)}
      />
    </View>
  );
}
