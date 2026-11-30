import { create } from 'zustand';
import type { Member } from '../types';
import type { OnMicRecordNativeStatus, OnMicRecordStatePayload } from '../native/OnMicRecorder';

export interface OnMicRecordState {
  status: OnMicRecordNativeStatus;
  sessionId: string;
  member: Member | null;
  mode: 'big' | 'small';
  streamUrl: string;
  startedAt: number;
  elapsedMs: number;
  bytesWritten: number;
  reconnectCount: number;
  error: string;
  lastSavedAt: number;
  lastSavedTitle: string;

  beginSession: (params: {
    sessionId: string;
    member: Member;
    mode: 'big' | 'small';
    streamUrl: string;
    startedAt: number;
  }) => void;
  applyNativeState: (payload: OnMicRecordStatePayload, resolvedMember?: Member | null) => void;
  setStreamUrl: (sessionId: string, url: string) => void;
  setError: (msg: string) => void;
  markFinished: (savedTitle?: string) => void;
  reset: () => void;
}

function fallbackMemberFromNative(p: OnMicRecordStatePayload): Member | null {
  if (!p.memberId && !p.memberName) return null;
  const id = p.memberId || p.memberName;
  return {
    id,
    userId: id,
    memberId: id,
    ownerName: p.memberName || id,
    serverId: '',
    channelId: '',
    yklzId: '',
    team: '',
    pinyin: '',
    isInGroup: true,
    avatar: p.avatar || '',
    groupName: '',
    teamId: '',
  };
}

export const useOnMicRecordStore = create<OnMicRecordState>((set, get) => ({
  status: 'idle',
  sessionId: '',
  member: null,
  mode: 'big',
  streamUrl: '',
  startedAt: 0,
  elapsedMs: 0,
  bytesWritten: 0,
  reconnectCount: 0,
  error: '',
  lastSavedAt: 0,
  lastSavedTitle: '',

  beginSession: ({ sessionId, member, mode, streamUrl, startedAt }) =>
    set({
      status: 'connecting',
      sessionId,
      member,
      mode,
      streamUrl,
      startedAt,
      elapsedMs: 0,
      bytesWritten: 0,
      reconnectCount: 0,
      error: '',
    }),

  applyNativeState: (payload, resolvedMember) => {
    const cur = get();
    if (payload.status === 'idle') {
      if (cur.status !== 'idle') {
        set({
          status: 'idle',
          sessionId: '',
          member: null,
          streamUrl: '',
          startedAt: 0,
          elapsedMs: 0,
          bytesWritten: 0,
          reconnectCount: 0,
        });
      }
      return;
    }
    const curId = cur.member ? String(cur.member.id || cur.member.userId || '') : '';
    const nextMember =
      resolvedMember ||
      (cur.member && (!payload.memberId || curId === payload.memberId)
        ? cur.member
        : fallbackMemberFromNative(payload));
    set({
      status: payload.status,
      sessionId: payload.sessionId || cur.sessionId,
      member: nextMember,
      mode: payload.mode === 'small' ? 'small' : 'big',
      startedAt: payload.startedAt || cur.startedAt,
      elapsedMs: Math.max(0, Number(payload.elapsedMs) || 0),
      bytesWritten: Math.max(0, Number(payload.bytesWritten) || 0),
      reconnectCount: Math.max(0, Number(payload.reconnectCount) || 0),
      error: '',
    });
  },

  setStreamUrl: (sessionId, url) =>
    set((s) => {
      if (!sessionId || s.sessionId !== sessionId || !url) return s;
      return { streamUrl: url };
    }),

  setError: (error) => set({ error }),

  markFinished: (savedTitle) =>
    set({
      status: 'idle',
      sessionId: '',
      member: null,
      streamUrl: '',
      startedAt: 0,
      elapsedMs: 0,
      bytesWritten: 0,
      reconnectCount: 0,
      lastSavedAt: Date.now(),
      lastSavedTitle: savedTitle || '',
    }),

  reset: () =>
    set({
      status: 'idle',
      sessionId: '',
      member: null,
      mode: 'big',
      streamUrl: '',
      startedAt: 0,
      elapsedMs: 0,
      bytesWritten: 0,
      reconnectCount: 0,
      error: '',
    }),
}));

export function isRecordingForMember(
  state: Pick<OnMicRecordState, 'status' | 'member' | 'mode'>,
  memberId?: string,
  mode?: 'big' | 'small',
): boolean {
  if (state.status === 'idle' || !memberId || !state.member) return false;
  const curId = String(state.member.id || state.member.userId || '');
  if (curId !== String(memberId)) return false;
  return mode ? state.mode === mode : true;
}
