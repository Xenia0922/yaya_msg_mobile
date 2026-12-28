import type { Member } from '../types';
import type { GlobalFeedItem } from '../services/globalRoomFeed';
import { compareCatalogTeams } from './memberCatalog';

export const FALLBACK_GLOBAL_FEED_GROUPS = ['SNH48', 'GNZ48', 'BEJ48', 'CKG48', 'CGT48'];

export type GlobalFeedMsgTypeFilterKey =
  'all' | 'text' | 'image' | 'video' | 'voice' | 'flip' | 'live';

export type EnrichedGlobalFeedItem = GlobalFeedItem & {
  displayName: string;
  roomKind?: 'big' | 'small';
};

export interface GlobalFeedMemberLookup {
  memberById: ReadonlyMap<string, Member>;
  memberByChannelId: ReadonlyMap<string, Member>;
  memberByServerId: ReadonlyMap<string, Member>;
}

const GLOBAL_FEED_GROUP_RE = /^(SNH48|GNZ48|BEJ48|CKG48|CGT48|SHY48|IDFT)$/i;
const LEADING_GROUP_TEAM_PREFIX_RE =
  /^(?:SNH48|GNZ48|BEJ48|CKG48|CGT48|SHY48)[-_ ]+(?=TEAM\b|[A-Z]{1,4}队?$)/;
const TEAM_SHORT_RE = /^(?:TEAM\s+)?([A-Z]{1,4})(?:队)?$/;
const ACTIVE_TEAM_LABEL_RE = /^(?:TEAM\s+[A-Z0-9]+|预备生)$/i;
const DISBANDED_HISTORICAL_TEAMS = new Set(['TEAM XII', 'TEAM FT', 'TEAM SIII', 'TEAM HIII']);

export function resolveGlobalFeedGroupTag(
  item: Pick<GlobalFeedItem, 'groupName' | 'starName'>,
): string {
  const explicit = String(item.groupName || '')
    .trim()
    .toUpperCase();
  if (explicit) return explicit;
  const prefix =
    String(item.starName || '')
      .split('-')[0]
      ?.trim()
      .toUpperCase() || '';
  if (GLOBAL_FEED_GROUP_RE.test(prefix)) return prefix;
  return '';
}

export function normalizeGlobalFeedTeamName(raw: string | undefined | null): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const withoutGroup = cleaned.replace(LEADING_GROUP_TEAM_PREFIX_RE, '');
  if (GLOBAL_FEED_GROUP_RE.test(withoutGroup)) return withoutGroup;
  const match = withoutGroup.match(TEAM_SHORT_RE);
  if (match) return `TEAM ${match[1]}`;
  return withoutGroup;
}

export function matchesGlobalFeedTab(
  item: Pick<GlobalFeedItem, 'groupName' | 'team' | 'starName'>,
  selectedTab: string,
): boolean {
  if (!selectedTab || selectedTab === 'ALL') return true;
  const tabRaw = String(selectedTab).trim().toUpperCase().replace(/\s+/g, ' ');
  if (!tabRaw || tabRaw === 'ALL') return true;
  const tabNorm = normalizeGlobalFeedTeamName(tabRaw);
  const grp = resolveGlobalFeedGroupTag(item);
  if (grp && (grp === tabRaw || grp === tabNorm)) return true;

  const teamNorm = normalizeGlobalFeedTeamName(item.team);
  if (teamNorm && (teamNorm === tabNorm || teamNorm === tabRaw)) return true;

  if (GLOBAL_FEED_GROUP_RE.test(tabRaw)) {
    const starUpper = String(item.starName || '')
      .trim()
      .toUpperCase();
    if (starUpper.startsWith(`${tabRaw}-`)) return true;
  }
  return false;
}

export function matchesGlobalFeedMsgType(
  msgType: number,
  filter: GlobalFeedMsgTypeFilterKey,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'text':
      return msgType === 0 || msgType === 5 || msgType === 7;
    case 'image':
      return msgType === 1;
    case 'video':
      return msgType === 3;
    case 'voice':
      return msgType === 2;
    case 'flip':
      return msgType === 4;
    case 'live':
      return msgType === 6;
    default:
      return true;
  }
}

export function buildGlobalFeedTabs(
  serverTabs: readonly string[],
  members: readonly Member[],
): string[] {
  const baseTabs = serverTabs
    .map((name) => String(name || '').trim())
    .filter((name) => Boolean(name) && name !== '全部' && name !== '推荐');
  const initialTabs = baseTabs.length > 0 ? baseTabs : FALLBACK_GLOBAL_FEED_GROUPS;

  const out: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    const key = normalizeGlobalFeedTeamName(trimmed) || trimmed.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };

  for (const tab of initialTabs) {
    pushUnique(tab);
  }

  const hasExplicitState = members.some((m) => m.state === 'active' || m.state === 'graduated');
  const memberTeams = new Set<string>();
  for (const m of members) {
    if (hasExplicitState ? m.state !== 'active' : m.state === 'graduated') continue;
    const team = String(m.team || '').trim();
    if (!team || !ACTIVE_TEAM_LABEL_RE.test(team)) continue;
    if (!hasExplicitState && DISBANDED_HISTORICAL_TEAMS.has(normalizeGlobalFeedTeamName(team))) {
      continue;
    }
    memberTeams.add(team);
  }

  const sortedTeams = Array.from(memberTeams).sort(compareCatalogTeams);
  for (const team of sortedTeams) {
    pushUnique(team);
  }

  return out;
}

export function enrichGlobalFeedItem(
  item: GlobalFeedItem,
  lookup: GlobalFeedMemberLookup,
  formatRealName: (rawName: string | undefined | null) => string,
  inferMsgType: (msgType: number, msg: string) => number,
): EnrichedGlobalFeedItem {
  const m =
    (item.memberId ? lookup.memberById.get(String(item.memberId)) : undefined) ||
    (item.channelId ? lookup.memberByChannelId.get(String(item.channelId)) : undefined) ||
    (item.serverId ? lookup.memberByServerId.get(String(item.serverId)) : undefined);
  const cid = String(item.channelId || '').trim();
  const isSmall = Boolean(
    m && cid && String(m.yklzId || '') === cid && String(m.channelId || '') !== cid,
  );
  const isBig = Boolean(m && cid && String(m.channelId || '') === cid);
  const displayName =
    formatRealName(m?.ownerName) ||
    formatRealName(item.memberName) ||
    formatRealName(item.starName) ||
    item.starName ||
    '';
  const resolvedMsgType = inferMsgType(item.msgType, item.msg);
  if (!m) {
    return {
      ...item,
      msgType: resolvedMsgType,
      displayName,
    };
  }
  return {
    ...item,
    msgType: resolvedMsgType,
    memberId: item.memberId || (m.id ? String(m.id) : undefined),
    displayName,
    roomKind: isSmall ? 'small' : isBig ? 'big' : undefined,
    avatar: item.avatar || m.avatar,
    team: item.team || m.team,
    groupName: item.groupName || m.groupName,
    teamColor: item.teamColor || m.teamColor || m.groupColor,
  };
}
