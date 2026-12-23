import React, { useEffect, useMemo } from 'react';
import {
  Easing,
  Pressable,
  PressableProps,
  StyleProp,
  StyleSheet,
  Text,
  TextStyle,
  TouchableOpacityProps,
  View,
  ViewProps,
  ViewStyle,
} from 'react-native';
import Reanimated, {
  cancelAnimation,
  Easing as REasing,
  FadeIn,
  FadeOut,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';

export const EASE_OUT = Easing.out(Easing.cubic);

export const EASE_IN_OUT = Easing.bezier(0.77, 0, 0.175, 1);

const AnimatedPressable = Reanimated.createAnimatedComponent(Pressable);

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
const SPRING_MORPH = LinearTransition.springify().damping(24).stiffness(290).mass(0.75);
const SPRING_DISCLOSURE = LinearTransition.springify().damping(25).stiffness(300).mass(0.75);
const DISCLOSURE_ENTER = FadeIn.duration(170);
const DISCLOSURE_EXIT = FadeOut.duration(120);
const PRESS_SPRING = { damping: 22, stiffness: 360, mass: 0.68 } as const;
const ICON_SPRING = { damping: 22, stiffness: 320, mass: 0.72 } as const;

interface FadeInViewProps extends Pick<ViewProps, 'pointerEvents'> {
  children: React.ReactNode;
  delay?: number;
  duration?: number;
  distance?: number;
  style?: StyleProp<ViewStyle>;
}

export function FadeInView({
  children,
  delay = 0,
  duration = 160,
  distance = 5,
  style,
  pointerEvents,
}: FadeInViewProps) {
  const { reduceMotion } = useAccessibilityPrefs();
  const progress = useSharedValue(reduceMotion ? 1 : delay > 0 ? 0 : 0.45);

  useEffect(() => {
    if (reduceMotion) {
      progress.value = 1;
      return;
    }
    progress.value = delay > 0 ? 0 : 0.45;
    progress.value = withDelay(
      delay,
      withTiming(1, { duration, easing: REasing.bezier(0.23, 1, 0.32, 1) }),
    );

    const guard = setTimeout(
      () => {
        progress.value = 1;
      },
      delay + duration + 160,
    );
    return () => clearTimeout(guard);
  }, [delay, duration, progress, reduceMotion]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: reduceMotion ? 0 : distance * (1 - progress.value) }],
  }));

  return (
    <Reanimated.View pointerEvents={pointerEvents} style={[style, animatedStyle]}>
      {children}
    </Reanimated.View>
  );
}

interface ScalePressableProps extends Omit<TouchableOpacityProps, 'style'> {
  pressedScale?: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

export function ScalePressable({
  pressedScale = 0.97,
  activeOpacity = 0.9,
  onPressIn,
  onPressOut,
  style,
  children,
  disabled,
  ...props
}: ScalePressableProps) {
  const { reduceMotion } = useAccessibilityPrefs();
  const pressProgress = useSharedValue(0);
  const subtleScale = reduceMotion ? 1 : Math.max(0.935, 1 - (1 - pressedScale) * 0.65);
  const subtleOpacity = reduceMotion ? 0.84 : Math.max(0.92, 1 - (1 - activeOpacity) * 0.35);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: 1 - (1 - subtleOpacity) * pressProgress.value,
    transform: [{ scale: 1 - (1 - subtleScale) * pressProgress.value }],
  }));

  return (
    <AnimatedPressable
      {...(props as PressableProps)}
      disabled={disabled}
      onPressIn={(event) => {
        if (!disabled) {
          pressProgress.value = reduceMotion
            ? 1
            : withTiming(1, { duration: 65, easing: REasing.out(REasing.quad) });
        }
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        pressProgress.value = reduceMotion ? 0 : withSpring(0, PRESS_SPRING);
        onPressOut?.(event);
      }}
      style={[style, animatedStyle]}
    >
      {children}
    </AnimatedPressable>
  );
}

