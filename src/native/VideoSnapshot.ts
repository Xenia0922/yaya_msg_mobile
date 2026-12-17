import { NativeModules, Platform } from 'react-native';

export interface SnapshotResult {
  fileUri: string;
  contentUri: string;
  filename: string;
  width: number;
  height: number;
}

export interface VideoThumbnailResult {
  uri: string;
  width: number;
  height: number;
}

type NativeVideoSnapshot = {
  captureVideoFrame(viewTag: number, filenameHint: string): Promise<SnapshotResult>;
  captureViewBitmap(
    viewTag: number,
    filenameHint: string,
    saveToGallery: boolean,
  ): Promise<SnapshotResult>;
  extractVideoThumbnail?: (videoUrl: string) => Promise<VideoThumbnailResult | null>;
};

const native: NativeVideoSnapshot | undefined =
  Platform.OS === 'android' || Platform.OS === 'ios'
    ? (NativeModules as any).VideoSnapshot
    : undefined;

export const isVideoSnapshotAvailable = !!native;

const thumbMemCache = new Map<string, VideoThumbnailResult>();
const thumbFailCooldown = new Map<string, number>();
const thumbInflight = new Map<string, Promise<VideoThumbnailResult | null>>();
const THUMB_FAIL_RETRY_COOLDOWN_MS = 6_000;

export function peekVideoThumbnail(videoUrl: string): VideoThumbnailResult | undefined {
  const clean = String(videoUrl || '').trim();
  if (!clean) return undefined;
  return thumbMemCache.get(clean);
}

export function invalidateVideoThumbnail(videoUrl: string): void {
  const clean = String(videoUrl || '').trim();
  if (!clean) return;
  thumbMemCache.delete(clean);
  thumbFailCooldown.delete(clean);
}

export async function extractVideoThumbnail(
  videoUrl: string,
  options?: { force?: boolean },
): Promise<VideoThumbnailResult | null> {
  const clean = String(videoUrl || '').trim();
  if (!clean || !native?.extractVideoThumbnail) return null;
  if (!options?.force && thumbMemCache.has(clean)) {
    return thumbMemCache.get(clean) ?? null;
  }
  if (!options?.force) {
    const retryAfter = thumbFailCooldown.get(clean) || 0;
    if (retryAfter > Date.now()) return null;
  }
  const inflight = thumbInflight.get(clean);
  if (inflight) return inflight;
  const task = native
    .extractVideoThumbnail(clean)
    .then((res) => {
      const normalized =
        res && typeof res.uri === 'string' && res.uri
          ? {
              uri: res.uri,
              width: Number(res.width) || 0,
              height: Number(res.height) || 0,
            }
          : null;
      if (normalized) {
        thumbFailCooldown.delete(clean);
        if (thumbMemCache.size > 300) {
          const oldest = thumbMemCache.keys().next().value;
          if (oldest) thumbMemCache.delete(oldest);
        }
        thumbMemCache.set(clean, normalized);
      } else {
        thumbFailCooldown.set(clean, Date.now() + THUMB_FAIL_RETRY_COOLDOWN_MS);
      }
      return normalized;
    })
    .catch(() => {
      thumbFailCooldown.set(clean, Date.now() + THUMB_FAIL_RETRY_COOLDOWN_MS);
      return null;
    })
    .finally(() => {
      thumbInflight.delete(clean);
    });
  thumbInflight.set(clean, task);
  return task;
}

export async function captureVideoFrame(
  viewTag = 0,
  filenameHint = 'yaya_shot',
): Promise<SnapshotResult> {
  if (!native) throw new Error('当前平台不支持原生纯净截图');
  return native.captureVideoFrame(Number(viewTag) || 0, String(filenameHint || 'yaya_shot'));
}

export async function captureViewBitmap(
  viewTag: number,
  filenameHint = 'yaya_card',
  saveToGallery = true,
): Promise<SnapshotResult> {
  if (!native) throw new Error('当前平台不支持原生视图截图');
  if (!viewTag || viewTag <= 0) throw new Error('视图尚未就绪');
  return native.captureViewBitmap(
    Number(viewTag),
    String(filenameHint || 'yaya_card'),
    Boolean(saveToGallery),
  );
}
