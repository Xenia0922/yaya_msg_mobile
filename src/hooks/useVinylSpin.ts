import { useEffect } from 'react';
import { AppState } from 'react-native';
import {
  cancelAnimation,
  Easing,
  makeMutable,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useAccessibilityPrefs } from './useAccessibilityPrefs';

export const vinylSpin: SharedValue<number> = makeMutable(0);

const ROTATION_MS = 12000;
let spinning = false;
let spinningTrackKey: string | null = null;
let currentSpinValue = 0;
let startedAtMs = 0;
let startFrac = 0;
let appActive = AppState.currentState === 'active';
let appSubInstalled = false;

let desiredTrackKey: string | undefined;
let desiredPlaying = false;
let desiredReduceMotion = false;
const activeConsumers = new Set<symbol>();

function normFrac(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const f = v - Math.floor(v);
  return f < 0 ? f + 1 : f;
}

function stopLoop() {
  if (!spinning) return;
  spinning = false;
  if (startedAtMs > 0) {
    currentSpinValue = normFrac(startFrac + (Date.now() - startedAtMs) / ROTATION_MS);
    startedAtMs = 0;
  }
  cancelAnimation(vinylSpin);
  vinylSpin.value = currentSpinValue;
}

function startLoop() {
  if (
    spinning ||
    activeConsumers.size === 0 ||
    !desiredPlaying ||
    !appActive ||
    desiredReduceMotion
  ) {
    return;
  }
  const frac = normFrac(currentSpinValue);
  currentSpinValue = frac;
  startFrac = frac;
  startedAtMs = Date.now();
  spinning = true;
  vinylSpin.value = frac;
  if (frac > 0.001 && frac < 0.999) {
    const remainingDuration = Math.max(80, Math.round((1 - frac) * ROTATION_MS));
    vinylSpin.value = withSequence(
      withTiming(1, { duration: remainingDuration, easing: Easing.linear }),
      withRepeat(
        withSequence(
          withTiming(0, { duration: 0 }),
          withTiming(1, { duration: ROTATION_MS, easing: Easing.linear }),
        ),
        -1,
        false,
      ),
    );
  } else {
    vinylSpin.value = 0;
    vinylSpin.value = withRepeat(
      withTiming(1, { duration: ROTATION_MS, easing: Easing.linear }),
      -1,
      false,
    );
  }
}

function syncSpinState() {
  if (activeConsumers.size === 0) {
    stopLoop();
    return;
  }
  if (desiredReduceMotion) {
    stopLoop();
    currentSpinValue = 0;
    startFrac = 0;
    startedAtMs = 0;
    vinylSpin.value = 0;
    return;
  }
  if (desiredTrackKey && desiredTrackKey !== spinningTrackKey) {
    stopLoop();
    currentSpinValue = 0;
    startFrac = 0;
    startedAtMs = 0;
    vinylSpin.value = 0;
    spinningTrackKey = desiredTrackKey;
  }
  if (desiredPlaying && appActive) startLoop();
  else stopLoop();
}

function ensureAppStateListener() {
  if (appSubInstalled) return;
  appSubInstalled = true;
  AppState.addEventListener('change', (next) => {
    appActive = next === 'active';
    syncSpinState();
  });
}

export function useVinylSpin(
  trackKey: string | undefined,
  isPlaying: boolean,
): SharedValue<number> {
  const { reduceMotion } = useAccessibilityPrefs();

  useEffect(() => {
    ensureAppStateListener();
    const token = Symbol('vinyl-consumer');
    activeConsumers.add(token);
    return () => {
      activeConsumers.delete(token);
      if (activeConsumers.size === 0) stopLoop();
    };
  }, []);

  useEffect(() => {
    desiredTrackKey = trackKey;
    desiredPlaying = isPlaying;
    desiredReduceMotion = reduceMotion;
    syncSpinState();
  }, [trackKey, isPlaying, reduceMotion]);

  return vinylSpin;
}
