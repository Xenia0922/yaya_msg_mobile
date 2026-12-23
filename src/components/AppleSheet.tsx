import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Reanimated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useI18n } from '../i18n';
import { usePalette } from '../theme';
import { hapticSelection } from '../utils/haptics';

const SHEET_ENTER_OFFSET = 420;
const SHEET_BACKDROP_ENTER_DURATION = 190;
const SHEET_EXIT_DURATION = 175;
const SHEET_DISMISS_DY = 84;
const SHEET_DISMISS_VY = 0.65;
const SHEET_RUBBER_FACTOR = 0.14;
const SHEET_BACKDROP_FADE_RANGE = 360;
const SHEET_SPRING = { damping: 28, stiffness: 320, mass: 0.78 } as const;

const CARD_ENTER_SCALE = 0.94;
const CARD_ENTER_TRANSLATE_Y = 10;
const CARD_BACKDROP_ENTER_DURATION = 170;
const CARD_EXIT_DURATION = 150;
const CARD_SPRING = { damping: 24, stiffness: 340, mass: 0.74 } as const;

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

export function AppleBottomSheet({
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
  const { reduceMotion } = useAccessibilityPrefs();

  const [mounted, setMounted] = useState(visible);
  const mountedRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissedBySwipeRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const swipeToDismissRef = useRef(swipeToDismiss);
  const reduceMotionRef = useRef(reduceMotion);

  const backdropOpacity = useSharedValue(0);
  const sheetY = useSharedValue(SHEET_ENTER_OFFSET);
  const dragY = useSharedValue(0);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    swipeToDismissRef.current = swipeToDismiss;
  }, [swipeToDismiss]);

  useEffect(() => {
    reduceMotionRef.current = reduceMotion;
  }, [reduceMotion]);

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
      const wasMounted = mountedRef.current;
      dismissedBySwipeRef.current = false;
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
        sheetY.value = withSpring(0, SHEET_SPRING);
      }
      setMounted(true);
      return;
    }

    if (!mountedRef.current) {
      cancelAnimation(backdropOpacity);
      cancelAnimation(sheetY);
      cancelAnimation(dragY);
      dismissedBySwipeRef.current = false;
      return;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    dismissedBySwipeRef.current = false;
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

    sheetY.value = sheetY.value + dragY.value;
    dragY.value = 0;
    backdropOpacity.value = withTiming(0, {
      duration: SHEET_EXIT_DURATION,
      easing: Easing.out(Easing.cubic),
    });
    sheetY.value = withTiming(SHEET_ENTER_OFFSET, {
      duration: SHEET_EXIT_DURATION,
      easing: Easing.out(Easing.cubic),
    });

    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      mountedRef.current = false;
      setMounted(false);
    }, SHEET_EXIT_DURATION);
  }, [backdropOpacity, dragY, reduceMotion, sheetY, visible]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => swipeToDismissRef.current,
        onMoveShouldSetPanResponder: (_evt, gesture) =>
          swipeToDismissRef.current && Math.abs(gesture.dy) > 2,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          cancelAnimation(dragY);
        },
        onPanResponderMove: (_evt, gesture) => {
          dragY.value = gesture.dy >= 0 ? gesture.dy : gesture.dy * SHEET_RUBBER_FACTOR;
        },
        onPanResponderRelease: (_evt, gesture) => {
          if (gesture.dy > SHEET_DISMISS_DY || gesture.vy > SHEET_DISMISS_VY) {
            hapticSelection();
            if (reduceMotionRef.current) {
              dragY.value = 0;
              onCloseRef.current();
              return;
            }
            dismissedBySwipeRef.current = true;
            cancelAnimation(backdropOpacity);
            cancelAnimation(sheetY);
            sheetY.value = sheetY.value + dragY.value;
            dragY.value = 0;
            backdropOpacity.value = withTiming(0, {
              duration: SHEET_EXIT_DURATION,
              easing: Easing.out(Easing.cubic),
            });
            sheetY.value = withTiming(SHEET_ENTER_OFFSET, {
              duration: SHEET_EXIT_DURATION,
              easing: Easing.out(Easing.cubic),
            });
            onCloseRef.current();
            return;
          }
          if (reduceMotionRef.current) {
            dragY.value = 0;
          } else {
            dragY.value = withSpring(0, SHEET_SPRING);
          }
        },
        onPanResponderTerminate: () => {
          if (reduceMotionRef.current) {
            dragY.value = 0;
          } else {
            dragY.value = withSpring(0, SHEET_SPRING);
          }
        },
      }),
    [backdropOpacity, dragY, sheetY],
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

  if (!mounted) return null;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onRequestClose ?? onClose}
    >
      <View style={styles.sheetRoot}>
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
          style={[
            styles.sheet,
            {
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
          {showHandle ? (
            <View
              {...(swipeToDismiss ? panResponder.panHandlers : undefined)}
              style={styles.handleWrap}
            >
              <View style={[styles.handleBar, { backgroundColor: handleColor ?? palette.fill3 }]} />
            </View>
          ) : null}
          {children}
        </Reanimated.View>
      </View>
    </Modal>
  );
}

export interface AppleModalCardProps {
  visible: boolean;
  onClose: () => void;
  onRequestClose?: () => void;
  children: React.ReactNode;
  cardStyle?: StyleProp<ViewStyle>;
  backdropColor?: string;
}

export function AppleModalCard({
  visible,
  onClose,
  onRequestClose,
  children,
  cardStyle,
  backdropColor = 'rgba(0,0,0,0.46)',
}: AppleModalCardProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const { reduceMotion } = useAccessibilityPrefs();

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
          easing: Easing.out(Easing.cubic),
        });
        cardOpacity.value = withTiming(1, {
          duration: CARD_BACKDROP_ENTER_DURATION,
          easing: Easing.out(Easing.quad),
        });
        cardScale.value = withSpring(1, CARD_SPRING);
        cardY.value = withSpring(0, CARD_SPRING);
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
      easing: Easing.out(Easing.cubic),
    });
    cardOpacity.value = withTiming(0, {
      duration: CARD_EXIT_DURATION,
      easing: Easing.out(Easing.cubic),
    });
    cardScale.value = withTiming(CARD_ENTER_SCALE, {
      duration: CARD_EXIT_DURATION,
      easing: Easing.out(Easing.cubic),
    });
    cardY.value = withTiming(CARD_ENTER_TRANSLATE_Y, {
      duration: CARD_EXIT_DURATION,
      easing: Easing.out(Easing.cubic),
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
          onStartShouldSetResponder={() => true}
          style={[
            styles.card,
            { backgroundColor: palette.surfaceElevated },
            cardStyle,
            cardAnimStyle,
          ]}
        >
          {children}
        </Reanimated.View>
      </View>
    </Modal>
  );
}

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
