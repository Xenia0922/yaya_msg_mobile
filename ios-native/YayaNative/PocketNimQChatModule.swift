import Foundation
import React
import UIKit

@objc(PocketNimQChat)
final class PocketNimQChatModule: RCTEventEmitter {
  private final class ClientListenerProxy: NimQChatClientListener {
    private weak var owner: PocketNimQChatModule?
    private let generation: UInt64

    init(owner: PocketNimQChatModule, generation: UInt64) {
      self.owner = owner
      self.generation = generation
    }

    func onQChatStatus(state: String, detail: String?) {
      owner?.handleQChatStatus(generation: generation, state: state, detail: detail)
    }

    func onQChatMessage(_ message: NimQChatMessage) {
      owner?.handleQChatMessage(generation: generation, message)
    }

    func onQChatCustomNotification(_ notification: NimCustomNotification) {
      owner?.handleQChatCustomNotification(generation: generation, notification)
    }

    func onQChatNimStatus(state: String, detail: String?) {
      owner?.handleQChatNimStatus(generation: generation, state: state, detail: detail)
    }
  }

  private let stateLock = NSLock()
  private let rpcQueue = DispatchQueue(label: "com.yk1z.yayamsg.nim.qchat.rpc", qos: .userInitiated, attributes: .concurrent)
  private var hasListeners = false
  private var client: NimQChatClient?
  private var clientListenerProxy: ClientListenerProxy?
  private var clientGeneration: UInt64 = 0
  private var connectResolve: RCTPromiseResolveBlock?
  private var connectReject: RCTPromiseRejectBlock?
  private var lastQChatState = "idle"
  private var lastNimState = "idle"
  private var transientErrorCount = 0
  private var fgObserver: NSObjectProtocol?

