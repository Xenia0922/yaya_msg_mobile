export interface VoiceQueueItem {
  url: string;
  duration?: number;
}

export function dedupeVoiceQueue(items: VoiceQueueItem[]): VoiceQueueItem[] {
  const seen = new Set<string>();
  const out: VoiceQueueItem[] = [];
  for (const item of Array.isArray(items) ? items : []) {
    const url = String(item?.url || '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const duration = Number(item?.duration) || 0;
    out.push({ url, ...(duration > 0 ? { duration } : null) });
  }
  return out;
}

export function findNextVoiceItem(
  queue: VoiceQueueItem[],
  currentUrl: string,
): VoiceQueueItem | null {
  const clean = String(currentUrl || '').trim();
  if (!clean || !Array.isArray(queue) || queue.length === 0) return null;
  const idx = queue.findIndex((it) => String(it?.url || '').trim() === clean);
  if (idx < 0 || idx + 1 >= queue.length) return null;
  return queue[idx + 1] || null;
}

/**
 * 房间消息通常以最新在前（desc）或旧消息在前（asc）渲染，
 * 提取语音连播队列时统一转为“从旧到新”的自然时间顺序。
 */
export function buildChronologicalVoiceQueue<T>(
  messages: T[],
  sortOrder: 'asc' | 'desc',
  extractVoice: (msg: T) => VoiceQueueItem | null,
): VoiceQueueItem[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const ordered = sortOrder === 'desc' ? messages.slice().reverse() : messages;
  const collected: VoiceQueueItem[] = [];
  for (const msg of ordered) {
    const v = extractVoice(msg);
    if (v && v.url) collected.push(v);
  }
  return dedupeVoiceQueue(collected);
}
