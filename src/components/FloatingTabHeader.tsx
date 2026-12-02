import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { fontFamily, usePalette } from '../theme';
import { removeTopDockEntry, setTopDockEntry } from './DockPortal';
import { FLOATING_BAR_HEIGHT } from './FloatingTopDockBar';
import { ScalePressable } from './Motion';
import { NetworkImage } from './NetworkImage';
import { AVATAR_THUMB_WIDTH } from '../utils/imageThumb';

export { FLOATING_BAR_HEIGHT };

export function getFloatingHeaderOffset(insetTop: number): number {
  return insetTop + 62;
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

  badge?: number | boolean;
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
  const [avatarFailed, setAvatarFailed] = useState(false);
  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUri]);
  const showNumber = typeof badge === 'number' && badge > 0;
  const showDot = badge === true;
  const showAvatar = !!avatarUri && !avatarFailed;

  return (
    <ScalePressable
      onPress={onPress}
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
            : palette.name === 'light'
              ? 'rgba(255,255,255,0.72)'
              : 'rgba(255,255,255,0.12)',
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
          size={19}
          color={active ? palette.onTint : (iconColor ?? palette.label)}
        />
      )}
      {showNumber ? (
        <View style={[styles.badgePill, { backgroundColor: palette.danger }]}>
          <Text style={styles.badgeText}>{badge > 99 ? '99+' : String(badge)}</Text>
        </View>
      ) : showDot ? (
        <View
          style={[
            styles.badgeDot,
            { backgroundColor: palette.tint, borderColor: palette.surfaceElevated },
          ]}
        />
      ) : null}
    </ScalePressable>
  );
});

const styles = StyleSheet.create({
  actionBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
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
    top: -1,
    right: -2,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    borderCurve: 'continuous',
    paddingHorizontal: 3.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    includeFontPadding: false,
  },
});
