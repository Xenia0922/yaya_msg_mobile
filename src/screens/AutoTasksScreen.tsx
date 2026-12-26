import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { StackNavigationProp } from '@react-navigation/stack';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { GlassToggle } from '../components/GlassToggle';
import { GlassSurface } from '../components/GlassSurface';
import { ScalePressable } from '../components/Motion';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { showDialog } from '../components/AppDialog';
import { RootStackParamList } from '../navigation/types';
import { useSettingsStore, useUiStore } from '../store';
import { useShallow } from 'zustand/react/shallow';
import { saveSettings } from '../services/settings';
import { runBatchCheckinAllAccounts } from '../services/autoCheckin';
import { fontFamily, usePalette, getPageBackground } from '../theme';
import { useI18n } from '../i18n';
import { useDockInset } from '../hooks/useDockInset';
import { hapticSelection } from '../utils/haptics';

type NavProp = StackNavigationProp<RootStackParamList, 'AutoTasksScreen'>;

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
          <Text style={[styles.toggleNote, { color: palette.labelSecondary }]}>{note}</Text>
        ) : null}
      </View>
      <GlassToggle value={value} onValueChange={onValueChange} accessibilityLabel={title} />
    </View>
  );
}

export default function AutoTasksScreen() {
  const navigation = useNavigation<NavProp>();
  const palette = usePalette();
  const settings = useSettingsStore(
    useShallow((state) => ({
      yaya_auto_checkin_enabled: state.settings.yaya_auto_checkin_enabled,
      yaya_auto_checkin_last_date: state.settings.yaya_auto_checkin_last_date,
      yaya_auto_checkin_all_accounts: state.settings.yaya_auto_checkin_all_accounts,
      yaya_auto_area48_experience_enabled: state.settings.yaya_auto_area48_experience_enabled,
      yaya_auto_area48_experience_last_date: state.settings.yaya_auto_area48_experience_last_date,
    })),
  );
  const setSettings = useSettingsStore((state) => state.setSettings);
  const showToast = useUiStore((state) => state.showToast);
  const { t } = useI18n();
  const [batchCheckinBusy, setBatchCheckinBusy] = useState(false);
  const mountedRef = useRef(true);
  const bottomInset = useDockInset(24, false, 'AutoTasksScreen');
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const update = useCallback(
    async (key: string, value: any, extra: any = {}): Promise<boolean> => {
      const patch: Record<string, any> = { [key]: value, ...extra };
      const currentSettings = useSettingsStore.getState().settings as Record<string, any>;
      const previous: Record<string, any> = {};
      for (const k of Object.keys(patch)) previous[k] = currentSettings[k];
      setSettings(patch);
      try {
        await saveSettings(patch);
        showToast(t('设置已保存'));
        return true;
      } catch (error: any) {
        const latest = useSettingsStore.getState().settings as Record<string, any>;
        const rollback: Record<string, any> = {};
        for (const k of Object.keys(patch)) {
          if (latest[k] === patch[k]) rollback[k] = previous[k];
        }
        if (Object.keys(rollback).length > 0) setSettings(rollback as any);
        showToast(t('保存失败：{msg}', { msg: error?.message || String(error) }));
        return false;
      }
    },
    [setSettings, showToast, t],
  );

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader floating title={t('自动签到与赞评')} onBack={() => navigation.goBack()} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.content,
          { paddingTop: headerOffset, paddingBottom: bottomInset },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.pageSub, { color: palette.labelSecondary }]}>
          {t('每日自动签到与社区经验')}
        </Text>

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
                hapticSelection();
                setBatchCheckinBusy(true);
                try {
                  const summary = await runBatchCheckinAllAccounts();
                  if (!mountedRef.current) return;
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
                } catch (error: any) {
                  if (mountedRef.current) {
                    showToast(
                      t('批量签到失败：{msg}', { msg: error?.message || String(error) }),
                      'error',
                    );
                  }
                } finally {
                  if (mountedRef.current) setBatchCheckinBusy(false);
                }
              }}
              disabled={batchCheckinBusy}
              pressedScale={0.96}
              style={[
                styles.actionBtn,
                {
                  backgroundColor: palette.tintSoft,
                  borderColor: palette.tintBorder,
                  opacity: batchCheckinBusy ? 0.55 : 1,
                },
              ]}
            >
              <MaterialCommunityIcons name="check-all" size={15} color={palette.tint} />
              <Text style={[styles.actionBtnText, { color: palette.tint }]}>
                {batchCheckinBusy ? t('批量签到中…') : t('立即全部账号签到')}
              </Text>
            </ScalePressable>
          </View>
        </Section>

        <Section title={t('自动赞评')} icon="star-outline">
          <ToggleRow
            title={t('自动赞评')}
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
            <Text style={[styles.inlineNote, { color: palette.labelSecondary, marginTop: 0 }]}>
              {t('启动时自动为社区最新帖子点赞与评论，每天一次')}
            </Text>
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
  checkinActionWrap: {
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 16,
    flexDirection: 'row',
    alignItems: 'center',
  },
  settingsDivider: { height: StyleSheet.hairlineWidth, marginHorizontal: 14 },
  inlineNote: { marginTop: 8, fontSize: 11, fontFamily: fontFamily.system, lineHeight: 16 },
  actionBtn: {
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
  actionBtnText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
});
