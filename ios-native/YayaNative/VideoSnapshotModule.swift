import AVFoundation
import CommonCrypto
import CoreImage
import CoreVideo
import Foundation
import ImageIO
import Photos
import QuartzCore
import React
import UIKit

@objc(VideoSnapshot)
final class VideoSnapshotModule: NSObject {
  @objc var bridge: RCTBridge?
  private let ciContext = CIContext(options: nil)

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return true
  }

  private func sanitizeHint(_ hint: String) -> String {
    let trimmed = hint.trimmingCharacters(in: .whitespacesAndNewlines)
    let base = trimmed.isEmpty ? "yaya_shot" : trimmed
    let clean = base.replacingOccurrences(of: #"[^A-Za-z0-9._\-\u4e00-\u9fff]"#, with: "_", options: .regularExpression)
    let ts = Int(Date().timeIntervalSince1970 * 1000.0)
    return "\(clean)_\(ts).png"
  }

  private func renderView(_ view: UIView) -> UIImage? {
    let bounds = view.bounds
    guard bounds.width > 1, bounds.height > 1 else { return nil }
    let format = UIGraphicsImageRendererFormat()
    format.scale = UIScreen.main.scale
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(bounds: bounds, format: format)
    return renderer.image { ctx in
      if !view.drawHierarchy(in: bounds, afterScreenUpdates: false) {
        view.layer.render(in: ctx.cgContext)
      }
    }
  }

  private func persistImage(
    _ image: UIImage,
    filename: String,
    saveToGallery: Bool,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let pngData = image.pngData() else {
      reject("E_ENCODE", "PNG 编码失败", nil)
      return
    }
    let cachesDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let snapDir = cachesDir.appendingPathComponent("yaya_snapshots", isDirectory: true)
    try? FileManager.default.createDirectory(at: snapDir, withIntermediateDirectories: true)
    let fileURL = snapDir.appendingPathComponent(filename)
    do {
      try pngData.write(to: fileURL, options: .atomic)
      pruneCacheDirectory(snapDir, maxFiles: 12)
    } catch {
      reject("E_IO", error.localizedDescription, error)
      return
    }

    let width = Int(image.size.width * image.scale)
    let height = Int(image.size.height * image.scale)
    let result: [String: Any] = [
      "fileUri": fileURL.absoluteString,
      "contentUri": fileURL.absoluteString,
      "filename": filename,
      "width": width,
      "height": height,
    ]

    guard saveToGallery else {
      resolve(result)
      return
    }

    let saveAction = {
      PHPhotoLibrary.shared().performChanges({
        PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: fileURL)
      }) { success, error in
        if success {
          resolve(result)
        } else {
          reject("E_GALLERY", error?.localizedDescription ?? "保存到系统相册失败", error)
        }
      }
    }

    if #available(iOS 14.0, *) {
      PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
        if status == .authorized || status == .limited {
          saveAction()
        } else {
          reject("E_PERMISSION", "未获得系统相册写入权限", nil)
        }
      }
    } else {
      PHPhotoLibrary.requestAuthorization { status in
        if status == .authorized {
          saveAction()
        } else {
          reject("E_PERMISSION", "未获得系统相册写入权限", nil)
        }
      }
    }
  }

  private func findPlayerLayer(in layer: CALayer?) -> AVPlayerLayer? {
    guard let layer = layer else { return nil }
    if let playerLayer = layer as? AVPlayerLayer, playerLayer.player?.currentItem != nil {
      return playerLayer
    }
    if let sublayers = layer.sublayers {
      for sublayer in sublayers {
        if let found = findPlayerLayer(in: sublayer) {
          return found
        }
      }
    }
    return nil
  }

  private func findPlayerLayer(in view: UIView) -> AVPlayerLayer? {
    if let found = findPlayerLayer(in: view.layer) {
      return found
    }
    for subview in view.subviews {
      if let found = findPlayerLayer(in: subview) {
        return found
      }
    }
    return nil
  }

  private func imageFromPixelBuffer(_ pixelBuffer: CVPixelBuffer) -> UIImage? {
    let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
    guard let cgImage = ciContext.createCGImage(ciImage, from: ciImage.extent) else {
      return nil
    }
    return UIImage(cgImage: cgImage)
  }

  private func copyOutputPixelBuffer(
    _ output: AVPlayerItemVideoOutput,
    itemTime: CMTime
  ) -> CVPixelBuffer? {
    if itemTime.isValid, !itemTime.isIndefinite,
       let buffer = output.copyPixelBuffer(forItemTime: itemTime, itemTimeForDisplay: nil) {
      return buffer
    }
    let hostItemTime = output.itemTime(forHostTime: CACurrentMediaTime())
    if hostItemTime.isValid, !hostItemTime.isIndefinite,
       let buffer = output.copyPixelBuffer(forItemTime: hostItemTime, itemTimeForDisplay: nil) {
      return buffer
    }
    return nil
  }

  private func captureAVPlayerFrame(
    item: AVPlayerItem,
    fallbackView: UIView,
    filenameHint: String,
    saveToGallery: Bool,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    let output: AVPlayerItemVideoOutput
    let newlyAttached: Bool
    if let existing = item.outputs.compactMap({ $0 as? AVPlayerItemVideoOutput }).first {
      output = existing
      newlyAttached = false
    } else {
      let attrs: [String: Any] = [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
      ]
      output = AVPlayerItemVideoOutput(pixelBufferAttributes: attrs)
      item.add(output)
      newlyAttached = true
    }

    let itemCurrentTime = item.currentTime()
    let itemStatus = item.status
    let itemDuration = item.duration
    let itemAsset = item.asset
    let immediateBuffer = copyOutputPixelBuffer(output, itemTime: itemCurrentTime)
    let filename = sanitizeHint(filenameHint)

    DispatchQueue.global(qos: .userInitiated).async {
      if let buffer = immediateBuffer, let image = self.imageFromPixelBuffer(buffer) {
        self.persistImage(image, filename: filename, saveToGallery: saveToGallery, resolve: resolve, reject: reject)
        return
      }

      if newlyAttached || itemStatus == .readyToPlay {
        for _ in 0..<6 {
          Thread.sleep(forTimeInterval: 0.025)
          let liveTime = item.currentTime()
          let sampleTime = liveTime.isValid ? liveTime : itemCurrentTime
          if let buffer = self.copyOutputPixelBuffer(output, itemTime: sampleTime),
             let image = self.imageFromPixelBuffer(buffer) {
            self.persistImage(image, filename: filename, saveToGallery: saveToGallery, resolve: resolve, reject: reject)
            return
          }
        }
      }

      // Fallback path 1: finite VOD frame extraction via AVAssetImageGenerator
      if itemDuration.isNumeric && !itemDuration.isIndefinite {
        let generator = AVAssetImageGenerator(asset: itemAsset)
        generator.appliesPreferredTrackTransform = true
        generator.requestedTimeToleranceBefore = CMTime(seconds: 0.5, preferredTimescale: 600)
        generator.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)
        if let cgImage = try? generator.copyCGImage(at: itemCurrentTime, actualTime: nil) {
          let image = UIImage(cgImage: cgImage)
          self.persistImage(image, filename: filename, saveToGallery: saveToGallery, resolve: resolve, reject: reject)
          return
        }
      }

      // Fallback path 2: view hierarchy render
      DispatchQueue.main.async {
        guard let fallbackImage = self.renderView(fallbackView) else {
          reject("E_VIEW", "目标视图尚未就绪", nil)
          return
        }
        DispatchQueue.global(qos: .userInitiated).async {
          self.persistImage(fallbackImage, filename: filename, saveToGallery: saveToGallery, resolve: resolve, reject: reject)
        }
      }
    }
  }

  private func resolveTargetView(_ viewTag: NSNumber) -> UIView? {
    var targetView: UIView?
    let tagInt = viewTag.intValue
    if tagInt > 0, let uiManager = self.bridge?.uiManager {
      targetView = uiManager.view(forReactTag: viewTag)
    }
    if targetView == nil {
      targetView = UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .flatMap(\.windows)
        .first(where: \.isKeyWindow)
    }
    return targetView
  }

  private func captureByTag(
    _ viewTag: NSNumber,
    filenameHint: String,
    saveToGallery: Bool,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.main.async {
      guard let view = self.resolveTargetView(viewTag), let image = self.renderView(view) else {
        reject("E_VIEW", "目标视图尚未就绪", nil)
        return
      }
      let filename = self.sanitizeHint(filenameHint)
      DispatchQueue.global(qos: .userInitiated).async {
        self.persistImage(image, filename: filename, saveToGallery: saveToGallery, resolve: resolve, reject: reject)
      }
    }
  }

  @objc(captureVideoFrame:filenameHint:resolver:rejecter:)
  func captureVideoFrame(
    _ viewTag: NSNumber,
    filenameHint: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.main.async {
      guard let targetView = self.resolveTargetView(viewTag) else {
        reject("E_VIEW", "目标视图尚未就绪", nil)
        return
      }
      if let playerLayer = self.findPlayerLayer(in: targetView),
         let item = playerLayer.player?.currentItem {
        self.captureAVPlayerFrame(
          item: item,
          fallbackView: targetView,
          filenameHint: filenameHint,
          saveToGallery: true,
          resolve: resolve,
          reject: reject
        )
        return
      }
      guard let image = self.renderView(targetView) else {
        reject("E_VIEW", "目标视图尚未就绪", nil)
        return
      }
      let filename = self.sanitizeHint(filenameHint)
      DispatchQueue.global(qos: .userInitiated).async {
        self.persistImage(image, filename: filename, saveToGallery: true, resolve: resolve, reject: reject)
      }
    }
  }

  @objc(captureViewBitmap:filenameHint:saveToGallery:resolver:rejecter:)
  func captureViewBitmap(
    _ viewTag: NSNumber,
    filenameHint: String,
    saveToGallery: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    captureByTag(viewTag, filenameHint: filenameHint, saveToGallery: saveToGallery, resolve: resolve, reject: reject)
  }

  private func sha256Hex(_ input: String) -> String {
    let data = Data(input.utf8)
    var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    data.withUnsafeBytes {
      _ = CC_SHA256($0.baseAddress, CC_LONG(data.count), &hash)
    }
    return hash.map { String(format: "%02x", $0) }.joined()
  }

  private func readImageDimensions(at fileURL: URL) -> (width: Int, height: Int)? {
    guard let source = CGImageSourceCreateWithURL(fileURL as CFURL, nil),
          let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
          let height = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
          width > 0,
          height > 0 else {
      return nil
    }
    return (width, height)
  }

  private func pruneCacheDirectory(_ dir: URL, maxFiles: Int, extensionFilter: String? = nil) {
    let fm = FileManager.default
    let keys: [URLResourceKey] = [.isRegularFileKey, .contentModificationDateKey]
    guard let urls = try? fm.contentsOfDirectory(
      at: dir,
      includingPropertiesForKeys: keys,
      options: [.skipsHiddenFiles]
    ) else {
      return
    }
    let files = urls.filter { url in
      if let ext = extensionFilter, url.pathExtension.lowercased() != ext {
        return false
      }
      let values = try? url.resourceValues(forKeys: Set(keys))
      return values?.isRegularFile == true
    }
    guard files.count > maxFiles else { return }
    let sorted = files.sorted { a, b in
      let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
      let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
      return da > db
    }
    for url in sorted.dropFirst(maxFiles) {
      try? fm.removeItem(at: url)
    }
  }

  @objc(extractVideoThumbnail:resolver:rejecter:)
  func extractVideoThumbnail(
    _ videoUrl: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter _reject: @escaping RCTPromiseRejectBlock
  ) {
    let trimmed = videoUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let url = URL(string: trimmed) else {
      resolve(nil)
      return
    }
    DispatchQueue.global(qos: .utility).async {
      let fm = FileManager.default
      guard let baseDir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
              ?? fm.urls(for: .cachesDirectory, in: .userDomainMask).first else {
        resolve(nil)
        return
      }
      var thumbDir = baseDir.appendingPathComponent("yaya_video_thumbs", isDirectory: true)
      try? fm.createDirectory(at: thumbDir, withIntermediateDirectories: true)
      var rv = URLResourceValues()
      rv.isExcludedFromBackup = true
      try? thumbDir.setResourceValues(rv)
      let fileURL = thumbDir.appendingPathComponent("\(self.sha256Hex(trimmed)).jpg")
      if fm.fileExists(atPath: fileURL.path),
         let dims = self.readImageDimensions(at: fileURL) {
        try? fm.setAttributes([.modificationDate: Date()], ofItemAtPath: fileURL.path)
        resolve(["uri": fileURL.absoluteString, "width": dims.width, "height": dims.height])
        return
      }
      var headers: [String: String] = [
        "User-Agent": "PocketFans201807/7.1.45 (iPhone; iOS 17.5; Scale/3.00)",
      ]
      if let host = url.host?.lowercased(),
         host == "48.cn" || host.hasSuffix(".48.cn") || host == "snh48.com" || host.hasSuffix(".snh48.com") {
        headers["Referer"] = "https://h5.48.cn/"
      }
      let asset = AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": headers])
      let gen = AVAssetImageGenerator(asset: asset)
      gen.appliesPreferredTrackTransform = true
      gen.maximumSize = CGSize(width: 480, height: 480)
      gen.requestedTimeToleranceBefore = .positiveInfinity
      gen.requestedTimeToleranceAfter = .positiveInfinity
      do {
        let cgImage: CGImage
        if let zeroImg = try? gen.copyCGImage(at: .zero, actualTime: nil) {
          cgImage = zeroImg
        } else {
          cgImage = try gen.copyCGImage(at: CMTime(seconds: 0.1, preferredTimescale: 600), actualTime: nil)
        }
        let uiImage = UIImage(cgImage: cgImage)
        guard let jpegData = uiImage.jpegData(compressionQuality: 0.82) else {
          resolve(nil)
          return
        }
        try jpegData.write(to: fileURL, options: .atomic)
        self.pruneCacheDirectory(thumbDir, maxFiles: 200, extensionFilter: "jpg")
        resolve([
          "uri": fileURL.absoluteString,
          "width": cgImage.width,
          "height": cgImage.height,
        ])
      } catch {
        resolve(nil)
      }
    }
  }
}
