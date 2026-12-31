import * as FileSystem from 'expo-file-system/legacy';
import { create } from 'zustand';
import { ROOM_MEDIA_HEADERS } from '../native/MediaProbe';
import {
  type AsrTranscribePhase,
  type AsrTranscriptSegment,
  cleanupAsrTempFile,
  getAsrPluginStatus,
  isLocalAsrAvailable,
  prepareAudioForCloud,
  subscribeAsrTranscribeProgress,
  transcribeLocalAudio,
} from '../native/LocalAsr';
import { useMemberStore, useSettingsStore } from '../store';
import type { AppSettings } from '../types';
import { readFollowedIdsCache } from './followedIds';
import { saveSettings } from './settings';
import {
  type AsrScene,
  buildIdolAsrHotwords,
  cleanAsrTranscript,
  evaluateAsrPermission,
  normalizeAsrLanguage,
  resolveActiveLocalAsrModel,
  resolveCloudAsrEndpoint,
  resolveCloudAsrLanguageParam,
  resolveLocalAsrEngine,
} from '../utils/asrRules';
import { tokenHash } from '../utils/tokenHash';

export const ASR_MANIFEST_URL = 'https://dl.seine48.com/plugins/asr/manifest.json';

export interface AsrPluginModelMeta {
  id: string;
  name: string;
  engine:
    | 'qwen3-asr'
    | 'funasr-nano'
    | 'firered-ctc'
    | 'sensevoice'
    | 'zipformer-ctc'
    | 'ct-transformer'
    | 'ten-vad'
    | 'silero-vad';
  tier: 'flagship' | 'fast' | 'quality' | 'light' | 'punctuation' | 'vad';
  role?: 'asr' | 'punctuation' | 'vad';
  url: string;
  sha256: string;
  sizeBytes: number;
  minRamMb: number;
  modelFile: string;
  tokensFile: string;
  description: string;
}

export interface AsrManifest {
  version: number;
  updatedAt: string;
  models: AsrPluginModelMeta[];
}

