import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import {
  createAppBackupJson,
  parseBackupPreview,
  restoreAppBackup,
  shareAppBackupFile,
} from '../services/appBackup';
import { useRoomGroupsStore } from '../services/roomGroups';
import { useStarredMessagesStore } from '../services/starredMessages';
import { useVoiceAsrStore } from '../services/voiceAsr';
import { useUiStore } from '../store';
import { fontFamily, usePalette } from '../theme';
import { errorMessage } from '../utils/data';
import { formatTimestamp } from '../utils/format';
import { GlassSegmented } from './GlassSegmented';
import { GlassToggle } from './GlassToggle';
import { ScalePressable } from './Motion';

export function BackupRestoreModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const kbHeight = useKeyboardHeight(visible);
  const showToast = useUiStore((s) => s.showToast);
  const groupsCount = useRoomGroupsStore((s) => s.groups.length);
  const starredCount = useStarredMessagesStore((s) => s.items.length);
  const transcriptCount = useVoiceAsrStore((s) => Object.keys(s.transcriptsByUrl).length);

  useEffect(() => {
    if (!visible) return;
    void useRoomGroupsStore.getState().hydrate();
    void useStarredMessagesStore.getState().hydrate();
    void useVoiceAsrStore.getState().hydrate();
  }, [visible]);

  const [tab, setTab] = useState<'export' | 'restore'>('export');
  const [includeTranscripts, setIncludeTranscripts] = useState(true);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [busy, setBusy] = useState(false);

  const [restoreInput, setRestoreInput] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');

  const parsedPreview = useMemo(() => {
    const raw = restoreInput.trim();
    if (!raw) return null;
    try {
      return { ok: true as const, data: parseBackupPreview(raw) };
    } catch (e) {
      return { ok: false as const, error: errorMessage(e) };
    }
  }, [restoreInput]);

  const handleExport = async (mode: 'file' | 'copy') => {
    if (busy) return;
    if (includeSecrets && exportPassphrase.length < 6) {
      showToast(t('加密口令至少需要 6 位'));
      return;
    }
    setBusy(true);
    try {
      const { json, summary } = await createAppBackupJson({
        includeSecrets,
        passphrase: exportPassphrase,
        includeTranscripts,
      });
      if (mode === 'copy') {
        Clipboard.setString(json);
        showToast(
          t('已复制备份数据（分组 {groups} · 收藏 {starred}）', {
            groups: summary.groups,
            starred: summary.starred,
          }),
        );
      } else {
        const res = await shareAppBackupFile(json);
        if (res === 'copied') {
          showToast(t('已复制备份文本到剪贴板'));
        }
      }
    } catch (e) {
      showToast(t('生成备份失败：{msg}', { msg: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await Clipboard.getString();
      if (!text.trim()) {
        showToast(t('剪贴板为空'));
        return;
      }
      setRestoreInput(text);
    } catch {
      showToast(t('读取剪贴板失败'));
    }
  };

  const handleRestore = async () => {
    if (busy) return;
    if (!restoreInput.trim()) {
      showToast(t('请先粘贴备份文本'));
      return;
    }
    if (parsedPreview?.ok && parsedPreview.data.hasEncryptedSecrets && !restorePassphrase) {
      showToast(t('请输入备份加密口令'));
      return;
    }
    setBusy(true);
    try {
      const res = await restoreAppBackup(restoreInput, restorePassphrase);
      showToast(
        res.restoredSecrets
          ? t('恢复成功：已恢复设置、分组与加密账号凭证')
          : t('恢复成功：已导入设置与 {count} 条收藏', { count: res.starred }),
      );
      setRestoreInput('');
      setRestorePassphrase('');
      onClose();
    } catch (e) {
      showToast(t('恢复失败：{msg}', { msg: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.shade}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View
          onStartShouldSetResponder={() => true}
          style={[
            styles.panel,
            {
              backgroundColor: palette.surfaceElevated,
              paddingBottom: kbHeight > 0 ? kbHeight + 12 : Math.max(20, insets.bottom + 12),
            },
          ]}
        >
          <View style={[styles.handleBar, { backgroundColor: palette.fill3 }]} />
          <View style={styles.header}>
            <Text style={[styles.title, { color: palette.label }]}>{t('配置备份与恢复')}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <MaterialCommunityIcons name="close" size={22} color={palette.labelSecondary} />
            </TouchableOpacity>
          </View>

          <GlassSegmented
            options={[
              { key: 'export', label: t('导出备份') },
              { key: 'restore', label: t('恢复备份') },
            ]}
            value={tab}
            onChange={(k) => setTab(k as 'export' | 'restore')}
            height={34}
            frostedOnly
          />

          <ScrollView
            style={styles.bodyScroll}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            {tab === 'export' ? (
              <View style={styles.tabContent}>
                <Text style={[styles.desc, { color: palette.labelSecondary }]}>
                  {t(
                    '打包偏好设置、自定义软件名、置顶与推单分组、消息收藏与近期观看进度，便于换机迁移。',
                  )}
                </Text>

                <View
                  style={[
                    styles.previewBox,
                    { backgroundColor: palette.fill2, borderColor: palette.innerStroke },
                  ]}
                >
                  <Text style={[styles.previewDetail, { color: palette.labelSecondary }]}>
                    {t('分组 {groups} · 收藏 {starred} · 转写 {transcripts}', {
                      groups: groupsCount,
                      starred: starredCount,
                      transcripts: includeTranscripts ? transcriptCount : 0,
                    })}
                  </Text>
                </View>

                <View
                  style={[
                    styles.toggleCard,
                    { backgroundColor: palette.fill2, borderColor: palette.innerStroke },
                  ]}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.toggleTitle, { color: palette.label }]}>
                      {t('包含语音转写缓存')}
                    </Text>
                    <Text style={[styles.toggleSub, { color: palette.labelTertiary }]}>
                      {t('保留近期最多 500 条语音识别结果')}
                    </Text>
                  </View>
                  <GlassToggle value={includeTranscripts} onValueChange={setIncludeTranscripts} />
                </View>

                <View
                  style={[
                    styles.toggleCard,
                    { backgroundColor: palette.fill2, borderColor: palette.innerStroke },
                  ]}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.toggleTitle, { color: palette.label }]}>
                      {t('加密包含账号凭证')}
                    </Text>
                    <Text style={[styles.toggleSub, { color: palette.labelTertiary }]}>
                      {t('默认不导出登录态；开启后使用 AES-256-GCM 口令加密')}
                    </Text>
                  </View>
                  <GlassToggle value={includeSecrets} onValueChange={setIncludeSecrets} />
                </View>

                {includeSecrets ? (
                  <TextInput
                    value={exportPassphrase}
                    onChangeText={setExportPassphrase}
                    placeholder={t('设置加密口令（至少 6 位，恢复时需填写）')}
                    placeholderTextColor={palette.labelTertiary}
                    secureTextEntry
                    style={[
                      styles.passInput,
                      {
                        color: palette.label,
                        backgroundColor: palette.fill2,
                        borderColor: palette.innerStroke,
                      },
                    ]}
                  />
                ) : null}

                <View style={styles.actionRow}>
                  <ScalePressable
                    pressedScale={0.96}
                    disabled={busy}
                    onPress={() => void handleExport('copy')}
                    style={[styles.secondaryBtn, { backgroundColor: palette.fill2 }]}
                  >
                    <MaterialCommunityIcons name="content-copy" size={16} color={palette.label} />
                    <Text style={[styles.secondaryBtnText, { color: palette.label }]}>
                      {t('复制文本')}
                    </Text>
                  </ScalePressable>
                  <ScalePressable
                    pressedScale={0.96}
                    disabled={busy}
                    onPress={() => void handleExport('file')}
                    style={[styles.primaryBtn, { backgroundColor: palette.tint }]}
                  >
                    {busy ? (
                      <ActivityIndicator size="small" color={palette.onTint} />
                    ) : (
                      <MaterialCommunityIcons
                        name="file-export-outline"
                        size={17}
                        color={palette.onTint}
                      />
                    )}
                    <Text style={[styles.primaryBtnText, { color: palette.onTint }]}>
                      {t('导出备份文件')}
                    </Text>
                  </ScalePressable>
                </View>
              </View>
            ) : (
              <View style={styles.tabContent}>
                <View style={styles.pasteRow}>
                  <Text style={[styles.desc, { color: palette.labelSecondary, flex: 1 }]}>
                    {t('粘贴备份 JSON 内容即可还原全部本地设置与收藏：')}
                  </Text>
                  <ScalePressable
                    pressedScale={0.95}
                    onPress={() => void handlePasteClipboard()}
                    style={[styles.pasteBtn, { backgroundColor: palette.tintSoft }]}
                  >
                    <Text style={[styles.pasteBtnText, { color: palette.tint }]}>
                      {t('从剪贴板粘贴')}
                    </Text>
                  </ScalePressable>
                  {restoreInput ? (
                    <ScalePressable
                      pressedScale={0.95}
                      onPress={() => {
                        setRestoreInput('');
                        setRestorePassphrase('');
                      }}
                      style={[styles.pasteBtn, { backgroundColor: palette.fill2 }]}
                    >
                      <Text style={[styles.pasteBtnText, { color: palette.labelSecondary }]}>
                        {t('清空')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                </View>

                <TextInput
                  value={restoreInput}
                  onChangeText={setRestoreInput}
                  multiline
                  placeholder={t('在此粘贴以 {"format":"yaya-backup"... 开头的备份内容')}
                  placeholderTextColor={palette.labelTertiary}
                  textAlignVertical="top"
                  style={[
                    styles.jsonInput,
                    {
                      color: palette.label,
                      backgroundColor: palette.fill2,
                      borderColor: palette.innerStroke,
                    },
                  ]}
                />

                {parsedPreview ? (
                  parsedPreview.ok ? (
                    <View
                      style={[
                        styles.previewBox,
                        { backgroundColor: palette.fill2, borderColor: palette.tint },
                      ]}
                    >
                      <Text style={[styles.previewTitle, { color: palette.tint }]}>
                        {t('已识别备份 · {time}', {
                          time: parsedPreview.data.exportedAt
                            ? formatTimestamp(parsedPreview.data.exportedAt)
                            : '--',
                        })}
                      </Text>
                      <Text style={[styles.previewDetail, { color: palette.labelSecondary }]}>
                        {t('分组 {groups} · 收藏 {starred} · 转写 {transcripts}', {
                          groups: parsedPreview.data.groups,
                          starred: parsedPreview.data.starred,
                          transcripts: parsedPreview.data.transcripts,
                        })}
                      </Text>
                    </View>
                  ) : (
                    <Text style={[styles.previewErr, { color: palette.danger }]}>
                      {parsedPreview.error}
                    </Text>
                  )
                ) : null}

                {parsedPreview?.ok && parsedPreview.data.hasEncryptedSecrets ? (
                  <TextInput
                    value={restorePassphrase}
                    onChangeText={setRestorePassphrase}
                    placeholder={t('该备份含加密凭证，请输入口令解锁')}
                    placeholderTextColor={palette.labelTertiary}
                    secureTextEntry
                    style={[
                      styles.passInput,
                      {
                        color: palette.label,
                        backgroundColor: palette.fill2,
                        borderColor: palette.innerStroke,
                      },
                    ]}
                  />
                ) : null}

                <ScalePressable
                  pressedScale={0.96}
                  disabled={busy || !parsedPreview?.ok}
                  onPress={() => void handleRestore()}
                  style={[
                    styles.primaryBtn,
                    styles.restoreConfirmBtn,
                    {
                      backgroundColor: palette.tint,
                      opacity: busy || !parsedPreview?.ok ? 0.55 : 1,
                    },
                  ]}
                >
                  {busy ? (
                    <ActivityIndicator size="small" color={palette.onTint} />
                  ) : (
                    <MaterialCommunityIcons
                      name="backup-restore"
                      size={18}
                      color={palette.onTint}
                    />
                  )}
                  <Text style={[styles.primaryBtnText, { color: palette.onTint }]}>
                    {t('立即恢复')}
                  </Text>
                </ScalePressable>
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  shade: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
  },
  panel: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderCurve: 'continuous',
    paddingTop: 12,
    paddingHorizontal: 16,
    maxHeight: '88%',
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    alignSelf: 'center',
    marginBottom: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  title: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  bodyScroll: {
    marginTop: 12,
  },
  tabContent: {
    gap: 10,
    paddingBottom: 12,
  },
  desc: {
    fontSize: 12,
    lineHeight: 18,
    fontFamily: fontFamily.system,
  },
  toggleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  toggleTitle: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  toggleSub: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  passInput: {
    height: 40,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 13,
    fontFamily: fontFamily.system,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  secondaryBtn: {
    flex: 1,
    height: 42,
    borderRadius: 13,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryBtnText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  primaryBtn: {
    flex: 1.4,
    height: 42,
    borderRadius: 13,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  primaryBtnText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  pasteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pasteBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  pasteBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  jsonInput: {
    minHeight: 110,
    maxHeight: 170,
    padding: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
  previewBox: {
    padding: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: 1,
    gap: 4,
  },
  previewTitle: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  previewDetail: {
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
  previewErr: {
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
  restoreConfirmBtn: {
    flex: 0,
    width: '100%',
    marginTop: 4,
  },
});
