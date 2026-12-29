import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Dimensions,
  Keyboard,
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
  formatZoomLabel,
  getClipZoomLevels,
  nudgeTrimMs,
  parseClockToMs,
  validateTrimInput,
} from '../utils/mediaTrim';
import type { MediaTrimResult } from '../native/MediaTrim';

type DragKind = 'start' | 'end' | 'band' | 'scrub' | null;

const ACCENT = '#FF5E8A';
const ACCENT_ACTIVE = '#FF749B';
const ACCENT_SOFT = 'rgba(255, 94, 138, 0.22)';
const HANDLE_W = 24;
const MIN_GAP_MS = 500;
const LONG_CLIP_WARN_MS = 10 * 60 * 1000;
const QUICK_DURATIONS_SEC = [15, 30, 60] as const;
const NUDGE_STEPS_SEC = [-5, -1, 1, 5] as const;
const HIT_SLOP_BTN = { top: 8, bottom: 8, left: 6, right: 6 };
const HIT_SLOP_CHIP = { top: 8, bottom: 8, left: 2, right: 2 };
const HIT_SLOP_HANDLE = { top: 14, bottom: 14, left: 16, right: 16 };
const HIT_SLOP_KNOB = { top: 14, bottom: 8, left: 16, right: 16 };
const BUBBLE_W = 72;
const BAND_BUBBLE_W = 128;

type Props = {
  visible: boolean;
  onClose: () => void;
  source: PlayerSource;
  name: string;
  presetRange?: [number, number] | null;
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function pickFiniteSec(...vals: Array<number | null | undefined>): number | null {
  for (const v of vals) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  }
  return null;
}

function fmtSec(ms: number): string {
  return formatClockMs(Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0);
}

export function ReplayClipStudio(props: Props) {
  if (!props.visible) return null;
  return <ReplayClipStudioInner {...props} />;
}

