import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { GlassSurface } from './GlassSurface';
import { SquircleView } from './SquircleView';
import { fontFamily, usePalette } from '../theme';

export type ButtonVariant = 'filled' | 'tinted' | 'plain';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps {
  title: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  loading?: boolean;
  icon?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  fullWidth?: boolean;
}

const SIZE_MAP: Record<ButtonSize, { padH: number; padV: number; font: number; radius: number }> = {
  sm: { padH: 14, padV: 9, font: 13, radius: 999 },
  md: { padH: 16, padV: 10, font: 15, radius: 999 },
  lg: { padH: 20, padV: 12, font: 16, radius: 999 },
};

const OUTER_LAYOUT_KEYS = new Set<string>([
  'flex',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'alignSelf',
  'width',
  'minWidth',
  'maxWidth',
  'margin',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
  'marginHorizontal',
  'marginVertical',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'zIndex',
]);

function splitButtonStyle(style?: StyleProp<ViewStyle>): {
  outerLayout: ViewStyle | undefined;
  innerVisual: ViewStyle | undefined;
  stretchInner: boolean;
} {
  if (!style) return { outerLayout: undefined, innerVisual: undefined, stretchInner: false };
  const flat = StyleSheet.flatten(style) as Record<string, unknown> | undefined;
  if (!flat || typeof flat !== 'object') {
    return { outerLayout: undefined, innerVisual: undefined, stretchInner: false };
  }
  const outer: Record<string, unknown> = {};
  const inner: Record<string, unknown> = {};
  let hasOuter = false;
  let hasInner = false;
  for (const [k, v] of Object.entries(flat)) {
    if (v === undefined) continue;
    if (OUTER_LAYOUT_KEYS.has(k)) {
      outer[k] = v;
      hasOuter = true;
    } else {
      inner[k] = v;
      hasInner = true;
    }
  }
  const stretchInner = Boolean(
    outer.flex !== undefined ||
    outer.flexGrow !== undefined ||
    outer.width !== undefined ||
    outer.minWidth !== undefined,
  );
  return {
    outerLayout: hasOuter ? (outer as ViewStyle) : undefined,
    innerVisual: hasInner ? (inner as ViewStyle) : undefined,
    stretchInner,
  };
}

export function Button({
  title,
  onPress,
  variant = 'filled',
  size = 'md',
  disabled,
  loading,
  icon,
  style,
  textStyle,
  fullWidth,
}: ButtonProps) {
  const palette = usePalette();
  const s = SIZE_MAP[size];
  const dim = !!disabled || !!loading;
  const { outerLayout, innerVisual, stretchInner } = splitButtonStyle(style);
  const shouldStretch = Boolean(fullWidth || stretchInner);

  const labelColor =
    variant === 'filled' ? '#fff' : variant === 'tinted' ? palette.tint : palette.label;

  const inner = (
    <View style={styles.row}>
      {loading ? (
        <ActivityIndicator size="small" color={labelColor} style={{ marginRight: 6 }} />
      ) : icon ? (
        <View style={{ marginRight: 6 }}>{icon}</View>
      ) : null}
      <Text
        style={[styles.label, { color: labelColor, fontSize: s.font }, textStyle]}
        numberOfLines={1}
      >
        {title}
      </Text>
    </View>
  );

  const baseBox: ViewStyle = {
    paddingHorizontal: s.padH,
    paddingVertical: s.padV,
    borderRadius: s.radius,
    borderCurve: 'continuous',
  };

  const surfaceBox: StyleProp<ViewStyle> = [
    styles.box,
    baseBox,
    shouldStretch ? styles.full : null,
    variant === 'filled' ? { backgroundColor: palette.tint } : null,
    dim ? styles.dim : null,
    innerVisual,
  ];

  if (variant === 'tinted') {
    return (
      <Pressable
        onPress={onPress}
        disabled={dim}
        style={[fullWidth ? styles.full : null, outerLayout]}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: dim, busy: !!loading }}
      >
        <GlassSurface role="chip" radius={s.radius} style={surfaceBox} interactive={!dim}>
          {inner}
        </GlassSurface>
      </Pressable>
    );
  }

  if (variant === 'filled') {
    return (
      <Pressable
        onPress={onPress}
        disabled={dim}
        style={[fullWidth ? styles.full : null, outerLayout]}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: dim, busy: !!loading }}
      >
        <SquircleView radius={s.radius} style={surfaceBox}>
          {inner}
        </SquircleView>
      </Pressable>
    );
  }

  return (
    <Pressable
      onPress={onPress}
      disabled={dim}
      style={[styles.box, baseBox, fullWidth ? styles.full : null, dim ? styles.dim : null, style]}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: dim, busy: !!loading }}
    >
      {inner}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
  full: { alignSelf: 'stretch' },
  dim: { opacity: 0.5 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  label: {
    fontFamily: fontFamily.system,
    fontWeight: '600',
    includeFontPadding: false,
  },
});
