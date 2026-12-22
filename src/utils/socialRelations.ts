import type { Member } from '../types';
import { normalizeUrl } from './data';
import { memberSearchText } from './members';

export type SocialRelationTab = 'following' | 'followers';
export type SocialRelationFilter = 'all' | 'idol' | 'fan' | 'mutual' | 'unfollowed';

export interface SocialRelationItem {
  userId: string;
  nickname: string;
  avatar: string;
  level: number;
  vip: boolean;
  isStar: boolean;
  userRole: number;
  signature: string;
  teamLogo: string;
  channelId: string;
  createAt: number;
  following: boolean;
  followedBy: boolean;
  mutual: boolean;
}

export interface SocialRelationPage {
  items: SocialRelationItem[];
  nextCursor: string;
}

export interface SelfRelationCounts {
  followingCount: number | null;
  followersCount: number | null;
}

function toBoolFlag(raw: unknown): boolean {
  if (raw === true || raw === 1) return true;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    return s === 'true' || s === '1';
  }
  return false;
}

function toNonNegInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function toTimestampMs(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 10_000_000_000 ? Math.floor(n * 1000) : Math.floor(n);
}

export function formatRelationDate(tsMs: number): string {
  if (!tsMs || !Number.isFinite(tsMs) || tsMs <= 0) return '';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseSelfRelationCounts(res: any): SelfRelationCounts {
  const content = res?.content || res?.data?.content || res?.data || res || {};
  const userInfo = content?.userInfo || content?.user || content?.baseUserInfo || content || {};
  const base = userInfo?.baseUserInfo || userInfo?.baseInfo || userInfo || {};
  const sources = [base, userInfo, content];

  let followingCount: number | null = null;
  let followersCount: number | null = null;

  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    if (followingCount === null) {
      followingCount =
        toNonNegInt(src.friends) ??
        toNonNegInt(src.friendNum) ??
        toNonNegInt(src.followNum) ??
        toNonNegInt(src.followingCount);
    }
    if (followersCount === null) {
      followersCount =
        toNonNegInt(src.followers) ??
        toNonNegInt(src.fansNum) ??
        toNonNegInt(src.fansCount) ??
        toNonNegInt(src.followerCount);
    }
  }

  return { followingCount, followersCount };
}

export function parseSocialRelationPage(
  res: any,
  kind: SocialRelationTab,
  memberIdSet?: ReadonlySet<string>,
): SocialRelationPage {
  const content = res?.content || res?.data?.content || res?.data || res || {};
  const rawList: any[] = Array.isArray(content?.list)
    ? content.list
    : Array.isArray(content?.data)
      ? content.data
      : Array.isArray(content)
        ? content
        : [];

  const seen = new Set<string>();
  const items: SocialRelationItem[] = [];

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const info =
      entry.userInfo || entry.baseUserInfo || entry.baseInfo || entry.user || entry;
    const rawId =
      info?.userId ?? info?.id ?? entry?.userId ?? entry?.toSourceId ?? entry?.sourceId ?? '';
    const userId = String(rawId || '').trim();
    if (!userId || userId === '0' || seen.has(userId)) continue;
    seen.add(userId);

    const nickname = String(
      info?.nickname ?? info?.nickName ?? info?.userName ?? info?.name ?? entry?.nickname ?? '',
    ).trim();
    const avatarRaw = String(
      info?.avatar ?? info?.fullAvaterUrl ?? info?.avatarUrl ?? info?.headImg ?? '',
    ).trim();
    const avatar = avatarRaw ? normalizeUrl(avatarRaw) : '';
    const userRole = Number(info?.userRole ?? info?.roleId ?? 0) || 0;
    const isStar =
      toBoolFlag(info?.isStar) ||
      toBoolFlag(info?.star) ||
      userRole === 3 ||
      Boolean(memberIdSet && memberIdSet.has(userId));
    const level = Math.max(0, Number(info?.level ?? info?.userLevel ?? 0) || 0);
    const vip = toBoolFlag(info?.vip) || toBoolFlag(info?.isVip);
    const signature = String(info?.signature ?? info?.sign ?? '').trim();
    const teamLogo = info?.teamLogo ? normalizeUrl(String(info.teamLogo)) : '';
    const channelId = String(info?.channelId ?? '').trim();
    const createAt = toTimestampMs(entry?.createAt ?? entry?.createdAt ?? entry?.time ?? 0);

    const following =
      kind === 'following'
        ? true
        : toBoolFlag(entry?.myFriend ?? entry?.isFriend ?? entry?.isFollow ?? entry?.mutual);
    const followedBy =
      kind === 'followers'
        ? true
        : toBoolFlag(entry?.myFollower ?? entry?.isFollower ?? entry?.mutual);

    items.push({
      userId,
      nickname: nickname || `用户 ${userId}`,
      avatar,
      level,
      vip,
      isStar,
      userRole,
      signature,
      teamLogo,
      channelId: channelId === '0' ? '' : channelId,
      createAt,
      following,
      followedBy,
      mutual: following && followedBy,
    });
  }

  const rawNext = content?.next ?? content?.nextId ?? res?.next ?? 0;
  const nextStr = String(rawNext ?? '').trim();
  const nextCursor =
    items.length > 0 && nextStr && nextStr !== '0' && nextStr !== '-1' ? nextStr : '';

  return { items, nextCursor };
}

