/**
 * Expo Config Plugin — 自动把本地 CocoaPod `YayaIosNative` 注入生成的 ios/Podfile，
 * 使 `npx expo prebuild --platform ios` 可重复执行且零手改 Xcode 工程文件。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('@expo/config-plugins');

const POD_LINE = "  pod 'YayaIosNative', :path => '../ios-native'";

/**
 * 幂等向 Podfile 的主 target 块注入本地 Pod 声明。
 * @param {string} contents
 * @returns {string}
 */
function injectPodIntoPodfile(contents) {
  if (contents.includes("pod 'YayaIosNative'") || contents.includes('pod "YayaIosNative"')) {
    return contents;
  }
  const anchorRe = /(use_expo_modules!\s*\r?\n)/;
  if (anchorRe.test(contents)) {
    return contents.replace(anchorRe, `$1${POD_LINE}\n`);
  }
  const targetRe = /(target\s+['"][^'"]+['"]\s+do\s*\r?\n)/;
  if (targetRe.test(contents)) {
    return contents.replace(targetRe, `$1${POD_LINE}\n`);
  }
  return `${contents.trimEnd()}\n${POD_LINE}\n`;
}

/** @param {any} config */
function withYayaIosNative(config) {
  return withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const podfilePath = path.join(modConfig.modRequest.platformProjectRoot, 'Podfile');
      if (fs.existsSync(podfilePath)) {
        const before = fs.readFileSync(podfilePath, 'utf8');
        const after = injectPodIntoPodfile(before);
        if (after !== before) {
          fs.writeFileSync(podfilePath, after, 'utf8');
        }
      }
      return modConfig;
    },
  ]);
}

withYayaIosNative.injectPodIntoPodfile = injectPodIntoPodfile;
module.exports = withYayaIosNative;
