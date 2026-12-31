import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Platform,
  requireNativeComponent,
  ViewProps,
} from 'react-native';
import { isNativeExoDisabled } from './RadioExo';

const { LivePlayerModule, LivePlayer, RadioServiceModule, YayaPlayerControl } = NativeModules;

const IS_RADIO_SERVICE_OS = Platform.OS === 'android' || Platform.OS === 'ios';
let radioServiceEmitter: NativeEventEmitter | null = null;
function getRadioServiceEmitter() {
  if (Platform.OS === 'ios' && RadioServiceModule && typeof NativeEventEmitter === 'function') {
    if (!radioServiceEmitter) radioServiceEmitter = new NativeEventEmitter(RadioServiceModule);
    return radioServiceEmitter;
  }
  return DeviceEventEmitter;
}

export function setLiveImmersiveMode(enabled: boolean) {
  if (Platform.OS === 'android' && LivePlayerModule?.setImmersive) {
    LivePlayerModule.setImmersive(enabled);
  }
}

export interface LiveSizeEventData {
  width: number;
  height: number;
  visualWidth?: number;
  visualHeight?: number;
  isLandscape?: boolean;
  isPillarboxed?: boolean;
}

export const LiveExoView =
  Platform.OS === 'android'
    ? requireNativeComponent<
        ViewProps & {
          url: string;

          audioOnly?: boolean;
          coverPortrait?: boolean;

          paused?: boolean;
          muted?: boolean;
          onSize?: (e: { nativeEvent: LiveSizeEventData }) => void;

          onError?: (e: { nativeEvent: { message: string } }) => void;
        }
      >('LiveExoView')
    : null;

export function onLiveFirstFrame(
  cb: (payload: {
    url: string;
    width: number;
    height: number;
    visualWidth?: number;
    visualHeight?: number;
    isLandscape?: boolean;
    isPillarboxed?: boolean;
  }) => void,
): () => void {
  if (Platform.OS !== 'android') return () => {};
  const sub = DeviceEventEmitter.addListener('LivePlayer:size', (e: any) => {
    cb({
      url: String(e?.url || ''),
      width: Number(e?.width) || 0,
      height: Number(e?.height) || 0,
      visualWidth: Number(e?.visualWidth) || 0,
      visualHeight: Number(e?.visualHeight) || 0,
      isLandscape: typeof e?.isLandscape === 'boolean' ? e.isLandscape : undefined,
      isPillarboxed: typeof e?.isPillarboxed === 'boolean' ? e.isPillarboxed : undefined,
    });
  });
  return () => sub.remove();
}

export function onLiveNativeError(
  cb: (payload: { url: string; message: string }) => void,
): () => void {
  if (Platform.OS !== 'android') return () => {};
  const sub = DeviceEventEmitter.addListener('LivePlayer:error', (e: any) => {
    cb({ url: String(e?.url || ''), message: String(e?.message || '') });
  });
  return () => sub.remove();
}

export interface RadioMediaInfo {
  title: string;
  cover?: string;

  artist?: string;

  album?: string;

  lyric?: string;
  isPlaying: boolean;
  position?: number;
  duration?: number;
}

export function syncRadioPosition(positionSec: number) {
  if (Platform.OS === 'android' && !isNativeExoDisabled()) return;
  if (!IS_RADIO_SERVICE_OS || !RadioServiceModule?.syncPosition) return;
  try {
    (RadioServiceModule as any).syncPosition(Number(positionSec) || 0);
  } catch {}
}

export function startRadioForeground(info: string | RadioMediaInfo, force = false) {
  if (!IS_RADIO_SERVICE_OS || !RadioServiceModule?.updateMedia) return;

  if (Platform.OS === 'android' && !force && !isNativeExoDisabled()) return;
  if (typeof info === 'string') {
    RadioServiceModule.updateMedia(info, '', false, 0, 0);
    return;
  }
  const fn = RadioServiceModule.updateMediaEx || RadioServiceModule.updateMedia;
  fn(
    info.title || '',
    info.cover || '',
    info.artist || '',
    info.album || '',
    !!info.isPlaying,
    Number(info.position) || 0,
    Number(info.duration) || 0,
  );
}

export function updateRadioLyric(text: string) {
  if (Platform.OS === 'android' && !isNativeExoDisabled()) return;
  if (!IS_RADIO_SERVICE_OS || !RadioServiceModule?.updateLyric) return;
  RadioServiceModule.updateLyric(String(text || ''));
}

export function stopRadioForeground() {
  if (IS_RADIO_SERVICE_OS && RadioServiceModule?.end) {
    RadioServiceModule.end();
  }
}

export function setRadioPlaybackMeta(rate: number, isLive: boolean): void {
  if (Platform.OS !== 'ios' || !RadioServiceModule?.setPlaybackMeta) return;
  try {
    const r = Number(rate);
    RadioServiceModule.setPlaybackMeta(Number.isFinite(r) && r > 0 ? r : 1.0, !!isLive);
  } catch {}
}

export function setRadioFavoriteState(active: boolean): void {
  if (!IS_RADIO_SERVICE_OS || !RadioServiceModule?.setFavoriteState) return;
  try {
    RadioServiceModule.setFavoriteState(!!active);
  } catch {}
}

