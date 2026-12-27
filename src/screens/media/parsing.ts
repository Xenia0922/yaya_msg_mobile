import { normalizeUrl, pickText, unwrapList } from '../../utils/data';
import { formatTimestamp } from '../../utils/format';
import { translate } from '../../i18n';
import type { VODItem } from '../../types';
import type { MediaDateRange } from '../../utils/mediaCalendar';
import pocketApi from '../../api/pocket48';
import { logInfo } from '../../utils/runtimeLog';

export const GRID_COVER_THUMB = 700;

export const PLAY_URL_FIELDS = [
  'playStreamPath',
  'playUrlPath',
  'playPathUrl',
  'streamUrl',
  'streamURL',
  'playUrl',
  'urlPath',
  'playPath',
  'streamPath',
  'path',
  'src',
  'pullStreamPath',
  'liveStreamPath',
  'livePlayStreamPath',
  'streamPathHd',
  'streamPathHigh',
  'streamPathNormal',
  'streamPathOrigin',
  'url',
  'liveUrl',
  'm3u8Url',
  'flvUrl',
  'hlsUrl',
  'videoUrl',
  'recordUrl',
  'mediaUrl',
  'filePath',
  'content.playStreamPath',
  'content.playUrlPath',
  'content.playPathUrl',
  'content.streamUrl',
  'content.playUrl',
  'content.playPath',
  'content.streamPath',
  'content.pullStreamPath',
  'content.liveStreamPath',
  'content.livePlayStreamPath',
  'content.url',
  'data.playStreamPath',
  'data.playUrlPath',
  'data.playPathUrl',
  'data.streamUrl',
  'data.playUrl',
  'data.playPath',
  'data.streamPath',
  'data.pullStreamPath',
  'data.liveStreamPath',
  'data.livePlayStreamPath',
  'data.url',
  'content.playStreams.0.streamPath',
  'data.playStreams.0.streamPath',
];

export function streamScore(url: string): number {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8') || lower.includes('format=hls')) return 100;
  if (lower.startsWith('https://') && lower.includes('.flv')) return 60;
  if (lower.startsWith('http://') && lower.includes('.flv')) return 50;
  if (lower.startsWith('rtmp://')) return 20;
  return 40;
}

function isIosRuntime(): boolean {
  try {
    return (require('react-native') as { Platform?: { OS?: string } })?.Platform?.OS === 'ios';
  } catch {
    return false;
  }
}

export function liveStreamScore(url: string): number {
  const lower = url.toLowerCase();
  if (isIosRuntime()) {
    if (lower.includes('.m3u8') || lower.includes('format=hls')) return 200;
    if (lower.startsWith('rtmp://') || lower.startsWith('rtmps://') || lower.includes('.flv'))
      return -100;
    if (lower.includes('hls')) return 200;
    return streamScore(url);
  }
  if (lower.startsWith('rtmp://')) return 120;
  if (lower.startsWith('https://') && lower.includes('.flv')) return 105;
  if (lower.startsWith('http://') && lower.includes('.flv')) return 95;
  if (lower.includes('.m3u8') || lower.includes('format=hls')) return 80;
  return streamScore(url);
}

export function buildMediaSearchText(item: any): { text: string; digits: string } {
  const ts = formatTimestamp(item.startTime);
  const d = new Date(String(item.startTime || '').replace(/-/g, '/'));
  let padded = '';
  let loose = '';
  if (!Number.isNaN(d.getTime())) {
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const hh = d.getHours();
    const mm = d.getMinutes();
    const ss = d.getSeconds();
    padded = `${y}${String(m).padStart(2, '0')}${String(day).padStart(2, '0')}${String(hh).padStart(2, '0')}${String(mm).padStart(2, '0')}${String(ss).padStart(2, '0')}`;
    loose = `${y}${m}${day}${hh}${mm}${ss}`;
  }
  const text = [item.title, item.nickname, item.liveRoomTitle, String(item.liveId || ''), ts]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const digits = [ts.replace(/\D/g, ''), padded, loose].filter(Boolean).join('');
  return { text, digits };
}

