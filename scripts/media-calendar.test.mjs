import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');

function loadMediaCalendar() {
  const source = readFileSync(new URL('../src/utils/mediaCalendar.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    Date,
    Math,
    console,
  });
  return module.exports;
}

const {
  MIN_CALENDAR_YEAR,
  normalizeCalendarDate,
  calendarDayKey,
  normalizeDateRange,
  isSingleDayRange,
  formatMediaDateRange,
  isDateInRange,
  isFutureCalendarMonth,
  clampCalendarMonth,
  getSelectableYears,
  daysAgoCalendarDate,
  buildCalendarRows,
} = loadMediaCalendar();

const refToday = new Date(2026, 10, 27, 11, 20, 0); // 2026-11-27

// 1. Fixed 6x7 grid across 4-row, 5-row, 6-row, leap-year and boundary months
for (const [y, m, expectedDaysInMonth] of [
  [2026, 1, 28], // 2026-02: Sunday 1st, 28 days (previously 4 rows)
  [2024, 1, 29], // 2024-02: leap Feb
  [2026, 7, 31], // 2026-08: Saturday 1st, 31 days (6 rows)
  [2026, 10, 30], // 2026-11: current month (5 rows)
  [2026, 0, 31], // 2026-01: cross-year leading cells (Dec 2025)
  [2025, 11, 31], // 2025-12: cross-year trailing cells (Jan 2026)
]) {
  const rows = buildCalendarRows(y, m, refToday);
  assert.equal(rows.length, 6, `${y}-${m + 1} 必须固定 6 行`);
  for (const r of rows) {
    assert.equal(r.length, 7, `${y}-${m + 1} 每行必须固定 7 列`);
  }
  const flat = rows.flat();
  assert.equal(flat.length, 42);
  const inMonthCells = flat.filter((c) => c.inMonth);
  assert.equal(inMonthCells.length, expectedDaysInMonth, `${y}-${m + 1} 本月天数应匹配`);
  assert.equal(inMonthCells[0].day, 1);
  assert.equal(inMonthCells[inMonthCells.length - 1].day, expectedDaysInMonth);
  assert.equal(new Set(flat.map((c) => c.key)).size, 42, `${y}-${m + 1} 格子的 key 必须唯一`);
}

// Jan 2026 leading days come from Dec 2025
const jan2026 = buildCalendarRows(2026, 0, refToday).flat();
assert.equal(jan2026[0].year, 2025);
assert.equal(jan2026[0].month, 11);
assert.equal(jan2026[0].inMonth, false);

// 2. isToday & isFuture accuracy
const nov2026 = buildCalendarRows(2026, 10, refToday).flat();
const cell27 = nov2026.find((c) => c.key === '2026-11-27');
const cell26 = nov2026.find((c) => c.key === '2026-11-26');
const cell28 = nov2026.find((c) => c.key === '2026-11-28');
assert.equal(cell27?.isToday, true);
assert.equal(cell27?.isFuture, false);
assert.equal(cell26?.isToday, false);
assert.equal(cell26?.isFuture, false);
assert.equal(cell28?.isToday, false);
assert.equal(cell28?.isFuture, true);

function assertMonth(actual, year, month) {
  assert.equal(actual.year, year);
  assert.equal(actual.month, month);
}

// 3. clampCalendarMonth & isFutureCalendarMonth
assertMonth(clampCalendarMonth(2026, -1, refToday), 2025, 11);
assertMonth(clampCalendarMonth(2025, 12, refToday), 2026, 0);
assertMonth(clampCalendarMonth(2026, 11, refToday), 2026, 10);
assertMonth(clampCalendarMonth(2027, 5, refToday), 2026, 10);
assertMonth(clampCalendarMonth(2014, 6, refToday), MIN_CALENDAR_YEAR, 0);
assert.equal(isFutureCalendarMonth(2026, 11, refToday), true);
assert.equal(isFutureCalendarMonth(2026, 10, refToday), false);

// 4. getSelectableYears & daysAgoCalendarDate & normalizeCalendarDate
const years = getSelectableYears(refToday);
assert.equal(years[0], 2026);
assert.equal(years[years.length - 1], MIN_CALENDAR_YEAR);
assert.equal(years.length, 2026 - MIN_CALENDAR_YEAR + 1);

assert.equal(calendarDayKey(daysAgoCalendarDate(1, refToday)), '2026-11-26');
assert.equal(calendarDayKey(daysAgoCalendarDate(7, refToday)), '2026-11-20');
assert.equal(calendarDayKey(daysAgoCalendarDate(2, new Date(2026, 2, 1))), '2026-2-27');
assert.equal(normalizeCalendarDate(refToday).getHours(), 0);

// 5. Date range helpers
const d1 = new Date(2026, 10, 25, 22, 10, 0);
const d2 = new Date(2026, 10, 27, 8, 5, 0);
const dPrevYear = new Date(2025, 11, 30, 12, 0, 0);

const single = normalizeDateRange(d1);
assert.equal(isSingleDayRange(single), true);
assert.equal(formatMediaDateRange(single), '2026-11-25');
assert.equal(isDateInRange(new Date(2026, 10, 25, 23, 59, 59), single), true);
assert.equal(isDateInRange(new Date(2026, 10, 26, 0, 0, 0), single), false);

const reversed = normalizeDateRange(d2, d1);
assert.equal(isSingleDayRange(reversed), false);
assert.equal(calendarDayKey(reversed.start), '2026-11-25');
assert.equal(calendarDayKey(reversed.end), '2026-11-27');
assert.equal(formatMediaDateRange(reversed), '11-25 ~ 11-27');
assert.equal(isDateInRange(new Date(2026, 10, 26, 12, 0, 0), reversed), true);
assert.equal(isDateInRange(new Date(2026, 10, 24, 23, 59, 59), reversed), false);
assert.equal(isDateInRange(new Date(2026, 10, 28, 0, 0, 0), reversed), false);

const crossYear = normalizeDateRange(dPrevYear, d2);
assert.equal(formatMediaDateRange(crossYear), '2025-12-30 ~ 2026-11-27');

console.log('录播日历网格与年月跳转测试通过');
