import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  NativeModules,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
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

function fmtLogFilename(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `yaya-log-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.txt`;
}

const LOG_EXPORT_SUBDIR = 'log-exports/';

async function writeLogTempFile(text: string): Promise<{ uri: string; filename: string }> {
  const baseDir = FileSystem.cacheDirectory;
  if (!baseDir) throw new Error('no writable cache directory');
  const dir = `${baseDir}${LOG_EXPORT_SUBDIR}`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
  try {
    const existing = (await FileSystem.readDirectoryAsync(dir))
      .filter((name) => name.startsWith('yaya-log-') && name.endsWith('.txt'))
      .sort();
    if (existing.length > 2) {
      const stale = existing.slice(0, existing.length - 2);
      await Promise.all(
        stale.map((name) =>
          FileSystem.deleteAsync(`${dir}${name}`, { idempotent: true }).catch(() => {}),
        ),
      );
    }
  } catch {
    // 清理旧缓存失败不影响当前导出。
  }
  const filename = fmtLogFilename();
  const uri = `${dir}${filename}`;
  await FileSystem.writeAsStringAsync(uri, text, {
    encoding: FileSystem.EncodingType.UTF8,
  });
  return { uri, filename };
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
  const [exporting, setExporting] = useState(false);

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
    if (!filtered.length) {
      showToast(t('暂无记录'));
      return;
    }
    const text = exportLogText(filtered);
    Clipboard.setString(text);
    hapticSuccess();
    showToast(t('已复制 {count} 条日志', { count: filtered.length }));
  };

  const onExport = async () => {
    if (exporting) return;
    hapticSelection();
    if (!filtered.length) {
      showToast(t('暂无可导出的日志'));
      return;
    }
    setExporting(true);
    try {
      const text = exportLogText(filtered);
      const { uri, filename } = await writeLogTempFile(text);
      const nativeDownloads = NativeModules.PublicDownloads as
        | { saveToDownloads?: (src: string, name: string, mime: string) => Promise<string> }
        | undefined;
      if (nativeDownloads?.saveToDownloads) {
        try {
          await nativeDownloads.saveToDownloads(uri, filename, 'text/plain');
          hapticSuccess();
          showToast(
            Platform.OS === 'ios'
              ? t('已导出日志到「文件」（{file}）', { file: filename })
              : t('已导出日志到下载目录（{file}）', { file: filename }),
          );
          await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
          return;
        } catch {
          // Android < 10 等不支持 MediaStore.Downloads 时回退到系统文件分享面板。
        }
      }
      if (await Sharing.isAvailableAsync().catch(() => false)) {
        await Sharing.shareAsync(uri, {
          mimeType: 'text/plain',
          UTI: 'public.plain-text',
          dialogTitle: t('牙牙消息运行日志'),
        });
        hapticSuccess();
        return;
      }
      throw new Error('export unavailable');
    } catch {
      showToast(t('导出失败'));
    } finally {
      setExporting(false);
    }
  };

  const onShare = async () => {
    if (exporting) return;
    hapticSelection();
    if (!filtered.length) {
      showToast(t('暂无可导出的日志'));
      return;
    }
    setExporting(true);
    try {
      const text = exportLogText(filtered);
      if (await Sharing.isAvailableAsync().catch(() => false)) {
        const { uri } = await writeLogTempFile(text);
        await Sharing.shareAsync(uri, {
          mimeType: 'text/plain',
          UTI: 'public.plain-text',
          dialogTitle: t('牙牙消息运行日志'),
        });
        hapticSuccess();
        return;
      }
      await Share.share({ title: t('牙牙消息运行日志'), message: text });
      hapticSuccess();
    } catch {
      showToast(t('分享失败'));
    } finally {
      setExporting(false);
    }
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
        <Text
          style={[typography.title3, styles.headerTitle, { color: palette.label }]}
          numberOfLines={1}
        >
          {t('运行日志')}
        </Text>
        <View style={styles.headerActions}>
          <ScalePressable
            pressedScale={0.94}
            onPress={refresh}
            style={[styles.refreshBtn, { backgroundColor: palette.fill2 }]}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 4 }}
            accessibilityRole="button"
            accessibilityLabel={t('刷新')}
          >
            <MaterialCommunityIcons name="refresh" size={16} color={palette.labelSecondary} />
          </ScalePressable>
          <ScalePressable
            pressedScale={0.95}
            onPress={() => {
              hapticSelection();
              onClose();
            }}
            style={styles.closeBtn}
            activeOpacity={0.6}
            hitSlop={{ top: 10, bottom: 10, left: 4, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={t('关闭')}
          >
            <Text style={[typography.subhead, { color: palette.tint, fontWeight: '700' }]}>
              {t('关闭')}
            </Text>
          </ScalePressable>
        </View>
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
          onPress={onCopy}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={t('复制')}
        >
          <Text
            style={[styles.toolText, { color: palette.label }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.72}
            maxFontSizeMultiplier={1.2}
          >
            {t('复制')}
          </Text>
        </ScalePressable>
        <ScalePressable
          pressedScale={0.96}
          style={[styles.toolBtn, { backgroundColor: palette.tint }]}
          onPress={() => void onExport()}
          disabled={exporting}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel={t('导出')}
          accessibilityState={{ disabled: exporting }}
        >
          {exporting ? (
            <ActivityIndicator size="small" color={palette.onTint} />
          ) : (
            <Text
              style={[styles.toolText, { color: palette.onTint }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
              maxFontSizeMultiplier={1.2}
            >
              {t('导出')}
            </Text>
          )}
        </ScalePressable>
        <ScalePressable
          pressedScale={0.96}
          style={[
            styles.toolBtn,
            { backgroundColor: palette.fill2 },
            exporting && styles.toolBtnDisabled,
          ]}
          onPress={() => void onShare()}
          disabled={exporting}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={t('分享')}
          accessibilityState={{ disabled: exporting }}
        >
          <Text
            style={[styles.toolText, { color: palette.label }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.72}
            maxFontSizeMultiplier={1.2}
          >
            {t('分享')}
          </Text>
        </ScalePressable>
        <ScalePressable
          pressedScale={0.96}
          style={[styles.toolBtn, { backgroundColor: palette.tintSoft }]}
          onPress={onClear}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={t('清空')}
        >
          <Text
            style={[styles.toolText, { color: palette.danger }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.72}
            maxFontSizeMultiplier={1.2}
          >
            {t('清空')}
          </Text>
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
  headerTitle: {
    flexShrink: 1,
    marginRight: spacing.xs,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  refreshBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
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
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  toolBtn: {
    flex: 1,
    minHeight: 42,
    paddingHorizontal: 4,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolBtnDisabled: {
    opacity: 0.5,
  },
  toolText: { fontWeight: '800', fontSize: 13, fontFamily: fontFamily.system },
});
