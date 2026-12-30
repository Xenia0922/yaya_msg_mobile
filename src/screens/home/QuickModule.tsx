import React from 'react';
import { Text, View, type TextStyle, type ViewStyle } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { FadeInView, ScalePressable } from '../../components/Motion';
import { SectionTitle } from '../../components/SectionTitle';
import { GlassSurface } from '../../components/GlassSurface';
import { fontFamily, usePalette } from '../../theme';
import { useI18n } from '../../i18n';
import { hapticSelection } from '../../utils/haptics';
import { styles } from './styles';
import type { NavItem } from './types';

export interface QuickNavItem extends NavItem {
  badge?: number | boolean;
}

export interface QuickModuleProps {
  quick: QuickNavItem[];
  quickCellW: number;
  onPressItem: (item: QuickNavItem) => void;
}

const ICON_WRAP_STYLE: ViewStyle = {
  position: 'relative',
  overflow: 'visible',
};

const BADGE_PILL_STYLE: ViewStyle = {
  position: 'absolute',
  top: -5,
  right: -6,
  minWidth: 16,
  height: 16,
  borderRadius: 8,
  borderCurve: 'continuous',
  paddingHorizontal: 4,
  alignItems: 'center',
  justifyContent: 'center',
};

const BADGE_TEXT_STYLE: TextStyle = {
  color: '#FFFFFF',
  fontSize: 10,
  lineHeight: 12,
  fontFamily: fontFamily.system,
  fontWeight: '700',
  includeFontPadding: false,
  textAlign: 'center',
};

const BADGE_DOT_STYLE: ViewStyle = {
  position: 'absolute',
  top: -2,
  right: -2,
  width: 9,
  height: 9,
  borderRadius: 4.5,
  borderCurve: 'continuous',
  borderWidth: 1.5,
};

export default React.memo(function QuickModule({
  quick,
  quickCellW,
  onPressItem,
}: QuickModuleProps) {
  const { t } = useI18n();
  const palette = usePalette();

  return (
    <View style={styles.sectionOuter}>
      <SectionTitle icon="view-grid-outline" title={t('快捷入口')} />
      <View style={styles.quickRow}>
        {quick.map((item, idx) => {
          const badgeCount =
            typeof item.badge === 'number' && Number.isFinite(item.badge) && item.badge > 0
              ? Math.floor(item.badge)
              : 0;
          const badgeText = badgeCount > 99 ? '99+' : badgeCount > 0 ? String(badgeCount) : '';
          const showDot = !badgeText && item.badge === true;

          return (
            <FadeInView
              key={item.title}
              delay={Math.min(idx * 24, 96)}
              duration={180}
              distance={6}
              style={[styles.quickCell, { width: quickCellW }]}
            >
              <ScalePressable
                onPress={() => {
                  hapticSelection();
                  onPressItem(item);
                }}
                pressedScale={0.94}
                accessibilityRole="button"
                accessibilityLabel={item.title}
                style={styles.quickCellInner}
              >
                <GlassSurface
                  radius={18}
                  role="card"
                  frostedOnly
                  style={[
                    styles.quickTile,
                    {
                      backgroundColor: 'transparent',
                      borderColor: palette.innerStroke,
                    },
                  ]}
                >
                  <View style={ICON_WRAP_STYLE}>
                    <View style={[styles.quickTileIcon, { backgroundColor: palette.tintSoft }]}>
                      <MaterialCommunityIcons name={item.icon} color={palette.tint} size={19} />
                    </View>
                    {badgeText ? (
                      <View
                        pointerEvents="none"
                        style={[BADGE_PILL_STYLE, { backgroundColor: palette.danger }]}
                      >
                        <Text allowFontScaling={false} style={BADGE_TEXT_STYLE} numberOfLines={1}>
                          {badgeText}
                        </Text>
                      </View>
                    ) : showDot ? (
                      <View
                        pointerEvents="none"
                        style={[
                          BADGE_DOT_STYLE,
                          {
                            backgroundColor: palette.danger,
                            borderColor: palette.surfaceElevated,
                          },
                        ]}
                      />
                    ) : null}
                  </View>
                  <Text
                    style={[styles.quickTileText, { color: palette.label }]}
                    numberOfLines={2}
                    adjustsFontSizeToFit
                    minimumFontScale={0.85}
                    ellipsizeMode="tail"
                    maxFontSizeMultiplier={1.15}
                  >
                    {item.title}
                  </Text>
                </GlassSurface>
              </ScalePressable>
            </FadeInView>
          );
        })}
      </View>
    </View>
  );
});
