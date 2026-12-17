export interface RotatedStageBox {
  width: number;
  height: number;
  left: number;
  top: number;
  swapped: boolean;
}

/**
 * 计算播放器视频旋转后的容器几何尺寸：
 * 当旋转 90° / 270° 时交换宽高并居中，使旋转后的可视矩形完整落在 stage 内部，
 * 配合 contain 避免竖屏画面横置时左右被裁切。
 */
export function computeRotatedMediaBox(
  stageWidth: number,
  stageHeight: number,
  rotateDeg: number,
): RotatedStageBox {
  const norm = ((Math.round(rotateDeg) % 360) + 360) % 360;
  const swapped = norm === 90 || norm === 270;
  if (!swapped || stageWidth <= 0 || stageHeight <= 0) {
    return {
      width: stageWidth,
      height: stageHeight,
      left: 0,
      top: 0,
      swapped: false,
    };
  }
  return {
    width: stageHeight,
    height: stageWidth,
    left: (stageWidth - stageHeight) / 2,
    top: (stageHeight - stageWidth) / 2,
    swapped: true,
  };
}
