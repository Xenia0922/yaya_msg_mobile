import AVKit
import React
import UIKit

final class YayaAirPlayPickerContainerView: UIView {
  private let pickerView = AVRoutePickerView()

  @objc var tintColorHex: NSString = "" {
    didSet { applyColors() }
  }

  @objc var activeTintColorHex: NSString = "" {
    didSet { applyColors() }
  }

  @objc var prioritizesVideoDevices: Bool = false {
    didSet { pickerView.prioritizesVideoDevices = prioritizesVideoDevices }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    pickerView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    pickerView.frame = bounds
    pickerView.prioritizesVideoDevices = prioritizesVideoDevices
    addSubview(pickerView)
    applyColors()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    pickerView.frame = bounds
  }

  private func parseColor(_ raw: String) -> UIColor? {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty || s == "transparent" { return nil }
    if s.hasPrefix("#") {
      let hex = String(s.dropFirst())
      var val: UInt64 = 0
      guard Scanner(string: hex).scanHexInt64(&val) else { return nil }
      if hex.count == 6 {
        let r = CGFloat((val >> 16) & 0xff) / 255.0
        let g = CGFloat((val >> 8) & 0xff) / 255.0
        let b = CGFloat(val & 0xff) / 255.0
        return UIColor(red: r, green: g, blue: b, alpha: 1.0)
      } else if hex.count == 8 {
        let r = CGFloat((val >> 24) & 0xff) / 255.0
        let g = CGFloat((val >> 16) & 0xff) / 255.0
        let b = CGFloat((val >> 8) & 0xff) / 255.0
        let a = CGFloat(val & 0xff) / 255.0
        return UIColor(red: r, green: g, blue: b, alpha: a)
      }
    }
    if s.hasPrefix("rgba(") && s.hasSuffix(")") {
      let inner = s.dropFirst(5).dropLast(1)
      let parts = inner.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
      if parts.count == 4 {
        return UIColor(red: parts[0] / 255.0, green: parts[1] / 255.0, blue: parts[2] / 255.0, alpha: parts[3])
      }
    }
    return nil
  }

  private func applyColors() {
    if let tint = parseColor(tintColorHex as String) {
      pickerView.tintColor = tint
    }
    if let activeTint = parseColor(activeTintColorHex as String) {
      pickerView.activeTintColor = activeTint
    }
  }
}

@objc(YayaAirPlayPickerViewManager)
final class YayaAirPlayPickerViewManager: RCTViewManager {
  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return true
  }

  override func view() -> UIView! {
    return YayaAirPlayPickerContainerView()
  }
}
