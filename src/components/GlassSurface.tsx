import React from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { BlurView, type BlurTint } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { usePalette } from '../theme';
import { useBlurTarget, useIsInsideBlurTarget } from './BlurTarget';
import { ScalePressable } from './Motion';
import {
  isOfficialIosLiquidGlassSupported,
  NativeIosLiquidGlassView,
} from '../native/IosLiquidGlassView';

export type GlassRole =
  'card' | 'chip' | 'bar' | 'dock' | 'header' | 'selector' | 'toast' | 'modal' | 'hero';

interface Material {
  intensity: number;

  reduction: number;

  blurTint: BlurTint;

  overlay: string;

  frostedOverlay: string;

  opaqueOverlay: string;

  stroke: string;

  highlight: number;
}

const HIGHLIGHT_LOCATIONS = [0, 0.42, 1] as const;

const HIGHLIGHT_COLORS_CACHE = new Map<string, readonly [string, string, string]>();
function getSpecularHighlightColors(
  isDark: boolean,
  highlight: number,
): readonly [string, string, string] {
  const key = `${isDark ? 'd' : 'l'}:${highlight}`;
  let cached = HIGHLIGHT_COLORS_CACHE.get(key);
  if (!cached) {
    cached = isDark
      ? [`rgba(255,255,255,${highlight})`, 'rgba(255,255,255,0.03)', 'rgba(255,255,255,0)']
      : [`rgba(255,255,255,${highlight})`, 'rgba(255,255,255,0.12)', 'rgba(255,255,255,0)'];
    HIGHLIGHT_COLORS_CACHE.set(key, cached);
  }
  return cached;
}

const GlassBackdropLayers = React.memo(function GlassBackdropLayers({
  useOfficialIosGlass,
  effectiveFrostedOnly,
  blurTarget,
  radius,
  glassStyle,
  interactive,
  isDark,
  tintColor,
  intensity,
  blurTint,
  reduction,
  fillColor,
  strokeWidth,
  strokeColor,
  showSpecularHighlight,
  highlight,
}: {
  useOfficialIosGlass: boolean;
  effectiveFrostedOnly: boolean;
  blurTarget: React.RefObject<View | null> | null;
  radius: number;
  glassStyle: 'regular' | 'clear';
  interactive: boolean;
  isDark: boolean;
  tintColor?: string;
  intensity: number;
  blurTint: BlurTint;
  reduction: number;
  fillColor: string;
  strokeWidth: number;
  strokeColor: string;
  showSpecularHighlight: boolean;
  highlight: number;
}) {
  const highlightColors = showSpecularHighlight
    ? getSpecularHighlightColors(isDark, highlight)
    : null;
  const officialTransparent = useOfficialIosGlass && isOfficialIosLiquidGlassSupported;

  return (
    <>
      {useOfficialIosGlass && NativeIosLiquidGlassView ? (
        <NativeIosLiquidGlassView
          pointerEvents="none"
          cornerRadius={radius}
          glassStyle={glassStyle}
          interactive={interactive}
          isDark={isDark}
          tintColorHex={tintColor || ''}
          style={StyleSheet.absoluteFill}
        />
      ) : !effectiveFrostedOnly ? (
        <BlurView
          pointerEvents="none"
          blurTarget={blurTarget ?? undefined}
          intensity={intensity}
          tint={blurTint}
          blurMethod={Platform.OS === 'android' ? 'dimezisBlurViewSdk31Plus' : undefined}
          blurReductionFactor={reduction}
          style={[StyleSheet.absoluteFill, { borderRadius: radius, borderCurve: 'continuous' }]}
        />
      ) : null}

      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          officialTransparent
            ? {
                borderRadius: radius,
                borderCurve: 'continuous',
                backgroundColor: 'transparent',
                overflow: 'hidden',
              }
            : {
                borderRadius: radius,
                borderCurve: 'continuous',
                backgroundColor: fillColor,
                borderWidth: strokeWidth,
                borderColor: strokeColor,
                overflow: 'hidden',
              },
        ]}
      >
        {highlightColors ? (
          <LinearGradient
            colors={highlightColors}
            locations={HIGHLIGHT_LOCATIONS}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
      </View>
    </>
  );
});

