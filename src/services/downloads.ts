import AsyncStorage from '@react-native-async-storage/async-storage';
import { USER_AGENT } from '../constants';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library';
import { logError } from '../utils/runtimeLog';
import {
  applyDownloadedExtension,
  isHlsStreamUrl,
  normalizeReplayStreamUrl,
} from '../utils/hlsParse';
import {
  Linking,
  Platform,
  NativeEventEmitter,
  NativeModules,
  DeviceEventEmitter,
} from 'react-native';

export type DownloadType = 'replay' | 'voice' | 'image' | 'video' | 'audio' | 'file';
export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'done' | 'failed';

export interface DownloadDanmakuEntry {
  time: number;
  text: string;
  nick?: string;
  userId?: string;
  avatar?: string;
  level?: number;
}

export interface DownloadReplayMeta {
  liveId?: string;
  title?: string;
  nickname?: string;
  avatar?: string;
  cover?: string;
  startTime?: string | number;
  durationSec?: number;
  danmakuUrl?: string;
  hostUserId?: string;
}

export interface DownloadItem {
  id: string;
  url: string;
  name: string;
  type: DownloadType;
  status: DownloadStatus;
  progress: number;
  localUri?: string;
  publicUri?: string;
  galleryUri?: string;
  galleryAssetId?: string;
  exportError?: string;
  error?: string;
  createdAt: number;
  totalBytes?: number;
  downloadedBytes?: number;
  resumeData?: string;
  cover?: string;
  nickname?: string;
  avatar?: string;
  liveId?: string;
  hostUserId?: string;
  startTime?: string | number;
  durationSec?: number;
  danmakuUrl?: string;
  danmakuLocalUri?: string;
  danmakuCount?: number;
  pinned?: boolean;
  streamMode?: 'big' | 'small';
}

const STORAGE_KEY = 'yaya_download_items_v1';
const DOWNLOAD_DIR = `${FileSystem.documentDirectory || ''}downloads/`;

const MAX_CACHE_BYTES = 4 * 1024 * 1024 * 1024;
let cachedDownloadItems: DownloadItem[] | null = null;
let hlsEmitterSingleton: NativeEventEmitter | null = null;

function getHlsEmitter() {
  if (
    Platform.OS === 'ios' &&
    NativeModules.HlsDownloader &&
    typeof NativeEventEmitter === 'function'
  ) {
    if (!hlsEmitterSingleton) {
      hlsEmitterSingleton = new NativeEventEmitter(NativeModules.HlsDownloader);
    }
    return hlsEmitterSingleton;
  }
  return DeviceEventEmitter;
}

export function peekDownloadItems(): DownloadItem[] | null {
  return cachedDownloadItems ? [...cachedDownloadItems] : null;
}

function sanitizeName(name: string) {
  return String(name || 'download')
    .replace(/[\\/:*?"<>|#%{}^~[\]`]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 96);
}

function extensionFromUrl(url: string, fallback: DownloadType) {
  if (isHlsStreamUrl(url)) return '.mp4';
  const clean = String(url || '')
    .split('?')[0]
    .split('#')[0];
  const match = clean.match(/\.([a-z0-9]{2,5})$/i);
  if (match) return `.${match[1].toLowerCase()}`;
  if (fallback === 'image') return '.jpg';
  if (fallback === 'voice' || fallback === 'audio') return '.m4a';
  if (fallback === 'video' || fallback === 'replay') return '.mp4';
  return '.bin';
}

function mimeTypeForDownload(name: string): string {
  const extension = name.toLowerCase().split('.').pop();
  const types: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    amr: 'audio/amr',
    wav: 'audio/wav',
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    ts: 'video/mp2t',
    mov: 'video/quicktime',
    pdf: 'application/pdf',
    json: 'application/json',
  };
  return types[extension || ''] || 'application/octet-stream';
}

async function exportToPublicDownloads(localUri: string, name: string): Promise<string> {
  const native = NativeModules.PublicDownloads;
  if (!native?.saveToDownloads) throw new Error('系统下载目录保存功能不可用，请更新应用');
  return native.saveToDownloads(localUri, name, mimeTypeForDownload(name));
}

async function tryExportToPublicDownloads(
  localUri: string,
  name: string,
): Promise<{ publicUri?: string; exportError?: string }> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return {};
  if (!NativeModules.PublicDownloads?.saveToDownloads) return {};
  try {
    return { publicUri: await exportToPublicDownloads(localUri, name) };
  } catch (error: any) {
    return { exportError: error?.message || String(error) };
  }
}

async function deletePublicCopy(uri?: string) {
  if (
    (Platform.OS !== 'android' && Platform.OS !== 'ios') ||
    !uri ||
    !NativeModules.PublicDownloads?.deletePublicDownload
  )
    return;
  await NativeModules.PublicDownloads.deletePublicDownload(uri).catch(() => undefined);
}

function buildGalleryUriFromAsset(asset: { id?: string; uri?: string } | null | undefined): {
  galleryUri?: string;
  galleryAssetId?: string;
} {
  if (!asset) return {};
  const galleryAssetId = asset.id ? String(asset.id) : undefined;
  const galleryUri =
    Platform.OS === 'android' && galleryAssetId
      ? `content://media/external/file/${galleryAssetId}`
      : asset.uri ||
        (galleryAssetId ? `content://media/external/file/${galleryAssetId}` : undefined);
  return {
    ...(galleryUri ? { galleryUri } : {}),
    ...(galleryAssetId ? { galleryAssetId } : {}),
  };
}

