export interface ExpRuleItem {
  id: string;
  title: string;
  reward: string;
}

export interface ExpState {
  level: number;
  exp: number;
  currentLevelFloor: number;
  nextLevelTarget: number;
  remainingExp: number;
  progressPercent: number;
  isMaxLevel: boolean;
  rules: ExpRuleItem[];
}

export interface ExpLogEntry {
  id: string;
  sourceName: string;
  addExp: number;
  addMoney: number;
  timeText: string;
}

export interface MoneyBalanceState {
  total: number;
  pay: number;
  free: number;
}

export interface LedgerEntry {
  id: string;
  title: string;
  tag?: string;
  delta: number;
  deltaText: string;
  timeText: string;
}

export interface BadgeEntry {
  id: string;
  category: 'level' | 'achievement';
  name: string;
  description: string;
  condition: string;
  imageUrl: string;
  unlocked: boolean;
  isShown: boolean;
  unlockedAtText: string;
}

export interface BadgeWallState {
  levelBadges: BadgeEntry[];
  achievementBadges: BadgeEntry[];
  allBadges: BadgeEntry[];
  levelBadgeShow: string;
  achievementBadgeShow: string;
  unlockedCount: number;
  totalCount: number;
}

export interface PrivacyEntry {
  type: string;
  name: string;
  value: boolean;
}

export function resolveAccountAssetUrl(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return `https:${s}`;
  return `https://source.48.cn${s.startsWith('/') ? '' : '/'}${s}`;
}

export function formatAccountDateTime(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) {
    const ms = n > 1e11 ? n : n > 1e9 ? n * 1000 : 0;
    if (ms > 0) {
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) {
        const yy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mi = String(d.getMinutes()).padStart(2, '0');
        const nowYear = new Date().getFullYear();
        return yy === nowYear ? `${mm}-${dd} ${hh}:${mi}` : `${yy}-${mm}-${dd} ${hh}:${mi}`;
      }
    }
  }
  return String(raw).trim();
}

function normalizeCursor(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s || s === '0' || s === '-1') return null;
  return s;
}

export function parseExpPayload(res: any): ExpState {
  const root = res?.content ?? res?.data ?? {};
  const level = Math.max(0, Math.floor(Number(root?.level ?? 0) || 0));
  const exp = Math.max(0, Number(root?.exp ?? 0) || 0);
  const levels: number[] = Array.isArray(root?.levelExpInfo)
    ? root.levelExpInfo.map((x: any) => Number(x) || 0).filter((n: number) => n > 0)
    : [];

  let floor = 0;
  let target = 0;
  let isMaxLevel = false;

  if (levels.length > 0) {
    const idx = Math.max(0, level - 1);
    if (idx < levels.length) {
      floor = level <= 1 ? 0 : (levels[idx - 1] ?? 0);
      target = levels[idx];
    } else {
      isMaxLevel = true;
      floor = levels[levels.length - 1];
      target = Math.max(exp, floor);
    }
  } else {
    target = Math.max(exp, 100);
  }

  const remainingExp = isMaxLevel ? 0 : Math.max(0, target - exp);
  const span = Math.max(1, target - floor);
  const progressPercent = isMaxLevel
    ? 100
    : Math.min(100, Math.max(0, Math.round(((exp - floor) / span) * 100)));

  const rawRules: any[] = Array.isArray(root?.taskList) ? root.taskList : [];
  const rules: ExpRuleItem[] = rawRules
    .map((item, idx) => ({
      id: String(item?.taskId ?? item?.id ?? idx),
      title: String(item?.title || item?.taskName || item?.name || '').trim(),
      reward: String(item?.content || item?.desc || item?.description || '').trim(),
    }))
    .filter((r) => Boolean(r.title));

  return {
    level,
    exp,
    currentLevelFloor: floor,
    nextLevelTarget: target,
    remainingExp,
    progressPercent,
    isMaxLevel,
    rules,
  };
}

