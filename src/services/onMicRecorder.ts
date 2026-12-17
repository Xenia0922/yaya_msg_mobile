import {
  getNativeOnMicRecordState,
  isOnMicRecorderAvailable,
  recoverNativeOrphanedRecordings,
  startNativeOnMicRecording,
  stopNativeOnMicRecording,
  updateNativeOnMicRecordUrl,
  type OnMicRecordFinishedPayload,
} from '../native/OnMicRecorder';
import { fetchMemberRadioStream } from './radio';
import { registerRecordedAudioDownload } from './downloads';
import { useMemberStore, useUiStore } from '../store';
import { useOnMicRecordStore } from '../store/onMicRecordStore';
import { ensureNotificationPermission } from '../utils/notifications';
import { formatDuration } from '../utils/format';
import { logWarn } from '../utils/runtimeLog';
import type { Member } from '../types';

function findMemberById(memberId: string): Member | null {
  const cleanId = String(memberId || '').trim();
  if (!cleanId) return null;
  const members = useMemberStore.getState().members;
  return (
    members.find((m) => String(m?.id || '') === cleanId || String(m?.userId || '') === cleanId) ||
    null
  );
}

function resolveMemberAvatar(memberId: string, providedAvatar?: string): string {
  if (providedAvatar) return providedAvatar;
  return String(findMemberById(memberId)?.avatar || '');
}

export async function startOnMicRecordingSession(
  member: Member,
  mode: 'big' | 'small',
  instantUrl?: string,
): Promise<{ sessionId: string; url: string }> {
  if (!isOnMicRecorderAvailable()) {
    throw new Error('当前版本或平台暂不支持上麦录制');
  }
  const cur = useOnMicRecordStore.getState();
  if (cur.status !== 'idle') {
    await stopNativeOnMicRecording('replaced').catch(() => false);
    cur.reset();
  }

  void ensureNotificationPermission().catch(() => {});

  let url = String(instantUrl || '').trim();
  let resolvedMode: 'big' | 'small' = mode;
  if (!url) {
    const res = await fetchMemberRadioStream(member, mode, { allowFallbackMode: false });
    url = String(res.url || '').trim();
    resolvedMode = res.mode;
  }
  if (!url) {
    throw new Error('该成员当前没有开启语音电台');
  }
  if (/\.m3u8(\?|$)/i.test(url)) {
    throw new Error('当前流为 HLS（m3u8），暂仅支持 RTMP/FLV 上麦直录');
  }

  const memberId = String(member.id || member.userId || '');
  const memberName = String(member.ownerName || memberId || '成员');
  const avatar = String(member.avatar || findMemberById(memberId)?.avatar || '');
  const sessionId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = Date.now();

  useOnMicRecordStore.getState().beginSession({
    sessionId,
    member: avatar && !member.avatar ? { ...member, avatar } : member,
    mode: resolvedMode,
    streamUrl: url,
    startedAt,
  });

  try {
    await startNativeOnMicRecording({
      sessionId,
      url,
      memberId,
      memberName,
      avatar,
      mode: resolvedMode,
      startedAt,
    });
    return { sessionId, url };
  } catch (err: any) {
    useOnMicRecordStore.getState().reset();
    throw err;
  }
}

export async function stopOnMicRecordingSession(reason = 'user'): Promise<boolean> {
  try {
    return await stopNativeOnMicRecording(reason);
  } catch {
    useOnMicRecordStore.getState().reset();
    return false;
  }
}

const handledSessions = new Set<string>();

export async function persistFinishedOnMicRecording(
  payload: OnMicRecordFinishedPayload,
): Promise<number> {
  const key = `${payload.sessionId}|${payload.recovered ? 'rec' : 'fin'}`;
  if (handledSessions.has(key)) return 0;
  handledSessions.add(key);

  const files = Array.isArray(payload.files) ? payload.files : [];
  if (!files.length) {
    if (!payload.recovered) {
      useOnMicRecordStore.getState().reset();
      if (payload.reason === 'user' || payload.reason === 'notification') {
        useUiStore.getState().showToast('录制时长过短，未生成有效音频');
      }
    }
    return 0;
  }

  const avatar = resolveMemberAvatar(payload.memberId, payload.avatar);
  let savedCount = 0;
  let totalSec = 0;
  for (const f of files) {
    if (!f?.localUri) continue;
    try {
      const item = await registerRecordedAudioDownload({
        url: `onmic://${payload.memberId || 'member'}/${payload.startedAt || Date.now()}/${savedCount}`,
        name: f.name,
        localUri: f.localUri,
        sizeBytes: f.sizeBytes,
        durationSec: f.durationSec,
        nickname: payload.memberName,
        avatar,
        hostUserId: payload.memberId,
        startTime: payload.startedAt,
        streamMode: payload.mode,
        pinned: true,
      });
      savedCount += 1;
      totalSec += Number(item.durationSec || f.durationSec || 0);
    } catch (e) {
      logWarn(`[onmic-rec] 保存录音记录失败: ${String(e)}`);
    }
  }

  const durLabel = totalSec > 0 ? formatDuration(totalSec) : '';
  if (!payload.recovered) {
    useOnMicRecordStore.getState().markFinished(payload.memberName);
  }
  if (savedCount > 0) {
    const label = payload.recovered
      ? `已自动恢复「${payload.memberName}」上次未完成的录音${durLabel ? ` (${durLabel})` : ''}`
      : payload.reason === 'stream_ended'
        ? `成员已下麦，「${payload.memberName}」录音已保存${durLabel ? ` (${durLabel})` : ''}`
        : `已保存「${payload.memberName}」上麦录音${durLabel ? ` (${durLabel})` : ''}，可在「下载管理」播放`;
    useUiStore.getState().showToast(label);
  }
  return savedCount;
}

export async function refreshStreamUrlForRecorder(params: {
  sessionId: string;
  memberId: string;
  mode: 'big' | 'small';
}): Promise<string> {
  const st = useOnMicRecordStore.getState();
  const member =
    (st.member && (String(st.member.id || '') === params.memberId || !params.memberId)
      ? st.member
      : findMemberById(params.memberId)) ||
    ({
      id: params.memberId,
      userId: params.memberId,
      memberId: params.memberId,
      ownerName: params.memberId,
      serverId: '',
      channelId: '',
      yklzId: '',
      team: '',
      pinyin: '',
      isInGroup: true,
      avatar: '',
      groupName: '',
      teamId: '',
    } as Member);

  try {
    const res = await fetchMemberRadioStream(member, params.mode, { allowFallbackMode: false });
    const nextUrl = String(res.url || '').trim();
    updateNativeOnMicRecordUrl(params.sessionId, nextUrl);
    if (nextUrl) {
      useOnMicRecordStore.getState().setStreamUrl(params.sessionId, nextUrl);
    }
    return nextUrl;
  } catch (e) {
    logWarn(`[onmic-rec] 后台刷新流地址失败: ${String(e)}`);
    updateNativeOnMicRecordUrl(params.sessionId, '');
    return '';
  }
}

export async function hydrateAndRecoverOnMicRecorder(): Promise<void> {
  if (!isOnMicRecorderAvailable()) return;
  try {
    const curState = await getNativeOnMicRecordState();
    if (curState && curState.status !== 'idle') {
      const resolved = findMemberById(curState.memberId);
      useOnMicRecordStore.getState().applyNativeState(curState, resolved);
    }
  } catch {}
  try {
    const orphans = await recoverNativeOrphanedRecordings();
    for (const item of orphans) {
      await persistFinishedOnMicRecording(item);
    }
  } catch {}
}
