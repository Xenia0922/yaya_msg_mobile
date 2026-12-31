import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import {
  cancelAsrPluginDownload,
  clearAsrPartialDownload,
  downloadAsrPlugin,
  getAsrPluginStatus,
  getDeviceAsrProfile,
  isLocalAsrAvailable,
  subscribeAsrPluginProgress,
  uninstallAsrPlugin,
  type AsrPluginProgressEvent,
  type AsrPluginStatus,
  type DeviceAsrProfile,
  type InstalledAsrModelInfo,
} from '../native/LocalAsr';
import {
  FALLBACK_ASR_MANIFEST,
  fetchAsrManifest,
  type AsrPluginModelMeta,
} from '../services/voiceAsr';
import { useSettingsStore, useUiStore } from '../store';
import { useShallow } from 'zustand/react/shallow';
import { useI18n } from '../i18n';
import { usePalette, fontFamily } from '../theme';
import {
  ASR_CLOUD_CONSENT_VERSION,
  ASR_CLOUD_PROVIDERS,
  normalizeAsrLanguage,
  resolveActiveLocalAsrModel,
  resolveCloudAsrEndpoint,
  type AsrCloudProvider,
  type AsrLanguage,
  type AsrMode,
} from '../utils/asrRules';
import { errorMessage } from '../utils/data';
import { AsrCloudConsentModal } from './AsrCloudConsentModal';
import { showDialog } from './AppDialog';
import { GlassSegmented } from './GlassSegmented';
import { GlassSurface } from './GlassSurface';
import { GlassToggle } from './GlassToggle';
import { ScalePressable } from './Motion';

