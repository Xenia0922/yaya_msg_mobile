import AsyncStorage from '@react-native-async-storage/async-storage';
import { MUSIC_CONFIG_FALLBACK_URL, MUSIC_CONFIG_URL } from '../constants';
import { BUILD_R2_MUSIC_REFERER, BUILD_R2_MUSIC_UA } from '../constants/buildChannel';
import { exoSetR2MusicHeaders } from '../native/RadioExo';
import { fetchWithTimeout } from '../utils/network';

export interface R2MusicHeaderConfig {
  userAgent: string;
  referer: string;
  updatedAt: string;
}

export interface EffectiveR2MusicHeaders {
  userAgent: string;
  referer: string;
}

export const R2_MUSIC_CONFIG_STORAGE_KEY = 'yaya_r2_music_config_v1';
export const R2_MUSIC_CONFIG_TTL_MS = 30 * 60 * 1000;
export const R2_MUSIC_CONFIG_TIMEOUT_MS = 8000;
export const R2_MUSIC_UA_MAX_LEN = 200;
export const R2_MUSIC_REFERER_MAX_LEN = 256;

export function sanitizeMusicHeaderValue(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string' || maxLen <= 0) return '';
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) continue;
    out += raw[i];
  }
  return out.trim().slice(0, maxLen);
}

export function normalizeRemoteMusicConfig(raw: unknown): R2MusicHeaderConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const hasUa = typeof obj.userAgent === 'string';
  const hasRef = typeof obj.referer === 'string';
  const hasUpdatedAt = typeof obj.updatedAt === 'string';
  if (!hasUa && !hasRef && !hasUpdatedAt) return null;
  return {
    userAgent: sanitizeMusicHeaderValue(obj.userAgent, R2_MUSIC_UA_MAX_LEN),
    referer: sanitizeMusicHeaderValue(obj.referer, R2_MUSIC_REFERER_MAX_LEN),
    updatedAt: sanitizeMusicHeaderValue(obj.updatedAt, 64),
  };
}

export function resolveEffectiveMusicConfig(
  remote: Partial<R2MusicHeaderConfig> | null | undefined,
  buildDefaults?: { userAgent?: string; referer?: string },
): EffectiveR2MusicHeaders {
  const buildUa = sanitizeMusicHeaderValue(
    buildDefaults?.userAgent ?? BUILD_R2_MUSIC_UA,
    R2_MUSIC_UA_MAX_LEN,
  );
  const buildRef = sanitizeMusicHeaderValue(
    buildDefaults?.referer ?? BUILD_R2_MUSIC_REFERER,
    R2_MUSIC_REFERER_MAX_LEN,
  );
  const remoteUa = sanitizeMusicHeaderValue(remote?.userAgent, R2_MUSIC_UA_MAX_LEN);
  const remoteRef = sanitizeMusicHeaderValue(remote?.referer, R2_MUSIC_REFERER_MAX_LEN);
  return {
    userAgent: remoteUa || buildUa || '',
    referer: remoteRef || buildRef || '',
  };
}

let cachedRemoteConfig: R2MusicHeaderConfig | null = null;
let lastAppliedKey = '';
let nativeSynced = false;
let lastFetchAt = 0;
let inflightRefresh: Promise<EffectiveR2MusicHeaders> | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {}
  }
}

function applyEffectiveConfig(
  notifyIfChanged: boolean,
  forceNativePush = false,
): EffectiveR2MusicHeaders {
  const eff = resolveEffectiveMusicConfig(cachedRemoteConfig);
  const key = `${eff.userAgent}\n${eff.referer}`;
  const changed = key !== lastAppliedKey;
  if (changed || forceNativePush || !nativeSynced) {
    lastAppliedKey = key;
    nativeSynced = true;
    exoSetR2MusicHeaders(eff.userAgent, eff.referer);
  }
  if (changed && notifyIfChanged) {
    notifyListeners();
  }
  return eff;
}

export function getEffectiveR2MusicConfig(): EffectiveR2MusicHeaders {
  return resolveEffectiveMusicConfig(cachedRemoteConfig);
}

export function buildR2MusicRequestHeaders(defaultUa: string): Record<string, string> {
  const { userAgent, referer } = getEffectiveR2MusicConfig();
  const safeUa = userAgent || sanitizeMusicHeaderValue(defaultUa, R2_MUSIC_UA_MAX_LEN);
  const headers: Record<string, string> = {};
  if (safeUa) headers['User-Agent'] = safeUa;
  if (referer) headers.Referer = referer;
  return headers;
}

export function subscribeR2MusicConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function hydrateR2MusicConfig(): Promise<EffectiveR2MusicHeaders> {
  try {
    const raw = await AsyncStorage.getItem(R2_MUSIC_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      const normalized = normalizeRemoteMusicConfig(parsed);
      if (normalized) {
        cachedRemoteConfig = normalized;
      }
    }
  } catch {}
  return applyEffectiveConfig(true, true);
}

async function fetchRemoteConfigFromUrl(url: string): Promise<R2MusicHeaderConfig | null> {
  const sep = url.includes('?') ? '&' : '?';
  const resp = await fetchWithTimeout(
    `${url}${sep}t=${Date.now()}`,
    {},
    R2_MUSIC_CONFIG_TIMEOUT_MS,
  );
  if (!resp.ok) return null;
  const text = await resp.text();
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return normalizeRemoteMusicConfig(parsed);
  } catch {
    return null;
  }
}

export async function refreshR2MusicConfig(opts?: {
  force?: boolean;
}): Promise<EffectiveR2MusicHeaders> {
  if (!opts?.force && lastFetchAt > 0 && Date.now() - lastFetchAt < R2_MUSIC_CONFIG_TTL_MS) {
    return getEffectiveR2MusicConfig();
  }
  if (inflightRefresh) {
    return inflightRefresh;
  }
  const req = (async () => {
    let remote: R2MusicHeaderConfig | null = null;
    try {
      remote = await fetchRemoteConfigFromUrl(MUSIC_CONFIG_URL);
    } catch {
      remote = null;
    }
    if (!remote) {
      try {
        remote = await fetchRemoteConfigFromUrl(MUSIC_CONFIG_FALLBACK_URL);
      } catch {
        remote = null;
      }
    }
    if (remote) {
      cachedRemoteConfig = remote;
      lastFetchAt = Date.now();
      try {
        await AsyncStorage.setItem(R2_MUSIC_CONFIG_STORAGE_KEY, JSON.stringify(remote));
      } catch {}
      return applyEffectiveConfig(true, true);
    }
    return getEffectiveR2MusicConfig();
  })();
  inflightRefresh = req;
  try {
    return await req;
  } finally {
    if (inflightRefresh === req) {
      inflightRefresh = null;
    }
  }
}

export function resetR2MusicConfigForTest(): void {
  cachedRemoteConfig = null;
  lastAppliedKey = '';
  nativeSynced = false;
  lastFetchAt = 0;
  inflightRefresh = null;
  listeners.clear();
}
