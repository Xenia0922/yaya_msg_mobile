/**
 * 翻牌趣味统计与档案纯计算引擎（纯本地实时计算）
 */

import { computeFlipDeadlineMs } from './flipDeadline';

export interface FlipStatInput {
  memberName: string;
  qtimeMs: number;
  answerTimeMs: number;
  status: number; // 1 等待回复, 2 已翻牌, 3 已退款, 5 翻牌中
  cost: number;
  answerType: number; // 1 文字, 2 语音, 3 视频
  privacyType: number; // 1 公开, 2 私密, 3 匿名
  questionText: string;
  answerText: string;
  mediaDurationSec: number;
}

export interface FlipTextStats {
  chars: number;
  punctuation: number;
  emojis: number;
  visualTotal: number;
  rawLength: number;
}

export interface FlipTextBreakdown {
  count: number;
  totalChars: number;
  totalPunctuation: number;
  totalEmojis: number;
  avgChars: number;
}

export interface FlipTrait {
  id: string;
  icon: string;
  labelKey: string;
  detailKey: string;
  detailParams?: Record<string, string | number>;
}

export interface FlipTimeSlot {
  key: 'dawn' | 'morning' | 'afternoon' | 'evening' | 'night';
  labelKey: string;
  range: string;
  questionCount: number;
  answerCount: number;
}

export interface FlipWeekdayStat {
  dayIndex: number; // 1..6, 0 (Mon..Sun)
  labelKey: string;
  count: number;
  isPeak: boolean;
}

export interface FlipMonthTrend {
  ym: string;
  monthNum: number;
  count: number;
  cost: number;
  isPeak: boolean;
}

export interface FlipMemberBond {
  memberName: string;
  firstFlipMs: number;
  spanDays: number;
  avgReplyMs: number;
  deltaVsGlobalMs: number | null;
}

export interface FlipTextRecord {
  chars: number;
  punctuation: number;
  emojis: number;
  memberName: string;
}

export interface FlipFunStats {
  totalCount: number;
  totalCost: number;
  avgCost: number;
  answeredCount: number;
  pendingCount: number;
  refundedCount: number;
  refundedCost: number;
  settledCount: number;
  successRatePct: number | null;
  privacy: { public: number; private: number; anonymous: number };
  avgReplyMs: number;
  medianReplyMs: number;
  within24hRatePct: number | null;
  totalQuestionChars: number;
  avgQuestionChars: number;
  questionText: FlipTextBreakdown;
  answerText: FlipTextBreakdown;
  charsPer100Cost: number | null;
  audioSecPer100Cost: number | null;
  totalAudioSeconds: number;
  totalVideoSeconds: number;
  activeDays: number;
  activeMonths: number;
  weekdayPct: number;
  weekendPct: number;
  weekdays: FlipWeekdayStat[];
  records: {
    fastestReply: { ms: number; memberName: string; qtimeMs: number } | null;
    slowestReply: {
      ms: number;
      memberName: string;
      qtimeMs: number;
      nearDeadlineRemainingMs: number | null;
    } | null;
    latestNightQuestion: { timestampMs: number; memberName: string; clock: string } | null;
    latestNightAnswer: { timestampMs: number; memberName: string; clock: string } | null;
    longestQuestion: FlipTextRecord | null;
    longestTextAnswer: FlipTextRecord | null;
    longestVoiceAnswer: { seconds: number; memberName: string } | null;
    highestCostFlip: { cost: number; memberName: string; qtimeMs: number } | null;
    busiestDay: { date: string; count: number; cost: number } | null;
    longestStreak: { days: number; startDate: string; endDate: string } | null;
  };
  traits: FlipTrait[];
  timeSlots: FlipTimeSlot[];
  monthlyTrend: FlipMonthTrend[];
  peakMonth: { ym: string; count: number; cost: number } | null;
  memberBond: FlipMemberBond | null;
}

const NEAR_DEADLINE_WINDOW_MS = 24 * 3600000;

