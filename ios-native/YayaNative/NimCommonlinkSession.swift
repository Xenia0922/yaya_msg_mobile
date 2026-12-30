import Darwin
import Foundation

final class NimTcpSocket {
  private let lock = NSLock()
  private let sendLock = NSLock()
  private var fd: Int32 = -1

  var isOpen: Bool {
    lock.lock()
    defer { lock.unlock() }
    return fd >= 0
  }

  func connect(host: String, port: Int, timeoutMs: Int32 = 12_000) throws {
    var hints = addrinfo(
      ai_flags: 0,
      ai_family: AF_UNSPEC,
      ai_socktype: SOCK_STREAM,
      ai_protocol: IPPROTO_TCP,
      ai_addrlen: 0,
      ai_canonname: nil,
      ai_addr: nil,
      ai_next: nil
    )
    var res: UnsafeMutablePointer<addrinfo>?
    let status = getaddrinfo(host, String(port), &hints, &res)
    guard status == 0, let firstInfo = res else {
      let msg = String(cString: gai_strerror(status))
      throw NSError(domain: "NimTcpSocket", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "DNS 解析失败: \(msg)"])
    }
    defer { freeaddrinfo(firstInfo) }

    var lastError: Int32 = ECONNREFUSED
    var current: UnsafeMutablePointer<addrinfo>? = firstInfo
    while let info = current {
      let sock = Darwin.socket(info.pointee.ai_family, info.pointee.ai_socktype, info.pointee.ai_protocol)
      if sock >= 0 {
        var one: Int32 = 1
        _ = setsockopt(sock, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
        _ = setsockopt(sock, SOL_SOCKET, SO_KEEPALIVE, &one, socklen_t(MemoryLayout<Int32>.size))
        _ = setsockopt(sock, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

        let flags = fcntl(sock, F_GETFL, 0)
        _ = fcntl(sock, F_SETFL, flags | O_NONBLOCK)

        let rc = Darwin.connect(sock, info.pointee.ai_addr, info.pointee.ai_addrlen)
        var connectedOk = (rc == 0)
        if !connectedOk && errno == EINPROGRESS {
          var pfd = pollfd(fd: sock, events: Int16(POLLOUT), revents: 0)
          let pr = Darwin.poll(&pfd, 1, timeoutMs)
          if pr > 0 {
            var soErr: Int32 = 0
            var soLen = socklen_t(MemoryLayout<Int32>.size)
            getsockopt(sock, SOL_SOCKET, SO_ERROR, &soErr, &soLen)
            if soErr == 0 {
              connectedOk = true
            } else {
              lastError = soErr
            }
          } else {
            lastError = ETIMEDOUT
          }
        } else if !connectedOk {
          lastError = errno
        }

        if connectedOk {
          _ = fcntl(sock, F_SETFL, flags)
          lock.lock()
          self.fd = sock
          lock.unlock()
          return
        }
        Darwin.close(sock)
      }
      current = info.pointee.ai_next
    }
    throw NSError(domain: "NimTcpSocket", code: Int(lastError), userInfo: [NSLocalizedDescriptionKey: "TCP 连接失败 (\(host):\(port), errno=\(lastError))"])
  }

  func writeAll(_ data: Data) throws {
    guard !data.isEmpty else { return }
    sendLock.lock()
    defer { sendLock.unlock() }
    lock.lock()
    let currentFd = fd
    lock.unlock()
    guard currentFd >= 0 else {
      throw NSError(domain: "NimTcpSocket", code: -1, userInfo: [NSLocalizedDescriptionKey: "连接已关闭"])
    }
    try data.withUnsafeBytes { rawBuf in
      guard let base = rawBuf.baseAddress else { return }
      var written = 0
      while written < data.count {
        let n = Darwin.send(currentFd, base.advanced(by: written), data.count - written, 0)
        if n <= 0 {
          if errno == EINTR { continue }
          throw NSError(domain: "NimTcpSocket", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "发送数据失败 (errno=\(errno))"])
        }
        written += n
      }
    }
  }

