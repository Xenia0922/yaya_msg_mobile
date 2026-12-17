import React from 'react';
import { Animated, Easing, StyleProp, ViewStyle } from 'react-native';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { usePalette, radii } from '../theme';

export interface SkeletonProps {
  width?: number | string;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}

export function Skeleton({
  width = '100%' as const,
  height = 14,
  radius = radii.sm,
  style,
}: SkeletonProps) {
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const opacity = React.useRef(new Animated.Value(reduceMotion ? 0.75 : 0.55)).current;

  React.useEffect(() => {
    if (reduceMotion) {
      opacity.setValue(0.75);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.55,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity, reduceMotion]);

  return (
    <Animated.View
      style={[
        {
          width: width as any,
          height,
          borderRadius: radius,
          borderCurve: 'continuous',
          backgroundColor: palette.fill3,
          opacity,
        },
        style,
      ]}
    />
  );
}

export function SkeletonRow() {
  return <Skeleton width="60%" height={12} radius={6} style={{ marginVertical: 6 }} />;
}
