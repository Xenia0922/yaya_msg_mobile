import React, { useEffect, useMemo, useState } from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { useSystemInsets } from '../hooks/useSafeAreaInsets';
import { fontFamily, radii, usePalette } from '../theme';
import { formatLocalDateKey, type RoomMessageDateFilter } from '../utils/roomTimeline';
import { ScalePressable } from './Motion';

export interface RoomDateJumpModalProps {
  visible: boolean;
  selectedDate: RoomMessageDateFilter;
  availableDateCounts: ReadonlyMap<string, number>;
  onSelectDate: (dateKey: RoomMessageDateFilter) => void;
  onClose: () => void;
}

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function RoomDateJumpModal({
  visible,
  selectedDate,
  availableDateCounts,
  onSelectDate,
  onClose,
}: RoomDateJumpModalProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const insets = useSystemInsets();

  const [viewYear, setViewYear] = useState(() => new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth());

  useEffect(() => {
    if (!visible) return;
    const m = DATE_KEY_RE.exec(String(selectedDate || '').trim());
    if (m) {
      setViewYear(Number(m[1]));
      setViewMonth(Math.max(0, Math.min(11, Number(m[2]) - 1)));
    } else {
      const now = new Date();
      setViewYear(now.getFullYear());
      setViewMonth(now.getMonth());
    }
  }, [visible, selectedDate]);

  const now = new Date();
  const todayYear = now.getFullYear();
  const todayMonth = now.getMonth();
  const todayKey = formatLocalDateKey(now.getTime());
  const canGoNext = viewYear < todayYear || (viewYear === todayYear && viewMonth < todayMonth);

  const handlePrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (!canGoNext) return;
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const weekdays = useMemo(
    () => [t('日'), t('一'), t('二'), t('三'), t('四'), t('五'), t('六')],
    [t],
  );

  const calendarCells = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{
      key: string;
      day: number;
      disabled: boolean;
      isToday: boolean;
      count: number;
      selected: boolean;
    } | null> = [];
    for (let i = 0; i < firstDay; i += 1) cells.push(null);
    const monthStr = String(viewMonth + 1).padStart(2, '0');
    for (let d = 1; d <= daysInMonth; d += 1) {
      const dayStr = String(d).padStart(2, '0');
      const key = `${viewYear}-${monthStr}-${dayStr}`;
      const disabled = key > todayKey;
      cells.push({
        key,
        day: d,
        disabled,
        isToday: key === todayKey,
        count: availableDateCounts.get(key) || 0,
        selected: selectedDate === key,
      });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [viewYear, viewMonth, todayKey, availableDateCounts, selectedDate]);

  const quickOptions = useMemo<Array<{ key: RoomMessageDateFilter; label: string }>>(
    () => [
      { key: 'all', label: t('不限时间') },
      { key: 'today', label: t('今天') },
      { key: '7d', label: t('近7天') },
      { key: '30d', label: t('近30天') },
    ],
    [t],
  );

  const chooseAndClose = (next: RoomMessageDateFilter) => {
    onSelectDate(next);
    onClose();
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
      <TouchableOpacity style={styles.shade} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => {}}
          style={[styles.wrap, { paddingBottom: Math.max(16, insets.bottom + 8) }]}
        >
          <View
            style={[
              styles.card,
              {
                backgroundColor: palette.surfaceElevated,
                borderColor: palette.hairline,
              },
            ]}
          >
            <View style={styles.header}>
              <View style={styles.headerLeft}>
                <MaterialCommunityIcons
                  name="calendar-month-outline"
                  size={18}
                  color={palette.tint}
                />
                <Text style={[styles.title, { color: palette.label }]}>{t('按日期跳转消息')}</Text>
              </View>
              <ScalePressable
                pressedScale={0.9}
                onPress={onClose}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel={t('关闭')}
                style={[styles.closeBtn, { backgroundColor: palette.fill2 }]}
              >
                <MaterialCommunityIcons name="close" size={16} color={palette.labelSecondary} />
              </ScalePressable>
            </View>

            <View style={styles.quickRow}>
              {quickOptions.map((opt) => {
                const active = selectedDate === opt.key;
                return (
                  <ScalePressable
                    key={opt.key}
                    pressedScale={0.95}
                    onPress={() => chooseAndClose(opt.key)}
                    style={[
                      styles.quickChip,
                      {
                        backgroundColor: active ? palette.tint : palette.fill2,
                        borderColor: active ? palette.tint : palette.hairline,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.quickChipText,
                        { color: active ? palette.onTint : palette.labelSecondary },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </ScalePressable>
                );
              })}
            </View>

            <View style={styles.monthBar}>
              <ScalePressable
                pressedScale={0.9}
                onPress={handlePrevMonth}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                style={[styles.monthNavBtn, { backgroundColor: palette.fill2 }]}
              >
                <MaterialCommunityIcons name="chevron-left" size={18} color={palette.label} />
              </ScalePressable>
              <Text style={[styles.monthLabel, { color: palette.label }]}>
                {t('{year}年{month}月', { year: viewYear, month: viewMonth + 1 })}
              </Text>
              <ScalePressable
                pressedScale={0.9}
                disabled={!canGoNext}
                onPress={handleNextMonth}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                style={[
                  styles.monthNavBtn,
                  { backgroundColor: palette.fill2, opacity: canGoNext ? 1 : 0.35 },
                ]}
              >
                <MaterialCommunityIcons name="chevron-right" size={18} color={palette.label} />
              </ScalePressable>
            </View>

            <View style={styles.weekRow}>
              {weekdays.map((wd) => (
                <Text key={wd} style={[styles.weekText, { color: palette.labelTertiary }]}>
                  {wd}
                </Text>
              ))}
            </View>

            <View style={styles.grid}>
              {calendarCells.map((cell, idx) => {
                if (!cell) {
                  return <View key={`empty:${idx}`} style={styles.dayCellSlot} />;
                }
                return (
                  <ScalePressable
                    key={cell.key}
                    pressedScale={0.92}
                    disabled={cell.disabled}
                    onPress={() => chooseAndClose(cell.key)}
                    style={[
                      styles.dayCellSlot,
                      styles.dayCellBtn,
                      cell.selected
                        ? { backgroundColor: palette.tint }
                        : cell.isToday
                          ? { backgroundColor: palette.tintSoft }
                          : null,
                      cell.disabled ? styles.dayCellDisabled : null,
                    ]}
                  >
                    <Text
                      allowFontScaling={false}
                      style={[
                        styles.dayNum,
                        {
                          color: cell.selected
                            ? palette.onTint
                            : cell.isToday
                              ? palette.tint
                              : cell.count > 0
                                ? palette.label
                                : palette.labelSecondary,
                        },
                        cell.count > 0 || cell.selected ? styles.dayNumBold : null,
                      ]}
                    >
                      {cell.day}
                    </Text>
                    <View
                      style={[
                        styles.dot,
                        {
                          backgroundColor:
                            cell.count > 0
                              ? cell.selected
                                ? palette.onTint
                                : palette.tint
                              : 'transparent',
                        },
                      ]}
                    />
                  </ScalePressable>
                );
              })}
            </View>

            <Text style={[styles.hint, { color: palette.labelTertiary }]}>
              {t('带圆点日期表示当前已加载消息，选定日期后将自动回溯拉取该日记录')}
            </Text>
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
}

const styles = StyleSheet.create({
  shade: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.42)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
  },
  wrap: {
    width: '100%',
    maxWidth: 356,
  },
  card: {
    borderRadius: radii.xl,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '800',
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  quickChip: {
    height: 27,
    paddingHorizontal: 10,
    borderRadius: 13.5,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickChipText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  monthBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  monthNavBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthLabel: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  weekRow: {
    flexDirection: 'row',
  },
  weekText: {
    flex: 1,
    textAlign: 'center',
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCellSlot: {
    width: '14.2857%',
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayCellBtn: {
    borderRadius: 10,
    borderCurve: 'continuous',
    gap: 2,
  },
  dayCellDisabled: {
    opacity: 0.3,
  },
  dayNum: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  dayNumBold: {
    fontWeight: '700',
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
  },
  hint: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    lineHeight: 16,
    textAlign: 'center',
  },
});
