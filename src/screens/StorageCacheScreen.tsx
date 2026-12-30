import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { StackNavigationProp } from '@react-navigation/stack';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { RootStackParamList } from '../navigation/types';
import { useSettingsStore, useUiStore } from '../store';
import { saveSettings } from '../services/settings';
import { exoClearCache, exoGetCacheStats, exoSetCacheLimitMb } from '../native/RadioExo';
import { clearRoomCache, getRoomCacheStats, pruneRoomCache } from '../services/roomMessageCache';
import { clearFlipCache } from '../services/flipCache';
import { clearVoiceAsrCache, getVoiceAsrCacheStats } from '../services/voiceAsr';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { ScalePressable } from '../components/Motion';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented, GlassSegmentedScroll } from '../components/GlassSegmented';
import { fontFamily, usePalette, getPageBackground } from '../theme';
import { useI18n } from '../i18n';
import { formatCacheBytes } from '../utils/format';
import { useDockInset } from '../hooks/useDockInset';
import { hapticSelection } from '../utils/haptics';

type NavProp = StackNavigationProp<RootStackParamList, 'StorageCacheScreen'>;

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: string;
  children: React.ReactNode;
}) {
  const palette = usePalette();
  return (
    <View>
      {title ? (
        <View style={styles.sectionTitleRow}>
          {icon ? (
            <View style={[styles.sectionIcon, { backgroundColor: palette.tintSoft }]}>
              <MaterialCommunityIcons name={icon} size={11} color={palette.tint} />
            </View>
          ) : null}
          <Text style={[styles.sectionTitle, { color: palette.label }]}>{title}</Text>
        </View>
      ) : null}

      <GlassSurface radius={22} role="card" frostedOnly style={styles.section}>
        {children}
      </GlassSurface>
    </View>
  );
}

function ChipRow<T>({
  options,
  value,
  onChange,
}: {
  options: { label: string; value: T }[];
  value: T;
  onChange: (_value: T) => void;
}) {
  const segs = options.map((o, i) => ({ key: String(i), label: o.label }));
  const idx = String(options.findIndex((o) => o.value === value));

  const needScroll = options.length > 4 || options.some((o) => o.label.length > 4);
  if (needScroll) {
    return (
      <GlassSegmentedScroll
        options={segs}
        value={idx}
        onChange={(k) => onChange(options[Number(k)].value)}
        height={34}
        frostedOnly
      />
    );
  }
  return (
    <GlassSegmented
      options={segs}
      value={idx}
      onChange={(k) => onChange(options[Number(k)].value)}
      height={34}
      frostedOnly
    />
  );
}

