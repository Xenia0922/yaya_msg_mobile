import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  cancelAnimation,
  Easing as REasing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import * as MusicPlayerStoreMod from '../store/musicPlayerStore';
import { useMusicCacheStore } from '../store/musicCacheStore';
import { useUiStore } from '../store';
import {
  MusicEngine,
  getMusicHeadersForUrl,
  getTrackPlayableUrlSync,
} from '../services/musicPlayer';
import { lyricIndexAt, lyricTimeForIndex } from '../utils/lyrics';
import { AppleBottomSheet } from './AppleSheet';
import CoverArt from './CoverArt';
import { NetworkImage } from './NetworkImage';
import { ScalePressable, SpringIconPop } from './Motion';
import { usePalette, radii, spacing, fontFamily } from '../theme';
import { APPLE_SPRING_SHEET, APPLE_SPRING_SNAPPY, APPLE_SPRING_STANDARD } from '../theme/motion';
import { typography } from '../theme/typography';
import { useI18n } from '../i18n';
import { formatTrackSubtitle } from '../utils/format';
import { hapticLight, hapticSelection, hapticSuccess } from '../utils/haptics';
import { normalizeImageHost } from '../utils/imageThumb';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { setBlurFreeze } from '../utils/blurFreeze';
import { IosAirPlayButton, isIosAirPlayAvailable } from '../native/IosAirPlayButton';
import { GlassSurface } from './GlassSurface';
import { isOfficialIosLiquidGlassSupported } from '../native/IosLiquidGlassView';

const { trackIdentityKey, useMusicPlayerStore } = MusicPlayerStoreMod;
type LyricLine = MusicPlayerStoreMod.LyricLine;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatCountdown(msRemaining: number): string {
  const sec = Math.max(0, Math.ceil(msRemaining / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const FALLBACK_SPEED_CYCLE = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0] as const;
function nextPlaybackSpeed(cur: number): number {
  const helper = (MusicPlayerStoreMod as { getNextMusicSpeed?: (speed: number) => number })
    .getNextMusicSpeed;
  if (typeof helper === 'function') return helper(cur);
  const options =
    (MusicPlayerStoreMod as { MUSIC_SPEED_OPTIONS?: readonly number[] }).MUSIC_SPEED_OPTIONS ??
    FALLBACK_SPEED_CYCLE;
  const idx = options.findIndex((x) => Math.abs(x - cur) < 0.05);
  return options[(idx + 1) % options.length] ?? 1.0;
}

const PLAYER_PULL_DISMISS_DY = 92;
const PLAYER_PULL_DISMISS_VY = 650;
const PLAYER_RUBBER_LIMIT = 44;
const COVER_SWIPE_DX = 48;
const COVER_SWIPE_VX = 550;
const QUEUE_ROW_HEIGHT = 60;

interface FullScreenProgressBarProps {
  tintColor: string;
  bufferingText: string;
  compact?: boolean;
}

const FullScreenPosTimeText = React.memo(function FullScreenPosTimeText({
  isScrubbing,
  scrubSec,
}: {
  isScrubbing: boolean;
  scrubSec: number;
}) {
  const posSec = useMusicPlayerStore((s) => Math.floor(s.position));
  return (
    <Text style={[styles.progTime, isScrubbing && { color: '#FFFFFF', fontWeight: '700' }]}>
      {formatTime(isScrubbing ? scrubSec : posSec)}
    </Text>
  );
});

const FullScreenProgressBar = React.memo(function FullScreenProgressBar({
  tintColor,
  bufferingText,
  compact = false,
}: FullScreenProgressBarProps) {
  const { reduceMotion } = useAccessibilityPrefs();
  const duration = useMusicPlayerStore((s) => s.duration);
  const buffering = useMusicPlayerStore((s) => s.buffering);
  const playbackState = useMusicPlayerStore((s) => s.playbackState);

  const trackWidthSV = useSharedValue(0);
  const progressSV = useSharedValue(0);
  const bufferedSV = useSharedValue(0);
  const dragRatioSV = useSharedValue(0);
  const isDraggingSV = useSharedValue(false);
  const thumbScaleSV = useSharedValue(1);
  const durationSV = useSharedValue(duration);
  const lastScrubSecSV = useSharedValue(-1);
  const reduceMotionSV = useSharedValue(reduceMotion);

  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubSec, setScrubSec] = useState(0);

  useEffect(() => {
    durationSV.value = duration;
  }, [duration, durationSV]);

  useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);

  useEffect(() => {
    const sync = (st: ReturnType<typeof useMusicPlayerStore.getState>) => {
      if (st.duration <= 0) {
        progressSV.value = 0;
        bufferedSV.value = 0;
        return;
      }
      const p = Math.min(1, Math.max(0, st.position / st.duration));
      const b = Math.min(1, Math.max(p, st.buffered / st.duration));
      progressSV.value = p;
      bufferedSV.value = b;
    };
    sync(useMusicPlayerStore.getState());
    return useMusicPlayerStore.subscribe((st, prev) => {
      if (
        st.position !== prev.position ||
        st.duration !== prev.duration ||
        st.buffered !== prev.buffered
      ) {
        sync(st);
      }
    });
  }, [bufferedSV, progressSV]);

  const handleScrubStart = useCallback((ratio: number) => {
    hapticSelection();
    setIsScrubbing(true);
    setScrubSec(Math.floor(Math.max(0, ratio) * (useMusicPlayerStore.getState().duration || 0)));
  }, []);

  const handleScrubSec = useCallback((sec: number) => {
    setScrubSec(sec);
  }, []);

  const handleScrubEnd = useCallback((ratio: number, shouldSeek: boolean) => {
    const dur = useMusicPlayerStore.getState().duration;
    if (shouldSeek && dur > 0) {
      const target = Math.max(0, Math.min(1, ratio)) * dur;
      const st = useMusicPlayerStore.getState();
      st.setSeekTarget(target);
      st.setPosition(target);
    }
    setIsScrubbing(false);
  }, []);

  const scrubGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .hitSlop({ top: 10, bottom: 10 })
        .onBegin((e) => {
          'worklet';
          const w = trackWidthSV.value;
          if (w < 2) return;
          const r = Math.max(0, Math.min(1, e.x / w));
          isDraggingSV.value = true;
          dragRatioSV.value = r;
          lastScrubSecSV.value = Math.floor(r * durationSV.value);
          thumbScaleSV.value = reduceMotionSV.value ? 1.2 : withSpring(1.38, APPLE_SPRING_SNAPPY);
          scheduleOnRN(handleScrubStart, r);
        })
        .onUpdate((e) => {
          'worklet';
          const w = trackWidthSV.value;
          if (w < 2 || !isDraggingSV.value) return;
          const r = Math.max(0, Math.min(1, e.x / w));
          dragRatioSV.value = r;
          const sec = Math.floor(r * durationSV.value);
          if (sec !== lastScrubSecSV.value) {
            lastScrubSecSV.value = sec;
            scheduleOnRN(handleScrubSec, sec);
          }
        })
        .onEnd((e, success) => {
          'worklet';
          if (!isDraggingSV.value) return;
          const w = trackWidthSV.value;
          const r = w >= 2 ? Math.max(0, Math.min(1, e.x / w)) : dragRatioSV.value;
          isDraggingSV.value = false;
          thumbScaleSV.value = reduceMotionSV.value ? 1 : withSpring(1, APPLE_SPRING_SNAPPY);
          scheduleOnRN(handleScrubEnd, r, success);
        })
        .onFinalize(() => {
          'worklet';
          if (!isDraggingSV.value) return;
          isDraggingSV.value = false;
          thumbScaleSV.value = reduceMotionSV.value ? 1 : withSpring(1, APPLE_SPRING_SNAPPY);
          scheduleOnRN(handleScrubEnd, dragRatioSV.value, false);
        }),
    [
      dragRatioSV,
      durationSV,
      handleScrubEnd,
      handleScrubSec,
      handleScrubStart,
      isDraggingSV,
      lastScrubSecSV,
      reduceMotionSV,
      thumbScaleSV,
      trackWidthSV,
    ],
  );

  const bufAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: bufferedSV.value }],
  }));

  const fgAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: isDraggingSV.value ? dragRatioSV.value : progressSV.value }],
  }));

  const thumbAnimStyle = useAnimatedStyle(() => {
    const ratio = isDraggingSV.value ? dragRatioSV.value : progressSV.value;
    return {
      transform: [{ translateX: ratio * trackWidthSV.value - 6 }, { scale: thumbScaleSV.value }],
    };
  });

  const isBufferingActive = buffering && playbackState === 'playing' && !isScrubbing;

  return (
    <View style={[styles.progressWrap, compact && styles.progressWrapCompact]}>
      <GestureDetector gesture={scrubGesture}>
        <View
          style={styles.progBg}
          onLayout={(e) => {
            trackWidthSV.value = e.nativeEvent.layout.width;
          }}
        >
          <View pointerEvents="none" style={styles.progTrack} />
          <Reanimated.View
            pointerEvents="none"
            style={[styles.progBuffer, { width: '100%', transformOrigin: 'left' }, bufAnimStyle]}
          />
          <Reanimated.View
            pointerEvents="none"
            style={[
              styles.progFg,
              {
                width: '100%',
                backgroundColor: tintColor,
                transformOrigin: 'left',
              },
              fgAnimStyle,
            ]}
          />
          <Reanimated.View
            pointerEvents="none"
            style={[
              styles.progThumb,
              {
                left: 0,
                backgroundColor: '#FFFFFF',
                borderColor: tintColor,
              },
              thumbAnimStyle,
            ]}
          />
        </View>
      </GestureDetector>
      <View style={styles.timeRow}>
        <FullScreenPosTimeText isScrubbing={isScrubbing} scrubSec={scrubSec} />
        {isBufferingActive ? <Text style={styles.bufferingCaption}>{bufferingText}</Text> : null}
        <Text style={styles.progTime}>{formatTime(duration)}</Text>
      </View>
    </View>
  );
});

