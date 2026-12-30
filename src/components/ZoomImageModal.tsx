import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Reanimated, {
  cancelAnimation,
  Easing as REasing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useI18n } from '../i18n';
import { fontFamily, radii } from '../theme';
import { APPLE_SPRING_SHEET, APPLE_SPRING_STANDARD } from '../theme/motion';
import { hapticLight, hapticSelection, hapticSuccess } from '../utils/haptics';
import { logWarn } from '../utils/runtimeLog';
import AppToast from './AppToast';
import { ScalePressable } from './Motion';
import { NetworkImage } from './NetworkImage';

const DOUBLE_TAP_ZOOM = 2.5;
const MAX_SCALE = 5;
const MIN_LIVE_SCALE = 0.75;
const MAX_LIVE_SCALE = MAX_SCALE * 1.15;
const ZOOM_THRESHOLD = 1.02;

const DISMISS_DY = 130;
const DISMISS_VY = 900;
const DRAG_SCALE_RANGE = 900;
const DRAG_SCALE_MIN = 0.78;
const DRAG_SHADE_RANGE = 360;
const DRAG_SHADE_MIN = 0.15;
const DRAG_CHROME_RANGE = 140;
const PAN_RUBBER_LIMIT = 44;

const CHROME_DURATION = 180;
const CHROME_SLIDE_OFFSET = 10;

const THUMB_SIZE = 38;
const THUMB_GAP = 8;
const THUMB_STRIDE = THUMB_SIZE + THUMB_GAP;
const THUMB_PADDING_H = 18;

const SUPPORTED_ORIENTATIONS: ('portrait' | 'landscape' | 'landscape-left' | 'landscape-right')[] =
  ['portrait', 'landscape', 'landscape-left', 'landscape-right'];

function clamp(value: number, min: number, max: number) {
  'worklet';
  return Math.max(min, Math.min(max, value));
}

function rubberBand(overscroll: number, limit: number) {
  'worklet';
  const sign = overscroll < 0 ? -1 : 1;
  const abs = Math.abs(overscroll);
  return sign * ((abs * limit) / (abs + limit));
}

