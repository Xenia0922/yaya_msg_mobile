export interface DanmakuHeatmapItem {
  time: number;
  text?: string;
  nick?: string;
  userId?: string;
  avatar?: string;
  level?: number;
}

export interface DanmakuHeatmapResult {
  buckets: number[];
  maxCount: number;
  bucketDurationSec: number;
}

export interface DanmakuPeak {
  bucketIndex: number;
  startSec: number;
  endSec: number;
  count: number;
  ratio: number;
}

export function buildDanmakuHeatmap(
  items: ReadonlyArray<DanmakuHeatmapItem> | null | undefined,
  durationSec: number,
  bucketCount = 48,
): DanmakuHeatmapResult {
  const safeBucketCount = Math.max(1, Math.min(120, Math.floor(bucketCount) || 48));
  const buckets = new Array<number>(safeBucketCount).fill(0);
  if (!Number.isFinite(durationSec) || durationSec <= 0 || !items || items.length === 0) {
    return { buckets, maxCount: 0, bucketDurationSec: 0 };
  }

  const bucketDurationSec = durationSec / safeBucketCount;
  let maxCount = 0;

  for (let i = 0; i < items.length; i += 1) {
    const rawTime = Number(items[i]?.time);
    if (!Number.isFinite(rawTime) || rawTime < 0) continue;
    const clamped = Math.min(durationSec, Math.max(0, rawTime));
    const idx = Math.min(
      safeBucketCount - 1,
      Math.max(0, Math.floor((clamped / durationSec) * safeBucketCount)),
    );
    const next = buckets[idx] + 1;
    buckets[idx] = next;
    if (next > maxCount) maxCount = next;
  }

  return { buckets, maxCount, bucketDurationSec };
}

export function findDanmakuPeaks(
  heatmap: DanmakuHeatmapResult,
  topK = 5,
  minRatio = 0.45,
): DanmakuPeak[] {
  if (!heatmap || heatmap.maxCount <= 0 || heatmap.bucketDurationSec <= 0) return [];
  const candidates = heatmap.buckets
    .map((count, bucketIndex) => ({
      bucketIndex,
      count,
      ratio: count / heatmap.maxCount,
    }))
    .filter((entry) => entry.count > 0 && entry.ratio >= minRatio)
    .sort((a, b) => b.count - a.count || a.bucketIndex - b.bucketIndex);

  const picked: DanmakuPeak[] = [];
  for (let i = 0; i < candidates.length && picked.length < topK; i += 1) {
    const cand = candidates[i];
    const tooClose = picked.some((p) => Math.abs(p.bucketIndex - cand.bucketIndex) <= 1);
    if (tooClose) continue;
    picked.push({
      bucketIndex: cand.bucketIndex,
      startSec: cand.bucketIndex * heatmap.bucketDurationSec,
      endSec: (cand.bucketIndex + 1) * heatmap.bucketDurationSec,
      count: cand.count,
      ratio: cand.ratio,
    });
  }

  return picked.sort((a, b) => a.startSec - b.startSec);
}

export function searchReplayDanmaku<T extends DanmakuHeatmapItem>(
  items: ReadonlyArray<T> | null | undefined,
  query: string,
  limit = 80,
): T[] {
  if (!items || items.length === 0) return [];
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const safeLimit = Math.max(1, Math.min(300, Math.floor(limit) || 80));

  const matched: T[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || !Number.isFinite(item.time) || item.time < 0) continue;
    if (!q) {
      matched.push(item);
      continue;
    }
    const text = String(item.text || '').toLowerCase();
    const nick = String(item.nick || '').toLowerCase();
    if (text.includes(q) || nick.includes(q)) {
      matched.push(item);
    }
  }

  matched.sort((a, b) => a.time - b.time);
  return matched.slice(0, safeLimit);
}
