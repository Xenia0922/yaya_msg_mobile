import AudioToolbox
import AVFoundation
import CoreMedia
import CryptoKit
import Foundation
import React
import UIKit

private final class AsrStreamingDownloadDelegate: NSObject, URLSessionDataDelegate {
  private let destURL: URL
  private let resumeOffset: Int64
  private let shouldCancel: () -> Bool
  private let onProgress: (_ bytesRead: Int64, _ totalBytes: Int64) -> Void
  private let onComplete: (_ result: Result<Int64, Error>, _ rangeNotSatisfiable: Bool) -> Void

  private var fileHandle: FileHandle?
  private var bytesWritten: Int64 = 0
  private var expectedTotal: Int64 = 0
  private var lastEmitTime: TimeInterval = 0
  private var finished = false
  private var rangeNotSatisfiable = false
  private var responseError: Error?

  init(
    destURL: URL,
    resumeOffset: Int64,
    shouldCancel: @escaping () -> Bool,
    onProgress: @escaping (_ bytesRead: Int64, _ totalBytes: Int64) -> Void,
    onComplete: @escaping (_ result: Result<Int64, Error>, _ rangeNotSatisfiable: Bool) -> Void
  ) {
    self.destURL = destURL
    self.resumeOffset = max(0, resumeOffset)
    self.shouldCancel = shouldCancel
    self.onProgress = onProgress
    self.onComplete = onComplete
  }

  private func finishOnce(_ result: Result<Int64, Error>, range416: Bool = false) {
    if finished { return }
    finished = true
    try? fileHandle?.close()
    fileHandle = nil
    onComplete(result, range416)
  }

  private static func parseContentRangeTotal(_ header: String?, expectedStart: Int64) -> Int64 {
    guard expectedStart >= 0, let raw = header?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return -1
    }
    let pattern = "^bytes\\s+(\\d+)-(\\d+)/(\\d+)$"
    guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
          let match = regex.firstMatch(in: raw, range: NSRange(raw.startIndex..., in: raw)),
          match.numberOfRanges == 4,
          let r1 = Range(match.range(at: 1), in: raw),
          let r2 = Range(match.range(at: 2), in: raw),
          let r3 = Range(match.range(at: 3), in: raw),
          let start = Int64(raw[r1]),
          let end = Int64(raw[r2]),
          let total = Int64(raw[r3]),
          start == expectedStart,
          end >= start,
          total > end
    else {
      return -1
    }
    return total
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    if shouldCancel() {
      responseError = NSError(domain: "LocalAsr", code: -99, userInfo: [NSLocalizedDescriptionKey: "已取消下载"])
      completionHandler(.cancel)
      return
    }
    guard let http = response as? HTTPURLResponse else {
      responseError = NSError(domain: "LocalAsr", code: -10, userInfo: [NSLocalizedDescriptionKey: "无效的网络响应"])
      completionHandler(.cancel)
      return
    }
    if http.statusCode == 416 && resumeOffset > 0 {
      rangeNotSatisfiable = true
      completionHandler(.cancel)
      return
    }
    guard (200..<300).contains(http.statusCode) else {
      responseError = NSError(
        domain: "LocalAsr",
        code: http.statusCode,
        userInfo: [NSLocalizedDescriptionKey: "下载失败 (HTTP \(http.statusCode))"]
      )
      completionHandler(.cancel)
      return
    }

    let fm = FileManager.default
    var appendMode = false
    if http.statusCode == 206 && resumeOffset > 0 {
      let rangeTotal = Self.parseContentRangeTotal(
        http.value(forHTTPHeaderField: "Content-Range"),
        expectedStart: resumeOffset
      )
      if rangeTotal > 0 {
        appendMode = true
        expectedTotal = rangeTotal
        bytesWritten = resumeOffset
      }
    }

    if !appendMode {
      let cl = http.expectedContentLength
      expectedTotal = cl > 0 ? cl : 0
      bytesWritten = 0
      fm.createFile(atPath: destURL.path, contents: nil)
    } else if !fm.fileExists(atPath: destURL.path) {
      appendMode = false
      bytesWritten = 0
      fm.createFile(atPath: destURL.path, contents: nil)
    }

    do {
      let fh = try FileHandle(forWritingTo: destURL)
      if appendMode {
        try fh.seekToEnd()
      } else {
        try fh.truncate(atOffset: 0)
      }
      fileHandle = fh
      lastEmitTime = Date().timeIntervalSince1970
      onProgress(bytesWritten, expectedTotal)
      completionHandler(.allow)
    } catch {
      responseError = error
      completionHandler(.cancel)
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    if shouldCancel() {
      responseError = NSError(domain: "LocalAsr", code: -99, userInfo: [NSLocalizedDescriptionKey: "已取消下载"])
      dataTask.cancel()
      return
    }
    guard let fh = fileHandle else { return }
    do {
      try fh.write(contentsOf: data)
      bytesWritten += Int64(data.count)
      let now = Date().timeIntervalSince1970
      if now - lastEmitTime >= 0.25 {
        lastEmitTime = now
        onProgress(bytesWritten, expectedTotal)
      }
    } catch {
      responseError = NSError(
        domain: "LocalAsr",
        code: -11,
        userInfo: [NSLocalizedDescriptionKey: "写入模型文件失败，请检查设备存储空间"]
      )
      dataTask.cancel()
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if rangeNotSatisfiable {
      finishOnce(.success(resumeOffset), range416: true)
      return
    }
    if let err = responseError {
      finishOnce(.failure(err))
      return
    }
    if shouldCancel() {
      finishOnce(.failure(NSError(domain: "LocalAsr", code: -99, userInfo: [NSLocalizedDescriptionKey: "已取消下载"])))
      return
    }
    if let error {
      finishOnce(.failure(error))
      return
    }
    onProgress(bytesWritten, max(expectedTotal, bytesWritten))
    finishOnce(.success(bytesWritten))
  }
}

@objc(LocalAsr)
final class LocalAsrModule: RCTEventEmitter {
  private static let targetSampleRate = 16000
  private static let maxOutputSamples = 16000 * 300 // 最多 5 分钟，防 OOM
  private static let punctModelId = "punct-ct-transformer"
  private static let idleReleaseSeconds: TimeInterval = 60.0
  private static let backgroundIdleReleaseSeconds: TimeInterval = 15.0

  private let listenersLock = NSLock()
  private var hasListeners = false

  private let stateLock = NSLock()
  private var downloadCancelled = false
  private var activeDownloadModelId = ""
  private var activeDownloadSession: URLSession?
  private var activeDownloadTask: URLSessionDataTask?

  private let asrQueue = DispatchQueue(label: "com.yk1z.yayamsg.asr.infer", qos: .userInitiated)
  private let downloadQueue = DispatchQueue(label: "com.yk1z.yayamsg.asr.download", qos: .utility)
  private let transferQueue = DispatchQueue(label: "com.yk1z.yayamsg.asr.transfer", qos: .utility)
  private let cloudPrepQueue = DispatchQueue(label: "com.yk1z.yayamsg.asr.cloudprep", qos: .userInitiated)
  private let runnerLock = NSLock()
  private let runner = YayaSherpaOnnxRunner()
  private var idleReleaseWorkItem: DispatchWorkItem?
  private var observers: [NSObjectProtocol] = []

