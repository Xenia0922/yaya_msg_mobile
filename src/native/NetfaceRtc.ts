import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
  requireNativeComponent,
  type ViewProps,
} from 'react-native';

export type NetfaceAudioRoute =
  'speaker' | 'receiver' | 'bluetooth' | 'headphone' | 'usb' | 'airplay' | 'unknown';

export type NetfaceViewMode = 'fit' | 'fill';
export type NetfaceStreamRole = 'local' | 'remote';

interface NetfaceRtcNative {
  createEngine(appId: number, appSign: string, scenario: number): Promise<boolean>;
  destroyEngine(): Promise<boolean>;
  startPreview(mirror: boolean): Promise<boolean>;
  stopPreview(): Promise<boolean>;
  loginRoom(roomId: string, userId: string, userName: string): Promise<boolean>;
  logoutRoom(roomId: string): Promise<boolean>;
  startPublishingStream(streamId: string): Promise<boolean>;
  stopPublishingStream(): Promise<boolean>;
  startPlayingStream(streamId: string): Promise<boolean>;
  stopPlayingStream(streamId: string): Promise<boolean>;
  muteMicrophone(mute: boolean): void;
  mutePlayStreamAudio(streamId: string, mute: boolean): void;
  enableCamera(enable: boolean): void;
  useFrontCamera(front: boolean): void;
  setAudioRouteToSpeaker(speaker: boolean): void;
  getAudioRoute(): Promise<NetfaceAudioRoute>;
  getAudioOutputDiagnostics?(): Promise<NetfaceAudioOutputDiagnostics>;
  startSoundLevelMonitor(intervalMs: number): void;
  stopSoundLevelMonitor(): void;
  startNetworkSpeedTest?(
    expectedUplinkKbps: number,
    expectedDownlinkKbps: number,
    intervalMs: number,
  ): Promise<boolean>;
  stopNetworkSpeedTest?(): void;
  setKeepScreenOn(enable: boolean): void;
  requestPermissions?(): Promise<NetfacePermissionResult>;
}

const native: NetfaceRtcNative | undefined = (NativeModules as any)?.NetfaceRtc;

let netfaceEmitter: NativeEventEmitter | null = null;
function getNetfaceEmitter() {
  if (Platform.OS === 'ios' && native && typeof NativeEventEmitter === 'function') {
    if (!netfaceEmitter) netfaceEmitter = new NativeEventEmitter(native as any);
    return netfaceEmitter;
  }
  return DeviceEventEmitter;
}

export function isNetfaceRtcAvailable(): boolean {
  return (Platform.OS === 'android' || Platform.OS === 'ios') && !!native;
}

export interface NetfaceVideoViewProps extends ViewProps {
  streamRole: NetfaceStreamRole;
  streamId?: string;
  viewMode?: NetfaceViewMode;
  active?: boolean;
}

export const NetfaceVideoView =
  Platform.OS === 'android' || Platform.OS === 'ios'
    ? (() => {
        try {
          return requireNativeComponent<NetfaceVideoViewProps>('NetfaceVideoView');
        } catch {
          return null;
        }
      })()
    : null;

export async function createNetfaceEngine(
  appId: number,
  appSign: string,
  scenario = 3,
): Promise<void> {
  if (!native) throw new Error('当前构建未包含云握手音视频引擎');
  await native.createEngine(appId, appSign, scenario);
}

export async function destroyNetfaceEngine(): Promise<void> {
  if (!native) return;
  await native.destroyEngine();
}

export async function startNetfacePreview(mirror = true): Promise<void> {
  if (!native) return;
  await native.startPreview(mirror);
}

export async function stopNetfacePreview(): Promise<void> {
  if (!native) return;
  await native.stopPreview();
}

export async function loginNetfaceRoom(
  roomId: string,
  userId: string,
  userName: string,
): Promise<void> {
  if (!native) throw new Error('当前构建未包含云握手音视频引擎');
  await native.loginRoom(roomId, userId, userName);
}

export async function logoutNetfaceRoom(roomId: string): Promise<void> {
  if (!native) return;
  await native.logoutRoom(roomId);
}

