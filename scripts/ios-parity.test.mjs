import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * @param {string} relPath
 * @returns {string}
 */
function readRel(relPath) {
  return readFileSync(new URL(relPath, import.meta.url), 'utf8');
}

/**
 * @param {string} relPath
 * @param {Record<string, any>} imports
 */
function loadTs(relPath, imports = {}) {
  const source = readRel(relPath);
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, {
    module: mod,
    exports: mod.exports,
    require: (/** @type {string} */ name) => {
      if (!(name in imports)) throw new Error(`Unexpected import "${name}" in ${relPath}`);
      return imports[name];
    },
    console,
    Date,
  });
  return /** @type {any} */ (mod.exports);
}

// 1. app.json iOS 配置与版本同步校验
const appJson = JSON.parse(readRel('../app.json'));
assert.equal(appJson.expo.ios.bundleIdentifier, appJson.expo.android.package);
assert.equal(Number(appJson.expo.ios.buildNumber), Number(appJson.expo.android.versionCode));
assert.ok(appJson.expo.ios.infoPlist.UIBackgroundModes.includes('audio'));
assert.equal(appJson.expo.ios.infoPlist.UIFileSharingEnabled, true);
assert.equal(appJson.expo.ios.infoPlist.LSSupportsOpeningDocumentsInPlace, true);
assert.ok(appJson.expo.ios.infoPlist.NSSpeechRecognitionUsageDescription);
assert.ok(appJson.expo.ios.infoPlist.NSPhotoLibraryAddUsageDescription);
assert.ok(appJson.expo.ios.infoPlist.NSCalendarsWriteOnlyAccessUsageDescription);
assert.ok(appJson.expo.plugins.includes('./plugins/withYayaIosNative'));

// 2. Config Plugin 幂等注入 Podfile 校验
const withYayaIosNative = require('../plugins/withYayaIosNative.js');
const samplePodfile = `platform :ios, '15.1'\ntarget 'YayaMsg' do\n  use_expo_modules!\nend\n`;
const injectedOnce = withYayaIosNative.injectPodIntoPodfile(samplePodfile);
assert.ok(injectedOnce.includes("pod 'YayaIosNative', :path => '../ios-native'"));
const injectedTwice = withYayaIosNative.injectPodIntoPodfile(injectedOnce);
assert.equal(injectedTwice, injectedOnce, 'Config Plugin 注入 Podfile 必须幂等');

// 3. Podspec 与 Swift/ObjC 源文件完整性校验
const podspec = readRel('../ios-native/YayaIosNative.podspec');
assert.ok(podspec.includes('s.dependency "React-Core"'));
assert.ok(podspec.includes('s.dependency "libpag"'));
assert.ok(podspec.includes('s.dependency "ZegoExpressEngine"'));
assert.ok(podspec.includes('s.libraries    = ["z"]'));
assert.ok(podspec.includes('YayaNative/**/*.{h,m,mm,swift}'));

const requiredNativeFiles = [
  '../ios-native/YayaNative/YayaNativeBridge.m',
  '../ios-native/YayaNative/OnMicRecorderModule.swift',
  '../ios-native/YayaNative/PocketGiftEffectModule.swift',
  '../ios-native/YayaNative/NetfaceRtcModule.m',
  '../ios-native/YayaNative/YayaLiquidGlassViewManager.swift',
  '../ios-native/YayaNative/BiliLoginModule.swift',
  '../ios-native/YayaNative/LocalAsrModule.swift',
  '../ios-native/YayaNative/YayaSherpaOnnxRunner.h',
  '../ios-native/YayaNative/YayaSherpaOnnxRunner.m',
  '../ios-native/YayaNative/YayaZipExtractor.h',
  '../ios-native/YayaNative/YayaZipExtractor.m',
  '../ios-native/YayaNative/PublicDownloadsModule.swift',
  '../ios-native/YayaNative/HlsDownloaderModule.swift',
  '../ios-native/YayaNative/SecureVaultModule.swift',
  '../ios-native/YayaNative/CalendarExportModule.swift',
  '../ios-native/YayaNative/LocalReminderModule.swift',
  '../ios-native/YayaNative/MediaProbeModule.swift',
  '../ios-native/YayaNative/MediaTrimModule.swift',
  '../ios-native/YayaNative/VideoSnapshotModule.swift',
  '../ios-native/YayaNative/RadioServiceModule.swift',
  '../ios-native/YayaNative/NimProtocol.swift',
  '../ios-native/YayaNative/NimCommonlinkSession.swift',
  '../ios-native/YayaNative/NimQChatClient.swift',
  '../ios-native/YayaNative/NimChatroomClient.swift',
  '../ios-native/YayaNative/PocketNimQChatModule.swift',
  '../ios-native/YayaNative/PocketNimChatroomModule.swift',
];
for (const f of requiredNativeFiles) {
  assert.ok(existsSync(new URL(f, import.meta.url)), `缺少 iOS 原生文件: ${f}`);
}

