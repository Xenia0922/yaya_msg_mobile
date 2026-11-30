import type { PrivateMessageWire, WireRecord } from '../types';
import { messagePayload, pickText } from './data';
import { toMs } from './format';
import {
  collectDirectFlipIds,
  extractFlipMemberId,
  getFlipOperationMode,
  type FlipOperationMode,
} from './flipCacheMerge';
import {
  extractPrivateFlipCard,
  isMediaPlaceholderText,
  messageTypeOf,
  privateMessageText,
} from './privateMessageParser';

export const PM_FLIP_MATCH_WINDOW_MS = 15 * 60 * 1000;
export const SYNCED_FLIP_MAX_ENTRIES = 400;

export type SyncedFlipState = 'withdrawn' | 'deleted';

export interface SyncedFlipEntry {
  questionId: string;
  memberId: string;
  questionText: string;
  qtimeMs: number;
  msgId?: string;
  state: SyncedFlipState;
  updatedAt: number;
}

export type PmFlipBadgeKind = 'pending' | 'processing' | 'refunded' | 'withdrawn' | 'answered';

export interface PmFlipCoverage {
  loaded: boolean;
  exhausted: boolean;
  oldestTimeMs: number;
  nowMs?: number;
}

export interface ResolvedPmFlipMatch {
  msgKey: string;
  questionId: string;
  memberId: string;
  questionText: string;
  qtimeMs: number;
  actionMode: FlipOperationMode | null;
  statusKind: PmFlipBadgeKind | null;
  hiddenDeleted: boolean;
  rawStatus: number;
  hasServerFlipRecord: boolean;
}

export interface PmFlipQuestionMeta {
  msgId: string;
  directQuestionId: string;
  questionText: string;
  timeMs: number;
}

export function normalizeFlipQuestionCompareText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractFlipItemQuestionText(item: any): string {
  return normalizeFlipQuestionCompareText(
    pickText(item, ['content', 'questionContent', 'question', 'questionText', 'text'], ''),
  );
}

export function extractFlipItemTimeMs(item: any): number {
  return toMs(
    item?.qtime ?? item?.createTime ?? item?.questionTime ?? item?.sendTime ?? item?.timestamp ?? 0,
  );
}

function getPmContainers(msg: PrivateMessageWire): WireRecord[] {
  const content =
    msg?.content && typeof msg.content === 'object' ? (msg.content as WireRecord) : null;
  const payloadObj = messagePayload(msg);
  const payload = payloadObj && typeof payloadObj === 'object' ? (payloadObj as WireRecord) : null;
  return [content, payload, msg as WireRecord].filter((x): x is WireRecord => Boolean(x));
}

export function isPrivateFlipQuestionMessage(msg: PrivateMessageWire | null | undefined): boolean {
  if (!msg || typeof msg !== 'object') return false;
  const content =
    msg?.content && typeof msg.content === 'object' ? (msg.content as WireRecord) : null;
  const payloadObj = messagePayload(msg);
  const payload = payloadObj && typeof payloadObj === 'object' ? (payloadObj as WireRecord) : null;
  return messageTypeOf(msg, content, payload) === 'FLIPCARD_QUESTION';
}

export function extractPmFlipQuestionMeta(msg: PrivateMessageWire): PmFlipQuestionMeta | null {
  if (!isPrivateFlipQuestionMessage(msg)) return null;
  const containers = getPmContainers(msg);
  let directQuestionId = '';
  for (const box of containers) {
    const raw = box.questionId ?? box.qid;
    if (raw !== undefined && raw !== null && String(raw).trim()) {
      directQuestionId = String(raw).trim();
      break;
    }
  }
  let explicitQuestion = '';
  for (const box of containers) {
    for (const key of ['question', 'askContent', 'questionContent']) {
      const val = box[key];
      if (typeof val === 'string' && val.trim()) {
        explicitQuestion = val.trim();
        break;
      }
    }
    if (explicitQuestion) break;
  }
  const msgId = String(msg.messageId || msg.msgId || msg.id || '').trim();
  const fallbackText = privateMessageText(msg);
  const questionText = normalizeFlipQuestionCompareText(
    explicitQuestion || (isMediaPlaceholderText(fallbackText) ? '' : fallbackText),
  );
  const rawTs = Number(
    msg.timestamp || msg.msgTime || msg.ctime || msg.time || msg.createTime || msg.sendTime || 0,
  );
  const timeMs = toMs(Number.isFinite(rawTs) ? rawTs : 0);
  return { msgId, directQuestionId, questionText, timeMs };
}

