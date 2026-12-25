import { NativeModules, Platform } from 'react-native';

type BlurControlNative = {
  setBlurAutoUpdate?: (enabled: boolean) => void;
};

const blurControlNative: BlurControlNative | undefined =
  Platform.OS === 'android'
    ? (NativeModules?.YayaRefreshFix as BlurControlNative | undefined)
    : undefined;

const activeKeys = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let nativeFrozen = false;

function syncNativeBlurState() {
  if (!blurControlNative?.setBlurAutoUpdate) return;
  const shouldFreeze = activeKeys.size > 0;
  if (shouldFreeze === nativeFrozen) return;
  nativeFrozen = shouldFreeze;
  try {
    blurControlNative.setBlurAutoUpdate(!shouldFreeze);
  } catch {}
}

/**
 * Ref-counted Android BlurView auto-update freeze coordinator.
 * Multiple callers (e.g. dock tap/drag glide, full-screen modal cover) can independently
 * freeze BlurView without stomping on each other's restore timers.
 */
export function setBlurFreeze(key: string, frozen: boolean, autoRestoreMs = 0): void {
  if (!blurControlNative?.setBlurAutoUpdate) return;
  const existing = timers.get(key);
  if (existing) {
    clearTimeout(existing);
    timers.delete(key);
  }
  if (frozen) {
    activeKeys.add(key);
    syncNativeBlurState();
    if (autoRestoreMs > 0) {
      const t = setTimeout(() => {
        timers.delete(key);
        if (activeKeys.delete(key)) {
          syncNativeBlurState();
        }
      }, autoRestoreMs);
      timers.set(key, t);
    }
    return;
  }
  if (activeKeys.delete(key)) {
    syncNativeBlurState();
  }
}
