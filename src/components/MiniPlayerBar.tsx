import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  Easing as REasing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import { trackIdentityKey, useMusicPlayerStore } from '../store/musicPlayerStore';
import { usePalette, makeShadows } from '../theme';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useSystemInsets } from '../hooks/useSafeAreaInsets';
import { getMiniPlayerBottomOffset } from '../utils/safeAreaLayout';
import { typography } from '../theme/typography';
import { normalizeImageHost } from '../utils/imageThumb';
import { MusicEngine } from '../services/musicPlayer';
import CoverArt from './CoverArt';
import { ScalePressable } from './Motion';
import { useI18n } from '../i18n';
import { formatTrackSubtitle } from '../utils/format';
import { computeTightLyricFontSize } from '../utils/lyricFit';
import { hapticLight, hapticSelection } from '../utils/haptics';
import { GlassSurface } from '../components/GlassSurface';

const ENTER_SPRING = { damping: 24, stiffness: 320, mass: 0.74 };
const RESET_SPRING = { damping: 22, stiffness: 340, mass: 0.72 };
const COVER_SPRING = { damping: 20, stiffness: 280, mass: 0.72 };

const MiniProgressLine = React.memo(function MiniProgressLine({
  tintColor,
  trackColor,
  bufferColor,
}: {
  tintColor: string;
  trackColor: string;
  bufferColor: string;
}) {
  const duration = useMusicPlayerStore((s) => s.duration);
  const position = useMusicPlayerStore((s) => s.position);
  const buffered = useMusicPlayerStore((s) => s.buffered);

  const progress = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const bufRatio = duration > 0 ? Math.min(1, Math.max(progress, buffered / duration)) : progress;

  const { reduceMotion } = useAccessibilityPrefs();
  const displayPos = useSharedValue(progress);
  useEffect(() => {
    displayPos.value = reduceMotion
      ? progress
      : withTiming(progress, { duration: 200, easing: REasing.inOut(REasing.quad) });
  }, [progress, reduceMotion, displayPos]);

  const fillAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: displayPos.value }],
  }));

  return (
    <View pointerEvents="none" style={[styles.progressTrack, { backgroundColor: trackColor }]}>
      {bufRatio > 0 ? (
        <View
          style={[
            styles.progressBuffer,
            { backgroundColor: bufferColor, width: `${bufRatio * 100}%` as any },
          ]}
        />
      ) : null}
      <Reanimated.View
        style={[
          styles.progressFill,
          {
            backgroundColor: tintColor,
            transformOrigin: 'left',
          },
          fillAnimatedStyle,
        ]}
      />
    </View>
  );
});

function findLyricIndex(lyrics: ReadonlyArray<{ time: number }>, targetTime: number): number {
  let lo = 0;
  let hi = lyrics.length - 1;
  let hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].time <= targetTime) {
      hit = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hit;
}

