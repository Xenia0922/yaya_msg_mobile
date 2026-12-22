import React, { useEffect, useMemo, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { usePalette, radiiAlias, fontFamily } from '../theme';
import {
  MIN_CALENDAR_YEAR,
  buildCalendarRows,
  calendarDayKey,
  clampCalendarMonth,
  daysAgoCalendarDate,
  formatMediaDateRange,
  getSelectableYears,
  isFutureCalendarMonth,
  isSingleDayRange,
  normalizeCalendarDate,
  normalizeDateRange,
  type MediaDateRange,
} from '../utils/mediaCalendar';

const MONTH_ROWS = [
  [0, 1, 2, 3],
  [4, 5, 6, 7],
  [8, 9, 10, 11],
];

export interface MediaCalendarSheetProps {
  visible: boolean;
  initial?: Date | null;
  initialRange?: MediaDateRange | null;
  onSelect?: (_date: Date) => void;
  onSelectRange?: (_range: MediaDateRange) => void;
  onClear?: () => void;
  onClose: () => void;
}

export const MediaCalendarSheet = React.memo(function MediaCalendarSheet({
  visible,
  initial,
  initialRange,
  onSelect,
  onSelectRange,
  onClear,
  onClose,
}: MediaCalendarSheetProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const effectiveInitial = useMemo<MediaDateRange | null>(() => {
    if (initialRange) return normalizeDateRange(initialRange.start, initialRange.end);
    if (initial) return normalizeDateRange(initial, initial);
    return null;
  }, [initialRange, initial]);

  const [view, setView] = useState<{ year: number; month: number }>(() => {
    const now = new Date();
    const base = effectiveInitial?.end || effectiveInitial?.start || now;
    return clampCalendarMonth(base.getFullYear(), base.getMonth(), now);
  });
  const [pickerMode, setPickerMode] = useState<'day' | 'ym'>('day');
  const [pickerYear, setPickerYear] = useState<number>(() => view.year);
  const [draftStart, setDraftStart] = useState<Date | null>(() => effectiveInitial?.start ?? null);
  const [draftEnd, setDraftEnd] = useState<Date | null>(() => effectiveInitial?.end ?? null);

  useEffect(() => {
    if (!visible) return;
    const now = new Date();
    const base = effectiveInitial?.end || effectiveInitial?.start || now;
    const clamped = clampCalendarMonth(base.getFullYear(), base.getMonth(), now);
    setView(clamped);
    setPickerYear(clamped.year);
    setPickerMode('day');
    setDraftStart(effectiveInitial?.start ?? null);
    setDraftEnd(effectiveInitial?.end ?? null);
  }, [visible, effectiveInitial]);

  const today = new Date();
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth();
  const todayDate = today.getDate();

  const weekdays = useMemo(() => ['日', '一', '二', '三', '四', '五', '六'].map((w) => t(w)), [t]);
  const rows = useMemo(
    () => buildCalendarRows(view.year, view.month, new Date(todayYear, todayMonth, todayDate)),
    [view.year, view.month, todayYear, todayMonth, todayDate],
  );
  const years = useMemo(
    () => getSelectableYears(new Date(todayYear, todayMonth, todayDate)),
    [todayYear, todayMonth, todayDate],
  );

  if (!visible) return null;

  const year = view.year;
  const month = view.month;
  const isAtMinMonth = year <= MIN_CALENDAR_YEAR && month <= 0;
  const isAtMinYear = year <= MIN_CALENDAR_YEAR;
  const isAtCurrentMonth = year === todayYear && month === todayMonth;
  const isAtMaxYear = year >= todayYear;
  const isYm = pickerMode === 'ym';

  const commitRange = (range: MediaDateRange) => {
    const normalized = normalizeDateRange(range.start, range.end);
    if (onSelectRange) {
      onSelectRange(normalized);
    } else if (onSelect) {
      onSelect(normalized.start);
    }
    onClose();
  };

  const todayMid = normalizeCalendarDate(today);
  const yesterday = daysAgoCalendarDate(1, todayMid);
  const quickOptions: { label: string; range: MediaDateRange; key: string }[] = [
    {
      label: t('今天'),
      range: normalizeDateRange(todayMid, todayMid),
      key: 'today',
    },
    {
      label: t('昨天'),
      range: normalizeDateRange(yesterday, yesterday),
      key: 'yesterday',
    },
    {
      label: t('近3天'),
      range: normalizeDateRange(daysAgoCalendarDate(2, todayMid), todayMid),
      key: '3d',
    },
    {
      label: t('近7天'),
      range: normalizeDateRange(daysAgoCalendarDate(6, todayMid), todayMid),
      key: '7d',
    },
    {
      label: t('近30天'),
      range: normalizeDateRange(daysAgoCalendarDate(29, todayMid), todayMid),
      key: '30d',
    },
  ];

  const draftRange: MediaDateRange | null = draftStart
    ? normalizeDateRange(draftStart, draftEnd ?? draftStart)
    : null;
  const activeStartMs = draftStart ? normalizeCalendarDate(draftStart).getTime() : 0;
  const activeEndMs = draftEnd ? normalizeCalendarDate(draftEnd).getTime() : activeStartMs;
  const hasMultiDayBand = Boolean(draftStart && draftEnd && activeStartMs < activeEndMs);
  const rangeKeyOf = (range: MediaDateRange) =>
    `${calendarDayKey(range.start)}~${calendarDayKey(range.end)}`;
  const activeRangeKey =
    draftStart && draftEnd ? rangeKeyOf({ start: draftStart, end: draftEnd }) : '';

  const hintText = !draftStart
    ? t('点击日期选单日，再点一天选区间')
    : !draftEnd
      ? t('已选 {date}，再点一天选区间或点确定查单日', {
          date: formatMediaDateRange({ start: draftStart, end: draftStart }),
        })
      : isSingleDayRange(draftRange!)
        ? t('已选 {date}', { date: formatMediaDateRange(draftRange!) })
        : t('区间：{range}', { range: formatMediaDateRange(draftRange!) });

  const handleDayPress = (cellDate: Date) => {
    const normalized = normalizeCalendarDate(cellDate);
    if (!draftStart || draftEnd) {
      setDraftStart(normalized);
      setDraftEnd(null);
      return;
    }
    if (calendarDayKey(normalized) === calendarDayKey(draftStart)) {
      commitRange({ start: normalized, end: normalized });
      return;
    }
    const sorted = normalizeDateRange(draftStart, normalized);
    setDraftStart(sorted.start);
    setDraftEnd(sorted.end);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <TouchableOpacity
        style={styles.mask}
        activeOpacity={1}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={t('关闭')}
      >
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.surfaceElevated,
              borderColor: palette.hairline,
              borderWidth: StyleSheet.hairlineWidth,
            },
          ]}
          onStartShouldSetResponder={() => true}
        >
          <View style={styles.header}>
            <View
              style={[styles.headerSide, isYm && styles.headerSideHidden]}
              pointerEvents={isYm ? 'none' : 'auto'}
            >
              <TouchableOpacity
                style={[styles.navBtn, isAtMinYear && styles.navBtnDisabled]}
                disabled={isYm || isAtMinYear}
                onPress={() => setView((v) => clampCalendarMonth(v.year - 1, v.month))}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 4 }}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={t('上一年')}
              >
                <MaterialCommunityIcons
                  name="chevron-double-left"
                  size={20}
                  color={palette.label}
                />
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.navBtn, isAtMinMonth && styles.navBtnDisabled]}
                disabled={isYm || isAtMinMonth}
                onPress={() => setView((v) => clampCalendarMonth(v.year, v.month - 1))}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 6 }}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={t('上个月')}
              >
                <MaterialCommunityIcons name="chevron-left" size={24} color={palette.label} />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={[styles.titleBtn, { backgroundColor: palette.fill2 }]}
              onPress={() => {
                if (isYm) {
                  setPickerMode('day');
                } else {
                  setPickerYear(view.year);
                  setPickerMode('ym');
                }
              }}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={t('选择年月')}
            >
              <Text style={[styles.title, { color: palette.label }]} numberOfLines={1}>
                {isYm
                  ? t('{year}年', { year: pickerYear })
                  : t('{year} 年 {month} 月', { year, month: month + 1 })}
              </Text>
              <MaterialCommunityIcons
                name={isYm ? 'chevron-up' : 'chevron-down'}
                size={18}
                color={palette.tint}
                style={styles.titleChevron}
              />
            </TouchableOpacity>

            <View
              style={[styles.headerSide, isYm && styles.headerSideHidden]}
              pointerEvents={isYm ? 'none' : 'auto'}
            >
              <TouchableOpacity
                style={[styles.navBtn, isAtCurrentMonth && styles.navBtnDisabled]}
                disabled={isYm || isAtCurrentMonth}
                onPress={() => setView((v) => clampCalendarMonth(v.year, v.month + 1))}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 4 }}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={t('下个月')}
              >
                <MaterialCommunityIcons name="chevron-right" size={24} color={palette.label} />
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.navBtn, isAtMaxYear && styles.navBtnDisabled]}
                disabled={isYm || isAtMaxYear}
                onPress={() => setView((v) => clampCalendarMonth(v.year + 1, v.month))}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 6 }}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={t('下一年')}
              >
                <MaterialCommunityIcons
                  name="chevron-double-right"
                  size={20}
                  color={palette.label}
                />
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.quickRow}>
            {quickOptions.map((opt) => {
              const active = Boolean(activeRangeKey && activeRangeKey === rangeKeyOf(opt.range));
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[
                    styles.quickChip,
                    {
                      backgroundColor: active ? palette.tintSoft : palette.fill2,
                      borderColor: active ? palette.tint : palette.hairline,
                    },
                  ]}
                  onPress={() => commitRange(opt.range)}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityLabel={opt.label}
                >
                  <Text
                    style={[
                      styles.quickChipText,
                      { color: active ? palette.tint : palette.labelSecondary },
                    ]}
                    numberOfLines={1}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={styles.hintRow}>
            <Text
              style={[
                styles.hintText,
                { color: draftStart && !draftEnd ? palette.tint : palette.labelTertiary },
              ]}
              numberOfLines={1}
            >
              {hintText}
            </Text>
            <TouchableOpacity
              style={[
                styles.jumpMonthBtn,
                isAtCurrentMonth && !isYm && styles.quickChipSubtle,
                {
                  backgroundColor: palette.fill2,
                  borderColor: palette.hairline,
                },
              ]}
              disabled={isAtCurrentMonth && !isYm}
              onPress={() => {
                setView({ year: todayYear, month: todayMonth });
                setPickerYear(todayYear);
                setPickerMode('day');
              }}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={t('本月')}
            >
              <Text
                style={[
                  styles.quickChipText,
                  {
                    color:
                      isAtCurrentMonth && !isYm ? palette.labelTertiary : palette.labelSecondary,
                  },
                ]}
                numberOfLines={1}
              >
                {t('本月')}
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.body}>
            {isYm ? (
              <View style={styles.ymContainer}>
                <View style={styles.yearScrollWrap}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.yearScrollContent}
                  >
                    {years.map((y) => {
                      const active = y === pickerYear;
                      return (
                        <TouchableOpacity
                          key={y}
                          style={[
                            styles.yearChip,
                            {
                              backgroundColor: active ? palette.tint : palette.fill2,
                              borderColor: active ? palette.tint : palette.hairline,
                            },
                          ]}
                          onPress={() => setPickerYear(y)}
                          activeOpacity={0.75}
                          accessibilityRole="button"
                          accessibilityLabel={t('{year}年', { year: y })}
                        >
                          <Text
                            style={[
                              styles.yearChipText,
                              { color: active ? palette.onTint : palette.label },
                            ]}
                          >
                            {y}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>

                <View style={styles.monthGrid}>
                  {MONTH_ROWS.map((monthRow, rIdx) => (
                    <View key={rIdx} style={styles.monthRow}>
                      {monthRow.map((m) => {
                        const disabled = isFutureCalendarMonth(pickerYear, m, today);
                        const isCurrentViewMonth = pickerYear === year && m === month;
                        const isRealCurrentMonth = pickerYear === todayYear && m === todayMonth;
                        return (
                          <TouchableOpacity
                            key={m}
                            disabled={disabled}
                            style={[
                              styles.monthCell,
                              disabled && styles.monthCellDisabled,
                              {
                                backgroundColor: isCurrentViewMonth
                                  ? palette.tint
                                  : isRealCurrentMonth
                                    ? palette.tintSoft
                                    : palette.fill2,
                                borderColor: isCurrentViewMonth
                                  ? palette.tint
                                  : isRealCurrentMonth
                                    ? palette.tint
                                    : palette.hairline,
                              },
                            ]}
                            onPress={() => {
                              setView(clampCalendarMonth(pickerYear, m, today));
                              setPickerMode('day');
                            }}
                            activeOpacity={0.75}
                            accessibilityRole="button"
                            accessibilityLabel={t('{month}月', { month: m + 1 })}
                          >
                            <Text
                              style={[
                                styles.monthCellText,
                                {
                                  color: isCurrentViewMonth
                                    ? palette.onTint
                                    : isRealCurrentMonth
                                      ? palette.tint
                                      : palette.label,
                                },
                                (isCurrentViewMonth || isRealCurrentMonth) && styles.dayTextActive,
                              ]}
                              numberOfLines={1}
                            >
                              {t('{month}月', { month: m + 1 })}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ))}
                </View>
              </View>
            ) : (
              <>
                <View style={styles.weekRow}>
                  {weekdays.map((w) => (
                    <Text key={w} style={[styles.week, { color: palette.labelTertiary }]}>
                      {w}
                    </Text>
                  ))}
                </View>
                {rows.map((row, rIdx) => (
                  <View key={rIdx} style={styles.gridRow}>
                    {row.map((cell) => {
                      const cellMs = new Date(cell.year, cell.month, cell.day).getTime();
                      const isStartCap = Boolean(draftStart && cellMs === activeStartMs);
                      const isEndCap = Boolean(draftStart && draftEnd && cellMs === activeEndMs);
                      const isCap = isStartCap || isEndCap;
                      const isInBetween =
                        hasMultiDayBand && cellMs > activeStartMs && cellMs < activeEndMs;
                      const isToday = cell.isToday;
                      return (
                        <TouchableOpacity
                          key={cell.key}
                          disabled={cell.isFuture}
                          style={styles.dayCell}
                          onPress={() => handleDayPress(new Date(cell.year, cell.month, cell.day))}
                          activeOpacity={0.7}
                          accessibilityRole="button"
                          accessibilityLabel={cell.key}
                        >
                          {hasMultiDayBand && (isInBetween || isStartCap || isEndCap) ? (
                            <View
                              pointerEvents="none"
                              style={[
                                styles.rangeBand,
                                isStartCap && !isEndCap && styles.rangeBandRight,
                                isEndCap && !isStartCap && styles.rangeBandLeft,
                                { backgroundColor: palette.tintSoft },
                              ]}
                            />
                          ) : null}
                          <View
                            style={[
                              styles.dayCircle,
                              isCap
                                ? { backgroundColor: palette.tint }
                                : isInBetween
                                  ? null
                                  : isToday
                                    ? { backgroundColor: palette.tintSoft }
                                    : null,
                            ]}
                          >
                            <Text
                              style={[
                                styles.dayText,
                                {
                                  color: isCap
                                    ? palette.onTint
                                    : isInBetween
                                      ? palette.tint
                                      : isToday
                                        ? palette.tint
                                        : cell.inMonth
                                          ? palette.label
                                          : palette.labelTertiary,
                                },
                                !cell.inMonth &&
                                  !isCap &&
                                  !isInBetween &&
                                  !isToday &&
                                  styles.dayTextMuted,
                                cell.isFuture && styles.dayTextFuture,
                                (isCap || isToday || isInBetween) && styles.dayTextActive,
                              ]}
                            >
                              {cell.day}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ))}
              </>
            )}
          </View>

          <View style={[styles.footer, { borderTopColor: palette.hairline }]}>
            <TouchableOpacity
              onPress={onClose}
              style={styles.cancel}
              accessibilityRole="button"
              accessibilityLabel={t('取消')}
            >
              <Text style={[styles.cancelText, { color: palette.labelSecondary }]}>
                {t('取消')}
              </Text>
            </TouchableOpacity>
            <View style={styles.footerRight}>
              {effectiveInitial && onClear ? (
                <TouchableOpacity
                  onPress={onClear}
                  style={[styles.clearBtn, { backgroundColor: palette.fill2 }]}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={t('清除')}
                >
                  <Text style={[styles.cancelText, { color: palette.label }]}>{t('清除')}</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                disabled={!draftStart}
                onPress={() => {
                  if (!draftStart) return;
                  commitRange({ start: draftStart, end: draftEnd ?? draftStart });
                }}
                style={[
                  styles.today,
                  { backgroundColor: palette.tint },
                  !draftStart && styles.confirmBtnDisabled,
                ]}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={t('确定')}
              >
                <Text style={[styles.todayText, { color: palette.onTint }]}>{t('确定')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </TouchableOpacity>
    </Modal>
  );
});

const styles = StyleSheet.create({
  mask: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  sheet: {
    width: '88%',
    maxWidth: 360,
    borderRadius: radiiAlias.input,
    borderCurve: 'continuous',
    padding: 16,
    elevation: 8,
  },
  header: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  headerSide: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  headerSideHidden: {
    opacity: 0,
  },
  navBtn: {
    width: 30,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navBtnDisabled: {
    opacity: 0.25,
  },
  titleBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    marginHorizontal: 4,
  },
  title: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '800' },
  titleChevron: { marginLeft: 3 },
  quickRow: {
    height: 30,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 8,
  },
  quickChip: {
    flex: 1,
    height: 30,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  quickChipSubtle: {
    opacity: 0.55,
  },
  quickChipText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  hintRow: {
    minHeight: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 6,
  },
  hintText: {
    flex: 1,
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '500',
  },
  jumpMonthBtn: {
    height: 24,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  body: {
    minHeight: 278,
  },
  weekRow: {
    height: 26,
    flexDirection: 'row',
    alignItems: 'center',
  },
  week: {
    flex: 1,
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '700',
  },
  gridRow: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'center',
  },
  dayCell: {
    flex: 1,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  rangeBand: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    left: 0,
    right: 0,
  },
  rangeBandRight: {
    left: '50%',
  },
  rangeBandLeft: {
    right: '50%',
  },
  dayCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayText: { fontSize: 15, fontFamily: fontFamily.system },
  dayTextMuted: { opacity: 0.48 },
  dayTextFuture: { opacity: 0.22 },
  dayTextActive: { fontWeight: '800' },
  ymContainer: {
    flex: 1,
  },
  yearScrollWrap: {
    height: 48,
    justifyContent: 'center',
  },
  yearScrollContent: {
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
  },
  yearChip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  yearChipText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  monthGrid: {
    flex: 1,
    paddingTop: 10,
    paddingBottom: 4,
    gap: 10,
  },
  monthRow: {
    flex: 1,
    flexDirection: 'row',
    gap: 8,
  },
  monthCell: {
    flex: 1,
    borderRadius: radiiAlias.input,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  monthCellDisabled: {
    opacity: 0.25,
  },
  monthCellText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cancel: { paddingHorizontal: 14, paddingVertical: 6 },
  clearBtn: {
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  cancelText: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '600' },
  today: {
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    paddingHorizontal: 18,
    paddingVertical: 6,
  },
  confirmBtnDisabled: {
    opacity: 0.4,
  },
  todayText: { fontSize: 14, fontWeight: '800' },
});
