export interface SegmentRect {
  x: number;
  w: number;
}

export interface ScrollSegmentLayout {
  ready: boolean;
  rects: Record<string, SegmentRect>;
  contentW: number;
}

export type ScrollPillTransition = 'noop' | 'snap' | 'spring';

/** 决定胶囊目标变更时是首次就位（snap）、弹簧过渡（spring）还是忽略无变化更新（noop）。
 * 已就位后若因选中态字重变化触发次帧 onLayout 微调（>=0.5px），同样走 spring 平滑修正，避免覆盖进行中的弹簧动画。 */
export function resolveScrollPillTransition(
  initialized: boolean,
  prevRect: SegmentRect | null | undefined,
  nextRect: SegmentRect | undefined,
): ScrollPillTransition {
  if (!nextRect) return 'noop';
  if (!initialized || !prevRect) return 'snap';
  if (Math.abs(prevRect.x - nextRect.x) < 0.5 && Math.abs(prevRect.w - nextRect.w) < 0.5) {
    return 'noop';
  }
  return 'spring';
}

/** 根据顺序测量到的各选项宽度，以纯前缀和计算每个胶囊坐标，避免依赖 ScrollView 子节点 onLayout.x。 */
export function computeScrollSegmentRects(
  keys: readonly string[],
  widthByKey: Readonly<Record<string, number>>,
  pad: number,
): ScrollSegmentLayout {
  if (!keys.length) {
    return { ready: false, rects: {}, contentW: 0 };
  }
  const rects: Record<string, SegmentRect> = {};
  let cursor = pad;
  for (const key of keys) {
    const w = widthByKey[key];
    if (!Number.isFinite(w) || w <= 0) {
      return { ready: false, rects: {}, contentW: 0 };
    }
    rects[key] = { x: cursor, w };
    cursor += w;
  }
  return {
    ready: true,
    rects,
    contentW: cursor + pad,
  };
}

/** 计算横滑切换条将目标选项居中（并限制在合法滚动区间内）所需的 scrollX。 */
export function computeSegmentedScrollTarget(
  rect: SegmentRect,
  viewportW: number,
  contentW: number,
): number {
  if (!Number.isFinite(viewportW) || viewportW <= 0) return 0;
  if (!Number.isFinite(contentW) || contentW <= viewportW + 2) return 0;
  const maxScroll = Math.max(0, contentW - viewportW);
  const centered = rect.x + rect.w / 2 - viewportW / 2;
  return Math.min(maxScroll, Math.max(0, centered));
}
