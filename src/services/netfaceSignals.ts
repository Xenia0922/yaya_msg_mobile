import {
  chatroomChannelStatus,
  chatroomConnectChannel,
  chatroomDisconnectChannel,
  chatroomSwitchChannelRoom,
  isPocketNimChatroomAvailable,
  onChatroomChannelMessage,
  onChatroomChannelStatus,
} from '../native/PocketNimChatroom';
import {
  isPocketNimQChatAvailable,
  onQChatCustomNotification,
  onQChatNimStatus,
  qchatStatus,
} from '../native/PocketNimQChat';
import { loadNimCredentials } from './pocketNim/credentials';
import {
  acquireQChatKeepAlive,
  ensureQChatNimConnected,
  getLastQChatConnectError,
} from './pocketNim/qchat';
import { NIM_APP_KEY } from './pocketNim/runtime';
import type { NimCredentials } from './pocketNim/types';
import { netfaceSignal, type NetfaceSignalPayload } from '../utils/netfaceRules';
import { logInfo, logWarn } from '../utils/runtimeLog';

export const NETFACE_CHATROOM_CHANNEL = 'netface';

export type NetfaceSignalStatus =
  'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface NetfaceSignalCallbacks {
  onStatus: (status: NetfaceSignalStatus, detail?: string) => void;
  onSignal: (
    signal: NetfaceSignalPayload,
    receivedAt: number,
    source: 'chatroom' | 'notification',
  ) => void;
}

export class NetfaceSignalController {
  private readonly callbacks: NetfaceSignalCallbacks;
  private generation = 0;
  private nimReady = false;
  private chatroomReady = false;
  private lastEmitted: NetfaceSignalStatus = 'idle';
  private creds: NimCredentials | null = null;
  private unsubs: Array<() => void> = [];
  private releaseKeepAlive: (() => void) | null = null;
  private switching = false;
  private switchSeq = 0;
  private currentRoomId = '';

  constructor(callbacks: NetfaceSignalCallbacks) {
    this.callbacks = callbacks;
  }

  get healthy(): boolean {
    return this.nimReady && this.chatroomReady;
  }

  get status(): NetfaceSignalStatus {
    return this.lastEmitted;
  }

  private emitStatus(status: NetfaceSignalStatus, detail?: string) {
    if (status === this.lastEmitted && !detail) return;
    this.lastEmitted = status;
    this.callbacks.onStatus(status, detail);
  }

  private recomputeStatus(detail?: string) {
    if (this.nimReady && this.chatroomReady) {
      this.emitStatus('connected');
    } else if (this.lastEmitted === 'connected' || this.lastEmitted === 'reconnecting') {
      this.emitStatus('reconnecting', detail);
    }
  }

