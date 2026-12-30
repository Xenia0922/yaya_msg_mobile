import AVFoundation
import Foundation
import React

@objc(HlsDownloader)
final class HlsDownloaderModule: RCTEventEmitter {
  private let lock = NSLock()
  private var activeSessions: [String: AVAssetExportSession] = [:]
  private var activeTimers: [String: DispatchSourceTimer] = [:]
  private var activeTokens: [String: UUID] = [:]
  private var cancelledTasks = Set<String>()
  private var pausedTasks = Set<String>()
  private var hasListeners = false

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return false
  }

  override func supportedEvents() -> [String] {
    return ["HlsDownloadProgress"]
  }

  override func startObserving() {
    lock.lock()
    hasListeners = true
    lock.unlock()
  }
  override func stopObserving() {
    lock.lock()
    hasListeners = false
    lock.unlock()
  }

  private func resolveOutputURL(_ raw: String, taskId: String) -> URL {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    var candidate: URL
    if trimmed.hasPrefix("file://"), let u = URL(string: trimmed) {
      candidate = u
    } else if !trimmed.isEmpty {
      candidate = URL(fileURLWithPath: trimmed)
    } else {
      let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
      candidate = caches.appendingPathComponent("hls_\(taskId).mp4")
    }
    if candidate.pathExtension.lowercased() != "mp4" {
      candidate = candidate.deletingPathExtension().appendingPathExtension("mp4")
    }
    try? FileManager.default.createDirectory(at: candidate.deletingLastPathComponent(), withIntermediateDirectories: true)
    return candidate
  }

  @objc(downloadToMp4:m3u8Url:outputUri:headers:resolver:rejecter:)
  func downloadToMp4(
    _ taskId: String,
    m3u8Url: String,
    outputUri: String,
    headers: NSDictionary?,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let url = URL(string: m3u8Url.trimmingCharacters(in: .whitespacesAndNewlines)) else {
      reject("E_PARAM", "无效的 HLS 链接", nil)
      return
    }
    // Enable precise duration/timing so CoreMedia preserves A/V sync across
    // #EXT-X-DISCONTINUITY boundaries and silent/missing-audio segments.
    var options: [String: Any] = [
      AVURLAssetPreferPreciseDurationAndTimingKey: true,
    ]
    if let hdrs = headers as? [String: String], !hdrs.isEmpty {
      options["AVURLAssetHTTPHeaderFieldsKey"] = hdrs
    }
    let asset = AVURLAsset(url: url, options: options)
    let outURL = resolveOutputURL(outputUri, taskId: taskId)
    let token = UUID()

    lock.lock()
    let previousExporter = activeSessions.removeValue(forKey: taskId)
    let previousTimer = activeTimers.removeValue(forKey: taskId)
    cancelledTasks.remove(taskId)
    pausedTasks.remove(taskId)
    activeTokens[taskId] = token
    lock.unlock()
    previousTimer?.cancel()
    previousExporter?.cancelExport()

    try? FileManager.default.removeItem(at: outURL)

    // Preload asset metadata asynchronously before initializing AVAssetExportSession.
    asset.loadValuesAsynchronously(forKeys: ["playable"]) { [weak self] in
      guard let self else {
        reject("ECANCEL", "模块已销毁", nil)
        return
      }
      self.lock.lock()
      let currentToken = self.activeTokens[taskId]
      let wasPaused = (currentToken == nil || currentToken == token) && (self.pausedTasks.remove(taskId) != nil)
      let wasCancelled = (currentToken == nil || currentToken == token) && (self.cancelledTasks.remove(taskId) != nil)
      let isCurrent = currentToken == token
      if isCurrent && (wasPaused || wasCancelled) {
        self.activeTokens.removeValue(forKey: taskId)
      }
      self.lock.unlock()

      if wasPaused {
        reject("EPAUSED", "下载已暂停", nil)
        return
      }
      if wasCancelled || !isCurrent {
        reject("ECANCEL", "下载已取消", nil)
        return
      }

      self.startExport(
        taskId: taskId,
        token: token,
        asset: asset,
        outURL: outURL,
        presetName: AVAssetExportPresetPassthrough,
        allowFallback: true,
        resolve: resolve,
        reject: reject
      )
    }
  }

  private func startExport(
    taskId: String,
    token: UUID,
    asset: AVURLAsset,
    outURL: URL,
    presetName: String,
    allowFallback: Bool,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let exporter = AVAssetExportSession(asset: asset, presetName: presetName),
          exporter.supportedFileTypes.contains(.mp4) else {
      if allowFallback && presetName != AVAssetExportPresetHighestQuality {
        startExport(
          taskId: taskId,
          token: token,
          asset: asset,
          outURL: outURL,
          presetName: AVAssetExportPresetHighestQuality,
          allowFallback: false,
          resolve: resolve,
          reject: reject
        )
        return
      }
      lock.lock()
      if activeTokens[taskId] == token {
        activeTokens.removeValue(forKey: taskId)
      }
      lock.unlock()
      reject("E_EXPORT", "无法初始化 HLS MP4 导出器", nil)
      return
    }

    lock.lock()
    let currentToken = activeTokens[taskId]
    if currentToken == nil {
      let wasPaused = pausedTasks.remove(taskId) != nil
      cancelledTasks.remove(taskId)
      lock.unlock()
      if wasPaused {
        reject("EPAUSED", "下载已暂停", nil)
      } else {
        reject("ECANCEL", "下载已取消", nil)
      }
      return
    }
    guard currentToken == token else {
      lock.unlock()
      reject("ECANCEL", "下载已取消", nil)
      return
    }
    if pausedTasks.remove(taskId) != nil {
      activeTokens.removeValue(forKey: taskId)
      lock.unlock()
      reject("EPAUSED", "下载已暂停", nil)
      return
    }
    if cancelledTasks.remove(taskId) != nil {
      activeTokens.removeValue(forKey: taskId)
      lock.unlock()
      reject("ECANCEL", "下载已取消", nil)
      return
    }
    let previousTimer = activeTimers.removeValue(forKey: taskId)
    activeSessions[taskId] = exporter
    lock.unlock()
    previousTimer?.cancel()

    try? FileManager.default.removeItem(at: outURL)

    exporter.outputURL = outURL
    exporter.outputFileType = .mp4
    exporter.shouldOptimizeForNetworkUse = true

    let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
    timer.schedule(deadline: .now() + 0.4, repeating: 0.5)
    timer.setEventHandler { [weak self, weak exporter] in
      guard let self, let exporter else { return }
      let p = Double(exporter.progress)
      let bytes = (try? FileManager.default.attributesOfItem(atPath: outURL.path)[.size] as? NSNumber)?.int64Value ?? 0
      self.lock.lock()
      let listening = self.hasListeners
      self.lock.unlock()
      if listening {
        self.sendEvent(withName: "HlsDownloadProgress", body: [
          "id": taskId,
          "downloadedBytes": bytes,
          "totalBytes": p > 0.01 ? Int64(Double(bytes) / p) : 0,
          "progress": max(0.0, min(1.0, p)),
        ])
      }
    }
    lock.lock()
    if activeSessions[taskId] === exporter && activeTokens[taskId] == token {
      activeTimers[taskId] = timer
      lock.unlock()
      timer.resume()
    } else {
      lock.unlock()
      timer.resume()
      timer.cancel()
    }

    exporter.exportAsynchronously { [weak self] in
      guard let self else {
        timer.cancel()
        try? FileManager.default.removeItem(at: outURL)
        reject("ECANCEL", "模块已销毁", nil)
        return
      }
      self.lock.lock()
      let isCurrentSession = self.activeSessions[taskId] === exporter && self.activeTokens[taskId] == token
      var wasPaused = false
      var wasCancelled = false
      if isCurrentSession {
        self.activeSessions.removeValue(forKey: taskId)
        self.activeTimers.removeValue(forKey: taskId)
        wasPaused = self.pausedTasks.remove(taskId) != nil
        wasCancelled = self.cancelledTasks.remove(taskId) != nil
      }
      let listening = self.hasListeners
      let shouldRetryFallback =
        isCurrentSession &&
        !wasPaused &&
        !wasCancelled &&
        exporter.status != .cancelled &&
        exporter.status != .completed &&
        allowFallback &&
        presetName == AVAssetExportPresetPassthrough
      if isCurrentSession && !shouldRetryFallback {
        self.activeTokens.removeValue(forKey: taskId)
      }
      self.lock.unlock()
      timer.cancel()

      if wasPaused {
        if isCurrentSession {
          try? FileManager.default.removeItem(at: outURL)
        }
        reject("EPAUSED", "下载已暂停", exporter.error)
        return
      }
      if wasCancelled || exporter.status == .cancelled || !isCurrentSession {
        if isCurrentSession {
          try? FileManager.default.removeItem(at: outURL)
        }
        reject("ECANCEL", "下载已取消", exporter.error)
        return
      }
      if exporter.status == .completed {
        let size = (try? FileManager.default.attributesOfItem(atPath: outURL.path)[.size] as? NSNumber)?.int64Value ?? 0
        if listening {
          self.sendEvent(withName: "HlsDownloadProgress", body: [
            "id": taskId,
            "downloadedBytes": size,
            "totalBytes": size,
            "progress": 1.0,
          ])
        }
        resolve([
          "uri": outURL.absoluteString,
          "ext": ".mp4",
          "sizeBytes": size,
        ])
      } else if shouldRetryFallback {
        try? FileManager.default.removeItem(at: outURL)
        self.startExport(
          taskId: taskId,
          token: token,
          asset: asset,
          outURL: outURL,
          presetName: AVAssetExportPresetHighestQuality,
          allowFallback: false,
          resolve: resolve,
          reject: reject
        )
      } else {
        if isCurrentSession {
          try? FileManager.default.removeItem(at: outURL)
        }
        reject("E_HLS", exporter.error?.localizedDescription ?? "HLS 下载导出失败", exporter.error)
      }
    }
  }

  @objc(cancelDownload:)
  func cancelDownload(_ taskId: String) {
    lock.lock()
    pausedTasks.remove(taskId)
    cancelledTasks.insert(taskId)
    let session = activeSessions[taskId]
    let timer = activeTimers.removeValue(forKey: taskId)
    if session == nil {
      activeTokens.removeValue(forKey: taskId)
    }
    lock.unlock()
    timer?.cancel()
    session?.cancelExport()
  }

  @objc(pauseDownload:)
  func pauseDownload(_ taskId: String) {
    lock.lock()
    cancelledTasks.remove(taskId)
    pausedTasks.insert(taskId)
    let session = activeSessions[taskId]
    let timer = activeTimers.removeValue(forKey: taskId)
    if session == nil {
      activeTokens.removeValue(forKey: taskId)
    }
    lock.unlock()
    timer?.cancel()
    session?.cancelExport()
  }

  @objc(cleanupTask:)
  func cleanupTask(_ taskId: String) {
    cancelDownload(taskId)
  }

  override func invalidate() {
    lock.lock()
    let sessions = Array(activeSessions.values)
    let timers = Array(activeTimers.values)
    activeSessions.removeAll()
    activeTimers.removeAll()
    activeTokens.removeAll()
    cancelledTasks.removeAll()
    pausedTasks.removeAll()
    lock.unlock()
    for timer in timers {
      timer.cancel()
    }
    for session in sessions {
      session.cancelExport()
    }
    super.invalidate()
  }
}
