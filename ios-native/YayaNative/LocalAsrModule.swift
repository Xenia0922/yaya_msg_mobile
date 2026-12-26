import AVFoundation
import Foundation
import React
import Speech

@objc(LocalAsr)
final class LocalAsrModule: RCTEventEmitter {
  private static let engineId = "apple-speech-native"
  private let listenersLock = NSLock()
  private var hasListeners = false

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return false
  }

  override func supportedEvents() -> [String] {
    return ["AsrPluginProgress", "AsrTranscribeProgress"]
  }

  override func startObserving() {
    listenersLock.lock()
    hasListeners = true
    listenersLock.unlock()
  }

  override func stopObserving() {
    listenersLock.lock()
    hasListeners = false
    listenersLock.unlock()
  }

  private func emitProgress(audioUrl: String, phase: String, partialText: String = "") {
    listenersLock.lock()
    let listening = hasListeners
    listenersLock.unlock()
    guard listening else { return }
    sendEvent(withName: "AsrTranscribeProgress", body: [
      "audioUrl": audioUrl,
      "phase": phase,
      "chunkIndex": 1,
      "totalChunks": 1,
      "partialText": partialText,
    ])
  }

  @objc(getDeviceAsrProfile:rejecter:)
  func getDeviceAsrProfile(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let totalMb = Int(ProcessInfo.processInfo.physicalMemory / (1024 * 1024))
    let cores = ProcessInfo.processInfo.processorCount
    resolve([
      "totalRamMb": totalMb,
      "availRamMb": max(512, totalMb / 2),
      "cpuCores": cores,
      "lowMemory": totalMb < 3072,
      "recommendedTier": "sensevoice-int8",
      "abi": "arm64",
    ])
  }

  @objc(getPluginStatus:rejecter:)
  func getPluginStatus(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve([
      "installedModels": [
        ["id": "sensevoice-int8", "ready": true, "sizeBytes": 0],
        ["id": Self.engineId, "ready": true, "sizeBytes": 0],
      ],
      "totalBytes": 0,
      "activeLoadedModel": Self.engineId,
      "partialDownloads": [:],
    ])
  }

  @objc(downloadPlugin:url:expectedSha256:resolver:rejecter:)
  func downloadPlugin(
    _ modelId: String,
    url: String,
    expectedSha256: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    listenersLock.lock()
    let listening = hasListeners
    listenersLock.unlock()
    if listening {
      sendEvent(withName: "AsrPluginProgress", body: [
        "modelId": modelId,
        "phase": "ready",
        "bytesRead": 0,
        "totalBytes": 0,
        "progress": 1.0,
      ])
    }
    resolve(["id": modelId.isEmpty ? Self.engineId : modelId, "ready": true, "sizeBytes": 0])
  }

  @objc(cancelPluginDownload:rejecter:)
  func cancelPluginDownload(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(true)
  }

  @objc(uninstallPlugin:resolver:rejecter:)
  func uninstallPlugin(
    _ modelId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(["freedBytes": 0])
  }

  @objc(clearPartialDownload:resolver:rejecter:)
  func clearPartialDownload(
    _ modelId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(["freedBytes": 0])
  }

  private func downloadToTemp(audioUrl: String, headers: [String: String], completion: @escaping (Result<URL, Error>) -> Void) {
    let trimmed = audioUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.hasPrefix("file://"), let fileURL = URL(string: trimmed) {
      completion(.success(fileURL))
      return
    }
    if trimmed.hasPrefix("/") {
      completion(.success(URL(fileURLWithPath: trimmed)))
      return
    }
    guard let url = URL(string: trimmed) else {
      completion(.failure(NSError(domain: "LocalAsr", code: -1, userInfo: [NSLocalizedDescriptionKey: "无效的音频链接"])))
      return
    }
    var req = URLRequest(url: url, timeoutInterval: 30)
    for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }

    URLSession.shared.downloadTask(with: req) { tmpURL, response, err in
      if let err {
        completion(.failure(err))
        return
      }
      if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
        completion(.failure(NSError(
          domain: "LocalAsr",
          code: http.statusCode,
          userInfo: [NSLocalizedDescriptionKey: "音频下载失败 (HTTP \(http.statusCode))"]
        )))
        return
      }
      guard let tmpURL else {
        completion(.failure(NSError(domain: "LocalAsr", code: -2, userInfo: [NSLocalizedDescriptionKey: "音频下载为空"])))
        return
      }
      let ext = url.pathExtension.isEmpty ? "m4a" : url.pathExtension
      let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
      let dir = caches.appendingPathComponent("yaya_asr_tmp", isDirectory: true)
      try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let dest = dir.appendingPathComponent("asr_\(UUID().uuidString).\(ext)")
      do {
        try FileManager.default.moveItem(at: tmpURL, to: dest)
        completion(.success(dest))
      } catch {
        completion(.failure(error))
      }
    }.resume()
  }

  private func preparePlayableAudioIfNeeded(_ fileURL: URL, completion: @escaping (URL, Bool) -> Void) {
    guard fileURL.pathExtension.lowercased() == "amr" else {
      completion(fileURL, false)
      return
    }
    let asset = AVURLAsset(url: fileURL)
    guard let exporter = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else {
      completion(fileURL, false)
      return
    }
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let dir = caches.appendingPathComponent("yaya_asr_tmp", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let m4aURL = dir.appendingPathComponent("amr_\(UUID().uuidString).m4a")
    exporter.outputURL = m4aURL
    exporter.outputFileType = .m4a
    exporter.exportAsynchronously {
      if exporter.status == .completed && FileManager.default.fileExists(atPath: m4aURL.path) {
        completion(m4aURL, true)
      } else {
        try? FileManager.default.removeItem(at: m4aURL)
        completion(fileURL, false)
      }
    }
  }

  private func runRecognition(
    recognizer: SFSpeechRecognizer,
    fileURL: URL,
    preferOnDevice: Bool,
    allowOnlineFallback: Bool,
    completion: @escaping (Result<SFSpeechRecognitionResult, Error>) -> Void
  ) {
    let req = SFSpeechURLRecognitionRequest(url: fileURL)
    req.shouldReportPartialResults = false
    if #available(iOS 16.0, *) {
      req.addsPunctuation = true
    }
    let useOnDevice = preferOnDevice && recognizer.supportsOnDeviceRecognition
    req.requiresOnDeviceRecognition = useOnDevice

    let settleLock = NSLock()
    var settled = false
    recognizer.recognitionTask(with: req) { [weak self] taskResult, taskErr in
      settleLock.lock()
      if settled {
        settleLock.unlock()
        return
      }
      if let taskErr = taskErr {
        settled = true
        settleLock.unlock()
        if useOnDevice && allowOnlineFallback, let self = self {
          self.runRecognition(
            recognizer: recognizer,
            fileURL: fileURL,
            preferOnDevice: false,
            allowOnlineFallback: false,
            completion: completion
          )
          return
        }
        completion(.failure(taskErr))
        return
      }
      guard let taskResult = taskResult, taskResult.isFinal else {
        settleLock.unlock()
        return
      }
      settled = true
      settleLock.unlock()
      completion(.success(taskResult))
    }
  }

  @objc(transcribeLocal:engineType:audioUrl:headers:options:resolver:rejecter:)
  func transcribeLocal(
    _ modelId: String,
    engineType: String,
    audioUrl: String,
    headers: NSDictionary?,
    options: NSDictionary?,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let startMs = Date().timeIntervalSince1970 * 1000.0
    let hdrMap = (headers as? [String: String]) ?? [:]
    let langRaw = (options?["language"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let localeId: String
    switch langRaw.lowercased() {
    case "en", "en-us": localeId = "en-US"
    case "ja", "ja-jp": localeId = "ja-JP"
    case "ko", "ko-kr": localeId = "ko-KR"
    default: localeId = "zh-CN"
    }

    SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
      guard let self = self else {
        reject("E_CANCELLED", "模块已销毁", nil)
        return
      }
      guard authStatus == .authorized else {
        reject("E_PERMISSION", "未获得 iOS 语音识别权限，请在系统设置中开启语音识别", nil)
        return
      }
      guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)), recognizer.isAvailable else {
        reject("E_UNAVAILABLE", "当前系统语音识别服务暂不可用", nil)
        return
      }
      self.emitProgress(audioUrl: audioUrl, phase: "downloading")
      let trimmedUrl = audioUrl.trimmingCharacters(in: .whitespacesAndNewlines)
      let isRemote = trimmedUrl.hasPrefix("http://") || trimmedUrl.hasPrefix("https://")
      self.downloadToTemp(audioUrl: audioUrl, headers: hdrMap) { [weak self] result in
        guard let self = self else {
          if case .success(let localFileURL) = result, isRemote {
            try? FileManager.default.removeItem(at: localFileURL)
          }
          reject("E_CANCELLED", "模块已销毁", nil)
          return
        }
        switch result {
        case .failure(let err):
          reject("E_DOWNLOAD", err.localizedDescription, err)
        case .success(let localFileURL):
          let cleanupLocal = {
            if isRemote { try? FileManager.default.removeItem(at: localFileURL) }
          }
          self.preparePlayableAudioIfNeeded(localFileURL) { [weak self] playableURL, isTranscoded in
            let cleanupAll = {
              cleanupLocal()
              if isTranscoded { try? FileManager.default.removeItem(at: playableURL) }
            }
            guard let self = self else {
              cleanupAll()
              reject("E_CANCELLED", "模块已销毁", nil)
              return
            }
            self.emitProgress(audioUrl: audioUrl, phase: "transcribing")
            let preferOnDevice = recognizer.supportsOnDeviceRecognition
            self.runRecognition(
              recognizer: recognizer,
              fileURL: playableURL,
              preferOnDevice: preferOnDevice,
              allowOnlineFallback: preferOnDevice
            ) { recResult in
              cleanupAll()
              switch recResult {
              case .failure(let taskErr):
                reject("E_ASR", taskErr.localizedDescription, taskErr)
              case .success(let taskResult):
                let text = taskResult.bestTranscription.formattedString
                let segments: [[String: Any]] = taskResult.bestTranscription.segments.map { seg in
                  [
                    "startSec": seg.timestamp,
                    "endSec": seg.timestamp + seg.duration,
                    "text": seg.substring,
                  ]
                }
                let elapsedMs = max(1, Int((Date().timeIntervalSince1970 * 1000.0) - startMs))
                resolve([
                  "text": text,
                  "modelId": modelId.isEmpty ? Self.engineId : modelId,
                  "elapsedMs": elapsedMs,
                  "segments": segments,
                ])
              }
            }
          }
        }
      }
    }
  }

  @objc(prepareAudioForCloud:headers:resolver:rejecter:)
  func prepareAudioForCloud(
    _ audioUrl: String,
    headers: NSDictionary?,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let hdrMap = (headers as? [String: String]) ?? [:]
    downloadToTemp(audioUrl: audioUrl, headers: hdrMap) { result in
      switch result {
      case .failure(let err):
        reject("E_DOWNLOAD", err.localizedDescription, err)
      case .success(let fileURL):
        let attrs = (try? FileManager.default.attributesOfItem(atPath: fileURL.path)) ?? [:]
        let size = (attrs[.size] as? NSNumber)?.int64Value ?? 0
        resolve([
          "fileUri": fileURL.absoluteString,
          "filePath": fileURL.path,
          "mimeType": "audio/mp4",
          "fileName": fileURL.lastPathComponent,
          "sizeBytes": size,
        ])
      }
    }
  }

  @objc(cleanupTempFile:resolver:rejecter:)
  func cleanupTempFile(
    _ filePath: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let path = filePath.hasPrefix("file://") ? (URL(string: filePath)?.path ?? filePath) : filePath
    try? FileManager.default.removeItem(atPath: path)
    resolve(true)
  }
}
