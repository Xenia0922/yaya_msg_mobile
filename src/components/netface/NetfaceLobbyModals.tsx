import React from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useKeyboardHeight } from '../../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../../hooks/useSafeAreaInsets';
import { AppleBottomSheet, AppleModalCard } from '../AppleSheet';
import { NetworkImage } from '../NetworkImage';
import { ScalePressable } from '../Motion';
import {
  netfaceReservationSummary,
  netfaceTimeText,
  parseNetfaceTicketInput,
  type NetfaceEventItem,
  type NetfaceTicket,
} from '../../utils/netfaceRules';
import type { NetfaceEntryCall } from '../../utils/netfaceStateMachine';
import { hapticSelection } from '../../utils/haptics';
import { AVATAR_THUMB_WIDTH } from '../../utils/imageThumb';
import { normalizeUrl } from '../../utils/data';
import { fontFamily, usePalette } from '../../theme';
import { useI18n } from '../../i18n';

interface ActivityPickerProps {
  visible: boolean;
  tickets: NetfaceTicket[];
  currentTicketId: string;
  linkInput: string;
  onChangeLinkInput: (v: string) => void;
  onSelectTicket: (ticketId: string) => void;
  onOpenByInput: (ticketId: string) => void;
  onErrorToast: (msg: string) => void;
  onClose: () => void;
}