function isFlipSyncMatchTarget(
  a: {
    questionId?: string;
    memberId?: string;
    questionText?: string;
    qtimeMs?: number;
    msgId?: string;
  },
  b: {
    questionId?: string;
    memberId?: string;
    questionText?: string;
    qtimeMs?: number;
    msgId?: string;
  },
): boolean {
  const msgA = String(a.msgId || '').trim();
  const msgB = String(b.msgId || '').trim();
  if (msgA && msgB && !msgA.startsWith('local-') && !msgB.startsWith('local-') && msgA === msgB) {
    return true;
  }
  if (msgA && msgB && msgA === msgB) {
    return true;
  }
  const qidA = String(a.questionId || '').trim();
  const qidB = String(b.questionId || '').trim();
  if (qidA && qidB && qidA === qidB) return true;

  const memberA = String(a.memberId || '').trim();
  const memberB = String(b.memberId || '').trim();
  if (memberA && memberB && memberA !== memberB) return false;

  const textA = normalizeFlipQuestionCompareText(a.questionText);
  const textB = normalizeFlipQuestionCompareText(b.questionText);
  if (!textA || !textB || textA !== textB) return false;

  const timeA = Number(a.qtimeMs) || 0;
  const timeB = Number(b.qtimeMs) || 0;
  return timeA > 0 && timeB > 0 && Math.abs(timeA - timeB) <= PM_FLIP_MATCH_WINDOW_MS;
}

export function upsertSyncedFlipEntry(
  entries: SyncedFlipEntry[],
  incomingRaw: Omit<SyncedFlipEntry, 'updatedAt'> & { updatedAt?: number },
): SyncedFlipEntry[] {
  const incoming: SyncedFlipEntry = {
    questionId: String(incomingRaw.questionId || '').trim(),
    memberId: String(incomingRaw.memberId || '').trim(),
    questionText: normalizeFlipQuestionCompareText(incomingRaw.questionText),
    qtimeMs: Number(incomingRaw.qtimeMs) || 0,
    ...(incomingRaw.msgId ? { msgId: String(incomingRaw.msgId).trim() } : {}),
    state: incomingRaw.state,
    updatedAt: Number(incomingRaw.updatedAt) || Date.now(),
  };
  if (!incoming.questionId && !incoming.msgId && !(incoming.questionText && incoming.qtimeMs > 0)) {
    return entries;
  }

  let merged = incoming;
  const rest: SyncedFlipEntry[] = [];
  for (const prev of entries) {
    if (isFlipSyncMatchTarget(prev, merged)) {
      const nextState: SyncedFlipState =
        prev.state === 'deleted' || merged.state === 'deleted' ? 'deleted' : 'withdrawn';
      merged = {
        questionId: merged.questionId || prev.questionId,
        memberId: merged.memberId || prev.memberId,
        questionText: merged.questionText || prev.questionText,
        qtimeMs: merged.qtimeMs || prev.qtimeMs,
        ...(merged.msgId || prev.msgId ? { msgId: merged.msgId || prev.msgId } : {}),
        state: nextState,
        updatedAt: Math.max(merged.updatedAt, prev.updatedAt),
      };
    } else {
      rest.push(prev);
    }
  }
  return [merged, ...rest]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, SYNCED_FLIP_MAX_ENTRIES);
}

export function findSyncedEntryForFlipItem(
  item: any,
  syncEntries: SyncedFlipEntry[],
): SyncedFlipEntry | null {
  if (!item || typeof item !== 'object' || !syncEntries.length) return null;
  const directIds = collectDirectFlipIds(item);
  const memberId = extractFlipMemberId(item);
  const questionText = extractFlipItemQuestionText(item);
  const qtimeMs = extractFlipItemTimeMs(item);

  let withdrawnHit: SyncedFlipEntry | null = null;
  for (const entry of syncEntries) {
    const idHit = Boolean(entry.questionId && directIds.includes(entry.questionId));
    const metaHit =
      !idHit &&
      isFlipSyncMatchTarget({ questionId: directIds[0], memberId, questionText, qtimeMs }, entry);
    if (!idHit && !metaHit) continue;
    if (entry.state === 'deleted') return entry;
    if (!withdrawnHit) withdrawnHit = entry;
  }
  return withdrawnHit;
}