  /// Returns `nil` on timeout, empty `Data` on EOF, or non-empty bytes received.
  func readChunk(maxBytes: Int = 8192, timeoutMs: Int32 = 1_000) throws -> Data? {
    lock.lock()
    let currentFd = fd
    lock.unlock()
    guard currentFd >= 0 else { return Data() }

    var pfd = pollfd(fd: currentFd, events: Int16(POLLIN), revents: 0)
    let pr = Darwin.poll(&pfd, 1, timeoutMs)
    if pr == 0 { return nil }
    if pr < 0 {
      if errno == EINTR { return nil }
      throw NSError(domain: "NimTcpSocket", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "读取等待失败 (errno=\(errno))"])
    }
    var buf = [UInt8](repeating: 0, count: maxBytes)
    let n = Darwin.recv(currentFd, &buf, maxBytes, 0)
    if n == 0 { return Data() }
    if n < 0 {
      if errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK { return nil }
      throw NSError(domain: "NimTcpSocket", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "读取失败 (errno=\(errno))"])
    }
    return Data(buf[0 ..< n])
  }

  func close() {
    lock.lock()
    let currentFd = fd
    fd = -1
    lock.unlock()
    if currentFd >= 0 {
      _ = Darwin.shutdown(currentFd, SHUT_RDWR)
      Darwin.close(currentFd)
    }
  }

  static func systemIpv4(for host: String) -> String {
    var hints = addrinfo(
      ai_flags: 0,
      ai_family: AF_INET,
      ai_socktype: SOCK_STREAM,
      ai_protocol: IPPROTO_TCP,
      ai_addrlen: 0,
      ai_canonname: nil,
      ai_addr: nil,
      ai_next: nil
    )
    var res: UnsafeMutablePointer<addrinfo>?
    guard getaddrinfo(host, nil, &hints, &res) == 0, let first = res else { return "" }
    defer { freeaddrinfo(first) }
    var addr = first.pointee.ai_addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr }
    var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
    guard inet_ntop(AF_INET, &addr, &buf, socklen_t(INET_ADDRSTRLEN)) != nil else { return "" }
    return String(cString: buf)
  }
}

final class NimCommonlinkSession {
  private static let maxFrameSize = 4 * 1024 * 1024
  private static let maxBufferSize = 8 * 1024 * 1024
  private static let defaultHeartbeatIntervalMs: Int64 = 15_000
  private static let minHeartbeatTimeoutMs: Int64 = 90_000

  private struct PendingKey: Hashable {
    let serviceId: UInt8
    let commandId: UInt8
    let serial: UInt16

    init?(serviceId: Int, commandId: Int, serial: Int) {
      guard let sid = UInt8(exactly: serviceId),
            let cid = UInt8(exactly: commandId),
            let ser = UInt16(exactly: serial) else {
        return nil
      }
      self.serviceId = sid
      self.commandId = cid
      self.serial = ser
    }
  }

  private final class Pending {
    let deadlineMs: Int64
    let resolve: (NimProtocol.Packet) -> Void
    let reject: (Error) -> Void
    init(deadlineMs: Int64, resolve: @escaping (NimProtocol.Packet) -> Void, reject: @escaping (Error) -> Void) {
      self.deadlineMs = deadlineMs
      self.resolve = resolve
      self.reject = reject
    }
  }

  private let host: String
  private let port: Int
  private let loginPacket: Data
  private let loginPacketProvider: (() -> Data)?
  private let loginServiceId: Int
  private let loginCommandId: Int
  private let tag: String
  private let onConnected: () -> Void
  private let onPacket: (NimProtocol.Packet) -> Void
  private let onStatus: (String, String?) -> Void
  private let onLoginError: ((Int) -> Bool)?
  private let onSyncPacket: ((NimProtocol.Packet) -> Void)?
  private let embedLoginInHandshake: Bool
  private let endpoints: [(String, Int)]

  private let lock = NSLock()
  private let writeLock = NSLock()
  private var stopped = true
  private var loggedIn = false
  private var attemptHadSession = false
  private var sessionConnectedAtMs: Int64 = 0
  private var lastRxAtMs: Int64 = 0
  private var heartbeatIntervalMs: Int64 = defaultHeartbeatIntervalMs
  private var serial = 1
  private var socket: NimTcpSocket?
  private var encryptor: NimProtocol.Rc4Stream?
  private var decryptor: NimProtocol.Rc4Stream?
  private var pending: [PendingKey: Pending] = [:]
  private var reconnectAttempt = 0
  private var fastRetryRequested = false
  private var kickBackoffMs: Int64 = 0
  private var kickBackoffUntilMs: Int64 = 0
  private var sleepingInBackoff = false
  private var wakeRequested = false
  private var resetBackoffOnWake = false
  private var workerQueue: DispatchQueue

