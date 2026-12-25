/**
 * 云握手实时信令与会话状态机（零 React Native 依赖，可离线 100% 单元测试）。
 *
 * 对齐桌面端 yk1z/yaya_msg v3.4.1（netface-feature.js）：
 * - 15 秒叫号（NETFACE_NEXT_FANS）管理、去重、超时转 status=5 及刷新调和
 * - 互动中控制信令（START / PAUSE / CONTINUE / END / KICKUSER / ADMIN_MSG）
 * - pendingSignals 缓存队列按 receivedAt 精准重放与 deadline+5s 兜底结束
 */

import type { NetfaceEventItem, NetfaceRoomTarget, NetfaceSignalPayload } from './netfaceRules';

export interface NetfaceEntryCall {
  eventId: string;
  deadline: number;
  receivedAt: number;
  signalTime: number;
  expired: boolean;
  starName: string;
  reservationId: string;
}

export interface NetfacePendingSignal {
  signal: NetfaceSignalPayload;
  receivedAt: number;
}

export interface NetfaceCallSession extends NetfaceRoomTarget {
  eventId: string;
  imRoomId: string;
  reservationId: string;
  duration: number;
  starName: string;
  starAvatar: string;
  teamName: string;

  started: boolean;
  paused: boolean;
  ending: boolean;
  joined: boolean;
  muted: boolean;
  camera: boolean;
  remainingTime: number;
  deadline: number;
  lastSignalTime: number;
  rtcStatus: string;
  staffMessage: string;
  staffIsError: boolean;
  finishedReason: string | null;
  shouldQuitApi: boolean;
}

export const NETFACE_ENTRY_CALL_MS = 15_000;
export const NETFACE_PENDING_MAX = 128;
export const NETFACE_HARD_EXPIRY_GRACE_MS = 5_000;

export function createCallSession(params: {
  eventId: string;
  info: any;
  room: NetfaceRoomTarget;
  sessionState: { started: boolean; paused: boolean; remainingTime: number; deadline: number };
}): NetfaceCallSession {
  const { eventId, info, room, sessionState } = params;
  const star = info?.starInfo || {};
  return {
    ...room,
    eventId: String(eventId),
    imRoomId: String(info?.imRoomId ?? ''),
    reservationId: String(info?.reservationId ?? ''),
    duration: Number(info?.duration) || 0,
    starName: String(star?.name || star?.nickname || '成员'),
    starAvatar: String(star?.avatar || ''),
    teamName: String(star?.teamName || ''),

    started: sessionState.started,
    paused: sessionState.paused,
    ending: false,
    joined: false,
    muted: false,
    camera: true,
    remainingTime: sessionState.remainingTime,
    deadline: sessionState.deadline,
    lastSignalTime: 0,
    rtcStatus: '正在连接音视频',
    staffMessage: '',
    staffIsError: false,
    finishedReason: null,
    shouldQuitApi: false,
  };
}

export function receiveEntryCall(params: {
  calls: Map<string, NetfaceEntryCall>;
  events: NetfaceEventItem[];
  signal: NetfaceSignalPayload;
  userId: string;
  activeEventId?: string;
  receivedAt?: number;
}): { accepted: boolean; entryCall?: NetfaceEntryCall; events: NetfaceEventItem[] } {
  const { calls, events, signal, userId, activeEventId } = params;
  const receivedAt = params.receivedAt ?? Date.now();
  const eventId = String(signal.eventId || signal.sourceId || '');
  if (
    !eventId ||
    !userId ||
    String(signal.targetId || '') !== userId ||
    activeEventId === eventId
  ) {
    return { accepted: false, events };
  }
  const item = events.find((event) => event.eventId === eventId && event.ordered);
  if (!item) return { accepted: false, events };
  if (
    item.reservationId &&
    signal.reservationId &&
    String(item.reservationId) !== String(signal.reservationId)
  ) {
    return { accepted: false, events };
  }
  const previous = calls.get(eventId);
  const signalTime = Number(signal.signTime) || 0;
  if (previous) {
    if (!previous.expired) {
      return { accepted: false, events };
    }
    if (previous.signalTime && (!signalTime || signalTime <= previous.signalTime)) {
      return { accepted: false, events };
    }
  }
  const nextCall: NetfaceEntryCall = {
    eventId,
    deadline: receivedAt + NETFACE_ENTRY_CALL_MS,
    receivedAt,
    signalTime,
    expired: false,
    starName: item.starName || '成员',
    reservationId: String(signal.reservationId || item.reservationId || ''),
  };
  calls.set(eventId, nextCall);
  const nextEvents = events.map((ev) =>
    ev.eventId === eventId ? { ...ev, status: 3, statusText: '等待进入' } : ev,
  );
  return { accepted: true, entryCall: nextCall, events: nextEvents };
}