export function mediaStartTimeMs(startTime: unknown): number {
  if (startTime === null || startTime === undefined || startTime === '') return 0;
  let v: unknown = startTime;
  if (typeof v === 'string') {
    const s = v.trim();
    if (!s) return 0;
    if (/^\d{10}$/.test(s)) v = Number(s) * 1000;
    else if (/^\d{13}$/.test(s)) v = Number(s);
    else if (/^\d+$/.test(s)) v = Number(s);
    else v = s.replace(/-/g, '/');
  }
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v <= 0) return 0;
    return v < 1e10 ? v * 1000 : v;
  }
  const ms = new Date(String(v)).getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export function dateDayStartMs(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function isDateObject(value: Date | MediaDateRange): value is Date {
  return (
    value instanceof Date ||
    (typeof (value as any)?.getTime === 'function' && !('start' in (value as any)))
  );
}

export function matchesMediaDateFilter(
  startTime: unknown,
  dateFilter: Date | MediaDateRange | null,
): boolean {
  if (!dateFilter) return true;
  const ms = mediaStartTimeMs(startTime);
  if (!ms) return false;
  const startDate = isDateObject(dateFilter) ? dateFilter : dateFilter.start;
  const endDate = isDateObject(dateFilter) ? dateFilter : dateFilter.end;
  const startMs = dateDayStartMs(startDate);
  const endMs = dateDayStartMs(endDate);
  const rangeStart = Math.min(startMs, endMs);
  const rangeEndDate = new Date(Math.max(startMs, endMs));
  const rangeEndExclusive = new Date(
    rangeEndDate.getFullYear(),
    rangeEndDate.getMonth(),
    rangeEndDate.getDate() + 1,
  ).getTime();
  return ms >= rangeStart && ms < rangeEndExclusive;
}

export function normalizeMediaMemberName(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:snh48|gnz48|bej48|ckg48|cgt48)[-_ ]/i, '');
}

export function matchesSelectedMember(
  item: any,
  member: {
    id?: string | number;
    userId?: string | number;
    memberId?: string | number;
    account?: string | number;
    ownerName?: string;
  },
): boolean {
  if (!item || !member) return false;
  const memberIds = [member.id, member.userId, member.memberId, member.account]
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
  const itemOwnerId = String(
    item.userId ||
      item.ownerId ||
      item.memberId ||
      item.userInfo?.userId ||
      item.userInfo?.id ||
      item.user?.userId ||
      item.owner?.userId ||
      item.memberInfo?.userId ||
      item.hostId ||
      '',
  ).trim();
  if (itemOwnerId && memberIds.length > 0) {
    return memberIds.includes(itemOwnerId);
  }
  const memberNick = normalizeMediaMemberName(String(member.ownerName || ''));
  const itemNick = normalizeMediaMemberName(
    String(item.nickname || item.nickName || item.userInfo?.nickname || ''),
  );
  return Boolean(memberNick && itemNick && memberNick === itemNick);
}

export function shouldAutoPaginateMedia(params: {
  tab: 'live' | 'vod';
  hasMore: boolean;
  loading: boolean;
  search: string;
  dateFilter: Date | MediaDateRange | null;
  selectedMember: boolean;
  groupId: number;
  followReadyForCursor: boolean;
  items: Array<{ startTime?: unknown; ctime?: unknown }>;
  scannedPages: number;
  maxPages: number;
}): boolean {
  const {
    tab,
    hasMore,
    loading,
    search,
    dateFilter,
    selectedMember,
    groupId,
    followReadyForCursor,
    items,
    scannedPages,
    maxPages,
  } = params;
  if (loading || !hasMore || tab !== 'vod') return false;
  if (scannedPages >= maxPages) return false;
  if (groupId === -1 && !selectedMember && !followReadyForCursor) return false;

  if (dateFilter) {
    if (!items.length) return true;
    const startDate = isDateObject(dateFilter) ? dateFilter : dateFilter.start;
    const endDate = isDateObject(dateFilter) ? dateFilter : dateFilter.end;
    const targetDayStart = Math.min(dateDayStartMs(startDate), dateDayStartMs(endDate));
    let oldestMs = Infinity;
    for (const item of items) {
      const ms = mediaStartTimeMs(item?.startTime ?? item?.ctime);
      if (ms > 0 && ms < oldestMs) oldestMs = ms;
    }
    if (oldestMs < Infinity && oldestMs < targetDayStart) return false;
    return true;
  }

  if (groupId === -1 && !selectedMember) return followReadyForCursor;
  if (search.trim()) return true;
  return false;
}

