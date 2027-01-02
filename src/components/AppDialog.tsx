import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Reanimated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { fontFamily, usePalette } from '../theme';
import { APPLE_SPRING_STANDARD } from '../theme/motion';
import { translate, useI18n } from '../i18n';
import { hapticError, hapticLight, hapticSelection } from '../utils/haptics';
import AppToast from './AppToast';
import { SquircleView } from './SquircleView';

const EXIT_DURATION_MS = 140;
const ENTER_SCALE = 1.07;
const EXIT_SCALE = 0.95;

export type DialogButtonStyle = 'default' | 'cancel' | 'destructive';

export interface DialogButton {
  text: string;
  style?: DialogButtonStyle;
  onPress?: () => void | Promise<void>;
}

interface DialogState {
  title: string;
  message?: string;
  buttons: DialogButton[];
}

let current: DialogState | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function showDialog(title: string, message?: string, buttons?: DialogButton[]) {
  current = {
    title: String(title || ''),
    message: message ? String(message) : undefined,
    buttons: buttons && buttons.length ? buttons : [{ text: translate('好的'), style: 'cancel' }],
  };
  notify();
}

export function hideDialog() {
  current = null;
  notify();
}

function visualTextWidth(s: string): number {
  let width = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

function DialogActionButton({
  label,
  color,
  strong,
  isRow,
  dividerStyle,
  pressedBg,
  onPress,
}: {
  label: string;
  color: string;
  strong: boolean;
  isRow: boolean;
  dividerStyle: object | false;
  pressedBg: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      pressRetentionOffset={20}
      style={({ pressed }) => [
        styles.btn,
        isRow && styles.btnRow,
        dividerStyle,
        pressed ? { backgroundColor: pressedBg } : null,
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Text
        style={[styles.btnText, { color }, strong && styles.btnTextStrong]}
        numberOfLines={isRow ? 1 : 2}
        adjustsFontSizeToFit={isRow}
        minimumFontScale={isRow ? 0.8 : undefined}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function AppDialogHost() {
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const { t } = useI18n();
  const [state, setState] = React.useState<DialogState | null>(current);
  const [displayState, setDisplayState] = React.useState<DialogState | null>(current);
  const [mounted, setMounted] = React.useState(Boolean(current));
  const mountedRef = React.useRef(Boolean(current));
  const isExitingRef = React.useRef(false);
  const exitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const backdropOpacity = useSharedValue(0);
  const cardOpacity = useSharedValue(0);
  const cardScale = useSharedValue(ENTER_SCALE);

  React.useEffect(() => {
    const l = () => setState(current);
    listeners.add(l);

    if (current) setState(current);
    return () => {
      listeners.delete(l);
    };
  }, []);

  React.useEffect(() => {
    return () => {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };
  }, []);

  React.useEffect(() => {
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }

    if (state) {
      const wasOpen = mountedRef.current && !isExitingRef.current;
      const wasExiting = mountedRef.current && isExitingRef.current;
      isExitingRef.current = false;
      mountedRef.current = true;
      setDisplayState(state);
      setMounted(true);

      cancelAnimation(backdropOpacity);
      cancelAnimation(cardOpacity);
      cancelAnimation(cardScale);

      if (reduceMotion) {
        backdropOpacity.value = 1;
        cardOpacity.value = 1;
        cardScale.value = 1;
        return;
      }

      if (wasOpen) {
        // 已打开状态下再次 showDialog：轻柔过渡不闪烁
        backdropOpacity.value = withTiming(1, {
          duration: 165,
          easing: Easing.bezier(0.22, 1, 0.36, 1),
        });
        cardOpacity.value = withTiming(1, {
          duration: 145,
          easing: Easing.bezier(0.22, 1, 0.36, 1),
        });
        cardScale.value = 0.97;
        cardScale.value = withSpring(1, APPLE_SPRING_STANDARD);
        return;
      }

      if (!wasExiting) {
        backdropOpacity.value = 0;
        cardOpacity.value = 0;
        cardScale.value = ENTER_SCALE;
      }
      backdropOpacity.value = withTiming(1, {
        duration: 165,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
      });
      cardOpacity.value = withTiming(1, {
        duration: 145,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
      });
      cardScale.value = withSpring(1, APPLE_SPRING_STANDARD);
      return;
    }

    if (!mountedRef.current) {
      setDisplayState(null);
      setMounted(false);
      return;
    }

    cancelAnimation(backdropOpacity);
    cancelAnimation(cardOpacity);
    cancelAnimation(cardScale);

    if (reduceMotion) {
      backdropOpacity.value = 0;
      cardOpacity.value = 0;
      cardScale.value = ENTER_SCALE;
      isExitingRef.current = false;
      mountedRef.current = false;
      setMounted(false);
      setDisplayState(null);
      return;
    }

    isExitingRef.current = true;
    backdropOpacity.value = withTiming(0, {
      duration: EXIT_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });
    cardOpacity.value = withTiming(0, {
      duration: EXIT_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });
    cardScale.value = withTiming(EXIT_SCALE, {
      duration: EXIT_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });

    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      if (current) return;
      isExitingRef.current = false;
      mountedRef.current = false;
      setMounted(false);
      setDisplayState(null);
    }, EXIT_DURATION_MS);
  }, [backdropOpacity, cardOpacity, cardScale, reduceMotion, state]);

  const backdropAnimStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  const cardAnimStyle = useAnimatedStyle(() => ({
    opacity: cardOpacity.value,
    transform: [{ scale: cardScale.value }],
  }));

  const close = (btn?: DialogButton) => {
    if (btn?.style === 'destructive') {
      hapticError();
    } else if (btn && btn.style !== 'cancel') {
      hapticLight();
    } else {
      hapticSelection();
    }
    hideDialog();
    if (btn?.onPress) {
      try {
        void Promise.resolve(btn.onPress()).catch(() => {});
      } catch {}
    }
  };

  if (!mounted || !displayState) return null;

  const buttons = displayState.buttons || [];
  const isRow =
    buttons.length === 2 && buttons.every((b) => visualTextWidth(b.text || t('好的')) <= 13);

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => close()}
    >
      <View style={styles.shade}>
        <Reanimated.View pointerEvents="none" style={[styles.backdrop, backdropAnimStyle]} />
        <Pressable style={StyleSheet.absoluteFill} onPress={() => close()} />
        <View style={styles.center} pointerEvents="box-none">
          <Reanimated.View
            accessibilityViewIsModal
            style={[
              styles.panelShadow,
              {
                shadowColor: '#000000',
                shadowOpacity: palette.name === 'dark' ? 0.36 : 0.14,
                shadowRadius: 20,
                shadowOffset: { width: 0, height: 10 },
              },
              cardAnimStyle,
            ]}
          >
            <SquircleView
              radius={24}
              smoothCurve
              style={[
                styles.panel,
                {
                  backgroundColor: palette.surfaceElevated,
                  borderColor: palette.hairline,
                  elevation: 12,
                },
              ]}
            >
              <ScrollView
                style={styles.bodyScroll}
                contentContainerStyle={styles.body}
                bounces={false}
                showsVerticalScrollIndicator
              >
                <Text style={[styles.title, { color: palette.label }]} numberOfLines={2}>
                  {displayState.title}
                </Text>
                {displayState.message ? (
                  <Text style={[styles.message, { color: palette.labelSecondary }]}>
                    {displayState.message}
                  </Text>
                ) : null}
              </ScrollView>
              <View
                style={[
                  styles.actions,
                  { borderTopColor: palette.hairline },
                  isRow && styles.actionsRow,
                ]}
              >
                {buttons.map((btn, i) => {
                  const danger = btn.style === 'destructive';
                  const cancel = btn.style === 'cancel';
                  return (
                    <DialogActionButton
                      key={`${btn.text}-${i}`}
                      label={btn.text || t('好的')}
                      color={
                        danger ? palette.danger : cancel ? palette.labelSecondary : palette.tint
                      }
                      strong={!cancel && !danger}
                      isRow={isRow}
                      pressedBg={palette.fill2}
                      dividerStyle={
                        i > 0 &&
                        (isRow
                          ? {
                              borderLeftWidth: StyleSheet.hairlineWidth,
                              borderLeftColor: palette.hairline,
                            }
                          : {
                              borderTopWidth: StyleSheet.hairlineWidth,
                              borderTopColor: palette.hairline,
                            })
                      }
                      onPress={() => close(btn)}
                    />
                  );
                })}
              </View>
            </SquircleView>
          </Reanimated.View>
        </View>
        <AppToast passive />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  shade: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  center: { width: '100%', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  panelShadow: {
    width: '100%',
    maxWidth: 360,
    maxHeight: '80%',
    borderRadius: 24,
    borderCurve: 'continuous',
  },
  panel: {
    width: '100%',
    maxHeight: '100%',
    borderRadius: 24,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  bodyScroll: { flexGrow: 0, flexShrink: 1 },
  body: { paddingHorizontal: 20, paddingTop: 22, paddingBottom: 18 },
  title: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    lineHeight: 22,
    textAlign: 'center',
  },
  message: {
    marginTop: 8,
    fontSize: 14,
    fontFamily: fontFamily.system,
    lineHeight: 20,
    textAlign: 'center',
  },
  actions: { borderTopWidth: StyleSheet.hairlineWidth, flexShrink: 0 },
  actionsRow: { flexDirection: 'row' },
  btn: {
    minHeight: 48,
    paddingVertical: 13,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnRow: { flex: 1, minWidth: 0 },
  btnText: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '600', textAlign: 'center' },
  btnTextStrong: { fontWeight: '700' },
});
