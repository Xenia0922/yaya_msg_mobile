import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const source = readFileSync(new URL('../src/utils/calendarExport.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = { exports: {} };
vm.runInNewContext(compiled, { module: mod, exports: mod.exports });
const { buildTripCalendarPayload, buildOpenLiveCalendarPayload } = /** @type {any} */ (mod.exports);

// 1. YYYY-MM-DD HH:mm 东八区日期时间解析
const timedTrip = buildTripCalendarPayload({
  title: '《命运的“X”号》公演',
  showDate: '2026-12-05',
  showTime: '19:30',
  location: 'SNH48星梦剧院',
  members: ['成员A', '成员B'],
});
assert.ok(timedTrip);
assert.equal(timedTrip.allDay, false);
assert.equal(timedTrip.startMs, Date.UTC(2026, 11, 5, 11, 30, 0)); // 19:30 CST == 11:30 UTC
assert.equal(timedTrip.endMs - timedTrip.startMs, 2 * 3600 * 1000);
assert.equal(timedTrip.location, 'SNH48星梦剧院');
assert.ok(timedTrip.description.includes('成员A、成员B'));

// 2. 无具体时间时生成全天日程
const allDayTrip = buildTripCalendarPayload({
  title: '外务录制',
  date: '2026-12-06',
  time: '',
  location: '上海',
});
assert.ok(allDayTrip);
assert.equal(allDayTrip.allDay, true);
assert.equal(allDayTrip.endMs - allDayTrip.startMs, 24 * 3600 * 1000);

// 3. 公演录播记录时间戳解析
const liveCal = buildOpenLiveCalendarPayload({
  title: '2026-11-30 TEAM SII 公演',
  nickname: 'SNH48',
  msgTime: 1764499200,
});
assert.ok(liveCal);
assert.equal(liveCal.startMs, 1764499200 * 1000);
assert.equal(liveCal.endMs, liveCal.startMs + 2 * 3600 * 1000);

// 4. 空标题或无效时间安全返回 null
assert.equal(buildTripCalendarPayload({ title: '', date: '2026-12-06' }), null);
assert.equal(buildOpenLiveCalendarPayload({ title: '无时间', msgTime: 0 }), null);

console.log('行程与公演日历导出解析测试通过');
