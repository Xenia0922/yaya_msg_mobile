import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { GlassSurface } from './GlassSurface';
import {
  computeScrollSegmentRects,
  computeSegmentedScrollTarget,
  resolveScrollPillTransition,
  type ScrollSegmentLayout,
  type SegmentRect,
} from '../utils/segmentedScrollLayout';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { isOfficialIosLiquidGlassSupported } from '../native/IosLiquidGlassView';
import { fontFamily, usePalette } from '../theme';
import { APPLE_SPRING_STANDARD } from '../theme/motion';
import { hapticSelection } from '../utils/haptics';

export interface GlassSegmentOption<T extends string> {
  key: T;
  label: string;

  dot?: boolean;
}

function SelectorCapsule({
  radius,
  dark,
  transparentTrack = false,
  officialGlass = false,
}: {
  radius: number;
  dark: boolean;
  transparentTrack?: boolean;
  officialGlass?: boolean;
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          borderRadius: radius,
          borderCurve: 'continuous',
          backgroundColor:
            officialGlass && transparentTrack
              ? dark
                ? 'rgba(255,255,255,0.22)'
                : 'rgba(255,255,255,0.56)'
              : dark
                ? transparentTrack
                  ? 'rgba(255,255,255,0.16)'
                  : 'rgba(255,255,255,0.14)'
                : transparentTrack
                  ? 'rgba(255,255,255,0.78)'
                  : 'rgba(255,255,255,0.96)',
          borderWidth: StyleSheet.hairlineWidth,
          borderColor:
            officialGlass && transparentTrack
              ? dark
                ? 'rgba(255,255,255,0.28)'
                : 'rgba(255,255,255,0.85)'
              : dark
                ? transparentTrack
                  ? 'rgba(255,255,255,0.18)'
                  : 'rgba(255,255,255,0.16)'
                : transparentTrack
                  ? 'rgba(255,255,255,0.88)'
                  : 'rgba(18,22,36,0.06)',
        },
      ]}
    />
  );
}

interface Props<T extends string> {
  options: GlassSegmentOption<T>[];
  value: T;
  onChange: (_key: T) => void;
  style?: StyleProp<ViewStyle>;

  height?: number;

  labelFontSize?: number;

  cellPaddingHorizontal?: number;

  frostedOnly?: boolean;

  role?: 'chip' | 'bar';

  bare?: boolean;
}

const SEGMENT_SPRING = APPLE_SPRING_STANDARD;

