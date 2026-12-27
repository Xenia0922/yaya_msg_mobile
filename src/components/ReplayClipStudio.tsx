import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  LayoutChangeEvent,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import * as Sharing from 'expo-sharing';
import * as MediaLibrary from 'expo-media-library';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { useI18n } from '../i18n';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { usePlayerStore } from '../player/store/playerStore';
import type { PlayerSource } from '../player/types';
import { useUiStore } from '../store';
import { IOS_MODAL_KB_DONE_ID } from './IosKeyboardDoneAccessory';
import { ScalePressable } from './Motion';
import { prepareClip } from '../services/replayClip';
import {
  formatClipSize,
  formatClockMs,
  nudgeTrimMs,
  parseClockToMs,
  validateTrimWindow,
} from '../utils/mediaTrim';
import type { MediaTrimResult } from '../native/MediaTrim';

const ACCENT = '#FF5E8A';
const ACCENT_SOFT = 'rgba(255, 94, 138, 0.24)';
const HANDLE_W = 20;
const MIN_GAP_MS = 500;
const ZOOM_WINDOW_MS = 180_000;
const ZOOM_PAN_STEP_MS = 60_000;
const LONG_CLIP_WARN_MS = 10 * 60 * 1000;
const QUICK_DURATIONS_SEC = [15, 30, 60] as const;

