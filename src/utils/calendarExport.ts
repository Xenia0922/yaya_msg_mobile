import type { TripItem } from '../types';

const DEFAULT_DURATION_MS = 2 * 3600 * 1000;
const CST_OFFSET_MS = 8 * 3600 * 1000;

export interface CalendarPayload {
  title: string;
  startMs: number;
  endMs: number;
  location: string;
  description: string;
  allDay: boolean;
}

function parseCstDateTime(dateStr: string, timeStr?: string): { ms: number; allDay: boolean } {
  const cleanDate = String(dateStr || '')
    .trim()
    .replace(/[./年月]/g, '-')
    .replace(/日/g, '');
  const m = cleanDate.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) {
    const numeric = Number(dateStr);
    if (Number.isFinite(numeric) && numeric > 1_000_000_000) {
      const ms = numeric < 10_000_000_000 ? numeric * 1000 : numeric;
      return { ms, allDay: false };
    }
    const parsed = Date.parse(String(dateStr || ''));
    return { ms: Number.isFinite(parsed) ? parsed : 0, allDay: false };
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const cleanTime = String(timeStr || '').trim();
  const tm = cleanTime.match(/(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/);
  if (!tm) {
    const utcMid = Date.UTC(year, month - 1, day, 0, 0, 0) - CST_OFFSET_MS;
    return { ms: utcMid, allDay: true };
  }
  const hh = Number(tm[1]);
  const mm = Number(tm[2]);
  const ss = Number(tm[3] || 0);
  const ms = Date.UTC(year, month - 1, day, hh, mm, ss) - CST_OFFSET_MS;
  return { ms, allDay: false };
}

export function buildTripCalendarPayload(
  item: Pick<
    Partial<TripItem>,
    | 'title'
    | 'subtitle'
    | 'description'
    | 'date'
    | 'time'
    | 'showDate'
    | 'showTime'
    | 'location'
    | 'members'
  > &
    Record<string, any>,
): CalendarPayload | null {
  const title = String(item?.title || item?.showName || item?.subtitle || '').trim();
  if (!title) return null;

  let startMs = 0;
  let allDay = false;
  const rawTimestamp = item?.startTime || item?.showTimestamp || item?.timestamp || item?.msgTime;
  if (rawTimestamp !== undefined && rawTimestamp !== null && Number(rawTimestamp) > 0) {
    const n = Number(rawTimestamp);
    startMs = n < 10_000_000_000 ? n * 1000 : n;
  } else {
    const datePart = String(item?.showDate || item?.date || '').trim();
    const timePart = String(item?.showTime || item?.time || '').trim();
    const parsed = parseCstDateTime(datePart, timePart);
    startMs = parsed.ms;
    allDay = parsed.allDay;
  }

  if (!startMs || !Number.isFinite(startMs)) return null;

  const endRaw = Number(item?.endTime || 0);
  const endMs =
    endRaw > 0
      ? endRaw < 10_000_000_000
        ? endRaw * 1000
        : endRaw
      : allDay
        ? startMs + 24 * 3600 * 1000
        : startMs + DEFAULT_DURATION_MS;

  const members = Array.isArray(item?.members)
    ? item.members.map((x: unknown) => String(x || '').trim()).filter(Boolean)
    : [];
  const descParts = [
    String(item?.subtitle || '').trim(),
    members.length ? `参与成员：${members.join('、')}` : '',
    String(item?.description || '').trim(),
  ].filter(Boolean);

  return {
    title,
    startMs,
    endMs: endMs > startMs ? endMs : startMs + DEFAULT_DURATION_MS,
    location: String(item?.location || item?.address || '').trim(),
    description: descParts.join('\n'),
    allDay,
  };
}

export function buildOpenLiveCalendarPayload(item: {
  title?: string;
  nickname?: string;
  msgTime?: number | string;
}): CalendarPayload | null {
  const title = String(item?.title || '').trim();
  if (!title) return null;
  const n = Number(item?.msgTime || 0);
  if (!Number.isFinite(n) || n <= 0) return null;
  const startMs = n < 10_000_000_000 ? Math.round(n * 1000) : Math.round(n);
  return {
    title,
    startMs,
    endMs: startMs + DEFAULT_DURATION_MS,
    location: '',
    description: item?.nickname ? `演出成员/团体：${item.nickname}` : '',
    allDay: false,
  };
}
