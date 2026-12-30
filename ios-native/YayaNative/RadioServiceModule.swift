import AVFoundation
import Foundation
import MediaPlayer
import React
import UIKit

@objc(RadioServiceModule)
final class RadioServiceModule: RCTEventEmitter {
  private let listenersLock = NSLock()
  private var hasListeners = false
  private var commandsRegistered = false
  private var observersRegistered = false
  private var isSessionActive = false
  private var isInterrupted = false
  private var nowPlayingInfo: [String: Any] = [:]
  private var lastCoverUrl: String = ""
  private var currentRate: Double = 1.0
  private var currentIsLive: Bool = false
  private var currentFavoriteState: Bool = false
  private var lastIsPlaying: Bool = false
  private var lastDuration: Double = 0
  private var artworkTask: URLSessionDataTask?
  private let artworkCache: NSCache<NSString, MPMediaItemArtwork> = {
    let cache = NSCache<NSString, MPMediaItemArtwork>()
    cache.countLimit = 30
    return cache
  }()
  private var commandTargets: [(MPRemoteCommand, Any)] = []
  private var notificationObservers: [NSObjectProtocol] = []

  deinit {
    artworkTask?.cancel()
    artworkTask = nil
    for (cmd, token) in commandTargets {
      cmd.removeTarget(token)
    }
    commandTargets.removeAll()
    for observer in notificationObservers {
      NotificationCenter.default.removeObserver(observer)
    }
    notificationObservers.removeAll()
  }

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return true
  }

  override func supportedEvents() -> [String] {
    return ["RadioControlRequested", "RadioStopRequested"]
  }

  override func startObserving() {
    listenersLock.lock()
    hasListeners = true
    listenersLock.unlock()
  }

  override func stopObserving() {
    listenersLock.lock()
    hasListeners = false
    listenersLock.unlock()
  }

  private func emitControl(_ action: String, value: Double = 0) {
    listenersLock.lock()
    let listening = hasListeners
    listenersLock.unlock()
    guard listening else { return }
    sendEvent(withName: "RadioControlRequested", body: ["action": action, "value": value])
  }

  private func activateAudioSessionIfNeeded(_ session: AVAudioSession) {
    guard !isInterrupted else { return }
    if !isSessionActive || session.category != .playback || session.mode != .default {
      do {
        try session.setCategory(.playback, mode: .default, options: [])
        try session.setActive(true)
        isSessionActive = true
      } catch {
        isSessionActive = false
      }
    }
  }

  private func ensureAudioSessionAndCommands(shouldActivate: Bool) {
    let session = AVAudioSession.sharedInstance()
    if shouldActivate {
      activateAudioSessionIfNeeded(session)
    }

    if !observersRegistered {
      observersRegistered = true
      let nc = NotificationCenter.default

      let intObs = nc.addObserver(
        forName: AVAudioSession.interruptionNotification,
        object: session,
        queue: .main
      ) { [weak self] note in
        guard let self else { return }
        let typeVal = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        let intType = typeVal.flatMap { AVAudioSession.InterruptionType(rawValue: $0) }
        if intType == .began {
          self.isInterrupted = true
          self.isSessionActive = false
          self.emitControl("pause")
        } else if intType == .ended {
          self.isInterrupted = false
          let optVal = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
          let options = AVAudioSession.InterruptionOptions(rawValue: optVal)
          if options.contains(.shouldResume) && !self.nowPlayingInfo.isEmpty && self.lastIsPlaying {
            self.emitControl("play")
          }
        }
      }
      notificationObservers.append(intObs)

      let routeObs = nc.addObserver(
        forName: AVAudioSession.routeChangeNotification,
        object: session,
        queue: .main
      ) { [weak self] note in
        guard let self else { return }
        let reasonVal = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        let reason = reasonVal.flatMap { AVAudioSession.RouteChangeReason(rawValue: $0) }
        if reason == .oldDeviceUnavailable {
          self.emitControl("pause")
        }
      }
      notificationObservers.append(routeObs)

      let resetObs = nc.addObserver(
        forName: AVAudioSession.mediaServicesWereResetNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        guard let self else { return }
        self.isSessionActive = false
        self.isInterrupted = false
        self.commandsRegistered = false
        for (cmd, token) in self.commandTargets {
          cmd.removeTarget(token)
        }
        self.commandTargets.removeAll()
        if !self.nowPlayingInfo.isEmpty {
          self.ensureAudioSessionAndCommands(shouldActivate: self.lastIsPlaying)
          MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowPlayingInfo
        }
      }
      notificationObservers.append(resetObs)
    }

    guard !commandsRegistered else { return }
    commandsRegistered = true

    let center = MPRemoteCommandCenter.shared()
    center.playCommand.isEnabled = true
    commandTargets.append((
      center.playCommand,
      center.playCommand.addTarget { [weak self] _ in
        self?.emitControl("play")
        return .success
      }
    ))
    center.pauseCommand.isEnabled = true
    commandTargets.append((
      center.pauseCommand,
      center.pauseCommand.addTarget { [weak self] _ in
        self?.emitControl("pause")
        return .success
      }
    ))
    center.togglePlayPauseCommand.isEnabled = true
    commandTargets.append((
      center.togglePlayPauseCommand,
      center.togglePlayPauseCommand.addTarget { [weak self] _ in
        self?.emitControl("play_pause")
        return .success
      }
    ))
    center.nextTrackCommand.isEnabled = true
    commandTargets.append((
      center.nextTrackCommand,
      center.nextTrackCommand.addTarget { [weak self] _ in
        self?.emitControl("next")
        return .success
      }
    ))
    center.previousTrackCommand.isEnabled = true
    commandTargets.append((
      center.previousTrackCommand,
      center.previousTrackCommand.addTarget { [weak self] _ in
        self?.emitControl("prev")
        return .success
      }
    ))
    center.changePlaybackPositionCommand.isEnabled = true
    commandTargets.append((
      center.changePlaybackPositionCommand,
      center.changePlaybackPositionCommand.addTarget { [weak self] event in
        guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
        self?.emitControl("seek", value: posEvent.positionTime * 1000.0)
        return .success
      }
    ))
    center.likeCommand.isEnabled = true
    center.likeCommand.isActive = currentFavoriteState
    commandTargets.append((
      center.likeCommand,
      center.likeCommand.addTarget { [weak self] _ in
        self?.emitControl("favorite")
        return .success
      }
    ))
  }

  private func makeArtwork(from img: UIImage) -> MPMediaItemArtwork {
    let maxDim: CGFloat = 600.0
    let scaleRatio = min(1.0, maxDim / max(img.size.width, img.size.height, 1.0))
    let bounds = CGSize(
      width: max(1.0, floor(img.size.width * scaleRatio)),
      height: max(1.0, floor(img.size.height * scaleRatio))
    )
    return MPMediaItemArtwork(boundsSize: bounds) { requestedSize in
      let targetW = max(1.0, min(requestedSize.width, img.size.width))
      let targetH = max(1.0, min(requestedSize.height, img.size.height))
      let aspect = min(targetW / max(img.size.width, 1.0), targetH / max(img.size.height, 1.0))
      let drawSize = CGSize(
        width: max(1.0, floor(img.size.width * aspect)),
        height: max(1.0, floor(img.size.height * aspect))
      )
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      format.opaque = false
      return UIGraphicsImageRenderer(size: drawSize, format: format).image { _ in
        img.draw(in: CGRect(origin: .zero, size: drawSize))
      }
    }
  }

  private func loadArtworkIfNeeded(_ trimmed: String) {
    guard !trimmed.isEmpty else { return }
    if trimmed == lastCoverUrl && artworkTask != nil { return }
    artworkTask?.cancel()
    artworkTask = nil
    lastCoverUrl = trimmed

    let resolvedUrl: URL? = trimmed.hasPrefix("/")
      ? URL(fileURLWithPath: trimmed)
      : URL(string: trimmed)
    guard let url = resolvedUrl else { return }

    if url.isFileURL {
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        guard let self,
              let data = try? Data(contentsOf: url),
              let img = UIImage(data: data) else { return }
        let artwork = self.makeArtwork(from: img)
        DispatchQueue.main.async {
          self.artworkCache.setObject(artwork, forKey: trimmed as NSString)
          guard self.lastCoverUrl == trimmed, !self.nowPlayingInfo.isEmpty else { return }
          self.nowPlayingInfo[MPMediaItemPropertyArtwork] = artwork
          MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowPlayingInfo
        }
      }
      return
    }

    var req = URLRequest(url: url)
    let hostLower = (url.host ?? "").lowercased()
    if hostLower == "music.gnz.hk" || hostLower == "gnz.hk" ||
      hostLower.hasSuffix(".r2.dev") || hostLower.hasSuffix(".r2.cloudflarestorage.com")
    {
      // R2 music covers are persisted once on disk by JS coverToFile.ts and passed as file://;
      // never issue a redundant uncached network GET to R2 from native.
      return
    }
    if hostLower.hasSuffix("48.cn") || hostLower.hasSuffix("snh48.com") {
      req.setValue("https://h5.48.cn/", forHTTPHeaderField: "Referer")
    }
    weak var weakTask: URLSessionDataTask?
    let task = URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
      guard let self else { return }
      let statusOk: Bool
      if let http = response as? HTTPURLResponse {
        statusOk = (200...299).contains(http.statusCode)
      } else {
        statusOk = response != nil
      }
      guard error == nil, statusOk, let data, let img = UIImage(data: data) else {
        DispatchQueue.main.async {
          if let t = weakTask, self.artworkTask === t {
            self.artworkTask = nil
          }
        }
        return
      }
      let artwork = self.makeArtwork(from: img)
      DispatchQueue.main.async {
        if let t = weakTask, self.artworkTask === t {
          self.artworkTask = nil
        }
        self.artworkCache.setObject(artwork, forKey: trimmed as NSString)
        guard self.lastCoverUrl == trimmed, !self.nowPlayingInfo.isEmpty else { return }
        self.nowPlayingInfo[MPMediaItemPropertyArtwork] = artwork
        MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowPlayingInfo
      }
    }
    weakTask = task
    artworkTask = task
    task.resume()
  }

  @objc(updateMedia:cover:isPlaying:position:duration:)
  func updateMedia(
    _ title: String,
    cover: String,
    isPlaying: Bool,
    position: Double,
    duration: Double
  ) {
    updateMediaEx(title, cover: cover, artist: "", album: "", isPlaying: isPlaying, position: position, duration: duration)
  }

  @objc(updateMediaEx:cover:artist:album:isPlaying:position:duration:)
  func updateMediaEx(
    _ title: String,
    cover: String,
    artist: String,
    album: String,
    isPlaying: Bool,
    position: Double,
    duration: Double
  ) {
    DispatchQueue.main.async {
      self.lastIsPlaying = isPlaying
      self.lastDuration = duration
      self.ensureAudioSessionAndCommands(shouldActivate: isPlaying)

      var info: [String: Any] = [:]
      info[MPMediaItemPropertyTitle] = title
      if !artist.isEmpty { info[MPMediaItemPropertyArtist] = artist }
      if !album.isEmpty { info[MPMediaItemPropertyAlbumTitle] = album }
      info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = max(0, position)
      if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
      info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = 1.0
      info[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? max(0.25, self.currentRate) : 0.0
      info[MPNowPlayingInfoPropertyIsLiveStream] = self.currentIsLive || duration <= 0

      let trimmedCover = cover.trimmingCharacters(in: .whitespacesAndNewlines)
      var needsFetch = false
      if trimmedCover.isEmpty {
        self.artworkTask?.cancel()
        self.artworkTask = nil
        self.lastCoverUrl = ""
        info.removeValue(forKey: MPMediaItemPropertyArtwork)
      } else if let cached = self.artworkCache.object(forKey: trimmedCover as NSString) {
        self.artworkTask?.cancel()
        self.artworkTask = nil
        self.lastCoverUrl = trimmedCover
        info[MPMediaItemPropertyArtwork] = cached
      } else {
        needsFetch = true
      }

      self.nowPlayingInfo = info
      MPNowPlayingInfoCenter.default().nowPlayingInfo = info
      if needsFetch {
        self.loadArtworkIfNeeded(trimmedCover)
      }
    }
  }

  @objc(setPlaybackMeta:isLive:)
  func setPlaybackMeta(_ rate: Double, isLive: Bool) {
    DispatchQueue.main.async {
      self.currentRate = max(0.25, rate)
      self.currentIsLive = isLive
      guard !self.nowPlayingInfo.isEmpty else { return }
      self.nowPlayingInfo[MPNowPlayingInfoPropertyDefaultPlaybackRate] = 1.0
      self.nowPlayingInfo[MPNowPlayingInfoPropertyPlaybackRate] = self.lastIsPlaying ? self.currentRate : 0.0
      self.nowPlayingInfo[MPNowPlayingInfoPropertyIsLiveStream] = isLive
      MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowPlayingInfo
    }
  }

  @objc(setFavoriteState:)
  func setFavoriteState(_ active: Bool) {
    DispatchQueue.main.async {
      self.currentFavoriteState = active
      MPRemoteCommandCenter.shared().likeCommand.isActive = active
    }
  }

  @objc(syncPosition:)
  func syncPosition(_ positionSec: Double) {
    DispatchQueue.main.async {
      guard !self.nowPlayingInfo.isEmpty else { return }
      self.nowPlayingInfo[MPNowPlayingInfoPropertyElapsedPlaybackTime] = max(0, positionSec)
      MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowPlayingInfo
    }
  }

  @objc(updateLyric:)
  func updateLyric(_ text: String) {
    // iOS 锁屏无 Android 状态栏滚动歌词槽位，安全空实现
  }

  @objc(end)
  func end() {
    DispatchQueue.main.async {
      self.artworkTask?.cancel()
      self.artworkTask = nil
      self.nowPlayingInfo = [:]
      self.lastCoverUrl = ""
      self.lastIsPlaying = false
      self.lastDuration = 0
      self.isSessionActive = false
      self.isInterrupted = false
      MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
  }
}
