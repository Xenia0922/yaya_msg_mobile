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
}