const BLUR_REDUCTION = Platform.OS === 'android' ? 12 : 4;
const CHROME_BLUR_REDUCTION = Platform.OS === 'android' ? 10 : 4;

const CARD_MATERIAL: { light: Material; dark: Material } = {
  light: {
    intensity: 0,
    reduction: BLUR_REDUCTION,
    blurTint: 'light',
    overlay: 'rgba(255,255,255,0.72)',
    frostedOverlay: 'rgba(255,255,255,0.72)',
    opaqueOverlay: 'rgba(244,245,249,0.95)',
    stroke: 'rgba(255,255,255,0.68)',
    highlight: 0.2,
  },
  dark: {
    intensity: 0,
    reduction: BLUR_REDUCTION,
    blurTint: 'dark',
    overlay: 'rgba(28,28,36,0.76)',
    frostedOverlay: 'rgba(28,28,36,0.76)',
    opaqueOverlay: 'rgba(28,28,36,0.95)',
    stroke: 'rgba(255,255,255,0.12)',
    highlight: 0.1,
  },
};

const CHIP_MATERIAL: { light: Material; dark: Material } = {
  light: {
    intensity: 64,
    reduction: BLUR_REDUCTION,
    blurTint: 'light',
    overlay: 'rgba(255,255,255,0.30)',
    frostedOverlay: 'rgba(255,255,255,0.72)',
    opaqueOverlay: 'rgba(244,245,249,0.95)',
    stroke: 'rgba(255,255,255,0.68)',
    highlight: 0.24,
  },
  dark: {
    intensity: 70,
    reduction: BLUR_REDUCTION,
    blurTint: 'dark',
    overlay: 'rgba(20,20,26,0.40)',
    frostedOverlay: 'rgba(28,28,36,0.76)',
    opaqueOverlay: 'rgba(28,28,36,0.95)',
    stroke: 'rgba(255,255,255,0.12)',
    highlight: 0.1,
  },
};

const CHROME_MATERIAL: { light: Material; dark: Material } = {
  light: {
    intensity: 55,
    reduction: CHROME_BLUR_REDUCTION,
    blurTint: 'default',
    overlay: 'rgba(255,255,255,0.32)',
    frostedOverlay: 'rgba(244,245,251,0.88)',
    opaqueOverlay: 'rgba(244,245,251,0.96)',
    stroke: 'rgba(18,22,36,0.08)',
    highlight: 0.45,
  },
  dark: {
    intensity: 55,
    reduction: CHROME_BLUR_REDUCTION,
    blurTint: 'systemUltraThinMaterialDark',
    overlay: 'rgba(18,18,26,0.22)',
    frostedOverlay: 'rgba(28,28,36,0.84)',
    opaqueOverlay: 'rgba(28,28,36,0.95)',
    stroke: 'rgba(255,255,255,0.16)',
    highlight: 0.14,
  },
};

const DOCK_MATERIAL: { light: Material; dark: Material } = {
  light: {
    intensity: 62,
    reduction: CHROME_BLUR_REDUCTION,
    blurTint: 'light',
    overlay: 'rgba(255,255,255,0.46)',
    frostedOverlay: 'rgba(250,251,255,0.82)',
    opaqueOverlay: 'rgba(246,247,251,0.97)',
    stroke: 'rgba(255,255,255,0.90)',
    highlight: 0.58,
  },
  dark: {
    intensity: 64,
    reduction: CHROME_BLUR_REDUCTION,
    blurTint: 'systemUltraThinMaterialDark',
    overlay: 'rgba(26,26,36,0.36)',
    frostedOverlay: 'rgba(34,34,46,0.78)',
    opaqueOverlay: 'rgba(28,28,38,0.96)',
    stroke: 'rgba(255,255,255,0.24)',
    highlight: 0.22,
  },
};