export function MotionIcon({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { reduceMotion } = useAccessibilityPrefs();
  const progress = useSharedValue(reduceMotion ? 1 : 0);

  useEffect(() => {
    if (reduceMotion) {
      progress.value = 1;
      return;
    }
    progress.value = 0;
    progress.value = withSpring(1, ICON_SPRING);
  }, [progress, reduceMotion]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: 0.92 + 0.08 * progress.value }],
  }));

  return <Reanimated.View style={[style, animatedStyle]}>{children}</Reanimated.View>;
}

const SlidingDigit = React.memo(function SlidingDigit({
  digit,
  lineHeight,
  textStyle,
  allowFontScaling,
}: {
  digit: number;
  lineHeight: number;
  textStyle: TextStyle;
  allowFontScaling?: boolean;
}) {
  const translateY = useSharedValue(-digit * lineHeight);

  useEffect(() => {
    translateY.value = withSpring(-digit * lineHeight, {
      damping: 22,
      stiffness: 240,
      mass: 0.72,
    });
  }, [digit, lineHeight, translateY]);

  const railStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  return (
    <View style={[styles.digitClip, { height: lineHeight }]}>
      <Reanimated.View style={railStyle}>
        {DIGITS.map((d) => (
          <Text
            key={d}
            allowFontScaling={allowFontScaling}
            style={[textStyle, styles.digitGlyph, { height: lineHeight, lineHeight }]}
          >
            {d}
          </Text>
        ))}
      </Reanimated.View>
    </View>
  );
});

export interface SlidingNumberProps {
  value: number | string;
  prefix?: string;
  suffix?: string;
  style?: StyleProp<TextStyle>;
  allowFontScaling?: boolean;
}

/**
 * 苹果表盘/Motion Primitives 风格滚动数字：
 * 逐位弹簧垂直滚动，等宽数字（tabular-nums）防抖动，开启减弱动态效果时自动回退静态文本。
 */
export const SlidingNumber = React.memo(function SlidingNumber({
  value,
  prefix = '',
  suffix = '',
  style,
  allowFontScaling,
}: SlidingNumberProps) {
  const { reduceMotion } = useAccessibilityPrefs();
  const flatStyle = useMemo(() => StyleSheet.flatten(style) || ({} as TextStyle), [style]);
  const fontSize = typeof flatStyle.fontSize === 'number' ? flatStyle.fontSize : 15;
  const lineHeight =
    typeof flatStyle.lineHeight === 'number' && flatStyle.lineHeight >= fontSize
      ? flatStyle.lineHeight
      : Math.ceil(fontSize * 1.24);
  const fullText = `${prefix}${String(value ?? '')}${suffix}`;

  if (reduceMotion || !/\d/.test(fullText) || fullText.length > 20) {
    return (
      <Text
        allowFontScaling={allowFontScaling}
        numberOfLines={1}
        style={[flatStyle, styles.tabular]}
      >
        {fullText}
      </Text>
    );
  }

  const chars = Array.from(fullText);
  return (
    <View style={styles.slidingRow} accessibilityLabel={fullText}>
      {chars.map((ch, idx) => {
        const code = ch.charCodeAt(0) - 48;
        if (code >= 0 && code <= 9) {
          // Key from right so integer digit growth (99 -> 100) keeps rightmost slots anchored
          const slotKey = `d-${chars.length - idx}`;
          return (
            <SlidingDigit
              key={slotKey}
              digit={code}
              lineHeight={lineHeight}
              textStyle={flatStyle}
              allowFontScaling={allowFontScaling}
            />
          );
        }
        return (
          <Text
            key={`c-${idx}-${ch}`}
            allowFontScaling={allowFontScaling}
            style={[flatStyle, styles.digitGlyph, { height: lineHeight, lineHeight }]}
          >
            {ch}
          </Text>
        );
      })}
    </View>
  );
});

/**
 * 灵动胶囊容器（对标 Cult UI Dynamic Island / Motion Primitives 布局弹簧变形）：
 * 子元素宽度或内容变化时，在原生 UI 线程以弹簧过渡平滑伸展/收缩。
 */
