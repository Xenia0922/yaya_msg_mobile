import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import Clipboard from '@react-native-clipboard/clipboard';
import { useSettingsStore } from '../store';
import type { AppSettings } from '../types';
import { normalizePocketToken } from '../utils/pocketToken';
import { scheduleRealtimePushSync } from './realtimePush';
import { resetAccountSession } from './sessionReset';
import { loadSettings, saveSettings } from './settings';
import { useRoomGroupsStore, type RoomGroup } from './roomGroups';
import { useStarredMessagesStore, type StarredMessage } from './starredMessages';
import { flushVoiceAsrCache, useVoiceAsrStore, type TranscriptCacheEntry } from './voiceAsr';
import {
  getRecentWatches,
  replaceRecentWatches,
  type RecentWatchEntry,
} from '../utils/resumePosition';

const forge = require('node-forge');

const PINNED_CONVS_KEY = 'yaya_pinned_convs';
const PBKDF2_ITERATIONS = 60000;
const MAX_BACKUP_TRANSCRIPTS = 500;
const SECRET_KEYS = [
  'p48Token',
  'p48DeviceId',
  'bilibiliCookie',
  'meet48Auth',
  'yaya_asr_cloud_api_key',
] as const;

export interface EncryptedSecretsEnvelope {
  alg: 'PBKDF2-SHA256+AES-256-GCM';
  iterations: number;
  saltB64: string;
  ivB64: string;
  tagB64: string;
  ciphertextB64: string;
}

export interface YayaBackupPayload {
  format: 'yaya-backup';
  version: 1;
  exportedAt: number;
  settings: Partial<AppSettings>;
  pinnedConvs: string[];
  roomGroups: RoomGroup[];
  starredMessages: StarredMessage[];
  recentWatches: RecentWatchEntry[];
  voiceTranscripts: TranscriptCacheEntry[];
  encryptedSecrets?: EncryptedSecretsEnvelope;
}

export interface BackupPreview {
  exportedAt: number;
  groups: number;
  starred: number;
  watches: number;
  transcripts: number;
  hasEncryptedSecrets: boolean;
}

export function encryptSecretsPayload(
  secrets: Record<string, unknown>,
  passphrase: string,
): EncryptedSecretsEnvelope {
  const pass = String(passphrase || '');
  if (pass.length < 6) {
    throw new Error('加密口令至少需要 6 位');
  }
  const saltBytes = forge.random.getBytesSync(16);
  const ivBytes = forge.random.getBytesSync(12);
  const keyBytes = forge.pkcs5.pbkdf2(pass, saltBytes, PBKDF2_ITERATIONS, 32, 'sha256');
  const cipher = forge.cipher.createCipher('AES-GCM', keyBytes);
  cipher.start({ iv: ivBytes, tagLength: 128 });
  cipher.update(forge.util.createBuffer(JSON.stringify(secrets), 'utf8'));
  if (!cipher.finish()) {
    throw new Error('凭证加密失败');
  }
  return {
    alg: 'PBKDF2-SHA256+AES-256-GCM',
    iterations: PBKDF2_ITERATIONS,
    saltB64: forge.util.encode64(saltBytes),
    ivB64: forge.util.encode64(ivBytes),
    tagB64: forge.util.encode64(cipher.mode.tag.getBytes()),
    ciphertextB64: forge.util.encode64(cipher.output.getBytes()),
  };
}

export function decryptSecretsPayload(
  env: EncryptedSecretsEnvelope,
  passphrase: string,
): Partial<AppSettings> {
  const pass = String(passphrase || '');
  if (!pass) throw new Error('请输入备份加密口令');
  if (env.alg !== 'PBKDF2-SHA256+AES-256-GCM') {
    throw new Error('不支持的凭证加密格式');
  }
  const iterations = Math.max(1000, Math.min(300000, Number(env.iterations) || PBKDF2_ITERATIONS));
  const saltBytes = forge.util.decode64(env.saltB64);
  const ivBytes = forge.util.decode64(env.ivB64);
  const tagBytes = forge.util.decode64(env.tagB64);
  const cipherBytes = forge.util.decode64(env.ciphertextB64);
  const keyBytes = forge.pkcs5.pbkdf2(pass, saltBytes, iterations, 32, 'sha256');

  const decipher = forge.cipher.createDecipher('AES-GCM', keyBytes);
  decipher.start({
    iv: forge.util.createBuffer(ivBytes),
    tagLength: 128,
    tag: forge.util.createBuffer(tagBytes),
  });
  decipher.update(forge.util.createBuffer(cipherBytes));
  if (!decipher.finish()) {
    throw new Error('口令不正确或凭证数据已损坏');
  }
  const jsonText = forge.util.decodeUtf8(decipher.output.getBytes());
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('凭证数据格式异常');
  }
  const out: Partial<AppSettings> = {};
  for (const key of SECRET_KEYS) {
    if (key in parsed) {
      (out as Record<string, unknown>)[key] = (parsed as Record<string, unknown>)[key];
    }
  }
  return out;
}