export function mergeSocialRelationPages(
  prev: ReadonlyArray<SocialRelationItem>,
  incoming: ReadonlyArray<SocialRelationItem>,
): SocialRelationItem[] {
  if (!prev.length) return [...incoming];
  const out = [...prev];
  const idxMap = new Map<string, number>();
  for (let i = 0; i < out.length; i += 1) {
    idxMap.set(out[i].userId, i);
  }
  for (const item of incoming) {
    const existingIdx = idxMap.get(item.userId);
    if (existingIdx !== undefined) {
      out[existingIdx] = item;
    } else {
      idxMap.set(item.userId, out.length);
      out.push(item);
    }
  }
  return out;
}

export function applyFollowChangeToLists(
  followingList: ReadonlyArray<SocialRelationItem>,
  followersList: ReadonlyArray<SocialRelationItem>,
  target: SocialRelationItem,
  nextFollowing: boolean,
): {
  followingList: SocialRelationItem[];
  followersList: SocialRelationItem[];
} {
  const uid = target.userId;
  const updatedFollowers = followersList.map((item) => {
    if (item.userId !== uid) return item;
    const mutual = nextFollowing && item.followedBy;
    return { ...item, following: nextFollowing, mutual };
  });

  let updatedFollowing: SocialRelationItem[];
  if (nextFollowing) {
    const existing = followingList.find((item) => item.userId === uid);
    if (existing) {
      updatedFollowing = followingList.map((item) =>
        item.userId === uid
          ? {
              ...item,
              following: true,
              followedBy: item.followedBy || target.followedBy,
              mutual: item.followedBy || target.followedBy,
            }
          : item,
      );
    } else {
      const followedBy =
        target.followedBy || followersList.some((item) => item.userId === uid);
      updatedFollowing = [
        {
          ...target,
          following: true,
          followedBy,
          mutual: followedBy,
          createAt: Date.now(),
        },
        ...followingList,
      ];
    }
  } else {
    updatedFollowing = followingList.filter((item) => item.userId !== uid);
  }

  return {
    followingList: updatedFollowing,
    followersList: updatedFollowers,
  };
}

export function filterSocialRelations(
  items: ReadonlyArray<SocialRelationItem>,
  options: {
    filter: SocialRelationFilter;
    query: string;
    membersByUserId?: ReadonlyMap<string, Member>;
  },
): SocialRelationItem[] {
  const { filter, membersByUserId } = options;
  const kw = String(options.query || '')
    .trim()
    .toLowerCase();

  return items.filter((item) => {
    if (filter === 'idol' && !item.isStar) return false;
    if (filter === 'fan' && item.isStar) return false;
    if (filter === 'mutual' && !item.mutual) return false;
    if (filter === 'unfollowed' && item.following) return false;

    if (!kw) return true;
    const hay = `${item.nickname} ${item.userId} ${item.signature}`.toLowerCase();
    if (hay.includes(kw)) return true;
    const member = membersByUserId?.get(item.userId);
    if (member && memberSearchText(member).includes(kw)) return true;
    return false;
  });
}
