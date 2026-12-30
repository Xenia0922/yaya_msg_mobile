import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import Reanimated, { FadeInDown, FadeOutUp, LinearTransition } from 'react-native-reanimated';
import AsyncStorage from '@react-native-async-storage/async-storage';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { FadeInView, ScalePressable } from '../../components/Motion';
import { SectionTitle } from '../../components/SectionTitle';
import { GlassSurface } from '../../components/GlassSurface';
import { useAccessibilityPrefs } from '../../hooks/useAccessibilityPrefs';
import { usePalette } from '../../theme';
import { useI18n } from '../../i18n';
import { hapticSelection } from '../../utils/haptics';
import { styles } from './styles';
import type { NavItem } from './types';

const TOOLS_EXPANDED_KEY = 'yaya_home_tools_expanded_v1';
const COLUMNS = 4;
const GRID_LAYOUT = LinearTransition.springify().damping(25).stiffness(300).mass(0.75);
const ROW_ENTER = FadeInDown.duration(180).springify().damping(24);
const ROW_EXIT = FadeOutUp.duration(130);

export interface ToolsModuleProps {
  toolChips: NavItem[];
  quickCellW: number;
  onPressItem: (item: NavItem) => void;
}

export default React.memo(function ToolsModule({
  toolChips,
  quickCellW,
  onPressItem,
}: ToolsModuleProps) {
  const { t } = useI18n();
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let alive = true;
    void AsyncStorage.getItem(TOOLS_EXPANDED_KEY)
      .then((val) => {
        if (alive && val === '1') setExpanded(true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const canToggle = toolChips.length > COLUMNS;
  const toggleExpanded = useCallback(() => {
    hapticSelection();
    setExpanded((prev) => {
      const next = !prev;
      void AsyncStorage.setItem(TOOLS_EXPANDED_KEY, next ? '1' : '0').catch(() => {});
      return next;
    });
  }, []);

  const rows = useMemo(() => {
    const visible = expanded || !canToggle ? toolChips : toolChips.slice(0, COLUMNS);
    const out: NavItem[][] = [];
    for (let i = 0; i < visible.length; i += COLUMNS) {
      out.push(visible.slice(i, i + COLUMNS));
    }
    return out;
  }, [canToggle, expanded, toolChips]);

  return (
    <View style={styles.sectionOuter}>
      <SectionTitle
        icon="tools"
        title={t('工具')}
        actionLabel={canToggle ? (expanded ? t('收起') : t('全部')) : undefined}
        actionIcon={expanded ? 'chevron-up' : 'chevron-down'}
        onAction={canToggle ? toggleExpanded : undefined}
      />
      <FadeInView delay={0} duration={260}>
        <Reanimated.View layout={reduceMotion ? undefined : GRID_LAYOUT} style={styles.toolGrid}>
          {rows.map((row, rowIdx) => (
            <Reanimated.View
              key={rowIdx}
              entering={reduceMotion || rowIdx === 0 ? undefined : ROW_ENTER}
              exiting={reduceMotion || rowIdx === 0 ? undefined : ROW_EXIT}
              style={styles.toolRow}
            >
              {row.map((item) => (
                <ScalePressable
                  key={item.title}
                  onPress={() => {
                    hapticSelection();
                    onPressItem(item);
                  }}
                  pressedScale={0.94}
                  accessibilityRole="button"
                  accessibilityLabel={item.title}
                  style={{ width: quickCellW, alignSelf: 'stretch' }}
                >
                  <GlassSurface
                    radius={18}
                    role="card"
                    frostedOnly
                    style={[
                      styles.toolTile,
                      {
                        width: quickCellW,
                        backgroundColor: 'transparent',
                        borderColor: palette.innerStroke,
                      },
                    ]}
                  >
                    <View style={[styles.toolTileIcon, { backgroundColor: palette.tintSoft }]}>
                      <MaterialCommunityIcons name={item.icon} color={palette.tint} size={19} />
                    </View>
                    <Text
                      style={[styles.toolTileText, { color: palette.label }]}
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
              ))}
            </Reanimated.View>
          ))}
        </Reanimated.View>
      </FadeInView>
    </View>
  );
});
