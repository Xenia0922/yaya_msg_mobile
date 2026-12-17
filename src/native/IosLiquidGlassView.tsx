import {
  NativeModules,
  Platform,
  UIManager,
  requireNativeComponent,
  type ViewProps,
} from 'react-native';

export interface IosLiquidGlassNativeProps extends ViewProps {
  cornerRadius?: number;
  glassStyle?: 'regular' | 'clear';
  interactive?: boolean;
  isDark?: boolean;
  tintColorHex?: string;
}

function hasNativeLiquidGlassView(): boolean {
  if (Platform.OS !== 'ios') return false;
  try {
    return Boolean(UIManager.getViewManagerConfig?.('YayaLiquidGlassView'));
  } catch {
    return false;
  }
}

export const NativeIosLiquidGlassView =
  Platform.OS === 'ios'
    ? (() => {
        if (!hasNativeLiquidGlassView()) return null;
        try {
          return requireNativeComponent<IosLiquidGlassNativeProps>('YayaLiquidGlassView');
        } catch {
          return null;
        }
      })()
    : null;

export const isOfficialIosLiquidGlassSupported =
  Platform.OS === 'ios' &&
  Boolean(
    (NativeModules as any)?.YayaLiquidGlassView?.supportsOfficialLiquidGlass ??
    (NativeModules as any)?.YayaLiquidGlassViewManager?.supportsOfficialLiquidGlass,
  );
