import Foundation
import React
import UIKit

final class YayaLiquidGlassContainerView: UIView {
  private let effectView: UIVisualEffectView

  @objc var cornerRadius: CGFloat = 16 {
    didSet { applyCorner() }
  }

  @objc var glassStyle: NSString = "regular" {
    didSet { applyEffect() }
  }

  @objc var interactive: Bool = false {
    didSet { applyEffect() }
  }

  @objc var isDark: Bool = false {
    didSet { applyEffect() }
  }

  @objc var tintColorHex: NSString = "" {
    didSet { applyEffect() }
  }

  override init(frame: CGRect) {
    self.effectView = UIVisualEffectView(effect: nil)
    super.init(frame: frame)
    backgroundColor = .clear
    isUserInteractionEnabled = false
    effectView.isUserInteractionEnabled = false
    effectView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    effectView.frame = bounds
    effectView.clipsToBounds = true
    effectView.layer.cornerCurve = .continuous
    addSubview(effectView)
    clipsToBounds = true
    layer.cornerCurve = .continuous
    applyCorner()
    applyEffect()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    effectView.frame = bounds
    applyCorner()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      effectView.frame = bounds
      applyCorner()
      applyEffect()
    }
  }

  private func applyCorner() {
    let maxR = min(bounds.width, bounds.height) * 0.5
    let clamped = (maxR > 0) ? min(cornerRadius, maxR) : cornerRadius
    let r = max(0, clamped)
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      layer.cornerRadius = 0
      effectView.layer.cornerRadius = 0
      clipsToBounds = false
      effectView.clipsToBounds = false
      effectView.cornerConfiguration = (maxR > 0 && cornerRadius >= maxR - 0.5)
        ? .capsule()
        : .corners(radius: .fixed(r))
      return
    }
    #endif
    layer.cornerRadius = r
    layer.cornerCurve = .continuous
    clipsToBounds = true
    effectView.clipsToBounds = true
    effectView.layer.cornerRadius = r
    effectView.layer.cornerCurve = .continuous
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

  private func applyEffect() {
    let tint = parseColor(tintColorHex as String)
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      let style: UIGlassEffect.Style = (glassStyle as String) == "clear" ? .clear : .regular
      let glass = UIGlassEffect(style: style)
      glass.isInteractive = interactive
      if let tint {
        var alpha: CGFloat = 0
        tint.getRed(nil, green: nil, blue: nil, alpha: &alpha)
        // High-opacity frosted tints mask iOS 26/27 optical Liquid Glass refraction; only apply subtle tints.
        if alpha > 0 && alpha <= 0.45 {
          glass.tintColor = tint
        }
      }
      effectView.overrideUserInterfaceStyle = isDark ? .dark : .light
      effectView.effect = glass
      effectView.contentView.backgroundColor = .clear
      return
    }
    #endif
    let blurStyle: UIBlurEffect.Style = isDark ? .systemChromeMaterialDark : .systemChromeMaterialLight
    effectView.overrideUserInterfaceStyle = isDark ? .dark : .light
    effectView.effect = UIBlurEffect(style: blurStyle)
    effectView.contentView.backgroundColor = tint ?? .clear
  }
}

@objc(YayaLiquidGlassViewManager)
final class YayaLiquidGlassViewManager: RCTViewManager {
  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return true
  }

  override func view() -> UIView! {
    return YayaLiquidGlassContainerView()
  }

  override func constantsToExport() -> [AnyHashable: Any]! {
    var official = false
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      official = true
    }
    #endif
    return ["supportsOfficialLiquidGlass": official]
  }
}