export function expireEntryCalls(params: {
  calls: Map<string, NetfaceEntryCall>;
  events: NetfaceEventItem[];
  activeEventId?: string;
  now?: number;
}): { changed: boolean; events: NetfaceEventItem[]; removedIds: string[] } {
  const { calls, activeEventId } = params;
  const now = params.now ?? Date.now();
  let changed = false;
  const removedIds: string[] = [];
  const nextMap = new Map<string, number>();

  for (const [eventId, call] of calls) {
    const item = params.events.find((ev) => ev.eventId === eventId && ev.ordered);
    if (!item || activeEventId === eventId) {
      calls.delete(eventId);
      removedIds.push(eventId);
      continue;
    }
    const seconds = Math.max(0, Math.ceil((call.deadline - now) / 1000));
    if (seconds === 0 && !call.expired) {
      call.expired = true;
      nextMap.set(eventId, 5);
      changed = true;
    }
  }

  if (!changed) {
    return { changed: false, events: params.events, removedIds };
  }
  const nextEvents = params.events.map((ev) =>
    nextMap.has(ev.eventId) ? { ...ev, status: 5, statusText: '超时未入场' } : ev,
  );
  return { changed: true, events: nextEvents, removedIds };
}

export function reconcileEntryCallsAfterRefresh(params: {
  calls: Map<string, NetfaceEntryCall>;
  events: NetfaceEventItem[];
  prevOrderedItems: NetfaceEventItem[];
  refreshStartedAt: number;
}): NetfaceEventItem[] {
  const { calls, prevOrderedItems, refreshStartedAt } = params;
  let nextEvents = [...params.events];
  for (const [eventId, call] of calls) {
    let item = nextEvents.find((ev) => ev.eventId === eventId);
    if (!item?.ordered && call.receivedAt >= refreshStartedAt) {
      const preserved = prevOrderedItems.find((ev) => ev.eventId === eventId);
      if (preserved) {
        nextEvents = nextEvents.filter((ev) => ev.eventId !== eventId);
        item = { ...preserved };
        nextEvents.push(item);
      }
    }
    if (!item?.ordered) {
      calls.delete(eventId);
    } else {
      // 本地 15 秒未到但服务端已返回 status=5（超时未入场）时，必须以服务端为准，
      // 不能因为本地倒计时还在就把它重置回「等待进入」让用户再次入场。
      const serverExpired = Number(item.status) === 5;
      if (serverExpired) call.expired = true;
      const targetStatus = call.expired || serverExpired ? 5 : 3;
      const targetText = targetStatus === 5 ? '超时未入场' : '等待进入';
      nextEvents = nextEvents.map((ev) =>
        ev.eventId === eventId ? { ...ev, status: targetStatus, statusText: targetText } : ev,
      );
    }
  }
  return nextEvents;
}

export function enqueuePendingSignal(
  queue: NetfacePendingSignal[],
  signal: NetfaceSignalPayload,
  receivedAt = Date.now(),
): { overflow: boolean } {
  if (queue.length >= NETFACE_PENDING_MAX) {
    return { overflow: true };
  }
  queue.push({ signal, receivedAt });
  return { overflow: false };
}

