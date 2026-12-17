import { computeFlipDeadlineMs } from '../utils/flipDeadline';
import { ensureNotificationPermission } from '../utils/notifications';
import { cancelAllLocalReminders, scheduleLocalReminder } from '../native/LocalReminder';

export interface FlipReminderItem {
  questionId?: string;
  id?: string;
  memberName?: string;
  name?: string;
  status?: number | string;
  qtime?: number | string;
  createTime?: number | string;
  timestamp?: number | string;
  answerTime?: number | string;
}

export interface PlannedFlipReminder {
  id: string;
  triggerAtMs: number;
  deadlineMs: number;
  memberName: string;
  title: string;
  body: string;
  tag: '24h' | '3h';
}

const HOUR_MS = 3600 * 1000;
const MIN_LEAD_MS = 60 * 1000;
const MAX_ALARMS = 20;

export function planFlipDeadlineReminders(
  flips: ReadonlyArray<FlipReminderItem> | null | undefined,
  nowMs = Date.now(),
): PlannedFlipReminder[] {
  if (!flips || flips.length === 0) return [];
  const planned: PlannedFlipReminder[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < flips.length; i += 1) {
    const item = flips[i];
    if (!item) continue;
    if (Number(item.status) !== 1) continue;
    if (Number(item.answerTime) > 0) continue;

    const ts = item.timestamp ?? item.qtime ?? item.createTime ?? 0;
    const deadlineMs = computeFlipDeadlineMs(ts);
    if (!deadlineMs || deadlineMs <= nowMs) continue;

    const qid = String(item.questionId || item.id || `${ts}_${i}`).trim();
    const memberName = String(item.memberName || item.name || '成员').trim() || '成员';

    const points: Array<{ tag: '24h' | '3h'; offsetMs: number; body: string }> = [
      {
        tag: '24h',
        offsetMs: 24 * HOUR_MS,
        body: `向 ${memberName} 的翻牌将于 24 小时内到期退回`,
      },
      {
        tag: '3h',
        offsetMs: 3 * HOUR_MS,
        body: `向 ${memberName} 的翻牌还有 3 小时即将到期`,
      },
    ];

    for (const pt of points) {
      const triggerAtMs = deadlineMs - pt.offsetMs;
      if (triggerAtMs <= nowMs + MIN_LEAD_MS) continue;
      const alarmId = `flip_${qid}_${pt.tag}`;
      if (seenIds.has(alarmId)) continue;
      seenIds.add(alarmId);
      planned.push({
        id: alarmId,
        triggerAtMs,
        deadlineMs,
        memberName,
        title: '翻牌即将到期提醒',
        body: pt.body,
        tag: pt.tag,
      });
    }
  }

  planned.sort((a, b) => a.triggerAtMs - b.triggerAtMs);
  return planned.slice(0, MAX_ALARMS);
}

export async function syncFlipDeadlineReminders(
  flips: ReadonlyArray<FlipReminderItem>,
  enabled: boolean,
): Promise<number> {
  try {
    await cancelAllLocalReminders();
  } catch {}
  if (!enabled) return 0;

  const list = planFlipDeadlineReminders(flips, Date.now());
  if (!list.length) return 0;

  const permitted = await ensureNotificationPermission().catch(() => false);
  if (!permitted) return 0;

  let scheduled = 0;
  for (const item of list) {
    try {
      const ok = await scheduleLocalReminder(item.id, item.triggerAtMs, item.title, item.body);
      if (ok) scheduled += 1;
    } catch {}
  }
  return scheduled;
}
