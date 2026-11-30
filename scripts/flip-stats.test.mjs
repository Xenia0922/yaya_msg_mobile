import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadTs(relPath, mocks = {}) {
  const source = readFileSync(path.resolve(rootDir, relPath), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const fn = vm.runInNewContext(`(function(exports, require, module) {\n${code}\n})`, {});
  fn(
    mod.exports,
    (id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected import ${id}`);
    },
    mod,
  );
  return mod.exports;
}

const formatMod = loadTs('src/utils/format.ts');
const flipDeadlineMod = loadTs('src/utils/flipDeadline.ts', {
  './format': formatMod,
});
const { computeFlipDeadlineMs } = flipDeadlineMod;
const {
  computeFlipFunStats,
  countFlipAnswerTypes,
  countFlipTextStats,
  formatFlipDuration,
  formatMediaDuration,
  nightOffsetMinutes,
  timeSlotIndex,
} = loadTs('src/utils/flipStats.ts', {
  './flipDeadline': flipDeadlineMod,
});

// 1. 空数组安全
{
  const empty = computeFlipFunStats([]);
  assert.equal(empty.totalCount, 0);
  assert.equal(empty.avgCost, 0);
  assert.equal(empty.medianReplyMs, 0);
  assert.equal(empty.within24hRatePct, null);
  assert.equal(empty.successRatePct, null);
  assert.equal(empty.records.fastestReply, null);
  assert.equal(empty.records.highestCostFlip, null);
  assert.equal(empty.records.busiestDay, null);
  assert.equal(empty.records.longestStreak, null);
  assert.equal(empty.traits.length, 0);
  assert.equal(empty.monthlyTrend.length, 0);
  assert.equal(empty.memberBond, null);
}

// 2. 文本字数算法：正文 / 标点 / Unicode 表情簇 / 口袋方括号表情
{
  assert.deepEqual(
    { ...countFlipTextStats('   \n\t ') },
    {
      chars: 0,
      punctuation: 0,
      emojis: 0,
      visualTotal: 0,
      rawLength: 0,
    },
  );

  // 中英混排 + 标点
  const s1 = countFlipTextStats('你好，Stage48！');
  assert.equal(s1.chars, 9); // 你 好 S t a g e 4 8
  assert.equal(s1.punctuation, 2); // ， ！
  assert.equal(s1.emojis, 0);
  assert.equal(s1.visualTotal, 11);

  // 普通 Emoji + 肤色 + ZWJ 复合 Emoji + 国旗 + 按键 Emoji
  const s2 = countFlipTextStats('早安😊👍🏻👨‍👩‍👧‍👦❤️‍🔥🇨🇳1️⃣！');
  assert.equal(s2.chars, 2); // 早 安
  assert.equal(s2.punctuation, 1); // ！
  assert.equal(s2.emojis, 6); // 6 个视觉表情，而非 UTF-16 length

  // 口袋方括号表情（大小写兼容）vs 普通方括号文本
  const s3 = countFlipTextStats('[微笑]今天看[2026]公演了吗[右哼哼][doge]？');
  assert.equal(s3.chars, 11); // 今天看(3) + 2026(4) + 公演了吗(4)
  assert.equal(s3.punctuation, 3); // [ ] ？
  assert.equal(s3.emojis, 3); // [微笑] [右哼哼] [doge]

  // 纯表情回复
  const s4 = countFlipTextStats('[爱心] 🥰❤️');
  assert.equal(s4.chars, 0);
  assert.equal(s4.punctuation, 0);
  assert.equal(s4.emojis, 3);
  assert.equal(s4.visualTotal, 3);
}

// 3. 时长格式化与凌晨排序基准（03:15 应晚于 23:50，14:00 不算深夜）
{
  assert.equal(formatFlipDuration(45_000), '45秒');
  assert.equal(formatFlipDuration(192_000), '3分12秒');
  assert.equal(formatFlipDuration(3_720_000), '1时2分');
  assert.equal(formatMediaDuration(75), '1分15秒');

  const late2350 = new Date(2026, 10, 10, 23, 50, 0).getTime();
  const early0315 = new Date(2026, 10, 11, 3, 15, 0).getTime();
  const noon1400 = new Date(2026, 10, 11, 14, 0, 0).getTime();
  assert.ok(nightOffsetMinutes(early0315) > nightOffsetMinutes(late2350));
  assert.equal(timeSlotIndex(early0315), 4);
  assert.equal(timeSlotIndex(noon1400), 2);
}

// 4. 综合纪录、文字构成、中位耗时、24h回复率、性价比与连续天数
{
  // 2026-10-01 (周四), 2026-11-02 (周一), 2026-11-05 (周四), 2026-11-06 (周五), 2026-11-07 (周六), 2026-11-07 (周六)
  const d1 = new Date(2026, 9, 1, 23, 30, 0).getTime();
  const d2 = new Date(2026, 10, 2, 1, 20, 0).getTime();
  const d3 = new Date(2026, 10, 5, 2, 10, 0).getTime();
  const d4 = new Date(2026, 10, 6, 14, 0, 0).getTime();
  const d5 = new Date(2026, 10, 7, 19, 0, 0).getTime();
  const d6 = new Date(2026, 10, 7, 20, 0, 0).getTime();
  const nearDeadlineMs = computeFlipDeadlineMs(d2) - d2 - 45 * 60000;

  const items = [
    {
      memberName: '成员A',
      qtimeMs: d1,
      answerTimeMs: d1 + 180_000, // 3分 最快
      status: 2,
      cost: 10,
      answerType: 2,
      privacyType: 2,
      questionText:
        '第一条语音提问内容，写得稍微长一点用来测试平均字数和最长提问统计是否准确！[微笑]',
      answerText: '',
      mediaDurationSec: 28,
    },
    {
      memberName: '成员A',
      qtimeMs: d2,
      answerTimeMs: d2 + nearDeadlineMs, // 压哨 > 24h
      status: 2,
      cost: 12,
      answerType: 2,
      privacyType: 2,
      questionText: '深夜好',
      answerText: '',
      mediaDurationSec: 42,
    },
    {
      memberName: '成员A',
      qtimeMs: d3,
      answerTimeMs: d3 + 3_600_000, // 1小时
      status: 2,
      cost: 15,
      answerType: 2,
      privacyType: 2,
      questionText: '继续测试语音翻牌',
      answerText: '',
      mediaDurationSec: 15,
    },
    {
      memberName: '成员A',
      qtimeMs: d4,
      answerTimeMs: d4 + 7_200_000, // 2小时
      status: 2,
      cost: 8,
      answerType: 1,
      privacyType: 1,
      questionText: '午后提问',
      answerText: '这是一段稍微长一点的文字回复，用来验证最长文字回复纪录与字数统计！🥰',
      mediaDurationSec: 0,
    },
    {
      memberName: '成员A',
      qtimeMs: d5,
      answerTimeMs: d5 + 1_200_000, // 20分
      status: 2,
      cost: 20,
      answerType: 1,
      privacyType: 1,
      questionText: '晚上提问',
      answerText: '晚好[爱心]',
      mediaDurationSec: 0,
    },
    {
      memberName: '成员B',
      qtimeMs: d6,
      answerTimeMs: 0,
      status: 1, // 等待中
      cost: 5,
      answerType: 1,
      privacyType: 3,
      questionText: '等待中的提问',
      answerText: '',
      mediaDurationSec: 0,
    },
  ];

  const stats = computeFlipFunStats(items);
  assert.equal(stats.totalCount, 6);
  assert.equal(stats.totalCost, 70);
  assert.equal(stats.avgCost, 11.7);
  assert.equal(stats.answeredCount, 5);
  assert.equal(stats.pendingCount, 1);
  assert.equal(stats.refundedCount, 0);
  assert.equal(stats.successRatePct, 100);
  assert.equal(stats.privacy.public, 2);
  assert.equal(stats.privacy.private, 3);
  assert.equal(stats.privacy.anonymous, 1);
  assert.equal(stats.totalAudioSeconds, 85);

  // 中位耗时（sorted: 180s, 1200s, 3600s, 7200s, nearDeadline -> median = 3600s）
  assert.equal(stats.medianReplyMs, 3_600_000);
  // 24h 内回复：5 条里 4 条在 24h 内 -> 80%
  assert.equal(stats.within24hRatePct, 80);

  // 文字统计应准确排除标点与表情
  assert.equal(stats.answerText.count, 2);
  assert.equal(stats.answerText.totalEmojis, 2); // 🥰 + [爱心]
  assert.equal(stats.answerText.totalPunctuation, 2); // ， + ！
  assert.equal(stats.questionText.totalEmojis, 1); // [微笑]

  // 性价比密度
  assert.ok(stats.charsPer100Cost > 100);
  // 语音 (28+42+15)/(10+12+15) * 100 = 85/37 * 100 = 230
  assert.equal(stats.audioSecPer100Cost, 230);

  assert.equal(stats.records.fastestReply.ms, 180_000);
  assert.equal(stats.records.slowestReply.ms, nearDeadlineMs);
  assert.equal(stats.records.slowestReply.nearDeadlineRemainingMs, 45 * 60000);
  assert.equal(stats.records.latestNightQuestion.clock, '02:10');
  assert.equal(stats.records.longestVoiceAnswer.seconds, 42);
  assert.equal(stats.records.longestQuestion.emojis, 1);
  assert.equal(stats.records.longestTextAnswer.emojis, 1);
  assert.equal(stats.records.highestCostFlip.cost, 20);
  assert.equal(stats.records.busiestDay.date, '2026-11-07');
  assert.equal(stats.records.busiestDay.count, 2);
  assert.equal(stats.records.busiestDay.cost, 25);
  assert.deepEqual(
    { ...stats.records.longestStreak },
    {
      days: 3,
      startDate: '2026-11-05',
      endDate: '2026-11-07',
    },
  );

  // 活跃天数/月数与周内分布
  assert.equal(stats.activeDays, 5);
  assert.equal(stats.activeMonths, 2);
  assert.equal(stats.weekendPct, 33);
  assert.equal(stats.weekdayPct, 67);
  assert.equal(stats.weekdays.length, 7);
  assert.equal(stats.weekdays[0].labelKey, '周一');

  // 特点徽章最多 4 条
  assert.equal(stats.traits.length, 4);
  assert.equal(stats.traits[0].id, 'single_focus');
  assert.equal(stats.traits[1].id, 'voice_pref');

  // 时段统计
  assert.equal(stats.timeSlots[4].questionCount, 3);
  assert.equal(stats.timeSlots[3].questionCount, 2);

  // 近 6 个月趋势：2026-11 应为峰值 5 条
  assert.equal(stats.monthlyTrend.length, 6);
  assert.equal(stats.peakMonth.ym, '2026-11');
  assert.equal(stats.peakMonth.count, 5);
}

// 5. 退单率与单推羁绊均值对比
{
  const q1 = new Date(2026, 9, 10, 12, 0, 0).getTime(); // 周六
  const q2 = new Date(2026, 10, 22, 12, 0, 0).getTime(); // 周日
  const q3 = new Date(2026, 10, 28, 12, 0, 0).getTime(); // 周六
  const q4 = new Date(2026, 10, 29, 12, 0, 0).getTime(); // 周日
  const bondStats = computeFlipFunStats(
    [
      {
        memberName: '推Member',
        qtimeMs: q1,
        answerTimeMs: q1 + 600_000,
        status: 2,
        cost: 10,
        answerType: 1,
        privacyType: 1,
        questionText: '测试',
        answerText: '收到',
        mediaDurationSec: 0,
      },
      {
        memberName: '推Member',
        qtimeMs: q2,
        answerTimeMs: 0,
        status: 3,
        cost: 10,
        answerType: 1,
        privacyType: 1,
        questionText: '退单测试',
        answerText: '',
        mediaDurationSec: 0,
      },
      {
        memberName: '推Member',
        qtimeMs: q3,
        answerTimeMs: q3 + 600_000,
        status: 2,
        cost: 10,
        answerType: 1,
        privacyType: 1,
        questionText: '周末测试一',
        answerText: '回复',
        mediaDurationSec: 0,
      },
      {
        memberName: '推Member',
        qtimeMs: q4,
        answerTimeMs: q4 + 600_000,
        status: 2,
        cost: 10,
        answerType: 1,
        privacyType: 1,
        questionText: '周末测试二',
        answerText: '回复',
        mediaDurationSec: 0,
      },
    ],
    {
      nowMs: new Date(2026, 10, 30, 12, 0, 0).getTime(),
      globalAvgReplyMs: 1_800_000,
      scopedMemberName: '推Member',
    },
  );
  assert.equal(bondStats.refundedCount, 1);
  assert.equal(bondStats.refundedCost, 10);
  assert.equal(bondStats.successRatePct, 75);
  assert.equal(bondStats.weekendPct, 100);
  assert.ok(bondStats.traits.some((tr) => tr.id === 'weekend_focus'));
  assert.ok(bondStats.memberBond);
  assert.equal(bondStats.memberBond.firstFlipMs, q1);
  assert.equal(bondStats.memberBond.deltaVsGlobalMs, -1_200_000);
}

// 6. 类型统计与筛选视图口径一致
{
  const memberScoped = [{ answerType: 1 }, { answerType: 1 }, { answerType: 2 }, { answerType: 3 }];
  const filteredByText = memberScoped.filter((x) => x.answerType === 1);
  const availableCounts = countFlipAnswerTypes(memberScoped);
  const overviewCounts = countFlipAnswerTypes(filteredByText);
  assert.deepEqual({ ...availableCounts }, { text: 2, audio: 1, video: 1, total: 4 });
  assert.deepEqual({ ...overviewCounts }, { text: 2, audio: 0, video: 0, total: 2 });
  assert.equal(overviewCounts.total, filteredByText.length);
}

console.log('翻牌趣味统计分析测试通过');
