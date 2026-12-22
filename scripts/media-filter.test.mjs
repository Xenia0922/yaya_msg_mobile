import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');

function loadParsing() {
  const source = readFileSync(new URL('../src/screens/media/parsing.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const imports = {
    '../../utils/data': {
      normalizeUrl: (u) => u,
      pickText: (obj, keys, fallback = '') => {
        for (const k of keys) {
          const val = k.split('.').reduce((acc, part) => acc?.[part], obj);
          if (val !== undefined && val !== null && val !== '') return String(val);
        }
        return fallback;
      },
      unwrapList: (res) => res?.content?.liveList || [],
    },
    '../../utils/format': { formatTimestamp: (v) => String(v || '') },
    '../../i18n': { translate: (k) => k },
    '../../api/pocket48': { __esModule: true, default: {} },
    '../../utils/runtimeLog': { logInfo() {} },
  };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (id) => imports[id],
    Date,
    console,
  });
  return module.exports;
}

const {
  mediaStartTimeMs,
  dateKeyOf,
  matchesMediaDateFilter,
  matchesSelectedMember,
  normalizeLiveList,
  shouldAutoPaginateMedia,
} = loadParsing();

// 1. 时间解析与日期键
const tsNov03 = new Date(2026, 10, 3, 21, 30, 0).getTime();
assert.equal(mediaStartTimeMs(tsNov03), tsNov03);
assert.equal(mediaStartTimeMs(Math.floor(tsNov03 / 1000)), tsNov03);
assert.equal(mediaStartTimeMs('2026-11-03 21:30:00'), tsNov03);
assert.equal(dateKeyOf(tsNov03), '2026-11-03');
assert.equal(dateKeyOf(new Date(2026, 10, 3, 12, 0, 0)), '2026-11-03');

// 2. 成员归属匹配（支持多 ID 字段与去前缀昵称兜底）
const member = { id: '327579', userId: '327579', ownerName: 'GNZ48-鲍雨欣' };
assert.equal(matchesSelectedMember({ userId: '327579', nickname: 'GNZ48-鲍雨欣' }, member), true);
assert.equal(matchesSelectedMember({ userInfo: { userId: 327579 } }, member), true);
assert.equal(matchesSelectedMember({ nickname: '鲍雨欣' }, member), true);
assert.equal(matchesSelectedMember({ userId: '999999', nickname: 'GNZ48-周文迪' }, member), false);

// 3. 成员 + 日期组合自动翻页判定
const targetDate = new Date(2026, 10, 10, 0, 0, 0);
const nov15 = new Date(2026, 10, 15, 20, 0, 0).getTime();
const nov12 = new Date(2026, 10, 12, 20, 0, 0).getTime();
const nov08 = new Date(2026, 10, 8, 20, 0, 0).getTime();

// 已加载录播全部晚于目标日期：应继续向更早翻页
assert.equal(
  shouldAutoPaginateMedia({
    tab: 'vod',
    hasMore: true,
    loading: false,
    search: '',
    dateFilter: targetDate,
    selectedMember: true,
    groupId: 0,
    followReadyForCursor: false,
    items: [{ startTime: nov15 }, { startTime: nov12 }],
    scannedPages: 1,
    maxPages: 20,
  }),
  true,
  '最老一条仍晚于目标日期时应继续自动翻页',
);

// 最老一条已经早于目标日期 11-10：应立即停止翻页，不再多发无用请求
assert.equal(
  shouldAutoPaginateMedia({
    tab: 'vod',
    hasMore: true,
    loading: false,
    search: '',
    dateFilter: targetDate,
    selectedMember: true,
    groupId: 0,
    followReadyForCursor: false,
    items: [{ startTime: nov15 }, { startTime: nov08 }],
    scannedPages: 2,
    maxPages: 20,
  }),
  false,
  '已翻过目标日期之前时必须停止翻页',
);

// 达到扫描页数上限时停止
assert.equal(
  shouldAutoPaginateMedia({
    tab: 'vod',
    hasMore: true,
    loading: false,
    search: '',
    dateFilter: targetDate,
    selectedMember: true,
    groupId: 0,
    followReadyForCursor: false,
    items: [{ startTime: nov15 }],
    scannedPages: 20,
    maxPages: 20,
  }),
  false,
);