function ReplayClipStudioInner({ visible, onClose, source, name, presetRange }: Props) {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH, fontScale } = useWindowDimensions();
  const effectiveWidth = (winW - insets.left - insets.right) / Math.max(1, fontScale);
  const compact = effectiveWidth < 480;
  const narrow = effectiveWidth < 360;
  const wrapControls = effectiveWidth < 400;
  const isLandscape = winW > winH;
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const keyboard = useKeyboardHeight(visible);
  const duration = usePlayerStore((s) => s.duration);
  const position = usePlayerStore((s) => s.position);
  const playState = usePlayerStore((s) => s.state);
  const abLoopStart = usePlayerStore((s) => s.abLoopStart);
  const abLoopEnd = usePlayerStore((s) => s.abLoopEnd);

  const durationMs = duration > 0 && Number.isFinite(duration) ? Math.round(duration * 1000) : 0;
  const zoomLevels = useMemo(() => getClipZoomLevels(durationMs), [durationMs]);

  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(30_000);
  const [startText, setStartText] = useState('00:00');
  const [endText, setEndText] = useState('00:30');
  const [activeEdge, setActiveEdge] = useState<'start' | 'end'>('start');
  const [clipMode, setClipMode] = useState<'video' | 'audio'>('video');
  const [clipName, setClipName] = useState('');
  const [showEditor, setShowEditor] = useState(false);
  const [zoomWindowMs, setZoomWindowMs] = useState(0);
  const [zoomCenterMs, setZoomCenterMs] = useState(0);
  const [outerWidth, setOuterWidth] = useState(0);
  const [dragging, setDragging] = useState<DragKind>(null);
  const [bandMoved, setBandMoved] = useState(false);
  const [scrubMs, setScrubMs] = useState<number | null>(null);

  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<'downloading' | 'muxing' | null>(null);
  const [progress, setProgress] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [result, setResult] = useState<MediaTrimResult | null>(null);
  const [resultMode, setResultMode] = useState<'video' | 'audio'>('video');
  const [lastReqDurMs, setLastReqDurMs] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const prevVisibleRef = useRef(false);
  const initNameRef = useRef(name);
  initNameRef.current = name;
  const initPresetRangeRef = useRef(presetRange);
  initPresetRangeRef.current = presetRange;
  const previewToken = useRef<number | null>(null);
  const lastSeekAtRef = useRef(0);
  const draggingRef = useRef<DragKind>(null);
  const positionRef = useRef(Number.isFinite(position) ? position : 0);
  const dragOriginRef = useRef({
    startMs: 0,
    endMs: 30_000,
    scrubStartMs: 0,
    tapX: 0,
    bandMoved: false,
  });
  const rangeRef = useRef({ startMs: 0, endMs: 30_000, durationMs: 0 });
  const viewRef = useRef({ winStart: 0, winSpan: 60_000, innerWidth: 1, zoomed: false });

  const innerWidth = Math.max(0, outerWidth - HANDLE_W * 2);
  rangeRef.current = { startMs, endMs, durationMs };
  positionRef.current = Number.isFinite(position) ? position : 0;

  const setDraggingState = useCallback((next: DragKind) => {
    draggingRef.current = next;
    setDragging(next);
  }, []);

  const beginPreview = useCallback(() => {
    const st = usePlayerStore.getState();
    previewToken.current = st.openToken;
    st.beginClipPreview();
    return st;
  }, []);

  const restorePreview = useCallback(() => {
    if (previewToken.current == null) return;
    usePlayerStore.getState().endClipPreview(previewToken.current);
    previewToken.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      restorePreview();
    };
  }, [restorePreview]);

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
    restorePreview();
    onClose();
  }, [onClose, restorePreview]);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      handleClose();
      return true;
    });
    return () => sub.remove();
  }, [handleClose, visible]);

  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!visible || wasVisible) return;
    if (abortRef.current) return;
    const st = usePlayerStore.getState();
    const initPreset = initPresetRangeRef.current;
    const totalMs =
      Number.isFinite(st.duration) && st.duration > 0 ? Math.round(st.duration * 1000) : 0;
    const safePosSec = Number.isFinite(st.position) ? Math.max(0, Math.floor(st.position)) : 0;
    const startSec = pickFiniteSec(initPreset?.[0], st.abLoopStart) ?? safePosSec;
    let a = Math.round(Math.max(0, startSec) * 1000);
    if (totalMs > 0 && a >= totalMs - 1000) {
      a = Math.max(0, totalMs - 30_000);
    }
    const fallbackEndSec = (totalMs > 0 ? Math.min(totalMs, a + 30_000) : a + 30_000) / 1000;
    const endSec = pickFiniteSec(initPreset?.[1], st.abLoopEnd) ?? fallbackEndSec;
    let b = Math.round(Math.max(0, endSec) * 1000);
    if (totalMs > 0) {
      b = Math.min(b, totalMs);
    }
    if (b - a < MIN_GAP_MS) {
      b = totalMs > 0 ? Math.min(totalMs, a + 30_000) : a + 30_000;
      if (b - a < MIN_GAP_MS && totalMs >= MIN_GAP_MS) {
        a = Math.max(0, b - 30_000);
      }
    }
    if (!Number.isFinite(a) || a < 0) a = 0;
    if (!Number.isFinite(b) || b < a + MIN_GAP_MS) {
      b = totalMs >= MIN_GAP_MS ? Math.min(totalMs, a + MIN_GAP_MS) : a + 30_000;
    }
    const levels = getClipZoomLevels(totalMs);
    const smartZoom =
      levels.find((lvl) => lvl > 0 && b - a < lvl * 0.7 && totalMs > lvl * 1.2) ?? 0;

    syncTimes(a, b);
    setActiveEdge('start');
    setZoomWindowMs(smartZoom);
    setZoomCenterMs(Math.round((a + b) / 2));
    setDraggingState(null);
    setBandMoved(false);
    setScrubMs(null);
    setClipName(initNameRef.current || '');
    setShowEditor(false);
    setErrorText('');
    setResult(null);
    setStage(null);
    setProgress(0);
  }, [setDraggingState, syncTimes, visible]);

  const clearLoopPreviewIfActive = useCallback(() => {
    const st = usePlayerStore.getState();
    if (st.abLoopStart == null && st.abLoopEnd == null) return;
    if (st.clipPreview != null || st.state === 'playing') {
      const previewSt = st.clipPreview ? st : beginPreview();
      previewSt.clearAbLoop();
    }
  }, [beginPreview]);

  const liveSeek = useCallback(
    (ms: number, force = false) => {
      const now = Date.now();
      if (!force && now - lastSeekAtRef.current < 90) return;
      lastSeekAtRef.current = now;
      const sec = Number.isFinite(ms) ? Math.max(0.001, ms / 1000) : 0.001;
      const st = beginPreview();
      if (st.abLoopStart != null || st.abLoopEnd != null) st.clearAbLoop();
      st.setSeekTarget(sec);
    },
    [beginPreview],
  );

  const canZoom = zoomLevels.length > 1;
  const activeZoomMs = zoomLevels.includes(zoomWindowMs) ? zoomWindowMs : 0;
  const isZoomed = activeZoomMs > 0 && durationMs > 0;

  const winSpan = useMemo(() => {
    if (!durationMs) return Math.max(60_000, endMs - startMs);
    if (!isZoomed) return durationMs;
    return Math.min(activeZoomMs, durationMs);
  }, [activeZoomMs, durationMs, endMs, isZoomed, startMs]);

  const winStart = useMemo(() => {
    if (!durationMs || !isZoomed) return 0;
    const half = winSpan / 2;
    return clamp(zoomCenterMs - half, 0, Math.max(0, durationMs - winSpan));
  }, [durationMs, isZoomed, winSpan, zoomCenterMs]);

  viewRef.current = {
    winStart,
    winSpan,
    innerWidth: Math.max(1, innerWidth),
    zoomed: isZoomed,
  };

  const maybeRecenterZoom = useCallback((focusMs: number) => {
    const { winStart: ws, winSpan: span, zoomed } = viewRef.current;
    const { durationMs: dur } = rangeRef.current;
    if (!zoomed || span <= 0) return;
    const edgeMargin = span * 0.14;
    if (focusMs < ws + edgeMargin || focusMs > ws + span - edgeMargin) {
      const half = span / 2;
      setZoomCenterMs(dur > 0 ? clamp(focusMs, half, Math.max(half, dur - half)) : focusMs);
    }
  }, []);

  const leftResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !busyRef.current,
        onMoveShouldSetPanResponder: () => !busyRef.current,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          dragOriginRef.current = {
            ...dragOriginRef.current,
            startMs: rangeRef.current.startMs,
            endMs: rangeRef.current.endMs,
          };
          setDraggingState('start');
          setActiveEdge('start');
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
          setDraggingState(null);
          maybeRecenterZoom(next);
          liveSeek(next, true);
        },
        onPanResponderTerminate: () => {
          setDraggingState(null);
        },
      }),
    [liveSeek, maybeRecenterZoom, setDraggingState],
  );

  const rightResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !busyRef.current,
        onMoveShouldSetPanResponder: () => !busyRef.current,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          dragOriginRef.current = {
            ...dragOriginRef.current,
            startMs: rangeRef.current.startMs,
            endMs: rangeRef.current.endMs,
          };
          setDraggingState('end');
          setActiveEdge('end');
          setResult(null);
          setErrorText('');
        },
        onPanResponderMove: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { startMs: s, durationMs: dur } = rangeRef.current;
          const deltaMs = (gesture.dx / w) * span;
          const hi = dur > 0 ? dur : s + Math.max(span * 4, 300_000);
          const next = clamp(Math.round(dragOriginRef.current.endMs + deltaMs), s + MIN_GAP_MS, hi);
          setEndMs(next);
          setEndText(fmtSec(next));
          liveSeek(next);
        },
        onPanResponderRelease: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { startMs: s, durationMs: dur } = rangeRef.current;
          const deltaMs = (gesture.dx / w) * span;
          const hi = dur > 0 ? dur : s + Math.max(span * 4, 300_000);
          const next = clamp(Math.round(dragOriginRef.current.endMs + deltaMs), s + MIN_GAP_MS, hi);
          setEndMs(next);
          setEndText(fmtSec(next));
          setDraggingState(null);
          maybeRecenterZoom(next);
          liveSeek(next, true);
        },
        onPanResponderTerminate: () => {
          setDraggingState(null);
        },
      }),
    [liveSeek, maybeRecenterZoom, setDraggingState],
  );

  const bandResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !busyRef.current,
        onMoveShouldSetPanResponder: () => !busyRef.current,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: (evt) => {
          dragOriginRef.current = {
            ...dragOriginRef.current,
            startMs: rangeRef.current.startMs,
            endMs: rangeRef.current.endMs,
            tapX: evt.nativeEvent.locationX,
            bandMoved: false,
          };
          setDraggingState('band');
          setBandMoved(false);
          setResult(null);
          setErrorText('');
        },
        onPanResponderMove: (_, gesture) => {
          if (!dragOriginRef.current.bandMoved && Math.abs(gesture.dx) <= 4) return;
          if (!dragOriginRef.current.bandMoved) {
            dragOriginRef.current.bandMoved = true;
            setBandMoved(true);
          }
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
          const { winStart: ws, winSpan: span, innerWidth: w } = viewRef.current;
          const { durationMs: dur, startMs: curStart } = rangeRef.current;
          if (!dragOriginRef.current.bandMoved && Math.abs(gesture.dx) <= 4) {
            setDraggingState(null);
            setBandMoved(false);
            if (w > 0 && dur > 0) {
              const startPx = span > 0 ? clamp((curStart - ws) / span, 0, 1) * w : 0;
              const ratio = clamp((startPx + dragOriginRef.current.tapX) / w, 0, 1);
              const targetMs = clamp(Math.round(ws + ratio * span), 0, dur);
              liveSeek(targetMs, true);
            }
            return;
          }
          const len = dragOriginRef.current.endMs - dragOriginRef.current.startMs;
          const deltaMs = (gesture.dx / w) * span;
          const maxStart = dur > 0 ? Math.max(0, dur - len) : dragOriginRef.current.startMs + span;
          const nextStart = clamp(Math.round(dragOriginRef.current.startMs + deltaMs), 0, maxStart);
          const nextEnd = nextStart + len;
          setStartMs(nextStart);
          setEndMs(nextEnd);
          setStartText(fmtSec(nextStart));
          setEndText(fmtSec(nextEnd));
          setDraggingState(null);
          setBandMoved(false);
          maybeRecenterZoom(Math.round((nextStart + nextEnd) / 2));
          liveSeek(nextStart, true);
        },
        onPanResponderTerminate: () => {
          setDraggingState(null);
          setBandMoved(false);
        },
      }),
    [liveSeek, maybeRecenterZoom, setDraggingState],
  );

  const scrubResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !busyRef.current,
        onMoveShouldSetPanResponder: () => !busyRef.current,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: (evt) => {
          const { winStart: ws, winSpan: span, innerWidth: w } = viewRef.current;
          const { durationMs: dur } = rangeRef.current;
          if (w <= 0 || dur <= 0) return;
          const ratio = clamp(evt.nativeEvent.locationX / w, 0, 1);
          const rawMs = clamp(Math.round(ws + ratio * span), 0, dur);
          dragOriginRef.current = { ...dragOriginRef.current, scrubStartMs: rawMs };
          setDraggingState('scrub');
          setScrubMs(rawMs);
          liveSeek(rawMs, true);
        },
        onPanResponderMove: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { durationMs: dur } = rangeRef.current;
          if (w <= 0 || dur <= 0) return;
          const next = clamp(
            Math.round(dragOriginRef.current.scrubStartMs + (gesture.dx / w) * span),
            0,
            dur,
          );
          setScrubMs(next);
          liveSeek(next);
        },
        onPanResponderRelease: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { durationMs: dur } = rangeRef.current;
          setDraggingState(null);
          setScrubMs(null);
          if (w <= 0 || dur <= 0) return;
          const next = clamp(
            Math.round(dragOriginRef.current.scrubStartMs + (gesture.dx / w) * span),
            0,
            dur,
          );
          maybeRecenterZoom(next);
          liveSeek(next, true);
        },
        onPanResponderTerminate: () => {
          setDraggingState(null);
          setScrubMs(null);
        },
      }),
    [liveSeek, maybeRecenterZoom, setDraggingState],
  );

  const playheadResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !busyRef.current,
        onMoveShouldSetPanResponder: () => !busyRef.current,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          const { durationMs: dur } = rangeRef.current;
          const safePos = Number.isFinite(positionRef.current) ? positionRef.current : 0;
          const originMs = dur > 0 ? clamp(Math.round(safePos * 1000), 0, dur) : 0;
          dragOriginRef.current = { ...dragOriginRef.current, scrubStartMs: originMs };
          setDraggingState('scrub');
          setScrubMs(originMs);
        },
        onPanResponderMove: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { durationMs: dur } = rangeRef.current;
          if (w <= 0 || dur <= 0) return;
          const next = clamp(
            Math.round(dragOriginRef.current.scrubStartMs + (gesture.dx / w) * span),
            0,
            dur,
          );
          setScrubMs(next);
          liveSeek(next);
        },
        onPanResponderRelease: (_, gesture) => {
          const { winSpan: span, innerWidth: w } = viewRef.current;
          const { durationMs: dur } = rangeRef.current;
          setDraggingState(null);
          setScrubMs(null);
          if (w <= 0 || dur <= 0) return;
          const next = clamp(
            Math.round(dragOriginRef.current.scrubStartMs + (gesture.dx / w) * span),
            0,
            dur,
          );
          maybeRecenterZoom(next);
          liveSeek(next, true);
        },
        onPanResponderTerminate: () => {
          setDraggingState(null);
          setScrubMs(null);
        },
      }),
    [liveSeek, maybeRecenterZoom, setDraggingState],
  );

  const handleCycleZoom = useCallback(() => {
    const idx = zoomLevels.indexOf(activeZoomMs);
    const next = zoomLevels[(idx + 1) % zoomLevels.length] ?? 0;
    if (next > 0 && durationMs > 0) {
      const len = endMs - startMs;
      const focusMs =
        len <= next * 0.85
          ? Math.round((startMs + endMs) / 2)
          : activeEdge === 'start'
            ? startMs
            : endMs;
      const half = Math.min(next, durationMs) / 2;
      setZoomCenterMs(clamp(focusMs, half, Math.max(half, durationMs - half)));
    }
    setZoomWindowMs(next);
  }, [activeEdge, activeZoomMs, durationMs, endMs, startMs, zoomLevels]);

  const handlePanZoom = useCallback(
    (direction: -1 | 1) => {
      if (!durationMs || !isZoomed) return;
      const panStep = Math.max(1000, Math.round(winSpan * 0.4));
      const half = winSpan / 2;
      const nextCenter = clamp(
        winStart + half + direction * panStep,
        half,
        Math.max(half, durationMs - half),
      );
      setZoomCenterMs(Math.round(nextCenter));
    },
    [durationMs, isZoomed, winSpan, winStart],
  );

  const handleJumpToPlayhead = useCallback(() => {
    if (!durationMs || !isZoomed) return;
    const safePos = Number.isFinite(position) ? Math.max(0, position) : 0;
    const rawMs = draggingRef.current === 'scrub' && scrubMs != null ? scrubMs : safePos * 1000;
    const targetMs = clamp(Math.round(rawMs), 0, durationMs);
    const half = winSpan / 2;
    setZoomCenterMs(clamp(targetMs, half, Math.max(half, durationMs - half)));
  }, [durationMs, isZoomed, position, scrubMs, winSpan]);

  const handleSelectEdge = useCallback(
    (edge: 'start' | 'end') => {
      setActiveEdge(edge);
      const targetMs = edge === 'start' ? startMs : endMs;
      maybeRecenterZoom(targetMs);
      liveSeek(targetMs, true);
    },
    [endMs, liveSeek, maybeRecenterZoom, startMs],
  );

  const handleTogglePlay = useCallback(() => {
    const st = usePlayerStore.getState();
    st.setState(st.state === 'playing' ? 'paused' : 'playing');
  }, []);

  const handleSetStartNow = useCallback(() => {
    setResult(null);
    setErrorText('');
    setActiveEdge('start');
    clearLoopPreviewIfActive();
    const pos = usePlayerStore.getState().position;
    const rawNow = Math.round((Number.isFinite(pos) ? Math.max(0, pos) : 0) * 1000);
    const nowMs = durationMs > 0 ? Math.min(rawNow, Math.max(0, durationMs - MIN_GAP_MS)) : rawNow;
    let nextEnd = endMs;
    if (nextEnd - nowMs < MIN_GAP_MS) {
      nextEnd = durationMs > 0 ? Math.min(durationMs, nowMs + 30_000) : nowMs + 30_000;
    }
    syncTimes(nowMs, nextEnd);
    maybeRecenterZoom(nowMs);
  }, [clearLoopPreviewIfActive, durationMs, endMs, maybeRecenterZoom, syncTimes]);

  const handleSetEndNow = useCallback(() => {
    setResult(null);
    setErrorText('');
    setActiveEdge('end');
    clearLoopPreviewIfActive();
    const pos = usePlayerStore.getState().position;
    const rawNow = Math.round((Number.isFinite(pos) ? Math.max(0, pos) : 0) * 1000);
    const nowMs =
      durationMs > 0 ? clamp(rawNow, MIN_GAP_MS, durationMs) : Math.max(MIN_GAP_MS, rawNow);
    let nextStart = startMs;
    if (nowMs - nextStart < MIN_GAP_MS) {
      nextStart = Math.max(0, nowMs - 30_000);
    }
    syncTimes(nextStart, nowMs);
    maybeRecenterZoom(nowMs);
  }, [clearLoopPreviewIfActive, durationMs, maybeRecenterZoom, startMs, syncTimes]);

  const handleQuickDur = useCallback(
    (sec: number) => {
      setResult(null);
      setErrorText('');
      clearLoopPreviewIfActive();
      const rawEnd = startMs + sec * 1000;
      const nextEnd = durationMs > 0 ? Math.min(durationMs, rawEnd) : rawEnd;
      const nextStart =
        nextEnd - startMs < MIN_GAP_MS && durationMs >= MIN_GAP_MS
          ? Math.max(0, nextEnd - sec * 1000)
          : startMs;
      syncTimes(nextStart, nextEnd);
      const half = winSpan / 2;
      if (isZoomed && durationMs > 0) {
        setZoomCenterMs(
          clamp(Math.round((nextStart + nextEnd) / 2), half, Math.max(half, durationMs - half)),
        );
      }
    },
    [clearLoopPreviewIfActive, durationMs, isZoomed, startMs, syncTimes, winSpan],
  );

  const handlePreviewLoop = useCallback(() => {
    const st = usePlayerStore.getState();
    if (st.abLoopStart != null && st.abLoopEnd != null && st.state === 'playing') {
      st.clearAbLoop();
      st.setState('paused');
      return;
    }
    if (durationMs <= 0) return;
    const v = validateTrimInput(startText, endText, durationMs);
    if (!v.ok) {
      setErrorText(t(v.reason));
      return;
    }
    const previewSt = beginPreview();
    previewSt.setAbLoopStart(v.startMs / 1000);
    previewSt.setAbLoopEnd(v.endMs / 1000);
    previewSt.setSeekTarget(Math.max(0.001, v.startMs / 1000));
    previewSt.setState('playing');
  }, [beginPreview, durationMs, endText, startText, t]);

  const applyTypedStart = useCallback(
    (text: string) => {
      setResult(null);
      setErrorText('');
      setActiveEdge('start');
      setStartText(text);
      const parsed = parseClockToMs(text);
      if (parsed != null) {
        clearLoopPreviewIfActive();
        const withinDuration = durationMs === 0 || parsed <= durationMs;
        const clamped =
          durationMs > 0
            ? clamp(parsed, 0, Math.max(0, durationMs - MIN_GAP_MS))
            : Math.max(0, parsed);
        setStartMs(clamped);
        if (withinDuration && clamped > endMs - MIN_GAP_MS) {
          const nextEnd =
            durationMs > 0 ? Math.min(durationMs, clamped + 30_000) : clamped + 30_000;
          setEndMs(nextEnd);
          setEndText(fmtSec(nextEnd));
        }
        maybeRecenterZoom(clamped);
      }
    },
    [clearLoopPreviewIfActive, durationMs, endMs, maybeRecenterZoom],
  );

  const applyTypedEnd = useCallback(
    (text: string) => {
      setResult(null);
      setErrorText('');
      setActiveEdge('end');
      setEndText(text);
      const parsed = parseClockToMs(text);
      if (parsed != null) {
        clearLoopPreviewIfActive();
        const clamped =
          durationMs > 0 ? clamp(parsed, MIN_GAP_MS, durationMs) : Math.max(MIN_GAP_MS, parsed);
        setEndMs(clamped);
        maybeRecenterZoom(clamped);
      }
    },
    [clearLoopPreviewIfActive, durationMs, maybeRecenterZoom],
  );

  const shiftTime = useCallback(
    (which: 'start' | 'end', deltaSec: number) => {
      setResult(null);
      setErrorText('');
      setActiveEdge(which);
      clearLoopPreviewIfActive();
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
    [clearLoopPreviewIfActive, durationMs, endMs, liveSeek, maybeRecenterZoom, startMs],
  );

  const handleExport = useCallback(() => {
    if (abortRef.current) return;
    setDraggingState(null);
    setBandMoved(false);
    setScrubMs(null);
    const v = validateTrimInput(startText, endText, durationMs);
    if (!v.ok) {
      setErrorText(t(v.reason));
      return;
    }
    const mode = clipMode;
    const reqDur = v.endMs - v.startMs;
    const exportTitle = clipName.trim() || name || 'clip';
    Keyboard.dismiss();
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
  }, [clipMode, clipName, durationMs, endText, name, setDraggingState, source, startText, t]);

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

  const valid = validateTrimInput(startText, endText, durationMs);
  const clipLenMs = valid.ok ? valid.endMs - valid.startMs : 0;
  const isLongClip = valid.ok && clipLenMs > LONG_CLIP_WARN_MS;
  const isLoopPreviewing = abLoopStart != null && abLoopEnd != null && playState === 'playing';
  const canPreview = isLoopPreviewing || (valid.ok && durationMs > 0);

  const safePosition = Number.isFinite(position) ? Math.max(0, position) : 0;
  const rawPlayMs = dragging === 'scrub' && scrubMs != null ? scrubMs : safePosition * 1000;
  const startRatio = winSpan > 0 ? clamp((startMs - winStart) / winSpan, 0, 1) : 0;
  const endRatio = winSpan > 0 ? clamp((endMs - winStart) / winSpan, 0, 1) : 1;
  const playRatio = winSpan > 0 ? clamp((rawPlayMs - winStart) / winSpan, 0, 1) : 0;
  const startLeft = innerWidth * startRatio;
  const endLeft = innerWidth * endRatio;
  const selWidth = Math.max(0, endLeft - startLeft);
  const playLeft = innerWidth * playRatio;

  const playheadOffscreen: 'left' | 'right' | null =
    isZoomed && durationMs > 0
      ? rawPlayMs < winStart
        ? 'left'
        : rawPlayMs > winStart + winSpan
          ? 'right'
          : null
      : null;

  const canPanLeft = isZoomed && winStart > 0;
  const canPanRight = isZoomed && winStart + winSpan < durationMs;
  const zoomTextLabel = activeZoomMs > 0 ? formatZoomLabel(activeZoomMs) : t('全片');
  const activeEdgeLabel = activeEdge === 'start' ? t('起点') : t('终点');

  const bubbleInfo = (() => {
    if (!outerWidth || !dragging) return null;
    if (dragging === 'start') {
      return {
        text: fmtSec(startMs),
        left: clamp(HANDLE_W / 2 + startLeft - BUBBLE_W / 2, 0, Math.max(0, outerWidth - BUBBLE_W)),
        width: BUBBLE_W,
        accent: true,
      };
    }
    if (dragging === 'end') {
      return {
        text: fmtSec(endMs),
        left: clamp(
          HANDLE_W + endLeft + HANDLE_W / 2 - BUBBLE_W / 2,
          0,
          Math.max(0, outerWidth - BUBBLE_W),
        ),
        width: BUBBLE_W,
        accent: true,
      };
    }
    if (dragging === 'scrub') {
      return {
        text: fmtSec(rawPlayMs),
        left: clamp(HANDLE_W + playLeft - BUBBLE_W / 2, 0, Math.max(0, outerWidth - BUBBLE_W)),
        width: BUBBLE_W,
        accent: false,
      };
    }
    if (dragging === 'band' && bandMoved) {
      return {
        text: `${fmtSec(startMs)}–${fmtSec(endMs)}`,
        left: clamp(
          HANDLE_W + startLeft + selWidth / 2 - BAND_BUBBLE_W / 2,
          0,
          Math.max(0, outerWidth - BAND_BUBBLE_W),
        ),
        width: BAND_BUBBLE_W,
        accent: true,
      };
    }
    return null;
  })();

  const stageLabel =
    stage === 'downloading'
      ? t('正在下载片段')
      : stage === 'muxing'
        ? t('正在合成片段')
        : t('正在导出');

  const screenH = Platform.OS === 'android' ? Dimensions.get('screen').height : winH;
  const keyboardTop = Platform.OS === 'android' ? Keyboard.metrics()?.screenY : undefined;
  const overlap =
    keyboardTop != null && keyboard > 0 ? clamp(screenH - keyboardTop, 0, keyboard) : keyboard;
  const message = errorText || (!valid.ok ? t(valid.reason) : '');

  const formatSwitch = (
    <View style={styles.modeSwitch}>
      {(['video', 'audio'] as const).map((m) => {
        const active = clipMode === m;
        return (
          <ScalePressable
            key={m}
            disabled={busy}
            hitSlop={HIT_SLOP_CHIP}
            accessibilityRole="tab"
            accessibilityState={{ selected: active, disabled: busy }}
            haptic="selection"
            onPress={() => {
              if (active) return;
              setResult(null);
              setClipMode(m);
            }}
            style={[
              styles.modePill,
              narrow && styles.flexItem,
              active ? styles.modePillActive : null,
            ]}
          >
            <Text style={[styles.modeText, active ? styles.modeTextActive : null]}>
              {m === 'video' ? 'MP4' : 'M4A'}
            </Text>
          </ScalePressable>
        );
      })}
    </View>
  );

  const controls = (
    <>
      {/* Row 1: Compact Header + MP4/M4A + Editor + Close */}
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <MaterialCommunityIcons name="content-cut" size={15} color={ACCENT} />
          <Text numberOfLines={1} style={styles.title}>
            {t('裁剪片段')}
          </Text>
          {!narrow ? formatSwitch : null}
        </View>
        <View style={styles.headerRight}>
          <ScalePressable
            disabled={busy}
            hitSlop={HIT_SLOP_BTN}
            accessibilityRole="button"
            accessibilityLabel={t('编辑名称与时间')}
            haptic="selection"
            onPress={() => setShowEditor((v) => !v)}
            style={[styles.iconBtn, showEditor ? styles.iconBtnActive : null]}
          >
            <MaterialCommunityIcons
              name="pencil-outline"
              size={17}
              color={showEditor ? ACCENT : 'rgba(255,255,255,0.82)'}
            />
          </ScalePressable>
          <ScalePressable
            hitSlop={HIT_SLOP_BTN}
            accessibilityRole="button"
            accessibilityLabel={t('关闭裁剪')}
            haptic="selection"
            onPress={handleClose}
            style={styles.iconBtn}
          >
            <MaterialCommunityIcons name="close" size={19} color="rgba(255,255,255,0.88)" />
          </ScalePressable>
        </View>
      </View>

      {narrow ? formatSwitch : null}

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
          <View style={[styles.editorTimeRow, compact && styles.stackedTimes]}>
            {compact ? <Text style={styles.edgeLabelText}>{t('开始时间')}</Text> : null}
            <View style={[styles.editorTimeCol, !compact && styles.flexItem]}>
              <ScalePressable
                disabled={busy}
                hitSlop={HIT_SLOP_BTN}
                accessibilityRole="button"
                accessibilityLabel={t('{time}减少 1 秒', { time: t('开始时间') })}
                onPress={() => shiftTime('start', -1)}
                style={styles.editorNudgeBtn}
              >
                <Text style={styles.editorNudgeText}>−1s</Text>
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
                hitSlop={HIT_SLOP_BTN}
                accessibilityRole="button"
                accessibilityLabel={t('{time}增加 1 秒', { time: t('开始时间') })}
                onPress={() => shiftTime('start', 1)}
                style={styles.editorNudgeBtn}
              >
                <Text style={styles.editorNudgeText}>+1s</Text>
              </ScalePressable>
            </View>
            {!compact ? <Text style={styles.timeDash}>→</Text> : null}
            {compact ? <Text style={styles.edgeLabelText}>{t('结束时间')}</Text> : null}
            <View style={[styles.editorTimeCol, !compact && styles.flexItem]}>
              <ScalePressable
                disabled={busy}
                hitSlop={HIT_SLOP_BTN}
                accessibilityRole="button"
                accessibilityLabel={t('{time}减少 1 秒', { time: t('结束时间') })}
                onPress={() => shiftTime('end', -1)}
                style={styles.editorNudgeBtn}
              >
                <Text style={styles.editorNudgeText}>−1s</Text>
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
                hitSlop={HIT_SLOP_BTN}
                accessibilityRole="button"
                accessibilityLabel={t('{time}增加 1 秒', { time: t('结束时间') })}
                onPress={() => shiftTime('end', 1)}
                style={styles.editorNudgeBtn}
              >
                <Text style={styles.editorNudgeText}>+1s</Text>
              </ScalePressable>
            </View>
          </View>
        </View>
      ) : null}

      {/* Row 2: Three-section Start / Duration + Zoom / End bar */}
      <View style={[styles.timelineMeta, styles.wrapRow]}>
        <ScalePressable
          disabled={busy}
          hitSlop={HIT_SLOP_BTN}
          haptic="selection"
          accessibilityRole="button"
          accessibilityState={{ selected: activeEdge === 'start', disabled: busy }}
          onPress={() => handleSelectEdge('start')}
          style={[styles.edgePill, activeEdge === 'start' ? styles.edgePillActive : null]}
        >
          <Text style={[styles.edgeLabel, activeEdge === 'start' ? styles.edgeLabelActive : null]}>
            {t('起点')}
          </Text>
          <Text numberOfLines={1} style={styles.edgeTime}>
            {fmtSec(startMs)}
          </Text>
        </ScalePressable>

        <View style={styles.centerMeta}>
          <Text style={styles.lenBadge}>{valid.ok ? fmtSec(clipLenMs) : '—'}</Text>
          {canZoom ? (
            <View style={styles.zoomGroup}>
              {isZoomed ? (
                <ScalePressable
                  disabled={busy || !canPanLeft}
                  hitSlop={HIT_SLOP_BTN}
                  haptic="selection"
                  accessibilityRole="button"
                  accessibilityLabel={t('窗口左移')}
                  onPress={() => handlePanZoom(-1)}
                  style={[styles.panBtn, !canPanLeft ? styles.disabled : null]}
                >
                  <MaterialCommunityIcons name="chevron-left" size={16} color="#FFFFFF" />
                </ScalePressable>
              ) : null}
              <ScalePressable
                disabled={busy}
                hitSlop={HIT_SLOP_BTN}
                haptic="selection"
                accessibilityRole="button"
                accessibilityLabel={t('切换时间轴缩放')}
                onPress={handleCycleZoom}
                style={[styles.zoomPill, isZoomed ? styles.zoomPillActive : null]}
              >
                <MaterialCommunityIcons
                  name={isZoomed ? 'magnify-plus-outline' : 'fit-to-screen-outline'}
                  size={13}
                  color={isZoomed ? ACCENT : 'rgba(255,255,255,0.85)'}
                />
                <Text style={[styles.zoomText, isZoomed ? styles.zoomTextActive : null]}>
                  {zoomTextLabel}
                </Text>
              </ScalePressable>
              {isZoomed ? (
                <ScalePressable
                  disabled={busy || !canPanRight}
                  hitSlop={HIT_SLOP_BTN}
                  haptic="selection"
                  accessibilityRole="button"
                  accessibilityLabel={t('窗口右移')}
                  onPress={() => handlePanZoom(1)}
                  style={[styles.panBtn, !canPanRight ? styles.disabled : null]}
                >
                  <MaterialCommunityIcons name="chevron-right" size={16} color="#FFFFFF" />
                </ScalePressable>
              ) : null}
            </View>
          ) : null}
        </View>

        <ScalePressable
          disabled={busy}
          hitSlop={HIT_SLOP_BTN}
          haptic="selection"
          accessibilityRole="button"
          accessibilityState={{ selected: activeEdge === 'end', disabled: busy }}
          onPress={() => handleSelectEdge('end')}
          style={[styles.edgePill, activeEdge === 'end' ? styles.edgePillActive : null]}
        >
          <Text style={[styles.edgeLabel, activeEdge === 'end' ? styles.edgeLabelActive : null]}>
            {t('终点')}
          </Text>
          <Text numberOfLines={1} style={styles.edgeTime}>
            {fmtSec(endMs)}
          </Text>
        </ScalePressable>
      </View>

      {/* Row 3: High-precision dual-handle + scrubbable timeline */}
      <View
        style={[styles.trackArea, isLandscape ? styles.trackAreaLandscape : null]}
        onLayout={handleTrackLayout}
      >
        <View
          {...scrubResponder.panHandlers}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={t('拖动调整播放位置')}
          accessibilityValue={{ text: fmtSec(rawPlayMs) }}
          style={[styles.trackBase, isLandscape ? styles.trackBaseLandscape : null]}
        >
          {innerWidth > 0 ? (
            <>
              <View pointerEvents="none" style={[styles.dimMask, { left: 0, width: startLeft }]} />
              <View
                pointerEvents="none"
                style={[
                  styles.dimMask,
                  { left: endLeft, width: Math.max(0, innerWidth - endLeft) },
                ]}
              />
              <View
                {...bandResponder.panHandlers}
                accessible
                accessibilityRole="adjustable"
                accessibilityLabel={t('拖动平移裁剪区间')}
                accessibilityValue={{ text: `${startText} - ${endText}` }}
                style={[
                  styles.selectionBand,
                  dragging === 'band' && bandMoved ? styles.selectionBandActive : null,
                  { left: startLeft, width: selWidth },
                ]}
              />
              {playheadOffscreen == null ? (
                <View pointerEvents="none" style={[styles.playhead, { left: playLeft }]} />
              ) : null}
            </>
          ) : null}
        </View>

        {innerWidth > 0 ? (
          <>
            {playheadOffscreen == null ? (
              <View
                {...playheadResponder.panHandlers}
                hitSlop={HIT_SLOP_KNOB}
                accessible={false}
                style={[
                  styles.playheadKnobWrap,
                  dragging === 'scrub' ? styles.playheadKnobActive : null,
                  { left: HANDLE_W + playLeft - 7 },
                ]}
              >
                <View style={styles.playheadDot} />
              </View>
            ) : (
              <ScalePressable
                hitSlop={HIT_SLOP_BTN}
                haptic="selection"
                accessibilityRole="button"
                accessibilityLabel={t('定位到播放头')}
                onPress={handleJumpToPlayhead}
                style={[
                  styles.offscreenPill,
                  playheadOffscreen === 'left'
                    ? styles.offscreenPillLeft
                    : styles.offscreenPillRight,
                ]}
              >
                {playheadOffscreen === 'left' ? (
                  <MaterialCommunityIcons name="chevron-left" size={12} color="#FFFFFF" />
                ) : null}
                <Text style={styles.offscreenText}>{fmtSec(rawPlayMs)}</Text>
                {playheadOffscreen === 'right' ? (
                  <MaterialCommunityIcons name="chevron-right" size={12} color="#FFFFFF" />
                ) : null}
              </ScalePressable>
            )}

            <View
              {...leftResponder.panHandlers}
              hitSlop={HIT_SLOP_HANDLE}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={t('拖动调整裁剪起点')}
              accessibilityValue={{ text: startText }}
              accessibilityState={{ disabled: busy }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (busy) return;
                if (nativeEvent.actionName === 'increment') shiftTime('start', 1);
                if (nativeEvent.actionName === 'decrement') shiftTime('start', -1);
              }}
              style={[
                styles.handle,
                styles.handleLeft,
                isLandscape ? styles.handleLandscape : null,
                dragging === 'start' ? styles.handleActive : null,
                { left: startLeft },
              ]}
            >
              <View style={styles.handleGripRow}>
                <View style={styles.handleGripBar} />
                <View style={styles.handleGripBar} />
              </View>
            </View>

            <View
              {...rightResponder.panHandlers}
              hitSlop={HIT_SLOP_HANDLE}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={t('拖动调整裁剪终点')}
              accessibilityValue={{ text: endText }}
              accessibilityState={{ disabled: busy }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (busy) return;
                if (nativeEvent.actionName === 'increment') shiftTime('end', 1);
                if (nativeEvent.actionName === 'decrement') shiftTime('end', -1);
              }}
              style={[
                styles.handle,
                styles.handleRight,
                isLandscape ? styles.handleLandscape : null,
                dragging === 'end' ? styles.handleActive : null,
                { left: HANDLE_W + endLeft },
              ]}
            >
              <View style={styles.handleGripRow}>
                <View style={styles.handleGripBar} />
                <View style={styles.handleGripBar} />
              </View>
            </View>

            {bubbleInfo ? (
              <View
                pointerEvents="none"
                style={[
                  styles.dragBubble,
                  bubbleInfo.accent ? styles.dragBubbleAccent : styles.dragBubbleNeutral,
                  { left: bubbleInfo.left, width: bubbleInfo.width },
                ]}
              >
                <Text numberOfLines={1} style={styles.dragBubbleText}>
                  {bubbleInfo.text}
                </Text>
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      {message ? (
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {message}
        </Text>
      ) : null}
      {!message && isLongClip ? (
        <Text style={styles.warnText}>
          {t('片段超过 10 分钟，在线导出可能较慢或占用较多空间。')}
        </Text>
      ) : null}

      {/* Row 4 & 5: Result OR Busy OR Compact Mark/Nudge + Quick/Preview/Export */}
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
                hitSlop={HIT_SLOP_BTN}
                haptic="selection"
                onPress={handleSaveGallery}
                style={[styles.secondaryBtn, saving ? styles.disabled : null]}
              >
                <Text style={styles.secondaryBtnText}>{t('存相册')}</Text>
              </ScalePressable>
            ) : null}
            <ScalePressable
              hitSlop={HIT_SLOP_BTN}
              haptic="selection"
              onPress={handleShare}
              style={styles.exportBtn}
            >
              <Text style={styles.exportBtnText}>{t('分享')}</Text>
            </ScalePressable>
            <ScalePressable
              hitSlop={HIT_SLOP_BTN}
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
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={stageLabel}
            accessibilityValue={
              progress > 0
                ? { min: 0, max: 100, now: Math.min(100, Math.round(progress * 100)) }
                : undefined
            }
            style={styles.busyLeft}
          >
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
            hitSlop={HIT_SLOP_BTN}
            haptic="selection"
            onPress={() => abortRef.current?.abort()}
            style={styles.secondaryBtn}
          >
            <Text style={styles.secondaryBtnText}>{t('取消')}</Text>
          </ScalePressable>
        </View>
      ) : (
        <>
          {/* Mark & direct fine-nudge bar (wraps cleanly on narrow screens or H:MM:SS replays) */}
          <View style={[styles.actionRow, styles.wrapRow]}>
            <ScalePressable
              hitSlop={HIT_SLOP_BTN}
              accessibilityRole="button"
              accessibilityLabel={playState === 'playing' ? t('暂停') : t('播放')}
              haptic="selection"
              onPress={handleTogglePlay}
              style={styles.playTimePill}
            >
              <MaterialCommunityIcons
                name={playState === 'playing' ? 'pause' : 'play'}
                size={15}
                color="#FFFFFF"
              />
              <Text numberOfLines={1} style={styles.playTimeText}>
                {fmtSec(rawPlayMs)}
              </Text>
            </ScalePressable>

            <View style={styles.markGroup}>
              <ScalePressable
                hitSlop={HIT_SLOP_CHIP}
                haptic="selection"
                onPress={handleSetStartNow}
                style={[styles.markChip, activeEdge === 'start' ? styles.markChipActive : null]}
              >
                <Text style={styles.markChipText}>{t('设起点')}</Text>
              </ScalePressable>
              <ScalePressable
                hitSlop={HIT_SLOP_CHIP}
                haptic="selection"
                onPress={handleSetEndNow}
                style={[styles.markChip, activeEdge === 'end' ? styles.markChipActive : null]}
              >
                <Text style={styles.markChipText}>{t('设终点')}</Text>
              </ScalePressable>
            </View>

            <View style={styles.nudgeGroup}>
              {NUDGE_STEPS_SEC.map((delta) => {
                const label = delta < 0 ? `−${Math.abs(delta)}s` : `+${delta}s`;
                const a11y =
                  delta < 0
                    ? t('{time}减少 {n} 秒', { time: activeEdgeLabel, n: Math.abs(delta) })
                    : t('{time}增加 {n} 秒', { time: activeEdgeLabel, n: delta });
                return (
                  <ScalePressable
                    key={delta}
                    hitSlop={HIT_SLOP_CHIP}
                    haptic="selection"
                    accessibilityRole="button"
                    accessibilityLabel={a11y}
                    onPress={() => shiftTime(activeEdge, delta)}
                    style={styles.nudgeChip}
                  >
                    <Text style={styles.nudgeChipText}>{label}</Text>
                  </ScalePressable>
                );
              })}
            </View>
          </View>

          {/* Bottom primary action bar (no horizontal scroll) */}
          <View style={[styles.footerRow, wrapControls && styles.wrapRow]}>
            <View style={styles.quickGroup}>
              {QUICK_DURATIONS_SEC.map((sec) => {
                const active = valid.ok && Math.abs(clipLenMs - sec * 1000) < 500;
                return (
                  <ScalePressable
                    key={sec}
                    hitSlop={HIT_SLOP_CHIP}
                    haptic="selection"
                    onPress={() => handleQuickDur(sec)}
                    style={[styles.quickChip, active ? styles.quickChipActive : null]}
                  >
                    <Text
                      style={[styles.quickChipText, active ? styles.quickChipTextActive : null]}
                    >
                      {sec >= 60 ? `${sec / 60}m` : `${sec}s`}
                    </Text>
                  </ScalePressable>
                );
              })}
            </View>

            <View style={styles.primaryActions}>
              <ScalePressable
                hitSlop={HIT_SLOP_BTN}
                haptic="selection"
                disabled={!canPreview}
                accessibilityRole="button"
                accessibilityState={{
                  selected: isLoopPreviewing,
                  disabled: !canPreview,
                }}
                onPress={handlePreviewLoop}
                style={[
                  styles.previewBtn,
                  isLoopPreviewing ? styles.previewBtnActive : null,
                  !canPreview ? styles.disabled : null,
                ]}
              >
                <MaterialCommunityIcons
                  name={isLoopPreviewing ? 'stop-circle-outline' : 'play-circle-outline'}
                  size={15}
                  color={isLoopPreviewing ? ACCENT : '#FFFFFF'}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.previewBtnText,
                    isLoopPreviewing ? styles.previewBtnTextActive : null,
                  ]}
                >
                  {isLoopPreviewing ? t('停止预览') : t('预览')}
                </Text>
              </ScalePressable>

              <ScalePressable
                hitSlop={HIT_SLOP_BTN}
                disabled={!valid.ok}
                haptic="medium"
                onPress={handleExport}
                style={[styles.exportBtn, !valid.ok ? styles.disabled : null]}
              >
                <Text numberOfLines={1} style={styles.exportBtnText}>
                  {clipMode === 'audio' ? t('导出 M4A') : t('导出 MP4')}
                </Text>
              </ScalePressable>
            </View>
          </View>
        </>
      )}
    </>
  );

  return (
    <Animated.View
      entering={reduceMotion ? undefined : FadeInDown.duration(180)}
      exiting={reduceMotion ? undefined : FadeOutDown.duration(140)}
      style={[
        styles.dock,
        {
          backgroundColor: reduceTransparency ? '#111218' : 'rgba(14,15,21,0.92)',
          bottom: overlap,
          maxHeight: Math.max(0, winH - insets.top - overlap),
        },
      ]}
    >
      <ScrollView
        scrollEnabled={!dragging}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        nestedScrollEnabled
        bounces={false}
        contentContainerStyle={{
          gap: isLandscape ? 6 : 8,
          paddingTop: isLandscape ? 6 : 8,
          paddingBottom: keyboard > 0 ? 6 : Math.max(insets.bottom, isLandscape ? 6 : 10),
          paddingLeft: Math.max(12, insets.left),
          paddingRight: Math.max(12, insets.right),
        }}
      >
        {controls}
      </ScrollView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 42,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderCurve: 'continuous',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    overflow: 'hidden',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { flexShrink: 1, color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  modeSwitch: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderRadius: 9,
    padding: 2,
    gap: 2,
  },
  modePill: {
    minWidth: 42,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 9,
    borderRadius: 7,
  },
  modePillActive: { backgroundColor: '#FFFFFF' },
  modeText: { color: 'rgba(255,255,255,0.72)', fontSize: 11, fontWeight: '700' },
  modeTextActive: { color: '#14151C' },
  iconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnActive: { backgroundColor: ACCENT_SOFT },
  editorCard: {
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 12,
    padding: 8,
    gap: 6,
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
  stackedTimes: { flexDirection: 'column', alignItems: 'stretch' },
  flexItem: { flex: 1 },
  editorTimeCol: { flexDirection: 'row', alignItems: 'center', gap: 4 },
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
  editorNudgeBtn: {
    minWidth: 38,
    height: 34,
    paddingHorizontal: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorNudgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  edgeLabelText: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 11,
    fontWeight: '600',
  },
  timeDash: { color: 'rgba(255,255,255,0.5)', fontSize: 13, fontWeight: '600' },
  timelineMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  wrapRow: { flexWrap: 'wrap', rowGap: 6 },
  edgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: 9,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.10)',
  },
  edgePillActive: {
    backgroundColor: ACCENT_SOFT,
    borderColor: ACCENT,
  },
  edgeLabel: { color: 'rgba(255,255,255,0.62)', fontSize: 11, fontWeight: '600' },
  edgeLabelActive: { color: ACCENT },
  edgeTime: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  centerMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    flexShrink: 1,
  },
  zoomGroup: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  panBtn: {
    width: 26,
    height: 28,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lenBadge: {
    color: ACCENT,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  zoomPill: {
    height: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.11)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  zoomPillActive: {
    backgroundColor: ACCENT_SOFT,
    borderColor: 'rgba(255,94,138,0.55)',
  },
  zoomText: { color: 'rgba(255,255,255,0.88)', fontSize: 11, fontWeight: '600' },
  zoomTextActive: { color: ACCENT },
  trackArea: {
    height: 44,
    paddingHorizontal: HANDLE_W,
    justifyContent: 'center',
    position: 'relative',
    overflow: 'visible',
    zIndex: 12,
  },
  trackAreaLandscape: { height: 38 },
  trackBase: {
    height: 36,
    borderRadius: 7,
    backgroundColor: 'rgba(255,255,255,0.12)',
    overflow: 'hidden',
    position: 'relative',
  },
  trackBaseLandscape: { height: 30 },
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
  selectionBandActive: {
    backgroundColor: 'rgba(255, 94, 138, 0.34)',
  },
  playhead: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2.5,
    marginLeft: -1.25,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.7,
    shadowRadius: 2,
  },
  playheadKnobWrap: {
    position: 'absolute',
    top: -3,
    width: 14,
    height: 14,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 8,
  },
  playheadKnobActive: { transform: [{ scale: 1.25 }] },
  playheadDot: {
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: '#14151C',
  },
  offscreenPill: {
    position: 'absolute',
    top: -6,
    height: 26,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 1,
    paddingHorizontal: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.4)',
    zIndex: 9,
  },
  offscreenPillLeft: { left: HANDLE_W + 2 },
  offscreenPillRight: { right: HANDLE_W + 2 },
  offscreenText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  handle: {
    position: 'absolute',
    top: 0,
    width: HANDLE_W,
    height: 44,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 6,
  },
  handleLandscape: { height: 38 },
  handleLeft: { borderTopLeftRadius: 9, borderBottomLeftRadius: 9 },
  handleRight: { borderTopRightRadius: 9, borderBottomRightRadius: 9 },
  handleActive: {
    backgroundColor: ACCENT_ACTIVE,
    transform: [{ scale: 1.07 }],
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    zIndex: 10,
  },
  handleGripRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  handleGripBar: {
    width: 2,
    height: 16,
    borderRadius: 1,
    backgroundColor: '#FFFFFF',
  },
  dragBubble: {
    position: 'absolute',
    top: -32,
    height: 26,
    borderRadius: 8,
    backgroundColor: '#1B1D27',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
    borderWidth: 1,
    zIndex: 30,
    elevation: 8,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.45,
    shadowRadius: 4,
  },
  dragBubbleAccent: { borderColor: ACCENT },
  dragBubbleNeutral: { borderColor: 'rgba(255,255,255,0.75)' },
  dragBubbleText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  playTimePill: {
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  playTimeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  markGroup: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  markChip: {
    height: 32,
    paddingHorizontal: 8,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  markChipActive: {
    backgroundColor: ACCENT_SOFT,
    borderColor: 'rgba(255,94,138,0.55)',
  },
  markChipText: { color: '#FFFFFF', fontSize: 11, fontWeight: '600' },
  nudgeGroup: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  nudgeChip: {
    minWidth: 32,
    height: 32,
    paddingHorizontal: 5,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.11)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  nudgeChipText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  quickGroup: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  quickChip: {
    minWidth: 36,
    height: 32,
    paddingHorizontal: 8,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickChipActive: {
    backgroundColor: ACCENT_SOFT,
    borderColor: ACCENT,
  },
  quickChipText: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  quickChipTextActive: { color: ACCENT },
  primaryActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  previewBtn: {
    height: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.13)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    justifyContent: 'center',
  },
  previewBtnActive: {
    backgroundColor: ACCENT_SOFT,
    borderColor: ACCENT,
  },
  previewBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  previewBtnTextActive: { color: ACCENT },
  exportBtn: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  exportBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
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
  resultActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    justifyContent: 'flex-end',
  },
  errorText: { color: '#FF8599', fontSize: 12, fontWeight: '500' },
  warnText: { color: '#FFD074', fontSize: 12, fontWeight: '500' },
  disabled: { opacity: 0.45 },
});
