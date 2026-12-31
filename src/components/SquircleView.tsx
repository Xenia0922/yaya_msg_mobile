import React from 'react';
import { Platform, StyleSheet, View, type ViewProps, type ViewStyle } from 'react-native';
import { NativeContinuousCornerView } from '../native/ContinuousCornerView';

export interface SquircleViewProps extends ViewProps {
  radius?: number;
  clipOutline?: boolean;
  /**
   * 启用 Android 原生 G2 连续曲率超椭圆路径裁剪（仅建议用于静态弹窗/对话框等非滚动列表容器）。
   */
  smoothCurve?: boolean;
  children?: React.ReactNode;
}

export function SquircleView({
  radius,
  clipOutline,
  smoothCurve,
  style,
  children,
  ...rest
}: SquircleViewProps) {
  const incoming = style ? (StyleSheet.flatten(style) as ViewStyle | undefined) : undefined;
  const r = radius ?? (typeof incoming?.borderRadius === 'number' ? incoming.borderRadius : 0);

  // Only mount NativeContinuousCornerView on Android when descendant SurfaceView outline
  // clipping or explicit static-modal G2 smoothCurve is requested. When clipOutline is
  // explicitly controlled (e.g. MiniPlayer toggling PiP cover), keep the native host
  // mounted even at radius=0 so child video surfaces are never unmounted/recreated.
  if (
    Platform.OS === 'android' &&
    NativeContinuousCornerView &&
    (clipOutline !== undefined || (smoothCurve && r > 0))
  ) {
    const strokeWidth = typeof incoming?.borderWidth === 'number' ? incoming.borderWidth : 0;
    const strokeColor =
      typeof incoming?.borderColor === 'string' ? incoming.borderColor : 'transparent';

    const needsStrip =
      incoming !== undefined &&
      (incoming.borderWidth !== undefined ||
        incoming.borderColor !== undefined ||
        incoming.borderRadius !== undefined ||
        incoming.overflow !== undefined);

    const hostStyle = needsStrip
      ? (() => {
          const {
            borderWidth: _bw,
            borderColor: _bc,
            borderRadius: _br,
            overflow: _ov,
            ...restStyles
          } = incoming!;
          return restStyles;
        })()
      : style;

    return (
      <NativeContinuousCornerView
        cornerRadiusDp={r}
        strokeWidthDp={strokeWidth}
        strokeColor={strokeColor}
        clipOutline={Boolean(clipOutline) && r > 0}
        smoothCurve={Boolean(smoothCurve) && r > 0}
        style={hostStyle}
        {...rest}
      >
        {children}
      </NativeContinuousCornerView>
    );
  }

  return (
    <View
      style={[
        r > 0 ? { borderRadius: r, borderCurve: 'continuous', overflow: 'hidden' } : null,
        style,
      ]}
      {...rest}
    >
      {children}
    </View>
  );
}

export default SquircleView;