export function NetfaceActivityModal({
  visible,
  tickets,
  currentTicketId,
  linkInput,
  onChangeLinkInput,
  onSelectTicket,
  onOpenByInput,
  onErrorToast,
  onClose,
}: ActivityPickerProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const kbHeight = useKeyboardHeight(visible);

  const submitInput = () => {
    hapticSelection();
    const trimmed = linkInput.trim();
    if (!trimmed) {
      onErrorToast(t('请输入活动链接或活动编号'));
      return;
    }
    try {
      const id = parseNetfaceTicketInput(trimmed);
      if (id === '0') {
        onErrorToast(t('请输入活动链接或活动编号'));
        return;
      }
      onOpenByInput(id);
    } catch (e: any) {
      onErrorToast(String(e?.message || e || t('链接格式无效')));
    }
  };

  return (
    <AppleBottomSheet
      visible={visible}
      onClose={onClose}
      backdropColor="rgba(0,0,0,0.48)"
      radius={26}
      sheetStyle={[
        styles.sheet,
        {
          backgroundColor: palette.surfaceElevated,
          paddingBottom: kbHeight > 0 ? kbHeight + 12 : Math.max(20, insets.bottom + 12),
        },
      ]}
    >
      <View style={styles.headerRow}>
        <Text style={[styles.title, { color: palette.label }]}>{t('选择云握手活动')}</Text>
        <ScalePressable
          onPress={() => {
            hapticSelection();
            onClose();
          }}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel={t('关闭')}
        >
          <MaterialCommunityIcons name="close" size={20} color={palette.labelTertiary} />
        </ScalePressable>
      </View>

      <Text style={[styles.hint, { color: palette.labelSecondary }]}>
        {t('可从列表选择当前活动，或粘贴口袋官方云握手链接 / 活动编号跳转')}
      </Text>

      <View style={styles.linkInputRow}>
        <TextInput
          style={[
            styles.linkInput,
            {
              color: palette.label,
              borderColor: palette.hairline,
              backgroundColor: palette.fill2,
            },
          ]}
          value={linkInput}
          onChangeText={onChangeLinkInput}
          placeholder={t('粘贴活动链接或数字编号')}
          placeholderTextColor={palette.labelTertiary}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={submitInput}
        />
        <ScalePressable
          style={[styles.linkGoBtn, { backgroundColor: palette.tint }]}
          onPress={submitInput}
        >
          <Text style={{ color: palette.onTint, fontSize: 12, fontWeight: '800' }}>
            {t('跳转')}
          </Text>
        </ScalePressable>
      </View>

      <ScrollView
        style={styles.listScroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <ScalePressable
          style={[
            styles.ticketRow,
            {
              borderColor: currentTicketId === '' ? palette.tint : palette.hairline,
              backgroundColor: currentTicketId === '' ? palette.tintSoft : palette.fill2,
            },
          ]}
          activeOpacity={0.8}
          onPress={() => {
            hapticSelection();
            onSelectTicket('');
          }}
        >
          <Text style={[styles.ticketRowTitle, { color: palette.label }]} numberOfLines={1}>
            {t('自动选择当前活动')}
          </Text>
          {currentTicketId === '' ? (
            <MaterialCommunityIcons name="check-circle" size={18} color={palette.tint} />
          ) : null}
        </ScalePressable>
        {tickets.map((tk) => {
          const selected = tk.ticketId === currentTicketId;
          return (
            <ScalePressable
              key={tk.ticketId}
              style={[
                styles.ticketRow,
                {
                  borderColor: selected ? palette.tint : palette.hairline,
                  backgroundColor: selected ? palette.tintSoft : palette.fill2,
                },
              ]}
              activeOpacity={0.8}
              onPress={() => {
                hapticSelection();
                onSelectTicket(tk.ticketId);
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.ticketRowTitle, { color: palette.label }]} numberOfLines={1}>
                  {tk.ticketName}
                </Text>
                <Text style={[styles.ticketRowSub, { color: palette.labelTertiary }]}>
                  ID: {tk.ticketId}
                  {tk.ticketTime ? ` · ${tk.ticketTime}${t('秒/次')}` : ''}
                </Text>
              </View>
              {selected ? (
                <MaterialCommunityIcons name="check-circle" size={18} color={palette.tint} />
              ) : null}
            </ScalePressable>
          );
        })}
      </ScrollView>
    </AppleBottomSheet>
  );
}

interface ReserveModalProps {
  target: NetfaceEventItem | null;
  balance: number | null;
  ticketTime: number;
  maxTpNum: number;
  count: number;
  busy: boolean;
  onChangeCount: (n: number) => void;
  onConfirm: () => void;
  onClose: () => void;
}

export function NetfaceReserveModal({
  target,
  balance,
  ticketTime,
  maxTpNum,
  count,
  busy,
  onChangeCount,
  onConfirm,
  onClose,
}: ReserveModalProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const { width: windowWidth } = useWindowDimensions();
  const cardWidth = Math.min(windowWidth - 40, 420);
  const availableBalance = Math.max(0, Number(balance ?? 0) || 0);
  const hasEnoughBalance = availableBalance >= 1;
  const maxAllowed = target
    ? Math.max(
        0,
        Math.min(availableBalance, target.maxSingleNum || maxTpNum || 999, maxTpNum || 999),
      )
    : 0;
  const clampedCount =
    hasEnoughBalance && maxAllowed >= 1 ? Math.min(maxAllowed, Math.max(1, count)) : 0;
  const canConfirm =
    Boolean(target) && hasEnoughBalance && maxAllowed >= 1 && clampedCount >= 1 && !busy;
  const summary = netfaceReservationSummary({ orderNum: clampedCount }, ticketTime);
  const avatar = target ? normalizeUrl(target.starAvatar) : '';

  return (
    <AppleModalCard
      visible={!!target}
      onClose={onClose}
      backdropColor="rgba(0,0,0,0.48)"
      cardStyle={[
        styles.card,
        {
          width: cardWidth,
          backgroundColor: palette.surfaceElevated,
          borderColor: palette.hairline,
        },
      ]}
    >
      <Text style={[styles.title, { color: palette.label }]}>{t('预约云握手')}</Text>

      {target ? (
        <View style={[styles.reserveMemberBox, { backgroundColor: palette.fill2 }]}>
          {avatar ? (
            <NetworkImage
              source={{ uri: avatar }}
              style={styles.reserveAvatar}
              thumbnail={AVATAR_THUMB_WIDTH}
              fallback
              fallbackIcon="account"
            />
          ) : (
            <View style={[styles.reserveAvatar, styles.center, { backgroundColor: palette.fill1 }]}>
              <MaterialCommunityIcons name="account" size={20} color={palette.labelTertiary} />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.ticketRowTitle, { color: palette.label }]} numberOfLines={1}>
              {target.starName}
            </Text>
            <Text style={[styles.ticketRowSub, { color: palette.labelTertiary }]} numberOfLines={1}>
              {netfaceTimeText(target.startTime) || t('时间待公布')}
            </Text>
          </View>
        </View>
      ) : null}

      <View style={styles.stepperSection}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.ticketRowTitle, { color: palette.label }]}>{t('使用资格次数')}</Text>
          <Text style={[styles.ticketRowSub, { color: palette.labelTertiary }]}>
            {t('可用 {n} 次 · 本场最多 {max} 次', {
              n: balance ?? 0,
              max: maxAllowed,
            })}
          </Text>
        </View>
        <View style={styles.stepper}>
          <ScalePressable
            style={[
              styles.stepperBtn,
              { borderColor: palette.hairline, opacity: clampedCount <= 1 || busy ? 0.4 : 1 },
            ]}
            disabled={clampedCount <= 1 || busy}
            onPress={() => {
              hapticSelection();
              onChangeCount(Math.max(1, clampedCount - 1));
            }}
          >
            <MaterialCommunityIcons name="minus" size={16} color={palette.label} />
          </ScalePressable>
          <Text style={[styles.stepperValue, { color: palette.label }]}>{clampedCount}</Text>
          <ScalePressable
            style={[
              styles.stepperBtn,
              {
                borderColor: palette.hairline,
                opacity: clampedCount >= maxAllowed || busy ? 0.4 : 1,
              },
            ]}
            disabled={clampedCount >= maxAllowed || busy}
            onPress={() => {
              hapticSelection();
              onChangeCount(Math.min(maxAllowed, clampedCount + 1));
            }}
          >
            <MaterialCommunityIcons name="plus" size={16} color={palette.label} />
          </ScalePressable>
        </View>
      </View>

      <View style={[styles.durationBar, { backgroundColor: palette.tintSoft }]}>
        <Text style={{ color: palette.tint, fontSize: 12, fontWeight: '700' }}>
          {summary.duration
            ? t('预计本次互动：{c} 次资格，共 {s} 秒', {
                c: summary.count ?? clampedCount,
                s: summary.duration,
              })
            : t('预约互动时长待公布')}
        </Text>
      </View>

      <View style={styles.actions}>
        <ScalePressable
          style={[styles.btnGhost, { borderColor: palette.hairline }]}
          onPress={() => {
            hapticSelection();
            onClose();
          }}
          disabled={busy}
        >
          <Text style={{ color: palette.labelSecondary, fontSize: 13, fontWeight: '700' }}>
            {t('取消')}
          </Text>
        </ScalePressable>
        <ScalePressable
          style={[
            styles.btnPrimary,
            { backgroundColor: palette.tint, opacity: busy ? 0.6 : !canConfirm ? 0.45 : 1 },
          ]}
          onPress={() => {
            if (!canConfirm) return;
            hapticSelection();
            onConfirm();
          }}
          disabled={!canConfirm}
        >
          {busy ? (
            <ActivityIndicator size="small" color={palette.onTint} />
          ) : (
            <Text style={{ color: palette.onTint, fontSize: 13, fontWeight: '800' }}>
              {t('确认预约')}
            </Text>
          )}
        </ScalePressable>
      </View>
    </AppleModalCard>
  );
}

