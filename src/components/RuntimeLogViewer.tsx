import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { showDialog } from '../components/AppDialog';
import { useUiStore } from '../store';
import { useI18n } from '../i18n';
import { usePalette, radii, spacing, fontFamily } from '../theme';
import { typography } from '../theme/typography';
import { hapticSelection, hapticSuccess } from '../utils/haptics';
import { AppleBottomSheet } from './AppleSheet';
import { FadeInView, ScalePressable } from './Motion';
import { PerfFlatList } from './PerfFlatList';
import { Pill } from './Pill';
import {
  clearLog,
  exportLogText,
  getLogEntries,
  ingestNativeCrashReports,
  type LogEntry,
  type LogLevel,
} from '../utils/runtimeLog';

type FilterKey = 'all' | LogLevel;

const LEVELS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'info', label: '信息' },
  { key: 'warn', label: '警告' },
  { key: 'error', label: '错误' },
  { key: 'crash', label: '崩溃' },
];

function levelStyle(
  level: LogLevel,
  palette: ReturnType<typeof usePalette>,
): { accent: string; badgeBg: string; badgeFg: string } {
  switch (level) {
    case 'crash':
      return { accent: palette.danger, badgeBg: '#C81E1E', badgeFg: '#FFFFFF' };
    case 'error':
      return { accent: palette.danger, badgeBg: '#D93829', badgeFg: '#FFFFFF' };
    case 'warn':
      return { accent: palette.warning, badgeBg: '#B45309', badgeFg: '#FFFFFF' };
    default:
      return {
        accent: palette.labelTertiary,
        badgeBg: palette.fill1,
        badgeFg: palette.labelSecondary,
      };
  }
}

