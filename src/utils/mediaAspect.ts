export interface BoundedMediaSize {
  width: number;
  height: number;
  isLongImage: boolean;
}

export interface BoundedMediaOptions {
  maxWidth?: number;
  maxHeight?: number;
  minWidth?: number;
  minHeight?: number;
  defaultSize?: number;
  longRatioThreshold?: number;
}

/**
 * 房间图片/视频缩略图自适应尺寸计算（微信/电报式边界包络）：
 * - 横图：宽度贴合 maxWidth，高度按真实比例收缩（最扁限制 1.9:1），避免强塞正方形浪费纵向空间与左右裁切；
 * - 方图：保持紧凑 204×204；
 * - 竖图/长图：高度封顶 maxHeight（默认 236dp），宽度按比例收窄（最窄限制 0.56:1 ≈ 132×236），
 *   既保留自然竖屏比例显示更多画面，又绝不霸屏；高宽比 >= 2.05 时标记 isLongImage 展示「长图」角标。
 */
export function computeBoundedMediaSize(
  rawW?: number | null,
  rawH?: number | null,
  options?: BoundedMediaOptions,
): BoundedMediaSize {
  const maxWidth = options?.maxWidth ?? 224;
  const maxHeight = options?.maxHeight ?? 236;
  const minWidth = options?.minWidth ?? 120;
  const minHeight = options?.minHeight ?? 112;
  const defaultSize = options?.defaultSize ?? 204;
  const longRatioThreshold = options?.longRatioThreshold ?? 2.05;

  const w = typeof rawW === 'number' && Number.isFinite(rawW) && rawW > 0 ? rawW : 0;
  const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : 0;
  if (!w || !h) {
    return { width: defaultSize, height: defaultSize, isLongImage: false };
  }

  const ratio = w / h;
  const isLongImage = h / w >= longRatioThreshold;

  if (ratio >= 1.05) {
    const clampedRatio = Math.min(ratio, 1.9);
    const height = Math.max(minHeight, Math.min(maxHeight, Math.round(maxWidth / clampedRatio)));
    return { width: maxWidth, height, isLongImage: false };
  }

  if (ratio <= 0.92) {
    const clampedRatio = Math.max(ratio, 0.56);
    const width = Math.max(minWidth, Math.min(maxWidth, Math.round(maxHeight * clampedRatio)));
    return { width, height: maxHeight, isLongImage };
  }

  return { width: defaultSize, height: defaultSize, isLongImage: false };
}

/**
 * 从房间消息体中读取服务端已附带的原始图片/视频宽高（若有），实现首帧零抖动排版。
 */
export function extractMediaDimensions(sources: ReadonlyArray<any>): {
  width?: number;
  height?: number;
} {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    const candidates: Array<[unknown, unknown]> = [
      [src.w, src.h],
      [src.width, src.height],
      [src.picWidth, src.picHeight],
      [src.imgWidth, src.imgHeight],
      [src.videoWidth, src.videoHeight],
      [src.attach?.w, src.attach?.h],
      [src.attachment?.w, src.attachment?.h],
    ];
    for (const [rw, rh] of candidates) {
      const w = Number(rw);
      const h = Number(rh);
      if (
        Number.isFinite(w) &&
        Number.isFinite(h) &&
        w >= 16 &&
        h >= 16 &&
        w <= 20000 &&
        h <= 20000
      ) {
        return { width: Math.round(w), height: Math.round(h) };
      }
    }
  }
  return {};
}
