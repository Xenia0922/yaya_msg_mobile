export interface WeekItem {
  weekRankId: number;
  weekRankName: string;
}

export interface MeleeMemberRef {
  id?: string;
  userId?: string;
  memberId?: string;
  ownerName?: string;
  name?: string;
}

export const EARLIEST_KNOWN_WEEK_RANK_ID = 17;
export const MAX_MELEE_WEEK_COUNT = 18;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function toNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const normalized = typeof value === 'string' ? value.replace(/,/g, '').trim() : value;
  if (normalized === '') return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (value === undefined || value === null || typeof value === 'object') continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

export function normalizeWeekName(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return s;
  const cleaned = s.replace(/(20\d{2})\s*[年\-/.]/g, '');
  const nums = (cleaned.match(/\d{1,2}/g) || []).map((n) => Number(n));
  const pad = (n: number) => String(n).padStart(2, '0');
  if (nums.length >= 4) {
    const [m1, d1, m2, d2] = nums;
    if (m1 >= 1 && m1 <= 12 && m2 >= 1 && m2 <= 12 && d1 >= 1 && d1 <= 31 && d2 >= 1 && d2 <= 31) {
      return `${pad(m1)}月${pad(d1)}日-${pad(m2)}月${pad(d2)}日`;
    }
  }
  if (nums.length === 2) {
    const [m, d] = nums;
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return `${pad(m)}月${pad(d)}日`;
  }
  return s;
}

/**
 * 从周榜名称中解析该周起始日期。
 * 支持 `2025年11月23日-11月29日` / `11月23日-11月29日` / `2025-11-23` 等形态。
 * 无年份时按「未来 100 天以上视为去年」推断，和桌面端逻辑保持一致。
 */
export function parseMeleeWeekStart(weekName: string, now: Date = new Date()): Date | null {
  const text = String(weekName || '').trim();
  if (!text) return null;

  let year: number | null = null;
  let month = 0;
  let day = 0;
  let match = text.match(/(20\d{2})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    match = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (!match) return null;
    month = Number(match[1]);
    day = Number(match[2]);
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const resolvedYear = year ?? now.getFullYear();
  let start = new Date(resolvedYear, month - 1, day);
  if (start.getMonth() !== month - 1 || start.getDate() !== day) return null;

  if (year === null) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (start.getTime() - today.getTime() > 100 * 24 * 60 * 60 * 1000) {
      start = new Date(resolvedYear - 1, month - 1, day);
    }
  }
  return start;
}

/**
 * 格式化一周日期范围，例如 `2025年11月23日-11月29日`。
 * 默认按桌面端格式带年份；withYear: false 时输出 `11月23日-11月29日`（与接口周名一致）。
 */
