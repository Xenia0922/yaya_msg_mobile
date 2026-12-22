import { NativeModules, Platform } from 'react-native';

export type BatteryWhitelistRequestResult =
  'already_ignored' | 'prompted' | 'settings' | 'unavailable';

type HlsDownloaderBatteryNative = {
  isIgnoringBatteryOptimizations?: () => Promise<boolean>;
  requestIgnoreBatteryOptimizations?: () => Promise<string>;
  openAppBatterySettings?: () => Promise<boolean>;
};

function getNativeModule(): HlsDownloaderBatteryNative | null {
  if (Platform.OS !== 'android') return null;
  return (NativeModules.HlsDownloader as HlsDownloaderBatteryNative | undefined) ?? null;
}

export function isBatteryOptimizationSupported(): boolean {
  const mod = getNativeModule();
  return Boolean(
    mod &&
    typeof mod.isIgnoringBatteryOptimizations === 'function' &&
    typeof mod.requestIgnoreBatteryOptimizations === 'function',
  );
}

export async function isBatteryOptimizationIgnored(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const mod = getNativeModule();
  if (!mod || typeof mod.isIgnoringBatteryOptimizations !== 'function') {
    return true;
  }
  try {
    return Boolean(await mod.isIgnoringBatteryOptimizations());
  } catch {
    return false;
  }
}

export async function requestBatteryWhitelist(): Promise<BatteryWhitelistRequestResult> {
  const mod = getNativeModule();
  if (!mod || typeof mod.requestIgnoreBatteryOptimizations !== 'function') {
    return 'unavailable';
  }
  try {
    const res = await mod.requestIgnoreBatteryOptimizations();
    if (res === 'already_ignored' || res === 'prompted' || res === 'settings') {
      return res;
    }
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export async function openAppBatterySettings(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.openAppBatterySettings !== 'function') {
    return false;
  }
  try {
    return Boolean(await mod.openAppBatterySettings());
  } catch {
    return false;
  }
}
