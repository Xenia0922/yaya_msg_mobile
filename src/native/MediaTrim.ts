import { NativeModules, Platform } from 'react-native';

export interface MediaTrimResult {
  cacheUri: string;
  publicUri: string;
  fileName: string;
  durationMs: number;
  sizeBytes: number;
}

export interface MediaTrimNative {
  trimMp4(
    sourceUri: string,
    startMs: number,
    endMs: number,
    displayName: string,
  ): Promise<MediaTrimResult>;
  prepareClip?(
    sourceUri: string,
    startMs: number,
    endMs: number,
    displayName: string,
    headers: Record<string, string> | null,
    audioOnly: boolean,
  ): Promise<MediaTrimResult>;
  cancelClip?(): void;
  deletePublicClip?(uri: string): Promise<boolean>;
}

const nativeMod: MediaTrimNative | undefined = NativeModules.MediaTrim;

const IS_SUPPORTED_OS = Platform.OS === 'android' || Platform.OS === 'ios';

export const isMediaTrimAvailable = IS_SUPPORTED_OS && Boolean(nativeMod?.trimMp4);

export function cancelActiveClip(): void {
  if (IS_SUPPORTED_OS) {
    nativeMod?.cancelClip?.();
  }
}

export async function trimMp4Clip(
  sourceUri: string,
  startMs: number,
  endMs: number,
  displayName: string,
): Promise<MediaTrimResult> {
  if (!IS_SUPPORTED_OS || !nativeMod?.trimMp4) {
    throw new Error('当前平台暂不支持无损切片导出');
  }
  return nativeMod.trimMp4(sourceUri, startMs, endMs, displayName);
}
