import Foundation

struct NimChatroomMessage {
  let uuid: String
  let msgType: Int
  let text: String
  let fromNick: String
  let fromAvatar: String
  let fromAccount: String
  let time: Int64
  let extJson: String
  let customRaw: String
}

protocol NimChatroomClientListener: AnyObject {
  func onChatroomStatus(_ client: NimChatroomClient, state: String, detail: String?)
  func onChatroomMessage(_ client: NimChatroomClient, message: NimChatroomMessage)
  func onChatroomOnlineCount(_ client: NimChatroomClient, count: Int)
  func onChatroomSendResult(_ client: NimChatroomClient, idClient: String, ok: Bool, detail: String?)
}

final class NimChatroomClient {
  private static let onlineRefreshMs: Int64 = 10_000
  private static let minHeartbeatTimeoutMs: Int64 = 90_000

  private final class PendingSend {
    let idClient: String
    let deadlineMs: Int64
    init(idClient: String, deadlineMs: Int64) {
      self.idClient = idClient
      self.deadlineMs = deadlineMs
    }
  }

  private final class PendingHistory {
    let deadlineMs: Int64
    let callback: (Bool, [NimChatroomMessage], String?) -> Void
    init(deadlineMs: Int64, callback: @escaping (Bool, [NimChatroomMessage], String?) -> Void) {
      self.deadlineMs = deadlineMs
      self.callback = callback
    }
  }

  private let appKey: String
  private let account: String
  private let token: String
  private let roomId: String
  private weak var listener: NimChatroomClientListener?
  private let lbsUrl: String
  private let autoReconnect: Bool
  private let pollOnlineCount: Bool

  private let lock = NSLock()
  private let writeLock = NSLock()
  private var stopped = true
  private var connected = false
  private var serial: Int = 1
  private var reconnectAttempt: Int = 0
  private var workerGeneration: Int = 0
  private var socket: NimTcpSocket?
  private var encryptor: NimProtocol.Rc4Stream?
  private var decryptor: NimProtocol.Rc4Stream?
  private var pending: [Int: PendingSend] = [:]
  private var pendingHistory: [Int: PendingHistory] = [:]
  private let workerQueue: DispatchQueue

  init(
    appKey: String,
    account: String,
    token: String,
    roomId: String,
    listener: NimChatroomClientListener,
    lbsUrl: String = "https://lbs.netease.im/lbs/chat.jsp",
    autoReconnect: Bool = true,
    pollOnlineCount: Bool = true
  ) {
    self.appKey = appKey
    self.account = account
    self.token = token
    self.roomId = roomId
    self.listener = listener
    self.lbsUrl = lbsUrl
    self.autoReconnect = autoReconnect
    self.pollOnlineCount = pollOnlineCount
    self.workerQueue = DispatchQueue(label: "com.yk1z.yayamsg.nim.chatroom.\(roomId).\(UUID().uuidString)", qos: .utility)
  }

  private func post(_ block: @escaping () -> Void) {
    DispatchQueue.main.async(execute: block)
  }

  private func nextSerialLocked() -> Int {
    let val = serial
    serial = (val >= 32767) ? 1 : (val + 1)
    return val
  }

  func start() {
    lock.lock()
    if !stopped {
      lock.unlock()
      return
    }
    stopped = false
    reconnectAttempt = 0
    workerGeneration += 1
    let gen = workerGeneration
    lock.unlock()

    workerQueue.async { [weak self] in
      self?.runLoop(generation: gen)
    }
  }

  func stop() {
    lock.lock()
    stopped = true
    connected = false
    workerGeneration += 1
    let sock = socket
    socket = nil
    encryptor = nil
    decryptor = nil
    let abandoned = Array(pending.values)
    pending.removeAll()
    let abandonedHistory = Array(pendingHistory.values)
    pendingHistory.removeAll()
    lock.unlock()

    sock?.close()

    for p in abandoned {
      post { [weak self] in
        guard let self else { return }
        self.listener?.onChatroomSendResult(self, idClient: p.idClient, ok: false, detail: "聊天室已断开")
      }
    }
    for h in abandonedHistory {
      post { h.callback(false, [], "聊天室已断开") }
    }
    post { [weak self] in
      guard let self else { return }
      self.listener?.onChatroomStatus(self, state: "disconnected", detail: nil)
    }
  }