export const FALLBACK_ASR_MANIFEST: AsrManifest = {
  version: 3,
  updatedAt: '2026-12-31',
  models: [
    {
      id: 'qwen3-asr-0.6b-int8',
      name: '旗舰语义大模型 (Qwen3-ASR 0.6B)',
      engine: 'qwen3-asr',
      tier: 'flagship',
      role: 'asr',
      url: 'https://dl.seine48.com/plugins/asr/qwen3-asr-0.6b-int8-20260325.zip',
      sha256: 'a3b01fb672528ad1a758d96bc26629a2193328165d588c3092941bf875e0396e',
      sizeBytes: 845161494,
      minRamMb: 10240,
      modelFile: 'encoder.int8.onnx',
      tokensFile: 'tokenizer',
      description:
        '30 语种 + 22 种中文方言，原生流畅标点 + 大模型上下文语义纠错与成员热词（建议 ≥12GB 内存旗舰机使用）',
    },
    {
      id: 'funasr-nano-int8',
      name: '语义大模型 (FunASR-Nano)',
      engine: 'funasr-nano',
      tier: 'flagship',
      role: 'asr',
      url: 'https://dl.seine48.com/plugins/asr/funasr-nano-int8-20251230.zip',
      sha256: '19bf069a215f1c5d51ac8a1ce860e47529b36a9a1268a83915edeb880ae6795e',
      sizeBytes: 821541863,
      minRamMb: 10240,
      modelFile: 'llm.int8.onnx',
      tokensFile: 'tokenizer',
      description:
        '阿里 FunASR 大模型，支持中/英/日与方言、原生标点、数字规整 (ITN) 与成员热词（建议 ≥12GB 内存旗舰机使用）',
    },
    {
      id: 'firered-asr2-ctc-int8',
      name: '极速高精度中文模型 (FireRedASR2 CTC)',
      engine: 'firered-ctc',
      tier: 'fast',
      role: 'asr',
      url: 'https://dl.seine48.com/plugins/asr/firered-asr2-ctc-zh-en-int8-20260225.zip',
      sha256: '3d76d36bf3db663769e82a3da5eb871c26165b53b0fa0fb341a61ba9ad7701d7',
      sizeBytes: 520863330,
      minRamMb: 6144,
      modelFile: 'model.int8.onnx',
      tokensFile: 'tokens.txt',
      description:
        '小红书 SOTA 中文 + 19 方言声学模型，非自回归 CTC 13 秒语音仅约 1~2 秒（建议配合下方标点恢复插件）',
    },
    {
      id: 'zipformer-small',
      name: '轻量中文流式模型 (Zipformer Small)',
      engine: 'zipformer-ctc',
      tier: 'light',
      role: 'asr',
      url: 'https://dl.seine48.com/plugins/asr/zipformer-small-ctc-zh-int8-20250401.zip',
      sha256: '353dc2306e350ab58963b34ddb1bc0cdf7596f41084650374c79a41208ea17d0',
      sizeBytes: 20422994,
      minRamMb: 4096,
      modelFile: 'model.int8.onnx',
      tokensFile: 'tokens.txt',
      description:
        '约 25 MB · 体积小、内存占用较低（仍建议 ≥4GB 内存设备启用，中文日常短语音可用）',
    },
    {
      id: 'sensevoice-int8',
      name: '高清多语种模型 (SenseVoice Int8)',
      engine: 'sensevoice',
      tier: 'quality',
      role: 'asr',
      url: 'https://dl.seine48.com/plugins/asr/sensevoice-multilingual-int8-20250909.zip',
      sha256: '93ed1471c51ac4ea8b62b63804290bb84317f4d940f06e0ad470d0915416cc06',
      sizeBytes: 164200927,
      minRamMb: 6144,
      modelFile: 'model.int8.onnx',
      tokensFile: 'tokens.txt',
      description:
        '识别率更佳，支持中/英/日/韩/粤与自动标点；加载约占 550MB+ 内存，仅建议高配设备开启',
    },
    {
      id: 'punct-ct-transformer',
      name: '中文标点恢复插件 (CT-Transformer)',
      engine: 'ct-transformer',
      tier: 'punctuation',
      role: 'punctuation',
      url: 'https://dl.seine48.com/plugins/asr/punct-ct-transformer-zh-en-int8-20240412.zip',
      sha256: 'ca1c31070181242344f189ee9cb70e2aa0dc7857d97a0b7528ec9557f7f50827',
      sizeBytes: 62031049,
      minRamMb: 4096,
      modelFile: 'model.int8.onnx',
      tokensFile: '',
      description:
        '自动为 FireRedASR2 / SenseVoice / Zipformer 离线转写结果补全中文标点（，。！？），独立轻巧易安装',
    },
    {
      id: 'vad-ten',
      name: '智能语音切分插件 (TEN-VAD)',
      engine: 'ten-vad',
      tier: 'vad',
      role: 'vad',
      url: 'https://dl.seine48.com/plugins/asr/ten-vad-v1.zip',
      sha256: '081084c8c2eda860cdb2444477738f95bbba31ab8ec978808a901592519b980d',
      sizeBytes: 288002,
      minRamMb: 2048,
      modelFile: 'ten-vad.onnx',
      tokensFile: '',
      description:
        '极轻约 300 KB · 替代长语音固定秒数硬切，按成员换气停顿精准分片并过滤静音，提升长语音转写准确率',
    },
  ],
};

export interface TranscriptCacheEntry {
  url: string;
  text: string;
  engine: 'local' | 'cloud';
  modelId?: string;
  elapsedMs?: number;
  segments?: AsrTranscriptSegment[];
  updatedAt: number;
}

export interface AsrLiveProgress {
  phase: AsrTranscribePhase;
  chunkIndex: number;
  totalChunks: number;
  partialText: string;
}

const CACHE_FILENAME = 'voice_asr_cache_v1.json';
const MAX_CACHE_ENTRIES = 1500;
const MAX_ERROR_ENTRIES = 200;
const PERSIST_DEBOUNCE_MS = 1_500;

function trimTranscriptMap(
  map: Record<string, TranscriptCacheEntry>,
): Record<string, TranscriptCacheEntry> {
  const keys = Object.keys(map);
  if (keys.length <= MAX_CACHE_ENTRIES) return map;
  const kept = Object.values(map)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_CACHE_ENTRIES);
  const trimmed: Record<string, TranscriptCacheEntry> = {};
  for (const item of kept) {
    trimmed[item.url] = item;
  }
  return trimmed;
}

