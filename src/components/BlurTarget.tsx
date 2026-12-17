import React, { createContext, useContext, useMemo, useRef } from 'react';
import {
  StyleSheet,
  type StyleProp,
  type View,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { BlurTargetView } from 'expo-blur';

export const GLASS_BACKDROP_ID = 'glass-backdrop-surface';

interface Ctx {
  ref: React.RefObject<View | null>;
}
const BlurTargetContext = createContext<Ctx | null>(null);
const InsideBlurTargetContext = createContext(false);

export function useBlurTarget(): React.RefObject<View | null> | null {
  return useContext(BlurTargetContext)?.ref ?? null;
}

export function useIsInsideBlurTarget(): boolean {
  return useContext(InsideBlurTargetContext);
}

export function BlurTargetProvider({ children }: { children: React.ReactNode }) {
  const ref = useRef<View | null>(null);
  const value = useMemo(() => ({ ref }), []);
  return <BlurTargetContext.Provider value={value}>{children}</BlurTargetContext.Provider>;
}

export function BlurTargetSurface({
  children,
  style,
  pointerEvents = 'box-none',
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  pointerEvents?: ViewProps['pointerEvents'];
}) {
  const ctx = useContext(BlurTargetContext);
  if (!ctx) return <>{children}</>;
  return (
    <BlurTargetView
      ref={ctx.ref}
      nativeID={GLASS_BACKDROP_ID}
      style={[StyleSheet.absoluteFill, style]}
      pointerEvents={pointerEvents}
    >
      <InsideBlurTargetContext.Provider value={true}>{children}</InsideBlurTargetContext.Provider>
    </BlurTargetView>
  );
}