const POCKET_BRACKET_EMOJIS = new Set([
  '[呲牙]',
  '[调皮]',
  '[流汗]',
  '[偷笑]',
  '[再见]',
  '[敲打]',
  '[擦汗]',
  '[猪头]',
  '[玫瑰]',
  '[流泪]',
  '[大哭]',
  '[嘘]',
  '[酷]',
  '[抓狂]',
  '[委屈]',
  '[便便]',
  '[炸弹]',
  '[菜刀]',
  '[可爱]',
  '[色]',
  '[害羞]',
  '[得意]',
  '[吐]',
  '[微笑]',
  '[发怒]',
  '[尴尬]',
  '[惊恐]',
  '[冷汗]',
  '[爱心]',
  '[示爱]',
  '[白眼]',
  '[傲慢]',
  '[难过]',
  '[惊讶]',
  '[疑问]',
  '[睡]',
  '[亲亲]',
  '[憨笑]',
  '[爱情]',
  '[衰]',
  '[撇嘴]',
  '[阴险]',
  '[奋斗]',
  '[发呆]',
  '[右哼哼]',
  '[拥抱]',
  '[坏笑]',
  '[飞吻]',
  '[鄙视]',
  '[晕]',
  '[大兵]',
  '[可怜]',
  '[强]',
  '[弱]',
  '[握手]',
  '[胜利]',
  '[抱拳]',
  '[凋谢]',
  '[饭]',
  '[蛋糕]',
  '[西瓜]',
  '[啤酒]',
  '[飘虫]',
  '[勾引]',
  '[OK]',
  '[爱你]',
  '[咖啡]',
  '[钱]',
  '[月亮]',
  '[美女]',
  '[刀]',
  '[发抖]',
  '[差劲]',
  '[拳头]',
  '[心碎]',
  '[太阳]',
  '[礼物]',
  '[足球]',
  '[骷髅]',
  '[挥手]',
  '[闪电]',
  '[饥饿]',
  '[困]',
  '[咒骂]',
  '[折磨]',
  '[抠鼻]',
  '[鼓掌]',
  '[糗大了]',
  '[左哼哼]',
  '[哈欠]',
  '[快哭了]',
  '[吓]',
  '[篮球]',
  '[乒乓球]',
  '[NO]',
  '[跳跳]',
  '[怄火]',
  '[转圈]',
  '[磕头]',
  '[回头]',
  '[跳绳]',
  '[激动]',
  '[街舞]',
  '[献吻]',
  '[左太极]',
  '[右太极]',
  '[闭嘴]',
  '[生病]',
  '[愉快]',
  '[悠闲]',
  '[大笑]',
  '[乒乓]',
  '[嘴唇]',
  '[瓢虫]',
  '[表情]',
  '[doge]',
  '[比心]',
  '[捂脸]',
  '[笑哭]',
  '[泪奔]',
  '[吃瓜]',
  '[星星眼]',
  '[打call]',
  '[破防]',
  '[贴贴]',
  '[点赞]',
  '[666]',
  '[赞]',
  '[哈哈]',
  '[开心]',
  '[生气]',
  '[哭]',
  '[害羞羞]',
  '[抱抱]',
  '[拜拜]',
  '[加油]',
  '[晚安]',
  '[早安]',
  '[鼓掌掌]',
  '[花花]',
  '[鲜花]',
  '[小花]',
  '[玫瑰花]',
  '[心]',
  '[红心]',
  '[黄脸]',
]);

const POCKET_BRACKET_EMOJIS_LOWER = new Set(
  Array.from(POCKET_BRACKET_EMOJIS, (token) => token.toLowerCase()),
);

const BMP_EMOJI_SET = new Set([
  0x203c, 0x2049, 0x2122, 0x2139, 0x2194, 0x2195, 0x2196, 0x2197, 0x2198, 0x2199, 0x21a9, 0x21aa,
  0x231a, 0x231b, 0x2328, 0x23cf, 0x24c2, 0x25aa, 0x25ab, 0x25b6, 0x25c0, 0x25fb, 0x25fc, 0x25fd,
  0x25fe, 0x2934, 0x2935, 0x2b05, 0x2b06, 0x2b07, 0x2b1b, 0x2b1c, 0x2b50, 0x2b55, 0x3030, 0x303d,
  0x3297, 0x3299,
]);

function isRegionalIndicator(cp: number): boolean {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff;
}

function isTextCharCodePoint(cp: number): boolean {
  // ASCII digits & letters
  if ((cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
    return true;
  }
  // Fullwidth digits & letters
  if (
    (cp >= 0xff10 && cp <= 0xff19) ||
    (cp >= 0xff21 && cp <= 0xff3a) ||
    (cp >= 0xff41 && cp <= 0xff5a)
  ) {
    return true;
  }
  // CJK Unified Ideographs + Ext A/B-F + Compatibility + iteration/zero marks
  if (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2ebef) ||
    cp === 0x3005 ||
    cp === 0x3006 ||
    cp === 0x3007
  ) {
    return true;
  }
  // Japanese Kana & prolonged sound mark
  if (
    (cp >= 0x3041 && cp <= 0x3096) ||
    (cp >= 0x30a1 && cp <= 0x30fa) ||
    (cp >= 0x30fc && cp <= 0x30fe) ||
    (cp >= 0x31f0 && cp <= 0x31ff) ||
    (cp >= 0xff66 && cp <= 0xff9f)
  ) {
    return true;
  }
  // Korean Hangul
  if (
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x3130 && cp <= 0x318f)
  ) {
    return true;
  }
  // Latin Extended, Greek, Cyrillic (excluding multiplication/division symbols)
  if (
    (cp >= 0x00c0 && cp <= 0x024f && cp !== 0x00d7 && cp !== 0x00f7) ||
    (cp >= 0x0370 && cp <= 0x04ff)
  ) {
    return true;
  }
  return false;
}

