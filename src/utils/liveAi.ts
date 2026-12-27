export type LiveTranscriptSegment = { startSec: number; endSec: number; text: string };
export type LiveHighlight = { startSec: number; endSec: number; title: string };
export type LiveAiResult = { summary: string; highlights: LiveHighlight[] };

function hasControlOrInvalidEndpointChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return /[\s\\]/.test(value);
}

export function chatEndpoint(raw: string) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || hasControlOrInvalidEndpointChar(trimmed)) {
    throw new Error('请填写 HTTPS 接口地址，不要包含账号、密钥或查询参数');
  }
  if (!/^https:\/\//i.test(trimmed) || /[?#]/.test(trimmed)) {
    throw new Error('请填写 HTTPS 接口地址，不要包含账号、密钥或查询参数');
  }
  const authority = trimmed.slice('https://'.length).split('/')[0] ?? '';
  if (!authority || authority.includes('@')) {
    throw new Error('请填写 HTTPS 接口地址，不要包含账号、密钥或查询参数');
  }
  let explicitPort = '';
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx < 0) throw new Error('AI 接口地址无效');
    const afterBracket = authority.slice(closeIdx + 1);
    if (afterBracket) {
      if (!/^:\d{1,5}$/.test(afterBracket)) throw new Error('AI 接口地址无效');
      explicitPort = afterBracket.slice(1);
    }
  } else {
    const colonIdx = authority.indexOf(':');
    if (colonIdx >= 0) {
      if (authority.indexOf(':', colonIdx + 1) >= 0) throw new Error('AI 接口地址无效');
      explicitPort = authority.slice(colonIdx + 1);
      if (!/^\d{1,5}$/.test(explicitPort)) throw new Error('AI 接口地址无效');
    }
  }
  if (explicitPort) {
    const portNum = Number(explicitPort);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error('AI 接口地址无效');
    }
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('AI 接口地址无效');
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('请填写 HTTPS 接口地址，不要包含账号、密钥或查询参数');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (!path) return url.origin + '/v1/chat/completions';
  return /\/chat\/completions$/i.test(path)
    ? url.origin + path
    : url.origin + path + '/chat/completions';
}

// 保留原始时间轴，超长单段不伪造其中的词级时间。
export function transcriptBatches(input: LiveTranscriptSegment[]) {
  const valid = input
    .filter(
      (s) =>
        s &&
        Number.isFinite(s.startSec) &&
        Number.isFinite(s.endSec) &&
        s.startSec >= 0 &&
        s.endSec > s.startSec &&
        typeof s.text === 'string' &&
        s.text.trim().length > 0,
    )
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const batches: LiveTranscriptSegment[][] = [];
  let batch: LiveTranscriptSegment[] = [];
  let size = 0;
  for (const { text, startSec, endSec } of valid) {
    for (const part of text.trim().match(/[\s\S]{1,3000}/gu) ?? []) {
      const segment = { startSec, endSec, text: part };
      const length = JSON.stringify(segment).length + 1;
      if (batch.length && size + length > 6000) {
        batches.push(batch);
        batch = [];
        size = 0;
      }
      batch.push(segment);
      size += length;
    }
  }
  if (batch.length) batches.push(batch);
  if (!batches.length) throw new Error('没有可用于总结的有效文字稿');
  return batches;
}

function extractJsonObject(content: string): string {
  const withoutThink = String(content ?? '')
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .trim();
  const fenceMatch = withoutThink.match(/\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}/i);
  const candidate = (fenceMatch ? fenceMatch[1] : withoutThink).trim();
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  return first >= 0 && last > first ? candidate.slice(first, last + 1) : candidate;
}

export function parseLiveAiResult(content: string, batch: LiveTranscriptSegment[]): LiveAiResult {
  const invalid = new Error('AI 返回的总结格式无效，请重试或更换模型');
  let data;
  try {
    data = JSON.parse(extractJsonObject(content));
  } catch {
    throw invalid;
  }
  if (typeof data?.summary !== 'string' || !data.summary.trim() || !Array.isArray(data.highlights))
    throw invalid;
  let batchMin = Infinity;
  let batchMax = -Infinity;
  for (const s of batch) {
    if (s.startSec < batchMin) batchMin = s.startSec;
    if (s.endSec > batchMax) batchMax = s.endSec;
  }
  const highlights: LiveHighlight[] = [];
  if (batch.length > 0 && Number.isFinite(batchMin) && Number.isFinite(batchMax)) {
    for (const item of data.highlights) {
      if (typeof item?.title !== 'string' || !item.title.trim()) continue;
      let { startSec, endSec } = item;
      if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) continue;
      if (startSec < batchMin - 1 || endSec > batchMax + 1) continue;
      startSec = Math.max(batchMin, Math.min(batchMax, startSec));
      endSec = Math.max(batchMin, Math.min(batchMax, endSec));
      if (endSec - startSec < 0.5) continue;
      if (
        !batch.some((s) => startSec >= s.startSec && startSec < s.endSec) ||
        !batch.some((s) => endSec > s.startSec && endSec <= s.endSec)
      )
        continue;
      if (highlights.some((h) => h.startSec === startSec && h.endSec === endSec)) continue;
      highlights.push({ startSec, endSec, title: item.title.trim().slice(0, 100) });
      if (highlights.length === 8) break;
    }
  }
  return {
    summary: data.summary.trim().slice(0, 1800),
    highlights: highlights.sort((a, b) => a.startSec - b.startSec),
  };
}
