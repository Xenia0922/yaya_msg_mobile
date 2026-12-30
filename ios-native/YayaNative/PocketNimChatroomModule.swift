import Foundation
import React

@objc(PocketNimChatroom)
final class PocketNimChatroomModule: RCTEventEmitter, NimChatroomClientListener {
  private static let defaultChannel = "live"
  private static let switchTimeoutSec: TimeInterval = 15.0

  private final class ChannelSlot {
    let key: String
    var client: NimChatroomClient?
    var roomId: String = ""
    var lastStatus: String = "idle"
    var lastStatusDetail: String?
    var connectResolve: RCTPromiseResolveBlock?
    var connectReject: RCTPromiseRejectBlock?

    var pendingClient: NimChatroomClient?
    var pendingRoomId: String = ""
    var switchResolve: RCTPromiseResolveBlock?
    var switchReject: RCTPromiseRejectBlock?
    var switchTimer: DispatchWorkItem?

    var sendCallbacks: [String: (RCTPromiseResolveBlock, RCTPromiseRejectBlock)] = [:]

    init(key: String) { self.key = key }
  }

  private let lock = NSLock()
  private let ioQueue = DispatchQueue(label: "com.yk1z.yayamsg.nim.chatroom.io", qos: .userInitiated)
  private let teardownQueue = DispatchQueue(label: "com.yk1z.yayamsg.nim.chatroom.teardown", qos: .utility)
  private var channels: [String: ChannelSlot] = [:]
  private var hasListeners = false

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return false
  }

  override func supportedEvents() -> [String] {
    return [
      "PocketNimChatroom:status",
      "PocketNimChatroom:channelStatus",
      "PocketNimChatroom:message",
      "PocketNimChatroom:channelMessage",
      "PocketNimChatroom:online",
      "PocketNimChatroom:sendResult",
    ]
  }

  override func startObserving() {
    lock.lock()
    hasListeners = true
    lock.unlock()
  }
  override func stopObserving() {
    lock.lock()
    hasListeners = false
    lock.unlock()
  }

  private func emit(_ event: String, _ body: [String: Any]) {
    lock.lock()
    let listening = hasListeners
    lock.unlock()
    guard listening else { return }
    sendEvent(withName: event, body: body)
  }

  private func getOrCreateSlotLocked(_ rawKey: String) -> ChannelSlot {
    let key = rawKey.trimmingCharacters(in: .whitespacesAndNewlines)
    let resolved = key.isEmpty ? Self.defaultChannel : key
    if let existing = channels[resolved] { return existing }
    let created = ChannelSlot(key: resolved)
    channels[resolved] = created
    return created
  }

  private func emitSlotStatus(_ key: String, roomId: String, state: String, detail: String?) {
    if key == Self.defaultChannel {
      emit("PocketNimChatroom:status", ["roomId": roomId, "state": state, "detail": detail ?? ""])
    } else {
      emit("PocketNimChatroom:channelStatus", [
        "channelKey": key,
        "roomId": roomId,
        "state": state,
        "detail": detail ?? "",
      ])
    }
  }

  private func stopAsync(_ client: NimChatroomClient?) {
    guard let client else { return }
    teardownQueue.async { client.stop() }
  }

  // MARK: - NimChatroomClientListener

  func onChatroomStatus(_ client: NimChatroomClient, state: String, detail: String?) {
    lock.lock()
    if let pendingSlot = channels.values.first(where: { $0.pendingClient === client }) {
      handlePendingStatusLocked(slot: pendingSlot, pendingOwner: client, state: state, detail: detail)
      return
    }
    guard let slot = channels.values.first(where: { $0.client === client }) else {
      lock.unlock()
      return
    }
    var res: RCTPromiseResolveBlock?
    var rej: RCTPromiseRejectBlock?
    if state == "connected" || state == "error" || state == "disconnected" {
      res = slot.connectResolve
      rej = slot.connectReject
      slot.connectResolve = nil
      slot.connectReject = nil
    }
    slot.lastStatus = state
    slot.lastStatusDetail = detail
    let key = slot.key
    let rid = slot.roomId
    lock.unlock()

    if state == "connected" { res?(true) }
    else if state == "error" { rej?("E_CONNECT", detail ?? "聊天室连接失败", nil) }
    else if state == "disconnected" { rej?("E_CONNECT", detail ?? "聊天室已断开", nil) }

    emitSlotStatus(key, roomId: rid, state: state, detail: detail)
  }

  private func handlePendingStatusLocked(slot: ChannelSlot, pendingOwner: NimChatroomClient, state: String, detail: String?) {
    if state == "connected" {
      let prev = slot.client
      let oldConnectRej = slot.connectReject
      let res = slot.switchResolve
      let timer = slot.switchTimer
      let pendingSends = Array(slot.sendCallbacks.values)
      slot.pendingClient = nil
      slot.connectResolve = nil
      slot.connectReject = nil
      slot.switchResolve = nil
      slot.switchReject = nil
      slot.switchTimer = nil
      slot.sendCallbacks.removeAll()
      slot.client = pendingOwner
      slot.roomId = slot.pendingRoomId
      slot.pendingRoomId = ""
      slot.lastStatus = "connected"
      slot.lastStatusDetail = ""
      let key = slot.key
      let rid = slot.roomId
      lock.unlock()

      timer?.cancel()
      oldConnectRej?("E_CANCELLED", "已切换到新房间", nil)
      for (_, rej) in pendingSends { rej("E_CANCELLED", "已切换到新房间", nil) }
      stopAsync(prev)
      emitSlotStatus(key, roomId: rid, state: "connected", detail: "")
      res?(true)
    } else if state == "error" || state == "disconnected" {
      let rej = slot.switchReject
      let timer = slot.switchTimer
      let fallback = state == "error" ? "切换成员聊天室失败" : "成员聊天室连接中断"
      let resolved = (detail?.isEmpty == false) ? detail! : fallback
      slot.pendingClient = nil
      slot.switchResolve = nil
      slot.switchReject = nil
      slot.switchTimer = nil
      slot.pendingRoomId = ""
      let oldStillRunning = slot.client != nil && (slot.lastStatus == "connected" || slot.lastStatus == "reconnecting")
      var shouldEmitFailure = false
      if !oldStillRunning {
        slot.lastStatus = state
        slot.lastStatusDetail = resolved
        shouldEmitFailure = true
      }
      let key = slot.key
      let rid = slot.roomId
      lock.unlock()

      timer?.cancel()
      stopAsync(pendingOwner)
      if shouldEmitFailure {
        emitSlotStatus(key, roomId: rid, state: state, detail: resolved)
      }
      rej?("E_SWITCH", resolved, nil)
    } else {
      lock.unlock()
    }
  }

  func onChatroomMessage(_ client: NimChatroomClient, message: NimChatroomMessage) {
    lock.lock()
    guard let slot = channels.values.first(where: { $0.client === client }) else {
      lock.unlock()
      return
    }
    let key = slot.key
    let rid = slot.roomId
    lock.unlock()

    if key == Self.defaultChannel {
      emit("PocketNimChatroom:message", [
        "roomId": rid,
        "uuid": message.uuid,
        "msgType": message.msgType,
        "text": message.text,
        "fromNick": message.fromNick,
        "fromAvatar": message.fromAvatar,
        "fromAccount": message.fromAccount,
        "time": Double(message.time),
        "ext": message.extJson,
      ])
    } else {
      emit("PocketNimChatroom:channelMessage", [
        "channelKey": key,
        "roomId": rid,
        "uuid": message.uuid,
        "msgType": message.msgType,
        "text": message.text,
        "fromNick": message.fromNick,
        "fromAvatar": message.fromAvatar,
        "fromAccount": message.fromAccount,
        "time": Double(message.time),
        "ext": message.extJson,
        "customRaw": message.customRaw,
      ])
    }
  }

  func onChatroomOnlineCount(_ client: NimChatroomClient, count: Int) {
    lock.lock()
    guard let slot = channels.values.first(where: { $0.client === client }), slot.key == Self.defaultChannel else {
      lock.unlock()
      return
    }
    let rid = slot.roomId
    lock.unlock()
    emit("PocketNimChatroom:online", ["roomId": rid, "count": count])
  }

  func onChatroomSendResult(_ client: NimChatroomClient, idClient: String, ok: Bool, detail: String?) {
    lock.lock()
    let slot = channels.values.first(where: { $0.client === client })
    let cb = slot?.sendCallbacks.removeValue(forKey: idClient)
    let isDefault = slot?.key == Self.defaultChannel
    lock.unlock()

    if ok { cb?.0(idClient) }
    else { cb?.1("E_SEND", detail ?? "发送弹幕失败", nil) }

    if isDefault {
      emit("PocketNimChatroom:sendResult", [
        "idClient": idClient,
        "ok": ok,
        "detail": detail ?? "",
      ])
    }
  }

  // MARK: - React Methods

  private func validRoomId(_ roomId: String) -> Bool {
    return !roomId.isEmpty && roomId.count <= 32 && roomId.allSatisfy(\.isNumber)
  }

  private func connectInternal(
    channelKey: String,
    appKey: String,
    account: String,
    token: String,
    roomId: String,
    autoReconnect: Bool,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !appKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          !account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          validRoomId(roomId) else {
      reject("E_PARAM", "缺少有效的 appKey/account/token/roomId", nil)
      return
    }
    let next = NimChatroomClient(
      appKey: appKey,
      account: account,
      token: token,
      roomId: roomId,
      listener: self,
      autoReconnect: autoReconnect,
      pollOnlineCount: channelKey == Self.defaultChannel
    )
    lock.lock()
    let slot = getOrCreateSlotLocked(channelKey)
    let oldClient = slot.client
    let pendingClient = slot.pendingClient
    let oldReject = slot.connectReject
    let oldSwitchRej = slot.switchReject
    let timer = slot.switchTimer
    let pendingSends = Array(slot.sendCallbacks.values)
    slot.pendingClient = nil
    slot.pendingRoomId = ""
    slot.switchResolve = nil
    slot.switchReject = nil
    slot.switchTimer = nil
    slot.sendCallbacks.removeAll()
    slot.client = next
    slot.roomId = roomId
    slot.connectResolve = resolve
    slot.connectReject = reject
    slot.lastStatus = "connecting"
    slot.lastStatusDetail = nil
    // Start inside lock so a racing connectInternal cannot stopAsync(next) before start() flips stopped=false.
    next.start()
    lock.unlock()

    timer?.cancel()
    stopAsync(pendingClient)
    stopAsync(oldClient)
    oldReject?("E_CANCELLED", "已重连", nil)
    oldSwitchRej?("E_CANCELLED", "已断开", nil)
    for (_, rej) in pendingSends { rej("E_CANCELLED", "已断开", nil) }
  }

  @objc(connect:account:token:roomId:resolver:rejecter:)
  func connect(
    _ appKey: String,
    account: String,
    token: String,
    roomId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    connectInternal(
      channelKey: Self.defaultChannel,
      appKey: appKey,
      account: account,
      token: token,
      roomId: roomId,
      autoReconnect: true,
      resolve: resolve,
      reject: reject
    )
  }

  @objc(connectChannel:appKey:account:token:roomId:resolver:rejecter:)
  func connectChannel(
    _ channelKey: String,
    appKey: String,
    account: String,
    token: String,
    roomId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let key = channelKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty, key != Self.defaultChannel else {
      reject("E_PARAM", "无效的聊天室通道标识", nil)
      return
    }
    connectInternal(
      channelKey: key,
      appKey: appKey,
      account: account,
      token: token,
      roomId: roomId,
      autoReconnect: false,
      resolve: resolve,
      reject: reject
    )
  }

  @objc(connectChannelAuto:appKey:account:token:roomId:autoReconnect:resolver:rejecter:)
  func connectChannelAuto(
    _ channelKey: String,
    appKey: String,
    account: String,
    token: String,
    roomId: String,
    autoReconnect: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let key = channelKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty, key != Self.defaultChannel else {
      reject("E_PARAM", "无效的聊天室通道标识", nil)
      return
    }
    connectInternal(
      channelKey: key,
      appKey: appKey,
      account: account,
      token: token,
      roomId: roomId,
      autoReconnect: autoReconnect,
      resolve: resolve,
      reject: reject
    )
  }

  @objc(fetchChannelHistory:limit:anchorTime:resolver:rejecter:)
  func fetchChannelHistory(
    _ channelKey: String,
    limit: Int,
    anchorTime: Double,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let key = channelKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? Self.defaultChannel : channelKey.trimmingCharacters(in: .whitespacesAndNewlines)
    lock.lock()
    let slot = channels[key]
    let active = slot?.client
    let rid = slot?.roomId ?? ""
    lock.unlock()
    guard let active else {
      reject("E_STATE", "聊天室通道尚未连接", nil)
      return
    }
    let safeAnchor = (anchorTime.isFinite && anchorTime > 0 && anchorTime <= 9_007_199_254_740_991.0)
      ? Int64(anchorTime)
      : NimProtocol.nowMs() + 60_000
    ioQueue.async {
      active.fetchHistory(limit: max(1, min(100, limit)), anchorTime: safeAnchor) { ok, list, err in
        if !ok {
          reject("E_HISTORY", err ?? "拉取聊天室历史失败", nil)
          return
        }
        let arr: [[String: Any]] = list.map { m in
          [
            "channelKey": key,
            "roomId": rid,
            "uuid": m.uuid,
            "msgType": m.msgType,
            "text": m.text,
            "fromNick": m.fromNick,
            "fromAvatar": m.fromAvatar,
            "fromAccount": m.fromAccount,
            "time": Double(m.time),
            "ext": m.extJson,
            "customRaw": m.customRaw,
          ]
        }
        resolve(arr)
      }
    }
  }

  @objc(switchChannelRoom:appKey:account:token:nextRoomId:resolver:rejecter:)
  func switchChannelRoom(
    _ channelKey: String,
    appKey: String,
    account: String,
    token: String,
    nextRoomId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let key = channelKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty, key != Self.defaultChannel else {
      reject("E_PARAM", "无效的聊天室通道标识", nil)
      return
    }
    guard !appKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          !account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          validRoomId(nextRoomId) else {
      reject("E_PARAM", "口袋入场响应没有返回有效的成员聊天室", nil)
      return
    }
    let nextClient = NimChatroomClient(
      appKey: appKey,
      account: account,
      token: token,
      roomId: nextRoomId,
      listener: self,
      autoReconnect: false,
      pollOnlineCount: false
    )

    let timeoutItem = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.lock.lock()
      guard let slot = self.channels[key], slot.pendingClient === nextClient else {
        self.lock.unlock()
        return
      }
      let rej = slot.switchReject
      slot.pendingClient = nil
      slot.switchResolve = nil
      slot.switchReject = nil
      slot.switchTimer = nil
      slot.pendingRoomId = ""
      let oldStillRunning = slot.client != nil && (slot.lastStatus == "connected" || slot.lastStatus == "reconnecting")
      var shouldEmitFailure = false
      if !oldStillRunning {
        slot.lastStatus = "error"
        slot.lastStatusDetail = "连接成员聊天室超时"
        shouldEmitFailure = true
      }
      let rid = slot.roomId
      self.lock.unlock()

      self.stopAsync(nextClient)
      if shouldEmitFailure {
        self.emitSlotStatus(key, roomId: rid, state: "error", detail: "连接成员聊天室超时")
      }
      rej?("E_TIMEOUT", "连接成员聊天室超时", nil)
    }

    lock.lock()
    let slot = getOrCreateSlotLocked(key)
    if slot.pendingClient != nil {
      lock.unlock()
      reject("E_BUSY", "正在连接成员聊天室，请稍候", nil)
      return
    }
    slot.pendingClient = nextClient
    slot.pendingRoomId = nextRoomId
    slot.switchResolve = resolve
    slot.switchReject = reject
    slot.switchTimer = timeoutItem
    lock.unlock()

    DispatchQueue.main.asyncAfter(deadline: .now() + Self.switchTimeoutSec, execute: timeoutItem)
    nextClient.start()
  }

  @objc(send:customJson:resolver:rejecter:)
  func send(
    _ text: String,
    customJson: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    lock.lock()
    let slot = channels[Self.defaultChannel]
    let active = slot?.client
    lock.unlock()
    guard let slot, let active else {
      reject("E_STATE", "聊天室尚未连接", nil)
      return
    }
    var registeredId: String?
    var staleClient = false
    do {
      _ = try active.sendText(text, customJson: customJson) { id in
        self.lock.lock()
        if slot.client === active {
          registeredId = id
          slot.sendCallbacks[id] = (resolve, reject)
        } else {
          staleClient = true
        }
        self.lock.unlock()
      }
      if staleClient {
        reject("E_CANCELLED", "聊天室连接已变更", nil)
      }
    } catch {
      var shouldReject = true
      if let id = registeredId {
        lock.lock()
        shouldReject = slot.sendCallbacks.removeValue(forKey: id) != nil
        lock.unlock()
      }
      if shouldReject {
        if staleClient {
          reject("E_CANCELLED", "聊天室连接已变更", nil)
        } else {
          reject("E_SEND", error.localizedDescription, error)
        }
      }
    }
  }

  @objc(disconnect)
  func disconnect() {
    disconnectSlot(channelKey: Self.defaultChannel, emitDisconnected: true)
  }

  @objc(disconnectChannel:)
  func disconnectChannel(_ channelKey: String) {
    let key = channelKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty, key != Self.defaultChannel else { return }
    disconnectSlot(channelKey: key, emitDisconnected: true)
  }

  @objc(status:rejecter:)
  func status(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    channelStatus(Self.defaultChannel, resolver: resolve, rejecter: reject)
  }

  @objc(channelStatus:resolver:rejecter:)
  func channelStatus(
    _ channelKey: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let key = channelKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? Self.defaultChannel : channelKey.trimmingCharacters(in: .whitespacesAndNewlines)
    lock.lock()
    let slot = channels[key]
    let st = slot?.lastStatus ?? "idle"
    let dt = slot?.lastStatusDetail ?? ""
    lock.unlock()
    resolve(["state": st, "detail": dt, "connected": st == "connected"])
  }

  private func disconnectSlot(channelKey: String, emitDisconnected: Bool) {
    lock.lock()
    guard let slot = channels[channelKey] else {
      lock.unlock()
      return
    }
    let oldRoomId = slot.roomId
    let oldClient = slot.client
    let pendingClient = slot.pendingClient
    let oldConnectRej = slot.connectReject
    let oldSwitchRej = slot.switchReject
    let timer = slot.switchTimer
    let pendingSends = Array(slot.sendCallbacks.values)
    slot.client = nil
    slot.pendingClient = nil
    slot.roomId = ""
    slot.pendingRoomId = ""
    slot.connectResolve = nil
    slot.connectReject = nil
    slot.switchResolve = nil
    slot.switchReject = nil
    slot.switchTimer = nil
    slot.sendCallbacks.removeAll()
    slot.lastStatus = "disconnected"
    slot.lastStatusDetail = nil
    let key = slot.key
    lock.unlock()

    timer?.cancel()
    stopAsync(pendingClient)
    stopAsync(oldClient)
    oldConnectRej?("E_CANCELLED", "已断开", nil)
    oldSwitchRej?("E_CANCELLED", "已断开", nil)
    for (_, rej) in pendingSends { rej("E_CANCELLED", "已断开", nil) }
    if emitDisconnected { emitSlotStatus(key, roomId: oldRoomId, state: "disconnected", detail: nil) }
  }

  override func invalidate() {
    lock.lock()
    let keys = Array(channels.keys)
    lock.unlock()
    for k in keys { disconnectSlot(channelKey: k, emitDisconnected: false) }
    super.invalidate()
  }
}
