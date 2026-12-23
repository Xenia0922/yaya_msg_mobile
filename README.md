<p align="center">
  <img src="assets/banner-v2.svg" width="100%" alt="牙牙消息" />
</p>
<p align="center">
  <img src="assets/logo-rounded.png" width="96" alt="logo" />
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-ff6f91" alt="license" /></a>
  <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/latest"><img src="https://img.shields.io/badge/download-v2.14.1-ff6f91?logo=github&logoColor=white" alt="下载 GitHub Release" /></a>
  <img src="https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white" alt="Android" />
  <img src="https://img.shields.io/badge/HarmonyOS-2%2F3%2F4%20%7C%20NEXT(卓易通)-0A59F7?logo=harmonyos&logoColor=white" alt="HarmonyOS" />
  <img src="https://img.shields.io/badge/iOS-15.1%2B%20(自签)-000000?logo=apple&logoColor=white" alt="iOS" />
</p>

# 牙牙消息

口袋48 第三方移动客户端（React Native），基于 [yk1z/yaya_msg](https://github.com/yk1z/yaya_msg) 二次开发。

当前版本：**v2.14.1**

## 功能

- 全团动态、房间消息、私信、翻牌与实时推送提醒
- 口袋直播与回放、公演直播
- 音乐曲库（支持离线缓存）
- 成员档案、成员数据库、关注与粉丝、行程与公演
- 成长与资产中心、电子发票、翻牌统计与鸡腿充值

## 安装

根据你的操作系统选择对应安装包（点击勋章直接从 GitHub Release 下载 `v2.14.1`）：

| 操作系统 | 下载 |
| :--- | :--- |
| **Android** | <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14.1/yaya-msg-mobile-v2.14.1-v8a.apk"><img src="https://img.shields.io/badge/APK-ARM64%20(真机推荐)-1f883d?logo=android&logoColor=3DDC84" height="24" alt="Android ARM64 APK" /></a><br><a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14.1/yaya-msg-mobile-v2.14.1-x64.apk"><img src="https://img.shields.io/badge/APK-x86__64%20(模拟器)-2da44e?logo=android&logoColor=3DDC84" height="24" alt="Android x86_64 APK" /></a><br><a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14.1/yaya-msg-mobile-v2.14.1-universal.apk"><img src="https://img.shields.io/badge/APK-Universal%20(通用包)-56d364?logo=android&logoColor=3DDC84" height="24" alt="Android Universal APK" /></a> |
| **HarmonyOS** | <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14.1/yaya-msg-mobile-v2.14.1-v8a.apk"><img src="https://img.shields.io/badge/APK-ARM64%20(鸿蒙%202%2F3%2F4%20·%20NEXT%20卓易通)-0A59F7?logo=harmonyos&logoColor=white" height="24" alt="HarmonyOS ARM64 APK" /></a><br><a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14.1/yaya-msg-mobile-v2.14.1-universal.apk"><img src="https://img.shields.io/badge/APK-Universal%20(通用包)-3b82f6?logo=harmonyos&logoColor=white" height="24" alt="HarmonyOS Universal APK" /></a> |
| **iOS** | <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14.1/yaya-msg-mobile-v2.14.1-ios-unsigned.ipa"><img src="https://img.shields.io/badge/IPA-未签名%20(实验版%20·%20需自签)-000000?logo=apple&logoColor=white" height="24" alt="iOS Unsigned IPA" /></a> |

其他下载渠道：[官网直链（seine48.com）](https://seine48.com/) · [夸克网盘](https://pan.quark.cn/s/5b103245218a) · [GitHub Releases 全部版本](https://github.com/Xenia0922/yaya_msg_mobile/releases)

> iOS 实验版为未签名 `.ipa`，需自行使用 AltStore / SideStore / Sideloadly / TrollStore 或自签证书签名安装；App 内「检查更新」会按设备 ABI 自动优先匹配 R2 对应架构包（缺失时自动回退通用包与 GitHub Release）。

## 兼容

- **Android**：Android 8.0+（`minSdk 26`）
- **HarmonyOS**：鸿蒙 2 / 3 / 4 原生安装，鸿蒙 NEXT 经卓易通实测可用
- **iOS**：iOS 15.1+（未签名 IPA，需自行签名安装）

## 文档与反馈

- [更新记录](CHANGELOG.md)
- [第三方组件说明](docs/THIRD_PARTY_NOTICES.md)
- [问题反馈](https://github.com/Xenia0922/yaya_msg_mobile/issues)

反馈时请附上应用内导出的日志；日志会自动脱敏。

## 致谢

基于 [yk1z/yaya_msg](https://github.com/yk1z/yaya_msg) 二次开发，感谢原作者的开发与贡献。

## 免责声明

本应用为非官方第三方客户端，与丝芭传媒（SNH48 Group）及口袋48官方无任何关联，未获得其授权或认可，请以官方客户端为准。

- 应用展示的直播、视频、音乐、图片、文本等内容版权归原权利人所有；
- 本项目仅用于个人技术学习与交流，不保证内容持续可用；
- 请勿将本应用及内容用于商业用途或盈利活动；
- 使用本应用可能产生的风险（含账号安全风险）由使用者自行承担；
- 如内容涉及侵权，请联系仓库维护者处理。

---

Copyright © 2026 [Xenia0922](https://github.com/Xenia0922) · 基于 [GPL-3.0](LICENSE) 协议开源