// 4. Objective-C 桥接声明与 Swift @objc 类名/方法一一对齐
const bridgeSrc = readRel('../ios-native/YayaNative/YayaNativeBridge.m');
const expectedModules = [
  [
    'OnMicRecorder',
    '../ios-native/YayaNative/OnMicRecorderModule.swift',
    ['startRecording', 'stopRecording', 'updateStreamUrl', 'getState', 'recoverOrphanedRecordings'],
  ],
  [
    'PocketGiftEffect',
    '../ios-native/YayaNative/PocketGiftEffectModule.swift',
    ['playEffect', 'clearQueue'],
  ],
  ['BiliLoginModule', '../ios-native/YayaNative/BiliLoginModule.swift', ['fetchTicket']],
  [
    'LocalAsr',
    '../ios-native/YayaNative/LocalAsrModule.swift',
    [
      'getDeviceAsrProfile',
      'getPluginStatus',
      'downloadPlugin',
      'cancelPluginDownload',
      'uninstallPlugin',
      'clearPartialDownload',
      'transcribeLocal',
      'prepareAudioForCloud',
      'cleanupTempFile',
    ],
  ],
  [
    'PublicDownloads',
    '../ios-native/YayaNative/PublicDownloadsModule.swift',
    ['saveToDownloads', 'openPublicDownload', 'deletePublicDownload'],
  ],
  [
    'HlsDownloader',
    '../ios-native/YayaNative/HlsDownloaderModule.swift',
    ['downloadToMp4', 'cancelDownload', 'pauseDownload', 'cleanupTask'],
  ],
  ['SecureVault', '../ios-native/YayaNative/SecureVaultModule.swift', ['encrypt', 'decrypt']],
  ['CalendarExport', '../ios-native/YayaNative/CalendarExportModule.swift', ['insertEvent']],
  [
    'LocalReminder',
    '../ios-native/YayaNative/LocalReminderModule.swift',
    ['setForegroundContext', 'scheduleReminder', 'cancelReminder', 'cancelAllReminders'],
  ],
  ['MediaProbe', '../ios-native/YayaNative/MediaProbeModule.swift', ['getDurationSeconds']],
  ['MediaTrim', '../ios-native/YayaNative/MediaTrimModule.swift', ['trimMp4']],
  [
    'VideoSnapshot',
    '../ios-native/YayaNative/VideoSnapshotModule.swift',
    ['captureVideoFrame', 'captureViewBitmap', 'extractVideoThumbnail'],
  ],
  [
    'RadioServiceModule',
    '../ios-native/YayaNative/RadioServiceModule.swift',
    ['updateMedia', 'updateMediaEx', 'syncPosition', 'updateLyric', 'end'],
  ],
  [
    'PocketNimQChat',
    '../ios-native/YayaNative/PocketNimQChatModule.swift',
    [
      'connect',
      'subscribe',
      'subscribeBatch',
      'send',
      'sendCustom',
      'getRTCChannelOnlineMembers',
      'status',
      'disconnect',
    ],
  ],
  [
    'PocketNimChatroom',
    '../ios-native/YayaNative/PocketNimChatroomModule.swift',
    [
      'connect',
      'connectChannel',
      'connectChannelAuto',
      'fetchChannelHistory',
      'switchChannelRoom',
      'send',
      'disconnect',
      'disconnectChannel',
      'status',
      'channelStatus',
    ],
  ],
];

for (const [modName, swiftPath, methods] of expectedModules) {
  assert.ok(
    new RegExp(`RCT_EXTERN_MODULE\\(${modName}\\s*,`).test(bridgeSrc),
    `YayaNativeBridge.m 缺少模块声明: ${modName}`,
  );
  const swiftSrc = readRel(/** @type {string} */ (swiftPath));
  assert.ok(swiftSrc.includes(`@objc(${modName})`), `${swiftPath} 缺少 @objc(${modName})`);
  for (const method of /** @type {string[]} */ (methods)) {
    assert.ok(
      new RegExp(`RCT_EXTERN_METHOD\\(${method}(?:[:)])`).test(bridgeSrc),
      `YayaNativeBridge.m 缺少 ${modName}.${method}`,
    );
    assert.ok(
      new RegExp(`@objc\\(${method}(?:[:)])`).test(swiftSrc),
      `${swiftPath} 缺少 @objc(${method}...)`,
    );
  }
}

// 5. NimProtocol.swift 与 Android NimProtocol.kt 协议常量 1:1 一致
const ktNim = readRel('../android/app/src/main/java/com/yk1z/yayamsg/nim/NimProtocol.kt');
const swNim = readRel('../ios-native/YayaNative/NimProtocol.swift');
const ktRsa = ktNim.match(/RSA_PUBLIC_KEY_B64\s*=\s*"([^"]+)"/)?.[1];
const swRsa = swNim.match(/rsaPublicKeyB64\s*=\s*"([^"]+)"/)?.[1];
assert.ok(ktRsa && swRsa && ktRsa === swRsa, 'iOS/Android RSA 公钥必须逐字节一致');
assert.ok(swNim.includes('androidSdkVersion = 92110'));
assert.ok(swNim.includes('androidSdkHumanVersion = "9.21.10"'));
assert.ok(swNim.includes('androidUserAgent = "Native/9.21.10.14184"'));
assert.ok(swNim.includes('androidPackageName = "com.seine48.app"'));