  override init() {
    super.init()
    fgObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.willEnterForegroundNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      guard let self else { return }
      self.stateLock.lock()
      let activeClient = self.client
      self.stateLock.unlock()
      activeClient?.nudgeReconnect(resetBackoff: true)
    }
  }

  deinit {
    if let obs = fgObserver {
      NotificationCenter.default.removeObserver(obs)
      fgObserver = nil
    }
  }

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return false
  }

  override func supportedEvents() -> [String] {
    return [
      "PocketNimQChat:status",
      "PocketNimQChat:nimStatus",
      "PocketNimQChat:customNotification",
      "PocketNimQChat:message",
    ]
  }

  override func startObserving() {
    stateLock.lock()
    hasListeners = true
    stateLock.unlock()
  }

  override func stopObserving() {
    stateLock.lock()
    hasListeners = false
    stateLock.unlock()
  }

  private func emit(_ event: String, _ body: [String: Any]) {
    stateLock.lock()
    let listening = hasListeners
    stateLock.unlock()
    guard listening else { return }
    sendEvent(withName: event, body: body)
  }

  private func isTransientDisconnectDuringConnect(_ detail: String?) -> Bool {
    let msg = detail ?? ""
    if msg.contains("登录失败") || msg.contains("握手失败") || msg.contains("地址") { return false }
    return msg.contains("云信连接尚未就绪") ||
      msg.contains("云信尚未登录完成") ||
      msg.contains("连接已断开") ||
      msg.contains("请求超时") ||
      msg.contains("Socket") ||
      msg.contains("EOF")
  }

  private func isCurrentGeneration(_ generation: UInt64) -> Bool {
    stateLock.lock()
    let ok = client != nil && clientGeneration == generation
    stateLock.unlock()
    return ok
  }

  private func handleQChatStatus(generation: UInt64, state: String, detail: String?) {
    stateLock.lock()
    guard client != nil && clientGeneration == generation else {
      stateLock.unlock()
      return
    }
    let prev = lastQChatState
    var normalized = state
    if state == "error" && connectResolve != nil && transientErrorCount < 2 && isTransientDisconnectDuringConnect(detail) {
      transientErrorCount += 1
      normalized = "reconnecting"
    }
    lastQChatState = normalized
    if normalized == "connected" { transientErrorCount = 0 }
    var res: RCTPromiseResolveBlock?
    var rej: RCTPromiseRejectBlock?
    if normalized == "connected" || normalized == "error" || normalized == "disconnected" {
      res = connectResolve
      rej = connectReject
      connectResolve = nil
      connectReject = nil
    }
    let shouldEmit = !(normalized == "disconnected" && prev == "disconnected")
    stateLock.unlock()

    switch normalized {
    case "connected":
      res?(true)
    case "error":
      rej?("E_CONNECT", detail ?? "成员房间连接失败", nil)
    case "disconnected":
      rej?("E_CONNECT", detail ?? "成员房间连接已断开", nil)
    default:
      break
    }

    if shouldEmit {
      emit("PocketNimQChat:status", ["state": normalized, "detail": detail ?? ""])
    }
  }

  private func handleQChatNimStatus(generation: UInt64, state: String, detail: String?) {
    stateLock.lock()
    guard client != nil && clientGeneration == generation else {
      stateLock.unlock()
      return
    }
    let prev = lastNimState
    lastNimState = state
    let shouldEmit = !(state == "disconnected" && prev == "disconnected")
    stateLock.unlock()
    if shouldEmit {
      emit("PocketNimQChat:nimStatus", ["state": state, "detail": detail ?? ""])
    }
  }

  private func handleQChatCustomNotification(generation: UInt64, _ notification: NimCustomNotification) {
    guard isCurrentGeneration(generation) else { return }
    emit("PocketNimQChat:customNotification", [
      "type": notification.type,
      "fromAccount": notification.fromAccount,
      "toAccount": notification.toAccount,
      "content": notification.content,
      "idServer": notification.idServer,
      "receivedAt": Double(NimProtocol.nowMs()),
    ])
  }

  private func messageToDict(_ message: NimQChatMessage) -> [String: Any] {
    let msgType: String
    switch message.type {
    case 0: msgType = "text"
    case 1: msgType = "IMAGE"
    case 2: msgType = "AUDIO"
    case 3: msgType = "VIDEO"
    case 4: msgType = "LOCATION"
    case 5: msgType = "NOTIFICATION"
    case 6: msgType = "FILE"
    case 10: msgType = "TIP"
    case 100: msgType = "qchatCustom"
    default: msgType = String(message.type)
    }
    return [
      "serverId": message.serverId,
      "channelId": message.channelId,
      "fromAccount": message.fromAccount,
      "fromNick": message.fromNick,
      "time": Double(message.time),
      "type": message.type,
      "msgType": msgType,
      "body": message.body,
      "attachment": message.attachment,
      "ext": message.ext,
      "msgIdClient": message.msgIdClient,
      "msgIdServer": message.msgIdServer,
    ]
  }

  private func handleQChatMessage(generation: UInt64, _ message: NimQChatMessage) {
    guard isCurrentGeneration(generation) else { return }
    emit("PocketNimQChat:message", messageToDict(message))
  }

  @objc(connect:account:token:resolver:rejecter:)
  func connect(
    _ appKey: String,
    account: String,
    token: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !appKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          !account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      reject("E_PARAM", "缺少 appKey/account/token", nil)
      return
    }
    stateLock.lock()
    let oldClient = client
    let oldReject = connectReject
    clientGeneration &+= 1
    let proxy = ClientListenerProxy(owner: self, generation: clientGeneration)
    let next = NimQChatClient(appKey: appKey, account: account, token: token, listener: proxy)
    clientListenerProxy = proxy
    client = next
    connectResolve = resolve
    connectReject = reject
    transientErrorCount = 0
    lastQChatState = "connecting"
    lastNimState = "connecting"
    stateLock.unlock()

    oldClient?.destroy()
    oldReject?("E_CANCELLED", "已重连", nil)
    next.connect()
  }

  @objc(subscribe:resolver:rejecter:)
  func subscribe(
    _ serverId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    stateLock.lock()
    let active = client
    stateLock.unlock()
    guard let active else {
      resolve(false)
      return
    }
    rpcQueue.async {
      resolve(active.subscribeServer(serverId))
    }
  }

  @objc(subscribeBatch:resolver:rejecter:)
  func subscribeBatch(
    _ serverIds: [String],
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    stateLock.lock()
    let active = client
    stateLock.unlock()
    guard let active else {
      resolve(false)
      return
    }
    let clean = serverIds.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    guard !clean.isEmpty else {
      resolve(false)
      return
    }
    rpcQueue.async {
      resolve(active.subscribeServers(clean))
    }
  }

  @objc(send:channelId:text:extJson:resolver:rejecter:)
  func send(
    _ serverId: String,
    channelId: String,
    text: String,
    extJson: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    stateLock.lock()
    let active = client
    stateLock.unlock()
    guard let active else {
      reject("E_STATE", "成员房间尚未连接", nil)
      return
    }
    rpcQueue.async {
      do {
        resolve(try active.sendText(serverId: serverId, channelId: channelId, text: text, extJson: extJson))
      } catch {
        reject("E_SEND", error.localizedDescription, error)
      }
    }
  }

  @objc(sendCustom:channelId:attachment:extJson:resolver:rejecter:)
  func sendCustom(
    _ serverId: String,
    channelId: String,
    attachment: String,
    extJson: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    stateLock.lock()
    let active = client
    stateLock.unlock()
    guard let active else {
      reject("E_STATE", "成员房间尚未连接", nil)
      return
    }
    rpcQueue.async {
      do {
        resolve(try active.sendCustom(serverId: serverId, channelId: channelId, attachment: attachment, extJson: extJson))
      } catch {
        reject("E_SEND", error.localizedDescription, error)
      }
    }
  }

  @objc(getHistoryMessages:channelId:beginTime:endTime:excludeMsgId:limit:reverse:resolver:rejecter:)
  func getHistoryMessages(
    _ serverId: String,
    channelId: String,
    beginTime: Double,
    endTime: Double,
    excludeMsgId: String?,
    limit: Int,
    reverse: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    stateLock.lock()
    let active = client
    stateLock.unlock()
    guard let active else {
      reject("E_STATE", "成员房间尚未连接", nil)
      return
    }
    let maxSafeJsInteger: Double = 9007199254740991.0
    guard beginTime.isFinite, endTime.isFinite, beginTime >= 0, endTime >= 0,
          beginTime <= maxSafeJsInteger, endTime <= maxSafeJsInteger,
          beginTime.rounded(.towardZero) == beginTime, endTime.rounded(.towardZero) == endTime else {
      reject("E_PARAM", "成员房间历史查询参数无效", nil)
      return
    }
    let beginMs = Int64(beginTime)
    let endMs = Int64(endTime)
    guard endMs == 0 || beginMs <= endMs else {
      reject("E_PARAM", "成员房间历史查询参数无效", nil)
      return
    }
    let safeLimit = min(100, max(1, limit))
    rpcQueue.async {
      do {
        let messages = try active.getHistoryMessages(
          serverId: serverId,
          channelId: channelId,
          beginTime: beginMs,
          endTime: endMs,
          excludeMsgId: excludeMsgId,
          limit: safeLimit,
          reverse: reverse
        )
        resolve(messages.map { self.messageToDict($0) })
      } catch {
        let nsErr = error as NSError
        let code = nsErr.code == -2 ? "E_PARAM" : "E_HISTORY"
        reject(code, error.localizedDescription, error)
      }
    }
  }

  @objc(getRTCChannelOnlineMembers:channelId:resolver:rejecter:)
  func getRTCChannelOnlineMembers(
    _ serverId: String,
    channelId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    stateLock.lock()
    let active = client
    stateLock.unlock()
    guard let active else {
      reject("E_STATE", "成员房间尚未连接", nil)
      return
    }
    rpcQueue.async {
      do {
        let members = try active.getRTCChannelOnlineMembers(serverId: serverId, channelId: channelId)
        let arr: [[String: Any]] = members.map { m in
          [
            "serverId": m.serverId,
            "accid": m.accid,
            "nick": m.nick,
            "avatar": m.avatar,
            "custom": m.custom,
            "type": m.type,
            "joinTime": Double(m.joinTime),
            "valid": m.valid,
          ]
        }
        resolve(arr)
      } catch {
        reject("E_RTC_MEMBERS", error.localizedDescription, error)
      }
    }
  }

  @objc(status:rejecter:)
  func status(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    stateLock.lock()
    let active = client
    let qState = lastQChatState
    let nState = lastNimState
    stateLock.unlock()
    resolve([
      "state": active == nil ? "disconnected" : qState,
      "nimState": active == nil ? "disconnected" : nState,
      "connected": active?.isQChatConnected() == true,
      "nimConnected": active?.isNimConnected() == true,
    ])
  }

  @objc(disconnect)
  func disconnect() {
    stateLock.lock()
    let emitQ = lastQChatState != "disconnected"
    let emitN = lastNimState != "disconnected"
    lastQChatState = "disconnected"
    lastNimState = "disconnected"
    let oldClient = client
    clientGeneration &+= 1
    clientListenerProxy = nil
    client = nil
    let oldReject = connectReject
    connectResolve = nil
    connectReject = nil
    stateLock.unlock()

    oldClient?.destroy()
    oldReject?("E_CANCELLED", "已断开", nil)
    if emitQ { emit("PocketNimQChat:status", ["state": "disconnected", "detail": ""]) }
    if emitN { emit("PocketNimQChat:nimStatus", ["state": "disconnected", "detail": ""]) }
  }

  override func invalidate() {
    disconnect()
    super.invalidate()
  }
}
