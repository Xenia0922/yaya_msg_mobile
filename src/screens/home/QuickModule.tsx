import React from 'react';
import { Text, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { FadeInView, ScalePressable } from '../../components/Motion';
import { SectionTitle } from '../../components/SectionTitle';
import { GlassSurface } from '../../components/GlassSurface';
import { usePalette } from '../../theme';
import { useI18n } from '../../i18n';
import { hapticSelection } from '../../utils/haptics';
import { styles } from './styles';
import type { NavItem } from './types';

export interface QuickModuleProps {
  quick: NavItem[];
  quickCellW: number;
  onPressItem: (item: NavItem) => void;
}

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
        {quick.map((item, idx) => (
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
                <View style={[styles.quickTileIcon, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons name={item.icon} color={palette.tint} size={19} />
                </View>
                <Text
                  style={[styles.quickTileText, { color: palette.label }]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  maxFontSizeMultiplier={1.15}
                >
                  {item.title}
                </Text>
              </GlassSurface>
            </ScalePressable>
          </FadeInView>
        ))}
      </View>
    </View>
  );
});