// 6. Swift RCTEventEmitter.supportedEvents 覆盖所有 JS 侧监听事件名
const swQChat = readRel('../ios-native/YayaNative/PocketNimQChatModule.swift');
for (const ev of [
  'PocketNimQChat:status',
  'PocketNimQChat:nimStatus',
  'PocketNimQChat:customNotification',
  'PocketNimQChat:message',
]) {
  assert.ok(swQChat.includes(`"${ev}"`), `PocketNimQChatModule.swift 缺少事件 ${ev}`);
}
const swChatroom = readRel('../ios-native/YayaNative/PocketNimChatroomModule.swift');
for (const ev of [
  'PocketNimChatroom:status',
  'PocketNimChatroom:channelStatus',
  'PocketNimChatroom:message',
  'PocketNimChatroom:channelMessage',
  'PocketNimChatroom:online',
  'PocketNimChatroom:sendResult',
]) {
  assert.ok(swChatroom.includes(`"${ev}"`), `PocketNimChatroomModule.swift 缺少事件 ${ev}`);
}
const swRadio = readRel('../ios-native/YayaNative/RadioServiceModule.swift');
assert.ok(swRadio.includes('"RadioControlRequested"'));
assert.ok(swRadio.includes('"RadioStopRequested"'));
assert.ok(
  swRadio.includes('posEvent.positionTime * 1000.0'),
  'RadioServiceModule seek 事件必须以毫秒上报以对齐 musicPlayer.ts',
);
assert.ok(
  swRadio.includes('interruptionNotification'),
  'RadioServiceModule 必须监听 AVAudioSession 中断',
);
assert.ok(
  swRadio.includes('routeChangeNotification'),
  'RadioServiceModule 必须监听耳机/AirPods 拔出',
);
assert.ok(swRadio.includes('likeCommand'), 'RadioServiceModule 必须注册锁屏收藏按钮');
assert.ok(swRadio.includes('setPlaybackMeta'), 'RadioServiceModule 必须支持倍速与直播态同步');
assert.ok(swRadio.includes('setFavoriteState'), 'RadioServiceModule 必须支持收藏态同步');
assert.ok(swRadio.includes('NSCache'), 'RadioServiceModule 必须缓存锁屏封面');

const swAirPlay = readRel('../ios-native/YayaNative/YayaAirPlayPickerViewManager.swift');
assert.ok(
  swAirPlay.includes('AVRoutePickerView'),
  'YayaAirPlayPickerViewManager 必须封装原生 AVRoutePickerView',
);
assert.ok(
  bridgeSrc.includes(
    'RCT_EXTERN_REMAP_MODULE(YayaAirPlayPickerView, YayaAirPlayPickerViewManager, RCTViewManager)',
  ),
);
const swPlayerCtrl = readRel('../ios-native/YayaNative/YayaPlayerControlModule.swift');
assert.ok(
  swPlayerCtrl.includes('UIScreen.main.brightness'),
  'YayaPlayerControl 必须支持系统亮度调节',
);
assert.ok(swPlayerCtrl.includes('MPVolumeView'), 'YayaPlayerControl 必须支持系统音量调节');
assert.ok(swPlayerCtrl.includes('isIdleTimerDisabled'), 'YayaPlayerControl 必须支持防息屏');
assert.ok(bridgeSrc.includes('RCT_EXTERN_MODULE(YayaPlayerControl, NSObject)'));

const swSnap = readRel('../ios-native/YayaNative/VideoSnapshotModule.swift');
assert.ok(
  swSnap.includes('AVPlayerItemVideoOutput'),
  'VideoSnapshotModule 必须使用 AVPlayerItemVideoOutput 截帧',
);
assert.ok(
  swSnap.includes('AVAssetImageGenerator'),
  'VideoSnapshotModule 必须提供 VOD AVAssetImageGenerator 兜底',
);

const swAsr = readRel('../ios-native/YayaNative/LocalAsrModule.swift');
assert.ok(
  swAsr.includes('AVAssetExportPresetAppleM4A'),
  'LocalAsrModule 必须支持 .amr 转 .m4a 兜底',
);
assert.ok(
  swAsr.includes('YayaSherpaOnnxRunner') && swAsr.includes('YayaZipExtractor'),
  'LocalAsrModule 必须接入 SherpaOnnx 离线推理与流式 ZIP 解压',
);
assert.ok(
  podspec.includes('SherpaOnnxC.xcframework'),
  'YayaIosNative.podspec 必须链接 SherpaOnnxC.xcframework',
);
assert.ok(
  existsSync(new URL('../scripts/download-ios-sherpa.sh', import.meta.url)),
  '缺少 scripts/download-ios-sherpa.sh 下载脚本',
);

const swHaptics = readRel('../ios-native/YayaNative/YayaHapticsModule.swift');
assert.ok(
  swHaptics.includes('UIImpactFeedbackGenerator'),
  'YayaHaptics 必须使用 Apple Taptic Engine',
);
assert.ok(bridgeSrc.includes('RCT_EXTERN_MODULE(YayaHaptics, NSObject)'));

const swSafari = readRel('../ios-native/YayaNative/YayaSafariModule.swift');
assert.ok(
  swSafari.includes('SFSafariViewController'),
  'YayaSafari 必须使用原生 SFSafariViewController',
);
assert.ok(bridgeSrc.includes('RCT_EXTERN_MODULE(YayaSafari, NSObject)'));

const swDownloads = readRel('../ios-native/YayaNative/PublicDownloadsModule.swift');
assert.ok(
  swDownloads.includes('QLPreviewController'),
  'PublicDownloadsModule 必须支持 QuickLook 原生预览',
);