  func sendText(_ text: String, customJson: String, beforeWrite: ((String) -> Void)? = nil) throws -> String {
    let content = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !content.isEmpty else {
      throw NSError(domain: "NimChatroom", code: -1, userInfo: [NSLocalizedDescriptionKey: "弹幕内容不能为空"])
    }
    guard content.count <= 100 else {
      throw NSError(domain: "NimChatroom", code: -2, userInfo: [NSLocalizedDescriptionKey: "弹幕最多 100 个字符"])
    }

    let idClient = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    let body = NimProtocol.encodeProperties([
      1: idClient,
      2: 0,
      3: content,
      4: customJson.isEmpty ? "{}" : customJson,
      5: 0,
      13: content,
      20: NimProtocol.nowMs(),
      21: account,
      22: roomId,
      23: 3,
    ])

    writeLock.lock()
    defer { writeLock.unlock() }

    lock.lock()
    guard connected, let sock = socket, let enc = encryptor else {
      lock.unlock()
      throw NSError(domain: "NimChatroom", code: -3, userInfo: [NSLocalizedDescriptionKey: "聊天室尚未连接"])
    }
    let reqSerial = nextSerialLocked()
    let packet = NimProtocol.makePacket(serviceId: 13, commandId: 6, serial: reqSerial, body: body)
    pending[reqSerial] = PendingSend(idClient: idClient, deadlineMs: NimProtocol.nowMs() + 12_000)
    let encrypted = enc.apply(packet)
    beforeWrite?(idClient)
    lock.unlock()

    do {
      try sock.writeAll(encrypted)
    } catch {
      lock.lock()
      pending.removeValue(forKey: reqSerial)
      lock.unlock()
      throw error
    }
    return idClient
  }

  func fetchHistory(
    limit: Int = 30,
    anchorTime: Int64 = 0,
    callback: @escaping (Bool, [NimChatroomMessage], String?) -> Void
  ) {
    let safeLimit = Int32(max(1, min(100, limit)))
    let safeTime = anchorTime > 0 ? anchorTime : NimProtocol.nowMs() + 60_000
    var body = NimProtocol.littleEndianInt64(safeTime)
    body.append(NimProtocol.littleEndianInt32(safeLimit))
    body.append(0)

    writeLock.lock()
    defer { writeLock.unlock() }

    lock.lock()
    guard connected, let sock = socket, let enc = encryptor else {
      lock.unlock()
      post { callback(false, [], "聊天室尚未连接") }
      return
    }
    let reqSerial = nextSerialLocked()
    let packet = NimProtocol.makePacket(serviceId: 13, commandId: 9, serial: reqSerial, body: body)
    pendingHistory[reqSerial] = PendingHistory(deadlineMs: NimProtocol.nowMs() + 12_000, callback: callback)
    let encrypted = enc.apply(packet)
    lock.unlock()

    do {
      try sock.writeAll(encrypted)
    } catch {
      lock.lock()
      pendingHistory.removeValue(forKey: reqSerial)
      lock.unlock()
      post { callback(false, [], error.localizedDescription) }
    }
  }

