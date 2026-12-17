import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function loadTsModule(relPath) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports });
  return module.exports;
}

const {
  classifyAndroidNavMode,
  getTabBarBottomPadding,
  getTabBarOccupiedHeight,
  getMiniPlayerBottomOffset,
  getComposerBottomInset,
  computeDockInset,
  getScreenBottomPadding,
  getBottomNavShieldHeight,
} = loadTsModule('../src/utils/safeAreaLayout.ts');

const { shouldHideMusicMiniBar } = loadTsModule('../src/navigation/musicMiniVisibility.ts');

// 1. Android navigation bar mode classification across OEM variants
assert.equal(
  classifyAndroidNavMode({ bottomDp: 20, tappableBottomDp: 0, systemNavMode: 2 }),
  'gesture',
  'Pixel/ColorOS gesture pill with 20dp bar and 0 tappable inset',
);
assert.equal(
  classifyAndroidNavMode({ bottomDp: 0, tappableBottomDp: 0, systemNavMode: 2 }),
  'none',
  'Hidden gesture indicator or fullscreen immersive mode',
);
assert.equal(
  classifyAndroidNavMode({ bottomDp: 48, tappableBottomDp: 48, systemNavMode: 0 }),
  'buttons',
  'Standard 48dp Android 3-button navigation bar',
);
assert.equal(
  classifyAndroidNavMode({ bottomDp: 56, tappableBottomDp: 56, systemNavMode: 0 }),
  'buttons',
  'Taller OEM 56dp 3-button navigation bar',
);
assert.equal(
  classifyAndroidNavMode({ bottomDp: 0, leftDp: 0, rightDp: 48, tappableBottomDp: 0 }),
  'buttons',
  'Landscape 3-button navigation bar anchored on side edge',
);
assert.equal(
  classifyAndroidNavMode({ bottomDp: 44 }),
  'buttons',
  'Height heuristic fallback treats >= 36dp as buttons',
);
assert.equal(
  classifyAndroidNavMode({ bottomDp: 22 }),
  'gesture',
  'Height heuristic fallback treats < 36dp non-zero bottom as gesture',
);

// 2. Tab dock, MiniPlayerBar & chat composer clearances adapt cleanly per nav mode
const gestureInsets = { top: 36, bottom: 20, left: 0, right: 0 };
const button48Insets = { top: 36, bottom: 48, left: 0, right: 0 };
const button56Insets = { top: 36, bottom: 56, left: 0, right: 0 };
const hiddenInsets = { top: 36, bottom: 0, left: 0, right: 0 };

assert.equal(getTabBarBottomPadding(gestureInsets, 'gesture', 'android'), 24);
assert.equal(getTabBarBottomPadding(button48Insets, 'buttons', 'android'), 58);
assert.equal(getTabBarBottomPadding(button56Insets, 'buttons', 'android'), 66);
assert.equal(getTabBarBottomPadding(hiddenInsets, 'none', 'android'), 16);

assert.ok(
  getTabBarBottomPadding(button48Insets, 'buttons', 'android') > button48Insets.bottom,
  'Dock bottom padding must clear Android 3-button navigation bar',
);
assert.ok(
  getMiniPlayerBottomOffset(button48Insets, 'buttons', false, 'android') > button48Insets.bottom,
  'MiniPlayer without tab dock must clear Android 3-button navigation bar',
);
assert.equal(
  getMiniPlayerBottomOffset(button48Insets, 'buttons', true, 'android'),
  getTabBarOccupiedHeight(button48Insets, 'buttons', 'android') + 8,
  'MiniPlayer with tab dock stacks 8dp above lifted TabBar',
);

assert.ok(
  getComposerBottomInset(button48Insets, 'buttons', 'android') >= 56,
  'Chat composer clears 48dp Android 3-button bar',
);
assert.equal(
  getComposerBottomInset(gestureInsets, 'gesture', 'android'),
  22,
  'Chat composer stays compact on gesture navigation',
);

// 3. Scroll bottom spacer & Music MiniPlayerBar clearance
const homeTabWithoutMini = computeDockInset({
  insets: gestureInsets,
  navMode: 'gesture',
  platform: 'android',
  base: 16,
  hasDock: true,
  musicMiniVisible: false,
});
const homeTabWithMini = computeDockInset({
  insets: gestureInsets,
  navMode: 'gesture',
  platform: 'android',
  base: 16,
  hasDock: true,
  musicMiniVisible: true,
});
assert.ok(
  homeTabWithMini > homeTabWithoutMini + 50,
  'Dock inset expands when floating Music MiniPlayerBar is visible',
);

const buttonsWithMini = computeDockInset({
  insets: button48Insets,
  navMode: 'buttons',
  platform: 'android',
  base: 16,
  hasDock: true,
  musicMiniVisible: true,
});
assert.equal(buttonsWithMini, 64 + 58 + 8 + 62 + 16);
assert.equal(getScreenBottomPadding(button48Insets, 24), 72);
assert.equal(getScreenBottomPadding(hiddenInsets, 24), 24);

// 4. Shared music mini bar visibility rules
const baseVis = {
  miniBarEnabled: true,
  hasTrack: true,
  isActive: true,
  miniBarDismissed: false,
  fullScreenOpen: false,
  videoMiniVisible: false,
  videoBusy: false,
  kbVisible: false,
  activeRouteName: 'Settings',
  homeShowsResume: true,
  sessionActivated: true,
  hiddenByRoute: { Media: false, Rooms: false },
};
assert.equal(shouldHideMusicMiniBar(baseVis), false);
assert.equal(
  shouldHideMusicMiniBar({ ...baseVis, activeRouteName: 'Home', homeShowsResume: true }),
  true,
  'Hide mini bar on Home when resume module is active',
);
assert.equal(
  shouldHideMusicMiniBar({ ...baseVis, activeRouteName: 'Home', homeShowsResume: false }),
  false,
  'Show mini bar on Home when resume module is hidden by user',
);
assert.equal(
  shouldHideMusicMiniBar({ ...baseVis, activeRouteName: 'PrivateMessagesScreen' }),
  true,
);

// 5. Android 3-button bottom nav shield height
assert.equal(
  getBottomNavShieldHeight({ insets: button48Insets, navMode: 'buttons', platform: 'android' }),
  48,
  'Android 3-button nav mode covers exact bottom inset height',
);
assert.equal(
  getBottomNavShieldHeight({
    insets: { top: 36, bottom: 47.62, left: 0, right: 0 },
    navMode: 'buttons',
    platform: 'android',
  }),
  48,
  'Fractional nav bar dp rounds up so no 1px feed sliver leaks underneath buttons',
);
assert.equal(
  getBottomNavShieldHeight({ insets: gestureInsets, navMode: 'gesture', platform: 'android' }),
  0,
  'Gesture navigation keeps full edge-to-edge transparency',
);
assert.equal(
  getBottomNavShieldHeight({
    insets: button48Insets,
    navMode: 'buttons',
    platform: 'android',
    keyboardVisible: true,
  }),
  0,
  'Hide shield while IME keyboard is open',
);
assert.equal(
  getBottomNavShieldHeight({ insets: button48Insets, navMode: 'unknown', platform: 'android' }),
  48,
  'Fallback shields tall >=36dp inset even before OEM nav mode resolves',
);
assert.equal(
  getBottomNavShieldHeight({ insets: button48Insets, navMode: 'buttons', platform: 'ios' }),
  0,
);

console.log('安全区导航模式与底栏避让测试通过');