/** 翻牌页列表同步过滤：已删除（全状态）移除；已撤回不再以「等待回复中/翻牌中」重现 */
export function filterSyncedFlips(items: any[], syncEntries: SyncedFlipEntry[]): any[] {
  if (!Array.isArray(items) || !items.length || !syncEntries.length) {
    return Array.isArray(items) ? items : [];
  }
  const next = items.filter((item) => {
    const sync = findSyncedEntryForFlipItem(item, syncEntries);
    if (!sync) return true;
    if (sync.state === 'deleted') return false;
    const statusNum = Number(item?.status);
    if (statusNum === 1 || statusNum === 5) return false;
    return true;
  });
  return next.length === items.length ? items : next;
}

interface PmAnsweredSignal {
  questionId: string;
  questionText: string;
  timeMs: number;
}

function collectAnsweredSignalsInMessages(msgs: PrivateMessageWire[]): {
  answeredIds: Set<string>;
  answeredCards: PmAnsweredSignal[];
} {
  const answeredIds = new Set<string>();
  const answeredCards: PmAnsweredSignal[] = [];
  for (const msg of msgs) {
    if (!msg || typeof msg !== 'object') continue;
    const containers = getPmContainers(msg);
    const type = messageTypeOf(msg, containers[0], containers[1]);
    if (
      type === 'FLIPCARD_ANSWER' ||
      type === 'FLIPCARD' ||
      type === 'FLIP' ||
      type === 'FLIPCARD_AUDIO' ||
      type === 'FLIPCARD_VIDEO'
    ) {
      let questionId = '';
      let questionText = '';
      for (const box of containers) {
        if (!questionId) {
          const raw = box.questionId ?? box.qid;
          if (raw !== undefined && raw !== null && String(raw).trim()) {
            questionId = String(raw).trim();
            answeredIds.add(questionId);
          }
        }
        if (!questionText) {
          for (const key of ['question', 'askContent', 'questionContent']) {
            const val = box[key];
            if (typeof val === 'string' && val.trim()) {
              questionText = normalizeFlipQuestionCompareText(val);
              break;
            }
          }
        }
      }
      if (!questionText) {
        const parsedCard = extractPrivateFlipCard(msg, null, false);
        if (parsedCard?.question) {
          questionText = normalizeFlipQuestionCompareText(parsedCard.question);
        }
      }
      const rawTs = Number(
        msg.timestamp ||
          msg.msgTime ||
          msg.ctime ||
          msg.time ||
          msg.createTime ||
          msg.sendTime ||
          0,
      );
      const timeMs = toMs(Number.isFinite(rawTs) ? rawTs : 0);
      if (questionId || questionText) {
        answeredCards.push({ questionId, questionText, timeMs });
      }
    }
  }
  return { answeredIds, answeredCards };
}

