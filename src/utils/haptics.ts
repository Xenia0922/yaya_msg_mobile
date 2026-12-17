import { NativeModules, Platform, Vibration } from 'react-native';

interface YayaHapticsNative {
  impact?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  selection?: () => void;
  notification?: (kind: 'success' | 'warning' | 'error') => void;
}

function getHaptics(): YayaHapticsNative | undefined {
  return (NativeModules as { YayaHaptics?: YayaHapticsNative })?.YayaHaptics;
}

export function hapticSelection(): void {
  if (Platform.OS !== 'ios') return;
  try {
    getHaptics()?.selection?.();
  } catch {}
}

export function hapticLight(): void {
  if (Platform.OS !== 'ios') return;
  try {
    getHaptics()?.impact?.('light');
  } catch {}
}

export function hapticMedium(): void {
  if (Platform.OS === 'ios') {
    try {
      getHaptics()?.impact?.('medium');
    } catch {}
    return;
  }
  if (Platform.OS === 'android') {
    try {
      Vibration.vibrate(12);
    } catch {}
  }
}

export function hapticSuccess(): void {
  if (Platform.OS !== 'ios') return;
  try {
    getHaptics()?.notification?.('success');
  } catch {}
}

export function hapticError(): void {
  if (Platform.OS === 'ios') {
    try {
      getHaptics()?.notification?.('error');
    } catch {}
    return;
  }
  if (Platform.OS === 'android') {
    try {
      Vibration.vibrate(24);
    } catch {}
  }
}
