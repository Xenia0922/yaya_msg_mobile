import React, { useCallback, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { GlassToggle } from '../components/GlassToggle';
import { CompositeNavigationProp, useFocusEffect, useNavigation } from '@react-navigation/native';
import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { StackNavigationProp } from '@react-navigation/stack';
import { RootStackParamList, TabParamList } from '../navigation/types';
import { useSettingsStore, useUiStore } from '../store';
import { useMusicPlayerStore } from '../store/musicPlayerStore';
import { saveSettings } from '../services/settings';
import { setPipEnabled } from '../utils/pip';
import { exoClearCache, exoGetCacheStats, exoSetCacheLimitMb } from '../native/RadioExo';
import { clearRoomCache, getRoomCacheStats, pruneRoomCache } from '../services/roomMessageCache';
import { clearFlipCache } from '../services/flipCache';
import { runBatchCheckinAllAccounts } from '../services/autoCheckin';
import { cancelAllLocalReminders } from '../native/LocalReminder';
import { showDialog } from '../components/AppDialog';
import { clearVoiceAsrCache, getVoiceAsrCacheStats } from '../services/voiceAsr';
import { VoiceAsrSettingsSection } from '../components/VoiceAsrSettingsSection';
import ScreenHeader from '../components/ScreenHeader';
import { ScalePressable } from '../components/Motion';
import RuntimeLogViewer from '../components/RuntimeLogViewer';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { fontFamily, usePalette, getPageBackground } from '../theme';
import { useI18n } from '../i18n';
import { formatCacheBytes } from '../utils/format';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented, GlassSegmentedScroll } from '../components/GlassSegmented';
import { orderHomeModules, type HomeModuleKey } from './home/modules';
import { useDockInset } from '../hooks/useDockInset';

type SettingsNavProp = CompositeNavigationProp<
  BottomTabNavigationProp<TabParamList, 'Settings'>,
  StackNavigationProp<RootStackParamList>
>;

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