function fmtTime(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const logKeyExtractor = (item: LogEntry) => item.id;

const LogEntryRow = React.memo(function LogEntryRow({
  entry,
  palette,
  onCopyEntry,
}: {
  entry: LogEntry;
  palette: ReturnType<typeof usePalette>;
  onCopyEntry: (entry: LogEntry) => void;
}) {
  const lvStyle = levelStyle(entry.level, palette);
  return (
    <ScalePressable
      pressedScale={0.985}
      style={[
        styles.row,
        {
          backgroundColor: palette.surfaceMuted,
          borderLeftColor: lvStyle.accent,
        },
      ]}
      onLongPress={() => onCopyEntry(entry)}
      activeOpacity={0.8}
      hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
    >
      <View style={styles.rowTop}>
        <Text style={[styles.time, { color: palette.labelTertiary }]}>{fmtTime(entry.t)}</Text>
        <View style={[styles.badge, { backgroundColor: lvStyle.badgeBg }]}>
          <Text style={[styles.badgeText, { color: lvStyle.badgeFg }]}>
            {entry.level.toUpperCase()}
          </Text>
        </View>
        {entry.ctx ? (
          <Text style={[styles.ctx, { color: palette.labelTertiary }]} numberOfLines={1}>
            {entry.ctx}
          </Text>
        ) : null}
      </View>
      <Text style={[typography.subhead, styles.msg, { color: palette.label }]}>{entry.msg}</Text>
      {entry.stack ? (
        <Text style={[styles.stack, { color: palette.labelTertiary }]} numberOfLines={6}>
          {entry.stack}
        </Text>
      ) : null}
    </ScalePressable>
  );
});

export default function RuntimeLogViewer({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const showToast = useUiStore((s) => s.showToast);
  const [entries, setEntries] = useState(getLogEntries());
  const [filter, setFilter] = useState<FilterKey>('all');

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    setEntries(getLogEntries());
    setFilter('all');
    void ingestNativeCrashReports().then((added) => {
      if (alive && added > 0) setEntries(getLogEntries());
    });
    return () => {
      alive = false;
    };
  }, [visible]);

  const counts = useMemo<Record<LogLevel, number>>(() => {
    const next: Record<LogLevel, number> = { info: 0, warn: 0, error: 0, crash: 0 };
    for (const e of entries) {
      next[e.level] = (next[e.level] || 0) + 1;
    }
    return next;
  }, [entries]);

  const filtered = useMemo(() => {
    if (filter === 'all') return entries;
    return entries.filter((e) => e.level === filter);
  }, [entries, filter]);

  const refresh = () => {
    hapticSelection();
    void ingestNativeCrashReports().finally(() => {
      setEntries(getLogEntries());
    });
  };

  const onCopy = () => {
    const text = exportLogText(filtered);
    Clipboard.setString(text);
    hapticSuccess();
    showToast(t('已复制 {count} 条日志', { count: filtered.length }));
  };

  const onShare = () => {
    hapticSelection();
    const text = exportLogText(filtered);
    Share.share({ title: t('牙牙消息运行日志'), message: text })
      .then(() => {
        hapticSuccess();
      })
      .catch(() => showToast(t('分享失败')));
  };

  const onCopyEntry = useCallback(
    (entry: LogEntry) => {
      const lines = [
        `[${fmtTime(entry.t)}] [${entry.level.toUpperCase()}]${entry.ctx ? ` [${entry.ctx}]` : ''}`,
        entry.msg,
        entry.stack ? `\n${entry.stack}` : '',
      ].filter(Boolean);
      Clipboard.setString(lines.join('\n'));
      hapticSuccess();
      showToast(t('已复制该条日志'));
    },
    [showToast, t],
  );

  const renderLogItem = useCallback(
    ({ item }: { item: LogEntry }) => (
      <LogEntryRow entry={item} palette={palette} onCopyEntry={onCopyEntry} />
    ),
    [onCopyEntry, palette],
  );

  const emptyComponent = useMemo(
    () => (
      <FadeInView style={styles.emptyBox} distance={8} duration={180}>
        <MaterialCommunityIcons name="text-box-outline" size={34} color={palette.labelTertiary} />
        <Text style={[typography.subhead, { color: palette.labelTertiary }]}>{t('暂无记录')}</Text>
      </FadeInView>
    ),
    [palette.labelTertiary, t],
  );

  const onClear = () => {
    hapticSelection();
    showDialog(t('清空运行日志'), t('将删除本地保存的全部运行记录，确认？'), [
      { text: t('取消'), style: 'cancel' },
      {
        text: t('清空'),
        style: 'destructive',
        onPress: async () => {
          await clearLog();
          setEntries([]);
          showToast(t('已清空'));
        },
      },
    ]);
  };

  return (
    <AppleBottomSheet
      visible={visible}
      onClose={onClose}
      radius={26}
      sheetStyle={[styles.sheet, { backgroundColor: palette.surfaceElevated }]}
    >
      <View
        style={[
          styles.header,
          {
            backgroundColor: palette.surfaceElevated,
            borderBottomColor: palette.hairline,
          },
        ]}
      >
        <Text style={[typography.title3, { color: palette.label }]}>{t('运行日志')}</Text>
        <ScalePressable
          pressedScale={0.95}
          onPress={() => {
            hapticSelection();
            onClose();
          }}
          style={styles.closeBtn}
          activeOpacity={0.6}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel={t('关闭')}
        >
          <Text style={[typography.subhead, { color: palette.tint, fontWeight: '700' }]}>
            {t('关闭')}
          </Text>
        </ScalePressable>
      </View>

      <View
        style={[
          styles.filterBar,
          { backgroundColor: palette.surfaceElevated, borderBottomColor: palette.hairline },
        ]}
      >
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {LEVELS.map((lv) => {
            const c = lv.key === 'all' ? entries.length : counts[lv.key as LogLevel];
            const active = filter === lv.key;
            return (
              <Pill
                key={lv.key}
                label={`${t(lv.label)} ${c}`}
                selected={active}
                onPress={() => {
                  hapticSelection();
                  setFilter(lv.key);
                }}
              />
            );
          })}
        </ScrollView>
      </View>

      <PerfFlatList
        style={styles.list}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator
        data={filtered}
        keyExtractor={logKeyExtractor}
        renderItem={renderLogItem}
        ListEmptyComponent={emptyComponent}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={7}
      />

      <View
        style={[
          styles.toolbar,
          {
            backgroundColor: palette.surfaceElevated,
            borderTopColor: palette.hairline,
            paddingBottom: Math.max(insets.bottom + 16, 24),
          },
        ]}
      >
        <ScalePressable
          pressedScale={0.96}
          style={[styles.toolBtn, { backgroundColor: palette.fill2 }]}
          onPress={refresh}
          activeOpacity={0.7}
        >
          <Text style={[styles.toolText, { color: palette.label }]}>{t('刷新')}</Text>
        </ScalePressable>
        <ScalePressable
          pressedScale={0.96}
          style={[styles.toolBtn, { backgroundColor: palette.fill2 }]}
          onPress={onCopy}
          activeOpacity={0.7}
        >
          <Text style={[styles.toolText, { color: palette.label }]}>{t('复制')}</Text>
        </ScalePressable>
        <ScalePressable
          pressedScale={0.96}
          style={[styles.toolBtn, { backgroundColor: palette.fill2 }]}
          onPress={onShare}
          activeOpacity={0.7}
        >
          <Text style={[styles.toolText, { color: palette.label }]}>{t('分享')}</Text>
        </ScalePressable>
        <ScalePressable
          pressedScale={0.96}
          style={[styles.toolBtn, { backgroundColor: palette.tintSoft }]}
          onPress={onClear}
          activeOpacity={0.7}
        >
          <Text style={[styles.toolText, { color: palette.danger }]}>{t('清空')}</Text>
        </ScalePressable>
      </View>
    </AppleBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: {
    height: '88%',
    maxHeight: '88%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingTop: 2,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  closeBtn: { paddingHorizontal: 10, paddingVertical: 6 },
  filterBar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  list: { flex: 1 },
  listContent: { padding: spacing.sm, paddingBottom: 24, flexGrow: 1 },
  emptyBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    gap: 10,
  },
  row: {
    borderRadius: radii.sm,
    borderCurve: 'continuous',
    padding: spacing.sm,
    marginBottom: spacing.xs,
    borderLeftWidth: 3,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', marginBottom: 4, gap: 8 },
  time: { fontSize: 11, fontFamily: fontFamily.system },
  badge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, borderCurve: 'continuous' },
  badgeText: { fontSize: 9, fontWeight: '800' },
  ctx: { fontSize: 11, fontStyle: 'italic', flexShrink: 1 },
  msg: { lineHeight: 18 },
  stack: { fontSize: 10, fontFamily: fontFamily.system, marginTop: 4, lineHeight: 14 },
  toolbar: {
    flexDirection: 'row',
    paddingTop: 10,
    paddingHorizontal: 12,
    gap: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  toolBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolText: { fontWeight: '800', fontSize: 13, fontFamily: fontFamily.system },
});