// 仅选中成员、未选日期/搜索：首屏 100 条直接展示，不触发后台无限翻页
assert.equal(
  shouldAutoPaginateMedia({
    tab: 'vod',
    hasMore: true,
    loading: false,
    search: '',
    dateFilter: null,
    selectedMember: true,
    groupId: 0,
    followReadyForCursor: false,
    items: [{ startTime: nov15 }],
    scannedPages: 0,
    maxPages: 20,
  }),
  false,
);

// 直播 Tab 不参与日期自动翻页
assert.equal(
  shouldAutoPaginateMedia({
    tab: 'live',
    hasMore: true,
    loading: false,
    search: '',
    dateFilter: targetDate,
    selectedMember: true,
    groupId: 0,
    followReadyForCursor: false,
    items: [],
    scannedPages: 0,
    maxPages: 20,
  }),
  false,
);

// 4. 日期区间筛选匹配
const range = {
  start: new Date(2026, 10, 10, 0, 0, 0),
  end: new Date(2026, 10, 12, 0, 0, 0),
};
assert.equal(matchesMediaDateFilter(new Date(2026, 10, 10, 0, 0, 0).getTime(), range), true);
assert.equal(matchesMediaDateFilter(new Date(2026, 10, 11, 20, 0, 0).getTime(), range), true);
assert.equal(matchesMediaDateFilter(new Date(2026, 10, 12, 23, 59, 59).getTime(), range), true);
assert.equal(matchesMediaDateFilter(new Date(2026, 10, 13, 0, 0, 0).getTime(), range), false);
assert.equal(matchesMediaDateFilter(new Date(2026, 10, 9, 23, 59, 59).getTime(), range), false);
assert.equal(
  matchesMediaDateFilter(nov12, { start: range.end, end: range.start }),
  true,
  '反向区间应兼容匹配',
);
assert.equal(matchesMediaDateFilter(nov12, targetDate), false);
assert.equal(matchesMediaDateFilter(new Date(2026, 10, 10, 18, 0, 0).getTime(), targetDate), true);
assert.equal(matchesMediaDateFilter(nov12, null), true);

// 关注 Tab + 日期筛选且并发直查尚未完成时，不能提前走游标翻页
assert.equal(
  shouldAutoPaginateMedia({
    tab: 'vod',
    hasMore: true,
    loading: false,
    search: '',
    dateFilter: range,
    selectedMember: false,
    groupId: -1,
    followReadyForCursor: false,
    items: [],
    scannedPages: 0,
    maxPages: 60,
  }),
  false,
  '关注 Tab 并发直查完成前不得触发游标翻页',
);

// 区间自动翻页应以区间起始日期判断
assert.equal(
  shouldAutoPaginateMedia({
    tab: 'vod',
    hasMore: true,
    loading: false,
    search: '',
    dateFilter: range,
    selectedMember: false,
    groupId: 0,
    followReadyForCursor: false,
    items: [{ startTime: nov15 }, { startTime: nov12 }],
    scannedPages: 1,
    maxPages: 30,
  }),
  true,
);
assert.equal(
  shouldAutoPaginateMedia({
    tab: 'vod',
    hasMore: true,
    loading: false,
    search: '',
    dateFilter: range,
    selectedMember: false,
    groupId: 0,
    followReadyForCursor: false,
    items: [{ startTime: nov15 }, { startTime: nov08 }],
    scannedPages: 1,
    maxPages: 30,
  }),
  false,
);

// 5. normalizeLiveList 缺少 liveId 时使用确定性兜底 key，避免翻页碰撞
const page1 = normalizeLiveList({
  content: { liveList: [{ startTime: 1700000000000, title: '第一页录播', nickname: '成员A' }] },
});
const page2 = normalizeLiveList({
  content: { liveList: [{ startTime: 1699900000000, title: '第二页录播', nickname: '成员B' }] },
});
assert.notEqual(page1[0].liveId, '0');
assert.notEqual(page2[0].liveId, '0');
assert.notEqual(page1[0].liveId, page2[0].liveId);

console.log('录播成员筛选与日期组合分页逻辑测试通过');
