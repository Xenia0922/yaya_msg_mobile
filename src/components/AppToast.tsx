import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { isOfficialIosLiquidGlassSupported } from '../native/IosLiquidGlassView';
import { shouldRenderToast, toastDurationMs, useUiStore } from '../store';
import { usePalette } from '../theme';
import { APPLE_DURATION, APPLE_SPRING_SNAPPY, APPLE_SPRING_STANDARD } from '../theme/motion';
import { typography } from '../theme/typography';
import { hapticSelection } from '../utils/haptics';
import { GlassSurface } from './GlassSurface';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const EXIT_DURATION_MS = APPLE_DURATION.toastExit;
const DISMISS_DISTANCE = 24;
const DISMISS_VELOCITY_Y = -350;
const DISMISS_DISTANCE_X = 72;
const DISMISS_VELOCITY_X = 650;
const ERROR_TONE_RE =
  /失败|错误|异常|超时|无法|拒绝|不足|未找到|failed|error|timeout|unable|invalid|expired|失敗|エラー|실패|오류/i;
const SUCCESS_TONE_RE =
  /成功|已更新|已保存|已复制|已完成|下载完成|已加入下载|已是最新|已连接|已发送|已删除|已登录|已退出|success|saved|copied|updated|completed|connected|sent|deleted|成功|保存|コピー|성공|저장/i;

type ToastTone = 'success' | 'error' | 'info';

function inferToastTone(message: string): ToastTone {
  if (ERROR_TONE_RE.test(message)) return 'error';
  if (SUCCESS_TONE_RE.test(message)) return 'success';
  return 'info';
}