export async function startNetfacePublishing(streamId: string): Promise<void> {
  if (!native) throw new Error('当前构建未包含云握手音视频引擎');
  await native.startPublishingStream(streamId);
}

export async function stopNetfacePublishing(): Promise<void> {
  if (!native) return;
  await native.stopPublishingStream();
}

export async function startNetfacePlaying(streamId: string): Promise<void> {
  if (!native) throw new Error('当前构建未包含云握手音视频引擎');
  await native.startPlayingStream(streamId);
}

export async function stopNetfacePlaying(streamId: string): Promise<void> {
  if (!native) return;
  await native.stopPlayingStream(streamId);
}

export function muteNetfaceMicrophone(mute: boolean): void {
  native?.muteMicrophone?.(mute);
}

export function muteNetfaceRemoteAudio(streamId: string, mute: boolean): void {
  if (!streamId) return;
  native?.mutePlayStreamAudio?.(streamId, mute);
}

export function enableNetfaceCamera(enable: boolean): void {
  native?.enableCamera?.(enable);
}

export function setNetfaceFrontCamera(front: boolean): void {
  native?.useFrontCamera?.(front);
}

export function setNetfaceSpeakerRoute(speaker: boolean): void {
  native?.setAudioRouteToSpeaker?.(speaker);
}

export async function getNetfaceAudioRoute(): Promise<NetfaceAudioRoute> {
  if (!native?.getAudioRoute) return 'unknown';
  try {
    return await native.getAudioRoute();
  } catch {
    return 'unknown';
  }
}

export interface NetfaceAudioOutputDiagnostics {
  voiceVolume: number;
  voiceMaxVolume: number;
  mediaVolume: number;
  mediaMaxVolume: number;
  audioMode: number;
  route: NetfaceAudioRoute;
}

export async function getNetfaceAudioOutputDiagnostics(): Promise<NetfaceAudioOutputDiagnostics | null> {
  if (!native?.getAudioOutputDiagnostics) return null;
  try {
    const raw = await native.getAudioOutputDiagnostics();
    if (!raw || typeof raw !== 'object') return null;
    return {
      voiceVolume: Number(raw.voiceVolume ?? -1),
      voiceMaxVolume: Number(raw.voiceMaxVolume ?? -1),
      mediaVolume: Number(raw.mediaVolume ?? -1),
      mediaMaxVolume: Number(raw.mediaMaxVolume ?? -1),
      audioMode: Number(raw.audioMode ?? -1),
      route: String(raw.route || 'unknown') as NetfaceAudioRoute,
    };
  } catch {
    return null;
  }
}

export function startNetfaceSoundLevel(intervalMs = 100): void {
  native?.startSoundLevelMonitor?.(intervalMs);
}

export function stopNetfaceSoundLevel(): void {
  native?.stopSoundLevelMonitor?.();
}

export interface NetfaceSpeedTestQuality {
  type: 'uplink' | 'downlink';
  connectCost: number;
  rtt: number;
  packetLostRate: number;
  quality: number;
}

export interface NetfaceSpeedTestError {
  type: 'uplink' | 'downlink';
  errorCode: number;
}

export function isNetfaceSpeedTestSupported(): boolean {
  return typeof native?.startNetworkSpeedTest === 'function';
}

export async function startNetfaceNetworkSpeedTest(
  expectedUplinkKbps = 900,
  expectedDownlinkKbps = 1500,
  intervalMs = 1500,
): Promise<void> {
  if (!native?.startNetworkSpeedTest) {
    throw new Error('当前构建暂不支持云握测速');
  }
  await native.startNetworkSpeedTest(expectedUplinkKbps, expectedDownlinkKbps, intervalMs);
}

export function stopNetfaceNetworkSpeedTest(): void {
  native?.stopNetworkSpeedTest?.();
}

export function setNetfaceKeepScreenOn(enable: boolean): void {
  native?.setKeepScreenOn?.(!!enable);
}

export interface NetfacePermissionResult {
  granted: boolean;
  cameraGranted: boolean;
  micGranted: boolean;
  bluetoothGranted: boolean;
  message?: string;
}