function resolveGalleryAssetId(item: {
  galleryAssetId?: string;
  galleryUri?: string;
}): string | null {
  if (item.galleryAssetId) return String(item.galleryAssetId);
  const uri = String(item.galleryUri || '').trim();
  if (!uri) return null;
  const androidMatch = uri.match(/\/file\/([^/?#]+)$/);
  if (androidMatch) return androidMatch[1];
  if (uri.startsWith('ph://')) return uri.slice(5);
  return null;
}

async function hasExistingGalleryAsset(item: {
  galleryAssetId?: string;
  galleryUri?: string;
}): Promise<boolean> {
  const assetId = resolveGalleryAssetId(item);
  const getAssetInfo = (MediaLibrary as any)?.getAssetInfoAsync;
  if (!assetId || typeof getAssetInfo !== 'function') return false;
  try {
    const info = await getAssetInfo(assetId);
    return Boolean(info && (info.id || info.uri || info.localUri));
  } catch {
    return false;
  }
}

async function ensureSavedToGallery(
  localOrSourceUri: string,
  existing?: { galleryAssetId?: string; galleryUri?: string },
): Promise<{ galleryUri?: string; galleryAssetId?: string }> {
  const { status } = await MediaLibrary.requestPermissionsAsync();
  if (status !== 'granted') {
    throw new Error('需要相册权限');
  }
  if (existing && (await hasExistingGalleryAsset(existing))) {
    return {
      ...(existing.galleryUri ? { galleryUri: existing.galleryUri } : {}),
      ...(existing.galleryAssetId ? { galleryAssetId: existing.galleryAssetId } : {}),
    };
  }
  const asset = await MediaLibrary.createAssetAsync(localOrSourceUri);
  return buildGalleryUriFromAsset(asset);
}

export function guessDownloadName(url: string, type: DownloadType, title?: string) {
  const fromUrl =
    String(url || '')
      .split('?')[0]
      .split('/')
      .pop() || '';
  let decodedFromUrl = fromUrl;
  try {
    decodedFromUrl = decodeURIComponent(fromUrl);
  } catch {
    decodedFromUrl = fromUrl;
  }
  const cleanTitle = String(title || '').trim();
  const base = sanitizeName(cleanTitle || decodedFromUrl || `${type}-${Date.now()}`);
  const hasExt = /\.[a-z0-9]{2,5}$/i.test(base);
  if (hasExt) {
    return /\.m3u8$/i.test(base) ? applyDownloadedExtension(base, '.mp4') : base;
  }
  return `${base}${extensionFromUrl(url, type)}`;
}

const downloadListeners = new Set<(items: DownloadItem[]) => void>();

export function subscribeDownloads(listener: (items: DownloadItem[]) => void): () => void {
  downloadListeners.add(listener);
  return () => {
    downloadListeners.delete(listener);
  };
}

function notifyDownloadListeners(items: DownloadItem[] | null) {
  if (!items || !downloadListeners.size) return;
  const snapshot = [...items];
  for (const listener of downloadListeners) {
    try {
      listener(snapshot);
    } catch {}
  }
}

export function peekDownloadByUrl(url: string): DownloadItem | null {
  const raw = String(url || '').trim();
  if (!raw || !cachedDownloadItems) return null;
  const normalized = normalizeReplayStreamUrl(raw);
  return cachedDownloadItems.find((i) => i.url === raw || i.url === normalized) || null;
}

export async function findDownloadByUrl(url: string): Promise<DownloadItem | null> {
  const raw = String(url || '').trim();
  if (!raw) return null;
  const normalized = normalizeReplayStreamUrl(raw);
  const items = await loadDownloadItems();
  return items.find((i) => i.url === raw || i.url === normalized) || null;
}

export async function loadDownloadItems(): Promise<DownloadItem[]> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  if (!raw) {
    cachedDownloadItems = [];
    return [];
  }
  try {
    const parsed = JSON.parse(raw);

    const items = Array.isArray(parsed) ? (parsed as DownloadItem[]) : [];
    cachedDownloadItems = items;
    return items;
  } catch {
    cachedDownloadItems = [];
    return [];
  }
}

async function loadDownloadItemsForWrite(): Promise<DownloadItem[]> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('下载记录损坏，已阻止覆盖');
  }
  if (!Array.isArray(parsed)) throw new Error('下载记录格式异常，已阻止覆盖');
  return parsed as DownloadItem[];
}

let recoveryPromise: Promise<void> | null = null;

async function inspectPartialFileBytes(localUri?: string): Promise<number> {
  if (!localUri) return 0;
  const info = await FileSystem.getInfoAsync(localUri).catch(() => null);
  return info && info.exists && typeof info.size === 'number' && info.size > 0 ? info.size : 0;
}

function cleanupHlsTemp(id: string) {
  try {
    NativeModules.HlsDownloader?.cleanupTask?.(id);
  } catch {}
}

export function recoverInterruptedDownloads(): Promise<void> {
  if (recoveryPromise) return recoveryPromise;
  recoveryPromise = withDownloadWrite(async () => {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(parsed)) return;
    let changed = false;
    const items = await Promise.all(
      parsed.map(async (item: DownloadItem) => {
        if (
          (item?.status !== 'downloading' && item?.status !== 'queued') ||
          isActiveDownload(item.id)
        ) {
          return item;
        }
        changed = true;
        const isHls = isHlsStreamUrl(item.url);
        if (!isHls && item.localUri) {
          const partialBytes = await inspectPartialFileBytes(item.localUri);
          if (partialBytes > 0) {
            const totalBytes = Number(item.totalBytes) || 0;
            const downloadedBytes = Math.max(Number(item.downloadedBytes) || 0, partialBytes);
            const progress =
              totalBytes > 0
                ? Math.min(0.99, downloadedBytes / totalBytes)
                : Number(item.progress) || 0;
            return {
              ...item,
              status: 'paused' as const,
              error: undefined,
              localUri: item.localUri,
              resumeData: item.resumeData || String(partialBytes),
              downloadedBytes,
              progress,
            };
          }
        }
        return {
          ...item,
          status: 'paused' as const,
          error: undefined,
          ...(isHls ? {} : { resumeData: undefined }),
        };
      }),
    );
    if (changed) await saveDownloadItems(items);
  });
  return recoveryPromise;
}

export async function saveDownloadItems(items: DownloadItem[], notify = true) {
  cachedDownloadItems = [...items];
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  if (notify) notifyDownloadListeners(cachedDownloadItems);
}

let downloadWriteChain: Promise<unknown> = Promise.resolve();
function withDownloadWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = downloadWriteChain.then(fn);
  downloadWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

const urlEnqueueChains = new Map<string, Promise<unknown>>();
function withUrlEnqueueLock<T>(url: string, fn: () => Promise<T>): Promise<T> {
  const prev = urlEnqueueChains.get(url) ?? Promise.resolve();
  const run = prev.then(fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  urlEnqueueChains.set(url, settled);
  void settled.then(() => {
    if (urlEnqueueChains.get(url) === settled) {
      urlEnqueueChains.delete(url);
    }
  });
  return run;
}

const activeDownloadIds = new Set<string>();
const activeCancelHandlers = new Map<string, () => Promise<void> | void>();
const activePauseHandlers = new Map<string, () => Promise<void> | void>();
const activeTaskPromises = new Map<string, Promise<unknown>>();

const MAX_CONCURRENT_DOWNLOADS = 2;
const PROGRESS_UI_NOTIFY_MS = 300;
const PROGRESS_PERSIST_MS = 2500;
const DANMAKU_FINALIZE_TIMEOUT_MS = 15000;

type SlotWaiter = { resolve: () => void; cancelled: boolean };
let runningDownloadCount = 0;
const downloadSlotWaiters: SlotWaiter[] = [];

function acquireDownloadSlot(
  registerWaitCancel?: (cancelWait: () => void) => void,
): Promise<boolean> {
  if (runningDownloadCount < MAX_CONCURRENT_DOWNLOADS) {
    runningDownloadCount += 1;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const waiter: SlotWaiter = {
      resolve: () => resolve(true),
      cancelled: false,
    };
    downloadSlotWaiters.push(waiter);
    registerWaitCancel?.(() => {
      if (waiter.cancelled) return;
      waiter.cancelled = true;
      const idx = downloadSlotWaiters.indexOf(waiter);
      if (idx >= 0) downloadSlotWaiters.splice(idx, 1);
      resolve(false);
    });
  });
}

function releaseDownloadSlot(): void {
  while (downloadSlotWaiters.length > 0) {
    const next = downloadSlotWaiters.shift()!;
    if (!next.cancelled) {
      // 直接把刚空出的槽位交给下一个等待者，计数保持不变。
      next.resolve();
      return;
    }
  }
  runningDownloadCount = Math.max(0, runningDownloadCount - 1);
}

/** 带超时的 Promise.race 包装：超时/失败都返回 fallback，永远不 reject。 */
function resolveWithTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  const guarded = promise.catch(() => fallback);
  return Promise.race([guarded, timeout]).then((value) => {
    if (timer) clearTimeout(timer);
    return value;
  });
}

