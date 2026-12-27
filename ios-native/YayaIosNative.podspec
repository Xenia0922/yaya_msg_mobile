require "json"

package = JSON.parse(File.read(File.join(__dir__, "..", "package.json")))

Pod::Spec.new do |s|
  s.name         = "YayaIosNative"
  s.version      = package["version"]
  s.summary      = "Native iOS modules for Yaya Msg Mobile (Keychain Vault, NIM QChat/Chatroom, AVPlayer Radio, Media Tools, Calendar & Reminders)"
  s.homepage     = "https://github.com/Xenia0922/yaya_msg_mobile"
  s.license      = "GPL-3.0"
  s.author       = "Xenia"
  s.platforms    = { :ios => "15.1" }
  s.source       = { :path => "." }
  s.source_files = "YayaNative/**/*.{h,m,mm,swift}"
  s.vendored_frameworks = "Frameworks/SherpaOnnxC.xcframework"

  s.dependency "React-Core"
  s.dependency "libpag"
  s.dependency "ZegoExpressEngine", "~> 3.25.0"

  s.frameworks   = [
    "Foundation",
    "UIKit",
    "Security",
    "CryptoKit",
    "EventKit",
    "UserNotifications",
    "AudioToolbox",
    "AVFoundation",
    "AVKit",
    "CoreImage",
    "CoreVideo",
    "ImageIO",
    "MediaPlayer",
    "Network",
    "Photos",
    "QuartzCore",
    "QuickLook",
    "SafariServices",
    "Speech"
  ]
  s.libraries    = ["z"]
  s.swift_version = "5.0"
  s.pod_target_xcconfig = {
    "DEFINES_MODULE" => "YES",
    "SWIFT_COMPILATION_MODE" => "wholemodule"
  }
end