const ZoomSlide = React.memo(function ZoomSlide({
  uri,
  slideWidth,
  viewportHeight,
  isGallery,
  isActive,
  resetZoomSeq,
  reduceMotion,
  shadeOpacity,
  chromeOpacity,
  chromeVisible,
  onZoomChange,
  onToggleChrome,
  onClose,
}: {
  uri: string;
  slideWidth: number;
  viewportHeight: number;
  isGallery: boolean;
  isActive: boolean;
  resetZoomSeq: number;
  reduceMotion: boolean;
  shadeOpacity: SharedValue<number>;
  chromeOpacity: SharedValue<number>;
  chromeVisible: boolean;
  onZoomChange: (zoomed: boolean) => void;
  onToggleChrome: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();

  const scale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const dragY = useSharedValue(0);

  const stageW = useSharedValue(slideWidth || 1);
  const stageH = useSharedValue(viewportHeight || 1);

  const isPinchingSV = useSharedValue(false);
  const pinchStartScale = useSharedValue(1);
  const pinchAnchorX = useSharedValue(0);
  const pinchAnchorY = useSharedValue(0);

  const panModeSV = useSharedValue(0); // 0=idle, 1=zoomed pan, 2=vertical drag-to-dismiss
  const panStartX = useSharedValue(0);
  const panStartY = useSharedValue(0);
  const panHandledEndSV = useSharedValue(false);

  const failedSV = useSharedValue(false);
  const chromeVisibleSV = useSharedValue(chromeVisible);
  const reduceMotionSV = useSharedValue(reduceMotion);

  const [loadingImg, setLoadingImg] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [slideZoomed, setSlideZoomed] = useState(false);

  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const chromeVisibleRef = useRef(chromeVisible);
  chromeVisibleRef.current = chromeVisible;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const onToggleChromeRef = useRef(onToggleChrome);
  onToggleChromeRef.current = onToggleChrome;

  useEffect(() => {
    stageW.value = Math.max(1, slideWidth);
  }, [slideWidth, stageW]);

  useEffect(() => {
    stageH.value = Math.max(1, viewportHeight);
  }, [viewportHeight, stageH]);

  useEffect(() => {
    failedSV.value = failed;
  }, [failed, failedSV]);

  useEffect(() => {
    chromeVisibleSV.value = chromeVisible;
  }, [chromeVisible, chromeVisibleSV]);

  useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);

  const notifyZoomState = useCallback((zoomed: boolean) => {
    setSlideZoomed(zoomed);
    if (isActiveRef.current) {
      onZoomChangeRef.current(zoomed);
    }
  }, []);

  const triggerSelectionHaptic = useCallback(() => {
    hapticSelection();
  }, []);

  const triggerDismissHaptic = useCallback(() => {
    hapticLight();
  }, []);

  const triggerToggleChrome = useCallback(() => {
    onToggleChromeRef.current();
  }, []);

  const finishDismissAndClose = useCallback(() => {
    onCloseRef.current();
    requestAnimationFrame(() => {
      cancelAnimation(scale);
      cancelAnimation(translateX);
      cancelAnimation(translateY);
      cancelAnimation(dragY);
      cancelAnimation(shadeOpacity);
      scale.value = 1;
      translateX.value = 0;
      translateY.value = 0;
      dragY.value = 0;
      shadeOpacity.value = 1;
      setSlideZoomed(false);
      onZoomChangeRef.current(false);
    });
  }, [dragY, scale, shadeOpacity, translateX, translateY]);

  const resetTransformImmediate = useCallback(() => {
    cancelAnimation(scale);
    cancelAnimation(translateX);
    cancelAnimation(translateY);
    cancelAnimation(dragY);
    cancelAnimation(shadeOpacity);
    cancelAnimation(chromeOpacity);
    scale.value = 1;
    translateX.value = 0;
    translateY.value = 0;
    dragY.value = 0;
    shadeOpacity.value = 1;
    chromeOpacity.value = chromeVisibleRef.current ? 1 : 0;
    setSlideZoomed(false);
  }, [chromeOpacity, dragY, scale, shadeOpacity, translateX, translateY]);

  const springResetTransform = useCallback(() => {
    cancelAnimation(scale);
    cancelAnimation(translateX);
    cancelAnimation(translateY);
    if (reduceMotionSV.value) {
      scale.value = 1;
      translateX.value = 0;
      translateY.value = 0;
    } else {
      scale.value = withSpring(1, APPLE_SPRING_STANDARD);
      translateX.value = withSpring(0, APPLE_SPRING_STANDARD);
      translateY.value = withSpring(0, APPLE_SPRING_STANDARD);
    }
    setSlideZoomed(false);
    if (isActiveRef.current) {
      onZoomChangeRef.current(false);
    }
  }, [reduceMotionSV, scale, translateX, translateY]);

  useEffect(() => {
    setLoadingImg(Boolean(uri));
    setFailed(false);
    setRetryKey(0);
    resetTransformImmediate();
    if (isActiveRef.current) {
      onZoomChangeRef.current(false);
    }
  }, [uri, resetTransformImmediate]);

  useEffect(() => {
    if (!isActive) {
      resetTransformImmediate();
    }
  }, [isActive, resetTransformImmediate]);

  useEffect(() => {
    if (resetZoomSeq > 0 && isActive) {
      springResetTransform();
    }
  }, [resetZoomSeq, isActive, springResetTransform]);

  const handleStageLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const { width, height } = e.nativeEvent.layout;
      if (width > 0) stageW.value = width;
      if (height > 0) stageH.value = height;
    },
    [stageH, stageW],
  );

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .onStart((e) => {
          'worklet';
          if (failedSV.value) return;
          isPinchingSV.value = true;
          panModeSV.value = 0;
          cancelAnimation(scale);
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          cancelAnimation(dragY);
          dragY.value = 0;
          cancelAnimation(shadeOpacity);
          shadeOpacity.value = 1;
          cancelAnimation(chromeOpacity);
          chromeOpacity.value = chromeVisibleSV.value ? 1 : 0;
          const curScale = Math.max(0.5, scale.value);
          pinchStartScale.value = curScale;
          const fx = e.focalX - stageW.value / 2;
          const fy = e.focalY - stageH.value / 2;
          pinchAnchorX.value = (fx - translateX.value) / curScale;
          pinchAnchorY.value = (fy - translateY.value) / curScale;
        })
        .onUpdate((e) => {
          'worklet';
          if (failedSV.value || !isPinchingSV.value || e.numberOfPointers < 2) return;
          const nextScale = clamp(pinchStartScale.value * e.scale, MIN_LIVE_SCALE, MAX_LIVE_SCALE);
          const fx = e.focalX - stageW.value / 2;
          const fy = e.focalY - stageH.value / 2;
          const rawTx = fx - pinchAnchorX.value * nextScale;
          const rawTy = fy - pinchAnchorY.value * nextScale;
          scale.value = nextScale;
          if (nextScale < 1) {
            const damping = clamp((nextScale - MIN_LIVE_SCALE) / (1 - MIN_LIVE_SCALE), 0.15, 1);
            translateX.value = rawTx * damping * 0.4;
            translateY.value = rawTy * damping * 0.4;
          } else {
            translateX.value = rawTx;
            translateY.value = rawTy;
          }
        })
        .onEnd(() => {
          'worklet';
          if (failedSV.value) return;
          isPinchingSV.value = false;
          const rm = reduceMotionSV.value;
          const finalScale = clamp(scale.value, 1, MAX_SCALE);
          if (finalScale <= ZOOM_THRESHOLD) {
            if (rm) {
              scale.value = 1;
              translateX.value = 0;
              translateY.value = 0;
            } else {
              scale.value = withSpring(1, APPLE_SPRING_STANDARD);
              translateX.value = withSpring(0, APPLE_SPRING_STANDARD);
              translateY.value = withSpring(0, APPLE_SPRING_STANDARD);
            }
            scheduleOnRN(notifyZoomState, false);
            return;
          }
          const maxX = Math.max(0, (stageW.value * (finalScale - 1)) / 2);
          const maxY = Math.max(0, (stageH.value * (finalScale - 1)) / 2);
          const clampedX = clamp(translateX.value, -maxX, maxX);
          const clampedY = clamp(translateY.value, -maxY, maxY);
          if (rm) {
            scale.value = finalScale;
            translateX.value = clampedX;
            translateY.value = clampedY;
          } else {
            scale.value = withSpring(finalScale, APPLE_SPRING_STANDARD);
            translateX.value = withSpring(clampedX, APPLE_SPRING_STANDARD);
            translateY.value = withSpring(clampedY, APPLE_SPRING_STANDARD);
          }
          scheduleOnRN(notifyZoomState, true);
        })
        .onFinalize(() => {
          'worklet';
          isPinchingSV.value = false;
        }),
    [
      chromeOpacity,
      chromeVisibleSV,
      dragY,
      failedSV,
      isPinchingSV,
      notifyZoomState,
      panModeSV,
      pinchAnchorX,
      pinchAnchorY,
      pinchStartScale,
      reduceMotionSV,
      scale,
      shadeOpacity,
      stageH,
      stageW,
      translateX,
      translateY,
    ],
  );

  const panGesture = useMemo(() => {
    const base = Gesture.Pan().maxPointers(1);
    if (!slideZoomed) {
      base.activeOffsetY([-12, 12]).failOffsetX([-20, 20]);
    } else {
      base.minDistance(4);
    }
    return base
      .onStart(() => {
        'worklet';
        panHandledEndSV.value = false;
        if (isPinchingSV.value) {
          panModeSV.value = 0;
          return;
        }
        if (scale.value > ZOOM_THRESHOLD) {
          panModeSV.value = 1;
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          panStartX.value = translateX.value;
          panStartY.value = translateY.value;
        } else {
          panModeSV.value = 2;
          cancelAnimation(dragY);
          cancelAnimation(shadeOpacity);
          cancelAnimation(chromeOpacity);
        }
      })
      .onUpdate((e) => {
        'worklet';
        if (isPinchingSV.value) return;
        if (panModeSV.value === 1) {
          const s = scale.value;
          const maxX = Math.max(0, (stageW.value * (s - 1)) / 2);
          const maxY = Math.max(0, (stageH.value * (s - 1)) / 2);
          const rawX = panStartX.value + e.translationX;
          const rawY = panStartY.value + e.translationY;
          translateX.value =
            rawX > maxX
              ? maxX + rubberBand(rawX - maxX, PAN_RUBBER_LIMIT)
              : rawX < -maxX
                ? -maxX + rubberBand(rawX + maxX, PAN_RUBBER_LIMIT)
                : rawX;
          translateY.value =
            rawY > maxY
              ? maxY + rubberBand(rawY - maxY, PAN_RUBBER_LIMIT)
              : rawY < -maxY
                ? -maxY + rubberBand(rawY + maxY, PAN_RUBBER_LIMIT)
                : rawY;
          return;
        }
        if (panModeSV.value === 2) {
          const dy = e.translationY;
          dragY.value = dy;
          const absDy = Math.abs(dy);
          shadeOpacity.value = clamp(1 - absDy / DRAG_SHADE_RANGE, DRAG_SHADE_MIN, 1);
          if (chromeVisibleSV.value) {
            chromeOpacity.value = clamp(1 - absDy / DRAG_CHROME_RANGE, 0, 1);
          }
        }
      })
      .onEnd((e, success) => {
        'worklet';
        panHandledEndSV.value = true;
        const mode = panModeSV.value;
        panModeSV.value = 0;
        const rm = reduceMotionSV.value;

        if (mode === 1) {
          const s = clamp(scale.value, 1, MAX_SCALE);
          const maxX = Math.max(0, (stageW.value * (s - 1)) / 2);
          const maxY = Math.max(0, (stageH.value * (s - 1)) / 2);
          const targetX = clamp(translateX.value, -maxX, maxX);
          const targetY = clamp(translateY.value, -maxY, maxY);
          if (rm) {
            translateX.value = targetX;
            translateY.value = targetY;
          } else {
            translateX.value = withSpring(targetX, {
              ...APPLE_SPRING_STANDARD,
              velocity: e.velocityX,
            });
            translateY.value = withSpring(targetY, {
              ...APPLE_SPRING_STANDARD,
              velocity: e.velocityY,
            });
          }
          return;
        }

        if (mode === 2) {
          const shouldDismiss =
            success &&
            (Math.abs(e.translationY) > DISMISS_DY || Math.abs(e.velocityY) > DISMISS_VY);
          if (shouldDismiss) {
            scheduleOnRN(triggerDismissHaptic);
            if (rm) {
              shadeOpacity.value = 0;
              chromeOpacity.value = 0;
              scheduleOnRN(finishDismissAndClose);
              return;
            }
            const dir =
              Math.abs(e.velocityY) > 200
                ? e.velocityY >= 0
                  ? 1
                  : -1
                : e.translationY >= 0
                  ? 1
                  : -1;
            const exitDist = Math.max(stageH.value * 0.78, 460);
            const speed = Math.min(Math.max(Math.abs(e.velocityY), 900), 2600);
            const duration = Math.round(clamp(220 - (speed - 900) * 0.05, 130, 210));
            shadeOpacity.value = withTiming(0, {
              duration,
              easing: REasing.out(REasing.cubic),
            });
            chromeOpacity.value = withTiming(0, {
              duration: Math.min(110, duration),
              easing: REasing.out(REasing.cubic),
            });
            dragY.value = withTiming(
              dir * exitDist,
              { duration, easing: REasing.out(REasing.cubic) },
              (finished) => {
                if (finished) {
                  scheduleOnRN(finishDismissAndClose);
                }
              },
            );
            return;
          }

          if (rm) {
            dragY.value = 0;
            shadeOpacity.value = 1;
            chromeOpacity.value = chromeVisibleSV.value ? 1 : 0;
          } else {
            dragY.value = withSpring(0, {
              ...APPLE_SPRING_SHEET,
              velocity: e.velocityY,
            });
            shadeOpacity.value = withSpring(1, APPLE_SPRING_SHEET);
            chromeOpacity.value = withTiming(chromeVisibleSV.value ? 1 : 0, {
              duration: 160,
              easing: REasing.out(REasing.cubic),
            });
          }
        }
      })
      .onFinalize(() => {
        'worklet';
        if (panHandledEndSV.value) return;
        const mode = panModeSV.value;
        panModeSV.value = 0;
        if (mode === 2) {
          if (reduceMotionSV.value) {
            dragY.value = 0;
            shadeOpacity.value = 1;
            chromeOpacity.value = chromeVisibleSV.value ? 1 : 0;
          } else {
            dragY.value = withSpring(0, APPLE_SPRING_SHEET);
            shadeOpacity.value = withSpring(1, APPLE_SPRING_SHEET);
            chromeOpacity.value = withTiming(chromeVisibleSV.value ? 1 : 0, {
              duration: 160,
              easing: REasing.out(REasing.cubic),
            });
          }
        }
      });
  }, [
    chromeOpacity,
    chromeVisibleSV,
    dragY,
    finishDismissAndClose,
    isPinchingSV,
    panHandledEndSV,
    panModeSV,
    panStartX,
    panStartY,
    reduceMotionSV,
    scale,
    shadeOpacity,
    slideZoomed,
    stageH,
    stageW,
    translateX,
    translateY,
    triggerDismissHaptic,
  ]);

  const doubleTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(2)
        .maxDuration(280)
        .maxDistance(20)
        .onEnd((e, success) => {
          'worklet';
          if (!success || failedSV.value) return;
          scheduleOnRN(triggerSelectionHaptic);
          const rm = reduceMotionSV.value;
          cancelAnimation(scale);
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          if (scale.value > ZOOM_THRESHOLD) {
            if (rm) {
              scale.value = 1;
              translateX.value = 0;
              translateY.value = 0;
            } else {
              scale.value = withSpring(1, APPLE_SPRING_STANDARD);
              translateX.value = withSpring(0, APPLE_SPRING_STANDARD);
              translateY.value = withSpring(0, APPLE_SPRING_STANDARD);
            }
            scheduleOnRN(notifyZoomState, false);
            return;
          }
          const targetScale = DOUBLE_TAP_ZOOM;
          const fx = e.x - stageW.value / 2;
          const fy = e.y - stageH.value / 2;
          const maxX = Math.max(0, (stageW.value * (targetScale - 1)) / 2);
          const maxY = Math.max(0, (stageH.value * (targetScale - 1)) / 2);
          const targetX = clamp(fx * (1 - targetScale), -maxX, maxX);
          const targetY = clamp(fy * (1 - targetScale), -maxY, maxY);
          if (rm) {
            scale.value = targetScale;
            translateX.value = targetX;
            translateY.value = targetY;
          } else {
            scale.value = withSpring(targetScale, APPLE_SPRING_STANDARD);
            translateX.value = withSpring(targetX, APPLE_SPRING_STANDARD);
            translateY.value = withSpring(targetY, APPLE_SPRING_STANDARD);
          }
          scheduleOnRN(notifyZoomState, true);
        }),
    [
      failedSV,
      notifyZoomState,
      reduceMotionSV,
      scale,
      stageH,
      stageW,
      translateX,
      translateY,
      triggerSelectionHaptic,
    ],
  );

  const singleTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(1)
        .maxDuration(260)
        .onEnd((_e, success) => {
          'worklet';
          if (!success || failedSV.value) return;
          scheduleOnRN(triggerToggleChrome);
        }),
    [failedSV, triggerToggleChrome],
  );

  const composedGesture = useMemo(
    () =>
      Gesture.Simultaneous(
        pinchGesture,
        panGesture,
        Gesture.Exclusive(doubleTapGesture, singleTapGesture),
      ),
    [doubleTapGesture, panGesture, pinchGesture, singleTapGesture],
  );

  const dragLayerStyle = useAnimatedStyle(() => {
    const absDy = Math.abs(dragY.value);
    const dragScale = clamp(1 - absDy / DRAG_SCALE_RANGE, DRAG_SCALE_MIN, 1);
    return {
      transform: [{ translateY: dragY.value }, { scale: dragScale }],
    };
  });

  const imageAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <View style={[styles.slideWrap, isGallery ? { width: slideWidth } : undefined]}>
      <GestureDetector gesture={composedGesture}>
        <View
          collapsable={false}
          onLayout={handleStageLayout}
          style={[styles.stage, isGallery && styles.stageGalleryGap]}
        >
          <Reanimated.View style={[styles.dragLayer, dragLayerStyle]}>
            <Reanimated.View style={[styles.image, imageAnimStyle]}>
              <NetworkImage
                key={`${uri}#${retryKey}`}
                source={{ uri }}
                resizeMode="contain"
                style={styles.fill}
                fallback={false}
                onLoadStart={() => setLoadingImg(true)}
                onLoad={() => {
                  setLoadingImg(false);
                  setFailed(false);
                }}
                onError={(e: any) => {
                  setLoadingImg(false);
                  setFailed(true);
                  const safe = uri.split('?')[0];
                  const reason = String(e?.nativeEvent?.error || 'unknown');
                  logWarn(`[ZoomImageModal] 图片加载失败: ${safe} err=${reason}`, 'ui.image');
                }}
              />
            </Reanimated.View>
          </Reanimated.View>
          {loadingImg ? (
            <View style={styles.hintWrap} pointerEvents="none">
              <ActivityIndicator color="rgba(255,255,255,0.88)" size="large" />
            </View>
          ) : null}
        </View>
      </GestureDetector>

      {failed ? (
        <View style={styles.hintWrap} pointerEvents="box-none">
          <MaterialCommunityIcons
            name="image-broken-variant"
            size={36}
            color="rgba(255,255,255,0.55)"
          />
          <Text style={styles.hintText}>{t('图片加载失败')}</Text>
          <ScalePressable
            style={styles.retryBtn}
            onPress={() => {
              hapticSelection();
              setFailed(false);
              setLoadingImg(true);
              setRetryKey((k) => k + 1);
            }}
            pressedScale={0.95}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel={t('重试')}
          >
            <MaterialCommunityIcons name="refresh" size={16} color="#fff" />
            <Text style={styles.retryText}>{t('重试')}</Text>
          </ScalePressable>
        </View>
      ) : null}
    </View>
  );
});

