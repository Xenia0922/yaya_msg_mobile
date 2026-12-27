import AVFoundation
import MediaPlayer
import React
import UIKit

@objc(YayaPlayerControl)
final class YayaPlayerControl: NSObject {
  private var volumeView: MPVolumeView?

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  private func keyWindow() -> UIWindow? {
    return UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
  }

  private func ensureVolumeView() -> MPVolumeView {
    if let existing = volumeView {
      if existing.superview == nil, let win = keyWindow() {
        win.addSubview(existing)
      }
      return existing
    }
    let view = MPVolumeView(frame: CGRect(x: -1000, y: -1000, width: 1, height: 1))
    view.showsRouteButton = false
    view.clipsToBounds = true
    view.alpha = 0.01
    if let win = keyWindow() {
      win.addSubview(view)
    }
    volumeView = view
    return view
  }

  @objc(getBrightness:rejecter:)
  func getBrightness(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.main.async {
      resolve(Double(UIScreen.main.brightness))
    }
  }

  @objc(setBrightness:)
  func setBrightness(_ value: Double) {
    DispatchQueue.main.async {
      UIScreen.main.brightness = CGFloat(min(max(value, 0.0), 1.0))
    }
  }

  @objc(getSystemVolume:rejecter:)
  func getSystemVolume(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(Double(AVAudioSession.sharedInstance().outputVolume))
  }

  @objc(setSystemVolume:)
  func setSystemVolume(_ value: Double) {
    let clamped = Float(min(max(value, 0.0), 1.0))
    DispatchQueue.main.async {
      let vv = self.ensureVolumeView()
      vv.layoutIfNeeded()
      if let slider = vv.subviews.first(where: { $0 is UISlider }) as? UISlider {
        slider.value = clamped
        slider.sendActions(for: .touchUpInside)
      } else {
        DispatchQueue.main.async {
          vv.layoutIfNeeded()
          if let slider = vv.subviews.first(where: { $0 is UISlider }) as? UISlider {
            slider.value = clamped
            slider.sendActions(for: .touchUpInside)
          }
        }
      }
    }
  }

  @objc(setKeepScreenAwake:)
  func setKeepScreenAwake(_ enabled: Bool) {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = enabled
    }
  }
}
