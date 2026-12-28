import { DeviceEventEmitter, NativeEventEmitter, NativeModules, Platform } from 'react-native';

interface PocketNimChatroomNative {
  connect(appKey: string, account: string, token: string, roomId: string): Promise<boolean>;
  send(text: string, customJson: string): Promise<string>;
  disconnect(): void;
  status(): Promise<{ state: string; detail: string; connected: boolean }>;
  connectChannel?(
    channelKey: string,
    appKey: string,
    account: string,
    token: string,
    roomId: string,
  ): Promise<boolean>;
  connectChannelAuto?(
    channelKey: string,
    appKey: string,
    account: string,
    token: string,
    roomId: string,
    autoReconnect: boolean,
  ): Promise<boolean>;
  fetchChannelHistory?(
    channelKey: string,
    limit: number,
    anchorTime: number,
  ): Promise<ChatroomChannelNativeMessage[]>;
  switchChannelRoom?(
    channelKey: string,
    appKey: string,
    account: string,
    token: string,
    nextRoomId: string,
  ): Promise<boolean>;
  disconnectChannel?(channelKey: string): void;
  channelStatus?(
    channelKey: string,
  ): Promise<{ state: string; detail: string; connected: boolean }>;
}

const native: PocketNimChatroomNative | undefined = (NativeModules as any)?.PocketNimChatroom;

let chatroomEmitter: NativeEventEmitter | null = null;
function getChatroomEmitter() {
  if (Platform.OS === 'ios' && native && typeof NativeEventEmitter === 'function') {
    if (!chatroomEmitter) chatroomEmitter = new NativeEventEmitter(native as any);
    return chatroomEmitter;
  }
  return DeviceEventEmitter;
}

export function isPocketNimChatroomAvailable(): boolean {
  return (Platform.OS === 'android' || Platform.OS === 'ios') && !!native;
}

export type ChatroomNativeState =
  'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error';

export interface ChatroomNativeStatus {
  state: ChatroomNativeState;
  detail: string;
}

export interface ChatroomNativeMessage {
  uuid: string;

  msgType: number;
  text: string;
  fromNick: string;
  fromAvatar: string;
  fromAccount: string;
  time: number;

  ext: string;
}

export async function chatroomConnect(
  appKey: string,
  account: string,
  token: string,
  roomId: string,
): Promise<void> {
  if (!native) throw new Error('当前平台不支持原生聊天室通道');
  await native.connect(appKey, account, token, roomId);
}

export async function chatroomSend(text: string, customJson: string): Promise<string> {
  if (!native) throw new Error('当前平台不支持原生聊天室通道');
  return native.send(text, customJson);
}

export function chatroomDisconnect(): void {
  native?.disconnect?.();
}

export async function chatroomStatus(): Promise<{
  state: string;
  detail: string;
  connected: boolean;
}> {
  if (!native) return { state: 'unavailable', detail: '', connected: false };
  return native.status();
}

export interface ChatroomChannelNativeMessage extends ChatroomNativeMessage {
  channelKey: string;
  roomId: string;
  customRaw: string;
}

export interface ChatroomChannelNativeStatus extends ChatroomNativeStatus {
  channelKey: string;
  roomId: string;
}

export async function chatroomConnectChannel(
  channelKey: string,
  appKey: string,
  account: string,
  token: string,
  roomId: string,
): Promise<void> {
  if (!native?.connectChannel) throw new Error('当前平台不支持原生多通道聊天室');
  await native.connectChannel(channelKey, appKey, account, token, roomId);
}

export async function chatroomConnectChannelAuto(
  channelKey: string,
  appKey: string,
  account: string,
  token: string,
  roomId: string,
  autoReconnect = true,
): Promise<void> {
  if (native?.connectChannelAuto) {
    await native.connectChannelAuto(channelKey, appKey, account, token, roomId, autoReconnect);
    return;
  }
  await chatroomConnectChannel(channelKey, appKey, account, token, roomId);
}

export async function chatroomFetchChannelHistory(
  channelKey: string,
  limit = 30,
  anchorTime = 0,
): Promise<ChatroomChannelNativeMessage[]> {
  if (!native?.fetchChannelHistory) return [];
  const raw = await native.fetchChannelHistory(channelKey, limit, anchorTime);
  if (!Array.isArray(raw)) return [];
  return raw.map((e: any) => ({
    channelKey: String(e?.channelKey || channelKey),
    roomId: String(e?.roomId || ''),
    uuid: String(e?.uuid || ''),
    msgType: Number(e?.msgType ?? -1),
    text: String(e?.text || ''),
    fromNick: String(e?.fromNick || ''),
    fromAvatar: String(e?.fromAvatar || ''),
    fromAccount: String(e?.fromAccount || ''),
    time: Number(e?.time) || 0,
    ext: String(e?.ext || '{}'),
    customRaw: String(e?.customRaw || ''),
  }));
}

