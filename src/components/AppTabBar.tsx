import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { GlassSurface } from './GlassSurface';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { usePalette, motion } from '../theme';
import { APPLE_SPRING_BOUNCY, APPLE_SPRING_SNAPPY } from '../theme/motion';
import { typography } from '../theme/typography';
import { useSystemInsets } from '../hooks/useSafeAreaInsets';
import { hapticSelection } from '../utils/haptics';
import { setBlurFreeze } from '../utils/blurFreeze';
import { getTabBarBottomPadding, TAB_BAR_HEIGHT } from '../utils/safeAreaLayout';

export interface TabBarItem {
  key: string;
  label: string;
  icon: (props: { color: string; size: number }) => React.ReactNode;
  badgeDot?: boolean;
}

export interface AppTabBarProps {
  items: TabBarItem[];
  activeKey: string;
  onSelect: (key: string) => boolean | void;
  hidden?: boolean;
}

const BAR_HEIGHT = TAB_BAR_HEIGHT;
const BAR_PAD = 5;
const OUTER_RADIUS = BAR_HEIGHT / 2;
const INNER_RADIUS = (BAR_HEIGHT - BAR_PAD * 2) / 2;
// Apple Liquid Glass agile spring (120Hz crisp settle, lively response)
const PILL_SPRING = { damping: 23, stiffness: 360, mass: 0.72, overshootClamping: false } as const;
const DRAG_SPRING = { damping: 22, stiffness: 420, mass: 0.66, overshootClamping: false } as const;

const EDGE_FADE_LOCATIONS = [0, 0.48, 1] as const;
const SHELL_SHEEN_LOCATIONS = [0, 0.28, 0.72, 1] as const;
const LENS_FILL_LOCATIONS = [0, 0.52, 1] as const;

const UNDER_SHADOW_LIGHT = [
  'rgba(20,24,42,0.11)',
  'rgba(20,24,42,0.03)',
  'rgba(20,24,42,0)',
] as const;
const UNDER_SHADOW_DARK = ['rgba(0,0,0,0.34)', 'rgba(0,0,0,0.10)', 'rgba(0,0,0,0)'] as const;
const UNDER_SHADOW_LOCATIONS = [0, 0.45, 1] as const;

const EDGE_FADE_LIGHT = [
  'rgba(236,237,241,0)',
  'rgba(236,237,241,0.22)',
  'rgba(236,237,241,0.52)',
] as const;
const EDGE_FADE_DARK = ['rgba(11,11,15,0)', 'rgba(11,11,15,0.26)', 'rgba(11,11,15,0.58)'] as const;

const SHELL_SHEEN_LIGHT = [
  'rgba(255,255,255,0.70)',
  'rgba(255,255,255,0.06)',
  'rgba(255,255,255,0)',
  'rgba(255,255,255,0.28)',
] as const;
const SHELL_SHEEN_DARK = [
  'rgba(255,255,255,0.20)',
  'rgba(255,255,255,0.03)',
  'rgba(255,255,255,0)',
  'rgba(255,255,255,0.09)',
] as const;

const LENS_FILL_LIGHT = [
  'rgba(255,255,255,0.96)',
  'rgba(255,255,255,0.74)',
  'rgba(255,245,249,0.86)',
] as const;
const LENS_FILL_DARK = [
  'rgba(255,255,255,0.26)',
  'rgba(255,255,255,0.12)',
  'rgba(255,232,240,0.18)',
] as const;

const LENS_SPECULAR_LIGHT = [
  'rgba(255,255,255,0.95)',
  'rgba(255,255,255,0.18)',
  'rgba(255,111,145,0.07)',
] as const;
const LENS_SPECULAR_DARK = [
  'rgba(255,255,255,0.34)',
  'rgba(255,255,255,0.05)',
  'rgba(255,143,168,0.12)',
] as const;

function setDockBlurFrozen(frozen: boolean, autoRestoreMs = 0) {
  setBlurFreeze('dock', frozen, autoRestoreMs);
}

