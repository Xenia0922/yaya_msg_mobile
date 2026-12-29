import type { RoomMessageWire } from '../types';

export interface RoomCacheEntryMeta {
  cacheKey: string;
  channelId: string;
  scope: 'idol' | 'all';
  memberId?: string;
  lastAccessedAt: number;
  updatedAt: number;
  messageCount: number;
  bytes: number;
  latestMsgTime: number;
  previewMsg?: RoomMessageWire | null;
  previewIsIdol?: boolean;
}

function toEpochMs(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw < 10_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  const s = String(raw).trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const num = Number(s);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return num < 10_000_000_000 ? Math.round(num * 1000) : Math.round(num);
  }
  const parsed = Date.parse(s.includes('-') && !s.includes('T') ? s.replace(/-/g, '/') : s);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function extractRoomMessageTimeMs(msg: RoomMessageWire | null | undefined): number {
  if (!msg || typeof msg !== 'object') return 0;
  const r = msg as Record<string, unknown>;
  const keys = [
    'msgTime',
    'messageTime',
    'ctime',
    'time',
    'lastMsgTime',
    'lastTime',
    'sendTime',
    'createTime',
    'timestamp',
  ];
  for (const k of keys) {
    const ms = toEpochMs(r[k]);
    if (ms > 0) return ms;
  }
  return 0;
}

export function collectStableIds(msg: RoomMessageWire | null | undefined): string[] {
  if (!msg || typeof msg !== 'object') return [];
  const r = msg as Record<string, unknown>;
  const fields = [
    'msgIdClient',
    'msgidClient',
    'clientMsgId',
    'uuid',
    'msgUuid',
    'msgId',
    'messageId',
    'id',
    'msgIdServer',
    'msgidServer',
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of fields) {
    const v = r[f];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (!s) continue;
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
    if (/^[0-9a-f-]{32,36}$/i.test(s)) {
      const compact = s.replace(/-/g, '').toLowerCase();
      if (compact.length === 32 && !seen.has(compact)) {
        seen.add(compact);
        out.push(compact);
      }
    }
  }
  return out;
}

export function roomMessageStableKey(msg: RoomMessageWire | null | undefined): string {
  if (!msg || typeof msg !== 'object') return '';
  const ids = collectStableIds(msg);
  if (ids.length > 0) return ids[0];
  const ts = extractRoomMessageTimeMs(msg);
  const r = msg as Record<string, unknown>;
  const sender = String(
    r.senderUserId || r.senderId || r.fromUserId || r.uid || r.senderName || '',
  );
  const content = String(r.msgContent || r.bodys || r.body || '').slice(0, 80);
  return `${ts}-${sender}-${content}`;
}

