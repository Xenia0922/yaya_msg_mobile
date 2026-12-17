import React from 'react';
import { View } from 'react-native';
import { useDockInset } from '../hooks/useDockInset';

export function ListBottomSpacer({
  base = 16,
  hasDock = true,
  routeName,
}: {
  base?: number;
  hasDock?: boolean;
  routeName?: string;
}) {
  const height = useDockInset(base, hasDock, routeName);
  return <View pointerEvents="none" style={{ height }} />;
}
