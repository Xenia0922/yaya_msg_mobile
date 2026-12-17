import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { ScalePressable } from './Motion';
import { NetworkImage } from './NetworkImage';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { usePalette, radii, fontFamily } from '../theme';
import { useI18n } from '../i18n';
import {
  formatFlipDuration,
  formatMediaDuration,
  formatShortDate,
  type FlipFunStats,
  type FlipTextBreakdown,
  type FlipTimeSlot,
  type FlipTrait,
} from '../utils/flipStats';

interface FlipFunReportModalProps {
  visible: boolean;
  stats: FlipFunStats;
  scopedMemberName?: string;
  scopedMemberAvatar?: string;
  loadedCount: number;
  hasMore: boolean;
  loadingAll: boolean;
  onLoadAll: () => void;
  onClose: () => void;
}

type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

interface TextRecordLike {
  chars: number;
  emojis: number;
  punctuation: number;
}

function formatTextRecordValue(record: TextRecordLike, t: TranslateFn): string {
  if (record.chars > 0) return t('{n} 字', { n: record.chars });
  if (record.emojis > 0) return t('{n} 表情', { n: record.emojis });
  // 纯标点内容：不能显示“0 表情”
  if (record.punctuation > 0) return t('标点{n}', { n: record.punctuation });
  return t('{n} 字', { n: 0 });
}

function buildRecordRows(
  stats: FlipFunStats,
  scopedMemberName: string | undefined,
  t: TranslateFn,
): Array<{ key: string; icon: string; label: string; value: string; sub: string; tag?: string }> {
  const recordRows: Array<{
    key: string;
    icon: string;
    label: string;
    value: string;
    sub: string;
    tag?: string;
  }> = [];

  if (stats.records.fastestReply) {
    recordRows.push({
      key: 'fast',
      icon: 'lightning-bolt-outline',
      label: t('最快回复'),
      value: formatFlipDuration(stats.records.fastestReply.ms),
      sub: scopedMemberName
        ? formatShortDate(stats.records.fastestReply.qtimeMs)
        : `${stats.records.fastestReply.memberName} · ${formatShortDate(stats.records.fastestReply.qtimeMs)}`,
    });
  }
  if (stats.records.slowestReply) {
    const slow = stats.records.slowestReply;
    recordRows.push({
      key: 'slow',
      icon: 'timer-sand',
      label: t('最久等待'),
      value: formatFlipDuration(slow.ms),
      sub: scopedMemberName
        ? formatShortDate(slow.qtimeMs)
        : `${slow.memberName} · ${formatShortDate(slow.qtimeMs)}`,
      tag:
        slow.nearDeadlineRemainingMs !== null
          ? t('距过期剩 {dur}', { dur: formatFlipDuration(slow.nearDeadlineRemainingMs) })
          : undefined,
    });
  }
  if (stats.records.latestNightQuestion) {
    const lq = stats.records.latestNightQuestion;
    recordRows.push({
      key: 'lateQ',
      icon: 'weather-night',
      label: t('最晚提问'),
      value: lq.clock,
      sub: scopedMemberName
        ? formatShortDate(lq.timestampMs)
        : `${lq.memberName} · ${formatShortDate(lq.timestampMs)}`,
    });
  }
  if (stats.records.latestNightAnswer) {
    const la = stats.records.latestNightAnswer;
    recordRows.push({
      key: 'lateA',
      icon: 'clock-outline',
      label: t('最晚回复'),
      value: la.clock,
      sub: scopedMemberName
        ? formatShortDate(la.timestampMs)
        : `${la.memberName} · ${formatShortDate(la.timestampMs)}`,
    });
  }
  if (stats.records.longestQuestion) {
    const lqn = stats.records.longestQuestion;
    recordRows.push({
      key: 'longQ',
      icon: 'text-long',
      label: t('最长提问'),
      value: formatTextRecordValue(lqn, t),
      sub:
        lqn.chars > 0 && lqn.emojis > 0
          ? `${lqn.memberName} · ${t('{n} 表情', { n: lqn.emojis })}`
          : lqn.memberName,
    });
  }
  if (stats.records.longestTextAnswer) {
    const lta = stats.records.longestTextAnswer;
    recordRows.push({
      key: 'longA',
      icon: 'message-reply-text-outline',
      label: t('最长文字回复'),
      value: formatTextRecordValue(lta, t),
      sub:
        lta.chars > 0 && lta.emojis > 0
          ? `${lta.memberName} · ${t('{n} 表情', { n: lta.emojis })}`
          : lta.memberName,
    });
  }
  if (stats.records.longestVoiceAnswer) {
    const lva = stats.records.longestVoiceAnswer;
    recordRows.push({
      key: 'longV',
      icon: 'microphone-outline',
      label: t('最长语音回复'),
      value: formatMediaDuration(lva.seconds),
      sub: lva.memberName,
    });
  }
  if (stats.records.highestCostFlip && stats.totalCount >= 2) {
    const hcf = stats.records.highestCostFlip;
    const datePart = hcf.qtimeMs > 0 ? formatShortDate(hcf.qtimeMs) : '';
    recordRows.push({
      key: 'highCost',
      icon: 'cash-multiple',
      label: t('单笔最高'),
      value: t('{cost} 鸡腿', { cost: hcf.cost }),
      sub: scopedMemberName
        ? datePart || hcf.memberName
        : datePart
          ? `${hcf.memberName} · ${datePart}`
          : hcf.memberName,
    });
  }
  if (stats.records.busiestDay) {
    const bd = stats.records.busiestDay;
    recordRows.push({
      key: 'busiestDay',
      icon: 'calendar-star',
      label: t('最活跃单日'),
      value: t('{n} 条', { n: bd.count }),
      sub: t('{date} · {cost} 鸡腿', { date: bd.date, cost: bd.cost }),
    });
  }
  if (stats.records.longestStreak) {
    const ls = stats.records.longestStreak;
    recordRows.push({
      key: 'streak',
      icon: 'calendar-range',
      label: t('最长连续翻牌'),
      value: t('{n} 天', { n: ls.days }),
      sub: `${ls.startDate} ~ ${ls.endDate}`,
    });
  }

  return recordRows;
}