type Props = {
  visible: boolean;
  onClose: () => void;
  source: PlayerSource;
  name: string;
  presetRange?: [number, number] | null;
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function fmtSec(ms: number): string {
  return formatClockMs(Math.max(0, Math.round(ms)));
}

export function ReplayClipStudio(props: Props) {
  if (!props.visible) return null;
  return <ReplayClipStudioInner {...props} />;
}

function ReplayClipStudioInner({ visible, onClose, source, name, presetRange }: Props) {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const isLandscape = winW > winH;
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const keyboard = useKeyboardHeight(visible);
  const duration = usePlayerStore((s) => s.duration);
  const position = usePlayerStore((s) => s.position);
  const playState = usePlayerStore((s) => s.state);

  const durationMs = duration > 0 && Number.isFinite(duration) ? Math.round(duration * 1000) : 0;

  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(30_000);
  const [startText, setStartText] = useState('00:00');
  const [endText, setEndText] = useState('00:30');
  const [clipMode, setClipMode] = useState<'video' | 'audio'>('video');
  const [clipName, setClipName] = useState('');
  const [showEditor, setShowEditor] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [zoomCenterMs, setZoomCenterMs] = useState(0);
  const [outerWidth, setOuterWidth] = useState(0);

  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<'downloading' | 'muxing' | null>(null);
  const [progress, setProgress] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [result, setResult] = useState<MediaTrimResult | null>(null);
  const [resultMode, setResultMode] = useState<'video' | 'audio'>('video');
  const [lastReqDurMs, setLastReqDurMs] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const previewUsedRef = useRef(false);
  const savedAbLoopRef = useRef<{ start: number | null; end: number | null } | null>(null);
  const lastSeekAtRef = useRef(0);
  const dragOriginRef = useRef({ startMs: 0, endMs: 30_000 });
  const rangeRef = useRef({ startMs: 0, endMs: 30_000, durationMs: 0 });
  const viewRef = useRef({ winStart: 0, winSpan: 60_000, innerWidth: 1, zoomed: false });

  const innerWidth = Math.max(0, outerWidth - HANDLE_W * 2);
  rangeRef.current = { startMs, endMs, durationMs };

  const restoreAbLoopIfNeeded = useCallback(() => {
    if (!previewUsedRef.current) return;
    previewUsedRef.current = false;
    const saved = savedAbLoopRef.current;
    const st = usePlayerStore.getState();
    if (saved && saved.start != null) {
      st.setAbLoopStart(saved.start);
      st.setAbLoopEnd(saved.end);
    } else {
      st.clearAbLoop();
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      restoreAbLoopIfNeeded();
    };
  }, [restoreAbLoopIfNeeded]);

  const syncTimes = useCallback((nextStart: number, nextEnd: number) => {
    setStartMs(nextStart);
    setEndMs(nextEnd);
    setStartText(fmtSec(nextStart));
    setEndText(fmtSec(nextEnd));
  }, []);

  const handleClose = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    restoreAbLoopIfNeeded();
    onClose();
  }, [onClose, restoreAbLoopIfNeeded]);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      handleClose();
      return true;
    });
    return () => sub.remove();
  }, [handleClose, visible]);

  useEffect(() => {
    if (!visible) return;
    if (abortRef.current) return;
    const st = usePlayerStore.getState();
    savedAbLoopRef.current = { start: st.abLoopStart, end: st.abLoopEnd };
    previewUsedRef.current = false;
    const totalMs =
      st.duration > 0 && Number.isFinite(st.duration) ? Math.round(st.duration * 1000) : 0;
    let a = Math.round(
      (presetRange?.[0] ?? st.abLoopStart ?? Math.max(0, Math.floor(st.position))) * 1000,
    );
    if (totalMs > 0 && a >= totalMs - 1000) {
      a = Math.max(0, totalMs - 30_000);
    }
    let b = Math.round(
      (presetRange?.[1] ??
        st.abLoopEnd ??
        (totalMs > 0 ? Math.min(totalMs, a + 30_000) : a + 30_000) / 1000) * 1000,
    );
    if (totalMs > 0) {
      b = Math.min(b, totalMs);
    }
    if (b - a < MIN_GAP_MS) {
      b = totalMs > 0 ? Math.min(totalMs, a + 30_000) : a + 30_000;
      if (b - a < MIN_GAP_MS && totalMs >= MIN_GAP_MS) {
        a = Math.max(0, b - 30_000);
      }
    }
    syncTimes(a, b);
    setZoomed(totalMs > ZOOM_WINDOW_MS * 1.4 && b - a < ZOOM_WINDOW_MS * 0.85);
    setZoomCenterMs(Math.round((a + b) / 2));
    setClipName(name || '');
    setShowEditor(false);
    setErrorText('');
    setResult(null);
    setStage(null);
    setProgress(0);
  }, [name, presetRange, syncTimes, visible]);

  const liveSeek = useCallback((ms: number, force = false) => {
    const now = Date.now();
    if (!force && now - lastSeekAtRef.current < 90) return;
    lastSeekAtRef.current = now;
    const sec = Math.max(0.001, ms / 1000);
    usePlayerStore.getState().setSeekTarget(sec);
  }, []);

  const canZoom = durationMs > ZOOM_WINDOW_MS * 1.25;
  const winStart = useMemo(() => {
    if (!durationMs) return 0;
    if (!zoomed || !canZoom) return 0;
    const half = ZOOM_WINDOW_MS / 2;
    return clamp(zoomCenterMs - half, 0, Math.max(0, durationMs - ZOOM_WINDOW_MS));
  }, [canZoom, durationMs, zoomCenterMs, zoomed]);

  const winSpan = useMemo(() => {
    if (!durationMs) return Math.max(60_000, endMs - startMs);
    if (!zoomed || !canZoom) return durationMs;
    return Math.min(ZOOM_WINDOW_MS, durationMs);
  }, [canZoom, durationMs, endMs, startMs, zoomed]);

  viewRef.current = {
    winStart,
    winSpan,
    innerWidth: Math.max(1, innerWidth),
    zoomed: zoomed && canZoom,
  };

  const maybeRecenterZoom = useCallback((focusMs: number) => {
    const { winStart: ws, winSpan: span, zoomed: isZoomed } = viewRef.current;
    if (!isZoomed || span <= 0) return;
    const edgeMargin = span * 0.14;
    if (focusMs < ws + edgeMargin || focusMs > ws + span - edgeMargin) {
      setZoomCenterMs(focusMs);
    }
  }, []);

  const leftResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !busy,
        onMoveShouldSetPanResponder: () => !busy,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          dragOriginRef.current = {
            startMs: rangeRef.current.startMs,
            endMs: rangeRef.current.endMs,
          };
          setResult(null);
          setErrorText('');
        },
        onPanResponderMove: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const deltaMs = (gesture.dx / w) * span;
          const maxStart = Math.max(0, rangeRef.current.endMs - MIN_GAP_MS);
          const next = clamp(Math.round(dragOriginRef.current.startMs + deltaMs), 0, maxStart);
          setStartMs(next);
          setStartText(fmtSec(next));
          liveSeek(next);
        },
        onPanResponderRelease: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const deltaMs = (gesture.dx / w) * span;
          const maxStart = Math.max(0, rangeRef.current.endMs - MIN_GAP_MS);
          const next = clamp(Math.round(dragOriginRef.current.startMs + deltaMs), 0, maxStart);
          setStartMs(next);
          setStartText(fmtSec(next));
          maybeRecenterZoom(next);
          liveSeek(next, true);
        },
      }),
    [busy, liveSeek, maybeRecenterZoom],
  );

  const rightResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !busy,
        onMoveShouldSetPanResponder: () => !busy,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          dragOriginRef.current = {
            startMs: rangeRef.current.startMs,
            endMs: rangeRef.current.endMs,
          };
          setResult(null);
          setErrorText('');
        },
        onPanResponderMove: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { startMs: s, durationMs: dur } = rangeRef.current;
          const deltaMs = (gesture.dx / w) * span;
          const hi = dur > 0 ? dur : s + ZOOM_WINDOW_MS * 4;
          const next = clamp(Math.round(dragOriginRef.current.endMs + deltaMs), s + MIN_GAP_MS, hi);
          setEndMs(next);
          setEndText(fmtSec(next));
          liveSeek(next);
        },
        onPanResponderRelease: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { startMs: s, durationMs: dur } = rangeRef.current;
          const deltaMs = (gesture.dx / w) * span;
          const hi = dur > 0 ? dur : s + ZOOM_WINDOW_MS * 4;
          const next = clamp(Math.round(dragOriginRef.current.endMs + deltaMs), s + MIN_GAP_MS, hi);
          setEndMs(next);
          setEndText(fmtSec(next));
          maybeRecenterZoom(next);
          liveSeek(next, true);
        },
      }),
    [busy, liveSeek, maybeRecenterZoom],
  );

  const bandResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, gesture) => !busy && Math.abs(gesture.dx) > 4,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          dragOriginRef.current = {
            startMs: rangeRef.current.startMs,
            endMs: rangeRef.current.endMs,
          };
          setResult(null);
          setErrorText('');
        },
        onPanResponderMove: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { durationMs: dur } = rangeRef.current;
          const len = dragOriginRef.current.endMs - dragOriginRef.current.startMs;
          const deltaMs = (gesture.dx / w) * span;
          const maxStart = dur > 0 ? Math.max(0, dur - len) : dragOriginRef.current.startMs + span;
          const nextStart = clamp(Math.round(dragOriginRef.current.startMs + deltaMs), 0, maxStart);
          const nextEnd = nextStart + len;
          setStartMs(nextStart);
          setEndMs(nextEnd);
          setStartText(fmtSec(nextStart));
          setEndText(fmtSec(nextEnd));
          liveSeek(nextStart);
        },
        onPanResponderRelease: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { durationMs: dur } = rangeRef.current;
          const len = dragOriginRef.current.endMs - dragOriginRef.current.startMs;
          const deltaMs = (gesture.dx / w) * span;
          const maxStart = dur > 0 ? Math.max(0, dur - len) : dragOriginRef.current.startMs + span;
          const nextStart = clamp(Math.round(dragOriginRef.current.startMs + deltaMs), 0, maxStart);
          const nextEnd = nextStart + len;
          setStartMs(nextStart);
          setEndMs(nextEnd);
          setStartText(fmtSec(nextStart));
          setEndText(fmtSec(nextEnd));
          maybeRecenterZoom(Math.round((nextStart + nextEnd) / 2));
          liveSeek(nextStart, true);
        },
      }),
    [busy, liveSeek, maybeRecenterZoom],
  );

  const handleTrackPress = useCallback(
    (evt: { nativeEvent: { locationX: number } }) => {
      if (busy || innerWidth <= 0 || !durationMs) return;
      const ratio = clamp(evt.nativeEvent.locationX / innerWidth, 0, 1);
      const targetMs = Math.round(winStart + ratio * winSpan);
      liveSeek(targetMs, true);
    },
    [busy, durationMs, innerWidth, liveSeek, winSpan, winStart],
  );

  const handlePanZoom = useCallback(
    (deltaMs: number) => {
      if (!durationMs) return;
      const half = ZOOM_WINDOW_MS / 2;
      const nextCenter = clamp(winStart + half + deltaMs, half, Math.max(half, durationMs - half));
      setZoomCenterMs(Math.round(nextCenter));
    },
    [durationMs, winStart],
  );

  const handleTogglePlay = useCallback(() => {
    const st = usePlayerStore.getState();
    st.setState(st.state === 'playing' ? 'paused' : 'playing');
  }, []);

  const handleSetStartNow = useCallback(() => {
    setResult(null);
    setErrorText('');
    const nowMs = Math.round(Math.max(0, usePlayerStore.getState().position) * 1000);
    let nextEnd = endMs;
    if (nextEnd - nowMs < MIN_GAP_MS) {
      nextEnd = durationMs > 0 ? Math.min(durationMs, nowMs + 30_000) : nowMs + 30_000;
    }
    syncTimes(nowMs, nextEnd);
    setZoomCenterMs(Math.round((nowMs + nextEnd) / 2));
  }, [durationMs, endMs, syncTimes]);

  const handleSetEndNow = useCallback(() => {
    setResult(null);
    setErrorText('');
    const nowMs = Math.round(Math.max(0, usePlayerStore.getState().position) * 1000);
    let nextStart = startMs;
    if (nowMs - nextStart < MIN_GAP_MS) {
      nextStart = Math.max(0, nowMs - 30_000);
    }
    syncTimes(nextStart, nowMs);
    setZoomCenterMs(Math.round((nextStart + nowMs) / 2));
  }, [startMs, syncTimes]);

  const handleQuickDur = useCallback(
    (sec: number) => {
      setResult(null);
      setErrorText('');
      const rawEnd = startMs + sec * 1000;
      const nextEnd = durationMs > 0 ? Math.min(durationMs, rawEnd) : rawEnd;
      const nextStart =
        nextEnd - startMs < MIN_GAP_MS && durationMs >= MIN_GAP_MS
          ? Math.max(0, nextEnd - sec * 1000)
          : startMs;
      syncTimes(nextStart, nextEnd);
      setZoomCenterMs(Math.round((nextStart + nextEnd) / 2));
    },
    [durationMs, startMs, syncTimes],
  );

  const handlePreviewLoop = useCallback(() => {
    const v = validateTrimWindow(startMs, endMs, durationMs);
    if (!v.ok) {
      setErrorText(t(v.reason));
      return;
    }
    previewUsedRef.current = true;
    const st = usePlayerStore.getState();
    st.setAbLoopStart(v.startMs / 1000);
    st.setAbLoopEnd(v.endMs / 1000);
    st.setSeekTarget(Math.max(0.001, v.startMs / 1000));
    st.setState('playing');
  }, [durationMs, endMs, startMs, t]);

  const applyTypedStart = useCallback(
    (text: string) => {
      setResult(null);
      setErrorText('');
      setStartText(text);
      const parsed = parseClockToMs(text);
      if (parsed != null) {
        const clamped =
          durationMs > 0
            ? clamp(parsed, 0, Math.max(0, durationMs - MIN_GAP_MS))
            : Math.max(0, parsed);
        setStartMs(clamped);
        let nextEnd = endMs;
        if (clamped > endMs - MIN_GAP_MS) {
          nextEnd = durationMs > 0 ? Math.min(durationMs, clamped + 30_000) : clamped + 30_000;
          setEndMs(nextEnd);
          setEndText(fmtSec(nextEnd));
        }
        setZoomCenterMs(Math.round((clamped + nextEnd) / 2));
      }
    },
    [durationMs, endMs],
  );

  const applyTypedEnd = useCallback(
    (text: string) => {
      setResult(null);
      setErrorText('');
      setEndText(text);
      const parsed = parseClockToMs(text);
      if (parsed != null) {
        const clamped =
          durationMs > 0 ? clamp(parsed, MIN_GAP_MS, durationMs) : Math.max(MIN_GAP_MS, parsed);
        setEndMs(clamped);
        setZoomCenterMs(Math.round((startMs + clamped) / 2));
      }
    },
    [durationMs, startMs],
  );

  const shiftTime = useCallback(
    (which: 'start' | 'end', deltaSec: number) => {
      setResult(null);
      setErrorText('');
      if (which === 'start') {
        const next = nudgeTrimMs(
          startMs,
          startMs,
          deltaSec * 1000,
          Math.max(0, endMs - MIN_GAP_MS),
        );
        setStartMs(next);
        setStartText(fmtSec(next));
        maybeRecenterZoom(next);
        liveSeek(next, true);
      } else {
        const hi = durationMs > 0 ? durationMs : endMs + 3600_000;
        const next = clamp(
          nudgeTrimMs(endMs, endMs, deltaSec * 1000, hi),
          startMs + MIN_GAP_MS,
          hi,
        );
        setEndMs(next);
        setEndText(fmtSec(next));
        maybeRecenterZoom(next);
        liveSeek(next, true);
      }
    },
    [durationMs, endMs, liveSeek, maybeRecenterZoom, startMs],
  );

  const handleExport = useCallback(() => {
    if (abortRef.current) return;
    const v = validateTrimWindow(startMs, endMs, durationMs);
    if (!v.ok) {
      setErrorText(t(v.reason));
      return;
    }
    const mode = clipMode;
    const reqDur = v.endMs - v.startMs;
    const exportTitle = clipName.trim() || name || 'clip';
    const pending = new AbortController();
    abortRef.current = pending;
    setBusy(true);
    setResult(null);
    setErrorText('');
    setStage(null);
    setProgress(0);
    setLastReqDurMs(reqDur);

    void (async () => {
      try {
        const clip = await prepareClip(
          source,
          v.startMs,
          v.endMs,
          exportTitle + '_' + Date.now(),
          mode === 'audio',
          pending.signal,
          (frac) => {
            if (mountedRef.current) setProgress(frac);
          },
          (st) => {
            if (mountedRef.current) setStage(st);
          },
        );
        if (!pending.signal.aborted && mountedRef.current) {
          setResult(clip);
          setResultMode(mode);
          setStage(null);
          useUiStore
            .getState()
            .showToast(
              mode === 'audio'
                ? t('音频已导出')
                : Platform.OS === 'android' && clip.publicUri
                  ? t('切片已导出至系统下载目录')
                  : t('切片导出成功'),
            );
        }
      } catch (e) {
        if (!pending.signal.aborted && mountedRef.current) {
          const msg =
            e instanceof Error && !/https?:|file:|Bearer /i.test(e.message)
              ? e.message
              : t('操作失败');
          setErrorText(msg);
        }
      } finally {
        abortRef.current = null;
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [clipMode, clipName, durationMs, endMs, name, source, startMs, t]);

  const handleSaveGallery = useCallback(() => {
    if (!result || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    void (async () => {
      try {
        const perm = await MediaLibrary.requestPermissionsAsync(true);
        if (perm.granted) {
          await MediaLibrary.saveToLibraryAsync(result.cacheUri);
          useUiStore.getState().showToast(t('已保存到相册'));
        } else {
          useUiStore.getState().showToast(t('请允许访问相册'));
        }
      } catch {
        useUiStore.getState().showToast(t('保存失败'));
      } finally {
        savingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    })();
  }, [result, t]);

  const handleShare = useCallback(() => {
    if (!result) return;
    void (async () => {
      try {
        const available = await Sharing.isAvailableAsync();
        if (!available) {
          useUiStore.getState().showToast(t('当前设备不支持分享'));
          return;
        }
        await Sharing.shareAsync(result.cacheUri, {
          mimeType: resultMode === 'audio' ? 'audio/mp4' : 'video/mp4',
          ...(Platform.OS === 'ios'
            ? { UTI: resultMode === 'audio' ? 'public.mpeg-4-audio' : 'public.mpeg-4' }
            : {}),
        });
      } catch {
        useUiStore.getState().showToast(t('分享失败'));
      }
    })();
  }, [result, resultMode, t]);

  const handleTrackLayout = useCallback((e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 0) setOuterWidth(w);
  }, []);

  if (!visible) return null;

  const valid = validateTrimWindow(startMs, endMs, durationMs);
  const clipLenMs = valid.ok ? valid.endMs - valid.startMs : 0;
  const isLongClip = valid.ok && clipLenMs > LONG_CLIP_WARN_MS;

  const startRatio = winSpan > 0 ? clamp((startMs - winStart) / winSpan, 0, 1) : 0;
  const endRatio = winSpan > 0 ? clamp((endMs - winStart) / winSpan, 0, 1) : 1;
  const playRatio = winSpan > 0 ? clamp((position * 1000 - winStart) / winSpan, 0, 1) : 0;
  const startLeft = innerWidth * startRatio;
  const endLeft = innerWidth * endRatio;
  const selWidth = Math.max(0, endLeft - startLeft);
  const playLeft = innerWidth * playRatio;

  const canPanLeft = zoomed && canZoom && winStart > 0;
  const canPanRight = zoomed && canZoom && winStart + winSpan < durationMs;

  const stageLabel =
    stage === 'downloading'
      ? t('正在下载片段')
      : stage === 'muxing'
        ? t('正在合成片段')
        : t('正在导出');

  const bottomPad = Math.max(insets.bottom, isLandscape ? 6 : 10) + (keyboard > 0 ? keyboard : 0);

  return (
    <Animated.View
      entering={reduceMotion ? undefined : FadeInDown.duration(180)}
      exiting={reduceMotion ? undefined : FadeOutDown.duration(140)}
      style={[
        styles.dock,
        isLandscape ? styles.dockLandscape : null,
        {
          backgroundColor: reduceTransparency ? '#111218' : 'rgba(14,15,21,0.93)',
          paddingBottom: bottomPad,
          paddingLeft: Math.max(14, insets.left),
          paddingRight: Math.max(14, insets.right),
        },
      ]}
    >
      {/* Row 1: Header + Format switch + Edit + Close */}
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <MaterialCommunityIcons name="content-cut" size={16} color={ACCENT} />
          <Text style={styles.title}>{t('裁剪片段')}</Text>
          <View style={styles.modeSwitch}>
            {(['video', 'audio'] as const).map((m) => {
              const active = clipMode === m;
              return (
                <ScalePressable
                  key={m}
                  disabled={busy}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  haptic="selection"
                  onPress={() => {
                    setResult(null);
                    setClipMode(m);
                  }}
                  style={[styles.modePill, active ? styles.modePillActive : null]}
                >
                  <Text style={[styles.modeText, active ? styles.modeTextActive : null]}>
                    {m === 'video' ? 'MP4' : 'M4A'}
                  </Text>
                </ScalePressable>
              );
            })}
          </View>
        </View>
        <View style={styles.headerRight}>
          <ScalePressable
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={t('编辑名称与时间')}
            haptic="selection"
            onPress={() => setShowEditor((v) => !v)}
            style={[styles.iconBtn, showEditor ? styles.iconBtnActive : null]}
          >
            <MaterialCommunityIcons
              name="pencil-outline"
              size={18}
              color={showEditor ? ACCENT : 'rgba(255,255,255,0.82)'}
            />
          </ScalePressable>
          <ScalePressable
            accessibilityRole="button"
            accessibilityLabel={t('关闭裁剪')}
            haptic="selection"
            onPress={handleClose}
            style={styles.iconBtn}
          >
            <MaterialCommunityIcons name="close" size={20} color="rgba(255,255,255,0.88)" />
          </ScalePressable>
        </View>
      </View>

      {/* Optional inline editor for custom filename & exact MM:SS */}
      {showEditor ? (
        <View style={styles.editorCard}>
          <TextInput
            accessibilityLabel={t('片段名称')}
            style={styles.nameInput}
            value={clipName}
            editable={!busy}
            maxLength={60}
            onChangeText={setClipName}
            placeholder={t('输入自定义文件名（可选）')}
            placeholderTextColor="rgba(255,255,255,0.38)"
            inputAccessoryViewID={Platform.OS === 'ios' ? IOS_MODAL_KB_DONE_ID : undefined}
          />
          <View style={styles.editorTimeRow}>
            <View style={styles.editorTimeCol}>
              <ScalePressable
                disabled={busy}
                onPress={() => shiftTime('start', -1)}
                style={styles.nudgeBtn}
              >
                <Text style={styles.nudgeText}>−1s</Text>
              </ScalePressable>
              <TextInput
                accessibilityLabel={t('开始时间')}
                style={styles.timeInput}
                value={startText}
                editable={!busy}
                keyboardType="numbers-and-punctuation"
                onChangeText={applyTypedStart}
                inputAccessoryViewID={Platform.OS === 'ios' ? IOS_MODAL_KB_DONE_ID : undefined}
              />
              <ScalePressable
                disabled={busy}
                onPress={() => shiftTime('start', 1)}
                style={styles.nudgeBtn}
              >
                <Text style={styles.nudgeText}>+1s</Text>
              </ScalePressable>
            </View>
            <Text style={styles.timeDash}>→</Text>
            <View style={styles.editorTimeCol}>
              <ScalePressable
                disabled={busy}
                onPress={() => shiftTime('end', -1)}
                style={styles.nudgeBtn}
              >
                <Text style={styles.nudgeText}>−1s</Text>
              </ScalePressable>
              <TextInput
                accessibilityLabel={t('结束时间')}
                style={styles.timeInput}
                value={endText}
                editable={!busy}
                keyboardType="numbers-and-punctuation"
                onChangeText={applyTypedEnd}
                inputAccessoryViewID={Platform.OS === 'ios' ? IOS_MODAL_KB_DONE_ID : undefined}
              />
              <ScalePressable
                disabled={busy}
                onPress={() => shiftTime('end', 1)}
                style={styles.nudgeBtn}
              >
                <Text style={styles.nudgeText}>+1s</Text>
              </ScalePressable>
            </View>
          </View>
        </View>
      ) : null}

      {/* Row 2: Draggable Dual-Handle + Sliding Selection Timeline */}
      <View style={styles.timelineMeta}>
        <Text style={styles.timeStamp}>{fmtSec(startMs)}</Text>
        <View style={styles.centerMeta}>
          <Text style={styles.lenBadge}>{valid.ok ? fmtSec(clipLenMs) : '—'}</Text>
          {canZoom ? (
            <View style={styles.zoomGroup}>
              {zoomed ? (
                <ScalePressable
                  disabled={busy || !canPanLeft}
                  haptic="selection"
                  accessibilityRole="button"
                  accessibilityLabel={t('窗口左移')}
                  onPress={() => handlePanZoom(-ZOOM_PAN_STEP_MS)}
                  style={[styles.panBtn, !canPanLeft ? styles.disabled : null]}
                >
                  <MaterialCommunityIcons name="chevron-left" size={16} color="#fff" />
                </ScalePressable>
              ) : null}
              <ScalePressable
                disabled={busy}
                haptic="selection"
                accessibilityRole="button"
                onPress={() => {
                  setZoomCenterMs(Math.round((startMs + endMs) / 2));
                  setZoomed((z) => !z);
                }}
                style={styles.zoomPill}
              >
                <MaterialCommunityIcons
                  name={zoomed ? 'magnify-minus-outline' : 'magnify-plus-outline'}
                  size={13}
                  color="rgba(255,255,255,0.85)"
                />
                <Text style={styles.zoomText}>{zoomed ? t('全片') : t('局部放大')}</Text>
              </ScalePressable>
              {zoomed ? (
                <ScalePressable
                  disabled={busy || !canPanRight}
                  haptic="selection"
                  accessibilityRole="button"
                  accessibilityLabel={t('窗口右移')}
                  onPress={() => handlePanZoom(ZOOM_PAN_STEP_MS)}
                  style={[styles.panBtn, !canPanRight ? styles.disabled : null]}
                >
                  <MaterialCommunityIcons name="chevron-right" size={16} color="#fff" />
                </ScalePressable>
              ) : null}
            </View>
          ) : null}
        </View>
        <Text style={styles.timeStamp}>{fmtSec(endMs)}</Text>
      </View>

      <View
        style={[styles.trackArea, isLandscape ? styles.trackAreaLandscape : null]}
        onLayout={handleTrackLayout}
      >
        <ScalePressable
          accessibilityRole="adjustable"
          onPress={handleTrackPress}
          style={[styles.trackBase, isLandscape ? styles.trackBaseLandscape : null]}
          activeOpacity={1}
        >
          {innerWidth > 0 ? (
            <>
              <View style={[styles.dimMask, { left: 0, width: startLeft }]} />
              <View
                style={[
                  styles.dimMask,
                  { left: endLeft, width: Math.max(0, innerWidth - endLeft) },
                ]}
              />
              <View
                {...bandResponder.panHandlers}
                accessible
                accessibilityLabel={t('拖动平移裁剪区间')}
                style={[styles.selectionBand, { left: startLeft, width: selWidth }]}
              />
              <View pointerEvents="none" style={[styles.playhead, { left: playLeft }]} />
            </>
          ) : null}
        </ScalePressable>

        {innerWidth > 0 ? (
          <>
            <View
              {...leftResponder.panHandlers}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={t('拖动调整裁剪起点')}
              style={[
                styles.handle,
                styles.handleLeft,
                isLandscape ? styles.handleLandscape : null,
                { left: startLeft },
              ]}
            >
              <View style={styles.handleGrip} />
            </View>
            <View
              {...rightResponder.panHandlers}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={t('拖动调整裁剪终点')}
              style={[
                styles.handle,
                styles.handleRight,
                isLandscape ? styles.handleLandscape : null,
                { left: HANDLE_W + endLeft },
              ]}
            >
              <View style={styles.handleGrip} />
            </View>
          </>
        ) : null}
      </View>

      {errorText ? <Text style={styles.errorText}>{errorText}</Text> : null}
      {!errorText && isLongClip ? (
        <Text style={styles.warnText}>
          {t('片段超过 10 分钟，在线导出可能较慢或占用较多空间。')}
        </Text>
      ) : null}

      {/* Row 3: Either Result Strip OR Busy Progress OR Controls + Export */}
      {result ? (
        <View style={styles.resultRow}>
          <View style={styles.resultInfo}>
            <View style={styles.resultTitleRow}>
              <MaterialCommunityIcons name="check-circle" size={16} color="#5CD69B" />
              <Text numberOfLines={1} style={styles.resultName}>
                {result.fileName}
              </Text>
            </View>
            <Text style={styles.resultMeta}>
              {fmtSec(result.durationMs)} · {formatClipSize(result.sizeBytes)}
              {resultMode === 'video' && Platform.OS === 'android' && result.publicUri
                ? ' · ' + t('已存入下载目录')
                : ''}
              {resultMode === 'video' &&
              lastReqDurMs != null &&
              Math.abs(result.durationMs - lastReqDurMs) >= 1500
                ? ' · ' + t('实际时长因关键帧对齐略有差异。')
                : ''}
            </Text>
          </View>
          <View style={styles.resultActions}>
            {resultMode === 'video' ? (
              <ScalePressable
                disabled={saving}
                haptic="selection"
                onPress={handleSaveGallery}
                style={[styles.secondaryBtn, saving ? styles.disabled : null]}
              >
                <Text style={styles.secondaryBtnText}>{t('存相册')}</Text>
              </ScalePressable>
            ) : null}
            <ScalePressable haptic="selection" onPress={handleShare} style={styles.exportBtn}>
              <Text style={styles.exportBtnText}>{t('分享')}</Text>
            </ScalePressable>
            <ScalePressable
              haptic="selection"
              onPress={() => setResult(null)}
              style={styles.secondaryBtn}
            >
              <Text style={styles.secondaryBtnText}>{t('再裁一段')}</Text>
            </ScalePressable>
          </View>
        </View>
      ) : busy ? (
        <View style={styles.busyRow}>
          <View style={styles.busyLeft}>
            <View style={styles.busyTop}>
              <ActivityIndicator size="small" color={ACCENT} />
              <Text style={styles.busyText}>
                {stageLabel}
                {progress > 0 ? ` ${Math.round(progress * 100)}%` : ''}
              </Text>
            </View>
            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressFill,
                  { width: `${Math.max(4, Math.min(100, Math.round(progress * 100)))}%` },
                ]}
              />
            </View>
          </View>
          <ScalePressable
            haptic="selection"
            onPress={() => abortRef.current?.abort()}
            style={styles.secondaryBtn}
          >
            <Text style={styles.secondaryBtnText}>{t('取消')}</Text>
          </ScalePressable>
        </View>
      ) : (
        <View style={styles.controlsRow}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsScroll}
          >
            <ScalePressable
              accessibilityRole="button"
              accessibilityLabel={playState === 'playing' ? t('暂停') : t('播放')}
              haptic="selection"
              onPress={handleTogglePlay}
              style={styles.playMiniBtn}
            >
              <MaterialCommunityIcons
                name={playState === 'playing' ? 'pause' : 'play'}
                size={18}
                color="#fff"
              />
            </ScalePressable>
            <ScalePressable
              haptic="selection"
              onPress={handleSetStartNow}
              style={styles.actionChip}
            >
              <Text style={styles.actionChipText}>{t('设起点')}</Text>
            </ScalePressable>
            <ScalePressable haptic="selection" onPress={handleSetEndNow} style={styles.actionChip}>
              <Text style={styles.actionChipText}>{t('设终点')}</Text>
            </ScalePressable>
            {QUICK_DURATIONS_SEC.map((sec) => (
              <ScalePressable
                key={sec}
                haptic="selection"
                onPress={() => handleQuickDur(sec)}
                style={styles.actionChip}
              >
                <Text style={styles.actionChipText}>{sec >= 60 ? `${sec / 60}m` : `${sec}s`}</Text>
              </ScalePressable>
            ))}
            <ScalePressable
              haptic="selection"
              onPress={handlePreviewLoop}
              style={styles.actionChip}
            >
              <Text style={styles.actionChipText}>{t('预览')}</Text>
            </ScalePressable>
          </ScrollView>
          <ScalePressable
            disabled={!valid.ok}
            haptic="medium"
            onPress={handleExport}
            style={[styles.exportBtn, !valid.ok ? styles.disabled : null]}
          >
            <Text style={styles.exportBtnText}>{t('导出')}</Text>
          </ScalePressable>
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 42,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderCurve: 'continuous',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    paddingTop: 10,
    gap: 10,
  },
  dockLandscape: {
    paddingTop: 6,
    gap: 6,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  title: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  modeSwitch: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderRadius: 9,
    padding: 2,
    gap: 2,
  },
  modePill: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 7 },
  modePillActive: { backgroundColor: '#FFFFFF' },
  modeText: { color: 'rgba(255,255,255,0.72)', fontSize: 11, fontWeight: '700' },
  modeTextActive: { color: '#14151C' },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnActive: { backgroundColor: ACCENT_SOFT },
  editorCard: {
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 12,
    padding: 10,
    gap: 8,
  },
  nameInput: {
    height: 36,
    borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.34)',
    color: '#FFFFFF',
    fontSize: 13,
    paddingHorizontal: 10,
  },
  editorTimeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  editorTimeCol: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4 },
  timeInput: {
    flex: 1,
    height: 34,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.34)',
    color: '#FFFFFF',
    fontSize: 13,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    paddingHorizontal: 4,
  },
  nudgeBtn: {
    height: 34,
    paddingHorizontal: 7,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  nudgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
  timeDash: { color: 'rgba(255,255,255,0.5)', fontSize: 13, fontWeight: '600' },
  timelineMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: -4,
  },
  centerMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  zoomGroup: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  panBtn: {
    width: 24,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  timeStamp: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  lenBadge: {
    color: ACCENT,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  zoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  zoomText: { color: 'rgba(255,255,255,0.88)', fontSize: 11, fontWeight: '600' },
  trackArea: {
    height: 46,
    paddingHorizontal: HANDLE_W,
    justifyContent: 'center',
    position: 'relative',
  },
  trackAreaLandscape: { height: 38 },
  trackBase: {
    height: 36,
    borderRadius: 6,
    backgroundColor: 'rgba(255,255,255,0.12)',
    overflow: 'hidden',
    position: 'relative',
  },
  trackBaseLandscape: { height: 28 },
  dimMask: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.52)',
  },
  selectionBand: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    backgroundColor: ACCENT_SOFT,
    borderTopWidth: 2,
    borderBottomWidth: 2,
    borderColor: ACCENT,
  },
  playhead: {
    position: 'absolute',
    top: 2,
    bottom: 2,
    width: 2,
    marginLeft: -1,
    borderRadius: 1,
    backgroundColor: '#FFFFFF',
  },
  handle: {
    position: 'absolute',
    top: 1,
    width: HANDLE_W,
    height: 44,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 4,
  },
  handleLandscape: { top: 1, height: 36 },
  handleLeft: { borderTopLeftRadius: 8, borderBottomLeftRadius: 8 },
  handleRight: { borderTopRightRadius: 8, borderBottomRightRadius: 8 },
  handleGrip: { width: 3, height: 16, borderRadius: 2, backgroundColor: '#FFFFFF' },
  controlsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  chipsScroll: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingRight: 4 },
  playMiniBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionChip: {
    height: 34,
    paddingHorizontal: 11,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionChipText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  exportBtn: {
    height: 36,
    paddingHorizontal: 16,
    borderRadius: 18,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  exportBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  secondaryBtn: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  secondaryBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  busyLeft: { flex: 1, gap: 6 },
  busyTop: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  busyText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  progressTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.14)',
    overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 3, backgroundColor: ACCENT },
  resultRow: { gap: 8 },
  resultInfo: { gap: 2 },
  resultTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  resultName: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', flex: 1 },
  resultMeta: { color: 'rgba(255,255,255,0.68)', fontSize: 12, fontVariant: ['tabular-nums'] },
  resultActions: { flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'flex-end' },
  errorText: { color: '#FF8599', fontSize: 12, fontWeight: '500' },
  warnText: { color: '#FFD074', fontSize: 12, fontWeight: '500' },
  disabled: { opacity: 0.45 },
});
