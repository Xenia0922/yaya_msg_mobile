import { Platform } from 'react-native';
import pocketApi from '../api/pocket48';
import { normalizeUrl, pickText, unwrapList } from '../utils/data';

export interface OpenLiveStreamOption {
  name: string;
  url: string;
  streamType: number;
  vipShow: boolean;
  isHls: boolean;
}

export interface ActiveOpenLiveItem {
  liveId: string;
  title: string;
  subTitle: string;
  cover: string;
  groupTag: string;
  teamNames: string[];
  status: number;
  stime: number;
  crm: string;
  playStreams: OpenLiveStreamOption[];
}

export interface ResolvedOpenLiveDetail {
  liveId: string;
  roomId: string;
  title: string;
  cover: string;
  crm: string;
  status: number;
  playStreams: OpenLiveStreamOption[];
  raw: any;
}

const GROUP_ID_TAG_MAP: Record<number, string> = {
  10: 'SNH48',
  11: 'BEJ48',
  12: 'GNZ48',
  14: 'CKG48',
  21: 'CGT48',
};

const GROUP_TAG_RE = /(SNH48|GNZ48|BEJ48|CKG48|CGT48)/i;
const CACHE_TTL_MS = 20_000;

let cachedLives: { at: number; items: ActiveOpenLiveItem[] } | null = null;
let inflightLives: Promise<ActiveOpenLiveItem[]> | null = null;
let livesSeq = 0;

function isHlsUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.includes('.m3u8') || lower.includes('format=hls') || /\/hls\b/i.test(lower);
}

function isFlvUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.includes('.flv') || lower.includes('format=flv');
}

function isRtmpUrl(url: string): boolean {
  return /^rtmps?:\/\//i.test(url);
}

function defaultStreamName(streamType: number): string {
  if (streamType >= 2) return '超清';
  if (streamType === 1) return '高清';
  return '流畅';
}

function scoreOpenLiveStream(opt: OpenLiveStreamOption): number {
  const lower = opt.url.toLowerCase();
  const freeDirectBonus = !opt.vipShow && Boolean(opt.url) ? 10000 : 0;
  const vipPenalty = opt.vipShow ? -500 : 0;
  if (Platform.OS === 'ios') {
    if (opt.isHls) return freeDirectBonus + vipPenalty + 1000 + opt.streamType * 10;
    if (!opt.url && opt.vipShow) return vipPenalty + 200 + opt.streamType * 10;
    if (isRtmpUrl(lower) || isFlvUrl(lower))
      return freeDirectBonus + vipPenalty - 100 + opt.streamType;
    return freeDirectBonus + vipPenalty + 100 + opt.streamType * 10;
  }
  if (isFlvUrl(lower)) return freeDirectBonus + vipPenalty + 1000 + opt.streamType * 10;
  if (opt.isHls) return freeDirectBonus + vipPenalty + 800 + opt.streamType * 10;
  if (isRtmpUrl(lower)) return freeDirectBonus + vipPenalty + 600 + opt.streamType * 10;
  if (!opt.url && opt.vipShow) return vipPenalty + 200 + opt.streamType * 10;
  return freeDirectBonus + vipPenalty + 500 + opt.streamType * 10;
}

