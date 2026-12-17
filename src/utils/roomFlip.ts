import { parseMaybeJson } from './data';

const FLIP_KEYS = [
  'flipCardInfo',
  'filpCardInfo',
  'flipCardAudioInfo',
  'filpCardAudioInfo',
  'flipCardVideoInfo',
  'filpCardVideoInfo',
];

function validId(value: unknown): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  const id = String(value ?? '');
  return /^[1-9]\d{0,31}$/.test(id) ? id : '';
}

function extractAnswerString(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const parsed = parseMaybeJson(trimmed);
    if (parsed && typeof parsed === 'object') {
      return extractAnswerString(parsed);
    }
    return trimmed;
  }
  if (typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    for (const key of ['text', 'content', 'answer', 'answerText', 'replyText', 'replyContent']) {
      if (record[key] === undefined || record[key] === null) continue;
      const val = extractAnswerString(record[key]);
      if (val) return val;
    }
    return '';
  }
  return String(raw);
}

export function getRoomFlipInfo(payload: any, type: string) {
  if (
    !payload ||
    typeof payload !== 'object' ||
    !`${type} ${payload.messageType || ''}`.toUpperCase().includes('FLIPCARD')
  )
    return null;
  const nested = parseMaybeJson(payload.bodys) || {};
  const info =
    FLIP_KEYS.map((key) => parseMaybeJson(payload[key] || nested[key])).find(
      (value) => value && typeof value === 'object',
    ) || payload;
  const answer =
    info.answer ??
    info.answerContent ??
    info.answerText ??
    info.replyContent ??
    info.replyText ??
    payload.answer ??
    payload.answerContent ??
    payload.answerText ??
    payload.replyContent ??
    payload.replyText ??
    info.text ??
    payload.text ??
    '';
  const answerText = extractAnswerString(answer);
  return {
    question: String(info.question || payload.question || ''),
    answerText,
    questionId: validId(info.questionId),
    answerId: validId(info.answerId),
  };
}