export async function chatroomSwitchChannelRoom(
  channelKey: string,
  appKey: string,
  account: string,
  token: string,
  nextRoomId: string,
): Promise<void> {
  if (!native?.switchChannelRoom) throw new Error('当前平台不支持原子切换聊天室');
  await native.switchChannelRoom(channelKey, appKey, account, token, nextRoomId);
}

export function chatroomDisconnectChannel(channelKey: string): void {
  native?.disconnectChannel?.(channelKey);
}

export async function chatroomChannelStatus(channelKey: string): Promise<{
  state: string;
  detail: string;
  connected: boolean;
}> {
  if (!native?.channelStatus) return { state: 'unavailable', detail: '', connected: false };
  return native.channelStatus(channelKey);
}

export function onChatroomChannelStatus(
  channelKey: string,
  listener: (status: ChatroomChannelNativeStatus) => void,
): () => void {
  const sub = getChatroomEmitter().addListener('PocketNimChatroom:channelStatus', (e: any) => {
    if (String(e?.channelKey || '') !== channelKey) return;
    listener({
      channelKey: String(e?.channelKey || ''),
      roomId: String(e?.roomId || ''),
      state: String(e?.state || 'idle') as ChatroomNativeState,
      detail: String(e?.detail || ''),
    });
  });
  return () => sub.remove();
}

export function onChatroomChannelMessage(
  channelKey: string,
  listener: (message: ChatroomChannelNativeMessage) => void,
): () => void {
  const sub = getChatroomEmitter().addListener('PocketNimChatroom:channelMessage', (e: any) => {
    if (String(e?.channelKey || '') !== channelKey) return;
    listener({
      channelKey: String(e?.channelKey || ''),
      roomId: String(e?.roomId || ''),
      uuid: String(e?.uuid || ''),
      msgType: Number(e?.msgType ?? -1),
      text: String(e?.text || ''),
      fromNick: String(e?.fromNick || ''),
      fromAvatar: String(e?.fromAvatar || ''),
      fromAccount: String(e?.fromAccount || ''),
      time: Number(e?.time) || 0,
      ext: String(e?.ext || '{}'),
      customRaw: String(e?.customRaw || ''),
    });
  });
  return () => sub.remove();
}

export function onChatroomStatus(
  listener: (status: ChatroomNativeStatus) => void,
  roomId?: string,
): () => void {
  const sub = getChatroomEmitter().addListener('PocketNimChatroom:status', (e: any) => {
    if (roomId && e?.roomId != null && String(e.roomId) !== roomId) return;
    listener({
      state: String(e?.state || 'idle') as ChatroomNativeState,
      detail: String(e?.detail || ''),
    });
  });
  return () => sub.remove();
}

export function onChatroomMessage(
  listener: (message: ChatroomNativeMessage) => void,
  roomId?: string,
): () => void {
  const sub = getChatroomEmitter().addListener('PocketNimChatroom:message', (e: any) => {
    if (roomId && e?.roomId != null && String(e.roomId) !== roomId) return;
    listener({
      uuid: String(e?.uuid || ''),
      msgType: Number(e?.msgType ?? -1),
      text: String(e?.text || ''),
      fromNick: String(e?.fromNick || ''),
      fromAvatar: String(e?.fromAvatar || ''),
      fromAccount: String(e?.fromAccount || ''),
      time: Number(e?.time) || 0,
      ext: String(e?.ext || '{}'),
    });
  });
  return () => sub.remove();
}

export function onChatroomSendResult(
  listener: (result: { idClient: string; ok: boolean; detail: string }) => void,
): () => void {
  const sub = getChatroomEmitter().addListener('PocketNimChatroom:sendResult', (e: any) => {
    listener({
      idClient: String(e?.idClient || ''),
      ok: !!e?.ok,
      detail: String(e?.detail || ''),
    });
  });
  return () => sub.remove();
}

export function onChatroomOnline(listener: (count: number) => void, roomId?: string): () => void {
  const sub = getChatroomEmitter().addListener('PocketNimChatroom:online', (e: any) => {
    if (roomId && e?.roomId != null && String(e.roomId) !== roomId) return;
    if (e?.count == null) return;
    const count = Number(e.count);
    if (Number.isInteger(count) && count >= 0) listener(count);
  });
  return () => sub.remove();
}