export function GlassSegmented<T extends string>({
  options,
  value,
  onChange,
  style,
  height = 38,
  labelFontSize = 14,
  frostedOnly = false,
  role = 'chip',
  bare = false,
}: Props<T>) {
  const palette = usePalette();
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const officialGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency && !frostedOnly;
  const explicitTrackW = useMemo(() => {
    const flat = style ? (StyleSheet.flatten(style) as ViewStyle | undefined) : undefined;
    return typeof flat?.width === 'number' && flat.width > 0 ? flat.width : 0;
  }, [style]);
  const [trackW, setTrackW] = useState(explicitTrackW);
  const rawIdx = options.findIndex((o) => o.key === value);
  const hasActive = rawIdx >= 0;
  const idx = hasActive ? rawIdx : 0;
  const pad = 3;
  const effectiveW = trackW > 0 ? trackW : explicitTrackW;
  const cellW = effectiveW > 0 && options.length > 0 ? (effectiveW - pad * 2) / options.length : 0;
  const initialCellW =
    explicitTrackW > 0 && options.length > 0 ? (explicitTrackW - pad * 2) / options.length : 0;

  const posSV = useSharedValue(idx * initialCellW);
  const dragStartSV = useSharedValue(0);
  const dragScaleSV = useSharedValue(1);
  const dragStretchSV = useSharedValue(1);
  const draggingSV = useSharedValue(false);
  const followFingerSV = useSharedValue(false);
  const reduceMotionSV = useSharedValue(reduceMotion);
  const cellWSV = useSharedValue(initialCellW);
  const countSV = useSharedValue(options.length);
  const idxSV = useSharedValue(idx);
  const rawIdxSV = useSharedValue(rawIdx);

  const lastPanEndAtRef = useRef(0);
  const rollbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const idxRef = useRef(idx);
  idxRef.current = idx;
  const valueRef = useRef(value);
  valueRef.current = value;
  const hasActiveRef = useRef(hasActive);
  hasActiveRef.current = hasActive;
  const cellWRef = useRef(cellW);
  cellWRef.current = cellW;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const markPanEnded = useCallback(() => {
    lastPanEndAtRef.current = Date.now();
  }, []);

  const commitIndex = useCallback(
    (nextIdx: number) => {
      const target = optionsRef.current[nextIdx];
      if (!target || target.key === valueRef.current) return;
      hapticSelection();
      if (rollbackTimerRef.current) clearTimeout(rollbackTimerRef.current);
      onChangeRef.current(target.key);

      rollbackTimerRef.current = setTimeout(() => {
        rollbackTimerRef.current = null;
        if (!draggingSV.value && cellWRef.current > 0 && hasActiveRef.current) {
          const rollbackTarget = idxRef.current * cellWRef.current;
          posSV.value = reduceMotion ? rollbackTarget : withSpring(rollbackTarget, SEGMENT_SPRING);
        }
      }, 1000);
    },
    [draggingSV, posSV, reduceMotion],
  );

  const handleCellPress = useCallback(
    (nextIdx: number) => {
      if (draggingSV.value || Date.now() - lastPanEndAtRef.current < 160) return;
      const target = optionsRef.current[nextIdx];
      if (!target || target.key === valueRef.current) return;
      if (cellWRef.current > 0) {
        const nextPos = nextIdx * cellWRef.current;
        posSV.value =
          reduceMotion || !hasActiveRef.current ? nextPos : withSpring(nextPos, SEGMENT_SPRING);
      }
      commitIndex(nextIdx);
    },
    [commitIndex, draggingSV, posSV, reduceMotion],
  );

  const prevCellWRef = useRef(initialCellW);
  const prevIdxRef = useRef(idx);
  useLayoutEffect(() => {
    cellWSV.value = cellW;
    countSV.value = options.length;
    idxSV.value = idx;
    rawIdxSV.value = rawIdx;
    reduceMotionSV.value = reduceMotion;
    if (draggingSV.value) return;
    if (rollbackTimerRef.current) {
      clearTimeout(rollbackTimerRef.current);
      rollbackTimerRef.current = null;
    }
    if (cellW > 0) {
      const idxChanged = prevIdxRef.current !== idx;
      const layoutReady = prevCellWRef.current > 0 && Math.abs(prevCellWRef.current - cellW) < 0.5;
      prevCellWRef.current = cellW;
      prevIdxRef.current = idx;
      const target = idx * cellW;
      if (layoutReady && idxChanged && !reduceMotion) {
        posSV.value = withSpring(target, SEGMENT_SPRING);
      } else {
        posSV.value = target;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, rawIdx, cellW, options.length, reduceMotion]);
  useEffect(
    () => () => {
      if (rollbackTimerRef.current) clearTimeout(rollbackTimerRef.current);
    },
    [],
  );

  const composedGesture = useMemo(() => {
    return Gesture.Pan()
      .activeOffsetX([-12, 12])
      .failOffsetY([-10, 10])
      .onStart((e) => {
        'worklet';
        const cw = cellWSV.value;
        const n = countSV.value;
        if (cw <= 0 || n <= 1) return;
        const limit = (n - 1) * cw;
        const curIdx = idxSV.value;
        const pillLeft = pad + curIdx * cw;
        const pillRight = pillLeft + cw;
        const rm = reduceMotionSV.value;
        draggingSV.value = true;
        if (!rm) {
          dragScaleSV.value = withSpring(1.018, SEGMENT_SPRING);
          dragStretchSV.value = withSpring(1.022, SEGMENT_SPRING);
        }

        if (e.x >= pillLeft - 6 && e.x <= pillRight + 6) {
          followFingerSV.value = false;
          dragStartSV.value = posSV.value;
        } else {
          followFingerSV.value = true;
          const next = Math.min(limit, Math.max(0, e.x - pad - cw / 2));
          dragStartSV.value = next;
          posSV.value = rm ? next : withSpring(next, SEGMENT_SPRING);
        }
      })
      .onUpdate((e) => {
        'worklet';
        const cw = cellWSV.value;
        const n = countSV.value;
        if (cw <= 0 || n <= 1) return;
        const limit = (n - 1) * cw;
        const nx = followFingerSV.value
          ? Math.min(limit, Math.max(0, e.x - pad - cw / 2))
          : Math.min(limit, Math.max(0, dragStartSV.value + e.translationX));
        posSV.value = nx;
        if (!reduceMotionSV.value) {
          const speedRatio = Math.min(1, Math.abs(e.velocityX) / 1400);
          const moved = Math.min(1, Math.abs(nx - dragStartSV.value) / cw);
          dragStretchSV.value = Math.min(1.06, 1.015 + moved * 0.02 + speedRatio * 0.025);
        }
      })
      .onEnd((e, success) => {
        'worklet';
        const cw = cellWSV.value;
        const n = countSV.value;
        const rm = reduceMotionSV.value;
        draggingSV.value = false;
        if (rm) {
          dragScaleSV.value = 1;
          dragStretchSV.value = 1;
        } else {
          dragScaleSV.value = withSpring(1, SEGMENT_SPRING);
          dragStretchSV.value = withSpring(1, SEGMENT_SPRING);
        }
        if (cw <= 0 || n <= 0) return;
        const curIdx = idxSV.value;
        if (!success) {
          posSV.value = rm ? curIdx * cw : withSpring(curIdx * cw, SEGMENT_SPRING);
          return;
        }
        if (Math.abs(e.translationX) >= 8) {
          runOnJS(markPanEnded)();
        }
        let h = followFingerSV.value
          ? Math.min(n - 1, Math.max(0, Math.floor((e.x - pad) / cw)))
          : Math.min(n - 1, Math.max(0, Math.round(posSV.value / cw)));

        if (
          !followFingerSV.value &&
          h === curIdx &&
          (Math.abs(e.translationX) >= Math.min(18, cw * 0.22) || Math.abs(e.velocityX) >= 120)
        ) {
          h = Math.min(n - 1, Math.max(0, curIdx + (e.translationX > 0 ? 1 : -1)));
        }
        posSV.value = rm ? h * cw : withSpring(h * cw, SEGMENT_SPRING);
        if (h !== rawIdxSV.value) {
          runOnJS(commitIndex)(h);
        }
      })
      .onFinalize(() => {
        'worklet';
        const wasDragging = draggingSV.value;
        draggingSV.value = false;
        followFingerSV.value = false;
        if (!wasDragging) return;
        const rm = reduceMotionSV.value;
        if (rm) {
          dragScaleSV.value = 1;
          dragStretchSV.value = 1;
        } else {
          dragScaleSV.value = withSpring(1, SEGMENT_SPRING);
          dragStretchSV.value = withSpring(1, SEGMENT_SPRING);
        }
        const cw = cellWSV.value;
        const n = countSV.value;
        if (cw > 0 && n > 0) {
          const curIdx = idxSV.value;
          posSV.value = rm ? curIdx * cw : withSpring(curIdx * cw, SEGMENT_SPRING);
        }
      });
  }, [
    cellWSV,
    commitIndex,
    countSV,
    dragScaleSV,
    dragStartSV,
    dragStretchSV,
    draggingSV,
    followFingerSV,
    idxSV,
    rawIdxSV,
    markPanEnded,
    posSV,
    reduceMotionSV,
  ]);

  const pillAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: posSV.value },
      { scaleX: dragStretchSV.value },
      { scaleY: dragScaleSV.value },
    ],
  }));

  if (!options.length) return null;

  const segmentedContent = (
    <GestureDetector gesture={composedGesture}>
      <View
        style={[styles.row, bare ? { height } : null]}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          if (w > 0 && options.length > 0 && prevCellWRef.current === 0) {
            const cw = (w - pad * 2) / options.length;
            posSV.value = idx * cw;
            cellWSV.value = cw;
            countSV.value = options.length;
            idxSV.value = idx;
            prevCellWRef.current = cw;
            prevIdxRef.current = idx;
          }
          setTrackW((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
        }}
      >
        <Reanimated.View
          pointerEvents="none"
          renderToHardwareTextureAndroid
          style={[
            styles.pillPos,
            {
              left: pad,
              width: Math.max(0, cellW),
              height: height - pad * 2,
              opacity: hasActive && cellW > 0 ? 1 : 0,
            },
            pillAnimatedStyle,
          ]}
        >
          <SelectorCapsule
            radius={(height - pad * 2) / 2}
            dark={palette.name === 'dark'}
            transparentTrack={role === 'bar'}
            officialGlass={officialGlass}
          />
        </Reanimated.View>
        {options.map((o, i) => {
          const active = o.key === value;
          return (
            <Pressable
              key={o.key}
              onPress={() => handleCellPress(i)}
              pressRetentionOffset={16}
              style={({ pressed }) => [styles.cell, pressed && !active && styles.cellPressed]}
              hitSlop={{ top: 6, bottom: 6, left: 0, right: 0 }}
              accessible
              accessibilityRole="button"
              accessibilityLabel={o.label}
              accessibilityState={{ selected: active }}
            >
              <View style={[styles.labelWrap, styles.labelWrapFlex]}>
                {o.dot ? <View style={[styles.optDot, { backgroundColor: palette.tint }]} /> : null}
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.76}
                  style={[
                    styles.label,
                    styles.labelFlex,
                    {
                      fontSize: labelFontSize,
                      color: active
                        ? palette.tint
                        : role === 'bar'
                          ? palette.name === 'light'
                            ? palette.label
                            : 'rgba(255,255,255,0.84)'
                          : palette.name === 'dark'
                            ? 'rgba(235,235,245,0.72)'
                            : palette.labelSecondary,
                    },
                  ]}
                >
                  {o.label}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </GestureDetector>
  );

  if (bare) {
    return segmentedContent;
  }

  return (
    <GlassSurface
      role={role}
      radius={height / 2}
      frostedOnly={frostedOnly}
      tintColor={role === 'bar' || palette.name === 'dark' ? undefined : 'rgba(235,237,245,0.76)'}
      style={[
        styles.track,
        {
          height,
          borderColor: role === 'bar' ? undefined : palette.hairline,
        },
        style,
      ]}
    >
      {segmentedContent}
    </GlassSurface>
  );
}

const SCROLL_PAD = 3;

const styles = StyleSheet.create({
  scrollRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: SCROLL_PAD },

  scrollPill: { position: 'absolute', left: 0, top: SCROLL_PAD },
  scrollCell: { paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },

  track: { overflow: 'hidden', alignSelf: 'stretch' },
  row: { flex: 1, flexDirection: 'row', alignItems: 'stretch', paddingHorizontal: 3 },

  pillPos: { position: 'absolute', left: 3, top: 3 },
  cell: {
    flex: 1,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
    zIndex: 2,
  },
  cellPressed: { opacity: 0.72 },
  labelWrap: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  labelWrapFlex: { flexShrink: 1, minWidth: 0 },
  optDot: { width: 6, height: 6, borderRadius: 3, borderCurve: 'continuous' },
  label: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '600',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
    textAlignVertical: 'center',
    ...Platform.select({ android: { paddingTop: 1 }, default: null }),
  },
  labelFlex: { flexShrink: 1, minWidth: 0 },
});

