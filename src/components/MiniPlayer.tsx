import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DeviceEventEmitter,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useNavigation } from '@react-navigation/native';
import Video, { ViewType } from 'react-native-video';
import { WebView } from 'react-native-webview';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { USER_AGENT } from '../constants';
import { usePalette, fontFamily } from '../theme';
import { ScalePressable } from './Motion';
import { setPipPlaying, setPipAspect } from '../utils/pip';
import { useI18n } from '../i18n';
import {
  LiveExoView,
  onLiveFirstFrame,
  onRadioControlRequested,
  onRadioStopRequested,
  startRadioForeground,
  stopRadioForeground,
} from '../native/LivePlayer';
import {
  isNativeExoActive,
  isNativeExoDisabled,
  subscribeNativeExoDisabled,
} from '../native/RadioExo';
import {
  getActiveAudioOwner,
  isRadioForegroundActive,
  setRadioForegroundActive,
} from '../services/audioFocus';
import { fetchMemberRadioStream } from '../services/radio';
import { ensureNotificationPermission } from '../utils/notifications';
import { isRtmpUrl } from '../player/resolve/streamResolver';
import { useUiStore } from '../store';
import { isRecordingForMember, useOnMicRecordStore } from '../store/onMicRecordStore';
import { startOnMicRecordingSession, stopOnMicRecordingSession } from '../services/onMicRecorder';
import { getPlayerHtml } from './media/player';
import { SquircleView } from './SquircleView';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { APPLE_SPRING_SNAPPY } from '../theme/motion';

const W = 180;

const H_MIN = 104;

const MINI_VIDEO_RADIUS = 22;

const CAPSULE_W = 198;
const RADIO_CAPSULE_W = 246;
const CAPSULE_H = 44;
const CAPSULE_BTN_HIT_SLOP = { top: 6, bottom: 6, left: 2, right: 2 };
const CAPSULE_CLOSE_HIT_SLOP = { top: 6, bottom: 6, left: 2, right: 6 };

const SCALE_SMALL = 0.74;
const SCALE_LARGE = 1.18;

const TAP_SLOP = 10;

const CONTROLS_HIDE_MS = 3000;

const DOUBLE_TAP_MS = 260;

