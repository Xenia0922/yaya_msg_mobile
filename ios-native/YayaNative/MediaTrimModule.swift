import AVFoundation
import Foundation
import React

@objc(MediaTrim)
final class MediaTrimModule: NSObject {
  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func resolveSourceURL(_ raw: String) -> URL? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return nil }
    if trimmed.hasPrefix("file://") || trimmed.hasPrefix("http://") || trimmed.hasPrefix("https://") {
      return URL(string: trimmed)
    }
    return URL(fileURLWithPath: trimmed)
  }

  private func sanitizeFileName(_ raw: String) -> String {
    let base = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let fallback = base.isEmpty ? "yaya_clip_\(Int(Date().timeIntervalSince1970))" : base
    let allowed = fallback.replacingOccurrences(of: #"[^A-Za-z0-9._\-\u4e00-\u9fff]"#, with: "_", options: .regularExpression)
    return allowed.lowercased().hasSuffix(".mp4") ? allowed : "\(allowed).mp4"
  }

  @objc(trimMp4:startMs:endMs:displayName:resolver:rejecter:)
  func trimMp4(
    _ sourceUri: String,
    startMs: Double,
    endMs: Double,
    displayName: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let srcURL = resolveSourceURL(sourceUri) else {
      reject("E_PARAM", "源视频路径无效", nil)
      return
    }
    let safeStartMs = max(0.0, startMs)
    guard endMs > safeStartMs + 200.0 else {
      reject("E_PARAM", "切片起止时间无效", nil)
      return
    }

    let asset = AVURLAsset(url: srcURL)
    let preset = AVAssetExportSession.exportPresets(compatibleWith: asset).contains(AVAssetExportPresetPassthrough)
      ? AVAssetExportPresetPassthrough
      : AVAssetExportPresetHighestQuality
    guard let exporter = AVAssetExportSession(asset: asset, presetName: preset) else {
      reject("E_EXPORT", "无法初始化视频切片导出器", nil)
      return
    }

    let cachesDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let trimDir = cachesDir.appendingPathComponent("yaya_trims", isDirectory: true)
    try? FileManager.default.createDirectory(at: trimDir, withIntermediateDirectories: true)

    let fileName = sanitizeFileName(displayName)
    let outURL = trimDir.appendingPathComponent(fileName)
    try? FileManager.default.removeItem(at: outURL)

    exporter.outputURL = outURL
    exporter.outputFileType = .mp4
    exporter.shouldOptimizeForNetworkUse = true
    let startTime = CMTime(seconds: safeStartMs / 1000.0, preferredTimescale: 600)
    let duration = CMTime(seconds: (endMs - safeStartMs) / 1000.0, preferredTimescale: 600)
    exporter.timeRange = CMTimeRange(start: startTime, duration: duration)

    exporter.exportAsynchronously {
      switch exporter.status {
      case .completed:
        let attrs = (try? FileManager.default.attributesOfItem(atPath: outURL.path)) ?? [:]
        let sizeBytes = (attrs[.size] as? NSNumber)?.int64Value ?? 0
        resolve([
          "cacheUri": outURL.absoluteString,
          "publicUri": outURL.absoluteString,
          "fileName": fileName,
          "durationMs": Int64(endMs - safeStartMs),
          "sizeBytes": sizeBytes,
        ])
      case .cancelled:
        reject("E_CANCELLED", "切片导出已取消", exporter.error)
      default:
        reject("E_EXPORT", exporter.error?.localizedDescription ?? "切片导出失败", exporter.error)
      }
    }
  }
}
