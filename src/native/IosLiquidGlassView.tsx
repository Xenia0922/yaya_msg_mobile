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

const IOS_MAJOR_VERSION =
  Platform.OS === 'ios' ? parseInt(String(Platform.Version).split('.')[0] || '0', 10) : 0;

export const isIos26OrNewer =
  Platform.OS === 'ios' && Number.isFinite(IOS_MAJOR_VERSION) && IOS_MAJOR_VERSION >= 26;

function getNativeLiquidGlassConfig(): any {
  if (Platform.OS !== 'ios') return null;
  try {
    return UIManager.getViewManagerConfig?.('YayaLiquidGlassView') ?? null;
  } catch {
    return null;
  }
}

function hasNativeLiquidGlassView(): boolean {
  return Boolean(getNativeLiquidGlassConfig());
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
    getNativeLiquidGlassConfig()?.Constants?.supportsOfficialLiquidGlass ??
    (NativeModules as any)?.YayaLiquidGlassView?.supportsOfficialLiquidGlass ??
    (NativeModules as any)?.YayaLiquidGlassViewManager?.supportsOfficialLiquidGlass ??
    (NativeIosLiquidGlassView !== null && isIos26OrNewer),
  );

export const isIosNativeLiquidGlassDockSupported = isIos26OrNewer;
