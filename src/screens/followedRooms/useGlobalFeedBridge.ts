import {
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { useRoute } from '@react-navigation/native';
import {
  onGlobalFeedRealtimeItem,
  retainGlobalRoomFeed,
  type GlobalFeedItem,
} from '../../services/globalRoomFeed';
import { hydrateOfficialBubbleCatalog } from '../../services/roomBubbles';
import { useMemberStore } from '../../store';
import type { Member, RoomMessageWire } from '../../types';
import { getMessageTime, type RoomMode } from './messageUtils';

export interface RoomDeepLinkParams {
  openMemberId?: string;
  openChannelId?: string;
  openServerId?: string;
  openMsgId?: string;
  openMsgTime?: number;
  openNonce?: number;
  returnToGlobalFeed?: boolean;
}

export interface FollowedRoomPreviewEntry {
  memberId: string;
  member?: Member;
  lastMessage?: RoomMessageWire | null;
  lastSmallMessage?: RoomMessageWire | null;
}

export function resolveDeepLinkRoomTarget(
  params: RoomDeepLinkParams | undefined,
  members: readonly Member[],
): { member: Member; mode: RoomMode } | null {
  if (!params) return null;
  const mid = String(params.openMemberId || '').trim();
  const cid = String(params.openChannelId || '').trim();
  const sid = String(params.openServerId || '').trim();
  const matched =
    (mid ? members.find((m) => String(m.id) === mid) : undefined) ||
    (cid
      ? members.find((m) => String(m.channelId) === cid || String(m.yklzId) === cid)
      : undefined) ||
    (sid ? members.find((m) => String(m.serverId) === sid) : undefined);
  if (!matched) return null;
  const mode: RoomMode =
    cid && String(matched.yklzId || '') === cid && String(matched.channelId || '') !== cid
      ? 'small'
      : 'big';
  return { member: matched, mode };
}

export function buildSyntheticGlobalRoomMessage(item: GlobalFeedItem): RoomMessageWire {
  return {
    msgIdClient: item.id,
    msgIdServer: item.id,
    msgTime: item.time,
    msgType: 'TEXT',
    bodys: item.msg,
    extInfo: JSON.stringify({
      user: { nickName: item.starName, userId: item.memberId || '' },
      text: item.msg,
    }),
  } as unknown as RoomMessageWire;
}

export function applyGlobalFeedItemToFollowed<T extends FollowedRoomPreviewEntry>(
  prev: T[],
  item: GlobalFeedItem,
  syntheticMsg: RoomMessageWire,
  readMessageTime: (msg: RoomMessageWire | null | undefined) => number = getMessageTime,
): T[] {
  const cid = String(item.channelId || '').trim();
  const sid = String(item.serverId || '').trim();
  if (!cid && !sid) return prev;
  let changed = false;
  const next = prev.map((entry) => {
    const bigCid = String(entry.member?.channelId || '').trim();
    const smallCid = String(entry.member?.yklzId || '').trim();
    const entrySid = String(entry.member?.serverId || '').trim();
    const hitBig = Boolean((cid && bigCid === cid) || (!cid && sid && entrySid === sid));
    const hitSmall = Boolean(cid && smallCid === cid && !hitBig);
    if (!hitBig && !hitSmall) return entry;
    const prevTs = readMessageTime(hitSmall ? entry.lastSmallMessage : entry.lastMessage);
    if (prevTs >= item.time) return entry;
    changed = true;
    return {
      ...entry,
      ...(hitBig ? { lastMessage: syntheticMsg } : null),
      ...(hitSmall ? { lastSmallMessage: syntheticMsg } : null),
    };
  });
  return changed ? next : prev;
}

export interface RoomJumpTarget {
  msgId?: string;
  msgTime?: number;
}

export interface UseGlobalFeedBridgeOptions<T extends FollowedRoomPreviewEntry> {
  tokenTrimmed: string;
  openRoomRef: MutableRefObject<
    (
      member: Member,
      mode?: RoomMode,
      includeFans?: boolean,
      enterMode?: 'internal' | 'enter',
      fromGlobalFeed?: boolean,
      targetMsg?: RoomJumpTarget,
    ) => unknown
  >;
  isRoomsFocusedRef: MutableRefObject<boolean>;
  selectedRoomRef: MutableRefObject<Member | null>;
  pendingQChatByChannelRef: MutableRefObject<Map<string, RoomMessageWire>>;
  recordRoomPreviewTime: (channelId: string, timeMs: number, preview?: string) => void;
  setFollowed: Dispatch<SetStateAction<T[]>>;
}

/**
 * 房间页桥接钩子：
 *   1. 消费路由深链参数（openMemberId / openChannelId / openServerId）直达指定大/小房间；
 *   2. 预热官方聊天气泡目录缓存；
 *   3. 保持全服实时消息推送订阅并增量刷新已关注房间列表的预览时间与摘要。
 */
export function useGlobalFeedBridge<T extends FollowedRoomPreviewEntry>({
  tokenTrimmed,
  openRoomRef,
  isRoomsFocusedRef,
  selectedRoomRef,
  pendingQChatByChannelRef,
  recordRoomPreviewTime,
  setFollowed,
}: UseGlobalFeedBridgeOptions<T>): void {
  const route = useRoute<any>();
  const lastHandledOpenNonceRef = useRef<number>(0);
  const hasMembers = useMemberStore((s) => s.members.length > 0);

  useEffect(() => {
    const params = route?.params as RoomDeepLinkParams | undefined;
    const nonce = Number(params?.openNonce || 0);
    if (!nonce || nonce === lastHandledOpenNonceRef.current) return;
    const currentMembers = useMemberStore.getState().members;
    const target = resolveDeepLinkRoomTarget(params, currentMembers);
    if (!target) {
      if (hasMembers) {
        lastHandledOpenNonceRef.current = nonce;
      }
      return;
    }
    lastHandledOpenNonceRef.current = nonce;
    const targetMsg =
      params?.openMsgId || params?.openMsgTime
        ? { msgId: params.openMsgId, msgTime: params.openMsgTime }
        : undefined;
    void openRoomRef.current(
      target.member,
      target.mode,
      undefined,
      'enter',
      Boolean(params?.returnToGlobalFeed),
      targetMsg,
    );
  }, [hasMembers, openRoomRef, route?.params]);

  useEffect(() => {
    void hydrateOfficialBubbleCatalog();
  }, []);

  useEffect(() => {
    if (!tokenTrimmed) return undefined;
    const releaseFeed = retainGlobalRoomFeed();
    const offGlobal = onGlobalFeedRealtimeItem((item) => {
      const cid = String(item.channelId || '').trim();
      const sid = String(item.serverId || '').trim();
      if (!cid && !sid) return;
      if (cid && item.time > 0) {
        recordRoomPreviewTime(cid, item.time, item.msg);
      }
      const syntheticMsg = buildSyntheticGlobalRoomMessage(item);
      if (!isRoomsFocusedRef.current && !selectedRoomRef.current) {
        if (cid) {
          const existingPending = pendingQChatByChannelRef.current.get(cid);
          if (!existingPending || item.time > getMessageTime(existingPending)) {
            pendingQChatByChannelRef.current.set(cid, syntheticMsg);
          }
        }
        return;
      }
      setFollowed((prev) => applyGlobalFeedItemToFollowed(prev, item, syntheticMsg));
    });
    return () => {
      offGlobal();
      releaseFeed();
    };
  }, [
    isRoomsFocusedRef,
    pendingQChatByChannelRef,
    recordRoomPreviewTime,
    selectedRoomRef,
    setFollowed,
    tokenTrimmed,
  ]);
}
