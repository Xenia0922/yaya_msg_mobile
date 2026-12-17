import type { Member, RoomMessageWire } from '../types';
import type { RoomLiveMessage } from './pocketNim/qchat';
import { qchatToRoomMessage } from '../screens/followedRooms/messageUtils';
import { messageRole } from '../screens/followedRooms/roomDomain';
import { isHiddenControlMessage } from '../utils/data';
import {
  collectStableIds,
  mergeIncrementalRoomMessages,
  roomMessageStableKey,
} from '../utils/roomCacheLogic';
import { mutateCachedRoomMessages } from './roomMessageCache';

export type QChatRoomCacheScope = 'idol' | 'all';

export interface QChatSmallRoomCacheOptions {
  token: string;
  member: Member;
  message: RoomLiveMessage;
  scope: QChatRoomCacheScope;
  limitMb: number;
  memberIds?: Set<string>;
  selfAccount?: string;
}

interface BufferEntry {
  token: string;
  member: Member;
  channelId: string;
  scope: QChatRoomCacheScope;
  limitMb: number;
  memberIds?: Set<string>;
  selfAccount?: string;
  messages: RoomMessageWire[];
  timer: ReturnType<typeof setTimeout> | null;
}

const buffers = new Map<string, BufferEntry>();
const deletedMessageIds = new Set<string>();
const FLUSH_MS = 12_000;
const MAX_BUFFER_MESSAGES = 200;
const DELETED_IDS_MAX = 5_000;
const DELETED_IDS_TRIM = 1_000;

function rememberDeletedIds(message: RoomMessageWire, ids: Set<string>): boolean {
  return collectStableIds(message).some((id) => ids.has(id));
}

export function clearQChatDeletedMessageIds(): void {
  deletedMessageIds.clear();
}

export function markQChatCacheDeleted(messageIds: string[]): void {
  for (const raw of messageIds) {
    const id = String(raw || '').trim();
    if (id) deletedMessageIds.add(id);
  }
  if (deletedMessageIds.size > DELETED_IDS_MAX) {
    let trimmed = 0;
    for (const oldId of deletedMessageIds) {
      deletedMessageIds.delete(oldId);
      trimmed += 1;
      if (trimmed >= DELETED_IDS_TRIM) break;
    }
  }
}

function bufferKey(token: string, channelId: string, scope: QChatRoomCacheScope): string {
  return `${token}\u0000${channelId}\u0000${scope}`;
}

function isIdolCacheMessage(
  message: RoomMessageWire,
  member: Member,
  memberIds?: Set<string>,
  selfAccount?: string,
): boolean {
  const sender = String(message.fromAccount || message.senderUserId || '').trim();
  if (selfAccount && sender && sender === selfAccount) return true;
  return messageRole(message, member, true, '', memberIds) !== 'fan';
}

function previewFor(
  messages: RoomMessageWire[],
  member: Member,
  scope: QChatRoomCacheScope,
  memberIds?: Set<string>,
  selfAccount?: string,
) {
  if (scope === 'idol') {
    return (
      messages.find((message) => isIdolCacheMessage(message, member, memberIds, selfAccount)) ||
      null
    );
  }
  return messages[0] || null;
}

function sameMessageList(a: RoomMessageWire[], b: RoomMessageWire[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (roomMessageStableKey(a[i]) !== roomMessageStableKey(b[i])) return false;
  }
  return true;
}

async function flushEntry(key: string): Promise<void> {
  const entry = buffers.get(key);
  if (!entry || !entry.messages.length) return;
  buffers.delete(key);
  const snapshot = entry.messages.slice();
  try {
    await mutateCachedRoomMessages(
      entry.token,
      entry.channelId,
      entry.scope,
      entry.limitMb,
      (existing) => {
        const prevMessages = (existing?.messages || []) as RoomMessageWire[];
        const merged = mergeIncrementalRoomMessages(prevMessages, snapshot, {
          maxPerRoom: 400,
        }).messages.filter((message) => !rememberDeletedIds(message, deletedMessageIds));
        if (sameMessageList(prevMessages, merged)) return null;
        const preview = previewFor(
          merged,
          entry.member,
          entry.scope,
          entry.memberIds,
          entry.selfAccount,
        );
        return {
          memberId: String(entry.member.id || ''),
          nextTime: existing?.nextTime || 0,
          hasMore: existing?.hasMore || false,
          messages: merged,
          previewMsg: preview,
          previewIsIdol: Boolean(
            preview &&
            isIdolCacheMessage(preview, entry.member, entry.memberIds, entry.selfAccount),
          ),
        };
      },
    );
  } catch {}
}

export function queueQChatSmallRoomMessage(options: QChatSmallRoomCacheOptions): void {
  const { token, member, message, scope, limitMb } = options;
  const channelId = String(message.channelId || '').trim();
  const smallChannelId = String(member?.yklzId || '').trim();
  if (
    !token ||
    !channelId ||
    !smallChannelId ||
    smallChannelId === '0' ||
    channelId !== smallChannelId ||
    !Number.isFinite(limitMb) ||
    limitMb <= 0
  )
    return;

  const mapped = qchatToRoomMessage(message);
  if (!mapped || !mapped.channelId) return;
  if (isHiddenControlMessage(mapped)) return;
  if (rememberDeletedIds(mapped, deletedMessageIds)) return;
  if (
    scope === 'idol' &&
    !isIdolCacheMessage(mapped, member, options.memberIds, options.selfAccount)
  )
    return;

  const key = bufferKey(token, channelId, scope);
  const existing = buffers.get(key);
  if (existing) {
    existing.messages.push(mapped);
    if (existing.messages.length >= MAX_BUFFER_MESSAGES) {
      if (existing.timer) {
        clearTimeout(existing.timer);
        existing.timer = null;
      }
      void flushEntry(key);
    }
    return;
  }
  const entry: BufferEntry = {
    token,
    member,
    channelId,
    scope,
    limitMb,
    memberIds: options.memberIds,
    selfAccount: options.selfAccount,
    messages: [mapped],
    timer: null,
  };
  const timer = setTimeout(() => {
    entry.timer = null;
    void flushEntry(key);
  }, FLUSH_MS);
  (timer as { unref?: () => void }).unref?.();
  entry.timer = timer;
  buffers.set(key, entry);
}

export function flushQChatSmallRoomCache(): Promise<void> {
  const flushes: Promise<void>[] = [];
  for (const key of Array.from(buffers.keys())) {
    const entry = buffers.get(key);
    if (entry?.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    flushes.push(flushEntry(key));
  }
  return Promise.all(flushes).then(() => undefined);
}
