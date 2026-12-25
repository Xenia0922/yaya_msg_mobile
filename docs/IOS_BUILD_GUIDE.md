# 牙牙消息 iOS 适配与 macOS 虚拟机构建指南

本项目已集成完整 iOS 原生模块本地 Pod（`ios-native/YayaIosNative.podspec`）与 Expo 自动配置插件（`plugins/withYayaIosNative.js`），可在 macOS 虚拟机中**零手改 Xcode 工程**完成模拟器调试与无签名 `.ipa` 打包。

---

## 一、已完成的 iOS 原生能力对照

| 模块名 | iOS 实现方案 | 模拟器可用 |
|---|---|---|
| `SecureVault` | Keychain + CryptoKit AES-256-GCM 凭据加密仓（登录 Token 持久化） | 是 |
| `PocketNimQChat` | 自研纯 TCP 二进制协议（`NimProtocol` + `NimCommonlinkSession` + `NimQChatClient`），房间实时推送/发消息/表情包/语音频道在线人数 | 是 |
| `PocketNimChatroom` | 自研聊天室多通道协议（`13/2`、`13/6`、`13/7`、`13/9`、`13/13`），直播弹幕 + 全服消息 `59260116` | 是 |
| `RadioServiceModule` | `AVAudioSession`（后台播放）+ `MPNowPlayingInfoCenter` + `MPRemoteCommandCenter` 锁屏封面与进度播控 | 是 |
| `MediaProbe` | `AVURLAsset` 带自定义 Header 探测音视频时长 | 是 |
| `MediaTrim` | `AVAssetExportSession` 无损/高质量视频切片导出 | 是 |
| `VideoSnapshot` | `UIGraphicsImageRenderer` + `PHPhotoLibrary` 视图与翻牌海报截图保存 | 是 |
| `CalendarExport` | `EventKit`（兼容 iOS 15~18）一键导出公演/行程到系统日历 | 是 |
| `LocalReminder` | `UNUserNotificationCenter` 本地定时提醒 | 是 |
| `NetfaceRtc` | `ZegoExpressEngine`（`~> 3.25.0`，多房间模式 + `AVAudioSession` 音频焦点与中断管理）原生云握手音视频引擎 | 需真机测音视频 |
| 视觉与播放 | `borderCurve: 'continuous'` 真超椭圆 + 原生 `BlurView` 液态玻璃 + `react-native-video` (`AVPlayer`) | 是 |

> 暂留 Android 专属的高级项：`ApkUpdater`（iOS 不支持静默装 APK，自动降级为外链下载提示）、`BiliLoginModule`、`OnMicRecorder`、`LocalAsr`。

---

## 二、macOS 虚拟机环境准备

1. **系统与工具版本**：推荐 **macOS 15 Sequoia + Xcode 16.2+**、**Node 20+**、**CocoaPods**（`brew install cocoapods`）。
2. **建议分配资源**：内存 >= 8 GB、CPU >= 4 核、磁盘剩余空间 >= 80 GB。
3. **打开 Xcode 至少一次**：完成首次组件安装，并在 `Xcode -> Settings -> Components / Platforms` 下载至少一个 **iOS Simulator Runtime**。

---

## 三、把项目同步到 macOS 虚拟机

从 Windows 同步 `_gh_analysis` 目录到 macOS 虚拟机时，**跳过以下大目录**（在 macOS 里重新 `npm ci` 即可）：
- `node_modules/`
- `android/build/`、`android/app/build/`、`android/.gradle/`

---

## 四、一键检查、跑模拟器、打无签名 `.ipa`

在 macOS 虚拟机终端进入项目根目录后直接运行：

```bash
# 1. 检查 Xcode / CocoaPods / Node / 可用模拟器
bash scripts/ios-build.sh --check

# 2. 自动 expo prebuild + pod install + 启动 iOS Simulator
bash scripts/ios-build.sh --sim

# 3. 没真机/无开发者账号：打真机 Release 无签名 .ipa
bash scripts/ios-build.sh --ipa
```

无签名 `.ipa` 会输出到 `dist-ios/yaya-msg-mobile-v<版本>-unsigned.ipa`：
- **有巨魔（TrollStore）的设备**：直接分享安装，永久有效。
- **普通未越狱 iPhone**：用 **Sideloadly / AltStore / SideStore**（免费 Apple ID 即可签 7 天）安装给朋友或测试机体验。
- **有 99 美元 Apple 开发者账号**：直接用 Xcode 打开 `ios/*.xcworkspace`，选择 Team 后 `Product -> Archive -> Distribute App -> TestFlight`。
