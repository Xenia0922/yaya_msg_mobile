import React, { useCallback } from 'react';
import {
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  ViewStyle,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useI18n } from '../i18n';
import { fontFamily, usePalette } from '../theme';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { ScalePressable } from './Motion';
import { GlassSurface } from './GlassSurface';
import { FLOATING_BAR_HEIGHT } from './FloatingTabHeader';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { isOfficialIosLiquidGlassSupported } from '../native/IosLiquidGlassView';

export function getScreenHeaderOffset(insetTop: number): number {
  return insetTop + 62;
}

interface Props {
  title: string;
  onBack?: () => void;
  right?: React.ReactNode;

  leading?: React.ReactNode;
  style?: ViewStyle;

  overlay?: boolean;

  floating?: boolean;

  hideBack?: boolean;

  frostedOnly?: boolean;
}

export default function ScreenHeader({
  title,
  onBack,
  right,
  leading,
  style,
  overlay,
  floating,
  hideBack,
  frostedOnly,
}: Props) {
  const navigation = useNavigation();
  const { t } = useI18n();
  const palette = usePalette();
  const isDark = palette.name === 'dark';
  const { reduceTransparency } = useAccessibilityPrefs();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isNarrowWindow = windowWidth > 0 && windowWidth < 260;
  const goBack = useCallback(() => {
    Keyboard.dismiss();
    if (onBack) onBack();
    else navigation.goBack();
  }, [onBack, navigation]);
  const topPad = insets.top + 8;
  const useNativeGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency && !frostedOnly;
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
  const compactBackOnly = isNarrowWindow && !hideBack;

  const leftContent = (
    <GlassSurface
      role="dock"
      radius={FLOATING_BAR_HEIGHT / 2}
      frostedOnly={frostedOnly}
      interactive={!hideBack}
      style={[
        styles.leftGlass,
        hideBack ? styles.leftGlassNoBack : null,
        compactBackOnly ? styles.leftGlassCompact : null,
        { borderColor: innerRimColor },
      ]}
    >
      {!hideBack ? (
        <View style={styles.backIcon}>
          <MaterialCommunityIcons name="arrow-left" color={palette.label} size={20} />
        </View>
      ) : null}
      {!compactBackOnly && leading ? <View style={styles.leading}>{leading}</View> : null}
      {!compactBackOnly ? (
        <Text
          numberOfLines={1}
          accessibilityRole="header"
          style={[
            styles.title,
            { color: palette.label },
            overlay
              ? {
                  textShadowColor: 'rgba(0,0,0,0.30)',
                  textShadowOffset: { width: 0, height: 1 },
                  textShadowRadius: 3,
                }
              : null,
          ]}
        >
          {title}
        </Text>
      ) : null}
    </GlassSurface>
  );

  return (
    <View
      pointerEvents={floating ? 'box-none' : 'auto'}
      style={[
        styles.header,
        floating ? styles.headerFloating : null,
        { paddingTop: topPad },
        style,
      ]}
    >
      <ScalePressable
        onPress={hideBack ? undefined : goBack}
        disabled={Boolean(hideBack)}
        accessibilityRole={hideBack ? undefined : 'button'}
        accessibilityLabel={hideBack ? undefined : t('返回')}
        pressedScale={hideBack ? 1 : 0.96}
        hitSlop={hideBack ? undefined : { top: 6, bottom: 6, left: 6, right: 6 }}
        style={[
          styles.leftWrap,
          styles.islandShadow,
          useNativeGlass
            ? { borderWidth: 0, shadowOpacity: 0, maxWidth: right ? '68%' : '96%' }
            : { borderColor: outerContourColor, maxWidth: right ? '68%' : '96%' },
        ]}
      >
        {leftContent}
      </ScalePressable>

      {right ? (
        <View
          style={[
            styles.islandShadow,
            useNativeGlass
              ? { borderWidth: 0, shadowOpacity: 0 }
              : { borderColor: outerContourColor },
          ]}
        >
          <GlassSurface
            role="dock"
            radius={FLOATING_BAR_HEIGHT / 2}
            frostedOnly={frostedOnly}
            interactive
            style={[styles.rightGlass, { borderColor: innerRimColor }]}
          >
            {right}
          </GlassSurface>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingBottom: 10,
    gap: 10,
  },
  headerFloating: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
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
  leftWrap: {
    flexShrink: 1,
  },
  leftGlass: {
    height: FLOATING_BAR_HEIGHT,
    minWidth: FLOATING_BAR_HEIGHT,
    paddingLeft: 10,
    paddingRight: 16,
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 6,
  },
  leftGlassCompact: {
    width: FLOATING_BAR_HEIGHT,
    paddingLeft: 0,
    paddingRight: 0,
    justifyContent: 'center',
    gap: 0,
  },
  leftGlassNoBack: {
    paddingLeft: 16,
  },
  rightGlass: {
    height: FLOATING_BAR_HEIGHT,
    minWidth: FLOATING_BAR_HEIGHT,
    paddingHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    flexShrink: 0,
  },
  leading: { alignItems: 'center', justifyContent: 'center' },
  backIcon: {
    width: 26,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: 16,
    lineHeight: 20,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
    textAlignVertical: 'center',
    ...Platform.select({ android: { paddingTop: 1 }, default: null }),
  },
});
