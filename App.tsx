import React, { useRef, useEffect, useState, useMemo } from 'react';
import {
  View,
  Text,
  Modal,
  Image,
  ScrollView,
  Linking,
  StyleSheet,
  Animated,
  Easing,
  AppState,
  Appearance,
  DeviceEventEmitter,
  NativeModules,
  Platform,
  Pressable,
  ToastAndroid,
} from 'react-native';
import Reanimated, {
  cancelAnimation,
  Easing as REasing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { APP_VERSION, NOTICE_FALLBACK_URL, NOTICE_URL, USER_AGENT } from './src/constants';
import {
  AnnouncementModalData,
  evaluateAnnouncement,
  readNoticeDeviceId,
  normalizeAnnouncementModal,
} from './src/utils/announcement';
import * as ScreenOrientation from 'expo-screen-orientation';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import AppNavigator from './src/navigation';
import { loadSettings } from './src/services/settings';
import { setExcludeFromRecents } from './src/native/PushNotify';
import { recoverInterruptedDownloads } from './src/services/downloads';
import { loadPlayerPrefs } from './src/player/store/playerStore';
import { useResolvedTheme } from './src/hooks/useAppTheme';
import {
  useSettingsStore,
  useMemberStore,
  useAnnouncementStore,
  useUpdateStore,
  useUiStore,
  localTodayKey,
} from './src/store';
import { indexMembers, loadMembers, normalizeMember } from './src/utils/members';
import { fetchJson } from './src/utils/network';
import { loadCachedMemberData } from './src/services/memberData';
import { hydrateMusicCatalogFromCache } from './src/services/musicCatalog';
import { hydrateR2MusicConfig, refreshR2MusicConfig } from './src/services/musicRemoteConfig';
import { initRoomBgCache } from './src/services/roomBgCache';
import { loadRoomMetaCache } from './src/services/roomMetaCache';
import { initWasm, WebViewSignerHost } from './src/auth';
import {
  startRadioForeground,
  stopRadioForeground,
  updateRadioLyric,
  onRadioStopRequested,
  syncRadioPosition,
  setRadioPlaybackMeta,
} from './src/native/LivePlayer';
import {
  subscribeExo,
  exoPlayQueue,
  ExoTrackItem,
  exoControl,
  exoSetSkipHints,
  exoUpdateArt,
  exoSetCacheLimitMb,
  exoConsumePendingOpenFullScreen,
  isNativeExoDisabled,
  setNativeExoActive,
  setNativeExoDisabled,
  isNativeExoActive,
  subscribeNativeExoDisabled,
} from './src/native/RadioExo';
import Video from 'react-native-video';
import {
  ensureGlobalQChatConnection,
  pauseQChatSession,
  resolveQChatMessageType,
  subscribeRoomChannelsBatch,
} from './src/services/pocketNim/qchat';
import { flushRoomCacheIndexes } from './src/services/roomMessageCache';
import { flushVoiceAsrCache } from './src/services/voiceAsr';
import { syncGiftPriceCatalog } from './src/services/giftPriceCatalog';
import { getNimSessionEpoch, subscribeNimSession } from './src/services/pocketNim/session';
import { onQChatMessage } from './src/native/PocketNimQChat';
import { parseVoiceEvent } from './src/services/pocketNim/voiceEvent';
import { useOnMicStore } from './src/store/onMicStore';
import { fetchFollowedIdsShared, subscribeFollowedIds } from './src/services/pocketSharedData';
import { ensureNotificationPermission } from './src/utils/notifications';
import {
  useMusicPlayerStore,
  trackIdentityKey,
  PlayMode,
  Track,
} from './src/store/musicPlayerStore';
import { getActiveAudioOwner } from './src/services/audioFocus';
import {
  MusicEngine,
  getMusicHeadersForUrl,
  MUSIC_HTTP_HEADERS,
  applyNativeSnapshot,
  findNextCachedQueueIndex,
  getTrackPlayableUrlSync,
  getTrackVolume,
  hydratePersistedResolvedUrls,
  isExoRecentlyArmed,
  isPlayableHost,
  noteExoArmed,
  noteExoProgress,
  resetExoArm,
} from './src/services/musicPlayer';
import { useMusicCacheStore } from './src/store/musicCacheStore';
import { ScalePressable } from './src/components/Motion';
import { useAccessibilityPrefs } from './src/hooks/useAccessibilityPrefs';
import { APPLE_SPRING_SHEET } from './src/theme/motion';
import { hapticLight, hapticSelection } from './src/utils/haptics';
import { runAutoCheckinIfNeeded } from './src/services/autoCheckin';
import { runAutoArea48ExperienceIfNeeded } from './src/services/area48Auto';
import { startSignatureHealthCheck } from './src/services/signatureHealth';
import { startNativeModuleCheck } from './src/services/nativeHealth';
import { initRuntimeLog, logCrash, logInfo, logWarn } from './src/utils/runtimeLog';
import { runWhenIdle } from './src/utils/idle';
import {
  fetchCoverToFile,
  hydrateR2CoverIndex,
  isR2MusicCoverHost,
  normalizeCoverUrl,
  peekCoverFile,
} from './src/utils/coverToFile';
import { lyricIndexAt } from './src/utils/lyrics';
import { Palettes, usePalette } from './src/theme/colors';
import { radiiAlias } from './src/theme/radii';
import { SquircleView } from './src/components/SquircleView';
import ErrorBoundary from './src/components/ErrorBoundary';
import { VoiceAudioHost } from './src/components/VoiceAudioHost';
import { OnMicRecorderHost } from './src/components/OnMicRecorderHost';
import UpdateBanner from './src/components/UpdateBanner';
import UpdateInstaller from './src/components/UpdateInstaller';
import { isApkUpdaterAvailable } from './src/native/ApkUpdater';
import { translate } from './src/i18n';
import {
  setNativeWindowTheme,
  syncIosSafeAreaInsets,
  useSafeAreaInsets,
} from './src/hooks/useSafeAreaInsets';
import { dismissNativeSplash } from './src/utils/pip';

import {
  SafeAreaInsetsContext,
  SafeAreaProvider,
  initialWindowMetrics,
  useSafeAreaInsets as useRNSafeAreaInsets,
} from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';

const IosSafeAreaSync = React.memo(function IosSafeAreaSync({
  children,
}: {
  children: React.ReactNode;
}) {
  const nativeInsets = useRNSafeAreaInsets();
  useEffect(() => {
    syncIosSafeAreaInsets(nativeInsets);
  }, [nativeInsets.top, nativeInsets.right, nativeInsets.bottom, nativeInsets.left]);
  return <>{children}</>;
});

const SafeAreaBridge = React.memo(function SafeAreaBridge({
  children,
}: {
  children: React.ReactNode;
}) {
  const { top, right, bottom, left } = useSafeAreaInsets();
  const value = useMemo(() => ({ top, right, bottom, left }), [top, right, bottom, left]);
  if (Platform.OS === 'ios') {
    return (
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <IosSafeAreaSync>{children}</IosSafeAreaSync>
      </SafeAreaProvider>
    );
  }
  return <SafeAreaInsetsContext.Provider value={value}>{children}</SafeAreaInsetsContext.Provider>;
});

function showPlatformToast(message: string) {
  if (Platform.OS === 'android') {
    ToastAndroid.show(message, ToastAndroid.SHORT);
  } else {
    useUiStore.getState().showToast(message);
  }
}

function checkSleepTimerExpiry(): boolean {
  const st = useMusicPlayerStore.getState();
  const endAt = st.sleepTimerEndAt;
  if (!endAt || Date.now() < endAt) return false;
  if (st.playbackState === 'playing' || st.playbackState === 'loading' || st.buffering) {
    if (st.playbackState === 'playing') {
      MusicEngine.togglePause();
    } else {
      st.setPlaybackState('paused');
    }
    if (isNativeExoActive()) {
      exoControl('pause');
    }
  }
  st.clearSleepTimer();
  showPlatformToast(translate('定时关闭已触发，已暂停播放'));
  return true;
}

function installGlobalErrorHandler() {
  const g = global as unknown as {
    ErrorUtils?: {
      setGlobalHandler?: (h: (e: unknown, isFatal?: boolean) => void) => void;
      getGlobalHandler?: () => ((e: unknown, isFatal?: boolean) => void) | undefined;
    };
  };
  const eu = g.ErrorUtils;
  if (!eu || typeof eu.setGlobalHandler !== 'function') return;
  const prev = eu.getGlobalHandler ? eu.getGlobalHandler() : undefined;
  eu.setGlobalHandler((error: unknown, isFatal?: boolean) => {
    try {
      const e = error as any;
      console.error('[yaya-crash] ' + String(e && (e.message || e)));
      if (e && e.stack) console.error('[yaya-crash] ' + String(e.stack).slice(0, 1200));
    } catch {}
    logCrash(error, isFatal ? 'global:fatal' : 'global');
    if (prev) {
      try {
        prev(error, isFatal);
      } catch {}
    }
  });
}

installGlobalErrorHandler();
initRuntimeLog().catch(() => {});
void hydrateR2CoverIndex();

function currentLyricIndex(lines: Array<{ time: number; text: string }>, pos: number): number {
  return lyricIndexAt(lines, pos + 0.4);
}

const NATIVE_HEADERS = MUSIC_HTTP_HEADERS;

function buildNativeQueueWindow(
  queue: Track[],
  currentIndex: number,
  currentUrl: string,
  playMode: PlayMode,
): { items: ExoTrackItem[]; targetIndex: number } {
  if (!queue.length || currentIndex < 0 || currentIndex >= queue.length || !currentUrl) {
    return { items: [], targetIndex: -1 };
  }
  const indices: number[] = [];
  if (playMode === 'random') {
    for (let k = 2; k >= 1; k -= 1) {
      if (queue.length > k) indices.push((currentIndex - k + queue.length) % queue.length);
    }
    indices.push(currentIndex);
    const pool: number[] = [];
    for (let i = 0; i < queue.length; i += 1) {
      if (!indices.includes(i)) pool.push(i);
    }
    for (let i = pool.length - 1; i > 0 && indices.length < 15; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
      indices.push(pool[i]);
    }
  } else if (queue.length <= 36) {
    for (let i = 0; i < queue.length; i += 1) indices.push(i);
  } else {
    for (let b = 5; b >= 1; b -= 1) {
      indices.push((currentIndex - b + queue.length) % queue.length);
    }
    indices.push(currentIndex);
    for (let a = 1; a <= 19; a += 1) {
      indices.push((currentIndex + a) % queue.length);
    }
  }

  const curPos = indices.indexOf(currentIndex);
  const toItem = (t: Track, idx: number, u: string): ExoTrackItem => {
    const rawCover = String(t?.coverUrl || t?.cover || t?.thumbPath || '');
    const normCover = normalizeCoverUrl(rawCover);
    const cachedArt = peekCoverFile(normCover);
    return {
      url: u,
      trackId: String(t?.musicId || t?.id || ''),
      title: String(t?.title || '音乐'),
      artist: String(t?.artist || t?.groupLabel || ''),
      album: String(t?.album || ''),
      art: cachedArt || (isR2MusicCoverHost(normCover) ? '' : normCover),
      queueIndex: idx,
      volume: getTrackVolume(u),
    };
  };

  const beforeItems: ExoTrackItem[] = [];
  for (let i = curPos - 1; i >= 0; i -= 1) {
    const idx = indices[i];
    const t = queue[idx];
    const u = idx === currentIndex ? currentUrl : MusicEngine.getWarmUrl(t);
    if (!u || !isPlayableHost(u)) break;
    beforeItems.unshift(toItem(t, idx, u));
  }

  const items: ExoTrackItem[] = [...beforeItems];
  const targetIndex = items.length;
  items.push(toItem(queue[currentIndex], currentIndex, currentUrl));

  for (let i = curPos + 1; i < indices.length; i += 1) {
    const idx = indices[i];
    const t = queue[idx];
    const u = MusicEngine.getWarmUrl(t);
    if (!u || !isPlayableHost(u)) break;
    items.push(toItem(t, idx, u));
  }

  return { items, targetIndex };
}

function nativeRepeatModeFor(playMode: PlayMode, queueLen: number, windowLen: number): number {
  if (playMode === 'single') return 1;
  if (playMode === 'sequential' && queueLen > 0 && windowLen >= queueLen) return 2;
  return 0;
}

function warmAndPushTrackArt(track: Track | null | undefined) {
  if (!track) return;
  const coverRaw = String(
    (track as any).coverUrl || (track as any).cover || (track as any).thumbPath || '',
  );
  if (!coverRaw) return;
  const norm = normalizeCoverUrl(coverRaw);
  if (!norm) return;
  const tId = trackIdentityKey(track);
  const existing = peekCoverFile(norm);
  if (existing && existing.startsWith('file://')) {
    if (isNativeExoActive()) exoUpdateArt(tId, existing);
    return;
  }
  void fetchCoverToFile(norm)
    .then((local) => {
      if (!local || !local.startsWith('file://')) return;
      const cur = useMusicPlayerStore.getState();
      const curTrack = cur.queue[cur.currentIndex];
      if (isNativeExoActive() && trackIdentityKey(curTrack) === tId) {
        exoUpdateArt(tId, local);
      }
    })
    .catch(() => {});
}

async function pushExoAfterSwitch() {
  if (Platform.OS !== 'android') return;
  try {
    const st = useMusicPlayerStore.getState();
    const url = st.url;
    const track = st.queue[st.currentIndex];

    if (isNativeExoDisabled() || st.error || st.playbackState !== 'playing' || !url || !track)
      return;
    if (isExoRecentlyArmed(url)) return;
    const wasActive = isNativeExoActive();
    setNativeExoActive(true);

    let resumeAt = 0;
    if (st.seekPending && Number(st.seekTarget) > 0) {
      resumeAt = Number(st.seekTarget);
      useMusicPlayerStore.getState().consumeSeekTarget();
    } else if (!wasActive && Number(st.position) > 0) {
      resumeAt = Number(st.position);
    }
    const { items, targetIndex } = buildNativeQueueWindow(
      st.queue,
      st.currentIndex,
      url,
      st.playMode,
    );
    if (!items.length || targetIndex < 0) return;

    const vol = getTrackVolume(url);
    const rep = nativeRepeatModeFor(st.playMode, st.queue.length, items.length);
    noteExoArmed(url);

    if (__DEV__) {
      console.warn(
        `[push-global] queueLen=${items.length} target=${targetIndex} url=${String(url).slice(0, 50)} resumeAt=${resumeAt}`,
      );
    }

    exoPlayQueue(items, targetIndex, resumeAt, true, NATIVE_HEADERS, vol, rep, st.speed);

    warmAndPushTrackArt(track);
  } catch {}
}

function skipHintIndex(dir: 'next' | 'prev', cur: number, len: number, mode: PlayMode): number {
  if (len <= 0) return -1;
  if (dir === 'prev') return cur <= 0 ? len - 1 : cur - 1;
  if (mode === 'single') return cur;
  if (mode === 'random') {
    if (len <= 1) return cur;
    let n = Math.floor(Math.random() * (len - 1));
    if (n >= cur) n += 1;
    return n;
  }
  return (cur + 1) % len;
}

const skipHintArts: { next: string; prev: string } = { next: '', prev: '' };

async function pushSkipHints() {
  try {
    if (isNativeExoDisabled()) return;
    const st = useMusicPlayerStore.getState();
    if (st.playbackState !== 'playing' || !st.url || st.queue.length === 0) return;
    const q = st.queue;
    const ni = skipHintIndex('next', st.currentIndex, q.length, st.playMode);
    const pi = skipHintIndex('prev', st.currentIndex, q.length, st.playMode);
    if (ni < 0 && pi < 0) return;
    const snapUrl = st.url;
    const nTrack = ni >= 0 ? q[ni] : null;
    const pTrack = pi >= 0 ? q[pi] : null;
    const mk = (t: any, u: string | null, i: number, dir: 'next' | 'prev') =>
      t && u
        ? {
            url: u,
            trackId: String(t.musicId || t.id || ''),
            title: String(t.title || '音乐'),
            artist: String(t.artist || t.groupLabel || ''),
            album: String(t.album || ''),
            index: i,
            art:
              skipHintArts[dir] ||
              peekCoverFile(normalizeCoverUrl(String(t.coverUrl || t.cover || ''))),
          }
        : null;
    const [nUrl, pUrl] = await Promise.all([
      nTrack ? MusicEngine.resolvePlayUrl(nTrack) : Promise.resolve(null),
      pTrack ? MusicEngine.resolvePlayUrl(pTrack) : Promise.resolve(null),
    ]);

    const s2 = useMusicPlayerStore.getState();
    if (s2.playbackState !== 'playing' || s2.url !== snapUrl) return;

    exoSetSkipHints(mk(nTrack, nUrl, ni, 'next'), mk(pTrack, pUrl, pi, 'prev'));

    const coverRawOf = (t: any) =>
      String((t && (t.coverUrl || t.cover || t.thumbPath)) || '') || '';
    const refreshArt = async (t: any, dir: 'next' | 'prev') => {
      if (!t) return;
      const raw = coverRawOf(t);
      if (!raw) return;
      const norm = normalizeCoverUrl(raw);
      if (peekCoverFile(norm)) return;
      let art = '';
      try {
        art = await Promise.race([
          fetchCoverToFile(norm),
          new Promise<string>((res) => setTimeout(() => res(''), 2500)),
        ]);
      } catch {
        art = '';
      }
      if (art) skipHintArts[dir] = art;
      const s3 = useMusicPlayerStore.getState();
      if (s3.playbackState !== 'playing' || s3.url !== snapUrl) return;
      exoSetSkipHints(mk(nTrack, nUrl, ni, 'next'), mk(pTrack, pUrl, pi, 'prev'));
    };
    if (nTrack) {
      await refreshArt(nTrack, 'next');
    }
  } catch {}
}

function MusicForegroundBridge({
  ready,
  settingsLoaded,
}: {
  ready: boolean;
  settingsLoaded: boolean;
}) {
  const cacheLimitMb = useSettingsStore((s) => s.settings.yaya_music_cache_limit_mb);
  const lastNativePlayingRef = useRef(false);
  const radioStoppedRef = useRef(false);
  const syncPauseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncResumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trackRetryRef = useRef<{ key: string; count: number; consecutiveErrors: number }>({
    key: '',
    count: 0,
    consecutiveErrors: 0,
  });
  const consumedExoSeekRef = useRef(0);
  const clearSyncPause = () => {
    if (syncPauseTimer.current) {
      clearTimeout(syncPauseTimer.current);
      syncPauseTimer.current = null;
    }
  };
  const clearSyncResume = () => {
    if (syncResumeTimer.current) {
      clearTimeout(syncResumeTimer.current);
      syncResumeTimer.current = null;
    }
  };
  const clearRetryTimer = () => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  };
  const armSyncPause = () => {
    if (syncPauseTimer.current) return;
    syncPauseTimer.current = setTimeout(() => {
      syncPauseTimer.current = null;
      const s = useMusicPlayerStore.getState();
      if (s.playbackState === 'playing' && !lastNativePlayingRef.current)
        s.setPlaybackState('paused');
    }, 900);
  };
  const armSyncResume = () => {
    if (syncResumeTimer.current) return;
    syncResumeTimer.current = setTimeout(() => {
      syncResumeTimer.current = null;
      const s = useMusicPlayerStore.getState();
      if (s.playbackState === 'paused' && s.queue.length && lastNativePlayingRef.current)
        s.setPlaybackState('playing');
    }, 1200);
  };

  useEffect(() => {
    if (!ready || !settingsLoaded) return;
    if (typeof cacheLimitMb === 'number' && Number.isFinite(cacheLimitMb) && cacheLimitMb >= 100) {
      exoSetCacheLimitMb(cacheLimitMb);
    }
  }, [ready, settingsLoaded, cacheLimitMb]);

  useEffect(() => {
    if (!ready) return;
    void hydratePersistedResolvedUrls().then(() =>
      useMusicCacheStore.getState().refreshSnapshot(false),
    );
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    const handleOpenFullScreen = () => {
      const st = useMusicPlayerStore.getState();
      if (st.queue.length > 0 && st.currentIndex >= 0) {
        st.openFullScreen('none');
      } else {
        DeviceEventEmitter.emit('OpenMusicLibrary');
      }
    };
    const sub = DeviceEventEmitter.addListener('OpenFullScreenMusic', handleOpenFullScreen);
    void exoConsumePendingOpenFullScreen().then((pending) => {
      if (pending) handleOpenFullScreen();
    });
    return () => sub.remove();
  }, [ready]);

  const lastPushKeyRef = useRef('');
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playbackStateG = useMusicPlayerStore((s) => s.playbackState);
  const playUrlG = useMusicPlayerStore((s) => s.url);
  const currentIndexG = useMusicPlayerStore((s) => s.currentIndex);
  const queueLenG = useMusicPlayerStore((s) => s.queue.length);
  const playModeG = useMusicPlayerStore((s) => s.playMode);
  const sleepAfterTrackG = useMusicPlayerStore((s) => s.sleepAfterTrack);
  const speedG = useMusicPlayerStore((s) => s.speed);
  const sleepTimerEndAtG = useMusicPlayerStore((s) => s.sleepTimerEndAt);
  const seekPendingG = useMusicPlayerStore((s) => s.seekPending);
  const seekTargetG = useMusicPlayerStore((s) => s.seekTarget);
  const seekNonceG = useMusicPlayerStore((s) => s.seekNonce);
  const nextQueueSigG = useMusicPlayerStore((s) => {
    if (!s.queue.length || s.currentIndex < 0) return '';
    const nextTrack = s.queue[(s.currentIndex + 1) % s.queue.length];
    const prevTrack = s.queue[(s.currentIndex - 1 + s.queue.length) % s.queue.length];
    return `${s.queue.length}|${s.playMode}|${trackIdentityKey(nextTrack)}|${trackIdentityKey(prevTrack)}`;
  });
  const lastNeighborKeyRef = useRef('');
  const [nativeDisabled, setNativeDisabled] = useState(() => isNativeExoDisabled());
  useEffect(() => subscribeNativeExoDisabled(setNativeDisabled), []);

  useEffect(() => {
    if (playbackStateG !== 'playing' || !playUrlG) return;
    const key = `${playUrlG}|${currentIndexG}`;
    if (key === lastPushKeyRef.current) return;
    lastPushKeyRef.current = key;
    lastNeighborKeyRef.current = `${key}|${nextQueueSigG}`;
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current);

    pushTimerRef.current = setTimeout(() => {
      pushExoAfterSwitch().catch(() => {});
    }, 20);
  }, [playbackStateG, playUrlG, currentIndexG]);

  useEffect(() => {
    if (nativeDisabled || playbackStateG !== 'playing' || !playUrlG || !isNativeExoActive()) return;
    const composite = `${playUrlG}|${currentIndexG}|${nextQueueSigG}`;
    if (!lastNeighborKeyRef.current || composite === lastNeighborKeyRef.current) {
      lastNeighborKeyRef.current = composite;
      return;
    }
    lastNeighborKeyRef.current = composite;
    const timer = setTimeout(() => {
      const st = useMusicPlayerStore.getState();
      if (
        isNativeExoDisabled() ||
        st.playbackState !== 'playing' ||
        !st.url ||
        !isNativeExoActive()
      )
        return;
      const { items, targetIndex } = buildNativeQueueWindow(
        st.queue,
        st.currentIndex,
        st.url,
        st.playMode,
      );
      if (items.length > 0 && targetIndex >= 0) {
        exoPlayQueue(
          items,
          targetIndex,
          0,
          true,
          NATIVE_HEADERS,
          getTrackVolume(st.url),
          nativeRepeatModeFor(st.playMode, st.queue.length, items.length),
          st.speed,
        );
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [nativeDisabled, playbackStateG, playUrlG, currentIndexG, nextQueueSigG]);

  useEffect(() => {
    if (nativeDisabled || !seekPendingG || !seekNonceG) return;
    if (seekNonceG === consumedExoSeekRef.current) return;
    if (!playUrlG || (playbackStateG !== 'playing' && playbackStateG !== 'paused')) return;
    if (!isNativeExoActive() && playbackStateG !== 'playing') return;
    if (!isNativeExoActive()) return;
    consumedExoSeekRef.current = seekNonceG;
    useMusicPlayerStore.getState().setPosition(seekTargetG);
    exoControl('seek', seekTargetG);
    useMusicPlayerStore.getState().consumeSeekTarget();
  }, [nativeDisabled, seekPendingG, seekTargetG, seekNonceG, playUrlG, playbackStateG]);

  useEffect(() => {
    if (nativeDisabled || !isNativeExoActive()) return;
    const windowFits = queueLenG > 0 && queueLenG <= 36;
    const rep = playModeG === 'single' ? 1 : playModeG === 'sequential' && windowFits ? 2 : 0;
    exoControl('repeat', rep);
  }, [nativeDisabled, playModeG, queueLenG]);

  useEffect(() => {
    if (nativeDisabled || !isNativeExoActive()) return;
    exoControl('speed', speedG);
  }, [nativeDisabled, speedG]);

  useEffect(() => {
    if (!sleepTimerEndAtG) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const arm = () => {
      clearTimer();
      const endAt = useMusicPlayerStore.getState().sleepTimerEndAt;
      if (!endAt) return;
      if (checkSleepTimerExpiry()) return;
      const remaining = Math.min(Math.max(0, endAt - Date.now()), 2_147_483_647);
      timer = setTimeout(() => {
        timer = null;
        arm();
      }, remaining);
    };
    arm();
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        arm();
      }
    });
    return () => {
      clearTimer();
      sub.remove();
    };
  }, [sleepTimerEndAtG]);

  useEffect(() => {
    if (playbackStateG !== 'playing' || !playUrlG || isNativeExoDisabled()) return;
    const t = setTimeout(() => {
      if (!isNativeExoDisabled()) pushSkipHints().catch(() => {});
    }, 60);
    return () => clearTimeout(t);
  }, [playbackStateG, playUrlG, currentIndexG, queueLenG, playModeG]);

  useEffect(() => {
    if (playbackStateG === 'idle') {
      lastPushKeyRef.current = '';
      radioStoppedRef.current = false;
      clearRetryTimer();
      trackRetryRef.current = { key: '', count: 0, consecutiveErrors: 0 };
      resetExoArm();
      setNativeExoActive(false);
      setNativeExoDisabled(false);
    } else if (playbackStateG !== 'playing') {
      lastPushKeyRef.current = '';
    }
  }, [playbackStateG]);

  useEffect(() => {
    if (isNativeExoDisabled()) return;
    if (playbackStateG === 'paused' && lastNativePlayingRef.current) {
      exoControl('pause');
    } else if (
      playbackStateG === 'playing' &&
      !lastNativePlayingRef.current &&
      isNativeExoActive()
    ) {
      exoControl('resume');
    }
  }, [playbackStateG]);

  useEffect(
    () =>
      subscribeExo((type, p: any) => {
        try {
          if (type === 'progress') {
            const playingN = !!p?.playing;
            lastNativePlayingRef.current = playingN;
            if (checkSleepTimerExpiry()) {
              clearSyncResume();
              return;
            }
            if (playingN) {
              if (!isNativeExoActive()) setNativeExoActive(true);
              if (!radioStoppedRef.current) {
                radioStoppedRef.current = true;
                try {
                  stopRadioForeground();
                } catch {}
              }
            }

            const st = useMusicPlayerStore.getState();
            if (!st.queue.length || st.playbackState === 'idle') return;
            if (!st.url) {
              applyNativeSnapshot({
                active: true,
                url: String(p?.url || ''),
                trackId: String(p?.trackId || ''),
                title: String(p?.title || ''),
                artist: String(p?.artist || ''),
                album: String(p?.album || ''),
                position: Math.max(0, Number(p?.position) || 0),
                buffered: Math.max(0, Number(p?.buffered) || 0),
                buffering: !!p?.buffering,
                duration: Math.max(0, Number(p?.duration) || 0),
                playing: playingN,
                speed: Number(p?.speed) > 0 ? Number(p.speed) : st.speed,
                queueIndex: typeof p?.index === 'number' ? p.index : -1,
              });
              return;
            }
            if (st.playbackState === 'loading') return;
            const current = st.queue[st.currentIndex];
            const currentId = current ? String(current.musicId || current.id || '') : '';
            const staleTrack = !!p?.trackId && !!currentId && String(p.trackId) !== currentId;
            const staleUrl = !!p?.url && !!st.url && String(p.url) !== String(st.url);
            if (!staleUrl && !staleTrack) {
              if (playingN) {
                noteExoProgress();
                if (typeof p?.position === 'number' && p.position > 1) {
                  trackRetryRef.current = { key: '', count: 0, consecutiveErrors: 0 };
                }
              }
              st.updateProgress({
                ...(Number(p?.duration) > 0 ? { duration: Number(p.duration) } : null),
                ...(typeof p?.position === 'number' ? { position: p.position } : null),
                ...(typeof p?.buffered === 'number' ? { buffered: p.buffered } : null),
                ...(typeof p?.buffering === 'boolean' ? { buffering: p.buffering } : null),
              });
            }
            if (playingN) {
              clearSyncPause();
              armSyncResume();
            } else {
              clearSyncResume();
              armSyncPause();
            }
          } else if (type === 'track_changed') {
            clearSyncPause();
            clearSyncResume();
            const st = useMusicPlayerStore.getState();
            if (!st.queue.length) return;
            const reason = Number(p?.reason ?? -1);
            if (st.sleepAfterTrack && (reason === 1 || reason === 0)) {
              st.clearSleepTimer();
              exoControl('pause');
              st.setPlaybackState('paused');
              showPlatformToast(translate('本首已播完，已暂停播放'));
              return;
            }
            const urlN = String(p?.url || '');
            const idxN = typeof p?.index === 'number' ? p.index : -1;
            const synced = MusicEngine.syncFromNativeTrack({
              index: idxN,
              url: urlN,
              trackId: String(p?.trackId || ''),
              title: String(p?.title || ''),
              artist: String(p?.artist || ''),
              album: String(p?.album || ''),
              playing: st.playbackState === 'playing',
            });
            if (synced) {
              const after = useMusicPlayerStore.getState();
              lastPushKeyRef.current = `${after.url}|${after.currentIndex}`;
              warmAndPushTrackArt(after.queue[after.currentIndex]);
              if (after.queue.length > 36 && after.playbackState === 'playing') {
                const { items, targetIndex } = buildNativeQueueWindow(
                  after.queue,
                  after.currentIndex,
                  after.url,
                  after.playMode,
                );
                if (
                  items.length > 0 &&
                  targetIndex >= 0 &&
                  (items.length - 1 - targetIndex <= 3 || targetIndex <= 1)
                ) {
                  exoPlayQueue(
                    items,
                    targetIndex,
                    0,
                    true,
                    NATIVE_HEADERS,
                    getTrackVolume(after.url),
                    nativeRepeatModeFor(after.playMode, after.queue.length, items.length),
                    after.speed,
                  );
                }
              }
            }
          } else if (type === 'ended') {
            clearSyncPause();
            clearSyncResume();
            const st = useMusicPlayerStore.getState();
            if (st.sleepAfterTrack) {
              st.clearSleepTimer();
              st.setPlaybackState('paused');
              showPlatformToast(translate('本首已播完，已暂停播放'));
              return;
            }
            if (st.queue.length && st.playbackState === 'playing' && st.playMode !== 'single') {
              MusicEngine.next().catch(() => {});
            }
          } else if (type === 'skipped') {
            const urlN = String(p?.url || '');
            clearSyncPause();
            clearSyncResume();
            if (!urlN) return;
            const st0 = useMusicPlayerStore.getState();
            if (st0.queue.length === 0) return;
            const rawIdx = Number(p?.index);
            const idx =
              Number.isFinite(rawIdx) &&
              Number.isInteger(rawIdx) &&
              rawIdx >= 0 &&
              rawIdx < st0.queue.length
                ? rawIdx
                : -1;
            const track = idx >= 0 ? st0.queue[idx] : null;
            if (idx >= 0 && track) {
              MusicEngine.syncFromNativeTrack({
                index: idx,
                url: urlN,
                trackId: String(p?.trackId || ''),
                title: String(p?.title || ''),
                artist: String(p?.artist || ''),
                album: String(p?.album || ''),
                playing: true,
              });
              warmAndPushTrackArt(track);
            } else {
              applyNativeSnapshot({
                active: true,
                url: urlN,
                trackId: String(p?.trackId || ''),
                title: String(p?.title || ''),
                artist: String(p?.artist || ''),
                album: String(p?.album || ''),
                position: 0,
                buffered: 0,
                buffering: true,
                duration: 0,
                playing: true,
                speed: st0.speed,
              });
              const sNow = useMusicPlayerStore.getState();
              warmAndPushTrackArt(sNow.queue[sNow.currentIndex]);
            }
          } else if (type === 'cmd') {
            const c = String(p?.cmd || '');
            const st = useMusicPlayerStore.getState();
            if (st.playbackState === 'idle') st.setPlaybackState('loading');
            if (c === 'next') MusicEngine.next().catch(() => {});
            else if (c === 'prev') MusicEngine.prev().catch(() => {});
          } else if (type === 'track_error') {
            clearSyncPause();
            clearSyncResume();
            const st = useMusicPlayerStore.getState();
            const cur = st.queue[st.currentIndex];
            const errKey = `${trackIdentityKey(cur)}|${String(p?.url || st.url)}`;
            const msg = String(p?.message || 'playback error');
            logWarn(`[exo] track_error ${errKey}: ${msg}`, 'music');
            if (!cur || st.playbackState === 'idle') return;

            const rec = trackRetryRef.current;
            if (rec.key === errKey && rec.count >= 1) {
              const nextConsec = rec.consecutiveErrors + 1;
              trackRetryRef.current = { key: '', count: 0, consecutiveErrors: nextConsec };
              const cachedSet = useMusicCacheStore.getState().fullyCachedSet;
              const curUrl = getTrackPlayableUrlSync(cur) || st.url;
              const curCached = !!curUrl && cachedSet.has(curUrl);
              const cachedFallbackIdx =
                !curCached && st.queue.length > 1 && st.playMode !== 'single'
                  ? findNextCachedQueueIndex(st.queue, st.currentIndex, st.playMode, cachedSet)
                  : -1;
              if (cachedFallbackIdx >= 0 && nextConsec >= 2) {
                trackRetryRef.current.consecutiveErrors = 0;
                showPlatformToast(translate('网络异常，已切换到已缓存歌曲'));
                void MusicEngine.playAt(cachedFallbackIdx).catch(() => {});
              } else if (nextConsec < 3 && st.queue.length > 1 && st.playMode !== 'single') {
                showPlatformToast(translate('当前歌曲加载失败，已自动跳过'));
                void MusicEngine.next().catch(() => {});
              } else {
                trackRetryRef.current.consecutiveErrors = 0;
                st.setError(translate('播放失败，请检查网络连接'));
              }
            } else {
              trackRetryRef.current = {
                key: errKey,
                count: rec.key === errKey ? rec.count + 1 : 1,
                consecutiveErrors: rec.consecutiveErrors,
              };
              clearRetryTimer();
              retryTimerRef.current = setTimeout(() => {
                retryTimerRef.current = null;
                const sNow = useMusicPlayerStore.getState();
                const trNow = sNow.queue[sNow.currentIndex];
                if (trNow && sNow.playbackState !== 'idle') {
                  resetExoArm();
                  lastPushKeyRef.current = '';
                  void MusicEngine.playTrack(trNow, sNow.queue).catch(() => {});
                }
              }, 800);
            }
          } else if (type === 'cache_updated') {
            useMusicCacheStore.getState().applyNativeCacheEvent(p || {});
          } else if (type === 'error') {
            clearSyncPause();
            clearSyncResume();
            radioStoppedRef.current = false;
            setNativeExoDisabled(true);
          }
        } catch {}
      }),
    [],
  );
  useEffect(
    () => () => {
      if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
      clearRetryTimer();
      clearSyncPause();
      clearSyncResume();
    },
    [],
  );

  const playbackState = useMusicPlayerStore((s) => s.playbackState);
  const currentIndex = useMusicPlayerStore((s) => s.currentIndex);
  const roundedDurationG = useMusicPlayerStore((s) => Math.round(s.duration || 0));

  const lastNotifySig = useRef('');

  useEffect(() => {
    if (Platform.OS === 'ios') return;
    if (!nativeDisabled || playbackState !== 'playing') return;
    const id = setInterval(() => {
      if (!isNativeExoDisabled()) return;
      try {
        syncRadioPosition(useMusicPlayerStore.getState().position);
      } catch {}
    }, 500);
    return () => clearInterval(id);
  }, [nativeDisabled, playbackState]);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    if (playbackState === 'playing' || playbackState === 'paused') {
      try {
        syncRadioPosition(useMusicPlayerStore.getState().position);
      } catch {}
    }
  }, [playbackState, seekNonceG, speedG, roundedDurationG]);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        const st = useMusicPlayerStore.getState();
        if (st.playbackState === 'playing' || st.playbackState === 'paused') {
          try {
            syncRadioPosition(st.position);
          } catch {}
        }
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    if (playbackState === 'idle') return;
    setRadioPlaybackMeta(speedG, false);
  }, [speedG, currentIndex, playUrlG, playbackState]);

  useEffect(() => {
    if (!nativeDisabled) return;
    let cancelled = false;
    if (playbackState === 'playing') {
      const st = useMusicPlayerStore.getState();
      const track = st.queue[st.currentIndex];
      const expectedTrackKey = trackIdentityKey(track);
      const expectedUrl = String(st.url || '');
      const sig = `${st.currentIndex}|${playbackState}|${expectedUrl}|${roundedDurationG}|${speedG}|${seekNonceG}`;
      if (sig === lastNotifySig.current && track?.title) return;
      lastNotifySig.current = sig;
      const cover = normalizeCoverUrl(
        String(
          (track as any)?.coverUrl || (track as any)?.cover || (track as any)?.thumbPath || '',
        ),
      );
      const artistText = String((track as any)?.artist || (track as any)?.groupLabel || '');
      const albumText = String((track as any)?.album || '');
      ensureNotificationPermission()
        .then(async () => {
          if (cancelled) return;
          const finalCover = await fetchCoverToFile(cover);
          if (cancelled) return;
          const latest = useMusicPlayerStore.getState();
          const latestTrack = latest.queue[latest.currentIndex];
          if (
            latest.playbackState !== 'playing' ||
            trackIdentityKey(latestTrack) !== expectedTrackKey ||
            String(latest.url || '') !== expectedUrl
          ) {
            return;
          }
          const lyrIdx = currentLyricIndex(latest.lyrics, latest.position);
          const lyricText = lyrIdx >= 0 && latest.lyrics[lyrIdx] ? latest.lyrics[lyrIdx].text : '';
          if (Platform.OS === 'ios') {
            setRadioPlaybackMeta(speedG, false);
          }
          startRadioForeground({
            title: latestTrack?.title || track?.title || '音乐',
            cover: finalCover,
            artist: artistText,
            album: albumText,
            lyric: lyricText,
            isPlaying: true,
            position: latest.position,
            duration: latest.duration,
          });
          try {
            logInfo(
              `[media] notify start title=${String(latestTrack?.title || track?.title || '').slice(0, 20)} dur=${latest.duration} pos=${latest.position} cover=${finalCover ? (finalCover.startsWith('data:') ? 'DATA' : finalCover.slice(0, 60)) : 'EMPTY'}`,
              'media',
            );
          } catch {}
        })
        .catch((err: any) => {
          try {
            logInfo(
              `[media] notify perm rejected: ${String((err && err.message) || err).slice(0, 120)}`,
              'media',
            );
          } catch {}
        });
    } else if (playbackState === 'paused') {
      const st = useMusicPlayerStore.getState();
      const track = st.queue[st.currentIndex];
      const expectedTrackKey = trackIdentityKey(track);
      const expectedUrl = String(st.url || '');
      const sigP = `paused|${st.currentIndex}|${expectedUrl}|${roundedDurationG}|${speedG}|${seekNonceG}`;
      if (sigP !== lastNotifySig.current && track?.title) {
        lastNotifySig.current = sigP;
        const coverP = normalizeCoverUrl(
          String(
            (st as any).currentTrack?.coverUrl ||
              (track as any)?.coverUrl ||
              (track as any)?.cover ||
              (track as any)?.thumbPath ||
              '',
          ),
        );
        ensureNotificationPermission()
          .then(async () => {
            if (cancelled) return;
            const finalCover = await fetchCoverToFile(coverP);
            if (cancelled) return;
            const latest = useMusicPlayerStore.getState();
            const latestTrack = latest.queue[latest.currentIndex];
            if (
              latest.playbackState !== 'paused' ||
              trackIdentityKey(latestTrack) !== expectedTrackKey ||
              String(latest.url || '') !== expectedUrl
            ) {
              return;
            }
            if (Platform.OS === 'ios') {
              setRadioPlaybackMeta(speedG, false);
            }
            startRadioForeground({
              title: latestTrack?.title || track?.title || '音乐',
              cover: finalCover,
              artist: String(
                (latestTrack as any)?.artist ||
                  (track as any)?.artist ||
                  (track as any)?.groupLabel ||
                  '',
              ),
              album: String((latestTrack as any)?.album || (track as any)?.album || ''),
              lyric: String(
                (latest.lyrics &&
                  latest.lyrics[currentLyricIndex(latest.lyrics, latest.position)]?.text) ||
                  '',
              ),
              isPlaying: false,
              position: latest.position,
              duration: latest.duration,
            });
          })
          .catch(() => {});
      }
    } else if (playbackState === 'idle') {
      lastNotifySig.current = '';
      stopRadioForeground();
    }
    return () => {
      cancelled = true;
    };
  }, [nativeDisabled, playbackState, currentIndex, playUrlG, roundedDurationG, speedG, seekNonceG]);

  const playing = playbackState === 'playing';

  useEffect(() => {
    if (Platform.OS !== 'android' || !nativeDisabled || !playing) return;
    let lastLyricIdx = -1;
    const syncLyric = () => {
      const st = useMusicPlayerStore.getState();
      const idx = currentLyricIndex(st.lyrics, st.position);
      if (idx !== lastLyricIdx) {
        lastLyricIdx = idx;
        const text = idx >= 0 && st.lyrics[idx] ? st.lyrics[idx].text : '';
        updateRadioLyric(text);
      }
    };
    syncLyric();
    return useMusicPlayerStore.subscribe((st, prev) => {
      if (st.position !== prev.position || st.lyrics !== prev.lyrics) {
        syncLyric();
      }
    });
  }, [nativeDisabled, playing]);

  useEffect(
    () =>
      onRadioStopRequested(() => {
        if (getActiveAudioOwner() === 'mini' || getActiveAudioOwner() === 'radio') return;
        stopRadioForeground();
        const st = useMusicPlayerStore.getState();
        if (st.playbackState === 'playing' || st.playbackState === 'paused') {
          st.setPlaybackState('paused');
        }
      }),
    [],
  );

  const playVolumeG = useMemo(() => getTrackVolume(playUrlG), [playUrlG]);
  const fallbackVideoRef = useRef<any>(null);
  const [fallbackReady, setFallbackReady] = useState(false);
  const [fallbackRetryNonce, setFallbackRetryNonce] = useState(0);
  const fallbackErroredRef = useRef(false);
  const fallbackConsecErrorRef = useRef(0);
  const autoSkippingErrorRef = useRef(false);
  const prevFallbackPausedRef = useRef(true);
  const consumedFallbackSeekRef = useRef(0);
  useEffect(() => {
    setFallbackReady(false);
    fallbackErroredRef.current = false;
    setFallbackRetryNonce(0);
    if (autoSkippingErrorRef.current) {
      autoSkippingErrorRef.current = false;
    } else {
      fallbackConsecErrorRef.current = 0;
    }
  }, [playUrlG, nativeDisabled]);

  useEffect(() => {
    if (playbackStateG === 'idle') {
      fallbackConsecErrorRef.current = 0;
      autoSkippingErrorRef.current = false;
    }
  }, [playbackStateG]);

  const fallbackPaused = playbackStateG !== 'playing';
  useEffect(() => {
    const wasPaused = prevFallbackPausedRef.current;
    prevFallbackPausedRef.current = fallbackPaused;
    if (!nativeDisabled || !playUrlG) return;
    if (!fallbackPaused && wasPaused) {
      if (fallbackErroredRef.current) {
        fallbackErroredRef.current = false;
        fallbackConsecErrorRef.current = 0;
        autoSkippingErrorRef.current = false;
        setFallbackReady(false);
        setFallbackRetryNonce((n) => n + 1);
      } else {
        try {
          fallbackVideoRef.current?.resume?.();
        } catch {}
      }
    }
  }, [fallbackPaused, nativeDisabled, playUrlG]);

  useEffect(() => {
    if (!nativeDisabled || !fallbackReady) return;
    if (!seekPendingG || !seekNonceG || seekNonceG === consumedFallbackSeekRef.current) return;
    const ref = fallbackVideoRef.current;
    if (!ref || typeof ref.seek !== 'function') return;
    try {
      useMusicPlayerStore.getState().setPosition(seekTargetG);
      ref.seek(seekTargetG);
      consumedFallbackSeekRef.current = seekNonceG;
      useMusicPlayerStore.getState().consumeSeekTarget();
    } catch {}
  }, [nativeDisabled, fallbackReady, seekPendingG, seekTargetG, seekNonceG]);

  const fallbackSource = useMemo(() => {
    if (!playUrlG) return null;
    return {
      uri: playUrlG,
      headers: getMusicHeadersForUrl(playUrlG),
      bufferConfig: {
        minBufferMs: 15000,
        maxBufferMs: 60000,
        bufferForPlaybackMs: 5000,
        bufferForPlaybackAfterRebufferMs: 10000,
        backBufferDurationMs: 30000,
      },
    };
  }, [playUrlG]);

  if (!nativeDisabled || !playUrlG || !fallbackSource) return null;
  return (
    <Video
      key={`fallback-music-${playUrlG}-${fallbackRetryNonce}`}
      ref={fallbackVideoRef}
      source={fallbackSource}
      style={{ width: 0, height: 0, position: 'absolute', opacity: 0 }}
      volume={playVolumeG}
      rate={speedG}
      paused={fallbackPaused}
      repeat={playModeG === 'single' && !sleepAfterTrackG}
      ignoreSilentSwitch="ignore"
      playInBackground
      playWhenInactive
      onAudioBecomingNoisy={() => {
        try {
          if (useMusicPlayerStore.getState().playbackState === 'playing') {
            MusicEngine.togglePause();
          }
        } catch {}
      }}
      onBuffer={(e) => {
        try {
          useMusicPlayerStore.setState({ buffering: !!e?.isBuffering });
        } catch {}
      }}
      onLoad={(e) => {
        try {
          fallbackErroredRef.current = false;
          fallbackConsecErrorRef.current = 0;
          autoSkippingErrorRef.current = false;
          setFallbackReady(true);
          useMusicPlayerStore.setState({ buffering: false });
          const durRaw = Number((e as any).duration);
          const dur =
            Number.isFinite(durRaw) && durRaw > 0
              ? durRaw
              : useMusicPlayerStore.getState().duration;
          useMusicPlayerStore.getState().setDuration(dur);
          const st = useMusicPlayerStore.getState();
          if (
            st.seekPending &&
            st.seekTarget > 0 &&
            fallbackVideoRef.current &&
            typeof fallbackVideoRef.current.seek === 'function'
          ) {
            try {
              fallbackVideoRef.current.seek(st.seekTarget);
            } catch {}
            consumedFallbackSeekRef.current = st.seekNonce;
            useMusicPlayerStore.getState().consumeSeekTarget();
          } else if (
            st.position > 1 &&
            (dur <= 0 || st.position < dur - 2) &&
            fallbackVideoRef.current &&
            typeof fallbackVideoRef.current.seek === 'function'
          ) {
            try {
              fallbackVideoRef.current.seek(st.position);
            } catch {}
          }
          if (st.playbackState === 'playing') {
            try {
              fallbackVideoRef.current?.resume?.();
            } catch {}
          }
        } catch {}
      }}
      onProgress={(e) => {
        try {
          if ((e.currentTime || 0) > 0.5) {
            fallbackConsecErrorRef.current = 0;
            autoSkippingErrorRef.current = false;
          }
          useMusicPlayerStore.getState().updateProgress({
            position: e.currentTime || 0,
            ...(typeof (e as any).playableDuration === 'number'
              ? { buffered: (e as any).playableDuration }
              : null),
          });
        } catch {}
      }}
      onEnd={() => {
        try {
          const st = useMusicPlayerStore.getState();
          if (st.sleepAfterTrack) {
            st.clearSleepTimer();
            st.setPlaybackState('paused');
            showPlatformToast(translate('本首已播完，已暂停播放'));
            return;
          }
          if (playModeG !== 'single') MusicEngine.next();
        } catch {}
      }}
      onError={(err) => {
        try {
          fallbackErroredRef.current = true;
          fallbackConsecErrorRef.current += 1;
          useMusicPlayerStore.setState({ buffering: false });
          logWarn(
            `[music.fallback] playback error: ${String((err as any)?.error?.errorString || (err as any)?.error?.localizedDescription || JSON.stringify((err as any)?.error || err)).slice(0, 180)}`,
            'music',
          );
          const st = useMusicPlayerStore.getState();
          if (
            fallbackConsecErrorRef.current < 3 &&
            st.queue.length > 1 &&
            st.playMode !== 'single'
          ) {
            autoSkippingErrorRef.current = true;
            MusicEngine.next();
          } else {
            fallbackConsecErrorRef.current = 0;
            autoSkippingErrorRef.current = false;
            const tr = st.queue[st.currentIndex];
            st.setError(`《${tr?.title || '该歌曲'}》无法播放`);
            st.setPlaybackState('error');
          }
        } catch {}
      }}
    />
  );
}

