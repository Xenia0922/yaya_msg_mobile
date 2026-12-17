import { useSyncExternalStore } from 'react';
import { DeviceEventEmitter, NativeModules, Platform, StatusBar } from 'react-native';
import {
  classifyAndroidNavMode,
  type AndroidNavMode,
  type SafeAreaInsets,
  type SystemInsetsSnapshot,
} from '../utils/safeAreaLayout';

export type { AndroidNavMode, SafeAreaInsets, SystemInsetsSnapshot };

const IOS_HOME_INDICATOR = 34;
const ANDROID_INITIAL_BOTTOM = 24;

function getDefaultSnapshot(): SystemInsetsSnapshot {
  if (Platform.OS === 'ios') {
    return {
      top: StatusBar.currentHeight || 44,
      bottom: IOS_HOME_INDICATOR,
      left: 0,
      right: 0,
      navMode: 'gesture',
    };
  }
  return {
    top: StatusBar.currentHeight || 24,
    bottom: ANDROID_INITIAL_BOTTOM,
    left: 0,
    right: 0,
    navMode: 'unknown',
  };
}

let currentSnapshot: SystemInsetsSnapshot = getDefaultSnapshot();
const listeners = new Set<() => void>();
let nativeBootstrapped = false;

function normalizeNonNegative(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n * 100) / 100;
}

function normalizeNavMode(
  raw: unknown,
  insets: { bottom: number; tappableBottom?: number; left: number; right: number },
): AndroidNavMode {
  if (raw === 'gesture' || raw === 'buttons' || raw === 'none') {
    return raw;
  }
  return classifyAndroidNavMode({
    bottomDp: insets.bottom,
    tappableBottomDp: insets.tappableBottom,
    leftDp: insets.left,
    rightDp: insets.right,
  });
}

function applyNativeInsets(raw: any) {
  if (!raw || typeof raw !== 'object') return;
  const fallbackTop = StatusBar.currentHeight || (Platform.OS === 'ios' ? 44 : 24);
  const rawTop = normalizeNonNegative(raw.top, fallbackTop);
  const top = Platform.OS === 'ios' ? rawTop : Math.max(fallbackTop, rawTop);
  const bottom = normalizeNonNegative(raw.bottom, currentSnapshot.bottom);
  const left = normalizeNonNegative(raw.left, 0);
  const right = normalizeNonNegative(raw.right, 0);
  const tappableBottom =
    raw.tappableBottom != null ? normalizeNonNegative(raw.tappableBottom, 0) : undefined;
  const navMode =
    Platform.OS === 'ios'
      ? 'gesture'
      : normalizeNavMode(raw.navMode, { bottom, tappableBottom, left, right });

  if (
    currentSnapshot.top === top &&
    currentSnapshot.bottom === bottom &&
    currentSnapshot.left === left &&
    currentSnapshot.right === right &&
    currentSnapshot.navMode === navMode
  ) {
    return;
  }
  currentSnapshot = { top, bottom, left, right, navMode };
  for (const listener of listeners) {
    listener();
  }
}

export async function refreshSystemInsets(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    const pip = NativeModules?.PipController;
    if (pip?.getSystemInsets) {
      const res = await pip.getSystemInsets();
      applyNativeInsets(res);
      return;
    }
    if (pip?.getNavigationInset) {
      const navBottom = await pip.getNavigationInset();
      if (typeof navBottom === 'number' && Number.isFinite(navBottom) && navBottom >= 0) {
        applyNativeInsets({
          top: StatusBar.currentHeight || 24,
          bottom: navBottom,
          left: 0,
          right: 0,
        });
      }
    }
  } catch {
    // Ignore native query failures and retain fallback snapshot.
  }
}

function ensureNativeSubscription() {
  if (nativeBootstrapped || Platform.OS !== 'android') return;
  nativeBootstrapped = true;
  try {
    DeviceEventEmitter.addListener('SystemInsetsChanged', (payload) => {
      applyNativeInsets(payload);
    });
  } catch {
    // DeviceEventEmitter unavailable in non-RN test contexts.
  }
  void refreshSystemInsets();
}

ensureNativeSubscription();

function subscribe(listener: () => void): () => void {
  ensureNativeSubscription();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): SystemInsetsSnapshot {
  return currentSnapshot;
}

export function syncIosSafeAreaInsets(insets: SafeAreaInsets): void {
  if (Platform.OS !== 'ios') return;
  applyNativeInsets({
    top: insets.top,
    bottom: insets.bottom,
    left: insets.left,
    right: insets.right,
    navMode: 'gesture',
  });
}

export function setNativeWindowTheme(isDark: boolean): void {
  if (Platform.OS !== 'android') return;
  try {
    NativeModules?.PipController?.setWindowTheme?.(isDark);
  } catch {}
}

export function useSystemInsets(): SystemInsetsSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useNavigationMode(): AndroidNavMode {
  return useSystemInsets().navMode;
}

export function useSafeAreaInsets(): SafeAreaInsets {
  return useSystemInsets();
}
