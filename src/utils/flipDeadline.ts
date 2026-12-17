import { toMs } from './format';

const DAY_MS = 86400000;
const CST_OFFSET_MS = 8 * 3600 * 1000;
export const FLIP_EXPIRE_DAYS_AFTER = 7;

/**
 * 口袋48翻牌截止时间：发送翻牌 7 天后的当天 24:00（即第 8 个日历日 00:00 CST / UTC+8）。
 * 例如 11月1日任意时间发送 → 11月8日 24:00:00（11月9日 00:00:00 UTC+8）过期退回。
 */
export function computeFlipDeadlineMs(timestamp: number | string): number {
  const start = toMs(timestamp);
  if (!start) return 0;
  const cstDayIndex = Math.floor((start + CST_OFFSET_MS) / DAY_MS);
  return (cstDayIndex + FLIP_EXPIRE_DAYS_AFTER + 1) * DAY_MS - CST_OFFSET_MS;
}
