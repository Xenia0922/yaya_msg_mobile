import React, { useState, useEffect, useRef } from 'react';
import { Switch, StyleSheet, View, Text, TextInput } from 'react-native';
import { usePalette } from '../theme/colors';
import { useI18n } from '../i18n';
import { ScalePressable } from './Motion';
import {
  loadLiveAiMeta,
  resetLiveAiConfig,
  saveLiveAiConfig,
  testLiveAi,
  type LiveAiConfig,
} from '../services/liveAi';

export function LiveAiSettings({ onSaved }: { onSaved?: () => void }) {
  const p = usePalette();
  const { t } = useI18n();
  const [config, setConfig] = useState<LiveAiConfig>();
  const [hasSavedKey, setHasSavedKey] = useState(false);
  const [key, setKey] = useState<string>();
  const [clearingKey, setClearingKey] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const activeRef = useRef(true);
  const testAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeRef.current = true;
    loadLiveAiMeta()
      .then((meta) => {
        if (!activeRef.current) return;
        setConfig(meta.config);
        setHasSavedKey(meta.hasSavedKey);
        setLoadError(false);
      })
      .catch((e) => {
        if (!activeRef.current) return;
        setLoadError(true);
        setNote(e instanceof Error ? e.message : t('读取设置失败'));
      });
    return () => {
      activeRef.current = false;
      testAbortRef.current?.abort();
    };
  }, [t]);

  const handleReset = async () => {
    setBusy(true);
    setNote('');
    try {
      await resetLiveAiConfig();
      const meta = await loadLiveAiMeta();
      if (!activeRef.current) return;
      setConfig(meta.config);
      setHasSavedKey(meta.hasSavedKey);
      setKey(undefined);
      setClearingKey(false);
      setLoadError(false);
      setNote(t('配置已重置'));
    } catch (e) {
      if (activeRef.current) setNote(e instanceof Error ? e.message : t('操作失败'));
    } finally {
      if (activeRef.current) setBusy(false);
    }
  };

  if (!config) {
    if (!note && !loadError) return null;
    return (
      <View style={[styles.card, { backgroundColor: p.surfaceElevated }]}>
        <Text style={{ color: p.danger }}>{note || t('读取设置失败')}</Text>
        {loadError ? (
          <ScalePressable
            accessibilityRole="button"
            disabled={busy}
            style={[styles.action, { backgroundColor: p.fill2 }]}
            onPress={() => void handleReset()}
          >
            <Text style={{ color: p.danger }}>{t('重置 AI 配置')}</Text>
          </ScalePressable>
        ) : null}
      </View>
    );
  }

  const run = async (test: boolean) => {
    setBusy(true);
    setNote('');
    const effectiveKey = clearingKey ? '' : key;
    let ctrl: AbortController | null = null;
    try {
      if (test) {
        ctrl = new AbortController();
        testAbortRef.current = ctrl;
        await testLiveAi(config, effectiveKey, ctrl.signal);
        if (!activeRef.current) return;
        setNote(t('连接成功'));
      } else {
        await saveLiveAiConfig(config, effectiveKey);
        if (!activeRef.current) return;
        setHasSavedKey(effectiveKey === '' ? false : Boolean(effectiveKey || hasSavedKey));
        setKey(undefined);
        setClearingKey(false);
        setNote(t('已保存'));
        onSaved?.();
      }
    } catch (e) {
      if (activeRef.current) {
        setNote(e instanceof Error ? e.message : t('操作失败'));
      }
    } finally {
      if (ctrl && testAbortRef.current === ctrl) {
        testAbortRef.current = null;
      }
      if (activeRef.current) setBusy(false);
    }
  };

  const field = (
    label: string,
    value: string,
    onChangeText: (value: string) => void,
    placeholder: string,
    secure = false,
    statusText?: string,
  ) => (
    <View style={styles.field}>
      <View style={styles.row}>
        <Text style={[styles.caption, { color: p.labelSecondary }]}>{label}</Text>
        {statusText ? (
          <Text style={[styles.caption, { color: p.labelSecondary }]}>{statusText}</Text>
        ) : null}
      </View>
      <TextInput
        value={value}
        editable={!busy}
        accessibilityLabel={label}
        onChangeText={onChangeText}
        placeholder={placeholder}
        secureTextEntry={secure}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
        placeholderTextColor={p.labelSecondary}
        style={[styles.input, { color: p.label, backgroundColor: p.fill2 }]}
      />
    </View>
  );

  const keyStatus = clearingKey
    ? t('保存后清除密钥')
    : hasSavedKey
      ? t('已保存密钥')
      : t('未保存密钥');

  return (
    <View style={[styles.card, { backgroundColor: p.surfaceElevated }]}>
      <View style={styles.row}>
        <Text style={[styles.heading, { color: p.label }]}>{t('AI 总结')}</Text>
        <Switch
          disabled={busy}
          accessibilityLabel={t('AI 总结')}
          value={config.enabled}
          onValueChange={(enabled) => setConfig({ ...config, enabled })}
          trackColor={{ true: p.tint }}
        />
      </View>
      <Text style={{ color: p.labelSecondary }}>
        {t('使用兼容 OpenAI 的服务。测试连接会发送一条测试消息，可能产生费用。')}
      </Text>
      {field(
        t('服务地址'),
        config.endpoint,
        (endpoint) => setConfig({ ...config, endpoint }),
        'https://example.com/v1',
      )}
      {field(t('模型名称'), config.model, (model) => setConfig({ ...config, model }), 'Model ID')}
      {field(
        'API Key',
        key ?? '',
        (value) => {
          if (value.length > 0) {
            setClearingKey(false);
            setKey(value);
          } else {
            setKey(undefined);
          }
        },
        t('留空保留已保存的密钥'),
        true,
        keyStatus,
      )}
      {field(
        t('总结语言'),
        config.language,
        (language) => setConfig({ ...config, language }),
        '简体中文',
      )}
      {note ? (
        <Text accessibilityLiveRegion="polite" style={{ color: p.label }}>
          {note}
        </Text>
      ) : null}
      <View style={styles.row}>
        <ScalePressable
          accessibilityRole="button"
          disabled={busy}
          style={[styles.action, { backgroundColor: p.fill2 }]}
          onPress={() => void run(true)}
        >
          <Text style={{ color: p.label }}>{t('测试连接')}</Text>
        </ScalePressable>
        <ScalePressable
          accessibilityRole="button"
          disabled={busy}
          style={[styles.action, { backgroundColor: p.tint }]}
          onPress={() => void run(false)}
        >
          <Text style={{ color: p.onTint }}>{t('保存')}</Text>
        </ScalePressable>
      </View>
      {clearingKey ? (
        <ScalePressable
          accessibilityRole="button"
          disabled={busy}
          style={styles.erase}
          onPress={() => {
            setClearingKey(false);
            setNote('');
          }}
        >
          <Text style={{ color: p.tint }}>{t('取消清除')}</Text>
        </ScalePressable>
      ) : !config.enabled && hasSavedKey ? (
        <ScalePressable
          accessibilityRole="button"
          disabled={busy}
          style={styles.erase}
          onPress={() => {
            setKey(undefined);
            setClearingKey(true);
            setNote(t('保存后清除密钥'));
          }}
        >
          <Text style={{ color: p.danger }}>{t('清除密钥')}</Text>
        </ScalePressable>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  card: { padding: 16, borderRadius: 20, borderCurve: 'continuous', gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, justifyContent: 'space-between' },
  heading: { fontSize: 17, fontWeight: '600', flexShrink: 1 },
  caption: { fontSize: 13, fontWeight: '500' },
  field: { gap: 5 },
  input: { paddingHorizontal: 12, minHeight: 46, borderRadius: 12, fontSize: 16 },
  action: {
    flex: 1,
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
  },
  erase: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
