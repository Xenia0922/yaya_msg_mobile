import { create } from 'zustand';
import type { AsrScene } from '../utils/asrRules';
import { transcribeVoiceUrl, useVoiceAsrStore } from './voiceAsr';

export interface VoiceAsrBatchState {
  running: boolean;
  roomId: string;
  done: number;
  total: number;
  failed: number;
  currentUrl: string;
}

let activeRunSeq = 0;
let cancelRequested = false;

export const useVoiceAsrBatchStore = create<VoiceAsrBatchState>(() => ({
  running: false,
  roomId: '',
  done: 0,
  total: 0,
  failed: 0,
  currentUrl: '',
}));

export function cancelBatchTranscribe(): void {
  cancelRequested = true;
}

export async function startBatchTranscribe(
  roomId: string,
  urls: string[],
  scene: AsrScene = 'room',
): Promise<{ completed: number; failed: number; skipped: number; cancelled: boolean }> {
  await useVoiceAsrStore.getState().hydrate();
  const cached = useVoiceAsrStore.getState().transcriptsByUrl;
  const uniqueUrls = Array.from(
    new Set(urls.map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u))),
  );
  const pending = uniqueUrls.filter((u) => !cached[u]?.text);
  const skipped = uniqueUrls.length - pending.length;
  if (!pending.length) {
    return { completed: 0, failed: 0, skipped, cancelled: false };
  }

  const runSeq = ++activeRunSeq;
  cancelRequested = false;
  useVoiceAsrBatchStore.setState({
    running: true,
    roomId: String(roomId || ''),
    done: 0,
    total: pending.length,
    failed: 0,
    currentUrl: pending[0] || '',
  });

  let completed = 0;
  let failed = 0;
  try {
    for (let i = 0; i < pending.length; i += 1) {
      if (cancelRequested || runSeq !== activeRunSeq) {
        return { completed, failed, skipped, cancelled: true };
      }
      const url = pending[i];
      useVoiceAsrBatchStore.setState({ currentUrl: url });
      try {
        await transcribeVoiceUrl({ url, scene });
        completed += 1;
      } catch {
        failed += 1;
      }
      if (runSeq === activeRunSeq) {
        useVoiceAsrBatchStore.setState({
          done: i + 1,
          failed,
        });
      }
    }
    return { completed, failed, skipped, cancelled: cancelRequested || runSeq !== activeRunSeq };
  } finally {
    if (runSeq === activeRunSeq) {
      useVoiceAsrBatchStore.setState({
        running: false,
        currentUrl: '',
      });
    }
  }
}
