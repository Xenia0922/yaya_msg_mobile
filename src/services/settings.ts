import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppSettings } from '../types';
import { logError } from '../utils/runtimeLog';
import { deleteCustomBackgroundFiles, migrateLegacyDataUriBackground } from './customBackground';
import { getSecret, setSecret, deleteSecret } from './secretStore';

const SETTINGS_KEY = 'yaya_settings';
let settingsCache: AppSettings | null = null;
let settingsLoadPromise: Promise<AppSettings> | null = null;
let settingsWriteChain: Promise<void> = Promise.resolve();
let settingsLoadFailed = false;

const unmigratedSecretFields = new Set<SecretField>();

type SecretField = 'p48Token' | 'bilibiliCookie' | 'meet48Auth' | 'yaya_asr_cloud_api_key';
const SECRET_FIELDS: SecretField[] = [
  'p48Token',
  'bilibiliCookie',
  'meet48Auth',
  'yaya_asr_cloud_api_key',
];

function encodeSecret(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return '';
  }
}

function decodeSecret(raw: string, isStringField: boolean): unknown {
  if (!raw) return isStringField ? '' : null;
  if (isStringField) return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  language: 'system',
  p48Token: '',
  p48DeviceId: '',
  p48ClientProfile: 'pocket48',
  bilibiliCookie: '',
  bilibiliUserInfo: null,
  msg_sort_order: 'desc',
  yaya_followed_custom_order: [],
  yaya_music_play_mode: 'sequential',
  yaya_music_volume: 0.7,
  yaya_music_cache_limit_mb: 300,
  yaya_music_minibar_enabled: true,
  yaya_audio_program_play_mode: 'sequential',
  yaya_auto_checkin_enabled: false,
  yaya_auto_checkin_last_date: '',
  yaya_auto_checkin_last_user: '',
  yaya_auto_area48_experience_enabled: false,
  yaya_auto_area48_experience_last_date: '',
  yaya_auto_area48_experience_last_user: '',
  yaya_trip_show_all: false,
  customBackgroundFile: '',
  customBackgroundUpdatedAt: 0,
  customAppName: '',
  donateQrImage: '',
  meet48Auth: null,
  pip_auto: false,

  yaya_send_nickname: '',
  yaya_send_avatar: '',

  yaya_send_level: '',
  yaya_send_roleid: '',
  yaya_send_session_role: '',
  yaya_send_vip: '',

  yaya_send_pfurl: '',
  yaya_send_teamlogo: '',
  yaya_send_is_star: '',
  yaya_send_badge: '',
  yaya_send_bubble_id: '0',

  yaya_live_effect_id: '',
  yaya_live_effect_name: '',
  yaya_live_bubble_id: '',
  yaya_live_bubble_name: '',
  yaya_pm_unread_badge: true,
  yaya_room_list_time: true,
  yaya_room_cache_limit_mb: 50,
  yaya_small_room_question_enabled: false,
  yaya_voice_autoplay_next: false,
  yaya_asr_mode: 'off',
  yaya_asr_local_model: 'zipformer-small',
  yaya_asr_language: 'auto',
  yaya_asr_hotwords: '',
  yaya_asr_cloud_provider: 'siliconflow',
  yaya_asr_cloud_base_url: '',
  yaya_asr_cloud_model: '',
  yaya_asr_cloud_api_key: '',
  yaya_asr_cloud_block_private: true,
  yaya_asr_cloud_consent_version: 0,
  yaya_flip_deadline_reminder: false,
  yaya_realtime_push_enabled: false,
  yaya_realtime_push_flip: true,
  yaya_realtime_push_pm: true,
  yaya_realtime_push_live: false,
  yaya_realtime_push_live_scope: 'followed',
  yaya_realtime_push_flip_interval_sec: 120,
  yaya_realtime_push_flip_pending_only: true,
  yaya_realtime_push_room: false,
  yaya_realtime_push_room_ids: [],
  yaya_realtime_push_group_ids: [],
  yaya_realtime_push_include_guest_idols: false,
  yaya_realtime_push_room_scopes: {},
  yaya_realtime_push_boot_autostart: false,
  yaya_realtime_push_quiet_hours: false,
  yaya_exclude_from_recents: false,
  yaya_auto_checkin_all_accounts: false,
  yaya_auto_checkin_batch_last_date: '',

  home_modules_order: [],
  home_modules_hidden: [],
  yaya_startup_tab: 'Home',
  yaya_media_default_scope: 'followed',
  yaya_media_last_group_id: 0,
  yaya_vod_playback_rate: 1,
};

