import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { showDialog } from '../components/AppDialog';
import { LinearGradient } from 'expo-linear-gradient';
import { toMs } from '../utils/format';
import { runWhenIdle } from '../utils/idle';
import {
  AppState,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  CompositeNavigationProp,
  useFocusEffect,
  useNavigation,
  useScrollToTop,
} from '@react-navigation/native';
import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { StackNavigationProp } from '@react-navigation/stack';
import * as ImagePicker from 'expo-image-picker';
import { NetworkImage } from '../components/NetworkImage';
import { AVATAR_THUMB_WIDTH } from '../utils/imageThumb';
import { RootStackParamList, TabParamList } from '../navigation/types';
import { useSettingsStore, useUiStore, useMemberStore, useUpdateStore } from '../store';
import {
  normalizeMediaDefaultScope,
  normalizeStartupTab,
  saveSettings,
} from '../services/settings';
import { FloatingTabHeader, getTabScrollHeaderOffset } from '../components/FloatingTabHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { usePocketAccountSummary } from '../hooks/usePocketAccountSummary';
import { ScalePressable } from '../components/Motion';
import UpdateInstaller from '../components/UpdateInstaller';
import { AppleBottomSheet } from '../components/AppleSheet';
import { StarredMessagesModal } from '../components/StarredMessagesModal';
import { BackupRestoreModal } from '../components/BackupRestoreModal';
import { RoomGroupsModal } from '../components/RoomGroupsModal';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { APP_VERSION } from '../constants';
import { IS_PLUS_BUILD } from '../constants/channel';
import { isApkUpdaterAvailable } from '../native/ApkUpdater';
import { getMemberDataMeta, MemberDataMeta, updateMemberData } from '../services/memberData';
import { fontFamily, usePalette, getPageBackground } from '../theme';
import { useI18n, LANGUAGE_OPTIONS, normalizeLanguageSetting } from '../i18n';
import { GlassSurface } from '../components/GlassSurface';
import { GlassToggle } from '../components/GlassToggle';
import { SquircleView } from '../components/SquircleView';
import { GlassSegmented, GlassSegmentedScroll } from '../components/GlassSegmented';
import {
  deleteCustomBackgroundFiles,
  saveCustomBackgroundFromUri,
} from '../services/customBackground';
import { ListBottomSpacer } from '../components/ListBottomSpacer';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { MAX_CUSTOM_APP_NAME_LENGTH, sanitizeCustomAppName } from '../utils/appBrand';
import { formatAsrModelShortLabel } from '../utils/asrRules';
import {
  getPushStatus,
  isPushNotifyAvailable,
  onPushStatus,
  type PushRuntimeStatus,
} from '../native/PushNotify';
import { resolveWatchedPushRooms } from '../services/realtimePush';
import { useRoomGroupsStore } from '../services/roomGroups';
import { logoutPocketAccount } from '../services/sessionReset';
import { runManualUpdateCheck } from '../utils/appUpdateAction';
import { hapticSelection, hapticSuccess } from '../utils/haptics';

type SettingsNavProp = CompositeNavigationProp<
  BottomTabNavigationProp<TabParamList, 'Settings'>,
  StackNavigationProp<RootStackParamList>
>;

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

function Row({
  icon,
  title,
  subtitle,
  value,
  badge,
  onPress,
  danger,
  withChevron = true,
  wrapValue = false,
}: {
  icon: string;
  title: string;
  subtitle?: string;
  value?: string;
  badge?: string;
  onPress?: () => void;
  danger?: boolean;
  withChevron?: boolean;

  wrapValue?: boolean;
}) {
  const palette = usePalette();
  return (
    <ScalePressable
      style={styles.row}
      onPress={onPress}
      pressedScale={0.98}
      activeOpacity={0.9}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !onPress }}
    >
      <View
        style={[
          styles.rowIcon,
          { backgroundColor: danger ? palette.dangerSoft : palette.tintSoft },
        ]}
      >
        <MaterialCommunityIcons
          name={icon}
          color={danger ? palette.danger : palette.tint}
          size={16}
        />
      </View>
      {subtitle ? (
        <View style={styles.rowTextCol}>
          <Text
            style={[styles.rowTitleLine, { color: danger ? palette.danger : palette.label }]}
            numberOfLines={1}
          >
            {title}
          </Text>
          <Text style={[styles.rowSubtitle, { color: palette.labelSecondary }]} numberOfLines={2}>
            {subtitle}
          </Text>
        </View>
      ) : (
        <Text
          style={[styles.rowTitle, { color: danger ? palette.danger : palette.label }]}
          numberOfLines={1}
        >
          {title}
        </Text>
      )}
      {badge ? (
        <View style={[styles.rowBadgePill, { backgroundColor: palette.dangerSoft }]}>
          <View style={[styles.rowBadgeDot, { backgroundColor: palette.danger }]} />
          <Text style={[styles.rowBadgeText, { color: palette.danger }]} numberOfLines={1}>
            {badge}
          </Text>
        </View>
      ) : value ? (
        wrapValue ? (
          <Text style={[styles.rowValue, styles.rowValueWrap, { color: palette.labelSecondary }]}>
            {value}
          </Text>
        ) : (
          <Text style={[styles.rowValue, { color: palette.labelSecondary }]} numberOfLines={1}>
            {value}
          </Text>
        )
      ) : null}
      {withChevron ? (
        <MaterialCommunityIcons name="chevron-right" color={palette.labelTertiary} size={20} />
      ) : null}
    </ScalePressable>
  );
}