const FullScreenLyricPreview = React.memo(function FullScreenLyricPreview({
  lyrics,
  lyricOffset,
  emptyText,
  onPress,
}: {
  lyrics: LyricLine[];
  lyricOffset: number;
  emptyText: string;
  onPress: () => void;
}) {
  const idx = useMusicPlayerStore((s) =>
    lyricIndexAt(lyrics, Math.max(0, s.position + lyricOffset)),
  );
  const currentLine = idx >= 0 ? lyrics[idx]?.text : lyrics[0]?.text || '';
  const nextLine = idx >= 0 ? lyrics[idx + 1]?.text || '' : lyrics[1]?.text || '';

  return (
    <Pressable
      onPress={() => {
        hapticSelection();
        onPress();
      }}
      style={({ pressed }) => [styles.lyricPreviewBox, pressed && { opacity: 0.7 }]}
    >
      <Text numberOfLines={1} style={styles.lyricPreviewActive}>
        {currentLine || emptyText}
      </Text>
      {nextLine ? (
        <Text numberOfLines={1} style={styles.lyricPreviewNext}>
          {nextLine}
        </Text>
      ) : null}
    </Pressable>
  );
});

interface FullScreenLyricsListProps {
  active?: boolean;
  lyrics: LyricLine[];
  lrcIdx: number;
  lyricSize: number;
  lyricOffset: number;
  tintColor: string;
  emptyText: string;
}

const FullScreenLyricsList = React.memo(function FullScreenLyricsList({
  active = true,
  lyrics,
  lrcIdx,
  lyricSize,
  lyricOffset,
  tintColor,
  emptyText,
}: FullScreenLyricsListProps) {
  const [spacerH, setSpacerH] = useState(160);
  const lyricScrollRef = useRef<ScrollView>(null);
  const lrcScrollH = useRef(380);
  const lineYOffsets = useRef<number[]>([]);
  const lineHeights = useRef<number[]>([]);
  const scrollYRef = useRef(0);
  const prevActiveRef = useRef(false);
  const manualResumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualLineIdxRef = useRef<number | null>(null);
  const isUserDraggingRef = useRef(false);
  const [manualLineIdx, setManualLineIdx] = useState<number | null>(null);

  const updateManualLineIdx = useCallback((next: number | null, withHaptic = false) => {
    if (manualLineIdxRef.current === next) return;
    const prev = manualLineIdxRef.current;
    manualLineIdxRef.current = next;
    setManualLineIdx(next);
    if (withHaptic && prev !== null && next !== null && next !== prev) {
      hapticSelection();
    }
  }, []);

  useEffect(() => {
    lineYOffsets.current = new Array(lyrics.length).fill(0);
    lineHeights.current = new Array(lyrics.length).fill(lyricSize * 1.6 + 16);
    isUserDraggingRef.current = false;
    updateManualLineIdx(null);
  }, [lyrics, lyricSize, updateManualLineIdx]);

  useEffect(
    () => () => {
      if (manualResumeTimer.current) clearTimeout(manualResumeTimer.current);
    },
    [],
  );

  const findCenterLineIndex = useCallback(
    (scrollY: number): number => {
      if (!lyrics.length) return -1;
      const centerY = scrollY + lrcScrollH.current / 2;
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < lyrics.length; i += 1) {
        const y = lineYOffsets.current[i] ?? 0;
        if (y <= 0) continue;
        const mid = y + (lineHeights.current[i] || lyricSize * 1.6 + 16) / 2;
        const d = Math.abs(mid - centerY);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      return best;
    },
    [lyrics.length, lyricSize],
  );

  const scheduleManualResume = useCallback(() => {
    if (manualResumeTimer.current) clearTimeout(manualResumeTimer.current);
    manualResumeTimer.current = setTimeout(() => {
      manualResumeTimer.current = null;
      isUserDraggingRef.current = false;
      updateManualLineIdx(null);
    }, 3000);
  }, [updateManualLineIdx]);

  useEffect(() => {
    const justActivated = active && !prevActiveRef.current;
    prevActiveRef.current = active;
    if (!active || manualLineIdx !== null || lrcIdx < 0 || !lyricScrollRef.current) return;
    const lineH = lineHeights.current[lrcIdx] || lyricSize * 1.6 + 16;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const center = () => {
      const y = lineYOffsets.current[lrcIdx] ?? 0;
      if (y > 0 || tries >= 12) {
        if (y > 0) {
          const target = Math.max(0, y - lrcScrollH.current / 2 + lineH / 2);
          lyricScrollRef.current?.scrollTo?.({ y: target, animated: !justActivated });
        }
        return;
      }
      tries += 1;
      timer = setTimeout(center, 60);
    };
    timer = setTimeout(center, justActivated ? 0 : 30);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [active, lrcIdx, lyricSize, lyrics, manualLineIdx]);

  const manualLine = manualLineIdx !== null ? lyrics[manualLineIdx] : null;

  return (
    <View style={styles.lyricListWrap}>
      <ScrollView
        ref={lyricScrollRef}
        style={styles.lyricScroll}
        fadingEdgeLength={64}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onLayout={(e) => {
          lrcScrollH.current = e.nativeEvent.layout.height;
          setSpacerH(Math.max(120, lrcScrollH.current / 2));
        }}
        onScrollBeginDrag={() => {
          if (!lyrics.length) return;
          isUserDraggingRef.current = true;
          if (manualResumeTimer.current) {
            clearTimeout(manualResumeTimer.current);
            manualResumeTimer.current = null;
          }
          const idx = findCenterLineIndex(scrollYRef.current);
          updateManualLineIdx(idx >= 0 ? idx : null, false);
        }}
        onScroll={(e) => {
          const y = e.nativeEvent.contentOffset.y;
          scrollYRef.current = y;
          if (manualLineIdxRef.current !== null) {
            const next = findCenterLineIndex(y);
            if (next >= 0) {
              updateManualLineIdx(next, isUserDraggingRef.current);
            }
          }
        }}
        onScrollEndDrag={() => {
          isUserDraggingRef.current = false;
          if (manualLineIdxRef.current !== null) scheduleManualResume();
        }}
        onMomentumScrollBegin={() => {
          if (manualResumeTimer.current) {
            clearTimeout(manualResumeTimer.current);
            manualResumeTimer.current = null;
          }
        }}
        onMomentumScrollEnd={() => {
          isUserDraggingRef.current = false;
          if (manualLineIdxRef.current !== null) scheduleManualResume();
        }}
      >
        <View style={{ height: spacerH }} />
        {lyrics.length > 0 ? (
          lyrics.map((l, i) => {
            const isActive = i === lrcIdx;
            const isPreview = manualLineIdx !== null && i === manualLineIdx;
            return (
              <Pressable
                key={`${i}-${l.time}`}
                onLayout={(e) => {
                  lineYOffsets.current[i] = e.nativeEvent.layout.y;
                  lineHeights.current[i] = e.nativeEvent.layout.height;
                }}
                onPress={() => {
                  const time = lyricTimeForIndex(lyrics, i);
                  if (time >= 0) {
                    if (manualResumeTimer.current) clearTimeout(manualResumeTimer.current);
                    isUserDraggingRef.current = false;
                    updateManualLineIdx(null);
                    useMusicPlayerStore.getState().setSeekTarget(Math.max(0, time - lyricOffset));
                  }
                }}
              >
                <Text
                  style={[
                    styles.lyricLine,
                    {
                      fontSize: lyricSize,
                      lineHeight: lyricSize * 1.55,
                      color: isPreview ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.42)',
                    },
                    isActive && {
                      color: '#FFFFFF',
                      fontWeight: '800',
                      fontSize: lyricSize + 2,
                      textShadowColor: tintColor,
                      textShadowOffset: { width: 0, height: 0 },
                      textShadowRadius: 10,
                    },
                  ]}
                >
                  {l.text}
                </Text>
              </Pressable>
            );
          })
        ) : (
          <Text style={[styles.lyricLine, { color: 'rgba(255,255,255,0.46)' }]}>{emptyText}</Text>
        )}
        <View style={{ height: spacerH }} />
      </ScrollView>

      {Platform.OS === 'ios' ? (
        <>
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(10,11,17,0.72)', 'rgba(10,11,17,0)']}
            style={styles.lyricEdgeFadeTop}
          />
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(10,11,17,0)', 'rgba(10,11,17,0.78)']}
            style={styles.lyricEdgeFadeBottom}
          />
        </>
      ) : null}

      {manualLine ? (
        <View pointerEvents="box-none" style={styles.centerSeekGuide}>
          <Text style={styles.centerSeekTime}>
            {formatTime(Math.max(0, manualLine.time - lyricOffset))}
          </Text>
          <View style={styles.centerSeekHairline} />
          <ScalePressable
            onPress={() => {
              hapticSelection();
              if (manualResumeTimer.current) clearTimeout(manualResumeTimer.current);
              isUserDraggingRef.current = false;
              updateManualLineIdx(null);
              useMusicPlayerStore
                .getState()
                .setSeekTarget(Math.max(0, manualLine.time - lyricOffset));
            }}
            pressedScale={0.9}
            hitSlop={8}
            style={[styles.centerSeekBtn, { backgroundColor: tintColor }]}
          >
            <Icon name="play" size={14} color="#FFFFFF" />
          </ScalePressable>
        </View>
      ) : null}
    </View>
  );
});