export function normalizeStartupTab(value: unknown): 'Home' | 'Media' | 'Rooms' {
  return value === 'Media' || value === 'Rooms' ? value : 'Home';
}

export function normalizeMediaDefaultScope(value: unknown): 'followed' | 'all' | 'remember' {
  return value === 'all' || value === 'remember' ? value : 'followed';
}

export function normalizeMediaLastGroupId(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n)) return 0;
  return n === -1 || n === 0 || n === 1 || n === 2 || n === 3 || n === 4 || n === 6 ? n : 0;
}

export function clampVodPlaybackRate(rate: unknown): number {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(5, Math.max(0.5, n));
}

export async function loadSettings(): Promise<AppSettings> {
  if (settingsCache) return { ...settingsCache };
  if (settingsLoadPromise) return settingsLoadPromise.then((settings) => ({ ...settings }));

  settingsLoadPromise = (async () => {
    let settings: AppSettings = { ...DEFAULT_SETTINGS };
    let rawObj: Record<string, unknown> | null = null;
    try {
      const raw = await AsyncStorage.getItem(SETTINGS_KEY);
      if (raw) {
        rawObj = JSON.parse(raw) as Record<string, unknown>;
        settings = { ...DEFAULT_SETTINGS, ...rawObj } as AppSettings;
      }
      settings.yaya_vod_playback_rate = clampVodPlaybackRate(settings.yaya_vod_playback_rate);
      settings.yaya_startup_tab = normalizeStartupTab(settings.yaya_startup_tab);
      settings.yaya_media_default_scope = normalizeMediaDefaultScope(
        settings.yaya_media_default_scope,
      );
      settings.yaya_media_last_group_id = normalizeMediaLastGroupId(
        settings.yaya_media_last_group_id,
      );
      if (settings.language === 'zh-Hant') {
        settings.language = 'zh-TW';
      }
    } catch (e) {
      settingsLoadFailed = true;
      logError(e, 'settings.loadSettings');
    }

    const migratedFields = new Set<SecretField>();
    if (rawObj) {
      for (const f of SECRET_FIELDS) {
        const enc = encodeSecret(rawObj[f]);
        if (enc) {
          try {
            await setSecret(f, enc);
            delete rawObj[f];
            migratedFields.add(f);
            unmigratedSecretFields.delete(f);
          } catch (e) {
            unmigratedSecretFields.add(f);
            logError(e, `settings.migrateSecret.${f}`);
          }
        }
      }
      if (migratedFields.size > 0) {
        try {
          const persisted: Record<string, unknown> = { ...rawObj };
          for (const f of migratedFields) delete persisted[f];
          await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(persisted));
        } catch (e) {
          logError(e, 'settings.migrateSecrets');
        }
      }
    }

    const storedSecrets = await Promise.all(SECRET_FIELDS.map((f) => getSecret(f)));
    SECRET_FIELDS.forEach((f, index) => {
      const fromVault = decodeSecret(storedSecrets[index], f !== 'meet48Auth');
      const hasVaultVal = Boolean(storedSecrets[index]);
      const rawPlain = rawObj ? encodeSecret(rawObj[f]) : '';
      if (!hasVaultVal && rawPlain && !migratedFields.has(f)) {
        (settings as unknown as Record<string, unknown>)[f] = decodeSecret(
          rawPlain,
          f !== 'meet48Auth',
        );
        unmigratedSecretFields.add(f);
      } else {
        (settings as unknown as Record<string, unknown>)[f] = fromVault;
        if (hasVaultVal) unmigratedSecretFields.delete(f);
      }
    });

    settingsCache = settings;
    if (
      typeof settings.customBackgroundFile === 'string' &&
      settings.customBackgroundFile.startsWith('data:')
    ) {
      try {
        const migrated = await migrateLegacyDataUriBackground(settings.customBackgroundFile);
        if (migrated) {
          settings.customBackgroundFile = migrated;
          const persisted: Record<string, unknown> = { ...settings };
          for (const f of SECRET_FIELDS) {
            if (!unmigratedSecretFields.has(f)) delete persisted[f];
          }
          await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(persisted));
        }
      } catch (e) {
        logError(e, 'settings.migrateCustomBackground');
      }
    }
    return { ...settings };
  })();

  try {
    return await settingsLoadPromise;
  } finally {
    settingsLoadPromise = null;
  }
}

