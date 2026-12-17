import type { EmojiPart } from './data';

export type RichEmojiToken =
  | { kind: 'text'; text: string; highlighted: boolean }
  | { kind: 'emoji'; emoji: string; source: any };

export interface RichEmojiLine {
  tokens: RichEmojiToken[];
}

const WRAP_TOKEN_RE =
  /https?:\/\/\S+|[A-Za-z0-9._:/-]+(?:[ \t]+)?|[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}](?:[\u{1F3FB}-\u{1F3FF}]|\uFE0F|\u200D[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}])*|[ \t]+|./gu;

const TRAILING_PUNCT_RE = /^[，。！？、；：.,!?;:~…）》」』”’\])]+$/u;

function splitHighlightSegments(
  text: string,
  qLower: string,
): Array<{ text: string; highlighted: boolean }> {
  if (!text) return [];
  if (!qLower) return [{ text, highlighted: false }];
  const lower = text.toLowerCase();
  const out: Array<{ text: string; highlighted: boolean }> = [];
  let cursor = 0;
  let matchIdx = lower.indexOf(qLower, cursor);
  if (matchIdx === -1) return [{ text, highlighted: false }];
  while (matchIdx !== -1) {
    if (matchIdx > cursor) {
      out.push({ text: text.slice(cursor, matchIdx), highlighted: false });
    }
    const end = matchIdx + qLower.length;
    out.push({ text: text.slice(matchIdx, end), highlighted: true });
    cursor = end;
    matchIdx = lower.indexOf(qLower, cursor);
  }
  if (cursor < text.length) {
    out.push({ text: text.slice(cursor), highlighted: false });
  }
  return out;
}

export function buildRichEmojiLines(parts: EmojiPart[], queryLower = ''): RichEmojiLine[] {
  const lines: RichEmojiLine[] = [{ tokens: [] }];

  const pushTextSegment = (rawText: string) => {
    const clean = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lineChunks = clean.split('\n');
    lineChunks.forEach((chunk, lineIdx) => {
      if (lineIdx > 0) {
        lines.push({ tokens: [] });
      }
      if (!chunk) return;
      const curTokens = lines[lines.length - 1].tokens;
      const segments = splitHighlightSegments(chunk, queryLower);
      for (const seg of segments) {
        const matched = seg.text.match(WRAP_TOKEN_RE);
        if (!matched) continue;
        for (const piece of matched) {
          const prev = curTokens[curTokens.length - 1];
          if (
            prev &&
            prev.kind === 'text' &&
            prev.highlighted === seg.highlighted &&
            TRAILING_PUNCT_RE.test(piece) &&
            prev.text.length <= 8
          ) {
            prev.text += piece;
          } else {
            curTokens.push({ kind: 'text', text: piece, highlighted: seg.highlighted });
          }
        }
      }
    });
  };

  for (const part of parts) {
    if (typeof part === 'string') {
      pushTextSegment(part);
    } else {
      lines[lines.length - 1].tokens.push({
        kind: 'emoji',
        emoji: part.emoji,
        source: part.source,
      });
    }
  }

  return lines;
}

/**
 * 合并同一行内相邻且高亮状态一致的文本 token，
 * 用于单行 nowrap 渲染路径，减少原生 <Text> 节点数并彻底规避字符间像素舍入误差累积。
 */
export function coalesceRichEmojiTokens(tokens: RichEmojiToken[]): RichEmojiToken[] {
  if (tokens.length <= 1) return tokens;
  const out: RichEmojiToken[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const cur = tokens[i];
    const prev = out[out.length - 1];
    if (
      cur.kind === 'text' &&
      prev &&
      prev.kind === 'text' &&
      prev.highlighted === cur.highlighted
    ) {
      out[out.length - 1] = {
        kind: 'text',
        text: prev.text + cur.text,
        highlighted: prev.highlighted,
      };
    } else {
      out.push(cur);
    }
  }
  return out;
}

/**
 * 保守估算单行富文本（文字 + 口袋表情）的水平占用宽度（dp）。
 * 用于区分「确定单行 nowrap 渲染」与「定宽 multi-line wrap 渲染」，
 * 彻底消除 Yoga 3.x 在 alignSelf:flex-start 气泡内 flexWrap:wrap 像素舍入导致末尾表情掉出气泡的问题。
 */
export function estimateRichEmojiLineWidth(
  tokens: RichEmojiToken[],
  fontSize: number,
  emojiBoxWidth: number,
): number {
  let width = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind === 'emoji') {
      width += emojiBoxWidth;
      continue;
    }
    for (const ch of tok.text) {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp === 0x20 || cp === 0x09) {
        width += fontSize * 0.36;
      } else if (cp <= 0x024f) {
        width += fontSize * 0.64;
      } else {
        // CJK、全角标点、系统 Emoji 均按 1.06em 保守上界估算
        width += fontSize * 1.06;
      }
    }
  }
  return width;
}