export function extractRecallIds(msg: RoomMessageWire | null | undefined): string[] {
  if (!msg || typeof msg !== 'object') return [];
  const r = msg as Record<string, unknown>;
  const msgType = String(r.msgType || '').toUpperCase();
  const isDelete =
    msgType.includes('DELETE') ||
    msgType.includes('RECALL') ||
    msgType.includes('WITHDRAW') ||
    r.isDelete === true ||
    r.deleted === true;
  const rawIds: unknown[] = [];
  if (isDelete) {
    rawIds.push(
      r.deleteMsgId,
      r.recallMsgId,
      r.targetMsgId,
      r.msgIdClient,
      r.msgidClient,
      r.clientMsgId,
      r.uuid,
      r.msgUuid,
      r.msgId,
      r.messageId,
      r.msgIdServer,
      r.msgidServer,
      r.id,
    );
  }
  if (r.extInfo && typeof r.extInfo === 'object') {
    const ext = r.extInfo as Record<string, unknown>;
    if (isDelete || ext.isDelete === true || ext.recall === true) {
      rawIds.push(
        ext.msgIdClient,
        ext.msgidClient,
        ext.msgIdServer,
        ext.msgidServer,
        ext.msgId,
        ext.deleteMsgId,
        ext.targetMsgId,
      );
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawIds) {
    if (raw === undefined || raw === null) continue;
    const s = String(raw).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function matchesIdSet(msg: RoomMessageWire, idSet: ReadonlySet<string>): boolean {
  if (!idSet.size) return false;
  const k = roomMessageStableKey(msg);
  if (k && idSet.has(k)) return true;
  return collectStableIds(msg).some((id) => idSet.has(id));
}

export interface MergeRoomMessagesOptions {
  deletedIds?: Iterable<string>;
  isTopRefresh?: boolean;
  pageLimit?: number;
  sourceTruncated?: boolean;
  incomingWindowOldestMs?: number;
  cachedContiguousNewestMs?: number;
  maxPerRoom?: number;
}

export function mergeIncrementalRoomMessages<T extends RoomMessageWire>(
  cached: T[],
  incoming: T[],
  opts: MergeRoomMessagesOptions = {},
): { messages: T[]; hasGap: boolean } {
  const {
    deletedIds = [],
    isTopRefresh = false,
    pageLimit = 20,
    sourceTruncated,
    incomingWindowOldestMs,
    cachedContiguousNewestMs,
    maxPerRoom = 500,
  } = opts;

  const delSet = new Set<string>(deletedIds);
  const cleanCached: T[] = [];
  for (const m of Array.isArray(cached) ? cached : []) {
    if (!m || typeof m !== 'object') continue;
    for (const did of extractRecallIds(m)) delSet.add(did);
  }
  const cleanIncoming: T[] = [];
  for (const m of Array.isArray(incoming) ? incoming : []) {
    if (!m || typeof m !== 'object') continue;
    const recalls = extractRecallIds(m);
    for (const did of recalls) delSet.add(did);
    if (recalls.length > 0) continue;
    cleanIncoming.push(m);
  }

  for (const m of Array.isArray(cached) ? cached : []) {
    if (!m || typeof m !== 'object') continue;
    if (matchesIdSet(m, delSet)) continue;
    cleanCached.push(m);
  }
  const filteredIncoming = cleanIncoming.filter((m) => !matchesIdSet(m, delSet));

  if (filteredIncoming.length === 0) {
    return {
      messages: cleanCached
        .slice()
        .sort((a, b) => extractRoomMessageTimeMs(b) - extractRoomMessageTimeMs(a))
        .slice(0, maxPerRoom),
      hasGap: false,
    };
  }

  let hasGap = false;
  const mayHaveGap =
    typeof sourceTruncated === 'boolean' ? sourceTruncated : filteredIncoming.length >= pageLimit;
  if (isTopRefresh && cleanCached.length > 0 && mayHaveGap) {
    const incomingIds = new Set<string>();
    let oldestIncoming = Infinity;
    for (const m of filteredIncoming) {
      const k = roomMessageStableKey(m);
      if (k) incomingIds.add(k);
      for (const id of collectStableIds(m)) incomingIds.add(id);
      const ts = extractRoomMessageTimeMs(m);
      if (ts > 0 && ts < oldestIncoming) oldestIncoming = ts;
    }
    const normalizedWindowOldest = toEpochMs(incomingWindowOldestMs);
    const windowFloor = normalizedWindowOldest > 0 ? normalizedWindowOldest : oldestIncoming;

    if (Number.isFinite(windowFloor) && windowFloor > 0) {
      const overlaps = cleanCached.some((m) => matchesIdSet(m, incomingIds));
      const hasOlderCached = cleanCached.some((m) => {
        const ts = extractRoomMessageTimeMs(m);
        return ts > 0 && ts < windowFloor;
      });
      const normalizedContiguousNewest = toEpochMs(cachedContiguousNewestMs);

      if (normalizedContiguousNewest > 0) {
        if (windowFloor > normalizedContiguousNewest && (!overlaps || hasOlderCached)) {
          hasGap = true;
        }
      } else if (!overlaps) {
        const newestCached = Math.max(...cleanCached.map((m) => extractRoomMessageTimeMs(m) || 0));
        if (newestCached > 0 && windowFloor > newestCached) {
          hasGap = true;
        }
      } else if (hasOlderCached) {
        const cachedIds = new Set<string>();
        let newestUnmatchedCached = 0;
        for (const m of cleanCached) {
          const k = roomMessageStableKey(m);
          if (k) cachedIds.add(k);
          for (const id of collectStableIds(m)) cachedIds.add(id);
          if (!matchesIdSet(m, incomingIds)) {
            const ts = extractRoomMessageTimeMs(m);
            if (ts > newestUnmatchedCached) newestUnmatchedCached = ts;
          }
        }
        const bottomIncomingMatchesCache =
          Number.isFinite(oldestIncoming) &&
          filteredIncoming.some(
            (m) => extractRoomMessageTimeMs(m) === oldestIncoming && matchesIdSet(m, cachedIds),
          );
        const coveredByWindow = newestUnmatchedCached > 0 && windowFloor <= newestUnmatchedCached;
        const bridgedAtBottom = bottomIncomingMatchesCache && windowFloor >= oldestIncoming;
        if (!coveredByWindow && !bridgedAtBottom) {
          hasGap = true;
        }
      }
    }
  }

  const baseList = hasGap ? [] : cleanCached;
  const byKey = new Map<string, T>();
  const aliasToPrimary = new Map<string, string>();

  const register = (item: T, preferReplace: boolean) => {
    const primary = roomMessageStableKey(item);
    if (!primary) return;
    const allIds = [primary, ...collectStableIds(item)];
    let existingPrimary: string | undefined;
    for (const id of allIds) {
      if (aliasToPrimary.has(id)) {
        existingPrimary = aliasToPrimary.get(id);
        break;
      }
    }
    if (existingPrimary) {
      if (preferReplace) {
        byKey.set(existingPrimary, item);
      }
      for (const id of allIds) aliasToPrimary.set(id, existingPrimary);
      return;
    }
    byKey.set(primary, item);
    for (const id of allIds) aliasToPrimary.set(id, primary);
  };

  for (const item of baseList) register(item, false);
  for (const item of filteredIncoming) register(item, true);

  const sorted = Array.from(byKey.values()).sort(
    (a, b) => extractRoomMessageTimeMs(b) - extractRoomMessageTimeMs(a),
  );
  return {
    messages: sorted.slice(0, Math.max(1, maxPerRoom)),
    hasGap,
  };
}

export function selectRoomCachePreviews(
  entries: RoomCacheEntryMeta[],
): Record<string, RoomMessageWire> {
  const out: Record<string, RoomMessageWire> = {};
  const outMeta = new Map<string, { timeMs: number; scope: 'idol' | 'all' }>();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.channelId || !entry.previewMsg) continue;
    if (entry.scope !== 'idol' && entry.previewIsIdol !== true) continue;
    const cid = String(entry.channelId);
    const nextTime = extractRoomMessageTimeMs(entry.previewMsg);
    const existing = outMeta.get(cid);
    if (
      !existing ||
      nextTime > existing.timeMs ||
      (nextTime === existing.timeMs && existing.scope === 'all' && entry.scope === 'idol')
    ) {
      out[cid] = entry.previewMsg;
      outMeta.set(cid, { timeMs: nextTime, scope: entry.scope });
    }
  }
  return out;
}

export function planRoomCacheEviction(
  entries: RoomCacheEntryMeta[],
  limitBytes: number,
  protectKey?: string,
): string[] {
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.cacheKey) : [];
  if (limitBytes <= 0) {
    return list.map((e) => e.cacheKey);
  }
  let total = list.reduce((sum, e) => sum + Math.max(0, Number(e.bytes) || 0), 0);
  if (total <= limitBytes) return [];

  const nonProtected = list
    .filter((e) => e.cacheKey !== protectKey)
    .slice()
    .sort((a, b) => (Number(a.lastAccessedAt) || 0) - (Number(b.lastAccessedAt) || 0));

  const evict: string[] = [];
  for (const item of nonProtected) {
    if (total <= limitBytes) break;
    evict.push(item.cacheKey);
    total -= Math.max(0, Number(item.bytes) || 0);
  }
  return evict;
}

