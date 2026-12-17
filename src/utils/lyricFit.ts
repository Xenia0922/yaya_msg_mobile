const NARROW_ASCII_RE = /^[ilI1!|.,:;'"`()[\]/\\-]$/;

export function lyricVisualLength(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === ' ' || ch === '\t') {
      width += 0.25;
    } else if (NARROW_ASCII_RE.test(ch)) {
      width += 0.32;
    } else if (code <= 0x7f) {
      width += 0.5;
    } else {
      width += 0.96;
    }
  }
  return width;
}

export function computeTightLyricFontSize(
  text: string,
  containerWidth: number,
  opts?: {
    min?: number;
    max?: number;
    edgeReserve?: number;
  },
): { fontSize: number; lineHeight: number } {
  const min = opts?.min ?? 8;
  const max = opts?.max ?? 13;
  const edgeReserve = opts?.edgeReserve ?? 0.5;
  if (!(containerWidth > 0)) {
    return {
      fontSize: max,
      lineHeight: Math.ceil(max * 1.18),
    };
  }
  const visual = Math.max(1, lyricVisualLength(text));
  const usableWidth = Math.max(12, containerWidth - edgeReserve);
  const raw = usableWidth / visual;
  const stepped = Math.floor(raw * 4) / 4;
  const fontSize = Math.max(min, Math.min(max, stepped));
  return {
    fontSize,
    lineHeight: Math.ceil(fontSize * 1.18),
  };
}
