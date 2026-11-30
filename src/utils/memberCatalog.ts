import { type Member } from '../types';
import { isRoomMember, memberSearchText } from './members';

export type MemberCatalogScope = 'in' | 'all';

export type CatalogMember = Member & {
  periodName?: string;
};

export interface GroupSummaryItem {
  group: string;
  count: number;
}

export interface TeamSummaryItem {
  team: string;
  count: number;
}

export interface CatalogFilterOptions {
  scope: MemberCatalogScope;
  group?: string;
  team?: string;
  query?: string;
  unfollowedOnly?: boolean;
  followedIds?: ReadonlySet<string>;
}

const EXCLUDED_GROUPS = new Set(['作者']);

const PRIMARY_GROUP_ORDER = [
  'SNH48',
  'GNZ48',
  'BEJ48',
  'CKG48',
  'CGT48',
  'IDFT',
  'SHY48',
  '明星殿堂',
  '燃烧吧团魂',
  '新星闪耀计划',
  '丝芭影视',
  '海外练习生',
] as const;

const TRAILING_GROUP_ORDER = ['官方', '队伍', '其他'] as const;

const ACTIVE_TEAM_ORDER = [
  'TEAM SII',
  'TEAM NII',
  'TEAM HII',
  'TEAM X',
  'TEAM G',
  'TEAM NIII',
  'TEAM Z',
  'TEAM B',
  'TEAM E',
  'TEAM J',
  'TEAM C',
  'TEAM K',
  'TEAM CII',
  'TEAM GII',
  '预备生',
  'IDFT',
  '明星殿堂',
] as const;

const TRAILING_TEAM_ORDER = [
  'SNH48',
  'GNZ48',
  'BEJ48',
  'CKG48',
  'CGT48',
  'TEAM XII',
  'TEAM FT',
  'TEAM SIII',
  'TEAM HIII',
  '荣誉毕业生',
  '未配属',
  '非正式成员',
  '其他',
] as const;

const ZH_COLLATOR =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator('zh-CN')
    : null;

function compareZhText(a: string, b: string): number {
  return ZH_COLLATOR ? ZH_COLLATOR.compare(a, b) : a.localeCompare(b, 'zh-CN');
}

function rankInList(value: string, list: readonly string[]): number {
  return list.indexOf(value);
}

/** 比较分团展示顺序：已知主流分团在前，未来数据库新增分团居中自然排序，官方/其他垫后。 */
export function compareCatalogGroups(a: string, b: string): number {
  const pa = rankInList(a, PRIMARY_GROUP_ORDER);
  const pb = rankInList(b, PRIMARY_GROUP_ORDER);
  const ta = rankInList(a, TRAILING_GROUP_ORDER);
  const tb = rankInList(b, TRAILING_GROUP_ORDER);

  const bucketA = pa >= 0 ? 0 : ta >= 0 ? 2 : 1;
  const bucketB = pb >= 0 ? 0 : tb >= 0 ? 2 : 1;
  if (bucketA !== bucketB) return bucketA - bucketB;
  if (bucketA === 0) return pa - pb;
  if (bucketA === 2) return ta - tb;
  return compareZhText(a, b);
}

/** 比较队伍展示顺序：现役队伍与预备生在前，新增未知队伍居中，历史队伍/荣誉毕业生垫后。 */
export function compareCatalogTeams(a: string, b: string): number {
  const aa = rankInList(a, ACTIVE_TEAM_ORDER);
  const ab = rankInList(b, ACTIVE_TEAM_ORDER);
  const ta = rankInList(a, TRAILING_TEAM_ORDER);
  const tb = rankInList(b, TRAILING_TEAM_ORDER);

  const bucketA = aa >= 0 ? 0 : ta >= 0 ? 2 : 1;
  const bucketB = ab >= 0 ? 0 : tb >= 0 ? 2 : 1;
  if (bucketA !== bucketB) return bucketA - bucketB;
  if (bucketA === 0) return aa - ab;
  if (bucketA === 2) return ta - tb;
  return compareZhText(a, b);
}

export function memberFollowKey(member: Member): string {
  return String(member.id || member.userId || '').trim();
}

export function catalogMemberUniqueKey(member: Member): string {
  return String(
    member.id || member.userId || member.memberId || member.account || member.ownerName || '',
  ).trim();
}

export function catalogGroupKey(member: Member): string {
  return String(member.groupName || '').trim() || '其他';
}

export function catalogTeamKey(member: Member): string {
  const team = String(member.team || '').trim();
  if (team) return team;
  const group = String(member.groupName || '').trim();
  return group || '其他';
}

export function hasCatalogRoomChannel(member: Member): boolean {
  return Boolean(String(member.channelId || member.yklzId || '').trim());
}