/**
 * Strip big-room messages that may have been polluted into a small room cache
 * (either tagged with a non-matching channelId or matching stable IDs from bigMessages).
 */
export function stripPollutedSmallRoomMessages<T extends RoomMessageWire>(
  smallMessages: T[],
  opts: {
    smallChannelId: string;
    bigChannelId?: string;
    bigMessages?: RoomMessageWire[];
  },
): { cleaned: T[]; removedCount: number } {
  const list = Array.isArray(smallMessages) ? smallMessages : [];
  const smallCid = String(opts.smallChannelId || '').trim();
  const bigCid = String(opts.bigChannelId || '').trim();
  const bigIds = new Set<string>();
  for (const bm of Array.isArray(opts.bigMessages) ? opts.bigMessages : []) {
    if (!bm || typeof bm !== 'object') continue;
    const pk = roomMessageStableKey(bm);
    if (pk) bigIds.add(pk);
    for (const sid of collectStableIds(bm)) bigIds.add(sid);
  }
  const cleaned = list.filter((msg) => {
    if (!msg || typeof msg !== 'object') return false;
    const rawCid = String((msg as Record<string, unknown>).channelId ?? '').trim();
    if (rawCid && rawCid !== '0' && smallCid) {
      if ((bigCid && rawCid === bigCid) || rawCid !== smallCid) {
        return false;
      }
    }
    if (bigIds.size > 0) {
      const k = roomMessageStableKey(msg);
      if (k && bigIds.has(k)) return false;
      if (collectStableIds(msg).some((sid) => bigIds.has(sid))) return false;
    }
    return true;
  });
  return {
    cleaned,
    removedCount: list.length - cleaned.length,
  };
}