export function dateKeyOf(startTime: any): string {
  const ms = mediaStartTimeMs(startTime);
  if (!ms) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function pickPlayableUrls(raw: any, preferLive = false): string[] {
  const candidates: string[] = [];
  const direct = normalizeUrl(pickText(raw, PLAY_URL_FIELDS));
  if (direct) candidates.push(direct);
  const streamList = unwrapList(raw, [
    'streams',
    'playStreams',
    'liveStreams',
    'urls',
    'content.streams',
    'content.playStreams',
    'content.urls',
    'data.streams',
    'data.playStreams',
    'content.liveStreams',
    'content.streamList',
    'content.playStreamList',
    'data.liveStreams',
    'data.streamList',
    'data.playStreamList',
    'data.urls',
  ]);
  for (const stream of streamList) {
    const url = normalizeUrl(pickText(stream, PLAY_URL_FIELDS));
    if (url) candidates.push(url);
  }
  const score = preferLive ? liveStreamScore : streamScore;
  return Array.from(new Set(candidates.filter(Boolean))).sort((a, b) => score(b) - score(a));
}

export function pickPlayableUrl(raw: any): string {
  return pickPlayableUrls(raw)[0] || '';
}

export function isSharePageUrl(u: string): boolean {
  return /\.html(\?|$)/i.test(u) || u.includes('h5.48.cn');
}

export async function resolveSharePlayableUrls(
  urls: string[],
  preferLive: boolean,
): Promise<{ urls: string[]; error?: string }> {
  if (!urls.length || !urls.every((u) => isSharePageUrl(String(u)))) return { urls };
  const shareId = /[?&]id=(\d+)/.exec(String(urls[0]))?.[1] || '';
  try {
    logInfo(
      `[player] share page detected id=${shareId} url=${String(urls[0]).slice(0, 120)}`,
      'player.core',
    );
  } catch {}
  if (!shareId) return { urls: [], error: '该录播暂时无法播放' };

  try {
    const json: any = await pocketApi.getLiveOne(shareId);
    const directUrl =
      json?.content?.playStreamPath || json?.content?.playUrl || json?.data?.playStreamPath || '';
    const normalizedDirect = directUrl ? normalizeUrl(String(directUrl)) : '';
    if (normalizedDirect) {
      try {
        logInfo(
          `[player] share page resolved id=${shareId} url=${normalizedDirect.slice(0, 120)}`,
          'player.core',
        );
      } catch {}
      return { urls: [normalizedDirect] };
    }
  } catch (e: any) {
    try {
      logInfo(`[player] share page direct fetch failed: ${e?.message || String(e)}`, 'player.core');
    } catch {}
  }
  const byOpen = await pocketApi.getOpenLiveOne(shareId).catch(() => null);
  let resolved = pickPlayableUrls(byOpen, preferLive);
  if (!resolved.length) {
    const byLive = await pocketApi.getLiveOne(shareId).catch(() => null);
    resolved = pickPlayableUrls(byLive, preferLive);
  }
  return resolved.length ? { urls: resolved } : { urls: [], error: '该录播暂时无法播放' };
}

export async function resolveMediaPlayableUrls(
  item: any,
  preferLive: boolean,
): Promise<{ urls: string[]; detail: any; unavailable?: boolean }> {
  let urls = pickPlayableUrls(item, preferLive);
  const shareResolved = await resolveSharePlayableUrls(urls, preferLive);
  if (shareResolved.error && !urls.some((u) => !isSharePageUrl(String(u)))) {
    return { urls: [], detail: item, unavailable: true };
  }
  urls = shareResolved.urls;
  let detail: any = item;
  if (item?.liveId) {
    const liveDetail = await pocketApi.getLiveOne(item.liveId).catch(() => null);
    if (liveDetail) detail = liveDetail;
    urls = [...pickPlayableUrls(liveDetail, preferLive), ...urls];
    if (!urls.filter(Boolean).length) {
      const openDetail = await pocketApi.getOpenLiveOne(item.liveId).catch(() => null);
      if (openDetail) detail = openDetail;
      urls = [...pickPlayableUrls(openDetail, preferLive), ...urls];
    }
    const detailShareResolved = await resolveSharePlayableUrls(urls, preferLive);
    if (detailShareResolved.error && !urls.some((u) => !isSharePageUrl(String(u)))) {
      return { urls: [], detail, unavailable: true };
    }
    urls = detailShareResolved.urls;
  }
  const scorer = preferLive ? liveStreamScore : streamScore;
  return {
    urls: Array.from(new Set(urls.filter(Boolean))).sort((a, b) => scorer(b) - scorer(a)),
    detail,
  };
}

export function normalizeLiveList(res: any): VODItem[] {
  const source = unwrapList(res, [
    'content.liveList',
    'content.list',
    'content.data',
    'content.records',
    'data.liveList',
    'liveList',
    'list',
    'data',
  ]);

  return source.map((raw: any, index: number) => {
    const startTime =
      raw.startTime ||
      raw.stime ||
      raw.start_time ||
      raw.ctime ||
      raw.liveStartTime ||
      raw.beginTime;
    const title = pickText(raw, ['title', 'liveTitle', 'liveRoomTitle', 'roomName', 'subject'], '');
    const nickname = pickText(raw, [
      'nickname',
      'nickName',
      'userInfo.nickname',
      'userInfo.nickName',
      'ownerName',
    ]);
    const ownerKey = pickText(raw, ['userId', 'ownerId', 'memberId', 'userInfo.userId'], nickname);
    const rawPlayPath = normalizeUrl(
      pickText(raw, ['playStreamPath', 'playPath', 'playUrl', 'url'], ''),
    );
    const fallbackLiveId =
      [String(startTime || ''), ownerKey, title, rawPlayPath].filter(Boolean).join(':') ||
      `row-${index}`;

    return {
      ...raw,
      liveId: String(pickText(raw, ['liveId', 'id', 'live_id', 'roomId'], fallbackLiveId)),
      title: title || translate('无标题'),
      liveRoomTitle: pickText(raw, ['liveRoomTitle', 'title', 'liveTitle']),
      nickname,
      startTime,
      endTime: raw.endTime || raw.etime || raw.end_time || raw.liveEndTime,
      liveCover: normalizeUrl(
        pickText(raw, [
          'liveCover',
          'coverPath',
          'cover',
          'coverUrl',
          'picPath',
          'picturePath',
          'imageUrl',
          'poster',
          'thumb',
          'userInfo.avatar',
        ]),
      ),
      coverPath: normalizeUrl(pickText(raw, ['coverPath', 'cover', 'coverUrl'])),
      playUrl: pickPlayableUrl(raw),
      playPath: normalizeUrl(pickText(raw, ['playPath', 'playUrl', 'url'])),
      liveType: Number(pickText(raw, ['liveType', 'type', 'mediaType'], '1')),
      screenDirection: Number(pickText(raw, ['screenDirection', 'orientation'], '0')),
    };
  }) as VODItem[];
}

export async function findLiveItemInLists(liveId: string, record: boolean) {
  const calls: Promise<any>[] = [
    pocketApi.getLiveList({ record, debug: true, next: 0, size: 100 }),
    pocketApi.getOpenLivePublicList({ record, next: 0 }),
  ];
  for (const p of calls) {
    try {
      const res = await p;
      const list = unwrapList(res, [
        'content.liveList',
        'content.list',
        'data.liveList',
        'liveList',
        'list',
        'data',
      ]);
      const found = list.find(
        (it: any) => String(it.liveId || it.id || it.live_id || '') === String(liveId),
      );
      if (found) return found;
    } catch {}
  }
  return null;
}

export function mergeUniqueLiveItems(prev: VODItem[], next: VODItem[]) {
  const seen = new Set(
    prev.map((item: any, index) => String(item.liveId || item.id || item.title || index)),
  );
  const merged = [...prev];
  for (const item of next as any[]) {
    const key = String(item.liveId || item.id || item.title || merged.length);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

export function normalizeLiveRank(res: any): any[] {
  let list = unwrapList(res, [
    'content.rankList',
    'content.userRankList',
    'content.userRankingList',
    'content.contributionList',
    'content.list',
    'content.data',
    'content.data.list',
    'content.data.rankList',
    'data.rankList',
    'data.userRankList',
    'data.userRankingList',
    'data.contributionList',
    'data.list',
    'rankList',
    'userRankList',
    'userRankingList',
    'contributionList',
    'list',
  ]);
  if (!list.length) {
    const content = res?.content || res?.data || res;
    if (content && typeof content === 'object') {
      const found: any[] = [];
      const walk = (node: any, depth = 0) => {
        if (!node || depth > 5) return;
        if (Array.isArray(node)) {
          node.forEach((item) => walk(item, depth + 1));
          return;
        }
        if (typeof node !== 'object') return;
        const hasUser = pickText(node, [
          'nickName',
          'nickname',
          'userName',
          'name',
          'userInfo.nickname',
          'userInfo.nickName',
          'user.nickname',
          'user.nickName',
        ]);
        const hasValue = pickText(node, [
          'score',
          'total',
          'cost',
          'money',
          'giftValue',
          'value',
          'amount',
          'contribution',
          'count',
          'giftNum',
        ]);
        if (hasUser || hasValue || node.userInfo || node.user) found.push(node);
        Object.values(node).forEach((value) => walk(value, depth + 1));
      };
      walk(content);
      list = found;
    }
  }
  return list.map((item: any, index: number) => ({
    ...item,
    userId: pickText(item, [
      'userId',
      'uid',
      'id',
      'account',
      'userInfo.userId',
      'userInfo.id',
      'user.userId',
      'user.id',
      'user.userIdStr',
      'user.userAccount',
      'memberInfo.userId',
      'memberInfo.id',
    ]),
    rank: Number(item.rank || item.no || item.index || index + 1),
    name: pickText(
      item,
      [
        'nickName',
        'nickname',
        'userName',
        'name',
        'senderName',
        'userInfo.nickName',
        'userInfo.nickname',
        'userInfo.name',
        'user.nickName',
        'user.nickname',
        'user.userName',
        'user.name',
        'memberInfo.nickName',
        'memberInfo.nickname',
      ],
      '\u7528\u6237 ' + (index + 1),
    ),
    avatar: normalizeUrl(
      pickText(item, [
        'avatar',
        'headImg',
        'picPath',
        'userInfo.avatar',
        'userInfo.headImg',
        'user.avatar',
        'user.headImg',
        'user.userAvatar',
        'memberInfo.avatar',
      ]),
    ),
    value: pickText(
      item,
      [
        'score',
        'total',
        'cost',
        'money',
        'giftValue',
        'value',
        'amount',
        'contribution',
        'count',
        'giftNum',
      ],
      '',
    ),
  }));
}

export function rankNameIsFallback(row: any, index: number) {
  const name = String(row.name || '').trim();
  const fallbackPrefix = '\u7528\u6237';
  return (
    !name ||
    name === `${fallbackPrefix} ${index + 1}` ||
    new RegExp(`^${fallbackPrefix}\\s*\\d+$`).test(name)
  );
}
export function profileFromUserRes(res: any) {
  const info =
    res?.content?.userInfo ||
    res?.content?.user ||
    res?.content ||
    res?.data?.userInfo ||
    res?.data?.user ||
    res?.data ||
    res ||
    {};
  return {
    name: pickText(info, [
      'nickName',
      'nickname',
      'userName',
      'name',
      'profile.nickName',
      'profile.nickname',
      'userInfo.nickName',
      'userInfo.nickname',
      'user.nickName',
      'user.nickname',
      'user.userName',
    ]),
    avatar: normalizeUrl(
      pickText(info, [
        'avatar',
        'headImg',
        'headUrl',
        'picPath',
        'profile.avatar',
        'profile.headImg',
        'userInfo.avatar',
        'userInfo.headImg',
        'user.avatar',
        'user.headImg',
        'user.userAvatar',
      ]),
    ),
  };
}

export function giftName(gift: any): string {
  return String(gift.giftName || gift.name || translate('未知礼物'));
}

export function giftCost(gift: any): number {
  return Number(gift.money ?? gift.cost ?? gift.canSendNum ?? 0) || 0;
}

export function giftImage(gift: any): string {
  return normalizeUrl(gift.picPath || gift.icon || gift.giftPic || gift.url || '');
}

export function acceptUserId(item: any): string {
  return String(
    item?.userInfo?.userId ||
      item?.user?.userId ||
      item?.userId ||
      item?.ownerId ||
      item?.memberId ||
      '',
  );
}