interface RedeemModalProps {
  visible: boolean;
  value: string;
  busy: boolean;
  onChangeText: (v: string) => void;
  onConfirm: () => void;
  onClose: () => void;
}

export function NetfaceRedeemModal({
  visible,
  value,
  busy,
  onChangeText,
  onConfirm,
  onClose,
}: RedeemModalProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const { width: windowWidth } = useWindowDimensions();
  const kbHeight = useKeyboardHeight(visible);
  const cardWidth = Math.min(windowWidth - 40, 420);
  return (
    <AppleModalCard
      visible={visible}
      onClose={onClose}
      backdropColor="rgba(0,0,0,0.48)"
      cardStyle={[
        styles.card,
        {
          width: cardWidth,
          backgroundColor: palette.surfaceElevated,
          borderColor: palette.hairline,
          marginBottom: kbHeight > 0 ? Math.round(kbHeight * 0.6) : 0,
        },
      ]}
    >
      <Text style={[styles.title, { color: palette.label }]}>{t('兑换资格')}</Text>
      <Text style={[styles.hint, { color: palette.labelSecondary }]}>
        {t('输入官方发放的握手资格兑换码')}
      </Text>
      <TextInput
        style={[
          styles.input,
          {
            color: palette.label,
            borderColor: palette.hairline,
            backgroundColor: palette.fill2,
          },
        ]}
        value={value}
        onChangeText={onChangeText}
        placeholder={t('请输入兑换码')}
        placeholderTextColor={palette.labelTertiary}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={256}
      />
      <View style={styles.actions}>
        <ScalePressable
          style={[styles.btnGhost, { borderColor: palette.hairline }]}
          onPress={() => {
            hapticSelection();
            onClose();
          }}
          disabled={busy}
        >
          <Text style={{ color: palette.labelSecondary, fontSize: 13, fontWeight: '700' }}>
            {t('取消')}
          </Text>
        </ScalePressable>
        <ScalePressable
          style={[styles.btnPrimary, { backgroundColor: palette.tint, opacity: busy ? 0.6 : 1 }]}
          onPress={() => {
            hapticSelection();
            onConfirm();
          }}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator size="small" color={palette.onTint} />
          ) : (
            <Text style={{ color: palette.onTint, fontSize: 13, fontWeight: '800' }}>
              {t('确认兑换')}
            </Text>
          )}
        </ScalePressable>
      </View>
    </AppleModalCard>
  );
}

