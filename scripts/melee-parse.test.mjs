// 鸡腿榜解析逻辑单测：编译 src/utils/meleeParse.ts 后断言多种返回形态。
// 运行： node scripts/melee-parse.test.mjs
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { mkdtempSync, rmSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const tmp = mkdtempSync(join(root, 'node_modules', '.meleetest-'));
// 无论断言失败还是 tsc 抛错都清理临时目录，避免 node_modules 残留大量 .meleetest-*。
process.on('exit', () => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});
execSync(
  `npx tsc ${join(root, 'src/utils/meleeParse.ts')} --outDir ${tmp} --module commonjs --target es2019 --moduleResolution node --skipLibCheck`,
  { cwd: root, stdio: 'inherit' },
);

const {
  extractRankList,
  extractWeeks,
  extractCharmInfo,
  extractNextId,
  buildMeleeWeekList,
  formatMeleeWeekRange,
  parseMeleeWeekStart,
  matchesMeleeMember,
  mergeMeleeRankItems,
  getMeleeRankValue,
  getMeleeRankNumber,
  getMeleeUserName,
  getMeleeUserTeam,
  getMeleeContributionValue,
} = await import(`file://${join(tmp, 'meleeParse.js')}`);

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.error(`  ✗ ${name}`);
  }
}

console.log('extractRankList:');
// 1) 平铺 content.result
check(
  'content.result 数组',
  extractRankList({ content: { result: [{ userId: 1 }, { userId: 2 }] } }).length === 2,
);
// 2) 平铺 content.list
check('content.list 数组', extractRankList({ content: { list: [{ id: 'a' }] } }).length === 1);
// 3) 顶层 list
check('顶层 list', extractRankList({ list: [{ id: 1 }, { id: 2 }, { id: 3 }] }).length === 3);
// 4) data 嵌套
check('data.rankList', extractRankList({ data: { rankList: [{}, {}] } }).length === 2);
// 5) records
check('content.records', extractRankList({ content: { records: [{}, {}, {}] } }).length === 3);
// 6) 兜底：任意对象数组
check('兜底 任意对象数组', extractRankList({ payload: { items: [{ x: 1 }] } }).length === 1);
// 7) 空
check('空对象返回 []', extractRankList({}).length === 0);
check('null 返回 []', extractRankList(null).length === 0);
// 8) 周榜接口标准形态 content.rankUserList
check(
  'content.rankUserList',
  extractRankList({ content: { rankUserList: [{ rankNum: 1 }, { rankNum: 2 }] } }).length === 2,
);

console.log('extractWeeks:');
// 周列表在 content.weekList
const w1 = extractWeeks({
  content: {
    weekList: [
      { weekRankId: 10, weekRankName: '第1周' },
      { weekRankId: 11, weekRankName: '第2周' },
    ],
  },
});
check(
  'content.weekList 抽 2 周',
  w1.length === 2 && w1[0].weekRankId === 10 && w1[0].weekRankName === '第1周',
);
// 周列表在顶层 weekList
check(
  '顶层 weekList',
  extractWeeks({ weekList: [{ weekRankId: 5, weekRankName: 'W5' }] }).length === 1,
);
// 递归深入
const w2 = extractWeeks({
  data: { content: { rankList: [{ weekRankId: 7, weekRankName: '深潜周' }] } },
});
check('递归 data.content.rankList', w2.length === 1 && w2[0].weekRankName === '深潜周');
// 过滤无效（缺名/缺 id）
const w3 = extractWeeks({
  weekList: [
    { weekRankId: 1, weekRankName: 'A' },
    { rankId: 2, rankName: 'ok' },
    { weekRankId: 0, weekRankName: 'bad' },
  ],
});
check('过滤无效周（保留2）', w3.length === 2);
// 空
check('空返回 []', extractWeeks({}).length === 0);

console.log('parseMeleeWeekStart / formatMeleeWeekRange:');
const fixedNow = new Date(2025, 11, 1); // 2025-12-01
const parsed = parseMeleeWeekStart('11月23日-11月29日', fixedNow);
check(
  '解析无年份周名',
  !!parsed && parsed.getFullYear() === 2025 && parsed.getMonth() === 10 && parsed.getDate() === 23,
);
check(
  '格式化周范围（桌面端默认带年份）',
  formatMeleeWeekRange(new Date(2025, 10, 23)) === '2025年11月23日-11月29日',
);
check(
  '格式化周范围（不带年份）',
  formatMeleeWeekRange(new Date(2025, 10, 23), { withYear: false }) === '11月23日-11月29日',
);
check(
  '跨月周范围',
  formatMeleeWeekRange(new Date(2025, 11, 28), { withYear: false }) === '12月28日-01月03日',
);
const oldYear = parseMeleeWeekStart('12月28日-01月03日', new Date(2026, 0, 2));
check('跨年周名推断为去年', !!oldYear && oldYear.getFullYear() === 2025);
check('无法解析返回 null', parseMeleeWeekStart('第 47 周', fixedNow) === null);