export function parseExpLogPayload(
  res: any,
  prevCursor: string,
  pageSize = 20,
): { entries: ExpLogEntry[]; nextCursor: string | null } {
  const root = res?.content ?? res?.data ?? {};
  const list: any[] = Array.isArray(root?.list) ? root.list : [];
  const entries: ExpLogEntry[] = list.map((item, idx) => ({
    id: String(item?.logId ?? item?.id ?? `${prevCursor}-${idx}`),
    sourceName: String(item?.sourceName || item?.subject || item?.title || '').trim() || '经验获取',
    addExp: Number(item?.addExp ?? item?.exp ?? 0) || 0,
    addMoney: Number(item?.addMoney ?? 0) || 0,
    timeText: formatAccountDateTime(item?.createAt ?? item?.ctime ?? item?.createTime),
  }));
  const rawNext = normalizeCursor(root?.next);
  const lastItem = list.length ? list[list.length - 1] : null;
  const lastLogId = normalizeCursor(lastItem?.logId ?? lastItem?.id);
  const candidate = rawNext || lastLogId;
  const hasMore = entries.length >= pageSize && Boolean(candidate) && candidate !== prevCursor;
  return { entries, nextCursor: hasMore ? candidate : null };
}

export function parseMoneyBalancePayload(res: any): MoneyBalanceState {
  const root = res?.content ?? res?.data ?? {};
  return {
    total: Number(root?.moneyTotal ?? root?.money ?? 0) || 0,
    pay: Number(root?.moneyPay ?? 0) || 0,
    free: Number(root?.moneyFree ?? 0) || 0,
  };
}

export function parseMoneyLogPayload(
  res: any,
  prevCursor: string,
  pageSize = 20,
  fallbackTitle = '鸡腿变动',
): { entries: LedgerEntry[]; nextCursor: string | null } {
  const root = res?.content ?? res?.data ?? {};
  const list: any[] = Array.isArray(root?.list)
    ? root.list
    : Array.isArray(root?.log)
      ? root.log
      : [];
  const entries: LedgerEntry[] = list.map((item, idx) => {
    const rawNum = Number(item?.money ?? item?.amount ?? item?.changeNum ?? item?.num ?? 0) || 0;
    const opType = item?.operateType !== undefined ? Number(item.operateType) : undefined;
    // Per DrumstickSourceBean adapter C3831.java: operateType == 0 -> income (+), operateType == 1 -> expense (-)
    const delta = opType === 1 ? -Math.abs(rawNum) : opType === 0 ? Math.abs(rawNum) : rawNum;
    const deltaText = delta > 0 ? `+${delta}` : String(delta);
    const title =
      String(
        item?.details ||
          item?.subject ||
          item?.remark ||
          item?.tag ||
          item?.desc ||
          item?.title ||
          '',
      ).trim() || fallbackTitle;
    const tag = String(item?.tag || '').trim();
    return {
      id: String(item?.logId ?? item?.id ?? `${prevCursor}-${idx}`),
      title,
      ...(tag && tag !== title ? { tag } : {}),
      delta,
      deltaText,
      timeText: formatAccountDateTime(
        item?.createAt ?? item?.ctime ?? item?.createTime ?? item?.time,
      ),
    };
  });
  const candidate = normalizeCursor(root?.next);
  const hasMore = entries.length >= pageSize && Boolean(candidate) && candidate !== prevCursor;
  return { entries, nextCursor: hasMore ? candidate : null };
}

