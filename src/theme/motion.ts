/**
 * 统一 Apple HIG 物理弹簧配置（Reanimated UI 线程适用）。
 * SNAPPY / STANDARD / SHEET 阻尼比控制在 0.78~0.90，响应迅捷且无多余过冲回弹；
 * BOUNCY 阻尼比约 0.61，仅用于图标弹跳等轻快反馈。
 */
export const APPLE_SPRING_SNAPPY = {
  damping: 26,
  stiffness: 380,
  mass: 0.72,
  overshootClamping: false,
} as const;

export const APPLE_SPRING_STANDARD = {
  damping: 26,
  stiffness: 320,
  mass: 0.76,
  overshootClamping: false,
} as const;

export const APPLE_SPRING_SHEET = {
  damping: 28,
  stiffness: 300,
  mass: 0.8,
  overshootClamping: false,
} as const;

export const APPLE_SPRING_BOUNCY = {
  damping: 18,
  stiffness: 320,
  mass: 0.68,
  overshootClamping: false,
} as const;

export const APPLE_DURATION = {
  pressIn: 65,
  enter: 180,
  exit: 160,
  sheetExit: 180,
  toastExit: 180,
  chrome: 160,
} as const;

export const motion = {
  duration: {
    fast: APPLE_DURATION.exit,
    base: 240,
    slow: 360,
  },

  spring: {
    /** 阻尼比 ≈ 0.61，与 APPLE_SPRING_BOUNCY 一致，用于轻快弹跳 */
    bouncy: { damping: 18, mass: 0.68, stiffness: 320, overshootClamping: false },

    /** 阻尼比 ≈ 0.83，与 APPLE_SPRING_STANDARD 一致，用于常规过渡 */
    default: { damping: 26, mass: 0.76, stiffness: 320, overshootClamping: false },

    /** 阻尼比 ≈ 0.90，与 APPLE_SPRING_SHEET 一致并钳制过冲，用于精确定位 */
    precise: { damping: 28, mass: 0.8, stiffness: 300, overshootClamping: true },
  },
} as const;