const TabBadgeDot = React.memo(function TabBadgeDot({
  visible,
  dangerColor,
  borderColor,
  reduceMotion,
}: {
  visible: boolean;
  dangerColor: string;
  borderColor: string;
  reduceMotion: boolean;
}) {
  const [mounted, setMounted] = useState(visible);
  const mountedRef = useRef(visible);
  mountedRef.current = mounted;
  const badgeSV = useSharedValue(visible ? 1 : 0);

  useEffect(() => {
    if (visible) {
      if (!mountedRef.current) {
        mountedRef.current = true;
        setMounted(true);
      }
      badgeSV.value = reduceMotion ? 1 : withSpring(1, APPLE_SPRING_BOUNCY);
      return undefined;
    }
    if (!mountedRef.current) return undefined;
    if (reduceMotion) {
      badgeSV.value = 0;
      mountedRef.current = false;
      setMounted(false);
      return undefined;
    }
    badgeSV.value = withTiming(0, { duration: 140, easing: Easing.out(Easing.quad) });
    const t = setTimeout(() => {
      mountedRef.current = false;
      setMounted(false);
    }, 150);
    return () => clearTimeout(t);
  }, [badgeSV, reduceMotion, visible]);

  const badgeAnimStyle = useAnimatedStyle(() => ({
    opacity: badgeSV.value,
    transform: [{ scale: badgeSV.value }],
  }));

  if (!mounted) return null;

  return (
    <Reanimated.View
      pointerEvents="none"
      style={[
        styles.badgeDot,
        {
          backgroundColor: dangerColor,
          borderColor,
        },
        badgeAnimStyle,
      ]}
    />
  );
});

const TabCell = React.memo(function TabCell({
  item,
  index,
  litIndexSV,
  committedActive,
  width,
  isDark,
  reduceMotion,
  onActivate,
}: {
  item: TabBarItem;
  index: number;
  litIndexSV: SharedValue<number>;
  committedActive: boolean;
  width: number;
  isDark: boolean;
  reduceMotion: boolean;
  onActivate: (idx: number) => void;
}) {
  const palette = usePalette();
  const popSV = useSharedValue(1);
  const prevCommittedRef = useRef(committedActive);

  useEffect(() => {
    const prev = prevCommittedRef.current;
    prevCommittedRef.current = committedActive;
    if (reduceMotion) {
      popSV.value = 1;
      return;
    }
    if (committedActive && !prev) {
      popSV.value = 0.92;
      popSV.value = withSpring(1, APPLE_SPRING_SNAPPY);
    } else if (!committedActive && prev) {
      popSV.value = 1;
    }
  }, [committedActive, popSV, reduceMotion]);

  const iconAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: popSV.value }],
  }));

  // 100% UI-thread active/inactive ink cross-switch during 120Hz dock drag & Frame-0 tap
  const activeLayerStyle = useAnimatedStyle(() => ({
    opacity: litIndexSV.value === index ? 1 : 0,
  }));
  const inactiveLayerStyle = useAnimatedStyle(() => ({
    opacity: litIndexSV.value === index ? 0 : 1,
  }));

  const inactiveColor = isDark ? 'rgba(242,244,250,0.82)' : 'rgba(22,24,34,0.82)';
  const badgeBorderColor = isDark ? 'rgba(28,28,36,0.92)' : 'rgba(255,255,255,0.95)';

  return (
    <View
      accessible
      accessibilityRole="tab"
      accessibilityLabel={item.label}
      accessibilityState={{ selected: committedActive }}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'activate') {
          onActivate(index);
        }
      }}
      onAccessibilityTap={() => onActivate(index)}
      style={[styles.cell, { width }]}
    >
      <Reanimated.View style={[styles.cellStack, inactiveLayerStyle]}>
        <Reanimated.View style={[styles.cellIcon, iconAnimStyle]}>
          {item.icon({ color: inactiveColor, size: 22.5 })}
          <TabBadgeDot
            visible={Boolean(item.badgeDot)}
            dangerColor={palette.danger}
            borderColor={badgeBorderColor}
            reduceMotion={reduceMotion}
          />
        </Reanimated.View>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          adjustsFontSizeToFit={Platform.OS === 'ios'}
          minimumFontScale={0.8}
          maxFontSizeMultiplier={1.15}
          style={[
            typography.caption2,
            styles.cellLabel,
            {
              color: inactiveColor,
              fontWeight: '600',
            },
          ]}
        >
          {item.label}
        </Text>
      </Reanimated.View>
      <Reanimated.View pointerEvents="none" style={[styles.cellStackOverlay, activeLayerStyle]}>
        <Reanimated.View style={[styles.cellIcon, iconAnimStyle]}>
          {item.icon({ color: palette.tint, size: 22.5 })}
          <TabBadgeDot
            visible={Boolean(item.badgeDot)}
            dangerColor={palette.danger}
            borderColor={badgeBorderColor}
            reduceMotion={reduceMotion}
          />
        </Reanimated.View>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          adjustsFontSizeToFit={Platform.OS === 'ios'}
          minimumFontScale={0.8}
          maxFontSizeMultiplier={1.15}
          style={[
            typography.caption2,
            styles.cellLabel,
            {
              color: palette.tint,
              fontWeight: '600',
            },
          ]}
        >
          {item.label}
        </Text>
      </Reanimated.View>
    </View>
  );
});

