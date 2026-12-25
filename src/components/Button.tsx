import React, { useEffect } from 'react';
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
import Reanimated, {
  Easing as REasing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { GlassSurface } from './GlassSurface';
import { SquircleView } from './SquircleView';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { fontFamily, usePalette } from '../theme';
import { APPLE_SPRING_SNAPPY } from '../theme/motion';
import { hapticLight, hapticSelection } from '../utils/haptics';

const AnimatedPressable = Reanimated.createAnimatedComponent(Pressable);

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
  const pressProgress = useSharedValue(0);
  const s = SIZE_MAP[size];
  const dim = !!disabled || !!loading;
  const { outerLayout, innerVisual, stretchInner } = splitButtonStyle(style);
  const shouldStretch = Boolean(fullWidth || stretchInner);
  const hitSlop = size === 'sm' ? { top: 4, bottom: 4, left: 4, right: 4 } : undefined;

  useEffect(() => {
    if (dim) {
      pressProgress.value = 0;
    }
  }, [dim, pressProgress]);

  const pressAnimStyle = useAnimatedStyle(() => ({
    opacity: 1 - (reduceMotion ? 0.16 : 0.1) * pressProgress.value,
    transform: [{ scale: reduceMotion ? 1 : 1 - 0.035 * pressProgress.value }],
  }));

  const plainPressAnimStyle = useAnimatedStyle(() => ({
    opacity: dim ? 0.45 : 1 - (reduceMotion ? 0.16 : 0.1) * pressProgress.value,
    transform: [{ scale: reduceMotion ? 1 : 1 - 0.035 * pressProgress.value }],
  }));

  const handlePressIn = () => {
    if (dim) return;
    pressProgress.value = reduceMotion
      ? 1
      : withTiming(1, { duration: 65, easing: REasing.out(REasing.quad) });
  };

  const handlePressOut = () => {
    pressProgress.value = reduceMotion ? 0 : withSpring(0, APPLE_SPRING_SNAPPY);
  };

  const handlePress = () => {
    if (variant === 'filled' || variant === 'destructive') {
      hapticLight();
    } else {
      hapticSelection();
    }
    onPress?.();
  };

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

  if (variant === 'tinted') {
    return (
      <AnimatedPressable
        onPress={handlePress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        disabled={dim}
        hitSlop={hitSlop}
        style={[fullWidth ? styles.full : null, outerLayout, pressAnimStyle]}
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
      </AnimatedPressable>
    );
  }

  if (variant === 'filled' || variant === 'destructive') {
    return (
      <AnimatedPressable
        onPress={handlePress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        disabled={dim}
        hitSlop={hitSlop}
        style={[fullWidth ? styles.full : null, outerLayout, pressAnimStyle]}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: dim, busy: !!loading }}
      >
        <SquircleView radius={s.radius} style={surfaceBox}>
          {inner}
        </SquircleView>
      </AnimatedPressable>
    );
  }

  return (
    <AnimatedPressable
      onPress={handlePress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      disabled={dim}
      hitSlop={hitSlop}
      style={[styles.box, baseBox, fullWidth ? styles.full : null, plainPressAnimStyle, style]}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: dim, busy: !!loading }}
    >
      {inner}
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
  full: { alignSelf: 'stretch' },
  dim: { opacity: 0.45 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  label: {
    fontFamily: fontFamily.system,
    fontWeight: '600',
    includeFontPadding: false,
  },
});
