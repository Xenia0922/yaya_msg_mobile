import { Platform } from 'react-native';
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PlayerSource, PlayerMeta, DanmakuSource } from '../types';
import { isRtmpUrl } from '../resolve/streamResolver';
import type { VodDiagnosis } from '../resolve/vodRecovery';

import {
  claimAudioFocus,
  registerAudioHandler,
  releaseAudioFocus,
} from '../../services/audioFocus';
import { clampVodPlaybackRate } from '../../services/settings';
import { useSettingsStore } from '../../store';

export type PlaybackState = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

interface PlayerState {
  source: PlayerSource | null;
  meta: PlayerMeta;
  danmaku: DanmakuSource;

  candidateUrls: string[];
  candidateIndex: number;

  state: PlaybackState;
  position: number;
  duration: number;
  error: string;
  errorMeta: VodDiagnosis | null;

  controlsVisible: boolean;
  cleanScreen: boolean;
  fullscreen: boolean;
  useWebKernel: boolean;

  forceWebOnce: boolean;

  activeKernel: 'native' | 'exo' | 'web';

  qualityQn: number | null;

  rate: number;

  rotateDeg: number;

  mirrorMode: 'none' | 'horizontal' | 'vertical';

  detectedLandscape: boolean;
  detectedAspect: { w: number; h: number } | null;
  firstFrameUrl: string;

  seekTarget: number;

  seekNonce: number;

  openToken: number;

  stickyTarget: number;
  stickyFrom: number;
  stickyUntil: number;

  rebuildNonce: number;

  danmakuOn: boolean;
  hideEnter: boolean;
  hideEffects: boolean;
  showPkScores: boolean;
  togglePkScores: () => void;
  abLoopStart: number | null;
  abLoopEnd: number | null;
  clipPreview: Pick<PlayerState, 'position' | 'state' | 'abLoopStart' | 'abLoopEnd'> | null;
  beginClipPreview: () => void;
  endClipPreview: (openToken: number) => void;

  open: (source: PlayerSource, meta?: PlayerMeta, danmaku?: DanmakuSource) => void;
  close: () => void;
  setState: (state: PlaybackState) => void;
  setPosition: (p: number) => void;
  setDuration: (d: number) => void;
  setError: (e: string, meta?: VodDiagnosis | null) => void;
  clearError: () => void;
  applyRecoveredSource: (patch: { url: string; headers?: Record<string, string> }) => void;
  toggleControls: (visible?: boolean) => void;
  setCleanScreen: (value: boolean) => void;
  setFullscreen: (v: boolean) => void;
  setUseWebKernel: (v: boolean) => void;
  setForceWebOnce: (v: boolean) => void;
  setActiveKernel: (k: PlayerState['activeKernel']) => void;
  setQualityQn: (qn: number | null) => void;
  setRate: (r: number) => void;
  setRotateDeg: (deg: number) => void;
  setMirrorMode: (m: 'none' | 'horizontal' | 'vertical') => void;
  setVideoMeta: (aspect: { w: number; h: number } | null, isLandscape: boolean) => void;
  markFirstFrame: (url: string) => void;
  setSeekTarget: (t: number) => void;

  clearSeekTarget: () => void;

  markSeekIssued: (target: number) => void;

  requestKernelRebuild: () => void;
  toggleDanmaku: () => void;
  toggleEnter: () => void;
  toggleEffects: () => void;
  setAbLoopStart: (t: number | null) => void;
  setAbLoopEnd: (t: number | null) => void;
  clearAbLoop: () => void;

  nextCandidate: () => boolean;

  onClose: (() => void) | null;
  setOnClose: (fn: (() => void) | null) => void;
}

export function kernelForSource(source: PlayerSource): 'exo' | 'native' {
  if (Platform.OS !== 'android') return 'native';
  const u = String((source && source.url) || '').toLowerCase();
  if (source?.needsNativeExo) return 'exo';
  if (isRtmpUrl(u)) return 'exo';
  if (u.includes('.flv')) return 'exo';
  return 'native';
}

function pendingSeek(s: PlayerState, seekTarget: number) {
  return {
    seekTarget,
    seekNonce: s.seekNonce + 1,
    stickyFrom: s.position,
    stickyTarget: seekTarget,
    stickyUntil: Date.now() + 1500,
  };
}

