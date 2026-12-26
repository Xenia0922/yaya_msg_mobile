import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Reanimated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useI18n } from '../i18n';
import { isOfficialIosLiquidGlassSupported } from '../native/IosLiquidGlassView';
import { usePalette } from '../theme';
import { APPLE_SPRING_SHEET, APPLE_SPRING_STANDARD } from '../theme/motion';
import { hapticSelection } from '../utils/haptics';
import { GlassSurface } from './GlassSurface';
import { IOS_MODAL_KB_DONE_ID, IosKeyboardDoneAccessory } from './IosKeyboardDoneAccessory';

const SHEET_ENTER_OFFSET = 420;
const SHEET_BACKDROP_ENTER_DURATION = 190;
const SHEET_EXIT_DURATION = 175;
const SHEET_SWIPE_EXIT_FALLBACK_MS = 280;
const SHEET_DISMISS_DY = 84;
const SHEET_DISMISS_VY = 650;
const SHEET_RUBBER_LIMIT = 46;
const SHEET_BACKDROP_FADE_RANGE = 360;

const CARD_ENTER_SCALE = 0.94;
const CARD_ENTER_TRANSLATE_Y = 10;
const CARD_BACKDROP_ENTER_DURATION = 170;
const CARD_EXIT_DURATION = 150;
const CARD_EXIT_EASE = Easing.bezier(0.32, 0, 0.67, 0);

export interface AppleBottomSheetProps {
  visible: boolean;
  onClose: () => void;
  onRequestClose?: () => void;
  children: React.ReactNode;
  sheetStyle?: StyleProp<ViewStyle>;
  backdropColor?: string;
  showHandle?: boolean;
  handleColor?: string;
  swipeToDismiss?: boolean;
  radius?: number;
}