function isActiveDownload(id: string) {
  return activeDownloadIds.has(id);
}

function updateItem(
  id: string,
  patch: Partial<DownloadItem>,
  notify = true,
): Promise<DownloadItem[]> {
  return withDownloadWrite(async () => {
    const items = await loadDownloadItemsForWrite();
    const next = items.map((item) => (item.id === id ? { ...item, ...patch } : item));
    await saveDownloadItems(next, notify);
    return next;
  });
}

async function writeDanmakuSidecarFile(
  id: string,
  entries: DownloadDanmakuEntry[] | null | undefined,
): Promise<{ danmakuLocalUri?: string; danmakuCount?: number }> {
  if (!entries || !entries.length) return {};
  const writer = (FileSystem as any).writeAsStringAsync;
  if (typeof writer !== 'function') return { danmakuCount: entries.length };
  const path = `${DOWNLOAD_DIR}${id}-danmaku.json`;
  try {
    await writer(path, JSON.stringify(entries));
    return { danmakuLocalUri: path, danmakuCount: entries.length };
  } catch {
    return {};
  }
}

async function countLocalDanmakuSidecar(uri: string): Promise<number> {
  try {
    const reader = (FileSystem as any).readAsStringAsync;
    if (typeof reader !== 'function') return 0;
    const raw = await reader(uri);
    if (!raw || !raw.trim()) return 0;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export async function attachDanmakuToDownload(
  id: string,
  entries: DownloadDanmakuEntry[],
  extraMeta?: { liveId?: string; danmakuUrl?: string },
): Promise<string | undefined> {
  const saved = await writeDanmakuSidecarFile(id, entries);
  if (!saved.danmakuLocalUri) return undefined;
  await updateItem(id, {
    ...saved,
    ...(extraMeta?.liveId ? { liveId: extraMeta.liveId } : {}),
    ...(extraMeta?.danmakuUrl ? { danmakuUrl: extraMeta.danmakuUrl } : {}),
  }).catch(() => undefined);
  return saved.danmakuLocalUri;
}

interface DownloadExecutionOptions {
  localUri: string;
  replaced?: DownloadItem[];
  danmakuItems?: DownloadDanmakuEntry[];
  resolveDanmaku?: () => Promise<DownloadDanmakuEntry[] | null>;
  onProgress?: (item: DownloadItem) => void;
}

function executeDownloadTask(
  item: DownloadItem,
  options: DownloadExecutionOptions,
): Promise<DownloadItem> {
  const { localUri, onProgress } = options;
  const url = normalizeReplayStreamUrl(item.url) || item.url;
  const type = item.type;
  const isHls = isHlsStreamUrl(url);
  let replaced = options.replaced ? [...options.replaced] : [];

  activeDownloadIds.add(item.id);
  let cancelled = false;
  let pauseRequested = false;
  let httpErrorStatus = false;
  let pausedResumeData: string | undefined;
  let cancelQueueWait: (() => void) | null = null;
  let lastKnownBytes = Number(item.downloadedBytes) || 0;
  let lastKnownTotal = Number(item.totalBytes) || 0;
  let lastKnownProgress = Number(item.progress) || 0;
  let resumable: {
    downloadAsync?: () => Promise<any>;
    pauseAsync?: () => Promise<{ resumeData?: string } | unknown>;
  } | null = null;
  let hlsSub: { remove?: () => void } | null = null;

  const cancel = async () => {
    cancelled = true;
    cancelQueueWait?.();
    try {
      await resumable?.pauseAsync?.();
    } catch {}
    if (isHls) {
      try {
        NativeModules.HlsDownloader?.cancelDownload?.(item.id);
      } catch {}
    }
  };
  const pause = async () => {
    pauseRequested = true;
    cancelQueueWait?.();
    if (resumable?.pauseAsync) {
      try {
        const pausedState: any = await resumable.pauseAsync();
        if (pausedState && typeof pausedState === 'object' && pausedState.resumeData) {
          pausedResumeData = String(pausedState.resumeData);
        }
      } catch {}
    }
    if (isHls) {
      try {
        NativeModules.HlsDownloader?.pauseDownload?.(item.id);
      } catch {}
    }
  };
  activeCancelHandlers.set(item.id, cancel);
  activePauseHandlers.set(item.id, pause);

  const restoreReplacedItems = async () => {
    // 只恢复真正拥有离线文件的旧完成任务；旧的失败/进行中记录没有保留价值。
    const restorable = replaced.filter((old) => old.status === 'done');
    if (!restorable.length) return;
    await withDownloadWrite(async () => {
      const items = await loadDownloadItemsForWrite();
      const ids = new Set(items.map((entry) => entry.id));
      const missing = restorable.filter((old) => !ids.has(old.id));
      if (!missing.length) return;
      await saveDownloadItems([...missing, ...items]);
    }).catch(() => undefined);
  };

  const cleanupReplacedArtifacts = async (done: {
    localUri?: string;
    publicUri?: string;
    danmakuLocalUri?: string;
  }) => {
    const oldItems = replaced;
    replaced = [];
    await Promise.all(
      oldItems.map(async (old) => {
        if (old.id !== item.id && isHlsStreamUrl(old.url)) {
          cleanupHlsTemp(old.id);
        }
        if (old.localUri && old.localUri !== done.localUri)
          await FileSystem.deleteAsync(old.localUri, { idempotent: true }).catch(() => undefined);
        if (old.danmakuLocalUri && old.danmakuLocalUri !== done.danmakuLocalUri)
          await FileSystem.deleteAsync(old.danmakuLocalUri, { idempotent: true }).catch(
            () => undefined,
          );
        if (old.publicUri && old.publicUri !== done.publicUri)
          await deletePublicCopy(old.publicUri);
      }),
    );
  };

  const hadExistingDanmaku = Boolean(item.danmakuLocalUri);

  const run = async (): Promise<DownloadItem> => {
    let slotAcquired = false;
    let savedDanmakuPath: string | undefined;
    let savedDanmakuCount: number | undefined;
    let danmakuPromise: Promise<{ danmakuLocalUri?: string; danmakuCount?: number }> =
      Promise.resolve({});
    let progressTimer: ReturnType<typeof setTimeout> | null = null;
    let progressNotifyTimer: ReturnType<typeof setTimeout> | null = null;
    let lastProgressNotifyAt = 0;
    let latestPatch: Partial<DownloadItem> | null = null;
    let progressWrite: Promise<unknown> = Promise.resolve();
    let progressClosed = false;

    const stopProgress = async () => {
      progressClosed = true;
      hlsSub?.remove?.();
      hlsSub = null;
      if (progressTimer) clearTimeout(progressTimer);
      progressTimer = null;
      if (progressNotifyTimer) clearTimeout(progressNotifyTimer);
      progressNotifyTimer = null;
      latestPatch = null;
      await progressWrite.catch(() => undefined);
    };

    const persistPausedState = async (): Promise<DownloadItem> => {
      const dmMeta = await resolveWithTimeout(danmakuPromise, 800, {});
      const partialBytes = !isHls ? await inspectPartialFileBytes(localUri) : 0;
      const downloadedBytes = Math.max(lastKnownBytes, partialBytes);
      const totalBytes = Math.max(lastKnownTotal, downloadedBytes);
      const progress =
        totalBytes > 0
          ? Math.max(lastKnownProgress, Math.min(0.99, downloadedBytes / totalBytes))
          : lastKnownProgress;
      const resumeData = !isHls
        ? pausedResumeData || (partialBytes > 0 ? String(partialBytes) : undefined)
        : undefined;
      const pausedPatch: Partial<DownloadItem> = {
        status: 'paused',
        error: undefined,
        progress,
        downloadedBytes,
        totalBytes,
        ...(!isHls && partialBytes > 0 ? { localUri } : {}),
        ...(resumeData ? { resumeData } : { resumeData: undefined }),
        ...(dmMeta.danmakuLocalUri
          ? { danmakuLocalUri: dmMeta.danmakuLocalUri }
          : savedDanmakuPath
            ? { danmakuLocalUri: savedDanmakuPath }
            : {}),
        ...(dmMeta.danmakuCount
          ? { danmakuCount: dmMeta.danmakuCount }
          : savedDanmakuCount
            ? { danmakuCount: savedDanmakuCount }
            : {}),
      };
      await updateItem(item.id, pausedPatch);
      // 新任务暂停后不会再继续下载；必须把被它替换掉的旧完成记录恢复回来，否则旧文件会失去引用成为孤儿。
      await restoreReplacedItems();
      return { ...item, ...pausedPatch } as DownloadItem;
    };

    try {
      slotAcquired = await acquireDownloadSlot((fn) => {
        cancelQueueWait = fn;
      });
      cancelQueueWait = null;

      if (pauseRequested) {
        return await persistPausedState();
      }
      if (!slotAcquired || cancelled) {
        throw new Error('下载已取消');
      }

      await updateItem(item.id, { status: 'downloading', error: undefined });

      // 弹幕与媒体下载并行；已保存的弹幕 sidecar 在断点续传时直接复用。
      if (type === 'replay') {
        danmakuPromise = (async () => {
          try {
            if (item.danmakuLocalUri) {
              const info = await FileSystem.getInfoAsync(item.danmakuLocalUri).catch(() => null);
              if (info?.exists && (info.size || 0) > 0) {
                const recoveredCount =
                  item.danmakuCount && item.danmakuCount > 0
                    ? item.danmakuCount
                    : await countLocalDanmakuSidecar(item.danmakuLocalUri);
                savedDanmakuPath = item.danmakuLocalUri;
                savedDanmakuCount = recoveredCount > 0 ? recoveredCount : undefined;
                return {
                  danmakuLocalUri: item.danmakuLocalUri,
                  ...(recoveredCount > 0 ? { danmakuCount: recoveredCount } : {}),
                };
              }
            }
            let entries =
              options.danmakuItems && options.danmakuItems.length > 0 ? options.danmakuItems : null;
            if (!entries && options.resolveDanmaku) {
              entries = await options.resolveDanmaku().catch(() => null);
            }
            const res = await writeDanmakuSidecarFile(item.id, entries);
            savedDanmakuPath = res.danmakuLocalUri;
            savedDanmakuCount = res.danmakuCount;
            return res;
          } catch {
            return {};
          }
        })();
      }

      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Referer: 'https://h5.48.cn/',
      };

      const notifyProgressThrottled = () => {
        const now = Date.now();
        const elapsed = now - lastProgressNotifyAt;
        if (elapsed >= PROGRESS_UI_NOTIFY_MS) {
          lastProgressNotifyAt = now;
          notifyDownloadListeners(cachedDownloadItems);
          return;
        }
        if (progressNotifyTimer) return;
        progressNotifyTimer = setTimeout(
          () => {
            progressNotifyTimer = null;
            lastProgressNotifyAt = Date.now();
            notifyDownloadListeners(cachedDownloadItems);
          },
          Math.max(0, PROGRESS_UI_NOTIFY_MS - elapsed),
        );
      };

      const flushProgress = async () => {
        if (progressClosed || !latestPatch) return;
        const patch = latestPatch;
        latestPatch = null;
        progressTimer = null;
        // 进度落盘不直接通知 UI：UI 通知由上面的 300ms 节流统一发送。
        progressWrite = updateItem(item.id, patch, false);
        await progressWrite;
      };

      const updateProgress = (written: number, expected: number, explicitProgress?: number) => {
        if (progressClosed || cancelled || pauseRequested) return;
        const done = Math.max(0, Number(written) || 0);
        const total = Math.max(0, Number(expected) || 0);
        const rawRatio =
          explicitProgress !== undefined && Number.isFinite(explicitProgress)
            ? explicitProgress
            : total > 0
              ? done / total
              : 0;
        const progress = Math.max(0, Math.min(1, rawRatio));
        lastKnownBytes = done;
        lastKnownTotal = total;
        lastKnownProgress = progress;
        latestPatch = {
          progress,
          downloadedBytes: done,
          totalBytes: total,
          status: 'downloading',
        };
        if (cachedDownloadItems) {
          // 只替换当前条目，避免每个进度事件都 map 整个下载列表。
          const index = cachedDownloadItems.findIndex((entry) => entry.id === item.id);
          if (index >= 0) {
            const nextItems = cachedDownloadItems.slice();
            nextItems[index] = { ...nextItems[index], ...latestPatch };
            cachedDownloadItems = nextItems;
          }
          notifyProgressThrottled();
        }
        if (onProgress) onProgress({ ...item, ...latestPatch } as DownloadItem);
        if (!progressTimer)
          progressTimer = setTimeout(() => {
            flushProgress().catch(() => undefined);
          }, PROGRESS_PERSIST_MS);
      };

      const finalizeDownload = async (
        savedUri: string,
        finalName: string,
        finalBytes?: number,
      ): Promise<DownloadItem> => {
        if (pauseRequested) {
          return await persistPausedState();
        }
        if (cancelled) {
          await FileSystem.deleteAsync(savedUri, { idempotent: true }).catch(() => undefined);
          throw new Error('下载已取消');
        }
        let bytes = Number(finalBytes) || 0;
        if (bytes <= 0) {
          const info = await FileSystem.getInfoAsync(savedUri).catch(() => null);
          if (info && info.exists && typeof info.size === 'number') bytes = info.size;
        }
        const [exported, danmakuMeta] = await Promise.all([
          item.type === 'image'
            ? Promise.resolve({})
            : tryExportToPublicDownloads(savedUri, finalName),
          resolveWithTimeout(danmakuPromise, DANMAKU_FINALIZE_TIMEOUT_MS, {}),
        ]);
        const exportedPublicUri = (exported as { publicUri?: string }).publicUri;
        if (pauseRequested) {
          if (exportedPublicUri) {
            await deletePublicCopy(exportedPublicUri).catch(() => undefined);
          }
          return await persistPausedState();
        }
        if (cancelled) {
          if (exportedPublicUri) {
            await deletePublicCopy(exportedPublicUri).catch(() => undefined);
          }
          await FileSystem.deleteAsync(savedUri, { idempotent: true }).catch(() => undefined);
          if (danmakuMeta.danmakuLocalUri && danmakuMeta.danmakuLocalUri !== item.danmakuLocalUri) {
            await FileSystem.deleteAsync(danmakuMeta.danmakuLocalUri, { idempotent: true }).catch(
              () => undefined,
            );
          }
          throw new Error('下载已取消');
        }
        if (!danmakuMeta.danmakuLocalUri) {
          // 即使弹幕在视频完成后稍晚返回，也自动回写挂接到已完成记录上，不再直接丢弃。
          void danmakuPromise
            .then((late) => {
              if (!late?.danmakuLocalUri) return;
              if (cancelled) {
                void FileSystem.deleteAsync(late.danmakuLocalUri, { idempotent: true }).catch(
                  () => undefined,
                );
                return;
              }
              void updateItem(item.id, {
                danmakuLocalUri: late.danmakuLocalUri,
                ...(late.danmakuCount ? { danmakuCount: late.danmakuCount } : {}),
              }).catch(() => undefined);
            })
            .catch(() => undefined);
        }
        const donePatch: Partial<DownloadItem> = {
          name: finalName,
          status: 'done' as const,
          progress: 1,
          error: undefined,
          resumeData: undefined,
          localUri: savedUri,
          publicUri: (exported as { publicUri?: string }).publicUri,
          exportError: (exported as { exportError?: string }).exportError,
          ...(danmakuMeta.danmakuLocalUri ? { danmakuLocalUri: danmakuMeta.danmakuLocalUri } : {}),
          ...(danmakuMeta.danmakuCount ? { danmakuCount: danmakuMeta.danmakuCount } : {}),
          ...(bytes > 0 ? { downloadedBytes: bytes, totalBytes: bytes } : {}),
        };
        await updateItem(item.id, donePatch);
        await cleanupReplacedArtifacts(donePatch).catch(() => undefined);
        await enforceCacheQuota().catch(() => undefined);

        let galleryPatch: { galleryUri?: string; galleryAssetId?: string } = {};
        // 录播与视频在 Android 已导出至系统「Download/牙牙消息/」并会被系统相册索引；
        // 仅图片自动存相册，或当系统下载目录未成功导出时才回退写入 DCIM，避免相册内出现两份副本。
        const shouldAutoSaveToGallery =
          item.type === 'image' ||
          ((item.type === 'video' || item.type === 'replay') && !donePatch.publicUri);
        if (shouldAutoSaveToGallery) {
          try {
            galleryPatch = await ensureSavedToGallery(savedUri, item);
            if (galleryPatch.galleryUri || galleryPatch.galleryAssetId) {
              await updateItem(item.id, galleryPatch).catch(() => undefined);
            }
          } catch (e) {
            logError(e, 'downloads.saveToGallery');
          }
        }

        return { ...item, ...donePatch, ...galleryPatch } as DownloadItem;
      };

      if (isHls) {
        const hlsEmitter = getHlsEmitter();
        if (typeof hlsEmitter?.addListener === 'function') {
          hlsSub = hlsEmitter.addListener('HlsDownloadProgress', (ev: any) => {
            if (ev?.id !== item.id) return;
            updateProgress(
              Number(ev?.downloadedBytes) || 0,
              Number(ev?.totalBytes) || 0,
              typeof ev?.progress === 'number' ? ev.progress : undefined,
            );
          });
        }
        if (pauseRequested) {
          await stopProgress();
          return await persistPausedState();
        }
        if (cancelled) {
          await stopProgress();
          throw new Error('下载已取消');
        }
        const hlsRes = await NativeModules.HlsDownloader.downloadToMp4(
          item.id,
          url,
          localUri,
          headers,
        );
        await stopProgress();
        const resolvedUri = String(hlsRes?.uri || localUri);
        const finalName = applyDownloadedExtension(
          item.name,
          typeof hlsRes?.ext === 'string' && hlsRes.ext ? hlsRes.ext : '.mp4',
        );
        return await finalizeDownload(
          resolvedUri,
          finalName,
          Number(hlsRes?.sizeBytes) || undefined,
        );
      }

      const createDownloadResumable = (FileSystem as any).createDownloadResumable;
      if (typeof createDownloadResumable === 'function') {
        const diskBytes = await inspectPartialFileBytes(localUri);
        const savedResumeData =
          typeof item.resumeData === 'string' && item.resumeData.trim().length > 0
            ? item.resumeData
            : undefined;
        let effectiveResumeData =
          Platform.OS === 'ios'
            ? savedResumeData
            : diskBytes > 0 &&
                (savedResumeData || item.status === 'paused' || item.status === 'failed')
              ? String(diskBytes)
              : undefined;

        const runResumableOnce = async (resumeToken?: string) => {
          if (pauseRequested || cancelled) return null;
          const progressCb = (p: any) => {
            updateProgress(p?.totalBytesWritten || 0, p?.totalBytesExpectedToWrite || 0);
          };
          const dl = resumeToken
            ? createDownloadResumable(url, localUri, { headers }, progressCb, resumeToken)
            : createDownloadResumable(url, localUri, { headers }, progressCb);
          resumable = dl;
          if (pauseRequested || cancelled) return null;
          return dl.downloadAsync();
        };

        let result = await runResumableOnce(effectiveResumeData);
        if (pauseRequested) {
          await stopProgress();
          return await persistPausedState();
        }
        if (cancelled) {
          await stopProgress();
          throw new Error('下载已取消');
        }

        let httpStatus = typeof result?.status === 'number' ? result.status : 0;
        // 服务端不支持 Range 而在断点续传时返回 200 全文（append 会破坏文件）或 416：清理残留后从头单次重下。
        if (effectiveResumeData && (httpStatus === 200 || httpStatus === 416)) {
          await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => undefined);
          effectiveResumeData = undefined;
          lastKnownBytes = 0;
          lastKnownTotal = 0;
          lastKnownProgress = 0;
          result = await runResumableOnce(undefined);
          if (pauseRequested) {
            await stopProgress();
            return await persistPausedState();
          }
          if (cancelled) {
            await stopProgress();
            throw new Error('下载已取消');
          }
          httpStatus = typeof result?.status === 'number' ? result.status : 0;
        }

        if (httpStatus >= 400) {
          httpErrorStatus = true;
          await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => undefined);
          throw new Error(`下载失败: HTTP ${httpStatus}`);
        }
        if (!result) {
          throw new Error('下载已中断');
        }

        await stopProgress();
        const savedUri = result?.uri || localUri;
        return await finalizeDownload(savedUri, item.name);
      }

      if (pauseRequested) {
        await stopProgress();
        return await persistPausedState();
      }
      if (cancelled) {
        await stopProgress();
        throw new Error('下载已取消');
      }
      const { uri: downloadedUri } = await FileSystem.downloadAsync(url, localUri, { headers });
      await stopProgress();
      return await finalizeDownload(downloadedUri || localUri, item.name);
    } catch (error: any) {
      await stopProgress();
      if (pauseRequested || error?.code === 'EPAUSED') {
        return await persistPausedState();
      }
      // 仅在主动取消或 4xx/5xx 终止失败时清理弹幕文件；网络抖动可重试失败则保留已拉取的弹幕供断点续传复用。
      const dropDanmakuOnFailure = !hadExistingDanmaku && (cancelled || httpErrorStatus);
      void resolveWithTimeout(danmakuPromise, DANMAKU_FINALIZE_TIMEOUT_MS, {})
        .then((late) => {
          if (!late?.danmakuLocalUri) return;
          if (dropDanmakuOnFailure) {
            void FileSystem.deleteAsync(late.danmakuLocalUri, { idempotent: true }).catch(
              () => undefined,
            );
            return;
          }
          void updateItem(item.id, {
            danmakuLocalUri: late.danmakuLocalUri,
            ...(late.danmakuCount ? { danmakuCount: late.danmakuCount } : {}),
          }).catch(() => undefined);
        })
        .catch(() => undefined);
      if (dropDanmakuOnFailure && savedDanmakuPath) {
        await FileSystem.deleteAsync(savedDanmakuPath, { idempotent: true }).catch(() => undefined);
      }

      let resumeData: string | undefined;
      let partialBytes = 0;
      if (!isHls) {
        if (cancelled || httpErrorStatus || error?.code === 'ECANCEL') {
          await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => undefined);
        } else {
          partialBytes = await inspectPartialFileBytes(localUri);
          if (partialBytes > 0) {
            resumeData = String(partialBytes);
          } else {
            await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => undefined);
          }
        }
      } else if (cancelled || error?.code === 'ECANCEL') {
        cleanupHlsTemp(item.id);
      }

      const failedPatch: Partial<DownloadItem> = {
        status: 'failed' as const,
        error: error?.message || String(error),
        resumeData,
        ...(partialBytes > 0
          ? {
              localUri,
              downloadedBytes: Math.max(lastKnownBytes, partialBytes),
              progress:
                lastKnownTotal > 0
                  ? Math.max(lastKnownProgress, Math.min(0.99, partialBytes / lastKnownTotal))
                  : lastKnownProgress,
            }
          : {}),
        ...(!dropDanmakuOnFailure && savedDanmakuPath ? { danmakuLocalUri: savedDanmakuPath } : {}),
        ...(!dropDanmakuOnFailure && savedDanmakuCount ? { danmakuCount: savedDanmakuCount } : {}),
      };
      await updateItem(item.id, failedPatch);
      await restoreReplacedItems();
      throw error;
    } finally {
      if (slotAcquired) releaseDownloadSlot();
      activeDownloadIds.delete(item.id);
      activeCancelHandlers.delete(item.id);
      activePauseHandlers.delete(item.id);
      activeTaskPromises.delete(item.id);
    }
  };

  const runPromise = run();
  activeTaskPromises.set(item.id, runPromise);
  // 兼容调用方 fire-and-forget（void enqueueDownload）时避免未处理 rejection 告警。
  void runPromise.catch(() => undefined);
  return runPromise;
}