interface VoiceAsrStoreState {
  loaded: boolean;
  transcriptsByUrl: Record<string, TranscriptCacheEntry>;
  loadingByUrl: Record<string, boolean>;
  errorByUrl: Record<string, string>;
  progressByUrl: Record<string, AsrLiveProgress>;
  hydrate: () => Promise<void>;
  setLoading: (url: string, loading: boolean) => void;
  setError: (url: string, msg: string) => void;
  setProgress: (url: string, progress: AsrLiveProgress | null) => void;
  saveTranscript: (
    url: string,
    text: string,
    engine: 'local' | 'cloud',
    modelId?: string,
    elapsedMs?: number,
    segments?: AsrTranscriptSegment[],
  ) => void;
  clearAll: () => Promise<void>;
}

function cacheFilePath(): string | null {
  const base = FileSystem.documentDirectory;
  if (!base) return null;
  return `${base}${CACHE_FILENAME}`;
}

let cacheWriteChain: Promise<unknown> = Promise.resolve();
let persistDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPersistMap: Record<string, TranscriptCacheEntry> | null = null;
let hydratedOnce = false;
let hydratePromise: Promise<void> | null = null;
let nativeProgressSubscribed = false;

function ensureNativeProgressListener(): void {
  if (nativeProgressSubscribed) return;
  nativeProgressSubscribed = true;
  subscribeAsrTranscribeProgress((ev) => {
    const u = String(ev?.audioUrl || '').trim();
    if (!u || !useVoiceAsrStore.getState().loadingByUrl[u]) return;
    const partialText = cleanAsrTranscript(ev?.partialText || '');
    useVoiceAsrStore.getState().setProgress(u, {
      phase: ev.phase,
      chunkIndex: Number(ev.chunkIndex) || 0,
      totalChunks: Number(ev.totalChunks) || 0,
      partialText,
    });
  });
}

function writeTranscriptMapNow(map: Record<string, TranscriptCacheEntry>): Promise<unknown> {
  const path = cacheFilePath();
  if (!path) return Promise.resolve();
  const entries = Object.values(map)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_CACHE_ENTRIES);
  cacheWriteChain = cacheWriteChain
    .catch(() => undefined)
    .then(() => FileSystem.writeAsStringAsync(path, JSON.stringify({ version: 1, entries })))
    .catch(() => undefined);
  return cacheWriteChain;
}

function schedulePersistTranscriptMap(map: Record<string, TranscriptCacheEntry>): void {
  pendingPersistMap = map;
  if (persistDebounceTimer) {
    clearTimeout(persistDebounceTimer);
  }
  const timer = setTimeout(() => {
    persistDebounceTimer = null;
    const nextMap = pendingPersistMap;
    pendingPersistMap = null;
    if (nextMap) {
      void writeTranscriptMapNow(nextMap);
    }
  }, PERSIST_DEBOUNCE_MS);
  (timer as { unref?: () => void }).unref?.();
  persistDebounceTimer = timer;
}

export async function flushVoiceAsrCache(): Promise<void> {
  if (persistDebounceTimer) {
    clearTimeout(persistDebounceTimer);
    persistDebounceTimer = null;
  }
  const nextMap = pendingPersistMap;
  pendingPersistMap = null;
  if (nextMap) {
    await writeTranscriptMapNow(nextMap);
  } else {
    await cacheWriteChain.catch(() => undefined);
  }
}