interface HistoryModalProps {
  visible: boolean;
  items: any[];
  loading: boolean;
  error: string;
  onLoadMore: () => void;
  onClose: () => void;
}

export function NetfaceHistoryModal({
  visible,
  items,
  loading,
  error,
  onLoadMore,
  onClose,
}: HistoryModalProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const loadMoreTriggeredRef = React.useRef(false);

  React.useEffect(() => {
    if (!visible) {
      loadMoreTriggeredRef.current = false;
    }
  }, [visible]);

  React.useEffect(() => {
    loadMoreTriggeredRef.current = false;
  }, [items.length]);

  return (
    <AppleBottomSheet
      visible={visible}
      onClose={onClose}
      backdropColor="rgba(0,0,0,0.48)"
      radius={26}
      sheetStyle={[
        styles.sheet,
        {
          backgroundColor: palette.surfaceElevated,
          paddingBottom: Math.max(20, insets.bottom + 12),
        },
      ]}
    >
      <Text style={[styles.title, { color: palette.label }]}>{t('兑换记录')}</Text>
      <ScrollView
        style={styles.listScroll}
        showsVerticalScrollIndicator={false}
        onScroll={({ nativeEvent }) => {
          const distance =
            nativeEvent.contentSize.height -
            nativeEvent.contentOffset.y -
            nativeEvent.layoutMeasurement.height;
          if (distance > 96) {
            loadMoreTriggeredRef.current = false;
            return;
          }
          if (distance <= 48 && !loading && !loadMoreTriggeredRef.current) {
            loadMoreTriggeredRef.current = true;
            onLoadMore();
          }
        }}
        scrollEventThrottle={64}
      >
        {items.length ? (
          items.map((item, index) => (
            <View
              key={`${item?.id || item?.createTime || index}`}
              style={[styles.historyRow, { borderBottomColor: palette.hairline }]}
            >
              <Text style={[styles.historyMain, { color: palette.label }]}>
                {`${Number(item?.tpNum ?? item?.num ?? 0) || 0} ${t('次')}`}
              </Text>
              <Text
                style={[styles.historyTime, { color: palette.labelTertiary }]}
                numberOfLines={1}
              >
                {netfaceTimeText(item?.activeTime || item?.actTime || item?.createTime) ||
                  String(item?.ticketName || '')}
              </Text>
            </View>
          ))
        ) : loading ? null : (
          <Text style={[styles.historyEmpty, { color: palette.labelTertiary }]}>
            {t('暂无兑换记录')}
          </Text>
        )}
        {loading ? <ActivityIndicator style={{ marginVertical: 12 }} color={palette.tint} /> : null}
        {error ? (
          <Text style={[styles.historyEmpty, { color: palette.danger }]}>
            {t('加载失败')}：{error}
          </Text>
        ) : null}
      </ScrollView>
      <ScalePressable
        style={[
          styles.btnPrimary,
          { backgroundColor: palette.tint, marginTop: 10, alignSelf: 'flex-end' },
        ]}
        onPress={() => {
          hapticSelection();
          onClose();
        }}
      >
        <Text style={{ color: palette.onTint, fontSize: 13, fontWeight: '800' }}>{t('关闭')}</Text>
      </ScalePressable>
    </AppleBottomSheet>
  );
}