export async function requestNetfacePermissions(): Promise<NetfacePermissionResult> {
  if (Platform.OS === 'ios') {
    if (!native?.requestPermissions) {
      return {
        granted: false,
        cameraGranted: false,
        micGranted: false,
        bluetoothGranted: true,
        message: '当前构建未包含云握手音视频权限模块',
      };
    }
    return native.requestPermissions();
  }
  if (Platform.OS !== 'android') {
    return { granted: false, cameraGranted: false, micGranted: false, bluetoothGranted: false };
  }
  const perms: string[] = [
    PermissionsAndroid.PERMISSIONS.CAMERA,
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  ];
  const needsBtConnect = Number(Platform.Version) >= 31;
  if (needsBtConnect && PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT) {
    perms.push(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
  }
  const res = await PermissionsAndroid.requestMultiple(perms as any);
  const cameraGranted =
    res[PermissionsAndroid.PERMISSIONS.CAMERA] === PermissionsAndroid.RESULTS.GRANTED;
  const micGranted =
    res[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === PermissionsAndroid.RESULTS.GRANTED;
  const bluetoothGranted = needsBtConnect
    ? res[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] === PermissionsAndroid.RESULTS.GRANTED
    : true;

  if (!cameraGranted || !micGranted) {
    const missing = [!cameraGranted ? '相机' : '', !micGranted ? '麦克风' : '']
      .filter(Boolean)
      .join('和');
    return {
      granted: false,
      cameraGranted,
      micGranted,
      bluetoothGranted,
      message: `请授予${missing}权限后再进入云握手（可在系统设置 → 应用权限中开启）`,
    };
  }
  return {
    granted: true,
    cameraGranted,
    micGranted,
    bluetoothGranted,
  };
}

export interface NetfaceRtcStreamInfo {
  streamId: string;
  userId: string;
  userName: string;
  extraInfo: string;
}

export function onNetfaceRoomState(
  listener: (e: { roomId: string; state: number; errorCode: number }) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:roomStateUpdate', (raw: any) => {
    listener({
      roomId: String(raw?.roomId || ''),
      state: Number(raw?.state ?? 0),
      errorCode: Number(raw?.errorCode ?? 0),
    });
  });
  return () => sub.remove();
}

export function onNetfaceRoomStreams(
  listener: (e: { roomId: string; updateType: number; streamList: NetfaceRtcStreamInfo[] }) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:roomStreamUpdate', (raw: any) => {
    const list: NetfaceRtcStreamInfo[] = Array.isArray(raw?.streamList)
      ? raw.streamList.map((s: any) => ({
          streamId: String(s?.streamId || ''),
          userId: String(s?.userId || ''),
          userName: String(s?.userName || ''),
          extraInfo: String(s?.extraInfo || ''),
        }))
      : [];
    listener({
      roomId: String(raw?.roomId || ''),
      updateType: Number(raw?.updateType ?? 0),
      streamList: list,
    });
  });
  return () => sub.remove();
}

export function onNetfacePublisherState(
  listener: (e: { streamId: string; state: number; errorCode: number }) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:publisherStateUpdate', (raw: any) => {
    listener({
      streamId: String(raw?.streamId || ''),
      state: Number(raw?.state ?? 0),
      errorCode: Number(raw?.errorCode ?? 0),
    });
  });
  return () => sub.remove();
}

export function onNetfacePlayerState(
  listener: (e: { streamId: string; state: number; errorCode: number }) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:playerStateUpdate', (raw: any) => {
    listener({
      streamId: String(raw?.streamId || ''),
      state: Number(raw?.state ?? 0),
      errorCode: Number(raw?.errorCode ?? 0),
    });
  });
  return () => sub.remove();
}

export function onNetfaceCapturedSoundLevel(listener: (soundLevel: number) => void): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:capturedSoundLevel', (raw: any) => {
    listener(Math.max(0, Math.min(100, Number(raw?.soundLevel) || 0)));
  });
  return () => sub.remove();
}

export function onNetfaceAudioRouteChange(
  listener: (route: NetfaceAudioRoute) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:audioRouteChange', (raw: any) => {
    listener(String(raw?.route || 'unknown') as NetfaceAudioRoute);
  });
  return () => sub.remove();
}