export async function getIosScreenBrightness(): Promise<number> {
  if (Platform.OS !== 'ios' || !YayaPlayerControl?.getBrightness) return 0.5;
  try {
    const val = await YayaPlayerControl.getBrightness();
    const num = Number(val);
    return Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : 0.5;
  } catch {
    return 0.5;
  }
}

export function setIosScreenBrightness(v: number): void {
  if (Platform.OS !== 'ios' || !YayaPlayerControl?.setBrightness) return;
  try {
    const num = Number(v);
    if (!Number.isFinite(num)) return;
    YayaPlayerControl.setBrightness(Math.min(1, Math.max(0, num)));
  } catch {}
}

export async function getIosSystemVolume(): Promise<number> {
  if (Platform.OS !== 'ios' || !YayaPlayerControl?.getSystemVolume) return 0.5;
  try {
    const val = await YayaPlayerControl.getSystemVolume();
    const num = Number(val);
    return Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : 0.5;
  } catch {
    return 0.5;
  }
}

export function setIosSystemVolume(v: number): void {
  if (Platform.OS !== 'ios' || !YayaPlayerControl?.setSystemVolume) return;
  try {
    const num = Number(v);
    if (!Number.isFinite(num)) return;
    YayaPlayerControl.setSystemVolume(Math.min(1, Math.max(0, num)));
  } catch {}
}

export function setIosKeepScreenAwake(enabled: boolean): void {
  if (Platform.OS !== 'ios' || !YayaPlayerControl?.setKeepScreenAwake) return;
  try {
    YayaPlayerControl.setKeepScreenAwake(!!enabled);
  } catch {}
}

export function setKeepScreenAwake(enabled: boolean): void {
  if (Platform.OS === 'ios') {
    setIosKeepScreenAwake(enabled);
    return;
  }
  if (Platform.OS !== 'android') return;
  const mod = LivePlayerModule?.setKeepScreenOn ? LivePlayerModule : LivePlayer;
  if (!mod?.setKeepScreenOn) return;
  try {
    mod.setKeepScreenOn(!!enabled);
  } catch {}
}

export async function getScreenBrightness(): Promise<number> {
  if (Platform.OS === 'ios') return getIosScreenBrightness();
  if (Platform.OS !== 'android') return 0.5;
  const mod = LivePlayerModule?.getWindowBrightness ? LivePlayerModule : LivePlayer;
  if (!mod?.getWindowBrightness) return 0.5;
  try {
    const val = await mod.getWindowBrightness();
    const num = Number(val);
    return Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : 0.5;
  } catch {
    return 0.5;
  }
}

export function setScreenBrightness(value: number): void {
  const num = Number(value);
  if (!Number.isFinite(num)) return;
  if (Platform.OS === 'ios') {
    if (num < 0) return;
    setIosScreenBrightness(num);
    return;
  }
  if (Platform.OS !== 'android') return;
  const mod = LivePlayerModule?.setWindowBrightness ? LivePlayerModule : LivePlayer;
  if (!mod?.setWindowBrightness) return;
  try {
    mod.setWindowBrightness(num < 0 ? -1 : Math.min(1, Math.max(0, num)));
  } catch {}
}

export async function getSystemVolume(): Promise<number> {
  if (Platform.OS === 'ios') return getIosSystemVolume();
  if (Platform.OS !== 'android') return 0.5;
  const mod = LivePlayerModule?.getMediaVolume ? LivePlayerModule : LivePlayer;
  if (!mod?.getMediaVolume) return 0.5;
  try {
    const val = await mod.getMediaVolume();
    const num = Number(val);
    return Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : 0.5;
  } catch {
    return 0.5;
  }
}

export function setSystemVolume(value: number): void {
  const num = Number(value);
  if (!Number.isFinite(num)) return;
  if (Platform.OS === 'ios') {
    setIosSystemVolume(num);
    return;
  }
  if (Platform.OS !== 'android') return;
  const mod = LivePlayerModule?.setMediaVolume ? LivePlayerModule : LivePlayer;
  if (!mod?.setMediaVolume) return;
  try {
    mod.setMediaVolume(Math.min(1, Math.max(0, num)));
  } catch {}
}

export function onRadioStopRequested(cb: () => void): () => void {
  if (!IS_RADIO_SERVICE_OS) return () => {};
  const sub = getRadioServiceEmitter().addListener('RadioStopRequested', cb);
  return () => sub.remove();
}

export function onRadioControlRequested(
  cb: (
    action:
      'play' | 'pause' | 'play_pause' | 'prev' | 'next' | 'stop' | 'seek' | 'favorite' | 'playlist',
    value?: number,
  ) => void,
): () => void {
  if (!IS_RADIO_SERVICE_OS) return () => {};
  const sub = getRadioServiceEmitter().addListener('RadioControlRequested', (e: any) => {
    const a = String(e?.action || '');

    if (
      a === 'play' ||
      a === 'pause' ||
      a === 'play_pause' ||
      a === 'prev' ||
      a === 'next' ||
      a === 'stop' ||
      a === 'seek' ||
      a === 'favorite' ||
      a === 'playlist'
    ) {
      cb(a as any, Number(e?.value) || 0);
    }
  });
  return () => sub.remove();
}
