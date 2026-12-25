import React, { useCallback, useEffect, useRef } from 'react';
import {
  findNodeHandle,
  NativeModules,
  Platform,
  RefreshControl,
  type RefreshControlProps,
} from 'react-native';
import { usePalette } from '../theme';
import { hapticLight } from '../utils/haptics';

interface YayaRefreshFixNative {
  patchSwipeRefresh?: (viewTag: number) => void;
}

const refreshFixNative: YayaRefreshFixNative | undefined =
  Platform.OS === 'android'
    ? (NativeModules?.YayaRefreshFix as YayaRefreshFixNative | undefined)
    : undefined;

/**
 * 统一封装的下拉刷新控件：
 * - 自动适配深浅色背景与主题色；
 * - Android 端带 progressViewOffset 时自动修正 ReactSwipeRefreshLayout 静止白圆外露缺陷。
 */
export function AppRefreshControl({
  colors,
  tintColor,
  progressBackgroundColor,
  progressViewOffset,
  refreshing,
  onRefresh,
  ...rest
}: RefreshControlProps) {
  const palette = usePalette();
  const ref = useRef<RefreshControl | null>(null);
  const handleRefresh = useCallback(() => {
    hapticLight();
    onRefresh?.();
  }, [onRefresh]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const offset = Number(progressViewOffset || 0);
    if (offset <= 0 || !refreshFixNative?.patchSwipeRefresh) return;
    const patch = () => {
      const tag = ref.current ? (findNodeHandle(ref.current) ?? -1) : -1;
      try {
        refreshFixNative.patchSwipeRefresh?.(tag);
      } catch {}
    };
    patch();
    const t = setTimeout(patch, 120);
    return () => clearTimeout(t);
  }, [progressViewOffset]);

  return (
    <RefreshControl
      ref={ref}
      refreshing={refreshing}
      colors={colors ?? [palette.tint]}
      tintColor={tintColor ?? palette.tint}
      progressBackgroundColor={progressBackgroundColor ?? palette.surfaceElevated}
      progressViewOffset={progressViewOffset}
      onRefresh={onRefresh ? handleRefresh : undefined}
      {...rest}
    />
  );
}