const SELECTOR: { light: Material; dark: Material } = {
  light: {
    ...CHIP_MATERIAL.light,
    overlay: 'rgba(232,232,238,0.55)',
    frostedOverlay: 'rgba(232,232,238,0.78)',
    opaqueOverlay: 'rgba(232,232,238,0.94)',
    intensity: 44,
    stroke: 'rgba(255,255,255,0.45)',
    highlight: 0.1,
  },
  dark: {
    ...CHIP_MATERIAL.dark,
    overlay: 'rgba(255,255,255,0.12)',
    frostedOverlay: 'rgba(42,42,50,0.72)',
    opaqueOverlay: 'rgba(42,42,50,0.94)',
    stroke: 'rgba(255,255,255,0.12)',
    intensity: 52,
  },
};

export interface GlassSurfaceProps extends Omit<ViewProps, 'role'> {
  role?: GlassRole;

  radius?: number;

  asBackground?: boolean;

  frostedOnly?: boolean;

  glassStyle?: 'regular' | 'clear';

  interactive?: boolean;

  intensity?: number;

  tintColor?: string;

  iridescence?: number;

  onPress?: () => void;
  onLongPress?: () => void;
  activeOpacity?: number;

  pressedScale?: number;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

export function GlassSurface({
  role = 'card',
  radius = 22,
  asBackground = false,
  frostedOnly = false,
  glassStyle,
  interactive: _interactive,
  intensity,
  tintColor,
  iridescence: _iridescence,
  onPress,
  onLongPress,
  activeOpacity,
  pressedScale,
  disabled,
  style,
  children,
  ...rest
}: GlassSurfaceProps) {
  const palette = usePalette();
  const isDark = palette.name === 'dark';
  const { reduceTransparency } = useAccessibilityPrefs();
  const blurTarget = useBlurTarget();
  const insideBlurTarget = useIsInsideBlurTarget();
  const isLiveGlassRole =
    role === 'bar' || role === 'dock' || role === 'header' || role === 'toast' || role === 'modal';
  const effectiveFrostedOnly =
    frostedOnly ||
    reduceTransparency ||
    !isLiveGlassRole ||
    (Platform.OS === 'android' && insideBlurTarget);
  const m =
    role === 'selector'
      ? isDark
        ? SELECTOR.dark
        : SELECTOR.light
      : role === 'dock'
        ? isDark
          ? DOCK_MATERIAL.dark
          : DOCK_MATERIAL.light
        : isLiveGlassRole
          ? isDark
            ? CHROME_MATERIAL.dark
            : CHROME_MATERIAL.light
          : role === 'card' || role === 'hero'
            ? isDark
              ? CARD_MATERIAL.dark
              : CARD_MATERIAL.light
            : isDark
              ? CHIP_MATERIAL.dark
              : CHIP_MATERIAL.light;

  const r = radius;

  const incoming = style ? (StyleSheet.flatten(style) as ViewStyle | undefined) : undefined;
  const strokeWidth = incoming?.borderWidth ?? 1;
  const strokeColor = (incoming?.borderColor as string) ?? m.stroke;

  const hasExplicitBorder =
    incoming !== undefined &&
    (incoming.borderWidth !== undefined || incoming.borderColor !== undefined);
  const stripAndroidElevation =
    Platform.OS === 'android' &&
    !reduceTransparency &&
    incoming !== undefined &&
    incoming.elevation !== undefined;
  const useOfficialIosGlass =
    Platform.OS === 'ios' && !effectiveFrostedOnly && NativeIosLiquidGlassView !== null;
  const officialTransparent = useOfficialIosGlass && isOfficialIosLiquidGlassSupported;
  const clipOuter =
    !officialTransparent ||
    (role !== 'dock' &&
      role !== 'header' &&
      role !== 'bar' &&
      role !== 'toast' &&
      role !== 'modal');
  const stripOfficialOverflow =
    !clipOuter && incoming !== undefined && incoming.overflow === 'hidden';
  const outerStyle: StyleProp<ViewStyle> =
    hasExplicitBorder || stripAndroidElevation || stripOfficialOverflow
      ? (() => {
          const {
            borderWidth: _bw,
            borderColor: _bc,
            elevation: _el,
            overflow: _ov,
            ...restStyles
          } = incoming!;
          return {
            ...restStyles,
            ...(stripOfficialOverflow
              ? { overflow: 'visible' as const }
              : incoming!.overflow !== undefined
                ? { overflow: incoming!.overflow }
                : null),
            ...(stripAndroidElevation
              ? { elevation: 0 }
              : incoming!.elevation !== undefined
                ? { elevation: incoming!.elevation }
                : null),
          } as StyleProp<ViewStyle>;
        })()
      : style;
  const outerBoxStyle: StyleProp<ViewStyle> = asBackground
    ? [
        StyleSheet.absoluteFill,
        {
          borderRadius: r,
          borderCurve: 'continuous',
          ...(clipOuter ? { overflow: 'hidden' } : null),
        },
        outerStyle,
      ]
    : [
        {
          borderRadius: r,
          borderCurve: 'continuous',
          ...(clipOuter ? { overflow: 'hidden' } : null),
        },
        outerStyle,
      ];

  const resolvedGlassStyle: 'regular' | 'clear' =
    glassStyle ??
    (role === 'dock' ||
    role === 'bar' ||
    role === 'header' ||
    role === 'toast' ||
    role === 'modal' ||
    role === 'selector'
      ? 'regular'
      : 'clear');
  const fillColor =
    tintColor ??
    (reduceTransparency ? m.opaqueOverlay : effectiveFrostedOnly ? m.frostedOverlay : m.overlay);
  const showSpecularHighlight = isLiveGlassRole && !reduceTransparency && !officialTransparent;
  const backdropLayers = (
    <GlassBackdropLayers
      useOfficialIosGlass={useOfficialIosGlass}
      effectiveFrostedOnly={effectiveFrostedOnly}
      blurTarget={blurTarget}
      radius={r}
      glassStyle={resolvedGlassStyle}
      interactive={
        _interactive ?? Boolean(onPress || onLongPress || role === 'dock' || role === 'header')
      }
      isDark={isDark}
      tintColor={tintColor}
      intensity={intensity ?? m.intensity}
      blurTint={m.blurTint}
      reduction={m.reduction}
      fillColor={fillColor}
      strokeWidth={strokeWidth}
      strokeColor={strokeColor}
      showSpecularHighlight={showSpecularHighlight}
      highlight={m.highlight}
    />
  );

  const inner = (
    <>
      {backdropLayers}
      {children}
    </>
  );

  if ((onPress || onLongPress) && !asBackground) {
    if (activeOpacity != null) {
      return (
        <ScalePressable
          style={outerBoxStyle}
          onPress={onPress}
          onLongPress={onLongPress}
          activeOpacity={activeOpacity}
          pressedScale={pressedScale}
          disabled={disabled}
          {...(rest as any)}
        >
          {inner}
        </ScalePressable>
      );
    }
    return (
      <Pressable
        pressRetentionOffset={16}
        style={outerBoxStyle}
        onPress={onPress}
        onLongPress={onLongPress}
        disabled={disabled}
        {...(rest as any)}
      >
        {inner}
      </Pressable>
    );
  }

  return (
    <View
      pointerEvents={rest.pointerEvents ?? (asBackground ? 'none' : 'auto')}
      style={outerBoxStyle}
      {...rest}
    >
      {inner}
    </View>
  );
}
