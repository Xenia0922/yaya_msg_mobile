import React, { useEffect } from 'react';
import { Platform, Pressable, StyleSheet, Switch, View } from 'react-native';
import Reanimated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { isIos26OrNewer } from '../native/IosLiquidGlassView';
import { usePalette } from '../theme';
import { hapticSelection } from '../utils/haptics';

interface GlassToggleProps {
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}

const TRACK_W = 50;
const TRACK_H = 30;
const THUMB_SIZE = 24;
const THUMB_PRESSED_W = 29;
const THUMB_STRETCH = THUMB_PRESSED_W - THUMB_SIZE;
const THUMB_PAD = 3;
const TRAVEL = TRACK_W - THUMB_SIZE - THUMB_PAD * 2;
const TOGGLE_SPRING = { damping: 24, stiffness: 340, mass: 0.74 } as const;
const PRESS_SPRING = { damping: 22, stiffness: 420, mass: 0.65 } as const;

export function GlassToggle({
  value,
  onValueChange,
  disabled = false,
  accessibilityLabel,
}: GlassToggleProps) {
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const progressSV = useSharedValue(value ? 1 : 0);
  const pressSV = useSharedValue(0);

  useEffect(() => {
    const target = value ? 1 : 0;
    progressSV.value = reduceMotion ? target : withSpring(target, TOGGLE_SPRING);
    if (reduceMotion) {
      pressSV.value = 0;
    }
  }, [value, pressSV, progressSV, reduceMotion]);

  const offBg = palette.fill1;
  const offBorder = palette.separator;
  const onBg = palette.tint;
  const onBorder = palette.tint;

  const trackAnimStyle = useAnimatedStyle(() => {
    const p = Math.min(1, Math.max(0, progressSV.value));
    return {
      backgroundColor: interpolateColor(p, [0, 1], [offBg, onBg]),
      borderColor: interpolateColor(p, [0, 1], [offBorder, onBorder]),
      opacity: disabled ? 0.45 : 1,
    };
  });

  const thumbAnimStyle = useAnimatedStyle(() => {
    const p = progressSV.value;
    const clampedP = Math.min(1, Math.max(0, p));
    const extraW = reduceMotion ? 0 : Math.max(0, THUMB_STRETCH * pressSV.value);
    return {
      width: THUMB_SIZE + extraW,
      transform: [{ translateX: p * TRAVEL - clampedP * extraW }],
    };
  });

  if (isIos26OrNewer) {
    return (
      <Switch
        value={value}
        onValueChange={(next) => {
          hapticSelection();
          onValueChange(next);
        }}
        disabled={disabled}
        trackColor={{ false: palette.fill2, true: palette.tint }}
        accessibilityLabel={accessibilityLabel}
      />
    );
  }

  return (
    <Pressable
      onPress={() => {
        hapticSelection();
        onValueChange(!value);
      }}
      onPressIn={() => {
        if (!disabled && !reduceMotion) {
          pressSV.value = withSpring(1, PRESS_SPRING);
        }
      }}
      onPressOut={() => {
        pressSV.value = reduceMotion ? 0 : withSpring(0, TOGGLE_SPRING);
      }}
      disabled={disabled}
      hitSlop={10}
      pressRetentionOffset={20}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
    >
      <Reanimated.View pointerEvents="none" style={[styles.track, trackAnimStyle]}>
        <Reanimated.View style={[styles.thumb, thumbAnimStyle]}>
          <View style={styles.thumbInner} />
        </Reanimated.View>
      </Reanimated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: TRACK_W,
    height: TRACK_H,
    borderRadius: TRACK_H / 2,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: THUMB_PAD,
    justifyContent: 'center',
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    borderCurve: 'continuous',
    backgroundColor: '#FFFFFF',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.18,
        shadowRadius: 4,
      },
      android: { elevation: 3 },
      default: null,
    }),
  },
  thumbInner: {
    flex: 1,
    borderRadius: THUMB_SIZE / 2,
    borderCurve: 'continuous',
  },
});
