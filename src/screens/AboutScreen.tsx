import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { openExternalUrl } from '../utils/externalBrowser';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ScreenHeader from '../components/ScreenHeader';
import { GlassSurface } from '../components/GlassSurface';
import { GlassToggle } from '../components/GlassToggle';
import { ListBottomSpacer } from '../components/ListBottomSpacer';
import { Button } from '../components/Button';
import RuntimeLogViewer from '../components/RuntimeLogViewer';
import UpdateInstaller from '../components/UpdateInstaller';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import Clipboard from '@react-native-clipboard/clipboard';
import { APP_VERSION } from '../constants';
import { IS_PLUS_BUILD } from '../constants/channel';
import { DONATE_QR_URL, DONATE_QR_ASSET } from '../constants/donate';
import type { AppSettings } from '../types';
import { useSettingsStore, useUpdateStore, useUiStore } from '../store';
import { saveSettings } from '../services/settings';
import { isApkUpdaterAvailable } from '../native/ApkUpdater';
import { runManualUpdateCheck } from '../utils/appUpdateAction';
import { logError } from '../utils/runtimeLog';
import { useI18n } from '../i18n';
import { usePalette, getPageBackground, fontFamily } from '../theme';

const WEIBO_FEEDBACK_URL = 'https://www.weibo.com/u/4032777658';

const PRIVACY_BODY = `本应用是开源、本地优先的客户端。应用设置、账号凭证、缓存、下载文件和运行日志均保存在本机，不会上传到开发者服务器；不收集聊天内容、通讯录或精确位置，也不接入广告或第三方统计 SDK。

为展示内容，应用会直接访问口袋48/塞纳河48官方接口及必要的 GitHub 服务，相关请求由设备直接发起。相册、存储和通知权限仅用于保存图片、下载内容和本地播放提醒，可在系统设置中随时关闭。

客户端代码基于 GPL-3.0 协议开源，可自行查看、修改和审计；第三方组件遵循各自许可证。卸载应用或清除应用数据会删除本机保存的数据。`;

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon: string;
  children: React.ReactNode;
}) {
  const palette = usePalette();
  return (
    <View>
      <View style={styles.sectionTitleRow}>
        <View style={[styles.sectionIcon, { backgroundColor: palette.tintSoft }]}>
          <MaterialCommunityIcons name={icon} size={11} color={palette.tint} />
        </View>
        <Text style={[styles.sectionTitle, { color: palette.label }]}>{title}</Text>
      </View>
      <GlassSurface radius={22} role="card" style={styles.section}>
        {children}
      </GlassSurface>
    </View>
  );
}

