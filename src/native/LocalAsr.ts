import { DeviceEventEmitter, NativeEventEmitter, NativeModules, Platform } from 'react-native';

export interface DeviceAsrProfile {
  totalRamMb: number;
  availRamMb: number;
  cpuCores: number;
  lowMemory: boolean;
  recommendedTier:
    | 'qwen3-asr-0.6b-int8'
    | 'firered-asr2-ctc-int8'
    | 'sensevoice-int8'
    | 'zipformer-small'
    | 'not-recommended';
  abi: string;
}

export interface InstalledAsrModelInfo {
  id: string;
  ready: boolean;
  sizeBytes: number;
}

export interface AsrPluginStatus {
  installedModels: InstalledAsrModelInfo[];
  totalBytes: number;
  activeLoadedModel: string;
  partialDownloads?: Record<string, number>;
}

export interface AsrTranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface AsrPluginProgressEvent {
  modelId: string;
  phase: 'downloading' | 'verifying' | 'extracting' | 'ready' | 'error';
  bytesRead: number;
  totalBytes: number;
  progress: number;
  error?: string;
}

export type AsrTranscribePhase = 'downloading' | 'decoding' | 'transcribing';

export interface AsrTranscribeProgressEvent {
  audioUrl: string;
  phase: AsrTranscribePhase;
  chunkIndex: number;
  totalChunks: number;
  partialText: string;
}

export interface PreparedCloudAudio {
  fileUri: string;
  filePath: string;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
}

type NativeLocalAsr = {
  getDeviceAsrProfile(): Promise<DeviceAsrProfile>;
  getPluginStatus(): Promise<AsrPluginStatus>;
  downloadPlugin(
    modelId: string,
    url: string,
    expectedSha256: string,
  ): Promise<InstalledAsrModelInfo>;
  cancelPluginDownload(): Promise<boolean>;
  uninstallPlugin(modelId?: string): Promise<{ freedBytes: number }>;
  clearPartialDownload(modelId: string): Promise<{ freedBytes: number }>;
  transcribeLocal(
    modelId: string,
    engineType: string,
    audioUrl: string,
    headers?: Record<string, string>,
    options?: { hotwords?: string; enablePunctuation?: boolean; language?: string } | null,
  ): Promise<{
    text: string;
    modelId: string;
    elapsedMs: number;
    segments?: AsrTranscriptSegment[];
  }>;
  prepareAudioForCloud(
    audioUrl: string,
    headers?: Record<string, string>,
  ): Promise<PreparedCloudAudio>;
  cleanupTempFile(filePath: string): Promise<boolean>;
};

const native: NativeLocalAsr | undefined =
  Platform.OS === 'android' || Platform.OS === 'ios' ? (NativeModules as any).LocalAsr : undefined;

let asrEmitter: NativeEventEmitter | null = null;
function getAsrEmitter() {
  if (Platform.OS === 'ios' && native && typeof NativeEventEmitter === 'function') {
    if (!asrEmitter) asrEmitter = new NativeEventEmitter(native as any);
    return asrEmitter;
  }
  return DeviceEventEmitter;
}

export const isLocalAsrAvailable = !!native;

export async function getDeviceAsrProfile(): Promise<DeviceAsrProfile> {
  if (!native) {
    return {
      totalRamMb: 0,
      availRamMb: 0,
      cpuCores: 0,
      lowMemory: false,
      recommendedTier: 'not-recommended',
      abi: '',
    };
  }
  return native.getDeviceAsrProfile();
}

export async function getAsrPluginStatus(): Promise<AsrPluginStatus> {
  if (!native) {
    return { installedModels: [], totalBytes: 0, activeLoadedModel: '', partialDownloads: {} };
  }
  return native.getPluginStatus();
}

export function downloadAsrPlugin(
  modelId: string,
  url: string,
  expectedSha256 = '',
): Promise<InstalledAsrModelInfo> {
  if (!native) return Promise.reject(new Error('当前平台暂不支持本地语音转文字插件'));
  return native.downloadPlugin(modelId, url, expectedSha256);
}

export function cancelAsrPluginDownload(): Promise<boolean> {
  if (!native) return Promise.resolve(false);
  return native.cancelPluginDownload();
}

export function uninstallAsrPlugin(modelId?: string): Promise<{ freedBytes: number }> {
  if (!native) return Promise.resolve({ freedBytes: 0 });
  return native.uninstallPlugin(modelId || '');
}

export function clearAsrPartialDownload(modelId: string): Promise<{ freedBytes: number }> {
  if (!native?.clearPartialDownload) return Promise.resolve({ freedBytes: 0 });
  return native.clearPartialDownload(modelId);
}

export function transcribeLocalAudio(
  modelId: string,
  engineType: string,
  audioUrl: string,
  headers?: Record<string, string>,
  options?: { hotwords?: string; enablePunctuation?: boolean; language?: string },
): Promise<{
  text: string;
  modelId: string;
  elapsedMs: number;
  segments?: AsrTranscriptSegment[];
}> {
  if (!native) return Promise.reject(new Error('当前平台暂不支持本地语音转文字插件'));
  return native.transcribeLocal(modelId, engineType, audioUrl, headers, options ?? null);
}

export function prepareAudioForCloud(
  audioUrl: string,
  headers?: Record<string, string>,
): Promise<PreparedCloudAudio> {
  if (!native) return Promise.reject(new Error('当前平台暂不支持音频转码上传'));
  return native.prepareAudioForCloud(audioUrl, headers);
}

export function cleanupAsrTempFile(filePath: string): Promise<boolean> {
  if (!native || !filePath) return Promise.resolve(false);
  return native.cleanupTempFile(filePath).catch(() => false);
}

export function subscribeAsrPluginProgress(
  listener: (event: AsrPluginProgressEvent) => void,
): () => void {
  const sub = getAsrEmitter().addListener('AsrPluginProgress', listener);
  return () => sub.remove();
}

export function subscribeAsrTranscribeProgress(
  listener: (event: AsrTranscribeProgressEvent) => void,
): () => void {
  if (!native) return () => {};
  const sub = getAsrEmitter().addListener('AsrTranscribeProgress', listener);
  return () => sub.remove();
}
