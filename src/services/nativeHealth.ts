import { NativeModules, Platform } from 'react-native';
import { logInfo, logWarn } from '../utils/runtimeLog';

const REQUIRED_MODULES: Array<{ name: string; purpose: string; optional?: boolean }> = [
  { name: 'RadioServiceModule', purpose: '电台前台服务/通知' },
  { name: 'RadioExoModule', purpose: '音乐 ExoPlayer 桥' },
  { name: 'LivePlayerModule', purpose: '全屏沉浸 + 直播首帧事件' },
  { name: 'PipController', purpose: '系统画中画' },
  { name: 'BiliLoginModule', purpose: 'B站扫码登录' },
  { name: 'PocketNimChatroom', purpose: '直播弹幕聊天室（commonlink）' },
  { name: 'PocketNimQChat', purpose: '房间消息圈组（commonlink）' },
  { name: 'ApkUpdater', purpose: '应用内更新下载/安装' },
  { name: 'MediaProbe', purpose: '音视频时长探测' },
  { name: 'PublicDownloads', purpose: '导出到系统下载目录', optional: true },
  { name: 'HlsDownloader', purpose: 'HLS 录播下载与转封装', optional: true },
  { name: 'PocketGiftEffect', purpose: '礼物全屏特效（libpag）', optional: true },
  { name: 'NetfaceRtc', purpose: '云握手音视频引擎（ZEGO）', optional: true },
  { name: 'PushNotify', purpose: '后台实时消息提醒服务', optional: true },
  { name: 'SecureVault', purpose: '凭据加密仓（缺失=凭据退回明文）' },
];

const IOS_REQUIRED_MODULES: Array<{ name: string; purpose: string; optional?: boolean }> = [
  { name: 'SecureVault', purpose: 'Keychain 凭据加密仓' },
  { name: 'PocketNimChatroom', purpose: '直播弹幕聊天室（commonlink）' },
  { name: 'PocketNimQChat', purpose: '房间消息圈组（commonlink）' },
  { name: 'RadioServiceModule', purpose: '锁屏播控与后台音频会话' },
  { name: 'BiliLoginModule', purpose: 'B站扫码登录' },
  { name: 'MediaProbe', purpose: '音视频时长探测' },
  { name: 'LocalAsr', purpose: 'Apple 原生语音转文字', optional: true },
  { name: 'PublicDownloads', purpose: '导出至苹果「文件」目录', optional: true },
  { name: 'HlsDownloader', purpose: 'HLS 录播导出 MP4', optional: true },
  { name: 'MediaTrim', purpose: '无损视频切片导出', optional: true },
  { name: 'VideoSnapshot', purpose: '视图与翻牌海报截图', optional: true },
  { name: 'CalendarExport', purpose: '系统日历导出', optional: true },
  { name: 'LocalReminder', purpose: '本地通知提醒', optional: true },
  { name: 'OnMicRecorder', purpose: '上麦音频本地录制', optional: true },
  { name: 'PocketGiftEffect', purpose: '礼物全屏特效（libpag）', optional: true },
  { name: 'NetfaceRtc', purpose: '云握手音视频引擎（ZEGO）', optional: true },
];

export type NativeModuleReport = {
  missing: string[];
  missingRequired: string[];
};

let lastReport: NativeModuleReport | null = null;
let ran = false;

export function getNativeModuleReport(): NativeModuleReport | null {
  return lastReport;
}

export function checkNativeModules(): NativeModuleReport {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    lastReport = { missing: [], missingRequired: [] };
    return lastReport;
  }
  const modules = Platform.OS === 'ios' ? IOS_REQUIRED_MODULES : REQUIRED_MODULES;
  const missing: string[] = [];
  const missingRequired: string[] = [];
  for (const m of modules) {
    const present = !!(NativeModules as any)?.[m.name];
    if (!present) {
      missing.push(`${m.name}(${m.purpose})`);
      if (!m.optional) missingRequired.push(m.name);
    }
  }
  lastReport = { missing, missingRequired };
  if (missing.length === 0) {
    logInfo(`[native.check] 原生模块齐全（${modules.length} 个）`, 'native');
  } else if (missingRequired.length) {
    logWarn(
      `[native.check] 缺失必需原生模块 ${missingRequired.length} 个：${missing.join(' / ')}（功能会静默失效）`,
      'native',
    );
  } else {
    logWarn(`[native.check] 缺失可选原生模块：${missing.join(' / ')}`, 'native');
  }
  return lastReport;
}

export function startNativeModuleCheck(delayMs = 3000): void {
  if (ran) return;
  ran = true;
  setTimeout(() => {
    try {
      checkNativeModules();
    } catch {}
  }, delayMs);
}
