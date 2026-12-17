import React, { useEffect, useRef } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  PressableProps,
  StyleProp,
  TouchableOpacityProps,
  ViewProps,
  ViewStyle,
} from 'react-native';
import Reanimated, {
  Easing as REasing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';

export const EASE_OUT = Easing.out(Easing.cubic);

export const EASE_IN_OUT = Easing.bezier(0.77, 0, 0.175, 1);

const AnimatedPressable = Reanimated.createAnimatedComponent(Pressable);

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
  const subtleScale = reduceMotion ? 1 : Math.max(0.975, 1 - (1 - pressedScale) * 0.25);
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
          pressProgress.value = reduceMotion ? 1 : withTiming(1, { duration: 55 });
        }
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        pressProgress.value = reduceMotion
          ? 0
          : withSpring(0, { damping: 28, stiffness: 380, mass: 0.7 });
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
  const value = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;

  useEffect(() => {
    if (reduceMotion) {
      value.setValue(1);
      return;
    }
    value.setValue(0);
    Animated.spring(value, {
      toValue: 1,
      tension: 260,
      friction: 26,
      useNativeDriver: true,
    }).start();
  }, [value, reduceMotion]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: value,
          transform: [
            {
              scale: value.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}
