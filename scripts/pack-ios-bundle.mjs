#!/usr/bin/env node
/**
 * pack-ios-bundle.mjs — 在 Windows 上把干净的 iOS 构建源码打成单个 zip（排除 node_modules、.git、android/build 及 plus 专属文件），
 * 并在包内附带 macOS 可直接拖进终端或双击运行的 .command 启动脚本。
 *
 * 用法：
 *   node scripts/pack-ios-bundle.mjs
 * 输出：
 *   E:\yymsg\yaya-ios-bundle.zip
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const OUT_ZIP = resolve(REPO_ROOT, '..', 'yaya-ios-bundle.zip');

const EXCLUDE_DIRS = new Set([
  '.git',
  '.expo',
  '.gradle',
  'node_modules',
  'dist-ios',
  'ios',
  'android',
  'coverage',
  '.vscode',
]);

const EXCLUDE_FILES = new Set([
  'src/screens/PresenceProbeScreen.tsx',
  'src/native/PocketNimPresenceProbe.ts',
  'src/services/presenceProbeApi.ts',
  'HANDOVER.md',
]);

const CMD_PREPARE = `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "=== 检查并自动补齐 macOS 所需工具 (Node / CocoaPods) ==="
if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "❌ 还没安装 Xcode！请先在 macOS App Store 搜索安装 Xcode，安装完打开一次 Xcode 同意协议后再双击本脚本。"
  read -r -p "按回车退出..."
  exit 1
fi
if ! command -v brew >/dev/null 2>&1; then
  echo "提示：未检测到 Homebrew，正在尝试通过官方镜像安装（可能需要输入 macOS 开机密码）..."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  [[ -x /opt/homebrew/bin/brew ]] && eval "$(/opt/homebrew/bin/brew shellenv)"
  [[ -x /usr/local/bin/brew ]] && eval "$(/usr/local/bin/brew shellenv)"
fi
if ! command -v node >/dev/null 2>&1; then
  echo "正在安装 Node.js 20..."
  brew install node@20
  brew link --overwrite --force node@20 || true
fi
if ! command -v pod >/dev/null 2>&1; then
  echo "正在安装 CocoaPods..."
  brew install cocoapods
fi
chmod +x scripts/ios-build.sh
bash scripts/ios-build.sh --check
echo ""
echo "✅ 环境准备完成！接下来运行 2-启动iOS模拟器.command 或 3-打包无签名IPA.command"
read -r -p "按回车关闭窗口..."
`;

const CMD_SIM = `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ -x /opt/homebrew/bin/brew ]] && eval "$(/opt/homebrew/bin/brew shellenv)"
[[ -x /usr/local/bin/brew ]] && eval "$(/usr/local/bin/brew shellenv)"
chmod +x scripts/ios-build.sh
bash scripts/ios-build.sh --sim
read -r -p "运行已结束，按回车关闭窗口..."
`;

const CMD_IPA = `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ -x /opt/homebrew/bin/brew ]] && eval "$(/opt/homebrew/bin/brew shellenv)"
[[ -x /usr/local/bin/brew ]] && eval "$(/usr/local/bin/brew shellenv)"
chmod +x scripts/ios-build.sh
bash scripts/ios-build.sh --ipa
open dist-ios || true
read -r -p "打包完成，按回车关闭窗口..."
`;

function main() {
  const stageParent = mkdtempSync(join(tmpdir(), 'yaya-ios-pack-'));
  const stageDir = join(stageParent, 'yaya-ios');
  mkdirSync(stageDir, { recursive: true });

  try {
    cpSync(REPO_ROOT, stageDir, {
      recursive: true,
      filter: (src) => {
        const rel = relative(REPO_ROOT, src).replace(/\\/g, '/');
        if (!rel) return true;
        const top = rel.split('/')[0];
        if (EXCLUDE_DIRS.has(top)) return false;
        if (EXCLUDE_FILES.has(rel)) return false;
        if (
          rel.endsWith('.apk') ||
          rel.endsWith('.ipa') ||
          rel.endsWith('.keystore') ||
          rel.endsWith('.jks')
        ) {
          return false;
        }
        return true;
      },
    });

    // 复制 android/app/build.gradle 供 scripts/verify-version.js 校验通过（仅 1 个纯文本文件，不含密钥与构建缓存）
    const gradleSrc = join(REPO_ROOT, 'android', 'app', 'build.gradle');
    const gradleDst = join(stageDir, 'android', 'app', 'build.gradle');
    if (existsSync(gradleSrc)) {
      mkdirSync(dirname(gradleDst), { recursive: true });
      cpSync(gradleSrc, gradleDst);
    }

    // 写入 3 个 macOS 双击启动脚本（纯 ASCII 文件名避免跨平台 zip 编码问题，强制 LF 换行）
    writeFileSync(
      join(stageDir, '1-setup-env.command'),
      CMD_PREPARE.replace(/\r\n/g, '\n'),
      'utf8',
    );
    writeFileSync(
      join(stageDir, '2-run-simulator.command'),
      CMD_SIM.replace(/\r\n/g, '\n'),
      'utf8',
    );
    writeFileSync(join(stageDir, '3-build-ipa.command'), CMD_IPA.replace(/\r\n/g, '\n'), 'utf8');

    // 同时把 scripts/ios-build.sh 规范为 LF 换行，防止 Windows CRLF 在 macOS bash 报错
    const shPath = join(stageDir, 'scripts', 'ios-build.sh');
    if (existsSync(shPath)) {
      const shText = readFileSync(shPath, 'utf8').replace(/\r\n/g, '\n');
      writeFileSync(shPath, shText, 'utf8');
    }

    if (existsSync(OUT_ZIP)) rmSync(OUT_ZIP, { force: true });
    const tarRes = spawnSync(
      'tar.exe',
      ['-a', '-c', '-f', OUT_ZIP, '-C', stageParent, 'yaya-ios'],
      {
        encoding: 'utf8',
      },
    );
    if (tarRes.status !== 0) {
      throw new Error(`压缩失败: ${(tarRes.stderr || tarRes.stdout || '').trim()}`);
    }
    const sizeMb = (statSync(OUT_ZIP).size / (1024 * 1024)).toFixed(2);
    console.log(`✅ 已生成干净的 macOS 迁移包: ${OUT_ZIP} (${sizeMb} MB)`);
  } finally {
    rmSync(stageParent, { recursive: true, force: true });
  }
}

main();
