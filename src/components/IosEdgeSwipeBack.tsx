import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

const EDGE_WIDTH = 36;
const COMMIT_DISTANCE = 84;
const COMMIT_VELOCITY = 600;
const FALLBACK_RESET_MS = 350;

const SPRING_CONFIG = {
  damping: 26,
  stiffness: 320,
  mass: 0.9,
  overshootClamping: true,
};

export interface IosEdgeSwipeBackProps {
  enabled: boolean;
  onBack: () => void;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

export function IosEdgeSwipeBack({ enabled, onBack, children, style }: IosEdgeSwipeBackProps) {
  const isIos = Platform.OS === 'ios';
  const translateX = useSharedValue(0);
  const startedAtEdge = useSharedValue(false);
  const committed = useSharedValue(false);
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isIos || !enabled) {
      clearResetTimer();
      cancelAnimation(translateX);
      translateX.value = 0;
      startedAtEdge.value = false;
      committed.value = false;
    }
    return () => {
      clearResetTimer();
    };
  }, [clearResetTimer, committed, enabled, isIos, startedAtEdge, translateX]);

  const handleBack = useCallback(() => {
    clearResetTimer();
    onBackRef.current();
    resetTimerRef.current = setTimeout(() => {
      resetTimerRef.current = null;
      translateX.value = withSpring(0, SPRING_CONFIG);
    }, FALLBACK_RESET_MS);
  }, [clearResetTimer, translateX]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(isIos && enabled)
        .hitSlop({ left: 0, width: EDGE_WIDTH })
        .activeOffsetX(16)
        .failOffsetY([-18, 18])
        .onBegin((e) => {
          committed.value = false;
          startedAtEdge.value = e.x <= EDGE_WIDTH;
        })
        .onUpdate((e) => {
          if (!startedAtEdge.value) return;
          translateX.value = Math.max(0, e.translationX);
        })
        .onEnd((e) => {
          if (!startedAtEdge.value) return;
          if (e.translationX > COMMIT_DISTANCE || e.velocityX > COMMIT_VELOCITY) {
            committed.value = true;
            scheduleOnRN(handleBack);
          } else {
            translateX.value = withSpring(0, SPRING_CONFIG);
          }
        })
        .onFinalize(() => {
          if (startedAtEdge.value && !committed.value && translateX.value > 0) {
            translateX.value = withSpring(0, SPRING_CONFIG);
          }
          startedAtEdge.value = false;
          committed.value = false;
        }),
    [committed, enabled, handleBack, isIos, startedAtEdge, translateX],
  );

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  if (!isIos) {
    return <View style={[styles.container, style]}>{children}</View>;
  }

  return (
    <GestureDetector gesture={pan}>
      <Reanimated.View style={[styles.container, style, animStyle]}>{children}</Reanimated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