export async function enqueueDownload(params: {
  url: string;
  type?: DownloadType;
  name?: string;
  replayMeta?: DownloadReplayMeta;
  danmakuItems?: DownloadDanmakuEntry[];
  resolveDanmaku?: () => Promise<DownloadDanmakuEntry[] | null>;
  onProgress?: (item: DownloadItem) => void;
}): Promise<DownloadItem> {
  const url = normalizeReplayStreamUrl(String(params.url || ''));
  if (!/^https?:\/\//i.test(url)) throw new Error('下载地址无效');

  const isHls = isHlsStreamUrl(url);
  if (isHls && !NativeModules.HlsDownloader?.downloadToMp4) {
    throw new Error('当前平台暂不支持 HLS 录播流（m3u8）直接下载');
  }

  await FileSystem.makeDirectoryAsync(DOWNLOAD_DIR, { intermediates: true }).catch(() => undefined);

  const type = params.type || 'file';
  const rm = params.replayMeta;
  const item: DownloadItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    url,
    name: guessDownloadName(url, type, params.name),
    type,
    status: 'queued',
    progress: 0,
    createdAt: Date.now(),
    ...(rm?.cover ? { cover: rm.cover } : {}),
    ...(rm?.nickname ? { nickname: rm.nickname } : {}),
    ...(rm?.avatar ? { avatar: rm.avatar } : {}),
    ...(rm?.liveId ? { liveId: rm.liveId } : {}),
    ...(rm?.hostUserId ? { hostUserId: rm.hostUserId } : {}),
    ...(rm?.startTime !== undefined ? { startTime: rm.startTime } : {}),
    ...(rm?.durationSec ? { durationSec: rm.durationSec } : {}),
    ...(rm?.danmakuUrl ? { danmakuUrl: rm.danmakuUrl } : {}),
  };

  // 同 URL 入队串行化：避免极速并发两次 enqueueDownload 都在锁外读到旧快照而互相漏取消，产生孤儿任务。
  // 回调只包装到 executeDownloadTask 完成同步注册并返回 { promise }，绝不直接 return Promise，否则锁会拖到下载结束。
  const { promise } = await withUrlEnqueueLock(url, async () => {
    // 替换同 URL 旧任务时保留旧完成记录的离线文件，失败/暂停时可回滚；未完成的旧任务直接清理临时数据。
    // 读取旧记录、取消并等待旧任务、清理临时文件都必须在写锁外完成：
    // 旧任务失败/取消收尾会调用 updateItem → withDownloadWrite，若在锁内等待旧任务结束，会与其互相等待造成死锁。
    const existing = await loadDownloadItems();
    const replaced = existing.filter((old) => old.url === url);

    for (const old of replaced) {
      const cancelOld = activeCancelHandlers.get(old.id);
      if (cancelOld) await cancelOld();
      const pendingOld = activeTaskPromises.get(old.id);
      if (pendingOld) await pendingOld.catch(() => undefined);
      if (old.status !== 'done') {
        cleanupHlsTemp(old.id);
        if (old.localUri) {
          await FileSystem.deleteAsync(old.localUri, { idempotent: true }).catch(() => undefined);
        }
        if (old.danmakuLocalUri) {
          await FileSystem.deleteAsync(old.danmakuLocalUri, { idempotent: true }).catch(
            () => undefined,
          );
        }
      }
    }

    let replacedDone: DownloadItem[] = [];
    await withDownloadWrite(async () => {
      // 合并「取消前快照」与「写锁前最新快照」中的 done 记录：旧替换任务被取消时可能刚恢复了更早的 done 记录。
      const latest = await loadDownloadItemsForWrite();
      const doneById = new Map<string, DownloadItem>();
      for (const old of replaced) {
        if (old.status === 'done') doneById.set(old.id, old);
      }
      for (const old of latest) {
        if (old.url === url && old.status === 'done') doneById.set(old.id, old);
      }
      replacedDone = Array.from(doneById.values());
      await saveDownloadItems([item, ...latest.filter((old) => old.url !== url)]);
    });

    const localUri = `${DOWNLOAD_DIR}${item.id}-${item.name}`;
    return {
      promise: executeDownloadTask(item, {
        localUri,
        replaced: replacedDone,
        danmakuItems: params.danmakuItems,
        resolveDanmaku: params.resolveDanmaku,
        onProgress: params.onProgress,
      }),
    };
  });
  return promise;
}