export function MiniPlayer() {
  const { t } = useI18n();
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const { width: winW, height: winH } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { reduceMotion } = useAccessibilityPrefs();
  const minTop = Math.max(12, insets.top + 6);
  const info = useMiniPlayerStore((s) => s.info);
  const visible = useMiniPlayerStore((s) => s.visible);
  const playing = useMiniPlayerStore((s) => s.playing);
  const setPlaying = useMiniPlayerStore((s) => s.setPlaying);
  const close = useMiniPlayerStore((s) => s.close);
  const showToast = useUiStore((s) => s.showToast);
  const recStatus = useOnMicRecordStore((s) => s.status);
  const recMember = useOnMicRecordStore((s) => s.member);
  const recMode = useOnMicRecordStore((s) => s.mode);
  const [recBusy, setRecBusy] = useState(false);
  const infoRef = useRef(info);
  infoRef.current = info;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [nativeExoDisabled, setNativeExoDisabled] = useState(() => isNativeExoDisabled());
  useEffect(() => subscribeNativeExoDisabled(setNativeExoDisabled), []);

  const isAudioCapsule = Boolean(visible && info?.audioOnly);
  const isRadioCapsule = Boolean(isAudioCapsule && info?.radioRefresh);
  const capsuleW = isRadioCapsule && Platform.OS === 'android' ? RADIO_CAPSULE_W : CAPSULE_W;
  const radioMemberId = info?.radioRefresh?.member
    ? String(info.radioRefresh.member.id || info.radioRefresh.member.userId || '')
    : '';
  const isRecordingCapsule =
    isRadioCapsule &&
    isRecordingForMember(
      { status: recStatus, member: recMember, mode: recMode },
      radioMemberId,
      info?.radioRefresh?.mode,
    );
  const videoRef = useRef<any>(null);
  const seekedRef = useRef(false);

  const [boxH, setBoxH] = useState(H_MIN);
  const boxHRef = useRef(H_MIN);

  const [scale, setScale] = useState(1);

  const [hasNatural, setHasNatural] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);

  const [errorMsg, setErrorMsg] = useState('');
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lastTapAt = useRef(0);

  const boxW = Math.round(W * scale);
  const boxHNow = Math.max(H_MIN, Math.round(boxH * scale));

  const initX = winW - W - 12;
  const initY = winH - H_MIN - 90;
  const posX = useSharedValue(initX);
  const posY = useSharedValue(initY);
  const startX = useSharedValue(initX);
  const startY = useSharedValue(initY);
  const basePos = useRef({ x: initX, y: initY });
  const winWSV = useSharedValue(winW);
  const winHSV = useSharedValue(winH);
  const minTopSV = useSharedValue(minTop);
  const boxWSV = useSharedValue(boxW);
  const boxHSV = useSharedValue(boxHNow);
  const capsuleWSV = useSharedValue(capsuleW);
  const reduceMotionSV = useSharedValue(reduceMotion);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsVisible(false), CONTROLS_HIDE_MS);
  }, []);

  useEffect(() => {
    if (visible) {
      setErrorMsg('');
      seekedRef.current = false;
    }
    showControls();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      lastTapAt.current = 0;
    };
  }, [showControls, visible]);

  const navNonceRef = useRef(Date.now());

  const backToFull = useCallback(() => {
    const curInfo = infoRef.current;
    if (!curInfo) return;
    const target = curInfo.backTo;
    const playPosition = useMiniPlayerStore.getState().currentPos;
    close();
    if (target.screen === 'RoomRadioScreen' && target.radioMember) {
      (navigation as any).navigate('RoomRadioScreen', {
        member: target.radioMember,
        initialMode: target.radioMode || 'big',
        streamUrl: curInfo.url || target.playUrl,
      });
      return;
    }
    if (target.screen === 'BilibiliLiveScreen' && target.biliRoomId) {
      (navigation as any).navigate('BilibiliLiveScreen', {
        roomId: target.biliRoomId,
        roomName: target.biliRoomName || target.playTitle || '',
      });
      return;
    }
    (navigation as any).navigate('Main', {
      screen: 'Media',
      params: {
        mode: target.mode,
        playUrl: target.playUrl,
        playLiveId: target.playLiveId,
        playTitle: target.playTitle,
        playCover: target.playCover,
        ...(target.playItem ? { playItem: target.playItem } : {}),
        playNonce: ++navNonceRef.current,

        ...(target.mode !== 'live' ? { playPosition } : {}),
      },
    });
  }, [close, navigation]);

  const cycleScale = useCallback(
    () => setScale((sv) => (sv >= 1.1 ? SCALE_SMALL : sv < 0.9 ? 1 : SCALE_LARGE)),
    [],
  );

  const saveBasePos = useCallback((x: number, y: number) => {
    basePos.current = { x, y };
  }, []);

  const handleVideoTap = useCallback(() => {
    const now = Date.now();
    if (now - lastTapAt.current < DOUBLE_TAP_MS) {
      lastTapAt.current = 0;
      cycleScale();
      showControls();
      return;
    }
    lastTapAt.current = now;
    setControlsVisible((v) => {
      const next = !v;
      if (next) showControls();
      return next;
    });
  }, [cycleScale, showControls]);

  useEffect(() => {
    winWSV.value = winW;
    winHSV.value = winH;
    minTopSV.value = minTop;
    boxWSV.value = boxW;
    boxHSV.value = boxHNow;
    capsuleWSV.value = capsuleW;
    reduceMotionSV.value = reduceMotion;
  }, [
    winW,
    winH,
    minTop,
    boxW,
    boxHNow,
    capsuleW,
    reduceMotion,
    winWSV,
    winHSV,
    minTopSV,
    boxWSV,
    boxHSV,
    capsuleWSV,
    reduceMotionSV,
  ]);

  const videoGesture = useMemo(() => {
    const snapVideo = (vx: number, vy: number) => {
      'worklet';
      const w = boxWSV.value;
      const h = boxHSV.value;
      const ww = winWSV.value;
      const wh = winHSV.value;
      const minY = minTopSV.value;
      const maxX = Math.max(6, ww - w - 6);
      const maxY = Math.max(minY, wh - h - 6);
      const nx = Math.max(6, Math.min(maxX, posX.value));
      const ny = Math.max(minY, Math.min(maxY, posY.value + vy * 0.04));
      const projectedCenterX = nx + w / 2 + vx * 0.16;
      const targetX = projectedCenterX < ww / 2 ? 6 : maxX;
      runOnJS(saveBasePos)(targetX, ny);
      if (reduceMotionSV.value) {
        posX.value = targetX;
        posY.value = ny;
      } else {
        const clampedVx = Math.max(-1800, Math.min(1800, vx));
        const clampedVy = Math.max(-1200, Math.min(1200, vy));
        posX.value = withSpring(targetX, { ...APPLE_SPRING_SNAPPY, velocity: clampedVx });
        posY.value = withSpring(ny, { ...APPLE_SPRING_SNAPPY, velocity: clampedVy });
      }
    };

    const pan = Gesture.Pan()
      .minDistance(4)
      .maxPointers(1)
      .onStart((e) => {
        'worklet';
        cancelAnimation(posX);
        cancelAnimation(posY);
        startX.value = posX.value - e.translationX;
        startY.value = posY.value - e.translationY;
      })
      .onUpdate((e) => {
        'worklet';
        posX.value = startX.value + e.translationX;
        posY.value = startY.value + e.translationY;
      })
      .onEnd((e) => {
        'worklet';
        snapVideo(e.velocityX, e.velocityY);
        runOnJS(showControls)();
      })
      .onFinalize((_e, success) => {
        'worklet';
        if (!success) {
          snapVideo(0, 0);
        }
      });

    const tap = Gesture.Tap()
      .maxDistance(TAP_SLOP)
      .onEnd((_e, success) => {
        'worklet';
        if (success) {
          runOnJS(handleVideoTap)();
        }
      });

    return Gesture.Exclusive(pan, tap);
  }, [
    boxHSV,
    boxWSV,
    handleVideoTap,
    minTopSV,
    posX,
    posY,
    reduceMotionSV,
    saveBasePos,
    showControls,
    startX,
    startY,
    winHSV,
    winWSV,
  ]);

  const capsulePan = useMemo(() => {
    const settleCapsule = (vx: number, vy: number) => {
      'worklet';
      const cw = capsuleWSV.value;
      const ww = winWSV.value;
      const wh = winHSV.value;
      const minY = minTopSV.value;
      const maxX = Math.max(6, ww - cw - 6);
      const maxY = Math.max(minY, wh - CAPSULE_H - 6);
      const cx = Math.max(6, Math.min(maxX, posX.value));
      const cy = Math.max(minY, Math.min(maxY, posY.value));
      runOnJS(saveBasePos)(cx, cy);
      if (reduceMotionSV.value) {
        posX.value = cx;
        posY.value = cy;
      } else {
        const clampedVx = Math.max(-1200, Math.min(1200, vx));
        const clampedVy = Math.max(-1200, Math.min(1200, vy));
        posX.value = withSpring(cx, { ...APPLE_SPRING_SNAPPY, velocity: clampedVx });
        posY.value = withSpring(cy, { ...APPLE_SPRING_SNAPPY, velocity: clampedVy });
      }
    };

    return Gesture.Pan()
      .minDistance(6)
      .maxPointers(1)
      .onStart((e) => {
        'worklet';
        cancelAnimation(posX);
        cancelAnimation(posY);
        startX.value = posX.value - e.translationX;
        startY.value = posY.value - e.translationY;
      })
      .onUpdate((e) => {
        'worklet';
        const cw = capsuleWSV.value;
        const maxX = Math.max(6, winWSV.value - cw - 6);
        const minY = minTopSV.value;
        const maxY = Math.max(minY, winHSV.value - CAPSULE_H - 6);
        posX.value = Math.max(6, Math.min(maxX, startX.value + e.translationX));
        posY.value = Math.max(minY, Math.min(maxY, startY.value + e.translationY));
      })
      .onEnd((e) => {
        'worklet';
        settleCapsule(e.velocityX, e.velocityY);
        runOnJS(showControls)();
      })
      .onFinalize((_e, success) => {
        'worklet';
        if (!success) {
          settleCapsule(0, 0);
        }
      });
  }, [
    capsuleWSV,
    minTopSV,
    posX,
    posY,
    reduceMotionSV,
    saveBasePos,
    showControls,
    startX,
    startY,
    winHSV,
    winWSV,
  ]);

  const [pipCover, setPipCover] = useState(false);
  const pipCoverSV = useSharedValue(false);
  useEffect(() => {
    pipCoverSV.value = pipCover;
  }, [pipCover, pipCoverSV]);

  const posAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: pipCoverSV.value ? 0 : posX.value },
      { translateY: pipCoverSV.value ? 0 : posY.value },
    ],
  }));

  const applyContentSize = useCallback(
    (w: number, h: number, confirmedLandscape?: boolean) => {
      if (info?.audioOnly) return;
      if (info?.isLive) {
        if (typeof confirmedLandscape !== 'boolean' && !info?.web) return;
        const isLand = typeof confirmedLandscape === 'boolean' ? confirmedLandscape : w > h;
        const targetH = isLand ? Math.round((W * 9) / 16) : Math.round((W * 16) / 9);
        boxHRef.current = targetH;
        setBoxH(targetH);
        setHasNatural(true);
        setPipAspect(isLand ? 16 : 9, isLand ? 9 : 16);
        return;
      }
      if (!(w > 0 && h > 0)) return;
      const rawH = Math.round((W * h) / w);
      if (rawH > 420) {
        boxHRef.current = H_MIN;
        setBoxH(H_MIN);
        setHasNatural(false);
      } else {
        const hh = Math.max(H_MIN, rawH);
        boxHRef.current = hh;
        setBoxH(hh);
        setHasNatural(true);
      }
      setPipAspect(w, h);
    },
    [info?.isLive, info?.audioOnly, info?.web],
  );

  useEffect(() => {
    setPipPlaying(visible && playing && !!info?.url && !info?.audioOnly, 'miniplayer');
  }, [visible, playing, info]);
  useEffect(() => () => setPipPlaying(false, 'miniplayer'), []);

  useEffect(() => {
    const u = String(info?.url || '');
    if (!visible || !u || info?.audioOnly || !info?.isLive) return () => {};
    return onLiveFirstFrame((p) => {
      if (p.url && p.url !== u) return;
      const vw = Number(p.visualWidth) || Number(p.width) || 0;
      const vh = Number(p.visualHeight) || Number(p.height) || 0;
      if (vw > 0 && vh > 0) {
        applyContentSize(vw, vh, p.isLandscape);
      }
    });
  }, [visible, info?.url, info?.audioOnly, info?.isLive, applyContentSize]);

  const backToFullRef = useRef(backToFull);
  backToFullRef.current = backToFull;

  useEffect(() => {
    if (!visible || info?.audioOnly) {
      pipCoverSV.value = false;
      setPipCover(false);
    }
  }, [visible, info?.audioOnly, pipCoverSV]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('PipEnteredChanged', (entered: boolean) => {
      const active = visibleRef.current && !!infoRef.current?.url && !infoRef.current?.audioOnly;
      const nextCover = Boolean(entered && active);
      pipCoverSV.value = nextCover;
      setPipCover(nextCover);
    });
    const restoreSub = DeviceEventEmitter.addListener('PipRestoredToApp', () => {
      const active = visibleRef.current && !!infoRef.current?.url && !infoRef.current?.audioOnly;
      pipCoverSV.value = false;
      setPipCover(false);
      if (active) {
        backToFullRef.current();
      }
    });
    return () => {
      sub.remove();
      restoreSub.remove();
    };
  }, [pipCoverSV]);

  const sysToggleSeq = useMiniPlayerStore((s) => s.sysToggleSeq);
  useEffect(() => {
    if (sysToggleSeq === 0) return;
    const cur = useMiniPlayerStore.getState();
    if (!cur.visible || !cur.info?.url) return;
    const next = !cur.playing;
    cur.setPlaying(next);
    if (useWebMini) {
      try {
        webMiniRef.current?.postMessage(JSON.stringify({ type: next ? 'play' : 'pause' }));
      } catch {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sysToggleSeq]);

  const lowerUrl = String(info?.url || '').toLowerCase();
  const isNativeLive =
    !nativeExoDisabled &&
    !!info?.isLive &&
    !!info?.url &&
    (isRtmpUrl(lowerUrl) || lowerUrl.includes('.flv')) &&
    !!LiveExoView;
  const NativeLiveView = (LiveExoView || null) as React.ComponentType<{
    style?: any;
    url: string;
    onSize?: (e: any) => void;
    onError?: (e: any) => void;
    audioOnly?: boolean;
    paused?: boolean;
  }> | null;

  const capsuleRadioForegroundRef = useRef(false);
  const radioRetryUsedRef = useRef(false);

  const handleCapsuleRecordToggle = useCallback(async () => {
    const rr = useMiniPlayerStore.getState().info?.radioRefresh;
    if (!rr || recBusy) return;
    setRecBusy(true);
    try {
      if (isRecordingCapsule) {
        await stopOnMicRecordingSession('user');
      } else {
        await startOnMicRecordingSession(
          rr.member,
          rr.mode,
          useMiniPlayerStore.getState().info?.url,
        );
      }
    } catch (e: any) {
      showToast(String(e?.message || e || t('操作失败')));
    } finally {
      setRecBusy(false);
    }
  }, [isRecordingCapsule, recBusy, showToast, t]);

  const handleCapsuleClose = useCallback(() => {
    close();
    if (isRecordingCapsule) {
      showToast(t('关闭浮窗，录音仍在后台继续'));
    }
  }, [close, isRecordingCapsule, showToast, t]);

  useEffect(() => {
    radioRetryUsedRef.current = false;
  }, [visible, info?.radioRefresh?.member?.id, info?.radioRefresh?.mode]);

  useEffect(() => {
    if (!isAudioCapsule) {
      if (capsuleRadioForegroundRef.current) {
        capsuleRadioForegroundRef.current = false;
        if (getActiveAudioOwner() !== 'radio') {
          setRadioForegroundActive(false);
          if (getActiveAudioOwner() !== 'music' && !isNativeExoActive()) {
            stopRadioForeground();
          }
        }
      }
      return undefined;
    }
    let cancelled = false;
    capsuleRadioForegroundRef.current = true;
    const resolveForegroundMeta = (curInfo: NonNullable<typeof info>) => {
      const rr = curInfo.radioRefresh;
      const fgTitle = rr ? curInfo.title || rr.member.ownerName || '' : curInfo.title || t('听播');
      const fgArtist = rr
        ? rr.mode === 'small'
          ? t('小房间')
          : t('大房间')
        : curInfo.isLive
          ? t('成员直播')
          : t('录播');
      return { fgTitle, fgArtist };
    };
    if (playing) {
      setRadioForegroundActive(true);
      ensureNotificationPermission()
        .then(() => {
          const cur = useMiniPlayerStore.getState();
          if (cancelled || !cur.visible || !cur.playing || !cur.info?.audioOnly) return;
          const { fgTitle, fgArtist } = resolveForegroundMeta(cur.info);
          startRadioForeground(
            {
              title: fgTitle,
              artist: fgArtist,
              isPlaying: true,
              position: 0,
              duration: 0,
            },
            true,
          );
        })
        .catch(() => {});
    } else if (
      getActiveAudioOwner() !== 'radio' &&
      getActiveAudioOwner() !== 'music' &&
      !isNativeExoActive()
    ) {
      setRadioForegroundActive(true);
      if (info?.audioOnly) {
        const { fgTitle, fgArtist } = resolveForegroundMeta(info);
        startRadioForeground(
          {
            title: fgTitle,
            artist: fgArtist,
            isPlaying: false,
            position: 0,
            duration: 0,
          },
          true,
        );
      }
    }
    return () => {
      cancelled = true;
    };
  }, [isAudioCapsule, playing, info, t]);

  useEffect(() => {
    if (!isRadioCapsule || !playing || !info?.radioRefresh) return undefined;
    const { member, mode } = info.radioRefresh;
    const id = setInterval(
      () => {
        fetchMemberRadioStream(member, mode)
          .then((res) => {
            if (res.url) useMiniPlayerStore.getState().updateUrl(res.url);
          })
          .catch(() => {});
      },
      4.5 * 60 * 1000,
    );
    return () => clearInterval(id);
  }, [isRadioCapsule, playing, info?.radioRefresh]);

  useEffect(() => {
    if (!isAudioCapsule) return undefined;
    const offStop = onRadioStopRequested(() => {
      if (!isRadioForegroundActive()) return;
      const cur = useMiniPlayerStore.getState();
      if (cur.visible && cur.info?.audioOnly) cur.close();
    });
    const offCtrl = onRadioControlRequested((action) => {
      if (!isRadioForegroundActive()) return;
      const cur = useMiniPlayerStore.getState();
      if (!cur.visible || !cur.info?.audioOnly) return;
      if (action === 'stop') cur.close();
      else if (action === 'play_pause') cur.setPlaying(!cur.playing);
      else if (action === 'play' && !cur.playing) cur.setPlaying(true);
      else if (action === 'pause' && cur.playing) cur.setPlaying(false);
    });
    return () => {
      offStop();
      offCtrl();
    };
  }, [isAudioCapsule]);

  useEffect(
    () => () => {
      if (capsuleRadioForegroundRef.current) {
        capsuleRadioForegroundRef.current = false;
        if (getActiveAudioOwner() !== 'radio') {
          setRadioForegroundActive(false);
          if (getActiveAudioOwner() !== 'music' && !isNativeExoActive()) {
            stopRadioForeground();
          }
        }
      }
    },
    [],
  );

  const tryRefreshCapsuleStream = useCallback(
    (fallbackDetail: string) => {
      const rr = useMiniPlayerStore.getState().info?.radioRefresh;
      if (rr && !radioRetryUsedRef.current) {
        radioRetryUsedRef.current = true;
        void fetchMemberRadioStream(rr.member, rr.mode)
          .then((res) => {
            if (res.url) {
              setErrorMsg('');
              useMiniPlayerStore.getState().updateUrl(res.url);
              return;
            }
            setErrorMsg(t('小窗播放失败：{detail}', { detail: fallbackDetail.slice(0, 160) }));
          })
          .catch(() => {
            setErrorMsg(t('小窗播放失败：{detail}', { detail: fallbackDetail.slice(0, 160) }));
          });
        return;
      }
      setErrorMsg(t('小窗播放失败：{detail}', { detail: fallbackDetail.slice(0, 160) }));
    },
    [t],
  );

  const useWebMini = !!info?.web && !!info?.isLive && /^https?:\/\//i.test(lowerUrl);
  const webMiniRef = useRef<WebView>(null);
  const webHeaders = info?.web?.headers;
  const webVolumeBoost = Number(info?.web?.volumeBoost) || 1;
  const webMiniHtml = useMemo(
    () =>
      useWebMini
        ? getPlayerHtml(info.url, undefined, 0, false, (webHeaders || {}) as any, webVolumeBoost)
        : '',
    [useWebMini, info?.url, webHeaders, webVolumeBoost],
  );
  const handlePlayToggle = () => {
    const cur = useMiniPlayerStore.getState().playing;
    const next = !cur;
    useMiniPlayerStore.getState().setPlaying(next);
    if (useWebMini) {
      try {
        webMiniRef.current?.postMessage(JSON.stringify({ type: next ? 'play' : 'pause' }));
      } catch {}
    }
  };

  useEffect(() => {
    if (pipCover || winW < 240 || winH < 320) return;
    const targetW = info?.audioOnly ? capsuleW : boxW;
    const targetH = info?.audioOnly ? CAPSULE_H : boxHNow;
    const maxX = Math.max(6, winW - targetW - 6);
    const maxY = Math.max(minTop, winH - targetH - 6);
    const bx = Math.min(Math.max(6, basePos.current.x), maxX);
    const by = Math.min(Math.max(minTop, basePos.current.y), maxY);
    basePos.current = { x: bx, y: by };
    cancelAnimation(posX);
    cancelAnimation(posY);
    posX.value = bx;
    posY.value = by;
  }, [pipCover, scale, boxW, boxHNow, capsuleW, info?.audioOnly, winW, winH, minTop, posX, posY]);

  useEffect(() => {
    const liveFixed = !!info?.isLive && !info?.audioOnly;
    if (liveFixed) {
      const w0 = Number(info?.aspectW || 0);
      const h0 = Number(info?.aspectH || 0);
      const landscapeLive =
        typeof info?.isLandscape === 'boolean'
          ? info.isLandscape
          : !!info?.web || (w0 > 0 && h0 > 0 && w0 > h0);
      const ph = landscapeLive ? Math.round((W * 9) / 16) : Math.round((W * 16) / 9);
      boxHRef.current = ph;
      setBoxH(ph);
      setHasNatural(typeof info?.isLandscape === 'boolean' || !!info?.web);
      if (landscapeLive) setPipAspect(16, 9);
      else setPipAspect(9, 16);
      return;
    }
    const w = Number(info?.aspectW || 0);
    const h = Number(info?.aspectH || 0);
    if (!(w > 0 && h > 0)) {
      setHasNatural(false);
      return;
    }
    const rawH = Math.round((W * h) / w);
    if (rawH > 420) {
      boxHRef.current = H_MIN;
      setBoxH(H_MIN);
      setHasNatural(false);
    } else {
      const hh = Math.max(H_MIN, rawH);
      boxHRef.current = hh;
      setBoxH(hh);
      setHasNatural(true);
    }
    setPipAspect(w, h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.url, info?.aspectW, info?.aspectH, info?.isLandscape]);

  if (!visible || !info) return null;

  const miniRadius = pipCover ? 0 : info.audioOnly ? CAPSULE_H / 2 : MINI_VIDEO_RADIUS;

  return (
    <>
      <Reanimated.View
        style={[
          styles.wrap,
          pipCover && styles.wrapPiPFull,
          {
            left: 0,
            top: 0,
            ...(pipCover
              ? { right: 0, bottom: 0, width: undefined, height: undefined }
              : {
                  right: undefined,
                  bottom: undefined,
                  width: info.audioOnly ? capsuleW : boxW,
                  height: info.audioOnly ? CAPSULE_H : boxHNow,
                }),
          },
          posAnimatedStyle,
        ]}
      >
        <SquircleView
          pointerEvents="none"
          radius={miniRadius}
          clipOutline={!pipCover}
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: info.audioOnly ? palette.surfaceGlassStrong : '#000',
              borderWidth: pipCover ? 0 : StyleSheet.hairlineWidth,
              borderColor: info.audioOnly ? palette.hairline : 'rgba(255,255,255,0.22)',
              elevation: pipCover ? 9999 : 8,
            },
          ]}
        >
          <View
            pointerEvents="none"
            style={
              info.audioOnly ? [StyleSheet.absoluteFill, { opacity: 0 }] : StyleSheet.absoluteFill
            }
          >
            {useWebMini ? (
              <WebView
                ref={webMiniRef}
                key={info.url}
                source={{ html: webMiniHtml }}
                style={StyleSheet.absoluteFill}
                javaScriptEnabled
                domStorageEnabled
                allowsInlineMediaPlayback
                mediaPlaybackRequiresUserAction={false}
                originWhitelist={['*']}
                mixedContentMode="always"
                onMessage={(e) => {
                  try {
                    const d = JSON.parse(e.nativeEvent.data);
                    if (d.type === 'videosize') {
                      applyContentSize(Number(d.width) || 0, Number(d.height) || 0);
                    } else if (d.type === 'progress') {
                      const t = Number(d.time) || 0;
                      if (Number.isFinite(t) && t > 0)
                        useMiniPlayerStore.getState().setCurrentPos(t);
                    }
                  } catch {}
                }}
              />
            ) : isNativeLive && NativeLiveView ? (
              <NativeLiveView
                key={info.url}
                style={StyleSheet.absoluteFill}
                url={info.url}
                paused={!playing}
                audioOnly={!!info.audioOnly}
                onSize={(e) => {
                  const ne = e?.nativeEvent || {};
                  const w = Number(ne.visualWidth) || Number(ne.width) || 0;
                  const h = Number(ne.visualHeight) || Number(ne.height) || 0;
                  applyContentSize(
                    w,
                    h,
                    typeof ne.isLandscape === 'boolean' ? ne.isLandscape : undefined,
                  );
                }}
                onError={(e: any) =>
                  tryRefreshCapsuleStream(String(e?.nativeEvent?.message || 'live error'))
                }
              />
            ) : (
              <Video
                ref={videoRef}
                key={`${info.url}-${info.position || 0}`}
                source={{
                  uri: info.url,
                  headers: {
                    'User-Agent': USER_AGENT,
                    Referer: 'https://h5.48.cn/',
                    Origin: 'https://h5.48.cn',
                  },
                }}
                style={StyleSheet.absoluteFill}
                viewType={ViewType.TEXTURE}
                resizeMode={pipCover || hasNatural || scale !== 1 ? 'contain' : 'cover'}
                paused={!playing}
                playInBackground
                playWhenInactive
                ignoreSilentSwitch="ignore"
                onLoad={(e) => {
                  const ns = e?.naturalSize;
                  if (ns && Number(ns.width) > 0 && Number(ns.height) > 0) {
                    applyContentSize(Number(ns.width), Number(ns.height));
                  } else {
                    setHasNatural(false);
                  }

                  const t = Number(info.position) || 0;

                  if (t > 1 && !seekedRef.current && !info.isLive && videoRef.current?.seek) {
                    seekedRef.current = true;
                    videoRef.current.seek(t);
                  }
                }}
                onProgress={(e: any) => {
                  const t = Number(e?.currentTime) || 0;
                  if (!info.isLive && t > 0) useMiniPlayerStore.getState().setCurrentPos(t);
                }}
                onEnd={() => setPlaying(false)}
                onError={(event) => {
                  tryRefreshCapsuleStream(JSON.stringify(event?.error || event));
                }}
              />
            )}
          </View>
          {errorMsg ? (
            <View
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: 'rgba(0,0,0,0.7)',
                  justifyContent: 'center',
                  alignItems: 'center',
                  padding: 8,
                },
              ]}
              pointerEvents="none"
            >
              <MaterialCommunityIcons name="alert-circle-outline" size={20} color="#ff6b6b" />
              <Text
                style={{
                  color: '#fff',
                  fontSize: 10,
                  fontFamily: fontFamily.system,
                  marginTop: 4,
                  textAlign: 'center',
                }}
              >
                {errorMsg}
              </Text>
            </View>
          ) : null}

          {!info.audioOnly ? (
            <View
              nativeID="yaya.pip.overlay"
              collapsable={false}
              style={[styles.titleBar, controlsVisible && !pipCover ? null : styles.hiddenLayer]}
              pointerEvents="none"
            >
              <Text style={styles.title} numberOfLines={1}>
                {info.title}
              </Text>
            </View>
          ) : null}
        </SquircleView>

        {!info.audioOnly ? (
          <GestureDetector gesture={videoGesture}>
            <View collapsable={false} pointerEvents="auto" style={styles.dragLayer} />
          </GestureDetector>
        ) : (
          <View collapsable={false} pointerEvents="none" style={styles.dragLayer} />
        )}
      </Reanimated.View>

      {!pipCover && info.audioOnly ? (
        <GestureDetector gesture={capsulePan}>
          <Reanimated.View
            nativeID="yaya.pip.overlay"
            collapsable={false}
            pointerEvents="auto"
            style={[
              StyleSheet.absoluteFill,
              {
                left: 0,
                top: 0,
                width: capsuleW,
                height: CAPSULE_H,
                zIndex: 1002,
                elevation: 24,
              },
              posAnimatedStyle,
            ]}
          >
            <View style={styles.capsuleRow} pointerEvents="box-none">
              <ScalePressable
                pressedScale={0.97}
                activeOpacity={0.85}
                style={styles.capsuleTapArea}
                onPress={backToFull}
              >
                <MaterialCommunityIcons
                  name={
                    isRecordingCapsule
                      ? 'record-circle'
                      : isRadioCapsule
                        ? 'microphone'
                        : 'headphones'
                  }
                  size={12}
                  color={isRecordingCapsule ? palette.danger : palette.tint}
                />
                <Text style={[styles.capsuleTitle, { color: palette.label }]} numberOfLines={1}>
                  {info.title}
                </Text>
              </ScalePressable>
              {isRadioCapsule && Platform.OS === 'android' ? (
                <ScalePressable
                  pressedScale={0.88}
                  disabled={recBusy}
                  onPress={() => void handleCapsuleRecordToggle()}
                  hitSlop={CAPSULE_BTN_HIT_SLOP}
                  style={styles.capsuleActionBtn}
                  accessibilityRole="button"
                  accessibilityLabel={isRecordingCapsule ? t('停止录制') : t('录制')}
                >
                  <MaterialCommunityIcons
                    name={isRecordingCapsule ? 'stop-circle' : 'record-circle-outline'}
                    size={16}
                    color={isRecordingCapsule ? palette.danger : palette.labelSecondary}
                  />
                </ScalePressable>
              ) : null}
              <ScalePressable
                pressedScale={0.88}
                onPress={handlePlayToggle}
                hitSlop={CAPSULE_BTN_HIT_SLOP}
                style={styles.capsuleActionBtn}
                accessibilityRole="button"
                accessibilityLabel={playing ? t('暂停') : t('播放')}
              >
                <MaterialCommunityIcons
                  name={playing ? 'pause' : 'play'}
                  size={16}
                  color={palette.label}
                />
              </ScalePressable>

              <ScalePressable
                pressedScale={0.88}
                onPress={handleCapsuleClose}
                hitSlop={CAPSULE_CLOSE_HIT_SLOP}
                style={[styles.capsuleActionBtn, styles.capsuleCloseBtn]}
                accessibilityRole="button"
                accessibilityLabel={t('关闭')}
              >
                <MaterialCommunityIcons name="close" size={14} color={palette.labelSecondary} />
              </ScalePressable>
            </View>
          </Reanimated.View>
        </GestureDetector>
      ) : (
        <Reanimated.View
          nativeID="yaya.pip.overlay"
          collapsable={false}
          pointerEvents={pipCover ? 'none' : 'box-none'}
          style={[
            StyleSheet.absoluteFill,
            pipCover
              ? {
                  left: 0,
                  top: 0,
                  right: 0,
                  bottom: 0,
                  width: undefined,
                  height: undefined,
                  zIndex: 9999,
                  elevation: 9999,
                }
              : [
                  {
                    left: 0,
                    top: 0,
                    right: undefined,
                    bottom: undefined,
                    width: info.audioOnly ? capsuleW : boxW,
                    height: info.audioOnly ? CAPSULE_H : boxHNow,
                    zIndex: 1002,
                    elevation: 24,
                  },
                  posAnimatedStyle,
                ],
          ]}
        >
          {info.audioOnly ? (
            <View style={[styles.capsuleRow, styles.hiddenLayer]} pointerEvents="none" />
          ) : (
            <>
              <ScalePressable
                pressedScale={0.9}
                style={[styles.closeBtn, pipCover ? styles.hiddenLayer : null]}
                disabled={pipCover}
                onPress={close}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <MaterialCommunityIcons name="close" size={14} color="#fff" />
              </ScalePressable>
              <ScalePressable
                pressedScale={0.9}
                style={[styles.expandBtn, pipCover ? styles.hiddenLayer : null]}
                disabled={pipCover}
                onPress={backToFull}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <MaterialCommunityIcons name="crop-free" size={13} color="#fff" />
              </ScalePressable>
              <View
                style={[styles.centerRow, controlsVisible && !pipCover ? null : styles.hiddenLayer]}
                pointerEvents={controlsVisible && !pipCover ? 'box-none' : 'none'}
              >
                <ScalePressable
                  pressedScale={0.9}
                  style={styles.playBtn}
                  onPress={handlePlayToggle}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                >
                  <MaterialCommunityIcons
                    name={playing ? 'pause' : 'play'}
                    size={16}
                    color="#fff"
                  />
                </ScalePressable>
              </View>
            </>
          )}
        </Reanimated.View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  capsuleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 10,
    paddingRight: 6,
  },
  capsuleTapArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    height: '100%',
  },
  capsuleActionBtn: {
    width: 30,
    height: 36,
    borderRadius: 15,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  capsuleCloseBtn: {
    marginLeft: 2,
  },
  capsuleTitle: { flex: 1, fontSize: 11, fontFamily: fontFamily.system, fontWeight: '600' },

  hiddenLayer: { opacity: 0 },
  wrap: {
    position: 'absolute',
    backgroundColor: 'transparent',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    zIndex: 999,
  },

  wrapPiPFull: {
    elevation: 9999,
    zIndex: 9999,
  },

  dragLayer: {
    position: 'absolute',
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    elevation: 16,
    zIndex: 6,
    backgroundColor: 'transparent',
  },
  titleBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 14,
    paddingTop: 16,
    paddingBottom: 8,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  title: { color: '#fff', fontSize: 10, fontFamily: fontFamily.system, fontWeight: '700' },

  closeBtn: {
    position: 'absolute',
    top: 8,
    left: 8,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.42)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  expandBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.42)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  centerRow: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.44)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
