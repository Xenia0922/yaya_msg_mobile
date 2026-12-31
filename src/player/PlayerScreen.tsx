import React, { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  DeviceEventEmitter,
  findNodeHandle,
  Modal,
  Platform,
  StatusBar,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { usePlayerStore } from './store/playerStore';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { PlayerCore } from './core/PlayerCore';
import { PlayerChrome } from './chrome/PlayerChrome';
import { FullscreenManager } from './chrome/FullscreenManager';
import { PlayerScreenProps } from './types';
import { logInfo } from '../utils/runtimeLog';
import { setPipAspect, setPipAspectLive, setPipMediaPlaying, setPipPlaying } from '../utils/pip';
import { setRealtimePushActiveLive } from '../services/realtimePush';
import { setKeepScreenAwake } from '../native/LivePlayer';
import { isSharePageUrl, resolveSharePageUrl } from './resolve/sharePage';
import { computeRotatedMediaBox } from './utils/rotationLayout';

interface Props extends PlayerScreenProps {
  children?: ReactNode;

  persistent?: boolean;

  inline?: boolean;

  onVideoSize?: (_w: number, _h: number) => void;

  resumeAt?: number;

  onRetry?: () => void;

  barrageInput?: ReactNode;

  dockTopExtra?: number;

  topControlsSlot?: ReactNode;
}

export function PlayerScreen({
  source,
  meta,
  pocket,
  danmaku = { type: 'none' },
  features = {},
  extraActions = [],
  onClose,
  children,
  persistent: _persistent = false,
  inline = false,
  onVideoSize,
  resumeAt,
  onRetry,
  barrageInput,
  dockTopExtra = 0,
  topControlsSlot,
  chromeHidden = false,
  liveTransitionKey = 0,
  onTrimAbLoop,
  initialClipOpen = false,
}: Props) {
  const dbgState = usePlayerStore((s) => s.state);
  const autoRetryLeft = useRef(2);

  const onRetryRef = useRef(onRetry);
  onRetryRef.current = onRetry;
  useEffect(() => {
    autoRetryLeft.current = 2;
  }, [source.url]);
  useEffect(() => {
    if (dbgState !== 'error' || !onRetryRef.current) return;

    const st = usePlayerStore.getState();
    if (st.activeKernel === 'web' || st.errorMeta?.terminal) return;
    if (autoRetryLeft.current <= 0) return;
    autoRetryLeft.current -= 1;
    try {
      logInfo(
        `[player] error → auto re-resolve (fresh url), left=${autoRetryLeft.current}`,
        'player.screen',
      );
    } catch {}
    const t = setTimeout(() => {
      try {
        onRetryRef.current?.();
      } catch {}
    }, 900);
    return () => clearTimeout(t);
  }, [dbgState]);

  useEffect(() => {
    if (!onClose) return;
    const prev = usePlayerStore.getState().onClose;
    usePlayerStore.getState().setOnClose(onClose);
    return () => {
      if (usePlayerStore.getState().onClose === onClose) {
        usePlayerStore.getState().setOnClose(prev);
      }
    };
  }, [onClose]);
  const openedFor = useRef('');

  const openTokenAtOpen = useRef(0);
  const openingPending = useRef(false);
  const sourceUrl = source.url || '';
  const fullscreen = usePlayerStore((s) => s.fullscreen);
  const cleanScreen = usePlayerStore((s) => s.cleanScreen);
  const detectedLandscape = usePlayerStore((s) => s.detectedLandscape);
  const detectedAspect = usePlayerStore((s) => s.detectedAspect);
  const [inPip, setInPip] = useState(false);
  const inPipRef = useRef(false);
  inPipRef.current = inPip;
  const autoLandscapeRef = useRef('');
  const captureHostRef = useRef<View | null>(null);
  const getCaptureViewTag = useCallback(
    () => (captureHostRef.current ? findNodeHandle(captureHostRef.current) || 0 : 0),
    [],
  );
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('PipEnteredChanged', (entered: boolean) => {
      setInPip(!!entered);
    });
    return () => sub.remove();
  }, []);

  const rotateDeg = usePlayerStore((s) => s.rotateDeg);
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { reduceMotion } = useAccessibilityPrefs();
  useEffect(() => {
    const quarter = ((rotateDeg % 180) + 180) % 180 !== 0;
    if (detectedAspect && detectedAspect.w > 0 && detectedAspect.h > 0) {
      const w = quarter ? detectedAspect.h : detectedAspect.w;
      const h = quarter ? detectedAspect.w : detectedAspect.h;
      if (source.kind === 'live') {
        const effectiveLandscape = quarter ? !detectedLandscape : detectedLandscape;
        if (effectiveLandscape) setPipAspectLive(true);
        else setPipAspect(w, h);
      } else {
        setPipAspect(w, h);
      }
      return;
    }
    if (source.kind === 'live' && detectedLandscape) {
      setPipAspectLive(!quarter);
      return;
    }
    if (win.width > 0 && win.height > 0) {
      const baseLandscape = win.width > win.height;
      setPipAspectLive(quarter ? !baseLandscape : baseLandscape);
    }
  }, [detectedAspect, detectedLandscape, rotateDeg, source.kind, win.width, win.height]);

  useEffect(() => {
    if (!sourceUrl || !detectedLandscape) return;
    if (inline || source.kind === 'audio' || source.audioOnly || inPip) return;
    if (features.autoLandscape !== true) return;
    if (autoLandscapeRef.current === sourceUrl) return;
    autoLandscapeRef.current = sourceUrl;
    const st = usePlayerStore.getState();
    if (!st.fullscreen) st.setFullscreen(true);
  }, [
    sourceUrl,
    detectedLandscape,
    inline,
    source.kind,
    source.audioOnly,
    inPip,
    features.autoLandscape,
  ]);

  const vodPipActive =
    source.kind === 'vod' && Boolean(sourceUrl) && dbgState !== 'idle' && dbgState !== 'error';
  useEffect(() => {
    if (!vodPipActive) return;
    setPipPlaying(true, 'player-screen-vod');
    return () => setPipPlaying(false, 'player-screen-vod');
  }, [vodPipActive]);

  useEffect(() => {
    if (!sourceUrl || source.kind === 'audio' || source.audioOnly) return;
    if (dbgState === 'playing' || dbgState === 'paused') {
      setPipMediaPlaying(dbgState === 'playing');
    }
  }, [sourceUrl, source.kind, source.audioOnly, dbgState]);

  const activeLiveId =
    source.kind === 'live' ? String(pocket?.liveId || source.liveId || '').trim() : '';
  const lastTransition = useRef(liveTransitionKey);
  const pendingTransitionRef = useRef(false);
  useEffect(() => {
    pendingTransitionRef.current = false;
  }, [activeLiveId]);

  const flushLiveTransition = useCallback(() => {
    pendingTransitionRef.current = false;
    if (onRetryRef.current) onRetryRef.current();
    else usePlayerStore.getState().requestKernelRebuild();
  }, []);

  useEffect(() => {
    if (lastTransition.current === liveTransitionKey) return;
    lastTransition.current = liveTransitionKey;
    if (source.kind !== 'live') return;

    // PK 事件可能成批到达，等混流稳定后只刷新一次。同地址也要重建解码器。
    const timer = setTimeout(() => {
      const state = usePlayerStore.getState().state;
      if (
        state === 'paused' ||
        state === 'idle' ||
        inPipRef.current ||
        AppState.currentState !== 'active'
      ) {
        pendingTransitionRef.current = true;
        return;
      }
      flushLiveTransition();
    }, 1200);
    return () => clearTimeout(timer);
  }, [activeLiveId, flushLiveTransition, liveTransitionKey, source.kind]);

  useEffect(() => {
    if (source.kind !== 'live') return undefined;
    const tryFlush = (nextAppState?: string) => {
      if (!pendingTransitionRef.current) return;
      const state = usePlayerStore.getState().state;
      const appState = typeof nextAppState === 'string' ? nextAppState : AppState.currentState;
      if (state === 'paused' || state === 'idle' || inPipRef.current || appState !== 'active') {
        return;
      }
      flushLiveTransition();
    };
    tryFlush();
    const sub = AppState.addEventListener('change', tryFlush);
    return () => sub.remove();
  }, [dbgState, flushLiveTransition, inPip, source.kind]);

  const activeLiveMemberId = source.kind === 'live' ? String(pocket?.hostUserId || '').trim() : '';
  useEffect(() => {
    if (!sourceUrl || (!activeLiveId && !activeLiveMemberId)) return;
    setRealtimePushActiveLive(
      { liveId: activeLiveId, memberId: activeLiveMemberId },
      'player-screen',
    );
    return () => setRealtimePushActiveLive(null, 'player-screen');
  }, [sourceUrl, activeLiveId, activeLiveMemberId]);

  const isKeepAwakeActive =
    !inPip &&
    Boolean(sourceUrl) &&
    (dbgState === 'playing' || dbgState === 'loading' || (dbgState as string) === 'buffering');
  useEffect(() => {
    const syncAwake = (nextAppState?: string) => {
      const state = typeof nextAppState === 'string' ? nextAppState : AppState.currentState;
      setKeepScreenAwake(isKeepAwakeActive && state === 'active');
    };
    syncAwake();
    const sub = AppState.addEventListener('change', syncAwake);
    return () => {
      sub.remove();
      setKeepScreenAwake(false);
    };
  }, [isKeepAwakeActive]);

  const mirrorMode = usePlayerStore((s) => s.mirrorMode);
  const [stageLayout, setStageLayout] = useState({ width: 0, height: 0 });
  const stageW = stageLayout.width > 0 ? stageLayout.width : win.width;
  const stageH = stageLayout.height > 0 ? stageLayout.height : win.height;
  const rotatedBox = computeRotatedMediaBox(stageW, stageH, rotateDeg);
  const hasBelowVideoFeed = Boolean(pocket || barrageInput);
  const portraitLandscapeBox =
    !inline &&
    !fullscreen &&
    !inPip &&
    source.kind !== 'audio' &&
    !source.audioOnly &&
    detectedLandscape &&
    !rotatedBox.swapped &&
    stageW > 0 &&
    stageH > stageW
      ? (() => {
          const topOffset = Math.round(
            insets.top + (pocket ? 56 : 58) + Math.max(0, Number(dockTopExtra) || 0),
          );
          const aspect =
            detectedAspect && detectedAspect.w > 0 && detectedAspect.h > 0
              ? detectedAspect.h / detectedAspect.w
              : 9 / 16;
          const availH = Math.max(120, stageH - topOffset);
          const height = Math.max(120, Math.min(availH, Math.round(stageW * aspect)));
          if (hasBelowVideoFeed) {
            return { left: 0, top: topOffset, width: stageW, height };
          }
          const bottomReserve = Math.max(insets.bottom + 92, 108);
          const usableH = Math.max(height, stageH - topOffset - bottomReserve);
          const centeredTop = topOffset + Math.max(0, Math.round((usableH - height) / 2));
          return { left: 0, top: centeredTop, width: stageW, height };
        })()
      : null;
  const mediaTransform: any = [];
  if (mirrorMode === 'horizontal') mediaTransform.push({ scaleX: -1 });
  if (mirrorMode === 'vertical') mediaTransform.push({ scaleY: -1 });
  if (rotateDeg) mediaTransform.push({ rotate: `${rotateDeg}deg` });
  const mediaBoxStyle = rotatedBox.swapped
    ? {
        position: 'absolute' as const,
        width: rotatedBox.width,
        height: rotatedBox.height,
        left: rotatedBox.left,
        top: rotatedBox.top,
        transform: mediaTransform,
      }
    : portraitLandscapeBox
      ? {
          position: 'absolute' as const,
          left: portraitLandscapeBox.left,
          top: portraitLandscapeBox.top,
          width: portraitLandscapeBox.width,
          height: portraitLandscapeBox.height,
          transform: mediaTransform,
        }
      : [StyleSheet.absoluteFill, { transform: mediaTransform }];

  useEffect(() => {
    if (openedFor.current === sourceUrl) return;
    openedFor.current = sourceUrl;
    openingPending.current = true;
    let cancelled = false;
    (async () => {
      let openSource: typeof source = source;
      if (sourceUrl && isSharePageUrl(sourceUrl)) {
        const resolved = await resolveSharePageUrl(sourceUrl).catch(() => null);
        if (cancelled) return;
        if (resolved) {
          openSource = { ...source, url: resolved.url, urls: resolved.urls };
          try {
            logInfo(
              `[player] share page resolved before open: ${resolved.url.slice(0, 120)}`,
              'player.screen',
            );
          } catch {}
        } else {
          try {
            logInfo('[player] share page resolve failed', 'player.screen');
          } catch {}
        }
      }
      if (cancelled) return;

      const mp = useMiniPlayerStore.getState();
      if (mp && mp.visible) mp.close();
      usePlayerStore.getState().open(openSource, meta, danmaku);
      openTokenAtOpen.current = usePlayerStore.getState().openToken;
      openingPending.current = false;
      try {
        logInfo(`[player] PlayerScreen open kind=${openSource.kind}`, 'player.screen');
      } catch {}
    })();
    return () => {
      cancelled = true;
      openingPending.current = false;

      const st = usePlayerStore.getState();

      if (openTokenAtOpen.current > 0 && st.openToken === openTokenAtOpen.current) st.close();
      openedFor.current = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceUrl]);

  const storeOpenToken = usePlayerStore((s) => s.openToken);
  const storeSource = usePlayerStore((s) => s.source);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!sourceUrl || openedFor.current !== sourceUrl) return;
    if (openingPending.current || openTokenAtOpen.current <= 0) return;
    const live = usePlayerStore.getState();
    if ((live.openToken !== openTokenAtOpen.current || !live.source) && onCloseRef.current) {
      openedFor.current = '';
      onCloseRef.current();
    }
  }, [storeOpenToken, storeSource, sourceUrl]);

  const content = (
    <View style={[styles.container, inline && !fullscreen ? styles.inline : null]}>
      {!inline || fullscreen ? (
        <StatusBar
          barStyle="light-content"
          translucent
          backgroundColor="transparent"
          hidden={fullscreen && Platform.OS === 'ios'}
        />
      ) : null}
      <View
        ref={captureHostRef}
        collapsable={false}
        style={[StyleSheet.absoluteFill, styles.stageClip]}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (width > 0 && height > 0) {
            setStageLayout((prev) =>
              Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5
                ? prev
                : { width, height },
            );
          }
        }}
      >
        <View style={mediaBoxStyle}>
          <PlayerCore onVideoSize={onVideoSize} resumeAt={resumeAt} />
        </View>
      </View>
      <View
        nativeID="yaya.pip.overlay"
        collapsable={false}
        pointerEvents="box-none"
        style={StyleSheet.absoluteFill}
      >
        {!cleanScreen && children}
        {!chromeHidden && (
          <PlayerChrome
            pocket={pocket}
            features={features}
            extraActions={extraActions}
            onClose={onClose}
            inline={inline}
            onRetry={onRetry}
            barrageInput={barrageInput}
            getCaptureViewTag={getCaptureViewTag}
            onTrimAbLoop={onTrimAbLoop}
            initialClipOpen={initialClipOpen}
            dockedVideoBottom={
              portraitLandscapeBox
                ? portraitLandscapeBox.top + portraitLandscapeBox.height
                : undefined
            }
            topControlsSlot={topControlsSlot}
          />
        )}
      </View>
    </View>
  );

  return (
    <>
      <FullscreenManager />
      {inline && fullscreen && !inPip ? (
        <Modal
          visible
          animationType={reduceMotion ? 'none' : 'fade'}
          statusBarTranslucent
          navigationBarTranslucent
          supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
          onRequestClose={() => usePlayerStore.getState().setFullscreen(false)}
        >
          <View style={styles.container}>{content}</View>
        </Modal>
      ) : (
        content
      )}
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  stageClip: { overflow: 'hidden' },
  inline: { backgroundColor: 'transparent' },
});

export default PlayerScreen;