function FlipFunReportModal({
  visible,
  stats,
  scopedMemberName,
  scopedMemberAvatar,
  loadedCount,
  hasMore,
  loadingAll,
  onLoadAll,
  onClose,
}: FlipFunReportModalProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();

  const recordRows = React.useMemo(
    () => buildRecordRows(stats, scopedMemberName, t),
    [stats, scopedMemberName, t],
  );

  if (!visible) return null;

  const traitLabel = (trait: FlipTrait): string => {
    switch (trait.id) {
      case 'single_focus':
        return t('单推集中');
      case 'main_focus':
        return t('主力偏爱');
      case 'multi_member':
        return t('多线分布');
      case 'voice_pref':
        return t('偏爱语音');
      case 'video_pref':
        return t('偏爱视频');
      case 'private_pref':
        return t('私密居多');
      case 'anon_pref':
        return t('匿名常客');
      case 'night_owl':
        return t('夜间常客');
      case 'weekend_focus':
        return t('周末集中');
      case 'long_writer':
        return t('长文提问');
      case 'zero_refund':
        return t('零退单纪录');
      default:
        return trait.labelKey;
    }
  };

  const traitDetail = (trait: FlipTrait): string => {
    const p = trait.detailParams || {};
    switch (trait.id) {
      case 'single_focus':
      case 'main_focus':
        return t('主力成员占 {pct}%', { pct: p.pct ?? 0 });
      case 'multi_member':
        return t('共翻过 {n} 位成员', { n: p.n ?? 0 });
      case 'voice_pref':
        return t('语音翻牌占 {pct}%', { pct: p.pct ?? 0 });
      case 'video_pref':
        return t('视频翻牌占 {pct}%', { pct: p.pct ?? 0 });
      case 'private_pref':
        return t('私密翻牌占 {pct}%', { pct: p.pct ?? 0 });
      case 'anon_pref':
        return t('匿名翻牌占 {pct}%', { pct: p.pct ?? 0 });
      case 'night_owl':
        return t('深夜提问占 {pct}%', { pct: p.pct ?? 0 });
      case 'weekend_focus':
        return t('周末提问占 {pct}%', { pct: p.pct ?? 0 });
      case 'long_writer':
        return t('平均 {n} 字/条', { n: p.n ?? 0 });
      case 'zero_refund':
        return t('已翻 {n} 条无退款', { n: p.n ?? 0 });
      default:
        return '';
    }
  };

  const slotLabel = (key: FlipTimeSlot['key']): string => {
    switch (key) {
      case 'dawn':
        return t('清晨');
      case 'morning':
        return t('上午');
      case 'afternoon':
        return t('下午');
      case 'evening':
        return t('晚间');
      case 'night':
        return t('深夜');
    }
  };

  const weekdayLabel = (dayIndex: number): string => {
    switch (dayIndex) {
      case 1:
        return t('周一');
      case 2:
        return t('周二');
      case 3:
        return t('周三');
      case 4:
        return t('周四');
      case 5:
        return t('周五');
      case 6:
        return t('周六');
      default:
        return t('周日');
    }
  };

  const maxSlotCount = Math.max(
    1,
    ...stats.timeSlots.map((s) => Math.max(s.questionCount, s.answerCount)),
  );
  const maxWeekdayCount = Math.max(1, ...stats.weekdays.map((w) => w.count));
  const hasWeekdayData = stats.weekdays.some((w) => w.count > 0);
  const maxMonthCount = Math.max(1, ...stats.monthlyTrend.map((m) => m.count));
  const hasMonthlyData = stats.monthlyTrend.some((m) => m.count > 0);
  const privacyTotal = stats.privacy.public + stats.privacy.private + stats.privacy.anonymous;

  const bond = stats.memberBond;
  let bondCmpText = t('暂无参考');
  if (bond && bond.avgReplyMs > 0) {
    if (bond.deltaVsGlobalMs === null) {
      bondCmpText = formatFlipDuration(bond.avgReplyMs);
    } else if (Math.abs(bond.deltaVsGlobalMs) < 60_000) {
      bondCmpText = t('与均值持平');
    } else if (bond.deltaVsGlobalMs < 0) {
      bondCmpText = t('快 {dur}', { dur: formatFlipDuration(-bond.deltaVsGlobalMs) });
    } else {
      bondCmpText = t('慢 {dur}', { dur: formatFlipDuration(bond.deltaVsGlobalMs) });
    }
  }

  const renderTextBreakdownRow = (
    title: string,
    block: FlipTextBreakdown,
    withTopBorder: boolean,
  ) => {
    const compTotal = block.totalChars + block.totalPunctuation + block.totalEmojis;
    return (
      <View
        style={[
          styles.textBreakBlock,
          withTopBorder && {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: palette.hairline,
            paddingTop: 10,
            marginTop: 10,
          },
        ]}
      >
        <View style={styles.textBreakHead}>
          <View style={styles.textBreakTitleWrap}>
            <Text style={[styles.textBreakTitle, { color: palette.label }]}>{title}</Text>
            <Text style={[styles.textBreakAvg, { color: palette.labelTertiary }]}>
              {t('均 {n} 字/条', { n: block.avgChars })}
            </Text>
          </View>
          <Text style={[styles.textBreakVal, { color: palette.tint }]}>
            {t('{n} 字', { n: block.totalChars })}
          </Text>
        </View>
        {compTotal > 0 ? (
          <View style={[styles.stackedBar, { backgroundColor: palette.fill1, marginTop: 7 }]}>
            {block.totalChars > 0 ? (
              <View
                style={[
                  styles.stackedSeg,
                  { flex: block.totalChars, backgroundColor: palette.tint },
                ]}
              />
            ) : null}
            {block.totalPunctuation > 0 ? (
              <View
                style={[
                  styles.stackedSeg,
                  { flex: block.totalPunctuation, backgroundColor: palette.labelTertiary },
                ]}
              />
            ) : null}
            {block.totalEmojis > 0 ? (
              <View
                style={[styles.stackedSeg, { flex: block.totalEmojis, backgroundColor: '#8B7CF6' }]}
              />
            ) : null}
          </View>
        ) : null}
        <Text style={[styles.textBreakSub, { color: palette.labelSecondary }]}>
          {t('正文 {chars} · 标点 {punct} · 表情 {emojis}', {
            chars: block.totalChars,
            punct: block.totalPunctuation,
            emojis: block.totalEmojis,
          })}
        </Text>
      </View>
    );
  };

  return (
    <Modal
      visible
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.shade}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={[
            styles.panel,
            {
              backgroundColor: palette.surface,
              borderColor: palette.hairline,
              paddingBottom: Math.max(20, insets.bottom + 12),
            },
          ]}
        >
          <View style={[styles.handleBar, { backgroundColor: palette.fill3 }]} />

          <View style={styles.headerRow}>
            <Text style={[styles.headerTitle, { color: palette.label }]} numberOfLines={1}>
              {scopedMemberName
                ? t('{name} · 翻牌档案', { name: scopedMemberName })
                : t('翻牌趣味档案')}
            </Text>
            <ScalePressable
              pressedScale={0.92}
              onPress={onClose}
              style={[styles.closeBtn, { backgroundColor: palette.fill2 }]}
              accessibilityLabel={t('关闭')}
            >
              <MaterialCommunityIcons name="close" size={18} color={palette.labelSecondary} />
            </ScalePressable>
          </View>

          <ScrollView
            style={styles.scrollView}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator
            overScrollMode="always"
            contentContainerStyle={styles.scrollBody}
          >
            {/* 统计口径与全量加载 */}
            <View style={[styles.scopeRow, { backgroundColor: palette.fill2 }]}>
              <Text style={[styles.scopeText, { color: palette.labelSecondary }]}>
                {hasMore
                  ? t('基于已加载的 {count} 条记录', { count: loadedCount })
                  : t('已统计全部 {count} 条记录', { count: loadedCount })}
              </Text>
              {hasMore ? (
                <ScalePressable
                  pressedScale={0.94}
                  disabled={loadingAll}
                  onPress={onLoadAll}
                  style={[styles.loadAllBtn, { backgroundColor: palette.tintSoft }]}
                >
                  {loadingAll ? (
                    <ActivityIndicator size="small" color={palette.tint} />
                  ) : (
                    <Text style={[styles.loadAllText, { color: palette.tint }]}>
                      {t('加载全部')}
                    </Text>
                  )}
                </ScalePressable>
              ) : null}
            </View>

            {/* 单成员专属记录 */}
            {bond ? (
              <View style={[styles.sectionCard, { backgroundColor: palette.fill2 }]}>
                <View style={styles.bondHead}>
                  {scopedMemberAvatar ? (
                    <NetworkImage
                      source={{ uri: scopedMemberAvatar }}
                      style={[styles.bondAvatar, { backgroundColor: palette.fill1 }]}
                      fallbackIcon="account"
                      thumbnail={96}
                    />
                  ) : (
                    <View style={[styles.bondAvatar, { backgroundColor: palette.fill1 }]}>
                      <MaterialCommunityIcons
                        name="account"
                        size={18}
                        color={palette.labelTertiary}
                      />
                    </View>
                  )}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.sectionTitle, { color: palette.label }]} numberOfLines={1}>
                      {bond.memberName}
                    </Text>
                    <Text style={[styles.sectionSub, { color: palette.labelTertiary }]}>
                      {t('单成员统计视图')}
                    </Text>
                  </View>
                </View>

                <View style={styles.threeColRow}>
                  <View style={styles.metricCol}>
                    <Text style={[styles.metricValue, { color: palette.label }]} numberOfLines={1}>
                      {formatShortDate(bond.firstFlipMs)}
                    </Text>
                    <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                      {t('初次翻牌')}
                    </Text>
                  </View>
                  <View style={[styles.colDivider, { backgroundColor: palette.hairline }]} />
                  <View style={styles.metricCol}>
                    <Text style={[styles.metricValue, { color: palette.tint }]} numberOfLines={1}>
                      {t('{n} 天', { n: bond.spanDays })}
                    </Text>
                    <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                      {t('记录跨度')}
                    </Text>
                  </View>
                  <View style={[styles.colDivider, { backgroundColor: palette.hairline }]} />
                  <View style={styles.metricCol}>
                    <Text style={[styles.metricValue, { color: palette.label }]} numberOfLines={1}>
                      {bondCmpText}
                    </Text>
                    <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                      {t('较全局均值')}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* 完成度、响应速度与隐私分布 */}
            <View style={[styles.sectionCard, { backgroundColor: palette.fill2 }]}>
              <Text style={[styles.sectionTitle, { color: palette.label }]}>{t('回复与隐私')}</Text>
              <View style={[styles.fourColRow, { marginTop: 10 }]}>
                <View style={styles.metricCol}>
                  <Text style={[styles.metricNum, { color: palette.success }]}>
                    {stats.answeredCount}
                  </Text>
                  <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                    {t('已翻牌')}
                  </Text>
                </View>
                <View style={styles.metricCol}>
                  <Text style={[styles.metricNum, { color: palette.warning }]}>
                    {stats.pendingCount}
                  </Text>
                  <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                    {t('等待中')}
                  </Text>
                </View>
                <View style={styles.metricCol}>
                  <Text style={[styles.metricNum, { color: palette.labelSecondary }]}>
                    {stats.refundedCount}
                  </Text>
                  <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                    {t('已退款')}
                  </Text>
                </View>
                <View style={styles.metricCol}>
                  <Text style={[styles.metricNum, { color: palette.tint }]}>
                    {stats.successRatePct !== null ? `${stats.successRatePct}%` : '—'}
                  </Text>
                  <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                    {t('成功率')}
                  </Text>
                </View>
              </View>

              {stats.totalCount > 0 ? (
                <View
                  style={[
                    styles.threeColRow,
                    styles.subMetricsRow,
                    { borderTopColor: palette.hairline },
                  ]}
                >
                  <View style={styles.metricCol}>
                    <Text style={[styles.metricValue, { color: palette.label }]} numberOfLines={1}>
                      {t('{cost} 鸡腿', { cost: stats.avgCost })}
                    </Text>
                    <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                      {t('均价')}
                    </Text>
                  </View>
                  <View style={[styles.colDivider, { backgroundColor: palette.hairline }]} />
                  <View style={styles.metricCol}>
                    <Text style={[styles.metricValue, { color: palette.label }]} numberOfLines={1}>
                      {stats.medianReplyMs > 0 ? formatFlipDuration(stats.medianReplyMs) : '—'}
                    </Text>
                    <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                      {t('中位耗时')}
                    </Text>
                  </View>
                  <View style={[styles.colDivider, { backgroundColor: palette.hairline }]} />
                  <View style={styles.metricCol}>
                    <Text style={[styles.metricValue, { color: palette.tint }]} numberOfLines={1}>
                      {stats.within24hRatePct !== null ? `${stats.within24hRatePct}%` : '—'}
                    </Text>
                    <Text style={[styles.metricLabel, { color: palette.labelTertiary }]}>
                      {t('24h内回复')}
                    </Text>
                  </View>
                </View>
              ) : null}

              {stats.refundedCost > 0 ? (
                <Text style={[styles.footnoteText, { color: palette.labelTertiary }]}>
                  {t('累计退款 {cost} 鸡腿（成功率按已完结记录计算）', {
                    cost: stats.refundedCost,
                  })}
                </Text>
              ) : null}

              {privacyTotal > 0 ? (
                <View style={styles.privacyWrap}>
                  <View style={[styles.stackedBar, { backgroundColor: palette.fill1 }]}>
                    {stats.privacy.public > 0 ? (
                      <View
                        style={[
                          styles.stackedSeg,
                          { flex: stats.privacy.public, backgroundColor: palette.tint },
                        ]}
                      />
                    ) : null}
                    {stats.privacy.private > 0 ? (
                      <View
                        style={[
                          styles.stackedSeg,
                          { flex: stats.privacy.private, backgroundColor: '#8B7CF6' },
                        ]}
                      />
                    ) : null}
                    {stats.privacy.anonymous > 0 ? (
                      <View
                        style={[
                          styles.stackedSeg,
                          { flex: stats.privacy.anonymous, backgroundColor: palette.labelTertiary },
                        ]}
                      />
                    ) : null}
                  </View>
                  <View style={styles.legendRow}>
                    <View style={styles.legendItem}>
                      <View style={[styles.legendDot, { backgroundColor: palette.tint }]} />
                      <Text style={[styles.legendText, { color: palette.labelSecondary }]}>
                        {t('公开')} {stats.privacy.public}
                      </Text>
                    </View>
                    <View style={styles.legendItem}>
                      <View style={[styles.legendDot, { backgroundColor: '#8B7CF6' }]} />
                      <Text style={[styles.legendText, { color: palette.labelSecondary }]}>
                        {t('私密')} {stats.privacy.private}
                      </Text>
                    </View>
                    <View style={styles.legendItem}>
                      <View
                        style={[styles.legendDot, { backgroundColor: palette.labelTertiary }]}
                      />
                      <Text style={[styles.legendText, { color: palette.labelSecondary }]}>
                        {t('匿名')} {stats.privacy.anonymous}
                      </Text>
                    </View>
                  </View>
                </View>
              ) : null}

              {stats.activeDays > 0 ||
              stats.totalAudioSeconds > 0 ||
              stats.totalVideoSeconds > 0 ||
              stats.charsPer100Cost !== null ||
              stats.audioSecPer100Cost !== null ? (
                <View style={[styles.extraTotalsRow, { borderTopColor: palette.hairline }]}>
                  {stats.activeDays > 0 ? (
                    <Text style={[styles.extraTotalText, { color: palette.labelSecondary }]}>
                      {t('活跃 {d} 天 · 跨 {m} 月', {
                        d: stats.activeDays,
                        m: stats.activeMonths,
                      })}
                    </Text>
                  ) : null}
                  {stats.totalAudioSeconds > 0 ? (
                    <Text style={[styles.extraTotalText, { color: palette.labelSecondary }]}>
                      {t('累计语音 {dur}', { dur: formatMediaDuration(stats.totalAudioSeconds) })}
                    </Text>
                  ) : null}
                  {stats.totalVideoSeconds > 0 ? (
                    <Text style={[styles.extraTotalText, { color: palette.labelSecondary }]}>
                      {t('累计视频 {dur}', { dur: formatMediaDuration(stats.totalVideoSeconds) })}
                    </Text>
                  ) : null}
                  {stats.charsPer100Cost !== null ? (
                    <Text style={[styles.extraTotalText, { color: palette.labelSecondary }]}>
                      {t('每百鸡腿 {n} 字', { n: stats.charsPer100Cost })}
                    </Text>
                  ) : null}
                  {stats.audioSecPer100Cost !== null ? (
                    <Text style={[styles.extraTotalText, { color: palette.labelSecondary }]}>
                      {t('每百鸡腿 {s} 秒语音', { s: stats.audioSecPer100Cost })}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>

            {/* 文字构成统计（正文 / 标点 / 表情） */}
            {stats.questionText.count > 0 || stats.answerText.count > 0 ? (
              <View style={[styles.sectionCard, { backgroundColor: palette.fill2 }]}>
                <View style={styles.sectionHeadLine}>
                  <Text style={[styles.sectionTitle, { color: palette.label }]}>
                    {t('文字统计')}
                  </Text>
                  <View style={styles.slotLegend}>
                    <View style={styles.legendItem}>
                      <View style={[styles.legendDot, { backgroundColor: palette.tint }]} />
                      <Text style={[styles.slotLegendText, { color: palette.labelSecondary }]}>
                        {t('正文')}
                      </Text>
                    </View>
                    <View style={styles.legendItem}>
                      <View
                        style={[styles.legendDot, { backgroundColor: palette.labelTertiary }]}
                      />
                      <Text style={[styles.slotLegendText, { color: palette.labelSecondary }]}>
                        {t('标点')}
                      </Text>
                    </View>
                    <View style={styles.legendItem}>
                      <View style={[styles.legendDot, { backgroundColor: '#8B7CF6' }]} />
                      <Text style={[styles.slotLegendText, { color: palette.labelSecondary }]}>
                        {t('表情')}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={styles.textBreakWrap}>
                  {stats.questionText.count > 0
                    ? renderTextBreakdownRow(t('提问'), stats.questionText, false)
                    : null}
                  {stats.answerText.count > 0
                    ? renderTextBreakdownRow(
                        t('文字回复'),
                        stats.answerText,
                        stats.questionText.count > 0,
                      )
                    : null}
                </View>
              </View>
            ) : null}

            {/* 特征徽章 */}
            {stats.traits.length > 0 ? (
              <View style={[styles.sectionCard, { backgroundColor: palette.fill2 }]}>
                <Text style={[styles.sectionTitle, { color: palette.label }]}>{t('记录特征')}</Text>
                <View style={styles.traitsGrid}>
                  {stats.traits.map((tr) => (
                    <View
                      key={tr.id}
                      style={[
                        styles.traitCard,
                        { backgroundColor: palette.surface, borderColor: palette.hairline },
                      ]}
                    >
                      <View style={styles.traitHead}>
                        <MaterialCommunityIcons
                          name={tr.icon as any}
                          size={15}
                          color={palette.tint}
                        />
                        <Text
                          style={[styles.traitTitle, { color: palette.label }]}
                          numberOfLines={1}
                        >
                          {traitLabel(tr)}
                        </Text>
                      </View>
                      <Text
                        style={[styles.traitDesc, { color: palette.labelTertiary }]}
                        numberOfLines={1}
                      >
                        {traitDetail(tr)}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* 翻牌之最 */}
            {recordRows.length > 0 ? (
              <View style={[styles.sectionCard, { backgroundColor: palette.fill2 }]}>
                <Text style={[styles.sectionTitle, { color: palette.label }]}>{t('翻牌之最')}</Text>
                <View style={styles.recordList}>
                  {recordRows.map((row, index) => (
                    <View
                      key={row.key}
                      style={[
                        styles.recordRow,
                        index > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: palette.hairline,
                        },
                      ]}
                    >
                      <View style={[styles.recordIconWrap, { backgroundColor: palette.tintSoft }]}>
                        <MaterialCommunityIcons
                          name={row.icon as any}
                          size={15}
                          color={palette.tint}
                        />
                      </View>
                      <View style={styles.recordMid}>
                        <View style={styles.recordLabelLine}>
                          <Text style={[styles.recordLabel, { color: palette.label }]}>
                            {row.label}
                          </Text>
                          {row.tag ? (
                            <View
                              style={[styles.nearTag, { backgroundColor: 'rgba(255,159,10,0.14)' }]}
                            >
                              <Text style={[styles.nearTagText, { color: palette.warning }]}>
                                {row.tag}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        <Text
                          style={[styles.recordSub, { color: palette.labelTertiary }]}
                          numberOfLines={1}
                        >
                          {row.sub}
                        </Text>
                      </View>
                      <Text style={[styles.recordVal, { color: palette.tint }]} numberOfLines={1}>
                        {row.value}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* 提问与回复时段分布 */}
            <View style={[styles.sectionCard, { backgroundColor: palette.fill2 }]}>
              <View style={styles.sectionHeadLine}>
                <Text style={[styles.sectionTitle, { color: palette.label }]}>
                  {t('提问与回复时段')}
                </Text>
                <View style={styles.slotLegend}>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: palette.tint }]} />
                    <Text style={[styles.slotLegendText, { color: palette.labelSecondary }]}>
                      {t('提问')}
                    </Text>
                  </View>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: '#8B7CF6' }]} />
                    <Text style={[styles.slotLegendText, { color: palette.labelSecondary }]}>
                      {t('回复')}
                    </Text>
                  </View>
                </View>
              </View>

              <View style={styles.slotList}>
                {stats.timeSlots.map((slot) => {
                  const qPct = Math.round((slot.questionCount / maxSlotCount) * 100);
                  const aPct = Math.round((slot.answerCount / maxSlotCount) * 100);
                  return (
                    <View key={slot.key} style={styles.slotRow}>
                      <View style={styles.slotLabelCol}>
                        <Text style={[styles.slotName, { color: palette.label }]}>
                          {slotLabel(slot.key)}
                        </Text>
                        <Text style={[styles.slotRange, { color: palette.labelTertiary }]}>
                          {slot.range}
                        </Text>
                      </View>
                      <View style={styles.slotBarsCol}>
                        <View style={[styles.slotTrack, { backgroundColor: palette.fill1 }]}>
                          {qPct > 0 ? (
                            <View
                              style={[
                                styles.slotBarFill,
                                { width: `${Math.max(4, qPct)}%`, backgroundColor: palette.tint },
                              ]}
                            />
                          ) : null}
                        </View>
                        <View style={[styles.slotTrack, { backgroundColor: palette.fill1 }]}>
                          {aPct > 0 ? (
                            <View
                              style={[
                                styles.slotBarFill,
                                { width: `${Math.max(4, aPct)}%`, backgroundColor: '#8B7CF6' },
                              ]}
                            />
                          ) : null}
                        </View>
                      </View>
                      <Text style={[styles.slotCountCol, { color: palette.labelSecondary }]}>
                        {slot.questionCount} / {slot.answerCount}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>

            {/* 周内分布 */}
            {hasWeekdayData ? (
              <View style={[styles.sectionCard, { backgroundColor: palette.fill2 }]}>
                <View style={styles.sectionHeadLine}>
                  <Text style={[styles.sectionTitle, { color: palette.label }]}>
                    {t('周内分布')}
                  </Text>
                  <Text style={[styles.sectionSub, { color: palette.labelTertiary }]}>
                    {t('工作日 {w}% · 周末 {we}%', {
                      w: stats.weekdayPct,
                      we: stats.weekendPct,
                    })}
                  </Text>
                </View>

                <View style={styles.weekdayChartRow}>
                  {stats.weekdays.map((wd) => {
                    const barHeight =
                      wd.count > 0 ? Math.max(8, Math.round((wd.count / maxWeekdayCount) * 48)) : 4;
                    return (
                      <View key={wd.dayIndex} style={styles.monthCol}>
                        <Text
                          style={[
                            styles.monthVal,
                            { color: wd.isPeak ? palette.tint : palette.labelTertiary },
                          ]}
                        >
                          {wd.count}
                        </Text>
                        <View style={styles.weekdayBarWrap}>
                          <View
                            style={[
                              styles.weekdayBar,
                              {
                                height: barHeight,
                                backgroundColor:
                                  wd.count === 0
                                    ? palette.fill1
                                    : wd.isPeak
                                      ? palette.tint
                                      : palette.tintSoft,
                              },
                            ]}
                          />
                        </View>
                        <Text style={[styles.weekdayLabel, { color: palette.labelSecondary }]}>
                          {weekdayLabel(wd.dayIndex)}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* 近 6 个月趋势 */}
            {hasMonthlyData ? (
              <View style={[styles.sectionCard, { backgroundColor: palette.fill2 }]}>
                <View style={styles.sectionHeadLine}>
                  <Text style={[styles.sectionTitle, { color: palette.label }]}>
                    {t('近 6 个月趋势')}
                  </Text>
                  {stats.peakMonth ? (
                    <Text style={[styles.sectionSub, { color: palette.labelTertiary }]}>
                      {t('峰值 {ym} · {count} 次', {
                        ym: stats.peakMonth.ym,
                        count: stats.peakMonth.count,
                      })}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.monthChartRow}>
                  {stats.monthlyTrend.map((m) => {
                    const barHeight =
                      m.count > 0 ? Math.max(8, Math.round((m.count / maxMonthCount) * 64)) : 4;
                    return (
                      <View key={m.ym} style={styles.monthCol}>
                        <Text
                          style={[
                            styles.monthVal,
                            { color: m.isPeak ? palette.tint : palette.labelTertiary },
                          ]}
                        >
                          {m.count}
                        </Text>
                        <View style={styles.monthBarWrap}>
                          <View
                            style={[
                              styles.monthBar,
                              {
                                height: barHeight,
                                backgroundColor:
                                  m.count === 0
                                    ? palette.fill1
                                    : m.isPeak
                                      ? palette.tint
                                      : palette.tintSoft,
                              },
                            ]}
                          />
                        </View>
                        <Text style={[styles.monthLabel, { color: palette.labelSecondary }]}>
                          {t('{m}月', { m: m.monthNum })}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export default React.memo(FlipFunReportModal);

const styles = StyleSheet.create({
  shade: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.44)',
    justifyContent: 'flex-end',
  },
  panel: {
    maxHeight: '84%',
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    alignSelf: 'center',
    marginBottom: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 10,
  },
  headerTitle: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    flex: 1,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollView: {
    flexShrink: 1,
    flexGrow: 0,
  },
  scrollBody: { gap: 10, paddingBottom: 12 },

  scopeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  scopeText: { fontSize: 12, fontFamily: fontFamily.system, flex: 1 },
  loadAllBtn: {
    minWidth: 68,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadAllText: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '700' },

  sectionCard: { padding: 13, borderRadius: 16, borderCurve: 'continuous' },
  sectionHeadLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitle: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700' },
  sectionSub: { fontSize: 11, fontFamily: fontFamily.system },

  bondHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  bondAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  threeColRow: { flexDirection: 'row', alignItems: 'center' },
  fourColRow: { flexDirection: 'row', alignItems: 'center' },
  subMetricsRow: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  metricCol: { flex: 1, alignItems: 'center', paddingHorizontal: 4 },
  colDivider: { width: StyleSheet.hairlineWidth, height: 24 },
  metricValue: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '800' },
  metricNum: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  metricLabel: { fontSize: 11, fontFamily: fontFamily.system, marginTop: 2 },
  footnoteText: { fontSize: 11, fontFamily: fontFamily.system, marginTop: 8 },

  privacyWrap: { marginTop: 12, gap: 7 },
  stackedBar: {
    height: 7,
    borderRadius: 3.5,
    borderCurve: 'continuous',
    flexDirection: 'row',
    overflow: 'hidden',
    gap: 2,
  },
  stackedSeg: { height: '100%' },
  legendRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 7, height: 7, borderRadius: 3.5, borderCurve: 'continuous' },
  legendText: { fontSize: 11, fontFamily: fontFamily.system },

  extraTotalsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 10,
    paddingTop: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  extraTotalText: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '600' },

  textBreakWrap: { marginTop: 10 },
  textBreakBlock: {},
  textBreakHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  textBreakTitleWrap: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  textBreakTitle: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '600' },
  textBreakAvg: { fontSize: 11, fontFamily: fontFamily.system },
  textBreakVal: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  textBreakSub: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    marginTop: 6,
    fontVariant: ['tabular-nums'],
  },

  traitsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  traitCard: {
    width: '48.5%',
    padding: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  traitHead: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  traitTitle: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '700', flex: 1 },
  traitDesc: { fontSize: 11, fontFamily: fontFamily.system },

  recordList: { marginTop: 6 },
  recordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
  },
  recordIconWrap: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordMid: { flex: 1, minWidth: 0, gap: 2 },
  recordLabelLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  recordLabel: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '600' },
  recordSub: { fontSize: 11, fontFamily: fontFamily.system },
  recordVal: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  nearTag: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  nearTagText: { fontSize: 10, fontFamily: fontFamily.system, fontWeight: '700' },

  slotLegend: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  slotLegendText: { fontSize: 11, fontFamily: fontFamily.system },
  slotList: { marginTop: 10, gap: 8 },
  slotRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  slotLabelCol: { width: 64 },
  slotName: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  slotRange: { fontSize: 10, fontFamily: fontFamily.system },
  slotBarsCol: { flex: 1, gap: 3 },
  slotTrack: { height: 5, borderRadius: 2.5, borderCurve: 'continuous', overflow: 'hidden' },
  slotBarFill: { height: '100%', borderRadius: 2.5, borderCurve: 'continuous' },
  slotCountCol: {
    width: 44,
    textAlign: 'right',
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },

  weekdayChartRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingTop: 2,
  },
  weekdayBarWrap: { height: 52, justifyContent: 'flex-end', width: '100%', alignItems: 'center' },
  weekdayBar: { width: 14, borderRadius: 4, borderCurve: 'continuous' },
  weekdayLabel: { fontSize: 11, fontFamily: fontFamily.system },

  monthChartRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingTop: 4,
  },
  monthCol: { flex: 1, alignItems: 'center', gap: 4 },
  monthVal: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '700' },
  monthBarWrap: { height: 68, justifyContent: 'flex-end', width: '100%', alignItems: 'center' },
  monthBar: { width: 16, borderRadius: 5, borderCurve: 'continuous' },
  monthLabel: { fontSize: 11, fontFamily: fontFamily.system },
});
