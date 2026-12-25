import { NativeModules, Platform, Vibration } from 'react-native';

interface YayaHapticsNative {
  impact?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  selection?: () => void;
  notification?: (kind: 'success' | 'warning' | 'error') => void;
}

const SUPPORTS_NATIVE_HAPTICS = Platform.OS === 'ios' || Platform.OS === 'android';

function getHaptics(): YayaHapticsNative | undefined {
  return (NativeModules as { YayaHaptics?: YayaHapticsNative })?.YayaHaptics;
}

export function hapticSelection(): void {
  if (!SUPPORTS_NATIVE_HAPTICS) return;
  try {
    getHaptics()?.selection?.();
  } catch {}
}

export function hapticLight(): void {
  if (!SUPPORTS_NATIVE_HAPTICS) return;
  try {
    getHaptics()?.impact?.('light');
  } catch {}
}

export function hapticMedium(): void {
  if (!SUPPORTS_NATIVE_HAPTICS) return;
  try {
    const mod = getHaptics();
    if (mod?.impact) {
      mod.impact('medium');
      return;
    }
    if (Platform.OS === 'android') {
      Vibration.vibrate(12);
    }
  } catch {}
}

export function hapticSuccess(): void {
  if (!SUPPORTS_NATIVE_HAPTICS) return;
  try {
    getHaptics()?.notification?.('success');
  } catch {}
}

export function hapticError(): void {
  if (!SUPPORTS_NATIVE_HAPTICS) return;
  try {
    const mod = getHaptics();
    if (mod?.notification) {
      mod.notification('error');
      return;
    }
    if (Platform.OS === 'android') {
      Vibration.vibrate(24);
    }
  } catch {}
}
