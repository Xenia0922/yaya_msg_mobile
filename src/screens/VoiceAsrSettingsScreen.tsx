import React, { useCallback } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { StackNavigationProp } from '@react-navigation/stack';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { LiveAiSettings } from '../components/LiveAiSettings';
import { VoiceAsrSettingsSection } from '../components/VoiceAsrSettingsSection';
import { RootStackParamList } from '../navigation/types';
import { useSettingsStore, useUiStore } from '../store';
import { saveSettings } from '../services/settings';
import { fontFamily, usePalette, getPageBackground } from '../theme';
import { useI18n } from '../i18n';
import { useDockInset } from '../hooks/useDockInset';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';

type NavProp = StackNavigationProp<RootStackParamList, 'VoiceAsrSettingsScreen'>;

export default function VoiceAsrSettingsScreen() {
  const navigation = useNavigation<NavProp>();
  const palette = usePalette();
  const setSettings = useSettingsStore((state) => state.setSettings);
  const showToast = useUiStore((state) => state.showToast);
  const { t } = useI18n();
  const bottomInset = useDockInset(24, false, 'VoiceAsrSettingsScreen');
  const kbHeight = useKeyboardHeight(true);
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

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader floating title={t('语音转文字')} onBack={() => navigation.goBack()} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: headerOffset,
            paddingBottom: Platform.OS === 'ios' && kbHeight > 0 ? kbHeight + 24 : bottomInset,
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      >
        <Text style={[styles.pageSub, { color: palette.labelSecondary }]}>
          {t('本地离线插件与云端 API 识别设置')}
        </Text>
        <VoiceAsrSettingsSection onUpdateSetting={update} hideTitle />
        <LiveAiSettings />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 0 },
  pageSub: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    marginTop: 2,
    marginBottom: 14,
    paddingHorizontal: 4,
  },
});