/** 过滤非成员元数据行（如“作者”署名记录），保留真实成员与官方/队伍账号。 */
export function isCatalogDisplayMember(member: Member | null | undefined): member is CatalogMember {
  if (!member) return false;
  const name = String(member.ownerName || '').trim();
  const id = String(member.id || member.userId || '').trim();
  if (!name && !id) return false;
  const group = String(member.groupName || '').trim();
  if (group && EXCLUDED_GROUPS.has(group)) return false;
  return true;
}

/** 按「在团 / 全部」筛选实时成员库；所有派生存取均随 store 中 members 更新而即时重算。 */
export function filterMembersByScope(
  members: readonly Member[],
  scope: MemberCatalogScope,
): CatalogMember[] {
  const out: CatalogMember[] = [];
  for (const member of members) {
    if (!isCatalogDisplayMember(member)) continue;
    if (scope === 'in' && !isRoomMember(member)) continue;
    out.push(member);
  }
  return out;
}

/** 按当前范围实时统计各分团及人数。 */
export function summarizeMemberGroups(
  members: readonly Member[],
  scope: MemberCatalogScope,
): GroupSummaryItem[] {
  const counts = new Map<string, number>();
  for (const member of filterMembersByScope(members, scope)) {
    const group = catalogGroupKey(member);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => compareCatalogGroups(a[0], b[0]))
    .map(([group, count]) => ({ group, count }));
}

/** 按当前范围与分团实时统计各队伍及人数。 */
export function summarizeMemberTeams(
  members: readonly Member[],
  scope: MemberCatalogScope,
  group = 'ALL',
): TeamSummaryItem[] {
  const counts = new Map<string, number>();
  for (const member of filterMembersByScope(members, scope)) {
    if (group && group !== 'ALL' && catalogGroupKey(member) !== group) continue;
    const team = catalogTeamKey(member);
    counts.set(team, (counts.get(team) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => compareCatalogTeams(a[0], b[0]))
    .map(([team, count]) => ({ team, count }));
}

function compareCatalogRows(a: CatalogMember, b: CatalogMember): number {
  const groupCmp = compareCatalogGroups(catalogGroupKey(a), catalogGroupKey(b));
  if (groupCmp !== 0) return groupCmp;
  const teamCmp = compareCatalogTeams(catalogTeamKey(a), catalogTeamKey(b));
  if (teamCmp !== 0) return teamCmp;
  const inA = isRoomMember(a) ? 0 : 1;
  const inB = isRoomMember(b) ? 0 : 1;
  if (inA !== inB) return inA - inB;
  return compareZhText(
    String(a.ownerName || a.id || '').trim(),
    String(b.ownerName || b.id || '').trim(),
  );
}

/** 数据库浏览视图主过滤与排序。保持按分团→队伍→在团状态→姓名排序，避免点关注时行位跳动。 */
export function filterCatalogMembers(
  members: readonly Member[],
  opts: CatalogFilterOptions,
): CatalogMember[] {
  const group = opts.group || 'ALL';
  const team = opts.team || 'ALL';
  const query = String(opts.query || '')
    .trim()
    .toLowerCase();
  const unfollowedOnly = Boolean(opts.unfollowedOnly);
  const followedIds = opts.followedIds;

  const out: CatalogMember[] = [];
  for (const member of filterMembersByScope(members, opts.scope)) {
    if (group !== 'ALL' && catalogGroupKey(member) !== group) continue;
    if (team !== 'ALL' && catalogTeamKey(member) !== team) continue;
    if (unfollowedOnly && followedIds) {
      const fid = memberFollowKey(member);
      if (fid && followedIds.has(fid)) continue;
    }
    if (query && !memberSearchText(member).includes(query)) continue;
    out.push(member);
  }
  return out.sort(compareCatalogRows);
}

/** 顶部快速搜索使用：检索尚未关注的成员库命中项，在团与有房间者优先。 */
export function searchUnfollowedCatalogMembers(
  members: readonly Member[],
  query: string,
  followedIds: ReadonlySet<string>,
  limit = 30,
): CatalogMember[] {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return [];
  const hits: CatalogMember[] = [];
  for (const member of members) {
    if (!isCatalogDisplayMember(member)) continue;
    const fid = memberFollowKey(member);
    if (fid && followedIds.has(fid)) continue;
    if (!memberSearchText(member).includes(q)) continue;
    hits.push(member);
  }
  hits.sort((a, b) => {
    const inA = isRoomMember(a) ? 0 : 1;
    const inB = isRoomMember(b) ? 0 : 1;
    if (inA !== inB) return inA - inB;
    const chA = hasCatalogRoomChannel(a) ? 0 : 1;
    const chB = hasCatalogRoomChannel(b) ? 0 : 1;
    if (chA !== chB) return chA - chB;
    return compareCatalogRows(a, b);
  });
  return limit > 0 ? hits.slice(0, limit) : hits;
}