  private func isActive(_ generation: Int) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return !stopped && workerGeneration == generation
  }

  private func runLoop(generation: Int) {
    while isActive(generation) {
      do {
        post { [weak self] in
          guard let self else { return }
          self.listener?.onChatroomStatus(self, state: "connecting", detail: nil)
        }
        try openConnection(generation: generation)
      } catch {
        if isActive(generation) {
          let msg = error.localizedDescription
          post { [weak self] in
            guard let self else { return }
            self.listener?.onChatroomStatus(self, state: "error", detail: msg)
          }
        }
      }
      lock.lock()
      connected = false
      let canRetry = autoReconnect && !stopped && workerGeneration == generation
      lock.unlock()
      if !canRetry { break }

      post { [weak self] in
        guard let self else { return }
        self.listener?.onChatroomStatus(self, state: "reconnecting", detail: nil)
      }
      let delayMs = min(30_000, 1_000 * (1 << min(reconnectAttempt, 5)))
      reconnectAttempt += 1
      var slept = 0
      while slept < delayMs && isActive(generation) {
        Thread.sleep(forTimeInterval: 0.2)
        slept += 200
      }
    }
    lock.lock()
    let isCurrent = workerGeneration == generation
    lock.unlock()
    if isCurrent {
      post { [weak self] in
        guard let self else { return }
        self.listener?.onChatroomStatus(self, state: "disconnected", detail: nil)
      }
    }
  }

  private func openConnection(generation: Int) throws {
    let (rawHost, port) = try requestAddress()
    let sysIp = NimTcpSocket.systemIpv4(for: rawHost)
    let host: String
    if !sysIp.isEmpty && !NimProtocol.isSyntheticOrBogonIpv4(sysIp) {
      host = sysIp
    } else {
      host = NimProtocol.resolveRealIpv4(rawHost) ?? rawHost
    }

    let deviceId = UUID().uuidString
    let rc4Key = NimProtocol.randomBytes(16)
    lock.lock()
    let enterSerial = nextSerialLocked()
    lock.unlock()
    let enterPacket = makeEnterPacket(deviceId: deviceId, serial: enterSerial)
    let handshake = try makeHandshake(key: rc4Key, enterPacket: enterPacket)
    let localEnc = NimProtocol.Rc4Stream(key: rc4Key)
    let localDec = NimProtocol.Rc4Stream(key: rc4Key)

    let sock = NimTcpSocket()
    defer {
      sock.close()
      lock.lock()
      connected = false
      if socket === sock {
        socket = nil
        encryptor = nil
        decryptor = nil
      }
      let droppedSends = Array(pending.values)
      pending.removeAll()
      let droppedHistory = Array(pendingHistory.values)
      pendingHistory.removeAll()
      lock.unlock()

      for p in droppedSends {
        post { [weak self] in
          guard let self else { return }
          self.listener?.onChatroomSendResult(self, idClient: p.idClient, ok: false, detail: "聊天室连接已断开")
        }
      }
      for h in droppedHistory {
        post { h.callback(false, [], "聊天室连接已断开") }
      }
    }

    try sock.connect(host: host, port: port, timeoutMs: 20_000)
    if !isActive(generation) { return }

    lock.lock()
    socket = sock
    encryptor = localEnc
    decryptor = localDec
    lock.unlock()

    writeLock.lock()
    do {
      defer { writeLock.unlock() }
      try sock.writeAll(handshake)
    }

    var buffer = Data()
    var enterSent = false
    var lastRxAtMs = NimProtocol.nowMs()
    var lastHeartbeat = NimProtocol.nowMs()
    var lastOnlineRequest: Int64 = 0

    while isActive(generation) {
      let now = NimProtocol.nowMs()
      let hbInterval: Int64 = 15_000
      let hbTimeoutMs = max(hbInterval * 3, Self.minHeartbeatTimeoutMs)
      lock.lock()
      let isConnectedNow = connected
      lock.unlock()
      if isConnectedNow && lastRxAtMs > 0 && now - lastRxAtMs > hbTimeoutMs {
        sock.close()
        throw NSError(domain: "NimChatroom", code: -4, userInfo: [NSLocalizedDescriptionKey: "聊天室心跳超时（\(now - lastRxAtMs)ms > \(hbTimeoutMs)ms），强制重连"])
      }
      if now - lastHeartbeat >= hbInterval || (pollOnlineCount && now - lastOnlineRequest >= Self.onlineRefreshMs) {
        writeLock.lock()
        do {
          defer { writeLock.unlock() }
          var writes: [Data] = []
          lock.lock()
          if socket === sock, let enc = encryptor {
            if now - lastHeartbeat >= hbInterval {
              lastHeartbeat = now
              writes.append(enc.apply(NimProtocol.makePacket(serviceId: 1, commandId: 2, serial: nextSerialLocked())))
            }
            if pollOnlineCount && connected && now - lastOnlineRequest >= Self.onlineRefreshMs {
              lastOnlineRequest = now
              writes.append(enc.apply(NimProtocol.makePacket(serviceId: 13, commandId: 13, serial: nextSerialLocked())))
            }
          }
          lock.unlock()
          for w in writes { try sock.writeAll(w) }
        }
      }

      var expiredSends: [PendingSend] = []
      var expiredHistory: [PendingHistory] = []
      lock.lock()
      for (k, v) in pending where v.deadlineMs < now {
        expiredSends.append(v)
        pending.removeValue(forKey: k)
      }
      for (k, v) in pendingHistory where v.deadlineMs < now {
        expiredHistory.append(v)
        pendingHistory.removeValue(forKey: k)
      }
      lock.unlock()

      for p in expiredSends {
        post { [weak self] in
          guard let self else { return }
          self.listener?.onChatroomSendResult(self, idClient: p.idClient, ok: false, detail: "发送弹幕超时")
        }
      }
      for h in expiredHistory {
        post { h.callback(false, [], "拉取聊天室历史超时") }
      }
      if !expiredHistory.isEmpty && lastRxAtMs > 0 && now - lastRxAtMs > 30_000 {
        sock.close()
        throw NSError(domain: "NimChatroom", code: -10, userInfo: [NSLocalizedDescriptionKey: "聊天室历史超时且链路静默，触发重连"])
      }

      guard let chunk = try sock.readChunk(maxBytes: 8192, timeoutMs: 1_000) else {
        continue
      }
      if chunk.isEmpty {
        throw NSError(domain: "NimChatroom", code: -5, userInfo: [NSLocalizedDescriptionKey: "聊天室连接已断开"])
      }
      lastRxAtMs = NimProtocol.nowMs()
      let maxFrameSize = 4 * 1024 * 1024
      let maxBufferSize = 8 * 1024 * 1024
      if chunk.count > maxBufferSize || buffer.count > maxBufferSize - chunk.count {
        throw NSError(domain: "NimChatroom", code: -6, userInfo: [NSLocalizedDescriptionKey: "聊天室接收缓冲区溢出"])
      }
      buffer.append(localDec.apply(chunk))

      while true {
        guard let length = NimProtocol.readVarint(buffer, offset: 0, length: buffer.count) else { break }
        if length.value < 5 || length.value > maxFrameSize {
          throw NSError(domain: "NimChatroom", code: -7, userInfo: [NSLocalizedDescriptionKey: "聊天室非法帧长度：\(length.value)"])
        }
        let frameSize = length.size + length.value
        if frameSize <= 0 || frameSize > maxBufferSize {
          throw NSError(domain: "NimChatroom", code: -8, userInfo: [NSLocalizedDescriptionKey: "聊天室非法帧大小：\(frameSize)"])
        }
        if buffer.count < frameSize { break }
        let raw = buffer.subdata(in: 0 ..< frameSize)
        buffer.removeSubrange(0 ..< frameSize)
        guard var packet = NimProtocol.decodePacket(raw) else { continue }
        if packet.serviceId == 4 && [1, 2, 10, 11].contains(packet.commandId) && packet.body.count > 8 {
          guard let embedded = NimProtocol.decodePacket(packet.body.subdata(in: 8 ..< packet.body.count), embedded: true) else {
            continue
          }
          packet = embedded
        }

        if packet.serviceId == 1 && packet.commandId == 1 {
          if packet.resultCode != 200 {
            throw NSError(domain: "NimChatroom", code: packet.resultCode, userInfo: [NSLocalizedDescriptionKey: "聊天室握手失败：\(packet.resultCode)"])
          }
          if !enterSent {
            enterSent = true
            writeLock.lock()
            do {
              defer { writeLock.unlock() }
              lock.lock()
              let encEnter = (socket === sock) ? encryptor?.apply(enterPacket) : nil
              lock.unlock()
              if let data = encEnter { try sock.writeAll(data) }
            }
          }
        } else if packet.serviceId == 13 && packet.commandId == 2 {
          if packet.resultCode != 200 {
            throw NSError(domain: "NimChatroom", code: packet.resultCode, userInfo: [NSLocalizedDescriptionKey: "进入直播聊天室失败：\(packet.resultCode)"])
          }
          lock.lock()
          let shouldFire = !connected
          if shouldFire {
            connected = true
            reconnectAttempt = 0
          }
          lock.unlock()
          if shouldFire {
            post { [weak self] in
              guard let self else { return }
              self.listener?.onChatroomStatus(self, state: "connected", detail: nil)
            }
          }
        } else if packet.serviceId == 13 && (packet.commandId == 3 || packet.commandId == 4) {
          throw NSError(domain: "NimChatroom", code: -9, userInfo: [NSLocalizedDescriptionKey: "聊天室连接被踢出或已关闭（13/\(packet.commandId)）"])
        } else if packet.serviceId == 13 && packet.commandId == 7 {
          try handleMessage(packet.body, sock: sock)
        } else if packet.serviceId == 13 && packet.commandId == 6 {
          handleSendResult(packet)
        } else if packet.serviceId == 13 && packet.commandId == 9 {
          handleHistoryResult(packet)
        } else if packet.serviceId == 13 && packet.commandId == 13 {
          handleOnlineCount(packet)
        }
      }
    }
  }

  private func makeEnterPacket(deviceId: String, serial: Int) -> Data {
    let login = NimProtocol.encodeProperties([
      1: appKey,
      2: account,
      3: deviceId,
      5: roomId,
      8: 1,
    ])
    let auth = NimProtocol.encodeProperties([
      3: 1,
      4: NimProtocol.appVersionField,
      6: NimProtocol.androidSdkVersion,
      9: 1,
      13: deviceId,
      18: appKey,
      19: account,
      25: NimProtocol.androidPackageName,
      1000: token,
    ])
    var body = Data([2])
    body.append(login)
    body.append(auth)
    return NimProtocol.makePacket(serviceId: 13, commandId: 2, serial: serial, body: body)
  }

  private func makeHandshake(key: Data, enterPacket: Data) throws -> Data {
    var payload = NimProtocol.encodeBytes(key)
    payload.append(enterPacket)
    var body = NimProtocol.littleEndianInt32(Int32(NimProtocol.rsaKeyVersion))
    body.append(try NimProtocol.encryptHandshakePayload(payload))
    return NimProtocol.makePacket(serviceId: 1, commandId: 1, serial: 0, body: body)
  }

  private func decodeChatroomMessage(_ props: [Int: String]) -> NimChatroomMessage {
    let msgType = Int(props[2] ?? "-1") ?? -1
    let attachment = props[3] ?? ""
    let custom = props[4] ?? ""
    let extJson: String
    if !custom.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
       let d = custom.data(using: .utf8),
       (try? JSONSerialization.jsonObject(with: d)) != nil {
      extJson = custom
    } else {
      extJson = "{}"
    }
    return NimChatroomMessage(
      uuid: props[1] ?? "",
      msgType: msgType,
      text: msgType == 0 ? attachment : (props[13] ?? ""),
      fromNick: props[7] ?? "",
      fromAvatar: props[8] ?? "",
      fromAccount: props[21] ?? "",
      time: Int64(props[20] ?? "") ?? 0,
      extJson: extJson,
      customRaw: custom
    )
  }

  private func handleMessage(_ body: Data, sock: NimTcpSocket) throws {
    let props = NimProtocol.decodeProperties(body)
    let message = decodeChatroomMessage(props)
    post { [weak self] in
      guard let self else { return }
      self.listener?.onChatroomMessage(self, message: message)
    }

    if props[38] == "1" && !message.uuid.isEmpty {
      writeLock.lock()
      defer { writeLock.unlock() }
      lock.lock()
      let encrypted: Data?
      if socket === sock, let enc = encryptor {
        let ack = NimProtocol.makePacket(
          serviceId: 13,
          commandId: 35,
          serial: nextSerialLocked(),
          body: NimProtocol.encodeProperties([1: message.uuid, 2: roomId])
        )
        encrypted = enc.apply(ack)
      } else {
        encrypted = nil
      }
      lock.unlock()
      if let data = encrypted { try sock.writeAll(data) }
    }
  }

  private func handleHistoryResult(_ packet: NimProtocol.Packet) {
    lock.lock()
    let entry = pendingHistory.removeValue(forKey: packet.serial)
    lock.unlock()
    guard let entry else { return }
    if packet.resultCode != 200 {
      post { entry.callback(false, [], "code=\(packet.resultCode)") }
      return
    }
    let list = NimProtocol.decodePropertyList(packet.body).map { decodeChatroomMessage($0) }
    post { entry.callback(true, list, nil) }
  }

  private func handleSendResult(_ packet: NimProtocol.Packet) {
    let props = NimProtocol.decodeProperties(packet.body)
    let idClient = props[1] ?? ""
    lock.lock()
    let pendingSend = pending.removeValue(forKey: packet.serial)
    lock.unlock()
    let ok = packet.resultCode == 200
    let resolvedId = pendingSend?.idClient ?? idClient
    let detail = ok ? nil : "code=\(packet.resultCode)"
    post { [weak self] in
      guard let self else { return }
      self.listener?.onChatroomSendResult(self, idClient: resolvedId, ok: ok, detail: detail)
    }
  }

  private func handleOnlineCount(_ packet: NimProtocol.Packet) {
    guard packet.resultCode == 200 else { return }
    if let count = Self.extractOnlineMemberNum(packet.body, depth: 0) {
      post { [weak self] in
        guard let self else { return }
        self.listener?.onChatroomOnlineCount(self, count: count)
      }
    }
  }

  private func requestAddress() throws -> (String, Int) {
    let url = "\(lbsUrl)?k=\(appKey)&id=\(account)&rid=\(roomId)&v=\(NimProtocol.androidSdkVersion)&tp=1&dt=0&nt=2"
    guard let data = NimProtocol.syncHttpGet(url, timeoutSec: 15),
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let links = json["link"] as? [String],
          let first = links.first, !first.isEmpty,
          let colonIdx = first.lastIndex(of: ":") else {
      throw NSError(domain: "NimChatroom", code: -10, userInfo: [NSLocalizedDescriptionKey: "云信没有返回有效的聊天室地址"])
    }
    let host = String(first[..<colonIdx]).trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    let portStr = String(first[first.index(after: colonIdx)...])
    guard !host.isEmpty, let port = Int(portStr), (1...65535).contains(port) else {
      throw NSError(domain: "NimChatroom", code: -11, userInfo: [NSLocalizedDescriptionKey: "云信没有返回有效的聊天室地址"])
    }
    return (host, port)
  }

  static func extractOnlineMemberNum(_ buffer: Data, depth: Int) -> Int? {
    if buffer.isEmpty || depth > 4 { return nil }
    guard let count = NimProtocol.readVarint(buffer, offset: 0, length: buffer.count),
          count.value <= 1024 else {
      return nil
    }
    var offset = count.size
    var props: [Int: Data] = [:]
    for _ in 0 ..< count.value {
      guard let key = NimProtocol.readVarint(buffer, offset: offset, length: buffer.count) else { return nil }
      offset += key.size
      guard let len = NimProtocol.readVarint(buffer, offset: offset, length: buffer.count) else { return nil }
      offset += len.size
      if offset + len.value > buffer.count { return nil }
      props[key.value] = buffer.subdata(in: offset ..< (offset + len.value))
      offset += len.value
    }
    if let raw = props[101], let str = String(data: raw, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
       str.count <= 10, str.allSatisfy(\.isNumber), let num = Int(str) {
      return num
    }
    for (_, val) in props {
      if let nested = extractOnlineMemberNum(val, depth: depth + 1) { return nested }
    }
    return nil
  }
}