export async function saveSettings(settings: Partial<AppSettings>): Promise<void> {
  if (settingsLoadFailed) {
    throw new Error('设置读取失败，为防止覆盖原数据已拒绝保存；请重启应用后重试');
  }
  const operation = settingsWriteChain
    .catch(() => undefined)
    .then(async () => {
      const current = await loadSettings();
      const merged = { ...current, ...settings };
      merged.yaya_vod_playback_rate = clampVodPlaybackRate(merged.yaya_vod_playback_rate);
      merged.yaya_startup_tab = normalizeStartupTab(merged.yaya_startup_tab);
      merged.yaya_media_default_scope = normalizeMediaDefaultScope(merged.yaya_media_default_scope);
      merged.yaya_media_last_group_id = normalizeMediaLastGroupId(merged.yaya_media_last_group_id);
      if (merged.language === 'zh-Hant') {
        merged.language = 'zh-TW';
      }

      for (const f of SECRET_FIELDS) {
        const touched = Object.prototype.hasOwnProperty.call(settings, f);
        if (touched || unmigratedSecretFields.has(f)) {
          const enc = encodeSecret((merged as unknown as Record<string, unknown>)[f]);
          if (touched) {
            await setSecret(f, enc);
            unmigratedSecretFields.delete(f);
          } else if (enc) {
            try {
              await setSecret(f, enc);
              unmigratedSecretFields.delete(f);
            } catch (e) {
              logError(e, `settings.retryMigrateSecret.${f}`);
            }
          }
        }
      }
      const persisted: Record<string, unknown> = { ...merged };
      for (const f of SECRET_FIELDS) {
        if (!unmigratedSecretFields.has(f)) delete persisted[f];
      }
      await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(persisted));

      settingsCache = merged;
    });
  settingsWriteChain = operation;
  await operation;
}

export async function getSetting<K extends keyof AppSettings>(key: K): Promise<AppSettings[K]> {
  const settings = await loadSettings();
  return settings[key];
}

export async function setSetting<K extends keyof AppSettings>(
  key: K,
  value: AppSettings[K],
): Promise<void> {
  await saveSettings({ [key]: value });
}

export async function clearSettings(): Promise<void> {
  const operation = settingsWriteChain
    .catch(() => undefined)
    .then(async () => {
      await AsyncStorage.removeItem(SETTINGS_KEY);
      await deleteCustomBackgroundFiles().catch(() => {});

      for (const f of SECRET_FIELDS) {
        await deleteSecret(f);
      }
      unmigratedSecretFields.clear();

      settingsCache = { ...DEFAULT_SETTINGS };
      settingsLoadFailed = false;
    });
  settingsWriteChain = operation;
  await operation;
}
