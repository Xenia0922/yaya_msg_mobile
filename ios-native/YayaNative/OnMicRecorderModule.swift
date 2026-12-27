import AVFoundation
import Foundation
import React

@objc(OnMicRecorder)
final class OnMicRecorderModule: RCTEventEmitter, URLSessionDataDelegate {
  private static let ascSampleRates: [Int] = [
    96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000, 7_350,
  ]

  private let lock = NSLock()
  private var hasListeners = false

  private var status = "idle"
  private var sessionId = ""
  private var streamUrl = ""
  private var memberId = ""
  private var memberName = ""
  private var avatar = ""
  private var mode = "big"
  private var startedAt: Int64 = 0
  private var bytesWritten: Int64 = 0
  private var reconnectCount: Int = 0
  private var stopping = false
  private var stopReason = "user"
  private var refreshRequested = false

  private var urlSession: URLSession?
  private var dataTask: URLSessionDataTask?
  private var rxBuffer = Data()
  private var flvHeaderConsumed = false
  private var rawPassthroughMode = false
  private var aacProfile: Int = 1 // AAC-LC (AOT - 1)
  private var aacFreqIdx: Int = 4 // 44100 Hz
  private var aacChannels: Int = 2
  private var isMp3Stream = false
  private var rawAudioURL: URL?
  private var fileHandle: FileHandle?
  private var lastStateEmitMs: Int64 = 0

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return false
  }

  override func supportedEvents() -> [String] {
    return [
      "OnMicRecord:state",
      "OnMicRecord:needRefreshUrl",
      "OnMicRecord:finished",
      "OnMicRecord:error",
    ]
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

  @objc
  override func invalidate() {
    lock.lock()
    stopping = true
    status = "idle"
    let task = dataTask
    let sess = urlSession
    dataTask = nil
    urlSession = nil
    try? fileHandle?.close()
    fileHandle = nil
    rawAudioURL = nil
    rxBuffer.removeAll(keepingCapacity: false)
    hasListeners = false
    lock.unlock()

    task?.cancel()
    sess?.invalidateAndCancel()
    super.invalidate()
  }

  private func nowMs() -> Int64 {
    return Int64(Date().timeIntervalSince1970 * 1000.0)
  }

  private func recordsDir() -> URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    let dir = docs.appendingPathComponent("OnMicRecordings", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func stateSnapshotLocked() -> [String: Any] {
    let elapsed = startedAt > 0 ? max(0, nowMs() - startedAt) : 0
    return [
      "status": status,
      "sessionId": sessionId,
      "memberId": memberId,
      "memberName": memberName,
      "avatar": avatar,
      "mode": mode,
      "startedAt": Double(startedAt),
      "elapsedMs": Double(elapsed),
      "bytesWritten": Double(bytesWritten),
      "reconnectCount": reconnectCount,
    ]
  }

  private func emitState(force: Bool = false) {
    lock.lock()
    let now = nowMs()
    if !force && now - lastStateEmitMs < 600 {
      lock.unlock()
      return
    }
    lastStateEmitMs = now
    let payload = stateSnapshotLocked()
    let active = hasListeners
    lock.unlock()
    if active {
      sendEvent(withName: "OnMicRecord:state", body: payload)
    }
  }

  private func buildAdtsHeader(frameLength: Int, profile: Int, freqIdx: Int, channels: Int) -> Data {
    let fullLen = frameLength + 7
    var hdr = [UInt8](repeating: 0, count: 7)
    hdr[0] = 0xFF
    hdr[1] = 0xF1 // MPEG-4, Layer 0, no CRC
    hdr[2] = UInt8(((profile & 0x03) << 6) | ((freqIdx & 0x0F) << 2) | ((channels >> 2) & 0x01))
    hdr[3] = UInt8(((channels & 0x03) << 6) | ((fullLen >> 11) & 0x03))
    hdr[4] = UInt8((fullLen >> 3) & 0xFF)
    hdr[5] = UInt8(((fullLen & 0x07) << 5) | 0x1F)
    hdr[6] = 0xFC
    return Data(hdr)
  }

  private func parseAudioSpecificConfig(_ asc: Data) {
    guard asc.count >= 2 else { return }
    let b0 = Int(asc[0])
    let b1 = Int(asc[1])
    let aot = (b0 >> 3) & 0x1F
    let freqIdx = ((b0 & 0x07) << 1) | ((b1 >> 7) & 0x01)
    let chanCfg = (b1 >> 3) & 0x0F
    if aot >= 1 && aot <= 4 { aacProfile = aot - 1 }
    if freqIdx < Self.ascSampleRates.count { aacFreqIdx = freqIdx }
    if chanCfg >= 1 && chanCfg <= 7 { aacChannels = chanCfg }
  }

  private func openStreamLocked(urlString: String) {
    guard let url = URL(string: urlString) else { return }
    rxBuffer.removeAll(keepingCapacity: true)
    flvHeaderConsumed = false
    refreshRequested = false

    let cfg = URLSessionConfiguration.default
    cfg.timeoutIntervalForRequest = 20
    cfg.timeoutIntervalForResource = 6 * 3600
    let session = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    var req = URLRequest(url: url)
    req.setValue("PocketFans201807/7.0.41 (iPhone; iOS 18.0; Scale/3.00)", forHTTPHeaderField: "User-Agent")
    req.setValue("https://h5.48.cn/", forHTTPHeaderField: "Referer")
    let task = session.dataTask(with: req)
    self.urlSession = session
    self.dataTask = task
    task.resume()
  }

  @objc(startRecording:resolver:rejecter:)
  func startRecording(
    _ params: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let url = ((params["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let sid = ((params["sessionId"] as? String) ?? UUID().uuidString).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !url.isEmpty else {
      reject("E_PARAM", "缺少有效的上麦音频流地址", nil)
      return
    }

    lock.lock()
    if status != "idle" {
      lock.unlock()
      reject("E_BUSY", "已有正在进行的上麦录制", nil)
      return
    }
    sessionId = sid
    streamUrl = url
    memberId = (params["memberId"] as? String) ?? ""
    memberName = (params["memberName"] as? String) ?? ""
    avatar = (params["avatar"] as? String) ?? ""
    mode = ((params["mode"] as? String) == "small") ? "small" : "big"
    startedAt = (params["startedAt"] as? NSNumber)?.int64Value ?? nowMs()
    bytesWritten = 0
    reconnectCount = 0
    stopping = false
    stopReason = "user"
    status = "connecting"
    isMp3Stream = false
    flvHeaderConsumed = false
    rawPassthroughMode = false
    aacProfile = 1
    aacFreqIdx = 4
    aacChannels = 2

    let tmpFile = recordsDir().appendingPathComponent("tmp_\(sid).aac")
    try? FileManager.default.removeItem(at: tmpFile)
    FileManager.default.createFile(atPath: tmpFile.path, contents: nil)
    rawAudioURL = tmpFile
    fileHandle = try? FileHandle(forWritingTo: tmpFile)
    openStreamLocked(urlString: url)
    let snap = stateSnapshotLocked()
    lock.unlock()

    emitState(force: true)
    resolve(snap)
  }

  @objc(stopRecording:resolver:rejecter:)
  func stopRecording(
    _ reason: String?,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    lock.lock()
    if status == "idle" {
      lock.unlock()
      resolve(false)
      return
    }
    stopping = true
    stopReason = (reason?.isEmpty == false) ? reason! : "user"
    status = "finalizing"
    let task = dataTask
    let sess = urlSession
    dataTask = nil
    urlSession = nil
    lock.unlock()

    emitState(force: true)
    task?.cancel()
    sess?.invalidateAndCancel()
    finalizeRecording()
    resolve(true)
  }

  @objc(updateStreamUrl:newUrl:)
  func updateStreamUrl(_ sid: String, newUrl: String) {
    let trimmed = newUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    lock.lock()
    guard sessionId == sid, !stopping, status != "idle" else {
      lock.unlock()
      return
    }
    streamUrl = trimmed
    let oldTask = dataTask
    let oldSess = urlSession
    dataTask = nil
    urlSession = nil
    status = "reconnecting"
    reconnectCount += 1
    openStreamLocked(urlString: trimmed)
    lock.unlock()

    oldTask?.cancel()
    oldSess?.invalidateAndCancel()
    emitState(force: true)
  }

  @objc(getState:rejecter:)
  func getState(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    lock.lock()
    let snap = stateSnapshotLocked()
    lock.unlock()
    resolve(snap)
  }

  @objc(recoverOrphanedRecordings:rejecter:)
  func recoverOrphanedRecordings(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve([])
  }

  // MARK: - URLSessionDataDelegate (FLV demux -> ADTS AAC / MP3)

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    lock.lock()
    guard session === self.urlSession, dataTask === self.dataTask else {
      lock.unlock()
      completionHandler(.cancel)
      return
    }
    if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
      self.dataTask = nil
      self.urlSession = nil
      lock.unlock()
      completionHandler(.cancel)
      session.invalidateAndCancel()
      requestUrlRefresh()
      return
    }
    if !stopping && status != "idle" {
      status = "recording"
    }
    lock.unlock()
    emitState(force: true)
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    lock.lock()
    guard session === self.urlSession, dataTask === self.dataTask,
          !stopping, status != "idle", let handle = fileHandle else {
      lock.unlock()
      return
    }
    if status != "recording" { status = "recording" }
    rxBuffer.append(data)

    if rawPassthroughMode {
      do {
        try handle.write(contentsOf: rxBuffer)
        bytesWritten += Int64(rxBuffer.count)
        rxBuffer.removeAll(keepingCapacity: true)
        lock.unlock()
        emitState()
      } catch {
        stopping = true
        stopReason = "disk_error"
        status = "finalizing"
        let task = self.dataTask
        let sess = self.urlSession
        self.dataTask = nil
        self.urlSession = nil
        lock.unlock()
        task?.cancel()
        sess?.invalidateAndCancel()
        emitState(force: true)
        finalizeRecording()
      }
      return
    }

    if !flvHeaderConsumed {
      guard rxBuffer.count >= 13 else {
        lock.unlock()
        return
      }
      if rxBuffer[0] == 0x46 && rxBuffer[1] == 0x4C && rxBuffer[2] == 0x56 {
        let headerSize = (Int(rxBuffer[5]) << 24) | (Int(rxBuffer[6]) << 16) | (Int(rxBuffer[7]) << 8) | Int(rxBuffer[8])
        let skip = max(9, headerSize) + 4
        if rxBuffer.count < skip {
          lock.unlock()
          return
        }
        rxBuffer.removeSubrange(0 ..< skip)
        flvHeaderConsumed = true
      } else {
        // Non-FLV raw audio fallback (e.g. direct AAC/MP3/M4A stream)
        rawPassthroughMode = true
        do {
          try handle.write(contentsOf: rxBuffer)
          bytesWritten += Int64(rxBuffer.count)
          rxBuffer.removeAll(keepingCapacity: true)
          lock.unlock()
          emitState()
        } catch {
          stopping = true
          stopReason = "disk_error"
          status = "finalizing"
          let task = self.dataTask
          let sess = self.urlSession
          self.dataTask = nil
          self.urlSession = nil
          lock.unlock()
          task?.cancel()
          sess?.invalidateAndCancel()
          emitState(force: true)
          finalizeRecording()
        }
        return
      }
    }

    var writeFailed = false
    while rxBuffer.count >= 15 {
      let tagType = rxBuffer[0]
      let dataSize = (Int(rxBuffer[1]) << 16) | (Int(rxBuffer[2]) << 8) | Int(rxBuffer[3])
      let totalTagLen = 11 + dataSize + 4
      if dataSize < 0 || dataSize > 8 * 1024 * 1024 {
        rxBuffer.removeAll(keepingCapacity: true)
        break
      }
      if rxBuffer.count < totalTagLen { break }
      if tagType == 8 && dataSize >= 2 {
        let flags = rxBuffer[11]
        let soundFormat = (flags >> 4) & 0x0F
        if soundFormat == 10 { // AAC
          let aacType = rxBuffer[12]
          let payloadRange = 13 ..< (11 + dataSize)
          if aacType == 0 {
            parseAudioSpecificConfig(rxBuffer.subdata(in: payloadRange))
          } else if aacType == 1 && payloadRange.count > 0 {
            let rawFrame = rxBuffer.subdata(in: payloadRange)
            let adts = buildAdtsHeader(
              frameLength: rawFrame.count,
              profile: aacProfile,
              freqIdx: aacFreqIdx,
              channels: aacChannels
            )
            do {
              try handle.write(contentsOf: adts)
              try handle.write(contentsOf: rawFrame)
              bytesWritten += Int64(adts.count + rawFrame.count)
            } catch {
              writeFailed = true
              break
            }
          }
        } else if soundFormat == 2 { // MP3
          isMp3Stream = true
          let rawFrame = rxBuffer.subdata(in: 12 ..< (11 + dataSize))
          do {
            try handle.write(contentsOf: rawFrame)
            bytesWritten += Int64(rawFrame.count)
          } catch {
            writeFailed = true
            break
          }
        }
      }
      rxBuffer.removeSubrange(0 ..< totalTagLen)
    }
    if writeFailed {
      stopping = true
      stopReason = "disk_error"
      status = "finalizing"
      let task = self.dataTask
      let sess = self.urlSession
      self.dataTask = nil
      self.urlSession = nil
      lock.unlock()
      task?.cancel()
      sess?.invalidateAndCancel()
      emitState(force: true)
      finalizeRecording()
      return
    }
    lock.unlock()
    emitState()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    guard session === self.urlSession, task === self.dataTask else {
      lock.unlock()
      return
    }
    self.dataTask = nil
    self.urlSession = nil
    let isStopping = stopping || status == "idle"
    let hasBytes = bytesWritten > 1024
    lock.unlock()
    session.invalidateAndCancel()
    if isStopping { return }
    if error != nil {
      requestUrlRefresh()
    } else if hasBytes {
      lock.lock()
      stopping = true
      stopReason = "stream_ended"
      status = "finalizing"
      lock.unlock()
      emitState(force: true)
      finalizeRecording()
    } else {
      requestUrlRefresh()
    }
  }

  private func requestUrlRefresh() {
    lock.lock()
    guard !stopping, status != "idle", !refreshRequested else {
      lock.unlock()
      return
    }
    refreshRequested = true
    status = "reconnecting"
    let sid = sessionId
    let mid = memberId
    let md = mode
    let active = hasListeners
    lock.unlock()
    emitState(force: true)
    if active {
      sendEvent(withName: "OnMicRecord:needRefreshUrl", body: [
        "sessionId": sid,
        "memberId": mid,
        "mode": md,
      ])
    }
  }

  private func finalizeRecording() {
    lock.lock()
    try? fileHandle?.close()
    fileHandle = nil
    let srcURL = rawAudioURL
    rawAudioURL = nil
    let sid = sessionId
    let mid = memberId
    let mname = memberName
    let av = avatar
    let md = mode
    let startAt = startedAt
    let reason = stopReason
    let written = bytesWritten
    let mp3 = isMp3Stream
    let durationFallback = max(1, Int((nowMs() - startAt) / 1000))
    lock.unlock()

    let finishWithFiles: ([[String: Any]]) -> Void = { [weak self] files in
      guard let self else { return }
      self.lock.lock()
      self.status = "idle"
      self.sessionId = ""
      self.bytesWritten = 0
      self.startedAt = 0
      self.stopping = false
      let active = self.hasListeners
      self.lock.unlock()
      self.emitState(force: true)
      if active {
        self.sendEvent(withName: "OnMicRecord:finished", body: [
          "sessionId": sid,
          "memberId": mid,
          "memberName": mname,
          "avatar": av,
          "mode": md,
          "startedAt": Double(startAt),
          "reason": reason,
          "recovered": false,
          "files": files,
        ])
      }
    }

    guard let srcURL, written > 512, FileManager.default.fileExists(atPath: srcURL.path) else {
      if let srcURL { try? FileManager.default.removeItem(at: srcURL) }
      finishWithFiles([])
      return
    }

    let formatter = DateFormatter()
    formatter.dateFormat = "yyyyMMdd_HHmmss"
    let stamp = formatter.string(from: Date(timeIntervalSince1970: Double(startAt) / 1000.0))
    let safeName = (mname.isEmpty ? "onmic" : mname)
      .replacingOccurrences(of: #"[/\\:*?"<>|]"#, with: "_", options: .regularExpression)

    if mp3 {
      let mp3Name = "\(safeName)_上麦_\(stamp).mp3"
      let dest = recordsDir().appendingPathComponent(mp3Name)
      try? FileManager.default.removeItem(at: dest)
      try? FileManager.default.moveItem(at: srcURL, to: dest)
      let size = (try? FileManager.default.attributesOfItem(atPath: dest.path)[.size] as? NSNumber)?.int64Value ?? written
      finishWithFiles([[
        "localUri": dest.absoluteString,
        "name": mp3Name,
        "sizeBytes": size,
        "durationSec": durationFallback,
      ]])
      return
    }

    let m4aName = "\(safeName)_上麦_\(stamp).m4a"
    let m4aURL = recordsDir().appendingPathComponent(m4aName)
    try? FileManager.default.removeItem(at: m4aURL)

    let asset = AVURLAsset(url: srcURL)
    if let exporter = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) {
      exporter.outputURL = m4aURL
      exporter.outputFileType = .m4a
      exporter.exportAsynchronously {
        if exporter.status == .completed, FileManager.default.fileExists(atPath: m4aURL.path) {
          try? FileManager.default.removeItem(at: srcURL)
          let size = (try? FileManager.default.attributesOfItem(atPath: m4aURL.path)[.size] as? NSNumber)?.int64Value ?? written
          let sec = CMTimeGetSeconds(asset.duration)
          let dur = (sec.isFinite && sec > 0) ? Int(round(sec)) : durationFallback
          finishWithFiles([[
            "localUri": m4aURL.absoluteString,
            "name": m4aName,
            "sizeBytes": size,
            "durationSec": dur,
          ]])
        } else {
          let aacName = "\(safeName)_上麦_\(stamp).aac"
          let aacURL = self.recordsDir().appendingPathComponent(aacName)
          try? FileManager.default.removeItem(at: aacURL)
          try? FileManager.default.moveItem(at: srcURL, to: aacURL)
          let size = (try? FileManager.default.attributesOfItem(atPath: aacURL.path)[.size] as? NSNumber)?.int64Value ?? written
          finishWithFiles([[
            "localUri": aacURL.absoluteString,
            "name": aacName,
            "sizeBytes": size,
            "durationSec": durationFallback,
          ]])
        }
      }
    } else {
      let aacName = "\(safeName)_上麦_\(stamp).aac"
      let aacURL = recordsDir().appendingPathComponent(aacName)
      try? FileManager.default.removeItem(at: aacURL)
      try? FileManager.default.moveItem(at: srcURL, to: aacURL)
      finishWithFiles([[
        "localUri": aacURL.absoluteString,
        "name": aacName,
        "sizeBytes": written,
        "durationSec": durationFallback,
      ]])
    }
  }
}
