import React, { useEffect } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Reanimated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { GlassSurface } from './GlassSurface';
import { ScalePressable } from './Motion';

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
  const hidden = Boolean(entry.hidden);
  const useFrosted = Boolean(entry.frostedOnly || hidden);
  const visible = !hidden;
  const dockOpacity = useSharedValue(visible ? 1 : 0);

  useEffect(() => {
    dockOpacity.value = withTiming(visible ? 1 : 0, {
      duration: 130,
      easing: Easing.out(Easing.cubic),
    });
  }, [visible, dockOpacity]);

  const overlayAnimStyle = useAnimatedStyle(() => ({
    opacity: dockOpacity.value,
  }));

  const leftGlassStyle = [
    styles.leftGlass,
    entry.leftFlush ? styles.leftGlassFlush : null,
    entry.leftStyle,
  ];

  const leftNode = entry.leftIsland ? (
    <View style={styles.islandShadow}>{entry.leftIsland}</View>
  ) : entry.left ? (
    entry.onLeftPress ? (
      <ScalePressable
        onPress={entry.onLeftPress}
        pressedScale={0.96}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        accessibilityRole="button"
        accessibilityLabel={entry.leftAccessibilityLabel}
        style={[styles.leftPressWrap, styles.islandShadow]}
      >
        <GlassSurface
          role="bar"
          radius={FLOATING_BAR_HEIGHT / 2}
          frostedOnly={useFrosted}
          style={leftGlassStyle}
        >
          {entry.left}
        </GlassSurface>
      </ScalePressable>
    ) : (
      <GlassSurface
        role="bar"
        radius={FLOATING_BAR_HEIGHT / 2}
        frostedOnly={useFrosted}
        style={[leftGlassStyle, styles.islandShadow]}
      >
        {entry.left}
      </GlassSurface>
    )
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
        {entry.right ? (
          <GlassSurface
            role="bar"
            radius={FLOATING_BAR_HEIGHT / 2}
            frostedOnly={useFrosted}
            style={[styles.rightGlass, styles.islandShadow]}
          >
            {entry.right}
          </GlassSurface>
        ) : null}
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
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.08,
        shadowRadius: 12,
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
});