function ToggleRow({
  title,
  note,
  value,
  onValueChange,
}: {
  title: string;
  note?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const palette = usePalette();
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleInfo}>
        <Text style={[styles.toggleTitle, { color: palette.label }]}>{title}</Text>
        {note ? (
          <Text style={[styles.toggleNote, { color: palette.labelTertiary }]}>{note}</Text>
        ) : null}
      </View>
      <GlassToggle value={value} onValueChange={onValueChange} accessibilityLabel={title} />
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

export default function UsagePreferencesScreen() {
  const navigation = useNavigation<SettingsNavProp>();
  const palette = usePalette();
  const settings = useSettingsStore((state) => state.settings);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const showToast = useUiStore((state) => state.showToast);
  const { t } = useI18n();
  const [logVisible, setLogVisible] = useState(false);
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
  const [batchCheckinBusy, setBatchCheckinBusy] = useState(false);
  const bottomInset = useDockInset(24, false, 'UsagePreferences');

  const refreshCacheStats = useCallback(async () => {
    const [stats, roomStats, asrStats] = await Promise.all([
      Platform.OS === 'android' ? exoGetCacheStats() : Promise.resolve({ usedBytes: 0 }),
      settings.p48Token
        ? getRoomCacheStats(settings.p48Token)
        : Promise.resolve({ totalBytes: 0, roomCount: 0, messageCount: 0 }),
      getVoiceAsrCacheStats().catch(() => ({ count: 0, bytes: 0 })),
    ]);
    setCacheUsedBytes(stats.usedBytes);
    setRoomCacheStats(roomStats);
    setAsrCacheStats(asrStats);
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
    async (
      key: string,
      value: any,
      extra: any = {},
      opts?: { silent?: boolean; silentSuccess?: boolean },
    ): Promise<boolean> => {
      const patch: Record<string, any> = { [key]: value, ...extra };
      const currentSettings = useSettingsStore.getState().settings;
      const previous: Record<string, any> = {};
      for (const k of Object.keys(patch)) previous[k] = (currentSettings as any)[k];
      setSettings(patch);
      try {
        await saveSettings(patch);
        if (!opts?.silent && !opts?.silentSuccess) {
          showToast(t('设置已保存'));
        }
        return true;
      } catch (error: any) {
        setSettings(previous as any);
        if (!opts?.silent) {
          showToast(t('保存失败：{msg}', { msg: error?.message || String(error) }));
        }
        return false;
      }
    },
    [setSettings, showToast, t],
  );

  const handleAsrPluginChanged = useCallback(() => {
    void refreshCacheStats();
  }, [refreshCacheStats]);

  const orderedHomeModules = orderHomeModules(settings.home_modules_order);
  const toggleHomeModule = (key: HomeModuleKey, visible: boolean) => {
    const cur = ((settings.home_modules_hidden || []) as string[]).filter((k) => k !== key);
    update('home_modules_hidden', (visible ? cur : [...cur, key]) as any);
  };
  const moveHomeModule = (key: HomeModuleKey, dir: -1 | 1) => {
    const keys = orderHomeModules(settings.home_modules_order).map((m) => m.key);
    const i = keys.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    update('home_modules_order', keys as any);
  };

  return (
    <>
      <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
        <ScreenHeader title={t('使用偏好')} onBack={() => navigation.goBack()} />
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[styles.content, { paddingBottom: bottomInset }]}
          showsVerticalScrollIndicator={false}
        >
          <Text style={[styles.pageSub, { color: palette.labelSecondary }]}>
            {t('小窗、通知与首页模块')}
          </Text>
          <Section title={t('个性化设置')} icon="tune-variant">
            <ToggleRow
              title={t('切到后台自动弹出系统小窗')}
              note={t('开启后，视频切到后台时自动进入系统小窗')}
              value={Boolean(settings.pip_auto)}
              onValueChange={(v) => {
                setPipEnabled(!!v);
                void update('pip_auto', v);
              }}
            />
            <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
            <ToggleRow
              title={t('底部迷你播放栏')}
              note={t(
                '开启后在非首页页面底部显示悬浮播放条；关闭后可从首页「最近播放」或通知栏控制播放',
              )}
              value={settings.yaya_music_minibar_enabled !== false}
              onValueChange={(v) => {
                if (v) useMusicPlayerStore.getState().restoreMiniBar();
                void update('yaya_music_minibar_enabled', v);
              }}
            />
            <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
            <ToggleRow
              title={t('首页「私信」入口显示未读红点')}
              note={t('关闭后首页不再拉取私信未读数，也不显示红点角标')}
              value={Boolean(settings.yaya_pm_unread_badge)}
              onValueChange={(v) => void update('yaya_pm_unread_badge', v)}
            />
            <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
            <ToggleRow
              title={t('房间列表显示消息时间')}
              note={t('开启后在房间列表行尾展示大、小房间最新一条消息时间')}
              value={settings.yaya_room_list_time !== false}
              onValueChange={(v) => void update('yaya_room_list_time', v)}
            />
            <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
            <ToggleRow
              title={t('房间语音自动连播')}
              note={t('在房间中点击一条语音后，播放完毕自动连播同房间的下一条语音')}
              value={Boolean(settings.yaya_voice_autoplay_next)}
              onValueChange={(v) => void update('yaya_voice_autoplay_next', v)}
            />
            <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
            <ToggleRow
              title={t('翻牌 7 天到期前本地提醒')}
              note={t('开启后将在待回复翻牌到期前 24 小时与 3 小时通过系统通知提醒')}
              value={settings.yaya_flip_deadline_reminder !== false}
              onValueChange={(v) => {
                void update('yaya_flip_deadline_reminder', v);
                if (!v) void cancelAllLocalReminders();
              }}
            />
          </Section>

          <Section title={t('首页模块')} icon="view-dashboard-outline">
            <View style={styles.innerPad}>
              <Text
                style={[
                  styles.inlineNote,
                  { color: palette.labelTertiary, marginTop: 0, marginBottom: 6 },
                ]}
              >
                {t('开关控制显示；↑↓ 调整顺序（立即生效）')}
              </Text>
              {orderedHomeModules.map((def, idx) => {
                const visible = !((settings.home_modules_hidden || []) as string[]).includes(
                  def.key,
                );
                return (
                  <View
                    key={def.key}
                    style={[
                      styles.moduleRow,
                      idx > 0
                        ? {
                            borderTopWidth: StyleSheet.hairlineWidth,
                            borderTopColor: palette.innerStroke,
                          }
                        : null,
                    ]}
                  >
                    <Text style={[styles.moduleName, { color: palette.label }]} numberOfLines={1}>
                      {t(def.titleKey)}
                    </Text>
                    <View style={styles.moduleCtrl}>
                      <ScalePressable
                        onPress={() => moveHomeModule(def.key, -1)}
                        pressedScale={0.9}
                        disabled={idx === 0}
                        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                        accessibilityRole="button"
                        accessibilityLabel={`${t('上移')} ${t(def.titleKey)}`}
                        accessibilityState={{ disabled: idx === 0 }}
                        style={{ opacity: idx === 0 ? 0.25 : 1, padding: 4 }}
                      >
                        <MaterialCommunityIcons
                          name="chevron-up"
                          size={20}
                          color={palette.labelSecondary}
                        />
                      </ScalePressable>
                      <ScalePressable
                        onPress={() => moveHomeModule(def.key, 1)}
                        pressedScale={0.9}
                        disabled={idx === orderedHomeModules.length - 1}
                        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                        accessibilityRole="button"
                        accessibilityLabel={`${t('下移')} ${t(def.titleKey)}`}
                        accessibilityState={{ disabled: idx === orderedHomeModules.length - 1 }}
                        style={{
                          opacity: idx === orderedHomeModules.length - 1 ? 0.25 : 1,
                          padding: 4,
                        }}
                      >
                        <MaterialCommunityIcons
                          name="chevron-down"
                          size={20}
                          color={palette.labelSecondary}
                        />
                      </ScalePressable>
                      <GlassToggle
                        value={visible}
                        onValueChange={(v) => toggleHomeModule(def.key, !!v)}
                        accessibilityLabel={t(def.titleKey)}
                      />
                    </View>
                  </View>
                );
              })}
              <TouchableOpacity
                onPress={() => update('home_modules_order', [] as any)}
                activeOpacity={0.7}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={t('恢复默认顺序')}
                style={styles.resetOrderBtn}
              >
                <Text
                  style={{
                    color: palette.tint,
                    fontSize: 12.5,
                    fontFamily: fontFamily.system,
                    fontWeight: '600',
                  }}
                >
                  {t('恢复默认顺序')}
                </Text>
              </TouchableOpacity>
            </View>
          </Section>

          <Section title={t('自动签到')} icon="calendar-check-outline">
            <ToggleRow
              title={t('自动签到')}
              note={
                settings.yaya_auto_checkin_enabled
                  ? t('上次签到：{date}', {
                      date: settings.yaya_auto_checkin_last_date || t('尚未执行'),
                    })
                  : undefined
              }
              value={Boolean(settings.yaya_auto_checkin_enabled)}
              onValueChange={(v) => void update('yaya_auto_checkin_enabled', v)}
            />
            <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
            <ToggleRow
              title={t('启动时全部已存账号自动签到')}
              value={Boolean(settings.yaya_auto_checkin_all_accounts)}
              onValueChange={(v) => void update('yaya_auto_checkin_all_accounts', v)}
            />
            <View style={styles.checkinActionWrap}>
              <ScalePressable
                onPress={async () => {
                  if (batchCheckinBusy) return;
                  setBatchCheckinBusy(true);
                  try {
                    const summary = await runBatchCheckinAllAccounts();
                    if (!summary.total) {
                      showToast(t('暂无可签到的已登录或已存账号'));
                      return;
                    }
                    const lines = summary.items.map(
                      (item) =>
                        `• ${item.label}: ${
                          item.status === 'success'
                            ? t('签到成功')
                            : item.status === 'already'
                              ? t('今日已签')
                              : item.message
                        }`,
                    );
                    showDialog(
                      t('全号签到结果'),
                      `${t('成功 {s} · 已签 {a} · 失败 {f}', {
                        s: summary.successCount,
                        a: summary.alreadyCount,
                        f: summary.failedCount,
                      })}\n\n${lines.join('\n')}`,
                    );
                  } finally {
                    setBatchCheckinBusy(false);
                  }
                }}
                disabled={batchCheckinBusy}
                pressedScale={0.96}
                style={[
                  styles.clearCacheBtn,
                  {
                    backgroundColor: palette.tintSoft,
                    borderColor: palette.tintBorder,
                    opacity: batchCheckinBusy ? 0.55 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons name="check-all" size={15} color={palette.tint} />
                <Text style={[styles.clearCacheText, { color: palette.tint }]}>
                  {batchCheckinBusy ? t('批量签到中…') : t('立即全部账号签到')}
                </Text>
              </ScalePressable>
            </View>
          </Section>

          <Section title={t('自动转赞评')} icon="star-outline">
            <ToggleRow
              title={t('自动转赞评')}
              note={
                settings.yaya_auto_area48_experience_enabled
                  ? t('上次运行：{date}', {
                      date: settings.yaya_auto_area48_experience_last_date || t('尚未执行'),
                    })
                  : undefined
              }
              value={Boolean(settings.yaya_auto_area48_experience_enabled)}
              onValueChange={(v) => void update('yaya_auto_area48_experience_enabled', v)}
            />
            <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
            <View style={styles.checkinActionWrap}>
              <Text style={[styles.inlineNote, { color: palette.labelTertiary, marginTop: 0 }]}>
                {t('启动时自动为社区最新帖子点赞、评论和分享，每天一次')}
              </Text>
            </View>
          </Section>

          <Section title={t('存储与缓存')} icon="database-outline">
            <View style={[styles.checkinActionWrap, { paddingTop: 14, paddingBottom: 12 }]}>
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
                    await Promise.allSettled(tasks);
                    await refreshCacheStats();
                    showToast(t('已清理全部本地缓存'));
                  } finally {
                    setClearingAllCache(false);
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
                      style={[styles.rowLabel, { color: palette.labelSecondary, marginBottom: 0 }]}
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
                        setTimeout(() => {
                          void refreshCacheStats();
                        }, 450);
                      }}
                    />
                  </View>
                  <Text style={[styles.inlineNote, { color: palette.labelTertiary }]}>
                    {t('听歌时自动边播边缓存，超出上限后自动清理最早缓存')}
                  </Text>
                  <View style={styles.cacheActionRow}>
                    <ScalePressable
                      onPress={async () => {
                        if (clearingCache) return;
                        setClearingCache(true);
                        try {
                          const stats = await exoClearCache();
                          setCacheUsedBytes(stats.usedBytes);
                          showToast(t('已清理音乐缓存'));
                        } finally {
                          setClearingCache(false);
                        }
                      }}
                      disabled={clearingCache}
                      pressedScale={0.96}
                      style={[
                        styles.clearCacheBtn,
                        {
                          backgroundColor: palette.fill2,
                          borderColor: palette.hairline,
                          opacity: clearingCache ? 0.6 : 1,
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
                <Text style={[styles.rowLabel, { color: palette.labelSecondary, marginBottom: 0 }]}>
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
                      await pruneRoomCache(settings.p48Token, v);
                      await refreshCacheStats();
                    }
                  }}
                />
              </View>
              <Text style={[styles.inlineNote, { color: palette.labelTertiary }]}>
                {t('自动缓存已读房间消息与列表预览，冷启动秒开并在超出上限后按 LRU 自动清理')}
              </Text>
              <View style={[styles.cacheActionRow, { gap: 10, flexWrap: 'wrap' }]}>
                <ScalePressable
                  onPress={async () => {
                    if (clearingRoomCache || !settings.p48Token) return;
                    setClearingRoomCache(true);
                    try {
                      await clearRoomCache(settings.p48Token);
                      await refreshCacheStats();
                      showToast(t('已清理房间消息缓存'));
                    } finally {
                      setClearingRoomCache(false);
                    }
                  }}
                  disabled={clearingRoomCache || !settings.p48Token}
                  pressedScale={0.96}
                  style={[
                    styles.clearCacheBtn,
                    {
                      backgroundColor: palette.fill2,
                      borderColor: palette.hairline,
                      opacity: clearingRoomCache || !settings.p48Token ? 0.55 : 1,
                    },
                  ]}
                >
                  <MaterialCommunityIcons
                    name="trash-can-outline"
                    size={15}
                    color={palette.label}
                  />
                  <Text style={[styles.clearCacheText, { color: palette.label }]}>
                    {clearingRoomCache ? t('清理中…') : t('清理房间消息缓存')}
                  </Text>
                </ScalePressable>
                <ScalePressable
                  onPress={async () => {
                    if (clearingFlipCache || !settings.p48Token) return;
                    setClearingFlipCache(true);
                    try {
                      await clearFlipCache(settings.p48Token);
                      showToast(t('已清理翻牌本地快照'));
                    } finally {
                      setClearingFlipCache(false);
                    }
                  }}
                  disabled={clearingFlipCache || !settings.p48Token}
                  pressedScale={0.96}
                  style={[
                    styles.clearCacheBtn,
                    {
                      backgroundColor: palette.fill2,
                      borderColor: palette.hairline,
                      opacity: clearingFlipCache || !settings.p48Token ? 0.55 : 1,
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
                    if (clearingAsrCache) return;
                    setClearingAsrCache(true);
                    try {
                      await clearVoiceAsrCache();
                      await refreshCacheStats();
                      showToast(t('已清理语音转文字缓存'));
                    } finally {
                      setClearingAsrCache(false);
                    }
                  }}
                  disabled={clearingAsrCache}
                  pressedScale={0.96}
                  style={[
                    styles.clearCacheBtn,
                    {
                      backgroundColor: palette.fill2,
                      borderColor: palette.hairline,
                      opacity: clearingAsrCache ? 0.55 : 1,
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

          <VoiceAsrSettingsSection
            onUpdateSetting={update}
            onPluginChanged={handleAsrPluginChanged}
          />
        </ScrollView>
      </View>
      <RuntimeLogViewer visible={logVisible} onClose={() => setLogVisible(false)} />
    </>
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
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  toggleInfo: {
    flex: 1,
    minWidth: 0,
  },
  toggleTitle: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 20,
  },
  toggleNote: {
    marginTop: 3,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  resetOrderBtn: {
    marginTop: 8,
    alignSelf: 'flex-start',
    paddingVertical: 8,
    paddingHorizontal: 2,
  },
  checkinActionWrap: {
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

  moduleRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10 },
  moduleName: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  moduleCtrl: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  cacheHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cacheUsageText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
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
