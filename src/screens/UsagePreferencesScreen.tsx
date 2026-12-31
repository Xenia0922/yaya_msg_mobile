import React, { useCallback, useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { GlassToggle } from '../components/GlassToggle';
import { GlassSegmented } from '../components/GlassSegmented';
import { useNavigation } from '@react-navigation/native';
import { StackNavigationProp } from '@react-navigation/stack';
import { RootStackParamList } from '../navigation/types';
import { useSettingsStore, useUiStore } from '../store';
import { useMusicPlayerStore } from '../store/musicPlayerStore';
import {
  normalizeMediaDefaultScope,
  normalizeStartupTab,
  saveSettings,
} from '../services/settings';
import { setPipEnabled } from '../utils/pip';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { ScalePressable } from '../components/Motion';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { fontFamily, usePalette, getPageBackground } from '../theme';
import { useI18n } from '../i18n';
import { GlassSurface } from '../components/GlassSurface';
import { HOME_MODULE_KEYS, orderHomeModules, type HomeModuleKey } from './home/modules';
import { useDockInset } from '../hooks/useDockInset';
import { hapticSelection } from '../utils/haptics';

type NavProp = StackNavigationProp<RootStackParamList, 'UsagePreferences'>;

const HOME_MODULE_ICONS: Record<HomeModuleKey, string> = {
  live: 'broadcast',
  performances: 'calendar-star',
  quick: 'view-grid-outline',
  resume: 'history',
  tools: 'wrench-outline',
};

function Section({
  title,
  icon,
  first = false,
  children,
}: {
  title: string;
  icon?: string;
  first?: boolean;
  children: React.ReactNode;
}) {
  const palette = usePalette();
  return (
    <View>
      {title ? (
        <View style={[styles.sectionTitleRow, first && styles.sectionTitleRowFirst]}>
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
  icon,
  title,
  note,
  value,
  onValueChange,
}: {
  icon: string;
  title: string;
  note?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const palette = usePalette();
  return (
    <View style={styles.toggleRow}>
      <View style={[styles.rowIcon, { backgroundColor: palette.tintSoft }]}>
        <MaterialCommunityIcons name={icon} size={16} color={palette.tint} />
      </View>
      <View style={styles.toggleInfo}>
        <Text style={[styles.toggleTitle, { color: palette.label }]}>{title}</Text>
        {note ? (
          <Text style={[styles.toggleNote, { color: palette.labelSecondary }]}>{note}</Text>
        ) : null}
      </View>
      <GlassToggle value={value} onValueChange={onValueChange} accessibilityLabel={title} />
    </View>
  );
}

export default function UsagePreferencesScreen() {
  const navigation = useNavigation<NavProp>();
  const palette = usePalette();
  const settings = useSettingsStore((state) => state.settings);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const showToast = useUiStore((state) => state.showToast);
  const { t } = useI18n();
  const bottomInset = useDockInset(24, false, 'UsagePreferences');
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);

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

  const startupTab = normalizeStartupTab(settings.yaya_startup_tab);
  const mediaDefaultScope = normalizeMediaDefaultScope(settings.yaya_media_default_scope);

  const startupTabOptions = useMemo(
    () => [
      { key: 'Home', label: t('主页') },
      { key: 'Media', label: t('直播') },
      { key: 'Rooms', label: t('房间') },
    ],
    [t],
  );
  const mediaScopeOptions = useMemo(
    () => [
      { key: 'followed', label: t('优先关注') },
      { key: 'all', label: t('全部成员') },
      { key: 'remember', label: t('记住上次') },
    ],
    [t],
  );

  const orderedHomeModules = orderHomeModules(settings.home_modules_order);
  const isHomeModulesCustomized = useMemo(() => {
    const hidden = (settings.home_modules_hidden || []) as string[];
    if (hidden.length > 0) return true;
    const keys = orderedHomeModules.map((m) => m.key);
    return keys.some((k, idx) => k !== HOME_MODULE_KEYS[idx]);
  }, [orderedHomeModules, settings.home_modules_hidden]);
  const toggleHomeModule = (key: HomeModuleKey, visible: boolean) => {
    const cur = ((settings.home_modules_hidden || []) as string[]).filter((k) => k !== key);
    void update(
      'home_modules_hidden',
      (visible ? cur : [...cur, key]) as any,
      {},
      {
        silentSuccess: true,
      },
    );
  };
  const moveHomeModule = (key: HomeModuleKey, dir: -1 | 1) => {
    const keys = orderHomeModules(settings.home_modules_order).map((m) => m.key);
    const i = keys.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    void update('home_modules_order', keys as any, {}, { silentSuccess: true });
  };

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader floating title={t('界面与播放偏好')} onBack={() => navigation.goBack()} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.content,
          { paddingTop: headerOffset, paddingBottom: bottomInset },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.pageSub, { color: palette.labelSecondary }]}>
          {t('启动页、默认分组、小窗与首页模块')}
        </Text>
        <Section title={t('启动与默认页')} icon="compass-outline" first>
          <View style={styles.segmentBlock}>
            <View style={styles.segmentHeader}>
              <View style={[styles.rowIcon, { backgroundColor: palette.tintSoft }]}>
                <MaterialCommunityIcons name="home-outline" size={16} color={palette.tint} />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={[styles.toggleTitle, { color: palette.label }]}>
                  {t('默认启动页')}
                </Text>
                <Text style={[styles.toggleNote, { color: palette.labelSecondary }]}>
                  {t('下次打开应用时默认进入的标签页')}
                </Text>
              </View>
            </View>
            <View style={styles.segmentWrap}>
              <GlassSegmented
                options={startupTabOptions}
                value={startupTab}
                onChange={(next) => {
                  const normalized = normalizeStartupTab(next);
                  if (normalized === startupTab) return;
                  hapticSelection();
                  void update('yaya_startup_tab', normalized, {}, { silentSuccess: true });
                }}
                height={36}
                labelFontSize={12.5}
              />
            </View>
          </View>
          <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
          <View style={styles.segmentBlock}>
            <View style={styles.segmentHeader}>
              <View style={[styles.rowIcon, { backgroundColor: palette.tintSoft }]}>
                <MaterialCommunityIcons name="video-outline" size={16} color={palette.tint} />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={[styles.toggleTitle, { color: palette.label }]}>
                  {t('直播与录播默认分组')}
                </Text>
                <Text style={[styles.toggleNote, { color: palette.labelSecondary }]}>
                  {t('未登录、暂无关注或关注成员未开播时自动回退全部')}
                </Text>
              </View>
            </View>
            <View style={styles.segmentWrap}>
              <GlassSegmented
                options={mediaScopeOptions}
                value={mediaDefaultScope}
                onChange={(next) => {
                  const normalized = normalizeMediaDefaultScope(next);
                  if (normalized === mediaDefaultScope) return;
                  hapticSelection();
                  void update('yaya_media_default_scope', normalized, {}, { silentSuccess: true });
                }}
                height={36}
                labelFontSize={12.5}
              />
            </View>
          </View>
        </Section>

        <Section title={t('播放体验')} icon="play-circle-outline">
          <ToggleRow
            icon="picture-in-picture-bottom-right-outline"
            title={t('切到后台自动弹出系统小窗')}
            note={t('开启后，视频切到后台时自动进入系统小窗')}
            value={Boolean(settings.pip_auto)}
            onValueChange={(v) => {
              setPipEnabled(!!v);
              void update('pip_auto', v, {}, { silentSuccess: true });
            }}
          />
          <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
          <ToggleRow
            icon="music-box-outline"
            title={t('底部迷你播放栏')}
            note={t(
              '开启后在非首页页面底部显示悬浮播放条；关闭后可从首页「最近播放」或通知栏控制播放',
            )}
            value={settings.yaya_music_minibar_enabled !== false}
            onValueChange={(v) => {
              if (v) useMusicPlayerStore.getState().restoreMiniBar();
              void update('yaya_music_minibar_enabled', v, {}, { silentSuccess: true });
            }}
          />
          <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
          <ToggleRow
            icon="playlist-play"
            title={t('房间语音自动连播')}
            note={t('在房间中点击一条语音后，播放完毕自动连播同房间的下一条语音')}
            value={Boolean(settings.yaya_voice_autoplay_next)}
            onValueChange={(v) =>
              void update('yaya_voice_autoplay_next', v, {}, { silentSuccess: true })
            }
          />
        </Section>

        <Section title={t('消息与列表')} icon="message-badge-outline">
          <ToggleRow
            icon="email-outline"
            title={t('顶栏私信图标显示未读红点')}
            note={t('关闭后首页不再拉取私信未读数，也不显示红点角标')}
            value={settings.yaya_pm_unread_badge !== false}
            onValueChange={(v) =>
              void update('yaya_pm_unread_badge', v, {}, { silentSuccess: true })
            }
          />
          <View style={[styles.settingsDivider, { backgroundColor: palette.innerStroke }]} />
          <ToggleRow
            icon="clock-outline"
            title={t('房间列表显示消息时间')}
            note={t('开启后在房间列表行尾展示大、小房间最新一条消息时间')}
            value={settings.yaya_room_list_time !== false}
            onValueChange={(v) =>
              void update('yaya_room_list_time', v, {}, { silentSuccess: true })
            }
          />
        </Section>

        <Section title={t('首页模块')} icon="view-dashboard-outline">
          <View style={styles.innerPad}>
            <View style={styles.moduleHeaderRow}>
              <Text style={[styles.inlineNote, { color: palette.labelSecondary }]}>
                {t('开关控制显示；↑↓ 调整顺序（立即生效）')}
              </Text>
              <ScalePressable
                pressedScale={0.95}
                disabled={!isHomeModulesCustomized}
                onPress={() => {
                  hapticSelection();
                  void update(
                    'home_modules_order',
                    [] as any,
                    { home_modules_hidden: [] as any },
                    { silentSuccess: true },
                  ).then((ok) => {
                    if (ok) showToast(t('已恢复默认首页模块与显示状态'));
                  });
                }}
                activeOpacity={0.7}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={t('恢复默认顺序')}
                accessibilityState={{ disabled: !isHomeModulesCustomized }}
                style={[
                  styles.resetOrderChip,
                  {
                    backgroundColor: isHomeModulesCustomized ? palette.tintSoft : palette.fill3,
                    opacity: isHomeModulesCustomized ? 1 : 0.45,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.resetOrderChipText,
                    {
                      color: isHomeModulesCustomized ? palette.tint : palette.labelTertiary,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {t('恢复默认顺序')}
                </Text>
              </ScalePressable>
            </View>
            {orderedHomeModules.map((def, idx) => {
              const visible = !((settings.home_modules_hidden || []) as string[]).includes(def.key);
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
                  <View
                    style={[
                      styles.rowIcon,
                      {
                        backgroundColor: visible ? palette.tintSoft : palette.fill3,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name={HOME_MODULE_ICONS[def.key]}
                      size={16}
                      color={visible ? palette.tint : palette.labelTertiary}
                    />
                  </View>
                  <Text
                    style={[
                      styles.moduleName,
                      { color: visible ? palette.label : palette.labelTertiary },
                    ]}
                    numberOfLines={1}
                  >
                    {t(def.titleKey)}
                  </Text>
                  <View style={styles.moduleCtrl}>
                    <ScalePressable
                      onPress={() => {
                        hapticSelection();
                        moveHomeModule(def.key, -1);
                      }}
                      pressedScale={0.9}
                      disabled={idx === 0}
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('上移')} ${t(def.titleKey)}`}
                      accessibilityState={{ disabled: idx === 0 }}
                      style={[
                        styles.orderArrowBtn,
                        { backgroundColor: palette.fill3, opacity: idx === 0 ? 0.25 : 1 },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name="chevron-up"
                        size={18}
                        color={palette.labelSecondary}
                      />
                    </ScalePressable>
                    <ScalePressable
                      onPress={() => {
                        hapticSelection();
                        moveHomeModule(def.key, 1);
                      }}
                      pressedScale={0.9}
                      disabled={idx === orderedHomeModules.length - 1}
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('下移')} ${t(def.titleKey)}`}
                      accessibilityState={{ disabled: idx === orderedHomeModules.length - 1 }}
                      style={[
                        styles.orderArrowBtn,
                        {
                          backgroundColor: palette.fill3,
                          opacity: idx === orderedHomeModules.length - 1 ? 0.25 : 1,
                        },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name="chevron-down"
                        size={18}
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
  sectionTitleRowFirst: {
    marginTop: 12,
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
  innerPad: { paddingHorizontal: 16, paddingVertical: 14 },
  rowIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  segmentBlock: {
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  segmentHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  segmentWrap: {
    marginTop: 12,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 13,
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
    marginTop: 2,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  settingsDivider: { height: StyleSheet.hairlineWidth, marginHorizontal: 14 },
  moduleHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 6,
  },
  inlineNote: {
    flex: 1,
    minWidth: 0,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  resetOrderChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  resetOrderChipText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  moduleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  moduleName: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  moduleCtrl: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  orderArrowBtn: {
    width: 28,
    height: 28,
    borderRadius: 9,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