function ChipRow<T>({
  options,
  value,
  onChange,
}: {
  options: { label: string; value: T }[];
  value: T;
  onChange: (value: T) => void;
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

function formatTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(toMs(ts));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function SettingsScreen() {
  const navigation = useNavigation<SettingsNavProp>();
  const scrollRef = useRef<ScrollView>(null);
  useScrollToTop(scrollRef);
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const headerOffset = getTabScrollHeaderOffset(insets.top);
  const settings = useSettingsStore((state) => state.settings);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const showToast = useUiStore((state) => state.showToast);
  const members = useMemberStore((state) => state.members);
  const memberCount = members.length;
  const roomGroups = useRoomGroupsStore((state) => state.groups);
  const { t } = useI18n();
  const hasUpdate = useUpdateStore((s) => s.hasUpdate);
  const latestVersion = useUpdateStore((s) => s.latestVersion);
  const latestUrl = useUpdateStore((s) => s.latestUrl);
  const releaseNotes = useUpdateStore((s) => s.releaseNotes);
  const updateCheckStatus = useUpdateStore((s) => s.checkStatus);
  const showUpdateBadge = hasUpdate && !IS_PLUS_BUILD;
  const displayLatestVersion = latestVersion
    ? latestVersion.startsWith('v') || latestVersion.startsWith('V')
      ? `v${latestVersion.slice(1)}`
      : `v${latestVersion}`
    : '';
  const [updateVisible, setUpdateVisible] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [meta, setMeta] = useState<MemberDataMeta | null>(null);
  const [memberSyncing, setMemberSyncing] = useState(false);
  const account = usePocketAccountSummary(settings.p48Token);
  const [langVisible, setLangVisible] = useState(false);
  const [appNameVisible, setAppNameVisible] = useState(false);
  const [appNameDraft, setAppNameDraft] = useState('');
  const appNameKbHeight = useKeyboardHeight(appNameVisible);
  const [starredVisible, setStarredVisible] = useState(false);
  const [backupVisible, setBackupVisible] = useState(false);
  const [groupsVisible, setGroupsVisible] = useState(false);
  const [pushStatus, setPushStatus] = useState<PushRuntimeStatus | null>(null);

  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  const refreshNotifyStatus = useCallback(async () => {
    if (Platform.OS !== 'android' || !isPushNotifyAvailable) return;
    const nextPush = await getPushStatus();
    if (!mountedRef.current) return;
    if (nextPush) setPushStatus(nextPush);
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshNotifyStatus();
    });
    const statusSub = isPushNotifyAvailable
      ? onPushStatus((nextStatus) => {
          if (mountedRef.current) setPushStatus(nextStatus);
        })
      : () => {};
    return () => {
      appSub.remove();
      statusSub();
    };
  }, [refreshNotifyStatus]);

  useEffect(() => {
    getMemberDataMeta()
      .then(setMeta)
      .catch(() => {});
  }, []);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const interaction = runWhenIdle(() => {
        if (cancelled) return;
        void useRoomGroupsStore.getState().hydrate();
        void refreshNotifyStatus();
        if (IS_PLUS_BUILD) return;
        timer = setTimeout(() => {
          if (cancelled) return;
          const st = useUpdateStore.getState();
          if (st.checkStatus === 'idle' || st.checkStatus === 'error') {
            void st.checkUpdate().catch(() => {});
          }
        }, 260);
      });
      return () => {
        cancelled = true;
        interaction.cancel();
        if (timer) clearTimeout(timer);
      };
    }, [refreshNotifyStatus]),
  );

  const manualSyncMembers = useCallback(async () => {
    if (memberSyncing || !mountedRef.current) return;
    setMemberSyncing(true);
    try {
      const res = await updateMemberData();
      if (!mountedRef.current) return;
      const fresh = await getMemberDataMeta();
      if (!mountedRef.current) return;
      setMeta(fresh);
      hapticSuccess();
      showToast(
        res?.detail ? t('更新成功：{detail}', { detail: res.detail }) : t('成员数据已更新'),
      );
    } catch (e: any) {
      if (!mountedRef.current) return;
      showToast(t('更新失败：{msg}（已保留本地数据）', { msg: e?.message || String(e) }));
    } finally {
      if (mountedRef.current) setMemberSyncing(false);
    }
  }, [memberSyncing, t, showToast]);

  const backgroundValue = settings.customBackgroundFile?.trim() || '';
  const backgroundInfo = (() => {
    if (!backgroundValue) return t('未设置');
    if (backgroundValue.startsWith('file://')) return t('已设置');
    if (backgroundValue.startsWith('data:'))
      return t('本地图片已保存，约 {size}KB', { size: Math.round(backgroundValue.length / 1024) });
    return backgroundValue.length > 60 ? `${backgroundValue.slice(0, 60)}...` : backgroundValue;
  })();

  const THEME_OPTIONS = [
    { label: t('跟随系统'), value: 'system' },
    { label: t('浅色'), value: 'light' },
    { label: t('深色'), value: 'dark' },
  ];

  const update = useCallback(
    async (key: string, value: any, extra: any = {}) => {
      const patch: Record<string, any> = { [key]: value, ...extra };
      const currentSettings = useSettingsStore.getState().settings as Record<string, any>;
      const previous: Record<string, any> = {};
      for (const k of Object.keys(patch)) previous[k] = currentSettings[k];
      setSettings(patch);
      try {
        await saveSettings(patch);
        hapticSuccess();
        showToast(t('设置已保存'));
      } catch (error: any) {
        const latest = useSettingsStore.getState().settings as Record<string, any>;
        const rollback: Record<string, any> = {};
        for (const k of Object.keys(patch)) {
          if (latest[k] === patch[k]) {
            rollback[k] = previous[k];
          }
        }
        if (Object.keys(rollback).length > 0) {
          setSettings(rollback as any);
        }
        showToast(t('保存失败：{msg}', { msg: error?.message || String(error) }));
      }
    },
    [setSettings, showToast, t],
  );

  const customAppName = sanitizeCustomAppName(settings.customAppName);
  const handleLogout = useCallback(() => {
    showDialog(
      t('退出当前账号'),
      t('将清除当前登录凭据并断开实时推送与云信连接，已保存的快速切号记录会保留。确定退出？'),
      [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('退出登录'),
          style: 'destructive',
          onPress: async () => {
            await logoutPocketAccount('退出登录');
            showToast(t('已退出当前账号'));
          },
        },
      ],
    );
  }, [showToast, t]);
  const submitAppName = (raw: string) => {
    const next = sanitizeCustomAppName(raw);
    setAppNameVisible(false);
    void update('customAppName', next);
  };

  const handleCheckUpdate = useCallback(() => {
    if (checkingUpdate || !mountedRef.current) return;
    setCheckingUpdate(true);
    void runManualUpdateCheck({
      onOpenInstaller: () => {
        if (mountedRef.current) setUpdateVisible(true);
      },
      onAlreadyLatest: () => {
        if (mountedRef.current) showToast(t('已是最新版本'));
      },
      onError: () => {
        if (mountedRef.current) showToast(t('检查更新失败，请稍后重试'));
      },
    }).finally(() => {
      if (mountedRef.current) setCheckingUpdate(false);
    });
  }, [checkingUpdate, showToast, t]);

  const pickBg = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        showDialog(t('需要相册权限'));
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        quality: 0.85,
      } as any);
      if (result.canceled) return;
      const asset = result.assets?.[0];
      if (!asset?.uri) {
        showDialog(t('未获取到图片数据'));
        return;
      }

      const savedUri = await saveCustomBackgroundFromUri(asset.uri, asset.mimeType || undefined);
      await update('customBackgroundFile', savedUri, {
        customBackgroundUpdatedAt: Date.now(),
      });
    } catch (error: any) {
      showDialog(t('背景图失败'), error?.message || String(error));
    }
  };

  const languageLabel = (() => {
    const cur = normalizeLanguageSetting(settings.language);
    const item = LANGUAGE_OPTIONS.find((o) => o.value === cur);
    return item ? (cur === 'system' ? t(item.label) : item.label) : t('跟随系统');
  })();

  const realtimePushRoomCount = useMemo(
    () =>
      resolveWatchedPushRooms(
        members,
        roomGroups,
        settings.yaya_realtime_push_room_ids,
        settings.yaya_realtime_push_group_ids,
        settings.yaya_realtime_push_room_scopes,
      ).length,
    [
      members,
      roomGroups,
      settings.yaya_realtime_push_group_ids,
      settings.yaya_realtime_push_room_ids,
      settings.yaya_realtime_push_room_scopes,
    ],
  );

  const flipNotifyEnabled = settings.yaya_realtime_push_flip !== false;
  const pmNotifyEnabled = settings.yaya_realtime_push_pm !== false;
  const liveNotifyEnabled = Boolean(settings.yaya_realtime_push_live);
  const roomNotifyEnabled = Boolean(settings.yaya_realtime_push_room);
  const hasAnyRealtimeFeature =
    flipNotifyEnabled || pmNotifyEnabled || liveNotifyEnabled || roomNotifyEnabled;
  const enabledFeatureSummary = [
    pmNotifyEnabled ? t('私信') : '',
    flipNotifyEnabled ? t('翻牌') : '',
    liveNotifyEnabled ? t('直播') : '',
    roomNotifyEnabled
      ? t('{count} 房', {
          count: pushStatus?.watchedRoomCount ?? realtimePushRoomCount,
        })
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const realtimePushSubtitle = !String(settings.p48Token || '').trim()
    ? t('请先登录口袋48账号')
    : settings.yaya_realtime_push_enabled
      ? !hasAnyRealtimeFeature
        ? t('已开启但未勾选提醒项')
        : pushStatus?.running
          ? t('运行中 · {summary}', { summary: enabledFeatureSummary })
          : t('已开启 · {summary}', { summary: enabledFeatureSummary })
      : Platform.OS === 'android'
        ? t('推送提醒 · 后台防杀 · 隐藏后台卡片')
        : t('私信、翻牌与成员发言后台提醒');

  const autoCheckinOn = Boolean(settings.yaya_auto_checkin_enabled);
  const autoArea48On = Boolean(settings.yaya_auto_area48_experience_enabled);
  const autoTasksSubtitle =
    autoCheckinOn && autoArea48On
      ? t('签到已开 · 赞评已开')
      : autoCheckinOn
        ? t('签到已开 · 赞评已关')
        : autoArea48On
          ? t('签到已关 · 赞评已开')
          : t('每日自动签到与社区经验');

  const usagePrefsSubtitle = useMemo(() => {
    const startTab = normalizeStartupTab(settings.yaya_startup_tab);
    const startLabel =
      startTab === 'Media' ? t('直播') : startTab === 'Rooms' ? t('房间') : t('主页');
    const scope = normalizeMediaDefaultScope(settings.yaya_media_default_scope);
    const scopeLabel =
      scope === 'all' ? t('全部成员') : scope === 'remember' ? t('记住上次') : t('优先关注');
    const parts = [startLabel, scopeLabel];
    if (settings.pip_auto) parts.push(t('小窗已开'));
    return parts.join(' · ');
  }, [settings.pip_auto, settings.yaya_media_default_scope, settings.yaya_startup_tab, t]);

  const asrSubtitle = (() => {
    if (settings.yaya_asr_mode === 'local') {
      const modelShort = formatAsrModelShortLabel(settings.yaya_asr_local_model);
      return modelShort ? t('离线模型 · {model}', { model: modelShort }) : t('离线模型');
    }
    if (settings.yaya_asr_mode === 'cloud') {
      const provider =
        settings.yaya_asr_cloud_provider === 'groq'
          ? 'Groq'
          : settings.yaya_asr_cloud_provider === 'custom'
            ? t('自定义')
            : t('硅基流动');
      const hasKey = Boolean(String(settings.yaya_asr_cloud_api_key || '').trim());
      return hasKey ? t('云端转写 · {provider}', { provider }) : t('云端转写 · 未配置');
    }
    return t('未配置');
  })();

  const headerLeft = useMemo(
    () => (
      <Text style={[styles.headerTitle, { color: palette.label }]} numberOfLines={1}>
        {t('设置')}
      </Text>
    ),
    [palette.label, t],
  );

  return (
    <>
      <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
        <FloatingTabHeader left={headerLeft} />
        <ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={[styles.content, { paddingTop: headerOffset }]}
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          showsVerticalScrollIndicator={false}
        >
          {showUpdateBadge ? (
            <GlassSurface
              radius={22}
              role="card"
              frostedOnly
              style={[styles.updateBannerCard, { borderColor: palette.tintSoft }]}
            >
              <ScalePressable
                style={styles.updateBannerTap}
                pressedScale={0.98}
                activeOpacity={0.9}
                onPress={() => {
                  if (isApkUpdaterAvailable) {
                    setUpdateVisible(true);
                  } else if (latestUrl) {
                    Linking.openURL(latestUrl).catch(() => {});
                  } else {
                    navigation.navigate('AboutScreen' as never);
                  }
                }}
                accessibilityRole="button"
                accessibilityLabel={
                  latestVersion ? t('发现新版本 {v}', { v: latestVersion }) : t('有新版本')
                }
              >
                <LinearGradient
                  colors={[palette.tintSoft, 'transparent']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={StyleSheet.absoluteFillObject}
                  pointerEvents="none"
                />
                <View style={[styles.updateBannerIcon, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons
                    name="cellphone-arrow-down"
                    size={20}
                    color={palette.tint}
                  />
                  <View
                    style={[
                      styles.updateBannerDot,
                      {
                        backgroundColor: palette.danger,
                        borderColor: palette.name === 'dark' ? '#1E1E24' : '#FFFFFF',
                      },
                    ]}
                  />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text
                    style={[styles.updateBannerTitle, { color: palette.label }]}
                    numberOfLines={1}
                  >
                    {latestVersion ? t('发现新版本 {v}', { v: latestVersion }) : t('有新版本')}
                  </Text>
                  <Text
                    style={[styles.updateBannerSub, { color: palette.labelSecondary }]}
                    numberOfLines={1}
                  >
                    {t('当前为 v{v}，点击即可自动下载并安装', { v: APP_VERSION })}
                  </Text>
                </View>
                <View style={[styles.updateBannerPill, { backgroundColor: palette.tint }]}>
                  <Text
                    style={[styles.updateBannerPillText, { color: palette.onTint }]}
                    numberOfLines={1}
                  >
                    {t('立即更新')}
                  </Text>
                </View>
              </ScalePressable>
            </GlassSurface>
          ) : null}

          <Section title={t('账号与成长')} icon="account-circle-outline" first={!showUpdateBadge}>
            <ScalePressable
              style={styles.accountCard}
              pressedScale={0.985}
              activeOpacity={0.9}
              onPress={() => navigation.navigate('LoginScreen')}
              accessibilityRole="button"
              accessibilityLabel={t('账号与成长')}
            >
              <LinearGradient
                colors={[palette.tintSoft, 'transparent']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={StyleSheet.absoluteFillObject}
                pointerEvents="none"
              />
              <SquircleView
                radius={16}
                style={[
                  styles.accountAvatar,
                  { backgroundColor: palette.tintSoft, borderColor: palette.tint },
                ]}
              >
                {account?.avatar ? (
                  <NetworkImage
                    source={{ uri: account.avatar }}
                    style={styles.accountAvatarImg}
                    thumbnail={AVATAR_THUMB_WIDTH}
                    fallback={false}
                  />
                ) : (
                  <MaterialCommunityIcons name="account" size={24} color={palette.tint} />
                )}
              </SquircleView>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.accountName, { color: palette.label }]} numberOfLines={1}>
                  {account?.name || (settings.p48Token ? t('口袋48 账号') : t('点击登录'))}
                </Text>
                <Text
                  style={[styles.accountSub, { color: palette.labelSecondary }]}
                  numberOfLines={1}
                >
                  {settings.p48Token ? t('点击管理账号') : t('点击登录 / 注册')}
                </Text>
              </View>
              <View style={[styles.accountStatus, { backgroundColor: palette.tintSoft }]}>
                <Text
                  style={[styles.accountStatusText, { color: palette.tint }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit={Platform.OS === 'ios'}
                  minimumFontScale={0.8}
                  maxFontSizeMultiplier={1.15}
                >
                  {settings.p48Token ? t('已登录') : t('未登录')}
                </Text>
              </View>
              <MaterialCommunityIcons
                name="chevron-right"
                size={20}
                color={palette.labelTertiary}
              />
            </ScalePressable>
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="chart-donut"
              title={t('成长与资产中心')}
              subtitle={t('等级 · 流水 · 徽章 · 隐私')}
              onPress={() => navigation.navigate('AccountCenterScreen')}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="account-heart-outline"
              title={t('关注与粉丝')}
              subtitle={t('成员与聚聚 · 关注 · 回关 · 互关')}
              onPress={() => navigation.navigate('SocialRelationsScreen')}
            />
            {settings.p48Token ? (
              <>
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
                <Row
                  icon="logout"
                  title={t('退出当前账号')}
                  subtitle={t('清除登录凭据并断开后台连接')}
                  danger
                  withChevron={false}
                  onPress={handleLogout}
                />
              </>
            ) : null}
          </Section>

          <Section title={t('外观与显示')} icon="palette-outline">
            <View style={styles.innerPad}>
              <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>{t('主题')}</Text>
              <ChipRow
                options={THEME_OPTIONS}
                value={settings.theme}
                onChange={(v) => update('theme', v)}
              />
            </View>
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row icon="image" title={t('背景图')} value={backgroundInfo} onPress={pickBg} />
            {backgroundValue ? (
              <>
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
                <Row
                  icon="restore"
                  title={t('恢复默认背景')}
                  danger
                  withChevron={false}
                  onPress={() => {
                    showDialog(t('恢复默认背景'), t('将移除当前背景图，确定？'), [
                      { text: t('取消'), style: 'cancel' },
                      {
                        text: t('恢复默认'),
                        style: 'destructive',
                        onPress: () => {
                          void update('customBackgroundFile', '', {
                            customBackgroundUpdatedAt: Date.now(),
                          });
                          void deleteCustomBackgroundFiles().catch(() => {});
                        },
                      },
                    ]);
                  }}
                />
              </>
            ) : null}
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="pencil-outline"
              title={t('软件名称')}
              value={customAppName || t('牙牙消息')}
              onPress={() => {
                setAppNameDraft(customAppName);
                setAppNameVisible(true);
              }}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="translate"
              title={t('语言')}
              value={languageLabel}
              onPress={() => setLangVisible(true)}
            />
          </Section>

          <Section title={t('功能与偏好')} icon="tune-variant">
            <Row
              icon="play-box-outline"
              title={t('界面与播放偏好')}
              subtitle={usagePrefsSubtitle}
              onPress={() => navigation.navigate('UsagePreferences')}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="bell-ring-outline"
              title={t('消息提醒与后台')}
              subtitle={realtimePushSubtitle}
              onPress={() => navigation.navigate('RealtimeNotifyScreen')}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="calendar-check-outline"
              title={t('自动签到与赞评')}
              subtitle={autoTasksSubtitle}
              onPress={() => navigation.navigate('AutoTasksScreen')}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="waveform"
              title={t('语音转文字')}
              subtitle={asrSubtitle}
              onPress={() => navigation.navigate('VoiceAsrSettingsScreen')}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <View style={styles.toggleRow}>
              <View style={[styles.rowIcon, { backgroundColor: palette.tintSoft }]}>
                <MaterialCommunityIcons name="lock-question" color={palette.tint} size={16} />
              </View>
              <View style={styles.rowTextCol}>
                <Text style={[styles.rowTitleLine, { color: palette.label }]} numberOfLines={1}>
                  {t('小房间问题')}
                </Text>
                <Text
                  style={[styles.rowSubtitle, { color: palette.labelSecondary }]}
                  numberOfLines={2}
                >
                  {t('显示入房答题与门禁，关闭则直连查看')}
                </Text>
              </View>
              <GlassToggle
                value={settings.yaya_small_room_question_enabled === true}
                onValueChange={(v) => void update('yaya_small_room_question_enabled', v)}
                accessibilityLabel={t('小房间问题')}
              />
            </View>
          </Section>

          <Section title={t('数据与存储')} icon="database-outline">
            <ScalePressable
              style={styles.memberCompact}
              pressedScale={0.985}
              activeOpacity={0.9}
              onPress={manualSyncMembers}
              accessibilityRole="button"
              accessibilityLabel={t('成员数据')}
              accessibilityState={{ busy: memberSyncing }}
            >
              <View style={[styles.rowIcon, { backgroundColor: palette.tintSoft }]}>
                <MaterialCommunityIcons name="database-sync" size={16} color={palette.tint} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.rowTitle, { color: palette.label }]} numberOfLines={1}>
                  {t('成员数据')}
                </Text>
                <Text
                  style={[styles.memberSub, { color: palette.labelSecondary }]}
                  numberOfLines={1}
                >
                  {t('{count} 位 · {time} 更新', {
                    count: memberCount,
                    time: meta ? formatTime(meta.savedAt).slice(5, 16) : t('尚未同步'),
                  })}
                </Text>
              </View>
              <View style={[styles.syncPill, { backgroundColor: palette.tintSoft }]}>
                <MaterialCommunityIcons name="cloud-download" size={14} color={palette.tint} />
                <Text
                  style={[styles.syncPillText, { color: palette.tint }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit={Platform.OS === 'ios'}
                  minimumFontScale={0.8}
                  maxFontSizeMultiplier={1.15}
                >
                  {memberSyncing ? t('更新中…') : t('立即同步')}
                </Text>
              </View>
            </ScalePressable>
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="harddisk"
              title={t('存储与缓存管理')}
              subtitle={t('音乐 · 房间 · 翻牌 · 转写缓存')}
              onPress={() => navigation.navigate('StorageCacheScreen')}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="folder-multiple-outline"
              title={t('管理房间分组')}
              value={t('{count} 个分组', { count: roomGroups.length })}
              onPress={() => setGroupsVisible(true)}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row icon="star-outline" title={t('收藏夹')} onPress={() => setStarredVisible(true)} />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="backup-restore"
              title={t('配置备份与恢复')}
              onPress={() => setBackupVisible(true)}
            />
            <Text style={[styles.note, { color: palette.labelTertiary }]}>
              {t('进入软件时自动同步成员数据 · 数据来源于 yk1z 数据库')}
            </Text>
          </Section>

          <Section title={t('其他')} icon="dots-horizontal">
            {!IS_PLUS_BUILD ? (
              <>
                <Row
                  icon="cellphone-arrow-down"
                  title={t('版本更新')}
                  badge={
                    showUpdateBadge
                      ? displayLatestVersion
                        ? t('有新版本 {version}', { version: displayLatestVersion })
                        : t('发现新版本')
                      : undefined
                  }
                  value={
                    checkingUpdate || updateCheckStatus === 'checking'
                      ? t('正在自动检测更新…')
                      : showUpdateBadge
                        ? undefined
                        : updateCheckStatus === 'done'
                          ? t('当前已经是最新版本')
                          : t('当前 v{v} · 点击检查更新', { v: APP_VERSION })
                  }
                  onPress={handleCheckUpdate}
                />
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              </>
            ) : null}
            <Row
              icon="information-outline"
              title={t('关于软件')}
              badge={showUpdateBadge ? displayLatestVersion || t('有新版本') : undefined}
              onPress={() => navigation.navigate('AboutScreen' as never)}
            />
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <Row
              icon="file-document-outline"
              title={t('免责声明')}
              value={t('查看完整声明')}
              onPress={() => navigation.navigate('DisclaimerScreen' as never)}
            />
          </Section>

          <Text style={[styles.footer, { color: palette.labelTertiary }]}>
            Version {APP_VERSION}
          </Text>
          <ListBottomSpacer base={16} routeName="Settings" />
        </ScrollView>
      </View>

      <AppleBottomSheet
        visible={langVisible}
        onClose={() => setLangVisible(false)}
        backdropColor="rgba(0,0,0,0.42)"
        radius={24}
        sheetStyle={[
          styles.langSheet,
          {
            paddingBottom: Math.max(20, insets.bottom + 12),
          },
        ]}
      >
        <Text style={[styles.langTitle, { color: palette.label }]}>{t('语言')}</Text>
        {LANGUAGE_OPTIONS.map((o) => {
          const selected = normalizeLanguageSetting(settings.language) === o.value;
          const label = o.value === 'system' ? t(o.label) : o.label;
          return (
            <ScalePressable
              key={o.value}
              style={styles.langItem}
              pressedScale={0.985}
              activeOpacity={0.8}
              onPress={() => {
                hapticSelection();
                setLangVisible(false);
                void update('language', o.value);
              }}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
            >
              <Text style={[styles.langLabel, { color: selected ? palette.tint : palette.label }]}>
                {label}
              </Text>
              {selected ? (
                <MaterialCommunityIcons name="check" size={20} color={palette.tint} />
              ) : null}
            </ScalePressable>
          );
        })}
      </AppleBottomSheet>

      <AppleBottomSheet
        visible={appNameVisible}
        onClose={() => setAppNameVisible(false)}
        backdropColor="rgba(0,0,0,0.42)"
        radius={24}
        sheetStyle={[
          styles.langSheet,
          {
            paddingBottom:
              appNameKbHeight > 0 ? appNameKbHeight + 12 : Math.max(20, insets.bottom + 12),
          },
        ]}
      >
        <Text style={[styles.langTitle, { color: palette.label }]}>{t('自定义软件名称')}</Text>
        <Text style={[styles.nameHint, { color: palette.labelTertiary }]}>
          {t('仅修改首页等软件内显示名，设置与关于页及桌面图标保留原名')}
        </Text>
        <View
          style={[
            styles.nameInputWrap,
            {
              backgroundColor: palette.fill3,
              borderColor: palette.innerStroke,
            },
          ]}
        >
          <TextInput
            style={[styles.nameInput, { color: palette.label }]}
            value={appNameDraft}
            onChangeText={setAppNameDraft}
            placeholder={t('输入自定义名称（留空使用默认）')}
            placeholderTextColor={palette.labelTertiary}
            maxLength={MAX_CUSTOM_APP_NAME_LENGTH}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => submitAppName(appNameDraft)}
          />
          {appNameDraft ? (
            <ScalePressable
              pressedScale={0.9}
              onPress={() => {
                hapticSelection();
                setAppNameDraft('');
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t('恢复默认')}
            >
              <MaterialCommunityIcons name="close-circle" size={18} color={palette.labelTertiary} />
            </ScalePressable>
          ) : null}
        </View>
        <View style={styles.nameActionRow}>
          <ScalePressable
            style={[styles.nameActionBtn, { backgroundColor: palette.fill3 }]}
            pressedScale={0.96}
            activeOpacity={0.8}
            onPress={() => {
              hapticSelection();
              submitAppName('');
            }}
            accessibilityRole="button"
            accessibilityLabel={t('恢复默认')}
          >
            <Text
              style={[styles.nameActionText, { color: palette.label }]}
              numberOfLines={1}
              adjustsFontSizeToFit={Platform.OS === 'ios'}
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.15}
            >
              {t('恢复默认')}
            </Text>
          </ScalePressable>
          <ScalePressable
            style={[styles.nameActionBtn, { backgroundColor: palette.fill3 }]}
            pressedScale={0.96}
            activeOpacity={0.8}
            onPress={() => {
              hapticSelection();
              setAppNameVisible(false);
            }}
            accessibilityRole="button"
            accessibilityLabel={t('取消')}
          >
            <Text
              style={[styles.nameActionText, { color: palette.labelSecondary }]}
              numberOfLines={1}
              adjustsFontSizeToFit={Platform.OS === 'ios'}
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.15}
            >
              {t('取消')}
            </Text>
          </ScalePressable>
          <ScalePressable
            style={[styles.nameActionBtn, { backgroundColor: palette.tint }]}
            pressedScale={0.96}
            activeOpacity={0.8}
            onPress={() => {
              hapticSelection();
              submitAppName(appNameDraft);
            }}
            accessibilityRole="button"
            accessibilityLabel={t('保存')}
          >
            <Text
              style={[styles.nameActionText, { color: palette.onTint }]}
              numberOfLines={1}
              adjustsFontSizeToFit={Platform.OS === 'ios'}
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.15}
            >
              {t('保存')}
            </Text>
          </ScalePressable>
        </View>
      </AppleBottomSheet>

      <StarredMessagesModal visible={starredVisible} onClose={() => setStarredVisible(false)} />

      <RoomGroupsModal visible={groupsVisible} onClose={() => setGroupsVisible(false)} />

      <BackupRestoreModal visible={backupVisible} onClose={() => setBackupVisible(false)} />

      <UpdateInstaller
        visible={updateVisible}
        version={latestVersion}
        notes={releaseNotes}
        onClose={() => setUpdateVisible(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingBottom: 0, paddingHorizontal: 16 },
  headerTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    letterSpacing: -0.2,
    includeFontPadding: false,
    textAlignVertical: 'center',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 20,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  sectionTitleRowFirst: {
    marginTop: 6,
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
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  footer: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    textAlign: 'center',
    marginTop: 18,
    marginBottom: 4,
  },

  section: { overflow: 'hidden' },
  innerPad: { paddingHorizontal: 16, paddingVertical: 14 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 52,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 56,
    gap: 4,
  },
  rowIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  rowTextCol: {
    flex: 1,
    minWidth: 0,
    marginRight: 8,
  },
  rowTitleLine: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  rowSubtitle: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  rowValueWrap: { flex: 1, textAlign: 'right', flexWrap: 'wrap' },
  rowValue: {
    flexShrink: 1,
    fontSize: 13,
    fontFamily: fontFamily.system,
    marginRight: 6,
    maxWidth: '48%',
    textAlign: 'right',
  },
  rowBadgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
    marginRight: 6,
  },
  rowBadgeDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderCurve: 'continuous',
  },
  rowBadgeText: {
    flexShrink: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  updateBannerCard: {
    marginTop: 12,
    overflow: 'hidden',
  },
  updateBannerTap: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    gap: 12,
    overflow: 'hidden',
  },
  updateBannerIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  updateBannerDot: {
    position: 'absolute',
    top: -2,
    right: -2,
    width: 9,
    height: 9,
    borderRadius: 4.5,
    borderCurve: 'continuous',
    borderWidth: 1.5,
  },
  updateBannerTitle: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  updateBannerSub: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  updateBannerPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    borderCurve: 'continuous',
  },
  updateBannerPillText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  rowLabel: { fontSize: 12, fontFamily: fontFamily.system, lineHeight: 18, marginBottom: 6 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 58 },

  accountCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    gap: 12,
    overflow: 'hidden',
  },
  accountAvatar: {
    width: 48,
    height: 48,
    borderRadius: 16,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderWidth: 1.5,
  },
  accountAvatarImg: { width: 48, height: 48 },
  accountName: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '600' },
  accountSub: { fontSize: 12, fontFamily: fontFamily.system, marginTop: 3 },
  accountStatus: {
    flexShrink: 0,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
    marginRight: 2,
  },
  accountStatusText: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '600' },

  memberCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  memberSub: { fontSize: 11, fontFamily: fontFamily.system, marginTop: 3 },
  syncPill: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginLeft: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  syncPillText: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '600' },
  note: {
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 14,
    fontSize: 11,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },

  langSheet: {
    paddingHorizontal: 20,
    paddingTop: 2,
    paddingBottom: 28,
  },
  langTitle: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '700', marginBottom: 6 },
  langItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  langLabel: { fontSize: 15, fontFamily: fontFamily.system, fontWeight: '600' },
  nameHint: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: fontFamily.system,
    marginBottom: 12,
  },
  nameInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: 1,
    paddingHorizontal: 14,
    minHeight: 46,
    gap: 8,
  },
  nameInput: {
    flex: 1,
    fontSize: 15,
    fontFamily: fontFamily.system,
    paddingVertical: 10,
  },
  nameActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 14,
  },
  nameActionBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  nameActionText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
});
