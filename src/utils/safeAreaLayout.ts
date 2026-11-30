export type AndroidNavMode = 'gesture' | 'buttons' | 'none' | 'unknown';

export interface SafeAreaInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface SystemInsetsSnapshot extends SafeAreaInsets {
  navMode: AndroidNavMode;
}

export const TAB_BAR_HEIGHT = 64;
export const MINI_PLAYER_BAR_HEIGHT = 62;
export const VIDEO_MINI_PLAYER_SPACE = 78;

function roundDp(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}

/**
 * Classifies the Android system navigation bar mode from WindowInsets and OEM settings.
 */
export function classifyAndroidNavMode(input: {
  bottomDp: number;
  tappableBottomDp?: number;
  leftDp?: number;
  rightDp?: number;
  systemNavMode?: number;
}): AndroidNavMode {
  const bottom = Math.max(0, Number(input.bottomDp) || 0);
  const tappableBottom =
    input.tappableBottomDp != null ? Math.max(0, input.tappableBottomDp) : null;
  const left = Math.max(0, Number(input.leftDp) || 0);
  const right = Math.max(0, Number(input.rightDp) || 0);
  const sideMax = Math.max(left, right);
  const sysMode = input.systemNavMode;

  if (tappableBottom != null && tappableBottom > 0) {
    return 'buttons';
  }
  if (sideMax >= 36) {
    return 'buttons';
  }
  if (bottom === 0 && sideMax === 0) {
    return 'none';
  }
  if (sysMode === 2) {
    return 'gesture';
  }
  if (sysMode === 0 || sysMode === 1) {
    return 'buttons';
  }
  if (bottom >= 36) {
    return 'buttons';
  }
  if (bottom > 0 || sideMax > 0) {
    return 'gesture';
  }
  return 'unknown';
}

/**
 * Returns the bottom outer padding for the floating bottom tab dock.
 */
export function getTabBarBottomPadding(
  insets: SafeAreaInsets,
  navMode: AndroidNavMode,
  platform = 'android',
): number {
  const bottom = roundDp(insets.bottom);
  if (platform === 'ios') {
    return bottom > 0 ? Math.max(12, bottom - 12) : 16;
  }
  if (navMode === 'buttons') {
    return Math.max(16, bottom + 10);
  }
  if (navMode === 'gesture') {
    return Math.max(16, bottom + 4);
  }
  if (navMode === 'none') {
    return 16;
  }
  return bottom >= 36 ? bottom + 10 : Math.max(16, bottom + 4);
}

/**
 * Returns the total bottom space occupied by the floating bottom tab dock.
 */
export function getTabBarOccupiedHeight(
  insets: SafeAreaInsets,
  navMode: AndroidNavMode,
  platform = 'android',
): number {
  return TAB_BAR_HEIGHT + getTabBarBottomPadding(insets, navMode, platform);
}

/**
 * Returns the floating bottom offset for the music mini-player bar.
 */
export function getMiniPlayerBottomOffset(
  insets: SafeAreaInsets,
  navMode: AndroidNavMode,
  bottomDockVisible: boolean,
  platform = 'android',
): number {
  if (bottomDockVisible) {
    return getTabBarOccupiedHeight(insets, navMode, platform) + 8;
  }
  const bottom = roundDp(insets.bottom);
  if (platform === 'ios') {
    return Math.max(12, bottom > 0 ? Math.min(bottom, 28) + 6 : 12);
  }
  if (navMode === 'buttons') {
    return bottom + 12;
  }
  if (navMode === 'gesture') {
    return Math.max(12, bottom + 6);
  }
  if (navMode === 'none') {
    return 14;
  }
  return bottom >= 36 ? bottom + 12 : Math.max(12, bottom + 6);
}

/**
 * Returns bottom padding for fixed bottom composers (chat input bars, bottom action bars).
 */
export function getComposerBottomInset(
  insets: SafeAreaInsets,
  navMode: AndroidNavMode,
  platform = 'android',
): number {
  const bottom = roundDp(insets.bottom);
  if (platform === 'ios') {
    return Math.max(16, bottom);
  }
  if (navMode === 'buttons') {
    return Math.max(16, bottom + 10);
  }
  if (navMode === 'gesture') {
    return Math.max(16, bottom + 2);
  }
  if (navMode === 'none') {
    return 14;
  }
  return bottom >= 36 ? bottom + 10 : Math.max(16, bottom);
}

/**
 * Computes bottom scroll clearance taking dock, video mini-player, music mini-bar, and system nav bar into account.
 */
export function computeDockInset(params: {
  insets: SafeAreaInsets;
  navMode: AndroidNavMode;
  platform?: string;
  base?: number;
  hasDock?: boolean;
  videoMiniVisible?: boolean;
  musicMiniVisible?: boolean;
}): number {
  const platform = params.platform ?? 'android';
  const base = Math.max(0, Math.round(params.base ?? 24));
  const hasDock = params.hasDock ?? true;
  const videoMiniVisible = !!params.videoMiniVisible;
  const musicMiniVisible = !!params.musicMiniVisible;

  if (musicMiniVisible) {
    const miniTop =
      getMiniPlayerBottomOffset(params.insets, params.navMode, hasDock, platform) +
      MINI_PLAYER_BAR_HEIGHT;
    return miniTop + base;
  }

  const baseFloor = hasDock
    ? getTabBarOccupiedHeight(params.insets, params.navMode, platform)
    : roundDp(params.insets.bottom);
  return baseFloor + (videoMiniVisible ? VIDEO_MINI_PLAYER_SPACE : 0) + base;
}

/**
 * Returns safe bottom scroll padding for screens without the main floating dock.
 */
export function getScreenBottomPadding(insets: SafeAreaInsets, base = 24): number {
  return roundDp(insets.bottom) + Math.max(0, Math.round(base));
}

/**
 * Returns the opaque bottom bar shield height backing Android's 3-button navigation bar
 * so scrolled feed content never bleeds through underneath system navigation keys.
 */
export function getBottomNavShieldHeight(params: {
  insets: SafeAreaInsets;
  navMode: AndroidNavMode;
  platform?: string;
  keyboardVisible?: boolean;
}): number {
  if ((params.platform ?? 'android') !== 'android') return 0;
  if (params.keyboardVisible) return 0;
  const rawBottom = Number(params.insets.bottom);
  if (!Number.isFinite(rawBottom) || rawBottom <= 0) return 0;
  const bottom = Math.ceil(rawBottom);
  if (params.navMode === 'buttons' || (params.navMode === 'unknown' && bottom >= 36)) {
    return bottom;
  }
  return 0;
}
