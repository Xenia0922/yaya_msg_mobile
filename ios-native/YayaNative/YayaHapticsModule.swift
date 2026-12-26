import Network
import React
import UIKit

@objc(YayaHaptics)
final class YayaHapticsModule: NSObject {
  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc(impact:)
  func impact(_ style: String) {
    let normalized = style.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let feedbackStyle: UIImpactFeedbackGenerator.FeedbackStyle
    switch normalized {
    case "medium":
      feedbackStyle = .medium
    case "heavy":
      feedbackStyle = .heavy
    case "rigid":
      feedbackStyle = .rigid
    case "soft":
      feedbackStyle = .soft
    default:
      feedbackStyle = .light
    }
    DispatchQueue.main.async {
      let gen = UIImpactFeedbackGenerator(style: feedbackStyle)
      gen.prepare()
      gen.impactOccurred()
    }
  }

  @objc(selection)
  func selection() {
    DispatchQueue.main.async {
      let gen = UISelectionFeedbackGenerator()
      gen.prepare()
      gen.selectionChanged()
    }
  }

  @objc(notification:)
  func notification(_ kind: String) {
    let normalized = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let feedbackType: UINotificationFeedbackGenerator.FeedbackType
    switch normalized {
    case "warning":
      feedbackType = .warning
    case "error":
      feedbackType = .error
    default:
      feedbackType = .success
    }
    DispatchQueue.main.async {
      let gen = UINotificationFeedbackGenerator()
      gen.prepare()
      gen.notificationOccurred(feedbackType)
    }
  }

  private static func machineIdentifier() -> String {
    var systemInfo = utsname()
    uname(&systemInfo)
    return withUnsafePointer(to: &systemInfo.machine) {
      $0.withMemoryRebound(to: CChar.self, capacity: 1) { ptr in
        String(validatingUTF8: ptr) ?? UIDevice.current.model
      }
    }
  }

  @objc(getRuntimeEnv:rejecter:)
  func getRuntimeEnv(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let osVer = UIDevice.current.systemVersion
    let model = Self.machineIdentifier()
    let monitor = NWPathMonitor()
    let queue = DispatchQueue(label: "com.yk1z.yayamsg.netenv")
    var settled = false
    let finish: (String) -> Void = { net in
      if settled { return }
      settled = true
      monitor.cancel()
      resolve(["os": osVer, "model": model, "net": net])
    }
    monitor.pathUpdateHandler = { path in
      let net: String
      if path.usesInterfaceType(.wifi) {
        net = "wifi"
      } else if path.usesInterfaceType(.cellular) {
        net = "cellular"
      } else if path.usesInterfaceType(.wiredEthernet) {
        net = "ethernet"
      } else if path.usesInterfaceType(.other) {
        net = "vpn"
      } else {
        net = "other"
      }
      finish(net)
    }
    monitor.start(queue: queue)
    queue.asyncAfter(deadline: .now() + 0.18) {
      finish("other")
    }
  }
}