const swBili = readRel('../ios-native/YayaNative/BiliLoginModule.swift');
assert.ok(
  swBili.includes('willPerformHTTPRedirection'),
  'BiliLoginModule 必须禁用自动重定向以保留 Cookie',
);

const swReminder = readRel('../ios-native/YayaNative/LocalReminderModule.swift');
assert.ok(
  swReminder.includes('UNUserNotificationCenterDelegate'),
  'LocalReminderModule 必须实现 UNUserNotificationCenterDelegate 前台展示策略',
);
assert.ok(
  swReminder.includes('willPresent notification: UNNotification'),
  'LocalReminderModule 必须实现前台 willPresent 回调',
);

const netImgSrc = readRel('../src/components/NetworkImage.tsx');
assert.ok(netImgSrc.includes("from 'expo-image'"), 'NetworkImage 必须使用 expo-image 底层缓存');

const podspecSrc = readRel('../ios-native/YayaIosNative.podspec');
for (const fw of ['AVKit', 'CoreImage', 'CoreVideo', 'SafariServices', 'QuickLook']) {
  assert.ok(podspecSrc.includes(`"${fw}"`), `YayaIosNative.podspec 缺少系统框架 ${fw}`);
}
assert.equal(
  appJson?.expo?.orientation,
  'default',
  'app.json orientation 必须为 default 以允许 iPhone 全屏横屏',
);
const swGlass = readRel('../ios-native/YayaNative/YayaLiquidGlassViewManager.swift');
assert.ok(
  swGlass.includes('UIGlassEffect'),
  'YayaLiquidGlassViewManager 必须接入 iOS 26 官方 UIGlassEffect',
);
assert.ok(
  bridgeSrc.includes(
    'RCT_EXTERN_REMAP_MODULE(YayaLiquidGlassView, YayaLiquidGlassViewManager, RCTViewManager)',
  ),
);
const nativeTabSrc = readRel('../src/navigation/NativeIosTabNavigator.tsx');
assert.ok(
  nativeTabSrc.includes('<Tabs.Host') &&
    nativeTabSrc.includes('<Tabs.Screen') &&
    nativeTabSrc.includes('experimentalControlNavigationStateInJS') &&
    nativeTabSrc.includes("type: 'sfSymbol'"),
  'NativeIosTabNavigator 必须接入 react-native-screens 原生 UITabBarController (iOS 26/27 液态玻璃 Dock)',
);
const glassJsSrc = readRel('../src/native/IosLiquidGlassView.tsx');
assert.ok(
  glassJsSrc.includes('getNativeLiquidGlassConfig()?.Constants?.supportsOfficialLiquidGlass') &&
    glassJsSrc.includes('IOS_MAJOR_VERSION >= 26'),
  'IosLiquidGlassView 必须从 ViewManager Constants 读取液态玻璃能力并覆盖 iOS 26/27+',
);
const proguardSrc = readRel('../android/app/proguard-rules.pro');
for (const rule of [
  '-keep class im.zego.** { *; }',
  '-keep class com.zego.** { *; }',
  '-keep class io.antmedia.rtmp_client.** { *; }',
]) {
  assert.ok(proguardSrc.includes(rule), `proguard-rules.pro 缺少防闪退保留规则: ${rule}`);
}
const uiAppFonts = appJson?.expo?.ios?.infoPlist?.UIAppFonts || [];
assert.ok(
  uiAppFonts.includes('MaterialCommunityIcons.ttf'),
  'app.json expo.ios.infoPlist.UIAppFonts 必须注册 MaterialCommunityIcons.ttf',
);
const objCNetface = readRel('../ios-native/YayaNative/NetfaceRtcModule.m');
assert.ok(objCNetface.includes('RCT_EXPORT_MODULE(NetfaceRtc)'));
assert.ok(objCNetface.includes('RCT_EXPORT_MODULE(NetfaceVideoView)'));
assert.ok(objCNetface.includes('ZegoExpressEngine'));

// 7. iOS 运行时沙箱测试：9 个桥接全部可用 + 事件走 NativeEventEmitter（不走 DeviceEventEmitter）
/** @type {string[]} */
const nativeEmittedEvents = [];
/** @type {string[]} */
const deviceEmittedEvents = [];

class FakeNativeEventEmitter {
  /** @param {any} mod */
  constructor(mod) {
    this.mod = mod;
  }
  /** @param {string} name @param {any} cb */
  addListener(name, cb) {
    nativeEmittedEvents.push(name);
    return { remove: () => {}, cb };
  }
}

