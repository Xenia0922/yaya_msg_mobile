#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT_DIR/ios-native/Frameworks"
TARGET_XCFRAMEWORK="$OUT_DIR/SherpaOnnxC.xcframework"
VERSION="2.0.3"
ARCHIVE_NAME="sherpa-onnx-v${VERSION}-ios-shared-onnxruntime-static.xcframework.zip"
EXPECTED_SHA256="6e35088e42c7ccbacea6377d198cca5e0e05262b11f17c9225af445a5bbb5c5e"

if [ -f "$TARGET_XCFRAMEWORK/Info.plist" ] && [ -f "$TARGET_XCFRAMEWORK/ios-arm64/SherpaOnnxC.framework/SherpaOnnxC" ]; then
  echo "[sherpa-onnx-ios] Already present: $TARGET_XCFRAMEWORK"
  exit 0
fi

mkdir -p "$OUT_DIR"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
ZIP_PATH="$TMP_DIR/$ARCHIVE_NAME"

URLS=(
  "https://dl.seine48.com/plugins/asr/${ARCHIVE_NAME}"
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/${ARCHIVE_NAME}"
)

DOWNLOADED=0
for URL in "${URLS[@]}"; do
  echo "[sherpa-onnx-ios] Downloading $URL ..."
  if curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -o "$ZIP_PATH" "$URL"; then
    GOT_SHA256="$(shasum -a 256 "$ZIP_PATH" | awk '{print $1}')"
    if [ "$GOT_SHA256" = "$EXPECTED_SHA256" ]; then
      echo "[sherpa-onnx-ios] SHA-256 verified: $GOT_SHA256"
      DOWNLOADED=1
      break
    else
      echo "[sherpa-onnx-ios] SHA-256 mismatch from $URL: expected $EXPECTED_SHA256, got $GOT_SHA256" >&2
      rm -f "$ZIP_PATH"
    fi
  else
    echo "[sherpa-onnx-ios] Download failed from $URL, trying fallback..." >&2
    rm -f "$ZIP_PATH"
  fi
done

if [ "$DOWNLOADED" -ne 1 ]; then
  echo "[sherpa-onnx-ios] Failed to download verified $ARCHIVE_NAME" >&2
  exit 1
fi

rm -rf "$TARGET_XCFRAMEWORK"
unzip -q "$ZIP_PATH" -d "$OUT_DIR"

if [ ! -f "$TARGET_XCFRAMEWORK/Info.plist" ] || [ ! -f "$TARGET_XCFRAMEWORK/ios-arm64/SherpaOnnxC.framework/SherpaOnnxC" ]; then
  echo "[sherpa-onnx-ios] Extracted archive missing SherpaOnnxC.xcframework" >&2
  exit 1
fi

echo "[sherpa-onnx-ios] Ready: $TARGET_XCFRAMEWORK"