  async connect(roomId: string): Promise<boolean> {
    const cleanRoom = String(roomId || '').trim();
    if (!/^\d{1,32}$/.test(cleanRoom)) {
      throw new Error('口袋没有返回有效的云握手聊天室');
    }
    if (!isPocketNimChatroomAvailable() || !isPocketNimQChatAvailable()) {
      throw new Error('当前设备不支持原生云信信令通道');
    }

    // 通道已经健康时：同房间直接复用；不同房间热切，避免 disconnect + connect 并发抢同一通道导致卡在「通知连接中」。
    if (this.healthy) {
      if (this.currentRoomId === cleanRoom) {
        return true;
      }
      const preGen = this.generation;
      try {
        await this.switchRoom(cleanRoom);
        return true;
      } catch {
        // 若热切期间已被外部 disconnect()/新 connect() 接管，严禁复活僵尸连接。
        if (this.generation !== preGen) return false;
      }
    }

    this.disconnect(true);
    const gen = ++this.generation;
    this.nimReady = false;
    this.chatroomReady = false;
    this.switching = false;
    this.currentRoomId = '';
    this.emitStatus('connecting');
    this.releaseKeepAlive = acquireQChatKeepAlive('netface');

    this.unsubs.push(
      onChatroomChannelStatus(NETFACE_CHATROOM_CHANNEL, (st) => {
        if (gen !== this.generation) return;
        if (st.state === 'connected') {
          this.chatroomReady = true;
          this.recomputeStatus();
        } else if (st.state === 'reconnecting' || st.state === 'connecting') {
          if (this.switching) return;
          this.chatroomReady = false;
          if (this.lastEmitted === 'connected' || this.lastEmitted === 'reconnecting') {
            this.recomputeStatus(st.detail);
          } else {
            this.emitStatus('connecting');
          }
        } else if (st.state === 'disconnected' || st.state === 'error') {
          if (this.switching) return;
          this.chatroomReady = false;
          this.emitStatus('disconnected', st.detail || '聊天室通知断开');
        }
      }),
    );

    this.unsubs.push(
      onChatroomChannelMessage(NETFACE_CHATROOM_CHANNEL, (msg) => {
        if (gen !== this.generation) return;
        const parsed = netfaceSignal({
          customRaw: msg.customRaw,
          custom: msg.ext,
        });
        if (!parsed) return;
        logInfo(`[netface.signal] chatroom ${parsed.messageType}`, 'netface');
        this.callbacks.onSignal(parsed, Date.now(), 'chatroom');
      }),
    );

    this.unsubs.push(
      onQChatNimStatus((st) => {
        if (gen !== this.generation) return;
        if (st.state === 'connected') {
          this.nimReady = true;
          this.recomputeStatus();
        } else if (st.state === 'reconnecting' || st.state === 'connecting') {
          this.nimReady = false;
          this.recomputeStatus(st.detail);
        } else if (st.state === 'disconnected' || st.state === 'error') {
          this.nimReady = false;
          this.emitStatus('disconnected', st.detail || '主通知连接断开');
        }
      }),
    );

    this.unsubs.push(
      onQChatCustomNotification((notice) => {
        if (gen !== this.generation) return;
        const parsed = netfaceSignal({ customRaw: notice.content, custom: notice.content });
        if (!parsed) return;
        logInfo(`[netface.signal] notify ${parsed.messageType}`, 'netface');
        this.callbacks.onSignal(parsed, notice.receivedAt || Date.now(), 'notification');
      }),
    );

    try {
      const creds = await loadNimCredentials();
      if (gen !== this.generation) return false;
      if (!creds) throw new Error('未取到云信登录凭证，请重新登录口袋48账号');
      this.creds = creds;

      logInfo(`[netface.signal] connecting dual-channel roomId=${cleanRoom}`, 'netface');

      const [nimResult, crResult] = await Promise.allSettled([
        ensureQChatNimConnected({ requireNim: true }),
        chatroomConnectChannel(
          NETFACE_CHATROOM_CHANNEL,
          NIM_APP_KEY,
          creds.accid,
          creds.token,
          cleanRoom,
        ),
      ]);
      if (gen !== this.generation) {
        // 新一轮 connect/disconnect 已接管同一个 channel，不能在这里误断新连接。
        return false;
      }

      let [nimSt, crSt] = await Promise.all([
        qchatStatus().catch(() => null),
        chatroomChannelStatus(NETFACE_CHATROOM_CHANNEL).catch(() => null),
      ]);
      if (gen !== this.generation) return false;

      let retryNimError = '';
      if (!nimSt?.nimConnected) {
        logWarn('[netface.signal] NIM 自定义通知连接首次未就绪，800ms 后重试一次', 'netface');
        await new Promise<void>((resolve) => setTimeout(resolve, 800));
        if (gen !== this.generation) return false;
        try {
          await ensureQChatNimConnected({ requireNim: true });
        } catch (retryErr: any) {
          retryNimError = String(retryErr?.message || retryErr || '').trim();
        }
        if (gen !== this.generation) return false;
        [nimSt, crSt] = await Promise.all([
          qchatStatus().catch(() => null),
          chatroomChannelStatus(NETFACE_CHATROOM_CHANNEL).catch(() => null),
        ]);
        if (gen !== this.generation) return false;
      }

      this.nimReady = !!nimSt?.nimConnected;
      this.chatroomReady = !!crSt?.connected;
      if (!this.nimReady || !this.chatroomReady) {
        if (!this.nimReady) {
          const nimErr =
            retryNimError ||
            getLastQChatConnectError() ||
            (nimResult.status === 'rejected'
              ? String(nimResult.reason?.message || nimResult.reason || '').trim()
              : '') ||
            (nimSt?.nimState ? `nimState=${nimSt.nimState}` : '');
          throw new Error(
            nimErr ? `云信自定义通知连接未就绪（${nimErr}）` : '云信自定义通知连接未就绪',
          );
        }
        const crErr =
          crResult.status === 'rejected'
            ? String(crResult.reason?.message || crResult.reason || '').trim()
            : '';
        throw new Error(crErr ? `云握手聊天室连接未就绪（${crErr}）` : '云握手聊天室连接未就绪');
      }
      this.currentRoomId = cleanRoom;
      this.emitStatus('connected');
      return true;
    } catch (err: any) {
      if (gen === this.generation) {
        const msg = String(err?.message || err || '实时通知连接失败');
        logWarn(`[netface.signal] connect failed: ${msg}`, 'netface');
        // 连接失败不能再把 keepAlive / unsubs 留在原地等下一次 connect：
        // 立即释放，避免重复注册监听、占用 QChat keepAlive。
        this.nimReady = false;
        this.chatroomReady = false;
        this.switching = false;
        this.cleanupTransports();
        this.emitStatus('disconnected', msg);
      }
      throw err;
    }
  }