const iosReactNativeMock = {
  Platform: { OS: 'ios', Version: '18.0' },
  NativeEventEmitter: FakeNativeEventEmitter,
  DeviceEventEmitter: {
    addListener: (/** @type {string} */ name) => {
      deviceEmittedEvents.push(name);
      return { remove: () => {} };
    },
  },
  requireNativeComponent: () => null,
  NativeModules: {
    SecureVault: {
      encrypt: async (/** @type {string} */ s) => `enc:${s}`,
      decrypt: async () => 'ok',
    },
    CalendarExport: { insertEvent: async () => true },
    LocalReminder: {
      scheduleReminder: async () => true,
      cancelReminder: async () => true,
      cancelAllReminders: async () => true,
    },
    MediaProbe: { getDurationSeconds: async () => 123.5 },
    MediaTrim: {
      trimMp4: async () => ({
        cacheUri: 'file:///clip.mp4',
        publicUri: 'file:///clip.mp4',
        fileName: 'clip.mp4',
        durationMs: 5000,
        sizeBytes: 1024,
      }),
    },
    VideoSnapshot: {
      captureVideoFrame: async () => ({
        fileUri: 'file:///shot.png',
        contentUri: 'file:///shot.png',
        filename: 'shot.png',
        width: 100,
        height: 100,
      }),
      captureViewBitmap: async () => ({
        fileUri: 'file:///card.png',
        contentUri: 'file:///card.png',
        filename: 'card.png',
        width: 100,
        height: 100,
      }),
      extractVideoThumbnail: async () => ({
        uri: 'file:///thumb.jpg',
        width: 360,
        height: 480,
      }),
    },
    RadioServiceModule: {
      updateMedia: () => {},
      updateMediaEx: () => {},
      syncPosition: () => {},
      updateLyric: () => {},
      end: () => {},
    },
    PocketNimQChat: {
      connect: async () => true,
      subscribe: async () => true,
      subscribeBatch: async () => true,
      send: async () => 'cid',
      sendCustom: async () => 'cid',
      getRTCChannelOnlineMembers: async () => [],
      status: async () => ({
        state: 'connected',
        nimState: 'connected',
        connected: true,
        nimConnected: true,
      }),
      disconnect: () => {},
    },
    PocketNimChatroom: {
      connect: async () => true,
      send: async () => 'cid',
      disconnect: () => {},
      status: async () => ({ state: 'connected', detail: '', connected: true }),
      connectChannel: async () => true,
      connectChannelAuto: async () => true,
      fetchChannelHistory: async () => [],
      switchChannelRoom: async () => true,
      disconnectChannel: () => {},
      channelStatus: async () => ({ state: 'connected', detail: '', connected: true }),
    },
  },
};

const vaultIos = loadTs('../src/native/SecureVault.ts', { 'react-native': iosReactNativeMock });
assert.equal(vaultIos.isSecureVaultAvailable, true);
assert.equal(await vaultIos.encryptSecret('hello'), 'enc:hello');

const calIos = loadTs('../src/native/CalendarExport.ts', { 'react-native': iosReactNativeMock });
assert.equal(calIos.isCalendarExportAvailable, true);
assert.equal(await calIos.insertCalendarEvent({ title: '公演', startMs: 1000, endMs: 2000 }), true);

const remIos = loadTs('../src/native/LocalReminder.ts', { 'react-native': iosReactNativeMock });
assert.equal(remIos.isLocalReminderAvailable, true);
assert.equal(await remIos.scheduleLocalReminder('r1', Date.now() + 60_000, 't', 'b'), true);

const probeIos = loadTs('../src/native/MediaProbe.ts', {
  'react-native': iosReactNativeMock,
  '../constants': { USER_AGENT: 'UA' },
});
assert.equal(probeIos.isMediaProbeAvailable, true);
assert.equal(await probeIos.probeMediaDurationSeconds('https://example.com/a.mp4'), 123.5);

const trimIos = loadTs('../src/native/MediaTrim.ts', { 'react-native': iosReactNativeMock });
assert.equal(trimIos.isMediaTrimAvailable, true);

const snapIos = loadTs('../src/native/VideoSnapshot.ts', { 'react-native': iosReactNativeMock });
assert.equal(snapIos.isVideoSnapshotAvailable, true);

const qchatIos = loadTs('../src/native/PocketNimQChat.ts', { 'react-native': iosReactNativeMock });
assert.equal(qchatIos.isPocketNimQChatAvailable(), true);
const offQ = qchatIos.onQChatMessage(() => {});
offQ();

const chatroomIos = loadTs('../src/native/PocketNimChatroom.ts', {
  'react-native': iosReactNativeMock,
});
assert.equal(chatroomIos.isPocketNimChatroomAvailable(), true);
const offC = chatroomIos.onChatroomChannelMessage('global', () => {});
offC();

const liveIos = loadTs('../src/native/LivePlayer.ts', {
  'react-native': iosReactNativeMock,
  './RadioExo': { isNativeExoDisabled: () => false },
});
const offR = liveIos.onRadioControlRequested(() => {});
offR();

assert.ok(nativeEmittedEvents.includes('PocketNimQChat:message'));
assert.ok(nativeEmittedEvents.includes('PocketNimChatroom:channelMessage'));
assert.ok(nativeEmittedEvents.includes('RadioControlRequested'));
assert.equal(
  deviceEmittedEvents.length,
  0,
  'iOS 原生事件必须绑定到 NativeEventEmitter 而非 DeviceEventEmitter',
);

// 8. 播放器 90°/270° 旋转容器尺寸回归：必须交换宽高并居中以防横置画面左右裁切
const rotMod = loadTs('../src/player/utils/rotationLayout.ts', {});
const r0 = rotMod.computeRotatedMediaBox(393, 852, 0);
assert.equal(r0.swapped, false);
assert.equal(r0.width, 393);
assert.equal(r0.height, 852);
const r90 = rotMod.computeRotatedMediaBox(393, 852, 90);
assert.equal(r90.swapped, true);
assert.equal(r90.width, 852);
assert.equal(r90.height, 393);
assert.equal(r90.left, (393 - 852) / 2);
assert.equal(r90.top, (852 - 393) / 2);
const r270 = rotMod.computeRotatedMediaBox(393, 852, 270);
assert.equal(r270.swapped, true);
assert.equal(r270.width, 852);
assert.equal(r270.height, 393);
const r180 = rotMod.computeRotatedMediaBox(393, 852, 180);
assert.equal(r180.swapped, false);

