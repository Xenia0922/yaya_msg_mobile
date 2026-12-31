import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Reanimated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { GlassSurface } from './GlassSurface';
import { ScalePressable } from './Motion';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useLiveBarrage, type UseLiveBarrageResult } from '../hooks/useLiveBarrage';
import { BarrageItem } from '../services/pocketNim/types';
import { useI18n } from '../i18n';
import { usePalette, fontFamily } from '../theme';
import { APPLE_SPRING_BOUNCY } from '../theme/motion';

export interface PocketBarrageBarHost {
  onExpandChange: (expanded: boolean) => void;
  buttonSize: number;
  gap: number;
}

export const PocketBarrageBarContext = createContext<PocketBarrageBarHost | null>(null);

const BARRAGE_ROW_MIN_HEIGHT = 21;

const barrageKeyExtractor = (item: BarrageItem) => item.id;

const BarrageRow = React.memo(function BarrageRow({
  text,
  color,
  isMemberStar,
  starTeam,
  starBadgeLabel,
  badgeBg,
  badgeTextColor,
}: {
  text: string;
  color: string;
  isMemberStar?: boolean;
  starTeam?: string;
  starBadgeLabel?: string;
  badgeBg?: string;
  badgeTextColor?: string;
}) {
  return (
    <View style={[styles.row, isMemberStar && styles.starRow]}>
      {isMemberStar ? (
        <View style={[styles.starBadge, { backgroundColor: badgeBg || 'rgba(255,111,145,0.28)' }]}>
          <Text style={[styles.starBadgeText, { color: badgeTextColor || '#FFE4EC' }]}>
            {starTeam ? `★ ${starTeam}` : `★ ${starBadgeLabel || '成员空降'}`}
          </Text>
        </View>
      ) : null}
      <Text style={[styles.rowText, { color }]}>{text}</Text>
    </View>
  );
});

export interface LiveBarrageBoardProps {
  source: Pick<UseLiveBarrageResult, 'items' | 'status' | 'error' | 'ready' | 'send' | 'retry'>;

  liveId?: string;

  module?: 'live' | 'public';

  height?: number;

  variant?: 'glass' | 'plain' | 'pocket';

  compact?: boolean;

  inputOnly?: boolean;

  hideInput?: boolean;
  onInputExpandChange?: (expanded: boolean) => void;
  style?: StyleProp<ViewStyle>;
}