function formatBytes(bytes: number): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function VoiceAsrSettingsSection({
  onUpdateSetting,
  onPluginChanged,
  hideTitle = false,
}: {
  onUpdateSetting: (
    key: string,
    value: any,
    extra?: Record<string, any>,
    opts?: { silent?: boolean; silentSuccess?: boolean },
  ) => Promise<boolean | void> | void;
  onPluginChanged?: () => void;
  hideTitle?: boolean;
}) {
  const { t } = useI18n();
  const palette = usePalette();
  const settings = useSettingsStore(
    useShallow((s) => ({
      yaya_asr_cloud_api_key: s.settings.yaya_asr_cloud_api_key,
      yaya_asr_cloud_base_url: s.settings.yaya_asr_cloud_base_url,
      yaya_asr_cloud_model: s.settings.yaya_asr_cloud_model,
      yaya_asr_mode: s.settings.yaya_asr_mode,
      yaya_asr_cloud_consent_version: s.settings.yaya_asr_cloud_consent_version,
      yaya_asr_cloud_provider: s.settings.yaya_asr_cloud_provider,
      yaya_asr_local_model: s.settings.yaya_asr_local_model,
      yaya_asr_language: s.settings.yaya_asr_language,
      yaya_asr_hotwords: s.settings.yaya_asr_hotwords,
      yaya_asr_cloud_block_private: s.settings.yaya_asr_cloud_block_private,
    })),
  );
  const showToast = useUiStore((s) => s.showToast);

  const [models, setModels] = useState<AsrPluginModelMeta[]>(FALLBACK_ASR_MANIFEST.models);
  const [profile, setProfile] = useState<DeviceAsrProfile | null>(null);
  const [pluginStatus, setPluginStatus] = useState<AsrPluginStatus>({
    installedModels: [],
    totalBytes: 0,
    activeLoadedModel: '',
    partialDownloads: {},
  });
  const [dlProgress, setDlProgress] = useState<AsrPluginProgressEvent | null>(null);
  const [downloadingId, setDownloadingId] = useState('');
  const [uninstallingId, setUninstallingId] = useState('');

  const onUpdateSettingRef = useRef(onUpdateSetting);
  onUpdateSettingRef.current = onUpdateSetting;
  const onPluginChangedRef = useRef(onPluginChanged);
  onPluginChangedRef.current = onPluginChanged;

  const [consentVisible, setConsentVisible] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState(() => settings.yaya_asr_cloud_api_key || '');
  const [customUrlDraft, setCustomUrlDraft] = useState(
    () => settings.yaya_asr_cloud_base_url || '',
  );
  const [customModelDraft, setCustomModelDraft] = useState(
    () => settings.yaya_asr_cloud_model || '',
  );
  const [hotwordsDraft, setHotwordsDraft] = useState(() => settings.yaya_asr_hotwords || '');
  const [showKeyText, setShowKeyText] = useState(false);

  useEffect(() => {
    setApiKeyDraft(settings.yaya_asr_cloud_api_key || '');
    setCustomUrlDraft(settings.yaya_asr_cloud_base_url || '');
    setCustomModelDraft(settings.yaya_asr_cloud_model || '');
    setHotwordsDraft(settings.yaya_asr_hotwords || '');
  }, [
    settings.yaya_asr_cloud_api_key,
    settings.yaya_asr_cloud_base_url,
    settings.yaya_asr_cloud_model,
    settings.yaya_asr_hotwords,
  ]);

  const refreshNativeState = useCallback(async () => {
    if (!isLocalAsrAvailable) return null;
    const [p, st, manifest] = await Promise.all([
      getDeviceAsrProfile().catch(() => null),
      getAsrPluginStatus().catch(() => ({
        installedModels: [],
        totalBytes: 0,
        activeLoadedModel: '',
      })),
      fetchAsrManifest(false).catch(() => FALLBACK_ASR_MANIFEST),
    ]);
    if (p) setProfile(p);
    setPluginStatus(st);
    const nextModels = manifest?.models?.length ? manifest.models : FALLBACK_ASR_MANIFEST.models;
    setModels(nextModels);
    const curSelected = String(
      useSettingsStore.getState().settings.yaya_asr_local_model || '',
    ).trim();
    const resolved = resolveActiveLocalAsrModel(curSelected, st.installedModels, nextModels);
    if (resolved && resolved !== curSelected) {
      void onUpdateSettingRef.current?.('yaya_asr_local_model', resolved, undefined, {
        silent: true,
      });
    }
    return { status: st, models: nextModels };
  }, []);

  useEffect(() => {
    void refreshNativeState();
    return subscribeAsrPluginProgress((ev) => {
      setDlProgress(ev);
      if (ev.phase === 'ready' || ev.phase === 'error') {
        setDownloadingId('');
        void refreshNativeState();
        onPluginChangedRef.current?.();
      }
    });
  }, [refreshNativeState]);

  const asrMode: AsrMode =
    settings.yaya_asr_mode === 'local' || settings.yaya_asr_mode === 'cloud'
      ? settings.yaya_asr_mode
      : 'off';
  const consented =
    (Number(settings.yaya_asr_cloud_consent_version) || 0) >= ASR_CLOUD_CONSENT_VERSION;
  const cloudProvider: AsrCloudProvider =
    settings.yaya_asr_cloud_provider === 'groq' || settings.yaya_asr_cloud_provider === 'custom'
      ? settings.yaya_asr_cloud_provider
      : 'siliconflow';

  const installedInfoMap = useMemo(() => {
    const m = new Map<string, InstalledAsrModelInfo>();
    for (const item of pluginStatus.installedModels) {
      if (item?.id) m.set(item.id, item);
    }
    return m;
  }, [pluginStatus.installedModels]);

  const orphanModels = useMemo(() => {
    const known = new Set(models.map((m) => m.id));
    return pluginStatus.installedModels.filter((item) => item?.id && !known.has(item.id));
  }, [models, pluginStatus.installedModels]);

  const handleModeChange = (nextMode: AsrMode) => {
    if (nextMode === asrMode) return;
    if (nextMode === 'cloud' && !consented) {
      setConsentVisible(true);
      return;
    }
    void onUpdateSetting('yaya_asr_mode', nextMode);
  };

  const handleSelectModel = async (meta: AsrPluginModelMeta) => {
    if (uninstallingId || downloadingId) return;
    if (!installedInfoMap.get(meta.id)?.ready) return;
    const isAlreadySelected = settings.yaya_asr_local_model === meta.id && asrMode === 'local';
    if (isAlreadySelected) return;
    const extra = asrMode !== 'local' ? { yaya_asr_mode: 'local' } : undefined;
    const ok = await onUpdateSetting('yaya_asr_local_model', meta.id, extra, {
      silentSuccess: true,
    });
    if (ok !== false) {
      showToast(t('已切换为 {name}', { name: meta.name }));
    }
  };

  const runDownloadModel = async (meta: AsrPluginModelMeta) => {
    if (downloadingId || uninstallingId) return;
    setDownloadingId(meta.id);
    setDlProgress({
      modelId: meta.id,
      phase: 'downloading',
      bytesRead: 0,
      totalBytes: meta.sizeBytes,
      progress: 0,
    });
    try {
      await downloadAsrPlugin(meta.id, meta.url, meta.sha256);
      const isAuxRole = meta.role === 'punctuation' || meta.role === 'vad';
      if (!isAuxRole) {
        await onUpdateSetting(
          'yaya_asr_local_model',
          meta.id,
          asrMode === 'off' ? { yaya_asr_mode: 'local' } : undefined,
          { silent: true },
        );
      }
      showToast(
        meta.role === 'punctuation'
          ? t('标点恢复插件已安装，离线转写将自动补全标点')
          : meta.role === 'vad'
            ? t('语音切分插件已安装，长语音将按自然停顿精准分片')
            : t('插件模型下载并校验完成'),
      );
      await refreshNativeState();
      onPluginChangedRef.current?.();
    } catch (err) {
      showToast(t('下载失败：{msg}', { msg: errorMessage(err) }));
    } finally {
      setDownloadingId('');
    }
  };

  const handleDownloadModel = (meta: AsrPluginModelMeta) => {
    if (downloadingId || uninstallingId) return;
    const isLarge = meta.sizeBytes >= 300 * 1024 * 1024;
    const lowRamForModel = Boolean(
      profile?.totalRamMb && meta.minRamMb > 0 && profile.totalRamMb < meta.minRamMb,
    );
    if (isLarge || lowRamForModel) {
      const sizeStr = formatBytes(meta.sizeBytes);
      const minRamGb = (meta.minRamMb / 1024).toFixed(0);
      const msg = lowRamForModel
        ? t(
            '该模型建议 {minRam} GB 以上运行内存（本机约 {ram} GB），且下载体积约 {size}，确定继续？',
            {
              minRam: minRamGb,
              ram: ramGb || '--',
              size: sizeStr,
            },
          )
        : t('该模型体积约 {size}，建议在 Wi‑Fi 下下载并预留充足存储空间，确定继续？', {
            size: sizeStr,
          });
      showDialog(meta.name, msg, [
        { text: t('取消'), style: 'cancel' },
        { text: t('继续下载'), onPress: () => void runDownloadModel(meta) },
      ]);
      return;
    }
    void runDownloadModel(meta);
  };

  const executeUninstallById = async (targetId: string, displayName: string, isAux = false) => {
    setUninstallingId(targetId);
    try {
      const res = await uninstallAsrPlugin(targetId);
      const refreshed = await refreshNativeState();
      const freshInstalled = refreshed?.status.installedModels || [];
      const catalog = refreshed?.models || models;
      if (!isAux) {
        const curSelected = String(
          useSettingsStore.getState().settings.yaya_asr_local_model || '',
        ).trim();
        if (curSelected === targetId) {
          const fallback = resolveActiveLocalAsrModel('', freshInstalled, catalog);
          await onUpdateSetting('yaya_asr_local_model', fallback, undefined, { silent: true });
        }
      }
      onPluginChangedRef.current?.();
      showToast(
        t('已移除 {name}，释放 {size}', {
          name: displayName,
          size: formatBytes(res.freedBytes),
        }),
      );
    } catch (e) {
      showToast(errorMessage(e));
    } finally {
      setUninstallingId('');
    }
  };

  const handleUninstallSingle = (meta: AsrPluginModelMeta) => {
    if (downloadingId || uninstallingId) return;
    showDialog(
      t('移除模型文件'),
      t('确定删除「{name}」本地文件并释放空间？', { name: meta.name }),
      [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('删除'),
          style: 'destructive',
          onPress: () => {
            void executeUninstallById(
              meta.id,
              meta.name,
              meta.role === 'punctuation' || meta.role === 'vad',
            );
          },
        },
      ],
    );
  };

  const handleUninstallOrphan = (orphanId: string) => {
    if (downloadingId || uninstallingId) return;
    const lower = orphanId.toLowerCase();
    const isAux =
      lower.startsWith('punct') ||
      lower.startsWith('vad') ||
      lower.includes('ten-vad') ||
      lower.includes('silero-vad') ||
      lower.includes('silero_vad');
    showDialog(t('移除模型文件'), t('确定删除「{name}」本地文件并释放空间？', { name: orphanId }), [
      { text: t('取消'), style: 'cancel' },
      {
        text: t('删除'),
        style: 'destructive',
        onPress: () => {
          void executeUninstallById(orphanId, orphanId, isAux);
        },
      },
    ]);
  };

  const asrModels = useMemo(
    () => models.filter((m) => m.role !== 'punctuation' && m.role !== 'vad'),
    [models],
  );
  const punctModels = useMemo(() => models.filter((m) => m.role === 'punctuation'), [models]);
  const vadModels = useMemo(() => models.filter((m) => m.role === 'vad'), [models]);
  const asrLanguage = normalizeAsrLanguage(settings.yaya_asr_language);
  const languageOptions = useMemo<Array<{ key: AsrLanguage; label: string }>>(
    () => [
      { key: 'auto', label: t('自动') },
      { key: 'zh', label: t('中文') },
      { key: 'yue', label: t('粤语') },
      { key: 'en', label: t('英语') },
      { key: 'ja', label: t('日语') },
      { key: 'ko', label: t('韩语') },
    ],
    [t],
  );
  const needsPunctRecommendation =
    asrMode === 'local' &&
    (settings.yaya_asr_local_model === 'firered-asr2-ctc-int8' ||
      settings.yaya_asr_local_model === 'zipformer-small') &&
    !installedInfoMap.get('punct-ct-transformer')?.ready;

  const handleUninstallAll = () => {
    if (downloadingId || uninstallingId) return;
    showDialog(
      t('卸载本地语音转文字插件'),
      t('将释放本地模型文件并关闭本地转文字引擎，确定卸载？'),
      [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('卸载'),
          style: 'destructive',
          onPress: () => {
            setUninstallingId('__all__');
            void uninstallAsrPlugin()
              .then(async (res) => {
                if (asrMode === 'local') {
                  await onUpdateSetting(
                    'yaya_asr_mode',
                    'off',
                    { yaya_asr_local_model: '' },
                    { silent: true },
                  );
                } else if (settings.yaya_asr_local_model) {
                  await onUpdateSetting('yaya_asr_local_model', '', undefined, { silent: true });
                }
                await refreshNativeState();
                onPluginChangedRef.current?.();
                showToast(t('已卸载插件，释放 {size}', { size: formatBytes(res.freedBytes) }));
              })
              .catch((e) => showToast(errorMessage(e)))
              .finally(() => setUninstallingId(''));
          },
        },
      ],
    );
  };

  const ramGb = profile?.totalRamMb ? (profile.totalRamMb / 1024).toFixed(1) : '';
  const hasAnyInstalled = pluginStatus.installedModels.length > 0 || pluginStatus.totalBytes > 0;
  const installedCount = pluginStatus.installedModels.length;
  const busyAny = Boolean(downloadingId) || Boolean(uninstallingId);

  const renderDownloadRow = (modelId: string) => {
    const pct = dlProgress?.modelId === modelId ? Math.round((dlProgress.progress || 0) * 100) : 0;
    return (
      <View style={styles.dlRow}>
        <ActivityIndicator size="small" color={palette.tint} />
        <Text style={[styles.dlLabel, { color: palette.tint }]}>
          {dlProgress?.phase === 'verifying'
            ? t('正在校验 SHA-256…')
            : dlProgress?.phase === 'extracting'
              ? t('正在解压模型…')
              : t('下载中 {pct}%', { pct })}
        </Text>
        <ScalePressable
          pressedScale={0.95}
          onPress={() => void cancelAsrPluginDownload()}
          style={[styles.smallBtn, { backgroundColor: palette.fill3 }]}
        >
          <Text style={[styles.smallBtnText, { color: palette.label }]}>{t('取消')}</Text>
        </ScalePressable>
      </View>
    );
  };

  const partialDownloadsMap = pluginStatus.partialDownloads || {};

  const handleClearPartial = (meta: AsrPluginModelMeta) => {
    if (downloadingId || uninstallingId) return;
    setUninstallingId(`partial:${meta.id}`);
    void clearAsrPartialDownload(meta.id)
      .then(async (res) => {
        await refreshNativeState();
        onPluginChangedRef.current?.();
        showToast(
          t('已清理缓存分片，释放 {size}', {
            size: formatBytes(res?.freedBytes || 0),
          }),
        );
      })
      .catch((e) => showToast(errorMessage(e)))
      .finally(() => setUninstallingId(''));
  };

  const renderDownloadAction = (
    meta: AsrPluginModelMeta,
    brokenPartial: boolean,
    partialBytes: number,
    defaultLabel: string,
    reinstallLabel: string,
  ) => {
    if (brokenPartial) {
      return (
        <>
          <ScalePressable
            pressedScale={0.96}
            disabled={busyAny || !isLocalAsrAvailable}
            onPress={() => handleDownloadModel(meta)}
            style={[
              styles.smallBtn,
              {
                backgroundColor: palette.tintSoft,
                opacity: busyAny || !isLocalAsrAvailable ? 0.55 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="refresh" size={14} color={palette.tint} />
            <Text style={[styles.smallBtnText, { color: palette.tint }]}>
              {reinstallLabel} ({formatBytes(meta.sizeBytes)})
            </Text>
          </ScalePressable>
          {renderDeleteButton(meta.id, () => handleUninstallSingle(meta))}
        </>
      );
    }
    if (partialBytes > 0) {
      const clearing = uninstallingId === `partial:${meta.id}`;
      return (
        <>
          <ScalePressable
            pressedScale={0.96}
            disabled={busyAny || !isLocalAsrAvailable}
            onPress={() => handleDownloadModel(meta)}
            style={[
              styles.smallBtn,
              {
                backgroundColor: palette.tintSoft,
                opacity: busyAny || !isLocalAsrAvailable ? 0.55 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="download-circle-outline" size={14} color={palette.tint} />
            <Text style={[styles.smallBtnText, { color: palette.tint }]}>
              {t('继续下载 ({size})', { size: formatBytes(partialBytes) })}
            </Text>
          </ScalePressable>
          <ScalePressable
            pressedScale={0.96}
            disabled={busyAny}
            onPress={() => handleClearPartial(meta)}
            style={[
              styles.smallBtn,
              styles.deleteModelBtn,
              { opacity: busyAny && !clearing ? 0.55 : 1 },
            ]}
          >
            {clearing ? (
              <ActivityIndicator size="small" color="#EF4444" />
            ) : (
              <MaterialCommunityIcons name="broom" size={14} color="#EF4444" />
            )}
            <Text style={[styles.smallBtnText, { color: '#EF4444' }]}>{t('清除缓存')}</Text>
          </ScalePressable>
        </>
      );
    }
    return (
      <ScalePressable
        pressedScale={0.96}
        disabled={busyAny || !isLocalAsrAvailable}
        onPress={() => handleDownloadModel(meta)}
        style={[
          styles.smallBtn,
          {
            backgroundColor: palette.tintSoft,
            opacity: busyAny || !isLocalAsrAvailable ? 0.55 : 1,
          },
        ]}
      >
        <MaterialCommunityIcons name="download-outline" size={14} color={palette.tint} />
        <Text style={[styles.smallBtnText, { color: palette.tint }]}>
          {defaultLabel} ({formatBytes(meta.sizeBytes)})
        </Text>
      </ScalePressable>
    );
  };

  const renderDeleteButton = (targetId: string, onPress: () => void) => {
    const isDeleting = uninstallingId === targetId;
    return (
      <ScalePressable
        pressedScale={0.96}
        disabled={busyAny}
        onPress={onPress}
        style={[
          styles.smallBtn,
          styles.deleteModelBtn,
          { opacity: busyAny && !isDeleting ? 0.55 : 1 },
        ]}
      >
        {isDeleting ? (
          <ActivityIndicator size="small" color="#EF4444" />
        ) : (
          <MaterialCommunityIcons name="trash-can-outline" size={14} color="#EF4444" />
        )}
        <Text style={[styles.smallBtnText, { color: '#EF4444' }]}>
          {isDeleting ? t('移除中…') : t('移除')}
        </Text>
      </ScalePressable>
    );
  };

  return (
    <View>
      {!hideTitle ? (
        <View style={styles.sectionTitleRow}>
          <View style={[styles.sectionIcon, { backgroundColor: palette.tintSoft }]}>
            <MaterialCommunityIcons name="text-to-speech" size={11} color={palette.tint} />
          </View>
          <Text style={[styles.sectionTitle, { color: palette.label }]}>{t('语音转文字')}</Text>
        </View>
      ) : null}

      <GlassSurface radius={22} role="card" frostedOnly style={styles.section}>
        <View style={styles.innerPad}>
          <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>
            {t('识别引擎模式')}
          </Text>
          <GlassSegmented
            options={[
              { key: 'off', label: t('关闭') },
              { key: 'local', label: t('本地插件') },
              { key: 'cloud', label: t('云端 API') },
            ]}
            value={asrMode}
            onChange={(k) => handleModeChange(k as AsrMode)}
            height={34}
            frostedOnly
          />
          <Text style={[styles.inlineNote, { color: palette.labelTertiary }]}>
            {t('开启后，房间、翻牌与私信语音条旁将出现「文」按钮，点击单条语音按需转写')}
          </Text>

          {asrMode === 'local' || asrMode === 'cloud' ? (
            <View style={styles.langBlock}>
              <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>
                {t('识别语言偏好')}
              </Text>
              <View style={styles.langChipRow}>
                {languageOptions.map((opt) => {
                  const active = asrLanguage === opt.key;
                  return (
                    <ScalePressable
                      key={opt.key}
                      pressedScale={0.95}
                      onPress={() => void onUpdateSetting('yaya_asr_language', opt.key)}
                      style={[
                        styles.langChip,
                        {
                          backgroundColor: active ? palette.tint : palette.fill2,
                          borderColor: active ? palette.tint : palette.innerStroke,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.langChipText,
                          { color: active ? palette.onTint : palette.labelSecondary },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </ScalePressable>
                  );
                })}
              </View>
              <Text style={[styles.inlineNote, { color: palette.labelTertiary, marginTop: 6 }]}>
                {t(
                  '对 FunASR-Nano / SenseVoice 与云端接口生效，可避免短语音误判语种（如粤语/普通话）',
                )}
              </Text>
            </View>
          ) : null}
        </View>

        {asrMode === 'local' || hasAnyInstalled ? (
          <>
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <View style={styles.innerPad}>
              <View style={styles.warnBox}>
                <MaterialCommunityIcons name="alert-outline" size={16} color="#D97706" />
                <Text style={[styles.warnText, { color: palette.labelSecondary }]}>
                  {t(
                    '提示：本地离线转文字效果可能不佳（尤其口音、唱歌或嘈杂环境），且推理时占用较多内存与 CPU；低性能 / 小内存设备请勿开启。',
                  )}
                </Text>
              </View>

              {profile ? (
                <Text style={[styles.inlineNote, { color: palette.labelTertiary, marginTop: 8 }]}>
                  {t('本机内存：{ram} GB · 核心数：{cores} · {tip}', {
                    ram: ramGb || '--',
                    cores: profile.cpuCores || '--',
                    tip:
                      profile.recommendedTier === 'not-recommended'
                        ? t('内存偏小，不建议开启本地识别')
                        : profile.recommendedTier === 'qwen3-asr-0.6b-int8'
                          ? t('旗舰大内存，推荐 Qwen3-ASR 0.6B（原生标点）或 FireRedASR2')
                          : profile.recommendedTier === 'firered-asr2-ctc-int8'
                            ? t('中高配内存，推荐极速高精度 FireRedASR2 + 标点插件')
                            : profile.recommendedTier === 'sensevoice-int8'
                              ? t('性能充足，可选 FireRedASR2 / SenseVoice / 轻量模型')
                              : t('建议优先使用轻量中文模型'),
                  })}
                </Text>
              ) : null}

              <View style={styles.modelList}>
                {asrModels.map((m) => {
                  const installedInfo = installedInfoMap.get(m.id);
                  const installed = Boolean(installedInfo?.ready);
                  const brokenPartial = Boolean(
                    installedInfo && !installedInfo.ready && installedInfo.sizeBytes > 0,
                  );
                  const partialBytes = !installed ? Number(partialDownloadsMap[m.id] || 0) : 0;
                  const isSelected = installed && settings.yaya_asr_local_model === m.id;
                  const isRecommended = profile?.recommendedTier === m.id;
                  const isDl = downloadingId === m.id;
                  const headContent = (
                    <>
                      <View style={{ flex: 1 }}>
                        <View style={styles.modelTitleRow}>
                          <Text style={[styles.modelName, { color: palette.label }]}>{m.name}</Text>
                          {isRecommended ? (
                            <View
                              style={[styles.recommendBadge, { backgroundColor: palette.tintSoft }]}
                            >
                              <Text style={[styles.recommendText, { color: palette.tint }]}>
                                {t('本机推荐')}
                              </Text>
                            </View>
                          ) : null}
                          {brokenPartial ? (
                            <View style={[styles.recommendBadge, styles.warnBadge]}>
                              <Text style={[styles.recommendText, styles.warnBadgeText]}>
                                {t('文件不完整')}
                              </Text>
                            </View>
                          ) : partialBytes > 0 ? (
                            <View
                              style={[styles.recommendBadge, { backgroundColor: palette.tintSoft }]}
                            >
                              <Text style={[styles.recommendText, { color: palette.tint }]}>
                                {t('已缓存 {size}', { size: formatBytes(partialBytes) })}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        <Text style={[styles.modelDesc, { color: palette.labelTertiary }]}>
                          {formatBytes(
                            installedInfo && installedInfo.sizeBytes > 0
                              ? installedInfo.sizeBytes
                              : m.sizeBytes,
                          )}{' '}
                          · {m.description}
                        </Text>
                      </View>
                      {installed ? (
                        <MaterialCommunityIcons
                          name={isSelected ? 'radiobox-marked' : 'radiobox-blank'}
                          size={20}
                          color={isSelected ? palette.tint : palette.labelTertiary}
                        />
                      ) : null}
                    </>
                  );
                  return (
                    <View
                      key={m.id}
                      style={[
                        styles.modelCard,
                        {
                          backgroundColor: palette.fill2,
                          borderColor: isSelected
                            ? palette.tint
                            : brokenPartial
                              ? '#D97706'
                              : palette.innerStroke,
                        },
                      ]}
                    >
                      {installed ? (
                        <ScalePressable
                          pressedScale={0.98}
                          activeOpacity={0.75}
                          disabled={busyAny}
                          onPress={() => void handleSelectModel(m)}
                          style={styles.modelHead}
                        >
                          {headContent}
                        </ScalePressable>
                      ) : (
                        <View style={styles.modelHead}>{headContent}</View>
                      )}
                      {isDl ? (
                        renderDownloadRow(m.id)
                      ) : (
                        <View style={styles.modelActionRow}>
                          {installed ? (
                            <>
                              <ScalePressable
                                pressedScale={0.96}
                                disabled={busyAny}
                                onPress={() => void handleSelectModel(m)}
                                style={[
                                  styles.smallBtn,
                                  {
                                    backgroundColor: isSelected ? palette.tint : palette.fill3,
                                    opacity: busyAny ? 0.6 : 1,
                                  },
                                ]}
                              >
                                <MaterialCommunityIcons
                                  name={isSelected ? 'check-circle' : 'swap-horizontal'}
                                  size={14}
                                  color={isSelected ? palette.onTint : palette.label}
                                />
                                <Text
                                  style={[
                                    styles.smallBtnText,
                                    { color: isSelected ? palette.onTint : palette.label },
                                  ]}
                                >
                                  {isSelected ? t('当前使用中') : t('切换使用')}
                                </Text>
                              </ScalePressable>
                              {renderDeleteButton(m.id, () => handleUninstallSingle(m))}
                            </>
                          ) : (
                            renderDownloadAction(
                              m,
                              brokenPartial,
                              partialBytes,
                              t('下载插件'),
                              t('重新下载'),
                            )
                          )}
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>

              {punctModels.length > 0 ? (
                <View style={styles.punctBlock}>
                  <Text style={[styles.punctHeading, { color: palette.labelSecondary }]}>
                    {t('标点恢复增强插件（配合 FireRed / SenseVoice / Zipformer 自动加标点）')}
                  </Text>
                  {needsPunctRecommendation ? (
                    <Text style={styles.punctRecommendTip}>
                      {t('当前所选模型不含内置标点，建议安装下方插件自动补全长句标点')}
                    </Text>
                  ) : null}
                  <View style={styles.modelList}>
                    {punctModels.map((m) => {
                      const installedInfo = installedInfoMap.get(m.id);
                      const installed = Boolean(installedInfo?.ready);
                      const brokenPartial = Boolean(
                        installedInfo && !installedInfo.ready && installedInfo.sizeBytes > 0,
                      );
                      const partialBytes = !installed ? Number(partialDownloadsMap[m.id] || 0) : 0;
                      const isDl = downloadingId === m.id;
                      return (
                        <View
                          key={m.id}
                          style={[
                            styles.modelCard,
                            {
                              backgroundColor: palette.fill2,
                              borderColor: installed
                                ? palette.tint
                                : brokenPartial
                                  ? '#D97706'
                                  : palette.innerStroke,
                            },
                          ]}
                        >
                          <View style={styles.modelHead}>
                            <View style={{ flex: 1 }}>
                              <View style={styles.modelTitleRow}>
                                <Text style={[styles.modelName, { color: palette.label }]}>
                                  {m.name}
                                </Text>
                                <View
                                  style={[
                                    styles.recommendBadge,
                                    { backgroundColor: palette.tintSoft },
                                  ]}
                                >
                                  <Text style={[styles.recommendText, { color: palette.tint }]}>
                                    {t('推荐加装')}
                                  </Text>
                                </View>
                                {brokenPartial ? (
                                  <View style={[styles.recommendBadge, styles.warnBadge]}>
                                    <Text style={[styles.recommendText, styles.warnBadgeText]}>
                                      {t('文件不完整')}
                                    </Text>
                                  </View>
                                ) : partialBytes > 0 ? (
                                  <View
                                    style={[
                                      styles.recommendBadge,
                                      { backgroundColor: palette.tintSoft },
                                    ]}
                                  >
                                    <Text style={[styles.recommendText, { color: palette.tint }]}>
                                      {t('已缓存 {size}', { size: formatBytes(partialBytes) })}
                                    </Text>
                                  </View>
                                ) : null}
                              </View>
                              <Text style={[styles.modelDesc, { color: palette.labelTertiary }]}>
                                {formatBytes(
                                  installedInfo && installedInfo.sizeBytes > 0
                                    ? installedInfo.sizeBytes
                                    : m.sizeBytes,
                                )}{' '}
                                · {m.description}
                              </Text>
                            </View>
                          </View>
                          {isDl ? (
                            renderDownloadRow(m.id)
                          ) : (
                            <View style={styles.modelActionRow}>
                              {installed ? (
                                <>
                                  <View
                                    style={[styles.smallBtn, { backgroundColor: palette.tintSoft }]}
                                  >
                                    <MaterialCommunityIcons
                                      name="check-circle-outline"
                                      size={14}
                                      color={palette.tint}
                                    />
                                    <Text style={[styles.smallBtnText, { color: palette.tint }]}>
                                      {t('已启用 · 自动补全标点')}
                                    </Text>
                                  </View>
                                  {renderDeleteButton(m.id, () => handleUninstallSingle(m))}
                                </>
                              ) : (
                                renderDownloadAction(
                                  m,
                                  brokenPartial,
                                  partialBytes,
                                  t('安装标点插件'),
                                  t('重新安装'),
                                )
                              )}
                            </View>
                          )}
                        </View>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {orphanModels.length > 0 ? (
                <View style={styles.modelList}>
                  {orphanModels.map((orphan) => (
                    <View
                      key={orphan.id}
                      style={[
                        styles.modelCard,
                        {
                          backgroundColor: palette.fill2,
                          borderColor: palette.innerStroke,
                        },
                      ]}
                    >
                      <View style={styles.modelHead}>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.modelName, { color: palette.label }]}>
                            {orphan.id}
                          </Text>
                          <Text style={[styles.modelDesc, { color: palette.labelTertiary }]}>
                            {formatBytes(orphan.sizeBytes)} · {t('本地已安装模型目录')}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.modelActionRow}>
                        {renderDeleteButton(orphan.id, () => handleUninstallOrphan(orphan.id))}
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}

              {vadModels.length > 0 ? (
                <View style={styles.punctBlock}>
                  <Text style={[styles.punctHeading, { color: palette.labelSecondary }]}>
                    {t('智能语音切分插件（长语音精准停顿分片）')}
                  </Text>
                  <View style={styles.modelList}>
                    {vadModels.map((m) => {
                      const installedInfo = installedInfoMap.get(m.id);
                      const installed = Boolean(installedInfo?.ready);
                      const brokenPartial = Boolean(
                        installedInfo && !installedInfo.ready && installedInfo.sizeBytes > 0,
                      );
                      const partialBytes = !installed ? Number(partialDownloadsMap[m.id] || 0) : 0;
                      const isDl = downloadingId === m.id;
                      return (
                        <View
                          key={m.id}
                          style={[
                            styles.modelCard,
                            {
                              backgroundColor: palette.fill2,
                              borderColor: installed
                                ? palette.tint
                                : brokenPartial
                                  ? '#D97706'
                                  : palette.innerStroke,
                            },
                          ]}
                        >
                          <View style={styles.modelHead}>
                            <View style={{ flex: 1 }}>
                              <View style={styles.modelTitleRow}>
                                <Text style={[styles.modelName, { color: palette.label }]}>
                                  {m.name}
                                </Text>
                                <View
                                  style={[
                                    styles.recommendBadge,
                                    { backgroundColor: palette.tintSoft },
                                  ]}
                                >
                                  <Text style={[styles.recommendText, { color: palette.tint }]}>
                                    {t('推荐加装')}
                                  </Text>
                                </View>
                                {brokenPartial ? (
                                  <View style={[styles.recommendBadge, styles.warnBadge]}>
                                    <Text style={[styles.recommendText, styles.warnBadgeText]}>
                                      {t('文件不完整')}
                                    </Text>
                                  </View>
                                ) : partialBytes > 0 ? (
                                  <View
                                    style={[
                                      styles.recommendBadge,
                                      { backgroundColor: palette.tintSoft },
                                    ]}
                                  >
                                    <Text style={[styles.recommendText, { color: palette.tint }]}>
                                      {t('已缓存 {size}', { size: formatBytes(partialBytes) })}
                                    </Text>
                                  </View>
                                ) : null}
                              </View>
                              <Text style={[styles.modelDesc, { color: palette.labelTertiary }]}>
                                {formatBytes(
                                  installedInfo && installedInfo.sizeBytes > 0
                                    ? installedInfo.sizeBytes
                                    : m.sizeBytes,
                                )}{' '}
                                · {m.description}
                              </Text>
                            </View>
                          </View>
                          {isDl ? (
                            renderDownloadRow(m.id)
                          ) : (
                            <View style={styles.modelActionRow}>
                              {installed ? (
                                <>
                                  <View
                                    style={[styles.smallBtn, { backgroundColor: palette.tintSoft }]}
                                  >
                                    <MaterialCommunityIcons
                                      name="check-circle-outline"
                                      size={14}
                                      color={palette.tint}
                                    />
                                    <Text style={[styles.smallBtnText, { color: palette.tint }]}>
                                      {t('已启用 · 长语音智能切分')}
                                    </Text>
                                  </View>
                                  {renderDeleteButton(m.id, () => handleUninstallSingle(m))}
                                </>
                              ) : (
                                renderDownloadAction(
                                  m,
                                  brokenPartial,
                                  partialBytes,
                                  t('安装切分插件'),
                                  t('重新安装'),
                                )
                              )}
                            </View>
                          )}
                        </View>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={styles.langBlock}>
                <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>
                  {t('本地识别热词（自定义成员名 / 专有名词）')}
                </Text>
                <View style={[styles.inputWrap, { backgroundColor: palette.fill2 }]}>
                  <TextInput
                    value={hotwordsDraft}
                    onChangeText={setHotwordsDraft}
                    placeholder={t('逗号分隔，如：袁一琦, 公演, 鸡腿')}
                    placeholderTextColor={palette.labelTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.inputField, { color: palette.label }]}
                  />
                  <ScalePressable
                    pressedScale={0.95}
                    onPress={() => {
                      const cleaned = hotwordsDraft.replace(/[\r\n\t]+/g, ' ').trim();
                      setHotwordsDraft(cleaned);
                      void onUpdateSetting('yaya_asr_hotwords', cleaned);
                    }}
                    style={[styles.saveKeyBtn, { backgroundColor: palette.tint }]}
                  >
                    <Text style={[styles.saveKeyText, { color: palette.onTint }]}>{t('保存')}</Text>
                  </ScalePressable>
                </View>
                <Text style={[styles.inlineNote, { color: palette.labelTertiary, marginTop: 6 }]}>
                  {t('仅在本地 Qwen3 / FunASR-Nano 推理时生效，自动附加已关注成员名，绝不上传云端')}
                </Text>
              </View>

              {hasAnyInstalled ? (
                <View style={styles.uninstallRow}>
                  <ScalePressable
                    pressedScale={0.96}
                    disabled={busyAny}
                    onPress={handleUninstallAll}
                    style={[
                      styles.uninstallBtn,
                      {
                        backgroundColor: palette.fill2,
                        opacity: busyAny && uninstallingId !== '__all__' ? 0.55 : 1,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons name="delete-sweep-outline" size={15} color="#EF4444" />
                    <Text style={[styles.uninstallText, { color: '#EF4444' }]}>
                      {uninstallingId === '__all__'
                        ? t('卸载中…')
                        : installedCount > 1
                          ? t('清空全部本地插件 ({size})', {
                              size: formatBytes(pluginStatus.totalBytes),
                            })
                          : t('卸载本地插件 ({size})', {
                              size: formatBytes(pluginStatus.totalBytes),
                            })}
                    </Text>
                  </ScalePressable>
                </View>
              ) : null}
            </View>
          </>
        ) : null}

        {asrMode === 'cloud' ? (
          <>
            <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
            <View style={styles.innerPad}>
              <View style={styles.consentStatusRow}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.rowLabel, { color: palette.label, marginBottom: 2 }]}>
                    {t('云端知情同意已确认')}
                  </Text>
                  <Text style={[styles.inlineNote, { color: palette.labelTertiary, marginTop: 0 }]}>
                    {t(
                      '设备直连您配置的第三方服务商，无开发者中转服务器，不收集或留存任何音频与私密内容',
                    )}
                  </Text>
                </View>
                <ScalePressable
                  pressedScale={0.95}
                  onPress={() => {
                    void onUpdateSetting('yaya_asr_mode', 'off', {
                      yaya_asr_cloud_consent_version: 0,
                    });
                    showToast(t('已撤回云端授权并关闭'));
                  }}
                  style={[styles.smallBtn, { backgroundColor: palette.fill2 }]}
                >
                  <Text style={[styles.smallBtnText, { color: palette.labelSecondary }]}>
                    {t('撤回并关闭')}
                  </Text>
                </ScalePressable>
              </View>

              <View style={[styles.privateGuardRow, { borderColor: palette.innerStroke }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.rowLabel, { color: palette.label, marginBottom: 2 }]}>
                    {t('翻牌 / 私信语音禁止上传云端')}
                  </Text>
                  <Text style={[styles.inlineNote, { color: palette.labelTertiary, marginTop: 0 }]}>
                    {t(
                      '推荐开启：仅允许公开房间语音上传云端，私密翻牌与私信仅限本地离线识别或禁止云端转写',
                    )}
                  </Text>
                </View>
                <GlassToggle
                  value={settings.yaya_asr_cloud_block_private !== false}
                  onValueChange={(v) => void onUpdateSetting('yaya_asr_cloud_block_private', !!v)}
                  accessibilityLabel={t('翻牌 / 私信语音禁止上传云端')}
                />
              </View>

              <Text style={[styles.rowLabel, { color: palette.labelSecondary, marginTop: 12 }]}>
                {t('云端服务商 (自带免费个人 Key)')}
              </Text>
              <GlassSegmented
                options={[
                  { key: 'siliconflow', label: t('硅基流动') },
                  { key: 'groq', label: 'Groq' },
                  { key: 'custom', label: t('自定义') },
                ]}
                value={cloudProvider}
                onChange={(k) => void onUpdateSetting('yaya_asr_cloud_provider', k)}
                height={34}
                frostedOnly
              />
              <Text style={[styles.inlineNote, { color: palette.labelTertiary }]}>
                {t(ASR_CLOUD_PROVIDERS[cloudProvider].hint)}
              </Text>

              {ASR_CLOUD_PROVIDERS[cloudProvider].models?.length ? (
                <View style={styles.langBlock}>
                  <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>
                    {t('云端识别模型')}
                  </Text>
                  <View style={styles.langChipRow}>
                    {ASR_CLOUD_PROVIDERS[cloudProvider].models?.map((m) => {
                      const activeModel = resolveCloudAsrEndpoint({
                        yaya_asr_cloud_provider: cloudProvider,
                        yaya_asr_cloud_model: settings.yaya_asr_cloud_model,
                      }).model;
                      const active = activeModel === m.id;
                      return (
                        <ScalePressable
                          key={m.id}
                          pressedScale={0.95}
                          onPress={() => void onUpdateSetting('yaya_asr_cloud_model', m.id)}
                          style={[
                            styles.langChip,
                            {
                              backgroundColor: active ? palette.tint : palette.fill2,
                              borderColor: active ? palette.tint : palette.innerStroke,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.langChipText,
                              { color: active ? palette.onTint : palette.labelSecondary },
                            ]}
                          >
                            {t(m.label)}
                          </Text>
                        </ScalePressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <Text style={[styles.rowLabel, { color: palette.labelSecondary, marginTop: 12 }]}>
                {t('个人 API Key（加密保存于本机）')}
              </Text>
              <View style={[styles.inputWrap, { backgroundColor: palette.fill2 }]}>
                <TextInput
                  value={apiKeyDraft}
                  onChangeText={setApiKeyDraft}
                  placeholder="sk-..."
                  placeholderTextColor={palette.labelTertiary}
                  secureTextEntry={!showKeyText}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.inputField, { color: palette.label }]}
                />
                <ScalePressable
                  pressedScale={0.92}
                  onPress={() => setShowKeyText((v) => !v)}
                  style={{ paddingHorizontal: 8 }}
                >
                  <MaterialCommunityIcons
                    name={showKeyText ? 'eye-off-outline' : 'eye-outline'}
                    size={18}
                    color={palette.labelSecondary}
                  />
                </ScalePressable>
                <ScalePressable
                  pressedScale={0.95}
                  onPress={() => {
                    const cleaned = apiKeyDraft
                      .trim()
                      .replace(/^Bearer\s+/i, '')
                      .replace(/^["']|["']$/g, '')
                      .replace(/[\r\n\t]+/g, '')
                      .trim();
                    setApiKeyDraft(cleaned);
                    void onUpdateSetting('yaya_asr_cloud_api_key', cleaned);
                  }}
                  style={[styles.saveKeyBtn, { backgroundColor: palette.tint }]}
                >
                  <Text style={[styles.saveKeyText, { color: palette.onTint }]}>{t('保存')}</Text>
                </ScalePressable>
              </View>

              {cloudProvider === 'custom' ? (
                <View style={styles.customFields}>
                  <TextInput
                    value={customUrlDraft}
                    onChangeText={setCustomUrlDraft}
                    placeholder="https://your-endpoint/v1/audio/transcriptions"
                    placeholderTextColor={palette.labelTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.customInput,
                      { backgroundColor: palette.fill2, color: palette.label },
                    ]}
                  />
                  <TextInput
                    value={customModelDraft}
                    onChangeText={setCustomModelDraft}
                    placeholder="whisper-1"
                    placeholderTextColor={palette.labelTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.customInput,
                      { backgroundColor: palette.fill2, color: palette.label },
                    ]}
                  />
                  <ScalePressable
                    pressedScale={0.97}
                    onPress={() =>
                      void onUpdateSetting('yaya_asr_cloud_base_url', customUrlDraft.trim(), {
                        yaya_asr_cloud_model: customModelDraft.trim(),
                      })
                    }
                    style={[
                      styles.smallBtn,
                      { backgroundColor: palette.tintSoft, alignSelf: 'flex-start' },
                    ]}
                  >
                    <Text style={[styles.smallBtnText, { color: palette.tint }]}>
                      {t('保存自定义接口配置')}
                    </Text>
                  </ScalePressable>
                </View>
              ) : null}
            </View>
          </>
        ) : null}
      </GlassSurface>

      <AsrCloudConsentModal
        visible={consentVisible}
        onCancel={() => setConsentVisible(false)}
        onConfirm={() => {
          setConsentVisible(false);
          void onUpdateSetting('yaya_asr_cloud_consent_version', ASR_CLOUD_CONSENT_VERSION, {
            yaya_asr_mode: 'cloud',
          });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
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
  section: { overflow: 'hidden' },
  innerPad: { padding: 16 },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 14 },
  rowLabel: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    lineHeight: 19,
    marginBottom: 6,
    fontWeight: '600',
  },
  inlineNote: {
    marginTop: 8,
    fontSize: 11,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  warnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    padding: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(217, 119, 6, 0.12)',
  },
  warnText: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 17,
  },
  modelList: {
    gap: 10,
    marginTop: 10,
  },
  modelCard: {
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  modelHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modelTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  recommendBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  warnBadge: {
    backgroundColor: 'rgba(217, 119, 6, 0.16)',
  },
  warnBadgeText: {
    color: '#D97706',
  },
  recommendText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  punctBlock: {
    marginTop: 14,
  },
  punctHeading: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 17,
  },
  punctRecommendTip: {
    marginTop: 4,
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 16,
    color: '#D97706',
  },
  langBlock: {
    marginTop: 12,
  },
  langChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  langChip: {
    height: 28,
    paddingHorizontal: 11,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  langChipText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  modelName: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  modelDesc: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    lineHeight: 16,
    marginTop: 2,
  },
  modelActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  deleteModelBtn: {
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
  },
  dlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dlLabel: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  smallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderCurve: 'continuous',
  },
  smallBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  uninstallRow: {
    marginTop: 12,
    flexDirection: 'row',
  },
  uninstallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  uninstallText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  consentStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  privateGuardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderCurve: 'continuous',
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 4,
  },
  inputField: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    fontFamily: fontFamily.system,
    paddingVertical: 6,
  },
  saveKeyBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 9,
    borderCurve: 'continuous',
  },
  saveKeyText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  customFields: {
    marginTop: 10,
    gap: 8,
  },
  customInput: {
    borderRadius: 12,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
});
