import { DeviceEventEmitter, NativeModules } from 'react-native';
import * as FS from 'expo-file-system/legacy';
import type { PlayerSource } from '../player/types';
import type { AsrTranscriptSegment } from '../native/LocalAsr';
import { translate as t } from '../i18n';
import { evaluateAsrPermission } from '../utils/asrRules';
import { useSettingsStore } from '../store';
import { transcribeVoiceUrl } from './voiceAsr';
import { prepareClip } from './replayClip';

const player = NativeModules.LivePlayerModule;
export const canCaptureLiveAudio = !!(player?.startTranscriptWithId || player?.startTranscript);
type Output = (rows: AsrTranscriptSegment[], progress: number) => void;
let activeLiveSessionId = '';

const makeSessionId = () => `lt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

export function checkTranscriptMode() {
  const perm = evaluateAsrPermission(useSettingsStore.getState().settings, 'live');
  if (!perm.allowed) throw new Error(perm.message);
  return perm.engine;
}
const discard = (uri: string) => FS.deleteAsync(uri, { idempotent: true }).catch(() => {});

async function recognize(
  uri: string,
  startSec: number,
  endSec: number,
  mode: string,
  signal: AbortSignal,
) {
  try {
    if (signal.aborted) return [];
    if (checkTranscriptMode() !== mode) throw new Error(t('转写方式已改变，请重新开始'));
    const result = await transcribeVoiceUrl({ scene: 'live', url: uri, force: true, signal });
    if (signal.aborted) return [];
    const rows = (result.segments ?? [])
      .map((s) => ({
        startSec: Math.max(startSec, startSec + s.startSec),
        endSec: Math.min(endSec, startSec + s.endSec),
        text: s.text.trim(),
      }))
      .filter((s) => s.text && s.endSec > s.startSec);
    return rows.length ? rows : result.text ? [{ startSec, endSec, text: result.text }] : [];
  } finally {
    await discard(uri);
  }
}

export async function replayTranscript(
  source: PlayerSource,
  duration: number,
  mode: string,
  signal: AbortSignal,
  output: Output,
) {
  const end = Math.round(duration * 1000);
  if (!Number.isFinite(end) || end < 500) throw new Error(t('请等待视频加载完成'));
  for (let at = 0; at < end && !signal.aborted;) {
    const until = Math.min(end, at + 59000);
    if (at > 0 && until - at < 200) break;
    const audio = await prepareClip(source, at, until, 'asr_' + Date.now(), true, signal);
    const rows = await recognize(audio.cacheUri, at / 1000, until / 1000, mode, signal);
    if (!signal.aborted) output(rows, until / end);
    at = until;
  }
}

function stopNativeSession(sessionId: string) {
  if (!canCaptureLiveAudio) return Promise.resolve();
  if (sessionId && typeof player.stopTranscriptById === 'function') {
    return Promise.resolve(player.stopTranscriptById(sessionId));
  }
  return Promise.resolve(player.stopTranscript?.());
}

export async function liveTranscript(
  url: string,
  mode: string,
  signal: AbortSignal,
  output: Output,
): Promise<'stop' | 'release' | 'abort'> {
  if (!canCaptureLiveAudio) throw new Error(t('当前播放内核不支持实时转写'));
  const hasStartWithId = typeof player.startTranscriptWithId === 'function';
  let session = hasStartWithId ? makeSessionId() : '';
  let elapsed = 0;
  let pending = 0;
  let stopping = false;
  let endedReason: string | null = null;
  let chain = Promise.resolve();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let failure: unknown;
  const localAbort = new AbortController();
  const stop = () => {
    if (stopping) return;
    stopping = true;
    localAbort.abort();
    if (!session) {
      finish();
      return;
    }
    void stopNativeSession(session)
      .catch(() => {
        if (!failure && !signal.aborted) failure = new Error(t('实时转写已中断'));
      })
      .finally(finish);
  };
  const chunk = DeviceEventEmitter.addListener('YayaLiveAudioChunk', (event) => {
    if (!session || event?.sessionId !== session) return;
    const start = elapsed;
    elapsed += event.durationMs / 1000;
    const end = elapsed;
    if (failure || localAbort.signal.aborted || pending >= 6) {
      void discard(event.uri);
      if (!failure && !localAbort.signal.aborted) {
        failure = new Error(t('转写速度跟不上直播，已停止采集'));
        stop();
      }
      return;
    }
    pending++;
    chain = chain
      .then(async () => {
        if (failure || localAbort.signal.aborted) {
          await discard(event.uri);
          return;
        }
        const rows = await recognize(event.uri, start, end, mode, localAbort.signal);
        if (!localAbort.signal.aborted) output(rows, 0);
      })
      .catch((err) => {
        if (!localAbort.signal.aborted && !failure) {
          failure = err;
        }
        stop();
      })
      .finally(() => {
        pending--;
      });
  });
  const ended = DeviceEventEmitter.addListener('YayaLiveAudioEnded', (e) => {
    if (!session || e?.sessionId !== session) return;
    endedReason = String(e.reason || '');
    if (e.reason === 'error' && !failure) {
      failure = new Error(t('实时转写已中断'));
    } else if (e.reason === 'source' && !failure) {
      failure = new Error(t('直播源已切换，转写已结束'));
    }
    localAbort.abort();
    finish();
  });
  const onAbort = () => stop();
  signal.addEventListener('abort', onAbort);
  try {
    if (signal.aborted) return 'abort';
    if (hasStartWithId) {
      activeLiveSessionId = session;
      const startedId = await player.startTranscriptWithId(url, session);
      if (typeof startedId === 'string' && startedId) {
        session = startedId;
        activeLiveSessionId = startedId;
      }
    } else {
      const startedId = await player.startTranscript(url);
      session = String(startedId || '');
      activeLiveSessionId = session;
    }
    if (signal.aborted || stopping) {
      if (session) {
        await stopNativeSession(session).catch(() => {});
      }
      finish();
    }
    await done;
    await chain;
    if (failure) throw failure;
    if (signal.aborted) return 'abort';
    if (endedReason === 'release') return 'release';
    return 'stop';
  } finally {
    if (activeLiveSessionId && activeLiveSessionId === session) {
      activeLiveSessionId = '';
    }
    chunk.remove();
    ended.remove();
    signal.removeEventListener('abort', onAbort);
  }
}

export async function finishLiveTranscript(sessionId?: string) {
  if (!canCaptureLiveAudio) return;
  const target = sessionId || activeLiveSessionId;
  await stopNativeSession(target);
}
