import Foundation
import QuickLook
import React
import UIKit

private final class QuickLookPreviewHelper: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  let previewItem: NSURL
  private let onDismiss: () -> Void

  init(fileURL: URL, onDismiss: @escaping () -> Void) {
    self.previewItem = fileURL as NSURL
    self.onDismiss = onDismiss
    super.init()
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
    return 1
  }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    return previewItem
  }

  func previewControllerDidDismiss(_ controller: QLPreviewController) {
    onDismiss()
  }
}

@objc(PublicDownloads)
final class PublicDownloadsModule: NSObject {
  private var activePreviewHelpers: [ObjectIdentifier: QuickLookPreviewHelper] = [:]

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func resolvePath(_ raw: String) -> URL? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return nil }
    let resolved: URL
    if trimmed.hasPrefix("file://") {
      if let url = URL(string: trimmed), url.isFileURL {
        resolved = url
      } else {
        let rawPath = String(trimmed.dropFirst("file://".count))
        let decoded = rawPath.removingPercentEncoding ?? rawPath
        resolved = URL(fileURLWithPath: decoded)
      }
    } else {
      resolved = URL(fileURLWithPath: trimmed)
    }
    if !FileManager.default.fileExists(atPath: resolved.path) {
      let parent = resolved.deletingLastPathComponent()
      let grandParent = parent.deletingLastPathComponent()
      if parent.lastPathComponent == "Downloads" && grandParent.lastPathComponent == "Documents" {
        let fileName = resolved.lastPathComponent
        if !fileName.isEmpty && fileName != "/" && fileName != "." && fileName != ".." {
          let migrated = downloadsDirectory().appendingPathComponent(fileName)
          if FileManager.default.fileExists(atPath: migrated.path) {
            return migrated
          }
        }
      }
    }
    return resolved
  }

  private func downloadsDirectory() -> URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    let dir = docs.appendingPathComponent("Downloads", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  @objc(saveToDownloads:displayName:mimeType:resolver:rejecter:)
  func saveToDownloads(
    _ localUri: String,
    displayName: String,
    mimeType: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard let srcURL = self.resolvePath(localUri), FileManager.default.fileExists(atPath: srcURL.path) else {
        reject("E_NOT_FOUND", "本地文件不存在", nil)
        return
      }
      let safeName = displayName
        .trimmingCharacters(in: .whitespacesAndNewlines)
        .replacingOccurrences(of: #"[/\\:*?"<>|]"#, with: "_", options: .regularExpression)
      let finalName = safeName.isEmpty ? srcURL.lastPathComponent : safeName
      let destURL = self.downloadsDirectory().appendingPathComponent(finalName)
      do {
        if srcURL.standardizedFileURL != destURL.standardizedFileURL {
          try? FileManager.default.removeItem(at: destURL)
          try FileManager.default.copyItem(at: srcURL, to: destURL)
        }
        resolve(destURL.absoluteString)
      } catch {
        reject("E_IO", error.localizedDescription, error)
      }
    }
  }

  @objc(openPublicDownload:mimeType:resolver:rejecter:)
  func openPublicDownload(
    _ uri: String,
    mimeType: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let fileURL = resolvePath(uri)?.standardizedFileURL,
          FileManager.default.fileExists(atPath: fileURL.path) else {
      reject("E_NOT_FOUND", "文件不存在或已被移除", nil)
      return
    }
    DispatchQueue.main.async {
      let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      let keyWindow = scenes
        .flatMap(\.windows)
        .first(where: \.isKeyWindow)
        ?? scenes.first(where: { $0.activationState == .foregroundActive })?.windows.first
        ?? scenes.flatMap(\.windows).first
      guard let rootVC = keyWindow?.rootViewController else {
        reject("E_UI", "无法获取当前界面窗口", nil)
        return
      }
      var top = rootVC
      while let presented = top.presentedViewController { top = presented }

      if QLPreviewController.canPreview(fileURL as QLPreviewItem) {
        let preview = QLPreviewController()
        let key = ObjectIdentifier(preview)
        let helper = QuickLookPreviewHelper(fileURL: fileURL) { [weak self] in
          self?.activePreviewHelpers.removeValue(forKey: key)
        }
        self.activePreviewHelpers[key] = helper
        preview.dataSource = helper
        preview.delegate = helper
        top.present(preview, animated: true) {
          resolve(true)
        }
        return
      }

      let activity = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
      if let popover = activity.popoverPresentationController {
        popover.sourceView = top.view
        popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1)
      }
      top.present(activity, animated: true) {
        resolve(true)
      }
    }
  }

  @objc(deletePublicDownload:resolver:rejecter:)
  func deletePublicDownload(
    _ uri: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    if let url = resolvePath(uri) {
      try? FileManager.default.removeItem(at: url)
    }
    resolve(true)
  }
}
