import React, { useEffect } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import Reanimated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { GlassSurface } from './GlassSurface';
import { ScalePressable } from './Motion';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { isOfficialIosLiquidGlassSupported } from '../native/IosLiquidGlassView';
import { usePalette } from '../theme';

export const FLOATING_BAR_HEIGHT = 44;

export interface TopDockEntry {
  id: string;
  left?: React.ReactNode;
  onLeftPress?: () => void;
  leftAccessibilityLabel?: string;
  leftIsland?: React.ReactNode;
  leftStyle?: StyleProp<ViewStyle>;
  leftFlush?: boolean;
  right?: React.ReactNode;
  frostedOnly?: boolean;
  hidden?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 顶部浮动栏持久化宿主视图：保持左右玻璃胶囊在主标签切换时不销毁重挂，
 * 消除切 Tab 时 Reanimated 0->1 淡入空窗与 Android BlurView 重启导致的白闪。
 */
export const FloatingTopDockBar = React.memo(function FloatingTopDockBar({
  entry,
}: {
  entry: TopDockEntry;
}) {
  const insets = useSafeAreaInsets();
  const palette = usePalette();
  const isDark = palette.name === 'dark';
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const hidden = Boolean(entry.hidden);
  const useFrosted = Boolean(entry.frostedOnly);
  const frostedOnly = useFrosted || (Platform.OS === 'android' && hidden);
  const useNativeGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency && !frostedOnly;
  const visible = !hidden;
  const dockOpacity = useSharedValue(visible ? 1 : 0);
  const dockShiftX = useSharedValue(visible ? 0 : -24);
  const outerContourColor = reduceTransparency
    ? palette.separator
    : isDark
      ? 'rgba(0,0,0,0.44)'
      : 'rgba(20,24,42,0.10)';
  const innerRimColor = reduceTransparency
    ? palette.separator
    : isDark
      ? 'rgba(255,255,255,0.22)'
      : 'rgba(255,255,255,0.92)';

  useEffect(() => {
    if (reduceMotion) {
      dockOpacity.value = visible ? 1 : 0;
      dockShiftX.value = 0;
      return;
    }
    if (visible) {
      dockOpacity.value = withTiming(1, {
        duration: 180,
        easing: Easing.bezier(0.32, 0.72, 0, 1),
      });
      dockShiftX.value = withTiming(0, {
        duration: 210,
        easing: Easing.bezier(0.32, 0.72, 0, 1),
      });
    } else {
      // Glide left & clear fast so tab header never collides with pushed ScreenHeader
      dockOpacity.value = withTiming(0, {
        duration: 85,
        easing: Easing.out(Easing.quad),
      });
      dockShiftX.value = withTiming(-32, {
        duration: 120,
        easing: Easing.out(Easing.cubic),
      });
    }
  }, [visible, dockOpacity, dockShiftX, reduceMotion]);

  const overlayAnimStyle = useAnimatedStyle(() => ({
    opacity: dockOpacity.value,
    transform: [{ translateX: dockShiftX.value }],
  }));

  const leftGlassStyle = React.useMemo(
    () => [
      styles.leftGlass,
      entry.leftFlush ? styles.leftGlassFlush : null,
      { borderColor: innerRimColor },
      entry.leftStyle,
    ],
    [entry.leftFlush, entry.leftStyle, innerRimColor],
  );
  const rightGlassStyle = React.useMemo(
    () => [styles.rightGlass, { borderColor: innerRimColor }],
    [innerRimColor],
  );

  const leftNode = entry.leftIsland ? (
    <View
      style={[
        styles.islandShadow,
        useNativeGlass ? { borderWidth: 0, shadowOpacity: 0 } : { borderColor: outerContourColor },
      ]}
    >
      {entry.leftIsland}
    </View>
  ) : entry.left ? (
    <ScalePressable
      onPress={entry.onLeftPress}
      disabled={!entry.onLeftPress}
      pressedScale={entry.onLeftPress ? 0.96 : 1}
      hitSlop={entry.onLeftPress ? { top: 6, bottom: 6, left: 6, right: 6 } : undefined}
      accessibilityRole={entry.onLeftPress ? 'button' : undefined}
      accessibilityLabel={entry.leftAccessibilityLabel}
      style={[
        styles.leftPressWrap,
        styles.islandShadow,
        useNativeGlass ? { borderWidth: 0, shadowOpacity: 0 } : { borderColor: outerContourColor },
      ]}
    >
      <GlassSurface
        role="dock"
        radius={FLOATING_BAR_HEIGHT / 2}
        frostedOnly={frostedOnly}
        interactive={Boolean(entry.onLeftPress)}
        style={leftGlassStyle}
      >
        {entry.left}
      </GlassSurface>
    </ScalePressable>
  ) : (
    <View />
  );

  return (
    <Reanimated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'yes' : 'no-hide-descendants'}
      style={[styles.overlay, { height: insets.top + 68 }, overlayAnimStyle, entry.style]}
    >
      <View pointerEvents="box-none" style={[styles.row, { paddingTop: insets.top + 8 }]}>
        {leftNode}
        <View
          pointerEvents={entry.right ? 'auto' : 'none'}
          style={[
            styles.islandShadow,
            useNativeGlass
              ? { borderWidth: 0, shadowOpacity: 0 }
              : { borderColor: outerContourColor },
            !entry.right && styles.hiddenRightIsland,
          ]}
        >
          <GlassSurface
            role="dock"
            radius={FLOATING_BAR_HEIGHT / 2}
            frostedOnly={frostedOnly}
            interactive
            style={rightGlassStyle}
          >
            {entry.right}
          </GlassSurface>
        </View>
      </View>
    </Reanimated.View>
  );
});

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    gap: 10,
  },
  islandShadow: {
    borderRadius: FLOATING_BAR_HEIGHT / 2,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.09,
        shadowRadius: 14,
      },
      android: null,
      default: null,
    }),
  },
  leftPressWrap: {
    flexShrink: 1,
    maxWidth: '72%',
  },
  leftGlass: {
    height: FLOATING_BAR_HEIGHT,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
  },
  leftGlassFlush: {
    paddingHorizontal: 0,
    overflow: 'hidden',
  },
  rightGlass: {
    height: FLOATING_BAR_HEIGHT,
    paddingHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  hiddenRightIsland: {
    opacity: 0,
    width: 0,
    overflow: 'hidden',
    borderWidth: 0,
  },
});