function formatLyricOffsetLabel(offset: number): string {
  if (Math.abs(offset) < 0.05) return '0.0s';
  const sign = offset > 0 ? '+' : '';
  return `${sign}${offset.toFixed(1)}s`;
}

function FullScreenLyricsPanel({
  active = true,
  useClearGlass = false,
  lyrics,
  lyricSize,
  lyricOffset,
  onDecreaseSize,
  onIncreaseSize,
  onAdjustOffset,
  onResetOffset,
}: {
  active?: boolean;
  useClearGlass?: boolean;
  lyrics: LyricLine[];
  lyricSize: number;
  lyricOffset: number;
  onDecreaseSize: () => void;
  onIncreaseSize: () => void;
  onAdjustOffset: (deltaSec: number) => void;
  onResetOffset: () => void;
}) {
  const { t } = useI18n();
  const palette = usePalette();
  const lrcIdx = useMusicPlayerStore((s) =>
    active ? lyricIndexAt(lyrics, Math.max(0, s.position + lyricOffset)) : -1,
  );
  const hasOffset = Math.abs(lyricOffset) >= 0.05;
  const canDecSize = lyricSize > 14;
  const canIncSize = lyricSize < 24;

  return (
    <View style={styles.lyricsPanel}>
      <View style={styles.lyricToolRow}>
        <View style={[styles.lyricToolPill, useClearGlass && styles.clearGlassSurface]}>
          {useClearGlass ? (
            <GlassSurface asBackground role="bar" glassStyle="clear" interactive radius={17} />
          ) : null}
          <ScalePressable
            onPress={() => {
              hapticSelection();
              onAdjustOffset(-0.5);
            }}
            pressedScale={0.9}
            hitSlop={{ top: 8, bottom: 8, left: 4, right: 2 }}
            accessibilityRole="button"
            accessibilityLabel="-0.5s"
            style={styles.lyricStepBtn}
          >
            <Text style={styles.lyricStepText}>-0.5s</Text>
          </ScalePressable>

          <ScalePressable
            onPress={() => {
              if (!hasOffset) return;
              hapticSelection();
              onResetOffset();
            }}
            disabled={!hasOffset}
            pressedScale={0.92}
            hitSlop={{ top: 10, bottom: 10, left: 2, right: 2 }}
            accessibilityRole="button"
            accessibilityLabel={t('重置')}
            style={[styles.lyricOffsetChip, hasOffset && { backgroundColor: palette.tintSoft }]}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.lyricOffsetText,
                hasOffset && { color: palette.tint, fontWeight: '700' },
              ]}
            >
              {formatLyricOffsetLabel(lyricOffset)}
            </Text>
          </ScalePressable>

          <ScalePressable
            onPress={() => {
              hapticSelection();
              onAdjustOffset(0.5);
            }}
            pressedScale={0.9}
            hitSlop={{ top: 8, bottom: 8, left: 2, right: 4 }}
            accessibilityRole="button"
            accessibilityLabel="+0.5s"
            style={styles.lyricStepBtn}
          >
            <Text style={styles.lyricStepText}>+0.5s</Text>
          </ScalePressable>

          <View style={styles.lyricToolDivider} />

          <ScalePressable
            onPress={() => {
              if (!canDecSize) return;
              hapticSelection();
              onDecreaseSize();
            }}
            disabled={!canDecSize}
            pressedScale={0.9}
            hitSlop={{ top: 8, bottom: 8, left: 4, right: 2 }}
            accessibilityRole="button"
            accessibilityLabel="A-"
            style={[styles.lyricToolBtn, !canDecSize && styles.lyricToolBtnDisabled]}
          >
            <Icon name="format-font-size-decrease" size={16} color="rgba(255,255,255,0.84)" />
          </ScalePressable>
          <ScalePressable
            onPress={() => {
              if (!canIncSize) return;
              hapticSelection();
              onIncreaseSize();
            }}
            disabled={!canIncSize}
            pressedScale={0.9}
            hitSlop={{ top: 8, bottom: 8, left: 2, right: 4 }}
            accessibilityRole="button"
            accessibilityLabel="A+"
            style={[styles.lyricToolBtn, !canIncSize && styles.lyricToolBtnDisabled]}
          >
            <Icon name="format-font-size-increase" size={16} color="rgba(255,255,255,0.84)" />
          </ScalePressable>
        </View>
      </View>
      <FullScreenLyricsList
        active={active}
        lyrics={lyrics}
        lrcIdx={lrcIdx}
        lyricSize={lyricSize}
        lyricOffset={lyricOffset}
        tintColor={palette.tint}
        emptyText={t('暂无歌词')}
      />
    </View>
  );
}

function SleepCountdownBadge({
  sleepTimerEndAt,
  sleepAfterTrack,
}: {
  sleepTimerEndAt: number | null;
  sleepAfterTrack: boolean;
}) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!sleepTimerEndAt) return;
    let id: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (id) {
        clearInterval(id);
        id = null;
      }
    };
    const start = () => {
      const cur = Date.now();
      setNow(cur);
      if (cur >= sleepTimerEndAt) {
        stop();
        return;
      }
      if (!id && AppState.currentState === 'active') {
        id = setInterval(() => {
          const tick = Date.now();
          setNow(tick);
          if (tick >= sleepTimerEndAt) stop();
        }, 1000);
      }
    };
    start();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') start();
      else stop();
    });
    return () => {
      stop();
      sub.remove();
    };
  }, [sleepTimerEndAt]);

  if (sleepAfterTrack) {
    return <Text style={styles.utilPillTextActive}>{t('本首后')}</Text>;
  }
  if (sleepTimerEndAt && sleepTimerEndAt > now) {
    return <Text style={styles.utilPillTextActive}>{formatCountdown(sleepTimerEndAt - now)}</Text>;
  }
  return <Text style={styles.utilPillText}>{t('定时')}</Text>;
}

interface FullScreenPlayerInnerProps {
  track: any;
  isPlaying: boolean;
  isLoading: boolean;
  playMode: string;
  speed: number;
  sleepTimerEndAt: number | null;
  sleepAfterTrack: boolean;
  lyrics: LyricLine[];
  toggleFavorite: (_id: string, _track?: any) => void;
  currentIndex: number;
  queue: any[];
  initialSheet: 'none' | 'queue';
  onClose: () => void;
}