function QChatGlobalBridge({ ready }: { ready: boolean }) {
  const p48Token = useSettingsStore((s) => s.settings.p48Token);
  const [nimEpoch, setNimEpoch] = useState(getNimSessionEpoch);
  const bgPauseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pausedByBgRef = useRef(false);

  useEffect(() => subscribeNimSession(setNimEpoch), []);

  useEffect(() => {
    if (!ready || !p48Token) {
      if (ready && !p48Token) pauseQChatSession('未登录口袋账号');
      return;
    }
    let disposed = false;

    void syncGiftPriceCatalog().catch(() => {});

    const subscribeFollowedRooms = (ids: Set<string>) => {
      if (disposed || !ids.size) return;
      const curMembers = useMemberStore.getState().members;
      const serverIds = curMembers
        .filter((m) => ids.has(String(m.id || '')) || ids.has(String(m.userId || '')))
        .map((m) => String(m.serverId || '').trim())
        .filter((s) => /^\d+$/.test(s) && s !== '0');
      if (serverIds.length) void subscribeRoomChannelsBatch(serverIds);
    };

    const connectAndSubscribe = async (bypassCooldown = false) => {
      if (disposed || AppState.currentState !== 'active') return;
      const ok = await ensureGlobalQChatConnection(bypassCooldown);
      if (!ok || disposed) return;
      try {
        const list = await fetchFollowedIdsShared(p48Token);
        if (disposed || !list.length) return;
        subscribeFollowedRooms(new Set(list));
      } catch {}
    };

    const offFollowed = subscribeFollowedIds((ids, tk) => {
      if (!disposed && tk && tk === String(p48Token || '').trim()) {
        subscribeFollowedRooms(ids);
      }
    });

    const offMsg = onQChatMessage((message) => {
      try {
        const rawAtt = message.attachment || '';
        const rawExt = message.ext || '';
        const isVoiceCandidate =
          message.type === 100 ||
          rawAtt.includes('TEAM_VOICE') ||
          rawAtt.includes('VOICE_OPERATE') ||
          rawExt.includes('TEAM_VOICE') ||
          rawExt.includes('VOICE_OPERATE');
        if (!isVoiceCandidate) return;

        let ext: Record<string, any> = {};
        try {
          ext = rawExt ? JSON.parse(rawExt) : {};
        } catch {}
        let attachment: Record<string, any> = {};
        try {
          attachment = rawAtt ? JSON.parse(rawAtt) : {};
        } catch {}
        const liveMessage = {
          uuid: message.msgIdClient || message.msgIdServer || `${message.time}`,
          msgIdClient: message.msgIdClient || '',
          msgIdServer: message.msgIdServer || '',
          serverId: Number(message.serverId) || 0,
          channelId: Number(message.channelId) || 0,
          fromAccount: message.fromAccount,
          fromNick: message.fromNick || String(ext?.user?.nickName || ''),
          time: message.time || Date.now(),
          text: message.body || String(ext?.text || ''),
          messageType: resolveQChatMessageType(message, attachment, ext),
          attachment,
          ext,
        };
        const voiceEvent = parseVoiceEvent(liveMessage);
        if (voiceEvent) useOnMicStore.getState().applyVoiceEvent(voiceEvent);
      } catch {}
    });

    // 切号（p48Token / nimEpoch 变更）后绕过 10s 登录冷却立即建连并重订房间。
    if (AppState.currentState === 'active') void connectAndSubscribe(true);

    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        if (bgPauseTimer.current) {
          clearTimeout(bgPauseTimer.current);
          bgPauseTimer.current = null;
        }
        const fromBgPause = pausedByBgRef.current;
        pausedByBgRef.current = false;
        void connectAndSubscribe(fromBgPause);
      } else if (next === 'background') {
        void flushRoomCacheIndexes();
        void flushVoiceAsrCache();
        if (bgPauseTimer.current) clearTimeout(bgPauseTimer.current);
        bgPauseTimer.current = setTimeout(() => {
          bgPauseTimer.current = null;
          pausedByBgRef.current = true;
          pauseQChatSession('切到后台');
        }, 5000);
      }
    });

    return () => {
      disposed = true;
      offFollowed();
      offMsg();
      sub.remove();
      if (bgPauseTimer.current) {
        clearTimeout(bgPauseTimer.current);
        bgPauseTimer.current = null;
      }
    };
  }, [ready, p48Token, nimEpoch]);

  return null;
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [settingsReady, setSettingsReady] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [splashDismissed, setSplashDismissed] = useState(false);
  const appTheme = useResolvedTheme();
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const systemScheme = Appearance.getColorScheme();
  const effectiveSplashTheme = settingsReady
    ? appTheme
    : systemScheme === 'dark'
      ? 'dark'
      : 'light';
  const splashPalette = effectiveSplashTheme === 'dark' ? Palettes.dark : Palettes.light;
  useEffect(() => {
    setNativeWindowTheme(effectiveSplashTheme === 'dark');
  }, [effectiveSplashTheme]);
  useEffect(() => {
    let alive = true;
    let task: { cancel: () => void } | null = null;
    void hydrateR2MusicConfig()
      .catch(() => {})
      .finally(() => {
        if (!alive) return;
        task = runWhenIdle(() => {
          if (alive) void refreshR2MusicConfig();
        }, 1500);
      });
    return () => {
      alive = false;
      task?.cancel();
    };
  }, []);
  useEffect(() => {
    if (Platform.OS === 'ios') {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    }
  }, []);
  const splashOpacity = React.useRef(new Animated.Value(1)).current;
  const splashDismissStartedRef = useRef(false);

  const hydrated = useAnnouncementStore((s) => s.hydrated);
  const pendingDailyPrompt = useUpdateStore((s) => s.pendingDailyPrompt);
  const latestVersion = useUpdateStore((s) => s.latestVersion);
  const latestUrl = useUpdateStore((s) => s.latestUrl);
  const releaseNotes = useUpdateStore((s) => s.releaseNotes);
  const [dailyUpdateVisible, setDailyUpdateVisible] = useState(false);
  const [updateBannerVisible, setUpdateBannerVisible] = useState(false);
  const [announceModal, setAnnounceModal] = useState<AnnouncementModalData | null>(null);
  const [displayAnnounce, setDisplayAnnounce] = useState<AnnouncementModalData | null>(null);
  const [announceMounted, setAnnounceMounted] = useState(false);
  const announceMountedRef = useRef(false);
  const announceWasOpenRef = useRef(false);
  const announceExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const announceBackdrop = useSharedValue(0);
  const announceOpacity = useSharedValue(0);
  const announceScale = useSharedValue(0.93);
  const announceY = useSharedValue(14);

  useEffect(
    () => () => {
      if (announceExitTimerRef.current) {
        clearTimeout(announceExitTimerRef.current);
        announceExitTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (announceExitTimerRef.current) {
      clearTimeout(announceExitTimerRef.current);
      announceExitTimerRef.current = null;
    }
    if (announceModal) {
      const wasOpen = announceWasOpenRef.current;
      announceWasOpenRef.current = true;
      announceMountedRef.current = true;
      setDisplayAnnounce(announceModal);
      setAnnounceMounted(true);
      cancelAnimation(announceBackdrop);
      cancelAnimation(announceOpacity);
      cancelAnimation(announceScale);
      cancelAnimation(announceY);
      if (reduceMotion || wasOpen) {
        announceBackdrop.value = 1;
        announceOpacity.value = 1;
        announceScale.value = 1;
        announceY.value = 0;
        return;
      }
      announceBackdrop.value = 0;
      announceOpacity.value = 0;
      announceScale.value = 0.93;
      announceY.value = 14;
      announceBackdrop.value = withTiming(1, {
        duration: 180,
        easing: REasing.bezier(0.22, 1, 0.36, 1),
      });
      announceOpacity.value = withTiming(1, {
        duration: 165,
        easing: REasing.bezier(0.22, 1, 0.36, 1),
      });
      announceScale.value = withSpring(1, APPLE_SPRING_SHEET);
      announceY.value = withSpring(0, APPLE_SPRING_SHEET);
      return;
    }
    if (!announceMountedRef.current) {
      announceWasOpenRef.current = false;
      setDisplayAnnounce(null);
      setAnnounceMounted(false);
      return;
    }
    cancelAnimation(announceBackdrop);
    cancelAnimation(announceOpacity);
    cancelAnimation(announceScale);
    cancelAnimation(announceY);
    if (reduceMotion) {
      announceBackdrop.value = 0;
      announceOpacity.value = 0;
      announceScale.value = 0.93;
      announceY.value = 14;
      announceWasOpenRef.current = false;
      announceMountedRef.current = false;
      setAnnounceMounted(false);
      setDisplayAnnounce(null);
      return;
    }
    const exitEase = REasing.bezier(0.32, 0, 0.67, 0);
    announceBackdrop.value = withTiming(0, { duration: 150, easing: exitEase });
    announceOpacity.value = withTiming(0, { duration: 150, easing: exitEase });
    announceScale.value = withTiming(0.95, { duration: 150, easing: exitEase });
    announceY.value = withTiming(10, { duration: 150, easing: exitEase });
    announceExitTimerRef.current = setTimeout(() => {
      announceExitTimerRef.current = null;
      announceWasOpenRef.current = false;
      announceMountedRef.current = false;
      setAnnounceMounted(false);
      setDisplayAnnounce(null);
    }, 150);
  }, [announceBackdrop, announceModal, announceOpacity, announceScale, announceY, reduceMotion]);

  const announceBackdropAnimStyle = useAnimatedStyle(() => ({
    opacity: announceBackdrop.value,
  }));

  const announceCardAnimStyle = useAnimatedStyle(() => ({
    opacity: announceOpacity.value,
    transform: [{ scale: announceScale.value }, { translateY: announceY.value }],
  }));

  const announceOpenRef = useRef(false);
  announceOpenRef.current = Boolean(announceModal);

  useEffect(() => {
    if (!hydrated || !settingsReady) return;
    let mounted = true;
    let inFlight = false;
    let lastFetchAt = 0;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const shownKeys = new Set<string>();
    let cachedNoticeDeviceId = '';

    const NOTICE_POLL_MS = 90 * 1000;
    const NOTICE_RESUME_MIN_GAP_MS = 30 * 1000;

    const canPoll = () => mounted && AppState.currentState === 'active';

    const readRuntimeParams = async (): Promise<Record<string, string>> => {
      const constants: any = Platform.constants || {};
      let os =
        Platform.OS === 'android'
          ? String(constants.Release || Platform.Version || '').trim()
          : String(Platform.Version || '').trim();
      const rawBrand = String(constants.Brand || '').trim();
      const rawModel = String(constants.Model || '').trim();
      let model =
        Platform.OS === 'android'
          ? rawBrand && rawModel && !rawModel.toLowerCase().startsWith(rawBrand.toLowerCase())
            ? `${rawBrand} ${rawModel}`
            : rawModel || rawBrand
          : constants.interfaceIdiom === 'pad'
            ? 'iPad'
            : 'iPhone';
      let net = '';
      try {
        const mod = (NativeModules as any)?.YayaHaptics;
        if (typeof mod?.getRuntimeEnv === 'function') {
          const env = await mod.getRuntimeEnv();
          if (env?.os) os = String(env.os).trim();
          if (env?.model) model = String(env.model).trim();
          if (env?.net) net = String(env.net).trim();
        }
      } catch {}
      const did = cachedNoticeDeviceId || (await readNoticeDeviceId(AsyncStorage));
      cachedNoticeDeviceId = did;
      const s = useSettingsStore.getState().settings;
      const theme = String(s?.theme || '').trim();
      const lang = String(s?.language || '').trim();
      const out: Record<string, string> = {};
      if (did) out.d = did;
      if (os) out.os = os;
      if (model) out.m = model;
      if (net) out.n = net;
      if (theme) out.theme = theme;
      if (lang && lang !== 'system') out.lang = lang;
      return out;
    };

    const pullNotice = async () => {
      if (!canPoll() || inFlight) return;
      inFlight = true;
      lastFetchAt = Date.now();
      try {
        const extra = await readRuntimeParams();
        if (!canPoll()) return;
        const params = [
          `t=${lastFetchAt}`,
          `v=${encodeURIComponent(APP_VERSION)}`,
          `p=${encodeURIComponent(Platform.OS)}`,
        ];
        Object.entries(extra).forEach(([k, val]) => {
          params.push(`${k}=${encodeURIComponent(val)}`);
        });
        const qs = params.join('&');
        let notice: any = null;
        try {
          notice = await fetchJson<any>(`${NOTICE_URL}?${qs}`);
        } catch {
          notice = null;
        }
        if (!canPoll()) return;
        if (!notice || typeof notice !== 'object') {
          try {
            notice = await fetchJson<any>(`${NOTICE_FALLBACK_URL}?${qs}`);
          } catch {
            notice = null;
          }
        }
        if (!canPoll() || !notice || typeof notice !== 'object') return;
        if (announceOpenRef.current) return;
        const store = useAnnouncementStore.getState();
        const decision = evaluateAnnouncement(notice, {
          appVersion: APP_VERSION,
          seenCounts: store.seenCounts,
          seenIds: store.seenIds,
        });
        if (!decision.shouldShow || shownKeys.has(decision.seenKey)) return;
        shownKeys.add(decision.seenKey);
        if (decision.maxShows > 0) {
          store.recordShow(decision.seenKey);
        }
        setAnnounceModal(normalizeAnnouncementModal(notice));
      } finally {
        if (!canPoll()) lastFetchAt = 0;
        inFlight = false;
      }
    };

    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = setInterval(() => {
        if (AppState.currentState === 'active') {
          void pullNotice();
        }
      }, NOTICE_POLL_MS);
    };

    const stopPolling = () => {
      if (!pollTimer) return;
      clearInterval(pollTimer);
      pollTimer = null;
    };

    if (AppState.currentState === 'active') {
      void pullNotice();
      startPolling();
    }

    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        startPolling();
        if (Date.now() - lastFetchAt >= NOTICE_RESUME_MIN_GAP_MS) {
          void pullNotice();
        }
      } else {
        stopPolling();
      }
    });

    return () => {
      mounted = false;
      stopPolling();
      appSub.remove();
    };
  }, [hydrated, settingsReady]);

  useEffect(() => {
    let mounted = true;
    let idleMemberTask: { cancel: () => void } | null = null;

    (async () => {
      const [settingsRes, , cachedMembersRes] = await Promise.allSettled([
        loadSettings(),
        loadPlayerPrefs(),
        loadCachedMemberData(),
      ]);

      recoverInterruptedDownloads().catch(() => {});
      if (typeof WebAssembly !== 'undefined') {
        initWasm().catch(() => {});
      }

      if (settingsRes.status === 'fulfilled') {
        useSettingsStore.getState().setSettings(settingsRes.value);
        void setExcludeFromRecents(Boolean(settingsRes.value.yaya_exclude_from_recents));
        if (mounted) setSettingsLoaded(true);
      }
      useSettingsStore.getState().setHydrated(true);
      if (mounted) setSettingsReady(true);

      const cachedMembers =
        cachedMembersRes.status === 'fulfilled' && Array.isArray(cachedMembersRes.value)
          ? cachedMembersRes.value
          : null;
      if (cachedMembers && cachedMembers.length > 0) {
        indexMembers(cachedMembers);
        useMemberStore.getState().setMembers(cachedMembers);
      } else {
        try {
          const backup = require('./assets/members.json');
          const bundledMembers = await loadMembers(backup);
          if (bundledMembers.length > 0) {
            useMemberStore.getState().setMembers(bundledMembers);
          }
        } catch (err) {
          logWarn(
            `[members] bundled load failed: ${err instanceof Error ? err.message : String(err)}`,
            'members',
          );
        }
      }

      if (mounted) setReady(true);

      if (mounted && cachedMembers && cachedMembers.length > 0) {
        idleMemberTask = runWhenIdle(() => {
          if (!mounted) return;
          try {
            const backup = require('./assets/members.json');
            const rawArr = Array.isArray(backup)
              ? backup
              : backup?.roomId ||
                backup?.data ||
                backup?.content ||
                backup?.list ||
                backup?.members ||
                [];
            if (!Array.isArray(rawArr) || rawArr.length === 0) return;
            const current = useMemberStore.getState().members;
            if (current.length === 0) {
              void loadMembers(backup)
                .then((bundledMembers) => {
                  if (!mounted || bundledMembers.length === 0) return;
                  const latest = useMemberStore.getState().members;
                  if (latest.length === 0) {
                    indexMembers(bundledMembers);
                    useMemberStore.getState().setMembers(bundledMembers);
                  } else {
                    indexMembers(latest);
                  }
                })
                .catch((err) => {
                  logWarn(
                    `[members] bundled idle load failed: ${err instanceof Error ? err.message : String(err)}`,
                    'members',
                  );
                });
            } else if (rawArr.length > current.length) {
              const seenIds = new Set(current.map((m) => String(m.id)));
              const merged = [...current];
              let added = 0;
              for (const raw of rawArr) {
                if (
                  !raw ||
                  !(
                    raw.id ||
                    raw.memberId ||
                    raw.userId ||
                    raw.ownerName ||
                    raw.starName ||
                    raw.name
                  )
                ) {
                  continue;
                }
                const m = normalizeMember(raw);
                if (!m.id || !m.ownerName || seenIds.has(String(m.id))) continue;
                seenIds.add(String(m.id));
                merged.push(m);
                added += 1;
              }
              if (added > 0) {
                indexMembers(merged);
                useMemberStore.getState().setMembers(merged);
              }
            }
          } catch (err) {
            logWarn(
              `[members] bundled idle merge failed: ${err instanceof Error ? err.message : String(err)}`,
              'members',
            );
          }
        }, 1500);
      }

      initRoomBgCache().catch(() => {});
      loadRoomMetaCache().catch(() => {});
    })();

    return () => {
      mounted = false;
      idleMemberTask?.cancel();
    };
  }, []);

  useEffect(() => {
    if (!ready || splashDismissStartedRef.current) return;
    splashDismissStartedRef.current = true;
    let alive = true;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    if (Platform.OS === 'android') {
      const rafId = requestAnimationFrame(() => {
        settleTimer = setTimeout(() => {
          dismissNativeSplash();
          fallbackTimer = setTimeout(() => {
            if (alive) setSplashDismissed(true);
          }, 220);
        }, 24);
      });
      return () => {
        alive = false;
        cancelAnimationFrame(rafId);
        if (settleTimer) clearTimeout(settleTimer);
        if (fallbackTimer) clearTimeout(fallbackTimer);
      };
    }

    if (reduceMotion) {
      splashOpacity.setValue(0);
      setSplashDismissed(true);
      return;
    }

    const rafId = requestAnimationFrame(() => {
      fallbackTimer = setTimeout(() => {
        if (alive) setSplashDismissed(true);
      }, 320);
      Animated.timing(splashOpacity, {
        toValue: 0,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(() => {
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        if (alive) setSplashDismissed(true);
      });
    });
    return () => {
      alive = false;
      cancelAnimationFrame(rafId);
      if (fallbackTimer) clearTimeout(fallbackTimer);
    };
  }, [ready, reduceMotion, splashOpacity]);

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      runAutoCheckinIfNeeded().catch(() => {});
    }, 1200);
    const area48AutoTimer = setTimeout(() => {
      runAutoArea48ExperienceIfNeeded().catch(() => {});
    }, 3000);

    const updateTask = runWhenIdle(() => {
      useUpdateStore
        .getState()
        .checkUpdate()
        .catch(() => {});
    }, 1500);

    const r2Task = runWhenIdle(() => {
      hydrateMusicCatalogFromCache().catch(() => {});
    }, 2000);

    const activeSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && useUpdateStore.getState().lastCheckedDate !== localTodayKey()) {
        useUpdateStore
          .getState()
          .checkUpdate()
          .catch(() => {});
      }
    });

    return () => {
      clearTimeout(timer);
      clearTimeout(area48AutoTimer);
      updateTask.cancel();
      r2Task.cancel();
      activeSub.remove();
    };
  }, [ready]);

  useEffect(() => {
    if (!ready || !splashDismissed || announceModal || !pendingDailyPrompt || !latestVersion) {
      return;
    }
    void useUpdateStore.getState().markDailyPromptShown();
    setUpdateBannerVisible(true);
  }, [ready, splashDismissed, announceModal, pendingDailyPrompt, latestVersion]);

  useEffect(() => {
    if (!ready) return;
    const healthTask = runWhenIdle(() => {
      startSignatureHealthCheck();
      startNativeModuleCheck();
    }, 1800);
    return () => healthTask.cancel();
  }, [ready]);

  const content = (
    <KeyboardProvider>
      <View style={{ flex: 1, backgroundColor: palette.background }}>
        <SafeAreaBridge>
          <AppNavigator />
        </SafeAreaBridge>

        <Modal
          visible={announceMounted}
          transparent
          animationType="none"
          statusBarTranslucent
          navigationBarTranslucent
          supportedOrientations={[
            'portrait',
            'portrait-upside-down',
            'landscape',
            'landscape-left',
            'landscape-right',
          ]}
          onRequestClose={() => {
            if (!displayAnnounce?.force) {
              hapticSelection();
              setAnnounceModal(null);
            }
          }}
        >
          <View style={anStyles.overlay}>
            <Reanimated.View
              pointerEvents="none"
              style={[anStyles.backdrop, announceBackdropAnimStyle]}
            />
            <Pressable
              style={StyleSheet.absoluteFill}
              disabled={Boolean(displayAnnounce?.force)}
              accessibilityRole="button"
              accessibilityLabel="关闭公告"
              onPress={() => {
                hapticSelection();
                setAnnounceModal(null);
              }}
            />
            <Reanimated.View
              style={[
                anStyles.cardShadowWrap,
                {
                  shadowColor: '#000000',
                  shadowOpacity: palette.name === 'dark' ? 0.42 : 0.16,
                  shadowRadius: 24,
                  shadowOffset: { width: 0, height: 12 },
                },
                announceCardAnimStyle,
              ]}
            >
              <SquircleView
                radius={26}
                smoothCurve
                style={[
                  anStyles.card,
                  {
                    backgroundColor: palette.surfaceElevated,
                    borderColor: palette.hairline,
                    elevation: 14,
                  },
                ]}
              >
                {displayAnnounce?.header ? (
                  <View style={anStyles.headerRow}>
                    <MaterialCommunityIcons
                      name={displayAnnounce.tone === 'warning' ? 'alert-circle' : 'information'}
                      size={18}
                      color={displayAnnounce.tone === 'warning' ? palette.danger : palette.tint}
                    />
                    <Text
                      style={[
                        anStyles.header,
                        {
                          color: displayAnnounce.tone === 'warning' ? palette.danger : palette.tint,
                        },
                      ]}
                    >
                      {displayAnnounce.header}
                    </Text>
                    {displayAnnounce.force ? (
                      <View style={[anStyles.forcePill, { backgroundColor: palette.danger }]}>
                        <Text style={anStyles.forcePillText}>重要</Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
                {displayAnnounce?.title ? (
                  <Text style={[anStyles.title, { color: palette.label }]}>
                    {displayAnnounce.title}
                  </Text>
                ) : null}
                {displayAnnounce?.imageUrl ? (
                  <Image
                    source={{ uri: displayAnnounce.imageUrl }}
                    style={anStyles.image}
                    resizeMode="contain"
                  />
                ) : null}
                {displayAnnounce?.content ? (
                  <ScrollView
                    style={anStyles.contentScroll}
                    contentContainerStyle={anStyles.contentInner}
                    showsVerticalScrollIndicator={false}
                  >
                    <Text style={[anStyles.content, { color: palette.labelSecondary }]}>
                      {displayAnnounce.content}
                    </Text>
                  </ScrollView>
                ) : null}
                <View style={[anStyles.btnRow, { borderTopColor: palette.hairline }]}>
                  {displayAnnounce?.link ? (
                    <ScalePressable
                      pressedScale={0.96}
                      style={[anStyles.btn, anStyles.btnPrimary, { backgroundColor: palette.tint }]}
                      onPress={() => {
                        hapticLight();
                        if (displayAnnounce?.link)
                          Linking.openURL(displayAnnounce.link).catch(() => {});
                      }}
                    >
                      <Text style={anStyles.btnText} numberOfLines={1}>
                        {displayAnnounce.linkLabel}
                      </Text>
                    </ScalePressable>
                  ) : null}
                  <ScalePressable
                    pressedScale={0.96}
                    style={[
                      anStyles.btn,
                      {
                        backgroundColor: displayAnnounce?.force
                          ? palette.tint
                          : palette.name === 'dark'
                            ? 'rgba(255,255,255,0.12)'
                            : 'rgba(128,128,128,0.16)',
                      },
                    ]}
                    onPress={() => {
                      hapticSelection();
                      setAnnounceModal(null);
                    }}
                  >
                    <Text
                      style={[
                        anStyles.btnText,
                        { color: displayAnnounce?.force ? palette.onTint : palette.label },
                      ]}
                      numberOfLines={1}
                    >
                      {displayAnnounce?.force ? '我知道了' : '关闭'}
                    </Text>
                  </ScalePressable>
                </View>
              </SquircleView>
            </Reanimated.View>
          </View>
        </Modal>

        <UpdateBanner
          visible={updateBannerVisible && !dailyUpdateVisible && !announceModal}
          version={latestVersion}
          onDismiss={() => setUpdateBannerVisible(false)}
          onPress={() => {
            setUpdateBannerVisible(false);
            if (isApkUpdaterAvailable) {
              setDailyUpdateVisible(true);
            } else if (latestUrl) {
              Linking.openURL(latestUrl).catch(() => {});
            }
          }}
        />

        <UpdateInstaller
          visible={dailyUpdateVisible}
          version={latestVersion}
          notes={releaseNotes}
          onClose={() => setDailyUpdateVisible(false)}
        />
      </View>
    </KeyboardProvider>
  );

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: splashPalette.background }}>
      <StatusBar style={effectiveSplashTheme === 'dark' ? 'light' : 'dark'} />
      {ready ? <ErrorBoundary>{content}</ErrorBoundary> : null}

      {Platform.OS !== 'android' && !splashDismissed ? (
        <Animated.View
          pointerEvents={ready ? 'none' : 'auto'}
          style={[
            StyleSheet.absoluteFill,
            anStyles.splashRoot,
            { backgroundColor: splashPalette.background, opacity: splashOpacity },
          ]}
        />
      ) : null}

      <WebViewSignerHost />

      <MusicForegroundBridge ready={ready} settingsLoaded={settingsLoaded} />

      <VoiceAudioHost />

      <OnMicRecorderHost ready={ready} />

      <QChatGlobalBridge ready={ready} />
    </GestureHandlerRootView>
  );
}

const anStyles = StyleSheet.create({
  splashRoot: {
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 999,
  },
  overlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  cardShadowWrap: {
    maxWidth: 400,
    width: '100%',
    maxHeight: '84%',
    borderRadius: 26,
    borderCurve: 'continuous',
  },
  card: {
    borderRadius: 26,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 18,
    width: '100%',
    maxHeight: '100%',
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  header: { fontSize: 18, fontWeight: '700' },
  forcePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 7,
    borderCurve: 'continuous',
    marginLeft: 2,
  },
  forcePillText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  title: { fontSize: 15.5, fontWeight: '700', lineHeight: 22, marginBottom: 10 },
  image: {
    width: '100%',
    height: 160,
    borderRadius: 14,
    borderCurve: 'continuous',
    marginBottom: 10,
  },
  contentScroll: { maxHeight: 310, flexShrink: 1 },
  contentInner: { paddingBottom: 14 },
  content: { fontSize: 14, lineHeight: 22 },
  btnRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 10,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  btn: {
    minHeight: 42,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimary: {
    flex: 1,
  },
  btnText: { color: '#fff', fontSize: 14, fontWeight: '600' },
});