export function resolvePmFlipStates(params: {
  messages: Array<{ msgKey: string; item: PrivateMessageWire; isMine: boolean }>;
  memberId: string;
  memberIds?: string[];
  flipItems: any[];
  syncEntries: SyncedFlipEntry[];
  flipCoverage?: PmFlipCoverage;
}): Map<string, ResolvedPmFlipMatch> {
  const { messages, memberId, memberIds, flipItems, syncEntries, flipCoverage } = params;
  const result = new Map<string, ResolvedPmFlipMatch>();
  const cleanMemberId = String(memberId || '').trim();
  const allowedMemberIds = new Set<string>(
    [cleanMemberId, ...(Array.isArray(memberIds) ? memberIds : [])]
      .map((x) => String(x || '').trim())
      .filter(Boolean),
  );
  const { answeredIds: answeredIdsInPm, answeredCards } = collectAnsweredSignalsInMessages(
    messages.map((m) => m.item),
  );

  const eligibleFlips = (Array.isArray(flipItems) ? flipItems : []).filter((flip) => {
    if (!flip || typeof flip !== 'object') return false;
    const fMember = extractFlipMemberId(flip);
    return !allowedMemberIds.size || !fMember || allowedMemberIds.has(fMember);
  });

  const pmEntries = messages
    .map((entry, idx) => {
      const meta = entry.isMine ? extractPmFlipQuestionMeta(entry.item) : null;
      return meta ? { idx, msgKey: entry.msgKey, meta } : null;
    })
    .filter((x): x is { idx: number; msgKey: string; meta: PmFlipQuestionMeta } => Boolean(x));

  const matchedFlipByMsgKey = new Map<string, any>();
  const usedFlipIndices = new Set<number>();

  // 1) 按明确 questionId 精确配对
  for (const pm of pmEntries) {
    if (!pm.meta.directQuestionId) continue;
    const fIdx = eligibleFlips.findIndex(
      (flip, idx) =>
        !usedFlipIndices.has(idx) && collectDirectFlipIds(flip).includes(pm.meta.directQuestionId),
    );
    if (fIdx >= 0) {
      usedFlipIndices.add(fIdx);
      matchedFlipByMsgKey.set(pm.msgKey, eligibleFlips[fIdx]);
    }
  }

  // 2) 按文本+最近时间窗口配对（解决同文多次提问）
  const textPairs: Array<{ msgKey: string; fIdx: number; diff: number }> = [];
  for (const pm of pmEntries) {
    if (matchedFlipByMsgKey.has(pm.msgKey) || !pm.meta.questionText || !pm.meta.timeMs) continue;
    eligibleFlips.forEach((flip, fIdx) => {
      if (usedFlipIndices.has(fIdx)) return;
      const fText = extractFlipItemQuestionText(flip);
      const fTime = extractFlipItemTimeMs(flip);
      if (!fText || !fTime || fText !== pm.meta.questionText) return;
      const diff = Math.abs(pm.meta.timeMs - fTime);
      if (diff <= PM_FLIP_MATCH_WINDOW_MS) {
        textPairs.push({ msgKey: pm.msgKey, fIdx, diff });
      }
    });
  }
  textPairs.sort((a, b) => a.diff - b.diff);
  for (const pair of textPairs) {
    if (matchedFlipByMsgKey.has(pair.msgKey) || usedFlipIndices.has(pair.fIdx)) continue;
    usedFlipIndices.add(pair.fIdx);
    matchedFlipByMsgKey.set(pair.msgKey, eligibleFlips[pair.fIdx]);
  }

  // 2b) 对未匹配到服务端列表的旧提问，再用会话内的 FLIPCARD_ANSWER 气泡反向配对已回复状态
  const matchedAnswerByMsgKey = new Map<string, PmAnsweredSignal>();
  const usedAnswerIndices = new Set<number>();
  const answerPairs: Array<{ msgKey: string; aIdx: number; delta: number }> = [];
  for (const pm of pmEntries) {
    if (matchedFlipByMsgKey.has(pm.msgKey) || !pm.meta.questionText) continue;
    answeredCards.forEach((ans, aIdx) => {
      if (!ans.questionText || ans.questionText !== pm.meta.questionText) return;
      if (pm.meta.timeMs > 0 && ans.timeMs > 0) {
        const delta = ans.timeMs - pm.meta.timeMs;
        if (delta < -60_000 || delta > 14 * 86_400_000) return;
        answerPairs.push({ msgKey: pm.msgKey, aIdx, delta: Math.max(0, delta) });
      } else {
        answerPairs.push({ msgKey: pm.msgKey, aIdx, delta: 14 * 86_400_000 });
      }
    });
  }
  answerPairs.sort((a, b) => a.delta - b.delta);
  for (const pair of answerPairs) {
    if (matchedAnswerByMsgKey.has(pair.msgKey) || usedAnswerIndices.has(pair.aIdx)) continue;
    usedAnswerIndices.add(pair.aIdx);
    matchedAnswerByMsgKey.set(pair.msgKey, answeredCards[pair.aIdx]);
  }

  // 3) 综合服务端翻牌状态与跨页同步状态（withdrawn / deleted / 历史已撤回孤儿记录）
  for (const pm of pmEntries) {
    const matchedFlip = matchedFlipByMsgKey.get(pm.msgKey);
    const matchedAnswer = matchedAnswerByMsgKey.get(pm.msgKey);
    const qid =
      (matchedFlip ? collectDirectFlipIds(matchedFlip)[0] : '') ||
      pm.meta.directQuestionId ||
      matchedAnswer?.questionId ||
      '';
    const resolvedMemberId = (matchedFlip ? extractFlipMemberId(matchedFlip) : '') || cleanMemberId;
    const resolvedQtimeMs =
      (matchedFlip ? extractFlipItemTimeMs(matchedFlip) : 0) || pm.meta.timeMs;

    const targetProbe = {
      questionId: qid,
      memberId: resolvedMemberId,
      questionText: pm.meta.questionText,
      qtimeMs: resolvedQtimeMs,
      msgId: pm.meta.msgId,
    };

    let matchedSync: SyncedFlipEntry | null = null;
    for (const entry of syncEntries) {
      if (!isFlipSyncMatchTarget(targetProbe, entry)) continue;
      if (entry.state === 'deleted') {
        matchedSync = entry;
        break;
      }
      if (!matchedSync) matchedSync = entry;
    }

    const rawStatus = matchedFlip ? Number(matchedFlip.status) || 0 : 0;
    if (matchedSync?.state === 'deleted') {
      result.set(pm.msgKey, {
        msgKey: pm.msgKey,
        questionId: qid || matchedSync.questionId,
        memberId: resolvedMemberId || matchedSync.memberId,
        questionText: pm.meta.questionText,
        qtimeMs: resolvedQtimeMs || matchedSync.qtimeMs,
        actionMode: null,
        statusKind: null,
        hiddenDeleted: true,
        rawStatus,
        hasServerFlipRecord: false,
      });
      continue;
    }

    // 若服务端或私信气泡明确已翻牌回复，始终以已回复为准，不允许删除或撤回
    if (rawStatus === 2 || (qid && answeredIdsInPm.has(qid)) || Boolean(matchedAnswer)) {
      result.set(pm.msgKey, {
        msgKey: pm.msgKey,
        questionId: qid,
        memberId: resolvedMemberId,
        questionText: pm.meta.questionText,
        qtimeMs: resolvedQtimeMs,
        actionMode: null,
        statusKind: 'answered',
        hiddenDeleted: false,
        rawStatus: rawStatus || 2,
        hasServerFlipRecord: Boolean(matchedFlip),
      });
      continue;
    }

    if (matchedSync?.state === 'withdrawn') {
      result.set(pm.msgKey, {
        msgKey: pm.msgKey,
        questionId: qid || matchedSync.questionId,
        memberId: resolvedMemberId || matchedSync.memberId,
        questionText: pm.meta.questionText,
        qtimeMs: resolvedQtimeMs || matchedSync.qtimeMs,
        actionMode: 'delete',
        statusKind: 'withdrawn',
        hiddenDeleted: false,
        rawStatus,
        hasServerFlipRecord: rawStatus === 3 || rawStatus === 4,
      });
      continue;
    }

    if (matchedFlip) {
      const mode = getFlipOperationMode(rawStatus);
      const statusKind: PmFlipBadgeKind | null =
        rawStatus === 1
          ? 'pending'
          : rawStatus === 5
            ? 'processing'
            : rawStatus === 3 || rawStatus === 4
              ? 'refunded'
              : null;
      result.set(pm.msgKey, {
        msgKey: pm.msgKey,
        questionId: qid,
        memberId: resolvedMemberId,
        questionText: pm.meta.questionText,
        qtimeMs: resolvedQtimeMs,
        actionMode: mode,
        statusKind,
        hiddenDeleted: false,
        rawStatus,
        hasServerFlipRecord: true,
      });
      continue;
    }

    // 已完成服务端翻牌列表覆盖且无任何回复记录的历史提问：说明此前已在官方端/旧版本撤回或清理，允许直接删除私信气泡
    const nowMs = flipCoverage?.nowMs ?? Date.now();
    const coveredByFlipList =
      Boolean(flipCoverage?.loaded) &&
      (Boolean(flipCoverage?.exhausted) ||
        (Number(flipCoverage?.oldestTimeMs) > 0 &&
          pm.meta.timeMs > Number(flipCoverage?.oldestTimeMs) + PM_FLIP_MATCH_WINDOW_MS));
    const ageSafe =
      pm.meta.timeMs > 0
        ? nowMs - pm.meta.timeMs > 60_000
        : Boolean(flipCoverage?.exhausted) &&
          !eligibleFlips.some(
            (f) =>
              Boolean(pm.meta.questionText) &&
              extractFlipItemQuestionText(f) === pm.meta.questionText,
          );

    if (coveredByFlipList && ageSafe) {
      result.set(pm.msgKey, {
        msgKey: pm.msgKey,
        questionId: qid,
        memberId: resolvedMemberId,
        questionText: pm.meta.questionText,
        qtimeMs: resolvedQtimeMs,
        actionMode: 'delete',
        statusKind: 'withdrawn',
        hiddenDeleted: false,
        rawStatus: 0,
        hasServerFlipRecord: false,
      });
      continue;
    }

    result.set(pm.msgKey, {
      msgKey: pm.msgKey,
      questionId: qid,
      memberId: resolvedMemberId,
      questionText: pm.meta.questionText,
      qtimeMs: resolvedQtimeMs,
      actionMode: null,
      statusKind: null,
      hiddenDeleted: false,
      rawStatus: 0,
      hasServerFlipRecord: false,
    });
  }

  return result;
}