// 9. iOS 音乐默认禁用 Android Exo + 直播流优先 HLS + 程序化 PiP 控制器回归
const radioExoIos = loadTs('../src/native/RadioExo.ts', {
  'react-native': iosReactNativeMock,
  '../utils/runtimeLog': { logInfo: () => {}, logWarn: () => {}, logError: () => {} },
});
assert.equal(
  radioExoIos.isNativeExoDisabled(),
  true,
  'iOS 必须默认禁用 Android Exo 以挂载 AVPlayer 音乐引擎',
);
radioExoIos.setNativeExoDisabled(false);
assert.equal(radioExoIos.isNativeExoDisabled(), true, 'iOS 不允许重置 nativeExoDisabled 为 false');

const pipIos = loadTs('../src/utils/pip.ts', {
  'react-native': iosReactNativeMock,
});
let pipEnteredCount = 0;
const unregPip = pipIos.registerIosPipController({
  enter: () => {
    pipEnteredCount += 1;
  },
  exit: () => {},
});
assert.equal(pipIos.enterPipMode(), true, 'iOS 注册 PiP 控制器后 enterPipMode 必须返回 true');
assert.equal(pipEnteredCount, 1);
unregPip();
assert.equal(pipIos.enterPipMode(), false);

// 10. iOS 26 液态玻璃圆角配置、原生开关、顶部间距修复与全屏播放器双层交叉淡入回归
assert.ok(
  swGlass.includes('cornerConfiguration'),
  'YayaLiquidGlassViewManager.swift 必须在 iOS 26+ 配置 cornerConfiguration',
);
const glassToggleSrc = readRel('../src/components/GlassToggle.tsx');
assert.ok(
  glassToggleSrc.includes('isIos26OrNewer') && glassToggleSrc.includes('Switch'),
  'GlassToggle.tsx 必须在 iOS 26+ 使用原生 Switch',
);
const settingsScreenSrc = readRel('../src/screens/SettingsScreen.tsx');
assert.ok(
  settingsScreenSrc.includes('automaticallyAdjustContentInsets={false}') &&
    settingsScreenSrc.includes('contentInsetAdjustmentBehavior="never"'),
  'SettingsScreen.tsx 主 ScrollView 必须禁用 automaticallyAdjustContentInsets 与 contentInsetAdjustmentBehavior',
);
const homeScreenSrc = readRel('../src/screens/HomeScreen.tsx');
assert.ok(
  homeScreenSrc.includes('automaticallyAdjustContentInsets={false}') &&
    homeScreenSrc.includes('contentInsetAdjustmentBehavior="never"'),
  'HomeScreen.tsx 主 ScrollView 必须禁用 automaticallyAdjustContentInsets 与 contentInsetAdjustmentBehavior',
);
const fullScreenPlayerSrc = readRel('../src/components/FullScreenPlayer.tsx');
assert.ok(
  fullScreenPlayerSrc.includes('Gesture.Tap') && fullScreenPlayerSrc.includes('lyricsMix'),
  'FullScreenPlayer.tsx 必须支持封面点击切换歌词 (Gesture.Tap) 与双层交叉淡入 (lyricsMix)',
);