export async function pauseDownloadItem(id: string): Promise<void> {
  const pause = activePauseHandlers.get(id);
  if (pause) {
    await pause();
    const pending = activeTaskPromises.get(id);
    if (pending) await pending.catch(() => undefined);
    return;
  }
  await withDownloadWrite(async () => {
    const items = await loadDownloadItemsForWrite();
    const target = items.find((entry) => entry.id === id);
    if (!target || (target.status !== 'downloading' && target.status !== 'queued')) return;
    const next = items.map((entry) =>
      entry.id === id ? { ...entry, status: 'paused' as const, error: undefined } : entry,
    );
    await saveDownloadItems(next);
  });
}

export async function resumeDownloadItem(
  id: string,
  options?: {
    danmakuItems?: DownloadDanmakuEntry[];
    resolveDanmaku?: () => Promise<DownloadDanmakuEntry[] | null>;
    onProgress?: (item: DownloadItem) => void;
  },
): Promise<DownloadItem> {
  const inflight = activeTaskPromises.get(id);
  if (inflight) {
    return (await inflight) as DownloadItem;
  }

  const snapshot = await loadDownloadItemsForWrite();
  const initial = snapshot.find((entry) => entry.id === id);
  if (!initial) throw new Error('下载记录不存在');
  const lockUrl = normalizeReplayStreamUrl(String(initial.url || '')) || initial.url;

  const { promise } = await withUrlEnqueueLock(lockUrl, async () => {
    const existingInflight = activeTaskPromises.get(id);
    if (existingInflight) {
      return { promise: existingInflight as Promise<DownloadItem> };
    }

    let resolvePlaceholder!: (value: DownloadItem) => void;
    let rejectPlaceholder!: (err: unknown) => void;
    const placeholderPromise = new Promise<DownloadItem>((resolve, reject) => {
      resolvePlaceholder = resolve;
      rejectPlaceholder = reject;
    });
    void placeholderPromise.catch(() => undefined);

    let preCancelled = false;
    const preCancel = () => {
      preCancelled = true;
    };
    activeTaskPromises.set(id, placeholderPromise);
    activeCancelHandlers.set(id, preCancel);

    try {
      let target: DownloadItem | undefined;
      let replacedDone: DownloadItem[] = [];
      await withDownloadWrite(async () => {
        const items = await loadDownloadItemsForWrite();
        target = items.find((entry) => entry.id === id);
        if (!target) throw new Error('下载记录不存在');
        if (target.status === 'done') return;
        if (isHlsStreamUrl(target.url) && !NativeModules.HlsDownloader?.downloadToMp4) {
          throw new Error('当前平台暂不支持 HLS 录播流（m3u8）直接下载');
        }
        // 暂停阶段可能恢复过同 URL 的旧 done 记录；继续下载时必须重新接管为 replaced，成功后清理旧文件与旧记录。
        replacedDone = items.filter(
          (entry) =>
            entry.id !== target!.id && entry.url === target!.url && entry.status === 'done',
        );
        const replacedIds = new Set(replacedDone.map((entry) => entry.id));
        const next = items
          .filter((entry) => !replacedIds.has(entry.id))
          .map((entry) =>
            entry.id === id ? { ...entry, status: 'queued' as const, error: undefined } : entry,
          );
        target = next.find((entry) => entry.id === id);
        await saveDownloadItems(next);
      });

      if (!target) throw new Error('下载记录不存在');
      if (target.status === 'done') {
        const playable = await resolveDownloadItemUri(target);
        if (playable) {
          resolvePlaceholder(target);
          return { promise: placeholderPromise };
        }
      }

      if (preCancelled) throw new Error('下载已取消');
      await FileSystem.makeDirectoryAsync(DOWNLOAD_DIR, { intermediates: true }).catch(
        () => undefined,
      );
      if (preCancelled) throw new Error('下载已取消');
      const localUri = target.localUri || `${DOWNLOAD_DIR}${target.id}-${target.name}`;
      const runPromise = executeDownloadTask(target, {
        localUri,
        replaced: replacedDone,
        danmakuItems: options?.danmakuItems,
        resolveDanmaku: options?.resolveDanmaku,
        onProgress: options?.onProgress,
      });
      runPromise.then(resolvePlaceholder, rejectPlaceholder);
      return { promise: runPromise };
    } catch (err) {
      rejectPlaceholder(err);
      throw err;
    } finally {
      if (activeTaskPromises.get(id) === placeholderPromise) {
        activeTaskPromises.delete(id);
      }
      if (activeCancelHandlers.get(id) === preCancel) {
        activeCancelHandlers.delete(id);
      }
    }
  });
  return promise;
}

