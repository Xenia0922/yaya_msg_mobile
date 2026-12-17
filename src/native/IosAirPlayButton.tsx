import React from 'react';
import { Platform, UIManager, requireNativeComponent, type ViewProps } from 'react-native';

export interface IosAirPlayButtonProps extends ViewProps {
  tintColorHex?: string;
  activeTintColorHex?: string;
  prioritizesVideoDevices?: boolean;
}

function checkAirPlayViewAvailable(): boolean {
  if (Platform.OS !== 'ios') return false;
  try {
    return Boolean(UIManager.getViewManagerConfig?.('YayaAirPlayPickerView'));
  } catch {
    return false;
  }
}

export const isIosAirPlayAvailable = checkAirPlayViewAvailable();

const NativeYayaAirPlayPickerView = isIosAirPlayAvailable
  ? (() => {
      try {
        return requireNativeComponent<IosAirPlayButtonProps>('YayaAirPlayPickerView');
      } catch {
        return null;
      }
    })()
  : null;

export function IosAirPlayButton(props: IosAirPlayButtonProps) {
  if (!NativeYayaAirPlayPickerView) return null;
  return <NativeYayaAirPlayPickerView {...props} />;
}
