export const MIN_CALENDAR_YEAR = 2015;

export interface CalendarCell {
  year: number;
  month: number;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isFuture: boolean;
  key: string;
}

export function normalizeCalendarDate(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function calendarDayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function isFutureCalendarMonth(
  year: number,
  month: number,
  today: Date = new Date(),
): boolean {
  const maxYear = today.getFullYear();
  const maxMonth = today.getMonth();
  return year > maxYear || (year === maxYear && month > maxMonth);
}

export function clampCalendarMonth(
  year: number,
  month: number,
  today: Date = new Date(),
): { year: number; month: number } {
  const normalized = new Date(year, month, 1);
  const y = normalized.getFullYear();
  const m = normalized.getMonth();
  if (y < MIN_CALENDAR_YEAR) {
    return { year: MIN_CALENDAR_YEAR, month: 0 };
  }
  const maxYear = today.getFullYear();
  const maxMonth = today.getMonth();
  if (y > maxYear || (y === maxYear && m > maxMonth)) {
    return { year: maxYear, month: maxMonth };
  }
  return { year: y, month: m };
}

export function getSelectableYears(today: Date = new Date()): number[] {
  const maxYear = Math.max(MIN_CALENDAR_YEAR, today.getFullYear());
  const years: number[] = [];
  for (let y = maxYear; y >= MIN_CALENDAR_YEAR; y -= 1) {
    years.push(y);
  }
  return years;
}

export function daysAgoCalendarDate(daysAgo: number, today: Date = new Date()): Date {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo);
}

export function buildCalendarRows(
  year: number,
  month: number,
  today: Date = new Date(),
): CalendarCell[][] {
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayMid = normalizeCalendarDate(today).getTime();

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const dayOffset = i - firstDay + 1;
    const cellDate = new Date(year, month, dayOffset);
    const cy = cellDate.getFullYear();
    const cm = cellDate.getMonth();
    const cd = cellDate.getDate();
    const cellMid = cellDate.getTime();
    cells.push({
      year: cy,
      month: cm,
      day: cd,
      inMonth: dayOffset >= 1 && dayOffset <= daysInMonth,
      isToday: cellMid === todayMid,
      isFuture: cellMid > todayMid,
      key: `${cy}-${cm + 1}-${cd}`,
    });
  }

  const rows: CalendarCell[][] = [];
  for (let r = 0; r < 6; r += 1) {
    rows.push(cells.slice(r * 7, r * 7 + 7));
  }
  return rows;
}