  init(
    host: String,
    port: Int,
    loginPacket: Data,
    loginServiceId: Int,
    loginCommandId: Int,
    tag: String,
    onConnected: @escaping () -> Void,
    onPacket: @escaping (NimProtocol.Packet) -> Void,
    onStatus: @escaping (String, String?) -> Void,
    embedLoginInHandshake: Bool = true,
    endpoints: [(String, Int)]? = nil,
    loginPacketProvider: (() -> Data)? = nil,
    onLoginError: ((Int) -> Bool)? = nil,
    onSyncPacket: ((NimProtocol.Packet) -> Void)? = nil
  ) {
    self.host = host
    self.port = port
    self.loginPacket = loginPacket
    self.loginPacketProvider = loginPacketProvider
    self.loginServiceId = loginServiceId
    self.loginCommandId = loginCommandId
    self.tag = tag
    self.onConnected = onConnected
    self.onPacket = onPacket
    self.onStatus = onStatus
    self.onLoginError = onLoginError
    self.onSyncPacket = onSyncPacket
    self.embedLoginInHandshake = embedLoginInHandshake
    self.endpoints = (endpoints?.isEmpty == false) ? endpoints! : [(host, port)]
    self.workerQueue = DispatchQueue(label: "com.yk1z.yayamsg.nim.\(tag).\(UUID().uuidString)", qos: .utility)
  }

  func setHeartbeatIntervalMs(_ ms: Int64) {
    lock.lock()
    heartbeatIntervalMs = max(10_000, ms)
    lock.unlock()
  }

  private func currentHeartbeatIntervalMs() -> Int64 {
    lock.lock()
    defer { lock.unlock() }
    return max(10_000, heartbeatIntervalMs)
  }

  func nudgeReconnect(resetBackoff: Bool = false, forceAfterKick: Bool = false) {
    lock.lock()
    defer { lock.unlock() }
    guard !stopped && !loggedIn else { return }
    let nowMs = NimProtocol.nowMs()
    if forceAfterKick {
      kickBackoffUntilMs = 0
      kickBackoffMs = 0
    } else if nowMs < kickBackoffUntilMs {
      return
    }
    if resetBackoff {
      resetBackoffOnWake = true
    }
    if sleepingInBackoff {
      wakeRequested = true
    }
  }

  func applyKickBackoff(_ delayMs: Int64) {
    lock.lock()
    let clamped = max(delayMs, Int64(1_000))
    fastRetryRequested = false
    kickBackoffMs = max(kickBackoffMs, clamped)
    kickBackoffUntilMs = max(kickBackoffUntilMs, NimProtocol.nowMs() + clamped)
    lock.unlock()
  }

  func requestFastRetry() {
    lock.lock()
    fastRetryRequested = true
    lock.unlock()
  }

  func forceClose() {
    lock.lock()
    let sock = socket
    lock.unlock()
    sock?.close()
  }

  var connected: Bool {
    lock.lock()
    defer { lock.unlock() }
    return !stopped && loggedIn && encryptor != nil && (socket?.isOpen == true)
  }

  private func post(_ block: @escaping () -> Void) {
    DispatchQueue.main.async(execute: block)
  }

  private func nextSerialLocked() -> Int {
    let val = serial
    serial = (val >= 32767) ? 1 : (val + 1)
    return val
  }

  func connect() {
    lock.lock()
    if !stopped {
      lock.unlock()
      return
    }
    stopped = false
    reconnectAttempt = 0
    lock.unlock()
    workerQueue.async { [weak self] in
      self?.runLoop()
    }
  }

  func destroy() {
    lock.lock()
    stopped = true
    loggedIn = false
    let sock = socket
    socket = nil
    encryptor = nil
    decryptor = nil
    lock.unlock()
    sock?.close()
    rejectPending(NSError(domain: "NimCommonlink", code: -1, userInfo: [NSLocalizedDescriptionKey: "云信连接已关闭"]))
  }