export function LiveBarrageBoard(props: LiveBarrageBoardProps) {
  const {
    source,
    liveId,
    height = 189,
    variant = 'glass',
    compact = false,
    inputOnly = false,
    hideInput = false,
    onInputExpandChange,
    style,
  } = props;
  const { items, status, error, ready, send, retry } = source;
  const { t } = useI18n();
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const host = useContext(PocketBarrageBarContext);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hint, setHint] = useState('');
  const inputRef = useRef<TextInput>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressingSendRef = useRef(false);

  const plain = variant !== 'glass';
  const pocket = variant === 'pocket';
  const expanded = pocket && ready && (focused || sending);
  const canSend = ready && draft.trim().length > 0 && !sending;
  const showSendBtn = pocket ? expanded : ready && (draft.trim().length > 0 || sending);
  const sendBtnSize = pocket ? (host?.buttonSize ?? 44) : 34;
  const sendBtnGap = pocket ? (host?.gap ?? 8) : 8;

  const sendProgressSV = useSharedValue(showSendBtn ? 1 : 0);
  const sendPopSV = useSharedValue(1);
  const sendBtnSizeSV = useSharedValue(sendBtnSize);
  const sendBtnGapSV = useSharedValue(sendBtnGap);
  const prevCanSendRef = useRef(canSend);

  const onExpandChangeRef = useRef(onInputExpandChange);
  onExpandChangeRef.current = onInputExpandChange;
  const hostExpandChangeRef = useRef(host?.onExpandChange);
  hostExpandChangeRef.current = host?.onExpandChange;

  const clearBlurTimer = useCallback(() => {
    if (blurTimerRef.current) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  }, []);

  const scheduleBlurCollapse = useCallback(() => {
    clearBlurTimer();
    blurTimerRef.current = setTimeout(() => {
      blurTimerRef.current = null;
      if (!pressingSendRef.current) {
        setFocused(false);
      }
    }, 120);
  }, [clearBlurTimer]);

  useEffect(() => {
    sendBtnSizeSV.value = sendBtnSize;
    sendBtnGapSV.value = sendBtnGap;
  }, [sendBtnSize, sendBtnGap, sendBtnSizeSV, sendBtnGapSV]);

  useEffect(() => {
    if (!pocket) return;
    hostExpandChangeRef.current?.(expanded);
    onExpandChangeRef.current?.(expanded);
  }, [pocket, expanded]);

  useEffect(() => {
    if (!pocket) return;
    return () => {
      hostExpandChangeRef.current?.(false);
      onExpandChangeRef.current?.(false);
    };
  }, [pocket]);

  useEffect(() => {
    if (!ready && focused) {
      clearBlurTimer();
      setFocused(false);
    }
  }, [ready, focused, clearBlurTimer]);

  useEffect(() => {
    if (!pocket || !focused) return;
    const sub = Keyboard.addListener('keyboardDidHide', () => {
      clearBlurTimer();
      inputRef.current?.blur();
      setFocused(false);
    });
    return () => sub.remove();
  }, [pocket, focused, clearBlurTimer]);

  useEffect(
    () => () => {
      clearBlurTimer();
      cancelAnimation(sendProgressSV);
      cancelAnimation(sendPopSV);
    },
    [clearBlurTimer, sendProgressSV, sendPopSV],
  );

  useEffect(() => {
    const target = showSendBtn ? 1 : 0;
    cancelAnimation(sendProgressSV);
    if (reduceMotion) {
      sendProgressSV.value = target;
      return;
    }
    if (showSendBtn) {
      const spring = withSpring(
        1,
        pocket
          ? { damping: 20, stiffness: 360, mass: 0.68, overshootClamping: false }
          : { damping: 22, stiffness: 360, mass: 0.7, overshootClamping: false },
      );
      sendProgressSV.value = pocket ? withDelay(50, spring) : spring;
    } else {
      sendProgressSV.value = withSpring(0, {
        damping: 28,
        stiffness: 400,
        mass: 0.68,
        overshootClamping: true,
      });
    }
  }, [showSendBtn, pocket, reduceMotion, sendProgressSV]);

  useEffect(() => {
    const justEnabled = canSend && !prevCanSendRef.current;
    prevCanSendRef.current = canSend;
    if (justEnabled && !reduceMotion) {
      cancelAnimation(sendPopSV);
      sendPopSV.value = withSequence(
        withTiming(1.06, { duration: 90, easing: Easing.out(Easing.quad) }),
        withSpring(1, APPLE_SPRING_BOUNCY),
      );
    } else if (!canSend && sendPopSV.value !== 1) {
      cancelAnimation(sendPopSV);
      sendPopSV.value = 1;
    }
  }, [canSend, reduceMotion, sendPopSV]);

  const sendSlotAnimStyle = useAnimatedStyle(() => {
    const p = sendProgressSV.value;
    const clamped = Math.max(0, Math.min(1, p));
    return {
      width: sendBtnSizeSV.value * clamped,
      marginLeft: sendBtnGapSV.value * clamped,
      opacity: clamped,
      transform: [{ translateX: -16 * (1 - p) }, { scale: (0.55 + 0.45 * p) * sendPopSV.value }],
    };
  });

  const tone = useMemo(
    () => ({
      primary: plain ? 'rgba(255,255,255,0.94)' : palette.label,
      secondary: plain ? 'rgba(255,255,255,0.72)' : palette.labelSecondary,
      tertiary: plain ? 'rgba(255,255,255,0.5)' : palette.labelTertiary,
      fieldBg: plain ? 'rgba(255,255,255,0.16)' : palette.fill2,
      fieldBorder: plain ? 'rgba(255,255,255,0.22)' : palette.hairline,
    }),
    [plain, palette],
  );

  const statusText = useMemo(() => {
    if (!liveId) return t('未开始直播');
    if (status === 'resolving' || status === 'connecting') return t('正在连接弹幕...');
    if (status === 'reconnecting') return t('弹幕断线重连中...');
    if (status === 'connected') return t('弹幕已连接');
    if (status === 'error') return error || t('弹幕连接失败');
    if (status === 'closed') return t('弹幕已断开');
    return t('弹幕未开启');
  }, [liveId, status, error, t]);

  const itemColor = useCallback(
    (kind: BarrageItem['kind']): string => {
      switch (kind) {
        case 'member':
        case 'superman':
        case 'gift':
        case 'pay':
        case 'starwo':
          return palette.tint;
        case 'enter':
        case 'system':
          return tone.tertiary;
        default:
          return tone.primary;
      }
    },
    [palette, tone],
  );

  const handleSend = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending) return;
    clearBlurTimer();
    setSending(true);
    setHint('');
    let succeeded = false;
    try {
      await send(text);
      setDraft('');
      succeeded = true;
      Keyboard.dismiss();
    } catch (e: any) {
      setHint(String(e?.message || t('发送失败')));
    } finally {
      setSending(false);
      if (succeeded || !inputRef.current?.isFocused?.()) {
        inputRef.current?.blur();
        setFocused(false);
      }
    }
  }, [draft, sending, send, t, clearBlurTimer]);

  const listRef = useRef<FlatList<BarrageItem>>(null);
  const followLatestRef = useRef(true);
  const [followLatest, setFollowLatest] = useState(true);
  const draggingRef = useRef(false);

  useEffect(() => {
    if (!items.length) {
      followLatestRef.current = true;
      setFollowLatest(true);
    }
  }, [items.length]);

  const updateScrollStickiness = useCallback((e: any) => {
    const offsetY = Number(e?.nativeEvent?.contentOffset?.y) || 0;
    if (offsetY <= 24) {
      if (!followLatestRef.current) {
        followLatestRef.current = true;
        setFollowLatest(true);
      }
    } else if (draggingRef.current && offsetY > 40) {
      if (followLatestRef.current) {
        followLatestRef.current = false;
        setFollowLatest(false);
      }
    }
  }, []);

  const handleScrollBegin = useCallback(() => {
    draggingRef.current = true;
  }, []);

  const handleScrollEnd = useCallback((e: any) => {
    draggingRef.current = false;
    const offsetY = Number(e?.nativeEvent?.contentOffset?.y) || 0;
    if (offsetY <= 24) {
      followLatestRef.current = true;
      setFollowLatest(true);
    } else {
      followLatestRef.current = false;
      setFollowLatest(false);
    }
  }, []);

  const handleScrollToBottom = useCallback(() => {
    draggingRef.current = false;
    followLatestRef.current = true;
    setFollowLatest(true);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  const starDropLabel = t('成员空降');
  const renderItem = useCallback(
    ({ item }: { item: BarrageItem }) => (
      <BarrageRow
        text={item.text}
        color={item.isMemberStar ? palette.tint : itemColor(item.kind)}
        isMemberStar={item.isMemberStar}
        starTeam={item.starTeam}
        starBadgeLabel={starDropLabel}
        badgeBg={plain ? 'rgba(255,111,145,0.28)' : palette.tintSoft}
        badgeTextColor={plain ? '#FFE6EE' : palette.tint}
      />
    ),
    [itemColor, palette.tint, palette.tintSoft, plain, starDropLabel],
  );

  const showCounter = !sending && draft.length >= 45;
  const sendActive = canSend || sending;
  const sendBgColor = sendActive
    ? palette.tint
    : pocket
      ? 'rgba(255,255,255,0.16)'
      : plain
        ? 'rgba(255,255,255,0.16)'
        : palette.hairline;
  const sendIconColor = sendActive
    ? palette.onTint
    : pocket
      ? 'rgba(255,255,255,0.45)'
      : tone.tertiary;

  const inputRow = (
    <View style={[styles.inputRow, pocket && styles.pocketInputRow]}>
      <View style={styles.inputBoxWrap}>
        {!ready ? (
          <Pressable
            onPress={() => {
              Keyboard.dismiss();
              retry();
            }}
            accessibilityRole="button"
            accessibilityLabel={t('弹幕连接中，点此重连')}
            style={[
              styles.inputPlaceholderBox,
              { backgroundColor: tone.fieldBg, borderColor: tone.fieldBorder },
              pocket && styles.pocketInputPlaceholderBox,
            ]}
          >
            <Text
              style={[
                styles.inputPlaceholderText,
                pocket && styles.pocketInputPlaceholderText,
                { color: tone.tertiary },
              ]}
              numberOfLines={1}
            >
              {t('弹幕连接中，点此重连')}
            </Text>
          </Pressable>
        ) : (
          <>
            <TextInput
              ref={inputRef}
              style={[
                styles.input,
                {
                  color: tone.primary,
                  backgroundColor: tone.fieldBg,
                  borderColor: tone.fieldBorder,
                },
                pocket && styles.pocketInput,
                showCounter ? styles.inputWithAccessory : null,
              ]}
              value={draft}
              onChangeText={(text) => setDraft(text.replace(/[\r\n]+/g, ' '))}
              onFocus={() => {
                clearBlurTimer();
                setFocused(true);
              }}
              onBlur={() => {
                scheduleBlurCollapse();
              }}
              placeholder={t(pocket ? '对成员说...' : '发条弹幕...')}
              placeholderTextColor={tone.tertiary}
              keyboardAppearance={plain || pocket ? 'dark' : palette.name}
              editable={!sending}
              multiline={false}
              maxLength={60}
              returnKeyType="send"
              enterKeyHint="send"
              submitBehavior="submit"
              enablesReturnKeyAutomatically
              onSubmitEditing={() => {
                if (draft.trim() && !sending) {
                  void handleSend();
                }
              }}
            />
            {showCounter ? (
              <Text
                style={[
                  styles.inlineBadge,
                  pocket && styles.pocketInlineBadge,
                  { color: tone.tertiary },
                ]}
              >
                {draft.length}/60
              </Text>
            ) : null}
          </>
        )}
      </View>
      {ready ? (
        <Reanimated.View
          pointerEvents={showSendBtn ? 'auto' : 'none'}
          accessibilityElementsHidden={!showSendBtn}
          importantForAccessibility={showSendBtn ? 'auto' : 'no-hide-descendants'}
          style={[styles.sendSlot, sendSlotAnimStyle]}
        >
          <ScalePressable
            onPressIn={() => {
              pressingSendRef.current = true;
              clearBlurTimer();
            }}
            onPressOut={() => {
              pressingSendRef.current = false;
              if (!sending && !inputRef.current?.isFocused?.()) {
                scheduleBlurCollapse();
              }
            }}
            onPress={() => {
              if (canSend) {
                void handleSend();
              }
            }}
            disabled={!canSend}
            hitSlop={styles.hit}
            activeOpacity={0.78}
            accessibilityRole="button"
            accessibilityLabel={t('发送')}
            accessibilityState={{ disabled: !canSend, busy: sending }}
            style={[
              styles.sendBtn,
              {
                width: sendBtnSize,
                height: sendBtnSize,
                borderRadius: sendBtnSize / 2,
                backgroundColor: sendBgColor,
              },
            ]}
          >
            <MaterialCommunityIcons
              name={sending ? 'dots-horizontal' : 'send'}
              size={pocket ? 18 : 16}
              color={sendIconColor}
              style={!sending ? styles.sendIconOffset : undefined}
            />
          </ScalePressable>
        </Reanimated.View>
      ) : null}
    </View>
  );

  const header =
    compact || inputOnly ? null : (
      <View style={styles.header}>
        <MaterialCommunityIcons name="message-text-outline" size={14} color={tone.secondary} />
        {liveId && !ready ? (
          <ScalePressable
            onPress={retry}
            hitSlop={styles.hit}
            activeOpacity={0.7}
            style={{ flexShrink: 1 }}
            accessibilityRole="button"
            accessibilityLabel={statusText}
          >
            <Text style={[styles.headerText, { color: tone.secondary }]} numberOfLines={1}>
              {statusText}
            </Text>
          </ScalePressable>
        ) : (
          <Text style={[styles.headerText, { color: tone.secondary }]} numberOfLines={1}>
            {statusText}
          </Text>
        )}
        {(status === 'error' || status === 'closed') && liveId ? (
          <ScalePressable onPress={retry} hitSlop={styles.hit} activeOpacity={0.7}>
            <Text style={[styles.headerAction, { color: palette.tint }]}>{t('重连')}</Text>
          </ScalePressable>
        ) : null}
        {items.length ? (
          <Text style={[styles.count, { color: tone.tertiary }]}>{items.length}</Text>
        ) : null}
      </View>
    );

  const inner = inputOnly ? (
    <>
      {hint ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={[styles.hint, { color: palette.tint, flex: 1 }]} numberOfLines={1}>
            {hint}
          </Text>
          <ScalePressable
            onPress={() => {
              setHint('');
              handleSend();
            }}
            hitSlop={styles.hit}
            activeOpacity={0.7}
          >
            <Text
              style={{
                color: palette.tint,
                fontSize: 12,
                fontFamily: fontFamily.system,
                fontWeight: '700',
              }}
            >
              {t('重试')}
            </Text>
          </ScalePressable>
        </View>
      ) : null}
      {ready || pocket ? null : (
        <ScalePressable
          onPress={liveId ? retry : undefined}
          disabled={!liveId}
          hitSlop={styles.hit}
          activeOpacity={0.7}
        >
          <Text
            style={[styles.empty, { color: tone.tertiary, paddingVertical: 2 }]}
            numberOfLines={1}
          >
            {statusText}
          </Text>
        </ScalePressable>
      )}
      {inputRow}
    </>
  ) : (
    <>
      {header}
      {items.length === 0 ? (
        <View style={[styles.list, { height, justifyContent: 'center', alignItems: 'center' }]}>
          <ScalePressable
            onPress={liveId && !ready ? retry : undefined}
            disabled={!liveId || ready}
            hitSlop={styles.hit}
            activeOpacity={0.7}
          >
            <Text style={[styles.empty, { color: tone.tertiary }]}>
              {status === 'connected' ? t('暂无弹幕') : statusText}
            </Text>
          </ScalePressable>
          {(status === 'error' || status === 'closed') && liveId ? (
            <ScalePressable onPress={retry} hitSlop={styles.hit} activeOpacity={0.7}>
              <Text style={[styles.headerAction, { color: palette.tint }]}>{t('重连')}</Text>
            </ScalePressable>
          ) : null}
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={items}
          inverted
          renderItem={renderItem}
          keyExtractor={barrageKeyExtractor}
          style={[styles.list, { height }]}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={5}
          removeClippedSubviews={false}
          onScroll={updateScrollStickiness}
          onScrollBeginDrag={handleScrollBegin}
          onScrollEndDrag={handleScrollEnd}
          onMomentumScrollEnd={handleScrollEnd}
          scrollEventThrottle={100}
        />
      )}

      {!followLatest ? (
        <ScalePressable
          style={[
            styles.scrollBottomBtn,
            { bottom: hideInput ? 12 : 58, backgroundColor: palette.tint },
          ]}
          onPress={handleScrollToBottom}
          activeOpacity={0.85}
          accessibilityLabel={t('回到底部')}
        >
          <MaterialCommunityIcons name="chevron-down" size={22} color={palette.onTint} />
        </ScalePressable>
      ) : null}
      {hint ? <Text style={[styles.hint, { color: palette.tint }]}>{hint}</Text> : null}
      {hideInput ? null : inputRow}
    </>
  );

  if (plain) {
    return <View style={[styles.wrapPlain, pocket && styles.wrapPocket, style]}>{inner}</View>;
  }
  return (
    <GlassSurface role="card" radius={16} style={[styles.wrap, style]}>
      {inner}
    </GlassSurface>
  );
}

