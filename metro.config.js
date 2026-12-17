const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// 保留 wasm 资源扩展名支持
config.resolver.assetExts.push('wasm');

function detectPlusChannel() {
  if (
    String(process.env.YAYA_FLAVOR || '')
      .trim()
      .toLowerCase() === 'plus'
  ) {
    return true;
  }
  try {
    const chFile = path.resolve(__dirname, 'src/constants/buildChannel.ts');
    const src = fs.readFileSync(chFile, 'utf8');
    return /BUILD_CHANNEL[^=]*=\s*'plus'/.test(src);
  } catch {
    return false;
  }
}

const isPlusChannel = detectPlusChannel();
const presenceProbeImpl = path.resolve(__dirname, 'src/screens/PresenceProbeScreen.tsx');
const presenceProbeEntry = path.resolve(__dirname, 'src/screens/PresenceProbeEntry.tsx');
const useLocalPlusProbe = isPlusChannel && fs.existsSync(presenceProbeImpl);

// 隔离 public / plus 的 Metro 编译缓存，防止切渠道出包命中旧渠道模块解析结果
config.cacheVersion = useLocalPlusProbe ? 'yaya-plus-v1' : 'yaya-public-v1';

// 云信 RN SDK（src/third_party/nim/NIM_Web_SDK_rn.js）在模块顶层硬 require 了
// @react-native-community/push-notification-ios。牙牙不使用云信离线推送，
// 这里把它重定向到本地空实现，避免为此引入一个用不到的 iOS 原生依赖。
const pushNotificationIosStub = path.resolve(
  __dirname,
  'src/third_party/nim/push-notification-ios-stub.js',
);

const defaultResolveRequest = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === '@react-native-community/push-notification-ios') {
    return { filePath: pushNotificationIosStub, type: 'sourceFile' };
  }
  if (
    moduleName === '../screens/PresenceProbeEntry' ||
    moduleName === './PresenceProbeEntry' ||
    moduleName.endsWith('/screens/PresenceProbeEntry')
  ) {
    return {
      filePath: useLocalPlusProbe ? presenceProbeImpl : presenceProbeEntry,
      type: 'sourceFile',
    };
  }
  if (defaultResolveRequest) {
    return defaultResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