interface EntryCallModalProps {
  entryCall: NetfaceEntryCall | null;
  secondsLeft: number;
  entering: boolean;
  onJoin: () => void;
  onDismiss: () => void;
}

export function NetfaceEntryCallModal({
  entryCall,
  secondsLeft,
  entering,
  onJoin,
  onDismiss,
}: EntryCallModalProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const { width: windowWidth } = useWindowDimensions();
  const cardWidth = Math.min(windowWidth - 40, 420);
  const visible = !!entryCall && !entryCall.expired && secondsLeft > 0;
  return (
    <AppleModalCard
      visible={visible}
      onClose={() => {}}
      onRequestClose={entering ? () => {} : onDismiss}
      backdropColor="rgba(0,0,0,0.48)"
      cardStyle={[
        styles.card,
        {
          width: cardWidth,
          backgroundColor: palette.surfaceElevated,
          borderColor: palette.tint,
        },
      ]}
    >
      <View style={styles.entryHeader}>
        <View style={[styles.entryIcon, { backgroundColor: palette.tintSoft }]}>
          <MaterialCommunityIcons name="handshake" size={26} color={palette.tint} />
        </View>
        <Text style={[styles.title, { color: palette.label, marginTop: 10 }]}>
          {t('轮到你入场了')}
        </Text>
        <Text style={[styles.entryMember, { color: palette.labelSecondary }]}>
          {t('{name} 的云握手已叫号，请及时进入房间', {
            name: entryCall?.starName || t('成员'),
          })}
        </Text>
        <View style={[styles.entryCountdownPill, { backgroundColor: palette.tintSoft }]}>
          <Text style={{ color: palette.tint, fontSize: 16, fontWeight: '800' }}>
            {t('{s} 秒后失效', { s: secondsLeft })}
          </Text>
        </View>
      </View>
      <View style={styles.actions}>
        <ScalePressable
          style={[styles.btnGhost, { borderColor: palette.hairline }]}
          onPress={() => {
            hapticSelection();
            onDismiss();
          }}
          disabled={entering}
        >
          <Text style={{ color: palette.labelSecondary, fontSize: 13, fontWeight: '700' }}>
            {t('稍后')}
          </Text>
        </ScalePressable>
        <ScalePressable
          style={[
            styles.btnPrimary,
            { backgroundColor: palette.tint, opacity: entering ? 0.6 : 1 },
          ]}
          onPress={() => {
            hapticSelection();
            onJoin();
          }}
          disabled={entering}
        >
          {entering ? (
            <ActivityIndicator size="small" color={palette.onTint} />
          ) : (
            <Text style={{ color: palette.onTint, fontSize: 13, fontWeight: '800' }}>
              {t('进入房间')}
            </Text>
          )}
        </ScalePressable>
      </View>
    </AppleModalCard>
  );
}

interface ExperimentalModalProps {
  visible: boolean;
  onBack: () => void;
  onContinue: (dontShowAgain: boolean) => void;
}