export function extractOpenLiveStreams(detail: any): OpenLiveStreamOption[] {
  const root = detail?.content || detail?.data || detail || {};
  const rawList: any[] = Array.isArray(root?.playStreams)
    ? root.playStreams
    : Array.isArray(detail?.content?.playStreams)
      ? detail.content.playStreams
      : Array.isArray(detail?.playStreams)
        ? detail.playStreams
        : [];

  const options: OpenLiveStreamOption[] = [];
  const seen = new Set<string>();

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const rawUrl = pickText(entry, ['streamPath', 'playStreamPath', 'url', 'playUrl', 'path']);
    const url = rawUrl ? normalizeUrl(rawUrl) : '';
    const streamType = Number(entry.streamType ?? entry.type ?? 0) || 0;
    const vipShow =
      entry.vipShow === true ||
      entry.vipShow === 1 ||
      String(entry.vipShow).toLowerCase() === 'true';
    if (!url && !vipShow) continue;
    const dedupeKey = url ? `url:${url}` : `vip:${streamType}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const name =
      String(entry.streamName || entry.name || entry.title || entry.qualityName || '').trim() ||
      defaultStreamName(streamType);
    options.push({
      name,
      url,
      streamType,
      vipShow,
      isHls: url ? isHlsUrl(url) : false,
    });
  }

  if (!options.length) {
    const fallbackUrl = normalizeUrl(
      pickText(root, ['playStreamPath', 'streamPath', 'playUrl', 'url']),
    );
    if (fallbackUrl) {
      options.push({
        name: defaultStreamName(1),
        url: fallbackUrl,
        streamType: 1,
        vipShow: false,
        isHls: isHlsUrl(fallbackUrl),
      });
    }
  }

  return options.sort((a, b) => scoreOpenLiveStream(b) - scoreOpenLiveStream(a));
}

function extractTeamNames(item: any): string[] {
  const names: string[] = [];
  const rawList = item?.teamList || item?.teams || item?.userInfo?.teamList;
  if (Array.isArray(rawList)) {
    for (const entry of rawList) {
      const label =
        typeof entry === 'string'
          ? entry.trim()
          : String(entry?.teamName || entry?.groupName || entry?.name || '').trim();
      if (label && !names.includes(label)) names.push(label);
    }
  }
  const single = String(item?.teamName || item?.userTeam?.teamName || '').trim();
  if (single && !names.includes(single)) names.push(single);
  return names;
}

const TEAM_TO_GROUP_MAP: Record<string, string> = {
  SII: 'SNH48',
  NII: 'SNH48',
  HII: 'SNH48',
  X: 'SNH48',
  FT: 'SNH48',
  G: 'GNZ48',
  NIII: 'GNZ48',
  Z: 'GNZ48',
  B: 'BEJ48',
  E: 'BEJ48',
  J: 'BEJ48',
  C: 'CKG48',
  K: 'CKG48',
  CII: 'CGT48',
  GII: 'CGT48',
};

export function inferOpenLiveGroupTag(item: any): string {
  if (!item || typeof item !== 'object') return '';
  const teamNames = extractTeamNames(item);
  const candidates: string[] = [
    ...teamNames,
    String(item.title || ''),
    String(item.subTitle || item.subtitle || ''),
    String(item.groupName || ''),
    String(item.userInfo?.groupName || ''),
    String(item.userInfo?.teamName || ''),
    String(item.userInfo?.nickname || item.userInfo?.nickName || ''),
  ];
  for (const text of candidates) {
    const m = text.match(GROUP_TAG_RE);
    if (m?.[1]) return m[1].toUpperCase();
  }
  const rawTeams = Array.isArray(item.teamList)
    ? item.teamList
    : Array.isArray(item.teams)
      ? item.teams
      : [];
  for (const entry of rawTeams) {
    const gid = Number(entry?.groupId ?? 0);
    if (gid && GROUP_ID_TAG_MAP[gid]) return GROUP_ID_TAG_MAP[gid];
  }
  const groupId = Number(item.groupId ?? item.userInfo?.groupId ?? 0);
  if (groupId && GROUP_ID_TAG_MAP[groupId]) return GROUP_ID_TAG_MAP[groupId];
  for (const text of [
    ...teamNames,
    String(item.subTitle || item.subtitle || ''),
    String(item.title || ''),
  ]) {
    const tm = text.match(/\bTEAM\s+(SII|NII|HII|NIII|CII|GII|FT|X|G|Z|B|E|J|C|K)\b/i);
    if (tm?.[1]) {
      const mapped = TEAM_TO_GROUP_MAP[tm[1].toUpperCase()];
      if (mapped) return mapped;
    }
  }
  return '';
}

function isLiveOpenLiveItem(raw: any): boolean {
  if (!raw || typeof raw !== 'object') return false;
  if (
    raw.isRecord === 1 ||
    raw.isRecord === true ||
    raw.record === true ||
    raw.record === 1 ||
    raw.review === true ||
    raw.isReplay === true ||
    raw.isReplay === 1 ||
    raw.isEnd === true ||
    raw.isEnded === true
  ) {
    return false;
  }
  // Pocket48 OpenLive official status enum (C6558):
  // 1 = upcoming / not started (playStreams: []), 2 = LIVE, 4 = ended / replay.
  const rawStatus = raw.status ?? raw.liveStatus;
  const st =
    rawStatus === undefined || rawStatus === null || rawStatus === '' ? NaN : Number(rawStatus);
  if (Number.isFinite(st)) {
    return st === 2;
  }
  return raw.isLiving === true || raw.isLive === true || raw.living === true;
}

export async function fetchActiveOpenLives(force = false): Promise<ActiveOpenLiveItem[]> {
  const now = Date.now();
  if (!force && cachedLives && now - cachedLives.at < CACHE_TTL_MS) {
    return cachedLives.items;
  }
  if (!force && inflightLives) {
    return inflightLives;
  }

  const seq = ++livesSeq;
  const req = (async () => {
    const res = await pocketApi.getOpenLivePublicList({ groupId: 0, next: 0, record: false });
    const rawList = unwrapList(res, [
      'content.liveList',
      'content.list',
      'content.data',
      'content.records',
      'data.liveList',
      'liveList',
      'list',
      'data',
    ]);
    const items: ActiveOpenLiveItem[] = [];
    const seen = new Set<string>();
    for (const raw of rawList) {
      if (!isLiveOpenLiveItem(raw)) continue;
      const liveId = String(pickText(raw, ['liveId', 'id', 'live_id'], '')).trim();
      if (!liveId || seen.has(liveId)) continue;
      seen.add(liveId);
      const teamNames = extractTeamNames(raw);
      items.push({
        liveId,
        title: pickText(raw, ['title', 'liveTitle', 'liveRoomTitle', 'subject'], ''),
        subTitle: pickText(raw, ['subTitle', 'subtitle', 'desc', 'liveSubTitle'], ''),
        cover: normalizeUrl(
          pickText(
            raw,
            ['coverPath', 'liveCover', 'cover', 'coverUrl', 'picPath', 'picturePath', 'imageUrl'],
            '',
          ),
        ),
        groupTag: inferOpenLiveGroupTag(raw),
        teamNames,
        status: Number(raw?.status ?? raw?.liveStatus ?? 2) || 2,
        stime: Number(raw?.stime ?? raw?.startTime ?? raw?.start_time ?? raw?.ctime ?? 0) || 0,
        crm: String(raw?.crm || ''),
        playStreams: extractOpenLiveStreams(raw),
      });
    }
    if (seq === livesSeq) {
      cachedLives = { at: Date.now(), items };
    }
    return items;
  })().finally(() => {
    if (seq === livesSeq && inflightLives === req) {
      inflightLives = null;
    }
  });
  inflightLives = req;
  return req;
}

export async function resolveOpenLiveDetail(liveId: string): Promise<ResolvedOpenLiveDetail> {
  const id = String(liveId || '').trim();
  if (!id) throw new Error('缺少公演 ID');
  const raw = await pocketApi.getOpenLiveOne(id);
  const content = (raw?.content || raw?.data || raw || {}) as Record<string, any>;
  return {
    liveId: String(content.liveId || id),
    roomId: String(content.roomId || content.chatroomId || content.chatRoomId || '').trim(),
    title: pickText(content, ['title', 'liveTitle', 'subTitle', 'liveRoomTitle'], ''),
    cover: normalizeUrl(
      pickText(content, ['coverPath', 'liveCover', 'cover', 'coverUrl', 'picPath'], ''),
    ),
    crm: String(content.crm || ''),
    status: Number(content.status ?? content.liveStatus ?? 0) || 0,
    playStreams: extractOpenLiveStreams(raw),
    raw,
  };
}

export async function findMatchingOpenLive(groupHint: string): Promise<ActiveOpenLiveItem | null> {
  const hint = String(groupHint || '').trim();
  if (!hint) return null;
  const list = await fetchActiveOpenLives();
  if (!list.length) return null;

  const upperHint = hint.toUpperCase();
  const groupMatch = upperHint.match(GROUP_TAG_RE);
  const targetGroup = groupMatch?.[1] || '';

  const scored = list
    .map((item) => {
      let score = 0;
      if (targetGroup && item.groupTag.toUpperCase() === targetGroup) score += 100;
      if (item.teamNames.some((n) => n.toUpperCase().includes(upperHint))) score += 60;
      if (item.title.toUpperCase().includes(upperHint)) score += 40;
      if (item.subTitle.toUpperCase().includes(upperHint)) score += 20;
      if (score > 0 && item.status === 2) score += 5;
      if (score > 0 && item.playStreams.length > 0) score += 3;
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored[0]?.item || null;
}