console.log('buildMeleeWeekList:');
const known = [
  { weekRankId: 34, weekRankName: '11月23日-11月29日' },
  { weekRankId: 33, weekRankName: '11月16日-11月22日' },
  { weekRankId: 30, weekRankName: '10月26日-11月01日' },
];
const built = buildMeleeWeekList(known, { now: fixedNow });
check('默认最多 18 期', built.length === 18);
check(
  '默认从最新周开始',
  built[0].weekRankId === 34 && built[0].weekRankName === '11月23日-11月29日',
);
check('已知周保留接口周名', built[1].weekRankName === '11月16日-11月22日');
check(
  '缺失周按日期倒推',
  built[2].weekRankId === 32 && built[2].weekRankName === '11月09日-11月15日',
);
check('回溯到 17 为止', built[built.length - 1].weekRankId === 17);
check(
  '最新超过 18 期时截断',
  buildMeleeWeekList([{ weekRankId: 40, weekRankName: '11月23日-11月29日' }], {
    now: fixedNow,
  }).every((w, i, arr) => i === 0 || arr[i - 1].weekRankId - w.weekRankId === 1) &&
    buildMeleeWeekList([{ weekRankId: 40, weekRankName: '11月23日-11月29日' }], {
      now: fixedNow,
    }).length === 18,
);
check(
  '最新周低于 17 时按接口列表展示',
  buildMeleeWeekList([{ weekRankId: 16, weekRankName: '10月12日-10月18日' }], { now: fixedNow })
    .length === 1,
);
const anchorBuilt = buildMeleeWeekList(
  [
    { weekRankId: 34, weekRankName: '' },
    { weekRankId: 33, weekRankName: '11月16日-11月22日' },
  ],
  { now: fixedNow },
);
check(
  '最新周名缺失时用其他已知周作锚点推断',
  anchorBuilt[0].weekRankId === 34 &&
    anchorBuilt[0].weekRankName === '11月23日-11月29日' &&
    anchorBuilt[1].weekRankName === '11月16日-11月22日',
);
check('空周列表返回 []', buildMeleeWeekList([]).length === 0);
check(
  '兼容直接传接口原始对象',
  buildMeleeWeekList({
    content: { weekRankList: [{ weekRankId: 34, weekRankName: '11月23日-11月29日' }] },
  }).length === 18,
);

console.log('extractCharmInfo / extractNextId:');
check(
  'content.charmInfo',
  extractCharmInfo({ content: { charmInfo: [{ totalCharm: 1 }, { totalCharm: 2 }] } }).length === 2,
);
check('charmInfo 空数组保留', extractCharmInfo({ content: { charmInfo: [] } }).length === 0);
check('content.nextId', extractNextId({ content: { nextId: 'abc' } }) === 'abc');
check('顶层 nextId', extractNextId({ nextId: 123 }) === '123');
check('nextId 为 0 视为结束', extractNextId({ content: { nextId: 0 } }) === '');

console.log('字段兼容:');
const rankItem = {
  rankNum: '2',
  melee: '1141000',
  baseUserInfo: { nickname: 'SNH48-柏欣妤', team: 'SNH48', userId: '9001', avatar: '/a.jpg' },
};
check('排名值', getMeleeRankNumber(rankItem, 9) === 2);
check('鸡腿值', getMeleeRankValue(rankItem) === 1141000);
check('昵称', getMeleeUserName(rankItem.baseUserInfo) === 'SNH48-柏欣妤');
check('团队', getMeleeUserTeam(rankItem.baseUserInfo) === 'SNH48');
check(
  '按 userId 匹配成员',
  matchesMeleeMember(rankItem, { id: '9001', ownerName: '别人' }) === true,
);
check(
  '按昵称包含匹配成员',
  matchesMeleeMember(rankItem, { id: '1', ownerName: '柏欣妤' }) === true,
);
check(
  '避免短名字串包含误命中（陈琳 != SNH48-陈琳娜）',
  matchesMeleeMember(
    { baseUserInfo: { nickname: 'SNH48-陈琳娜', userId: '9002' } },
    { id: '2', ownerName: '陈琳' },
  ) === false,
);
check(
  '带不同或相同分团前缀成员匹配',
  matchesMeleeMember(
    { baseUserInfo: { nickname: 'GNZ48-柏欣妤', userId: '9003' } },
    { id: '3', ownerName: 'GNZ48-柏欣妤' },
  ) === true &&
    matchesMeleeMember(
      { baseUserInfo: { nickname: 'GNZ48-柏欣妤', userId: '9003' } },
      { id: '3', ownerName: '柏欣妤' },
    ) === true,
);
check('不匹配成员', matchesMeleeMember(rankItem, { id: '1', ownerName: '左婧媛' }) === false);
check(
  '贡献值字段',
  getMeleeContributionValue({ totalCharm: '5200' }) === 5200 &&
    getMeleeContributionValue({ charm: 12 }) === 12,
);

console.log('mergeMeleeRankItems:');
const merged = mergeMeleeRankItems(
  [{ userId: 'a', rankNum: 1 }],
  [{ userId: 'a', rankNum: 1 }, { userId: 'b', rankNum: 2 }, { rankNum: 3 }],
);
check('分页去重并追加', merged.length === 3);

console.log(`\n结果： ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