export function NetfaceExperimentalModal({ visible, onBack, onContinue }: ExperimentalModalProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const { width: windowWidth } = useWindowDimensions();
  const cardWidth = Math.min(windowWidth - 40, 420);
  const [dontShowAgain, setDontShowAgain] = React.useState(false);

  React.useEffect(() => {
    if (visible) setDontShowAgain(false);
  }, [visible]);

  return (
    <AppleModalCard
      visible={visible}
      onClose={() => {}}
      onRequestClose={onBack}
      backdropColor="rgba(0,0,0,0.48)"
      cardStyle={[
        styles.card,
        {
          width: cardWidth,
          backgroundColor: palette.surfaceElevated,
          borderColor: palette.hairline,
        },
      ]}
    >
      <View style={styles.entryHeader}>
        <View style={[styles.entryIcon, { backgroundColor: palette.warningSoft }]}>
          <MaterialCommunityIcons name="flask-outline" size={26} color={palette.warning} />
        </View>
        <Text style={[styles.title, { color: palette.label, marginTop: 10 }]}>
          {t('实验性功能提示')}
        </Text>
      </View>

      <View style={[styles.expBodyCard, { backgroundColor: palette.fill2 }]}>
        <Text style={[styles.expParagraph, { color: palette.labelSecondary }]}>
          {t('「云握手」为新上线实验性功能，尚未经过官方正式活动场次的完整实测。')}
        </Text>
        <Text style={[styles.expParagraph, { color: palette.labelSecondary }]}>
          {t(
            '目前仅完成了大厅信令连接与本地摄像头/麦克风设备自检，真实预约、叫号入场与 1v1 音视频连麦仍可能存在未知兼容问题。',
          )}
        </Text>
        <Text style={[styles.expParagraph, { color: palette.labelSecondary }]}>
          {t(
            '参与重要或付费场次时，建议提前备好官方「口袋48」客户端兜底，避免影响互动体验或资格。',
          )}
        </Text>
      </View>

      <ScalePressable
        style={styles.expCheckRow}
        activeOpacity={0.75}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        onPress={() => {
          hapticSelection();
          setDontShowAgain((prev) => !prev);
        }}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: dontShowAgain }}
      >
        <MaterialCommunityIcons
          name={dontShowAgain ? 'checkbox-marked' : 'checkbox-blank-outline'}
          size={18}
          color={dontShowAgain ? palette.tint : palette.labelTertiary}
        />
        <Text style={[styles.expCheckText, { color: palette.labelSecondary }]}>
          {t('不再提示')}
        </Text>
      </ScalePressable>

      <View style={styles.actions}>
        <ScalePressable
          style={[styles.btnGhost, { borderColor: palette.hairline }]}
          onPress={() => {
            hapticSelection();
            onBack();
          }}
        >
          <Text style={{ color: palette.labelSecondary, fontSize: 13, fontWeight: '700' }}>
            {t('返回')}
          </Text>
        </ScalePressable>
        <ScalePressable
          style={[styles.btnPrimary, { backgroundColor: palette.tint }]}
          onPress={() => {
            hapticSelection();
            onContinue(dontShowAgain);
          }}
        >
          <Text style={{ color: palette.onTint, fontSize: 13, fontWeight: '800' }}>
            {t('我知道了，继续')}
          </Text>
        </ScalePressable>
      </View>
    </AppleModalCard>
  );
}

const styles = StyleSheet.create({
  sheet: {
    paddingHorizontal: 16,
    maxHeight: '80%',
  },
  card: {
    maxWidth: 420,
    borderRadius: 20,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
  },
  center: { alignItems: 'center', justifyContent: 'center' },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '800' },
  hint: { fontSize: 12, fontFamily: fontFamily.system, lineHeight: 18, marginTop: 6 },
  linkInputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  linkInput: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 13,
  },
  linkGoBtn: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  listScroll: { maxHeight: 320, marginTop: 12 },
  ticketRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 8,
  },
  ticketRowTitle: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '700' },
  ticketRowSub: { fontSize: 11, fontFamily: fontFamily.system, marginTop: 2 },
  reserveMemberBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    marginTop: 12,
  },
  reserveAvatar: { width: 42, height: 42, borderRadius: 21, borderCurve: 'continuous' },
  stepperSection: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 14,
  },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepperBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperValue: { minWidth: 24, textAlign: 'center', fontSize: 15, fontWeight: '800' },
  durationBar: {
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    borderCurve: 'continuous',
    alignItems: 'center',
  },
  input: {
    marginTop: 12,
    height: 42,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 },
  btnPrimary: {
    minWidth: 96,
    height: 40,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  btnGhost: {
    minWidth: 80,
    height: 40,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  historyMain: { fontSize: 13, fontWeight: '700' },
  historyTime: { fontSize: 11, flexShrink: 1 },
  historyEmpty: { fontSize: 12, textAlign: 'center', paddingVertical: 24 },
  entryHeader: { alignItems: 'center', paddingVertical: 6 },
  entryIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  entryMember: { fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 19 },
  entryCountdownPill: {
    marginTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  expBodyCard: {
    marginTop: 12,
    borderRadius: 14,
    borderCurve: 'continuous',
    padding: 12,
    gap: 6,
  },
  expParagraph: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 18,
  },
  expCheckRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    alignSelf: 'flex-start',
  },
  expCheckText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
});
