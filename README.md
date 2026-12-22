<p align="center">
  <img src="assets/banner-v2.svg" width="100%" alt="牙牙消息" />
</p>
<p align="center">
  <img src="assets/logo-rounded.png" width="96" alt="logo" />
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-ff6f91" alt="license" /></a>
  <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/latest"><img src="https://img.shields.io/badge/download-v2.14-ff6f91?logo=github&logoColor=white" alt="下载 GitHub Release" /></a>
  <img src="https://img.shields.io/badge/Android-8.0%2B-3DDC84?logo=android&logoColor=white" alt="Android" />
  <img src="https://img.shields.io/badge/HarmonyOS-2%2F3%2F4%20%7C%20NEXT(卓易通)-0A59F7?logo=harmonyos&logoColor=white" alt="HarmonyOS" />
  <img src="https://img.shields.io/badge/iOS-15.1%2B%20(自签)-000000?logo=apple&logoColor=white" alt="iOS" />
</p>

# 牙牙消息

口袋48 第三方移动客户端（React Native），基于 [yk1z/yaya_msg](https://github.com/yk1z/yaya_msg) 二次开发。

当前版本：**v2.14**

## 功能

- 全团动态、房间消息、私信、翻牌与实时推送提醒
- 口袋直播与回放、公演直播
- 音乐曲库（支持离线缓存）
- 成员档案、成员数据库、关注与粉丝、行程与公演
- 成长与资产中心、电子发票、翻牌统计与鸡腿充值

## 安装

<p>
  <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/latest"><img src="https://img.shields.io/badge/GitHub%20Releases-全部版本-ff6f91?style=for-the-badge&logo=github&logoColor=white" alt="GitHub Releases" /></a>
  <a href="https://seine48.com/"><img src="https://img.shields.io/badge/官网直链-seine48.com-3DDC84?style=for-the-badge&logo=cloudflare&logoColor=white" alt="官网下载页" /></a>
  <a href="https://pan.quark.cn/s/5b103245218a"><img src="https://img.shields.io/badge/夸克网盘-备用分流-1677FF?style=for-the-badge" alt="夸克网盘" /></a>
</p>

**点击勋章直接下载 `v2.14`（GitHub Release）**：

<p>
  <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14/yaya-msg-mobile-v2.14-v8a.apk"><img src="https://img.shields.io/badge/Android%20arm64--v8a-真机推荐%20%7C%2062.3%20MB-3DDC84?logo=android&logoColor=white" alt="下载 Android arm64-v8a" /></a>
  <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14/yaya-msg-mobile-v2.14-x64.apk"><img src="https://img.shields.io/badge/Android%20x86__64-模拟器专用%20%7C%2064.1%20MB-2E7D32?logo=android&logoColor=white" alt="下载 Android x86_64" /></a>
  <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14/yaya-msg-mobile-v2.14-universal.apk"><img src="https://img.shields.io/badge/Android%20Universal-全架构通用%20%7C%2096.2%20MB-1565C0?logo=android&logoColor=white" alt="下载 Android Universal" /></a>
  <a href="https://github.com/Xenia0922/yaya_msg_mobile/releases/download/v2.14/yaya-msg-mobile-v2.14-ios-unsigned.ipa"><img src="https://img.shields.io/badge/iOS%20未签名%20IPA-实验版自签%20%7C%2026.5%20MB-000000?logo=apple&logoColor=white" alt="下载 iOS 未签名 IPA" /></a>
</p>

Release 包说明：

- **Android / HarmonyOS**（直接安装；鸿蒙 NEXT 经卓易通安装 `v8a`）：
  - `yaya-msg-mobile-v2.14-v8a.apk`：arm64 真机包（推荐）
  - `yaya-msg-mobile-v2.14-x64.apk`：x86_64 模拟器包
  - `yaya-msg-mobile-v2.14-universal.apk`：通用包（全 ABI，体积最大）
- **iOS（实验性）**：
  - `yaya-msg-mobile-v2.14-ios-unsigned.ipa`：未签名 `.ipa` 包，需自行使用 AltStore / SideStore / Sideloadly / TrollStore 或自签证书签名安装

App 内「检查更新」会按设备 ABI 自动优先匹配 R2 对应架构包（缺失时自动回退通用包与 GitHub Release）。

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
