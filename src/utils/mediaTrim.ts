export function formatClockMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function parseClockToMs(input: string): number | null {
  const raw = String(input || '').trim();
  if (!raw) return null;

  // Support plain seconds e.g. "95" or "95.5"
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (!Number.isFinite(sec) || sec < 0) return null;
    return Math.round(sec * 1000);
  }

  // Support MM:SS or HH:MM:SS (with optional decimal seconds)
  const parts = raw.split(':');
  if (parts.length !== 2 && parts.length !== 3) return null;
  if (parts.some((p) => !/^\d+(?:\.\d+)?$/.test(p.trim()))) return null;

  const nums = parts.map((p) => Number(p.trim()));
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
  const effectiveEnd =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? Math.min(endMs, durationMs)
      : endMs;
  if (effectiveEnd - startMs < 500) {
    return { ok: false, reason: '切片时长不能少于 0.5 秒' };
  }
  return { ok: true, startMs: Math.round(startMs), endMs: Math.round(effectiveEnd) };
}