export const AppTabBar = React.memo(function AppTabBar({
  items,
  activeKey,
  onSelect,
  hidden = false,
}: AppTabBarProps) {
  const palette = usePalette();
  const isDark = palette.name === 'dark';
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const { width: winW } = useWindowDimensions();

  const activeIndex = Math.max(
    0,
    items.findIndex((it) => it.key === activeKey),
  );

  const availableW = Math.min(winW, 520) - 32 - BAR_PAD * 2;
  const cellW = Math.max(1, Math.floor(availableW / Math.max(1, items.length)));
  const barWidth = cellW * Math.max(1, items.length) + BAR_PAD * 2;

  const posSV = useSharedValue(activeIndex * cellW);
  const dragStartSV = useSharedValue(activeIndex * cellW);
  const dragScaleSV = useSharedValue(1);
  const dragStretchSV = useSharedValue(1);
  const dragGlowSV = useSharedValue(0);
  const draggingSV = useSharedValue(false);
  const followFingerSV = useSharedValue(false);
  const reduceMotionSV = useSharedValue(reduceMotion);
  const cellWSV = useSharedValue(cellW);
  const countSV = useSharedValue(items.length);
  const idxSV = useSharedValue(activeIndex);
  const targetIdxSV = useSharedValue(activeIndex);
  const litIndexSV = useSharedValue(activeIndex);

  const rollbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTargetRef = useRef<{ idx: number; ts: number } | null>(null);
  const lastSpringIdxRef = useRef(activeIndex);
  const lastCellWRef = useRef(cellW);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const cellWRef = useRef(cellW);
  cellWRef.current = cellW;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useLayoutEffect(() => {
    cellWSV.value = cellW;
    countSV.value = items.length;
    idxSV.value = activeIndex;
    reduceMotionSV.value = reduceMotion;
    const widthChanged = Math.abs(lastCellWRef.current - cellW) > 0.5;
    const pending = pendingTargetRef.current;

    if (pending) {
      if (activeIndex === pending.idx) {
        pendingTargetRef.current = null;
        if (rollbackTimerRef.current) {
          clearTimeout(rollbackTimerRef.current);
          rollbackTimerRef.current = null;
        }
      } else if (Date.now() - pending.ts < 800 && !widthChanged) {
        return;
      } else {
        pendingTargetRef.current = null;
      }
    }
    if (rollbackTimerRef.current) {
      clearTimeout(rollbackTimerRef.current);
      rollbackTimerRef.current = null;
    }
    const idxChanged = activeIndex !== lastSpringIdxRef.current;
    lastCellWRef.current = cellW;
    targetIdxSV.value = activeIndex;
    if (!draggingSV.value) {
      litIndexSV.value = activeIndex;
    }
    if (widthChanged || reduceMotion) {
      lastSpringIdxRef.current = activeIndex;
      posSV.value = activeIndex * cellW;
    } else if (!draggingSV.value && idxChanged) {
      lastSpringIdxRef.current = activeIndex;
      setDockBlurFrozen(true, 340);
      posSV.value = withSpring(activeIndex * cellW, PILL_SPRING);
    }
  }, [
    activeIndex,
    cellW,
    items.length,
    cellWSV,
    countSV,
    draggingSV,
    idxSV,
    litIndexSV,
    posSV,
    reduceMotion,
    reduceMotionSV,
    targetIdxSV,
  ]);

  useEffect(
    () => () => {
      if (rollbackTimerRef.current) clearTimeout(rollbackTimerRef.current);
      setDockBlurFrozen(false);
    },
    [],
  );

  const commitIndex = useCallback(
    (nextIdx: number, fromDrag = false) => {
      const target = itemsRef.current[nextIdx];
      if (!target) return;
      if (target.key === activeKeyRef.current) {
        if (rollbackTimerRef.current) {
          clearTimeout(rollbackTimerRef.current);
          rollbackTimerRef.current = null;
        }
        pendingTargetRef.current = null;
        lastSpringIdxRef.current = nextIdx;
        hapticSelection();
        onSelectRef.current(target.key);
        return;
      }
      if (fromDrag) {
        lastSpringIdxRef.current = nextIdx;
        pendingTargetRef.current = { idx: nextIdx, ts: Date.now() };
      } else {
        pendingTargetRef.current = null;
      }
      hapticSelection();
      if (rollbackTimerRef.current) clearTimeout(rollbackTimerRef.current);
      const selectResult = onSelectRef.current(target.key);
      if (selectResult === false) {
        pendingTargetRef.current = null;
        lastSpringIdxRef.current = activeIndexRef.current;
        targetIdxSV.value = activeIndexRef.current;
        litIndexSV.value = activeIndexRef.current;
        if (fromDrag) {
          const dest = activeIndexRef.current * cellWRef.current;
          posSV.value = reduceMotionSV.value ? dest : withSpring(dest, PILL_SPRING);
        }
        setDockBlurFrozen(false, 0);
        return;
      }

      if (fromDrag) {
        rollbackTimerRef.current = setTimeout(() => {
          rollbackTimerRef.current = null;
          if (pendingTargetRef.current?.idx === nextIdx) {
            pendingTargetRef.current = null;
          }
          if (!draggingSV.value && activeIndexRef.current !== nextIdx) {
            lastSpringIdxRef.current = activeIndexRef.current;
            targetIdxSV.value = activeIndexRef.current;
            litIndexSV.value = activeIndexRef.current;
            const dest = activeIndexRef.current * cellWRef.current;
            posSV.value = reduceMotionSV.value ? dest : withSpring(dest, PILL_SPRING);
          }
        }, 1800);
      }
    },
    [draggingSV, litIndexSV, posSV, reduceMotionSV, targetIdxSV],
  );

  const handleA11yActivate = useCallback(
    (idx: number) => {
      litIndexSV.value = idx;
      commitIndex(idx, false);
    },
    [commitIndex, litIndexSV],
  );

  const composedGesture = useMemo(() => {
    const pan = Gesture.Pan()
      .activeOffsetX([-12, 12])
      .failOffsetY([-12, 12])
      .maxPointers(1)
      .onStart((e) => {
        'worklet';
        const cw = cellWSV.value;
        const n = countSV.value;
        if (cw <= 0 || n <= 1) return;
        const limit = (n - 1) * cw;
        const rm = reduceMotionSV.value;
        draggingSV.value = true;
        if (!rm) {
          dragScaleSV.value = withSpring(1.065, DRAG_SPRING);
          dragStretchSV.value = withSpring(1.04, DRAG_SPRING);
          dragGlowSV.value = withTiming(1, { duration: 130, easing: Easing.out(Easing.quad) });
        }
        const fingerX = e.x - BAR_PAD;
        const indCenter = posSV.value + cw / 2;
        if (Math.abs(fingerX - indCenter) <= cw * 0.65) {
          followFingerSV.value = false;
          dragStartSV.value = posSV.value;
        } else {
          followFingerSV.value = true;
          const next = Math.min(limit, Math.max(0, fingerX - cw / 2));
          dragStartSV.value = next;
          posSV.value = rm ? next : withSpring(next, DRAG_SPRING);
        }
        const h = Math.min(n - 1, Math.max(0, Math.round(posSV.value / cw)));
        litIndexSV.value = h;
        scheduleOnRN(setDockBlurFrozen, true, 0);
      })
      .onUpdate((e) => {
        'worklet';
        const cw = cellWSV.value;
        const n = countSV.value;
        if (cw <= 0 || n <= 1) return;
        const limit = (n - 1) * cw;
        const nx = followFingerSV.value
          ? Math.min(limit, Math.max(0, e.x - BAR_PAD - cw / 2))
          : Math.min(limit, Math.max(0, dragStartSV.value + e.translationX));
        posSV.value = nx;
        if (!reduceMotionSV.value) {
          const speedRatio = Math.min(1, Math.abs(e.velocityX) / 1400);
          const moved = Math.min(1, Math.abs(nx - dragStartSV.value) / cw);
          dragStretchSV.value = Math.min(1.11, 1.035 + moved * 0.035 + speedRatio * 0.04);
        }
        const h = Math.min(n - 1, Math.max(0, Math.round(nx / cw)));
        if (h !== litIndexSV.value) {
          litIndexSV.value = h;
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
          dragGlowSV.value = 0;
        } else {
          dragScaleSV.value = withSpring(1, PILL_SPRING);
          dragStretchSV.value = withSpring(1, PILL_SPRING);
          dragGlowSV.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.cubic) });
        }
        if (cw <= 0 || n <= 0) {
          litIndexSV.value = idxSV.value;
          scheduleOnRN(setDockBlurFrozen, false, 0);
          return;
        }
        const curIdx = idxSV.value;
        if (!success) {
          litIndexSV.value = curIdx;
          posSV.value = rm ? curIdx * cw : withSpring(curIdx * cw, PILL_SPRING);
          scheduleOnRN(setDockBlurFrozen, true, 320);
          return;
        }
        let h = Math.min(n - 1, Math.max(0, Math.round(posSV.value / cw)));

        if (
          !followFingerSV.value &&
          h === curIdx &&
          (Math.abs(e.translationX) >= Math.min(18, cw * 0.22) || Math.abs(e.velocityX) >= 120)
        ) {
          h = Math.min(n - 1, Math.max(0, curIdx + (e.translationX > 0 ? 1 : -1)));
        }
        targetIdxSV.value = h;
        litIndexSV.value = h;
        posSV.value = rm ? h * cw : withSpring(h * cw, PILL_SPRING);
        scheduleOnRN(setDockBlurFrozen, true, 360);
        if (h !== curIdx) {
          scheduleOnRN(commitIndex, h, true);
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
          dragGlowSV.value = 0;
        } else {
          dragScaleSV.value = withSpring(1, PILL_SPRING);
          dragStretchSV.value = withSpring(1, PILL_SPRING);
          dragGlowSV.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.cubic) });
        }
        const cw = cellWSV.value;
        const n = countSV.value;
        if (cw > 0 && n > 0) {
          const curIdx = idxSV.value;
          litIndexSV.value = curIdx;
          posSV.value = rm ? curIdx * cw : withSpring(curIdx * cw, PILL_SPRING);
        }
        scheduleOnRN(setDockBlurFrozen, true, 320);
      });

    const tap = Gesture.Tap()
      .maxDistance(12)
      .maxDuration(900)
      .onBegin(() => {
        'worklet';
        scheduleOnRN(setDockBlurFrozen, true, 480);
      })
      .onEnd((e, success) => {
        'worklet';
        if (!success) return;
        const cw = cellWSV.value;
        const n = countSV.value;
        if (cw <= 0 || n <= 0) return;
        const h = Math.min(n - 1, Math.max(0, Math.floor((e.x - BAR_PAD) / cw)));
        // 先即时点亮目标图标并立即提交切页，等 React Navigation 提交完成后再在 useLayoutEffect 满血 120Hz 启动滑块弹簧，
        // 彻底避免滑块刚起跑就被切页主线程阻塞 40ms 导致的空中定格掉帧。
        litIndexSV.value = h;
        if (h === idxSV.value) {
          scheduleOnRN(setDockBlurFrozen, false, 0);
        }
        scheduleOnRN(commitIndex, h, false);
      });

    return Gesture.Race(pan, tap);
  }, [
    cellWSV,
    commitIndex,
    countSV,
    dragGlowSV,
    dragScaleSV,
    dragStartSV,
    dragStretchSV,
    draggingSV,
    followFingerSV,
    idxSV,
    litIndexSV,
    posSV,
    reduceMotionSV,
    targetIdxSV,
  ]);

  const indicatorAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: posSV.value },
      { scaleX: dragStretchSV.value },
      { scaleY: dragScaleSV.value },
    ],
  }));

  const lensInteractiveGlowStyle = useAnimatedStyle(() => ({
    opacity: dragGlowSV.value,
  }));

  const barVisibility = useSharedValue(hidden ? 0 : 1);
  const barTranslateY = useSharedValue(hidden ? 18 : 0);

  useEffect(() => {
    if (reduceMotion) {
      barVisibility.value = hidden ? 0 : 1;
      barTranslateY.value = 0;
      return;
    }
    if (hidden) {
      barVisibility.value = withTiming(0, {
        duration: 95,
        easing: Easing.out(Easing.quad),
      });
      barTranslateY.value = withTiming(18, {
        duration: 110,
        easing: Easing.out(Easing.cubic),
      });
    } else {
      barVisibility.value = withTiming(1, {
        duration: 180,
        easing: Easing.bezier(0.32, 0.72, 0, 1),
      });
      barTranslateY.value = withSpring(0, PILL_SPRING);
    }
  }, [hidden, barVisibility, barTranslateY, reduceMotion]);

  const barAnimStyle = useAnimatedStyle(() => ({
    opacity: barVisibility.value,
    transform: [{ translateY: reduceMotion ? 0 : barTranslateY.value }],
  }));

  const { navMode, ...insets } = useSystemInsets();
  const outerBottomPadding = getTabBarBottomPadding(insets, navMode, Platform.OS);
  const edgeFadeHeight = BAR_HEIGHT + outerBottomPadding + 28;

  const glassBorderStyle = useMemo(
    () => ({
      borderColor: reduceTransparency
        ? palette.separator
        : isDark
          ? 'rgba(255,255,255,0.22)'
          : 'rgba(255,255,255,0.92)',
    }),
    [isDark, palette.separator, reduceTransparency],
  );

  return (
    <Reanimated.View
      pointerEvents={hidden ? 'none' : 'box-none'}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      style={[styles.outer, { paddingBottom: outerBottomPadding }, barAnimStyle]}
    >
      {/* Apple Liquid Glass scroll-edge fade: softens scrolling content meeting the floating dock (0 extra blur passes) */}
      {!reduceTransparency ? (
        <LinearGradient
          pointerEvents="none"
          colors={isDark ? EDGE_FADE_DARK : EDGE_FADE_LIGHT}
          locations={EDGE_FADE_LOCATIONS}
          style={[styles.scrollEdgeFade, { height: edgeFadeHeight }]}
        />
      ) : null}

      {/* Floating outer contour shell (Android keeps elevation:0 so translucent BlurView stays 100% pure with no gray bleed) */}
      <View
        style={[
          styles.barShadowWrap,
          {
            borderColor: reduceTransparency
              ? palette.separator
              : isDark
                ? 'rgba(0,0,0,0.50)'
                : 'rgba(20,24,42,0.11)',
            shadowColor: isDark ? '#000000' : 'rgba(28,32,56,0.42)',
          },
        ]}
      >
        {Platform.OS === 'android' && !reduceTransparency ? (
          <LinearGradient
            pointerEvents="none"
            colors={isDark ? UNDER_SHADOW_DARK : UNDER_SHADOW_LIGHT}
            locations={UNDER_SHADOW_LOCATIONS}
            style={styles.androidUnderShadow}
          />
        ) : null}
        <GestureDetector gesture={composedGesture}>
          <View style={[styles.bar, { width: barWidth }]}>
            {/* Isolated static backdrop layer: moving the 120Hz pill never dirties BlurView */}
            <GlassSurface
              asBackground
              role="dock"
              radius={OUTER_RADIUS}
              frostedOnly={hidden}
              style={glassBorderStyle}
            />
            {/* Curved glass specular crown + subtle bottom bounce (zero blur, pure GPU gradient) */}
            {!reduceTransparency ? (
              <LinearGradient
                pointerEvents="none"
                colors={isDark ? SHELL_SHEEN_DARK : SHELL_SHEEN_LIGHT}
                locations={SHELL_SHEEN_LOCATIONS}
                style={styles.shellSheen}
              />
            ) : null}

            {/* Interactive Apple iOS 26 Liquid Glass active lens droplet (GPU-textured for 120Hz glide) */}
            <Reanimated.View
              pointerEvents="none"
              style={[
                styles.indicator,
                {
                  width: cellW,
                  borderWidth: reduceTransparency ? 0 : StyleSheet.hairlineWidth,
                  borderColor: isDark ? 'rgba(0,0,0,0.26)' : 'rgba(20,24,42,0.07)',
                },
                indicatorAnimStyle,
              ]}
            >
              {reduceTransparency ? (
                <View
                  style={[
                    styles.lensSolid,
                    {
                      backgroundColor: isDark ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.96)',
                      borderColor: isDark ? 'rgba(255,255,255,0.26)' : 'rgba(20,24,42,0.09)',
                    },
                  ]}
                />
              ) : (
                <View
                  style={[
                    styles.lensWrap,
                    {
                      borderColor: isDark ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.96)',
                      shadowColor: isDark ? '#000000' : 'rgba(36,24,48,0.24)',
                    },
                  ]}
                >
                  <View renderToHardwareTextureAndroid style={StyleSheet.absoluteFill}>
                    <LinearGradient
                      colors={isDark ? LENS_FILL_DARK : LENS_FILL_LIGHT}
                      locations={LENS_FILL_LOCATIONS}
                      style={StyleSheet.absoluteFill}
                    />
                    {/* Top curved specular reflection + subtle sakura refraction */}
                    <LinearGradient
                      colors={isDark ? LENS_SPECULAR_DARK : LENS_SPECULAR_LIGHT}
                      locations={LENS_FILL_LOCATIONS}
                      style={styles.lensTopSheen}
                    />
                  </View>
                  {/* Interactive drag refraction brighten layer (UI-thread opacity only) */}
                  <Reanimated.View
                    style={[
                      styles.lensInteractiveGlow,
                      {
                        backgroundColor: isDark
                          ? 'rgba(255,255,255,0.12)'
                          : 'rgba(255,255,255,0.36)',
                      },
                      lensInteractiveGlowStyle,
                    ]}
                  />
                </View>
              )}
            </Reanimated.View>

            {items.map((item, i) => (
              <TabCell
                key={item.key}
                item={item}
                index={i}
                litIndexSV={litIndexSV}
                committedActive={i === activeIndex}
                width={cellW}
                isDark={isDark}
                reduceMotion={reduceMotion}
                onActivate={handleA11yActivate}
              />
            ))}
          </View>
        </GestureDetector>
      </View>
    </Reanimated.View>
  );
});