export async function deleteDownloadItem(id: string) {
  const cancel = activeCancelHandlers.get(id);
  if (cancel) await cancel();
  const pending = activeTaskPromises.get(id);
  if (pending) await pending.catch(() => undefined);
  cleanupHlsTemp(id);
  await withDownloadWrite(async () => {
    const items = await loadDownloadItemsForWrite();
    const target = items.find((item) => item.id === id);
    if (target?.localUri) {
      await FileSystem.deleteAsync(target.localUri, { idempotent: true }).catch(() => undefined);
    }
    if (target?.danmakuLocalUri) {
      await FileSystem.deleteAsync(target.danmakuLocalUri, { idempotent: true }).catch(
        () => undefined,
      );
    }
    await deletePublicCopy(target?.publicUri);
    await saveDownloadItems(items.filter((item) => item.id !== id));
  });
}

export async function clearFinishedDownloads() {
  await withDownloadWrite(async () => {
    const items = await loadDownloadItemsForWrite();
    const finished = items.filter(
      (item) => (item.status === 'done' || item.status === 'failed') && !isActiveDownload(item.id),
    );
    await Promise.all(
      finished.map((item) => {
        cleanupHlsTemp(item.id);
        return Promise.all([
          item.localUri
            ? FileSystem.deleteAsync(item.localUri, { idempotent: true }).catch(() => undefined)
            : Promise.resolve(),
          item.danmakuLocalUri
            ? FileSystem.deleteAsync(item.danmakuLocalUri, { idempotent: true }).catch(
                () => undefined,
              )
            : Promise.resolve(),
          deletePublicCopy(item.publicUri),
        ]);
      }),
    );
    await saveDownloadItems(
      items.filter(
        (item) =>
          isActiveDownload(item.id) ||
          item.status === 'downloading' ||
          item.status === 'queued' ||
          item.status === 'paused',
      ),
    );
  });
}