const MiniLyricSubtitle = React.memo(function MiniLyricSubtitle({
  fallback,
  color,
}: {
  fallback: string;
  color: string;
}) {
  const lyrics = useMusicPlayerStore((s) => s.lyrics);
  const lyricOffset = useMusicPlayerStore((s) => {
    const k = trackIdentityKey(s.queue[s.currentIndex]);
    return k ? Number(s.lyricOffsets?.[k]) || 0 : 0;
  });
  const playbackState = useMusicPlayerStore((s) => s.playbackState);
  const pausedPos = useMusicPlayerStore((s) =>
    s.playbackState !== 'playing' && s.playbackState !== 'loading' ? s.position : 0,
  );
  const [lyricIdx, setLyricIdx] = useState(-1);
  const [boxWidth, setBoxWidth] = useState(0);
  const lyricAnchor = useRef({ pos: 0, at: Date.now(), last: -1 });

  useEffect(() => {
    if (!lyrics.length || playbackState === 'idle') {
      setLyricIdx(-1);
      return undefined;
    }
    if (playbackState !== 'playing' && playbackState !== 'loading') {
      setLyricIdx(findLyricIndex(lyrics, Math.max(0, pausedPos + lyricOffset)));
      return undefined;
    }
    const initPos = Number(useMusicPlayerStore.getState().position) || 0;
    lyricAnchor.current = { pos: initPos, at: Date.now(), last: initPos };

    let timer: ReturnType<typeof setInterval> | null = null;
    const isForeground = () => !AppState.currentState || AppState.currentState === 'active';
    const tick = () => {
      if (!isForeground()) return;
      const st = useMusicPlayerStore.getState();
      const list = st.lyrics;
      if (!list.length) {
        setLyricIdx((v) => (v === -1 ? v : -1));
        return;
      }
      const pos = Number(st.position) || 0;
      const anchor = lyricAnchor.current;
      if (pos !== anchor.last) {
        lyricAnchor.current = { pos, at: Date.now(), last: pos };
      }
      const curAnchor = lyricAnchor.current;
      const playing = st.playbackState === 'playing' || st.playbackState === 'loading';
      const est = playing ? curAnchor.pos + (Date.now() - curAnchor.at) / 1000 : pos;
      const curKey = trackIdentityKey(st.queue[st.currentIndex]);
      const curOffset = curKey ? Number(st.lyricOffsets?.[curKey]) || 0 : 0;
      const hit = findLyricIndex(list, Math.max(0, Math.max(pos, est) + curOffset));
      setLyricIdx((v) => (v === hit ? v : hit));
    };
    const startTicker = () => {
      if (!isForeground()) return;
      tick();
      if (!timer) timer = setInterval(tick, 500);
    };
    const stopTicker = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    startTicker();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') startTicker();
      else stopTicker();
    });
    return () => {
      appSub.remove();
      stopTicker();
    };
  }, [lyrics, lyricOffset, playbackState, pausedPos]);

  const handleLayout = useCallback((e: { nativeEvent: { layout: { width: number } } }) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w > 0) setBoxWidth((prev) => (prev === w ? prev : w));
  }, []);

  const lyricText = lyricIdx >= 0 ? String(lyrics[lyricIdx]?.text || '').trim() : '';
  const { fontSize, lineHeight } = lyricText
    ? computeTightLyricFontSize(lyricText, boxWidth, { min: 8, max: 13, edgeReserve: 0.5 })
    : { fontSize: 12, lineHeight: 16 };

  return (
    <View style={styles.lyricBox} onLayout={handleLayout}>
      {lyricText ? (
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          allowFontScaling={false}
          style={[
            typography.caption1,
            {
              color,
              fontSize,
              lineHeight,
              letterSpacing: 0,
              includeFontPadding: false,
            },
          ]}
        >
          {lyricText}
        </Text>
      ) : (
        <Text
          numberOfLines={1}
          style={[
            typography.caption1,
            {
              color,
              lineHeight: 16,
              includeFontPadding: false,
            },
          ]}
        >
          {fallback}
        </Text>
      )}
    </View>
  );
});

interface Props {
  onOpenFullScreen?: () => void;
  bottomOffset?: number;
}

