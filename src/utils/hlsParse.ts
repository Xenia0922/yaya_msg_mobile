/**
 * HLS（m3u8）与录播回放下载辅助函数（纯函数，可在 Node 下单测）。
 */

const HLS_EXT_RE = /\.m3u8(\?|$|#)/i;
const HLS_QUERY_RE = /[?&](?:format|type|ext|suffix)=(?:hls|m3u8)\b/i;
const REPLAY_HTTPS_UPGRADE_RE =
  /^http:\/\/([^/]*(?:\.48\.cn|\.sinaimg\.cn|\.yunxinsvr\.com|\.netease\.im|\.netease\.com|\.127\.net|\.163yun\.com))(?=\/|$)/i;

export function normalizeReplayStreamUrl(url: string): string {
  const raw = String(url || '')
    .trim()
    .replace(/\\\//g, '/');
  if (!raw) return '';
  if (raw.startsWith('//')) {
    return normalizeReplayStreamUrl(`https:${raw}`);
  }
  if (REPLAY_HTTPS_UPGRADE_RE.test(raw)) {
    return raw.replace(REPLAY_HTTPS_UPGRADE_RE, 'https://$1');
  }
  return raw;
}

export function isHlsStreamUrl(url: string): boolean {
  const s = String(url || '').trim();
  if (!/^https?:\/\//i.test(s)) return false;
  return HLS_EXT_RE.test(s) || HLS_QUERY_RE.test(s);
}

/**
 * 从候选播放地址列表筛选适合用于下载的回放地址，按可靠度排序：
 * 直链 mp4/mov/m4v 优先于 HLS m3u8，尽量避开纯直播流与网页分享页。
 */
export function pickDownloadableReplayUrls(urls: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of urls) {
    const u = normalizeReplayStreamUrl(String(raw || ''));
    if (!/^https?:\/\//i.test(u)) continue;
    if (/\.html(\?|$|#)/i.test(u) || u.includes('h5.48.cn')) continue;
    if (seen.has(u)) continue;
    seen.add(u);
    valid.push(u);
  }
  const rank = (u: string): number => {
    const lower = u.toLowerCase();
    if (/\.(mp4|mov|m4v|3gp)(\?|$|#)/i.test(lower)) return 100;
    if (isHlsStreamUrl(lower)) return 80;
    if (/\.flv(\?|$|#)/i.test(lower)) return 30;
    return 50;
  };
  return valid.sort((a, b) => rank(b) - rank(a));
}

export function isReplayStreamDownloadable(url: string): boolean {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  if (/\.html(\?|$|#)/i.test(u) || u.includes('h5.48.cn')) return false;
  return true;
}

export function formatReplayDateTag(startTime?: string | number | null): string {
  if (startTime === undefined || startTime === null || startTime === '') return '';
  let d: Date;
  if (typeof startTime === 'number' || /^\d+$/.test(String(startTime).trim())) {
    const n = Number(startTime);
    if (!Number.isFinite(n) || n <= 0) return '';
    d = new Date(n < 1e12 ? n * 1000 : n);
  } else {
    d = new Date(String(startTime).trim().replace(/-/g, '/'));
  }
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDownloadDateTimeTag(ts?: string | number | null): string {
  if (ts === undefined || ts === null || ts === '') return '';
  let d: Date;
  if (typeof ts === 'number' || /^\d+$/.test(String(ts).trim())) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    d = new Date(n < 1e12 ? n * 1000 : n);
  } else {
    d = new Date(String(ts).trim().replace(/-/g, '/'));
  }
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day}_${hh}-${mm}`;
}

export function buildMediaDownloadName(meta: {
  date?: string | number | null;
  nickname?: string;
  kind?: string;
  snippet?: string;
  fallbackPrefix?: string;
}): string {
  const dateTag = formatDownloadDateTimeTag(meta.date);
  const nick = String(meta.nickname || '')
    .trim()
    .slice(0, 24);
  const kind = String(meta.kind || '')
    .trim()
    .slice(0, 16);
  const snippet = String(meta.snippet || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
  const parts = [dateTag, nick, kind, snippet].filter(Boolean);
  if (!parts.length) return `${meta.fallbackPrefix || 'media'}-${Date.now()}`;
  return parts.join('_');
}

export function buildReplayDownloadName(meta: {
  title?: string;
  liveRoomTitle?: string;
  nickname?: string;
  startTime?: string | number | null;
}): string {
  const nick = String(meta.nickname || '').trim();
  const date = formatReplayDateTag(meta.startTime);
  const title = String(meta.title || meta.liveRoomTitle || '').trim();
  const parts = [nick, date, title].filter(Boolean);
  if (!parts.length) return `replay-${Date.now()}`;
  return parts.join('_');
}

/**
 * 将 m3u8/无后缀文件名规范化为最终落盘扩展名（如 .mp4 或回退的 .ts）。
 */
export function applyDownloadedExtension(name: string, ext = '.mp4'): string {
  const cleanExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  const trimmed = String(name || 'replay').trim() || 'replay';
  if (/\.m3u8$/i.test(trimmed)) {
    return trimmed.replace(/\.m3u8$/i, cleanExt);
  }
  if (/\.[a-z0-9]{2,5}$/i.test(trimmed)) {
    return cleanExt === '.ts' && /\.mp4$/i.test(trimmed)
      ? trimmed.replace(/\.mp4$/i, '.ts')
      : trimmed;
  }
  return `${trimmed}${cleanExt}`;
}

export function stripMediaExtension(name: string): string {
  return String(name || '').replace(
    /\.(mp4|mov|m4v|m3u8|ts|flv|mkv|mp3|m4a|aac|wav|jpg|jpeg|png|webp|gif|bin)$/i,
    '',
  );
}
