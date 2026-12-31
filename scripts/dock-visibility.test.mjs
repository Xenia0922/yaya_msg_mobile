import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(
  new URL('../src/navigation/tabBarVisibility.ts', import.meta.url),
  'utf8',
);
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(compiled, { module, exports: module.exports });
const { shouldHideTabBar } = module.exports;
const hidden = { Media: true, Rooms: false };
assert.equal(shouldHideTabBar('Media', true, hidden), true, '直播播放器中隐藏');
assert.equal(shouldHideTabBar('Settings', true, hidden), false, '后台直播不得隐藏设置页底栏');
hidden.Rooms = true;
assert.equal(shouldHideTabBar('Settings', true, hidden), false, '后台房间不得隐藏设置页底栏');
assert.equal(shouldHideTabBar('Rooms', true, hidden), true, '房间中隐藏');
assert.equal(shouldHideTabBar('Home', false, hidden), true, '进入二级页面时隐藏');
hidden.Rooms = false;
assert.equal(shouldHideTabBar('Rooms', true, hidden), false, '离开房间后恢复');

// 验证 DockPortal TopDock 状态队列在不同切 Tab 顺序下的终态一致性
const dockSource = readFileSync(
  new URL('../src/components/DockPortal.tsx', import.meta.url),
  'utf8',
);
const dockCompiled = ts.transpileModule(dockSource, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
}).outputText;
let latestTopDock = null;
const dockImports = {
  react: {
    __esModule: true,
    default: {
      memo: (fn) => fn,
      createElement: (type, props) => ({ type, props }),
    },
    useSyncExternalStore: (subscribe, getSnapshot) => {
      subscribe(() => {
        latestTopDock = getSnapshot();
      });
      latestTopDock = getSnapshot();
      return latestTopDock;
    },
  },
  './AppTabBar': { AppTabBar: () => null },
  './FloatingTopDockBar': { FloatingTopDockBar: 'FloatingTopDockBar' },
};
const dockModule = { exports: {} };
vm.runInNewContext(dockCompiled, {
  module: dockModule,
  exports: dockModule.exports,
  require: (id) => {
    if (dockImports[id]) return dockImports[id];
    throw new Error(`Unexpected import: ${id}`);
  },
});
const { TopDockHost, setTopDockEntry, removeTopDockEntry } = dockModule.exports;
assert.equal(TopDockHost(), null);
setTopDockEntry('home', { id: 'home', hidden: false });
const mountedHome = TopDockHost();
assert.equal(mountedHome.type, 'FloatingTopDockBar');
assert.equal(mountedHome.props.entry.id, 'home');
// Home 失焦 -> Media 聚焦
removeTopDockEntry('home');
setTopDockEntry('media', { id: 'media', leftFlush: true, hidden: false });
assert.equal(TopDockHost().props.entry.id, 'media');
// Home 先聚焦 -> Media 后失焦（React 子组件逆序切 Tab）
setTopDockEntry('home', { id: 'home', hidden: false });
removeTopDockEntry('media');
assert.equal(TopDockHost().props.entry.id, 'home');

// 静态回归门禁：MediaScreen 播放器覆盖层打开时必须隐藏顶部 FloatingTabHeader，且 headerSeg 必须显式给宽防 Yoga 塌陷
const mediaScreenSource = readFileSync(
  new URL('../src/screens/MediaScreen.tsx', import.meta.url),
  'utf8',
);
assert.match(
  mediaScreenSource,
  /<FloatingTabHeader[\s\S]{0,200}hidden=\{playerOverlayVisible\}/,
  'MediaScreen 播放覆盖层开启时必须向 FloatingTabHeader 传入 hidden={playerOverlayVisible}',
);
assert.match(
  mediaScreenSource,
  /headerSegStyle\s*=\s*useMemo\([\s\S]{0,160}width:\s*getFloatingTwoTabSegmentWidth\(/,
  'MediaScreen headerSegStyle 必须通过 getFloatingTwoTabSegmentWidth 显式给宽，避免 GlassSegmented(bare) 塌成 0 宽细线',
);
const roomsScreenSource = readFileSync(
  new URL('../src/screens/FollowedRoomsScreen.tsx', import.meta.url),
  'utf8',
);
assert.match(
  roomsScreenSource,
  /roomsHeaderSegStyle\s*=\s*useMemo\([\s\S]{0,160}width:\s*getFloatingTwoTabSegmentWidth\(/,
  'FollowedRoomsScreen roomsHeaderSegStyle 必须与 MediaScreen 共用 getFloatingTwoTabSegmentWidth 统一宽度',
);
console.log('底栏与顶栏 DockPortal 状态切换测试通过');