export function onNetfaceFirstFrame(
  listener: (e: { role: 'local' | 'remote'; streamId: string }) => void,
): () => void {
  const subPub = getNetfaceEmitter().addListener('NetfaceRtc:publisherFirstFrame', () => {
    listener({ role: 'local', streamId: '' });
  });
  const subPlay = getNetfaceEmitter().addListener('NetfaceRtc:playerFirstFrame', (raw: any) => {
    listener({ role: 'remote', streamId: String(raw?.streamId || '') });
  });
  return () => {
    subPub.remove();
    subPlay.remove();
  };
}

export interface NetfacePlayerQuality {
  streamId: string;
  audioRecvFPS: number;
  audioRenderFPS: number;
  audioKBPS: number;
  audioBreakRate: number;
  rtt: number;
  packetLostRate: number;
  level: number;
}

export function onNetfaceAudioFirstFrame(listener: (e: { streamId: string }) => void): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:playerAudioFirstFrame', (raw: any) => {
    listener({ streamId: String(raw?.streamId || '') });
  });
  return () => sub.remove();
}

export function onNetfaceRemoteMicState(
  listener: (e: { streamId: string; state: number }) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:remoteMicStateUpdate', (raw: any) => {
    listener({
      streamId: String(raw?.streamId || ''),
      state: Number(raw?.state ?? -1),
    });
  });
  return () => sub.remove();
}

export function onNetfacePlayerQuality(listener: (e: NetfacePlayerQuality) => void): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:playerQualityUpdate', (raw: any) => {
    listener({
      streamId: String(raw?.streamId || ''),
      audioRecvFPS: Number(raw?.audioRecvFPS ?? 0),
      audioRenderFPS: Number(raw?.audioRenderFPS ?? 0),
      audioKBPS: Number(raw?.audioKBPS ?? 0),
      audioBreakRate: Number(raw?.audioBreakRate ?? 0),
      rtt: Number(raw?.rtt ?? 0),
      packetLostRate: Number(raw?.packetLostRate ?? 0),
      level: Number(raw?.level ?? 5),
    });
  });
  return () => sub.remove();
}

export function onNetfaceDeviceException(
  listener: (e: { exceptionType: number; deviceType: number; deviceId: string }) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:localDeviceException', (raw: any) => {
    listener({
      exceptionType: Number(raw?.exceptionType ?? -1),
      deviceType: Number(raw?.deviceType ?? -1),
      deviceId: String(raw?.deviceId || ''),
    });
  });
  return () => sub.remove();
}

export function onNetfaceDebugError(
  listener: (e: { errorCode: number; funcName: string; info: string }) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:debugError', (raw: any) => {
    listener({
      errorCode: Number(raw?.errorCode ?? 0),
      funcName: String(raw?.funcName || ''),
      info: String(raw?.info || ''),
    });
  });
  return () => sub.remove();
}

export function onNetfaceVideoSizeChanged(
  listener: (e: {
    role: NetfaceStreamRole;
    streamId: string;
    width: number;
    height: number;
  }) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:videoSizeChanged', (raw: any) => {
    listener({
      role: raw?.role === 'local' ? 'local' : 'remote',
      streamId: String(raw?.streamId || ''),
      width: Number(raw?.width ?? 0),
      height: Number(raw?.height ?? 0),
    });
  });
  return () => sub.remove();
}

export function onNetfaceNetworkSpeedTestQuality(
  listener: (e: NetfaceSpeedTestQuality) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:networkSpeedTestQuality', (raw: any) => {
    listener({
      type: raw?.type === 'downlink' ? 'downlink' : 'uplink',
      connectCost: Number(raw?.connectCost ?? 0),
      rtt: Number(raw?.rtt ?? 0),
      packetLostRate: Number(raw?.packetLostRate ?? 0),
      quality: Number(raw?.quality ?? 5),
    });
  });
  return () => sub.remove();
}

export function onNetfaceNetworkSpeedTestError(
  listener: (e: NetfaceSpeedTestError) => void,
): () => void {
  const sub = getNetfaceEmitter().addListener('NetfaceRtc:networkSpeedTestError', (raw: any) => {
    listener({
      type: raw?.type === 'downlink' ? 'downlink' : 'uplink',
      errorCode: Number(raw?.errorCode ?? 0),
    });
  });
  return () => sub.remove();
}
