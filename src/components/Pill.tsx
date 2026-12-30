import React from 'react';
import { StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import { GlassSurface } from './GlassSurface';
import { ScalePressable } from './Motion';
import { usePalette } from '../theme';
import { typography } from '../theme/typography';

export interface PillProps {
  label: string;
  selected?: boolean;
  onPress?: () => void;

  accent?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function Pill({ label, selected, onPress, accent, style }: PillProps) {
  const palette = usePalette();

  const solid = !!accent;
  const selectedGlass = !!selected && !accent;

  const content = (
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.82}
      style={[
        typography.footnote,
        {
          flexShrink: 1,
          fontWeight: solid || selectedGlass ? '700' : '600',
          includeFontPadding: false,
          color: solid ? palette.onTint : selectedGlass ? palette.tint : palette.label,
        },
      ]}
    >
      {label}
    </Text>
  );

  if (solid) {
    return (
      <ScalePressable
        onPress={onPress}
        disabled={!onPress}
        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
        pressedScale={0.96}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: !!selected, disabled: !onPress }}
        style={[styles.box, { backgroundColor: palette.tint }, style]}
      >
        {content}
      </ScalePressable>
    );
  }

  return (
    <ScalePressable
      onPress={onPress}
      disabled={!onPress}
      hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
      pressedScale={0.96}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!selected, disabled: !onPress }}
      style={style}
    >
      <GlassSurface
        role="chip"
        radius={999}
        frostedOnly
        style={[styles.box, { borderColor: selectedGlass ? palette.tintBorder : palette.hairline }]}
        tintColor={selectedGlass ? palette.tintSoft : undefined}
        interactive={!!onPress}
      >
        {content}
      </GlassSurface>
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  box: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    borderCurve: 'continuous',
  },
});