export const AppleBottomSheet = React.memo(function AppleBottomSheet({
  visible,
  onClose,
  onRequestClose,
  children,
  sheetStyle,
  backdropColor = 'rgba(0,0,0,0.46)',
  showHandle = true,
  handleColor,
  swipeToDismiss = true,
  radius = 26,
}: AppleBottomSheetProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const flatSheetStyle = useMemo(
    () => (sheetStyle ? (StyleSheet.flatten(sheetStyle) as ViewStyle | undefined) : undefined),
    [sheetStyle],
  );
  const hasCustomBg = Boolean(flatSheetStyle && flatSheetStyle.backgroundColor !== undefined);
  const useNativeGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency && !hasCustomBg;

  const [mounted, setMounted] = useState(visible);
  const mountedRef = useRef(false);
  const visibleRef = useRef(visible);
  const exitingBySwipeRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);

  const backdropOpacity = useSharedValue(0);
  const sheetY = useSharedValue(SHEET_ENTER_OFFSET);
  const dragY = useSharedValue(0);
  const reduceMotionSV = useSharedValue(reduceMotion);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);

  useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  const finalizeSwipeClose = useCallback(() => {
    clearCloseTimer();
    exitingBySwipeRef.current = false;
    if (visibleRef.current) {
      // 父组件未关闭 visible 时自动回弹，防止面板停在屏幕外
      dragY.value = 0;
      if (reduceMotionSV.value) {
        backdropOpacity.value = 1;
        sheetY.value = 0;
      } else {
        backdropOpacity.value = withTiming(1, {
          duration: SHEET_BACKDROP_ENTER_DURATION,
          easing: Easing.out(Easing.cubic),
        });
        sheetY.value = withSpring(0, APPLE_SPRING_SHEET);
      }
      return;
    }
    mountedRef.current = false;
    setMounted(false);
  }, [backdropOpacity, clearCloseTimer, dragY, reduceMotionSV, sheetY]);

  const notifySwipeDismiss = useCallback(() => {
    hapticSelection();
    exitingBySwipeRef.current = true;
    clearCloseTimer();
    closeTimerRef.current = setTimeout(
      () => {
        closeTimerRef.current = null;
        if (visibleRef.current) {
          finalizeSwipeClose();
          return;
        }
        exitingBySwipeRef.current = false;
        mountedRef.current = false;
        setMounted(false);
      },
      reduceMotionSV.value ? 0 : SHEET_SWIPE_EXIT_FALLBACK_MS,
    );
    onCloseRef.current();
  }, [clearCloseTimer, finalizeSwipeClose, reduceMotionSV]);

  useEffect(() => {
    if (visible) {
      clearCloseTimer();
      const wasMounted = mountedRef.current;
      exitingBySwipeRef.current = false;
      mountedRef.current = true;
      cancelAnimation(backdropOpacity);
      cancelAnimation(sheetY);
      cancelAnimation(dragY);
      dragY.value = 0;

      if (reduceMotion) {
        backdropOpacity.value = 1;
        sheetY.value = 0;
      } else {
        if (!wasMounted) {
          backdropOpacity.value = 0;
          sheetY.value = SHEET_ENTER_OFFSET;
        }
        backdropOpacity.value = withTiming(1, {
          duration: SHEET_BACKDROP_ENTER_DURATION,
          easing: Easing.out(Easing.cubic),
        });
        sheetY.value = withSpring(0, APPLE_SPRING_SHEET);
      }
      setMounted(true);
      return;
    }

    if (!mountedRef.current) {
      cancelAnimation(backdropOpacity);
      cancelAnimation(sheetY);
      cancelAnimation(dragY);
      exitingBySwipeRef.current = false;
      return;
    }

    // 手势已触发退场动画，跳过二次退场避免重启动画造成闪烁
    if (exitingBySwipeRef.current) {
      return;
    }

    clearCloseTimer();
    cancelAnimation(backdropOpacity);
    cancelAnimation(sheetY);
    cancelAnimation(dragY);

    if (reduceMotion) {
      backdropOpacity.value = 0;
      sheetY.value = SHEET_ENTER_OFFSET;
      dragY.value = 0;
      mountedRef.current = false;
      setMounted(false);
      return;
    }

    dragY.value = 0;
    backdropOpacity.value = withTiming(0, {
      duration: SHEET_EXIT_DURATION,
      easing: Easing.out(Easing.cubic),
    });
    sheetY.value = withTiming(SHEET_ENTER_OFFSET, {
      duration: SHEET_EXIT_DURATION,
      easing: Easing.bezier(0.32, 0, 0.67, 0),
    });

    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      mountedRef.current = false;
      setMounted(false);
    }, SHEET_EXIT_DURATION);
  }, [backdropOpacity, clearCloseTimer, dragY, reduceMotion, sheetY, visible]);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(swipeToDismiss)
        .activeOffsetY([-4, 4])
        .onStart(() => {
          'worklet';
          cancelAnimation(dragY);
        })
        .onUpdate((e) => {
          'worklet';
          const dy = e.translationY;
          if (dy >= 0) {
            dragY.value = dy;
          } else {
            // 柔和渐近橡皮筋阻力，向上拖动克制自然
            const abs = -dy * 0.35;
            dragY.value = -((abs * SHEET_RUBBER_LIMIT) / (abs + SHEET_RUBBER_LIMIT));
          }
        })
        .onEnd((e, success) => {
          'worklet';
          const rm = reduceMotionSV.value;
          if (success && (e.translationY > SHEET_DISMISS_DY || e.velocityY > SHEET_DISMISS_VY)) {
            if (rm) {
              dragY.value = 0;
              backdropOpacity.value = 0;
              sheetY.value = SHEET_ENTER_OFFSET;
              scheduleOnRN(notifySwipeDismiss);
              return;
            }
            cancelAnimation(backdropOpacity);
            cancelAnimation(sheetY);
            sheetY.value = sheetY.value + dragY.value;
            dragY.value = 0;
            scheduleOnRN(notifySwipeDismiss);
            backdropOpacity.value = withTiming(0, {
              duration: SHEET_EXIT_DURATION,
              easing: Easing.out(Easing.cubic),
            });
            sheetY.value = withSpring(
              SHEET_ENTER_OFFSET,
              {
                ...APPLE_SPRING_SHEET,
                velocity: Math.max(e.velocityY, 900),
                overshootClamping: true,
              },
              (finished) => {
                if (finished) {
                  scheduleOnRN(finalizeSwipeClose);
                }
              },
            );
            return;
          }
          if (rm) {
            dragY.value = 0;
          } else {
            dragY.value = withSpring(0, {
              ...APPLE_SPRING_SHEET,
              velocity: e.velocityY,
            });
          }
        }),
    [
      backdropOpacity,
      dragY,
      finalizeSwipeClose,
      notifySwipeDismiss,
      reduceMotionSV,
      sheetY,
      swipeToDismiss,
    ],
  );

  const backdropAnimStyle = useAnimatedStyle(() => {
    const dragFade = Math.max(
      0,
      Math.min(1, 1 - Math.max(0, dragY.value) / SHEET_BACKDROP_FADE_RANGE),
    );
    return {
      opacity: backdropOpacity.value * dragFade,
    };
  });

  const sheetAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: sheetY.value + dragY.value }],
  }));

  const handleBackdropPress = useCallback(() => {
    if (Keyboard.isVisible()) {
      Keyboard.dismiss();
      return;
    }
    onClose();
  }, [onClose]);

  if (!mounted) return null;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onRequestClose ?? onClose}
    >
      <GestureHandlerRootView style={styles.sheetRoot}>
        <Reanimated.View
          pointerEvents="none"
          style={[styles.backdrop, { backgroundColor: backdropColor }, backdropAnimStyle]}
        />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={handleBackdropPress}
          accessibilityRole="button"
          accessibilityLabel={t('关闭')}
        />
        <Reanimated.View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            useNativeGlass
              ? {
                  backgroundColor: 'transparent',
                  borderTopWidth: 0,
                  borderTopLeftRadius: radius,
                  borderTopRightRadius: radius,
                }
              : {
                  backgroundColor: palette.surfaceElevated,
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor:
                    palette.name === 'dark' ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.72)',
                  borderTopLeftRadius: radius,
                  borderTopRightRadius: radius,
                },
            sheetStyle,
            sheetAnimStyle,
          ]}
        >
          {useNativeGlass ? (
            <GlassSurface
              asBackground
              role="modal"
              glassStyle="regular"
              radius={radius}
              tintColor={palette.name === 'dark' ? 'rgba(24,24,34,0.26)' : 'rgba(255,255,255,0.24)'}
            />
          ) : null}
          {showHandle ? (
            swipeToDismiss ? (
              <GestureDetector gesture={panGesture}>
                <View style={styles.handleWrap}>
                  <View
                    style={[styles.handleBar, { backgroundColor: handleColor ?? palette.fill3 }]}
                  />
                </View>
              </GestureDetector>
            ) : (
              <View style={styles.handleWrap}>
                <View
                  style={[styles.handleBar, { backgroundColor: handleColor ?? palette.fill3 }]}
                />
              </View>
            )
          ) : null}
          {children}
        </Reanimated.View>
      </GestureHandlerRootView>
      {visible && Platform.OS === 'ios' ? (
        <IosKeyboardDoneAccessory nativeID={IOS_MODAL_KB_DONE_ID} />
      ) : null}
    </Modal>
  );
});