export const useVoiceAsrStore = create<VoiceAsrStoreState>((set, get) => ({
  loaded: false,
  transcriptsByUrl: {},
  loadingByUrl: {},
  errorByUrl: {},
  progressByUrl: {},

  hydrate: async () => {
    if (hydratedOnce) return;
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      try {
        const path = cacheFilePath();
        if (path) {
          const info = await FileSystem.getInfoAsync(path);
          if (info.exists) {
            const raw = await FileSystem.readAsStringAsync(path);
            const parsed = JSON.parse(raw) as { entries?: TranscriptCacheEntry[] };
            if (Array.isArray(parsed?.entries)) {
              const map: Record<string, TranscriptCacheEntry> = {};
              for (const item of parsed.entries) {
                const u = String(item?.url || '').trim();
                if (!u || !item?.text) continue;
                const segments = Array.isArray(item.segments)
                  ? item.segments
                      .filter(
                        (seg) =>
                          seg &&
                          typeof seg.startSec === 'number' &&
                          Number.isFinite(seg.startSec) &&
                          typeof seg.endSec === 'number' &&
                          Number.isFinite(seg.endSec) &&
                          typeof seg.text === 'string' &&
                          seg.text.trim().length > 0,
                      )
                      .map((seg) => ({
                        startSec: seg.startSec,
                        endSec: seg.endSec,
                        text: String(seg.text).trim(),
                      }))
                  : [];
                map[u] = {
                  url: u,
                  text: String(item.text),
                  engine: item.engine === 'cloud' ? 'cloud' : 'local',
                  ...(typeof item.modelId === 'string' && item.modelId.trim()
                    ? { modelId: item.modelId.trim() }
                    : {}),
                  ...(typeof item.elapsedMs === 'number' &&
                  Number.isFinite(item.elapsedMs) &&
                  item.elapsedMs > 0
                    ? { elapsedMs: Math.round(item.elapsedMs) }
                    : {}),
                  ...(segments.length > 0 ? { segments } : {}),
                  updatedAt: Number(item.updatedAt) || Date.now(),
                };
              }
              set({ transcriptsByUrl: trimTranscriptMap(map), loaded: true });
              hydratedOnce = true;
              return;
            }
          }
        }
      } catch {}
      set({ loaded: true });
      hydratedOnce = true;
    })();
    try {
      await hydratePromise;
    } finally {
      hydratePromise = null;
    }
  },

  setLoading: (url, loading) => {
    set((s) => {
      const next = { ...s.loadingByUrl };
      if (loading) next[url] = true;
      else delete next[url];
      return { loadingByUrl: next };
    });
  },

  setError: (url, msg) => {
    set((s) => {
      const next = { ...s.errorByUrl };
      if (msg) {
        delete next[url];
        next[url] = msg;
        const keys = Object.keys(next);
        if (keys.length > MAX_ERROR_ENTRIES) {
          for (let i = 0; i < keys.length - MAX_ERROR_ENTRIES; i += 1) {
            delete next[keys[i]];
          }
        }
      } else {
        delete next[url];
      }
      return { errorByUrl: next };
    });
  },

  setProgress: (url, progress) => {
    set((s) => {
      const next = { ...s.progressByUrl };
      if (progress) next[url] = progress;
      else delete next[url];
      return { progressByUrl: next };
    });
  },

  saveTranscript: (url, text, engine, modelId, elapsedMs, segments) => {
    const clean = String(url || '').trim();
    if (!clean) return;
    const validSegments = Array.isArray(segments)
      ? segments.filter(
          (seg) =>
            seg &&
            typeof seg.startSec === 'number' &&
            Number.isFinite(seg.startSec) &&
            typeof seg.endSec === 'number' &&
            Number.isFinite(seg.endSec) &&
            typeof seg.text === 'string' &&
            seg.text.trim().length > 0,
        )
      : [];
    const entry: TranscriptCacheEntry = {
      url: clean,
      text,
      engine,
      ...(modelId ? { modelId } : {}),
      ...(typeof elapsedMs === 'number' && Number.isFinite(elapsedMs) && elapsedMs > 0
        ? { elapsedMs: Math.round(elapsedMs) }
        : {}),
      ...(validSegments.length > 0 ? { segments: validSegments } : {}),
      updatedAt: Date.now(),
    };
    const nextMap = trimTranscriptMap({ ...get().transcriptsByUrl, [clean]: entry });
    const nextErr = { ...get().errorByUrl };
    delete nextErr[clean];
    set({ transcriptsByUrl: nextMap, errorByUrl: nextErr });
    schedulePersistTranscriptMap(nextMap);
  },

  clearAll: async () => {
    if (persistDebounceTimer) {
      clearTimeout(persistDebounceTimer);
      persistDebounceTimer = null;
    }
    pendingPersistMap = null;
    set({ transcriptsByUrl: {}, errorByUrl: {}, progressByUrl: {} });
    await cacheWriteChain.catch(() => undefined);
    const path = cacheFilePath();
    if (path) {
      await FileSystem.deleteAsync(path, { idempotent: true }).catch(() => {});
    }
  },
}));