export interface LiveBarragePanelProps extends Omit<LiveBarrageBoardProps, 'source'> {
  liveId?: string;
  enabled?: boolean;
}

export function LiveBarragePanel({
  liveId,
  enabled = true,
  module = 'live',
  ...rest
}: LiveBarragePanelProps) {
  const source = useLiveBarrage({ liveId, enabled, module });
  return <LiveBarrageBoard source={source} liveId={liveId} module={module} {...rest} />;
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 10, paddingTop: 8, paddingBottom: 8, overflow: 'hidden' },

  wrapPlain: {
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 8,
    borderRadius: 14,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  wrapPocket: {
    paddingHorizontal: 0,
    paddingTop: 0,
    paddingBottom: 0,
    backgroundColor: 'transparent',
  },
  pocketInputRow: { paddingTop: 0 },
  pocketInput: {
    minHeight: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: 0,
    backgroundColor: 'rgba(20,20,24,0.48)',
    paddingLeft: 16,
    paddingRight: 16,
    fontSize: 16,
    fontFamily: fontFamily.system,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 2,
    paddingBottom: 6,
  },
  headerText: { fontSize: 11, fontFamily: fontFamily.system, flexShrink: 1 },
  headerAction: { fontSize: 11, fontWeight: '700' },
  count: { fontSize: 11, marginLeft: 'auto' },
  list: { width: '100%' },
  scrollBottomBtn: {
    position: 'absolute',
    right: 12,
    bottom: 58,
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
  listContent: { paddingVertical: 2 },

  row: {
    minHeight: BARRAGE_ROW_MIN_HEIGHT,
    paddingVertical: 2,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
  starRow: {
    backgroundColor: 'rgba(255,111,145,0.14)',
    borderRadius: 8,
    borderCurve: 'continuous',
    paddingHorizontal: 6,
    marginVertical: 1,
  },
  starBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  starBadgeText: { fontSize: 10, fontWeight: '700', fontFamily: fontFamily.system },

  rowText: { fontSize: 12, fontFamily: fontFamily.system, lineHeight: 17, flexShrink: 1 },
  empty: { fontSize: 11, textAlign: 'center', paddingVertical: 12 },
  hint: { fontSize: 11, paddingHorizontal: 2, paddingTop: 4 },
  inputRow: { flexDirection: 'row', alignItems: 'center', paddingTop: 6 },
  inputBoxWrap: { flex: 1, minWidth: 0, justifyContent: 'center', zIndex: 2 },
  input: {
    flex: 1,
    minHeight: 34,
    maxHeight: 96,
    borderRadius: 17,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 14,
    paddingRight: 14,
    paddingVertical: 6,
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    textAlignVertical: 'center',
    includeFontPadding: false,
  },
  inputWithAccessory: {
    paddingRight: 58,
  },
  sendSlot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    flexShrink: 0,
    overflow: 'visible',
    zIndex: 1,
  },
  sendBtn: {
    flexShrink: 0,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendIconOffset: {
    marginLeft: 2,
  },
  inputPlaceholderBox: {
    minHeight: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 6,
    justifyContent: 'center',
  },
  pocketInputPlaceholderBox: {
    minHeight: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: 0,
    backgroundColor: 'rgba(20,20,24,0.48)',
    paddingHorizontal: 16,
  },
  inputPlaceholderText: {
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    includeFontPadding: false,
  },
  pocketInputPlaceholderText: {
    fontSize: 16,
  },
  inlineBadge: {
    position: 'absolute',
    right: 12,
    fontSize: 10.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  pocketInlineBadge: {
    right: 14,
  },
  hit: { top: 6, bottom: 6, left: 6, right: 6 },
});

export default LiveBarragePanel;
