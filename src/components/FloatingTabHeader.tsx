import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import Reanimated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import {
  isIosNativeLiquidGlassDockSupported,
  isOfficialIosLiquidGlassSupported,
} from '../native/IosLiquidGlassView';
import { fontFamily, usePalette } from '../theme';
import { hapticSelection } from '../utils/haptics';
import { removeTopDockEntry, setTopDockEntry } from './DockPortal';
import { FLOATING_BAR_HEIGHT } from './FloatingTopDockBar';
import { ScalePressable } from './Motion';
import { NetworkImage } from './NetworkImage';
import { AVATAR_THUMB_WIDTH } from '../utils/imageThumb';

export { FLOATING_BAR_HEIGHT };

export const FLOATING_SUB_BAR_HEIGHT = 36;

export function getFloatingTwoTabSegmentWidth(screenWidth: number): number {
  return screenWidth < 360 ? 120 : screenWidth < 390 ? 130 : 136;
}

export function getFloatingHeaderOffset(insetTop: number): number {
  return insetTop + 62;
}

/**
 * iOS 26+ 原生 UITabBarController (Tabs.Screen) 会给 Tab 内的主 ScrollView/FlatList
 * 自动叠加一次安全区顶部高度 (insets.top)，因此主滚动容器只需补齐浮动胶囊自身高度 (62pt)，
 * 避免出现顶部 ~59pt 重复空白；非滚动 View 或 Stack 二级页继续使用 getFloatingHeaderOffset。
 */
export function getTabScrollHeaderOffset(insetTop: number): number {
  return isIosNativeLiquidGlassDockSupported ? 62 : insetTop + 62;
}

interface FloatingTabHeaderProps {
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

export const FloatingTabHeader = React.memo(function FloatingTabHeader({
  left,
  onLeftPress,
  leftAccessibilityLabel,
  leftIsland,
  leftStyle,
  leftFlush = false,
  right,
  frostedOnly = false,
  hidden = false,
  style,
}: FloatingTabHeaderProps) {
  const isFocused = useIsFocused();
  const portalId = useId();

  const entry = useMemo(
    () => ({
      id: portalId,
      left,
      onLeftPress,
      leftAccessibilityLabel,
      leftIsland,
      leftStyle,
      leftFlush,
      right,
      frostedOnly,
      hidden,
      style,
    }),
    [
      portalId,
      left,
      onLeftPress,
      leftAccessibilityLabel,
      leftIsland,
      leftStyle,
      leftFlush,
      right,
      frostedOnly,
      hidden,
      style,
    ],
  );

  const wasMountedRef = useRef(false);
  useLayoutEffect(() => {
    if (isFocused) {
      wasMountedRef.current = true;
      setTopDockEntry(portalId, entry);
    } else if (wasMountedRef.current) {
      wasMountedRef.current = false;
      removeTopDockEntry(portalId);
    }
  }, [isFocused, portalId, entry]);

  useLayoutEffect(() => () => removeTopDockEntry(portalId), [portalId]);

  return null;
});

interface FloatingHeaderActionProps {
  icon: string;
  onPress: () => void;
  accessibilityLabel: string;
  active?: boolean;

  badge?: number | string | boolean;
  iconColor?: string;

  avatarUri?: string;
}

export const FloatingHeaderAction = React.memo(function FloatingHeaderAction({
  icon,
  onPress,
  accessibilityLabel,
  active = false,
  badge,
  iconColor,
  avatarUri,
}: FloatingHeaderActionProps) {
  const palette = usePalette();
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const useNativeGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency;
  const [avatarFailed, setAvatarFailed] = useState(false);
  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUri]);
  const badgeText =
    typeof badge === 'string' && badge.length > 0
      ? badge
      : typeof badge === 'number' && badge > 0
        ? badge > 99
          ? '99+'
          : String(badge)
        : '';
  const showDot = badge === true;
  const showAvatar = !!avatarUri && !avatarFailed;
  const badgeKey = badgeText ? `text:${badgeText}` : showDot ? 'dot' : '';
  const badgeScale = useSharedValue(badgeKey && !reduceMotion ? 0.72 : 1);

  useEffect(() => {
    if (!badgeKey || reduceMotion) {
      badgeScale.value = 1;
      return;
    }
    badgeScale.value = 0.72;
    badgeScale.value = withSpring(1, { damping: 18, stiffness: 320, mass: 0.65 });
  }, [badgeKey, badgeScale, reduceMotion]);

  const badgeAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: badgeScale.value }],
  }));

  const handlePress = useCallback(() => {
    hapticSelection();
    onPress();
  }, [onPress]);

  return (
    <ScalePressable
      onPress={handlePress}
      pressedScale={0.9}
      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: active }}
      style={[
        styles.actionBtn,
        {
          backgroundColor: active
            ? palette.tint
            : useNativeGlass
              ? 'transparent'
              : palette.name === 'light'
                ? 'rgba(255,255,255,0.88)'
                : 'rgba(255,255,255,0.12)',
          borderColor: active ? palette.tintBorder : palette.hairline,
          borderWidth: active || !useNativeGlass ? StyleSheet.hairlineWidth : 0,
        },
      ]}
    >
      {showAvatar ? (
        <NetworkImage
          source={{ uri: avatarUri }}
          style={[styles.actionAvatar, { borderColor: active ? palette.onTint : palette.tint }]}
          thumbnail={AVATAR_THUMB_WIDTH}
          fallback={false}
          onError={() => setAvatarFailed(true)}
        />
      ) : (
        <MaterialCommunityIcons
          name={icon}
          size={20}
          color={active ? palette.onTint : (iconColor ?? palette.label)}
        />
      )}
      {badgeText ? (
        <Reanimated.View
          style={[styles.badgePill, { backgroundColor: palette.danger }, badgeAnimStyle]}
        >
          <Text
            allowFontScaling={false}
            style={[
              styles.badgeText,
              { color: palette.name === 'dark' ? palette.onTint : '#FFFFFF' },
            ]}
          >
            {badgeText}
          </Text>
        </Reanimated.View>
      ) : showDot ? (
        <Reanimated.View
          style={[
            styles.badgeDot,
            { backgroundColor: palette.tint, borderColor: palette.surfaceElevated },
            badgeAnimStyle,
          ]}
        />
      ) : null}
    </ScalePressable>
  );
});

const styles = StyleSheet.create({
  actionBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
    borderWidth: 1.5,
  },
  badgeDot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderCurve: 'continuous',
    borderWidth: 1.5,
  },
  badgePill: {
    position: 'absolute',
    top: 0,
    right: -1,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderCurve: 'continuous',
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
});
