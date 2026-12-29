import Foundation

struct NimQChatMessage {
  let serverId: String
  let channelId: String
  let fromAccount: String
  let fromClientType: Int
  let fromNick: String
  let time: Int64
  let type: Int
  let body: String
  let attachment: String
  let ext: String
  let msgIdClient: String
  let msgIdServer: String
}

struct NimCustomNotification {
  let type: Int
  let fromAccount: String
  let toAccount: String
  let content: String
  let idServer: String
}

struct NimQChatRtcOnlineMember {
  let serverId: String
  let accid: String
  let nick: String
  let avatar: String
  let custom: String
  let type: Int
  let joinTime: Int64
  let valid: Bool
}

protocol NimQChatClientListener: AnyObject {
  func onQChatStatus(state: String, detail: String?)
  func onQChatMessage(_ message: NimQChatMessage)
  func onQChatCustomNotification(_ notification: NimCustomNotification)
  func onQChatNimStatus(state: String, detail: String?)
}

final class NimQChatClient {
  private static let nimLoginSid = 2
  private static let nimLoginCid = 2
  private static let nimNotifySid = 7
  private static let nimNotifyCustomCid = 3
  private static let qchatLoginSid = 24
  private static let qchatLoginCid = 2
  private static let qchatMsgCid = 11
  private static let qchatHistoryCid = 16
  private static let qchatApplyServerJoinCid = 39
  private static let qchatSubSid = 25
  private static let qchatRtcOnlineMembersCid = 4
  private static let qchatSubAllCid = 7
  private static let qchatSubBatchSize = 10
  private static let clientTypeCandidates = [2, 1, 16, 4, 32]

  private let appKey: String
  private let account: String
  private let token: String
  private weak var listener: NimQChatClientListener?
  private let lbsUrl: String

  private let stateLock = NSLock()
  private let subLock = NSLock()
  private var subscribedServerIds = Set<Int64>()
  private var activeSubscribedServerIds = Set<Int64>()
  private let deviceId = UUID().uuidString
  private var nimSession: NimCommonlinkSession?
  private var qchatSession: NimCommonlinkSession?
  private var qchatLinkSeq: Int64 = 0
  private var bootRunning = false
  private var bootSleeping = false
  private var bootWakeRequested = false
  private var resetBootBackoff = false
  private var qchatLinkRunning = false
  private var qchatLinkSleeping = false
  private var qchatLinkWakeRequested = false
  private var resetQChatLinkBackoff = false
  private var stopped = true
  private var destroyed = false

  init(
    appKey: String,
    account: String,
    token: String,
    listener: NimQChatClientListener,
    lbsUrl: String = "https://lbs.netease.im/lbs/conf.jsp"
  ) {
    self.appKey = appKey
    self.account = account
    self.token = token
    self.listener = listener
    self.lbsUrl = lbsUrl
  }

  private func post(_ block: @escaping () -> Void) {
    stateLock.lock()
    let isDead = destroyed
    stateLock.unlock()
    if isDead { return }
    DispatchQueue.main.async(execute: block)
  }

  private func isTransientNimError(_ err: Error) -> Bool {
    let msg = err.localizedDescription
    return msg.contains("云信连接尚未就绪") ||
      msg.contains("云信尚未登录完成") ||
      msg.contains("连接已断开") ||
      msg.contains("连接已关闭") ||
      msg.contains("已断开") ||
      msg.contains("超时")
  }

  func connect() {
    stateLock.lock()
    if !stopped {
      stateLock.unlock()
      return
    }
    stopped = false
    destroyed = false
    resetBootBackoff = false
    resetQChatLinkBackoff = false
    bootRunning = true
    stateLock.unlock()

    DispatchQueue.global(qos: .utility).async { [weak self] in
      self?.bootstrap()
    }
  }

  func nudgeReconnect(resetBackoff: Bool = false, forceAfterKick: Bool = false) {
    var nim: NimCommonlinkSession?
    var qchat: NimCommonlinkSession?
    var shouldRestartBoot = false
    var shouldRestartLink = false

    stateLock.lock()
    guard !stopped && !destroyed else {
      stateLock.unlock()
      return
    }
    nim = nimSession
    qchat = qchatSession
    if nim == nil {
      if resetBackoff { resetBootBackoff = true }
      if bootRunning {
        if bootSleeping { bootWakeRequested = true }
      } else {
        bootRunning = true
        shouldRestartBoot = true
      }
    } else if nim?.connected != true {
      // wake nimSession below outside lock
    } else if qchat == nil {
      if resetBackoff { resetQChatLinkBackoff = true }
      if qchatLinkRunning {
        if qchatLinkSleeping { qchatLinkWakeRequested = true }
      } else {
        shouldRestartLink = true
      }
    }
    stateLock.unlock()

    if shouldRestartBoot {
      DispatchQueue.global(qos: .utility).async { [weak self] in
        self?.bootstrap()
      }
      return
    }
    if let nim {
      if !nim.connected {
        nim.nudgeReconnect(resetBackoff: resetBackoff, forceAfterKick: forceAfterKick)
      } else if let qchat {
        qchat.nudgeReconnect(resetBackoff: resetBackoff, forceAfterKick: forceAfterKick)
      } else if shouldRestartLink {
        startQChat()
      }
    }
  }

