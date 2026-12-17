#!/usr/bin/env bash
# ios-build.sh — macOS 虚拟机一键检查、iOS 模拟器运行与无签名 .ipa 打包脚本
#
# 用法：
#   bash scripts/ios-build.sh --check        # 检查 Xcode / CocoaPods / Node / 模拟器环境
#   bash scripts/ios-build.sh --sim          # 生成 ios 工程、装 Pod 并在 iOS Simulator 运行
#   bash scripts/ios-build.sh --ipa          # 编译真机 Release 包并封装无签名 .ipa（供巨魔/自签/TestFlight）
#   bash scripts/ios-build.sh --clean --sim  # 清理旧 ios 目录后重新 prebuild 并启动模拟器
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

MODE="sim"
CLEAN_PREBUILD="0"
SIM_DEVICE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --check) MODE="check"; shift ;;
    --sim) MODE="sim"; shift ;;
    --ipa) MODE="ipa"; shift ;;
    --clean) CLEAN_PREBUILD="1"; shift ;;
    --device) SIM_DEVICE="${2:-}"; shift 2 ;;
    -h|--help)
      sed -n '2,10p' "$0"
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 1
      ;;
  esac
done

check_env() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "❌ 本脚本必须在 macOS（含 macOS 虚拟机）内运行，当前系统：$(uname -s)" >&2
    exit 1
  fi
  echo "=== [1/4] 检查 macOS 构建工具链 ==="
  sw_vers
  command -v node >/dev/null || { echo "❌ 未找到 node（建议 Node 20+）" >&2; exit 1; }
  command -v npm >/dev/null || { echo "❌ 未找到 npm" >&2; exit 1; }
  command -v xcodebuild >/dev/null || { echo "❌ 未找到 xcodebuild，请先安装 Xcode 并执行 xcode-select --switch" >&2; exit 1; }
  command -v pod >/dev/null || { echo "❌ 未找到 CocoaPods（可用 brew install cocoapods 或 sudo gem install cocoapods 安装）" >&2; exit 1; }

  echo "Node: $(node -v)"
  xcodebuild -version
  echo "CocoaPods: $(pod --version)"

  if command -v xcrun >/dev/null; then
    echo "可用 iPhone 模拟器："
    xcrun simctl list devices available | grep -E "iPhone" | head -n 10 || true
  fi
  echo "✅ 环境检查完成"
}

prepare_ios_project() {
  if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
    echo "=== 安装 JS 依赖 (npm ci) ==="
    npm ci
  fi

  echo "=== [2/4] 校验版本号与公开边界 ==="
  node scripts/verify-version.js

  echo "=== [3/4] 生成 iOS 原生工程 (expo prebuild) ==="
  if [[ "$CLEAN_PREBUILD" == "1" ]]; then
    npx expo prebuild --platform ios --clean --no-install
  else
    npx expo prebuild --platform ios --no-install
  fi

  echo "=== [4/4] 安装 CocoaPods 依赖（含本地 YayaIosNative） ==="
  (cd "$ROOT_DIR/ios" && LANG=en_US.UTF-8 pod install)
}

run_simulator() {
  check_env
  prepare_ios_project
  echo "=== 启动 iOS Simulator 编译与运行 ==="
  if [[ -n "$SIM_DEVICE" ]]; then
    npx expo run:ios --device "$SIM_DEVICE"
  else
    npx expo run:ios
  fi
}

build_unsigned_ipa() {
  check_env
  prepare_ios_project

  local VERSION
  VERSION="$(node -e "console.log(require('./app.json').expo.version)")"
  local WORKSPACE
  WORKSPACE="$(find "$ROOT_DIR/ios" -maxdepth 1 -name '*.xcworkspace' | head -n 1)"
  if [[ -z "$WORKSPACE" ]]; then
    echo "❌ 未在 ios/ 下找到 .xcworkspace" >&2
    exit 1
  fi
  local SCHEME
  SCHEME="$(basename "$WORKSPACE" .xcworkspace)"
  local DERIVED="$ROOT_DIR/ios/build-ipa"
  local OUT_DIR="$ROOT_DIR/dist-ios"
  rm -rf "$DERIVED"
  mkdir -p "$OUT_DIR"

  echo "=== 编译 Release 真机包 (CODE_SIGNING_ALLOWED=NO, scheme=$SCHEME) ==="
  xcodebuild \
    -workspace "$WORKSPACE" \
    -scheme "$SCHEME" \
    -configuration Release \
    -sdk iphoneos \
    -derivedDataPath "$DERIVED" \
    CODE_SIGNING_ALLOWED=NO \
    CODE_SIGNING_REQUIRED=NO \
    CODE_SIGN_IDENTITY="" \
    DEVELOPMENT_TEAM="" \
    build

  local APP_PATH
  APP_PATH="$(find "$DERIVED/Build/Products/Release-iphoneos" -maxdepth 1 -name '*.app' | head -n 1)"
  if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
    echo "❌ 编译产物 .app 未找到" >&2
    exit 1
  fi

  local STAGE="$DERIVED/ipa-stage"
  rm -rf "$STAGE"
  mkdir -p "$STAGE/Payload"
  cp -R "$APP_PATH" "$STAGE/Payload/"

  local IPA_PATH="$OUT_DIR/yaya-msg-mobile-v${VERSION}-unsigned.ipa"
  rm -f "$IPA_PATH"
  (cd "$STAGE" && zip -qry "$IPA_PATH" Payload)

  echo ""
  echo "✅ 无签名 IPA 已生成：$IPA_PATH"
  echo "   SHA-256: $(shasum -a 256 "$IPA_PATH" | awk '{print $1}')"
  echo "   可直接导入 TrollStore（巨魔）/ SideStore / AltStore / Sideloadly 真机安装测试。"
}

case "$MODE" in
  check) check_env ;;
  sim) run_simulator ;;
  ipa) build_unsigned_ipa ;;
esac
