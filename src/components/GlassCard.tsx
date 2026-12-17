import React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { GlassSurface } from './GlassSurface';
import { makeShadows, radiiAlias, usePalette } from '../theme';
import { spacing } from '../theme/spacing';

export interface GlassCardProps {
  children?: React.ReactNode;

  strong?: boolean;

  padding?: number;

  radius?: number;
  style?: StyleProp<ViewStyle>;

  tint?: 'pink' | 'plain';
}

export function GlassCard({
  children,
  strong = false,
  padding = spacing.md,
  radius = radiiAlias.card,
  style,
  tint = 'plain',
}: GlassCardProps) {
  const palette = usePalette();
  const shadows = makeShadows(palette.name === 'dark');
  const isPink = tint === 'pink';
  return (
    <GlassSurface
      role="card"
      frostedOnly
      radius={radius}
      tintColor={isPink ? palette.tintSoft : undefined}
      style={[
        strong && Platform.OS === 'ios' ? shadows.xs : null,
        isPink ? { borderColor: palette.tintBorder } : null,
        style,
      ]}
    >
      <View style={{ padding }}>{children}</View>
    </GlassSurface>
  );
}