export const usePlayerStore = create<PlayerState>((set) => ({
  onClose: null,
  setOnClose: (fn) => set({ onClose: fn }),
  source: null,
  meta: { title: '' },
  danmaku: { type: 'none' },
  candidateUrls: [],
  candidateIndex: 0,
  state: 'idle',
  position: 0,
  duration: 0,
  error: '',
  errorMeta: null,
  controlsVisible: true,
  cleanScreen: false,
  fullscreen: false,
  useWebKernel: false,
  forceWebOnce: false,
  activeKernel: 'native',
  qualityQn: null,
  rate: 1,
  rotateDeg: 0,
  mirrorMode: 'none' as const,
  detectedLandscape: false,
  detectedAspect: null,
  firstFrameUrl: '',
  seekTarget: 0,
  seekNonce: 0,
  openToken: 0,
  stickyTarget: 0,
  stickyFrom: 0,
  stickyUntil: 0,
  rebuildNonce: 0,
  danmakuOn: true,
  hideEnter: false,
  hideEffects: false,
  showPkScores: false,
  abLoopStart: null,
  abLoopEnd: null,
  clipPreview: null,

  open: (source, meta = { title: '' }, danmaku = { type: 'none' }) => {
    try {
      claimAudioFocus('video');
    } catch {}
    return set((s) => {
      const urls = (source.urls && source.urls.length ? source.urls : [source.url]).filter(Boolean);
      const initialRate =
        source.kind === 'vod'
          ? clampVodPlaybackRate(useSettingsStore.getState().settings.yaya_vod_playback_rate)
          : 1;
      return {
        source,
        meta,
        danmaku,
        state: source.url ? 'loading' : 'idle',
        position: 0,
        duration: 0,
        error: '',
        errorMeta: null,
        controlsVisible: true,
        cleanScreen: false,
        fullscreen: false,
        useWebKernel: false,
        forceWebOnce: false,
        activeKernel: kernelForSource(source),
        qualityQn: null,
        rate: initialRate,
        rotateDeg: 0,
        mirrorMode: 'none' as const,
        detectedLandscape: false,
        detectedAspect: null,
        firstFrameUrl: '',
        seekTarget: 0,
        stickyUntil: 0,
        danmakuOn: true,
        abLoopStart: null,
        abLoopEnd: null,
        clipPreview: null,
        openToken: s.openToken + 1,
        candidateUrls: urls,
        candidateIndex: 0,
        ...(urls[0] && urls[0] !== source.url ? { source: { ...source, url: urls[0] } } : {}),
      };
    });
  },

  close: () => {
    try {
      releaseAudioFocus('video');
    } catch {}
    set({
      source: null,
      meta: { title: '' },
      danmaku: { type: 'none' },
      state: 'idle',
      seekTarget: 0,
      stickyUntil: 0,
      position: 0,
      duration: 0,
      error: '',
      errorMeta: null,
      cleanScreen: false,
      fullscreen: false,
      detectedLandscape: false,
      detectedAspect: null,
      firstFrameUrl: '',
      abLoopStart: null,
      abLoopEnd: null,
      clipPreview: null,
    });
  },

  setState: (state) => set({ state }),
  setPosition: (position) =>
    set((s) => {
      if (s.stickyUntil > Date.now()) {
        const dNow = Math.abs(position - s.stickyTarget);
        const dFrom = Math.abs(s.stickyFrom - s.stickyTarget) + 0.3;
        if (dNow > dFrom) return {};
      }
      return { position };
    }),
  setDuration: (duration) => set({ duration }),
  setError: (error, errorMeta = null) => set({ error, errorMeta, state: 'error' }),
  clearError: () => set({ error: '', errorMeta: null, state: 'loading' }),
  applyRecoveredSource: (patch) =>
    set((s) => {
      if (!s.source) return {};
      const nextSource: PlayerSource = {
        ...s.source,
        url: patch.url,
        ...(patch.headers !== undefined ? { headers: patch.headers } : {}),
      };
      return {
        source: nextSource,
        state: 'loading',
        error: '',
        errorMeta: null,
        activeKernel: kernelForSource(nextSource),
      };
    }),
  toggleControls: (visible) =>
    set((s) => ({ controlsVisible: visible === undefined ? !s.controlsVisible : visible })),
  setCleanScreen: (cleanScreen) => set({ cleanScreen }),
  setFullscreen: (fullscreen) => set({ fullscreen }),
  setUseWebKernel: (useWebKernel) => set({ useWebKernel }),
  setForceWebOnce: (forceWebOnce) => set({ forceWebOnce }),
  setActiveKernel: (activeKernel) => set({ activeKernel }),
  setQualityQn: (qualityQn) => set({ qualityQn }),
  setRate: (rate) => set({ rate }),
  setRotateDeg: (rotateDeg) => set({ rotateDeg: ((rotateDeg % 360) + 360) % 360 }),
  setMirrorMode: (mirrorMode) => set({ mirrorMode }),
  setVideoMeta: (detectedAspect, detectedLandscape) => set({ detectedAspect, detectedLandscape }),
  markFirstFrame: (url) =>
    set((s) => (!url || s.firstFrameUrl === url ? s : { firstFrameUrl: url })),

  setSeekTarget: (seekTarget) => set((s) => pendingSeek(s, seekTarget)),

  clearSeekTarget: () => set({ seekTarget: 0 }),
  markSeekIssued: (target) =>
    set((s) => ({
      position: target,
      seekTarget: 0,
      stickyTarget: target,
      stickyFrom: s.position,
      stickyUntil: Date.now() + 1500,
    })),
  requestKernelRebuild: () =>
    set((s) => ({
      error: '',
      errorMeta: null,
      state: 'loading',
      rebuildNonce: s.rebuildNonce + 1,
    })),
  toggleDanmaku: () => set((s) => ({ danmakuOn: !s.danmakuOn })),
  toggleEnter: () =>
    set((s) => {
      const hideEnter = !s.hideEnter;
      persistPrefs(hideEnter, s.hideEffects, s.showPkScores);
      return { hideEnter };
    }),
  togglePkScores: () =>
    set((s) => {
      const showPkScores = !s.showPkScores;
      persistPrefs(s.hideEnter, s.hideEffects, showPkScores);
      return { showPkScores };
    }),
  toggleEffects: () =>
    set((s) => {
      const hideEffects = !s.hideEffects;
      persistPrefs(s.hideEnter, hideEffects, s.showPkScores);
      return { hideEffects };
    }),
  beginClipPreview: () =>
    set((s) => {
      if (s.clipPreview || s.source?.kind !== 'vod') return s;
      const { position, state, abLoopStart, abLoopEnd } = s;
      return { clipPreview: { position, state, abLoopStart, abLoopEnd } };
    }),
  endClipPreview: (openToken) =>
    set((s) => {
      const saved = s.clipPreview;
      if (!saved || s.openToken !== openToken) return s;
      return {
        clipPreview: null,
        abLoopStart: saved.abLoopStart,
        abLoopEnd: saved.abLoopEnd,
        state: saved.state === 'paused' && s.state === 'playing' ? 'paused' : s.state,
        position: saved.position,
        ...pendingSeek(s, saved.position),
      };
    }),
  setAbLoopStart: (abLoopStart) => set({ abLoopStart }),
  setAbLoopEnd: (abLoopEnd) => set({ abLoopEnd }),
  clearAbLoop: () => set({ abLoopStart: null, abLoopEnd: null }),
  nextCandidate: () => {
    let switched = false;
    set((s) => {
      if (!s.source || s.candidateIndex + 1 >= s.candidateUrls.length) return {};
      const nextIdx = s.candidateIndex + 1;
      const nextSource: PlayerSource = { ...s.source, url: s.candidateUrls[nextIdx] };
      switched = true;
      return {
        candidateIndex: nextIdx,
        source: nextSource,
        activeKernel: kernelForSource(nextSource),
        state: 'loading',
        error: '',
        errorMeta: null,
        position: 0,
        duration: 0,
      };
    });
    return switched;
  },
}));

const PREFS_KEY = 'yaya_player_prefs_v1';
let prefsHydrated = false;

function persistPrefs(hideEnter: boolean, hideEffects: boolean, showPkScores: boolean) {
  AsyncStorage.setItem(PREFS_KEY, JSON.stringify({ hideEnter, hideEffects, showPkScores })).catch(
    () => {},
  );
}

export async function loadPlayerPrefs() {
  if (prefsHydrated) return;
  prefsHydrated = true;
  try {
    const raw = await AsyncStorage.getItem(PREFS_KEY);
    if (!raw) return;
    const p = JSON.parse(raw);
    usePlayerStore.setState({
      ...(typeof p?.hideEnter === 'boolean' ? { hideEnter: p.hideEnter } : null),
      showPkScores: p?.showPkScores === true,
      ...(typeof p?.hideEffects === 'boolean' ? { hideEffects: p.hideEffects } : null),
    });
  } catch {}
}

export default usePlayerStore;

try {
  registerAudioHandler('video', (nextOwner) => {
    const st = usePlayerStore.getState();
    if (!st.source || st.state === 'idle') return;
    if (nextOwner === 'voice') st.setState('paused');
    else st.close();
  });
} catch {}
