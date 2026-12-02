import { NativeModules, Platform } from 'react-native';

export interface SnapshotResult {
  fileUri: string;
  contentUri: string;
  filename: string;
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
};

const native: NativeVideoSnapshot | undefined =
  Platform.OS === 'android' ? (NativeModules as any).VideoSnapshot : undefined;

export const isVideoSnapshotAvailable = !!native;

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
