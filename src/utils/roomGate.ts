import type { RoomMessageWire } from '../types';
import { collectStableIds, extractRoomMessageTimeMs } from './roomCacheLogic';

export type RoomGateInfo =
  | { kind: 'open' }
  | { kind: 'question'; questionId: string; question: string; rawMessage: string; status: number }
  | { kind: 'gift'; message: string; status: number }
  | { kind: 'guard'; message: string; status: number }
  | { kind: 'missing'; message: string; status: number }
  | { kind: 'forbidden'; message: string; status: number };

function errorText(error: unknown): string {
  if (!error) return '';
  if (error instanceof Error) return error.message || '';
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message?: unknown }).message ?? '');
  }
  return String(error);
}

export function parseRoomGateResponse(res: unknown): RoomGateInfo {
  const d = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
  const rawStatus = d.status !== undefined && d.status !== null ? d.status : d.code;
  const status = Number.isFinite(Number(rawStatus)) ? Number(rawStatus) : 0;
  const success = d.success;
  const rawMessage = String(d.message ?? d.msg ?? '').trim();
  const content = (d.content && typeof d.content === 'object' ? d.content : {}) as Record<
    string,
    unknown
  >;

  if (success !== false && (success === true || status === 200)) {
    return { kind: 'open' };
  }

  if (status === 500 || /频道不存在|房间不存在/i.test(rawMessage)) {
    return {
      kind: 'missing',
      message: rawMessage || '频道不存在',
      status: status || 500,
    };
  }

  let parsedMsg: Record<string, unknown> | null = null;
  if (rawMessage.startsWith('{')) {
    try {
      const candidate = JSON.parse(rawMessage) as unknown;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsedMsg = candidate as Record<string, unknown>;
      }
    } catch {
      parsedMsg = null;
    }
  }

  const questionId = parsedMsg?.questionId ?? parsedMsg?.id ?? content.questionId ?? content.id;
  const question = parsedMsg?.question ?? parsedMsg?.title ?? content.question ?? content.title;
  const hasQuestionFields =
    (questionId !== undefined && questionId !== null && String(questionId).trim() !== '') ||
    (question !== undefined && question !== null && String(question).trim() !== '');

  if (status === 2001 || (rawMessage.startsWith('{') && hasQuestionFields)) {
    return {
      kind: 'question',
      questionId: questionId !== undefined && questionId !== null ? String(questionId).trim() : '',
      question:
        question !== undefined && question !== null
          ? String(question).trim()
          : parsedMsg
            ? ''
            : rawMessage,
      rawMessage,
      status: status || 2001,
    };
  }

  if (status === 2002 || /鸡腿|礼物|送礼/i.test(rawMessage)) {
    return {
      kind: 'gift',
      message: rawMessage || '暂未满足赠送礼物访问条件',
      status: status || 2002,
    };
  }

  if (status === 2003 || /守护|贡献|粉丝团|等级|门槛/i.test(rawMessage)) {
    return {
      kind: 'guard',
      message: rawMessage || '暂未满足频道访问条件',
      status: status || 2003,
    };
  }

  return {
    kind: 'forbidden',
    message: rawMessage || '暂无权限访问该频道',
    status: status || 403,
  };
}

export function getErrorApiStatus(error: unknown): number {
  if (error && typeof error === 'object') {
    const rec = error as { apiStatus?: unknown; status?: unknown };
    const explicit = Number(rec.apiStatus ?? rec.status ?? 0);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
  }
  const match = errorText(error).match(/\((\d{3,4})\)\s*$/);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

export function isRoomPermissionDeniedError(error: unknown): boolean {
  const status = getErrorApiStatus(error);
  if (status === 403 || status === 2001 || status === 2002 || status === 2003) {
    return true;
  }
  return /暂无权限访问该频道|无权限访问|没有权限访问/i.test(errorText(error));
}

export function isRoomChannelMissingError(error: unknown): boolean {
  return /频道不存在|房间不存在/i.test(errorText(error));
}

function normalizePreviewContent(msg: RoomMessageWire): string {
  const rec = msg as Record<string, unknown>;
  const raw = rec.bodys ?? rec.msgContent ?? rec.body ?? rec.text ?? '';
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object') {
    try {
      return JSON.stringify(raw).trim();
    } catch {
      return '';
    }
  }
  return String(raw || '').trim();
}

export function isPollutedSmallPreview(
  smallMsg: RoomMessageWire | null | undefined,
  bigMsg: RoomMessageWire | null | undefined,
  bigChannelId?: string,
  smallChannelId?: string,
): boolean {
  if (!smallMsg || typeof smallMsg !== 'object') return false;

  const msgCid = String(smallMsg.channelId ?? '').trim();
  const bigCid = String(bigChannelId ?? '').trim();
  const smallCid = String(smallChannelId ?? '').trim();
  if (msgCid && msgCid !== '0' && bigCid && smallCid && bigCid !== smallCid && msgCid === bigCid) {
    return true;
  }

  if (!bigMsg || typeof bigMsg !== 'object') return false;

  const smallIds = collectStableIds(smallMsg);
  if (smallIds.length > 0) {
    const bigIds = new Set(collectStableIds(bigMsg));
    if (smallIds.some((id) => bigIds.has(id))) {
      return true;
    }
  }

  const smallTs = extractRoomMessageTimeMs(smallMsg);
  const bigTs = extractRoomMessageTimeMs(bigMsg);
  if (smallTs > 0 && bigTs > 0 && smallTs === bigTs) {
    const smallBody = normalizePreviewContent(smallMsg);
    const bigBody = normalizePreviewContent(bigMsg);
    if (smallBody && bigBody && smallBody === bigBody) {
      return true;
    }
  }

  return false;
}
