import { NativeModules, Platform, DeviceEventEmitter } from 'react-native';

const Pip = (NativeModules as any)?.PipController;

const pipSources = new Map<string, boolean>();

let falseTimer: ReturnType<typeof setTimeout> | null = null;
const FALSE_SETTLE_MS = 800;

function syncPipPlaying() {
  if (Platform.OS !== 'android' || !Pip?.setVideoPlaying) return;
  const any = Array.from(pipSources.values()).some(Boolean);
  if (any) {
    if (falseTimer) {
      clearTimeout(falseTimer);
      falseTimer = null;
    }
    try {
      Pip.setVideoPlaying(true);
    } catch {}
    return;
  }

  if (falseTimer) return;
  falseTimer = setTimeout(() => {
    falseTimer = null;

    if (!Array.from(pipSources.values()).some(Boolean)) {
      try {
        Pip.setVideoPlaying(false);
      } catch {}
    }
  }, FALSE_SETTLE_MS);
}

export function setPipPlaying(playing: boolean, source = 'default') {
  if (playing) pipSources.set(source, true);
  else pipSources.delete(source);
  syncPipPlaying();
}

export function setPipMediaPlaying(playing: boolean) {
  if (Platform.OS !== 'android' || !Pip?.setPipMediaPlaying) return;
  try {
    Pip.setPipMediaPlaying(!!playing);
  } catch {}
}

export function setPipEnabled(enabled: boolean) {
  if (Platform.OS !== 'android' || !Pip?.setPipEnabled) return;
  try {
    Pip.setPipEnabled(!!enabled);
  } catch {}
}

export function setNetfacePipSuppressed(active: boolean) {
  if (Platform.OS !== 'android' || !Pip?.setNetfaceActive) return;
  try {
    Pip.setNetfaceActive(!!active);
  } catch {}
}

export interface IosPipController {
  enter: () => void;
  exit: () => void;
}

let iosPipController: IosPipController | null = null;

export function registerIosPipController(ctrl: IosPipController | null): () => void {
  iosPipController = ctrl;
  if (!ctrl) return () => {};
  return () => {
    if (iosPipController === ctrl) {
      iosPipController = null;
    }
  };
}

export function enterPipMode(): boolean {
  if (Platform.OS === 'ios') {
    if (!iosPipController) return false;
    try {
      iosPipController.enter();
      return true;
    } catch {
      return false;
    }
  }
  if (Platform.OS !== 'android' || !Pip?.enterPip) return false;
  try {
    Pip.enterPip();
    return true;
  } catch {
    return false;
  }
}

export function exitIosPipMode(): void {
  if (Platform.OS !== 'ios' || !iosPipController) return;
  try {
    iosPipController.exit();
  } catch {}
}

export function listenPipDenied(cb: (reason: string) => void): () => void {
  if (Platform.OS !== 'android') return () => {};
  const sub = DeviceEventEmitter.addListener('PipDenied', (e: any) => {
    try {
      cb(String(e?.reason || 'unknown'));
    } catch {}
  });
  return () => sub.remove();
}

export function listenPipToggle(cb: (payload: { playing?: boolean }) => void): () => void {
  if (Platform.OS !== 'android') return () => {};
  const sub = DeviceEventEmitter.addListener('PipToggleCmd', (e: any) => {
    try {
      cb(e && typeof e === 'object' ? e : {});
    } catch {}
  });
  return () => sub.remove();
}

export function setPipAspect(w: number | string, h: number | string) {
  if (Platform.OS !== 'android' || !Pip?.setAspectRatio) return;
  const nw = Number(w) || 0;
  const nh = Number(h) || 0;
  if (nw > 0 && nh > 0) {
    try {
      Pip.setAspectRatio(nw, nh);
    } catch {}
  }
}

export function setPipAspectLive(landscape: boolean) {
  if (landscape) setPipAspect(16, 9);
  else setPipAspect(9, 16);
}

export function dismissNativeSplash() {
  if (Platform.OS !== 'android' || !Pip?.dismissSplash) return;
  try {
    Pip.dismissSplash();
  } catch {}
}
