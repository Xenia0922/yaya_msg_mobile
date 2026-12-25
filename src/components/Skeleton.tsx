import React from 'react';
import { AppState, type StyleProp, type ViewStyle } from 'react-native';
import Reanimated, {
  cancelAnimation,
  Easing,
  makeMutable,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { usePalette, radii } from '../theme';

const SKELETON_BASE_OPACITY = 0.55;
const SKELETON_STATIC_OPACITY = 0.72;

// 全站共享单一 UI 线程脉冲时钟，避免几十个骨架条创建独立动画循环
let sharedPulse: SharedValue<number> | null = null;
const activeConsumers = new Set<symbol>();
let sharedRunning = false;
let appActive = AppState.currentState === 'active';
let appSubInstalled = false;

function getSharedPulse(): SharedValue<number> {
  if (!sharedPulse) {
    sharedPulse = makeMutable(SKELETON_BASE_OPACITY);
  }
  return sharedPulse;
}

function stopSharedPulse() {
  if (!sharedRunning || !sharedPulse) return;
  sharedRunning = false;
  cancelAnimation(sharedPulse);
  sharedPulse.value = SKELETON_BASE_OPACITY;
}

function syncSharedPulse() {
  if (activeConsumers.size === 0 || !appActive) {
    stopSharedPulse();
    return;
  }
  if (sharedRunning) return;
  const pulse = getSharedPulse();
  sharedRunning = true;
  pulse.value = SKELETON_BASE_OPACITY;
  pulse.value = withRepeat(
    withSequence(
      withTiming(1, { duration: 720, easing: Easing.inOut(Easing.quad) }),
      withTiming(SKELETON_BASE_OPACITY, { duration: 720, easing: Easing.inOut(Easing.quad) }),
    ),
    -1,
    false,
  );
}

function ensureAppStateListener() {
  if (appSubInstalled) return;
  appSubInstalled = true;
  AppState.addEventListener('change', (next) => {
    appActive = next === 'active';
    syncSharedPulse();
  });
}

export interface SkeletonProps {
  width?: number | string;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}

export function Skeleton({
  width = '100%' as const,
  height = 14,
  radius = radii.sm,
  style,
}: SkeletonProps) {
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const pulse = getSharedPulse();
  const reduceMotionSV = useSharedValue(reduceMotion);

  React.useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);

  React.useEffect(() => {
    if (reduceMotion) return undefined;
    ensureAppStateListener();
    const token = Symbol('skeleton-pulse');
    activeConsumers.add(token);
    syncSharedPulse();
    return () => {
      activeConsumers.delete(token);
      syncSharedPulse();
    };
  }, [reduceMotion]);

  const pulseStyle = useAnimatedStyle(() => ({
    opacity: reduceMotionSV.value ? SKELETON_STATIC_OPACITY : pulse.value,
  }));

  return (
    <Reanimated.View
      style={[
        {
          width: width as any,
          height,
          borderRadius: radius,
          borderCurve: 'continuous',
          backgroundColor: palette.fill3,
        },
        pulseStyle,
        style,
      ]}
    />
  );
}

export function SkeletonRow() {
  return <Skeleton width="60%" height={12} radius={6} style={{ marginVertical: 6 }} />;
}