const styles = StyleSheet.create({
  outer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  scrollEdgeFade: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  barShadowWrap: {
    borderRadius: OUTER_RADIUS,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    ...Platform.select({
      ios: {
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.14,
        shadowRadius: 22,
      },
      android: null,
      default: null,
    }),
  },
  androidUnderShadow: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: -10,
    height: 11,
    borderBottomLeftRadius: 12,
    borderBottomRightRadius: 12,
  },
  bar: {
    flexDirection: 'row',
    borderRadius: OUTER_RADIUS,
    borderCurve: 'continuous',
    paddingVertical: BAR_PAD,
    paddingHorizontal: BAR_PAD,
    height: BAR_HEIGHT,
    minHeight: BAR_HEIGHT,
    overflow: 'hidden',
  },
  shellSheen: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: OUTER_RADIUS,
    borderCurve: 'continuous',
  },
  indicator: {
    position: 'absolute',
    top: BAR_PAD,
    bottom: BAR_PAD,
    left: BAR_PAD,
    borderRadius: INNER_RADIUS,
    borderCurve: 'continuous',
  },
  lensSolid: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: INNER_RADIUS,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  lensWrap: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: INNER_RADIUS,
    borderCurve: 'continuous',
    borderWidth: 1,
    overflow: 'hidden',
    ...Platform.select({
      ios: {
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.12,
        shadowRadius: 6,
      },
      android: null,
      default: null,
    }),
  },
  lensTopSheen: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: INNER_RADIUS,
    borderCurve: 'continuous',
  },
  lensInteractiveGlow: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: INNER_RADIUS,
    borderCurve: 'continuous',
  },
  cell: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 3,
    paddingHorizontal: 2,
    borderRadius: INNER_RADIUS,
    borderCurve: 'continuous',
  },
  cellIcon: { alignItems: 'center', justifyContent: 'center' },
  cellStack: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cellStackOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 3,
    paddingHorizontal: 2,
  },
  cellLabel: {
    width: '100%',
    textAlign: 'center',
    includeFontPadding: false,
    marginTop: 2.5,
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0,
  },
  badgeDot: {
    position: 'absolute',
    top: -2,
    right: -5,
    width: 9,
    height: 9,
    borderRadius: 4.5,
    borderCurve: 'continuous',
    borderWidth: 1.5,
  },
});

const MCI_CACHE = new Map<string, (props: { color: string; size: number }) => React.ReactNode>();

export function MCI(name: string) {
  let cached = MCI_CACHE.get(name);
  if (!cached) {
    const IconComp = ({ color, size }: { color: string; size: number }) => (
      <MaterialCommunityIcons name={name} color={color} size={size} />
    );
    MCI_CACHE.set(name, IconComp);
    cached = IconComp;
  }
  return cached;
}

export { motion };
