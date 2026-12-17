import AVFoundation
import Foundation
import React

@objc(MediaProbe)
final class MediaProbeModule: NSObject {
  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc(getDurationSeconds:headers:resolver:rejecter:)
  func getDurationSeconds(
    _ urlString: String,
    headers: NSDictionary?,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let url = URL(string: urlString.trimmingCharacters(in: .whitespacesAndNewlines)) else {
      resolve(0)
      return
    }
    var options: [String: Any] = [:]
    if let headers = headers as? [String: String], !headers.isEmpty {
      options["AVURLAssetHTTPHeaderFieldsKey"] = headers
    }
    let asset = AVURLAsset(url: url, options: options)
    if #available(iOS 16.0, *) {
      Task {
        do {
          let duration = try await asset.load(.duration)
          let sec = CMTimeGetSeconds(duration)
          resolve(sec.isFinite && sec > 0 ? sec : 0)
        } catch {
          resolve(0)
        }
      }
    } else {
      asset.loadValuesAsynchronously(forKeys: ["duration"]) {
        var err: NSError?
        let status = asset.statusOfValue(forKey: "duration", error: &err)
        if status == .loaded {
          let sec = CMTimeGetSeconds(asset.duration)
          resolve(sec.isFinite && sec > 0 ? sec : 0)
        } else {
          resolve(0)
        }
      }
    }
  }
}