function Row({
  icon,
  title,
  value,
  onPress,
}: {
  icon: string;
  title: string;
  value?: string;
  onPress?: () => void;
}) {
  const palette = usePalette();
  return (
    <TouchableOpacity style={styles.row} activeOpacity={0.9} onPress={onPress} disabled={!onPress}>
      <View style={[styles.rowIcon, { backgroundColor: palette.tintSoft }]}>
        <MaterialCommunityIcons name={icon} size={16} color={palette.tint} />
      </View>
      <Text style={[styles.rowTitle, { color: palette.label }]} numberOfLines={1}>
        {title}
      </Text>
      {value ? (
        <Text style={[styles.rowValue, { color: palette.labelTertiary }]} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {onPress ? (
        <MaterialCommunityIcons name="chevron-right" size={20} color={palette.labelTertiary} />
      ) : null}
    </TouchableOpacity>
  );
}

export default function AboutScreen() {
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const hasUpdate = useUpdateStore((s) => s.hasUpdate);
  const latestVersion = useUpdateStore((s) => s.latestVersion);
  const releaseNotes = useUpdateStore((s) => s.releaseNotes);
  const [updateVisible, setUpdateVisible] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackKind, setFeedbackKind] = useState<'bug' | 'idea'>('bug');
  const [donateVisible, setDonateVisible] = useState(false);
  const [privacyVisible, setPrivacyVisible] = useState(false);
  const [logVisible, setLogVisible] = useState(false);
  const [hiddenSettingsVisible, setHiddenSettingsVisible] = useState(false);
  const logoTapCountRef = useRef(0);
  const logoTapAtRef = useRef(0);
  const smallRoomCacheEnabled = useSettingsStore(
    (s) => s.settings.yaya_qchat_small_room_cache_enabled === true,
  );
  const setSettings = useSettingsStore((s) => s.setSettings);
  const showToast = useUiStore((s) => s.showToast);
  const mountedRef = useRef(true);

  const handleLogoTap = useCallback(() => {
    const now = Date.now();
    if (now - logoTapAtRef.current > 800) logoTapCountRef.current = 0;
    logoTapAtRef.current = now;
    logoTapCountRef.current += 1;
    if (logoTapCountRef.current >= 7) {
      logoTapCountRef.current = 0;
      setHiddenSettingsVisible(true);
    }
  }, []);

  const updateHiddenSetting = useCallback(
    async (patch: Partial<AppSettings>) => {
      const current = useSettingsStore.getState().settings;
      const previous: Partial<AppSettings> = {};
      for (const key of Object.keys(patch) as Array<keyof AppSettings>) {
        (previous as Record<string, unknown>)[key] = current[key];
      }
      setSettings(patch);
      try {
        await saveSettings(patch);
        showToast(t('设置已保存'));
      } catch (error: any) {
        logError(error, 'AboutScreen.updateHiddenSetting');
        setSettings(previous);
        showToast(t('保存失败：{msg}', { msg: error?.message || String(error) }));
      }
    },
    [setSettings, showToast, t],
  );
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  const donateUri = DONATE_QR_URL;

  const checkVersion = useCallback(() => {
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

  const feedbackBody = () => {
    const head = feedbackKind === 'bug' ? '[问题]' : '[建议]';
    return `${head} ${feedbackText.trim()}\n\n---\n应用版本：${APP_VERSION}\n平台：android`;
  };

  const copyFeedback = () => {
    if (!feedbackText.trim()) {
      showToast(t('请先填写问题或建议'));
      return;
    }
    Clipboard.setString(feedbackBody());
    showToast(t('反馈内容已复制'));
  };

  const openFeedbackIssue = () => {
    if (!feedbackText.trim()) {
      showToast(t('请先填写问题或建议'));
      return;
    }
    const title = encodeURIComponent(
      `${feedbackKind === 'bug' ? '[Bug]' : '[Feature]'} ${feedbackText.trim().slice(0, 40)}`,
    );
    const body = encodeURIComponent(feedbackBody());
    openExternalUrl(
      `https://github.com/Xenia0922/yaya_msg_mobile/issues/new?title=${title}&body=${body}`,
    ).catch(() => {});
  };

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader title={t('关于软件')} onBack={() => navigation.goBack()} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.hero}>
          <TouchableOpacity activeOpacity={0.9} onPress={handleLogoTap} style={styles.logoWrap}>
            <Image
              source={require('../../assets/logo-rounded.png')}
              style={styles.logo}
              resizeMode="contain"
            />
          </TouchableOpacity>
          <Text style={[styles.appName, { color: palette.label }]}>{t('牙牙消息')}</Text>
          <Text style={[styles.appSub, { color: palette.labelSecondary }]}>
            {t('Yaya Message · 口袋48 第三方客户端')}
          </Text>
          <View style={styles.versionRow}>
            <Text style={[styles.versionText, { color: palette.tint }]}>{`v${APP_VERSION}`}</Text>
            {hasUpdate && !IS_PLUS_BUILD ? (
              <View style={[styles.updatePill, { backgroundColor: palette.dangerSoft }]}>
                <View style={[styles.updateDot, { backgroundColor: palette.danger }]} />
                <Text style={[styles.updateHint, { color: palette.danger }]}>
                  {latestVersion
                    ? t('有新版本 {version}', { version: latestVersion })
                    : t('有新版本')}
                </Text>
              </View>
            ) : null}
          </View>
          <Button
            title={
              checkingUpdate
                ? t('正在检查…')
                : hasUpdate && !IS_PLUS_BUILD
                  ? t('立即更新')
                  : t('检查更新')
            }
            variant={hasUpdate && !IS_PLUS_BUILD ? 'filled' : 'tinted'}
            size="sm"
            disabled={checkingUpdate}
            onPress={checkVersion}
            style={styles.checkBtn}
          />
          {!IS_PLUS_BUILD && isApkUpdaterAvailable ? (
            <Text style={[styles.appSub, { color: palette.labelTertiary, marginTop: 6 }]}>
              {t('支持在软件内自动下载并安装更新')}
            </Text>
          ) : null}
        </View>

        {hiddenSettingsVisible ? (
          <Section title={t('缓存设置')} icon="database-cog-outline">
            <View style={styles.hiddenSettingRow}>
              <View style={styles.hiddenSettingText}>
                <Text style={[styles.hiddenSettingTitle, { color: palette.label }]}>
                  {t('小房间云信消息缓存')}
                </Text>
                <Text style={[styles.hiddenSettingNote, { color: palette.labelTertiary }]}>
                  {t('仅写入已关注小房间的本地缓存，默认关闭')}
                </Text>
              </View>
              <GlassToggle
                value={smallRoomCacheEnabled}
                onValueChange={(value) => {
                  void updateHiddenSetting({ yaya_qchat_small_room_cache_enabled: value });
                }}
                accessibilityLabel={t('小房间云信消息缓存')}
              />
            </View>
          </Section>
        ) : null}

        <Section title={t('支持与反馈')} icon="heart-outline">
          <Row
            icon="heart-outline"
            title={t('赞赏支持')}
            value={t('微信 / 支付宝')}
            onPress={() => setDonateVisible(true)}
          />
          <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
          <Row
            icon="message-alert-outline"
            title={t('问题与建议')}
            value={t('反馈 / GitHub')}
            onPress={() => setFeedbackVisible(true)}
          />
          <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
          <Row
            icon="sina-weibo"
            title={t('微博联系作者')}
            value="@仙欲喵"
            onPress={() => openExternalUrl(WEIBO_FEEDBACK_URL).catch(() => {})}
          />
          <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
          <Row
            icon="text-box-search-outline"
            title={t('运行日志')}
            onPress={() => setLogVisible(true)}
          />
        </Section>

        <Section title={t('开源信息')} icon="source-branch">
          <Row
            icon="source-repository"
            title={t('源码仓库')}
            value="GitHub"
            onPress={() =>
              openExternalUrl('https://github.com/Xenia0922/yaya_msg_mobile').catch(() => {})
            }
          />
          <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
          <Row
            icon="monitor"
            title={t('桌面端项目')}
            value="yk1z/yaya_msg"
            onPress={() => openExternalUrl('https://github.com/yk1z/yaya_msg').catch(() => {})}
          />
          <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
          <Row
            icon="scale-balance"
            title={t('开源协议与隐私')}
            value="GPL-3.0"
            onPress={() => setPrivacyVisible(true)}
          />
        </Section>

        <Section title={t('下载与推送')} icon="download-circle">
          <Row
            icon="download-circle"
            title={t('下载页')}
            value="seine48.com"
            onPress={() => openExternalUrl('https://seine48.com/').catch(() => {})}
          />
          <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
          <Row
            icon="bell-ring-outline"
            title={t('推送服务')}
            value="gnz48.tech"
            onPress={() => openExternalUrl('https://gnz48.tech/').catch(() => {})}
          />
        </Section>

        <ListBottomSpacer base={16} hasDock={false} routeName="AboutScreen" />
      </ScrollView>

      <Modal
        visible={feedbackVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setFeedbackVisible(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.kavWrap}
        >
          <TouchableOpacity
            style={styles.shade}
            activeOpacity={1}
            onPress={() => setFeedbackVisible(false)}
          >
            <TouchableOpacity
              activeOpacity={1}
              style={[
                styles.sheet,
                {
                  backgroundColor: palette.surface,
                  paddingBottom: Math.max(20, insets.bottom + 12),
                },
              ]}
              onPress={() => {}}
            >
              <View
                style={{
                  width: 38,
                  height: 4,
                  borderRadius: 2,
                  borderCurve: 'continuous',
                  backgroundColor: palette.fill3,
                  alignSelf: 'center',
                  marginBottom: 10,
                }}
              />
              <View style={styles.sheetHead}>
                <Text style={[styles.sheetTitle, { color: palette.label }]}>{t('问题与建议')}</Text>
                <TouchableOpacity onPress={() => setFeedbackVisible(false)}>
                  <MaterialCommunityIcons name="close" size={20} color={palette.labelTertiary} />
                </TouchableOpacity>
              </View>
              <View style={styles.kindRow}>
                {(
                  [
                    ['bug', t('问题反馈')],
                    ['idea', t('功能建议')],
                  ] as const
                ).map(([k, label]) => (
                  <TouchableOpacity
                    key={k}
                    onPress={() => setFeedbackKind(k)}
                    style={[
                      styles.kindChip,
                      { backgroundColor: feedbackKind === k ? palette.tint : palette.fill2 },
                    ]}
                  >
                    <Text
                      style={{
                        color: feedbackKind === k ? palette.onTint : palette.labelSecondary,
                        fontSize: 12,
                        fontFamily: fontFamily.system,
                        fontWeight: '700',
                      }}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TextInput
                value={feedbackText}
                onChangeText={setFeedbackText}
                multiline
                placeholder={t('请描述你遇到的问题或建议…')}
                placeholderTextColor={palette.labelTertiary}
                style={[
                  styles.feedbackInput,
                  { color: palette.label, backgroundColor: palette.fill2 },
                ]}
                textAlignVertical="top"
                maxLength={1000}
              />
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => openExternalUrl(WEIBO_FEEDBACK_URL).catch(() => {})}
                style={[
                  styles.weiboCard,
                  { backgroundColor: palette.tintSoft, borderColor: palette.innerStroke },
                ]}
                accessibilityRole="link"
                accessibilityLabel={t('微博问我 · @仙欲喵')}
              >
                <MaterialCommunityIcons name="sina-weibo" size={18} color={palette.tint} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.weiboTitle, { color: palette.tint }]}>
                    {t('微博问我 · @仙欲喵')}
                  </Text>
                  <Text style={[styles.weiboSub, { color: palette.labelSecondary }]}>
                    {t('点击打开微博主页（可私信或评论反馈）')}
                  </Text>
                </View>
                <MaterialCommunityIcons name="open-in-new" size={16} color={palette.tint} />
              </TouchableOpacity>
              <View style={styles.actions}>
                <Button
                  title={t('复制反馈内容')}
                  variant="tinted"
                  size="md"
                  onPress={copyFeedback}
                />
                <Button
                  title={t('GitHub 提交')}
                  variant="filled"
                  size="md"
                  onPress={openFeedbackIssue}
                />
              </View>
            </TouchableOpacity>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={donateVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setDonateVisible(false)}
      >
        <TouchableOpacity
          style={styles.shade}
          activeOpacity={1}
          onPress={() => setDonateVisible(false)}
        >
          <TouchableOpacity
            activeOpacity={1}
            style={[
              styles.sheet,
              {
                backgroundColor: palette.surface,
                paddingBottom: Math.max(20, insets.bottom + 12),
              },
            ]}
            onPress={() => {}}
          >
            <View
              style={{
                width: 38,
                height: 4,
                borderRadius: 2,
                borderCurve: 'continuous',
                backgroundColor: palette.fill3,
                alignSelf: 'center',
                marginBottom: 10,
              }}
            />
            <View style={styles.sheetHead}>
              <Text style={[styles.sheetTitle, { color: palette.label }]}>{t('赞赏支持')}</Text>
              <TouchableOpacity onPress={() => setDonateVisible(false)}>
                <MaterialCommunityIcons name="close" size={20} color={palette.labelTertiary} />
              </TouchableOpacity>
            </View>
            {donateUri ? (
              <Image source={{ uri: donateUri }} style={styles.qr} resizeMode="contain" />
            ) : DONATE_QR_ASSET ? (
              <Image source={DONATE_QR_ASSET} style={styles.qr} resizeMode="contain" />
            ) : (
              <View style={[styles.qrPlaceholder, { backgroundColor: palette.fill2 }]}>
                <MaterialCommunityIcons name="qrcode-scan" size={42} color={palette.tint} />
                <Text style={[styles.qrTitle, { color: palette.labelSecondary }]}>
                  {t('赞赏码待配置')}
                </Text>
                <Text style={[styles.qrNote, { color: palette.labelTertiary }]}>
                  {t('请开发者在 src/constants/donate.ts 配置赞赏码图片')}
                </Text>
              </View>
            )}
            <Text style={[styles.qrNote, { color: palette.labelTertiary }]}>
              {t('感谢支持，赞赏不提供任何特权。')}
            </Text>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      <Modal
        visible={privacyVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setPrivacyVisible(false)}
      >
        <TouchableOpacity
          style={styles.shade}
          activeOpacity={1}
          onPress={() => setPrivacyVisible(false)}
        >
          <TouchableOpacity
            activeOpacity={1}
            style={[
              styles.sheet,
              {
                backgroundColor: palette.surface,
                paddingBottom: Math.max(20, insets.bottom + 12),
              },
            ]}
            onPress={() => {}}
          >
            <View
              style={{
                width: 38,
                height: 4,
                borderRadius: 2,
                borderCurve: 'continuous',
                backgroundColor: palette.fill3,
                alignSelf: 'center',
                marginBottom: 10,
              }}
            />
            <View style={styles.sheetHead}>
              <Text style={[styles.sheetTitle, { color: palette.label }]}>
                {t('开源协议与隐私')}
              </Text>
              <TouchableOpacity onPress={() => setPrivacyVisible(false)}>
                <MaterialCommunityIcons name="close" size={20} color={palette.labelTertiary} />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 330 }} showsVerticalScrollIndicator={false}>
              <Text style={[styles.legalText, { color: palette.labelSecondary }]}>
                {PRIVACY_BODY}
              </Text>
            </ScrollView>
            <Button
              title={t('关闭')}
              variant="tinted"
              size="md"
              onPress={() => setPrivacyVisible(false)}
              style={{ marginTop: 14 }}
            />
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      <RuntimeLogViewer visible={logVisible} onClose={() => setLogVisible(false)} />

      <UpdateInstaller
        visible={updateVisible}
        version={latestVersion}
        notes={releaseNotes}
        onClose={() => setUpdateVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 16, paddingBottom: 0 },
  hero: { alignItems: 'center', paddingTop: 6, paddingBottom: 18 },
  logoWrap: {
    width: 88,
    height: 88,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logo: { width: '100%', height: '100%' },
  appName: { fontSize: 22, fontFamily: fontFamily.system, fontWeight: '800', marginTop: 12 },
  appSub: { fontSize: 12, marginTop: 4 },
  versionRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
  versionText: { fontSize: 12, fontWeight: '700' },
  updatePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  updateDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    borderCurve: 'continuous',
  },
  updateHint: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '700' },
  checkBtn: { marginTop: 10 },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 18,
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
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  section: { overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 12,
  },
  rowIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  rowValue: { fontSize: 12, flexShrink: 1, maxWidth: '45%', textAlign: 'right' },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 54 },
  shade: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)' },
  kavWrap: { flex: 1 },
  sheet: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 30,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderCurve: 'continuous',
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  sheetTitle: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '800' },
  kindRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  kindChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 14,
    borderCurve: 'continuous',
  },
  feedbackInput: {
    minHeight: 120,
    borderRadius: 14,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    fontFamily: fontFamily.system,
    lineHeight: 19,
    includeFontPadding: false,
  },
  weiboCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  weiboTitle: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  weiboSub: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  actions: { flexDirection: 'row', justifyContent: 'center', gap: 10, marginTop: 16 },
  qr: {
    width: 220,
    height: 220,
    alignSelf: 'center',
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: '#fff',
  },
  qrPlaceholder: {
    height: 220,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  qrTitle: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700' },
  qrNote: { fontSize: 11, lineHeight: 16, textAlign: 'center', marginTop: 10 },
  legalText: { fontSize: 12, lineHeight: 20 },
  hiddenSettingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  hiddenSettingText: { flex: 1, minWidth: 0, gap: 4 },
  hiddenSettingTitle: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700' },
  hiddenSettingNote: { fontSize: 11, lineHeight: 16, fontFamily: fontFamily.system },
});