function FullScreenPlayerInner({
  onClose,
  track,
  isPlaying,
  isLoading,
  playMode,
  speed,
  sleepTimerEndAt,
  sleepAfterTrack,
  lyrics,
  toggleFavorite,
  currentIndex,
  queue,
  initialSheet,
}: FullScreenPlayerInnerProps) {
  const { t } = useI18n();
  const palette = usePalette();
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const useClearGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency;
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;
  const insets = useSafeAreaInsets();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const screenHeightRef = useRef(screenHeight);
  screenHeightRef.current = screenHeight;

  const trackKey = trackIdentityKey(track);
  const trackFavId = track ? String(track.musicId || track.id || '') : '';
  const isFav = useMusicPlayerStore((s) => {
    if (!trackFavId) return false;
    const f = s.favorites;
    if (f.includes(trackFavId)) return true;
    if (track) {
      const k2 = `${String(track.title || '').trim()}|${String(track.artist || '').trim()}`.trim();
      const k3 = `${k2}|${String(track.album || '').trim()}`.trim();
      if (k3 !== '||' && f.includes(k3)) return true;
      if (k2 !== '|' && f.includes(k2)) return true;
    }
    return false;
  });
  const lyricOffset = useMusicPlayerStore((s) =>
    trackKey ? Number(s.lyricOffsets?.[trackKey]) || 0 : 0,
  );
  const adjustLyricOffset = useMusicPlayerStore((s) => s.adjustLyricOffset);
  const resetLyricOffset = useMusicPlayerStore((s) => s.resetLyricOffset);
  const showToast = useUiStore((s) => s.showToast);
  const storeUrl = useMusicPlayerStore((s) => s.url);
  const fullyCachedSet = useMusicCacheStore((s) => s.fullyCachedSet);
  const cacheRevision = useMusicCacheStore(
    (s) => (s as { cacheRevision?: number; revision?: number }).cacheRevision ?? s.revision,
  );
  const activeCacheUrl = useMusicCacheStore((s) => s.activeUrl);
  const currentPlayUrl = storeUrl || getTrackPlayableUrlSync(track);
  const isTrackCached = !!currentPlayUrl && fullyCachedSet.has(currentPlayUrl);
  const isTrackCaching = !!currentPlayUrl && !isTrackCached && activeCacheUrl === currentPlayUrl;

  useEffect(() => {
    void useMusicCacheStore.getState().refreshSnapshot(false);
  }, []);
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

  const [showLyrics, setShowLyrics] = useState(false);
  const [lyricSize, setLyricSize] = useState(18);
  const [showQueue, setShowQueue] = useState(initialSheet === 'queue');
  const [showSleepSheet, setShowSleepSheet] = useState(false);
  const hasEnteredRef = useRef(false);
  const closingRef = useRef(false);
  const closeFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueListRef = useRef<FlatList<any>>(null);

  const slideY = useSharedValue(reduceMotion ? 0 : Math.min(screenHeight, 440));
  const coverDragX = useSharedValue(0);
  const coverScale = useSharedValue(isPlaying ? 1 : 0.94);
  const lyricsMix = useSharedValue(showLyrics ? 1 : 0);
  const screenHeightSV = useSharedValue(screenHeight);
  const reduceMotionSV = useSharedValue(reduceMotion);
  const isPullDismissingSV = useSharedValue(false);
  const pullActiveSV = useSharedValue(false);
  const coverSwipeActiveSV = useSharedValue(false);

  useEffect(() => {
    screenHeightSV.value = screenHeight;
  }, [screenHeight, screenHeightSV]);

  useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);

  useEffect(
    () => () => {
      if (closeFallbackTimerRef.current) {
        clearTimeout(closeFallbackTimerRef.current);
        closeFallbackTimerRef.current = null;
      }
    },
    [],
  );

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const finalizeClose = useCallback(() => {
    cancelAnimation(slideY);
    if (closeFallbackTimerRef.current) {
      clearTimeout(closeFallbackTimerRef.current);
      closeFallbackTimerRef.current = null;
    }
    onCloseRef.current();
  }, [slideY]);

  const triggerAnimatedClose = useCallback(
    (velocityY = 0) => {
      if (closingRef.current) return;
      closingRef.current = true;
      isPullDismissingSV.value = true;
      if (reduceMotionRef.current) {
        finalizeClose();
        return;
      }
      cancelAnimation(slideY);
      const target = screenHeightRef.current;
      closeFallbackTimerRef.current = setTimeout(finalizeClose, 360);
      if (velocityY > 0) {
        slideY.value = withSpring(
          target,
          { ...APPLE_SPRING_SHEET, velocity: Math.max(velocityY, 900), overshootClamping: true },
          (finished) => {
            if (finished) scheduleOnRN(finalizeClose);
          },
        );
      } else {
        slideY.value = withTiming(
          target,
          { duration: 220, easing: REasing.bezier(0.32, 0, 0.67, 0) },
          (finished) => {
            if (finished) scheduleOnRN(finalizeClose);
          },
        );
      }
    },
    [finalizeClose, isPullDismissingSV, slideY],
  );

  const triggerSwipeNext = useCallback(() => {
    hapticSelection();
    void MusicEngine.next().catch(() => {});
  }, []);

  const triggerSwipePrev = useCallback(() => {
    hapticSelection();
    void MusicEngine.prev().catch(() => {});
  }, []);

  const triggerDismissHaptic = useCallback(() => {
    hapticLight();
    if (!closeFallbackTimerRef.current) {
      closingRef.current = true;
      closeFallbackTimerRef.current = setTimeout(finalizeClose, 360);
    }
  }, [finalizeClose]);

  const playerCardAnimStyle = useAnimatedStyle(() => {
    const h = Math.max(1, screenHeightSV.value);
    const pull = Math.max(0, slideY.value);
    const radius = interpolate(pull, [0, 32], [0, 28], Extrapolation.CLAMP);
    const scale = interpolate(pull, [0, h * 0.72], [1, 0.93], Extrapolation.CLAMP);
    return {
      borderTopLeftRadius: radius,
      borderTopRightRadius: radius,
      borderBottomLeftRadius: radius * 0.72,
      borderBottomRightRadius: radius * 0.72,
      transform: [{ translateY: slideY.value }, { scale }],
    };
  });

  const rootScrimAnimStyle = useAnimatedStyle(() => {
    const h = Math.max(1, screenHeightSV.value);
    const opacity = interpolate(
      Math.max(0, slideY.value),
      [0, h * 0.78],
      [0.62, 0],
      Extrapolation.CLAMP,
    );
    return { opacity };
  });

  const coverAnimStyle = useAnimatedStyle(() => {
    const rot = interpolate(coverDragX.value, [-64, 0, 64], [-3.5, 0, 3.5], Extrapolation.CLAMP);
    return {
      transform: [
        { translateX: coverDragX.value },
        { rotate: `${rot}deg` },
        { scale: coverScale.value },
      ],
    };
  });

  const songLayerAnimStyle = useAnimatedStyle(() => ({
    opacity: 1 - lyricsMix.value,
    transform: [{ scale: interpolate(lyricsMix.value, [0, 1], [1, 0.96], Extrapolation.CLAMP) }],
  }));

  const lyricsLayerAnimStyle = useAnimatedStyle(() => ({
    opacity: lyricsMix.value,
    transform: [{ scale: interpolate(lyricsMix.value, [0, 1], [0.97, 1], Extrapolation.CLAMP) }],
  }));

  useEffect(() => {
    if (hasEnteredRef.current) return;
    hasEnteredRef.current = true;
    if (reduceMotionRef.current) {
      slideY.value = 0;
      return;
    }
    slideY.value = withSpring(0, APPLE_SPRING_SHEET);
  }, [slideY]);

  useEffect(() => {
    const target = showLyrics ? 1 : 0;
    cancelAnimation(lyricsMix);
    if (reduceMotionRef.current) {
      lyricsMix.value = target;
      return;
    }
    lyricsMix.value = withTiming(target, {
      duration: 240,
      easing: REasing.bezier(0.32, 0.72, 0, 1),
    });
  }, [showLyrics, lyricsMix]);

  useEffect(() => {
    if (initialSheet === 'queue') setShowQueue(true);
  }, [initialSheet]);

  useEffect(() => {
    const target = isPlaying ? 1 : 0.94;
    if (reduceMotion) {
      cancelAnimation(coverScale);
      coverScale.value = target;
      return;
    }
    coverScale.value = withSpring(target, APPLE_SPRING_STANDARD);
  }, [isPlaying, coverScale, reduceMotion]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showSleepSheet) {
        setShowSleepSheet(false);
        return true;
      }
      if (showQueue) {
        setShowQueue(false);
        return true;
      }
      triggerAnimatedClose();
      return true;
    });
    return () => sub.remove();
  }, [showQueue, showSleepSheet, triggerAnimatedClose]);

  const buildPullGesture = useCallback(
    (enabled: boolean) =>
      Gesture.Pan()
        .enabled(enabled)
        .activeOffsetY([-10, 12])
        .failOffsetX([-20, 20])
        .onStart(() => {
          'worklet';
          if (isPullDismissingSV.value) return;
          pullActiveSV.value = true;
          cancelAnimation(slideY);
        })
        .onUpdate((e) => {
          'worklet';
          if (isPullDismissingSV.value) return;
          const dy = e.translationY;
          if (dy >= 0) {
            slideY.value = dy;
          } else {
            // 柔和渐近橡皮筋阻力，向上拖动克制自然
            const abs = -dy * 0.25;
            slideY.value = -((abs * PLAYER_RUBBER_LIMIT) / (abs + PLAYER_RUBBER_LIMIT));
          }
        })
        .onEnd((e, success) => {
          'worklet';
          pullActiveSV.value = false;
          if (isPullDismissingSV.value) return;
          const rm = reduceMotionSV.value;
          if (
            success &&
            (e.translationY > PLAYER_PULL_DISMISS_DY || e.velocityY > PLAYER_PULL_DISMISS_VY)
          ) {
            isPullDismissingSV.value = true;
            scheduleOnRN(triggerDismissHaptic);
            if (rm) {
              scheduleOnRN(finalizeClose);
              return;
            }
            slideY.value = withSpring(
              screenHeightSV.value,
              {
                ...APPLE_SPRING_SHEET,
                velocity: Math.max(e.velocityY, 900),
                overshootClamping: true,
              },
              (finished) => {
                if (finished) scheduleOnRN(finalizeClose);
              },
            );
            return;
          }
          if (rm) {
            slideY.value = 0;
          } else {
            slideY.value = withSpring(0, { ...APPLE_SPRING_SHEET, velocity: e.velocityY });
          }
        })
        .onFinalize(() => {
          'worklet';
          if (!pullActiveSV.value || isPullDismissingSV.value) return;
          pullActiveSV.value = false;
          if (reduceMotionSV.value) {
            slideY.value = 0;
          } else {
            slideY.value = withSpring(0, APPLE_SPRING_SHEET);
          }
        }),
    [
      finalizeClose,
      isPullDismissingSV,
      pullActiveSV,
      reduceMotionSV,
      screenHeightSV,
      slideY,
      triggerDismissHaptic,
    ],
  );

  const headerPullGesture = useMemo(() => buildPullGesture(true), [buildPullGesture]);
  const bodyPullGesture = useMemo(
    () => buildPullGesture(!showLyrics),
    [buildPullGesture, showLyrics],
  );

  const coverSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-12, 12])
        .failOffsetY([-14, 14])
        .onStart(() => {
          'worklet';
          coverSwipeActiveSV.value = true;
          cancelAnimation(coverDragX);
        })
        .onUpdate((e) => {
          'worklet';
          if (reduceMotionSV.value) return;
          const abs = Math.abs(e.translationX);
          const sign = e.translationX < 0 ? -1 : 1;
          coverDragX.value = sign * Math.min(64, abs / (1 + abs / 140));
        })
        .onEnd((e, success) => {
          'worklet';
          coverSwipeActiveSV.value = false;
          if (success) {
            if (
              e.translationX < -COVER_SWIPE_DX ||
              (e.translationX < -20 && e.velocityX < -COVER_SWIPE_VX)
            ) {
              scheduleOnRN(triggerSwipeNext);
            } else if (
              e.translationX > COVER_SWIPE_DX ||
              (e.translationX > 20 && e.velocityX > COVER_SWIPE_VX)
            ) {
              scheduleOnRN(triggerSwipePrev);
            }
          }
          if (reduceMotionSV.value) {
            coverDragX.value = 0;
          } else {
            coverDragX.value = withSpring(0, {
              ...APPLE_SPRING_STANDARD,
              velocity: e.velocityX * 0.2,
            });
          }
        })
        .onFinalize(() => {
          'worklet';
          if (!coverSwipeActiveSV.value) return;
          coverSwipeActiveSV.value = false;
          if (reduceMotionSV.value) {
            coverDragX.value = 0;
          } else {
            coverDragX.value = withSpring(0, APPLE_SPRING_STANDARD);
          }
        }),
    [coverDragX, coverSwipeActiveSV, reduceMotionSV, triggerSwipeNext, triggerSwipePrev],
  );

  const handleOpenLyricsFromCover = useCallback(() => {
    hapticSelection();
    setShowLyrics(true);
  }, []);

  const coverTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .maxDistance(10)
        .onEnd((_e, success) => {
          'worklet';
          if (success) scheduleOnRN(handleOpenLyricsFromCover);
        }),
    [handleOpenLyricsFromCover],
  );

  const coverGesture = useMemo(
    () => Gesture.Exclusive(coverSwipeGesture, coverTapGesture),
    [coverSwipeGesture, coverTapGesture],
  );

  const scrollQueueToCurrent = useCallback(
    (animated = true) => {
      if (!queue.length || currentIndex < 0 || currentIndex >= queue.length) return;
      try {
        queueListRef.current?.scrollToIndex({
          index: currentIndex,
          animated,
          viewPosition: 0.35,
        });
      } catch {}
    },
    [currentIndex, queue.length],
  );

  useEffect(() => {
    if (!showQueue) return;
    const timer = setTimeout(() => scrollQueueToCurrent(false), 60);
    return () => clearTimeout(timer);
  }, [showQueue, scrollQueueToCurrent]);

  const decLyricSize = useCallback(() => setLyricSize((s) => Math.max(14, s - 2)), []);
  const incLyricSize = useCallback(() => setLyricSize((s) => Math.min(24, s + 2)), []);
  const handleAdjustLyricOffset = useCallback(
    (deltaSec: number) => {
      if (trackKey) adjustLyricOffset(trackKey, deltaSec);
    },
    [adjustLyricOffset, trackKey],
  );
  const handleResetLyricOffset = useCallback(() => {
    if (trackKey) resetLyricOffset(trackKey);
  }, [resetLyricOffset, trackKey]);

  const isCompactH = screenHeight < 700;
  const topBarPadTop = Math.max(insets.top + 8, isCompactH ? 24 : 38);
  const ctrlPadBottom = Math.max(insets.bottom + (isCompactH ? 10 : 14), isCompactH ? 14 : 24);
  const topBarEstH = topBarPadTop + 40 + 6;
  const ctrlEstH = (isCompactH ? 52 : 60) + 64 + (isCompactH ? 42 : 50) + ctrlPadBottom;
  const metaAndPreviewEstH = isCompactH ? 156 : 168;
  const maxCoverByHeight = Math.floor(screenHeight - topBarEstH - ctrlEstH - metaAndPreviewEstH);
  const coverSize = Math.max(132, Math.min(screenWidth - 76, 276, maxCoverByHeight));
  const hasSleep = Boolean(sleepAfterTrack || sleepTimerEndAt);

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      <Reanimated.View pointerEvents="none" style={[styles.rootScrim, rootScrimAnimStyle]} />
      <Reanimated.View style={[styles.playerCard, playerCardAnimStyle]}>
        <View style={[styles.backdrop, { backgroundColor: '#0A0B11' }]} />
        {coverUri ? (
          <NetworkImage
            source={{ uri: coverUri }}
            blurRadius={64}
            resizeMode="cover"
            style={[styles.backdrop, { opacity: 0.46 }]}
            fallback={false}
            fadeDuration={120}
          />
        ) : null}
        <LinearGradient
          pointerEvents="none"
          colors={[
            'rgba(10,11,17,0.36)',
            'rgba(10,11,17,0.54)',
            'rgba(10,11,17,0.78)',
            'rgba(10,11,17,0.95)',
          ]}
          locations={[0, 0.36, 0.68, 1]}
          style={styles.backdrop}
        />

        <View style={styles.page}>
          <GestureDetector gesture={headerPullGesture}>
            <View style={[styles.topBar, { paddingTop: topBarPadTop }]}>
              <ScalePressable
                onPress={() => {
                  hapticLight();
                  triggerAnimatedClose();
                }}
                pressedScale={0.88}
                accessibilityRole="button"
                accessibilityLabel={t('关闭')}
                style={[styles.topBtn, useClearGlass && styles.clearGlassSurface]}
              >
                {useClearGlass ? (
                  <GlassSurface
                    asBackground
                    role="bar"
                    glassStyle="clear"
                    interactive
                    radius={20}
                  />
                ) : null}
                <Icon name="chevron-down" size={28} color="#FFFFFF" />
              </ScalePressable>

              <View style={[styles.modeSegPill, useClearGlass && styles.clearGlassSurface]}>
                {useClearGlass ? (
                  <GlassSurface
                    asBackground
                    role="bar"
                    glassStyle="clear"
                    interactive
                    radius={17}
                  />
                ) : null}
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    setShowLyrics(false);
                  }}
                  style={[styles.modeSegTab, !showLyrics && styles.modeSegTabActive]}
                >
                  <Text style={[styles.modeSegText, !showLyrics && styles.modeSegTextActive]}>
                    {t('歌曲')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    setShowLyrics(true);
                  }}
                  style={[styles.modeSegTab, showLyrics && styles.modeSegTabActive]}
                >
                  <Text style={[styles.modeSegText, showLyrics && styles.modeSegTextActive]}>
                    {t('歌词')}
                  </Text>
                </Pressable>
              </View>

              {showLyrics ? (
                <ScalePressable
                  onPress={() => {
                    if (isFav) {
                      hapticSelection();
                    } else {
                      hapticSuccess();
                    }
                    if (trackFavId) toggleFavorite(trackFavId, track);
                  }}
                  pressedScale={0.82}
                  accessibilityRole="button"
                  accessibilityLabel={isFav ? t('已收藏') : t('收藏')}
                  style={[
                    styles.topBtn,
                    useClearGlass
                      ? styles.clearGlassSurface
                      : isFav && { backgroundColor: 'rgba(255,77,109,0.20)' },
                  ]}
                >
                  {useClearGlass ? (
                    <GlassSurface
                      asBackground
                      role="bar"
                      glassStyle="clear"
                      interactive
                      radius={20}
                      tintColor={isFav ? 'rgba(255,77,109,0.20)' : undefined}
                    />
                  ) : null}
                  <SpringIconPop active={isFav}>
                    <Icon
                      name={isFav ? 'heart' : 'heart-outline'}
                      size={22}
                      color={isFav ? '#FF4D6D' : 'rgba(255,255,255,0.82)'}
                    />
                  </SpringIconPop>
                </ScalePressable>
              ) : (
                <View style={styles.topBtn} />
              )}
            </View>
          </GestureDetector>

          <GestureDetector gesture={bodyPullGesture}>
            <View style={styles.bodyStage}>
              <Reanimated.View
                pointerEvents={showLyrics ? 'none' : 'auto'}
                style={[styles.stageLayer, songLayerAnimStyle]}
              >
                <View style={[styles.songBody, isCompactH && styles.songBodyCompact]}>
                  <GestureDetector gesture={coverGesture}>
                    <View
                      accessible
                      accessibilityRole="button"
                      accessibilityLabel={t('歌词')}
                      style={styles.coverStage}
                    >
                      <Reanimated.View
                        style={[
                          styles.coverCard,
                          {
                            width: coverSize,
                            height: coverSize,
                          },
                          coverAnimStyle,
                        ]}
                      >
                        <CoverArt
                          uri={coverUri || undefined}
                          title={track.title || '♪'}
                          size={coverSize}
                          borderRadius={22}
                          thumbnail={540}
                        />
                      </Reanimated.View>
                    </View>
                  </GestureDetector>

                  <View style={styles.trackMetaRow}>
                    <View style={styles.trackMetaTexts}>
                      <Text numberOfLines={1} style={styles.trackTitle}>
                        {track.title || t('未知')}
                      </Text>
                      <Text numberOfLines={1} style={styles.trackSub}>
                        {formatTrackSubtitle(track) || t('官方音乐')}
                      </Text>
                    </View>
                    <ScalePressable
                      onPress={() => {
                        if (isFav) {
                          hapticSelection();
                        } else {
                          hapticSuccess();
                        }
                        if (trackFavId) toggleFavorite(trackFavId, track);
                      }}
                      pressedScale={0.82}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel={isFav ? t('已收藏') : t('收藏')}
                      style={[
                        styles.favHeartBtn,
                        isFav && { backgroundColor: 'rgba(255,77,109,0.18)' },
                      ]}
                    >
                      <SpringIconPop active={isFav}>
                        <Icon
                          name={isFav ? 'heart' : 'heart-outline'}
                          size={23}
                          color={isFav ? '#FF4D6D' : 'rgba(255,255,255,0.78)'}
                        />
                      </SpringIconPop>
                    </ScalePressable>
                  </View>

                  <FullScreenLyricPreview
                    lyrics={lyrics}
                    lyricOffset={lyricOffset}
                    emptyText={t('暂无歌词')}
                    onPress={() => setShowLyrics(true)}
                  />
                </View>
              </Reanimated.View>
              <Reanimated.View
                pointerEvents={showLyrics ? 'auto' : 'none'}
                style={[styles.stageLayer, lyricsLayerAnimStyle]}
              >
                <FullScreenLyricsPanel
                  active={showLyrics}
                  useClearGlass={useClearGlass}
                  lyrics={lyrics}
                  lyricSize={lyricSize}
                  lyricOffset={lyricOffset}
                  onDecreaseSize={decLyricSize}
                  onIncreaseSize={incLyricSize}
                  onAdjustOffset={handleAdjustLyricOffset}
                  onResetOffset={handleResetLyricOffset}
                />
              </Reanimated.View>
            </View>
          </GestureDetector>

          <View style={[styles.ctrlWrap, { paddingBottom: ctrlPadBottom }]}>
            <FullScreenProgressBar
              tintColor={palette.tint}
              bufferingText={t('正在缓冲…')}
              compact={isCompactH}
            />

            <View style={styles.btnRow}>
              <ScalePressable
                onPress={() => MusicEngine.cycleMode()}
                pressedScale={0.88}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('播放模式')}
                style={styles.sideCtrlBtn}
              >
                <Icon
                  name={
                    playMode === 'single'
                      ? 'repeat-once'
                      : playMode === 'random'
                        ? 'shuffle-variant'
                        : 'repeat'
                  }
                  size={23}
                  color={playMode === 'sequential' ? 'rgba(255,255,255,0.76)' : palette.tint}
                />
              </ScalePressable>

              <ScalePressable
                onPress={() => {
                  void MusicEngine.prev().catch(() => {});
                }}
                pressedScale={0.88}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('上一首')}
                style={styles.transportBtn}
              >
                <Icon name="skip-previous" size={34} color="#FFFFFF" />
              </ScalePressable>

              <ScalePressable
                onPress={() => {
                  hapticLight();
                  try {
                    if (isLoading) {
                      MusicEngine.stop();
                      return;
                    }
                    if (useMusicPlayerStore.getState().playbackState === 'error') {
                      void MusicEngine.resume();
                      return;
                    }
                    MusicEngine.togglePause();
                  } catch {}
                }}
                pressedScale={0.92}
                accessibilityRole="button"
                accessibilityLabel={isLoading ? t('取消') : isPlaying ? t('暂停') : t('播放')}
                style={[styles.playBtn, { backgroundColor: palette.tint }]}
              >
                {isLoading ? (
                  <ActivityIndicator size="small" color={palette.onTint} />
                ) : (
                  <Icon name={isPlaying ? 'pause' : 'play'} size={34} color={palette.onTint} />
                )}
              </ScalePressable>

              <ScalePressable
                onPress={() => {
                  void MusicEngine.next().catch(() => {});
                }}
                pressedScale={0.88}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('下一首')}
                style={styles.transportBtn}
              >
                <Icon name="skip-next" size={34} color="#FFFFFF" />
              </ScalePressable>

              <ScalePressable
                onPress={() => setShowQueue(true)}
                pressedScale={0.88}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('播放列表（{count}）', { count: queue.length })}
                style={styles.sideCtrlBtn}
              >
                <Icon name="playlist-music" size={24} color="rgba(255,255,255,0.82)" />
              </ScalePressable>
            </View>

            <View style={[styles.utilityRow, isCompactH && styles.utilityRowCompact]}>
              <ScalePressable
                onPress={() => {
                  hapticSelection();
                  const nextSp = nextPlaybackSpeed(speed);
                  useMusicPlayerStore.getState().setSpeed(nextSp);
                }}
                pressedScale={0.94}
                style={[
                  styles.utilPill,
                  Math.abs(speed - 1.0) > 0.05 && styles.utilPillActive,
                  useClearGlass && styles.clearGlassSurface,
                ]}
              >
                {useClearGlass ? (
                  <GlassSurface
                    asBackground
                    role="bar"
                    glassStyle="clear"
                    interactive
                    radius={17}
                    tintColor={Math.abs(speed - 1.0) > 0.05 ? 'rgba(255,255,255,0.18)' : undefined}
                  />
                ) : null}
                <Icon
                  name="speedometer"
                  size={15}
                  color={Math.abs(speed - 1.0) > 0.05 ? palette.tint : 'rgba(255,255,255,0.72)'}
                />
                <Text
                  style={
                    Math.abs(speed - 1.0) > 0.05 ? styles.utilPillTextActive : styles.utilPillText
                  }
                >
                  {`${speed}x`}
                </Text>
              </ScalePressable>

              <ScalePressable
                onPress={() => setShowSleepSheet(true)}
                pressedScale={0.94}
                style={[
                  styles.utilPill,
                  hasSleep && styles.utilPillActive,
                  useClearGlass && styles.clearGlassSurface,
                ]}
              >
                {useClearGlass ? (
                  <GlassSurface
                    asBackground
                    role="bar"
                    glassStyle="clear"
                    interactive
                    radius={17}
                    tintColor={hasSleep ? 'rgba(255,255,255,0.18)' : undefined}
                  />
                ) : null}
                <Icon
                  name="timer-outline"
                  size={15}
                  color={hasSleep ? palette.tint : 'rgba(255,255,255,0.72)'}
                />
                <SleepCountdownBadge
                  sleepTimerEndAt={sleepTimerEndAt}
                  sleepAfterTrack={sleepAfterTrack}
                />
              </ScalePressable>

              {Platform.OS === 'android' ? (
                <ScalePressable
                  onPress={async () => {
                    let targetUrl = currentPlayUrl;
                    if (!targetUrl && track) {
                      targetUrl = (await MusicEngine.resolvePlayUrl(track)) || '';
                    }
                    if (!targetUrl) {
                      showToast(t('当前无法获取歌曲地址'));
                      return;
                    }
                    if (useMusicCacheStore.getState().fullyCachedSet.has(targetUrl)) {
                      showToast(t('该歌曲已离线缓存'));
                      return;
                    }
                    const res = await useMusicCacheStore
                      .getState()
                      .cacheUrls([targetUrl], getMusicHeadersForUrl(targetUrl));
                    showToast(res.queued > 0 ? t('正在离线缓存…') : t('该歌曲已在缓存中'));
                  }}
                  pressedScale={0.94}
                  style={[styles.utilPill, isTrackCached && styles.utilPillActive]}
                >
                  <Icon
                    name={
                      isTrackCached
                        ? 'check-circle'
                        : isTrackCaching
                          ? 'progress-download'
                          : 'cloud-download-outline'
                    }
                    size={15}
                    color={
                      isTrackCached
                        ? '#34C759'
                        : isTrackCaching
                          ? palette.tint
                          : 'rgba(255,255,255,0.72)'
                    }
                  />
                  <Text style={isTrackCached ? styles.utilPillTextActive : styles.utilPillText}>
                    {isTrackCached ? t('已缓存') : isTrackCaching ? t('缓存中') : t('缓存')}
                  </Text>
                </ScalePressable>
              ) : null}

              {Platform.OS === 'ios' && isIosAirPlayAvailable ? (
                <View style={[styles.airPlayPill, useClearGlass && styles.clearGlassSurface]}>
                  {useClearGlass ? (
                    <GlassSurface
                      asBackground
                      role="bar"
                      glassStyle="clear"
                      interactive
                      radius={17}
                    />
                  ) : null}
                  <IosAirPlayButton
                    tintColorHex="#FFFFFF"
                    activeTintColorHex={palette.tint}
                    style={styles.airPlayPicker}
                  />
                </View>
              ) : null}
            </View>
          </View>
        </View>
      </Reanimated.View>

      <AppleBottomSheet
        visible={showQueue}
        onClose={() => setShowQueue(false)}
        backdropColor="rgba(0,0,0,0.58)"
        handleColor="rgba(255,255,255,0.24)"
        radius={radii.sheet}
        sheetStyle={[styles.queueSheet, { paddingBottom: Math.max(18, insets.bottom + 12) }]}
      >
        <View style={styles.queueHeader}>
          <ScalePressable
            onPress={() => scrollQueueToCurrent(true)}
            pressedScale={0.96}
            activeOpacity={0.82}
            style={styles.queueHeaderTitle}
          >
            <Icon name="playlist-music" size={19} color={palette.tint} />
            <Text style={styles.queueHeaderText}>
              {t('播放队列')} ({queue.length})
            </Text>
          </ScalePressable>
          <View style={styles.queueActions}>
            <ScalePressable
              onPress={() => {
                hapticSelection();
                MusicEngine.cycleMode();
              }}
              pressedScale={0.92}
              style={styles.queueActionPill}
            >
              <Icon
                name={
                  playMode === 'single'
                    ? 'repeat-once'
                    : playMode === 'random'
                      ? 'shuffle-variant'
                      : 'repeat'
                }
                size={15}
                color="rgba(255,255,255,0.85)"
              />
              <Text style={styles.queueActionPillText}>
                {playMode === 'single' ? t('单曲') : playMode === 'random' ? t('随机') : t('顺序')}
              </Text>
            </ScalePressable>
            <ScalePressable
              onPress={() => {
                hapticSelection();
                MusicEngine.stop();
                useMusicPlayerStore.getState().clearQueue();
                setShowQueue(false);
                onClose();
              }}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              pressedScale={0.9}
              activeOpacity={0.82}
              accessibilityRole="button"
              accessibilityLabel={t('清空')}
              style={styles.queueActionBtn}
            >
              <Icon name="trash-can-outline" size={17} color="rgba(255,255,255,0.75)" />
            </ScalePressable>
            <ScalePressable
              onPress={() => setShowQueue(false)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              pressedScale={0.9}
              activeOpacity={0.82}
              style={styles.queueActionBtn}
            >
              <Icon name="close" size={17} color="rgba(255,255,255,0.75)" />
            </ScalePressable>
          </View>
        </View>
        <FlatList
          ref={queueListRef}
          data={queue}
          extraData={`${currentIndex}:${cacheRevision}:${activeCacheUrl}`}
          keyExtractor={(item, i) => String(item.musicId || item.id || i)}
          removeClippedSubviews={false}
          initialNumToRender={14}
          maxToRenderPerBatch={14}
          getItemLayout={(_, index) => ({
            length: QUEUE_ROW_HEIGHT,
            offset: QUEUE_ROW_HEIGHT * index,
            index,
          })}
          onScrollToIndexFailed={(info) => {
            setTimeout(() => {
              queueListRef.current?.scrollToIndex({
                index: Math.min(info.index, Math.max(0, queue.length - 1)),
                animated: false,
              });
            }, 80);
          }}
          renderItem={({ item, index }) => {
            const active = index === currentIndex;
            const id = String(item.musicId || item.id || index);
            const rowUrl = getTrackPlayableUrlSync(item);
            const rowCached = !!rowUrl && fullyCachedSet.has(rowUrl);
            const cu = (item.coverUrl || item.cover || item.thumbPath || '') as string;
            const uri = cu
              ? cu.startsWith('http')
                ? normalizeImageHost(cu)
                : `https://source.48.cn${cu.startsWith('/') ? cu : '/' + cu}`
              : undefined;
            return (
              <View style={styles.queueItemRow}>
                <ScalePressable
                  style={[styles.queueItem, active && styles.queueItemActive]}
                  pressedScale={0.985}
                  activeOpacity={0.82}
                  onPress={() => {
                    hapticSelection();
                    void MusicEngine.playAt(index);
                    setShowQueue(false);
                  }}
                >
                  <CoverArt
                    uri={uri}
                    title={item.title || '♪'}
                    size={42}
                    borderRadius={10}
                    thumbnail={110}
                  />
                  <View style={styles.queueInfo}>
                    <Text
                      style={[
                        typography.subhead,
                        { color: active ? palette.tint : '#FFFFFF', fontWeight: '700' },
                      ]}
                      numberOfLines={1}
                    >
                      {item.title || t('未知')}
                    </Text>
                    <Text
                      style={[
                        typography.caption1,
                        { color: 'rgba(255,255,255,0.55)', marginTop: 2 },
                      ]}
                      numberOfLines={1}
                    >
                      {formatTrackSubtitle(item) || t('官方音乐')}
                    </Text>
                  </View>
                  {rowCached ? <Icon name="check-circle" size={14} color="#34C759" /> : null}
                  {active ? <Icon name="volume-high" size={18} color={palette.tint} /> : null}
                </ScalePressable>

                <Pressable
                  onPress={() => {
                    hapticSelection();
                    void MusicEngine.removeFromQueue(id).catch(() => {});
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={({ pressed }) => [styles.queueRemove, pressed && { opacity: 0.5 }]}
                >
                  <Icon name="close" size={17} color="rgba(255,255,255,0.5)" />
                </Pressable>
              </View>
            );
          }}
        />
      </AppleBottomSheet>

      <AppleBottomSheet
        visible={showSleepSheet}
        onClose={() => setShowSleepSheet(false)}
        backdropColor="rgba(0,0,0,0.58)"
        handleColor="rgba(255,255,255,0.24)"
        radius={radii.sheet}
        sheetStyle={[styles.sleepSheet, { paddingBottom: Math.max(20, insets.bottom + 12) }]}
      >
        <Text style={styles.sleepSheetTitle}>{t('定时关闭')}</Text>
        {[
          {
            label: t('关闭定时'),
            active: !hasSleep,
            onPress: () => useMusicPlayerStore.getState().clearSleepTimer(),
          },
          {
            label: t('播完本首后暂停'),
            active: sleepAfterTrack,
            onPress: () => useMusicPlayerStore.getState().setSleepAfterTrack(true),
          },
          {
            label: t('{min} 分钟后', { min: 15 }),
            active: false,
            onPress: () => useMusicPlayerStore.getState().setSleepTimer(15),
          },
          {
            label: t('{min} 分钟后', { min: 30 }),
            active: false,
            onPress: () => useMusicPlayerStore.getState().setSleepTimer(30),
          },
          {
            label: t('{min} 分钟后', { min: 60 }),
            active: false,
            onPress: () => useMusicPlayerStore.getState().setSleepTimer(60),
          },
        ].map((opt, idx) => (
          <ScalePressable
            key={idx}
            onPress={() => {
              hapticSelection();
              opt.onPress();
              setShowSleepSheet(false);
            }}
            pressedScale={0.98}
            style={[
              styles.sleepOptRow,
              opt.active && { backgroundColor: 'rgba(255,255,255,0.08)' },
            ]}
          >
            <Text
              style={[
                styles.sleepOptText,
                opt.active && { color: palette.tint, fontWeight: '700' },
              ]}
            >
              {opt.label}
            </Text>
            {opt.active ? <Icon name="check" size={18} color={palette.tint} /> : null}
          </ScalePressable>
        ))}
      </AppleBottomSheet>
    </View>
  );
}

interface Props {
  visible: boolean;
  initialSheet?: 'none' | 'queue';
  onClose: () => void;
}

export default function FullScreenPlayer({ visible, initialSheet = 'none', onClose }: Props) {
  const hasTrack = useMusicPlayerStore((s) => Boolean(s.queue[s.currentIndex]));
  if (!visible || !hasTrack) return null;
  return <FullScreenPlayerController initialSheet={initialSheet} onClose={onClose} />;
}

function FullScreenPlayerController({
  initialSheet,
  onClose,
}: {
  initialSheet: 'none' | 'queue';
  onClose: () => void;
}) {
  const currentIndex = useMusicPlayerStore((s) => s.currentIndex);
  const queue = useMusicPlayerStore((s) => s.queue);
  const playbackState = useMusicPlayerStore((s) => s.playbackState);
  const playMode = useMusicPlayerStore((s) => s.playMode);
  const speed = useMusicPlayerStore((s) => s.speed);
  const sleepTimerEndAt = useMusicPlayerStore((s) => s.sleepTimerEndAt);
  const sleepAfterTrack = useMusicPlayerStore((s) => s.sleepAfterTrack);
  const lyrics = useMusicPlayerStore((s) => s.lyrics);
  const toggleFavorite = useMusicPlayerStore((s) => s.toggleFavorite);

  const track = queue[currentIndex] || null;
  const isLoading = playbackState === 'loading';
  const isPlaying = playbackState === 'playing' || isLoading;

  useEffect(() => {
    setBlurFreeze('fullscreen-music', true);
    return () => {
      setBlurFreeze('fullscreen-music', false);
    };
  }, []);

  if (!track) return null;

  return (
    <FullScreenPlayerInner
      onClose={onClose}
      track={track}
      isPlaying={isPlaying}
      isLoading={isLoading}
      playMode={playMode}
      speed={speed}
      sleepTimerEndAt={sleepTimerEndAt}
      sleepAfterTrack={sleepAfterTrack}
      lyrics={lyrics}
      toggleFavorite={toggleFavorite}
      currentIndex={currentIndex}
      queue={queue}
      initialSheet={initialSheet}
    />
  );
}

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 999,
    elevation: 999,
  },
  backdrop: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  rootScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  playerCard: { flex: 1, overflow: 'hidden', borderCurve: 'continuous' },
  page: { flex: 1 },
  bodyStage: { flex: 1, position: 'relative' },
  stageLayer: { ...StyleSheet.absoluteFillObject },
  clearGlassSurface: {
    backgroundColor: 'transparent',
    borderWidth: 0,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  topBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeSegPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderRadius: 18,
    borderCurve: 'continuous',
    padding: 3,
    gap: 2,
  },
  modeSegTab: {
    paddingHorizontal: 14,
    paddingVertical: 5,
    borderRadius: 15,
    borderCurve: 'continuous',
  },
  modeSegTabActive: {
    backgroundColor: 'rgba(255,255,255,0.20)',
  },
  modeSegText: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  modeSegTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  songBody: {
    flex: 1,
    justifyContent: 'space-evenly',
    paddingHorizontal: 26,
    paddingVertical: 6,
    overflow: 'hidden',
  },
  songBodyCompact: {
    paddingVertical: 2,
  },
  coverStage: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  coverCard: {
    borderRadius: 22,
    borderCurve: 'continuous',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.42,
    shadowRadius: 24,
    elevation: 14,
  },
  trackMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  trackMetaTexts: { flex: 1, minWidth: 0 },
  trackTitle: {
    color: '#FFFFFF',
    fontSize: 21,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    lineHeight: 27,
  },
  trackSub: {
    color: 'rgba(255,255,255,0.65)',
    fontSize: 13,
    fontFamily: fontFamily.system,
    marginTop: 3,
  },
  favHeartBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  lyricPreviewBox: {
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  lyricPreviewActive: {
    color: 'rgba(255,255,255,0.92)',
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 21,
  },
  lyricPreviewNext: {
    color: 'rgba(255,255,255,0.44)',
    fontSize: 13,
    fontFamily: fontFamily.system,
    lineHeight: 19,
    marginTop: 2,
  },
  lyricsPanel: { flex: 1, paddingHorizontal: 18 },
  lyricToolRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  lyricToolPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.15)',
  },
  lyricStepBtn: {
    minWidth: 46,
    height: 28,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lyricStepText: {
    color: 'rgba(255,255,255,0.84)',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  lyricOffsetChip: {
    minWidth: 46,
    height: 24,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lyricOffsetText: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  lyricToolDivider: {
    width: StyleSheet.hairlineWidth,
    height: 15,
    backgroundColor: 'rgba(255,255,255,0.20)',
    marginHorizontal: 4,
  },
  lyricToolBtn: {
    width: 32,
    height: 28,
    borderRadius: 999,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lyricToolBtnDisabled: {
    opacity: 0.35,
  },
  lyricListWrap: { flex: 1, position: 'relative', marginTop: 4, marginBottom: 8 },
  lyricScroll: { flex: 1 },
  lyricEdgeFadeTop: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    height: 36,
  },
  lyricEdgeFadeBottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 36,
  },
  lyricLine: {
    textAlign: 'center',
    paddingVertical: 9,
    fontFamily: fontFamily.system,
  },
  centerSeekGuide: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '50%',
    marginTop: -14,
    height: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  centerSeekTime: {
    color: 'rgba(255,255,255,0.78)',
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    backgroundColor: 'rgba(18,20,28,0.78)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 8,
    borderCurve: 'continuous',
  },
  centerSeekHairline: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  centerSeekBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlWrap: { paddingHorizontal: 26 },
  progressWrap: { marginBottom: 14 },
  progressWrapCompact: { marginBottom: 8 },
  progBg: { height: 28, justifyContent: 'center' },
  progTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  progBuffer: {
    position: 'absolute',
    left: 0,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.34)',
  },
  progFg: { position: 'absolute', left: 0, height: 4, borderRadius: 2, borderCurve: 'continuous' },
  progThumb: {
    position: 'absolute',
    top: 8,
    width: 12,
    height: 12,
    borderRadius: 6,
    borderCurve: 'continuous',
    borderWidth: 2,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  progTime: {
    color: 'rgba(255,255,255,0.58)',
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  bufferingCaption: {
    color: 'rgba(255,255,255,0.68)',
    fontSize: 10,
    fontFamily: fontFamily.system,
  },
  btnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  sideCtrlBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  transportBtn: {
    width: 50,
    height: 50,
    borderRadius: 25,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 6,
  },
  utilityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    marginTop: 18,
  },
  utilityRowCompact: {
    marginTop: 12,
  },
  utilPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.10)',
  },
  utilPillActive: {
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  utilPillText: {
    color: 'rgba(255,255,255,0.78)',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  utilPillTextActive: {
    color: '#FFFFFF',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  airPlayPill: {
    height: 30,
    minWidth: 38,
    paddingHorizontal: 8,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  airPlayPicker: {
    width: 24,
    height: 24,
  },
  queueSheet: {
    maxHeight: '78%',
    backgroundColor: 'rgba(22,23,31,0.97)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.14)',
  },
  queueHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  queueHeaderTitle: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  queueHeaderText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  queueActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  queueActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.10)',
  },
  queueActionPillText: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  queueActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.10)',
  },
  queueItemRow: { height: QUEUE_ROW_HEIGHT, flexDirection: 'row', alignItems: 'center' },
  queueItem: {
    flex: 1,
    height: QUEUE_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: spacing.md,
  },
  queueItemActive: { backgroundColor: 'rgba(255,255,255,0.08)' },
  queueRemove: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.xs,
  },
  queueInfo: { flex: 1, minWidth: 0 },
  sleepSheet: {
    backgroundColor: 'rgba(22,23,31,0.98)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.14)',
    paddingHorizontal: 18,
  },
  sleepSheetTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    paddingVertical: 10,
  },
  sleepOptRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: 14,
    borderCurve: 'continuous',
    marginBottom: 4,
  },
  sleepOptText: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 15,
    fontFamily: fontFamily.system,
  },
});
