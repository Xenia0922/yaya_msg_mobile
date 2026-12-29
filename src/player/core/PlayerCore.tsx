import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { usePlayerStore } from '../store/playerStore';
import { loopRestartAt } from '../../utils/mediaTrim';
import { logInfo, logWarn } from '../../utils/runtimeLog';
import { NativeKernel, NativeKernelHandle } from './NativeKernel';
import { ExoKernel } from './ExoKernel';
import { WebKernel, WebKernelHandle } from './WebKernel';
import { kernelForSource } from '../store/playerStore';
import { isRtmpUrl } from '../resolve/streamResolver';
import { classifyVodError, probeVodRecovery } from '../resolve/vodRecovery';
import { claimAudioFocus } from '../../services/audioFocus';

export function PlayerCore({
  onVideoSize,
  resumeAt: externalResumeAt,
}: {
  onVideoSize?: (w: number, h: number) => void;
  resumeAt?: number;
}) {
  const source = usePlayerStore((s) => s.source);
  const state = usePlayerStore((s) => s.state);
  const activeKernel = usePlayerStore((s) => s.activeKernel);
  const useWebKernel = usePlayerStore((s) => s.useWebKernel);
  const openToken = usePlayerStore((s) => s.openToken);
  const nativeRef = useRef<NativeKernelHandle>(null);
  const webRef = useRef<WebKernelHandle>(null);

  const lastLogged = useRef('');

  const webFallbackDone = useRef(false);
  const sourceChangedRef = useRef('');
  const mountedRef = useRef(true);
  const vodRecoveryAttemptedRef = useRef<Set<string>>(new Set());
  const vodRecoveryHopsRef = useRef(0);

  const [retryNonce, setRetryNonce] = useState(0);
  const liveRetry = useRef<{ count: number; timer: ReturnType<typeof setTimeout> | null }>({
    count: 0,
    timer: null,
  });

  const setState = usePlayerStore((s) => s.setState);
  const setPosition = usePlayerStore((s) => s.setPosition);
  const setDuration = usePlayerStore((s) => s.setDuration);
  const setError = usePlayerStore((s) => s.setError);
  const setActiveKernel = usePlayerStore((s) => s.setActiveKernel);
  const setUseWebKernel = usePlayerStore((s) => s.setUseWebKernel);

  const loopResumeRef = useRef<{ pending: boolean; openToken: number }>({
    pending: false,
    openToken: 0,
  });
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const rebuildNonce = usePlayerStore((s) => s.rebuildNonce);

  useEffect(() => {
    if (!rebuildNonce) return;
    vodRecoveryAttemptedRef.current.clear();
    vodRecoveryHopsRef.current = 0;
    usePlayerStore.getState().clearError();
    setRetryNonce((n) => n + 1);
    const current = usePlayerStore.getState();
    if (
      current.source?.kind !== 'live' ||
      current.source?.audioOnly ||
      current.useWebKernel ||
      current.state !== 'loading'
    ) {
      return;
    }
    // 同地址切流后如果始终没有首帧，仅补一次重连（跳过纯音频与慢握手，已恢复或已切台时取消）。
    let fired = false;
    const timer = setTimeout(() => {
      if (fired) return;
      const latest = usePlayerStore.getState();
      if (
        latest.openToken !== current.openToken ||
        latest.source?.url !== current.source?.url ||
        latest.source?.audioOnly ||
        latest.useWebKernel ||
        latest.state !== 'loading' ||
        liveRetry.current.timer
      ) {
        return;
      }
      fired = true;
      setRetryNonce((n) => n + 1);
    }, 10_000);
    const unsubscribe = usePlayerStore.subscribe((next) => {
      if (
        next.state !== 'loading' ||
        next.openToken !== current.openToken ||
        next.source?.url !== current.source?.url ||
        next.useWebKernel ||
        Boolean(next.source?.audioOnly)
      ) {
        clearTimeout(timer);
        unsubscribe();
      }
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [rebuildNonce]);

  useEffect(() => {
    vodRecoveryAttemptedRef.current.clear();
    vodRecoveryHopsRef.current = 0;
    loopResumeRef.current = { pending: false, openToken };
  }, [openToken]);

  useEffect(() => {
    if (!seekNonce) return;
    const current = usePlayerStore.getState();
    if (current.openToken !== openToken || current.seekNonce !== seekNonce) return;
    const seekTarget = current.seekTarget;
    const resume =
      loopResumeRef.current.pending &&
      loopResumeRef.current.openToken === openToken &&
      current.state === 'playing';
    loopResumeRef.current = { pending: false, openToken };
    const su = String(source?.url || '').toLowerCase();
    const liveShape = source?.kind === 'live' || isRtmpUrl(su) || su.includes('.flv');
    if (liveShape) {
      usePlayerStore.getState().clearSeekTarget();
      return;
    }

    const sd = usePlayerStore.getState().duration;
    if (!Number.isFinite(sd) || sd <= 0) {
      usePlayerStore.getState().clearSeekTarget();
      return;
    }

    const target = Math.max(0, Math.min(sd - 0.3, seekTarget));
    usePlayerStore.getState().markSeekIssued(target);
    if (!useWebKernel && activeKernel === 'native' && nativeRef.current) {
      try {
        nativeRef.current.seek(target);
        if (resume) nativeRef.current.resume();
      } catch (err) {
        logWarn(`[PlayerCore] native seek err ${String(err)}`, 'player.core');
      }
    } else if (useWebKernel && webRef.current) {
      try {
        webRef.current.seek(target);
        if (resume) webRef.current.setPaused(false);
      } catch (err) {
        logWarn(`[PlayerCore] web seek err ${String(err)}`, 'player.core');
      }
    }
  }, [openToken, seekNonce, useWebKernel, activeKernel, source?.kind, source?.url]);

  const rate = usePlayerStore((s) => s.rate);
  useEffect(() => {
    if (useWebKernel && webRef.current && rate > 0) {
      webRef.current.setRate(rate);
    }
  }, [rate, useWebKernel, source?.url]);

  const kernelForState = useWebKernel ? 'web' : activeKernel;
  const webPauseRef = useRef<boolean | null>(null);

  useEffect(() => {
    webPauseRef.current = null;
  }, [kernelForState, source?.url]);
  useEffect(() => {
    if (kernelForState !== 'web' || !source?.url || !webRef.current) return;
    if (state !== 'playing' && state !== 'paused') return;
    const wantPaused = state === 'paused';
    if (webPauseRef.current === wantPaused) return;
    webPauseRef.current = wantPaused;
    try {
      webRef.current.setPaused(wantPaused);
    } catch (err) {
      logWarn(`[PlayerCore] web pause err ${String(err)}`, 'player.core');
    }
  }, [state, kernelForState, source?.url]);

  const handleLoad = useCallback(
    (duration: number, naturalSize?: { width: number; height: number }) => {
      const st = usePlayerStore.getState();
      if (st.openToken !== openToken || st.source?.url !== source?.url) return;
      setDuration(duration);
      if (st.state === 'loading') {
        setState('playing');
      }
      if (naturalSize && naturalSize.width > 0 && naturalSize.height > 0) {
        st.setVideoMeta(
          { w: naturalSize.width, h: naturalSize.height },
          naturalSize.width > naturalSize.height,
        );
        onVideoSize?.(naturalSize.width, naturalSize.height);
      }
    },
    [openToken, source?.url, setDuration, setState, onVideoSize],
  );

  const abSeekAtRef = useRef(0);
  const lastPosEmitAtRef = useRef(0);
  const lastPosEmitValRef = useRef(-1);
  const forceNextPosEmitRef = useRef(true);

  useEffect(() => {
    abSeekAtRef.current = 0;
    lastPosEmitAtRef.current = 0;
    lastPosEmitValRef.current = -1;
    forceNextPosEmitRef.current = true;
  }, [openToken, source?.url]);

  useEffect(() => {
    if (!seekNonce) return;
    lastPosEmitAtRef.current = 0;
    forceNextPosEmitRef.current = true;
  }, [seekNonce]);

  const handleProgress = useCallback(
    (t: number) => {
      const st = usePlayerStore.getState();
      if (st.openToken !== openToken || st.source?.url !== source?.url) return;
      const restart = loopRestartAt(st.abLoopStart, st.abLoopEnd, t, st.duration);
      if (st.source?.kind === 'vod' && st.state === 'playing' && restart != null) {
        const now = Date.now();
        if (now - abSeekAtRef.current > 400) {
          abSeekAtRef.current = now;
          forceNextPosEmitRef.current = true;
          st.setSeekTarget(restart);
          return;
        }
      }
      const isFirstFrame = t > 0.05 && !!source?.url && st.firstFrameUrl !== source.url;
      if (isFirstFrame && source?.url) {
        st.markFirstFrame(source.url);
      }
      if (state !== 'paused' || forceNextPosEmitRef.current) {
        const now = Date.now();
        const jumpedBackOrLarge =
          lastPosEmitValRef.current < 0 ||
          t < lastPosEmitValRef.current ||
          Math.abs(t - lastPosEmitValRef.current) >= 1;
        const shouldEmit =
          forceNextPosEmitRef.current ||
          isFirstFrame ||
          st.stickyUntil > now ||
          jumpedBackOrLarge ||
          (now - lastPosEmitAtRef.current >= 250 &&
            Math.abs(t - lastPosEmitValRef.current) >= 0.25);
        if (shouldEmit) {
          forceNextPosEmitRef.current = false;
          lastPosEmitAtRef.current = now;
          lastPosEmitValRef.current = t;
          setPosition(t);
        }
      }
    },
    [openToken, state, setPosition, source?.url],
  );

  const switchToWeb = useCallback(() => {
    setUseWebKernel(true);
    setError('');
    setState('playing');
  }, [setUseWebKernel, setError, setState]);

  const kernelError = useCallback(
    (msg: string) => {
      const stNow = usePlayerStore.getState();
      if (stNow.openToken !== openToken || stNow.source?.url !== source?.url) return;
      try {
        logWarn(`[player] kernel fail ${msg}`, 'player.kernelError');
      } catch {}

      if (source?.kind === 'audio' && !webFallbackDone.current && !useWebKernel) {
        webFallbackDone.current = true;
        try {
          logWarn('[player] audio native failed → fallback web kernel', 'player.kernelError');
        } catch {}
        setError('');
        setState('loading');
        setUseWebKernel(true);
        return;
      }

      const switched = stNow.nextCandidate();
      if (switched) return;

      const uNow = String(source?.url || '').toLowerCase();
      const isLive = source?.kind === 'live' || isRtmpUrl(uNow) || uNow.includes('.flv');
      if (Platform.OS === 'ios' && !useWebKernel && (isRtmpUrl(uNow) || uNow.includes('.flv'))) {
        setError('iOS 暂不支持直接播放该 RTMP/FLV 协议流', {
          code: 'GENERIC',
          title: '播放协议不支持',
          detail: 'iOS 端仅支持 HLS (.m3u8) 直播流',
          terminal: true,
          allowWebFallback: false,
        });
        return;
      }
      if (isLive && liveRetry.current.count < 3) {
        liveRetry.current.count += 1;
        const n = liveRetry.current.count;
        const delay = 1500 * Math.pow(2, n - 1);
        try {
          logWarn(`[player] live reconnect ${n}/3 in ${delay}ms`, 'player.reconnect');
        } catch {}
        setError('');
        setState('loading');
        if (liveRetry.current.timer) clearTimeout(liveRetry.current.timer);
        const capturedToken = openToken;
        const capturedUrl = source?.url;
        liveRetry.current.timer = setTimeout(() => {
          liveRetry.current.timer = null;
          const latest = usePlayerStore.getState();
          if (
            !mountedRef.current ||
            latest.openToken !== capturedToken ||
            latest.source?.url !== capturedUrl
          ) {
            return;
          }
          setRetryNonce((v) => v + 1);
        }, delay);
        return;
      }
      if (!isLive && !useWebKernel && source?.url && /^https?:\/\//i.test(source.url)) {
        const attemptKey = `${openToken}|${source.url}|${JSON.stringify(source.headers || {})}`;
        if (!vodRecoveryAttemptedRef.current.has(attemptKey) && vodRecoveryHopsRef.current < 2) {
          vodRecoveryAttemptedRef.current.add(attemptKey);
          vodRecoveryHopsRef.current += 1;
          const capturedToken = openToken;
          const currentUrl = source.url;
          const currentHeaders = source.headers;
          usePlayerStore.getState().clearError();

          void (async () => {
            try {
              const outcome = await probeVodRecovery({
                url: currentUrl,
                headers: currentHeaders,
                errorDetail: msg,
              });
              const latestAfterProbe = usePlayerStore.getState();
              if (
                !mountedRef.current ||
                latestAfterProbe.openToken !== capturedToken ||
                latestAfterProbe.source?.url !== currentUrl
              ) {
                return;
              }
              if (outcome.action === 'switch_url') {
                try {
                  logWarn(
                    `[player] vod recovery switch_url (${outcome.reason}) -> ${outcome.url.slice(0, 90)}`,
                    'player.vodRecovery',
                  );
                } catch {}
                latestAfterProbe.applyRecoveredSource({
                  url: outcome.url,
                  headers: outcome.headers,
                });
                setRetryNonce((n) => n + 1);
                return;
              }
              if (outcome.action === 'healed_m3u8') {
                if (Platform.OS === 'ios') {
                  setError(msg, classifyVodError(msg, currentUrl));
                  return;
                }
                const healedUri = `${FileSystem.cacheDirectory || ''}vod_healed_${capturedToken}_${Date.now()}.m3u8`;
                await FileSystem.writeAsStringAsync(healedUri, outcome.manifestText, {
                  encoding: FileSystem.EncodingType.UTF8,
                });
                const latestAfterWrite = usePlayerStore.getState();
                if (
                  !mountedRef.current ||
                  latestAfterWrite.openToken !== capturedToken ||
                  latestAfterWrite.source?.url !== currentUrl
                ) {
                  return;
                }
                try {
                  logWarn(
                    `[player] vod recovery healed_m3u8 (${outcome.reason})`,
                    'player.vodRecovery',
                  );
                } catch {}
                latestAfterWrite.applyRecoveredSource({
                  url: healedUri,
                  headers: outcome.headers,
                });
                setRetryNonce((n) => n + 1);
                return;
              }
              setError(outcome.diagnosis.detail || msg, outcome.diagnosis);
            } catch {
              const latestOnErr = usePlayerStore.getState();
              if (
                mountedRef.current &&
                latestOnErr.openToken === capturedToken &&
                latestOnErr.source?.url === currentUrl
              ) {
                setError(msg, classifyVodError(msg, currentUrl));
              }
            }
          })();
          return;
        }
      }
      setError(msg, classifyVodError(msg, source?.url || ''));
    },
    [
      openToken,
      setError,
      setState,
      setUseWebKernel,
      source?.headers,
      source?.kind,
      source?.url,
      useWebKernel,
    ],
  );

  const prevStateRef = useRef(state);
  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;
    if (prev !== state && (state === 'paused' || prev === 'paused')) {
      forceNextPosEmitRef.current = true;
    }
    if (state === 'playing') {
      liveRetry.current.count = 0;
      if (prev === 'paused' || prev === 'error') {
        claimAudioFocus('video');
      }
    }
  }, [state]);
  useEffect(() => {
    liveRetry.current.count = 0;
    if (liveRetry.current.timer) {
      clearTimeout(liveRetry.current.timer);
      liveRetry.current.timer = null;
    }
  }, [openToken, source?.url, rebuildNonce]);

  useEffect(() => {
    const url = source?.url || '';
    if (sourceChangedRef.current === url) return;
    sourceChangedRef.current = url;
    webFallbackDone.current = false;
  }, [source?.url]);
  useEffect(() => {
    mountedRef.current = true;
    const retryState = liveRetry.current;
    return () => {
      mountedRef.current = false;
      if (retryState.timer) clearTimeout(retryState.timer);
    };
  }, []);

  const kernel = useWebKernel ? 'web' : activeKernel;
  const resumeSnapshotRef = useRef<{ key: string; web: number; native: number }>({
    key: '',
    web: 0,
    native: 0,
  });
  const resumeKey = `${kernel}|${source?.url || ''}|${retryNonce}|${externalResumeAt ?? ''}`;
  if (resumeSnapshotRef.current.key !== resumeKey) {
    const p = usePlayerStore.getState().position;
    const pos = p > 1 ? p : 0;
    const native =
      retryNonce > 0 && pos > 1
        ? pos
        : externalResumeAt && externalResumeAt > 1
          ? externalResumeAt
          : pos;
    resumeSnapshotRef.current = {
      key: resumeKey,
      web: pos,
      native,
    };
  }
  const webResumeAt = resumeSnapshotRef.current.web;
  const nativeResumeAt = resumeSnapshotRef.current.native;

  const handleEnded = useCallback(() => {
    const st = usePlayerStore.getState();
    if (st.openToken !== openToken || st.source?.url !== source?.url) return;
    const restart = loopRestartAt(st.abLoopStart, st.abLoopEnd, st.duration, st.duration);
    if (st.source?.kind === 'vod' && st.state === 'playing' && restart != null) {
      loopResumeRef.current = { pending: true, openToken };
      st.setSeekTarget(restart);
      return;
    }
    setState('paused');
  }, [openToken, setState, source?.url]);
  const handlePlaybackPause = useCallback(() => {
    const st = usePlayerStore.getState();
    if (st.openToken !== openToken || st.source?.url !== source?.url) return;
    if (st.state === 'playing') setState('paused');
  }, [openToken, source?.url, setState]);
  const handleNativeFirstFrame = useCallback(() => {
    const st = usePlayerStore.getState();
    if (st.openToken !== openToken || st.source?.url !== source?.url) return;
    const url = st.source?.url;
    if (url) st.markFirstFrame(url);
    if (st.state === 'loading') setState('playing');
  }, [openToken, source?.url, setState]);
  const handleWebFirstFrame = useCallback(() => {
    const st = usePlayerStore.getState();
    if (st.openToken !== openToken || st.source?.url !== source?.url) return;
    const url = st.source?.url;
    if (url) st.markFirstFrame(url);
    if (st.state === 'loading') setState('playing');
    if (st.rate > 0) webRef.current?.setRate(st.rate);
  }, [openToken, source?.url, setState]);
  const handleBufferChange = useCallback((buffering: boolean) => {
    try {
      logInfo(`[vod] buffer ${buffering ? 'start' : 'end'}`, 'player.native');
    } catch {}
    if (buffering) usePlayerStore.getState().toggleControls(true);
  }, []);
  const handleNativeError = useCallback(
    (detail: string) => kernelError(`原生播放器失败：${detail}`),
    [kernelError],
  );
  const handleWebError = useCallback(
    (msg: string) => {
      const st0 = usePlayerStore.getState();
      if (st0.forceWebOnce && !webFallbackDone.current) {
        webFallbackDone.current = true;
        st0.setForceWebOnce(false);
        st0.setUseWebKernel(false);
        return;
      }
      kernelError(msg);
    },
    [kernelError],
  );
  const handleExoError = useCallback(
    (msg: string) => {
      kernelError(msg);
      const st = usePlayerStore.getState();
      const curSource = st.source;
      const uWeb = String(curSource?.url || '').toLowerCase();
      const webable =
        !curSource?.audioOnly &&
        /^https?:/i.test(uWeb) &&
        !isRtmpUrl(uWeb) &&
        !uWeb.includes('.flv');
      if (webable && st.state === 'error' && st.errorMeta?.allowWebFallback !== false) {
        switchToWeb();
      }
    },
    [kernelError, switchToWeb],
  );

  useEffect(() => {
    if (useWebKernel) {
      if (usePlayerStore.getState().activeKernel !== 'web') setActiveKernel('web');
    } else if (source && usePlayerStore.getState().activeKernel === 'web') {
      setActiveKernel(kernelForSource(source));
    }
  }, [useWebKernel, source, setActiveKernel]);

  if (!source || !source.url) return null;

  const paused = state === 'paused' || state === 'error' || state === 'idle';

  if (lastLogged.current !== `${kernel}|${source.url}`) {
    lastLogged.current = `${kernel}|${source.url}`;
    try {
      logInfo(`[player] open kernel=${kernel} state=${state} kind=${source.kind}`, 'player.core');
    } catch {}
  }

  if (kernel === 'web') {
    return (
      <WebKernel
        key={`web-${source.url}-${retryNonce}`}
        ref={webRef}
        source={source}
        resumeAt={webResumeAt}
        onProgress={handleProgress}
        onEnded={handleEnded}
        onFirstFrame={handleWebFirstFrame}
        onVideoSize={onVideoSize}
        onError={handleWebError}
      />
    );
  }
  if (kernel === 'exo') {
    return (
      <ExoKernel
        key={`exo-${source.url}-${retryNonce}`}
        source={source}
        onVideoSize={onVideoSize}
        onError={handleExoError}
      />
    );
  }
  return (
    <NativeKernel
      key={`native-${source.url}-${retryNonce}`}
      ref={nativeRef}
      source={source}
      paused={paused}
      rate={rate}
      volume={source.volume}
      resumeAt={nativeResumeAt}
      onLoad={handleLoad}
      onProgress={handleProgress}
      onEnd={handleEnded}
      onPlaybackPause={handlePlaybackPause}
      onFirstFrame={handleNativeFirstFrame}
      onBufferChange={handleBufferChange}
      onError={handleNativeError}
    />
  );
}

export default PlayerCore;
