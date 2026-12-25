import React from 'react';
import {
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import Reanimated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';

export interface MarqueeTextProps {
  text: string;
  style?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;

  speed?: number;

  pause?: number;

  gap?: number;
}

export function MarqueeText({
  text,
  style,
  containerStyle,
  speed = 26,
  pause = 900,
  gap = 28,
}: MarqueeTextProps) {
  const { reduceMotion } = useAccessibilityPrefs();
  const [boxW, setBoxW] = React.useState(0);
  const [textW, setTextW] = React.useState(0);
  const [appActive, setAppActive] = React.useState(() => AppState.currentState === 'active');
  const x = useSharedValue(0);

  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setAppActive(nextState === 'active');
    });
    return () => {
      sub.remove();
    };
  }, []);

  const estW = React.useMemo(() => {
    if (textW > 0) return textW;
    const flat = (StyleSheet.flatten(style) || {}) as TextStyle;
    const fs = Number(flat.fontSize) || 13;
    let width = 0;
    for (const ch of text)
      width += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? fs : fs * 0.55;
    return Math.round(width);
  }, [textW, text, style]);

  const clamped = textW > 0 && boxW > 0 && Math.abs(textW - boxW) <= 1.5;
  const useW = textW > 0 && !clamped ? textW : Math.max(textW, estW);
  const overflow = !reduceMotion && boxW > 0 && useW > boxW + 2;
  const shouldAnimate = overflow && appActive && !reduceMotion;

  React.useEffect(() => {
    if (!shouldAnimate) {
      cancelAnimation(x);
      x.value = 0;
      return undefined;
    }
    const dist = useW - boxW + gap;
    const duration = Math.max(1200, Math.round((dist / Math.max(8, speed)) * 1000));
    cancelAnimation(x);
    x.value = 0;
    x.value = withRepeat(
      withSequence(
        withDelay(pause, withTiming(-dist, { duration, easing: Easing.linear })),
        withDelay(280, withTiming(0, { duration: 0 })),
      ),
      -1,
      false,
    );
    return () => {
      cancelAnimation(x);
    };
  }, [shouldAnimate, useW, boxW, gap, speed, pause, text, x]);

  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
  }));

  if (reduceMotion) {
    return (
      <View style={[styles.box, containerStyle]}>
        <Text numberOfLines={1} ellipsizeMode="tail" style={[style, styles.text]}>
          {text}
        </Text>
      </View>
    );
  }

  return (
    <View
      style={[styles.box, containerStyle]}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (Math.abs(w - boxW) > 0.5) setBoxW(w);
      }}
    >
      <ScrollView
        horizontal
        scrollEnabled={false}
        showsHorizontalScrollIndicator={false}
        pointerEvents="none"
        style={styles.measure}
        contentContainerStyle={styles.measureContent}
        onContentSizeChange={(w) => {
          if (Math.abs(w - textW) > 0.5) setTextW(w);
        }}
      >
        <Text numberOfLines={1} style={[style, styles.text]}>
          {text}
        </Text>
      </ScrollView>

      <Reanimated.View style={[styles.row, rowStyle]}>
        <Text numberOfLines={1} ellipsizeMode="clip" style={[style, styles.text]}>
          {text}
        </Text>
        {overflow ? (
          <Text
            numberOfLines={1}
            ellipsizeMode="clip"
            style={[style, styles.text, { marginLeft: gap }]}
          >
            {text}
          </Text>
        ) : null}
      </Reanimated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { overflow: 'hidden' },
  row: { flexDirection: 'row' },
  text: { flexShrink: 0 },

  measure: { position: 'absolute', left: 0, top: 0, right: 0, opacity: 0 },
  measureContent: { flexGrow: 0 },
});