function isEmojiClusterContinuation(cp: number): boolean {
  return (
    cp === 0xfe0e ||
    cp === 0xfe0f ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    (cp >= 0xe0020 && cp <= 0xe007f)
  );
}

function isEmojiStart(cp: number, nextCp: number): boolean {
  if (
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x1f170 && cp <= 0x1f2ff) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x23e9 && cp <= 0x23fa) ||
    BMP_EMOJI_SET.has(cp)
  ) {
    return true;
  }
  if (nextCp === 0xfe0f && !isTextCharCodePoint(cp)) {
    return true;
  }
  return false;
}

function isSkippableCodePoint(cp: number): boolean {
  return (
    cp <= 0x20 ||
    (cp >= 0x7f && cp <= 0x9f) ||
    cp === 0x00a0 ||
    cp === 0x00ad ||
    (cp >= 0x2000 && cp <= 0x200f) ||
    (cp >= 0x2028 && cp <= 0x202f) ||
    cp === 0x205f ||
    cp === 0x2060 ||
    cp === 0x3000 ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    cp === 0xfeff
  );
}

/**
 * 将翻牌文本准确拆分为：有效正文字符、标点符号与表情数量（支持复合 Emoji 簇与口袋48方括号表情）。
 */
export function countFlipTextStats(raw: string): FlipTextStats {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return { chars: 0, punctuation: 0, emojis: 0, visualTotal: 0, rawLength: 0 };
  }

  let emojis = 0;
  const rest = trimmed.replace(/\[[^\]\s]{1,8}\]/g, (token) => {
    if (POCKET_BRACKET_EMOJIS_LOWER.has(token.toLowerCase())) {
      emojis += 1;
      return ' ';
    }
    return token;
  });

  const cps: number[] = [];
  for (let i = 0; i < rest.length;) {
    const cp = rest.codePointAt(i) || 0;
    cps.push(cp);
    i += cp > 0xffff ? 2 : 1;
  }

  let chars = 0;
  let punctuation = 0;

  for (let i = 0; i < cps.length;) {
    const cp = cps[i];
    const nextCp = i + 1 < cps.length ? cps[i + 1] : 0;

    // Keycap emoji: [0-9#*] + optional FE0F + 20E3
    if (cp === 0x23 || cp === 0x2a || (cp >= 0x30 && cp <= 0x39)) {
      if (nextCp === 0x20e3) {
        emojis += 1;
        i += 2;
        continue;
      }
      if (nextCp === 0xfe0f && i + 2 < cps.length && cps[i + 2] === 0x20e3) {
        emojis += 1;
        i += 3;
        continue;
      }
    }

    // Regional indicator flag pair
    if (isRegionalIndicator(cp) && isRegionalIndicator(nextCp)) {
      emojis += 1;
      i += 2;
      continue;
    }

    // Standard emoji / ZWJ cluster
    if (isEmojiStart(cp, nextCp)) {
      emojis += 1;
      i += 1;
      while (i < cps.length) {
        const cur = cps[i];
        if (isEmojiClusterContinuation(cur)) {
          i += 1;
          continue;
        }
        if (cur === 0x200d && i + 1 < cps.length) {
          i += 2;
          continue;
        }
        break;
      }
      continue;
    }

    if (isSkippableCodePoint(cp)) {
      i += 1;
      continue;
    }

    if (isTextCharCodePoint(cp)) {
      chars += 1;
    } else {
      punctuation += 1;
    }
    i += 1;
  }

  return {
    chars,
    punctuation,
    emojis,
    visualTotal: chars + punctuation + emojis,
    rawLength: trimmed.length,
  };
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function parseYmdDayNumber(ymd: string): number {
  const parts = ymd.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return -1;
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86400000);
}

export function formatFlipDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0秒';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}秒`;
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (days > 0) return `${days}天${hours}时`;
  if (hours > 0) return `${hours}时${minutes}分`;
  return seconds > 0 ? `${minutes}分${seconds}秒` : `${minutes}分`;
}

export function formatMediaDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0秒';
  const s = Math.floor(seconds);
  if (s < 60) return `${s}秒`;
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hours > 0) return `${hours}时${mins}分`;
  return rem > 0 ? `${mins}分${rem}秒` : `${mins}分`;
}