export function applyNetfaceControlSignal(
  session: NetfaceCallSession,
  signal: NetfaceSignalPayload,
  receivedAt = Date.now(),
): { session: NetfaceCallSession; applied: boolean; refreshNeeded?: boolean } {
  if (session.finishedReason) return { session, applied: false };

  const sourceId = signal.sourceId || signal.eventId;
  if (sourceId && String(sourceId) !== String(session.eventId)) {
    return { session, applied: false };
  }
  if (!sourceId && !signal.reservationId && signal.messageType !== 'NETFACE_KICKUSER') {
    return { session, applied: false };
  }
  if (
    signal.targetId &&
    String(signal.targetId) !== '0' &&
    String(signal.targetId) !== session.userId
  ) {
    return { session, applied: false };
  }
  if (
    signal.reservationId &&
    session.reservationId &&
    String(signal.reservationId) !== String(session.reservationId)
  ) {
    return { session, applied: false };
  }
  const isBroadcastAdminMsg =
    signal.messageType === 'NETFACE_ADMIN_MSG' && String(signal.targetId || '') === '0';
  if (
    !signal.reservationId &&
    !isBroadcastAdminMsg &&
    String(signal.targetId || '') !== session.userId
  ) {
    return { session, applied: false };
  }
  if (
    session.ending &&
    signal.messageType !== 'NETFACE_END' &&
    signal.messageType !== 'NETFACE_KICKUSER'
  ) {
    return { session, applied: false };
  }
  const signalTime = Number(signal.signTime) || 0;
  if (signalTime && signalTime < session.lastSignalTime) {
    return { session, applied: false };
  }

  if (signal.messageType === 'NETFACE_ADMIN_MSG') {
    return {
      applied: true,
      session: {
        ...session,
        lastSignalTime: signalTime || session.lastSignalTime,
        staffMessage: String(signal.text || ''),
        staffIsError: false,
      },
    };
  }

  if (signal.messageType === 'NETFACE_START') {
    if (session.started || String(signal.targetId || '') === '0') {
      return { session, applied: false };
    }
    const duration = Number(signal.duration ?? session.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      return { session, applied: false };
    }
    return {
      applied: true,
      session: {
        ...session,
        started: true,
        paused: false,
        deadline: receivedAt + duration * 1000,
        remainingTime: duration,
        rtcStatus: '互动中',
        lastSignalTime: signalTime || session.lastSignalTime,
      },
    };
  }

  if (signal.messageType === 'NETFACE_PAUSE') {
    if (!session.started || session.paused) {
      return { session, applied: false };
    }
    const rem = Math.max(0, (session.deadline - receivedAt) / 1000);
    return {
      applied: true,
      session: {
        ...session,
        paused: true,
        remainingTime: rem,
        rtcStatus: '工作人员已暂停互动',
        lastSignalTime: signalTime || session.lastSignalTime,
      },
    };
  }

  if (signal.messageType === 'NETFACE_CONTINUE') {
    if (!session.started || !session.paused) {
      return { session, applied: false };
    }
    const rem = Number(session.remainingTime || 0);
    return {
      applied: true,
      session: {
        ...session,
        paused: false,
        deadline: receivedAt + rem * 1000,
        rtcStatus: '互动中',
        lastSignalTime: signalTime || session.lastSignalTime,
      },
    };
  }

  if (signal.messageType === 'NETFACE_END' || signal.messageType === 'NETFACE_KICKUSER') {
    if (String(signal.targetId || '') === '0') {
      return { session, applied: false };
    }
    return {
      applied: true,
      session: {
        ...session,
        lastSignalTime: signalTime || session.lastSignalTime,
        finishedReason:
          signal.messageType === 'NETFACE_END' ? '互动已结束' : '工作人员已结束本次互动',
        shouldQuitApi: false,
      },
    };
  }

  return { session, applied: false };
}

export function replayPendingSignals(
  session: NetfaceCallSession,
  queue: NetfacePendingSignal[],
): NetfaceCallSession {
  let next = session;
  for (const item of queue) {
    if (next.finishedReason) break;
    next = applyNetfaceControlSignal(next, item.signal, item.receivedAt).session;
  }
  return next;
}

export function computeAudioAudible(
  session: NetfaceCallSession | null,
  signalHealthy: boolean,
  now = Date.now(),
): boolean {
  if (!session) return false;
  return (
    !session.ending &&
    !session.finishedReason &&
    signalHealthy &&
    session.started &&
    !session.paused &&
    session.deadline > now
  );
}

export function computeRemainingSeconds(
  session: Pick<NetfaceCallSession, 'started' | 'paused' | 'remainingTime' | 'deadline'>,
  now = Date.now(),
): number {
  if (!session.started) return 0;
  if (session.paused) return Math.max(0, Math.ceil(Number(session.remainingTime || 0)));
  return Math.max(0, Math.ceil((session.deadline - now) / 1000));
}

export function isSessionHardExpired(
  session: Pick<NetfaceCallSession, 'started' | 'paused' | 'deadline' | 'finishedReason'>,
  now = Date.now(),
): boolean {
  if (!session.started || session.paused || session.finishedReason) return false;
  return session.deadline > 0 && now >= session.deadline + NETFACE_HARD_EXPIRY_GRACE_MS;
}
