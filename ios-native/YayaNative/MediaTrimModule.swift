import AVFoundation
import Foundation
import React

@objc(MediaTrim)
final class MediaTrimModule: NSObject {
  private let lock = NSLock()
  private var activeAssets: [UUID: AVURLAsset] = [:]
  private var activeSessions: [UUID: AVAssetExportSession] = [:]
  private var cancelledIds: Set<UUID> = []

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func resolveSourceURL(_ raw: String) -> URL? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return nil }
    let lower = trimmed.lowercased()
    if lower.hasPrefix("http://") || lower.hasPrefix("https://") {
      return URL(string: trimmed)
    }
    if lower.hasPrefix("file://") {
      if let parsed = URL(string: trimmed) { return parsed }
      let afterScheme = String(trimmed.dropFirst("file://".count))
      let path = afterScheme.lowercased().hasPrefix("localhost/")
        ? String(afterScheme.dropFirst("localhost".count))
        : afterScheme
      return URL(fileURLWithPath: path.removingPercentEncoding ?? path)
    }
    return URL(fileURLWithPath: trimmed)
  }

  private func truncateUtf8(_ text: String, maxChars: Int, maxBytes: Int) -> String {
    var out = ""
    var bytes = 0
    var chars = 0
    for ch in text {
      let chBytes = String(ch).utf8.count
      if chars + 1 > maxChars || bytes + chBytes > maxBytes { break }
      out.append(ch)
      bytes += chBytes
      chars += 1
    }
    return out
  }

  private func sanitizeFileName(_ raw: String, startMs: Double, endMs: Double) -> String {
    var base = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if base.lowercased().hasSuffix(".mp4") {
      base = String(base.dropLast(4))
    }
    let fallback = base.isEmpty ? "yaya_clip_\(Int(Date().timeIntervalSince1970))" : base
    let allowed = fallback.replacingOccurrences(
      of: #"[^A-Za-z0-9._\-\u4e00-\u9fff]"#,
      with: "_",
      options: .regularExpression
    )
    let trimmedStem = allowed.trimmingCharacters(in: CharacterSet(charactersIn: "._ "))
    let safeStem = trimmedStem.isEmpty ? "clip" : trimmedStem
    let suffix = String(
      format: "_%d-%d_%@.mp4",
      Int(max(0.0, startMs) / 1000.0),
      Int(max(0.0, endMs) / 1000.0),
      String(UUID().uuidString.prefix(6)).lowercased()
    )
    let suffixBytes = suffix.utf8.count
    let stem = truncateUtf8(safeStem, maxChars: 80, maxBytes: max(16, 180 - suffixBytes))
    return "\(stem)\(suffix)"
  }

  private func sanitizeErrorMessage(_ raw: String?) -> String {
    guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return ""
    }
    let stripped = raw
      .replacingOccurrences(of: #"https?://\S+"#, with: "[URL]", options: [.regularExpression, .caseInsensitive])
      .replacingOccurrences(of: #"file://\S+"#, with: "[FILE]", options: [.regularExpression, .caseInsensitive])
    return truncateUtf8(stripped, maxChars: 120, maxBytes: 240)
  }

  private func isCancelled(_ jobId: UUID) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return cancelledIds.contains(jobId)
  }

  private func finishJob(_ jobId: UUID) {
    lock.lock()
    activeAssets.removeValue(forKey: jobId)
    activeSessions.removeValue(forKey: jobId)
    cancelledIds.remove(jobId)
    lock.unlock()
  }

  private func pruneOldTrims(
    _ dir: URL,
    exclude: URL?,
    maxFiles: Int = 8,
    maxTotalBytes: Int64 = 500 * 1024 * 1024,
    minAgeSec: TimeInterval = 300
  ) {
    let fm = FileManager.default
    guard let items = try? fm.contentsOfDirectory(
      at: dir,
      includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey],
      options: [.skipsHiddenFiles]
    ) else {
      return
    }
    struct Entry {
      let url: URL
      let size: Int64
      let mtime: Date
    }
    var entries: [Entry] = []
    var totalBytes: Int64 = 0
    for item in items {
      guard let vals = try? item.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey]),
            vals.isRegularFile == true else {
        continue
      }
      let size = Int64(vals.fileSize ?? 0)
      entries.append(Entry(url: item, size: max(0, size), mtime: vals.contentModificationDate ?? .distantPast))
      totalBytes += max(0, size)
    }
    entries.sort { $0.mtime < $1.mtime }
    let now = Date()
    let excludeResolved = exclude?.resolvingSymlinksInPath().standardizedFileURL
    var remaining = entries.count
    for entry in entries {
      if remaining <= maxFiles && totalBytes <= maxTotalBytes { break }
      if let excludeResolved = excludeResolved,
         entry.url.resolvingSymlinksInPath().standardizedFileURL == excludeResolved {
        continue
      }
      if now.timeIntervalSince(entry.mtime) < minAgeSec { continue }
      if (try? fm.removeItem(at: entry.url)) != nil {
        remaining -= 1
        totalBytes = max(0, totalBytes - entry.size)
      }
    }
  }

  @objc(cancelClip)
  func cancelClip() {
    lock.lock()
    let assets = Array(activeAssets)
    let sessions = Array(activeSessions)
    for (id, _) in assets { cancelledIds.insert(id) }
    for (id, _) in sessions { cancelledIds.insert(id) }
    lock.unlock()
    for (_, asset) in assets { asset.cancelLoading() }
    for (_, session) in sessions { session.cancelExport() }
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
    prepareClip(sourceUri, startMs: startMs, endMs: endMs, displayName: displayName,
                headers: nil, audioOnly: false, resolver: resolve, rejecter: reject)
  }

  @objc(prepareClip:startMs:endMs:displayName:headers:audioOnly:resolver:rejecter:)
  func prepareClip(
    _ sourceUri: String,
    startMs: Double,
    endMs: Double,
    displayName: String,
    headers: NSDictionary?,
    audioOnly: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let srcURL = resolveSourceURL(sourceUri), srcURL.user == nil else {
      reject("E_PARAM", "源视频路径无效", nil)
      return
    }
    let safeStartMs = max(0.0, startMs)
    guard startMs.isFinite, endMs.isFinite, endMs > safeStartMs + 200.0 else {
      reject("E_PARAM", "切片起止时间无效", nil)
      return
    }

    var options: [String: Any] = [AVURLAssetPreferPreciseDurationAndTimingKey: true]
    if !srcURL.isFileURL, let rawHeaders = headers {
      var filteredHeaders: [String: String] = [:]
      for (k, v) in rawHeaders {
        guard let ks = k as? String, let vs = v as? String else { continue }
        let lower = ks.lowercased()
        if lower == "range" || lower == "accept-encoding" { continue }
        if !ks.isEmpty && !vs.isEmpty {
          filteredHeaders[ks] = vs
        }
      }
      if !filteredHeaders.isEmpty {
        options["AVURLAssetHTTPHeaderFieldsKey"] = filteredHeaders
      }
    }

    let jobId = UUID()
    let asset = AVURLAsset(url: srcURL, options: options)
    lock.lock()
    activeAssets[jobId] = asset
    lock.unlock()

    asset.loadValuesAsynchronously(forKeys: ["duration", "tracks", "exportable"]) {
      if self.isCancelled(jobId) {
        self.finishJob(jobId)
        reject("E_CANCELLED", "切片导出已取消", nil)
        return
      }
      let tracksLoaded = asset.statusOfValue(forKey: "tracks", error: nil) == .loaded
      let durationLoaded = asset.statusOfValue(forKey: "duration", error: nil) == .loaded
      let exportableLoaded = asset.statusOfValue(forKey: "exportable", error: nil) == .loaded
      guard tracksLoaded && durationLoaded && exportableLoaded && asset.isExportable else {
        self.finishJob(jobId)
        reject("E_SOURCE", "此录播无法直接导出，请下载后再试", nil)
        return
      }
      if audioOnly && asset.tracks(withMediaType: .audio).isEmpty {
        self.finishJob(jobId)
        reject("E_AUDIO", "未找到录播音轨", nil)
        return
      }
      if !audioOnly && asset.tracks(withMediaType: .video).isEmpty && asset.tracks(withMediaType: .audio).isEmpty {
        self.finishJob(jobId)
        reject("E_SOURCE", "文件中未找到可切片的视频或音频轨道", nil)
        return
      }
      let durTime = asset.duration
      let durationMs = durTime.seconds * 1000.0
      if durTime.isIndefinite || !durationMs.isFinite || durationMs <= 0 {
        self.finishJob(jobId)
        reject("E_SOURCE", "暂不支持导出直播或未知时长的流", nil)
        return
      }
      let clippedEnd = min(endMs, durationMs)
      guard clippedEnd > safeStartMs else {
        self.finishJob(jobId)
        reject("E_PARAM", "切片起点超出录播时长", nil)
        return
      }
      guard clippedEnd > safeStartMs + 200.0 else {
        self.finishJob(jobId)
        reject("E_PARAM", "切片起止时间无效", nil)
        return
      }
      let preset: String
      if audioOnly {
        preset = AVAssetExportPresetAppleM4A
      } else {
        let available = AVAssetExportSession.exportPresets(compatibleWith: asset)
        preset = available.contains(AVAssetExportPresetPassthrough)
          ? AVAssetExportPresetPassthrough : AVAssetExportPresetHighestQuality
      }
      self.export(
        jobId: jobId,
        asset: asset,
        preset: preset,
        allowQualityFallback: !audioOnly && preset == AVAssetExportPresetPassthrough && !srcURL.isFileURL,
        startMs: safeStartMs,
        endMs: clippedEnd,
        displayName: displayName,
        audioOnly: audioOnly,
        resolve: resolve,
        reject: reject
      )
    }
  }

  private func export(
    jobId: UUID,
    asset: AVURLAsset,
    preset: String,
    allowQualityFallback: Bool,
    startMs: Double,
    endMs: Double,
    displayName: String,
    audioOnly: Bool,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    if isCancelled(jobId) {
      finishJob(jobId)
      reject("E_CANCELLED", "切片导出已取消", nil)
      return
    }
    guard let exporter = AVAssetExportSession(asset: asset, presetName: preset) else {
      finishJob(jobId)
      reject("E_EXPORT", "无法初始化视频切片导出器", nil)
      return
    }

    let targetFileType: AVFileType = audioOnly ? .m4a : .mp4
    guard exporter.supportedFileTypes.contains(targetFileType) else {
      if allowQualityFallback {
        export(
          jobId: jobId,
          asset: asset,
          preset: AVAssetExportPresetHighestQuality,
          allowQualityFallback: false,
          startMs: startMs,
          endMs: endMs,
          displayName: displayName,
          audioOnly: audioOnly,
          resolve: resolve,
          reject: reject
        )
        return
      }
      finishJob(jobId)
      reject("E_UNSUPPORTED", "当前设备或格式不支持导出为目标文件类型", nil)
      return
    }

    let cachesDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let trimDir = cachesDir.appendingPathComponent("yaya_trims", isDirectory: true)
    try? FileManager.default.createDirectory(at: trimDir, withIntermediateDirectories: true)

    let fileName = audioOnly
      ? "voice_\(UUID().uuidString).m4a"
      : sanitizeFileName(displayName, startMs: startMs, endMs: endMs)
    let outURL = trimDir.appendingPathComponent(fileName)
    let outResolved = outURL.resolvingSymlinksInPath().standardizedFileURL
    let srcResolved = asset.url.resolvingSymlinksInPath().standardizedFileURL
    guard outResolved != srcResolved else {
      finishJob(jobId)
      reject("E_PARAM", "源文件和目标文件不能相同", nil)
      return
    }
    try? FileManager.default.removeItem(at: outURL)

    exporter.outputURL = outURL
    exporter.outputFileType = targetFileType
    exporter.shouldOptimizeForNetworkUse = true
    let startTime = CMTime(seconds: startMs / 1000.0, preferredTimescale: 600)
    let duration = CMTime(seconds: (endMs - startMs) / 1000.0, preferredTimescale: 600)
    exporter.timeRange = CMTimeRange(start: startTime, duration: duration)

    lock.lock()
    if cancelledIds.contains(jobId) {
      lock.unlock()
      finishJob(jobId)
      reject("E_CANCELLED", "切片导出已取消", nil)
      return
    }
    activeSessions[jobId] = exporter
    lock.unlock()

    exporter.exportAsynchronously {
      if self.isCancelled(jobId) || exporter.status == .cancelled {
        try? FileManager.default.removeItem(at: outURL)
        self.finishJob(jobId)
        reject("E_CANCELLED", "切片导出已取消", nil)
        return
      }
      switch exporter.status {
      case .completed:
        let attrs = (try? FileManager.default.attributesOfItem(atPath: outURL.path)) ?? [:]
        let sizeBytes = (attrs[.size] as? NSNumber)?.int64Value ?? 0
        let exportedSec = AVURLAsset(url: outURL).duration.seconds
        let actualDurationMs: Int64 = (exportedSec.isFinite && exportedSec > 0)
          ? Int64(exportedSec * 1000.0)
          : Int64(max(0.0, endMs - startMs))
        self.pruneOldTrims(trimDir, exclude: outURL)
        self.finishJob(jobId)
        resolve([
          "cacheUri": outURL.absoluteString,
          "publicUri": audioOnly ? "" : outURL.absoluteString,
          "fileName": fileName,
          "durationMs": actualDurationMs,
          "sizeBytes": sizeBytes,
        ])
      default:
        try? FileManager.default.removeItem(at: outURL)
        if allowQualityFallback {
          self.lock.lock()
          self.activeSessions.removeValue(forKey: jobId)
          self.lock.unlock()
          self.export(
            jobId: jobId,
            asset: asset,
            preset: AVAssetExportPresetHighestQuality,
            allowQualityFallback: false,
            startMs: startMs,
            endMs: endMs,
            displayName: displayName,
            audioOnly: audioOnly,
            resolve: resolve,
            reject: reject
          )
          return
        }
        let reason = self.sanitizeErrorMessage(exporter.error?.localizedDescription)
        self.finishJob(jobId)
        let msg = reason.isEmpty
          ? "切片导出失败，请确认音视频格式受支持"
          : "切片导出失败：\(reason)"
        reject("E_EXPORT", msg, exporter.error)
      }
    }
  }
}
