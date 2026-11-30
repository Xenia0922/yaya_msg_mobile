import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import {
  isOnMicRecorderAvailable,
  onOnMicRecordError,
  onOnMicRecordFinished,
  onOnMicRecordNeedRefreshUrl,
  onOnMicRecordState,
} from '../native/OnMicRecorder';
import {
  hydrateAndRecoverOnMicRecorder,
  persistFinishedOnMicRecording,
  refreshStreamUrlForRecorder,
} from '../services/onMicRecorder';
import { useMemberStore, useUiStore } from '../store';
import { useOnMicRecordStore } from '../store/onMicRecordStore';
import { useOnMicStore } from '../store/onMicStore';

/**
 * Root-mounted headless bridge syncing native On-Mic recording service state,
 * periodic CDN URL refresh, orphan crash recovery, and QChat end-of-voice hints.
 */
export function OnMicRecorderHost({ ready }: { ready: boolean }) {
  const status = useOnMicRecordStore((s) => s.status);
  const sessionId = useOnMicRecordStore((s) => s.sessionId);
  const memberId = useOnMicRecordStore((s) =>
    s.member ? String(s.member.id || s.member.userId || '') : '',
  );
  const mode = useOnMicRecordStore((s) => s.mode);
  const refreshingRef = useRef(false);

  useEffect(() => {
    if (!ready || Platform.OS !== 'android' || !isOnMicRecorderAvailable()) return;

    void hydrateAndRecoverOnMicRecorder();

    const offState = onOnMicRecordState((payload) => {
      const members = useMemberStore.getState().members;
      const found = payload.memberId
        ? members.find(
            (m) =>
              String(m?.id || '') === payload.memberId ||
              String(m?.userId || '') === payload.memberId,
          ) || null
        : null;
      useOnMicRecordStore.getState().applyNativeState(payload, found);
    });

    const offRefresh = onOnMicRecordNeedRefreshUrl((payload) => {
      if (refreshingRef.current) return;
      refreshingRef.current = true;
      void refreshStreamUrlForRecorder(payload).finally(() => {
        refreshingRef.current = false;
      });
    });

    const offFinished = onOnMicRecordFinished((payload) => {
      void persistFinishedOnMicRecording(payload);
    });

    const offError = onOnMicRecordError((payload) => {
      const cur = useOnMicRecordStore.getState();
      if (!payload.sessionId || cur.sessionId === payload.sessionId) {
        if (payload.message) {
          useOnMicRecordStore.getState().setError(payload.message);
          useUiStore.getState().showToast(payload.message);
        }
        useOnMicRecordStore.getState().reset();
      }
    });

    return () => {
      offState();
      offRefresh();
      offFinished();
      offError();
    };
  }, [ready]);

  useEffect(() => {
    if (!ready || status === 'idle' || status === 'finalizing' || !sessionId || !memberId) {
      return undefined;
    }
    const timer = setInterval(
      () => {
        if (refreshingRef.current) return;
        refreshingRef.current = true;
        void refreshStreamUrlForRecorder({ sessionId, memberId, mode }).finally(() => {
          refreshingRef.current = false;
        });
      },
      4.5 * 60 * 1000,
    );
    return () => clearInterval(timer);
  }, [ready, status, sessionId, memberId, mode]);

  // If the member's voice room visibly drops out of QChat while recorder is actively
  // reconnecting, immediately trigger a URL confirmation instead of waiting full backoff.
  const entryActive = useOnMicStore((s) => {
    if (!memberId) return true;
    const e = s.onMic[memberId];
    if (!e) return false;
    return mode === 'small' ? Boolean(e.smallVoice) : Boolean(e.bigVoice);
  });

  useEffect(() => {
    if (
      status === 'reconnecting' &&
      !entryActive &&
      sessionId &&
      memberId &&
      !refreshingRef.current
    ) {
      refreshingRef.current = true;
      void refreshStreamUrlForRecorder({ sessionId, memberId, mode }).finally(() => {
        refreshingRef.current = false;
      });
    }
  }, [status, entryActive, sessionId, memberId, mode]);

  return null;
}