  private func isStoppedOrDestroyed() -> Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    return stopped || destroyed
  }

  private func bootstrap() {
    defer {
      stateLock.lock()
      bootRunning = false
      bootSleeping = false
      stateLock.unlock()
    }
    var attempt = 0
    while !isStoppedOrDestroyed() {
      do {
        post { [weak self] in self?.listener?.onQChatStatus(state: "connecting", detail: nil) }
        let addresses = try requestNimAddresses()
        let primary = addresses[0]
        weak var weakSession: NimCommonlinkSession?
        let session = NimCommonlinkSession(
          host: primary.0,
          port: primary.1,
          loginPacket: makeNimLoginPacket(deviceId),
          loginServiceId: Self.nimLoginSid,
          loginCommandId: Self.nimLoginCid,
          tag: "NIM",
          onConnected: { [weak self] in
            guard let self, let expected = weakSession else { return }
            self.stateLock.lock()
            let active = !self.destroyed && !self.stopped && self.nimSession === expected
            let qchatAlive = self.qchatSession?.connected == true
            self.stateLock.unlock()
            if active {
              self.post { [weak self] in self?.listener?.onQChatNimStatus(state: "connected", detail: nil) }
              if !qchatAlive { self.startQChat() }
            }
          },
          onPacket: { [weak self] packet in
            guard let self, let expected = weakSession else { return }
            self.stateLock.lock()
            let active = !self.destroyed && !self.stopped && self.nimSession === expected
            self.stateLock.unlock()
            if active { self.handleNimPacket(packet) }
          },
          onStatus: { [weak self] state, detail in
            guard let self, let expected = weakSession else { return }
            self.stateLock.lock()
            let active = !self.destroyed && !self.stopped && self.nimSession === expected
            let qchatAlive = self.qchatSession?.connected == true
            self.stateLock.unlock()
            if active {
              self.post { [weak self] in self?.listener?.onQChatNimStatus(state: state, detail: detail) }
              if !qchatAlive && (state == "error" || state == "reconnecting") {
                self.post { [weak self] in self?.listener?.onQChatStatus(state: state, detail: detail) }
              }
            }
          },
          endpoints: addresses,
          loginPacketProvider: { [weak self] in
            guard let self else { return Data() }
            return self.makeNimLoginPacket(self.deviceId)
          },
          onLoginError: { [weak self] code in
            return self?.handleLoginError(code) ?? false
          },
          onSyncPacket: { [weak self] packet in
            guard let self, let expected = weakSession else { return }
            self.stateLock.lock()
            let active = !self.destroyed && !self.stopped && self.nimSession === expected
            self.stateLock.unlock()
            if active { self.handleSyncNimPacket(packet, session: expected) }
          }
        )
        weakSession = session
        stateLock.lock()
        if stopped || destroyed {
          stateLock.unlock()
          return
        }
        let oldNim = nimSession
        nimSession = session
        stateLock.unlock()

        if let oldNim, oldNim !== session { oldNim.destroy() }
        session.connect()
        return
      } catch {
        if isStoppedOrDestroyed() { return }
        let errMsg = error.localizedDescription
        post { [weak self] in self?.listener?.onQChatStatus(state: "error", detail: errMsg) }
        post { [weak self] in self?.listener?.onQChatStatus(state: "reconnecting", detail: errMsg) }
        let delayMs = Int64(min(30_000, 1_500 * (1 << min(attempt, 4))))
        attempt += 1
        var slept: Int64 = 0
        stateLock.lock()
        bootWakeRequested = false
        bootSleeping = true
        stateLock.unlock()
        while slept < delayMs && !isStoppedOrDestroyed() {
          stateLock.lock()
          let woken = bootWakeRequested
          if woken {
            bootWakeRequested = false
            if resetBootBackoff {
              resetBootBackoff = false
              attempt = 0
            }
          }
          stateLock.unlock()
          if woken { break }
          Thread.sleep(forTimeInterval: 0.2)
          slept += 200
        }
        stateLock.lock()
        bootSleeping = false
        stateLock.unlock()
      }
    }
  }

  private func isLatestLink(_ seq: Int64) -> Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    return !stopped && !destroyed && qchatLinkSeq == seq
  }

  private func startQChat() {
    stateLock.lock()
    if stopped || destroyed {
      stateLock.unlock()
      return
    }
    qchatLinkSeq += 1
    let seq = qchatLinkSeq
    qchatLinkRunning = true
    stateLock.unlock()

    DispatchQueue.global(qos: .utility).async { [weak self] in
      self?.startQChatBlocking(linkSeq: seq)
    }
  }

  private func startQChatBlocking(linkSeq: Int64) {
    defer {
      stateLock.lock()
      if qchatLinkSeq == linkSeq {
        qchatLinkRunning = false
        qchatLinkSleeping = false
      }
      stateLock.unlock()
    }
    var retryRound = 0
    while isLatestLink(linkSeq) {
      do {
        var addresses: [String]?
        var lastTransient: Error?

        for attempt in 0 ..< 4 {
          if !isLatestLink(linkSeq) { return }
          var session = { () -> NimCommonlinkSession? in
            stateLock.lock(); defer { stateLock.unlock() }
            return nimSession
          }()
          var waitedMs = 0
          while isLatestLink(linkSeq), let s = session, !s.connected, waitedMs < 2_000 {
            Thread.sleep(forTimeInterval: 0.2)
            waitedMs += 200
            stateLock.lock()
            session = nimSession
            stateLock.unlock()
          }
          if !isLatestLink(linkSeq) { return }
          guard let activeSession = session, activeSession.connected else {
            lastTransient = NSError(domain: "NimQChat", code: -1, userInfo: [NSLocalizedDescriptionKey: "云信连接尚未就绪"])
            break
          }
          do {
            let resp = try activeSession.request(
              serviceId: 24,
              commandId: 1,
              body: NimProtocol.encodeProperties([1: 0]),
              timeoutMs: 15_000
            )
            if !isLatestLink(linkSeq) { return }
            if resp.resultCode != 200 {
              throw NSError(domain: "NimQChat", code: resp.resultCode, userInfo: [NSLocalizedDescriptionKey: "获取 QChat 地址失败（\(resp.resultCode)）"])
            }
            addresses = decodeStringArray(resp.body)
            lastTransient = nil
            break
          } catch {
            if !isLatestLink(linkSeq) { return }
            if isTransientNimError(error) && attempt < 3 {
              lastTransient = error
              Thread.sleep(forTimeInterval: 0.35 * Double(attempt + 1))
              continue
            }
            throw error
          }
        }

        guard let addrs = addresses else {
          let transient = lastTransient ?? NSError(domain: "NimQChat", code: -2, userInfo: [NSLocalizedDescriptionKey: "云信连接尚未就绪"])
          stateLock.lock()
          let nimAlive = nimSession?.connected == true
          stateLock.unlock()
          if !nimAlive {
            if isLatestLink(linkSeq) {
              post { [weak self] in self?.listener?.onQChatStatus(state: "reconnecting", detail: "QChat: \(transient.localizedDescription)") }
            }
            return
          }
          throw transient
        }

        let parsedEndpoints = addrs.compactMap { try? parseAddress($0) }
        guard let first = parsedEndpoints.first else {
          throw NSError(domain: "NimQChat", code: -3, userInfo: [NSLocalizedDescriptionKey: "云信没有返回有效的 QChat 连接地址"])
        }

        weak var weakQchat: NimCommonlinkSession?
        let qchat = NimCommonlinkSession(
          host: first.0,
          port: first.1,
          loginPacket: makeQChatLoginPacket(deviceId),
          loginServiceId: Self.qchatLoginSid,
          loginCommandId: Self.qchatLoginCid,
          tag: "QChat",
          onConnected: { [weak self] in
            guard let self, let expected = weakQchat else { return }
            self.stateLock.lock()
            let active = !self.destroyed && !self.stopped && self.qchatSession === expected
            self.stateLock.unlock()
            if !active { return }

            self.subLock.lock()
            self.activeSubscribedServerIds.removeAll()
            let sids = Array(self.subscribedServerIds)
            self.subLock.unlock()

            if !sids.isEmpty {
              DispatchQueue.global(qos: .utility).async { [weak self, weak expected] in
                guard let self, let expected else { return }
                self.stateLock.lock()
                let currentQ = self.qchatSession
                let alive = !self.stopped && !self.destroyed
                self.stateLock.unlock()
                if alive, let currentQ, currentQ === expected, currentQ.connected {
                  _ = self.sendSubscribe(session: currentQ, serverIds: sids)
                }
              }
            }
            self.post { [weak self] in self?.listener?.onQChatStatus(state: "connected", detail: nil) }
          },
          onPacket: { [weak self] packet in
            guard let self, let expected = weakQchat else { return }
            self.stateLock.lock()
            let active = !self.destroyed && !self.stopped && self.qchatSession === expected
            self.stateLock.unlock()
            if active && packet.serviceId == Self.qchatLoginSid && packet.commandId == Self.qchatMsgCid && !packet.body.isEmpty {
              let msg = self.normalizeMessage(packet.body)
              self.post { [weak self] in self?.listener?.onQChatMessage(msg) }
            }
          },
          onStatus: { [weak self] state, detail in
            guard let self, let expected = weakQchat else { return }
            self.stateLock.lock()
            let active = !self.destroyed && !self.stopped && self.qchatSession === expected
            self.stateLock.unlock()
            if active {
              self.post { [weak self] in self?.listener?.onQChatStatus(state: state, detail: detail) }
            }
          },
          embedLoginInHandshake: false,
          endpoints: parsedEndpoints,
          loginPacketProvider: { [weak self] in
            guard let self else { return Data() }
            return self.makeQChatLoginPacket(self.deviceId)
          },
          onLoginError: { [weak self] code in
            return self?.handleLoginError(code) ?? false
          },
          onSyncPacket: { [weak self] packet in
            guard let self, let expected = weakQchat else { return }
            guard packet.serviceId == 2 && packet.commandId == 5 else { return }
            self.stateLock.lock()
            let active = !self.destroyed && !self.stopped && self.qchatSession === expected
            self.stateLock.unlock()
            if active { self.handleSyncNimPacket(packet, session: expected) }
          }
        )
        weakQchat = qchat

        stateLock.lock()
        if !isLatestLinkLocked(linkSeq) {
          stateLock.unlock()
          return
        }
        let oldQChat = qchatSession
        qchatSession = qchat
        stateLock.unlock()

        if let oldQChat, oldQChat !== qchat { oldQChat.destroy() }
        qchat.connect()
        return
      } catch {
        if !isLatestLink(linkSeq) { return }
        let errDetail = "QChat: \(error.localizedDescription)"
        stateLock.lock()
        let nimAlive = nimSession?.connected == true
        stateLock.unlock()
        if !nimAlive {
          post { [weak self] in self?.listener?.onQChatStatus(state: "reconnecting", detail: errDetail) }
          return
        }
        // Keep NIM 2/2 link alive and explicitly asserted as connected even when QChat hits a transient failure.
        post { [weak self] in self?.listener?.onQChatNimStatus(state: "connected", detail: nil) }
        post { [weak self] in self?.listener?.onQChatStatus(state: "error", detail: errDetail) }
        post { [weak self] in self?.listener?.onQChatStatus(state: "reconnecting", detail: errDetail) }
        let delayMs = Int64(min(30_000, 2_000 * (1 << min(retryRound, 4))))
        retryRound += 1
        var slept: Int64 = 0
        stateLock.lock()
        qchatLinkWakeRequested = false
        qchatLinkSleeping = true
        stateLock.unlock()
        while slept < delayMs && isLatestLink(linkSeq) {
          stateLock.lock()
          let woken = qchatLinkWakeRequested
          if woken {
            qchatLinkWakeRequested = false
            if resetQChatLinkBackoff {
              resetQChatLinkBackoff = false
              retryRound = 0
            }
          }
          stateLock.unlock()
          if woken { break }
          Thread.sleep(forTimeInterval: 0.2)
          slept += 200
        }
        stateLock.lock()
        qchatLinkSleeping = false
        stateLock.unlock()
      }
    }
  }

  private func isLatestLinkLocked(_ seq: Int64) -> Bool {
    return !stopped && !destroyed && qchatLinkSeq == seq
  }

  func subscribeServer(_ serverId: String) -> Bool {
    return subscribeServers([serverId])
  }

  func subscribeServers(_ serverIds: [String]) -> Bool {
    var seen = Set<Int64>()
    let validIds = serverIds.compactMap { Int64($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
      .filter { $0 > 0 && seen.insert($0).inserted }
    if validIds.isEmpty { return false }

    subLock.lock()
    for sid in validIds { subscribedServerIds.insert(sid) }
    let toSend = validIds.filter { !activeSubscribedServerIds.contains($0) }
    subLock.unlock()

    stateLock.lock()
    let session = qchatSession
    let alive = !stopped && !destroyed
    stateLock.unlock()

    if toSend.isEmpty { return alive && (session?.connected == true) }
    guard alive, let session, session.connected else { return false }
    return sendSubscribe(session: session, serverIds: toSend)
  }

  private func sendSubscribePacket(session: NimCommonlinkSession, serverIds: [Int64]) -> Int {
    if serverIds.isEmpty { return 0 }
    var body = NimProtocol.littleEndianInt32(1)
    body.append(NimProtocol.encodeVarint(UInt64(serverIds.count)))
    for sid in serverIds {
      body.append(NimProtocol.littleEndianInt64(sid))
    }
    do {
      let resp = try session.request(serviceId: Self.qchatSubSid, commandId: Self.qchatSubAllCid, body: body, timeoutMs: 10_000)
      return resp.resultCode
    } catch {
      return -1
    }
  }

  private func sendSubscribe(session: NimCommonlinkSession, serverIds: [Int64]) -> Bool {
    var anyOk = false
    var idx = 0
    while idx < serverIds.count {
      stateLock.lock()
      let isStopped = stopped || destroyed
      stateLock.unlock()
      if isStopped || !session.connected { break }
      let chunk = Array(serverIds[idx ..< min(idx + Self.qchatSubBatchSize, serverIds.count)])
      idx += Self.qchatSubBatchSize
      let code = sendSubscribePacket(session: session, serverIds: chunk)
      if code == 200 || code == 0 {
        subLock.lock()
        for sid in chunk { activeSubscribedServerIds.insert(sid) }
        subLock.unlock()
        anyOk = true
      } else if code == 414 && chunk.count > 1 {
        for sid in chunk {
          if !session.connected { break }
          let singleCode = sendSubscribePacket(session: session, serverIds: [sid])
          if singleCode == 200 || singleCode == 0 {
            subLock.lock()
            activeSubscribedServerIds.insert(sid)
            subLock.unlock()
            anyOk = true
          } else if singleCode == 414 {
            subLock.lock()
            subscribedServerIds.remove(sid)
            activeSubscribedServerIds.remove(sid)
            subLock.unlock()
          }
        }
      } else if code == 414, let sid = chunk.first {
        subLock.lock()
        subscribedServerIds.remove(sid)
        activeSubscribedServerIds.remove(sid)
        subLock.unlock()
      }
    }
    return anyOk
  }

  func sendText(serverId: String, channelId: String, text: String, extJson: String) throws -> String {
    return try sendMessage(serverId: serverId, channelId: channelId, text: text, extJson: extJson, attachment: nil)
  }

  func sendCustom(serverId: String, channelId: String, attachment: String, extJson: String) throws -> String {
    return try sendMessage(serverId: serverId, channelId: channelId, text: "", extJson: extJson, attachment: attachment)
  }

  func getRTCChannelOnlineMembers(serverId: String, channelId: String) throws -> [NimQChatRtcOnlineMember] {
    stateLock.lock()
    let session = qchatSession
    stateLock.unlock()
    guard let session, session.connected else {
      throw NSError(domain: "NimQChat", code: -1, userInfo: [NSLocalizedDescriptionKey: "成员房间尚未连接"])
    }
    guard let sid = Int64(serverId.trimmingCharacters(in: .whitespacesAndNewlines)),
          let cid = Int64(channelId.trimmingCharacters(in: .whitespacesAndNewlines)) else {
      throw NSError(domain: "NimQChat", code: -2, userInfo: [NSLocalizedDescriptionKey: "无效的 serverId 或 channelId"])
    }
    let body = NimProtocol.encodeProperties([1: String(sid), 2: String(cid)])
    let resp = try session.request(serviceId: Self.qchatSubSid, commandId: Self.qchatRtcOnlineMembersCid, body: body, timeoutMs: 10_000)
    if resp.resultCode != 200 {
      throw NSError(domain: "NimQChat", code: resp.resultCode, userInfo: [NSLocalizedDescriptionKey: "获取语音频道在线成员失败（\(resp.resultCode)）"])
    }
    return NimProtocol.decodePropertyList(resp.body).compactMap { props in
      let accid = (props[3] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if accid.isEmpty { return nil }
      let validRaw = props[10] ?? ""
      let valid = validRaw.isEmpty ? true : ((Int(validRaw) ?? 1) != 0)
      return NimQChatRtcOnlineMember(
        serverId: props[1] ?? serverId,
        accid: accid,
        nick: props[4] ?? "",
        avatar: props[5] ?? "",
        custom: props[6] ?? "",
        type: Int(props[7] ?? "0") ?? 0,
        joinTime: Int64(props[8] ?? "0") ?? 0,
        valid: valid
      )
    }
  }

  private func isValidPositiveId(_ raw: String) -> Bool {
    guard !raw.isEmpty, raw.count <= 19, let first = raw.first, first >= "1", first <= "9" else {
      return false
    }
    guard raw.allSatisfy({ $0 >= "0" && $0 <= "9" }) else { return false }
    guard let parsed = Int64(raw), parsed > 0 else { return false }
    return true
  }

  func getHistoryMessages(
    serverId: String,
    channelId: String,
    beginTime: Int64 = 0,
    endTime: Int64 = 0,
    excludeMsgId: String? = nil,
    limit: Int = 100,
    reverse: Bool = false
  ) throws -> [NimQChatMessage] {
    stateLock.lock()
    let session = qchatSession
    let alive = !stopped && !destroyed
    stateLock.unlock()
    guard alive, let session, session.connected else {
      throw NSError(domain: "NimQChat", code: -1, userInfo: [NSLocalizedDescriptionKey: "成员房间尚未连接"])
    }
    let sid = serverId.trimmingCharacters(in: .whitespacesAndNewlines)
    let cid = channelId.trimmingCharacters(in: .whitespacesAndNewlines)
    let excl = excludeMsgId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let hasExclude = !excl.isEmpty && excl != "0"
    guard isValidPositiveId(sid), isValidPositiveId(cid),
          (!hasExclude || isValidPositiveId(excl)),
          beginTime >= 0, endTime >= 0, (endTime == 0 || beginTime <= endTime) else {
      throw NSError(domain: "NimQChat", code: -2, userInfo: [NSLocalizedDescriptionKey: "成员房间历史查询参数无效"])
    }
    let safeLimit = min(100, max(1, limit))
    var props: [Int: CustomStringConvertible?] = [
      1: sid,
      2: cid,
      3: beginTime,
      4: endTime,
      6: safeLimit,
      7: reverse ? 1 : 0,
    ]
    if hasExclude {
      props[5] = excl
    }
    let resp = try session.request(
      serviceId: Self.qchatLoginSid,
      commandId: Self.qchatHistoryCid,
      body: NimProtocol.encodeProperties(props),
      timeoutMs: 12_000
    )
    if resp.resultCode != 200 && resp.resultCode != 0 {
      throw NSError(domain: "NimQChat", code: resp.resultCode, userInfo: [NSLocalizedDescriptionKey: "读取成员房间历史消息失败（\(resp.resultCode)）"])
    }
    if resp.body.isEmpty { return [] }
    return NimProtocol.decodePropertyList(resp.body)
      .map { normalizeMessageProperties($0) }
      .filter { !$0.serverId.isEmpty && !$0.channelId.isEmpty }
  }

  private func applyServerJoin(session: NimCommonlinkSession, serverId: Int64) -> Int {
    var body = Data()
    body.append(NimProtocol.littleEndianInt64(serverId))
    body.append(NimProtocol.encodeBytes("申请加入服务器"))
    body.append(NimProtocol.encodeProperties([:]))
    guard let resp = try? session.request(
      serviceId: Self.qchatLoginSid,
      commandId: Self.qchatApplyServerJoinCid,
      body: body,
      timeoutMs: 10_000
    ) else {
      return -1
    }
    return resp.resultCode
  }

  private static func formatSendError(_ code: Int) -> String {
    switch code {
    case 403:
      return "房间消息发送失败（403：无发言权限，可能未加入该成员圈组或在该房间被禁言/拉黑）"
    case 404:
      return "房间消息发送失败（404：房间或频道不存在）"
    case 408:
      return "房间消息发送失败（408：发送超时，请重试）"
    case 414:
      return "房间消息发送失败（414：消息参数异常）"
    case 415:
      return "房间消息发送失败（415：网络连接异常）"
    case 416:
      return "房间消息发送失败（416：发言过于频繁，请稍后再试）"
    default:
      return "房间消息发送失败（\(code)）"
    }
  }

  private func sendMessage(serverId: String, channelId: String, text: String, extJson: String, attachment: String?) throws -> String {
    stateLock.lock()
    let session = qchatSession
    let alive = !stopped && !destroyed
    stateLock.unlock()
    guard alive, let session, session.connected else {
      throw NSError(domain: "NimQChat", code: -1, userInfo: [NSLocalizedDescriptionKey: "成员房间尚未连接"])
    }
    let content = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let attach = attachment?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !content.isEmpty || !attach.isEmpty else {
      throw NSError(domain: "NimQChat", code: -2, userInfo: [NSLocalizedDescriptionKey: "消息内容不能为空"])
    }
    let msgIdClient = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    var props: [Int: CustomStringConvertible?] = [
      1: serverId,
      2: channelId,
      3: account,
      9: attach.isEmpty ? 0 : 100,
      12: extJson,
      13: msgIdClient,
      20: 0,
      21: "QChat",
      100: 1,
      101: 1,
      102: 1,
      103: 1,
      105: 1,
    ]
    if !content.isEmpty { props[10] = content }
    if !attach.isEmpty { props[11] = attach }
    let encoded = NimProtocol.encodeProperties(props)
    var resp = try session.request(serviceId: Self.qchatLoginSid, commandId: 10, body: encoded, timeoutMs: 12_000)
    if resp.resultCode == 403, let sid = Int64(serverId.trimmingCharacters(in: .whitespacesAndNewlines)), sid > 0 {
      let joinCode = applyServerJoin(session: session, serverId: sid)
      if joinCode == 200 || joinCode == 0 {
        resp = try session.request(serviceId: Self.qchatLoginSid, commandId: 10, body: encoded, timeoutMs: 12_000)
      }
    }
    if resp.resultCode != 200 {
      throw NSError(domain: "NimQChat", code: resp.resultCode, userInfo: [NSLocalizedDescriptionKey: Self.formatSendError(resp.resultCode)])
    }
    return msgIdClient
  }

  func destroy() {
    stateLock.lock()
    let wasStopped = stopped
    stopped = true
    destroyed = true
    let qchat = qchatSession
    let nim = nimSession
    qchatSession = nil
    nimSession = nil
    stateLock.unlock()

    subLock.lock()
    subscribedServerIds.removeAll()
    activeSubscribedServerIds.removeAll()
    subLock.unlock()

    qchat?.destroy()
    nim?.destroy()

    if !wasStopped {
      DispatchQueue.main.async { [weak self] in
        self?.listener?.onQChatNimStatus(state: "disconnected", detail: nil)
        self?.listener?.onQChatStatus(state: "disconnected", detail: nil)
      }
    }
  }

  func isNimConnected() -> Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    return !stopped && !destroyed && (nimSession?.connected == true)
  }

  func isQChatConnected() -> Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    return !stopped && !destroyed && (qchatSession?.connected == true)
  }

  // Guarded by stateLock
  private var nimClientType: Int = 2
  private var lastKickSwitchAtMs: Int64 = 0
  private var lastKickBackoffMs: Int64 = 60_000
  private var nimKickStreak: Int = 0
  private var rejectedClientTypes = Set<Int>()
  private var kickedClientTypes = Set<Int>()

  private func currentClientType() -> Int {
    stateLock.lock()
    defer { stateLock.unlock() }
    return nimClientType
  }

  private func handleLoginError(_ code: Int) -> Bool {
    guard code == 417 || code == 403 || code == 415 else { return false }
    let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
    stateLock.lock()
    defer { stateLock.unlock() }
    if code == 417 {
      if nowMs - lastKickSwitchAtMs > 900_000 {
        kickedClientTypes.removeAll()
        nimKickStreak = 0
      }
      if nimKickStreak > 0 {
        return false
      }
      lastKickSwitchAtMs = nowMs
      kickedClientTypes.insert(nimClientType)
    } else {
      rejectedClientTypes.insert(nimClientType)
    }
    let nextType = Self.clientTypeCandidates.first {
      $0 != nimClientType && !rejectedClientTypes.contains($0) && !kickedClientTypes.contains($0)
    }
    guard let nextType else { return false }
    nimClientType = nextType
    return true
  }

  private func handleSyncNimPacket(_ packet: NimProtocol.Packet, session: NimCommonlinkSession?) {
    guard packet.serviceId == 2 && packet.commandId == 5 else { return }
    let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
    var shouldForceClose = false
    stateLock.lock()
    if nowMs - lastKickSwitchAtMs < 1_500 {
      let backoff = lastKickBackoffMs
      session?.applyKickBackoff(backoff)
      stateLock.unlock()
      session?.forceClose()
      return
    }
    if nowMs - lastKickSwitchAtMs > 900_000 {
      kickedClientTypes.removeAll()
      nimKickStreak = 0
    }
    lastKickSwitchAtMs = nowMs
    let currentType = nimClientType
    kickedClientTypes.insert(currentType)
    let rejectedSnapshot = rejectedClientTypes
    let kickedSnapshot = kickedClientTypes
    let untried = Self.clientTypeCandidates.first {
      $0 != currentType && !rejectedSnapshot.contains($0) && !kickedSnapshot.contains($0)
    }
    if let untried {
      nimClientType = untried
    }
    nimKickStreak += 1
    let shift = min(nimKickStreak - 1, 4)
    let backoffMs = min(Int64(600_000), Int64(60_000) * (Int64(1) << Int64(shift)))
    lastKickBackoffMs = backoffMs
    session?.applyKickBackoff(backoffMs)
    shouldForceClose = true
    stateLock.unlock()
    if shouldForceClose {
      session?.forceClose()
    }
  }

  private func handleNimPacket(_ packet: NimProtocol.Packet) {
    if packet.serviceId == 2 && packet.commandId == 5 {
      return
    }
    guard packet.serviceId == Self.nimNotifySid,
          packet.commandId == Self.nimNotifyCustomCid,
          !packet.body.isEmpty else {
      return
    }
    let props = NimProtocol.decodeProperties(packet.body)
    let type = Int(props[1] ?? "0") ?? 0
    guard [100, 101, 103].contains(type) else { return }
    let content = props[5] ?? ""
    guard !content.isEmpty else { return }
    let notif = NimCustomNotification(
      type: type,
      fromAccount: props[3] ?? "",
      toAccount: props[2] ?? "",
      content: content,
      idServer: props[6] ?? ""
    )
    post { [weak self] in self?.listener?.onQChatCustomNotification(notif) }
  }

  private func makeNimLoginPacket(_ devId: String) -> Data {
    return NimProtocol.makePacket(
      serviceId: 2,
      commandId: 2,
      serial: 1,
      body: NimProtocol.encodeProperties([
        3: currentClientType(),
        4: NimProtocol.appVersionField,
        6: NimProtocol.androidSdkVersion,
        8: 1,
        9: 1,
        13: devId,
        18: appKey,
        19: account,
        25: NimProtocol.androidPackageName,
        40: NimProtocol.androidSdkHumanVersion,
        42: NimProtocol.androidUserAgent,
        1000: token,
      ])
    )
  }

  private func makeQChatLoginPacket(_ devId: String) -> Data {
    return NimProtocol.makePacket(
      serviceId: 24,
      commandId: 2,
      serial: 1,
      body: NimProtocol.encodeProperties([
        1: appKey,
        2: account,
        3: 0,
        4: token,
        6: currentClientType(),
        8: devId,
        9: NimProtocol.androidSdkVersion,
        10: 1,
        11: NimProtocol.androidUserAgent,
        14: NimProtocol.androidSdkHumanVersion,
        32: NimProtocol.androidPackageName,
      ])
    )
  }

  private func requestNimAddresses() throws -> [(String, Int)] {
    let url = "\(lbsUrl)?k=\(appKey)&id=\(account)&v=\(NimProtocol.androidSdkVersion)&tp=1&dt=0"
    guard let data = NimProtocol.syncHttpGet(url, timeoutSec: 15),
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let common = json["common"] as? [String: Any],
          let links = common["link"] as? [String] else {
      throw NSError(domain: "NimQChat", code: -10, userInfo: [NSLocalizedDescriptionKey: "云信没有返回 NIM 连接地址"])
    }
    var seen = Set<String>()
    var parsed: [(String, Int)] = []
    for raw in links {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty, let ep = try? parseAddress(trimmed) else { continue }
      let key = "\(ep.0):\(ep.1)"
      if seen.insert(key).inserted {
        parsed.append(ep)
      }
    }
    guard !parsed.isEmpty else {
      throw NSError(domain: "NimQChat", code: -10, userInfo: [NSLocalizedDescriptionKey: "云信没有返回有效的 NIM 连接地址"])
    }
    return parsed
  }

  private func parseAddress(_ value: String) throws -> (String, Int) {
    guard let colonIdx = value.lastIndex(of: ":") else {
      throw NSError(domain: "NimQChat", code: -11, userInfo: [NSLocalizedDescriptionKey: "云信返回的连接地址无效：\(value)"])
    }
    let host = String(value[..<colonIdx]).trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    let portStr = String(value[value.index(after: colonIdx)...])
    guard !host.isEmpty, let port = Int(portStr), (1...65535).contains(port) else {
      throw NSError(domain: "NimQChat", code: -11, userInfo: [NSLocalizedDescriptionKey: "云信返回的连接地址无效：\(value)"])
    }
    return (host, port)
  }

  private func normalizeMessage(_ body: Data) -> NimQChatMessage {
    return normalizeMessageProperties(NimProtocol.decodeProperties(body))
  }

  private func normalizeMessageProperties(_ props: [Int: String]) -> NimQChatMessage {
    return NimQChatMessage(
      serverId: props[1] ?? "",
      channelId: props[2] ?? "",
      fromAccount: props[3] ?? "",
      fromClientType: Int(props[4] ?? "0") ?? 0,
      fromNick: props[6] ?? "",
      time: Int64(props[7] ?? "0") ?? 0,
      type: Int(props[9] ?? "0") ?? 0,
      body: props[10] ?? "",
      attachment: props[11] ?? "",
      ext: props[12] ?? "",
      msgIdClient: props[13] ?? "",
      msgIdServer: props[14] ?? ""
    )
  }

  private func decodeStringArray(_ buffer: Data) -> [String] {
    guard let count = NimProtocol.readVarint(buffer, offset: 0, length: buffer.count) else { return [] }
    var out: [String] = []
    var offset = count.size
    for _ in 0 ..< count.value {
      guard let len = NimProtocol.readVarint(buffer, offset: offset, length: buffer.count) else { break }
      offset += len.size
      if offset + len.value > buffer.count { break }
      let slice = buffer.subdata(in: offset ..< (offset + len.value))
      out.append(String(data: slice, encoding: .utf8) ?? "")
      offset += len.value
    }
    return out
  }
}
