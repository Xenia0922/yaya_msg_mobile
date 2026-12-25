import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View, useWindowDimensions } from 'react-native';
import Reanimated, {
  Easing as REasing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { DanmakuItem } from '../utils/danmaku';
import { useDanmakuSettings } from '../store/danmakuSettings';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';

const BASE_DURATION = 7000;
const REDUCED_MOTION_MIN_MS = 1600;
const REDUCED_MOTION_MAX_MS = 2600;
const REDUCED_MOTION_SCALE = 0.35;
const SAFE_GAP = 600;

const SEEK_FORWARD_MS = 3500;
const MAX_LANE_DELAY_MS = 4000;

const MAX_ACTIVE = 40;
const EXIT_FADE_MS = 140;
const PAUSE_FADE_MS = 140;
const PAUSED_OPACITY = 0.65;

function computeBulletDuration(speed: number, reduceMotion: boolean): number {
  const safeSpeed = speed > 0 ? speed : 1;
  if (!reduceMotion) return BASE_DURATION / safeSpeed;
  return Math.min(
    REDUCED_MOTION_MAX_MS,
    Math.max(REDUCED_MOTION_MIN_MS, Math.round((BASE_DURATION * REDUCED_MOTION_SCALE) / safeSpeed)),
  );
}

interface ActiveDanmaku {
  key: string;
  text: string;
  lane: number;
  duration: number;
  delay: number;
  exiting?: boolean;
}

function pickLeastLoadedLane(lanes: number[], laneCount: number): number {
  let lane = 0;
  for (let i = 1; i < laneCount; i++) {
    if ((lanes[i] ?? 0) < (lanes[lane] ?? 0)) lane = i;
  }
  return lane;
}

function appendActiveDanmaku(prev: ActiveDanmaku[], next: ActiveDanmaku[]): ActiveDanmaku[] {
  const merged = [...prev, ...next];
  if (merged.length <= MAX_ACTIVE) return merged;
  let overflow = merged.length - MAX_ACTIVE;
  const filtered: ActiveDanmaku[] = [];
  for (const item of merged) {
    if (overflow > 0 && item.exiting) {
      overflow -= 1;
      continue;
    }
    filtered.push(item);
  }
  if (overflow <= 0) return filtered;
  return filtered.slice(overflow);
}

interface DanmakuBulletItemProps {
  id: string;
  text: string;
  top: number;
  fontSize: number;
  width: number;
  duration: number;
  delay: number;
  reduceMotion: boolean;
  paused: boolean;
  exiting: boolean;
  onComplete: (id: string) => void;
}

const DanmakuBulletItem = memo(function DanmakuBulletItem({
  id,
  text,
  top,
  fontSize: fs,
  width: w,
  duration,
  delay,
  reduceMotion,
  paused,
  exiting,
  onComplete,
}: DanmakuBulletItemProps) {
  const progress = useSharedValue(0);
  const fadeOpacity = useSharedValue(paused ? PAUSED_OPACITY : 1);
  const remainingDelayRef = useRef(Math.max(0, Math.round(delay)));
  const remainingDurationRef = useRef(Math.max(16, Math.round(duration)));
  const startedAtRef = useRef<number | null>(null);
  const travelLeft = Math.max(w * 0.85, text.length * fs + 48);

  useEffect(() => {
    return () => {
      startedAtRef.current = null;
      cancelAnimation(progress);
      cancelAnimation(fadeOpacity);
    };
  }, [fadeOpacity, progress]);

  useEffect(() => {
    const consumeElapsed = () => {
      if (startedAtRef.current === null) return;
      const elapsed = Date.now() - startedAtRef.current;
      startedAtRef.current = null;
      if (elapsed < remainingDelayRef.current) {
        remainingDelayRef.current = Math.max(0, remainingDelayRef.current - elapsed);
      } else {
        const travelElapsed = elapsed - remainingDelayRef.current;
        remainingDelayRef.current = 0;
        remainingDurationRef.current = Math.max(16, remainingDurationRef.current - travelElapsed);
      }
    };

    if (exiting) {
      consumeElapsed();
      cancelAnimation(progress);
      cancelAnimation(fadeOpacity);
      fadeOpacity.value = withTiming(
        0,
        { duration: EXIT_FADE_MS, easing: REasing.out(REasing.quad) },
        (finished) => {
          'worklet';
          if (finished) {
            scheduleOnRN(onComplete, id);
          }
        },
      );
      return;
    }

    if (paused) {
      consumeElapsed();
      cancelAnimation(progress);
      cancelAnimation(fadeOpacity);
      fadeOpacity.value = reduceMotion
        ? PAUSED_OPACITY
        : withTiming(PAUSED_OPACITY, {
            duration: PAUSE_FADE_MS,
            easing: REasing.out(REasing.quad),
          });
      return;
    }

    consumeElapsed();
    cancelAnimation(fadeOpacity);
    fadeOpacity.value = reduceMotion
      ? 1
      : withTiming(1, {
          duration: PAUSE_FADE_MS,
          easing: REasing.out(REasing.quad),
        });

    startedAtRef.current = Date.now();
    const nextDelay = remainingDelayRef.current;
    const nextDuration = remainingDurationRef.current;
    const travel = withTiming(1, { duration: nextDuration, easing: REasing.linear }, (finished) => {
      'worklet';
      if (finished) {
        scheduleOnRN(onComplete, id);
      }
    });
    progress.value = nextDelay > 0 ? withDelay(nextDelay, travel) : travel;
  }, [exiting, fadeOpacity, id, onComplete, paused, progress, reduceMotion]);

  const animatedStyle = useAnimatedStyle(() => {
    if (reduceMotion) {
      const curveOpacity = interpolate(
        progress.value,
        [0, 0.12, 0.85, 1],
        [0, 1, 1, 0],
        Extrapolation.CLAMP,
      );
      return {
        opacity: curveOpacity * fadeOpacity.value,
        transform: [{ translateX: 0 }],
      };
    }
    return {
      opacity: fadeOpacity.value,
      transform: [
        {
          translateX: interpolate(progress.value, [0, 1], [w, -travelLeft], Extrapolation.CLAMP),
        },
      ],
    };
  }, [reduceMotion, travelLeft, w]);

  return (
    <Reanimated.Text
      numberOfLines={reduceMotion ? 1 : undefined}
      style={[
        styles.bullet,
        reduceMotion ? styles.bulletReduced : null,
        { top, fontSize: fs, color: '#ffffff' },
        animatedStyle,
      ]}
    >
      {text}
    </Reanimated.Text>
  );
});

export interface DanmakuOverlayProps {
  danmaku: DanmakuItem[];
  currentTime: number;
  visible: boolean;
  paused?: boolean;

  live?: boolean;
  opacity?: number;

  liveItems?: Array<{ key: string; text: string }>;
}

export function DanmakuOverlay({
  danmaku,
  currentTime,
  visible,
  paused = false,
  live = false,
  opacity: opacityProp,
  liveItems,
}: DanmakuOverlayProps) {
  const { enabled, opacity: sOpacity, speed, area, fontSize } = useDanmakuSettings();
  const { reduceMotion } = useAccessibilityPrefs();
  const [appActive, setAppActive] = useState(
    () => !AppState.currentState || AppState.currentState === 'active',
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setAppActive(nextState === 'active');
    });
    return () => sub.remove();
  }, []);

  const isVisible = visible && enabled;
  const isPaused = paused || !appActive;
  const canSpawn = isVisible && !isPaused;

  const [active, setActive] = useState<ActiveDanmaku[]>([]);
  const activeRef = useRef<ActiveDanmaku[]>([]);
  activeRef.current = active;
  const lastTime = useRef(0);
  const replayLaneFreeAt = useRef<number[]>([]);
  const liveLaneFreeAt = useRef<number[]>([]);
  const counter = useRef(0);
  const mountedRef = useRef(true);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
      activeRef.current = [];
    };
  }, []);

  const removeBullet = useCallback((id: string) => {
    if (!mountedRef.current) return;
    setActive((prev) => prev.filter((item) => item.key !== id));
  }, []);

  const resetLanes = useCallback(() => {
    replayLaneFreeAt.current = replayLaneFreeAt.current.map(() => 0);
    liveLaneFreeAt.current = liveLaneFreeAt.current.map(() => 0);
  }, []);

  const fadeOutAllBullets = useCallback(() => {
    if (!activeRef.current.length) return;
    if (!activeRef.current.some((item) => !item.exiting)) return;
    setActive((prev) => {
      if (!prev.length) return prev;
      if (prev.every((item) => item.exiting)) return prev;
      return prev.map((item) => (item.exiting ? item : { ...item, exiting: true }));
    });
    if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      if (mountedRef.current) {
        setActive((prev) => prev.filter((item) => !item.exiting));
      }
    }, EXIT_FADE_MS + 40);
  }, []);

  const { width, height: screenH } = useWindowDimensions();

  const insets = useSafeAreaInsets();
  const topOffset = (insets?.top || 0) + 8;

  const rowH = fontSize + 10;
  let laneCount = Math.max(8, Math.floor(((screenH - topOffset) * 0.92) / rowH));
  if (area === 'top')
    laneCount = Math.max(4, Math.min(6, Math.floor(((screenH - topOffset) * 0.4) / rowH)));
  else if (area === 'half')
    laneCount = Math.max(6, Math.floor(((screenH - topOffset) * 0.55) / rowH));

  useEffect(() => {
    if (replayLaneFreeAt.current.length !== laneCount) {
      replayLaneFreeAt.current = new Array(laneCount).fill(0);
    }
    if (liveLaneFreeAt.current.length !== laneCount) {
      liveLaneFreeAt.current = new Array(laneCount).fill(0);
    }
  }, [laneCount]);

  useEffect(() => {
    if (!isVisible) {
      lastTime.current = currentTime;
      fadeOutAllBullets();
      resetLanes();
      return;
    }

    if (isPaused) {
      lastTime.current = currentTime;
      return;
    }

    const from = lastTime.current;
    const to = currentTime;
    lastTime.current = to;

    if (to <= from) {
      if (to < from) {
        fadeOutAllBullets();
        resetLanes();
      }
      return;
    }
    if (!danmaku.length) {
      return;
    }
    const deltaMs = (to - from) * 1000;

    if (deltaMs > SEEK_FORWARD_MS) {
      fadeOutAllBullets();
      resetLanes();
      return;
    }

    const spawned = danmaku.filter((d) => d.time > from && d.time <= to);
    if (!spawned.length) return;

    const duration = computeBulletDuration(speed, reduceMotion);

    const newOnes: ActiveDanmaku[] = spawned.map((d) => {
      const lane = pickLeastLoadedLane(replayLaneFreeAt.current, laneCount);

      const laneDelay = Math.min(
        MAX_LANE_DELAY_MS,
        Math.max(0, ((replayLaneFreeAt.current[lane] ?? 0) - to) * 1000),
      );

      const entryDelay = live ? 0 : Math.max(0, (d.time - from) * 1000);
      const startDelay = Math.max(laneDelay, entryDelay);

      replayLaneFreeAt.current[lane] = to + (startDelay + duration + SAFE_GAP) / 1000;

      return {
        key: `d${counter.current++}`,
        text: d.text,
        lane,
        duration,
        delay: Math.round(startDelay),
      };
    });
    setActive((prev) => appendActiveDanmaku(prev, newOnes));
  }, [
    currentTime,
    isVisible,
    isPaused,
    danmaku,
    laneCount,
    speed,
    live,
    reduceMotion,
    fadeOutAllBullets,
    resetLanes,
  ]);

  const seenLive = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!canSpawn || !liveItems || !liveItems.length) return;
    const fresh = liveItems.filter((i) => i.key && !seenLive.current.has(i.key));
    if (!fresh.length) return;
    fresh.forEach((i) => seenLive.current.add(i.key));

    if (seenLive.current.size > 600) {
      seenLive.current = new Set(liveItems.map((i) => i.key));
    }

    const duration = computeBulletDuration(speed, reduceMotion);
    const now = Date.now() / 1000;
    const newOnes: ActiveDanmaku[] = fresh.map((d) => {
      const lane = pickLeastLoadedLane(liveLaneFreeAt.current, laneCount);
      const laneDelay = Math.min(
        MAX_LANE_DELAY_MS,
        Math.max(0, ((liveLaneFreeAt.current[lane] ?? 0) - now) * 1000),
      );
      liveLaneFreeAt.current[lane] = now + (laneDelay + duration + SAFE_GAP) / 1000;

      return {
        key: `L${counter.current++}`,
        text: d.text,
        lane,
        duration,
        delay: Math.round(laneDelay),
      };
    });
    setActive((prev) => appendActiveDanmaku(prev, newOnes));
  }, [liveItems, canSpawn, laneCount, speed, reduceMotion]);

  if (!isVisible && active.length === 0) return null;
  const opacity = opacityProp ?? sOpacity;

  return (
    <View
      style={[StyleSheet.absoluteFill, { opacity, zIndex: 30, pointerEvents: 'none' }]}
      pointerEvents="none"
    >
      {active.map((a) => (
        <DanmakuBulletItem
          key={a.key}
          id={a.key}
          text={a.text}
          top={topOffset + a.lane * (fontSize + 10)}
          fontSize={fontSize}
          width={width}
          duration={a.duration}
          delay={a.delay}
          reduceMotion={reduceMotion}
          paused={isPaused}
          exiting={Boolean(a.exiting)}
          onComplete={removeBullet}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bullet: {
    position: 'absolute',
    left: 0,
    fontWeight: '700',
    color: '#ffffff',
    textShadowColor: 'rgba(0,0,0,0.95)',
    textShadowOffset: { width: 1, height: 1 },
    textShadowRadius: 3,
    paddingHorizontal: 6,
  },
  bulletReduced: {
    left: 16,
    right: 16,
    textAlign: 'center',
  },
});