export default React.memo(function MiniPlayerBar({ onOpenFullScreen, bottomOffset }: Props) {
  const palette = usePalette();
  const shadows = makeShadows(palette.name === 'dark');
  const { reduceMotion } = useAccessibilityPrefs();
  const { navMode, ...insets } = useSystemInsets();
  const { t } = useI18n();
  const track = useMusicPlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const playbackState = useMusicPlayerStore((s) => s.playbackState);
  const buffering = useMusicPlayerStore((s) => s.buffering);

  const isVisible = Boolean(track && playbackState !== 'idle');
  const isLoading = playbackState === 'loading' || (playbackState === 'playing' && buffering);
  const isError = playbackState === 'error';
  const showPause = playbackState === 'playing' || playbackState === 'loading';

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const onOpenFullScreenRef = useRef(onOpenFullScreen);
  useEffect(() => {
    onOpenFullScreenRef.current = onOpenFullScreen;
  }, [onOpenFullScreen]);

  const enterY = useSharedValue(isVisible && !reduceMotion ? 22 : 0);
  const enterScale = useSharedValue(isVisible && !reduceMotion ? 0.96 : 1);
  const enterOpacity = useSharedValue(isVisible && !reduceMotion ? 0 : 1);
  const dragY = useSharedValue(0);
  const dragX = useSharedValue(0);
  const gestureAxis = useSharedValue<0 | 1 | 2>(0);
  const coverScale = useSharedValue(playbackState === 'playing' ? 1 : 0.92);
  const reduceMotionSV = useSharedValue(reduceMotion);

  useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);

  useEffect(() => {
    if (!isVisible) {
      enterY.value = reduceMotion ? 0 : 22;
      enterScale.value = reduceMotion ? 1 : 0.96;
      enterOpacity.value = reduceMotion ? 1 : 0;
      dragY.value = 0;
      dragX.value = 0;
      return;
    }
    if (reduceMotion) {
      enterY.value = 0;
      enterScale.value = 1;
      enterOpacity.value = 1;
      return;
    }
    enterY.value = 22;
    enterScale.value = 0.96;
    enterOpacity.value = 0;
    enterY.value = withSpring(0, ENTER_SPRING);
    enterScale.value = withSpring(1, ENTER_SPRING);
    enterOpacity.value = withTiming(1, { duration: 200, easing: REasing.out(REasing.cubic) });
  }, [dragX, dragY, enterOpacity, enterScale, enterY, isVisible, reduceMotion]);

  useEffect(() => {
    const target = playbackState === 'playing' ? 1 : 0.92;
    coverScale.value = reduceMotion ? target : withSpring(target, COVER_SPRING);
  }, [coverScale, playbackState, reduceMotion]);

  const handleSwipeOpen = useCallback(() => {
    if (!mountedRef.current || !onOpenFullScreenRef.current) return;
    hapticLight();
    onOpenFullScreenRef.current();
  }, []);

  const handleSwipeNext = useCallback(() => {
    if (!mountedRef.current) return;
    hapticSelection();
    void MusicEngine.next().catch(() => {});
  }, []);

  const handleSwipePrev = useCallback(() => {
    if (!mountedRef.current) return;
    hapticSelection();
    void MusicEngine.prev().catch(() => {});
  }, []);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-10, 10])
        .activeOffsetY([-8, 24])
        .maxPointers(1)
        .onBegin(() => {
          'worklet';
          gestureAxis.value = 0;
        })
        .onUpdate((e) => {
          'worklet';
          if (gestureAxis.value === 0) {
            const absX = Math.abs(e.translationX);
            const absY = Math.abs(e.translationY);
            if (absY >= 6 || absX >= 6) {
              if (e.translationY < 0 && absY >= absX * 1.1) {
                gestureAxis.value = 1;
              } else if (absX > absY * 1.1) {
                gestureAxis.value = 2;
              }
            }
          }
          if (reduceMotionSV.value) return;
          if (gestureAxis.value === 1) {
            const rawY = e.translationY;
            dragY.value =
              rawY < 0
                ? -Math.min(48, Math.pow(Math.abs(rawY), 0.86) * 1.15)
                : Math.min(4, rawY * 0.12);
          } else if (gestureAxis.value === 2) {
            const rawX = e.translationX;
            const sign = rawX < 0 ? -1 : 1;
            const absX = Math.abs(rawX);
            dragX.value =
              sign * Math.min(28, absX <= 28 ? absX * 0.65 : 18.2 + (absX - 28) * 0.18);
          }
        })
        .onEnd((e) => {
          'worklet';
          const axis = gestureAxis.value;
          const isVertical =
            axis === 1 || (axis === 0 && Math.abs(e.translationY) > Math.abs(e.translationX));
          if (isVertical && (e.translationY < -26 || (e.translationY < 0 && e.velocityY < -420))) {
            runOnJS(handleSwipeOpen)();
          } else if (
            !isVertical &&
            (e.translationX < -42 || (e.translationX < 0 && e.velocityX < -500))
          ) {
            runOnJS(handleSwipeNext)();
          } else if (
            !isVertical &&
            (e.translationX > 42 || (e.translationX > 0 && e.velocityX > 500))
          ) {
            runOnJS(handleSwipePrev)();
          }
        })
        .onFinalize(() => {
          'worklet';
          gestureAxis.value = 0;
          if (reduceMotionSV.value) {
            dragY.value = 0;
            dragX.value = 0;
            return;
          }
          dragY.value = withSpring(0, RESET_SPRING);
          dragX.value = withSpring(0, RESET_SPRING);
        }),
    [dragX, dragY, gestureAxis, handleSwipeNext, handleSwipeOpen, handleSwipePrev, reduceMotionSV],
  );

  const barAnimatedStyle = useAnimatedStyle(() => {
    const lift = Math.min(1, Math.max(0, -dragY.value / 36));
    return {
      opacity: Math.min(1, Math.max(0, enterOpacity.value)),
      transform: [
        { translateY: enterY.value + dragY.value },
        { scale: enterScale.value * (1 + lift * 0.022) },
      ],
    };
  });

  const infoAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: dragX.value }],
  }));

  const coverAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: coverScale.value }],
  }));

  const rawCover = (track?.coverUrl || track?.cover || track?.thumbPath || '') as string;
  const coverUri = useMemo(
    () =>
      rawCover
        ? rawCover.startsWith('http')
          ? normalizeImageHost(rawCover)
          : `https://source.48.cn${rawCover.startsWith('/') ? rawCover : '/' + rawCover}`
        : '',
    [rawCover],
  );

  const handleToggle = useCallback(() => {
    try {
      const curState = useMusicPlayerStore.getState().playbackState;
      if (curState === 'loading') {
        MusicEngine.stop();
        return;
      }
      if (curState === 'error') {
        void MusicEngine.resume();
        return;
      }
      MusicEngine.togglePause();
    } catch {}
  }, []);

  const handlePrev = useCallback(() => {
    void MusicEngine.prev().catch(() => {});
  }, []);
  const handleNext = useCallback(() => {
    void MusicEngine.next().catch(() => {});
  }, []);
  const handleClose = useCallback(() => {
    useMusicPlayerStore.getState().dismissMiniBar();
  }, []);

  if (!isVisible || !track) return null;

  const computedBottom =
    bottomOffset ?? getMiniPlayerBottomOffset(insets, navMode, false, Platform.OS);

  return (
    <GestureDetector gesture={panGesture}>
      <Reanimated.View
        style={[
          styles.barWrap,
          Platform.OS === 'ios' ? shadows.md : null,
          { bottom: computedBottom },
          barAnimatedStyle,
        ]}
      >
        <GlassSurface
          radius={24}
          role="dock"
          frostedOnly={Platform.OS === 'android'}
          tintColor={palette.name === 'dark' ? 'rgba(26,26,36,0.90)' : 'rgba(255,255,255,0.90)'}
          style={[
            styles.bar,
            {
              backgroundColor: 'transparent',
              borderColor:
                palette.name === 'dark' ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.88)',
            },
          ]}
        >
          <Pressable onPress={onOpenFullScreen} style={styles.row}>
            <Reanimated.View style={[styles.cover, coverAnimatedStyle]}>
              <CoverArt
                uri={coverUri || undefined}
                title={track.title || '♪'}
                size={42}
                borderRadius={12}
                thumbnail={120}
              />
            </Reanimated.View>
            <Reanimated.View style={[styles.info, infoAnimatedStyle]}>
              <Text
                numberOfLines={1}
                style={[
                  typography.subhead,
                  { color: palette.label, fontWeight: '700', lineHeight: 18 },
                ]}
              >
                {track.title || t('未知')}
              </Text>
              <MiniLyricSubtitle
                fallback={formatTrackSubtitle(track) || t('官方音乐')}
                color={palette.labelSecondary}
              />
            </Reanimated.View>
            <View style={styles.actions}>
              <ScalePressable
                onPress={handlePrev}
                pressedScale={0.88}
                hitSlop={6}
                style={styles.smallCtrlBtn}
                accessibilityRole="button"
                accessibilityLabel={t('上一首')}
              >
                <Icon name="skip-previous" size={21} color={palette.label} />
              </ScalePressable>
              <ScalePressable
                onPress={handleToggle}
                pressedScale={0.9}
                hitSlop={4}
                style={[styles.playBtn, { backgroundColor: palette.tintSoft }]}
                accessibilityRole="button"
                accessibilityLabel={isLoading ? t('取消') : showPause ? t('暂停') : t('播放')}
              >
                {isLoading ? (
                  <ActivityIndicator size="small" color={palette.tint} />
                ) : (
                  <Icon
                    name={isError ? 'refresh' : showPause ? 'pause' : 'play'}
                    size={20}
                    color={isError ? palette.danger : palette.tint}
                  />
                )}
              </ScalePressable>
              <ScalePressable
                onPress={handleNext}
                pressedScale={0.88}
                hitSlop={6}
                style={styles.smallCtrlBtn}
                accessibilityRole="button"
                accessibilityLabel={t('下一首')}
              >
                <Icon name="skip-next" size={21} color={palette.label} />
              </ScalePressable>
              <View style={[styles.closeDivider, { backgroundColor: palette.separator }]} />
              <ScalePressable
                onPress={handleClose}
                pressedScale={0.86}
                hitSlop={8}
                style={styles.closeBtn}
                accessibilityRole="button"
                accessibilityLabel={t('隐藏播放栏')}
              >
                <Icon name="close" size={17} color={palette.labelTertiary} />
              </ScalePressable>
            </View>
          </Pressable>

          <MiniProgressLine
            tintColor={palette.tint}
            trackColor={palette.fill3}
            bufferColor={
              palette.name === 'dark' ? 'rgba(255,255,255,0.22)' : 'rgba(18,22,36,0.14)'
            }
          />
        </GlassSurface>
      </Reanimated.View>
    </GestureDetector>
  );
});

const styles = StyleSheet.create({
  barWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
  },
  bar: {
    borderRadius: 24,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    paddingBottom: 10,
    paddingHorizontal: 8,
    overflow: 'hidden',
  },
  progressTrack: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    height: 2.5,
    borderRadius: 2,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  progressBuffer: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  progressFill: {
    ...StyleSheet.absoluteFillObject,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 0 },
  cover: {
    width: 42,
    height: 42,
    borderRadius: 12,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  info: { flex: 1, minWidth: 0 },
  lyricBox: { width: '100%' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  playBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    borderCurve: 'continuous',
  },
  smallCtrlBtn: {
    width: 30,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    borderCurve: 'continuous',
  },
  closeDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
    marginHorizontal: 1,
  },
  closeBtn: {
    width: 24,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    borderCurve: 'continuous',
  },
});
