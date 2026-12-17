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
  getSelectableYears,
  isFutureCalendarMonth,
  normalizeCalendarDate,
} from '../utils/mediaCalendar';

const MONTH_ROWS = [
  [0, 1, 2, 3],
  [4, 5, 6, 7],
  [8, 9, 10, 11],
];

export const MediaCalendarSheet = React.memo(function MediaCalendarSheet({
  visible,
  initial,
  onSelect,
  onClear,
  onClose,
}: {
  visible: boolean;
  initial: Date | null;
  onSelect: (_date: Date) => void;
  onClear?: () => void;
  onClose: () => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const [view, setView] = useState<{ year: number; month: number }>(() => {
    const now = new Date();
    const base = initial || now;
    return clampCalendarMonth(base.getFullYear(), base.getMonth(), now);
  });
  const [pickerMode, setPickerMode] = useState<'day' | 'ym'>('day');
  const [pickerYear, setPickerYear] = useState<number>(() => view.year);

  useEffect(() => {
    if (!visible) return;
    const now = new Date();
    const base = initial || now;
    const clamped = clampCalendarMonth(base.getFullYear(), base.getMonth(), now);
    setView(clamped);
    setPickerYear(clamped.year);
    setPickerMode('day');
  }, [visible, initial]);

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
  const selectedKey = initial ? calendarDayKey(initial) : '';
  const isAtMinMonth = year <= MIN_CALENDAR_YEAR && month <= 0;
  const isAtMinYear = year <= MIN_CALENDAR_YEAR;
  const isAtCurrentMonth = year === todayYear && month === todayMonth;
  const isAtMaxYear = year >= todayYear;
  const isYm = pickerMode === 'ym';

  const yesterday = daysAgoCalendarDate(1, today);
  const twoDaysAgo = daysAgoCalendarDate(2, today);
  const sevenDaysAgo = daysAgoCalendarDate(7, today);
  const quickOptions = [
    { label: t('昨天'), date: yesterday, key: calendarDayKey(yesterday) },
    { label: t('前天'), date: twoDaysAgo, key: calendarDayKey(twoDaysAgo) },
    { label: t('7天前'), date: sevenDaysAgo, key: calendarDayKey(sevenDaysAgo) },
  ];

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
              const active = Boolean(selectedKey && selectedKey === opt.key);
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
                  onPress={() => onSelect(opt.date)}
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
            <TouchableOpacity
              style={[
                styles.quickChip,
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
                      const isSelected = Boolean(selectedKey && cell.key === selectedKey);
                      const isToday = cell.isToday;
                      return (
                        <TouchableOpacity
                          key={cell.key}
                          disabled={cell.isFuture}
                          style={styles.dayCell}
                          onPress={() => onSelect(new Date(cell.year, cell.month, cell.day))}
                          activeOpacity={0.7}
                          accessibilityRole="button"
                          accessibilityLabel={cell.key}
                        >
                          <View
                            style={[
                              styles.dayCircle,
                              isSelected
                                ? { backgroundColor: palette.tint }
                                : isToday
                                  ? { backgroundColor: palette.tintSoft }
                                  : null,
                            ]}
                          >
                            <Text
                              style={[
                                styles.dayText,
                                {
                                  color: isSelected
                                    ? palette.onTint
                                    : isToday
                                      ? palette.tint
                                      : cell.inMonth
                                        ? palette.label
                                        : palette.labelTertiary,
                                },
                                !cell.inMonth && !isSelected && !isToday && styles.dayTextMuted,
                                cell.isFuture && styles.dayTextFuture,
                                (isSelected || isToday) && styles.dayTextActive,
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
              {initial && onClear ? (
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
                onPress={() => {
                  onSelect(normalizeCalendarDate(new Date()));
                  onClose();
                }}
                style={[styles.today, { backgroundColor: palette.tint }]}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={t('今天')}
              >
                <Text style={[styles.todayText, { color: palette.onTint }]}>{t('今天')}</Text>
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
    gap: 6,
    marginBottom: 10,
  },
  quickChip: {
    flex: 1,
    height: 30,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  quickChipSubtle: {
    opacity: 0.55,
  },
  quickChipText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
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
  todayText: { fontSize: 14, fontWeight: '800' },
});
