import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PerfFlatList } from '../components/PerfFlatList';
import { AppRefreshControl } from '../components/AppRefreshControl';

import { ActivityIndicator, AppState, Platform, StyleSheet, Text, View } from 'react-native';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useIsFocused, useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { useSettingsStore, useUiStore } from '../store';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import PlayerScreen from '../player';
import { usePlayerStore } from '../player/store/playerStore';
import { FadeInView, ScalePressable } from '../components/Motion';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { SearchBar } from '../components/SearchBar';
import { GlassSegmented } from '../components/GlassSegmented';
import { Skeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';
import { BilibiliLiveRoom } from '../types';
import { RootStackParamList } from '../navigation/types';
import { externalApi } from '../api/external';
import bilibiliApi, { isBiliRoomPubliclyLive } from '../api/bilibili';
import pocketApi from '../api/pocket48';
import {
  extractOpenLiveStreams,
  fetchActiveOpenLives,
  findMatchingOpenLive,
  resolveOpenLiveDetail,
  type ActiveOpenLiveItem,
  type OpenLiveStreamOption,
} from '../services/openLiveBridge';
import OpenLiveGiftModal from '../components/OpenLiveGiftModal';
import { LiveBarrageBoard } from '../components/LiveBarrageBoard';
import { useLiveBarrage } from '../hooks/useLiveBarrage';
import { BilibiliDanmaku } from '../services/bilibiliDanmaku';
import { DanmakuOverlay } from '../components/DanmakuOverlay';
import DanmakuSettingsSheet from '../components/DanmakuSettingsSheet';
import { DanmakuItem } from '../utils/danmaku';
import { errorMessage, normalizeUrl, pickText } from '../utils/data';
import { NetworkImage } from '../components/NetworkImage';
import { setLiveImmersiveMode } from '../native/LivePlayer';
import { useDockInset } from '../hooks/useDockInset';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { useIosSwipeBackGuard } from '../hooks/useIosSwipeBackGuard';
import { hapticSelection } from '../utils/haptics';
import { getPageBackground, usePalette, radii, fontFamily } from '../theme';
import type { Palette } from '../theme/colors';
import { GlassSurface } from '../components/GlassSurface';
import { useI18n } from '../i18n';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';

type LiveSourceMode = 'bilibili' | 'pocket';

interface BilibiliLiveRouteParams {
  roomId?: string;
  roomName?: string;
  name?: string;
  title?: string;
  cover?: string;
  openLiveId?: string;
  initialSource?: LiveSourceMode;
}

type TheaterRoomItem = BilibiliLiveRoom & {
  openLiveId?: string;
  initialSource?: LiveSourceMode;
};

function StatusDot({
  live,
  palette,
  label,
}: {
  live: boolean;
  active?: boolean;
  palette: Palette;
  label: string;
}) {
  return (
    <View style={styles.statusWrap}>
      <View
        style={[
          styles.statusHalo,
          { backgroundColor: live ? `${palette.success}2E` : 'transparent' },
        ]}
      >
        <View
          style={[
            styles.statusDot,
            { backgroundColor: live ? palette.success : palette.labelTertiary },
          ]}
        />
      </View>
      <Text
        style={[styles.statusLabel, { color: live ? palette.success : palette.labelTertiary }]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
}

export default function BilibiliLiveScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<RouteProp<RootStackParamList, 'BilibiliLiveScreen'>>();
  const routeParams = (route.params || {}) as BilibiliLiveRouteParams;
  const paramRoomId = String(routeParams.roomId || '').trim();
  const paramOpenLiveId = String(routeParams.openLiveId || '').trim();
  const paramName = String(routeParams.name || routeParams.roomName || '').trim();
  const paramTitle = String(routeParams.title || '').trim();
  const paramCover = String(routeParams.cover || '').trim();
  const paramSource: LiveSourceMode =
    routeParams.initialSource === 'pocket' || (!paramRoomId && !!paramOpenLiveId)
      ? 'pocket'
      : 'bilibili';

  const isFocused = useIsFocused();
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const palette = usePalette();
  const { t } = useI18n();
  const showToast = useUiStore((s) => s.showToast);
  const bottomInset = useDockInset(24, false, 'BilibiliLiveScreen');
  const insets = useSafeAreaInsets();
  const [rooms, setRooms] = useState<BilibiliLiveRoom[]>([]);
  const [activeOpenLives, setActiveOpenLives] = useState<ActiveOpenLiveItem[]>([]);
  const [candidates, setCandidates] = useState<any[]>([]);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [qualities, setQualities] = useState<{ qn: number; label: string }[]>([]);
  const [qualityQn, setQualityQn] = useState<number | null>(null);
  const [streamTitle, setStreamTitle] = useState('');
  const [activeRoom, setActiveRoom] = useState<TheaterRoomItem | null>(null);
  const [liveStatuses, setLiveStatuses] = useState<Record<string, boolean>>({});
  const [roomInfo, setRoomInfo] = useState<Record<string, { title: string; cover: string }>>({});
  const [loading, setLoading] = useState(false);
  const [listRefreshing, setListRefreshing] = useState(false);
  const [status, setStatus] = useState('');
  const [fetchError, setFetchError] = useState('');
  const [configError, setConfigError] = useState('');

  const [streamSource, setStreamSource] = useState<LiveSourceMode>('bilibili');
  const [openLiveId, setOpenLiveId] = useState('');
  const [openLiveRoomId, setOpenLiveRoomId] = useState('');
  const [openLiveTitle, setOpenLiveTitle] = useState('');
  const [openLiveCover, setOpenLiveCover] = useState('');
  const [openLiveCrm, setOpenLiveCrm] = useState('');
  const [pocketStreams, setPocketStreams] = useState<OpenLiveStreamOption[]>([]);
  const [pocketStreamIdx, setPocketStreamIdx] = useState(0);
  const [pocketStreamUrlOverride, setPocketStreamUrlOverride] = useState('');
  const [switchingSource, setSwitchingSource] = useState(false);
  const [giftOpen, setGiftOpen] = useState(false);

  const [showDanmaku, setShowDanmaku] = useState(false);
  const playerDanmakuOn = usePlayerStore((s) => s.danmakuOn);
  const [dmItems, setDmItems] = useState<DanmakuItem[]>([]);
  const [dmTick, setDmTick] = useState(0);
  const danmakuRef = useRef<BilibiliDanmaku | null>(null);
  const dmSeq = useRef(0);
  const dmBuffer = useRef<string[]>([]);
  const dmFlushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const watchSeqRef = useRef(0);
  const [showDmSettings, setShowDmSettings] = useState(false);

  const qualityHintShown = useRef(false);
  const [qualityHint, setQualityHint] = useState('');
  const qualityHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showQualityHint = useCallback((msg: string) => {
    setQualityHint(msg);
    if (qualityHintTimer.current) clearTimeout(qualityHintTimer.current);
    qualityHintTimer.current = setTimeout(() => setQualityHint(''), 5000);
  }, []);

  const visibleCandidates =
    qualityQn == null
      ? candidates
      : candidates.filter((c) => Number(c.currentQn) === qualityQn).length
        ? candidates.filter((c) => Number(c.currentQn) === qualityQn)
        : candidates;
  const safeIndex = Math.min(candidateIndex, Math.max(0, visibleCandidates.length - 1));
  const currentCandidate = visibleCandidates[safeIndex];
  const biliStreamUrl = currentCandidate?.url || '';
  const safePocketIdx = Math.min(pocketStreamIdx, Math.max(0, pocketStreams.length - 1));
  const currentPocketStream = pocketStreams[safePocketIdx];
  const pocketStreamUrl = pocketStreamUrlOverride || currentPocketStream?.url || '';
  const streamUrl = streamSource === 'pocket' ? pocketStreamUrl : biliStreamUrl;
  const hasBiliRoom = Boolean(
    activeRoom?.roomId && !String(activeRoom.roomId).startsWith('pocket:'),
  );

  const kernelSyncSourceRef = useRef<string>('');
  useEffect(() => {
    if (!streamUrl) {
      kernelSyncSourceRef.current = '';
      return;
    }
    const modeKey = `${streamSource}|${streamUrl}`;
    if (kernelSyncSourceRef.current === modeKey) return;
    kernelSyncSourceRef.current = modeKey;
    const store = usePlayerStore.getState();
    if (streamSource === 'bilibili' && Platform.OS !== 'ios') {
      store.setForceWebOnce(true);
      store.setUseWebKernel(true);
    } else {
      store.setForceWebOnce(false);
      store.setUseWebKernel(false);
    }
  }, [streamSource, streamUrl]);

  const loadConfig = useCallback(async () => {
    void fetchActiveOpenLives()
      .then((list) => setActiveOpenLives(list))
      .catch(() => {});
    try {
      const data = await externalApi.fetchBilibiliConfig();
      setRooms(data || []);
      setConfigError('');
      setStatus(
        data?.length
          ? t('已加载 {count} 个直播间', { count: data.length })
          : t('没有加载到直播间配置'),
      );
    } catch (error) {
      setConfigError(errorMessage(error));
      setStatus(t('直播间列表加载失败：{msg}', { msg: errorMessage(error) }));
    }
  }, [t]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  useEffect(
    () => () => {
      watchSeqRef.current += 1;
      try {
        danmakuRef.current?.disconnect();
      } catch {}
      danmakuRef.current = null;
      if (dmFlushTimer.current) clearTimeout(dmFlushTimer.current);
      if (qualityHintTimer.current) clearTimeout(qualityHintTimer.current);
      dmFlushTimer.current = null;
      qualityHintTimer.current = null;
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setAppActive(state === 'active');
      if (state === 'background') {
        ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);

  const closePlayer = useCallback(() => {
    watchSeqRef.current += 1;
    kernelSyncSourceRef.current = '';
    danmakuRef.current?.disconnect();
    danmakuRef.current = null;
    if (dmFlushTimer.current) clearTimeout(dmFlushTimer.current);
    dmFlushTimer.current = null;
    dmBuffer.current = [];
    setDmItems([]);
    setDmTick(0);
    setShowDanmaku(false);
    setCandidates([]);
    setQualities([]);
    setQualityQn(null);
    setPocketStreams([]);
    setPocketStreamIdx(0);
    setPocketStreamUrlOverride('');
    setOpenLiveId('');
    setOpenLiveRoomId('');
    setOpenLiveTitle('');
    setOpenLiveCover('');
    setOpenLiveCrm('');
    setStreamSource('bilibili');
    setGiftOpen(false);
    setSwitchingSource(false);
    setActiveRoom(null);
    setFetchError('');
    setLiveImmersiveMode(false);
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});

    if (paramRoomId || paramOpenLiveId) navigation.goBack();
  }, [navigation, paramOpenLiveId, paramRoomId]);

  const streamUrlRef = useRef(streamUrl);
  streamUrlRef.current = streamUrl;
  const closePlayerRef = useRef(closePlayer);
  closePlayerRef.current = closePlayer;

  useIosSwipeBackGuard(Boolean(streamUrl));

  useFocusedBackHandler(() => {
    if (!streamUrlRef.current) return false;
    closePlayerRef.current();
    return true;
  });

  const handleMiniPlayer = useCallback(() => {
    if (!streamUrl) return;
    const isPocket = streamSource === 'pocket';
    const roomId = isPocket
      ? ''
      : String(
          activeRoom?.roomId ||
            paramRoomId ||
            currentCandidate?.realRoomId ||
            streamUrl.match(/\/(\d+)/)?.[1] ||
            '',
        );
    const roomName = String(activeRoom?.name || paramName || streamTitle || openLiveTitle || '');
    const title = isPocket
      ? openLiveTitle || streamTitle || t('口袋公演')
      : streamTitle || t('B站直播');
    useMiniPlayerStore.getState().open({
      url: streamUrl,
      title,
      cover: isPocket ? openLiveCover : '',
      isLive: true,
      position: 0,
      ...(isPocket || Platform.OS === 'ios'
        ? {}
        : {
            web: {
              headers: bilibiliApi.headers(
                currentCandidate?.realRoomId || streamUrl.match(/\/(\d+)/)?.[1] || '',
              ),
              volumeBoost: 1.8,
            },
          }),
      backTo: {
        screen: roomId ? 'BilibiliLiveScreen' : 'Media',
        biliRoomId: roomId || undefined,
        biliRoomName: roomName || undefined,
        mode: 'live',
        playUrl: streamUrl,
        playTitle: title,
        playCover: isPocket ? openLiveCover : '',
      },
    });
    closePlayer();
  }, [
    activeRoom?.name,
    activeRoom?.roomId,
    closePlayer,
    currentCandidate?.realRoomId,
    openLiveCover,
    openLiveTitle,
    paramName,
    paramRoomId,
    streamSource,
    streamTitle,
    streamUrl,
    t,
  ]);

  const refreshingRef = useRef(false);
  const checkStatuses = useCallback(
    async (silent = false) => {
      if (refreshingRef.current) return;
      refreshingRef.current = true;
      if (!silent) {
        setListRefreshing(true);
        setStatus(t('正在刷新开播状态...'));
      }
      try {
        const pocketPromise = fetchActiveOpenLives(true).catch(() => null);
        const next: Record<string, boolean> = {};
        if (rooms.length) {
          const infoMap: Record<string, { title: string; cover: string }> = {};
          const batchMap = await bilibiliApi
            .getRoomsBaseInfo(rooms.map((r) => r.roomId))
            .catch(() => null);
          if (batchMap && Object.keys(batchMap).length > 0) {
            for (const room of rooms) {
              const hit = batchMap[room.roomId];
              next[room.roomId] = !!hit?.live;
              if (hit && (hit.title || hit.cover)) {
                infoMap[room.roomId] = {
                  title: hit.title,
                  cover: normalizeUrl(hit.cover),
                };
              }
            }
            setLiveStatuses(next);
            if (Object.keys(infoMap).length) setRoomInfo(infoMap);
          } else {
            const CONCURRENCY = 2;
            let cursor = 0;
            const workers = Array.from(
              { length: Math.min(CONCURRENCY, rooms.length) },
              async () => {
                while (cursor < rooms.length) {
                  const room = rooms[cursor++];
                  try {
                    const init = await bilibiliApi.getRoomInit(room.roomId);
                    next[room.roomId] = isBiliRoomPubliclyLive(init.data);
                  } catch {
                    next[room.roomId] = false;
                  }
                }
              },
            );
            await Promise.all(workers);
            setLiveStatuses(next);

            const liveIds = rooms.filter((room) => next[room.roomId]).map((room) => room.roomId);
            if (liveIds.length) {
              const infoResults = await Promise.allSettled(
                liveIds.map((id) => bilibiliApi.getRoomInfo(id)),
              );
              infoResults.forEach((r, index) => {
                if (r.status === 'fulfilled' && r.value) {
                  const d = r.value;
                  infoMap[liveIds[index]] = {
                    title: String(d.title || ''),
                    cover: normalizeUrl(String(d.cover || d.user_cover || '')),
                  };
                }
              });
              setRoomInfo(infoMap);
            }
          }
        }
        const pocketList = await pocketPromise;
        if (Array.isArray(pocketList)) {
          setActiveOpenLives(pocketList);
        }
        if (!silent) setStatus(t('状态刷新完成'));
      } catch {
        if (!silent) setStatus(t('加载失败'));
      } finally {
        setListRefreshing(false);
        refreshingRef.current = false;
      }
    },
    [rooms, t],
  );

  const didAutoCheck = useRef(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'live'>('all');

  const { mergedRooms, pocketByRoomId } = useMemo(() => {
    const liveOpenLives = activeOpenLives.filter((ol) => Number(ol?.status) === 2);
    const usedOpenIds = new Set<string>();
    const map: Record<string, ActiveOpenLiveItem> = {};
    const list: TheaterRoomItem[] = rooms.map((room) => {
      const nameUpper = String(room.name || '')
        .trim()
        .toUpperCase();
      const matched = nameUpper
        ? liveOpenLives.find(
            (ol) =>
              !usedOpenIds.has(ol.liveId) &&
              (ol.groupTag.toUpperCase() === nameUpper ||
                ol.teamNames.some((n) => n.toUpperCase().includes(nameUpper)) ||
                ol.title.toUpperCase().includes(nameUpper)),
          )
        : undefined;
      if (matched) {
        usedOpenIds.add(matched.liveId);
        map[room.roomId] = matched;
      }
      return {
        ...room,
        ...(matched ? { openLiveId: matched.liveId } : {}),
        initialSource: liveStatuses[room.roomId] ? 'bilibili' : matched ? 'pocket' : 'bilibili',
      };
    });

    for (const ol of liveOpenLives) {
      if (usedOpenIds.has(ol.liveId)) continue;
      const syntheticId = `pocket:${ol.liveId}`;
      map[syntheticId] = ol;
      list.unshift({
        roomId: syntheticId,
        name: ol.groupTag || ol.teamNames[0] || t('口袋公演'),
        isLive: true,
        openLiveId: ol.liveId,
        initialSource: 'pocket',
      });
    }

    return { mergedRooms: list, pocketByRoomId: map };
  }, [activeOpenLives, liveStatuses, rooms, t]);

  const filteredRooms = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const liveList: TheaterRoomItem[] = [];
    const offlineList: TheaterRoomItem[] = [];
    for (const room of mergedRooms) {
      const biliLive = !!liveStatuses[room.roomId];
      const pocketItem = pocketByRoomId[room.roomId];
      const anyLive = biliLive || !!pocketItem;
      if (statusFilter === 'live' && !anyLive) continue;
      if (q) {
        const info = roomInfo[room.roomId];
        const hay =
          `${room.name || ''} ${room.roomId || ''} ${info?.title || ''} ${pocketItem?.title || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (anyLive) liveList.push(room);
      else offlineList.push(room);
    }
    return [...liveList, ...offlineList];
  }, [mergedRooms, pocketByRoomId, statusFilter, liveStatuses, searchQuery, roomInfo]);
  useEffect(() => {
    if (rooms.length && !didAutoCheck.current) {
      didAutoCheck.current = true;
      checkStatuses(true);
    }
  }, [rooms, checkStatuses]);

  useEffect(() => {
    if (!isFocused || streamUrl || !rooms.length) return;

    let id: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (!id)
        id = setInterval(() => {
          checkStatuses(true);
        }, 30000);
    };
    const stop = () => {
      if (id) {
        clearInterval(id);
        id = null;
      }
    };
    if (AppState.currentState === 'active') start();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        checkStatuses(true);
        start();
      } else {
        stop();
      }
    });
    return () => {
      sub.remove();
      stop();
    };
  }, [rooms, streamUrl, checkStatuses, isFocused]);

  const resolvePocketStreamUrl = useCallback(
    async (liveId: string, option: OpenLiveStreamOption): Promise<string> => {
      const needsProtocolUpgrade = Platform.OS === 'ios' && !option.isHls;
      if (!option.vipShow && option.url && !needsProtocolUpgrade) return option.url;
      const protocol: 'HLS' | 'FLV' = Platform.OS === 'ios' ? 'HLS' : 'FLV';
      const streamRes = await pocketApi.getOpenLiveStream(liveId, option.streamType, protocol);
      const rawStringUrl =
        typeof streamRes?.content === 'string'
          ? normalizeUrl(streamRes.content)
          : typeof streamRes?.data === 'string'
            ? normalizeUrl(streamRes.data)
            : '';
      if (rawStringUrl) return rawStringUrl;
      const parsed = extractOpenLiveStreams(streamRes);
      const direct = normalizeUrl(
        pickText(streamRes?.content || streamRes?.data || streamRes, [
          'streamPath',
          'playStreamPath',
          'url',
          'playUrl',
        ]),
      );
      return parsed[0]?.url || direct || option.url || '';
    },
    [],
  );

  const loadPocketOpenLive = useCallback(
    async (olId: string) => {
      const detail = await resolveOpenLiveDetail(olId);
      if (detail.status && detail.status !== 2) {
        throw new Error(t('当前暂无对应的口袋48公演流'));
      }
      const streams = detail.playStreams;
      if (!streams.length) {
        throw new Error(t('没有解析到可播放的口袋直播流'));
      }
      // Prefer free non-VIP streams first; only try VIP streams if no free stream resolves.
      const orderedIndices = [
        ...streams.map((s, idx) => ({ s, idx })).filter((x) => !x.s.vipShow),
        ...streams.map((s, idx) => ({ s, idx })).filter((x) => x.s.vipShow),
      ].map((x) => x.idx);

      let firstUrl = '';
      let selectedIdx = 0;
      let lastErr: unknown = null;
      for (const idx of orderedIndices) {
        try {
          const resolved = await resolvePocketStreamUrl(olId, streams[idx]);
          if (resolved) {
            firstUrl = resolved;
            selectedIdx = idx;
            break;
          }
        } catch (err) {
          lastErr = err;
        }
      }
      if (!firstUrl) {
        throw lastErr instanceof Error ? lastErr : new Error(t('没有解析到可播放的口袋直播流'));
      }
      return {
        detail,
        streams,
        firstUrl,
        selectedIdx,
      };
    },
    [resolvePocketStreamUrl, t],
  );

  const loadBilibiliStream = useCallback(
    async (room: TheaterRoomItem, watchSeq: number) => {
      const info = await bilibiliApi.resolveLive(room.roomId);
      if (watchSeq !== watchSeqRef.current) return null;
      if (!info.streamUrl && !info.streamCandidates?.length) {
        throw new Error(t('没有解析到可播放的直播流'));
      }
      const list = info.streamCandidates?.length
        ? info.streamCandidates
        : [{ url: info.streamUrl }];
      setStreamTitle(info.title || room.name || t('B站直播'));
      setCandidates(list);

      const qs = info.qualities || [];
      setQualities(qs);
      setQualityQn(qs.length ? qs[0].qn : null);

      if (
        !qualityHintShown.current &&
        !useSettingsStore.getState().settings.bilibiliCookie &&
        qs.length &&
        qs[0].qn < 400
      ) {
        qualityHintShown.current = true;
        showQualityHint(
          t('未登录B站，当前最高{label}；登录后自动解锁原画/蓝光', { label: qs[0].label }),
        );
      }

      const dm = new BilibiliDanmaku();
      danmakuRef.current = dm;
      dm.connect(String(info.realRoomId || room.roomId), {
        onMessage: (text) => {
          dmBuffer.current.push(text);
          if (dmFlushTimer.current) return;
          dmFlushTimer.current = setTimeout(() => {
            dmFlushTimer.current = null;
            const batch = dmBuffer.current.splice(0, 24);
            if (!batch.length) return;
            dmSeq.current += batch.length;
            const tick = dmSeq.current * 0.12;
            setDmTick(tick);
            setDmItems((prev) => {
              const next = [...prev, ...batch.map((text) => ({ time: tick, text }))];
              return next.length > 300 ? next.slice(-300) : next;
            });
            setShowDanmaku(true);
          }, 300);
        },
      });
      return info;
    },
    [showQualityHint, t],
  );

  const startWatch = useCallback(
    async (
      room: TheaterRoomItem,
      opts?: { openLiveId?: string; source?: LiveSourceMode; title?: string; cover?: string },
    ) => {
      const watchSeq = watchSeqRef.current + 1;
      watchSeqRef.current = watchSeq;
      kernelSyncSourceRef.current = '';
      const rawRoomId = String(room.roomId || '').trim();
      const isPocketSynthetic = !rawRoomId || rawRoomId.startsWith('pocket:');
      const targetOpenId = String(
        opts?.openLiveId ||
          room.openLiveId ||
          (isPocketSynthetic ? rawRoomId.replace(/^pocket:/, '') : ''),
      ).trim();
      const targetSource: LiveSourceMode =
        opts?.source ||
        room.initialSource ||
        (isPocketSynthetic && targetOpenId ? 'pocket' : 'bilibili');

      setLoading(true);
      setStatus(t('正在获取直播流：{name}', { name: room.name || rawRoomId || targetOpenId }));
      setCandidates([]);
      setCandidateIndex(0);
      setQualities([]);
      setQualityQn(null);
      setPocketStreams([]);
      setPocketStreamIdx(0);
      setPocketStreamUrlOverride('');
      setStreamSource(targetSource);
      setOpenLiveId(targetOpenId);
      setOpenLiveRoomId('');
      setOpenLiveTitle(opts?.title || '');
      setOpenLiveCover(opts?.cover || '');
      setOpenLiveCrm('');
      setStreamTitle(opts?.title || room.name || '');
      setActiveRoom(room);
      setFetchError('');
      setGiftOpen(false);
      danmakuRef.current?.disconnect();
      danmakuRef.current = null;
      if (dmFlushTimer.current) clearTimeout(dmFlushTimer.current);
      dmFlushTimer.current = null;
      dmBuffer.current = [];
      setDmItems([]);
      setDmTick(0);
      setShowDanmaku(false);

      try {
        if (targetSource === 'pocket') {
          let olId = targetOpenId;
          if (!olId) {
            const matched = await findMatchingOpenLive(room.name || '');
            if (watchSeq !== watchSeqRef.current) return;
            if (matched) olId = matched.liveId;
          }
          if (!olId) {
            throw new Error(t('当前暂无对应的口袋48公演流'));
          }
          setOpenLiveId(olId);
          const loaded = await loadPocketOpenLive(olId);
          if (watchSeq !== watchSeqRef.current) return;
          const store = usePlayerStore.getState();
          store.setForceWebOnce(false);
          store.setUseWebKernel(false);
          setOpenLiveTitle(loaded.detail.title || opts?.title || room.name || t('口袋公演'));
          setOpenLiveCover(loaded.detail.cover || opts?.cover || '');
          setOpenLiveCrm(loaded.detail.crm || '');
          setOpenLiveRoomId(loaded.detail.roomId || '');
          setPocketStreams(loaded.streams);
          setPocketStreamIdx(loaded.selectedIdx);
          setPocketStreamUrlOverride(loaded.firstUrl);
          setStatus('');
        } else {
          const store = usePlayerStore.getState();
          const useWebForBili = Platform.OS !== 'ios';
          store.setForceWebOnce(useWebForBili);
          store.setUseWebKernel(useWebForBili);
          await loadBilibiliStream(room, watchSeq);
          if (watchSeq !== watchSeqRef.current) return;
          setStatus('');

          // Discover/preload Pocket48 openLive metadata in the background so gifting & source switching work immediately.
          void (async () => {
            try {
              const olId =
                targetOpenId ||
                (await findMatchingOpenLive(room.name || '').then((m) => m?.liveId || ''));
              if (!olId || watchSeq !== watchSeqRef.current) return;
              const detail = await resolveOpenLiveDetail(olId).catch(() => null);
              if (
                !detail ||
                (detail.status && detail.status !== 2) ||
                watchSeq !== watchSeqRef.current
              ) {
                return;
              }
              setOpenLiveId(olId);
              if (detail.roomId) setOpenLiveRoomId(detail.roomId);
              if (detail.title) setOpenLiveTitle(detail.title);
              if (detail.cover) setOpenLiveCover(detail.cover);
              if (detail.crm) setOpenLiveCrm(detail.crm);
              if (detail.playStreams.length) setPocketStreams(detail.playStreams);
            } catch {}
          })();
        }
      } catch (error) {
        if (watchSeq !== watchSeqRef.current) return;
        setFetchError(errorMessage(error));
        setStatus(t('获取直播流失败：{msg}', { msg: errorMessage(error) }));
      } finally {
        if (watchSeq === watchSeqRef.current) setLoading(false);
      }
    },
    [loadBilibiliStream, loadPocketOpenLive, t],
  );

  const lastRouteWatchRef = useRef('');
  useEffect(() => {
    if (!paramRoomId && !paramOpenLiveId) return;
    const key = `${paramRoomId}|${paramOpenLiveId}|${paramName}|${paramSource}`;
    if (lastRouteWatchRef.current === key) return;
    lastRouteWatchRef.current = key;
    void startWatch(
      {
        roomId: paramRoomId || (paramOpenLiveId ? `pocket:${paramOpenLiveId}` : ''),
        name: paramName,
        isLive: true,
        openLiveId: paramOpenLiveId || undefined,
        initialSource: paramSource,
      },
      {
        openLiveId: paramOpenLiveId || undefined,
        source: paramSource,
        title: paramTitle || undefined,
        cover: paramCover || undefined,
      },
    );
  }, [paramCover, paramName, paramOpenLiveId, paramRoomId, paramSource, paramTitle, startWatch]);

  const switchToSource = useCallback(
    async (nextSource: LiveSourceMode) => {
      if (nextSource === streamSource || switchingSource) return;
      const watchSeq = watchSeqRef.current;
      setSwitchingSource(true);
      try {
        if (nextSource === 'pocket') {
          let olId = openLiveId;
          if (!olId) {
            const matched = await findMatchingOpenLive(activeRoom?.name || paramName || '');
            if (watchSeq !== watchSeqRef.current) return;
            olId = matched?.liveId || '';
          }
          if (!olId) {
            showToast(t('当前暂无对应的口袋48公演流'));
            return;
          }
          const loaded = await loadPocketOpenLive(olId);
          if (watchSeq !== watchSeqRef.current) return;
          const store = usePlayerStore.getState();
          store.setForceWebOnce(false);
          store.setUseWebKernel(false);
          danmakuRef.current?.disconnect();
          danmakuRef.current = null;
          if (dmFlushTimer.current) clearTimeout(dmFlushTimer.current);
          dmFlushTimer.current = null;
          dmBuffer.current = [];
          setDmItems([]);
          setDmTick(0);
          setShowDanmaku(false);
          setCandidates([]);
          setQualities([]);
          setQualityQn(null);
          setOpenLiveId(olId);
          setOpenLiveRoomId(loaded.detail.roomId || '');
          setOpenLiveTitle(loaded.detail.title || openLiveTitle || streamTitle);
          setOpenLiveCover(loaded.detail.cover || openLiveCover);
          setOpenLiveCrm(loaded.detail.crm || '');
          setPocketStreams(loaded.streams);
          setPocketStreamIdx(loaded.selectedIdx);
          setPocketStreamUrlOverride(loaded.firstUrl);
          setStreamSource('pocket');
          showToast(t('已切换至口袋48流'));
        } else {
          if (!activeRoom || !hasBiliRoom) {
            showToast(t('当前暂无对应的B站直播间'));
            return;
          }
          const store = usePlayerStore.getState();
          const useWebForBili = Platform.OS !== 'ios';
          store.setForceWebOnce(useWebForBili);
          store.setUseWebKernel(useWebForBili);
          await loadBilibiliStream(activeRoom, watchSeq);
          if (watchSeq !== watchSeqRef.current) return;
          setPocketStreamUrlOverride('');
          setStreamSource('bilibili');
          showToast(t('已切换至B站流'));
        }
      } catch (err) {
        showToast(t('切换直播流失败：{msg}', { msg: errorMessage(err) }));
      } finally {
        setSwitchingSource(false);
      }
    },
    [
      activeRoom,
      hasBiliRoom,
      loadBilibiliStream,
      loadPocketOpenLive,
      openLiveCover,
      openLiveId,
      openLiveTitle,
      paramName,
      showToast,
      streamSource,
      streamTitle,
      switchingSource,
      t,
    ],
  );

  const pickPocketStream = useCallback(
    async (idx: number) => {
      const option = pocketStreams[idx];
      if (!option || !openLiveId) return;
      try {
        const nextUrl = await resolvePocketStreamUrl(openLiveId, option);
        if (!nextUrl) {
          showToast(t('该线路暂无可用播放地址'));
          return;
        }
        setPocketStreamIdx(idx);
        const needsProtocolUpgrade = Platform.OS === 'ios' && !option.isHls;
        setPocketStreamUrlOverride(
          option.vipShow || !option.url || needsProtocolUpgrade ? nextUrl : '',
        );
        showToast(t('已切换线路：{name}', { name: option.name }));
      } catch (err) {
        const msg = errorMessage(err);
        if (/非\s*VIP|VIP/i.test(msg)) {
          showToast(t('该清晰度需要口袋48 VIP'));
        } else {
          showToast(t('切换线路失败：{msg}', { msg }));
        }
      }
    },
    [openLiveId, pocketStreams, resolvePocketStreamUrl, showToast, t],
  );

  const pickQuality = useCallback(
    (qn: number) => {
      if (qualityQn === qn) return;
      setQualityQn(qn);
      setCandidateIndex(0);
    },
    [qualityQn],
  );

  const handleRetryPlayer = useCallback(() => {
    if (streamSource === 'pocket' && openLiveId) {
      const watchSeq = watchSeqRef.current;
      void (async () => {
        try {
          const loaded = await loadPocketOpenLive(openLiveId);
          if (watchSeq !== watchSeqRef.current) return;
          if (loaded.detail.roomId) setOpenLiveRoomId(loaded.detail.roomId);
          setPocketStreams(loaded.streams);
          setPocketStreamIdx(loaded.selectedIdx);
          setPocketStreamUrlOverride(loaded.firstUrl);
          usePlayerStore.getState().clearError();
          usePlayerStore.getState().requestKernelRebuild();
        } catch (err) {
          if (watchSeq !== watchSeqRef.current) return;
          showToast(errorMessage(err));
          usePlayerStore.getState().requestKernelRebuild();
        }
      })();
      return;
    }
    usePlayerStore.getState().requestKernelRebuild();
  }, [loadPocketOpenLive, openLiveId, showToast, streamSource]);

  const openLiveBarrage = useLiveBarrage({
    liveId: openLiveId,
    roomId: openLiveRoomId,
    enabled: Boolean(streamUrl && streamSource === 'pocket' && openLiveId),
    module: 'public',
  });

  const pocketComments = useMemo(
    () =>
      openLiveBarrage.items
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
        })),
    [openLiveBarrage.items],
  );

  const activeTitle =
    streamSource === 'pocket'
      ? openLiveTitle || streamTitle || t('口袋公演')
      : streamTitle || openLiveTitle || t('B站直播');

  const activeUrls = useMemo(() => {
    if (streamSource === 'pocket') {
      return Array.from(new Set([streamUrl, ...pocketStreams.map((s) => s.url)].filter(Boolean)));
    }
    return visibleCandidates.map((c) => c.url);
  }, [pocketStreams, streamSource, streamUrl, visibleCandidates]);

  const playerExtraActions = useMemo(() => {
    const actions: Array<{
      key: string;
      icon: string;
      label: string;
      active?: boolean;
      onPress: () => void;
    }> = [
      {
        key: 'pip',
        icon: 'picture-in-picture-bottom-right-outline',
        label: t('小窗'),
        onPress: handleMiniPlayer,
      },
    ];

    if (streamSource === 'bilibili' && openLiveId) {
      actions.push({
        key: 'switch-source',
        icon: 'swap-horizontal',
        label: t('切换口袋48流'),
        onPress: () => {
          void switchToSource('pocket');
        },
      });
    } else if (streamSource === 'pocket' && hasBiliRoom) {
      actions.push({
        key: 'switch-source',
        icon: 'swap-horizontal',
        label: t('切换B站流'),
        onPress: () => {
          void switchToSource('bilibili');
        },
      });
    }

    if (openLiveId) {
      actions.push({
        key: 'gift',
        icon: 'gift-outline',
        label: t('送礼'),
        onPress: () => setGiftOpen(true),
      });
    }

    if (streamSource === 'bilibili') {
      if (qualities.length > 1) {
        qualities.forEach((q) => {
          actions.push({
            key: `qn-${q.qn}`,
            icon: 'high-definition-box',
            label: q.label,
            active: qualityQn === q.qn,
            onPress: () => pickQuality(q.qn),
          });
        });
      }
      actions.push({
        key: 'dmsettings',
        icon: 'cog-outline',
        label: t('弹幕设置'),
        onPress: () => setShowDmSettings(true),
      });
      if (safeIndex + 1 < visibleCandidates.length) {
        actions.push({
          key: 'next',
          icon: 'playlist-check',
          label: t('下一线路'),
          onPress: () =>
            setCandidateIndex((prev) => Math.min(prev + 1, visibleCandidates.length - 1)),
        });
      }
    } else if (pocketStreams.length > 1) {
      pocketStreams.forEach((s, idx) => {
        actions.push({
          key: `pocket-stream-${idx}-${s.streamType}`,
          icon: s.vipShow ? 'crown-outline' : 'high-definition-box',
          label: s.vipShow ? `${s.name} (VIP)` : s.name,
          active: safePocketIdx === idx,
          onPress: () => {
            void pickPocketStream(idx);
          },
        });
      });
    }

    return actions;
  }, [
    handleMiniPlayer,
    hasBiliRoom,
    openLiveId,
    pickPocketStream,
    pickQuality,
    pocketStreams,
    qualities,
    qualityQn,
    safeIndex,
    safePocketIdx,
    streamSource,
    switchToSource,
    t,
    visibleCandidates.length,
  ]);

  const roomKeyExtractor = useCallback(
    (item: BilibiliLiveRoom, index: number) => item.roomId || String(index),
    [],
  );

  const renderRoomItem = useCallback(
    ({ item }: { item: BilibiliLiveRoom }) => {
      const biliLive = !!liveStatuses[item.roomId];
      const pocketItem = pocketByRoomId[item.roomId];
      const live = biliLive || !!pocketItem;
      const info = roomInfo[item.roomId];
      const coverUri = info?.cover || pocketItem?.cover || '';
      const roomLabel =
        info?.title || pocketItem?.title || item.name || t('房间号：{id}', { id: item.roomId });
      const isSyntheticPocket = String(item.roomId || '').startsWith('pocket:');
      return (
        <ScalePressable
          activeOpacity={0.85}
          pressedScale={0.97}
          disabled={loading}
          onPress={() => {
            if (loading) return;
            hapticSelection();
            void startWatch(item, {
              openLiveId: pocketItem?.liveId,
              source: biliLive ? 'bilibili' : pocketItem ? 'pocket' : 'bilibili',
              title: pocketItem?.title || info?.title || item.name,
              cover: coverUri,
            });
          }}
          accessibilityRole="button"
          accessibilityLabel={roomLabel}
        >
          <GlassSurface
            radius={radii.lg}
            role="card"
            frostedOnly
            style={[
              styles.roomItem,
              { backgroundColor: 'transparent', borderColor: palette.innerStroke },
            ]}
          >
            <View
              style={[
                styles.roomIcon,
                { backgroundColor: live ? palette.tintSoft : palette.fill2 },
              ]}
            >
              {coverUri ? (
                <NetworkImage
                  source={{ uri: coverUri }}
                  style={StyleSheet.absoluteFill}
                  resizeMode="cover"
                  thumbnail={180}
                />
              ) : (
                <MaterialCommunityIcons
                  name="television-classic"
                  size={22}
                  color={live ? palette.tint : palette.labelSecondary}
                />
              )}
            </View>
            <View style={styles.roomInfo}>
              <Text style={[styles.roomName, { color: palette.label }]} numberOfLines={2}>
                {roomLabel}
              </Text>
              <Text style={[styles.roomId, { color: palette.labelSecondary }]} numberOfLines={1}>
                {item.name || ''}
                {item.name && !isSyntheticPocket ? ' · ' : ''}
                {isSyntheticPocket ? t('口袋48公演') : t('房间号：{id}', { id: item.roomId })}
                {pocketItem && !isSyntheticPocket ? ` · ${t('口袋48')}` : ''}
              </Text>
            </View>
            <StatusDot
              live={live}
              active={isFocused && appActive}
              palette={palette}
              label={live ? t('直播中') : t('未开播')}
            />
          </GlassSurface>
        </ScalePressable>
      );
    },
    [appActive, isFocused, liveStatuses, loading, palette, pocketByRoomId, roomInfo, startWatch, t],
  );

  if ((paramRoomId || paramOpenLiveId) && !streamUrl && !fetchError) {
    return (
      <View style={styles.playerPage}>
        <ScalePressable
          onPress={closePlayer}
          pressedScale={0.92}
          activeOpacity={0.82}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel={t('返回')}
          style={[
            styles.startingBackBtn,
            { top: Math.max(insets.top + 10, 18), left: Math.max(insets.left + 12, 14) },
          ]}
        >
          <MaterialCommunityIcons name="arrow-left" size={22} color="#FFFFFF" />
        </ScalePressable>
        <View style={styles.startingWrap}>
          <ActivityIndicator color="#FFFFFF" size="large" />
          <Text style={styles.startingText}>{t('正在进入直播间…')}</Text>
        </View>
      </View>
    );
  }

  if (streamUrl) {
    return (
      <View style={styles.playerPage}>
        <PlayerScreen
          key={streamSource}
          source={{
            kind: 'live',
            url: streamUrl,
            urls: activeUrls,
            ...(streamSource === 'bilibili'
              ? {
                  headers: bilibiliApi.headers(
                    currentCandidate?.realRoomId || activeRoom?.roomId || paramRoomId,
                  ),
                }
              : {}),
            volume: 1,
            volumeBoost: 1.8,
          }}
          meta={{ title: activeTitle }}
          pocket={
            streamSource === 'pocket'
              ? {
                  name: openLiveTitle || activeTitle,
                  avatar: openLiveCover || undefined,
                  liveId: openLiveId || undefined,
                  audience: openLiveBarrage.liveInfo.audience,
                  comments: pocketComments,
                }
              : undefined
          }
          barrageInput={
            streamSource === 'pocket' && openLiveId ? (
              <LiveBarrageBoard
                source={openLiveBarrage}
                liveId={openLiveId}
                module="public"
                variant="pocket"
                inputOnly
              />
            ) : undefined
          }
          features={{ kernelSwitch: true, danmaku: true }}
          extraActions={playerExtraActions}
          onRetry={handleRetryPlayer}
          onClose={closePlayer}
          persistent
        >
          {streamSource === 'bilibili' ? (
            <DanmakuOverlay
              danmaku={dmItems}
              currentTime={dmTick}
              visible={playerDanmakuOn && showDanmaku && !!streamUrl}
              live
            />
          ) : null}
        </PlayerScreen>

        {qualityHint ? (
          <View
            nativeID="yaya.pip.overlay"
            collapsable={false}
            style={styles.qualityHintWrap}
            pointerEvents="none"
          >
            <View style={styles.qualityHintPill}>
              <MaterialCommunityIcons name="account-key-outline" size={13} color="#ffd9e2" />
              <Text style={styles.qualityHintText} numberOfLines={2}>
                {qualityHint}
              </Text>
            </View>
          </View>
        ) : null}

        <DanmakuSettingsSheet visible={showDmSettings} onClose={() => setShowDmSettings(false)} />
        <OpenLiveGiftModal
          visible={giftOpen}
          liveId={openLiveId}
          crm={openLiveCrm}
          title={openLiveTitle || activeTitle}
          onClose={() => setGiftOpen(false)}
        />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader
        title={t('B站直播')}
        right={
          <HeaderAction
            label={t('刷新状态')}
            loading={listRefreshing}
            onPress={() => {
              hapticSelection();
              void checkStatuses(false);
            }}
          />
        }
      />
      <View style={styles.filterControls}>
        <SearchBar value={searchQuery} onChangeText={setSearchQuery} placeholder={t('搜索')} />
        <GlassSegmented
          role="chip"
          height={32}
          frostedOnly
          options={[
            { key: 'all', label: t('全部') },
            { key: 'live', label: t('直播中') },
          ]}
          value={statusFilter}
          onChange={(k) => {
            hapticSelection();
            setStatusFilter(k === 'live' ? 'live' : 'all');
          }}
        />
      </View>
      {loading && rooms.length > 0 ? (
        <View
          style={[
            styles.resolvingBanner,
            {
              backgroundColor: palette.surfaceGlassStrong,
              borderColor: palette.innerStroke,
            },
          ]}
        >
          <ActivityIndicator size="small" color={palette.tint} />
          <Text style={[styles.resolvingBannerText, { color: palette.label }]} numberOfLines={1}>
            {status || t('正在进入直播间…')}
          </Text>
        </View>
      ) : status && !loading && !listRefreshing ? (
        <Text
          style={[
            styles.status,
            {
              color: palette.labelSecondary,
              backgroundColor: palette.surfaceGlassStrong,
              borderColor: palette.innerStroke,
            },
          ]}
        >
          {status}
        </Text>
      ) : null}
      {fetchError ? (
        <ScalePressable
          pressedScale={0.96}
          activeOpacity={0.7}
          style={[styles.retryBtn, { backgroundColor: palette.tint }]}
          onPress={() => {
            if (!activeRoom) return;
            hapticSelection();
            void startWatch(activeRoom);
          }}
          accessibilityRole="button"
          accessibilityLabel={t('重试获取直播流')}
        >
          <Text style={[styles.retryBtnText, { color: palette.onTint }]}>
            {t('重试获取直播流')}
          </Text>
        </ScalePressable>
      ) : null}
      {loading && rooms.length === 0 ? (
        <FadeInView style={styles.skeletonList}>
          {[0, 1, 2, 3].map((idx) => (
            <GlassSurface
              key={idx}
              radius={radii.lg}
              role="card"
              frostedOnly
              style={styles.roomItem}
            >
              <Skeleton width={56} height={56} radius={14} style={{ marginRight: 12 }} />
              <View style={{ flex: 1, gap: 8 }}>
                <Skeleton width="66%" height={15} radius={7} />
                <Skeleton width="42%" height={11} radius={6} />
              </View>
            </GlassSurface>
          ))}
        </FadeInView>
      ) : (
        <PerfFlatList
          data={filteredRooms}
          keyExtractor={roomKeyExtractor}
          extraData={loading}
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.list, { paddingBottom: bottomInset }]}
          refreshControl={
            <AppRefreshControl refreshing={listRefreshing} onRefresh={() => checkStatuses(false)} />
          }
          renderItem={renderRoomItem}
          ListEmptyComponent={
            <FadeInView>
              {configError ? (
                <ErrorState title={t('加载失败')} hint={configError} onAction={loadConfig} />
              ) : (
                <EmptyState
                  icon="broadcast"
                  title={t('暂无直播间')}
                  hint={t('下拉刷新或稍后再来看看')}
                />
              )}
            </FadeInView>
          }
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  status: {
    marginHorizontal: 14,
    marginTop: 4,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    fontSize: 12,
    fontFamily: fontFamily.system,
    textAlign: 'center',
  },
  retryBtn: {
    alignSelf: 'center',
    marginTop: -4,
    marginBottom: 8,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  retryBtnText: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '800' },
  playerPage: { flex: 1, backgroundColor: '#000' },
  startingBackBtn: {
    position: 'absolute',
    zIndex: 32,
    width: 40,
    height: 40,
    borderRadius: 20,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  startingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 },
  startingText: { color: 'rgba(255,255,255,0.75)', fontSize: 13, fontWeight: '600' },
  resolvingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginHorizontal: 14,
    marginTop: 4,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  resolvingBannerText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    flexShrink: 1,
  },
  qualityHintWrap: {
    position: 'absolute',
    top: 96,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 40,
    pointerEvents: 'none',
  },
  qualityHintPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(20,20,22,0.88)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,143,168,0.35)',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
    maxWidth: '86%',
  },
  qualityHintText: {
    color: '#ffd9e2',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    flexShrink: 1,
  },
  filterControls: {
    paddingHorizontal: 16,
    gap: 8,
    marginBottom: 8,
  },
  skeletonList: {
    paddingHorizontal: 16,
    gap: 8,
  },
  roomItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    marginVertical: 4,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  roomIcon: {
    width: 56,
    height: 56,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
    overflow: 'hidden',
  },
  roomInfo: { flex: 1, minWidth: 0 },
  roomName: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700', lineHeight: 20 },
  roomId: { fontSize: 11.5, marginTop: 4 },
  statusWrap: { alignItems: 'flex-end', gap: 4, marginLeft: 8, minWidth: 44 },
  statusHalo: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusDot: { width: 8, height: 8, borderRadius: 4, borderCurve: 'continuous' },
  statusLabel: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '700' },
  list: { paddingHorizontal: 16, paddingTop: 2 },
});
