import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { shouldRenderToast, toastDurationMs, useUiStore } from '../store';
import { usePalette } from '../theme';
import { typography } from '../theme/typography';

const EXIT_DURATION_MS = 140;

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
  const ty = useSharedValue(-8);
  const op = useSharedValue(0);
  const mountedToastIdRef = useRef(passive ? useUiStore.getState().toastId : 0);
  const [fadingOut, setFadingOut] = useState(false);
  const shouldShow = shouldRenderToast({
    message,
    toastId,
    passive,
    mountedToastId: mountedToastIdRef.current,
  });

  const animStyle = useAnimatedStyle(() => ({
    opacity: op.value,
    transform: [{ translateY: ty.value }],
  }));

  useEffect(() => {
    if (!shouldShow) {
      setFadingOut(false);
      ty.value = reduceMotion ? 0 : -8;
      op.value = 0;
      return;
    }

    setFadingOut(false);
    if (reduceMotion) {
      ty.value = 0;
      op.value = 1;
    } else {
      ty.value = -8;
      op.value = 0;
      const enterEase = Easing.out(Easing.cubic);
      ty.value = withTiming(0, { duration: 150, easing: enterEase });
      op.value = withTiming(1, { duration: 150, easing: enterEase });
    }

    const duration = toastDurationMs(message) + (toastAction && !passive ? 800 : 0);
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const exitTimer = setTimeout(() => {
      setFadingOut(true);
      if (reduceMotion) {
        op.value = 0;
      } else {
        const exitEase = Easing.in(Easing.cubic);
        ty.value = withTiming(-6, { duration: EXIT_DURATION_MS, easing: exitEase });
        op.value = withTiming(0, { duration: EXIT_DURATION_MS, easing: exitEase });
      }
      if (!passive) {
        clearTimer = setTimeout(
          () => {
            clearTimer = null;
            hideToast(toastId);
          },
          reduceMotion ? 0 : EXIT_DURATION_MS + 30,
        );
      }
    }, duration);
    return () => {
      clearTimeout(exitTimer);
      if (clearTimer) {
        clearTimeout(clearTimer);
        clearTimer = null;
      }
    };
  }, [hideToast, message, op, passive, reduceMotion, shouldShow, toastAction, toastId, ty]);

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
  const interactive = Boolean(showAction && !fadingOut);

  return (
    <Animated.View
      pointerEvents={interactive ? 'box-none' : 'none'}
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
      <View
        pointerEvents={interactive ? 'auto' : 'none'}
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
        <View style={[styles.iconWrap, { backgroundColor: toneSoft }]}>
          <MaterialCommunityIcons name={iconName} size={17} color={toneColor} />
        </View>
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