  func request(serviceId: Int, commandId: Int, body: Data, timeoutMs: Int64 = 12_000) throws -> NimProtocol.Packet {
    let sem = DispatchSemaphore(value: 0)
    var resultPacket: NimProtocol.Packet?
    var failureError: Error?
    let packetSerial: Int
    let key: PendingKey

    writeLock.lock()
    do {
      defer { writeLock.unlock() }
      lock.lock()
      guard !stopped, loggedIn, let sock = socket, let enc = encryptor else {
        lock.unlock()
        throw NSError(domain: "NimCommonlink", code: -2, userInfo: [NSLocalizedDescriptionKey: "云信连接尚未就绪"])
      }
      packetSerial = nextSerialLocked()
      guard let pendingKey = PendingKey(serviceId: serviceId, commandId: commandId, serial: packetSerial) else {
        lock.unlock()
        throw NSError(domain: "NimCommonlink", code: -2, userInfo: [NSLocalizedDescriptionKey: "\(tag) 请求参数超出协议范围（\(serviceId)/\(commandId)）"])
      }
      key = pendingKey
      let packet = NimProtocol.makePacket(serviceId: serviceId, commandId: commandId, serial: packetSerial, body: body)
      let encrypted = enc.apply(packet)
      pending[key] = Pending(
        deadlineMs: NimProtocol.nowMs() + timeoutMs,
        resolve: { p in resultPacket = p; sem.signal() },
        reject: { e in failureError = e; sem.signal() }
      )
      lock.unlock()

      do {
        try sock.writeAll(encrypted)
      } catch {
        lock.lock()
        pending.removeValue(forKey: key)
        lock.unlock()
        throw error
      }
    }

    let waitResult = sem.wait(timeout: .now() + .milliseconds(Int(timeoutMs + 500)))
    if waitResult == .timedOut {
      lock.lock()
      pending.removeValue(forKey: key)
      lock.unlock()
      throw NSError(domain: "NimCommonlink", code: -3, userInfo: [NSLocalizedDescriptionKey: "\(tag) 请求超时（\(serviceId)/\(commandId)）"])
    }
    if let err = failureError { throw err }
    guard let pkt = resultPacket else {
      throw NSError(domain: "NimCommonlink", code: -4, userInfo: [NSLocalizedDescriptionKey: "\(tag) 请求无应答（\(serviceId)/\(commandId)）"])
    }
    return pkt
  }

  private func rejectPending(_ error: Error) {
    lock.lock()
    let snapshot = Array(pending.values)
    pending.removeAll()
    lock.unlock()
    for p in snapshot { p.reject(error) }
  }

  private func buildTargets() -> [(String, Int)] {
    var ordered: [(String, Int)] = []
    var seen = Set<String>()
    func addUnique(_ h: String, _ p: Int) {
      let key = "\(h):\(p)"
      if !h.isEmpty && (1...65535).contains(p) && seen.insert(key).inserted {
        ordered.append((h, p))
      }
    }
    for (epHost, epPort) in endpoints {
      let sysIp = NimTcpSocket.systemIpv4(for: epHost)
      let synthetic = !sysIp.isEmpty && NimProtocol.isSyntheticOrBogonIpv4(sysIp)
      if synthetic || sysIp.isEmpty {
        if let realIp = NimProtocol.resolveRealIpv4(epHost), !realIp.isEmpty {
          addUnique(realIp, epPort)
        }
        addUnique(epHost, epPort)
      } else {
        // System DNS already resolved a valid public IPv4; skip blocking DoH queries.
        addUnique(epHost, epPort)
      }
    }
    return ordered
  }