// 11. 云握手 iOS/JS 对齐与防回退校验
assert.match(
  podspecSrc,
  /s\.dependency\s+["']ZegoExpressEngine["']\s*,\s*["'](?:~>\s*)?3\.25(?:\.\d+)?["']/,
  'YayaIosNative.podspec 必须固定 ZegoExpressEngine 3.25 版本',
);
for (const marker of [
  'ZegoRoomModeMultiRoom',
  'curRole',
  'AVAudioSession',
  '_destroyInFlight',
  'invalidate',
]) {
  assert.ok(objCNetface.includes(marker), `NetfaceRtcModule.m 必须包含 ${marker}`);
}
const swCommonlink = readRel('../ios-native/YayaNative/NimCommonlinkSession.swift');
assert.ok(
  swCommonlink.includes('PendingKey') && !swCommonlink.includes('pending[serial]'),
  'NimCommonlinkSession.swift 必须使用 PendingKey 而非裸 serial 作为 pending 键',
);
const netfaceScreenSrc = readRel('../src/screens/NetfaceScreen.tsx');
assert.ok(
  netfaceScreenSrc.includes('gestureEnabled: !(session || entering)'),
  'NetfaceScreen.tsx 必须在通话或入场中禁用 iOS 侧滑返回 (gestureEnabled)',
);

// 12. QChat 与 Chatroom 双端并发/重连/417 对齐回归
const ktQChat = readRel('../android/app/src/main/java/com/yk1z/yayamsg/nim/NimQChatClient.kt');
const swQChatClient = readRel('../ios-native/YayaNative/NimQChatClient.swift');
assert.ok(
  ktQChat.includes('CLIENT_TYPE_CANDIDATES = listOf(2, 1, 16, 4, 32)') &&
    ktQChat.includes('currentClientType()') &&
    !ktQChat.includes('joinCode == 417'),
  'NimQChatClient.kt 必须对齐候选槽位、锁内读取 clientType 且不再对 417 重发 24/10',
);
assert.ok(
  !swQChatClient.includes('maxBootAttempts') &&
    !swQChatClient.includes('maxQChatLinkRetryRounds') &&
    !swQChatClient.includes('joinCode == 417'),
  'NimQChatClient.swift 不得在有限重试后永久退出，且不再对 417 重发 24/10',
);
const ktChatroom = readRel(
  '../android/app/src/main/java/com/yk1z/yayamsg/nim/PocketNimChatroomModule.kt',
);
assert.ok(
  !ktChatroom.includes('putString("roomId", slot.roomId)') &&
    ktChatroom.includes('oldPendingClient = slot.pendingClient'),
  'PocketNimChatroomModule.kt 非默认通道事件必须使用参数 roomId 并在 connectInternal 原子摘除旧连接',
);
assert.ok(
  swChatroom.includes('oldConnectRej?("E_CANCELLED", "已切换到新房间", nil)') &&
    swChatroom.includes('slot.lastStatus == "reconnecting"') &&
    swChatroom.includes('let pendingClient = slot.pendingClient'),
  'PocketNimChatroomModule.swift 必须拒绝被切换覆盖的 connect、兼容 reconnecting 并原子摘除旧连接',
);

// 13. iOS 防 2/5 踢线互顶回归校验
assert.ok(
  swCommonlink.includes('kickBackoffUntilMs') && swCommonlink.includes('forceAfterKick'),
  'NimCommonlinkSession.swift 必须包含 kickBackoffUntilMs 与 forceAfterKick 防互顶保护',
);
const swHandleSync = swQChatClient.match(
  /private func handleSyncNimPacket[\s\S]*?private func handleNimPacket/,
);
assert.ok(swHandleSync, 'NimQChatClient.swift 必须包含 handleSyncNimPacket');
assert.ok(
  !swHandleSync[0].includes('session?.requestFastRetry()'),
  'NimQChatClient.swift 在收到 2/5 踢线时严禁调用 session?.requestFastRetry()',
);

// 14. v2.15.1 iOS 液态玻璃、备用播放器防连跳/播完暂停、旧收藏取消与下载收尾竞态回归
const floatingDockSrc = readRel('../src/components/FloatingTopDockBar.tsx');
assert.ok(
  floatingDockSrc.includes("Platform.OS === 'android' && hidden"),
  'FloatingTopDockBar 在 iOS 上不得因 push/pop hidden 卸载原生液态玻璃',
);
const appSrc = readRel('../App.tsx');
assert.ok(
  appSrc.includes('fallbackConsecErrorRef') &&
    appSrc.includes('sleepAfterTrack') &&
    appSrc.includes("repeat={playModeG === 'single' && !sleepAfterTrackG}"),
  'App.tsx fallback <Video> 必须具备连续报错熔断与播完本首暂停支持',
);
const musicStoreSrc = readRel('../src/store/musicPlayerStore.ts');
assert.ok(
  musicStoreSrc.includes('if (hasK3 || hasId || hasK2)'),
  'musicPlayerStore toggleFavorite 命中任意历史收藏键时必须首次点击即移除',
);
const playerCoreSrc = readRel('../src/player/core/PlayerCore.tsx');
assert.ok(
  playerCoreSrc.includes('retryNonce > 0 && pos > 1'),
  'PlayerCore 重建/重试时必须优先使用当前播放位置而非过期 externalResumeAt',
);
const pocketApiParitySrc = readRel('../src/api/pocket48.ts');
assert.ok(
  pocketApiParitySrc.includes('status === 401 || (status >= 401000 && status <= 401999)'),
  'getRoomGateInfo 必须识别数值型 401/401004 登录失效状态码',
);
const downloadsSrc = readRel('../src/services/downloads.ts');
assert.match(
  downloadsSrc,
  /resolveWithTimeout\(danmakuPromise,\s*DANMAKU_FINALIZE_TIMEOUT_MS,\s*\{\}\),\s*\]\);[\s\S]{0,400}if\s*\(pauseRequested\)[\s\S]{0,400}if\s*\(cancelled\)/,
  'downloads finalizeDownload 必须在异步导出和弹幕收尾后复检暂停/取消标记',
);

// 15. iOS 原生竞态、HLS 回退、ASR 队列隔离、心跳/DoH 对齐、AudioSession 恢复回归
assert.ok(
  swChatroom.includes('if slot.client === active {') &&
    swChatroom.includes('staleClient = true') &&
    swChatroom.includes('reject("E_CANCELLED", "聊天室连接已变更", nil)'),
  'PocketNimChatroomModule.swift send() 必须在 beforeWrite 校验 slot.client === active 防挂起/泄漏',
);
const swHls = readRel('../ios-native/YayaNative/HlsDownloaderModule.swift');
assert.ok(
  swHls.includes('loadValuesAsynchronously') &&
    swHls.includes('shouldRetryFallback') &&
    swHls.includes('presetName: AVAssetExportPresetHighestQuality'),
  'HlsDownloaderModule.swift 必须异步预加载并在 Passthrough 失败后回退 HighestQuality',
);
assert.ok(
  swAsr.includes('transferQueue') &&
    swAsr.includes('cloudPrepQueue') &&
    swAsr.includes('transferQueue.async'),
  'LocalAsrModule.swift 必须将阻塞下载与状态/云端预处理队列隔离',
);
assert.ok(
  swCommonlink.includes('minHeartbeatTimeoutMs: Int64 = 90_000') &&
    swCommonlink.includes('max(hbInterval * 3, Self.minHeartbeatTimeoutMs)') &&
    !swCommonlink.includes('realIp != sysIp'),
  'NimCommonlinkSession.swift 必须对齐 90s 心跳超时并在系统 DNS 有效时跳过阻塞 DoH',
);
assert.ok(
  swRadio.includes('isInterrupted') &&
    swRadio.includes('shouldActivate: isPlaying') &&
    swRadio.includes('self.commandsRegistered = false') &&
    swRadio.includes('self.isSessionActive = false'),
  'RadioServiceModule.swift 必须正确处理激活失败、中断期间跳过激活及媒体服务重置恢复',
);