export function parseSupportLogPayload(
  res: any,
  prevCursor: string,
  isFirstPage: boolean,
  pageSize = 20,
  fallbackTitle = '应援值变动',
): { balance: number | null; entries: LedgerEntry[]; nextCursor: string | null } {
  const root = res?.content ?? res?.data ?? {};
  const balance =
    isFirstPage && root?.balance !== undefined && root?.balance !== null
      ? Number(root.balance) || 0
      : null;
  const list: any[] = Array.isArray(root?.log)
    ? root.log
    : Array.isArray(root?.list)
      ? root.list
      : [];
  const entries: LedgerEntry[] = list.map((item, idx) => {
    const num = Number(item?.supportNum ?? item?.amount ?? item?.num ?? 0) || 0;
    return {
      id: String(item?.logId ?? item?.id ?? `${prevCursor}-${idx}`),
      title:
        String(item?.subject || item?.remark || item?.desc || item?.details || '').trim() ||
        fallbackTitle,
      delta: num,
      deltaText: num > 0 ? `+${num}` : String(num),
      timeText: formatAccountDateTime(item?.createAt ?? item?.ctime ?? item?.createTime),
    };
  });
  // Per YingyuanViewModel.java: next page cursor is the last item's logId sent as clientNextId
  const lastLogId = entries.length ? normalizeCursor(entries[entries.length - 1].id) : null;
  const hasMore = entries.length >= pageSize && Boolean(lastLogId) && lastLogId !== prevCursor;
  return { balance, entries, nextCursor: hasMore ? lastLogId : null };
}

function mapBadgeItem(
  item: any,
  idx: number,
  category: 'level' | 'achievement',
  shownId: string,
): BadgeEntry {
  const id = String(item?.badgeId ?? item?.id ?? `${category}-${idx}`);
  const unlocked = Boolean(
    item?.userHas === true ||
    item?.userHas === 1 ||
    item?.userHas === 'true' ||
    item?.hasBadge === true ||
    item?.isHave === true ||
    item?.have === true ||
    item?.isOwned === true,
  );
  const rawPic = unlocked
    ? item?.bigPic || item?.smallPic || item?.pic || item?.greyPic
    : item?.greyPic || item?.smallPic || item?.bigPic || item?.pic;
  return {
    id,
    category,
    name: String(item?.badgeName || item?.name || item?.title || '').trim() || `#${id}`,
    description: String(item?.description || item?.desc || '').trim(),
    condition: String(item?.condition || '').trim(),
    imageUrl: resolveAccountAssetUrl(rawPic),
    unlocked,
    isShown: Boolean(shownId && shownId !== '0' && id === shownId),
    unlockedAtText:
      unlocked && Number(item?.createAt) > 0 ? formatAccountDateTime(item.createAt) : '',
  };
}

export function parseBadgesPayload(res: any): BadgeWallState {
  const root = res?.content ?? res?.data ?? {};
  const levelBadgeShow = normalizeCursor(root?.levelBadgeShow) || '0';
  const achievementBadgeShow = normalizeCursor(root?.achievementBadgeShow) || '0';

  const rawLevel: any[] = Array.isArray(root?.levelBadge) ? root.levelBadge : [];
  const rawAch: any[] = Array.isArray(root?.achievementBadge) ? root.achievementBadge : [];

  const levelBadges = rawLevel.map((item, idx) => mapBadgeItem(item, idx, 'level', levelBadgeShow));
  const achievementBadges = rawAch.map((item, idx) =>
    mapBadgeItem(item, idx, 'achievement', achievementBadgeShow),
  );

  // Sort unlocked first inside achievement badges so users see their earned ones immediately
  const sortedAchievementBadges = [...achievementBadges].sort(
    (a, b) => Number(b.unlocked) - Number(a.unlocked),
  );

  const allBadges = [...levelBadges, ...sortedAchievementBadges];
  const unlockedCount = allBadges.filter((b) => b.unlocked).length;
  return {
    levelBadges,
    achievementBadges: sortedAchievementBadges,
    allBadges,
    levelBadgeShow,
    achievementBadgeShow,
    unlockedCount,
    totalCount: allBadges.length,
  };
}

export function parsePrivacyPayload(res: any): PrivacyEntry[] {
  const list: any[] = Array.isArray(res?.content)
    ? res.content
    : Array.isArray(res?.data)
      ? res.data
      : [];
  return list.map((item, idx) => ({
    type: String(item?.type ?? idx),
    name: String(item?.name || '').trim() || `#${String(item?.type ?? idx)}`,
    value: Boolean(item?.value),
  }));
}
