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
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { fontFamily, usePalette } from '../theme';

export type ButtonVariant = 'filled' | 'tinted' | 'plain' | 'destructive';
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

const SIZE_MAP: Record<
  ButtonSize,
  { padH: number; padV: number; minH: number; font: number; radius: number }
> = {
  sm: { padH: 14, padV: 8, minH: 38, font: 13, radius: 999 },
  md: { padH: 18, padV: 10, minH: 44, font: 15, radius: 999 },
  lg: { padH: 22, padV: 13, minH: 50, font: 16, radius: 999 },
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
  const { reduceMotion } = useAccessibilityPrefs();
  const s = SIZE_MAP[size];
  const dim = !!disabled || !!loading;
  const { outerLayout, innerVisual, stretchInner } = splitButtonStyle(style);
  const shouldStretch = Boolean(fullWidth || stretchInner);
  const hitSlop = size === 'sm' ? { top: 4, bottom: 4, left: 4, right: 4 } : undefined;

  const labelColor =
    variant === 'filled'
      ? palette.onTint
      : variant === 'destructive'
        ? palette.name === 'dark'
          ? palette.onTint
          : '#FFFFFF'
        : variant === 'tinted'
          ? palette.tint
          : palette.label;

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
    minHeight: s.minH,
    borderRadius: s.radius,
    borderCurve: 'continuous',
  };

  const surfaceBox: StyleProp<ViewStyle> = [
    styles.box,
    baseBox,
    shouldStretch ? styles.full : null,
    variant === 'filled'
      ? { backgroundColor: palette.tint }
      : variant === 'destructive'
        ? { backgroundColor: palette.danger }
        : variant === 'tinted'
          ? { borderColor: palette.tintBorder }
          : null,
    dim ? styles.dim : null,
    innerVisual,
  ];

  const pressFeedback = (pressed: boolean) =>
    !dim && pressed ? (reduceMotion ? styles.pressedFade : styles.pressedMotion) : null;

  if (variant === 'tinted') {
    return (
      <Pressable
        onPress={onPress}
        disabled={dim}
        hitSlop={hitSlop}
        style={({ pressed }) => [
          fullWidth ? styles.full : null,
          outerLayout,
          pressFeedback(pressed),
        ]}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: dim, busy: !!loading }}
      >
        <GlassSurface
          role="chip"
          frostedOnly
          radius={s.radius}
          tintColor={palette.tintSoft}
          style={surfaceBox}
          interactive={!dim}
        >
          {inner}
        </GlassSurface>
      </Pressable>
    );
  }

  if (variant === 'filled' || variant === 'destructive') {
    return (
      <Pressable
        onPress={onPress}
        disabled={dim}
        hitSlop={hitSlop}
        style={({ pressed }) => [
          fullWidth ? styles.full : null,
          outerLayout,
          pressFeedback(pressed),
        ]}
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
      hitSlop={hitSlop}
      style={({ pressed }) => [
        styles.box,
        baseBox,
        fullWidth ? styles.full : null,
        dim ? styles.dim : null,
        pressFeedback(pressed),
        style,
      ]}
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
  dim: { opacity: 0.45 },
  pressedFade: { opacity: 0.84 },
  pressedMotion: { opacity: 0.88, transform: [{ scale: 0.98 }] },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  label: {
    fontFamily: fontFamily.system,
    fontWeight: '600',
    includeFontPadding: false,
  },
});