// 16. Android ↔ iOS ASR/VAD 升级对齐回归 (FunASR-Nano, TEN/Silero VAD, 动态热词, 240ms 停顿谷 & 自适应底噪)
const ktAsr = readRel('../android/app/src/main/java/com/yk1z/yayamsg/LocalAsrModule.kt');
const ktAsrFiles = readRel('../android/app/src/main/java/com/yk1z/yayamsg/LocalAsrModelFiles.kt');
const ktPcm = readRel('../android/app/src/main/java/com/yk1z/yayamsg/AudioPcmDecoder.kt');
const swSherpaH = readRel('../ios-native/YayaNative/YayaSherpaOnnxRunner.h');
const swSherpaM = readRel('../ios-native/YayaNative/YayaSherpaOnnxRunner.m');
const voiceAsrSrc = readRel('../src/services/voiceAsr.ts');

assert.ok(
  ktAsr.includes('OfflineFunAsrNanoModelConfig') &&
    ktAsr.includes('funasrNano = fnCfg') &&
    ktAsrFiles.includes('resolveFunAsrLanguage'),
  'Android 必须接入 FunASR-Nano 配置与语言映射',
);
assert.ok(
  swSherpaH.includes('encoderAdaptor:(nullable NSString *)encoderAdaptor') &&
    swSherpaM.includes('cfg.model_config.funasr_nano.encoder_adaptor') &&
    swSherpaM.includes('cfg.model_config.funasr_nano.hotwords = hwKey.UTF8String') &&
    swAsr.includes('resolveFunAsrLanguage') &&
    swAsr.includes('case "funasr-nano": return (20, 4)'),
  'iOS 必须接入 SherpaOnnxOfflineFunASRNanoModelConfig 与语言/分片映射',
);
assert.ok(
  ktAsr.includes('wantEngine == "qwen3-asr" || wantEngine == "funasr-nano"') &&
    swSherpaM.includes(
      '[wantEngine isEqualToString:@"qwen3-asr"] || [wantEngine isEqualToString:@"funasr-nano"]',
    ),
  'Android 与 iOS 均必须为 qwen3-asr 与 funasr-nano 传递 hotwords',
);
assert.ok(
  ktAsr.includes('TenVadModelConfig') &&
    ktAsr.includes('SileroVadModelConfig') &&
    swSherpaH.includes('detectSpeechSegments:') &&
    swSherpaM.includes('vcfg.ten_vad.') &&
    swSherpaM.includes('vcfg.silero_vad.') &&
    swSherpaM.includes('SherpaOnnxCreateVoiceActivityDetector') &&
    swSherpaM.includes('SherpaOnnxDestroySpeechSegment') &&
    swSherpaM.includes('SherpaOnnxDestroyVoiceActivityDetector') &&
    swAsr.includes('segmentAudioWithVadIfAvailable') &&
    swAsr.includes('mergeVadSpeechSegments'),
  'Android 与 iOS 均必须支持 TEN-VAD / Silero VAD 检测、合并及完整指针释放',
);
assert.ok(
  ktPcm.includes('sr * 24 / 100') &&
    ktPcm.includes('sr / 25') &&
    ktPcm.includes('noiseFloor * 2.2') &&
    swAsr.includes('sr * 24 / 100') &&
    swAsr.includes('sr / 25') &&
    swAsr.includes('noiseFloor * 2.2'),
  'Android 与 iOS 均必须同步 240ms 停顿谷分片与 15% 分位自适应底噪裁剪',
);
assert.ok(
  swAsr.includes('Self.isVadModelId(cleanId)'),
  'LocalAsrModule.swift 安装或卸载 VAD 插件时必须释放缓存 runner',
);
const cloudFnMatch = voiceAsrSrc.match(/async function requestCloudTranscription[\s\S]*?\n\}/);
assert.ok(cloudFnMatch, 'voiceAsr.ts 必须包含 requestCloudTranscription');
assert.ok(
  voiceAsrSrc.includes("engineType === 'qwen3-asr' || engineType === 'funasr-nano'") &&
    voiceAsrSrc.includes('buildIdolAsrHotwords(') &&
    !/hotwords/i.test(cloudFnMatch[0]),
  'voiceAsr.ts 必须仅向本地大模型传递动态热词，严禁将 hotwords 发送到云端转写接口',
);

console.log('✅ iOS 原生模块契约、协议一致性和运行时桥接回归单测全部通过');