export async function fetchAsrManifest(force = false): Promise<AsrManifest> {
  try {
    const res = await fetch(
      force ? `${ASR_MANIFEST_URL}?t=${Date.now()}` : ASR_MANIFEST_URL,
      force ? { cache: 'no-store' } : undefined,
    );
    if (!res.ok) return FALLBACK_ASR_MANIFEST;
    const data = (await res.json()) as Partial<AsrManifest>;
    if (!data || !Array.isArray(data.models) || data.models.length === 0) {
      return FALLBACK_ASR_MANIFEST;
    }
    return {
      version: Number(data.version) || 1,
      updatedAt: String(data.updatedAt || FALLBACK_ASR_MANIFEST.updatedAt),
      models: data.models as AsrPluginModelMeta[],
    };
  } catch {
    return FALLBACK_ASR_MANIFEST;
  }
}

export async function getVoiceAsrCacheStats(): Promise<{
  count: number;
  bytes: number;
}> {
  await useVoiceAsrStore.getState().hydrate();
  const count = Object.keys(useVoiceAsrStore.getState().transcriptsByUrl).length;
  const path = cacheFilePath();
  let bytes = 0;
  if (path) {
    try {
      const info = await FileSystem.getInfoAsync(path);
      if (info.exists && typeof (info as any).size === 'number') {
        bytes = (info as any).size;
      }
    } catch {}
  }
  return { count, bytes };
}

export async function clearVoiceAsrCache(): Promise<void> {
  await useVoiceAsrStore.getState().clearAll();
}

const inflightRequests = new Map<string, Promise<TranscriptCacheEntry>>();

