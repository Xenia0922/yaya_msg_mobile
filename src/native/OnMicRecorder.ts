import { DeviceEventEmitter, NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type OnMicRecordNativeStatus =
  'idle' | 'connecting' | 'recording' | 'reconnecting' | 'finalizing';

export interface OnMicRecordStatePayload {
  status: OnMicRecordNativeStatus;
  sessionId: string;
  memberId: string;
  memberName: string;
  avatar: string;
  mode: 'big' | 'small';
  startedAt: number;
  elapsedMs: number;
  bytesWritten: number;
  reconnectCount: number;
}

export interface OnMicRecordFileInfo {
  localUri: string;
  name: string;
  sizeBytes: number;
  durationSec: number;
}

export interface OnMicRecordFinishedPayload {
  sessionId: string;
  memberId: string;
  memberName: string;
  avatar: string;
  mode: 'big' | 'small';
  startedAt: number;
  reason?: string;
  recovered?: boolean;
  files: OnMicRecordFileInfo[];
}

export interface StartOnMicRecordParams {
  sessionId: string;
  url: string;
  memberId: string;
  memberName: string;
  avatar?: string;
  mode: 'big' | 'small';
  startedAt?: number;
}

type NativeOnMicRecorderModule = {
  startRecording?: (params: StartOnMicRecordParams) => Promise<Record<string, unknown>>;
  stopRecording?: (reason?: string) => Promise<boolean>;
  updateStreamUrl?: (sessionId: string, newUrl: string) => void;
  getState?: () => Promise<OnMicRecordStatePayload>;
  recoverOrphanedRecordings?: () => Promise<OnMicRecordFinishedPayload[]>;
};

const IS_SUPPORTED_OS = Platform.OS === 'android' || Platform.OS === 'ios';

const M = IS_SUPPORTED_OS
  ? (NativeModules.OnMicRecorder as NativeOnMicRecorderModule | undefined)
  : undefined;

function getMod(): NativeOnMicRecorderModule | undefined {
  if (!IS_SUPPORTED_OS) return undefined;
  return (NativeModules.OnMicRecorder as NativeOnMicRecorderModule | undefined) || M;
}

let onMicEmitter: NativeEventEmitter | null = null;
function getOnMicEmitter() {
  const mod = getMod();
  if (Platform.OS === 'ios' && mod && typeof NativeEventEmitter === 'function') {
    if (!onMicEmitter) onMicEmitter = new NativeEventEmitter(mod as any);
    return onMicEmitter;
  }
  return DeviceEventEmitter;
}

export function isOnMicRecorderAvailable(): boolean {
  const mod = getMod();
  return Boolean(mod?.startRecording && mod?.stopRecording);
}

export async function startNativeOnMicRecording(params: StartOnMicRecordParams) {
  const mod = getMod();
  if (!mod?.startRecording) {
    throw new Error('当前版本或平台暂不支持上麦录制');
  }
  return mod.startRecording(params);
}

export async function stopNativeOnMicRecording(reason = 'user'): Promise<boolean> {
  const mod = getMod();
  if (!mod?.stopRecording) return false;
  return mod.stopRecording(reason);
}

export function updateNativeOnMicRecordUrl(sessionId: string, newUrl: string): void {
  const mod = getMod();
  if (!mod?.updateStreamUrl) return;
  try {
    mod.updateStreamUrl(sessionId, newUrl);
  } catch {}
}

export async function getNativeOnMicRecordState(): Promise<OnMicRecordStatePayload | null> {
  const mod = getMod();
  if (!mod?.getState) return null;
  try {
    return await mod.getState();
  } catch {
    return null;
  }
}

export async function recoverNativeOrphanedRecordings(): Promise<OnMicRecordFinishedPayload[]> {
  const mod = getMod();
  if (!mod?.recoverOrphanedRecordings) return [];
  try {
    const res = await mod.recoverOrphanedRecordings();
    return Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}

export function onOnMicRecordState(cb: (payload: OnMicRecordStatePayload) => void): () => void {
  if (!IS_SUPPORTED_OS) return () => {};
  const sub = getOnMicEmitter().addListener('OnMicRecord:state', cb);
  return () => sub.remove();
}

export function onOnMicRecordNeedRefreshUrl(
  cb: (payload: { sessionId: string; memberId: string; mode: 'big' | 'small' }) => void,
): () => void {
  if (!IS_SUPPORTED_OS) return () => {};
  const sub = getOnMicEmitter().addListener('OnMicRecord:needRefreshUrl', cb);
  return () => sub.remove();
}

export function onOnMicRecordFinished(
  cb: (payload: OnMicRecordFinishedPayload) => void,
): () => void {
  if (!IS_SUPPORTED_OS) return () => {};
  const sub = getOnMicEmitter().addListener('OnMicRecord:finished', cb);
  return () => sub.remove();
}

export function onOnMicRecordError(
  cb: (payload: { sessionId: string; message: string }) => void,
): () => void {
  if (!IS_SUPPORTED_OS) return () => {};
  const sub = getOnMicEmitter().addListener('OnMicRecord:error', cb);
  return () => sub.remove();
}