export async function createAppBackupJson(opts: {
  includeSecrets: boolean;
  passphrase?: string;
  includeTranscripts?: boolean;
}): Promise<{
  json: string;
  summary: { groups: number; starred: number; transcripts: number; hasSecrets: boolean };
}> {
  const [settings, pinnedRaw, watches] = await Promise.all([
    loadSettings(),
    AsyncStorage.getItem(PINNED_CONVS_KEY).catch(() => null),
    getRecentWatches().catch(() => [] as RecentWatchEntry[]),
    useRoomGroupsStore.getState().hydrate(),
    useStarredMessagesStore.getState().hydrate(),
    useVoiceAsrStore.getState().hydrate(),
  ]);

  let pinnedConvs: string[] = [];
  if (pinnedRaw) {
    try {
      const parsed = JSON.parse(pinnedRaw);
      if (Array.isArray(parsed)) {
        pinnedConvs = parsed.map((x) => String(x || '').trim()).filter(Boolean);
      }
    } catch {}
  }

  const cleanSettings: Partial<AppSettings> = { ...settings };
  const secretSlice: Record<string, unknown> = {};
  for (const key of SECRET_KEYS) {
    if ((cleanSettings as Record<string, unknown>)[key]) {
      secretSlice[key] = (cleanSettings as Record<string, unknown>)[key];
    }
    delete (cleanSettings as Record<string, unknown>)[key];
  }
  // 本地自定义背景为本机私有文件路径，跨机无效，避免带出失效绝对路径
  delete cleanSettings.customBackgroundFile;
  delete cleanSettings.customBackgroundUpdatedAt;

  const groups = useRoomGroupsStore.getState().groups;
  const starredMessages = useStarredMessagesStore
    .getState()
    .items.map(({ voiceLocalUri: _local, ...rest }) => rest);
  const includeTranscripts = opts.includeTranscripts !== false;
  const voiceTranscripts = includeTranscripts
    ? Object.values(useVoiceAsrStore.getState().transcriptsByUrl)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, MAX_BACKUP_TRANSCRIPTS)
    : [];

  let encryptedSecrets: EncryptedSecretsEnvelope | undefined;
  if (opts.includeSecrets) {
    encryptedSecrets = encryptSecretsPayload(secretSlice, opts.passphrase || '');
  }

  const payload: YayaBackupPayload = {
    format: 'yaya-backup',
    version: 1,
    exportedAt: Date.now(),
    settings: cleanSettings,
    pinnedConvs,
    roomGroups: groups,
    starredMessages,
    recentWatches: watches,
    voiceTranscripts,
    ...(encryptedSecrets ? { encryptedSecrets } : {}),
  };

  return {
    json: JSON.stringify(payload),
    summary: {
      groups: groups.length,
      starred: starredMessages.length,
      transcripts: voiceTranscripts.length,
      hasSecrets: Boolean(encryptedSecrets),
    },
  };
}

export async function shareAppBackupFile(json: string): Promise<'shared' | 'copied'> {
  const dir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
  if (dir && (await Sharing.isAvailableAsync().catch(() => false))) {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const uri = `${dir}yaya-backup-${stamp}.json`;
    await FileSystem.writeAsStringAsync(uri, json);
    await Sharing.shareAsync(uri, { mimeType: 'application/json' });
    return 'shared';
  }
  Clipboard.setString(json);
  return 'copied';
}

