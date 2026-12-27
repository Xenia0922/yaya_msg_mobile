import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import * as FS from 'expo-file-system/legacy';
import type { PlayerSource } from '../player/types';
import { isHlsStreamUrl } from '../utils/hlsParse';
import { validateTrimWindow } from '../utils/mediaTrim';
import { cancelActiveClip, type MediaTrimNative, type MediaTrimResult } from '../native/MediaTrim';
import { translate as t } from '../i18n';

const mediaTrim: MediaTrimNative | undefined = NativeModules.MediaTrim;
export const supportsClips = Boolean(mediaTrim?.prepareClip);

export async function prepareClip(
  source: PlayerSource,
  startMs: number,
  endMs: number,
  name: string,
  audioOnly: boolean,
  signal: AbortSignal,
  progress?: (fraction: number) => void,
  onStage?: (stage: 'downloading' | 'muxing') => void,
): Promise<MediaTrimResult> {
  const range = validateTrimWindow(startMs, endMs);
  if (!range.ok) throw new Error(t(range.reason));
  if (!supportsClips || source.kind !== 'vod') throw new Error(t('当前平台暂不支持无损切片导出'));
  let uri = source.url,
    offset = 0;
  const headers = source.headers ?? {};
  const id = 'clip_' + Date.now() + '_' + Math.random().toString(36).slice(2);
  const hls = NativeModules.HlsDownloader;
  const cancel = () => {
    hls?.cancelDownload?.(id);
    cancelActiveClip();
  };
  const check = () => {
    if (signal.aborted) throw new Error(t('已取消'));
  };
  let temp = '',
    sub: { remove: () => void } | undefined;
  try {
    check();
    signal.addEventListener('abort', cancel);
    if (Platform.OS === 'android' && isHlsStreamUrl(uri)) {
      if (!hls?.downloadRange || !FS.cacheDirectory)
        throw new Error(t('当前平台暂不支持无损切片导出'));
      temp = FS.cacheDirectory + id + '.mp4';
      sub = new NativeEventEmitter(hls).addListener('HlsDownloadProgress', (e) => {
        if (e.id === id && Number.isFinite(e.progress)) progress?.(e.progress * 0.92);
      });
      onStage?.('downloading');
      const result = await hls.downloadRange(id, uri, temp, headers, range.startMs, range.endMs);
      uri = temp = result.uri;
      offset = result.offsetMs;
      check();
    }
    if (!mediaTrim?.prepareClip) throw new Error(t('当前平台暂不支持无损切片导出'));
    onStage?.('muxing');
    const clip: MediaTrimResult = await mediaTrim.prepareClip(
      uri,
      Math.max(0, range.startMs - offset),
      range.endMs - offset,
      name,
      headers,
      audioOnly,
    );
    if (signal.aborted) {
      await FS.deleteAsync(clip.cacheUri, { idempotent: true }).catch(() => {});
      if (clip.publicUri && mediaTrim.deletePublicClip) {
        await mediaTrim.deletePublicClip(clip.publicUri).catch(() => {});
      }
    }
    check();
    progress?.(1);
    return clip;
  } finally {
    sub?.remove();
    signal.removeEventListener('abort', cancel);
    if (temp) await FS.deleteAsync(temp, { idempotent: true }).catch(() => {});
  }
}
