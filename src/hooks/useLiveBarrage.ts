import { useCallback, useEffect, useRef, useState } from 'react';
import pocketApi from '../api/pocket48';
import { LiveChatroom, type ChatroomStatus } from '../services/pocketNim/chatroom';
import { loadNimCredentials, loadSelfProfile } from '../services/pocketNim/credentials';
import { getNimSessionEpoch, subscribeNimSession } from '../services/pocketNim/session';
import { BarrageItem } from '../services/pocketNim/types';
import { useSettingsStore } from '../store';
import {
  isLiveEndMessage,
  isLiveStreamTransition,
  type LivePkState,
  reduceLivePkState,
} from '../services/pocketNim/codec';

const MAX_ITEMS = 300;
const RESOLVE_TIMEOUT_MS = 10_000;
const CONNECT_STALL_TIMEOUT_MS = 12_000;
const RECONNECT_BACKOFF_MS = [3000, 5000, 8000, 12000, 15000] as const;
const MAX_AUTO_RETRIES = 12;
const RECENT_LOCAL_MAX = 6;
const RECENT_LOCAL_WINDOW_MS = 15_000;
let localMsgSeq = 0;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

export function buildLiveBarrageRoomKey(
  module: 'live' | 'public',
  liveId?: string,
  explicitRoomId?: string,
  enabled = true,
): string {
  const id = String(liveId || '').trim();
  if (!enabled || !id) return '';
  const fixedRoomId = String(explicitRoomId || '').trim();
  return `${module}:${id}:${fixedRoomId}`;
}

export interface UseLiveBarrageOptions {
  liveId?: string;

  roomId?: string;

  enabled?: boolean;

  module?: 'live' | 'public';
}

export interface UseLiveBarrageResult {
  items: BarrageItem[];
  status: ChatroomStatus | 'idle' | 'resolving';
  error: string;

  ready: boolean;
  send: (text: string) => Promise<void>;
  clear: () => void;
  retry: () => void;
  streamRevision: number;

  liveEnded: boolean;

  multiMicUsers: any[];

  pkState: 'start' | 'result' | null;

  pkCountdownMs?: number;

  pkResult?: LivePkState['result'];

  dismissPkResult: () => void;

  liveInfo: {
    audience?: string;
    rankAvatars?: string[];
    hostId?: string;
    hostName?: string;
    hostAvatar?: string;
  };
}

