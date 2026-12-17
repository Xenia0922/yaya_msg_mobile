export interface RoomVideoMediaLike {
  type: string;
  url: string;
  title: string;
  duration?: string;
  liveId?: string;
  isLive?: boolean;
  needsVlc?: boolean;
  cover?: string;
  liveType?: number;
  urls?: string[];
  replayHint?: boolean;
  width?: number;
  height?: number;
}

export interface RoomVideoFeedItem<TMedia extends RoomVideoMediaLike = RoomVideoMediaLike> {
  key: string;
  media: TMedia;
  senderName: string;
  senderAvatar: string;
  timeMs: number;
  caption: string;
}

export interface RoomVideoCandidate<TMedia extends RoomVideoMediaLike = RoomVideoMediaLike> {
  key: string;
  media: TMedia | null | undefined;
  senderName: string;
  senderAvatar: string;
  timeMs: number;
  caption: string;
}

export function isPlainRoomVideoMedia(media: RoomVideoMediaLike | null | undefined): boolean {
  if (!media) return false;
  if (media.type !== 'video') return false;
  if (media.isLive || media.liveId) return false;
  return Boolean(String(media.url || '').trim());
}

/**
 * Builds an ordered, URL-deduplicated chronological list (oldest -> newest)
 * of plain room videos from a newest-first room message array.
 */
export function buildRoomVideoFeed<TMessage, TMedia extends RoomVideoMediaLike>(
  messagesNewestFirst: readonly TMessage[],
  extract: (message: TMessage) => RoomVideoCandidate<TMedia> | null,
): Array<RoomVideoFeedItem<TMedia>> {
  const feed: Array<RoomVideoFeedItem<TMedia>> = [];
  const seenUrls = new Set<string>();
  for (let i = messagesNewestFirst.length - 1; i >= 0; i -= 1) {
    const msg = messagesNewestFirst[i];
    if (!msg) continue;
    const candidate = extract(msg);
    if (!candidate || !candidate.media || !isPlainRoomVideoMedia(candidate.media)) continue;
    const normalizedUrl = String(candidate.media.url || '').trim();
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) continue;
    seenUrls.add(normalizedUrl);
    feed.push({
      key: String(candidate.key || normalizedUrl),
      media: candidate.media,
      senderName: String(candidate.senderName || '').trim(),
      senderAvatar: String(candidate.senderAvatar || '').trim(),
      timeMs: Number.isFinite(candidate.timeMs) ? candidate.timeMs : 0,
      caption: String(candidate.caption || '').trim(),
    });
  }
  return feed;
}

export function findRoomVideoIndex<TMedia extends RoomVideoMediaLike>(
  feed: readonly RoomVideoFeedItem<TMedia>[],
  targetUrl: string | null | undefined,
  targetKey?: string | null,
): number {
  const key = String(targetKey || '').trim();
  if (key) {
    const byKey = feed.findIndex((entry) => entry.key === key);
    if (byKey >= 0) return byKey;
  }
  const url = String(targetUrl || '').trim();
  if (!url) return -1;
  return feed.findIndex((entry) => String(entry.media.url || '').trim() === url);
}

export function stepRoomVideoIndex(
  currentIndex: number,
  total: number,
  direction: 'next' | 'prev',
): { nextIndex: number; boundary: 'start' | 'end' | null } {
  if (total <= 0 || currentIndex < 0 || currentIndex >= total) {
    return { nextIndex: currentIndex, boundary: direction === 'next' ? 'end' : 'start' };
  }
  if (direction === 'next') {
    if (currentIndex + 1 < total) {
      return { nextIndex: currentIndex + 1, boundary: null };
    }
    return { nextIndex: currentIndex, boundary: 'end' };
  }
  if (currentIndex - 1 >= 0) {
    return { nextIndex: currentIndex - 1, boundary: null };
  }
  return { nextIndex: currentIndex, boundary: 'start' };
}

export function formatRoomVideoTime(timeMs: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return '';
  const d = new Date(timeMs);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date(nowMs);
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  const sameDay = sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return hhmm;
  const mmdd = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (sameYear) return `${mmdd} ${hhmm}`;
  return `${d.getFullYear()}-${mmdd} ${hhmm}`;
}