export function formatMeleeWeekRange(
  startDate: Date,
  options: { withYear?: boolean } = {},
): string {
  const start = new Date(startDate);
  const end = new Date(startDate);
  end.setDate(end.getDate() + 6);
  const prefix = (options.withYear ?? true) ? `${start.getFullYear()}年` : '';
  return `${prefix}${pad2(start.getMonth() + 1)}月${pad2(start.getDate())}日-${pad2(
    end.getMonth() + 1,
  )}月${pad2(end.getDate())}日`;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

function normalizeWeekItem(item: unknown, index: number): WeekItem | null {
  const record = asRecord(item);
  if (!record) return null;
  const weekRankId = toNumber(
    record.weekRankId ?? record.rankId ?? record.id ?? record.week ?? record.weekId,
  );
  if (weekRankId === null || weekRankId <= 0) return null;
  const weekRankName =
    normalizeWeekName(
      firstText(record.weekRankName, record.rankName, record.name, record.title, record.weekName),
    ) || `rankId ${weekRankId}`;
  return { weekRankId: Math.trunc(weekRankId), weekRankName: weekRankName || `rankId ${index}` };
}

/**
 * 按桌面端逻辑补全历史周榜：从最新 weekRankId 向下回溯到 17，最多 18 期。
 * 接口缺失的周按最近一个可解析周名的日期向前倒推 7 天生成周名。
 */
export function buildMeleeWeekList(
  knownWeeks: unknown,
  options: {
    earliestRankId?: number;
    maxWeeks?: number;
    now?: Date;
  } = {},
): WeekItem[] {
  const sourceList = Array.isArray(knownWeeks) ? knownWeeks : extractWeeks(knownWeeks);
  const source = sourceList.map(normalizeWeekItem).filter((item): item is WeekItem => !!item);
  const sorted = source.slice().sort((a, b) => Number(b.weekRankId) - Number(a.weekRankId));
  if (!sorted.length) return [];

  const maxWeeks = Math.max(1, Math.floor(options.maxWeeks ?? MAX_MELEE_WEEK_COUNT));
  const earliestRankId = Math.max(
    1,
    Math.floor(options.earliestRankId ?? EARLIEST_KNOWN_WEEK_RANK_ID),
  );
  const latest = sorted[0];

  // 数据本身比已知最早周还旧时，直接按接口返回的周列表展示。
  if (latest.weekRankId < earliestRankId) return sorted.slice(0, maxWeeks);

  const now = options.now ?? new Date();
  const byId = new Map<number, WeekItem>();
  for (const week of sorted) byId.set(week.weekRankId, week);

  const anchor = sorted.find((week) => {
    const start = parseMeleeWeekStart(week.weekRankName, now);
    return !!start;
  });
  const anchorStart = anchor ? parseMeleeWeekStart(anchor.weekRankName, now) : null;
  const anchorRankId = anchor?.weekRankId ?? latest.weekRankId;

  const result: WeekItem[] = [];
  for (
    let rankId = latest.weekRankId;
    rankId >= earliestRankId && result.length < maxWeeks;
    rankId -= 1
  ) {
    const known = byId.get(rankId);
    const knownName =
      known?.weekRankName && !/^rankId\s+\d+$/i.test(known.weekRankName) ? known.weekRankName : '';
    let weekRankName = knownName;
    if (!weekRankName && anchorStart) {
      weekRankName = formatMeleeWeekRange(addDays(anchorStart, (rankId - anchorRankId) * 7), {
        withYear: false,
      });
    }
    result.push({ weekRankId: rankId, weekRankName: weekRankName || `rankId ${rankId}` });
  }
  return result;
}

export function extractRankList(data: unknown): unknown[] {
  const root = asRecord(data);
  if (!root && !Array.isArray(data)) return [];
  const content = asRecord(root?.content);
  const dataNode = asRecord(root?.data);
  const candidates = [
    root?.rankUserList,
    content?.rankUserList,
    dataNode?.rankUserList,
    root?.rankList,
    root?.list,
    root?.data,
    root?.ranks,
    root?.result,
    root?.records,
    content?.rankList,
    content?.list,
    content?.data,
    content?.ranks,
    content?.result,
    content?.records,
    dataNode?.rankList,
    dataNode?.list,
    dataNode?.result,
    dataNode?.records,
  ];
  for (const c of candidates) {
    if (Array.isArray(c) && c.length) return c;
  }

  const stack: unknown[] = [data];
  const seen = new WeakSet<object>();
  let guard = 0;
  while (stack.length && guard < 2000) {
    guard += 1;
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (seen.has(node)) continue;
    seen.add(node);
    if (Array.isArray(node)) return node;
    for (const key of Object.keys(node)) {
      const value = (node as JsonRecord)[key];
      if (Array.isArray(value) && value.length && typeof value[0] === 'object') return value;
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return [];
}

/** 读取成员贡献列表（getPersonMeleeRankPage → content.charmInfo）。 */
export function extractCharmInfo(data: unknown): unknown[] {
  const root = asRecord(data);
  if (!root) return Array.isArray(data) ? data : [];
  const content = asRecord(root.content);
  const contentData = asRecord(content?.data);
  const dataNode = asRecord(root.data);
  for (const candidate of [
    content?.charmInfo,
    contentData?.charmInfo,
    root.charmInfo,
    dataNode?.charmInfo,
  ]) {
    if (Array.isArray(candidate)) return candidate;
  }
  return extractRankList(data);
}

export function extractNextId(data: unknown): string {
  const root = asRecord(data);
  if (!root) return '';
  const content = asRecord(root.content);
  const contentData = asRecord(content?.data);
  const dataNode = asRecord(root.data);
  const candidates = [
    root.nextId,
    root.next,
    root.next_id,
    content?.nextId,
    content?.next,
    content?.next_id,
    contentData?.nextId,
    contentData?.next,
    contentData?.next_id,
    dataNode?.nextId,
    dataNode?.next,
    dataNode?.next_id,
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const text = String(candidate).trim();
    if (text && text !== '0' && text !== 'null' && text !== 'undefined') return text;
  }
  return '';
}

export function extractWeeks(data: unknown): WeekItem[] {
  if (!data || typeof data !== 'object') return [];
  const scan = (node: unknown): WeekItem[] => {
    if (Array.isArray(node)) {
      const mapped = node
        .map((it) => {
          const record = asRecord(it) || {};
          return {
            weekRankId: Number(record.weekRankId ?? record.rankId ?? record.id ?? record.week ?? 0),

            weekRankName:
              normalizeWeekName(
                String(record.weekRankName ?? record.rankName ?? record.name ?? record.title ?? ''),
              ) ||
              (Number(record.weekRankId ?? record.rankId ?? record.id ?? 0) > 0
                ? `rankId ${Number(record.weekRankId ?? record.rankId ?? record.id)}`
                : ''),
          };
        })
        .filter((w: WeekItem) => w.weekRankId > 0 && w.weekRankName);
      if (mapped.length) return mapped;
    }
    const record = asRecord(node);
    if (record) {
      for (const key of ['weekList', 'weeks', 'weekRankList', 'rankList', 'list']) {
        const result = scan(record[key]);
        if (result.length) return result;
      }
      for (const key of Object.keys(record)) {
        const result = scan(record[key]);
        if (result.length) return result;
      }
    }
    return [];
  };
  return scan(data);
}

function pickNumber(...values: unknown[]): number {
  for (const value of values) {
    const n = toNumber(value);
    if (n !== null) return n;
  }
  return 0;
}

function firstRecord(...values: unknown[]): JsonRecord | null {
  for (const value of values) {
    const record = asRecord(value);
    if (record && Object.keys(record).length) return record;
  }
  return null;
}

/** 榜单行的用户信息（兼容 baseUserInfo / userInfo / user）。 */
export function getMeleeBaseUser(item: unknown): JsonRecord {
  const record = asRecord(item) || {};
  return firstRecord(record.baseUserInfo, record.userInfo, record.user) || record;
}

export function getMeleeTopUser(item: unknown): JsonRecord {
  const record = asRecord(item) || {};
  return firstRecord(record.topUserInfo, record.topUser) || {};
}

export function getMeleeUserName(user: unknown): string {
  const record = asRecord(user) || {};
  return firstText(
    record.nickname,
    record.nickName,
    record.realNickName,
    record.starName,
    record.userName,
    record.ownerName,
    record.name,
  );
}

export function getMeleeUserAvatar(user: unknown): string {
  const record = asRecord(user) || {};
  return firstText(
    record.userAvatar,
    record.avatar,
    record.headImg,
    record.headUrl,
    record.picPath,
    record.userHeadImg,
    record.avatarUrl,
  );
}

export function getMeleeUserTeam(user: unknown): string {
  const record = asRecord(user) || {};
  const teamInfo = asRecord(record.teamInfo);
  const team = firstText(
    record.teamName,
    record.groupName,
    record.team,
    record.group,
    teamInfo?.teamName,
    teamInfo?.groupName,
  );
  // 有些接口的 team 字段是纯数字团队 ID，不适合直接显示。
  return /^\d+$/.test(team) ? '' : team;
}

export function getMeleeRankNumber(item: unknown, fallback = 0): number {
  const record = asRecord(item) || {};
  const value = pickNumber(record.rankNum, record.rank, record.no, record.order);
  return value > 0 ? value : fallback;
}

export function getMeleeRankValue(item: unknown): number {
  const record = asRecord(item) || {};
  return pickNumber(record.melee, record.meleeValue, record.score, record.total, record.charm);
}

export function getMeleeContributionUser(item: unknown): JsonRecord {
  const record = asRecord(item) || {};
  return firstRecord(record.userInfo, record.baseUserInfo, record.user) || record;
}

export function getMeleeContributionValue(item: unknown): number {
  const record = asRecord(item) || {};
  return pickNumber(
    record.totalCharm,
    record.charm,
    record.charmValue,
    record.total,
    record.score,
    record.melee,
  );
}

const MELEE_GROUP_PREFIX_RE = /^(?:snh48|gnz48|bej48|ckg48|cgt48|shy48|idft|jnr48|siba)/i;

function normalizeMatchText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[·•._-]/g, '');
}

function stripGroupPrefix(normalized: string): string {
  return normalized.replace(MELEE_GROUP_PREFIX_RE, '');
}

/** 判断周榜条目是否属于指定成员：优先 userId，昵称采用规范化或去团名前缀后的精确匹配避免短名误伤。 */
export function matchesMeleeMember(item: unknown, member: MeleeMemberRef | null): boolean {
  if (!member) return false;
  const user = getMeleeBaseUser(item);
  const record = asRecord(item) || {};
  const ids = [member.id, member.userId, member.memberId]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  const userId = firstText(user.userId, user.id, user.uid, record.userId, record.uid);
  if (userId && ids.includes(userId)) return true;

  const memberNames = [member.ownerName, member.name]
    .map((value) => normalizeMatchText(String(value || '')))
    .filter((value) => value.length >= 2);
  if (!memberNames.length) return false;
  const nickname = normalizeMatchText(getMeleeUserName(user));
  if (!nickname) return false;
  const strippedNickname = stripGroupPrefix(nickname);
  return memberNames.some((name) => {
    const strippedName = stripGroupPrefix(name);
    return nickname === name || (strippedNickname.length >= 2 && strippedNickname === strippedName);
  });
}

function meleeRankItemKey(item: unknown): string {
  const record = asRecord(item) || {};
  const user = getMeleeBaseUser(item);
  const userId = firstText(user.userId, user.id, user.uid, record.userId, record.resId, record.id);
  if (userId) return `u:${userId}`;
  const rank = getMeleeRankNumber(item, 0);
  return rank > 0 ? `r:${rank}` : '';
}

/** 分页合并榜单，按 userId / 排名去重，避免重复加载出现重复 key。 */
export function mergeMeleeRankItems(previous: unknown[], incoming: unknown[]): unknown[] {
  const result: unknown[] = [];
  const seen = new Set<string>();
  const append = (list: unknown[]) => {
    list.forEach((item, index) => {
      const key = meleeRankItemKey(item) || `i:${index}`;
      if (seen.has(key)) return;
      seen.add(key);
      result.push(item);
    });
  };
  append(Array.isArray(previous) ? previous : []);
  append(Array.isArray(incoming) ? incoming : []);
  return result;
}