export function useLiveBarrage(options: UseLiveBarrageOptions): UseLiveBarrageResult {
  const { liveId, roomId: explicitRoomId, enabled = true, module = 'live' } = options;
  const [items, setItems] = useState<BarrageItem[]>([]);
  const [status, setStatus] = useState<ChatroomStatus | 'idle' | 'resolving'>('idle');
  const [error, setError] = useState('');
  const [retryToken, setRetryToken] = useState(0);
  const [streamRevision, setStreamRevision] = useState(0);
  const [liveEnded, setLiveEnded] = useState(false);
  const [multiMicUsers, setMultiMicUsers] = useState<any[]>([]);
  const [pkState, setPkState] = useState<'start' | 'result' | null>(null);
  const [pkCountdownMs, setPkCountdownMs] = useState<number | undefined>(undefined);
  const [pkResult, setPkResult] = useState<LivePkState['result']>(null);
  const [liveInfo, setLiveInfo] = useState<{
    audience?: string;
    rankAvatars?: string[];
    hostId?: string;
    hostName?: string;
    hostAvatar?: string;
  }>({});
  const transitionIdsRef = useRef(new Set<string>());
  const pkStateRef = useRef<LivePkState>({ active: false, users: [] });

  const [sessionEpoch, setSessionEpoch] = useState(getNimSessionEpoch);
  useEffect(() => subscribeNimSession(setSessionEpoch), []);

  const chatroomRef = useRef<LiveChatroom | null>(null);
  const seqRef = useRef(0);
  const roomKeyRef = useRef('');
  const autoRetryCountRef = useRef(0);
  const permanentErrorRef = useRef(false);

  const recentLocalRef = useRef<
    Array<{
      nick: string;
      userId: string;
      text: string;
      ts: number;
      consumed: boolean;
    }>
  >([]);

  const retry = useCallback(() => {
    autoRetryCountRef.current = 0;
    permanentErrorRef.current = false;
    setRetryToken((n) => n + 1);
  }, []);
  const clear = useCallback(() => setItems([]), []);
  const dismissPkResult = useCallback(() => {
    const cur = pkStateRef.current;
    pkStateRef.current = {
      ...cur,
      users: cur.active ? cur.users : [],
      result: null,
    };
    setPkResult(null);
    if (!cur.active) {
      setMultiMicUsers([]);
      setPkState(null);
    }
  }, []);

  useEffect(() => {
    if (pkState !== 'result' || !pkResult?.untilMs) return undefined;
    const remaining = pkResult.untilMs - Date.now();
    if (remaining <= 0) {
      dismissPkResult();
      return undefined;
    }
    const timer = setTimeout(() => {
      dismissPkResult();
    }, remaining);
    return () => clearTimeout(timer);
  }, [dismissPkResult, pkResult?.untilMs, pkState]);

  useEffect(() => {
    const id = String(liveId || '').trim();
    const fixedRoomId = String(explicitRoomId || '').trim();
    const roomKey = buildLiveBarrageRoomKey(module, id, fixedRoomId, enabled);
    if (roomKeyRef.current !== roomKey) {
      roomKeyRef.current = roomKey;
      autoRetryCountRef.current = 0;
      permanentErrorRef.current = false;
      recentLocalRef.current = [];
      transitionIdsRef.current.clear();
      pkStateRef.current = { active: false, users: [] };
      setItems([]);
      setLiveInfo({});
      setLiveEnded(false);
      setMultiMicUsers([]);
      setPkState(null);
      setPkCountdownMs(undefined);
      setPkResult(null);
      setError('');
    }
    if (!enabled || !id) {
      seqRef.current += 1;
      setStatus('idle');
      return undefined;
    }
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    let cancelled = false;

    setError('');
    setStatus('resolving');

    (async () => {
      const resolveChatroom = async () => {
        if (fixedRoomId) {
          return { roomId: fixedRoomId, sourceId: id, title: '' } as Awaited<
            ReturnType<typeof pocketApi.getLiveChatroom>
          >;
        }
        if (module === 'public') {
          try {
            const raw = await pocketApi.getOpenLiveOne(id, true);
            const content = (raw?.content || raw?.data || raw || {}) as Record<string, any>;
            const openRoomId = String(
              content.roomId || content.chatroomId || content.chatRoomId || '',
            ).trim();
            if (openRoomId) {
              return {
                roomId: openRoomId,
                sourceId: id,
                title: String(content.title || ''),
              } as Awaited<ReturnType<typeof pocketApi.getLiveChatroom>>;
            }
          } catch {}
        }
        return pocketApi.getLiveChatroom(id);
      };
      const [credentials, chatroom] = await Promise.all([
        withTimeout(loadNimCredentials(), RESOLVE_TIMEOUT_MS, null),
        withTimeout(resolveChatroom(), RESOLVE_TIMEOUT_MS, null),
      ]);
      if (cancelled || seqRef.current !== seq) return;
      if (chatroom) {
        setLiveInfo((previous) => ({
          ...previous,
          rankAvatars: chatroom.rankAvatars,
          hostId: chatroom.hostId || previous.hostId,
          hostName: chatroom.hostName,
          hostAvatar: chatroom.hostAvatar,
        }));
        if (chatroom.pkInfo?.active && chatroom.pkInfo.users.length) {
          const incomingPkId = chatroom.pkInfo.pkId;
          const canHydrate =
            !pkStateRef.current.active &&
            (!incomingPkId || incomingPkId !== pkStateRef.current.endedPkId);
          if (canHydrate) {
            pkStateRef.current = {
              active: true,
              users: chatroom.pkInfo.users,
              pkId: incomingPkId,
              countdownMs: chatroom.pkInfo.countdownMs,
              endedPkId: pkStateRef.current.endedPkId,
              result: null,
            };
            setMultiMicUsers(chatroom.pkInfo.users);
            setPkCountdownMs(chatroom.pkInfo.countdownMs);
            setPkResult(null);
            setPkState('start');
          }
        } else if (
          chatroom.hasPkSnapshot &&
          !chatroom.pkInfo?.active &&
          pkStateRef.current.active
        ) {
          pkStateRef.current = {
            active: false,
            users: [],
            endedPkId: pkStateRef.current.pkId || pkStateRef.current.endedPkId,
            endedAtMs: Date.now(),
            countdownMs: undefined,
            result: null,
          };
          setMultiMicUsers([]);
          setPkCountdownMs(undefined);
          setPkResult(null);
          setPkState(null);
        }
      }

      // eslint-disable-next-line no-console
      console.log(
        '[nim] live barrage resolved:',
        !!chatroom?.roomId,
        'credentials:',
        !!credentials,
      );
      if (!credentials) {
        const hasPocketToken = Boolean(
          String(useSettingsStore.getState().settings?.p48Token || '').trim(),
        );
        if (!hasPocketToken) {
          permanentErrorRef.current = true;
          setStatus('error');
          setError('未取到云信登录凭证，请先登录口袋48账号');
        } else {
          setStatus('error');
          setError('云信登录凭证获取失败，正在重试…');
        }
        return;
      }
      if (!chatroom?.roomId) {
        setStatus('error');
        setError('未获取到聊天室房间号，正在重试…');
        return;
      }

      const instance = new LiveChatroom({
        roomId: chatroom.roomId,
        liveId: chatroom.sourceId || id,
        credentials,
        module,
        onOnlineCount: (count) => {
          if (cancelled || seqRef.current !== seq) return;
          setLiveInfo((previous) => ({ ...previous, audience: String(count) }));
        },
        onLiveInfo: (info) => {
          if (cancelled || seqRef.current !== seq) return;
          setLiveInfo((previous) => ({
            ...previous,
            rankAvatars: info.rankAvatars ?? previous.rankAvatars,
          }));
        },
        onPkEvent: (pkEvent) => {
          if (cancelled || seqRef.current !== seq) return;
          const nextPk = reduceLivePkState(pkStateRef.current, pkEvent);
          pkStateRef.current = nextPk;
          setMultiMicUsers(nextPk.users);
          setPkCountdownMs(nextPk.countdownMs);
          setPkResult(nextPk.result ?? null);
          setPkState(nextPk.active ? 'start' : nextPk.result ? 'result' : null);
        },
        onMessages: (incoming) => {
          if (cancelled || seqRef.current !== seq) return;
          const chatItems = incoming.filter((item) => {
            if (isLiveEndMessage(item.messageType)) {
              setLiveEnded(true);
              return false;
            }
            if (!isLiveStreamTransition(item.messageType)) return true;
            if (!transitionIdsRef.current.has(item.id)) {
              transitionIdsRef.current.add(item.id);
              if (transitionIdsRef.current.size > 100) {
                const half = Math.floor(transitionIdsRef.current.size / 2);
                let removed = 0;
                for (const key of transitionIdsRef.current) {
                  transitionIdsRef.current.delete(key);
                  removed += 1;
                  if (removed >= half) break;
                }
              }
              setStreamRevision((n) => n + 1);
            }
            return false;
          });

          const now = Date.now();
          const activeLocals = recentLocalRef.current.filter(
            (entry) => !entry.consumed && now - entry.ts < RECENT_LOCAL_WINDOW_MS,
          );
          recentLocalRef.current = activeLocals;
          const deduped = activeLocals.length
            ? chatItems.filter((it) => {
                const matchIdx = activeLocals.findIndex((entry) => {
                  if (entry.consumed || it.text !== entry.text) return false;
                  const hasIdentity = Boolean(entry.userId || entry.nick);
                  if (!hasIdentity) return true;
                  const userMatch =
                    Boolean(entry.userId) &&
                    Boolean(it.userId) &&
                    String(it.userId) === entry.userId;
                  const nickMatch = Boolean(entry.nick) && it.nick === entry.nick;
                  return userMatch || ((!entry.userId || !it.userId) && nickMatch);
                });
                if (matchIdx >= 0) {
                  activeLocals[matchIdx].consumed = true;
                  return false;
                }
                return true;
              })
            : chatItems;
          if (activeLocals.some((entry) => entry.consumed)) {
            recentLocalRef.current = activeLocals.filter((entry) => !entry.consumed);
          }
          setItems((prev) => {
            const seen = new Set(prev.map((item) => item.id));
            const fresh = deduped.filter((item) => !seen.has(item.id));
            if (!fresh.length) return prev;

            const incoming = fresh
              .slice()
              .sort((a, b) => (Number(b.time) || 0) - (Number(a.time) || 0));
            const next = incoming.concat(prev);
            return next.length > MAX_ITEMS ? next.slice(0, MAX_ITEMS) : next;
          });
        },
        onStatus: (next, detail) => {
          if (cancelled || seqRef.current !== seq) return;
          if (next === 'connected') {
            autoRetryCountRef.current = 0;
            permanentErrorRef.current = false;
            setError('');
          }
          setStatus(next);
          if (next === 'error' && detail) setError(detail);
        },
      });
      chatroomRef.current = instance;
      instance.connect();
    })();

    return () => {
      cancelled = true;
      const instance = chatroomRef.current;
      chatroomRef.current = null;
      instance?.dispose();
    };
  }, [liveId, explicitRoomId, enabled, module, retryToken, sessionEpoch]);

  // 自动超时看门狗与指数退避重连：防止长期卡死在「弹幕连接中」或断线后不再恢复
  useEffect(() => {
    const id = String(liveId || '');
    if (!enabled || !id || liveEnded || permanentErrorRef.current) return undefined;
    if (status === 'connected' || status === 'idle') return undefined;
    if (autoRetryCountRef.current >= MAX_AUTO_RETRIES) {
      permanentErrorRef.current = true;
      setStatus('error');
      setError('弹幕连接已超时，请点击重连');
      return undefined;
    }

    const isStuckConnecting =
      status === 'resolving' || status === 'connecting' || status === 'reconnecting';
    const delayMs = isStuckConnecting
      ? CONNECT_STALL_TIMEOUT_MS
      : RECONNECT_BACKOFF_MS[Math.min(autoRetryCountRef.current, RECONNECT_BACKOFF_MS.length - 1)];

    const timer = setTimeout(() => {
      if (permanentErrorRef.current) return;
      autoRetryCountRef.current += 1;
      if (autoRetryCountRef.current >= MAX_AUTO_RETRIES) {
        permanentErrorRef.current = true;
        setStatus('error');
        setError('弹幕连接已超时，请点击重连');
        return;
      }
      setRetryToken((n) => n + 1);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [enabled, explicitRoomId, liveEnded, liveId, module, retryToken, status]);

  const send = useCallback(async (text: string) => {
    const instance = chatroomRef.current;
    if (!instance) throw new Error('弹幕通道尚未就绪');
    const seq = seqRef.current;
    const content = String(text || '').trim();

    const pending = { nick: '', userId: '', text: content, ts: Date.now(), consumed: false };
    recentLocalRef.current = recentLocalRef.current
      .filter((entry) => !entry.consumed && pending.ts - entry.ts < RECENT_LOCAL_WINDOW_MS)
      .slice(-(RECENT_LOCAL_MAX - 1));
    recentLocalRef.current.push(pending);
    const profilePromise = loadSelfProfile().catch(() => null);
    void profilePromise.then((self) => {
      if (!self || pending.consumed) return;
      pending.nick = self.nickName || '';
      pending.userId = self.userId ? String(self.userId) : '';
    });
    try {
      await instance.send(content);
    } catch (err) {
      recentLocalRef.current = recentLocalRef.current.filter((entry) => entry !== pending);
      throw err;
    }

    const self = await profilePromise;
    if (seqRef.current !== seq || chatroomRef.current !== instance) return;
    if (!pending.consumed) {
      pending.nick = self?.nickName || '';
      pending.userId = self?.userId ? String(self.userId) : '';
    }
    setItems((prev) =>
      [
        {
          id: `local-${Date.now()}-${++localMsgSeq}`,
          kind: 'text' as const,
          messageType: 'BARRAGE_NORMAL',
          text: content,
          nick: self?.nickName || '',
          avatar: self?.avatar || '',
          userId: self?.userId ? String(self.userId) : '',
          roleId: 0,
          level: self?.level ?? 0,
          time: Date.now(),
        },
        ...prev,
      ].slice(0, MAX_ITEMS),
    );
  }, []);

  const currentRoomKey = buildLiveBarrageRoomKey(module, liveId, explicitRoomId, enabled);
  const sameRoom = roomKeyRef.current === currentRoomKey;
  return {
    items: sameRoom ? items : [],
    status: sameRoom ? status : currentRoomKey ? 'resolving' : 'idle',
    error: sameRoom ? error : '',
    ready: sameRoom && status === 'connected',
    send,
    clear,
    retry,
    streamRevision,
    liveEnded: sameRoom && liveEnded,
    multiMicUsers: sameRoom ? multiMicUsers : [],
    pkState: sameRoom ? pkState : null,
    pkCountdownMs: sameRoom ? pkCountdownMs : undefined,
    pkResult: sameRoom ? pkResult : null,
    dismissPkResult,
    liveInfo: sameRoom ? liveInfo : {},
  };
}

export default useLiveBarrage;