  private func isStopped() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopped
  }

  private func runLoop() {
    while !isStopped() {
      let targets = buildTargets()
      var roundError: Error?
      var hadSession = false
      for (idx, target) in targets.enumerated() {
        if isStopped() { break }
        lock.lock()
        loggedIn = false
        attemptHadSession = false
        lock.unlock()
        do {
          if idx == 0 { post { [weak self] in self?.onStatus("connecting", nil) } }
          let established = try openConnection(targetHost: target.0, targetPort: target.1)
          if established { hadSession = true }
          roundError = nil
          break
        } catch {
          lock.lock()
          let wasLoggedIn = attemptHadSession
          let fastNow = fastRetryRequested
          let kickPending = kickBackoffMs > 0
          loggedIn = false
          attemptHadSession = false
          lock.unlock()
          roundError = error
          if isStopped() { break }
          if wasLoggedIn {
            hadSession = true
            break
          }
          if fastNow || kickPending {
            break
          }
        }
      }
      if isStopped() { break }
      lock.lock()
      loggedIn = false
      let fastRetry = fastRetryRequested
      fastRetryRequested = false
      let pendingKickDelay = kickBackoffMs
      kickBackoffMs = 0
      let sessionDurationMs: Int64 = sessionConnectedAtMs > 0 ? (NimProtocol.nowMs() - sessionConnectedAtMs) : 0
      sessionConnectedAtMs = 0
      lock.unlock()
      if let err = roundError {
        let msg = "\(tag): \(err.localizedDescription)"
        post { [weak self] in self?.onStatus("error", msg) }
      }
      rejectPending(NSError(domain: "NimCommonlink", code: -5, userInfo: [NSLocalizedDescriptionKey: "\(tag) 连接已断开"]))
      post { [weak self] in self?.onStatus("reconnecting", nil) }
      if fastRetry {
        reconnectAttempt = 0
      } else if hadSession && sessionDurationMs >= 15_000 && pendingKickDelay <= 0 {
        reconnectAttempt = 0
      }
      let baseDelay: Int64 = fastRetry ? 400 : Int64(min(30_000, 1_000 * (1 << min(reconnectAttempt, 5))))
      let delayMs: Int64 = pendingKickDelay > 0 ? max(baseDelay, pendingKickDelay) : baseDelay
      if !fastRetry { reconnectAttempt += 1 }
      var slept: Int64 = 0
      lock.lock()
      if pendingKickDelay > 0 {
        kickBackoffUntilMs = max(kickBackoffUntilMs, NimProtocol.nowMs() + delayMs)
      }
      wakeRequested = false
      sleepingInBackoff = true
      lock.unlock()
      while slept < delayMs && !isStopped() {
        lock.lock()
        let woken = wakeRequested
        if woken {
          wakeRequested = false
          if resetBackoffOnWake {
            resetBackoffOnWake = false
            reconnectAttempt = 0
          }
        }
        lock.unlock()
        if woken { break }
        Thread.sleep(forTimeInterval: 0.2)
        slept += 200
      }
      lock.lock()
      sleepingInBackoff = false
      if NimProtocol.nowMs() >= kickBackoffUntilMs {
        kickBackoffUntilMs = 0
      }
      lock.unlock()
    }
    post { [weak self] in self?.onStatus("disconnected", nil) }
  }

  private func makeHandshake(_ rc4Key: Data, activeLoginPacket: Data) throws -> Data {
    var payload = NimProtocol.encodeBytes(rc4Key)
    if embedLoginInHandshake { payload.append(activeLoginPacket) }
    var body = NimProtocol.littleEndianInt32(Int32(NimProtocol.rsaKeyVersion))
    body.append(try NimProtocol.encryptHandshakePayload(payload))
    return NimProtocol.makePacket(serviceId: 1, commandId: 1, serial: 0, body: body)
  }

  private func openConnection(targetHost: String, targetPort: Int) throws -> Bool {
    let rc4Key = NimProtocol.randomBytes(16)
    let activeLoginPacket = loginPacketProvider?() ?? loginPacket
    let handshake = try makeHandshake(rc4Key, activeLoginPacket: activeLoginPacket)
    let localEnc = NimProtocol.Rc4Stream(key: rc4Key)
    let localDec = NimProtocol.Rc4Stream(key: rc4Key)
    var becameLoggedIn = false

    let sock = NimTcpSocket()
    defer {
      sock.close()
      lock.lock()
      loggedIn = false
      if socket === sock {
        socket = nil
        encryptor = nil
        decryptor = nil
      }
      lock.unlock()
    }

    try sock.connect(host: targetHost, port: targetPort, timeoutMs: 12_000)
    if isStopped() { return false }

    lock.lock()
    socket = sock
    encryptor = localEnc
    decryptor = localDec
    lastRxAtMs = NimProtocol.nowMs()
    lock.unlock()

    writeLock.lock()
    do {
      defer { writeLock.unlock() }
      try sock.writeAll(handshake)
    }

    var buffer = Data()
    var loginSent = false
    var lastHeartbeat = NimProtocol.nowMs()

    while !isStopped() {
      let now = NimProtocol.nowMs()
      let hbInterval = currentHeartbeatIntervalMs()
      let hbTimeoutMs = max(hbInterval * 3, Self.minHeartbeatTimeoutMs)
      lock.lock()
      let isLoggedIn = loggedIn
      let rxAt = lastRxAtMs
      lock.unlock()
      if isLoggedIn && rxAt > 0 && now - rxAt > hbTimeoutMs {
        sock.close()
        throw NSError(domain: "NimCommonlink", code: -10, userInfo: [NSLocalizedDescriptionKey: "\(tag) 心跳超时，强制重连"])
      }
      if now - lastHeartbeat >= hbInterval {
        writeLock.lock()
        do {
          defer { writeLock.unlock() }
          lock.lock()
          let hbData: Data?
          if loggedIn, socket === sock, let enc = encryptor {
            lastHeartbeat = now
            hbData = enc.apply(NimProtocol.makePacket(serviceId: 1, commandId: 2, serial: nextSerialLocked()))
          } else {
            hbData = nil
          }
          lock.unlock()
          if let hb = hbData { try sock.writeAll(hb) }
        }
      }

      var expired: [Pending] = []
      lock.lock()
      for (k, v) in pending where v.deadlineMs < now {
        expired.append(v)
        pending.removeValue(forKey: k)
      }
      lock.unlock()
      for p in expired {
        p.reject(NSError(domain: "NimCommonlink", code: -6, userInfo: [NSLocalizedDescriptionKey: "\(tag) 请求超时"]))
      }

      guard let chunk = try sock.readChunk(maxBytes: 8192, timeoutMs: 1_000) else {
        continue
      }
      if chunk.isEmpty {
        throw NSError(domain: "NimCommonlink", code: -7, userInfo: [NSLocalizedDescriptionKey: "\(tag) 连接已断开"])
      }
      lock.lock()
      lastRxAtMs = NimProtocol.nowMs()
      lock.unlock()
      if chunk.count > Self.maxBufferSize || buffer.count > Self.maxBufferSize - chunk.count {
        throw NSError(domain: "NimCommonlink", code: -8, userInfo: [NSLocalizedDescriptionKey: "\(tag) 接收缓冲区溢出（\(buffer.count + chunk.count)B）"])
      }
      buffer.append(localDec.apply(chunk))

      while true {
        guard let length = NimProtocol.readVarint(buffer, offset: 0, length: buffer.count) else { break }
        if length.value < 5 || length.value > Self.maxFrameSize {
          throw NSError(domain: "NimCommonlink", code: -9, userInfo: [NSLocalizedDescriptionKey: "\(tag) 非法帧长度：\(length.value)"])
        }
        let frameSize = length.size + length.value
        if frameSize <= 0 || frameSize > Self.maxBufferSize {
          throw NSError(domain: "NimCommonlink", code: -9, userInfo: [NSLocalizedDescriptionKey: "\(tag) 非法帧总大小：\(frameSize)"])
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
            throw NSError(domain: "NimCommonlink", code: packet.resultCode, userInfo: [NSLocalizedDescriptionKey: "\(tag) 握手失败：\(packet.resultCode)"])
          }
          if !loginSent {
            loginSent = true
            writeLock.lock()
            do {
              defer { writeLock.unlock() }
              lock.lock()
              let encLogin = (socket === sock) ? encryptor?.apply(activeLoginPacket) : nil
              lock.unlock()
              if let data = encLogin { try sock.writeAll(data) }
            }
          }
        } else if packet.serviceId == loginServiceId && packet.commandId == loginCommandId {
          if packet.resultCode != 200 {
            let switched = onLoginError?(packet.resultCode) ?? false
            if switched {
              requestFastRetry()
            }
            throw NSError(domain: "NimCommonlink", code: packet.resultCode, userInfo: [NSLocalizedDescriptionKey: "\(tag) 登录失败：\(packet.resultCode)"])
          }
          lock.lock()
          let shouldFire = !loggedIn
          if shouldFire {
            loggedIn = true
            attemptHadSession = true
            becameLoggedIn = true
            sessionConnectedAtMs = NimProtocol.nowMs()
            reconnectAttempt = 0
            kickBackoffUntilMs = 0
          }
          lock.unlock()
          if shouldFire {
            post { [weak self] in self?.onConnected() }
          }
        } else {
          if let key = PendingKey(serviceId: packet.serviceId, commandId: packet.commandId, serial: packet.serial) {
            lock.lock()
            let waiting = pending.removeValue(forKey: key)
            lock.unlock()
            if let waiting {
              waiting.resolve(packet)
              continue
            }
          }
          onSyncPacket?(packet)
          let captured = packet
          post { [weak self] in self?.onPacket(captured) }
        }
      }
    }
    return becameLoggedIn
  }
}