export async function enforceCacheQuota(maxBytes: number = MAX_CACHE_BYTES): Promise<void> {
  return withDownloadWrite(async () => {
    let items = await loadDownloadItemsForWrite();
    const done = items.filter((i) => i.status === 'done' && i.localUri && !i.pinned);

    const entries = (
      await Promise.all(
        done.map(async (i) => {
          let bytes = i.totalBytes || 0;
          if (bytes <= 0) {
            const info = await FileSystem.getInfoAsync(i.localUri!).catch(() => null);
            bytes = info && info.exists ? info.size || 0 : 0;
          }
          return { item: i, bytes };
        }),
      )
    ).filter((e) => e.bytes > 0);
    let total = entries.reduce((sum, e) => sum + e.bytes, 0);
    if (total <= maxBytes) return;

    const oldestFirst = [...entries].sort((a, b) => a.item.createdAt - b.item.createdAt);
    for (const { item: target, bytes } of oldestFirst) {
      if (total <= maxBytes) break;
      await FileSystem.deleteAsync(target.localUri!, { idempotent: true }).catch(() => undefined);
      if (!target.publicUri && target.danmakuLocalUri) {
        await FileSystem.deleteAsync(target.danmakuLocalUri, { idempotent: true }).catch(
          () => undefined,
        );
      }
      items = items
        .map((i) => (i.id === target.id && i.publicUri ? { ...i, localUri: undefined } : i))
        .filter((i) => i.id !== target.id || !!i.publicUri);
      total -= bytes;
    }
    await saveDownloadItems(items);
  });
}