function createAbortError(): Error {
  const err = new Error('转写已取消');
  err.name = 'AbortError';
  return err;
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function resolveUploadFileMeta(
  prepared: { fileUri: string; mimeType?: string; fileName?: string },
  audioUrl: string,
): { name: string; type: string } {
  const hint = String(prepared.fileName || prepared.fileUri || '').toLowerCase();
  const mimeRaw = String(prepared.mimeType || '').toLowerCase();
  let ext = '.wav';
  let type = prepared.mimeType || 'audio/wav';
  if (hint.endsWith('.m4a') || mimeRaw.includes('mp4') || mimeRaw.includes('m4a')) {
    ext = '.m4a';
    type = 'audio/mp4';
  } else if (hint.endsWith('.amr') || mimeRaw.includes('amr')) {
    ext = '.amr';
    type = 'audio/amr';
  } else if (hint.endsWith('.mp3') || mimeRaw.includes('mpeg') || mimeRaw.includes('mp3')) {
    ext = '.mp3';
    type = 'audio/mpeg';
  } else if (hint.endsWith('.wav') || mimeRaw.includes('wav')) {
    ext = '.wav';
    type = 'audio/wav';
  }
  return { name: `${tokenHash(audioUrl)}${ext}`, type };
}

function sanitizeUpstreamError(raw: string, status: number, apiKey: string): string {
  let msg = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  if (!msg) return `云端识别失败 (${status})`;
  if (apiKey) {
    msg = msg.split(apiKey).join('[REDACTED]');
  }
  msg = msg.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  msg = msg.replace(/https?:\/\/\S+/gi, '[URL]');
  if (msg.length > 160 || (/^[\[{]/.test(msg) && msg.length > 80)) {
    return `云端识别失败 (${status})`;
  }
  return msg;
}

async function requestCloudTranscription(
  audioUrl: string,
  endpoint: string,
  model: string,
  apiKey: string,
  language?: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw createAbortError();
  let preparedPath = '';
  const cleanApiKey = String(apiKey || '')
    .trim()
    .replace(/^Bearer\s+/i, '')
    .replace(/^["']|["']$/g, '')
    .trim();
  if (!cleanApiKey) {
    throw new Error('请先在「语音转文字设置」中填写云端 API Key');
  }
  if (!/^[!-~]+$/.test(cleanApiKey)) {
    throw new Error('云端 API Key 格式无效，请检查是否包含空格或换行');
  }
  try {
    // 先在本地转码为标准 16kHz 单声道 WAV，确保 .amr 语音也可被所有第三方 ASR 接收；
    // 请求仅携带单条音频二进制与模型名，绝不附带口袋48 Token、用户信息或翻牌问题文本。
    const prepared = await prepareAudioForCloud(audioUrl, ROOM_MEDIA_HEADERS);
    preparedPath = prepared.filePath;
    if (signal?.aborted) throw createAbortError();
    const cloudLang = resolveCloudAsrLanguageParam(language);
    const uploadMeta = resolveUploadFileMeta(prepared, audioUrl);

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (signal?.aborted) throw createAbortError();
      const form = new FormData();
      form.append('file', {
        uri: prepared.fileUri,
        type: uploadMeta.type,
        name: uploadMeta.name,
      } as any);
      form.append('model', model);
      form.append('response_format', 'json');
      if (cloudLang) {
        form.append('language', cloudLang);
      }

      const ctrl = new AbortController();
      const onCallerAbort = () => ctrl.abort();
      signal?.addEventListener('abort', onCallerAbort, { once: true });
      const timer = setTimeout(() => ctrl.abort(), 45000);
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cleanApiKey}`,
          },
          body: form,
          signal: ctrl.signal,
        });
        const rawText = await resp.text();
        if (!resp.ok) {
          let rawErr = '';
          try {
            const parsed = JSON.parse(rawText);
            const errMsg = parsed?.error?.message || parsed?.message;
            if (errMsg) rawErr = String(errMsg);
          } catch {}
          let msg = '';
          if (
            resp.status === 401 ||
            resp.status === 403 ||
            /token is invalid|invalid api key|incorrect api key|unauthorized/i.test(rawErr)
          ) {
            msg =
              '云端语音识别 API Key 无效或已过期，请在「语音转文字设置」检查 Key 或改用本地识别';
          } else {
            msg = sanitizeUpstreamError(rawErr, resp.status, cleanApiKey);
          }
          const err = new Error(msg) as Error & { retryable?: boolean };
          err.retryable = resp.status === 429 || resp.status >= 500;
          throw err;
        }
        let recognized = rawText;
        try {
          const parsed = JSON.parse(rawText);
          if (typeof parsed?.text === 'string') recognized = parsed.text;
          else if (typeof parsed?.result === 'string') recognized = parsed.result;
        } catch {}
        return cleanAsrTranscript(recognized);
      } catch (err: any) {
        if (signal?.aborted) throw createAbortError();
        const isAbortOrNetwork =
          err?.retryable === true ||
          (err?.retryable === undefined &&
            !(err instanceof Error && /\((4\d\d)\)/.test(err.message)));
        lastErr =
          err instanceof Error
            ? err
            : new Error(sanitizeUpstreamError(String(err || ''), 0, cleanApiKey));
        if (attempt === 0 && isAbortOrNetwork) {
          await abortableDelay(900, signal);
          continue;
        }
        throw lastErr;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onCallerAbort);
      }
    }
    throw lastErr || new Error('云端识别失败');
  } finally {
    if (preparedPath) {
      await cleanupAsrTempFile(preparedPath);
    }
  }
}

async function resolveLocalSessionHotwords(settings: AppSettings): Promise<string> {
  const p48Token = String(settings.p48Token || '').trim();
  const cached = await readFollowedIdsCache(p48Token).catch(() => ({
    ids: [] as string[],
    cached: false,
  }));
  const followedSet = new Set(cached.ids.map((id) => String(id)));
  const names = new Set<string>();
  if (followedSet.size > 0) {
    const members = useMemberStore.getState().members || [];
    for (const m of members) {
      if (!followedSet.has(String(m.id))) continue;
      const candidate = String(m.ownerName || '').trim();
      if (candidate) names.add(candidate);
    }
  }
  const sortedNames = Array.from(names).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return buildIdolAsrHotwords(sortedNames, 240, String(settings.yaya_asr_hotwords || ''));
}

export async function transcribeVoiceUrl(params: {
  url: string;
  scene: AsrScene;
  force?: boolean;
  signal?: AbortSignal;
}): Promise<TranscriptCacheEntry> {
  const cleanUrl = String(params.url || '').trim();
  if (!cleanUrl) throw new Error('语音地址无效');
  if (params.signal?.aborted) throw createAbortError();

  const store = useVoiceAsrStore.getState();
  await store.hydrate();
  if (params.signal?.aborted) throw createAbortError();

  if (!params.force) {
    const cached = useVoiceAsrStore.getState().transcriptsByUrl[cleanUrl];
    if (cached && cached.text) return cached;
  }

  const requestKey = `${params.scene}::${cleanUrl}`;
  const inflight = inflightRequests.get(requestKey);
  if (inflight) return inflight;

  const task = (async () => {
    const startedAt = Date.now();
    useVoiceAsrStore.getState().setError(cleanUrl, '');
    useVoiceAsrStore.getState().setProgress(cleanUrl, null);
    useVoiceAsrStore.getState().setLoading(cleanUrl, true);
    try {
      const settings = useSettingsStore.getState().settings;
      const perm = evaluateAsrPermission(settings, params.scene);
      if (!perm.allowed) {
        throw new Error(perm.message);
      }

      let finalText = '';
      let usedModelId = '';
      let elapsedMs = 0;
      let segments: AsrTranscriptSegment[] | undefined;
      if (perm.engine === 'local') {
        ensureNativeProgressListener();
        const configuredModelId = String(settings.yaya_asr_local_model || '').trim();
        let modelId = configuredModelId || 'zipformer-small';
        if (isLocalAsrAvailable) {
          const pluginStatus = await getAsrPluginStatus().catch(() => null);
          if (params.signal?.aborted) throw createAbortError();
          if (pluginStatus && Array.isArray(pluginStatus.installedModels)) {
            const resolvedId = resolveActiveLocalAsrModel(
              configuredModelId,
              pluginStatus.installedModels,
              FALLBACK_ASR_MANIFEST.models,
            );
            if (!resolvedId) {
              throw new Error('请先在「使用偏好 → 语音转文字」下载至少一个本地语音识别模型');
            }
            modelId = resolvedId;
            if (resolvedId !== settings.yaya_asr_local_model) {
              useSettingsStore.getState().setSettings({ yaya_asr_local_model: resolvedId });
              void saveSettings({ yaya_asr_local_model: resolvedId }).catch(() => {});
            }
          }
        }
        const engineType = resolveLocalAsrEngine(modelId);
        const asrLanguage = normalizeAsrLanguage(settings.yaya_asr_language);
        const hotwords =
          engineType === 'qwen3-asr' || engineType === 'funasr-nano'
            ? await resolveLocalSessionHotwords(settings)
            : '';
        if (params.signal?.aborted) throw createAbortError();
        const res = await transcribeLocalAudio(modelId, engineType, cleanUrl, ROOM_MEDIA_HEADERS, {
          hotwords,
          enablePunctuation: true,
          language: asrLanguage,
        });
        usedModelId = String(res.modelId || modelId).trim() || modelId;
        elapsedMs = Number(res.elapsedMs) > 0 ? Number(res.elapsedMs) : Date.now() - startedAt;
        finalText = cleanAsrTranscript(res.text);
        if (Array.isArray(res.segments) && res.segments.length > 0) {
          segments = res.segments;
        }
      } else {
        const { endpoint, model } = resolveCloudAsrEndpoint(settings);
        usedModelId = model;
        const apiKey = String(settings.yaya_asr_cloud_api_key || '').trim();
        finalText = await requestCloudTranscription(
          cleanUrl,
          endpoint,
          model,
          apiKey,
          settings.yaya_asr_language,
          params.signal,
        );
        elapsedMs = Date.now() - startedAt;
      }

      if (!finalText) {
        throw new Error('未识别出有效文字（音频可能过短、静音或噪音较大）');
      }

      useVoiceAsrStore
        .getState()
        .saveTranscript(cleanUrl, finalText, perm.engine, usedModelId, elapsedMs, segments);
      return useVoiceAsrStore.getState().transcriptsByUrl[cleanUrl];
    } catch (err: any) {
      const msg = String(err?.message || err || '转文字失败');
      useVoiceAsrStore.getState().setError(cleanUrl, msg);
      throw err;
    } finally {
      useVoiceAsrStore.getState().setProgress(cleanUrl, null);
      useVoiceAsrStore.getState().setLoading(cleanUrl, false);
      inflightRequests.delete(requestKey);
    }
  })();

  inflightRequests.set(requestKey, task);
  return task;
}