export interface AppleModalCardProps {
  visible: boolean;
  onClose: () => void;
  onRequestClose?: () => void;
  children: React.ReactNode;
  cardStyle?: StyleProp<ViewStyle>;
  backdropColor?: string;
}

export const AppleModalCard = React.memo(function AppleModalCard({
  visible,
  onClose,
  onRequestClose,
  children,
  cardStyle,
  backdropColor = 'rgba(0,0,0,0.46)',
}: AppleModalCardProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const flatCardStyle = useMemo(
    () => (cardStyle ? (StyleSheet.flatten(cardStyle) as ViewStyle | undefined) : undefined),
    [cardStyle],
  );
  const hasCustomBg = Boolean(flatCardStyle && flatCardStyle.backgroundColor !== undefined);
  const resolvedRadius =
    typeof flatCardStyle?.borderRadius === 'number' ? flatCardStyle.borderRadius : 24;
  const useNativeGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency && !hasCustomBg;

  const [mounted, setMounted] = useState(visible);
  const mountedRef = useRef(false);
  const isExitingRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const backdropOpacity = useSharedValue(0);
  const cardOpacity = useSharedValue(0);
  const cardScale = useSharedValue(CARD_ENTER_SCALE);
  const cardY = useSharedValue(CARD_ENTER_TRANSLATE_Y);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (visible) {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      const needsFreshSeed = !mountedRef.current || isExitingRef.current;
      isExitingRef.current = false;
      cancelAnimation(backdropOpacity);
      cancelAnimation(cardOpacity);
      cancelAnimation(cardScale);
      cancelAnimation(cardY);

      if (reduceMotion) {
        backdropOpacity.value = 1;
        cardOpacity.value = 1;
        cardScale.value = 1;
        cardY.value = 0;
      } else {
        if (needsFreshSeed) {
          backdropOpacity.value = 0;
          cardOpacity.value = 0;
          cardScale.value = CARD_ENTER_SCALE;
          cardY.value = CARD_ENTER_TRANSLATE_Y;
        }
        backdropOpacity.value = withTiming(1, {
          duration: CARD_BACKDROP_ENTER_DURATION,
          easing: Easing.bezier(0.22, 1, 0.36, 1),
        });
        cardOpacity.value = withTiming(1, {
          duration: CARD_BACKDROP_ENTER_DURATION,
          easing: Easing.bezier(0.22, 1, 0.36, 1),
        });
        cardScale.value = withSpring(1, APPLE_SPRING_STANDARD);
        cardY.value = withSpring(0, APPLE_SPRING_STANDARD);
      }
      mountedRef.current = true;
      setMounted(true);
      return;
    }

    if (!mountedRef.current) {
      isExitingRef.current = false;
      return;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    if (reduceMotion) {
      cancelAnimation(backdropOpacity);
      cancelAnimation(cardOpacity);
      cancelAnimation(cardScale);
      cancelAnimation(cardY);
      backdropOpacity.value = 0;
      cardOpacity.value = 0;
      cardScale.value = CARD_ENTER_SCALE;
      cardY.value = CARD_ENTER_TRANSLATE_Y;
      isExitingRef.current = false;
      mountedRef.current = false;
      setMounted(false);
      return;
    }

    isExitingRef.current = true;
    cancelAnimation(backdropOpacity);
    cancelAnimation(cardOpacity);
    cancelAnimation(cardScale);
    cancelAnimation(cardY);
    backdropOpacity.value = withTiming(0, {
      duration: CARD_EXIT_DURATION,
      easing: CARD_EXIT_EASE,
    });
    cardOpacity.value = withTiming(0, {
      duration: CARD_EXIT_DURATION,
      easing: CARD_EXIT_EASE,
    });
    cardScale.value = withTiming(CARD_ENTER_SCALE, {
      duration: CARD_EXIT_DURATION,
      easing: CARD_EXIT_EASE,
    });
    cardY.value = withTiming(CARD_ENTER_TRANSLATE_Y, {
      duration: CARD_EXIT_DURATION,
      easing: CARD_EXIT_EASE,
    });

    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      isExitingRef.current = false;
      mountedRef.current = false;
      setMounted(false);
    }, CARD_EXIT_DURATION);
  }, [backdropOpacity, cardOpacity, cardScale, cardY, reduceMotion, visible]);

  const backdropAnimStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  const cardAnimStyle = useAnimatedStyle(() => ({
    opacity: cardOpacity.value,
    transform: [{ translateY: cardY.value }, { scale: cardScale.value }],
  }));

  if (!mounted) return null;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onRequestClose ?? onClose}
    >
      <View style={styles.cardRoot}>
        <Reanimated.View
          pointerEvents="none"
          style={[styles.backdrop, { backgroundColor: backdropColor }, backdropAnimStyle]}
        />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('关闭')}
        />
        <Reanimated.View
          accessibilityViewIsModal
          collapsable={false}
          style={[
            styles.card,
            useNativeGlass
              ? { backgroundColor: 'transparent', overflow: 'hidden' }
              : { backgroundColor: palette.surfaceElevated },
            cardStyle,
            cardAnimStyle,
          ]}
        >
          {useNativeGlass ? (
            <GlassSurface
              asBackground
              role="modal"
              glassStyle="regular"
              radius={resolvedRadius}
              tintColor={palette.name === 'dark' ? 'rgba(24,24,34,0.26)' : 'rgba(255,255,255,0.24)'}
            />
          ) : null}
          {children}
        </Reanimated.View>
      </View>
      {visible && Platform.OS === 'ios' ? (
        <IosKeyboardDoneAccessory nativeID={IOS_MODAL_KB_DONE_ID} />
      ) : null}
    </Modal>
  );
});

const styles = StyleSheet.create({
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  cardRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheet: {
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  handleWrap: {
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handleBar: {
    width: 42,
    height: 4.5,
    borderRadius: 2.25,
    borderCurve: 'continuous',
  },
  card: {
    borderCurve: 'continuous',
  },
});
