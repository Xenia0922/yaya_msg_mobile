import React
import SafariServices
import UIKit

@objc(YayaSafari)
final class YayaSafariModule: NSObject {
  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func parseHexColor(_ raw: String) -> UIColor? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let hex = trimmed.hasPrefix("#") ? String(trimmed.dropFirst()) : trimmed
    guard hex.count == 6, hex.allSatisfy(\.isHexDigit) else { return nil }
    var value: UInt64 = 0
    guard Scanner(string: hex).scanHexInt64(&value) else { return nil }
    let r = CGFloat((value >> 16) & 0xff) / 255.0
    let g = CGFloat((value >> 8) & 0xff) / 255.0
    let b = CGFloat(value & 0xff) / 255.0
    return UIColor(red: r, green: g, blue: b, alpha: 1.0)
  }

  private func topMostViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let keyWindow = scenes
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
      ?? scenes.first(where: { $0.activationState == .foregroundActive })?.windows.first
      ?? scenes.flatMap(\.windows).first
    guard var top = keyWindow?.rootViewController else { return nil }
    while let presented = top.presentedViewController {
      top = presented
    }
    return top
  }

  @objc(openUrl:tintColorHex:resolver:rejecter:)
  func openUrl(
    _ urlString: String,
    tintColorHex: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let url = URL(string: trimmed),
          let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https",
          url.host != nil else {
      reject("E_INVALID_URL", "无效的网页地址", nil)
      return
    }

    DispatchQueue.main.async {
      guard let topVC = self.topMostViewController() else {
        reject("E_NO_VC", "无法获取当前界面窗口", nil)
        return
      }
      let safariVC = SFSafariViewController(url: url)
      if let tint = self.parseHexColor(tintColorHex) {
        safariVC.preferredControlTintColor = tint
      }
      safariVC.dismissButtonStyle = .close
      topVC.present(safariVC, animated: true) {
        resolve(true)
      }
    }
  }
}
