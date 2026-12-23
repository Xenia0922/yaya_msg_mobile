import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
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
import { shouldRenderToast, toastDurationMs, useUiStore } from '../store';
import { usePalette } from '../theme';
import { typography } from '../theme/typography';

const EXIT_DURATION_MS = 140;
const DISMISS_DISTANCE = 24;
const DISMISS_VELOCITY_Y = -350;
const ENTER_SPRING = { damping: 22, stiffness: 320, mass: 0.72 } as const;
const ICON_POP_SPRING = { damping: 16, stiffness: 340, mass: 0.6 } as const;

type ToastTone = 'success' | 'error' | 'info';

function inferToastTone(message: string): ToastTone {
  if (
    /失败|错误|异常|超时|无法|拒绝|不足|未找到|failed|error|timeout|unable|invalid|expired|失敗|エラー|실패|오류/i.test(
      message,
    )
  )
    return 'error';
  if (
    /成功|已更新|已保存|已复制|已完成|下载完成|已加入下载|已是最新|已连接|已发送|已删除|已登录|已退出|success|saved|copied|updated|completed|connected|sent|deleted|成功|保存|コピー|성공|저장/i.test(
      message,
    )
  )
    return 'success';
  return 'info';
}

export default function AppToast({ passive = false }: { passive?: boolean } = {}) {
  const message = useUiStore((state) => state.toastMessage);
  const explicitTone = useUiStore((state) => state.toastTone);
  const toastAction = useUiStore((state) => state.toastAction);
  const toastId = useUiStore((state) => state.toastId);
  const hideToast = useUiStore((state) => state.hideToast);
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const insets = useSafeAreaInsets();
  const ty = useSharedValue(-22);
  const scale = useSharedValue(0.91);
  const op = useSharedValue(0);
  const iconScale = useSharedValue(0.72);
  const toastIdSV = useSharedValue(toastId);
  const reduceMotionSV = useSharedValue(reduceMotion);
  const mountedToastIdRef = useRef(passive ? useUiStore.getState().toastId : 0);
  const activeToastIdRef = useRef(toastId);
  activeToastIdRef.current = toastId;
  const dismissedToastIdRef = useRef<number | null>(null);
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

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!passive && !fadingOut)
        .activeOffsetY([-6, 12])
        .failOffsetX([-24, 24])
        .onUpdate((e) => {
          'worklet';
          const dy = e.translationY;
          if (dy < 0) {
            ty.value = dy;
            if (!reduceMotionSV.value) {
              const dist = Math.abs(dy);
              op.value = Math.max(0, 1 - dist / 88);
              scale.value = Math.max(0.92, 1 - dist / 360);
            }
          } else {
            ty.value = reduceMotionSV.value ? 0 : dy * 0.16;
            op.value = 1;
            scale.value = 1;
          }
        })
        .onEnd((e) => {
          'worklet';
          const rm = reduceMotionSV.value;
          if (e.translationY < -DISMISS_DISTANCE || e.velocityY < DISMISS_VELOCITY_Y) {
            if (rm) {
              ty.value = 0;
              scale.value = 1;
              op.value = 0;
            } else {
              const exitEase = Easing.in(Easing.cubic);
              ty.value = withTiming(-56, { duration: EXIT_DURATION_MS, easing: exitEase });
              scale.value = withTiming(0.92, { duration: EXIT_DURATION_MS, easing: exitEase });
              op.value = withTiming(0, { duration: EXIT_DURATION_MS, easing: exitEase });
            }
            scheduleOnRN(handleSwipeDismiss, toastIdSV.value);
            return;
          }
          if (rm) {
            ty.value = 0;
            scale.value = 1;
            op.value = 1;
          } else {
            ty.value = withSpring(0, ENTER_SPRING);
            scale.value = withSpring(1, ENTER_SPRING);
            op.value = withTiming(1, { duration: 120, easing: Easing.out(Easing.quad) });
          }
        }),
    [fadingOut, handleSwipeDismiss, op, passive, reduceMotionSV, scale, toastIdSV, ty],
  );

  const animStyle = useAnimatedStyle(() => ({
    opacity: op.value,
    transform: [{ translateY: ty.value }, { scale: scale.value }],
  }));

  const iconAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconScale.value }],
  }));

  useEffect(() => {
    toastIdSV.value = toastId;
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV, toastId, toastIdSV]);

  useEffect(() => {
    clearTimers();
    if (!shouldShow) {
      dismissedToastIdRef.current = null;
      setFadingOut(false);
      ty.value = reduceMotion ? 0 : -22;
      scale.value = reduceMotion ? 1 : 0.91;
      iconScale.value = reduceMotion ? 1 : 0.72;
      op.value = 0;
      return;
    }

    dismissedToastIdRef.current = null;
    setFadingOut(false);
    if (reduceMotion) {
      ty.value = 0;
      scale.value = 1;
      iconScale.value = 1;
      op.value = 1;
    } else {
      ty.value = -22;
      scale.value = 0.91;
      iconScale.value = 0.72;
      op.value = 0;
      ty.value = withSpring(0, ENTER_SPRING);
      scale.value = withSpring(1, ENTER_SPRING);
      iconScale.value = withSpring(1, ICON_POP_SPRING);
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
    ty,
  ]);

  if (!shouldShow) return null;

  const tone = explicitTone ?? inferToastTone(message);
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
    <View
      pointerEvents={passive || fadingOut ? 'none' : 'auto'}
      style={[
        styles.banner,
        showAction ? styles.bannerWithAction : null,
        {
          backgroundColor: palette.surfaceElevated,
          borderColor: palette.hairline,
          shadowColor: palette.name === 'dark' ? '#000000' : '#404556',
        },
      ]}
    >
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
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={toastAction.label}
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
          onPress={() => {
            const fn = toastAction.onPress;
            clearTimers();
            hideToast(toastId);
            fn();
          }}
          style={({ pressed }) => [
            styles.actionBtn,
            {
              backgroundColor: toneSoft,
              opacity: pressed ? 0.72 : 1,
            },
          ]}
        >
          <Text style={[typography.footnote, styles.actionText, { color: toneColor }]}>
            {toastAction.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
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