function sameScrollLayout(a: ScrollSegmentLayout, b: ScrollSegmentLayout): boolean {
  if (a.ready !== b.ready || Math.abs(a.contentW - b.contentW) >= 0.5) return false;
  const aKeys = Object.keys(a.rects);
  const bKeys = Object.keys(b.rects);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    const ra = a.rects[k];
    const rb = b.rects[k];
    if (!rb || Math.abs(ra.x - rb.x) >= 0.5 || Math.abs(ra.w - rb.w) >= 0.5) return false;
  }
  return true;
}

export function GlassSegmentedScroll<T extends string>({
  options,
  value,
  onChange,
  style,
  height = 38,
  labelFontSize = 14,
  cellPaddingHorizontal = 16,
  frostedOnly = false,
  role = 'chip',
}: Props<T>) {
  const palette = usePalette();
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const officialGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency && !frostedOnly;
  const scrollRef = useRef<ScrollView>(null);
  const widthsRef = useRef<Record<string, number>>({});
  const layoutRafRef = useRef<number | null>(null);
  const optionKeysRef = useRef<string[]>([]);
  optionKeysRef.current = options.map((o) => o.key);

  const [viewportW, setViewportW] = useState(0);
  const scrollXRef = useRef(0);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const [layoutState, setLayoutState] = useState<ScrollSegmentLayout>(() =>
    computeScrollSegmentRects([], {}, SCROLL_PAD),
  );

  const keysSig = options.map((o) => o.key).join('\u0001');

  const syncLayout = useCallback(() => {
    const next = computeScrollSegmentRects(optionKeysRef.current, widthsRef.current, SCROLL_PAD);
    setLayoutState((prev) => (sameScrollLayout(prev, next) ? prev : next));
  }, []);

  useEffect(() => {
    const valid = new Set(optionKeysRef.current);
    for (const k of Object.keys(widthsRef.current)) {
      if (!valid.has(k)) delete widthsRef.current[k];
    }
    syncLayout();
  }, [keysSig, syncLayout]);

  useEffect(
    () => () => {
      if (layoutRafRef.current !== null) {
        cancelAnimationFrame(layoutRafRef.current);
        layoutRafRef.current = null;
      }
    },
    [],
  );

  const pillXSV = useSharedValue(0);
  const pillWSV = useSharedValue(0);
  const pillOpacitySV = useSharedValue(0);
  const pillAnimatedStyle = useAnimatedStyle(() => ({
    opacity: pillOpacitySV.value,
    width: pillWSV.value,
    transform: [{ translateX: pillXSV.value }],
  }));

  const activeRect = layoutState.ready
    ? (layoutState.rects[value] ?? (options[0] ? layoutState.rects[options[0].key] : undefined))
    : undefined;

  const pillInitializedRef = useRef(false);
  const lastAnimatedRectRef = useRef<SegmentRect | null>(null);

  useLayoutEffect(() => {
    if (!activeRect) {
      if (!options.length) {
        pillInitializedRef.current = false;
        lastAnimatedRectRef.current = null;
        pillOpacitySV.value = 0;
      }
      return;
    }
    const mode = resolveScrollPillTransition(
      pillInitializedRef.current,
      lastAnimatedRectRef.current,
      activeRect,
    );
    if (mode === 'noop') return;
    lastAnimatedRectRef.current = activeRect;
    if (mode === 'snap' || reduceMotion) {
      pillInitializedRef.current = true;
      pillXSV.value = activeRect.x;
      pillWSV.value = activeRect.w;
      pillOpacitySV.value = 1;
      return;
    }
    pillXSV.value = withSpring(activeRect.x, SEGMENT_SPRING);
    pillWSV.value = withSpring(activeRect.w, SEGMENT_SPRING);
    pillOpacitySV.value = 1;
  }, [activeRect, options.length, pillOpacitySV, pillWSV, pillXSV, reduceMotion]);

  const scrollTrackingRef = useRef<{
    value: T;
    keysSig: string;
    x: number;
    w: number;
    scrolled: boolean;
  }>({ value, keysSig, x: 0, w: 0, scrolled: false });
  useEffect(() => {
    if (!activeRect || viewportW <= 0 || layoutState.contentW <= 0) return;
    const syncCanScrollRight = (sx: number) => {
      const nextRight =
        viewportW > 0 &&
        layoutState.contentW > viewportW + 4 &&
        layoutState.contentW - viewportW - sx > 4;
      setCanScrollRight((prev) => (prev === nextRight ? prev : nextRight));
    };
    const desired = computeSegmentedScrollTarget(activeRect, viewportW, layoutState.contentW);
    const prev = scrollTrackingRef.current;
    if (!prev.scrolled) {
      scrollTrackingRef.current = {
        value,
        keysSig,
        x: activeRect.x,
        w: activeRect.w,
        scrolled: true,
      };
      scrollXRef.current = desired;
      syncCanScrollRight(desired);
      scrollRef.current?.scrollTo({ x: desired, animated: false });
      return;
    }
    const rectChanged =
      Math.abs(prev.x - activeRect.x) >= 0.5 || Math.abs(prev.w - activeRect.w) >= 0.5;
    if (prev.value !== value || prev.keysSig !== keysSig || rectChanged) {
      scrollTrackingRef.current = {
        value,
        keysSig,
        x: activeRect.x,
        w: activeRect.w,
        scrolled: true,
      };
      scrollXRef.current = desired;
      syncCanScrollRight(desired);
      scrollRef.current?.scrollTo({ x: desired, animated: !reduceMotion });
      return;
    }
    const maxScroll = Math.max(0, layoutState.contentW - viewportW);
    if (scrollXRef.current > maxScroll + 1) {
      scrollXRef.current = maxScroll;
      scrollRef.current?.scrollTo({ x: maxScroll, animated: false });
    }
    syncCanScrollRight(scrollXRef.current);
  }, [activeRect, keysSig, layoutState.contentW, reduceMotion, value, viewportW]);

  if (!options.length) return null;

  return (
    <GlassSurface
      role={role}
      radius={height / 2}
      frostedOnly={frostedOnly}
      tintColor={role === 'bar' || palette.name === 'dark' ? undefined : 'rgba(235,237,245,0.76)'}
      style={[
        styles.track,
        {
          height,
          borderColor: role === 'bar' ? undefined : palette.hairline,
        },
        style,
      ]}
    >
      <View
        style={{ flex: 1, position: 'relative' }}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          setViewportW((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
        }}
      >
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={32}
          onScroll={(e) => {
            const sx = e.nativeEvent.contentOffset.x;
            scrollXRef.current = sx;
            const nextRight =
              viewportW > 0 &&
              layoutState.contentW > viewportW + 4 &&
              layoutState.contentW - viewportW - sx > 4;
            setCanScrollRight((prev) => (prev === nextRight ? prev : nextRight));
          }}
        >
          <View style={styles.scrollRow}>
            <Reanimated.View
              pointerEvents="none"
              renderToHardwareTextureAndroid
              style={[styles.scrollPill, { height: height - SCROLL_PAD * 2 }, pillAnimatedStyle]}
            >
              <SelectorCapsule
                radius={(height - SCROLL_PAD * 2) / 2}
                dark={palette.name === 'dark'}
                transparentTrack={role === 'bar'}
                officialGlass={officialGlass}
              />
            </Reanimated.View>
            {options.map((o) => {
              const active = o.key === value;
              return (
                <Pressable
                  key={o.key}
                  onPress={() => {
                    if (o.key !== value) {
                      hapticSelection();
                    }
                    onChange(o.key);
                  }}
                  onLayout={(e) => {
                    const lw = e.nativeEvent.layout.width;
                    const cur = widthsRef.current[o.key];
                    if (cur !== undefined && Math.abs(cur - lw) < 0.5) return;
                    widthsRef.current[o.key] = lw;
                    if (layoutRafRef.current === null) {
                      layoutRafRef.current = requestAnimationFrame(() => {
                        layoutRafRef.current = null;
                        syncLayout();
                      });
                    }
                  }}
                  style={({ pressed }) => [
                    styles.scrollCell,
                    { height, paddingHorizontal: cellPaddingHorizontal },
                    pressed && !active && styles.cellPressed,
                  ]}
                  hitSlop={{ top: 4, bottom: 4, left: 0, right: 0 }}
                  accessibilityRole="button"
                  accessibilityLabel={o.label}
                  accessibilityState={{ selected: active }}
                >
                  <View style={styles.labelWrap}>
                    {o.dot ? (
                      <View style={[styles.optDot, { backgroundColor: palette.tint }]} />
                    ) : null}
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.label,
                        {
                          fontSize: labelFontSize,
                          color: active
                            ? palette.tint
                            : role === 'bar'
                              ? palette.name === 'light'
                                ? palette.label
                                : 'rgba(255,255,255,0.84)'
                              : palette.name === 'dark'
                                ? 'rgba(235,235,245,0.72)'
                                : palette.labelSecondary,
                        },
                      ]}
                    >
                      {o.label}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
        {canScrollRight ? (
          <LinearGradient
            pointerEvents="none"
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            colors={
              palette.name === 'dark'
                ? ['rgba(28,28,31,0)', 'rgba(28,28,31,0.45)']
                : ['rgba(255,255,255,0)', 'rgba(255,255,255,0.42)']
            }
            style={{
              position: 'absolute',
              right: 0,
              top: 0,
              bottom: 0,
              width: 22,
              borderTopRightRadius: height / 2,
              borderBottomRightRadius: height / 2,
              borderCurve: 'continuous',
            }}
          />
        ) : null}
      </View>
    </GlassSurface>
  );
}
