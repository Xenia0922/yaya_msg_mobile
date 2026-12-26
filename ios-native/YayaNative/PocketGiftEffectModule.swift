import CryptoKit
import Foundation
import React
import UIKit
import libpag
import zlib

@objc(PocketGiftEffect)
final class PocketGiftEffectModule: NSObject, PAGViewListener {
  private static let host = "https://source.48.cn"
  private static let ua = "PocketFans201807/7.0.41 (iPhone; iOS 18.0; Scale/3.00)"
  private static let maxQueue = 12
  private static let maxUncompressedBytes = 20 * 1024 * 1024
  private static let bottomInsetPt: CGFloat = 120

  private struct EffectItem {
    let key: String
    let zipUrl: String
    let zipMd5: String
  }

  private let lock = NSLock()
  private let ioQueue = DispatchQueue(label: "com.yk1z.yayamsg.gift.pag.io", qos: .utility)
  private var queue: [EffectItem] = []
  private var recentKeys: [String: TimeInterval] = [:]
  private var playing = false
  private var generation: Int64 = 0
  private var activeStop: (() -> Void)?

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc(playEffect:resolver:rejecter:)
  func playEffect(
    _ options: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let zipPath = ((options["zipPath"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let zipMd5 = ((options["zipMd5"] as? String) ?? "").lowercased()
    guard !zipPath.isEmpty else {
      resolve(false)
      return
    }
    let url = zipPath.hasPrefix("http") ? zipPath : (Self.host + zipPath)
    let key = zipMd5.isEmpty ? sha256Hex(Data(zipPath.utf8)) : zipMd5

    lock.lock()
    let now = Date().timeIntervalSince1970
    if let prev = recentKeys[key], now - prev < 30.0 {
      lock.unlock()
      resolve(false)
      return
    }
    recentKeys[key] = now
    if recentKeys.count > 64 {
      let cutoff = now - 30.0
      recentKeys = recentKeys.filter { $0.value >= cutoff }
    }
    if queue.count >= Self.maxQueue {
      lock.unlock()
      resolve(false)
      return
    }
    queue.append(EffectItem(key: key, zipUrl: url, zipMd5: zipMd5))
    lock.unlock()

    drain()
    resolve(true)
  }

  @objc(clearQueue:rejecter:)
  func clearQueue(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    lock.lock()
    queue.removeAll()
    generation += 1
    let stop = activeStop
    lock.unlock()
    if let stop {
      DispatchQueue.main.async(execute: stop)
    }
    resolve(true)
  }

  private func drain() {
    lock.lock()
    if playing || queue.isEmpty {
      lock.unlock()
      return
    }
    playing = true
    let item = queue.removeFirst()
    let gen = generation
    lock.unlock()

    ioQueue.async { [weak self] in
      guard let self else { return }
      let file = self.prepare(item)
      guard let file, FileManager.default.fileExists(atPath: file.path) else {
        self.finish()
        return
      }
      DispatchQueue.main.async {
        self.lock.lock()
        let stale = (self.generation != gen)
        self.lock.unlock()
        if stale {
          self.finish()
        } else {
          self.playOnWindow(file: file, playGeneration: gen)
        }
      }
    }
  }

  private func playOnWindow(file: URL, playGeneration: Int64) {
    guard let window = UIApplication.shared.connectedScenes
      .compactMap({ $0 as? UIWindowScene })
      .flatMap(\.windows)
      .first(where: \.isKeyWindow),
      let pagFile = PAGFile.load(file.path) else {
      finish()
      return
    }

    let bounds = window.bounds
    let frame = CGRect(x: 0, y: 0, width: bounds.width, height: max(120, bounds.height - Self.bottomInsetPt))
    let pagView = PAGView(frame: frame)
    pagView.backgroundColor = .clear
    pagView.isUserInteractionEnabled = false
    pagView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    pagView.setComposition(pagFile)
    pagView.setRepeatCount(1)
    window.addSubview(pagView)

    var stopped = false
    let stop: () -> Void = { [weak self, weak pagView] in
      if stopped { return }
      stopped = true
      guard let self else { return }
      self.lock.lock()
      self.activeStop = nil
      self.lock.unlock()
      pagView?.remove(self)
      pagView?.stop()
      pagView?.removeFromSuperview()
      self.finish()
    }

    lock.lock()
    activeStop = stop
    let stale = (generation != playGeneration)
    lock.unlock()
    if stale {
      stop()
      return
    }

    pagView.add(self)
    pagView.play()
    DispatchQueue.main.asyncAfter(deadline: .now() + 15.0) {
      if !stopped { stop() }
    }
  }

  func onAnimationEnd(_ pagView: PAGView!) {
    lock.lock()
    let stop = activeStop
    lock.unlock()
    if let stop {
      DispatchQueue.main.async(execute: stop)
    }
  }

  private func finish() {
    lock.lock()
    playing = false
    lock.unlock()
    drain()
  }

  private func prepare(_ item: EffectItem) -> URL? {
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let dir = caches.appendingPathComponent("pag_effects", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let cached = dir.appendingPathComponent("\(item.key).pag")
    if let attrs = try? FileManager.default.attributesOfItem(atPath: cached.path),
       let sz = (attrs[.size] as? NSNumber)?.intValue, sz > 1024 {
      return cached
    }
    guard let zipBytes = downloadSync(item.zipUrl) else { return nil }
    if !item.zipMd5.isEmpty && md5Hex(zipBytes) != item.zipMd5 { return nil }
    guard let pagBytes = unzipFirstPag(zipBytes), pagBytes.count > 1024 else { return nil }
    do {
      try pagBytes.write(to: cached, options: .atomic)
      return cached
    } catch {
      return nil
    }
  }

  private func downloadSync(_ urlString: String) -> Data? {
    guard let url = URL(string: urlString) else { return nil }
    var req = URLRequest(url: url, timeoutInterval: 25)
    req.setValue(Self.ua, forHTTPHeaderField: "User-Agent")
    let sem = DispatchSemaphore(value: 0)
    var out: Data?
    URLSession.shared.dataTask(with: req) { data, resp, _ in
      if let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) {
        out = data
      }
      sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + 26)
    return out
  }

  private func sha256Hex(_ data: Data) -> String {
    return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  private func md5Hex(_ data: Data) -> String {
    return Insecure.MD5.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  /// Minimal ZIP central-directory extractor for the first `.pag` entry (supports Store=0 and Deflate=8).
  private func unzipFirstPag(_ zip: Data) -> Data? {
    let bytes = [UInt8](zip)
    let count = bytes.count
    guard count >= 22 else { return nil }

    func u16(_ i: Int) -> Int { Int(bytes[i]) | (Int(bytes[i + 1]) << 8) }
    func u32(_ i: Int) -> Int { Int(bytes[i]) | (Int(bytes[i + 1]) << 8) | (Int(bytes[i + 2]) << 16) | (Int(bytes[i + 3]) << 24) }

    // Find End of Central Directory (0x06054b50)
    var eocd = -1
    let minPos = max(0, count - 65557)
    var pos = count - 22
    while pos >= minPos {
      if bytes[pos] == 0x50 && bytes[pos + 1] == 0x4B && bytes[pos + 2] == 0x05 && bytes[pos + 3] == 0x06 {
        eocd = pos
        break
      }
      pos -= 1
    }
    guard eocd >= 0 else { return nil }
    let cdOffset = u32(eocd + 16)
    let cdEntries = u16(eocd + 10)
    var cursor = cdOffset

    for _ in 0 ..< cdEntries {
      guard cursor + 46 <= count,
            bytes[cursor] == 0x50 && bytes[cursor + 1] == 0x4B && bytes[cursor + 2] == 0x01 && bytes[cursor + 3] == 0x02 else {
        break
      }
      let method = u16(cursor + 10)
      let compSize = u32(cursor + 20)
      let uncompSize = u32(cursor + 24)
      let nameLen = u16(cursor + 28)
      let extraLen = u16(cursor + 30)
      let commentLen = u16(cursor + 32)
      let localOffset = u32(cursor + 42)
      guard cursor + 46 + nameLen <= count else { break }
      let name = String(bytes: bytes[(cursor + 46) ..< (cursor + 46 + nameLen)], encoding: .utf8) ?? ""
      cursor += 46 + nameLen + extraLen + commentLen

      guard name.lowercased().hasSuffix(".pag"),
            localOffset + 30 <= count,
            bytes[localOffset] == 0x50 && bytes[localOffset + 1] == 0x4B && bytes[localOffset + 2] == 0x03 && bytes[localOffset + 3] == 0x04 else {
        continue
      }
      let lNameLen = u16(localOffset + 26)
      let lExtraLen = u16(localOffset + 28)
      let dataStart = localOffset + 30 + lNameLen + lExtraLen
      guard dataStart + compSize <= count,
            compSize <= Self.maxUncompressedBytes,
            uncompSize <= Self.maxUncompressedBytes else { continue }
      let slice = zip.subdata(in: dataStart ..< (dataStart + compSize))
      if method == 0 {
        return slice
      } else if method == 8 {
        return inflateRawDeflate(slice, expectedSize: uncompSize)
      }
    }
    return nil
  }

  private func inflateRawDeflate(_ data: Data, expectedSize: Int) -> Data? {
    var stream = z_stream()
    let initStatus = inflateInit2_(&stream, -MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
    guard initStatus == Z_OK else { return nil }
    defer { inflateEnd(&stream) }

    let maxBytes = Self.maxUncompressedBytes
    var out = Data()
    out.reserveCapacity(min(max(expectedSize, 4096), maxBytes))
    var chunk = [UInt8](repeating: 0, count: 4096)
    let ok: Bool = data.withUnsafeBytes { rawBuf in
      guard let base = rawBuf.bindMemory(to: Bytef.self).baseAddress else { return false }
      stream.next_in = UnsafeMutablePointer(mutating: base)
      stream.avail_in = uInt(data.count)
      while true {
        var streamStatus: Int32 = Z_OK
        let produced: Int = chunk.withUnsafeMutableBytes { outBuf in
          stream.next_out = outBuf.bindMemory(to: Bytef.self).baseAddress
          stream.avail_out = uInt(4096)
          let st = zlib.inflate(&stream, Z_NO_FLUSH)
          streamStatus = st
          let n = 4096 - Int(stream.avail_out)
          return (st == Z_OK || st == Z_STREAM_END) ? n : -1
        }
        if produced < 0 { return false }
        if produced > 0 {
          if out.count + produced > maxBytes { return false }
          out.append(chunk, count: produced)
        }
        if streamStatus == Z_STREAM_END { break }
        if stream.avail_in == 0 && produced == 0 { return false }
      }
      return true
    }
    return ok ? out : nil
  }
}