  async switchRoom(nextRoomId: string): Promise<void> {
    const cleanRoom = String(nextRoomId || '').trim();
    if (!/^\d{1,32}$/.test(cleanRoom)) {
      throw new Error('口袋入场响应没有返回有效的成员聊天室');
    }
    if (this.healthy && this.currentRoomId === cleanRoom) {
      return;
    }
    const gen = this.generation;
    const mySwitch = ++this.switchSeq;
    const creds = this.creds || (await loadNimCredentials());
    if (gen !== this.generation || mySwitch !== this.switchSeq) {
      throw new Error('云握手通知连接已重置');
    }
    if (!creds) throw new Error('未取到云信登录凭证，请重新登录口袋48账号');

    if (!this.nimReady) {
      const ok = await ensureQChatNimConnected({ requireNim: true });
      if (gen !== this.generation || mySwitch !== this.switchSeq) {
        throw new Error('云握手通知连接已重置');
      }
      const nimSt = await qchatStatus().catch(() => null);
      if (!ok || !nimSt?.nimConnected) {
        const detail = getLastQChatConnectError();
        throw new Error(
          detail
            ? `云信自定义通知连接已中断（${detail}），请重试入场`
            : '云信自定义通知连接已中断，请重试入场',
        );
      }
      this.nimReady = true;
    }

    this.switching = true;
    logInfo(`[netface.signal] switchRoom -> ${cleanRoom}`, 'netface');
    try {
      await chatroomSwitchChannelRoom(
        NETFACE_CHATROOM_CHANNEL,
        NIM_APP_KEY,
        creds.accid,
        creds.token,
        cleanRoom,
      );
      if (gen !== this.generation || mySwitch !== this.switchSeq) {
        throw new Error('成员聊天室连接已取消');
      }
      this.chatroomReady = true;
      this.currentRoomId = cleanRoom;
      if (!this.nimReady) throw new Error('云信自定义通知连接已中断');
      this.emitStatus('connected');
      logInfo(`[netface.signal] switchRoom success roomId=${cleanRoom}`, 'netface');
    } catch (err: any) {
      if (gen === this.generation && mySwitch === this.switchSeq) {
        const crSt = await chatroomChannelStatus(NETFACE_CHATROOM_CHANNEL).catch(() => ({
          connected: false,
        }));
        // 切换失败后以底层真实 channelStatus 为准，避免 healthy 与 UI 状态不一致。
        this.chatroomReady = !!crSt.connected;
        if (!this.chatroomReady) this.currentRoomId = '';
        const msg = String(err?.message || err || '成员聊天室切换失败');
        logWarn(`[netface.signal] switchRoom failed: ${msg}`, 'netface');
        if (this.nimReady && this.chatroomReady) {
          this.emitStatus('connected');
        } else {
          this.emitStatus('reconnecting', msg);
        }
      }
      throw err;
    } finally {
      if (gen === this.generation && mySwitch === this.switchSeq) {
        this.switching = false;
      }
    }
  }

  private cleanupTransports(): void {
    while (this.unsubs.length) {
      const off = this.unsubs.pop();
      try {
        off?.();
      } catch {}
    }
    if (this.releaseKeepAlive) {
      try {
        this.releaseKeepAlive();
      } catch {}
      this.releaseKeepAlive = null;
    }
    if (isPocketNimChatroomAvailable()) {
      try {
        chatroomDisconnectChannel(NETFACE_CHATROOM_CHANNEL);
      } catch {}
    }
  }

  disconnect(silent = false): void {
    this.generation += 1;
    this.switchSeq += 1;
    this.nimReady = false;
    this.chatroomReady = false;
    this.switching = false;
    this.currentRoomId = '';
    this.creds = null;
    this.cleanupTransports();
    if (!silent) this.emitStatus('disconnected');
    else this.lastEmitted = 'idle';
  }
}