const ThumbStripItem = React.memo(function ThumbStripItem({
  uri,
  index,
  active,
  onSelect,
}: {
  uri: string;
  index: number;
  active: boolean;
  onSelect: (index: number) => void;
}) {
  return (
    <ScalePressable
      pressedScale={0.92}
      activeOpacity={0.88}
      onPress={() => onSelect(index)}
      style={[styles.thumbItem, active ? styles.thumbItemActive : styles.thumbItemIdle]}
    >
      <NetworkImage
        source={{ uri }}
        resizeMode="cover"
        thumbnail={120}
        style={styles.thumbImg}
        fallback={false}
      />
    </ScalePressable>
  );
});

function ZoomImageModal({
  url,
  images,
  initialIndex = 0,
  onClose,
  onDownload,
  onShare,
}: {
  url: string;
  images?: string[];
  initialIndex?: number;
  onClose: () => void;
  onDownload?: (activeUrl: string) => void | Promise<unknown>;
  onShare?: (activeUrl: string) => void;
}) {
  const { t } = useI18n();
  const { reduceMotion } = useAccessibilityPrefs();
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();

  const shadeOpacity = useSharedValue(1);
  const chromeOpacity = useSharedValue(1);
  const reduceMotionSV = useSharedValue(reduceMotion);

  useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);

  const listRef = useRef<FlatList<string> | null>(null);
  const thumbListRef = useRef<FlatList<string> | null>(null);
  const thumbViewportWRef = useRef(0);
  const thumbInitialSyncedRef = useRef(false);
  const wasOpenRef = useRef(false);
  const winWRef = useRef(winW);
  winWRef.current = winW;

  const gallery = useMemo(() => {
    if (!url) return [];
    if (images && images.length > 0) {
      if (images[initialIndex] === url || images.includes(url)) return images;
      return [url, ...images];
    }
    return [url];
  }, [url, images, initialIndex]);

  const galleryKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return gallery.map((item) => {
      const count = seen.get(item) ?? 0;
      seen.set(item, count + 1);
      return count === 0 ? item : `${item}#${count}`;
    });
  }, [gallery]);

  const galleryLenRef = useRef(gallery.length);
  galleryLenRef.current = gallery.length;

  const startIndex = useMemo(() => {
    if (!gallery.length) return 0;
    if (gallery[initialIndex] === url) return initialIndex;
    const found = gallery.indexOf(url);
    return found >= 0 ? found : 0;
  }, [gallery, initialIndex, url]);

  const [activeIndex, setActiveIndex] = useState(startIndex);
  const [isZoomed, setIsZoomed] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [resetZoomSeq, setResetZoomSeq] = useState(0);
  const [downloadingUrl, setDownloadingUrl] = useState('');
  const [downloadedUrl, setDownloadedUrl] = useState('');

  const activeIndexRef = useRef(startIndex);
  activeIndexRef.current = activeIndex;
  const downloadedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (downloadedTimerRef.current) {
        clearTimeout(downloadedTimerRef.current);
        downloadedTimerRef.current = null;
      }
    },
    [],
  );

  const syncThumbToIndex = useCallback((idx: number, animated: boolean) => {
    const count = galleryLenRef.current;
    if (count <= 1) return;
    const viewportW = thumbViewportWRef.current || winWRef.current || 0;
    if (viewportW <= 0) return;
    const totalW = THUMB_PADDING_H * 2 + count * THUMB_STRIDE;
    const maxOffset = Math.max(0, totalW - viewportW);
    if (maxOffset <= 0) return;
    const centerX = THUMB_PADDING_H + clamp(idx, 0, count - 1) * THUMB_STRIDE + THUMB_STRIDE / 2;
    const targetOffset = clamp(centerX - viewportW / 2, 0, maxOffset);
    try {
      thumbListRef.current?.scrollToOffset({
        offset: targetOffset,
        animated: animated && !reduceMotionRef.current,
      });
    } catch {}
  }, []);

  useEffect(() => {
    if (!gallery.length) {
      wasOpenRef.current = false;
      thumbInitialSyncedRef.current = false;
      setDownloadingUrl('');
      setDownloadedUrl('');
      if (downloadedTimerRef.current) {
        clearTimeout(downloadedTimerRef.current);
        downloadedTimerRef.current = null;
      }
      return;
    }

    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = true;
    cancelAnimation(shadeOpacity);
    cancelAnimation(chromeOpacity);
    shadeOpacity.value = 1;
    chromeOpacity.value = 1;
    setChromeVisible(true);
    setActiveIndex(startIndex);
    activeIndexRef.current = startIndex;
    setIsZoomed(false);
    setResetZoomSeq(0);
    setDownloadingUrl('');
    setDownloadedUrl('');

    // Initial mount uses initialScrollIndex + getItemLayout directly (no open flash).
    // Only jump imperatively if URL/startIndex changes while the modal is already open.
    if (wasOpen && gallery.length > 1 && winWRef.current > 0) {
      try {
        listRef.current?.scrollToIndex({ index: startIndex, animated: false });
      } catch {}
      syncThumbToIndex(startIndex, false);
    }
  }, [gallery.length, startIndex, url, shadeOpacity, chromeOpacity, syncThumbToIndex]);

  const toggleChrome = useCallback(() => {
    setChromeVisible((prev) => {
      const next = !prev;
      cancelAnimation(chromeOpacity);
      if (reduceMotionRef.current) {
        chromeOpacity.value = next ? 1 : 0;
      } else {
        chromeOpacity.value = withTiming(next ? 1 : 0, {
          duration: CHROME_DURATION,
          easing: REasing.out(REasing.cubic),
        });
      }
      return next;
    });
  }, [chromeOpacity]);

  const activeUrl = gallery[activeIndex] || url;

  const handleMomentumEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!winW) return;
      const idx = clamp(Math.round(e.nativeEvent.contentOffset.x / winW), 0, gallery.length - 1);
      if (idx !== activeIndexRef.current) {
        activeIndexRef.current = idx;
        setActiveIndex(idx);
        syncThumbToIndex(idx, true);
      }
      setIsZoomed(false);
    },
    [winW, gallery.length, syncThumbToIndex],
  );

  const handleSelectThumb = useCallback(
    (index: number) => {
      if (index === activeIndexRef.current) return;
      hapticSelection();
      const prevIdx = activeIndexRef.current;
      setIsZoomed(false);
      activeIndexRef.current = index;
      setActiveIndex(index);
      const smooth = !reduceMotionRef.current && Math.abs(index - prevIdx) === 1;
      if (winW > 0) {
        try {
          listRef.current?.scrollToOffset({ offset: index * winW, animated: smooth });
        } catch {}
      }
      syncThumbToIndex(index, true);
    },
    [winW, syncThumbToIndex],
  );

  const handleDownloadPress = useCallback(async () => {
    if (!onDownload || !activeUrl || downloadingUrl === activeUrl) return;
    hapticSelection();
    const targetUrl = activeUrl;
    const ret = onDownload(targetUrl);
    if (ret && typeof (ret as Promise<unknown>).then === 'function') {
      setDownloadingUrl(targetUrl);
      setDownloadedUrl('');
      try {
        await ret;
        hapticSuccess();
        setDownloadedUrl(targetUrl);
        if (downloadedTimerRef.current) clearTimeout(downloadedTimerRef.current);
        downloadedTimerRef.current = setTimeout(() => {
          downloadedTimerRef.current = null;
          setDownloadedUrl((prev) => (prev === targetUrl ? '' : prev));
        }, 1600);
      } catch {
      } finally {
        setDownloadingUrl((prev) => (prev === targetUrl ? '' : prev));
      }
    }
  }, [onDownload, activeUrl, downloadingUrl]);

  const handleClosePress = useCallback(() => {
    hapticSelection();
    onClose();
  }, [onClose]);

  const handleResetZoomPress = useCallback(() => {
    hapticSelection();
    setResetZoomSeq((k) => k + 1);
  }, []);

  const handleSharePress = useCallback(() => {
    hapticSelection();
    onShare?.(activeUrl);
  }, [activeUrl, onShare]);

  const handleThumbLayout = useCallback(
    (e: LayoutChangeEvent) => {
      thumbViewportWRef.current = e.nativeEvent.layout.width;
      if (!thumbInitialSyncedRef.current) {
        thumbInitialSyncedRef.current = true;
        syncThumbToIndex(activeIndexRef.current, false);
      }
    },
    [syncThumbToIndex],
  );

  const getItemLayout = useCallback(
    (_data: ArrayLike<string> | null | undefined, index: number) => ({
      length: winW,
      offset: winW * index,
      index,
    }),
    [winW],
  );

  const getThumbLayout = useCallback(
    (_data: ArrayLike<string> | null | undefined, index: number) => ({
      length: THUMB_STRIDE,
      offset: THUMB_STRIDE * index,
      index,
    }),
    [],
  );

  const pagerKeyExtractor = useCallback(
    (item: string, index: number) => galleryKeys[index] || item,
    [galleryKeys],
  );

  const thumbKeyExtractor = useCallback(
    (item: string, index: number) => `thumb:${galleryKeys[index] || item}`,
    [galleryKeys],
  );

  const renderPagerItem = useCallback(
    ({ item, index }: { item: string; index: number }) => (
      <ZoomSlide
        uri={item}
        slideWidth={winW}
        viewportHeight={winH}
        isGallery
        isActive={index === activeIndex}
        resetZoomSeq={resetZoomSeq}
        reduceMotion={reduceMotion}
        shadeOpacity={shadeOpacity}
        chromeOpacity={chromeOpacity}
        chromeVisible={chromeVisible}
        onZoomChange={setIsZoomed}
        onToggleChrome={toggleChrome}
        onClose={onClose}
      />
    ),
    [
      activeIndex,
      chromeOpacity,
      chromeVisible,
      onClose,
      reduceMotion,
      resetZoomSeq,
      shadeOpacity,
      toggleChrome,
      winH,
      winW,
    ],
  );

  const renderThumbItem = useCallback(
    ({ item, index }: { item: string; index: number }) => (
      <ThumbStripItem
        uri={item}
        index={index}
        active={index === activeIndex}
        onSelect={handleSelectThumb}
      />
    ),
    [activeIndex, handleSelectThumb],
  );

  const shadeAnimStyle = useAnimatedStyle(() => ({
    opacity: shadeOpacity.value,
  }));

  const chromeGradStyle = useAnimatedStyle(() => ({
    opacity: chromeOpacity.value,
  }));

  const topBarAnimStyle = useAnimatedStyle(() => ({
    opacity: chromeOpacity.value,
    transform: [
      { translateY: reduceMotionSV.value ? 0 : (1 - chromeOpacity.value) * -CHROME_SLIDE_OFFSET },
    ],
  }));

  const bottomAreaAnimStyle = useAnimatedStyle(() => ({
    opacity: chromeOpacity.value,
    transform: [
      { translateY: reduceMotionSV.value ? 0 : (1 - chromeOpacity.value) * CHROME_SLIDE_OFFSET },
    ],
  }));

  const isMulti = gallery.length > 1;
  const hasActions = Boolean(onDownload || onShare);
  const isDownloadingActive = Boolean(activeUrl && downloadingUrl === activeUrl);
  const isDownloadedActive = Boolean(activeUrl && downloadedUrl === activeUrl);

  return (
    <Modal
      visible={gallery.length > 0}
      transparent
      animationType={reduceMotion ? 'none' : 'fade'}
      supportedOrientations={SUPPORTED_ORIENTATIONS}
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <GestureHandlerRootView style={styles.modalRoot}>
        <Reanimated.View style={[styles.shadeBg, shadeAnimStyle]} pointerEvents="none" />
        <View style={styles.contentLayer}>
          {gallery.length > 0 ? <StatusBar style="light" /> : null}
          {isMulti ? (
            <FlatList
              ref={listRef}
              data={gallery}
              extraData={activeIndex}
              horizontal
              pagingEnabled
              removeClippedSubviews={false}
              scrollEnabled={!isZoomed}
              showsHorizontalScrollIndicator={false}
              keyExtractor={pagerKeyExtractor}
              initialScrollIndex={startIndex}
              getItemLayout={getItemLayout}
              initialNumToRender={3}
              maxToRenderPerBatch={3}
              windowSize={5}
              scrollEventThrottle={64}
              onMomentumScrollEnd={handleMomentumEnd}
              onScrollToIndexFailed={() => undefined}
              renderItem={renderPagerItem}
            />
          ) : gallery.length === 1 ? (
            <ZoomSlide
              uri={gallery[0]}
              slideWidth={winW}
              viewportHeight={winH}
              isGallery={false}
              isActive
              resetZoomSeq={resetZoomSeq}
              reduceMotion={reduceMotion}
              shadeOpacity={shadeOpacity}
              chromeOpacity={chromeOpacity}
              chromeVisible={chromeVisible}
              onZoomChange={setIsZoomed}
              onToggleChrome={toggleChrome}
              onClose={onClose}
            />
          ) : null}

          <Reanimated.View
            pointerEvents="none"
            style={[styles.topGrad, { height: insets.top + 84 }, chromeGradStyle]}
          >
            <LinearGradient
              colors={['rgba(0,0,0,0.62)', 'rgba(0,0,0,0)']}
              style={StyleSheet.absoluteFill}
            />
          </Reanimated.View>

          <Reanimated.View
            pointerEvents="none"
            style={[
              styles.bottomGrad,
              { height: (isMulti ? 156 : 108) + Math.max(insets.bottom, 16) },
              chromeGradStyle,
            ]}
          >
            <LinearGradient
              colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.74)']}
              style={StyleSheet.absoluteFill}
            />
          </Reanimated.View>

          <Reanimated.View
            style={[styles.topBar, { top: insets.top + 10 }, topBarAnimStyle]}
            pointerEvents={chromeVisible ? 'box-none' : 'none'}
          >
            <ScalePressable
              style={styles.iconCircleBtn}
              onPress={handleClosePress}
              pressedScale={0.92}
              activeOpacity={0.82}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityRole="button"
              accessibilityLabel={t('关闭')}
            >
              <MaterialCommunityIcons name="close" size={20} color="#fff" />
            </ScalePressable>

            {isMulti ? (
              <View style={styles.counterPill} pointerEvents="none">
                <Text style={styles.counterText}>
                  {activeIndex + 1} / {gallery.length}
                </Text>
              </View>
            ) : (
              <View />
            )}

            {isZoomed ? (
              <ScalePressable
                style={styles.resetZoomPill}
                onPress={handleResetZoomPress}
                pressedScale={0.94}
                activeOpacity={0.82}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                accessibilityRole="button"
                accessibilityLabel={t('还原')}
              >
                <MaterialCommunityIcons name="magnify-minus-outline" size={16} color="#fff" />
                <Text style={styles.resetZoomText}>1×</Text>
              </ScalePressable>
            ) : (
              <View style={styles.topBarPlaceholder} />
            )}
          </Reanimated.View>

          {isMulti || hasActions ? (
            <Reanimated.View
              style={[
                styles.bottomArea,
                { bottom: Math.max(insets.bottom, 16) + 12 },
                bottomAreaAnimStyle,
              ]}
              pointerEvents={chromeVisible ? 'box-none' : 'none'}
            >
              {isMulti ? (
                <FlatList
                  ref={thumbListRef}
                  data={gallery}
                  extraData={activeIndex}
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  removeClippedSubviews={false}
                  keyExtractor={thumbKeyExtractor}
                  getItemLayout={getThumbLayout}
                  onLayout={handleThumbLayout}
                  onScrollToIndexFailed={() => undefined}
                  contentContainerStyle={styles.thumbStripContent}
                  style={styles.thumbStripList}
                  renderItem={renderThumbItem}
                />
              ) : null}

              {hasActions ? (
                <View style={styles.dockOuter}>
                  {onDownload ? (
                    <ScalePressable
                      style={styles.dockBtn}
                      onPress={() => void handleDownloadPress()}
                      disabled={isDownloadingActive}
                      pressedScale={0.94}
                      activeOpacity={0.82}
                      accessibilityRole="button"
                      accessibilityLabel={
                        isDownloadedActive
                          ? t('下载完成')
                          : isDownloadingActive
                            ? t('下载中')
                            : t('下载')
                      }
                    >
                      {isDownloadingActive ? (
                        <ActivityIndicator size="small" color="#fff" />
                      ) : (
                        <MaterialCommunityIcons
                          name={isDownloadedActive ? 'check' : 'download-outline'}
                          size={19}
                          color={isDownloadedActive ? '#34C759' : '#fff'}
                        />
                      )}
                      <Text
                        style={[
                          styles.dockBtnText,
                          isDownloadedActive ? styles.dockBtnTextSuccess : undefined,
                        ]}
                      >
                        {isDownloadedActive
                          ? t('下载完成')
                          : isDownloadingActive
                            ? t('下载中')
                            : t('下载')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                  {onDownload && onShare ? <View style={styles.dockDivider} /> : null}
                  {onShare ? (
                    <ScalePressable
                      style={styles.dockBtn}
                      onPress={handleSharePress}
                      pressedScale={0.94}
                      activeOpacity={0.82}
                      accessibilityRole="button"
                      accessibilityLabel={t('分享')}
                    >
                      <MaterialCommunityIcons name="share-variant-outline" size={18} color="#fff" />
                      <Text style={styles.dockBtnText}>{t('分享')}</Text>
                    </ScalePressable>
                  ) : null}
                </View>
              ) : null}
            </Reanimated.View>
          ) : null}
        </View>
        {gallery.length > 0 ? <AppToast passive /> : null}
      </GestureHandlerRootView>
    </Modal>
  );
}

export default React.memo(ZoomImageModal);

const styles = StyleSheet.create({
  modalRoot: { flex: 1 },
  shadeBg: { ...StyleSheet.absoluteFillObject, backgroundColor: '#000000' },
  contentLayer: { flex: 1 },
  slideWrap: { flex: 1, height: '100%' },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  stageGalleryGap: { paddingHorizontal: 6 },
  dragLayer: { width: '100%', height: '100%' },
  image: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  fill: { width: '100%', height: '100%' },

  topGrad: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
  bottomGrad: { position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 1 },

  topBar: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topBarPlaceholder: { width: 38, height: 38 },
  iconCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(26,27,34,0.74)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  counterPill: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(26,27,34,0.74)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  counterText: {
    color: '#fff',
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  resetZoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 17,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(26,27,34,0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  resetZoomText: {
    color: '#fff',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },

  hintWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  hintText: {
    color: 'rgba(255,255,255,0.78)',
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(26,27,34,0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  retryText: { color: '#fff', fontSize: 13, fontFamily: fontFamily.system, fontWeight: '700' },

  bottomArea: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 3,
    alignItems: 'center',
    gap: 12,
  },
  thumbStripList: { maxHeight: 46, maxWidth: '100%', flexGrow: 0 },
  thumbStripContent: { paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' },
  thumbItem: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    marginHorizontal: THUMB_GAP / 2,
    borderRadius: 9,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  thumbItemActive: {
    borderWidth: 2,
    borderColor: '#fff',
    opacity: 1,
    transform: [{ scale: 1.06 }],
  },
  thumbItemIdle: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
    opacity: 0.52,
  },
  thumbImg: { width: '100%', height: '100%' },

  dockOuter: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 24,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(26,27,34,0.8)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
    overflow: 'hidden',
  },
  dockBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  dockBtnText: {
    color: '#fff',
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  dockBtnTextSuccess: {
    color: '#34C759',
  },
  dockDivider: {
    width: StyleSheet.hairlineWidth,
    height: 18,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
});