export default function StorageCacheScreen() {
  const navigation = useNavigation<NavProp>();
  const palette = usePalette();
  const settings = useSettingsStore((state) => state.settings);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const showToast = useUiStore((state) => state.showToast);
  const { t } = useI18n();
  const [cacheUsedBytes, setCacheUsedBytes] = useState(0);
  const [clearingCache, setClearingCache] = useState(false);
  const [roomCacheStats, setRoomCacheStats] = useState({
    totalBytes: 0,
    roomCount: 0,
    messageCount: 0,
  });
  const [clearingRoomCache, setClearingRoomCache] = useState(false);
  const [clearingFlipCache, setClearingFlipCache] = useState(false);
  const [asrCacheStats, setAsrCacheStats] = useState({ count: 0, bytes: 0 });
  const [clearingAsrCache, setClearingAsrCache] = useState(false);
  const [clearingAllCache, setClearingAllCache] = useState(false);
  const mountedRef = useRef(true);
  const statsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomInset = useDockInset(24, false, 'StorageCacheScreen');
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (statsTimerRef.current) {
        clearTimeout(statsTimerRef.current);
        statsTimerRef.current = null;
      }
    };
  }, []);

  const refreshCacheStats = useCallback(async () => {
    const [statsRes, roomRes, asrRes] = await Promise.allSettled([
      Platform.OS === 'android' ? exoGetCacheStats() : Promise.resolve({ usedBytes: 0 }),
      settings.p48Token
        ? getRoomCacheStats(settings.p48Token)
        : Promise.resolve({ totalBytes: 0, roomCount: 0, messageCount: 0 }),
      getVoiceAsrCacheStats(),
    ]);
    if (!mountedRef.current) return;
    if (statsRes.status === 'fulfilled') setCacheUsedBytes(statsRes.value.usedBytes);
    if (roomRes.status === 'fulfilled') setRoomCacheStats(roomRes.value);
    if (asrRes.status === 'fulfilled') setAsrCacheStats(asrRes.value);
  }, [settings.p48Token]);

  useFocusEffect(
    useCallback(() => {
      void refreshCacheStats();
    }, [refreshCacheStats]),
  );

  const cacheLimitMb = settings.yaya_music_cache_limit_mb || 300;
  const normalizedCap =
    [100, 300, 500, 1024, 2048].reduce((best, cand) =>
      Math.abs(cand - cacheLimitMb) < Math.abs(best - cacheLimitMb) ? cand : best,
    ) || 300;
  const rawRoomCap = Number(settings.yaya_room_cache_limit_mb ?? 50);
  const normalizedRoomCap = [0, 20, 50, 100, 200, 500].reduce((best, cand) =>
    Math.abs(cand - rawRoomCap) < Math.abs(best - rawRoomCap) ? cand : best,
  );

  const update = useCallback(
    async (key: string, value: any, extra: any = {}): Promise<boolean> => {
      const patch: Record<string, any> = { [key]: value, ...extra };
      const currentSettings = useSettingsStore.getState().settings;
      const previous: Record<string, any> = {};
      for (const k of Object.keys(patch)) previous[k] = (currentSettings as any)[k];
      setSettings(patch);
      try {
        await saveSettings(patch);
        showToast(t('设置已保存'));
        return true;
      } catch (error: any) {
        setSettings(previous as any);
        showToast(t('保存失败：{msg}', { msg: error?.message || String(error) }));
        return false;
      }
    },
    [setSettings, showToast, t],
  );

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader floating title={t('存储与缓存管理')} onBack={() => navigation.goBack()} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.content,
          { paddingTop: headerOffset, paddingBottom: bottomInset },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.pageSub, { color: palette.labelSecondary }]}>
          {t('音乐 · 房间 · 翻牌 · 转写缓存')}
        </Text>

        <Section title={t('存储与缓存')} icon="database-outline">
          <View style={[styles.actionWrap, { paddingTop: 14, paddingBottom: 12 }]}>
            <ScalePressable
              onPress={async () => {
                if (
                  clearingAllCache ||
                  clearingCache ||
                  clearingRoomCache ||
                  clearingFlipCache ||
                  clearingAsrCache
                ) {
                  return;
                }
                hapticSelection();
                setClearingAllCache(true);
                try {
                  const tasks: Promise<unknown>[] = [clearVoiceAsrCache()];
                  if (settings.p48Token) {
                    tasks.push(
                      clearRoomCache(settings.p48Token),
                      clearFlipCache(settings.p48Token),
                    );
                  }
                  if (Platform.OS === 'android') {
                    tasks.push(exoClearCache());
                  }
                  const results = await Promise.allSettled(tasks);
                  const failed = results.filter(
                    (r): r is PromiseRejectedResult => r.status === 'rejected',
                  );
                  await refreshCacheStats();
                  if (!mountedRef.current) return;
                  if (failed.length === 0) {
                    showToast(t('已清理全部本地缓存'));
                  } else if (failed.length === results.length) {
                    const reason = failed[0]?.reason;
                    showToast(
                      t('清理失败：{msg}', { msg: reason?.message || String(reason) }),
                      'error',
                    );
                  } else {
                    showToast(
                      t('部分缓存清理失败（{failed}/{total}）', {
                        failed: failed.length,
                        total: results.length,
                      }),
                      'error',
                    );
                  }
                } catch (error: any) {
                  if (mountedRef.current) {
                    showToast(
                      t('清理失败：{msg}', { msg: error?.message || String(error) }),
                      'error',
                    );
                  }
                } finally {
                  if (mountedRef.current) setClearingAllCache(false);
                }
              }}
              disabled={
                clearingAllCache ||
                clearingCache ||
                clearingRoomCache ||
                clearingFlipCache ||
                clearingAsrCache
              }
              pressedScale={0.96}
              style={[
                styles.clearCacheBtn,
                {
                  backgroundColor: palette.tintSoft,
                  borderColor: palette.tintBorder,
                  opacity:
                    clearingAllCache ||
                    clearingCache ||
                    clearingRoomCache ||
                    clearingFlipCache ||
                    clearingAsrCache
                      ? 0.55
                      : 1,
                },
              ]}
            >
              <MaterialCommunityIcons name="broom" size={15} color={palette.tint} />
              <Text style={[styles.clearCacheText, { color: palette.tint }]}>
                {clearingAllCache ? t('清理中…') : t('一键清理全部缓存')}
              </Text>
            </ScalePressable>
          </View>
          <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
          {Platform.OS === 'android' ? (
            <>
              <View style={styles.innerPad}>
                <View style={styles.cacheHeaderRow}>
                  <Text
                    style={[
                      styles.rowLabel,
                      styles.cacheHeaderLabel,
                      { color: palette.labelSecondary, marginBottom: 0 },
                    ]}
                  >
                    {t('音乐自动缓存上限')}
                  </Text>
                  <Text style={[styles.cacheUsageText, { color: palette.tint }]}>
                    {t('已用 {used}', { used: formatCacheBytes(cacheUsedBytes) })}
                  </Text>
                </View>
                <View style={{ marginTop: 8 }}>
                  <ChipRow
                    options={[
                      { label: '100 MB', value: 100 },
                      { label: '300 MB', value: 300 },
                      { label: '500 MB', value: 500 },
                      { label: '1 GB', value: 1024 },
                      { label: '2 GB', value: 2048 },
                    ]}
                    value={normalizedCap}
                    onChange={(v) => {
                      exoSetCacheLimitMb(v);
                      void update('yaya_music_cache_limit_mb', v);
                      if (statsTimerRef.current) clearTimeout(statsTimerRef.current);
                      statsTimerRef.current = setTimeout(() => {
                        statsTimerRef.current = null;
                        if (mountedRef.current) void refreshCacheStats();
                      }, 450);
                    }}
                  />
                </View>
                <Text style={[styles.inlineNote, { color: palette.labelSecondary }]}>
                  {t('听歌时自动边播边缓存，超出上限后自动清理最早缓存')}
                </Text>
                <View style={styles.cacheActionRow}>
                  <ScalePressable
                    onPress={async () => {
                      if (clearingCache || clearingAllCache) return;
                      hapticSelection();
                      setClearingCache(true);
                      try {
                        const stats = await exoClearCache();
                        if (!mountedRef.current) return;
                        setCacheUsedBytes(stats.usedBytes);
                        showToast(t('已清理音乐缓存'));
                      } catch (error: any) {
                        if (mountedRef.current) {
                          showToast(
                            t('清理失败：{msg}', { msg: error?.message || String(error) }),
                            'error',
                          );
                        }
                      } finally {
                        if (mountedRef.current) setClearingCache(false);
                      }
                    }}
                    disabled={clearingCache || clearingAllCache}
                    pressedScale={0.96}
                    style={[
                      styles.clearCacheBtn,
                      {
                        backgroundColor: palette.fill2,
                        borderColor: palette.hairline,
                        opacity: clearingCache || clearingAllCache ? 0.6 : 1,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="trash-can-outline"
                      size={15}
                      color={palette.label}
                    />
                    <Text style={[styles.clearCacheText, { color: palette.label }]}>
                      {clearingCache ? t('清理中…') : t('清理音乐缓存')}
                    </Text>
                  </ScalePressable>
                </View>
              </View>
              <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
            </>
          ) : null}
          <View style={styles.innerPad}>
            <View style={styles.cacheHeaderRow}>
              <Text
                style={[
                  styles.rowLabel,
                  styles.cacheHeaderLabel,
                  { color: palette.labelSecondary, marginBottom: 0 },
                ]}
              >
                {t('房间消息本地缓存')}
              </Text>
              <Text style={[styles.cacheUsageText, { color: palette.tint }]}>
                {t('{rooms} 房 · {msgs} 条 · {used}', {
                  rooms: roomCacheStats.roomCount,
                  msgs: roomCacheStats.messageCount,
                  used: formatCacheBytes(roomCacheStats.totalBytes),
                })}
              </Text>
            </View>
            <View style={{ marginTop: 8 }}>
              <ChipRow
                options={[
                  { label: t('关'), value: 0 },
                  { label: '20 MB', value: 20 },
                  { label: '50 MB', value: 50 },
                  { label: '100 MB', value: 100 },
                  { label: '200 MB', value: 200 },
                  { label: '500 MB', value: 500 },
                ]}
                value={normalizedRoomCap}
                onChange={async (v) => {
                  await update('yaya_room_cache_limit_mb', v);
                  if (settings.p48Token) {
                    try {
                      await pruneRoomCache(settings.p48Token, v);
                      await refreshCacheStats();
                    } catch (error: any) {
                      if (mountedRef.current) {
                        showToast(
                          t('清理失败：{msg}', { msg: error?.message || String(error) }),
                          'error',
                        );
                      }
                    }
                  }
                }}
              />
            </View>
            <Text style={[styles.inlineNote, { color: palette.labelSecondary }]}>
              {t('自动缓存已读房间消息与列表预览，冷启动秒开并在超出上限后按 LRU 自动清理')}
            </Text>
            <View style={[styles.cacheActionRow, { gap: 10, flexWrap: 'wrap' }]}>
              <ScalePressable
                onPress={async () => {
                  if (clearingRoomCache || clearingAllCache || !settings.p48Token) return;
                  hapticSelection();
                  setClearingRoomCache(true);
                  try {
                    await clearRoomCache(settings.p48Token);
                    await refreshCacheStats();
                    if (mountedRef.current) showToast(t('已清理房间消息缓存'));
                  } catch (error: any) {
                    if (mountedRef.current) {
                      showToast(
                        t('清理失败：{msg}', { msg: error?.message || String(error) }),
                        'error',
                      );
                    }
                  } finally {
                    if (mountedRef.current) setClearingRoomCache(false);
                  }
                }}
                disabled={clearingRoomCache || clearingAllCache || !settings.p48Token}
                pressedScale={0.96}
                style={[
                  styles.clearCacheBtn,
                  {
                    backgroundColor: palette.fill2,
                    borderColor: palette.hairline,
                    opacity: clearingRoomCache || clearingAllCache || !settings.p48Token ? 0.55 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons name="trash-can-outline" size={15} color={palette.label} />
                <Text style={[styles.clearCacheText, { color: palette.label }]}>
                  {clearingRoomCache ? t('清理中…') : t('清理房间消息缓存')}
                </Text>
              </ScalePressable>
              <ScalePressable
                onPress={async () => {
                  if (clearingFlipCache || clearingAllCache || !settings.p48Token) return;
                  hapticSelection();
                  setClearingFlipCache(true);
                  try {
                    await clearFlipCache(settings.p48Token);
                    if (mountedRef.current) showToast(t('已清理翻牌本地快照'));
                  } catch (error: any) {
                    if (mountedRef.current) {
                      showToast(
                        t('清理失败：{msg}', { msg: error?.message || String(error) }),
                        'error',
                      );
                    }
                  } finally {
                    if (mountedRef.current) setClearingFlipCache(false);
                  }
                }}
                disabled={clearingFlipCache || clearingAllCache || !settings.p48Token}
                pressedScale={0.96}
                style={[
                  styles.clearCacheBtn,
                  {
                    backgroundColor: palette.fill2,
                    borderColor: palette.hairline,
                    opacity: clearingFlipCache || clearingAllCache || !settings.p48Token ? 0.55 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons name="broom" size={15} color={palette.label} />
                <Text style={[styles.clearCacheText, { color: palette.label }]}>
                  {clearingFlipCache ? t('清理中…') : t('清理翻牌缓存')}
                </Text>
              </ScalePressable>
              <ScalePressable
                onPress={async () => {
                  if (clearingAsrCache || clearingAllCache) return;
                  hapticSelection();
                  setClearingAsrCache(true);
                  try {
                    await clearVoiceAsrCache();
                    await refreshCacheStats();
                    if (mountedRef.current) showToast(t('已清理语音转文字缓存'));
                  } catch (error: any) {
                    if (mountedRef.current) {
                      showToast(
                        t('清理失败：{msg}', { msg: error?.message || String(error) }),
                        'error',
                      );
                    }
                  } finally {
                    if (mountedRef.current) setClearingAsrCache(false);
                  }
                }}
                disabled={clearingAsrCache || clearingAllCache}
                pressedScale={0.96}
                style={[
                  styles.clearCacheBtn,
                  {
                    backgroundColor: palette.fill2,
                    borderColor: palette.hairline,
                    opacity: clearingAsrCache || clearingAllCache ? 0.55 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name="text-box-remove-outline"
                  size={15}
                  color={palette.label}
                />
                <Text style={[styles.clearCacheText, { color: palette.label }]}>
                  {clearingAsrCache
                    ? t('清理中…')
                    : t('清理转写缓存 ({count} 条 · {size})', {
                        count: asrCacheStats.count,
                        size: formatCacheBytes(asrCacheStats.bytes),
                      })}
                </Text>
              </ScalePressable>
            </View>
          </View>
        </Section>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 0 },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 20,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  sectionIcon: {
    width: 20,
    height: 20,
    borderRadius: 7,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionTitle: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  pageSub: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    marginTop: 2,
    marginBottom: 2,
    paddingHorizontal: 4,
  },
  section: { overflow: 'hidden' },
  innerPad: { padding: 16 },
  actionWrap: {
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 16,
    flexDirection: 'row',
    alignItems: 'center',
  },
  rowLabel: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    lineHeight: 19,
    marginBottom: 6,
    fontWeight: '600',
  },
  settingsDivider: { height: StyleSheet.hairlineWidth, marginHorizontal: 14 },
  inlineNote: { marginTop: 8, fontSize: 11, fontFamily: fontFamily.system, lineHeight: 16 },
  cacheHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 8,
    rowGap: 4,
  },
  cacheHeaderLabel: {
    flexShrink: 1,
    minWidth: 0,
  },
  cacheUsageText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    flexShrink: 1,
    minWidth: 0,
  },
  cacheActionRow: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  clearCacheBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 38,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  clearCacheText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
});
