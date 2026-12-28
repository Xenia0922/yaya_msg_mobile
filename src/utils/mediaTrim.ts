export function formatClockMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const fraction = String(Math.floor(ms % 1000))
    .padStart(3, '0')
    .replace(/0+$/, '');
  const clock = [m, s].map((v) => String(v).padStart(2, '0')).join(':');
  return (h > 0 ? h + ':' : '') + clock + (fraction ? '.' + fraction : '');
}

export function parseClockToMs(input: string): number | null {
  const raw = String(input || '')
    .trim()
    .replace(/：/g, ':');
  if (!raw) return null;

  // Support plain seconds e.g. "95" or "95.5"
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (!Number.isFinite(sec) || sec < 0) return null;
    return Math.round(sec * 1000);
  }

  // Support MM:SS or HH:MM:SS (hours/minutes must be integers; seconds may have decimals)
  const parts = raw.split(':').map((p) => p.trim());
  if (parts.length !== 2 && parts.length !== 3) return null;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!/^\d+$/.test(parts[i])) return null;
  }
  if (!/^\d+(?:\.\d+)?$/.test(parts[parts.length - 1])) return null;

  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;

  if (nums.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return null;
    return Math.round((m * 60 + s) * 1000);
  }

  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return null;
  return Math.round((h * 3600 + m * 60 + s) * 1000);
}

export function loopRestartAt(
  start: number | null,
  end: number | null,
  position: number,
  duration?: number,
) {
  if (
    start == null ||
    end == null ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    !Number.isFinite(position) ||
    start < 0 ||
    end < start + 0.5
  ) {
    return null;
  }
  const effectiveEnd =
    typeof duration === 'number' &&
    Number.isFinite(duration) &&
    duration > 0 &&
    end <= duration + 0.5
      ? Math.min(end, duration)
      : end;
  return position >= effectiveEnd ? start : null;
}

export function validateTrimInput(start: string, end: string, durationMs: number) {
  const startMs = parseClockToMs(start);
  const endMs = parseClockToMs(end);
  const range = validateTrimWindow(startMs, endMs, durationMs);
  if (range.ok && endMs !== range.endMs) {
    return { ok: false as const, reason: '结束时间不能超过视频时长' };
  }
  return range;
}

export function validateTrimWindow(
  startMs: number | null,
  endMs: number | null,
  durationMs?: number,
): { ok: true; startMs: number; endMs: number } | { ok: false; reason: string } {
  if (startMs == null || endMs == null || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { ok: false, reason: '请输入有效时间格式，如 01:20 或 01:12:30' };
  }
  if (startMs < 0) {
    return { ok: false, reason: '开始时间不能小于 0' };
  }
  if (
    typeof durationMs === 'number' &&
    Number.isFinite(durationMs) &&
    durationMs > 0 &&
    startMs >= durationMs
  ) {
    return { ok: false, reason: '开始时间不能超过视频时长' };
  }
  const effectiveEnd =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? Math.min(endMs, durationMs)
      : endMs;
  if (effectiveEnd - startMs < 500) {
    return { ok: false, reason: '切片时长不能少于 0.5 秒' };
  }
  return { ok: true, startMs: Math.round(startMs), endMs: Math.round(effectiveEnd) };
}

export function formatClipSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function nudgeTrimMs(
  currentMs: number | null,
  fallbackMs: number,
  deltaMs: number,
  durationMs?: number,
): number {
  const base =
    currentMs != null && Number.isFinite(currentMs)
      ? currentMs
      : Number.isFinite(fallbackMs)
        ? fallbackMs
        : 0;
  let next = Math.max(0, Math.round(base + deltaMs));
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
    next = Math.min(next, Math.round(durationMs));
  }
  return next;
}

const CLIP_ZOOM_CANDIDATES_MS = [300_000, 60_000, 20_000] as const;

export function getClipZoomLevels(durationMs: number): number[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [0];
  const maxPartial = durationMs * 0.8;
  return [0, ...CLIP_ZOOM_CANDIDATES_MS.filter((ms) => ms < maxPartial)];
}

export function formatZoomLabel(windowMs: number): string {
  if (!Number.isFinite(windowMs) || windowMs <= 0) return '全片';
  const sec = Math.round(windowMs / 1000);
  if (sec >= 60 && sec % 60 === 0) return `${sec / 60}m`;
  if (sec >= 60) return `${Math.floor(sec / 60)}m${sec % 60}s`;
  return `${Math.max(1, sec)}s`;
}
