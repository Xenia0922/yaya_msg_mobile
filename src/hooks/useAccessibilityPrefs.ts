import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export interface AccessibilityPrefs {
  reduceMotion: boolean;
  reduceTransparency: boolean;
}

let cachedPrefs: AccessibilityPrefs = {
  reduceMotion: false,
  reduceTransparency: false,
};

let initialized = false;
const listeners = new Set<(prefs: AccessibilityPrefs) => void>();

function publish(next: Partial<AccessibilityPrefs>) {
  const merged: AccessibilityPrefs = {
    reduceMotion: next.reduceMotion ?? cachedPrefs.reduceMotion,
    reduceTransparency: next.reduceTransparency ?? cachedPrefs.reduceTransparency,
  };
  if (
    merged.reduceMotion === cachedPrefs.reduceMotion &&
    merged.reduceTransparency === cachedPrefs.reduceTransparency
  ) {
    return;
  }
  cachedPrefs = merged;
  listeners.forEach((fn) => fn(cachedPrefs));
}

function ensureSubscribed() {
  if (initialized) return;
  initialized = true;

  try {
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((enabled) => publish({ reduceMotion: Boolean(enabled) }))
      .catch(() => {});
  } catch {}

  try {
    AccessibilityInfo.isReduceTransparencyEnabled?.()
      .then((enabled) => publish({ reduceTransparency: Boolean(enabled) }))
      .catch(() => {});
  } catch {}

  try {
    AccessibilityInfo.addEventListener?.('reduceMotionChanged', (enabled) => {
      publish({ reduceMotion: Boolean(enabled) });
    });
  } catch {}

  try {
    AccessibilityInfo.addEventListener?.('reduceTransparencyChanged', (enabled) => {
      publish({ reduceTransparency: Boolean(enabled) });
    });
  } catch {}
}

export function getAccessibilityPrefsSync(): AccessibilityPrefs {
  ensureSubscribed();
  return cachedPrefs;
}

export function useAccessibilityPrefs(): AccessibilityPrefs {
  ensureSubscribed();
  const [prefs, setPrefs] = useState<AccessibilityPrefs>(cachedPrefs);

  useEffect(() => {
    setPrefs(cachedPrefs);
    const handler = (next: AccessibilityPrefs) => setPrefs(next);
    listeners.add(handler);
    return () => {
      listeners.delete(handler);
    };
  }, []);

  return prefs;
}