export async function resolveDownloadItemUri(item: DownloadItem): Promise<string | null> {
  if (item.localUri) {
    const info = await FileSystem.getInfoAsync(item.localUri).catch(() => null);
    if (info?.exists) return item.localUri;
  }
  return item.publicUri || null;
}

export async function resolvePlayableUri(url: string): Promise<string | null> {
  const raw = String(url || '').trim();
  const normalized = normalizeReplayStreamUrl(raw);
  if (!/^https?:\/\//i.test(normalized)) return null;
  const items = await loadDownloadItems();
  const hit = items.find(
    (i) =>
      i.status === 'done' && (i.url === raw || i.url === normalized) && (i.localUri || i.publicUri),
  );
  if (!hit) return null;
  if (hit.localUri) {
    const info = await FileSystem.getInfoAsync(hit.localUri).catch(() => null);
    if (info?.exists) return hit.localUri;
  }
  return hit.publicUri || null;
}

export async function openDownloadItem(item: DownloadItem) {
  const nativeOpenUri = Platform.OS === 'ios' ? item.publicUri || item.localUri : item.publicUri;
  if (
    (Platform.OS === 'android' || Platform.OS === 'ios') &&
    nativeOpenUri &&
    NativeModules.PublicDownloads?.openPublicDownload
  ) {
    await NativeModules.PublicDownloads.openPublicDownload(
      nativeOpenUri,
      mimeTypeForDownload(item.name),
    );
    return;
  }
  let target: string | undefined = item.localUri || undefined;

  if (target) {
    const info = await FileSystem.getInfoAsync(target).catch(() => null);
    if (!info || !info.exists) target = undefined;
  }
  if (!target && /^https?:\/\//i.test(item.url || '')) {
    target = item.url;
  }
  if (!target) {
    const { showDialog } =
      require('../components/AppDialog') as typeof import('../components/AppDialog');
    showDialog('无法打开', '本地文件已失效，且无法在线打开');
    return;
  }

  if (item.type === 'image' || item.type === 'video' || item.type === 'replay') {
    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        if (Platform.OS === 'android' && target.startsWith('file://')) {
          try {
            const getContentUriAsync = (FileSystem as any).getContentUriAsync;
            if (typeof getContentUriAsync === 'function') {
              const contentUri = await getContentUriAsync(target);
              if (contentUri) {
                await Linking.openURL(contentUri);
                return;
              }
            }
          } catch (e) {
            logError(e, 'downloads.openFileViaContentUri');
          }
        }
        await Linking.openURL(target);
        return;
      }

      const cachedGalleryUri = item.galleryUri;
      if (cachedGalleryUri) {
        let opened = false;
        await Linking.openURL(cachedGalleryUri)
          .then(() => {
            opened = true;
          })
          .catch(() => {});
        if (opened) return;
      }

      const asset = await MediaLibrary.createAssetAsync(target);
      const nextGallery = buildGalleryUriFromAsset(asset);
      if (nextGallery.galleryUri) {
        void updateItem(item.id, nextGallery).catch(() => undefined);

        await Linking.openURL(nextGallery.galleryUri).catch(async () => {
          await Linking.openURL(target);
        });
        return;
      }
    } catch {}
  }

  if (target.startsWith('file://') && Platform.OS === 'android') {
    try {
      const getContentUriAsync = (FileSystem as any).getContentUriAsync;
      if (typeof getContentUriAsync === 'function') {
        const contentUri = await getContentUriAsync(target);
        if (contentUri) {
          await Linking.openURL(contentUri);
          return;
        }
      }
    } catch {}
  }
  await Linking.openURL(target);
}

export async function registerRecordedAudioDownload(params: {
  url?: string;
  name: string;
  localUri: string;
  sizeBytes: number;
  durationSec?: number;
  nickname?: string;
  avatar?: string;
  hostUserId?: string;
  startTime?: number;
  streamMode?: 'big' | 'small';
  pinned?: boolean;
  autoExport?: boolean;
}): Promise<DownloadItem> {
  const safeName = sanitizeName(params.name || `onmic_${Date.now()}.m4a`);
  const finalName = /\.[a-z0-9]{2,5}$/i.test(safeName) ? safeName : `${safeName}.m4a`;
  const size = Math.max(0, Math.round(Number(params.sizeBytes) || 0));
  const durationSec =
    params.durationSec && Number.isFinite(params.durationSec) && params.durationSec > 0
      ? Math.round(params.durationSec)
      : undefined;
  const item: DownloadItem = {
    id: `onmic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url: String(params.url || `onmic://${params.hostUserId || 'record'}/${Date.now()}`),
    name: finalName,
    type: 'audio',
    status: 'done',
    progress: 1,
    localUri: params.localUri,
    createdAt: Date.now(),
    totalBytes: size,
    downloadedBytes: size,
    pinned: params.pinned ?? true,
    ...(params.nickname ? { nickname: params.nickname } : {}),
    ...(params.avatar ? { avatar: params.avatar } : {}),
    ...(params.hostUserId ? { hostUserId: params.hostUserId } : {}),
    ...(params.startTime !== undefined ? { startTime: params.startTime } : {}),
    ...(durationSec ? { durationSec } : {}),
    ...(params.streamMode ? { streamMode: params.streamMode } : {}),
  };

  if (params.autoExport !== false && Platform.OS === 'android' && Number(Platform.Version) >= 29) {
    const exported = await tryExportToPublicDownloads(params.localUri, finalName);
    if (exported.publicUri) item.publicUri = exported.publicUri;
    else if (exported.exportError) item.exportError = exported.exportError;
  }

  await withDownloadWrite(async () => {
    const existing = await loadDownloadItemsForWrite();
    const filtered = existing.filter((old) => old.localUri !== item.localUri);
    await saveDownloadItems([item, ...filtered]);
  });

  return item;
}

export async function exportExistingDownload(item: DownloadItem): Promise<DownloadItem> {
  if (Platform.OS !== 'android') return item;
  if (!item.localUri) throw new Error('应用内下载文件已不存在，请重新下载');
  const info = await FileSystem.getInfoAsync(item.localUri).catch(() => null);
  if (!info?.exists || (info.size || 0) <= 0) throw new Error('应用内下载文件不存在或为空');
  const publicUri = await exportToPublicDownloads(item.localUri, item.name);
  const next = { ...item, publicUri, exportError: undefined };
  await updateItem(item.id, { publicUri, exportError: undefined });
  return next;
}

export async function saveDownloadItemToGallery(item: DownloadItem): Promise<DownloadItem> {
  const uri = item.localUri || item.publicUri || item.url;
  if (!uri) throw new Error('本地文件不存在，请重新下载');
  const galleryPatch = await ensureSavedToGallery(uri, item);
  const nextGalleryUri = galleryPatch.galleryUri ?? item.galleryUri;
  const nextAssetId = galleryPatch.galleryAssetId ?? item.galleryAssetId;
  if (nextGalleryUri !== item.galleryUri || nextAssetId !== item.galleryAssetId) {
    await updateItem(item.id, galleryPatch).catch(() => undefined);
  }
  return {
    ...item,
    ...(nextGalleryUri ? { galleryUri: nextGalleryUri } : {}),
    ...(nextAssetId ? { galleryAssetId: nextAssetId } : {}),
  };
}