function parseValidatedBackup(rawText: string): YayaBackupPayload {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('请先粘贴备份内容');
  const parsed = JSON.parse(trimmed) as Partial<YayaBackupPayload>;
  if (!parsed || parsed.format !== 'yaya-backup' || parsed.version !== 1) {
    throw new Error('备份格式不匹配或版本不受支持');
  }
  return parsed as YayaBackupPayload;
}

export function parseBackupPreview(rawText: string): BackupPreview {
  const parsed = parseValidatedBackup(rawText);
  return {
    exportedAt: Number(parsed.exportedAt) || 0,
    groups: Array.isArray(parsed.roomGroups) ? parsed.roomGroups.length : 0,
    starred: Array.isArray(parsed.starredMessages) ? parsed.starredMessages.length : 0,
    watches: Array.isArray(parsed.recentWatches) ? parsed.recentWatches.length : 0,
    transcripts: Array.isArray(parsed.voiceTranscripts) ? parsed.voiceTranscripts.length : 0,
    hasEncryptedSecrets: Boolean(parsed.encryptedSecrets?.ciphertextB64),
  };
}

export async function restoreAppBackup(
  rawText: string,
  passphrase?: string,
): Promise<{
  restoredSettings: boolean;
  restoredSecrets: boolean;
  groups: number;
  starred: number;
  transcripts: number;
}> {
  const backup = parseValidatedBackup(rawText);

  let unlockedSecrets: Partial<AppSettings> = {};
  let restoredSecrets = false;
  if (backup.encryptedSecrets?.ciphertextB64) {
    unlockedSecrets = decryptSecretsPayload(backup.encryptedSecrets, passphrase || '');
    restoredSecrets = true;
  }

  const nextPartialSettings: Partial<AppSettings> = {
    ...(backup.settings && typeof backup.settings === 'object' ? backup.settings : {}),
  };
  for (const key of SECRET_KEYS) {
    delete (nextPartialSettings as Record<string, unknown>)[key];
  }
  delete nextPartialSettings.customBackgroundFile;
  delete nextPartialSettings.customBackgroundUpdatedAt;

  const prevToken = normalizePocketToken(useSettingsStore.getState().settings.p48Token);
  const mergedPatch: Partial<AppSettings> = {
    ...nextPartialSettings,
    ...(restoredSecrets ? unlockedSecrets : {}),
  };
  await saveSettings(mergedPatch);
  const updated = await loadSettings();
  useSettingsStore.getState().setSettings(updated);
  const nextToken = normalizePocketToken(updated.p48Token);
  if (prevToken !== nextToken) {
    resetAccountSession('备份恢复切号', { stopMusic: true });
    scheduleRealtimePushSync(0);
  }

  if (Array.isArray(backup.pinnedConvs)) {
    const cleanPinned = Array.from(
      new Set(backup.pinnedConvs.map((x) => String(x || '').trim()).filter(Boolean)),
    );
    await AsyncStorage.setItem(PINNED_CONVS_KEY, JSON.stringify(cleanPinned)).catch(() => {});
  }

  let groupCount = 0;
  if (Array.isArray(backup.roomGroups)) {
    await useRoomGroupsStore.getState().setGroups(backup.roomGroups);
    groupCount = useRoomGroupsStore.getState().groups.length;
  }

  let starredCount = 0;
  if (Array.isArray(backup.starredMessages)) {
    await useStarredMessagesStore.getState().replaceAll(backup.starredMessages);
    starredCount = useStarredMessagesStore.getState().items.length;
  }

  if (Array.isArray(backup.recentWatches)) {
    await replaceRecentWatches(backup.recentWatches);
  }

  let transcriptCount = 0;
  if (Array.isArray(backup.voiceTranscripts) && backup.voiceTranscripts.length > 0) {
    await useVoiceAsrStore.getState().hydrate();
    const store = useVoiceAsrStore.getState();
    for (const item of backup.voiceTranscripts) {
      const u = String(item?.url || '').trim();
      const text = String(item?.text || '').trim();
      if (!u || !text) continue;
      store.saveTranscript(
        u,
        text,
        item.engine === 'cloud' ? 'cloud' : 'local',
        item.modelId,
        item.elapsedMs,
        item.segments,
      );
      transcriptCount += 1;
    }
    await flushVoiceAsrCache();
  }

  return {
    restoredSettings: true,
    restoredSecrets,
    groups: groupCount,
    starred: starredCount,
    transcripts: transcriptCount,
  };
}