export function formatClockHm(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--';
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatShortDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '----';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * 以本地 05:00 为一天起点，使 03:40 晚于 23:50。
 */
export function nightOffsetMinutes(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return -1;
  const d = new Date(ms);
  const h = d.getHours();
  const m = d.getMinutes();
  return ((h - 5 + 24) % 24) * 60 + m;
}

export function timeSlotIndex(ms: number): 0 | 1 | 2 | 3 | 4 {
  const d = new Date(ms);
  const h = d.getHours();
  if (h >= 5 && h < 9) return 0;
  if (h >= 9 && h < 12) return 1;
  if (h >= 12 && h < 18) return 2;
  if (h >= 18 && h < 23) return 3;
  return 4;
}

function isBetterTextRecord(candidate: FlipTextStats, current: FlipTextRecord | null): boolean {
  if (candidate.visualTotal <= 0) return false;
  if (!current) return true;
  if (candidate.chars !== current.chars) return candidate.chars > current.chars;
  const curTotal = current.chars + current.punctuation + current.emojis;
  return candidate.visualTotal > curTotal;
}

export function computeFlipFunStats(
  items: FlipStatInput[],
  options?: { nowMs?: number; globalAvgReplyMs?: number; scopedMemberName?: string },
): FlipFunStats {
  const nowMs = options?.nowMs ?? Date.now();
  const scopedMemberName = String(options?.scopedMemberName || '').trim();

  const timeSlots: FlipTimeSlot[] = [
    { key: 'dawn', labelKey: '清晨', range: '05-09', questionCount: 0, answerCount: 0 },
    { key: 'morning', labelKey: '上午', range: '09-12', questionCount: 0, answerCount: 0 },
    { key: 'afternoon', labelKey: '下午', range: '12-18', questionCount: 0, answerCount: 0 },
    { key: 'evening', labelKey: '晚间', range: '18-23', questionCount: 0, answerCount: 0 },
    { key: 'night', labelKey: '深夜', range: '23-05', questionCount: 0, answerCount: 0 },
  ];

  const dayOfWeekCounts = [0, 0, 0, 0, 0, 0, 0];

  let totalCost = 0;
  let answeredCount = 0;
  let pendingCount = 0;
  let refundedCount = 0;
  let refundedCost = 0;
  const privacy = { public: 0, private: 0, anonymous: 0 };

  const replyDurations: number[] = [];
  let replyDurSum = 0;
  let within24hCount = 0;

  let qCountWithText = 0;
  let qCharsSum = 0;
  let qPunctSum = 0;
  let qEmojiSum = 0;

  let aCountWithText = 0;
  let aCharsSum = 0;
  let aPunctSum = 0;
  let aEmojiSum = 0;

  let answeredTextCharsForRate = 0;
  let answeredTextCostForRate = 0;
  let answeredAudioSecForRate = 0;
  let answeredAudioCostForRate = 0;

  let totalAudioSeconds = 0;
  let totalVideoSeconds = 0;
  let audioCount = 0;
  let videoCount = 0;

  let fastestReply: { ms: number; memberName: string; qtimeMs: number } | null = null;
  let slowestReply: {
    ms: number;
    memberName: string;
    qtimeMs: number;
    nearDeadlineRemainingMs: number | null;
  } | null = null;
  let latestNightQuestion: {
    timestampMs: number;
    memberName: string;
    clock: string;
    score: number;
  } | null = null;
  let latestNightAnswer: {
    timestampMs: number;
    memberName: string;
    clock: string;
    score: number;
  } | null = null;
  let longestQuestion: FlipTextRecord | null = null;
  let longestTextAnswer: FlipTextRecord | null = null;
  let longestVoiceAnswer: { seconds: number; memberName: string } | null = null;
  let highestCostFlip: { cost: number; memberName: string; qtimeMs: number } | null = null;

  const memberCountMap = new Map<string, number>();
  const monthMap = new Map<string, { count: number; cost: number }>();
  const dayMap = new Map<string, { count: number; cost: number }>();
  let latestMs = 0;
  let earliestMs = Infinity;
  let qtimeValidCount = 0;
  let weekendCount = 0;

  for (const item of items) {
    const cost = Math.max(0, Number(item.cost) || 0);
    totalCost += cost;
    memberCountMap.set(item.memberName, (memberCountMap.get(item.memberName) || 0) + 1);

    if (cost > 0 && (!highestCostFlip || cost > highestCostFlip.cost)) {
      highestCostFlip = { cost, memberName: item.memberName, qtimeMs: item.qtimeMs };
    }

    if (item.answerType === 2) audioCount += 1;
    else if (item.answerType === 3) videoCount += 1;

    if (item.privacyType === 2) privacy.private += 1;
    else if (item.privacyType === 3) privacy.anonymous += 1;
    else privacy.public += 1;

    const qStats = countFlipTextStats(item.questionText);
    if (qStats.visualTotal > 0) {
      qCountWithText += 1;
      qCharsSum += qStats.chars;
      qPunctSum += qStats.punctuation;
      qEmojiSum += qStats.emojis;
      if (isBetterTextRecord(qStats, longestQuestion)) {
        longestQuestion = {
          chars: qStats.chars,
          punctuation: qStats.punctuation,
          emojis: qStats.emojis,
          memberName: item.memberName,
        };
      }
    }

    if (item.qtimeMs > 0) {
      if (item.qtimeMs > latestMs) latestMs = item.qtimeMs;
      if (item.qtimeMs < earliestMs) earliestMs = item.qtimeMs;

      timeSlots[timeSlotIndex(item.qtimeMs)].questionCount += 1;

      const d = new Date(item.qtimeMs);
      const dow = d.getDay();
      dayOfWeekCounts[dow] += 1;
      qtimeValidCount += 1;
      if (dow === 0 || dow === 6) weekendCount += 1;

      const ym = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
      const prevM = monthMap.get(ym) || { count: 0, cost: 0 };
      prevM.count += 1;
      prevM.cost += cost;
      monthMap.set(ym, prevM);

      const ymd = `${ym}-${pad2(d.getDate())}`;
      const prevD = dayMap.get(ymd) || { count: 0, cost: 0 };
      prevD.count += 1;
      prevD.cost += cost;
      dayMap.set(ymd, prevD);

      const qNightScore = nightOffsetMinutes(item.qtimeMs);
      if (qNightScore >= 17 * 60) {
        if (!latestNightQuestion || qNightScore > latestNightQuestion.score) {
          latestNightQuestion = {
            timestampMs: item.qtimeMs,
            memberName: item.memberName,
            clock: formatClockHm(item.qtimeMs),
            score: qNightScore,
          };
        }
      }
    }

    if (item.status === 2) {
      answeredCount += 1;
      if (item.answerType === 2 && item.mediaDurationSec > 0) {
        totalAudioSeconds += item.mediaDurationSec;
        if (cost > 0) {
          answeredAudioSecForRate += item.mediaDurationSec;
          answeredAudioCostForRate += cost;
        }
        if (!longestVoiceAnswer || item.mediaDurationSec > longestVoiceAnswer.seconds) {
          longestVoiceAnswer = { seconds: item.mediaDurationSec, memberName: item.memberName };
        }
      } else if (item.answerType === 3 && item.mediaDurationSec > 0) {
        totalVideoSeconds += item.mediaDurationSec;
      }

      if (item.answerType === 1) {
        const aStats = countFlipTextStats(item.answerText);
        if (aStats.visualTotal > 0) {
          aCountWithText += 1;
          aCharsSum += aStats.chars;
          aPunctSum += aStats.punctuation;
          aEmojiSum += aStats.emojis;
          if (cost > 0 && aStats.chars > 0) {
            answeredTextCharsForRate += aStats.chars;
            answeredTextCostForRate += cost;
          }
          if (isBetterTextRecord(aStats, longestTextAnswer)) {
            longestTextAnswer = {
              chars: aStats.chars,
              punctuation: aStats.punctuation,
              emojis: aStats.emojis,
              memberName: item.memberName,
            };
          }
        }
      }

      if (item.answerTimeMs > 0) {
        timeSlots[timeSlotIndex(item.answerTimeMs)].answerCount += 1;
        const aNightScore = nightOffsetMinutes(item.answerTimeMs);
        if (aNightScore >= 17 * 60) {
          if (!latestNightAnswer || aNightScore > latestNightAnswer.score) {
            latestNightAnswer = {
              timestampMs: item.answerTimeMs,
              memberName: item.memberName,
              clock: formatClockHm(item.answerTimeMs),
              score: aNightScore,
            };
          }
        }
      }

      if (item.qtimeMs > 0 && item.answerTimeMs > item.qtimeMs) {
        const dur = item.answerTimeMs - item.qtimeMs;
        replyDurations.push(dur);
        replyDurSum += dur;
        if (dur <= 86400000) within24hCount += 1;
        if (!fastestReply || dur < fastestReply.ms) {
          fastestReply = { ms: dur, memberName: item.memberName, qtimeMs: item.qtimeMs };
        }
        if (!slowestReply || dur > slowestReply.ms) {
          const deadlineMs = computeFlipDeadlineMs(item.qtimeMs);
          const rem = deadlineMs > 0 ? deadlineMs - item.answerTimeMs : 0;
          slowestReply = {
            ms: dur,
            memberName: item.memberName,
            qtimeMs: item.qtimeMs,
            nearDeadlineRemainingMs: rem > 0 && rem <= NEAR_DEADLINE_WINDOW_MS ? rem : null,
          };
        }
      }
    } else if (item.status === 3) {
      refundedCount += 1;
      refundedCost += cost;
    } else if (item.status === 1 || item.status === 5) {
      pendingCount += 1;
    }
  }

  const totalCount = items.length;
  // 均价按全部提问（含待回复/已退款）平摊，业务口径为客单价，保持不变
  const avgCost = totalCount > 0 ? Math.round((totalCost / totalCount) * 10) / 10 : 0;
  const settledCount = answeredCount + refundedCount;
  // 成功率（按已完结记录计算）= 已翻牌 /（已翻牌 + 已退款），不含等待中；不是回复率
  const successRatePct =
    settledCount > 0 ? Math.round((answeredCount / settledCount) * 1000) / 10 : null;
  const replyDurCount = replyDurations.length;
  const avgReplyMs = replyDurCount > 0 ? Math.round(replyDurSum / replyDurCount) : 0;

  let medianReplyMs = 0;
  if (replyDurCount > 0) {
    replyDurations.sort((a, b) => a - b);
    const mid = Math.floor(replyDurCount / 2);
    medianReplyMs =
      replyDurCount % 2 === 1
        ? replyDurations[mid]
        : Math.round((replyDurations[mid - 1] + replyDurations[mid]) / 2);
  }
  const within24hRatePct =
    replyDurCount > 0 ? Math.round((within24hCount / replyDurCount) * 1000) / 10 : null;

  const avgQuestionChars = qCountWithText > 0 ? Math.round(qCharsSum / qCountWithText) : 0;
  const questionText: FlipTextBreakdown = {
    count: qCountWithText,
    totalChars: qCharsSum,
    totalPunctuation: qPunctSum,
    totalEmojis: qEmojiSum,
    avgChars: avgQuestionChars,
  };
  const answerText: FlipTextBreakdown = {
    count: aCountWithText,
    totalChars: aCharsSum,
    totalPunctuation: aPunctSum,
    totalEmojis: aEmojiSum,
    avgChars: aCountWithText > 0 ? Math.round(aCharsSum / aCountWithText) : 0,
  };

  const charsPer100Cost =
    answeredTextCostForRate > 0
      ? Math.round((answeredTextCharsForRate / answeredTextCostForRate) * 100)
      : null;
  const audioSecPer100Cost =
    answeredAudioCostForRate > 0
      ? Math.round((answeredAudioSecForRate / answeredAudioCostForRate) * 100)
      : null;

  // 周一 ~ 周日分布
  const weekdayOrder: Array<{ dayIndex: number; labelKey: string }> = [
    { dayIndex: 1, labelKey: '周一' },
    { dayIndex: 2, labelKey: '周二' },
    { dayIndex: 3, labelKey: '周三' },
    { dayIndex: 4, labelKey: '周四' },
    { dayIndex: 5, labelKey: '周五' },
    { dayIndex: 6, labelKey: '周六' },
    { dayIndex: 0, labelKey: '周日' },
  ];
  const maxWeekdayCount = Math.max(0, ...dayOfWeekCounts);
  let weekdayPeakAssigned = false;
  const weekdays: FlipWeekdayStat[] = weekdayOrder.map((w) => {
    const count = dayOfWeekCounts[w.dayIndex];
    const isPeak = maxWeekdayCount > 0 && count === maxWeekdayCount && !weekdayPeakAssigned;
    if (isPeak) weekdayPeakAssigned = true;
    return { dayIndex: w.dayIndex, labelKey: w.labelKey, count, isPeak };
  });
  const weekendPct = qtimeValidCount > 0 ? Math.round((weekendCount / qtimeValidCount) * 100) : 0;
  const weekdayPct = qtimeValidCount > 0 ? 100 - weekendPct : 0;

  // 单日最高与最长连续翻牌天数
  let busiestDay: { date: string; count: number; cost: number } | null = null;
  for (const [date, entry] of dayMap.entries()) {
    if (entry.count < 2) continue;
    if (
      !busiestDay ||
      entry.count > busiestDay.count ||
      (entry.count === busiestDay.count && entry.cost > busiestDay.cost) ||
      (entry.count === busiestDay.count && entry.cost === busiestDay.cost && date > busiestDay.date)
    ) {
      busiestDay = { date, count: entry.count, cost: entry.cost };
    }
  }

  let longestStreak: { days: number; startDate: string; endDate: string } | null = null;
  if (dayMap.size >= 2) {
    const sortedDates = Array.from(dayMap.keys()).sort();
    let runStart = sortedDates[0];
    let prevDate = sortedDates[0];
    let prevDayNum = parseYmdDayNumber(prevDate);
    let runDays = 1;
    let bestDays = 1;
    let bestStart = runStart;
    let bestEnd = prevDate;
    for (let idx = 1; idx < sortedDates.length; idx += 1) {
      const curDate = sortedDates[idx];
      const curDayNum = parseYmdDayNumber(curDate);
      if (prevDayNum >= 0 && curDayNum === prevDayNum + 1) {
        runDays += 1;
      } else {
        if (runDays > bestDays) {
          bestDays = runDays;
          bestStart = runStart;
          bestEnd = prevDate;
        }
        runStart = curDate;
        runDays = 1;
      }
      prevDate = curDate;
      prevDayNum = curDayNum;
    }
    if (runDays > bestDays) {
      bestDays = runDays;
      bestStart = runStart;
      bestEnd = prevDate;
    }
    if (bestDays >= 2) {
      longestStreak = { days: bestDays, startDate: bestStart, endDate: bestEnd };
    }
  }

  // 特点徽章（去情绪化、纯客观指标，最多 4 条）
  const traits: FlipTrait[] = [];
  if (totalCount > 0) {
    if (!scopedMemberName && memberCountMap.size > 0) {
      let maxMemberCount = 0;
      for (const cnt of memberCountMap.values()) {
        if (cnt > maxMemberCount) maxMemberCount = cnt;
      }
      const topPct = Math.round((maxMemberCount / totalCount) * 100);
      if (totalCount >= 3 && topPct >= 80) {
        traits.push({
          id: 'single_focus',
          icon: 'target',
          labelKey: '单推集中',
          detailKey: '主力成员占 {pct}%',
          detailParams: { pct: topPct },
        });
      } else if (memberCountMap.size >= 2 && topPct >= 50) {
        traits.push({
          id: 'main_focus',
          icon: 'star-outline',
          labelKey: '主力偏爱',
          detailKey: '主力成员占 {pct}%',
          detailParams: { pct: topPct },
        });
      } else if (memberCountMap.size >= 6) {
        traits.push({
          id: 'multi_member',
          icon: 'account-multiple-outline',
          labelKey: '多线分布',
          detailKey: '共翻过 {n} 位成员',
          detailParams: { n: memberCountMap.size },
        });
      }
    }

    const audioPct = Math.round((audioCount / totalCount) * 100);
    const videoPct = Math.round((videoCount / totalCount) * 100);
    if (audioCount >= 3 && audioPct >= 50) {
      traits.push({
        id: 'voice_pref',
        icon: 'microphone-outline',
        labelKey: '偏爱语音',
        detailKey: '语音翻牌占 {pct}%',
        detailParams: { pct: audioPct },
      });
    } else if (videoCount >= 2 && videoPct >= 40) {
      traits.push({
        id: 'video_pref',
        icon: 'video-outline',
        labelKey: '偏爱视频',
        detailKey: '视频翻牌占 {pct}%',
        detailParams: { pct: videoPct },
      });
    }

    const privPct = Math.round((privacy.private / totalCount) * 100);
    const anonPct = Math.round((privacy.anonymous / totalCount) * 100);
    if (totalCount >= 3 && privPct >= 50) {
      traits.push({
        id: 'private_pref',
        icon: 'lock-outline',
        labelKey: '私密居多',
        detailKey: '私密翻牌占 {pct}%',
        detailParams: { pct: privPct },
      });
    } else if (totalCount >= 3 && anonPct >= 40) {
      traits.push({
        id: 'anon_pref',
        icon: 'incognito',
        labelKey: '匿名常客',
        detailKey: '匿名翻牌占 {pct}%',
        detailParams: { pct: anonPct },
      });
    }

    // 深夜提问占比以“有效提问时间”为分母，避免无时间记录的条目拉低比例（与 weekendPct 口径一致）
    const nightPct =
      qtimeValidCount > 0 ? Math.round((timeSlots[4].questionCount / qtimeValidCount) * 100) : 0;
    if (qtimeValidCount >= 3 && nightPct >= 30) {
      traits.push({
        id: 'night_owl',
        icon: 'weather-night',
        labelKey: '夜间常客',
        detailKey: '深夜提问占 {pct}%',
        detailParams: { pct: nightPct },
      });
    }

    if (totalCount >= 4 && weekendPct >= 45) {
      traits.push({
        id: 'weekend_focus',
        icon: 'calendar-weekend-outline',
        labelKey: '周末集中',
        detailKey: '周末提问占 {pct}%',
        detailParams: { pct: weekendPct },
      });
    }

    if (totalCount >= 3 && avgQuestionChars >= 50) {
      traits.push({
        id: 'long_writer',
        icon: 'text-box-outline',
        labelKey: '长文提问',
        detailKey: '平均 {n} 字/条',
        detailParams: { n: avgQuestionChars },
      });
    }

    if (answeredCount >= 5 && refundedCount === 0) {
      traits.push({
        id: 'zero_refund',
        icon: 'check-decagram-outline',
        labelKey: '零退单纪录',
        detailKey: '已翻 {n} 条无退款',
        detailParams: { n: answeredCount },
      });
    }
  }

  // 近 6 个月趋势（以最新一条记录月份为终点）
  const monthlyTrend: FlipMonthTrend[] = [];
  let peakMonth: { ym: string; count: number; cost: number } | null = null;
  if (latestMs > 0) {
    const anchor = new Date(latestMs);
    const baseYear = anchor.getFullYear();
    const baseMonth = anchor.getMonth();
    let maxMonthCount = 0;
    const rawMonths: Array<{ ym: string; monthNum: number; count: number; cost: number }> = [];
    for (let offset = 5; offset >= 0; offset -= 1) {
      const dt = new Date(baseYear, baseMonth - offset, 1);
      const ym = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`;
      const entry = monthMap.get(ym) || { count: 0, cost: 0 };
      if (entry.count > maxMonthCount) maxMonthCount = entry.count;
      rawMonths.push({
        ym,
        monthNum: dt.getMonth() + 1,
        count: entry.count,
        cost: entry.cost,
      });
    }
    let peakAssigned = false;
    for (const row of rawMonths) {
      const isPeak = maxMonthCount > 0 && row.count === maxMonthCount && !peakAssigned;
      if (isPeak) {
        peakAssigned = true;
        peakMonth = { ym: row.ym, count: row.count, cost: row.cost };
      }
      monthlyTrend.push({ ...row, isPeak });
    }
  }

  // 单成员专属记录对比
  let memberBond: FlipMemberBond | null = null;
  if (scopedMemberName && totalCount > 0 && Number.isFinite(earliestMs)) {
    const gAvg = options?.globalAvgReplyMs || 0;
    const deltaVsGlobalMs = avgReplyMs > 0 && gAvg > 0 ? avgReplyMs - gAvg : null;
    memberBond = {
      memberName: scopedMemberName,
      firstFlipMs: earliestMs,
      spanDays: Math.max(1, Math.floor((nowMs - earliestMs) / 86400000) + 1),
      avgReplyMs,
      deltaVsGlobalMs,
    };
  }

  return {
    totalCount,
    totalCost,
    avgCost,
    answeredCount,
    pendingCount,
    refundedCount,
    refundedCost,
    settledCount,
    successRatePct,
    privacy,
    avgReplyMs,
    medianReplyMs,
    within24hRatePct,
    totalQuestionChars: qCharsSum,
    avgQuestionChars,
    questionText,
    answerText,
    charsPer100Cost,
    audioSecPer100Cost,
    totalAudioSeconds,
    totalVideoSeconds,
    activeDays: dayMap.size,
    activeMonths: monthMap.size,
    weekdayPct,
    weekendPct,
    weekdays,
    records: {
      fastestReply,
      slowestReply,
      latestNightQuestion: latestNightQuestion
        ? {
            timestampMs: latestNightQuestion.timestampMs,
            memberName: latestNightQuestion.memberName,
            clock: latestNightQuestion.clock,
          }
        : null,
      latestNightAnswer: latestNightAnswer
        ? {
            timestampMs: latestNightAnswer.timestampMs,
            memberName: latestNightAnswer.memberName,
            clock: latestNightAnswer.clock,
          }
        : null,
      longestQuestion,
      longestTextAnswer,
      longestVoiceAnswer,
      highestCostFlip,
      busiestDay,
      longestStreak,
    },
    traits: traits.slice(0, 4),
    timeSlots,
    monthlyTrend,
    peakMonth,
    memberBond,
  };
}

export interface FlipAnswerTypeCounts {
  text: number;
  audio: number;
  video: number;
  total: number;
}

export function countFlipAnswerTypes(
  items: ReadonlyArray<{ answerType?: unknown } | null | undefined>,
): FlipAnswerTypeCounts {
  let text = 0;
  let audio = 0;
  let video = 0;
  for (const item of items) {
    const at = Number(item?.answerType);
    if (at === 1) text += 1;
    else if (at === 2) audio += 1;
    else if (at === 3) video += 1;
  }
  return { text, audio, video, total: text + audio + video };
}