  override init() {
    super.init()
    let nc = NotificationCenter.default
    observers.append(
      nc.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil) { [weak self] _ in
        self?.asrQueue.async {
          self?.releaseRunnerSafely()
        }
      }
    )
    observers.append(
      nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
        guard let self else { return }
        self.runnerLock.lock()
        let hasLoaded = !self.runner.loadedModelId.isEmpty
        self.runnerLock.unlock()
        if hasLoaded {
          self.scheduleIdleRelease(delay: Self.backgroundIdleReleaseSeconds)
        }
      }
    )
    downloadQueue.async { [weak self] in
      self?.cleanupStaleTmpFiles()
    }
  }

  deinit {
    for obs in observers {
      NotificationCenter.default.removeObserver(obs)
    }
    observers.removeAll()
  }

  override func invalidate() {
    for obs in observers {
      NotificationCenter.default.removeObserver(obs)
    }
    observers.removeAll()
    cancelActiveDownloadLocked()
    releaseRunnerSafely()
    super.invalidate()
  }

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

  // MARK: - Paths & Validation

  private func pluginsRoot() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    let dir = base.appendingPathComponent("plugins/asr", isDirectory: true)
    if !FileManager.default.fileExists(atPath: dir.path) {
      try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      var rv = URLResourceValues()
      rv.isExcludedFromBackup = true
      var mutableDir = dir
      try? mutableDir.setResourceValues(rv)
    }
    return dir
  }

  private func tmpRoot() -> URL {
    let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let dir = base.appendingPathComponent("yaya_asr_tmp", isDirectory: true)
    if !FileManager.default.fileExists(atPath: dir.path) {
      try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    return dir
  }

  private static func isValidModelId(_ raw: String) -> Bool {
    let id = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard id.count >= 2 && id.count <= 48 else { return false }
    if id.contains("..") || id.hasPrefix(".") || id.hasSuffix(".") { return false }
    for scalar in id.unicodeScalars {
      let ok = (scalar >= "a" && scalar <= "z") ||
        (scalar >= "0" && scalar <= "9") ||
        scalar == "." || scalar == "_" || scalar == "-"
      if !ok { return false }
    }
    return true
  }

  private static func folderSize(_ url: URL) -> Int64 {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else { return 0 }
    if !isDir.boolValue {
      let attrs = try? fm.attributesOfItem(atPath: url.path)
      return (attrs?[.size] as? NSNumber)?.int64Value ?? 0
    }
    var sum: Int64 = 0
    if let enumerator = fm.enumerator(at: url, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) {
      for case let fileURL as URL in enumerator {
        let rv = try? fileURL.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        if rv?.isRegularFile == true {
          sum += Int64(rv?.fileSize ?? 0)
        }
      }
    }
    return sum
  }

  private static func fileSize(_ url: URL) -> Int64 {
    let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
    return (attrs?[.size] as? NSNumber)?.int64Value ?? 0
  }

  private static func findFileByPrefixAndSuffix(dir: URL, prefix: String, suffix: String) -> URL? {
    guard let items = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isRegularFileKey]) else {
      return nil
    }
    let lowerPrefix = prefix.lowercased()
    let lowerSuffix = suffix.lowercased()
    let matches = items.filter { url in
      let isReg = (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) ?? false
      let name = url.lastPathComponent.lowercased()
      return isReg && name.hasPrefix(lowerPrefix) && name.hasSuffix(lowerSuffix)
    }
    return matches.sorted { a, b in
      let ai = a.lastPathComponent.lowercased().contains("int8") ? 0 : 1
      let bi = b.lastPathComponent.lowercased().contains("int8") ? 0 : 1
      return ai < bi
    }.first
  }

  private static func findOnnxModel(dir: URL) -> URL? {
    let preferred = dir.appendingPathComponent("model.int8.onnx")
    if fileSize(preferred) > 1024 { return preferred }
    guard let items = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isRegularFileKey]) else {
      return nil
    }
    let matches = items.filter { url in
      let isReg = (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) ?? false
      return isReg && url.lastPathComponent.lowercased().hasSuffix(".onnx") && fileSize(url) > 1024
    }
    return matches.sorted { a, b in
      let ai = a.lastPathComponent.lowercased().contains("int8") ? 0 : 1
      let bi = b.lastPathComponent.lowercased().contains("int8") ? 0 : 1
      return ai < bi
    }.first
  }

  private static func hasTokenizerContent(tokenizerDir: URL) -> Bool {
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: tokenizerDir.path, isDirectory: &isDir), isDir.boolValue else {
      return false
    }
    guard let items = try? FileManager.default.contentsOfDirectory(at: tokenizerDir, includingPropertiesForKeys: [.isRegularFileKey]) else {
      return false
    }
    return items.contains { url in
      let isReg = (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) ?? false
      return isReg && fileSize(url) > 0
    }
  }

  private static func isVadModelId(_ raw: String) -> Bool {
    let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return lower.hasPrefix("vad") ||
      lower.contains("ten-vad") ||
      lower.contains("silero-vad") ||
      lower.contains("silero_vad")
  }

  private static func isModelDirReady(dir: URL, modelId: String) -> Bool {
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: dir.path, isDirectory: &isDir), isDir.boolValue else {
      return false
    }
    if let conv = findFileByPrefixAndSuffix(dir: dir, prefix: "conv_frontend", suffix: ".onnx"),
       let enc = findFileByPrefixAndSuffix(dir: dir, prefix: "encoder", suffix: ".onnx"),
       let dec = findFileByPrefixAndSuffix(dir: dir, prefix: "decoder", suffix: ".onnx"),
       fileSize(conv) > 1024,
       fileSize(enc) > 1024,
       fileSize(dec) > 1024,
       hasTokenizerContent(tokenizerDir: dir.appendingPathComponent("tokenizer", isDirectory: true))
    {
      return true
    }
    if let encAdaptor = findFileByPrefixAndSuffix(dir: dir, prefix: "encoder_adaptor", suffix: ".onnx"),
       let llm = findFileByPrefixAndSuffix(dir: dir, prefix: "llm", suffix: ".onnx"),
       let emb = findFileByPrefixAndSuffix(dir: dir, prefix: "embedding", suffix: ".onnx"),
       fileSize(encAdaptor) > 1024,
       fileSize(llm) > 1024,
       fileSize(emb) > 1024,
       hasTokenizerContent(tokenizerDir: dir.appendingPathComponent("tokenizer", isDirectory: true))
    {
      return true
    }
    let lowerId = modelId.lowercased()
    if lowerId.contains("qwen3") {
      return false
    }
    if lowerId.contains("funasr") && lowerId.contains("nano") {
      return false
    }
    let dirLower = dir.lastPathComponent.lowercased()
    if isVadModelId(lowerId) || isVadModelId(dirLower) {
      return findOnnxModel(dir: dir) != nil
    }
    guard let model = findOnnxModel(dir: dir) else { return false }
    let tokensJson = dir.appendingPathComponent("tokens.json")
    if lowerId.hasPrefix("punct") ||
      dirLower.hasPrefix("punct") ||
      model.lastPathComponent.lowercased().contains("punct") ||
      fileSize(tokensJson) > 0
    {
      return true
    }
    let tokens = dir.appendingPathComponent("tokens.txt")
    return fileSize(tokens) > 0
  }

  private static func diagnoseMissingFiles(dir: URL, modelId: String) -> String {
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: dir.path, isDirectory: &isDir), isDir.boolValue else {
      return "模型目录不存在"
    }
    let lowerId = modelId.lowercased()
    var missing: [String] = []
    if lowerId.contains("qwen3") {
      if findFileByPrefixAndSuffix(dir: dir, prefix: "conv_frontend", suffix: ".onnx").map({ fileSize($0) > 1024 }) != true {
        missing.append("conv_frontend.onnx")
      }
      if findFileByPrefixAndSuffix(dir: dir, prefix: "encoder", suffix: ".onnx").map({ fileSize($0) > 1024 }) != true {
        missing.append("encoder*.onnx")
      }
      if findFileByPrefixAndSuffix(dir: dir, prefix: "decoder", suffix: ".onnx").map({ fileSize($0) > 1024 }) != true {
        missing.append("decoder*.onnx")
      }
      if !hasTokenizerContent(tokenizerDir: dir.appendingPathComponent("tokenizer", isDirectory: true)) {
        missing.append("tokenizer/*")
      }
    } else if lowerId.contains("funasr") && lowerId.contains("nano") {
      if findFileByPrefixAndSuffix(dir: dir, prefix: "encoder_adaptor", suffix: ".onnx").map({ fileSize($0) > 1024 }) != true {
        missing.append("encoder_adaptor*.onnx")
      }
      if findFileByPrefixAndSuffix(dir: dir, prefix: "llm", suffix: ".onnx").map({ fileSize($0) > 1024 }) != true {
        missing.append("llm*.onnx")
      }
      if findFileByPrefixAndSuffix(dir: dir, prefix: "embedding", suffix: ".onnx").map({ fileSize($0) > 1024 }) != true {
        missing.append("embedding*.onnx")
      }
      if !hasTokenizerContent(tokenizerDir: dir.appendingPathComponent("tokenizer", isDirectory: true)) {
        missing.append("tokenizer/*")
      }
    } else if isVadModelId(lowerId) || isVadModelId(dir.lastPathComponent) {
      if findOnnxModel(dir: dir) == nil {
        missing.append("*.onnx")
      }
    } else if lowerId.hasPrefix("punct") {
      if findOnnxModel(dir: dir) == nil {
        missing.append("model.int8.onnx")
      }
    } else {
      if findOnnxModel(dir: dir) == nil { missing.append("*.onnx") }
      if fileSize(dir.appendingPathComponent("tokens.txt")) <= 0 &&
        fileSize(dir.appendingPathComponent("tokens.json")) <= 0
      {
        missing.append("tokens.txt")
      }
    }
    return missing.isEmpty ? "目录结构不匹配" : "缺少 \(missing.joined(separator: " / "))"
  }

  private static func resolveSingleNestedDirIfNeeded(stageDir: URL, modelId: String) -> URL {
    if isModelDirReady(dir: stageDir, modelId: modelId) { return stageDir }
    guard let children = try? FileManager.default.contentsOfDirectory(at: stageDir, includingPropertiesForKeys: [.isDirectoryKey]) else {
      return stageDir
    }
    let dirs = children.filter { url in
      let isDir = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
      return isDir && !url.lastPathComponent.hasPrefix("__MACOSX")
    }
    let files = children.filter { url in
      let isDir = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
      return !isDir && url.lastPathComponent != ".DS_Store"
    }
    if dirs.count == 1 && files.isEmpty && isModelDirReady(dir: dirs[0], modelId: modelId) {
      return dirs[0]
    }
    return stageDir
  }

  private func cleanupStaleTmpFiles() {
    let dir = tmpRoot()
    guard let children = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey, .fileSizeKey]) else {
      return
    }
    let now = Date()
    let maxPartAge: TimeInterval = 24 * 3600
    for child in children {
      let name = child.lastPathComponent
      if name.hasSuffix(".zip.part") || name.hasSuffix(".zip.part.meta") {
        let rv = try? child.resourceValues(forKeys: [.contentModificationDateKey, .isRegularFileKey, .fileSizeKey])
        let size = rv?.fileSize ?? 0
        let mod = rv?.contentModificationDate ?? Date.distantPast
        if rv?.isRegularFile == true && size > 0 && now.timeIntervalSince(mod) <= maxPartAge {
          continue
        }
      }
      try? FileManager.default.removeItem(at: child)
    }
  }

  private func cleanupModelLeftovers(modelId: String) {
    let fm = FileManager.default
    let root = pluginsRoot()
    let tmp = tmpRoot()
    try? fm.removeItem(at: root.appendingPathComponent(modelId, isDirectory: true))
    if let rootItems = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) {
      let stagingPrefix = ".staging_\(modelId)_"
      for item in rootItems where item.lastPathComponent.hasPrefix(stagingPrefix) {
        try? fm.removeItem(at: item)
      }
    }
    if let tmpItems = try? fm.contentsOfDirectory(at: tmp, includingPropertiesForKeys: nil) {
      let extractPrefix = "extract_\(modelId)_"
      let zipPrefix = "\(modelId)_"
      let partName = "\(modelId).zip.part"
      let metaName = "\(modelId).zip.part.meta"
      for item in tmpItems {
        let n = item.lastPathComponent
        if n.hasPrefix(extractPrefix) || n.hasPrefix(zipPrefix) || n == partName || n == metaName {
          try? fm.removeItem(at: item)
        }
      }
    }
  }

  // MARK: - Events & Lifecycle

  private func emitPluginProgress(
    modelId: String,
    phase: String,
    bytesRead: Int64,
    totalBytes: Int64,
    error: String = ""
  ) {
    listenersLock.lock()
    let listening = hasListeners
    listenersLock.unlock()
    guard listening else { return }
    let progress = totalBytes > 0 ? min(1.0, Double(bytesRead) / Double(totalBytes)) : 0.0
    var body: [String: Any] = [
      "modelId": modelId,
      "phase": phase,
      "bytesRead": Double(bytesRead),
      "totalBytes": Double(totalBytes),
      "progress": progress,
    ]
    if !error.isEmpty { body["error"] = error }
    sendEvent(withName: "AsrPluginProgress", body: body)
  }

  private func emitTranscribeProgress(
    audioUrl: String,
    phase: String,
    chunkIndex: Int = 0,
    totalChunks: Int = 0,
    partialText: String = ""
  ) {
    listenersLock.lock()
    let listening = hasListeners
    listenersLock.unlock()
    guard listening else { return }
    sendEvent(withName: "AsrTranscribeProgress", body: [
      "audioUrl": audioUrl,
      "phase": phase,
      "chunkIndex": chunkIndex,
      "totalChunks": totalChunks,
      "partialText": partialText,
    ])
  }

  private func releaseRunnerSafely() {
    runnerLock.lock()
    idleReleaseWorkItem?.cancel()
    idleReleaseWorkItem = nil
    runner.releaseAll()
    runnerLock.unlock()
  }

  private func scheduleIdleRelease(delay: TimeInterval = LocalAsrModule.idleReleaseSeconds) {
    runnerLock.lock()
    idleReleaseWorkItem?.cancel()
    let work = DispatchWorkItem { [weak self] in
      self?.asrQueue.async {
        self?.releaseRunnerSafely()
      }
    }
    idleReleaseWorkItem = work
    runnerLock.unlock()
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + delay, execute: work)
  }

  private func cancelActiveDownloadLocked() {
    stateLock.lock()
    downloadCancelled = true
    let task = activeDownloadTask
    let session = activeDownloadSession
    activeDownloadTask = nil
    activeDownloadSession = nil
    stateLock.unlock()
    task?.cancel()
    session?.invalidateAndCancel()
  }

  private func isDownloadCancelled() -> Bool {
    stateLock.lock()
    let flag = downloadCancelled
    stateLock.unlock()
    return flag
  }

  // MARK: - React Methods: Device Profile & Plugin Management

  @objc(getDeviceAsrProfile:rejecter:)
  func getDeviceAsrProfile(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let totalMb = Int(ProcessInfo.processInfo.physicalMemory / (1024 * 1024))
    let procAvailMb = Int(YayaSherpaOnnxRunner.availableMemoryBytes() / (1024 * 1024))
    let availMb = procAvailMb > 0 ? procAvailMb : max(512, totalMb / 2)
    let cores = ProcessInfo.processInfo.processorCount
    let recommended: String
    if totalMb < 3200 {
      recommended = "not-recommended"
    } else if totalMb < 5200 {
      recommended = "zipformer-small"
    } else if totalMb < 7200 {
      recommended = "sensevoice-int8"
    } else {
      recommended = "firered-asr2-ctc-int8"
    }
    resolve([
      "totalRamMb": totalMb,
      "availRamMb": availMb,
      "cpuCores": cores,
      "lowMemory": totalMb < 3200,
      "recommendedTier": recommended,
      "abi": "arm64",
    ])
  }

  @objc(getPluginStatus:rejecter:)
  func getPluginStatus(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    downloadQueue.async { [weak self] in
      guard let self else {
        resolve([
          "installedModels": [],
          "totalBytes": 0,
          "activeLoadedModel": "",
          "partialDownloads": [:],
        ])
        return
      }
      let root = self.pluginsRoot()
      var installed: [[String: Any]] = []
      var totalBytes: Int64 = 0
      if let children = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey]) {
        for dir in children {
          let name = dir.lastPathComponent
          let isDir = (try? dir.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
          if !isDir || name.hasPrefix(".") || !Self.isValidModelId(name) { continue }
          let ready = Self.isModelDirReady(dir: dir, modelId: name)
          let bytes = Self.folderSize(dir)
          totalBytes += bytes
          installed.append([
            "id": name,
            "ready": ready,
            "sizeBytes": Double(bytes),
          ])
        }
      }
      var partials: [String: Double] = [:]
      let tmp = self.tmpRoot()
      if let tmpItems = try? FileManager.default.contentsOfDirectory(at: tmp, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey]) {
        for item in tmpItems {
          let name = item.lastPathComponent
          if name.hasSuffix(".zip.part") {
            let modelId = String(name.dropLast(".zip.part".count))
            let size = Self.fileSize(item)
            if Self.isValidModelId(modelId) && size > 0 {
              partials[modelId] = Double(size)
            }
          }
        }
      }
      self.runnerLock.lock()
      let loaded = self.runner.loadedModelId
      self.runnerLock.unlock()

      resolve([
        "installedModels": installed,
        "totalBytes": Double(totalBytes),
        "activeLoadedModel": loaded,
        "partialDownloads": partials,
      ])
    }
  }

  private func computeFileSha256(_ fileURL: URL) throws -> String {
    let fh = try FileHandle(forReadingFrom: fileURL)
    defer { try? fh.close() }
    var hasher = SHA256()
    while true {
      if isDownloadCancelled() {
        throw NSError(domain: "LocalAsr", code: -99, userInfo: [NSLocalizedDescriptionKey: "已取消下载"])
      }
      guard let chunk = try fh.read(upToCount: 65536), !chunk.isEmpty else { break }
      hasher.update(data: chunk)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  @objc(downloadPlugin:url:expectedSha256:resolver:rejecter:)
  func downloadPlugin(
    _ modelId: String,
    url: String,
    expectedSha256: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let cleanId = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanUrl = url.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanSha = expectedSha256.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

    guard Self.isValidModelId(cleanId) else {
      reject("ASR_INVALID_MODEL", "无效的模型标识", nil)
      return
    }
    guard cleanUrl.hasPrefix("https://"), let remoteURL = URL(string: cleanUrl) else {
      reject("ASR_INVALID_URL", "无效的模型下载地址", nil)
      return
    }
    guard YayaSherpaOnnxRunner.isRuntimeLinked() else {
      reject("ASR_NO_RUNTIME", "当前 iOS 安装包未内置离线语音推理引擎，请更新最新版安装包", nil)
      return
    }

    stateLock.lock()
    if !activeDownloadModelId.isEmpty {
      stateLock.unlock()
      reject("ASR_DOWNLOAD_BUSY", "已有模型正在下载，请稍候", nil)
      return
    }
    activeDownloadModelId = cleanId
    downloadCancelled = false
    stateLock.unlock()

    transferQueue.async { [weak self] in
      guard let self else {
        reject("ASR_CANCELLED", "模块已销毁", nil)
        return
      }
      let tmp = self.tmpRoot()
      let root = self.pluginsRoot()
      let partFile = tmp.appendingPathComponent("\(cleanId).zip.part")
      let metaFile = tmp.appendingPathComponent("\(cleanId).zip.part.meta")
      let stageDir = root.appendingPathComponent(".staging_\(cleanId)_\(UUID().uuidString)", isDirectory: true)
      let destDir = root.appendingPathComponent(cleanId, isDirectory: true)
      let expectedMeta = "\(cleanUrl)\n\(cleanSha)\n"

      let clearActiveState = {
        self.stateLock.lock()
        self.activeDownloadTask = nil
        self.activeDownloadSession = nil
        self.activeDownloadModelId = ""
        self.stateLock.unlock()
      }

      var resumeOffset: Int64 = 0
      if let prevMeta = try? String(contentsOf: metaFile, encoding: .utf8),
         prevMeta == expectedMeta,
         FileManager.default.fileExists(atPath: partFile.path)
      {
        resumeOffset = Self.fileSize(partFile)
      } else {
        try? FileManager.default.removeItem(at: partFile)
        try? expectedMeta.write(to: metaFile, atomically: true, encoding: .utf8)
      }

      let performTransfer: (_ offset: Int64) -> (Result<Int64, Error>, Bool) = { offset in
        var req = URLRequest(url: remoteURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 300)
        if offset > 0 {
          req.setValue("bytes=\(offset)-", forHTTPHeaderField: "Range")
        }
        let sem = DispatchSemaphore(value: 0)
        var outcome: Result<Int64, Error> = .failure(
          NSError(domain: "LocalAsr", code: -1, userInfo: [NSLocalizedDescriptionKey: "下载中断"])
        )
        var is416 = false

        let delegate = AsrStreamingDownloadDelegate(
          destURL: partFile,
          resumeOffset: offset,
          shouldCancel: { [weak self] in self?.isDownloadCancelled() ?? true },
          onProgress: { [weak self] read, total in
            self?.emitPluginProgress(modelId: cleanId, phase: "downloading", bytesRead: read, totalBytes: total)
          },
          onComplete: { res, flag416 in
            outcome = res
            is416 = flag416
            sem.signal()
          }
        )
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 1800
        let session = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
        let task = session.dataTask(with: req)

        self.stateLock.lock()
        if self.downloadCancelled {
          self.stateLock.unlock()
          session.invalidateAndCancel()
          return (.failure(NSError(domain: "LocalAsr", code: -99, userInfo: [NSLocalizedDescriptionKey: "已取消下载"])), false)
        }
        self.activeDownloadSession = session
        self.activeDownloadTask = task
        self.stateLock.unlock()

        task.resume()
        sem.wait()
        session.finishTasksAndInvalidate()
        return (outcome, is416)
      }

      do {
        var (dlResult, was416) = performTransfer(resumeOffset)
        if was416 {
          // Existing partial file may already be complete; verify SHA-256 or restart from 0.
          let alreadyValid: Bool
          if !cleanSha.isEmpty {
            alreadyValid = (try? self.computeFileSha256(partFile)) == cleanSha
          } else {
            alreadyValid = false
          }
          if !alreadyValid {
            try? FileManager.default.removeItem(at: partFile)
            (dlResult, _) = performTransfer(0)
          }
        }

        if case .failure(let err) = dlResult {
          throw err
        }
        if self.isDownloadCancelled() {
          throw NSError(domain: "LocalAsr", code: -99, userInfo: [NSLocalizedDescriptionKey: "已取消下载"])
        }

        let finalSize = Self.fileSize(partFile)
        self.emitPluginProgress(modelId: cleanId, phase: "verifying", bytesRead: finalSize, totalBytes: finalSize)

        if !cleanSha.isEmpty {
          let gotSha = try self.computeFileSha256(partFile)
          if gotSha != cleanSha {
            try? FileManager.default.removeItem(at: partFile)
            try? FileManager.default.removeItem(at: metaFile)
            throw NSError(
              domain: "LocalAsr",
              code: -20,
              userInfo: [NSLocalizedDescriptionKey: "模型文件校验失败（SHA-256 不匹配），请重新下载"]
            )
          }
        }

        self.emitPluginProgress(modelId: cleanId, phase: "extracting", bytesRead: finalSize, totalBytes: finalSize)
        try? FileManager.default.removeItem(at: stageDir)

        let countNum = try YayaZipExtractor.extractZip(
          atPath: partFile.path,
          toDirectory: stageDir.path,
          shouldCancel: { [weak self] in self?.isDownloadCancelled() ?? true }
        )
        if countNum.intValue <= 0 {
          throw NSError(domain: "LocalAsr", code: -21, userInfo: [NSLocalizedDescriptionKey: "模型压缩包解压失败"])
        }

        let effectiveDir = Self.resolveSingleNestedDirIfNeeded(stageDir: stageDir, modelId: cleanId)
        guard Self.isModelDirReady(dir: effectiveDir, modelId: cleanId) else {
          let detail = Self.diagnoseMissingFiles(dir: effectiveDir, modelId: cleanId)
          throw NSError(
            domain: "LocalAsr",
            code: -22,
            userInfo: [NSLocalizedDescriptionKey: "解压后模型校验未通过（\(detail)）"]
          )
        }

        // Release any loaded recognizer pointing to this model before swapping directory.
        self.asrQueue.sync {
          self.runnerLock.lock()
          if self.runner.loadedModelId == cleanId || cleanId == Self.punctModelId || Self.isVadModelId(cleanId) {
            self.runner.releaseAll()
          }
          self.runnerLock.unlock()
        }

        if self.isDownloadCancelled() {
          throw NSError(domain: "LocalAsr", code: -99, userInfo: [NSLocalizedDescriptionKey: "已取消下载"])
        }
        if FileManager.default.fileExists(atPath: destDir.path) {
          try FileManager.default.removeItem(at: destDir)
        }
        try FileManager.default.moveItem(at: effectiveDir, to: destDir)
        var rv = URLResourceValues()
        rv.isExcludedFromBackup = true
        var mutableDest = destDir
        try? mutableDest.setResourceValues(rv)

        try? FileManager.default.removeItem(at: stageDir)
        try? FileManager.default.removeItem(at: partFile)
        try? FileManager.default.removeItem(at: metaFile)

        let installedSize = Self.folderSize(destDir)
        clearActiveState()
        self.emitPluginProgress(modelId: cleanId, phase: "ready", bytesRead: installedSize, totalBytes: installedSize)
        resolve([
          "id": cleanId,
          "ready": true,
          "sizeBytes": Double(installedSize),
        ])
      } catch {
        try? FileManager.default.removeItem(at: stageDir)
        clearActiveState()
        let msg = error.localizedDescription
        self.emitPluginProgress(modelId: cleanId, phase: "error", bytesRead: 0, totalBytes: 0, error: msg)
        reject("ASR_DOWNLOAD_FAILED", msg, error)
      }
    }
  }

  @objc(cancelPluginDownload:rejecter:)
  func cancelPluginDownload(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    cancelActiveDownloadLocked()
    resolve(true)
  }

  @objc(uninstallPlugin:resolver:rejecter:)
  func uninstallPlugin(
    _ modelId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let cleanId = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
    if !cleanId.isEmpty && !Self.isValidModelId(cleanId) {
      reject("ASR_INVALID_MODEL", "无效的模型标识", nil)
      return
    }
    stateLock.lock()
    let shouldCancel = cleanId.isEmpty || activeDownloadModelId == cleanId
    stateLock.unlock()
    if shouldCancel {
      cancelActiveDownloadLocked()
    }

    downloadQueue.async { [weak self] in
      guard let self else {
        resolve(["freedBytes": 0])
        return
      }
      self.asrQueue.sync {
        self.runnerLock.lock()
        if cleanId.isEmpty || self.runner.loadedModelId == cleanId || cleanId == Self.punctModelId || Self.isVadModelId(cleanId) {
          self.runner.releaseAll()
        }
        self.runnerLock.unlock()
      }

      let root = self.pluginsRoot()
      var freed: Int64 = 0
      if cleanId.isEmpty {
        freed = Self.folderSize(root)
        try? FileManager.default.removeItem(at: root)
        let tmp = self.tmpRoot()
        if let tmpItems = try? FileManager.default.contentsOfDirectory(at: tmp, includingPropertiesForKeys: nil) {
          for item in tmpItems {
            freed += Self.folderSize(item)
            try? FileManager.default.removeItem(at: item)
          }
        }
      } else {
        freed += Self.folderSize(root.appendingPathComponent(cleanId, isDirectory: true))
        if let rootItems = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) {
          let prefix = ".staging_\(cleanId)_"
          for item in rootItems where item.lastPathComponent.hasPrefix(prefix) {
            freed += Self.folderSize(item)
          }
        }
        self.cleanupModelLeftovers(modelId: cleanId)
      }
      resolve(["freedBytes": Double(freed)])
    }
  }

  @objc(clearPartialDownload:resolver:rejecter:)
  func clearPartialDownload(
    _ modelId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let cleanId = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard Self.isValidModelId(cleanId) else {
      reject("ASR_INVALID_MODEL", "无效的模型标识", nil)
      return
    }
    stateLock.lock()
    let shouldCancel = activeDownloadModelId == cleanId
    stateLock.unlock()
    if shouldCancel {
      cancelActiveDownloadLocked()
    }
    downloadQueue.async { [weak self] in
      guard let self else {
        resolve(["freedBytes": 0])
        return
      }
      let tmp = self.tmpRoot()
      let targets = [
        tmp.appendingPathComponent("\(cleanId).zip.part"),
        tmp.appendingPathComponent("\(cleanId).zip.part.meta"),
      ]
      var freed: Int64 = 0
      for f in targets {
        let len = Self.fileSize(f)
        if len > 0 {
          if (try? FileManager.default.removeItem(at: f)) != nil {
            freed += len
          }
        } else {
          try? FileManager.default.removeItem(at: f)
        }
      }
      resolve(["freedBytes": Double(freed)])
    }
  }

  // MARK: - Audio Download, Sniffing & 16kHz PCM Decoding

  private static func detectAudioExtension(fileURL: URL, urlPathExt: String, response: URLResponse?) -> String {
    if let fh = try? FileHandle(forReadingFrom: fileURL) {
      let head = (try? fh.read(upToCount: 16)) ?? Data()
      try? fh.close()
      if head.count >= 6 {
        if head.starts(with: [0x23, 0x21, 0x41, 0x4D, 0x52]) { return "amr" } // #!AMR / #!AMR-WB
        if head.starts(with: [0x52, 0x49, 0x46, 0x46]) { return "wav" } // RIFF
        if head.starts(with: [0x49, 0x44, 0x33]) || (head[0] == 0xFF && (head[1] & 0xE0) == 0xE0) {
          return "mp3"
        }
        if head.count >= 8 && head[4] == 0x66 && head[5] == 0x74 && head[6] == 0x79 && head[7] == 0x70 {
          return "m4a"
        }
        if head.starts(with: [0x4F, 0x67, 0x67, 0x53]) { return "ogg" }
      }
    }
    let ct = ((response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
    if ct.contains("amr") { return "amr" }
    if ct.contains("mpeg") || ct.contains("mp3") { return "mp3" }
    if ct.contains("wav") { return "wav" }
    if ct.contains("ogg") { return "ogg" }
    if ct.contains("aac") { return "aac" }
    if ct.contains("mp4") || ct.contains("m4a") { return "m4a" }
    let ext = urlPathExt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return ext.isEmpty ? "m4a" : ext
  }

  private func resolveAudioSourceSync(audioUrl: String, headers: [String: String]) throws -> (URL, Bool) {
    let trimmed = audioUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.hasPrefix("file://"), let fileURL = URL(string: trimmed) {
      guard FileManager.default.fileExists(atPath: fileURL.path) else {
        throw NSError(domain: "LocalAsr", code: -1, userInfo: [NSLocalizedDescriptionKey: "本地音频文件不存在"])
      }
      return (fileURL, false)
    }
    if trimmed.hasPrefix("/") {
      let fileURL = URL(fileURLWithPath: trimmed)
      guard FileManager.default.fileExists(atPath: fileURL.path) else {
        throw NSError(domain: "LocalAsr", code: -1, userInfo: [NSLocalizedDescriptionKey: "本地音频文件不存在"])
      }
      return (fileURL, false)
    }
    guard let url = URL(string: trimmed) else {
      throw NSError(domain: "LocalAsr", code: -1, userInfo: [NSLocalizedDescriptionKey: "无效的音频链接"])
    }
    var req = URLRequest(url: url, timeoutInterval: 30)
    for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }

    let sem = DispatchSemaphore(value: 0)
    var dlResult: Result<URL, Error> = .failure(
      NSError(domain: "LocalAsr", code: -2, userInfo: [NSLocalizedDescriptionKey: "音频下载超时"])
    )
    URLSession.shared.downloadTask(with: req) { [weak self] tmpURL, response, err in
      defer { sem.signal() }
      if let err {
        dlResult = .failure(err)
        return
      }
      if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
        dlResult = .failure(NSError(
          domain: "LocalAsr",
          code: http.statusCode,
          userInfo: [NSLocalizedDescriptionKey: "音频下载失败 (HTTP \(http.statusCode))"]
        ))
        return
      }
      guard let tmpURL, let self else {
        dlResult = .failure(NSError(domain: "LocalAsr", code: -2, userInfo: [NSLocalizedDescriptionKey: "音频下载为空"]))
        return
      }
      let detectedExt = Self.detectAudioExtension(fileURL: tmpURL, urlPathExt: url.pathExtension, response: response)
      let dest = self.tmpRoot().appendingPathComponent("dl_\(UUID().uuidString).\(detectedExt)")
      do {
        try FileManager.default.moveItem(at: tmpURL, to: dest)
        dlResult = .success(dest)
      } catch {
        dlResult = .failure(error)
      }
    }.resume()
    sem.wait()
    switch dlResult {
    case .success(let u): return (u, true)
    case .failure(let e): throw e
    }
  }

  private func decodeViaAVAssetReader(_ fileURL: URL) -> [Float]? {
    let asset = AVURLAsset(url: fileURL)
    let tracks = asset.tracks(withMediaType: .audio)
    guard let audioTrack = tracks.first else { return nil }
    guard let reader = try? AVAssetReader(asset: asset) else { return nil }
    let outputSettings: [String: Any] = [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVSampleRateKey: Double(Self.targetSampleRate),
      AVNumberOfChannelsKey: 1,
      AVLinearPCMBitDepthKey: 32,
      AVLinearPCMIsFloatKey: true,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ]
    let output = AVAssetReaderTrackOutput(track: audioTrack, outputSettings: outputSettings)
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { return nil }
    reader.add(output)
    guard reader.startReading() else { return nil }

    var samples: [Float] = []
    samples.reserveCapacity(Self.targetSampleRate * 10)
    while reader.status == .reading && samples.count < Self.maxOutputSamples {
      guard let sbuf = output.copyNextSampleBuffer() else { break }
      if let blockBuf = CMSampleBufferGetDataBuffer(sbuf) {
        let byteLen = CMBlockBufferGetDataLength(blockBuf)
        let floatCount = byteLen / MemoryLayout<Float>.size
        if floatCount > 0 {
          let take = min(floatCount, Self.maxOutputSamples - samples.count)
          let startIdx = samples.count
          samples.append(contentsOf: repeatElement(Float(0), count: take))
          samples.withUnsafeMutableBufferPointer { ptr in
            if let base = ptr.baseAddress {
              _ = CMBlockBufferCopyDataBytes(
                blockBuf,
                atOffset: 0,
                dataLength: take * MemoryLayout<Float>.size,
                destination: base.advanced(by: startIdx)
              )
            }
          }
        }
      }
      CMSampleBufferInvalidate(sbuf)
    }
    if reader.status == .reading {
      reader.cancelReading()
    }
    return samples.isEmpty ? nil : samples
  }

  private func decodeViaExtAudioFile(_ fileURL: URL) -> [Float]? {
    var extFile: ExtAudioFileRef?
    guard ExtAudioFileOpenURL(fileURL as CFURL, &extFile) == noErr, let fileRef = extFile else {
      return nil
    }
    defer { ExtAudioFileDispose(fileRef) }

    var clientFormat = AudioStreamBasicDescription(
      mSampleRate: Float64(Self.targetSampleRate),
      mFormatID: kAudioFormatLinearPCM,
      mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
      mBytesPerPacket: 4,
      mFramesPerPacket: 1,
      mBytesPerFrame: 4,
      mChannelsPerFrame: 1,
      mBitsPerChannel: 32,
      mReserved: 0
    )
    let propSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    guard ExtAudioFileSetProperty(fileRef, kExtAudioFileProperty_ClientDataFormat, propSize, &clientFormat) == noErr else {
      return nil
    }

    var samples: [Float] = []
    let chunkFrames: UInt32 = 8192
    var buf = [Float](repeating: 0, count: Int(chunkFrames))

    while samples.count < Self.maxOutputSamples {
      var framesToRead = min(chunkFrames, UInt32(Self.maxOutputSamples - samples.count))
      let status: OSStatus = buf.withUnsafeMutableBufferPointer { ptr in
        var abl = AudioBufferList(
          mNumberBuffers: 1,
          mBuffers: AudioBuffer(
            mNumberChannels: 1,
            mDataByteSize: framesToRead * 4,
            mData: ptr.baseAddress
          )
        )
        return ExtAudioFileRead(fileRef, &framesToRead, &abl)
      }
      if status != noErr || framesToRead == 0 { break }
      samples.append(contentsOf: buf[0..<Int(framesToRead)])
    }
    return samples.isEmpty ? nil : samples
  }

  private func transcodeToM4aSync(_ fileURL: URL) -> URL? {
    let asset = AVURLAsset(url: fileURL)
    guard let exporter = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else {
      return nil
    }
    let m4aURL = tmpRoot().appendingPathComponent("amr_\(UUID().uuidString).m4a")
    exporter.outputURL = m4aURL
    exporter.outputFileType = .m4a
    let sem = DispatchSemaphore(value: 0)
    exporter.exportAsynchronously {
      sem.signal()
    }
    sem.wait()
    if exporter.status == .completed && Self.fileSize(m4aURL) > 0 {
      return m4aURL
    }
    try? FileManager.default.removeItem(at: m4aURL)
    return nil
  }

  private func decodeTo16kMonoFloat(_ fileURL: URL) throws -> [Float] {
    var workingURL = fileURL
    var createdAlias = false
    let detectedExt = Self.detectAudioExtension(fileURL: fileURL, urlPathExt: fileURL.pathExtension, response: nil)
    if fileURL.pathExtension.lowercased() != detectedExt {
      let alias = tmpRoot().appendingPathComponent("ext_\(UUID().uuidString).\(detectedExt)")
      if (try? FileManager.default.copyItem(at: fileURL, to: alias)) != nil {
        workingURL = alias
        createdAlias = true
      }
    }
    defer {
      if createdAlias { try? FileManager.default.removeItem(at: workingURL) }
    }

    if let pcm = decodeViaAVAssetReader(workingURL), !pcm.isEmpty {
      return pcm
    }
    if let pcm = decodeViaExtAudioFile(workingURL), !pcm.isEmpty {
      return pcm
    }
    if let m4aURL = transcodeToM4aSync(workingURL) {
      defer { try? FileManager.default.removeItem(at: m4aURL) }
      if let pcm = decodeViaAVAssetReader(m4aURL), !pcm.isEmpty {
        return pcm
      }
      if let pcm = decodeViaExtAudioFile(m4aURL), !pcm.isEmpty {
        return pcm
      }
    }
    throw NSError(domain: "LocalAsr", code: -30, userInfo: [NSLocalizedDescriptionKey: "无法解码该音频格式"])
  }

  // MARK: - Speech PCM Preprocessing, Chunking & WAV Encoding (1:1 Android parity)

  private static func preprocessSpeechPcm(_ samples: [Float], sampleRate: Int = targetSampleRate) -> [Float] {
    guard !samples.isEmpty else { return samples }
    let sr = max(8000, sampleRate)
    var sum: Double = 0
    for s in samples { sum += Double(s) }
    let mean = Float(sum / Double(samples.count))

    var out = [Float](repeating: 0, count: samples.count)
    var peak: Float = 0
    var sumSq: Double = 0
    for i in 0..<samples.count {
      let v = samples[i] - mean
      out[i] = v
      let a = abs(v)
      if a > peak { peak = a }
      sumSq += Double(v) * Double(v)
    }

    let rms = sqrt(sumSq / Double(out.count))
    if peak >= 0.0025 && rms >= 0.0008 {
      let desiredGain = Float(0.10 / rms)
      let safeGain = min(desiredGain, min(12.0, 0.92 / peak))
      if safeGain > 1.05 {
        for i in 0..<out.count {
          let scaled = out[i] * safeGain
          out[i] = min(0.95, max(-0.95, scaled))
        }
      } else if peak > 0.98 {
        let att = 0.95 / peak
        for i in 0..<out.count { out[i] *= att }
      }
    }

    if out.count > Int(Double(sr) * 1.2) {
      let frame = max(80, sr / 20)
      let numFrames = out.count / frame
      if numFrames > 0 {
        var frameRms = [Double](repeating: 0, count: numFrames)
        for f in 0..<numFrames {
          let base = f * frame
          var frameSumSq: Double = 0
          for i in base..<(base + frame) {
            let v = Double(out[i])
            frameSumSq += v * v
          }
          frameRms[f] = sqrt(frameSumSq / Double(frame))
        }
        let sortedRms = frameRms.sorted()
        let p15Idx = min(sortedRms.count - 1, max(0, (sortedRms.count * 15) / 100))
        let noiseFloor = sortedRms[p15Idx]
        let threshold = noiseFloor <= 0.015
          ? max(0.003, min(0.020, noiseFloor * 2.2))
          : 0.003
        var firstActive = -1
        var lastActive = -1
        for f in 0..<numFrames {
          if frameRms[f] >= threshold {
            if firstActive < 0 { firstActive = f }
            lastActive = f
          }
        }
        if firstActive >= 0 && lastActive >= firstActive {
          let trimStart = max(0, firstActive * frame - Int(Double(sr) * 0.25))
          let trimEnd = min(out.count, (lastActive + 1) * frame + Int(Double(sr) * 0.30))
          if trimEnd > trimStart && out.count - (trimEnd - trimStart) >= Int(Double(sr) * 0.3) {
            return Array(out[trimStart..<trimEnd])
          }
        }
      }
    }
    return out
  }

  private static func isDigitalSilence(_ samples: [Float]) -> Bool {
    guard !samples.isEmpty else { return true }
    var peak: Float = 0
    var sumSq: Double = 0
    for s in samples {
      let a = abs(s)
      if a > peak { peak = a }
      sumSq += Double(s) * Double(s)
    }
    let rms = sqrt(sumSq / Double(samples.count))
    return peak < 0.0025 && rms < 0.0008
  }

  private static func padSilence(_ samples: [Float], lead: Int, tail: Int) -> [Float] {
    let safeLead = max(0, lead)
    let safeTail = max(0, tail)
    if safeLead == 0 && safeTail == 0 { return samples }
    var out = [Float](repeating: 0, count: safeLead + samples.count + safeTail)
    if !samples.isEmpty {
      out.replaceSubrange(safeLead..<(safeLead + samples.count), with: samples)
    }
    return out
  }

  private static func splitLongAudioBySilence(
    _ samples: [Float],
    sampleRate: Int = targetSampleRate,
    maxChunkSec: Int,
    searchWindowSec: Int
  ) -> [[Float]] {
    guard !samples.isEmpty else { return [] }
    let sr = max(8000, sampleRate)
    let maxSamples = max(5, maxChunkSec) * sr
    if samples.count <= maxSamples { return [samples] }

    let minChunkSec = max(3, maxChunkSec - searchWindowSec)
    let minSamples = minChunkSec * sr
    let frameSamples = max(320, sr * 24 / 100)
    let hopSamples = max(160, sr / 25)

    var chunks: [[Float]] = []
    var start = 0
    while start < samples.count {
      if samples.count - start <= maxSamples {
        chunks.append(Array(samples[start..<samples.count]))
        break
      }
      let windowStart = min(start + minSamples, samples.count - 1)
      let windowEnd = min(start + maxSamples, samples.count)
      var bestCut = windowEnd
      var minEnergy = Double.greatestFiniteMagnitude

      var pos = windowStart
      while pos + frameSamples <= windowEnd {
        var energy: Double = 0
        for i in pos..<(pos + frameSamples) {
          let v = Double(samples[i])
          energy += v * v
        }
        if energy < minEnergy {
          minEnergy = energy
          bestCut = min(windowEnd, max(start + 1, pos + frameSamples / 2))
        }
        pos += hopSamples
      }
      if bestCut <= start { bestCut = windowEnd }
      chunks.append(Array(samples[start..<bestCut]))
      start = bestCut
    }
    return chunks
  }

  private static func encodeFloatPcmToWavData(_ samples: [Float], sampleRate: Int = targetSampleRate) -> Data {
    let sr = UInt32(max(8000, sampleRate))
    let dataBytes = UInt32(samples.count * 2)
    var data = Data(capacity: 44 + Int(dataBytes))
    func appendLE32(_ v: UInt32) {
      var x = v.littleEndian
      withUnsafeBytes(of: &x) { data.append(contentsOf: $0) }
    }
    func appendLE16(_ v: UInt16) {
      var x = v.littleEndian
      withUnsafeBytes(of: &x) { data.append(contentsOf: $0) }
    }
    data.append("RIFF".data(using: .ascii)!)
    appendLE32(36 + dataBytes)
    data.append("WAVE".data(using: .ascii)!)
    data.append("fmt ".data(using: .ascii)!)
    appendLE32(16)
    appendLE16(1) // PCM
    appendLE16(1) // Mono
    appendLE32(sr)
    appendLE32(sr * 2)
    appendLE16(2)
    appendLE16(16)
    data.append("data".data(using: .ascii)!)
    appendLE32(dataBytes)

    for s in samples {
      let clamped = min(1.0, max(-1.0, s))
      let i16 = Int16(max(-32768, min(32767, Int(clamped * 32767.0))))
      var x = i16.littleEndian
      withUnsafeBytes(of: &x) { data.append(contentsOf: $0) }
    }
    return data
  }

  private static func findInstalledVadModel(pluginsRoot: URL) -> (type: String, file: URL)? {
    guard let children = try? FileManager.default.contentsOfDirectory(
      at: pluginsRoot,
      includingPropertiesForKeys: [.isDirectoryKey]
    ) else {
      return nil
    }
    var sileroFallback: (type: String, file: URL)?
    for dir in children.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
      let isDir = (try? dir.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
      let name = dir.lastPathComponent.lowercased()
      if !isDir || name.hasPrefix(".") || !isVadModelId(name) { continue }
      guard let modelFile = findOnnxModel(dir: dir) else { continue }
      let modelName = modelFile.lastPathComponent.lowercased()
      if name.contains("ten") || modelName.contains("ten") {
        return (type: "ten-vad", file: modelFile)
      }
      if sileroFallback == nil {
        sileroFallback = (type: "silero-vad", file: modelFile)
      }
    }
    return sileroFallback
  }

  private static func mergeVadSpeechSegments(
    samples: [Float],
    rawSegments: [(start: Int, end: Int)],
    sampleRate: Int,
    maxChunkSec: Int,
    searchWindowSec: Int
  ) -> [[Float]] {
    guard !samples.isEmpty, !rawSegments.isEmpty else { return [] }
    let sr = max(8000, sampleRate)
    let maxSamples = max(5, maxChunkSec) * sr
    let maxGapSamples = sr / 2

    var clamped: [(start: Int, end: Int)] = []
    clamped.reserveCapacity(rawSegments.count)
    for seg in rawSegments {
      let s = max(0, min(samples.count, seg.start))
      let e = max(0, min(samples.count, seg.end))
      if e > s {
        clamped.append((start: s, end: e))
      }
    }
    guard !clamped.isEmpty else { return [] }
    clamped.sort { a, b in
      if a.start != b.start { return a.start < b.start }
      return a.end < b.end
    }

    var chunks: [[Float]] = []
    var current: [Float] = []
    var prevEnd = -1

    func flushCurrent() {
      guard !current.isEmpty else { return }
      if current.count > maxSamples {
        chunks.append(contentsOf: splitLongAudioBySilence(
          current,
          sampleRate: sr,
          maxChunkSec: maxChunkSec,
          searchWindowSec: searchWindowSec
        ))
      } else {
        chunks.append(current)
      }
      current = []
    }

    for seg in clamped {
      let safeStart = prevEnd >= 0 ? max(seg.start, prevEnd) : seg.start
      if safeStart >= seg.end { continue }
      let segLen = seg.end - safeStart
      let slice = Array(samples[safeStart..<seg.end])

      if segLen > maxSamples {
        flushCurrent()
        chunks.append(contentsOf: splitLongAudioBySilence(
          slice,
          sampleRate: sr,
          maxChunkSec: maxChunkSec,
          searchWindowSec: searchWindowSec
        ))
        prevEnd = seg.end
        continue
      }

      if current.isEmpty {
        current = slice
        prevEnd = seg.end
        continue
      }

      let gap = max(0, safeStart - prevEnd)
      let insertGap = min(gap, maxGapSamples)
      if current.count + insertGap + segLen <= maxSamples {
        if insertGap > 0 {
          current.append(contentsOf: repeatElement(Float(0), count: insertGap))
        }
        current.append(contentsOf: slice)
      } else {
        flushCurrent()
        current = slice
      }
      prevEnd = seg.end
    }
    flushCurrent()
    return chunks
  }

  private func segmentAudioWithVadIfAvailable(
    _ samples: [Float],
    sampleRate: Int,
    maxChunkSec: Int,
    searchWindowSec: Int
  ) -> [[Float]] {
    let sr = max(8000, sampleRate)
    if samples.count > max(5, maxChunkSec) * sr,
       let vad = Self.findInstalledVadModel(pluginsRoot: pluginsRoot())
    {
      let attrs = try? FileManager.default.attributesOfItem(atPath: vad.file.path)
      let modDate = attrs?[.modificationDate] as? Date
      let mtime: Double = modDate?.timeIntervalSince1970 ?? 0
      let rawResult: [[String: NSNumber]]? = samples.withUnsafeBufferPointer { ptr in
        guard let base = ptr.baseAddress else { return nil }
        return runner.detectSpeechSegments(
          base,
          count: samples.count,
          sampleRate: sr,
          vadModelPath: vad.file.path,
          vadType: vad.type,
          mtime: mtime,
          maxSpeechSec: Float(maxChunkSec)
        )
      }
      if let rawList = rawResult, !rawList.isEmpty {
        let ranges: [(start: Int, end: Int)] = rawList.compactMap { dict in
          guard let s = dict["start"]?.intValue, let len = dict["length"]?.intValue, len > 0 else {
            return nil
          }
          return (start: s, end: s + len)
        }
        let merged = Self.mergeVadSpeechSegments(
          samples: samples,
          rawSegments: ranges,
          sampleRate: sr,
          maxChunkSec: maxChunkSec,
          searchWindowSec: searchWindowSec
        )
        if !merged.isEmpty {
          return merged
        }
      }
    }
    return Self.splitLongAudioBySilence(
      samples,
      sampleRate: sr,
      maxChunkSec: maxChunkSec,
      searchWindowSec: searchWindowSec
    )
  }

  // MARK: - Text Sanitization & Punctuation Helpers

  private static func normalizeEngineType(_ engineType: String) -> String {
    switch engineType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "qwen3-asr": return "qwen3-asr"
    case "funasr-nano", "fun-asr-nano": return "funasr-nano"
    case "firered-ctc", "firered-asr2-ctc": return "firered-ctc"
    case "sensevoice": return "sensevoice"
    default: return "zipformer-ctc"
    }
  }

  private static func resolveFunAsrLanguage(_ raw: String?) -> String {
    let clean = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    switch clean {
    case "zh": return "中文"
    case "yue": return "粤语"
    case "en": return "英文"
    case "ja": return "日文"
    case "ko": return "韩文"
    default: return ""
    }
  }

  private static func normalizeSenseVoiceLanguage(_ raw: String?) -> String {
    let clean = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    switch clean {
    case "zh", "yue", "en", "ja", "ko": return clean
    default: return "auto"
    }
  }

  private static func resolveChunkWindowSec(_ engineType: String) -> (Int, Int) {
    switch engineType {
    case "qwen3-asr": return (20, 4)
    case "funasr-nano": return (20, 4)
    case "sensevoice": return (22, 5)
    case "firered-ctc": return (24, 5)
    case "zipformer-ctc": return (20, 4)
    default: return (24, 5)
    }
  }

  private static func resolveInferenceThreads(_ engineType: String) -> Int {
    let cores = ProcessInfo.processInfo.processorCount
    switch engineType {
    case "zipformer-ctc": return min(2, max(1, cores / 2))
    case "firered-ctc", "sensevoice": return min(4, max(2, cores / 2))
    default: return min(4, max(2, cores - 2))
    }
  }

  private static func regexReplace(_ text: String, pattern: String, with template: String, caseInsensitive: Bool = false) -> String {
    guard let rx = try? NSRegularExpression(pattern: pattern, options: caseInsensitive ? [.caseInsensitive] : []) else {
      return text
    }
    return rx.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
  }

  private static func sanitizeAsrChunkText(_ raw: String) -> String {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty { return "" }
    if let rx = try? NSRegularExpression(pattern: "<asr_text>", options: [.caseInsensitive]) {
      let matches = rx.matches(in: s, range: NSRange(s.startIndex..., in: s))
      if let last = matches.last, let r = Range(last.range, in: s) {
        s = String(s[r.upperBound...])
      }
    }
    s = regexReplace(s, pattern: "<\\|[^|>]*\\|>", with: " ")
    s = regexReplace(s, pattern: "\\s+", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty { return "" }
    if let hdrRx = try? NSRegularExpression(
      pattern: "^(?:language(?:\\s+(?:chinese|english|cantonese|japanese|korean|none))?\\s*)+$",
      options: [.caseInsensitive]
    ), hdrRx.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil {
      return ""
    }
    s = regexReplace(
      s,
      pattern: "^(?:language(?:\\s+(?:chinese|english|cantonese|japanese|korean|none))?\\s*)+(?=[\\u4e00-\\u9fff])",
      with: "",
      caseInsensitive: true
    )
    if let ctcRx = try? NSRegularExpression(
      pattern: "(?<=^|[\\s，。！？；：、])[\\u4e00-\\u9fff](?:\\s+[\\u4e00-\\u9fff]){2,}(?=$|[\\s，。！？；：、])"
    ) {
      let matches = ctcRx.matches(in: s, range: NSRange(s.startIndex..., in: s)).reversed()
      for m in matches {
        if let r = Range(m.range, in: s) {
          let collapsed = regexReplace(String(s[r]), pattern: "\\s+", with: "")
          s.replaceSubrange(r, with: collapsed)
        }
      }
    }
    s = regexReplace(s, pattern: "\\s+([，。！？；：、])", with: "$1")
    s = regexReplace(s, pattern: "([，。！？；：、])\\s+(?=[\\u4e00-\\u9fff])", with: "$1")
    s = regexReplace(s, pattern: "([，。；：、])\\1+", with: "$1")
    s = regexReplace(s, pattern: "(.{4,40}?)(?:\\s*\\1){2,}", with: "$1")
    return regexReplace(s, pattern: "\\s+", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func joinTranscriptChunks(_ chunks: [String]) -> String {
    var out = ""
    for raw in chunks {
      let part = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if part.isEmpty { continue }
      if !out.isEmpty, let prev = out.unicodeScalars.last, let next = part.unicodeScalars.first {
        let prevAsciiAlnum = prev.value < 128 && CharacterSet.alphanumerics.contains(prev)
        let nextAsciiAlnum = next.value < 128 && CharacterSet.alphanumerics.contains(next)
        if prevAsciiAlnum && nextAsciiAlnum {
          out.append(" ")
        }
      }
      out.append(part)
    }
    return out
  }

  private static func needsPunctuationRestoration(_ text: String) -> Bool {
    let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if clean.count < 6 { return false }
    guard let rx = try? NSRegularExpression(pattern: "[，。！？；：,!;?]|(?<!\\d)[.:]|[.:](?!\\d)") else {
      return false
    }
    let count = rx.numberOfMatches(in: clean, range: NSRange(clean.startIndex..., in: clean))
    if count == 0 { return true }
    return clean.count >= 25 && (clean.count / (count + 1)) >= 28
  }

  private static func splitTextForPunctuation(_ text: String, maxChars: Int = 180) -> [String] {
    let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty else { return [] }
    let safeMax = max(32, maxChars)
    let chars = Array(clean)
    if chars.count <= safeMax { return [clean] }
    let splitSet: Set<Character> = ["，", "。", "！", "？", "；", ",", ".", "!", "?"]
    var result: [String] = []
    var start = 0
    while start < chars.count {
      while start < chars.count && chars[start].isWhitespace { start += 1 }
      if start >= chars.count { break }
      if chars.count - start <= safeMax {
        let tail = String(chars[start..<chars.count]).trimmingCharacters(in: .whitespacesAndNewlines)
        if !tail.isEmpty { result.append(tail) }
        break
      }
      let endLimit = start + safeMax
      let searchFrom = max(start + 1, endLimit - 40)
      var splitAt = -1
      for idx in stride(from: endLimit - 1, through: searchFrom, by: -1) {
        if chars[idx].isWhitespace || splitSet.contains(chars[idx]) {
          splitAt = idx + 1
          break
        }
      }
      if splitAt <= start { splitAt = endLimit }
      let part = String(chars[start..<splitAt]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !part.isEmpty { result.append(part) }
      start = splitAt
    }
    return result
  }

  private func applyPunctuationIfAvailable(_ rawText: String, threads: Int) -> String {
    let clean = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard Self.needsPunctuationRestoration(clean) else { return clean }
    let punctDir = pluginsRoot().appendingPathComponent(Self.punctModelId, isDirectory: true)
    guard let modelFile = Self.findOnnxModel(dir: punctDir) else { return clean }
    let mtime = ((try? FileManager.default.attributesOfItem(atPath: modelFile.path)[.modificationDate] as? Date)?.timeIntervalSince1970) ?? 0
    let segments = Self.splitTextForPunctuation(clean, maxChars: 180)
    guard !segments.isEmpty else { return clean }
    var outParts: [String] = []
    for seg in segments {
      let punctuated = runner.addPunctuation(seg, modelFilePath: modelFile.path, mtime: mtime, numThreads: threads) ?? seg
      outParts.append(punctuated.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? seg : punctuated)
    }
    let joined = Self.joinTranscriptChunks(outParts)
    let sanitized = Self.sanitizeAsrChunkText(joined.isEmpty ? clean : joined)
    return sanitized.isEmpty ? clean : sanitized
  }

  // MARK: - React Methods: Local Transcribe & Cloud Audio Prepare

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
    let cleanId = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard Self.isValidModelId(cleanId) else {
      reject("ASR_INVALID_MODEL", "无效的模型标识", nil)
      return
    }
    guard YayaSherpaOnnxRunner.isRuntimeLinked() else {
      reject("ASR_NO_RUNTIME", "当前 iOS 安装包未内置离线语音推理引擎，请更新最新版安装包", nil)
      return
    }
    let modelDir = pluginsRoot().appendingPathComponent(cleanId, isDirectory: true)
    guard Self.isModelDirReady(dir: modelDir, modelId: cleanId) else {
      reject("ASR_PLUGIN_NOT_INSTALLED", "请先在「语音转文字设置」下载本地语音转文字插件包", nil)
      return
    }

    let hdrMap = (headers as? [String: String]) ?? [:]
    let hotwords = (options?["hotwords"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let wantEngine = Self.normalizeEngineType(engineType)
    let rawLanguage = options?["language"] as? String
    let language = wantEngine == "funasr-nano"
      ? Self.resolveFunAsrLanguage(rawLanguage)
      : Self.normalizeSenseVoiceLanguage(rawLanguage)
    let enablePunctuation = (options?["enablePunctuation"] as? Bool) ?? true
    let cleanUrl = audioUrl.trimmingCharacters(in: .whitespacesAndNewlines)

    asrQueue.async { [weak self] in
      guard let self else {
        reject("ASR_CANCELLED", "模块已销毁", nil)
        return
      }
      let startAt = Date().timeIntervalSince1970 * 1000.0
      var downloadedTemp: URL?
      defer {
        if let temp = downloadedTemp {
          try? FileManager.default.removeItem(at: temp)
        }
      }

      do {
        if cleanUrl.hasPrefix("http://") || cleanUrl.hasPrefix("https://") {
          self.emitTranscribeProgress(audioUrl: cleanUrl, phase: "downloading")
        }
        let (audioFile, downloaded) = try self.resolveAudioSourceSync(audioUrl: cleanUrl, headers: hdrMap)
        if downloaded { downloadedTemp = audioFile }

        self.emitTranscribeProgress(audioUrl: cleanUrl, phase: "decoding")
        let rawSamples = try self.decodeTo16kMonoFloat(audioFile)
        guard !rawSamples.isEmpty else {
          throw NSError(domain: "LocalAsr", code: -31, userInfo: [NSLocalizedDescriptionKey: "未检测到有效音频波形"])
        }
        let samples = Self.preprocessSpeechPcm(rawSamples, sampleRate: Self.targetSampleRate)

        let threads = Self.resolveInferenceThreads(wantEngine)
        var convPath: String?
        var encPath: String?
        var decPath: String?
        var encoderAdaptorPath: String?
        var llmPath: String?
        var embeddingPath: String?
        var tokDirPath: String?
        var modelPath: String?
        var tokensPath: String?

        if wantEngine == "qwen3-asr" {
          convPath = Self.findFileByPrefixAndSuffix(dir: modelDir, prefix: "conv_frontend", suffix: ".onnx")?.path
          encPath = Self.findFileByPrefixAndSuffix(dir: modelDir, prefix: "encoder", suffix: ".onnx")?.path
          decPath = Self.findFileByPrefixAndSuffix(dir: modelDir, prefix: "decoder", suffix: ".onnx")?.path
          tokDirPath = modelDir.appendingPathComponent("tokenizer", isDirectory: true).path
        } else if wantEngine == "funasr-nano" {
          encoderAdaptorPath = Self.findFileByPrefixAndSuffix(dir: modelDir, prefix: "encoder_adaptor", suffix: ".onnx")?.path
          llmPath = Self.findFileByPrefixAndSuffix(dir: modelDir, prefix: "llm", suffix: ".onnx")?.path
          embeddingPath = Self.findFileByPrefixAndSuffix(dir: modelDir, prefix: "embedding", suffix: ".onnx")?.path
          tokDirPath = modelDir.appendingPathComponent("tokenizer", isDirectory: true).path
        } else {
          modelPath = Self.findOnnxModel(dir: modelDir)?.path
          tokensPath = modelDir.appendingPathComponent("tokens.txt").path
        }

        self.runnerLock.lock()
        self.idleReleaseWorkItem?.cancel()
        self.idleReleaseWorkItem = nil
        defer {
          self.runnerLock.unlock()
          self.scheduleIdleRelease()
        }

        try self.runner.ensureRecognizer(
          forModelId: cleanId,
          engineType: wantEngine,
          modelDir: modelDir.path,
          convFrontend: convPath,
          encoder: encPath,
          decoder: decPath,
          encoderAdaptor: encoderAdaptorPath,
          llm: llmPath,
          embedding: embeddingPath,
          tokenizer: tokDirPath,
          modelFile: modelPath,
          tokensFile: tokensPath,
          hotwords: hotwords,
          language: language,
          numThreads: threads
        )

        let (maxChunkSec, searchWindowSec) = Self.resolveChunkWindowSec(wantEngine)
        let chunks = self.segmentAudioWithVadIfAvailable(
          samples,
          sampleRate: Self.targetSampleRate,
          maxChunkSec: maxChunkSec,
          searchWindowSec: searchWindowSec
        )
        let totalChunks = max(1, chunks.count)
        let skipExternalPunct = wantEngine == "qwen3-asr" || wantEngine == "funasr-nano"
        var decodedParts: [String] = []
        var segments: [[String: Any]] = []
        var offsetSamples: Int64 = 0

        for (idx, rawChunk) in chunks.enumerated() {
          let startSec = Double(offsetSamples) / Double(Self.targetSampleRate)
          let endSec = Double(offsetSamples + Int64(rawChunk.count)) / Double(Self.targetSampleRate)
          offsetSamples += Int64(rawChunk.count)

          self.emitTranscribeProgress(
            audioUrl: cleanUrl,
            phase: "transcribing",
            chunkIndex: idx + 1,
            totalChunks: totalChunks,
            partialText: Self.joinTranscriptChunks(decodedParts)
          )

          if chunks.count > 1 && Self.isDigitalSilence(rawChunk) {
            continue
          }

          let chunk: [Float]
          if wantEngine == "zipformer-ctc" {
            chunk = Self.padSilence(rawChunk, lead: 1600, tail: 6400)
          } else if wantEngine == "firered-ctc" || wantEngine == "sensevoice" {
            chunk = Self.padSilence(rawChunk, lead: 1600, tail: 3200)
          } else {
            chunk = rawChunk
          }

          let rawText: String = try chunk.withUnsafeBufferPointer { ptr in
            guard let base = ptr.baseAddress else { return "" }
            return try self.runner.decodeChunk(
              base,
              count: chunk.count,
              sampleRate: Self.targetSampleRate
            )
          }
          var part = Self.sanitizeAsrChunkText(rawText)
          if !part.isEmpty {
            if enablePunctuation && !skipExternalPunct {
              part = self.applyPunctuationIfAvailable(part, threads: threads)
            }
            decodedParts.append(part)
            segments.append([
              "startSec": startSec,
              "endSec": endSec,
              "text": part,
            ])
            self.emitTranscribeProgress(
              audioUrl: cleanUrl,
              phase: "transcribing",
              chunkIndex: idx + 1,
              totalChunks: totalChunks,
              partialText: Self.joinTranscriptChunks(decodedParts)
            )
          }
        }

        let combined = Self.joinTranscriptChunks(decodedParts)
        let finalText = (enablePunctuation && !skipExternalPunct && Self.needsPunctuationRestoration(combined))
          ? self.applyPunctuationIfAvailable(combined, threads: threads)
          : combined
        let elapsedMs = max(1, Int((Date().timeIntervalSince1970 * 1000.0) - startAt))

        resolve([
          "text": finalText,
          "modelId": cleanId,
          "elapsedMs": elapsedMs,
          "segments": segments,
        ])
      } catch {
        reject("ASR_LOCAL_FAILED", error.localizedDescription, error)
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
    let cleanUrl = audioUrl.trimmingCharacters(in: .whitespacesAndNewlines)

    cloudPrepQueue.async { [weak self] in
      guard let self else {
        reject("ASR_CANCELLED", "模块已销毁", nil)
        return
      }
      var downloadedTemp: URL?
      defer {
        if let temp = downloadedTemp {
          try? FileManager.default.removeItem(at: temp)
        }
      }
      do {
        let (audioFile, downloaded) = try self.resolveAudioSourceSync(audioUrl: cleanUrl, headers: hdrMap)
        if downloaded { downloadedTemp = audioFile }

        let rawSamples = try self.decodeTo16kMonoFloat(audioFile)
        guard !rawSamples.isEmpty else {
          throw NSError(domain: "LocalAsr", code: -31, userInfo: [NSLocalizedDescriptionKey: "未检测到有效音频内容"])
        }
        let samples = Self.preprocessSpeechPcm(rawSamples, sampleRate: Self.targetSampleRate)
        let wavData = Self.encodeFloatPcmToWavData(samples, sampleRate: Self.targetSampleRate)
        let wavURL = self.tmpRoot().appendingPathComponent("cloud_\(UUID().uuidString).wav")
        try wavData.write(to: wavURL, options: .atomic)

        resolve([
          "fileUri": wavURL.absoluteString,
          "filePath": wavURL.path,
          "mimeType": "audio/wav",
          "fileName": "voice.wav",
          "sizeBytes": Double(wavData.count),
        ])
      } catch {
        reject("ASR_PREPARE_CLOUD_FAILED", error.localizedDescription, error)
      }
    }
  }

  @objc(cleanupTempFile:resolver:rejecter:)
  func cleanupTempFile(
    _ filePath: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let raw = filePath.trimmingCharacters(in: .whitespacesAndNewlines)
    let path = raw.hasPrefix("file://") ? (URL(string: raw)?.path ?? raw) : raw
    let rootPath = tmpRoot().resolvingSymlinksInPath().path
    let targetPath = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
    if targetPath.hasPrefix(rootPath + "/") {
      try? FileManager.default.removeItem(atPath: targetPath)
    }
    resolve(true)
  }
}