export function DynamicPill({
  children,
  style,
  pointerEvents,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  pointerEvents?: ViewProps['pointerEvents'];
}) {
  const { reduceMotion } = useAccessibilityPrefs();
  return (
    <Reanimated.View
      layout={reduceMotion ? undefined : SPRING_MORPH}
      pointerEvents={pointerEvents}
      style={style}
    >
      {children}
    </Reanimated.View>
  );
}

/**
 * 轻量流光进度/骨架条（纯 Reanimated UI 线程 transform 扫光，零重绘）。
 */
export function ShimmerBar({
  width = 120,
  height = 12,
  borderRadius = 6,
  baseColor = 'rgba(255,255,255,0.08)',
  highlightColor = 'rgba(255,255,255,0.22)',
  style,
}: {
  width?: number;
  height?: number;
  borderRadius?: number;
  baseColor?: string;
  highlightColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { reduceMotion } = useAccessibilityPrefs();
  const sweep = useSharedValue(-1);

  useEffect(() => {
    if (reduceMotion) {
      sweep.value = -1;
      return;
    }
    sweep.value = -1;
    sweep.value = withRepeat(
      withTiming(1, { duration: 1350, easing: REasing.inOut(REasing.quad) }),
      -1,
      false,
    );
  }, [reduceMotion, sweep]);

  const highlightWidth = Math.max(36, Math.round(width * 0.42));
  const beamStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: sweep.value * (width + highlightWidth) }],
  }));

  return (
    <View
      style={[
        styles.shimmerTrack,
        { width, height, borderRadius, backgroundColor: baseColor },
        style,
      ]}
    >
      {!reduceMotion ? (
        <Reanimated.View
          style={[
            styles.shimmerBeam,
            { width: highlightWidth, backgroundColor: highlightColor },
            beamStyle,
          ]}
        />
      ) : null}
    </View>
  );
}

export function PulseRingDot({
  color = '#FF453A',
  size = 6,
  paused = false,
  style,
}: {
  color?: string;
  size?: number;
  paused?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { reduceMotion } = useAccessibilityPrefs();
  const active = !reduceMotion && !paused;
  const pulse = useSharedValue(0);

  useEffect(() => {
    if (!active) {
      cancelAnimation(pulse);
      pulse.value = 0;
      return;
    }
    pulse.value = 0;
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 1200, easing: REasing.out(REasing.cubic) }),
        withDelay(950, withTiming(0, { duration: 0 })),
      ),
      -1,
      false,
    );
    return () => {
      cancelAnimation(pulse);
    };
  }, [active, pulse]);

  const ringStyle = useAnimatedStyle(() => ({
    opacity: 0.52 * (1 - pulse.value),
    transform: [{ scale: 1 + 1.15 * pulse.value }],
  }));

  const radius = size / 2;

  return (
    <View
      renderToHardwareTextureAndroid={active}
      style={[styles.pulseOuter, { width: size, height: size }, style]}
    >
      {active ? (
        <Reanimated.View
          pointerEvents="none"
          style={[
            styles.pulseRing,
            { width: size, height: size, borderRadius: radius, backgroundColor: color },
            ringStyle,
          ]}
        />
      ) : null}
      <View
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function SpringDisclosure({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { reduceMotion } = useAccessibilityPrefs();
  return (
    <Reanimated.View
      layout={reduceMotion ? undefined : SPRING_DISCLOSURE}
      entering={reduceMotion ? undefined : DISCLOSURE_ENTER}
      exiting={reduceMotion ? undefined : DISCLOSURE_EXIT}
      style={style}
    >
      {children}
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  slidingRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  digitClip: {
    overflow: 'hidden',
  },
  digitGlyph: {
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  pulseOuter: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
  },
  pulseRing: {
    position: 'absolute',
  },
  shimmerTrack: {
    overflow: 'hidden',
    borderCurve: 'continuous',
  },
  shimmerBeam: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    opacity: 0.75,
  },
});