export default function AppToast({ passive = false }: { passive?: boolean } = {}) {
  const message = useUiStore((state) => state.toastMessage);
  const explicitTone = useUiStore((state) => state.toastTone);
  const toastAction = useUiStore((state) => state.toastAction);
  const toastId = useUiStore((state) => state.toastId);
  const hideToast = useUiStore((state) => state.hideToast);
  const palette = usePalette();
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const useNativeGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency;
  const insets = useSafeAreaInsets();
  const tx = useSharedValue(0);
  const ty = useSharedValue(-22);
  const scale = useSharedValue(0.91);
  const op = useSharedValue(0);
  const iconScale = useSharedValue(0.72);
  const actionPress = useSharedValue(0);
  const toastIdSV = useSharedValue(toastId);
  const reduceMotionSV = useSharedValue(reduceMotion);
  const panActiveSV = useSharedValue(false);
  const mountedToastIdRef = useRef(passive ? useUiStore.getState().toastId : 0);
  const activeToastIdRef = useRef(toastId);
  activeToastIdRef.current = toastId;
  const dismissedToastIdRef = useRef<number | null>(null);
  const isShowingRef = useRef(false);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [fadingOut, setFadingOut] = useState(false);
  const shouldShow = shouldRenderToast({
    message,
    toastId,
    passive,
    mountedToastId: mountedToastIdRef.current,
  });

  const clearTimers = useCallback(() => {
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (clearTimerRef.current) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
  }, []);

  const handleSwipeDismiss = useCallback(
    (dismissedId: number) => {
      if (passive || activeToastIdRef.current !== dismissedId) return;
      if (dismissedToastIdRef.current === dismissedId) return;
      dismissedToastIdRef.current = dismissedId;
      clearTimers();
      setFadingOut(true);
      clearTimerRef.current = setTimeout(
        () => {
          clearTimerRef.current = null;
          hideToast(dismissedId);
        },
        reduceMotion ? 0 : EXIT_DURATION_MS + 30,
      );
    },
    [clearTimers, hideToast, passive, reduceMotion],
  );

  const handleTapDismiss = useCallback(() => {
    if (passive || fadingOut) return;
    const dismissedId = activeToastIdRef.current;
    if (dismissedToastIdRef.current === dismissedId) return;
    dismissedToastIdRef.current = dismissedId;
    clearTimers();
    setFadingOut(true);
    hapticSelection();
    if (reduceMotion) {
      op.value = 0;
    } else {
      const exitEase = Easing.in(Easing.cubic);
      ty.value = withTiming(-16, { duration: EXIT_DURATION_MS, easing: exitEase });
      scale.value = withTiming(0.94, { duration: EXIT_DURATION_MS, easing: exitEase });
      op.value = withTiming(0, { duration: EXIT_DURATION_MS, easing: exitEase });
    }
    clearTimerRef.current = setTimeout(
      () => {
        clearTimerRef.current = null;
        hideToast(dismissedId);
      },
      reduceMotion ? 0 : EXIT_DURATION_MS + 30,
    );
  }, [clearTimers, fadingOut, hideToast, op, passive, reduceMotion, scale, ty]);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!passive && !fadingOut)
        .minDistance(8)
        .onStart(() => {
          'worklet';
          panActiveSV.value = true;
        })
        .onUpdate((e) => {
          'worklet';
          const dy = e.translationY;
          const dx = e.translationX;
          const absX = Math.abs(dx);
          if (absX > Math.abs(dy)) {
            tx.value = dx;
            ty.value = 0;
            if (!reduceMotionSV.value) {
              op.value = Math.max(0, 1 - absX / 160);
              scale.value = Math.max(0.92, 1 - absX / 520);
            }
          } else if (dy < 0) {
            tx.value = 0;
            ty.value = dy;
            if (!reduceMotionSV.value) {
              const dist = Math.abs(dy);
              op.value = Math.max(0, 1 - dist / 88);
              scale.value = Math.max(0.92, 1 - dist / 360);
            }
          } else {
            tx.value = 0;
            ty.value = reduceMotionSV.value ? 0 : dy * 0.16;
            op.value = 1;
            scale.value = 1;
          }
        })
        .onEnd((e, success) => {
          'worklet';
          panActiveSV.value = false;
          const rm = reduceMotionSV.value;
          if (!success) {
            if (rm) {
              tx.value = 0;
              ty.value = 0;
              scale.value = 1;
              op.value = 1;
            } else {
              tx.value = withSpring(0, APPLE_SPRING_STANDARD);
              ty.value = withSpring(0, APPLE_SPRING_STANDARD);
              scale.value = withSpring(1, APPLE_SPRING_STANDARD);
              op.value = withTiming(1, { duration: 120, easing: Easing.out(Easing.quad) });
            }
            return;
          }
          const dismissHorizontal =
            Math.abs(e.translationX) > DISMISS_DISTANCE_X ||
            Math.abs(e.velocityX) > DISMISS_VELOCITY_X;
          const dismissVertical =
            e.translationY < -DISMISS_DISTANCE || e.velocityY < DISMISS_VELOCITY_Y;
          if (dismissHorizontal || dismissVertical) {
            if (rm) {
              tx.value = 0;
              ty.value = 0;
              scale.value = 1;
              op.value = 0;
            } else {
              const exitEase = Easing.in(Easing.cubic);
              if (dismissHorizontal) {
                const dir = e.translationX >= 0 ? 1 : -1;
                tx.value = withTiming(dir * 180, {
                  duration: EXIT_DURATION_MS,
                  easing: exitEase,
                });
              } else {
                ty.value = withTiming(-56, { duration: EXIT_DURATION_MS, easing: exitEase });
              }
              scale.value = withTiming(0.92, { duration: EXIT_DURATION_MS, easing: exitEase });
              op.value = withTiming(0, { duration: EXIT_DURATION_MS, easing: exitEase });
            }
            scheduleOnRN(handleSwipeDismiss, toastIdSV.value);
            return;
          }
          if (rm) {
            tx.value = 0;
            ty.value = 0;
            scale.value = 1;
            op.value = 1;
          } else {
            tx.value = withSpring(0, APPLE_SPRING_STANDARD);
            ty.value = withSpring(0, APPLE_SPRING_STANDARD);
            scale.value = withSpring(1, APPLE_SPRING_STANDARD);
            op.value = withTiming(1, { duration: 120, easing: Easing.out(Easing.quad) });
          }
        })
        .onFinalize(() => {
          'worklet';
          if (!panActiveSV.value) return;
          panActiveSV.value = false;
          if (reduceMotionSV.value) {
            tx.value = 0;
            ty.value = 0;
            scale.value = 1;
            op.value = 1;
          } else {
            tx.value = withSpring(0, APPLE_SPRING_STANDARD);
            ty.value = withSpring(0, APPLE_SPRING_STANDARD);
            scale.value = withSpring(1, APPLE_SPRING_STANDARD);
            op.value = withTiming(1, { duration: 120, easing: Easing.out(Easing.quad) });
          }
        }),
    [
      fadingOut,
      handleSwipeDismiss,
      op,
      panActiveSV,
      passive,
      reduceMotionSV,
      scale,
      toastIdSV,
      tx,
      ty,
    ],
  );

  const animStyle = useAnimatedStyle(() => ({
    opacity: op.value,
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }));

  const iconAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconScale.value }],
  }));

  const actionAnimStyle = useAnimatedStyle(() => ({
    opacity: 1 - 0.22 * actionPress.value,
    transform: [{ scale: reduceMotionSV.value ? 1 : 1 - 0.05 * actionPress.value }],
  }));

  const resolvedTone = useMemo<ToastTone>(
    () => explicitTone ?? inferToastTone(message),
    [explicitTone, message],
  );

  useEffect(() => {
    toastIdSV.value = toastId;
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV, toastId, toastIdSV]);

  useEffect(() => {
    clearTimers();
    if (!shouldShow) {
      isShowingRef.current = false;
      dismissedToastIdRef.current = null;
      setFadingOut(false);
      tx.value = 0;
      ty.value = reduceMotion ? 0 : -22;
      scale.value = reduceMotion ? 1 : 0.91;
      iconScale.value = reduceMotion ? 1 : 0.72;
      op.value = 0;
      return;
    }

    const wasShowing = isShowingRef.current;
    isShowingRef.current = true;
    dismissedToastIdRef.current = null;
    setFadingOut(false);
    tx.value = 0;
    if (reduceMotion) {
      ty.value = 0;
      scale.value = 1;
      iconScale.value = 1;
      op.value = 1;
    } else if (wasShowing) {
      ty.value = withSpring(0, APPLE_SPRING_STANDARD);
      op.value = withTiming(1, { duration: 120, easing: Easing.out(Easing.quad) });
      scale.value = 0.97;
      scale.value = withSpring(1, APPLE_SPRING_STANDARD);
      iconScale.value = 0.85;
      iconScale.value = withSpring(1, APPLE_SPRING_STANDARD);
    } else {
      ty.value = -22;
      scale.value = 0.91;
      iconScale.value = 0.72;
      op.value = 0;
      ty.value = withSpring(0, APPLE_SPRING_STANDARD);
      scale.value = withSpring(1, APPLE_SPRING_STANDARD);
      iconScale.value = withSpring(1, APPLE_SPRING_STANDARD);
      op.value = withTiming(1, { duration: 150, easing: Easing.out(Easing.cubic) });
    }

    const duration = toastDurationMs(message) + (toastAction && !passive ? 800 : 0);
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      if (dismissedToastIdRef.current === toastId) return;
      dismissedToastIdRef.current = toastId;
      setFadingOut(true);
      if (reduceMotion) {
        op.value = 0;
      } else {
        const exitEase = Easing.in(Easing.cubic);
        ty.value = withTiming(-16, { duration: EXIT_DURATION_MS, easing: exitEase });
        scale.value = withTiming(0.94, { duration: EXIT_DURATION_MS, easing: exitEase });
        op.value = withTiming(0, { duration: EXIT_DURATION_MS, easing: exitEase });
      }
      if (!passive) {
        clearTimerRef.current = setTimeout(
          () => {
            clearTimerRef.current = null;
            hideToast(toastId);
          },
          reduceMotion ? 0 : EXIT_DURATION_MS + 30,
        );
      }
    }, duration);
    return clearTimers;
  }, [
    clearTimers,
    hideToast,
    iconScale,
    message,
    op,
    passive,
    reduceMotion,
    scale,
    shouldShow,
    toastAction,
    toastId,
    tx,
    ty,
  ]);

  if (!shouldShow) return null;

  const tone = resolvedTone;
  const toneColor =
    tone === 'error' ? palette.danger : tone === 'success' ? palette.success : palette.tint;
  const toneSoft =
    tone === 'error'
      ? palette.dangerSoft
      : tone === 'success'
        ? palette.successSoft
        : palette.tintSoft;
  const iconName =
    tone === 'error' ? 'alert-circle' : tone === 'success' ? 'check-circle' : 'information-outline';

  const showAction = Boolean(toastAction && !passive);
  const banner = (
    <Pressable
      disabled={passive || fadingOut}
      onPress={handleTapDismiss}
      pointerEvents={passive || fadingOut ? 'none' : 'auto'}
      style={[
        styles.banner,
        showAction ? styles.bannerWithAction : null,
        useNativeGlass
          ? {
              backgroundColor: 'transparent',
              borderWidth: 0,
              shadowOpacity: 0,
            }
          : {
              backgroundColor: palette.surfaceElevated,
              borderColor: palette.hairline,
              shadowColor: palette.name === 'dark' ? '#000000' : '#404556',
            },
      ]}
    >
      {useNativeGlass ? (
        <GlassSurface asBackground role="toast" glassStyle="regular" radius={22} />
      ) : null}
      <Animated.View style={[styles.iconWrap, { backgroundColor: toneSoft }, iconAnimStyle]}>
        <MaterialCommunityIcons name={iconName} size={17} color={toneColor} />
      </Animated.View>
      <Text
        numberOfLines={2}
        ellipsizeMode="tail"
        style={[typography.footnote, styles.message, { color: palette.label }]}
      >
        {message}
      </Text>
      {showAction && toastAction ? (
        <AnimatedPressable
          accessibilityRole="button"
          accessibilityLabel={toastAction.label}
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
          onPressIn={() => {
            actionPress.value = reduceMotion
              ? 1
              : withTiming(1, { duration: 60, easing: Easing.out(Easing.quad) });
          }}
          onPressOut={() => {
            actionPress.value = reduceMotion ? 0 : withSpring(0, APPLE_SPRING_SNAPPY);
          }}
          onPress={() => {
            hapticSelection();
            const fn = toastAction.onPress;
            clearTimers();
            hideToast(toastId);
            fn();
          }}
          style={[styles.actionBtn, { backgroundColor: toneSoft }, actionAnimStyle]}
        >
          <Text style={[typography.footnote, styles.actionText, { color: toneColor }]}>
            {toastAction.label}
          </Text>
        </AnimatedPressable>
      ) : null}
    </Pressable>
  );

  return (
    <Animated.View
      pointerEvents={passive ? 'none' : 'box-none'}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[
        styles.outer,
        {
          top: Math.max(insets.top, 8) + 8,
        },
        animStyle,
      ]}
    >
      {passive ? banner : <GestureDetector gesture={panGesture}>{banner}</GestureDetector>}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  outer: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 9999,
    alignItems: 'center',
  },
  banner: {
    alignSelf: 'center',
    minWidth: 168,
    maxWidth: 460,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 9,
    paddingRight: 16,
    paddingVertical: 7,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    ...Platform.select({
      ios: {
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.14,
        shadowRadius: 14,
      },
      android: { elevation: 6 },
      default: null,
    }),
  },
  bannerWithAction: {
    paddingRight: 8,
  },
  iconWrap: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  message: {
    flexShrink: 1,
    minWidth: 0,
    fontWeight: '600',
    lineHeight: 18,
  },
  actionBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  actionText: {
    fontWeight: '700',
    lineHeight: 16,
  },
});
