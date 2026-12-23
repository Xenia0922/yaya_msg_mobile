package com.yk1z.yayamsg.nim

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.Executors

class PocketNimQChatModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val stateLock = Any()
  private val rpcExecutor = Executors.newFixedThreadPool(2) { runnable ->
    Thread(runnable, "nim-qchat-rpc").also { it.isDaemon = true }
  }
  @Volatile private var activeListener: ClientListener? = null
  @Volatile private var sessionGeneration: Long = 0L
  @Volatile private var connectPromise: Promise? = null
  @Volatile private var lastQChatState: String = "idle"
  @Volatile private var lastNimState: String = "idle"
  private var transientErrorCount: Int = 0

  override fun getName(): String = "PocketNimQChat"

  private fun emit(event: String, payload: Any?) {
    try {
      if (!reactContext.hasActiveReactInstance()) return
      reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, payload)
    } catch (_: Throwable) {
    }
  }

  private fun isTransientDisconnectDuringConnect(detail: String?): Boolean {
    val msg = detail.orEmpty()
    if (msg.contains("登录失败") || msg.contains("握手失败") || msg.contains("地址")) return false
    return msg.contains("云信连接尚未就绪") ||
      msg.contains("云信尚未登录完成") ||
      msg.contains("连接已断开") ||
      msg.contains("请求超时") ||
      msg.contains("Socket") ||
      msg.contains("EOF")
  }

  private inner class ClientListener(val generation: Long) : NimQChatClient.Listener {
    override fun onStatus(state: String, detail: String?) {
      val pendingPromise: Promise?
      val shouldEmit: Boolean
      var normalizedState = state
      synchronized(stateLock) {
        if (generation != sessionGeneration || activeListener !== this) return
        val previousState = lastQChatState
        if (
          state == "error" &&
            connectPromise != null &&
            transientErrorCount < 2 &&
            isTransientDisconnectDuringConnect(detail)
        ) {
          transientErrorCount += 1
          normalizedState = "reconnecting"
        }
        lastQChatState = normalizedState
        if (normalizedState == "connected") transientErrorCount = 0
        pendingPromise = when (normalizedState) {
          "connected", "error", "disconnected" -> connectPromise.also { connectPromise = null }
          else -> null
        }
        shouldEmit = !(normalizedState == "disconnected" && previousState == "disconnected")
      }
      when (normalizedState) {
        "connected" -> {
          pendingPromise?.resolve(true)
        }
        "error" -> {
          pendingPromise?.reject("E_CONNECT", detail ?: "成员房间连接失败")
        }
        "disconnected" -> {
          pendingPromise?.reject("E_CONNECT", detail ?: "成员房间连接已断开")
        }
        else -> {}
      }
      if (!shouldEmit) return
      emit("PocketNimQChat:status", Arguments.createMap().apply {
        putString("state", normalizedState)
        putString("detail", detail ?: "")
      })
    }

    override fun onNimStatus(state: String, detail: String?) {
      val shouldEmit: Boolean
      synchronized(stateLock) {
        if (generation != sessionGeneration || activeListener !== this) return
        val previousState = lastNimState
        lastNimState = state
        shouldEmit = !(state == "disconnected" && previousState == "disconnected")
      }
      if (!shouldEmit) return
      emit("PocketNimQChat:nimStatus", Arguments.createMap().apply {
        putString("state", state)
        putString("detail", detail ?: "")
      })
    }

    override fun onCustomNotification(notification: NimCustomNotification) {
      synchronized(stateLock) {
        if (generation != sessionGeneration || activeListener !== this) return
      }
      emit("PocketNimQChat:customNotification", Arguments.createMap().apply {
        putInt("type", notification.type)
        putString("fromAccount", notification.fromAccount)
        putString("toAccount", notification.toAccount)
        putString("content", notification.content)
        putString("idServer", notification.idServer)
        putDouble("receivedAt", System.currentTimeMillis().toDouble())
      })
    }

    override fun onMessage(message: NimQChatMessage) {
      synchronized(stateLock) {
        if (generation != sessionGeneration || activeListener !== this) return
      }
      emit("PocketNimQChat:message", messageToMap(message))
    }
  }

  private fun messageToMap(message: NimQChatMessage) = Arguments.createMap().apply {
    val msgType = when (message.type) {
      0 -> "text"
      1 -> "IMAGE"
      2 -> "AUDIO"
      3 -> "VIDEO"
      4 -> "LOCATION"
      5 -> "NOTIFICATION"
      6 -> "FILE"
      10 -> "TIP"
      100 -> "qchatCustom"
      else -> message.type.toString()
    }
    putString("serverId", message.serverId)
    putString("channelId", message.channelId)
    putString("fromAccount", message.fromAccount)
    putString("fromNick", message.fromNick)
    putDouble("time", message.time.toDouble())
    putInt("type", message.type)
    putString("msgType", msgType)
    putString("body", message.body)
    putString("attachment", message.attachment)
    putString("ext", message.ext)
    putString("msgIdClient", message.msgIdClient)
    putString("msgIdServer", message.msgIdServer)
  }

  @ReactMethod
  fun connect(appKey: String, account: String, token: String, promise: Promise) {
    try {
      if (appKey.isBlank() || account.isBlank() || token.isBlank()) {
        promise.reject("E_PARAM", "缺少 appKey/account/token")
        return
      }
      val oldListener: ClientListener?
      val oldPromise: Promise?
      val nextListener: ClientListener
      synchronized(stateLock) {
        oldListener = activeListener
        oldPromise = connectPromise
        sessionGeneration += 1
        nextListener = ClientListener(sessionGeneration)
        activeListener = nextListener
        connectPromise = promise
        transientErrorCount = 0
        lastQChatState = "connecting"
        lastNimState = "connecting"
      }
      if (oldListener != null) {
        NimQChatHub.removeListener(oldListener)
      }
      oldPromise?.reject("E_CANCELLED", "已重连")
      NimQChatHub.attachForeground(appKey, account, token, nextListener)
    } catch (t: Throwable) {
      val failed = synchronized(stateLock) {
        if (connectPromise === promise) {
          connectPromise = null
          true
        } else {
          false
        }
      }
      if (failed) promise.reject("E_CONNECT", t)
    }
  }

  @ReactMethod
  fun subscribe(serverId: String, promise: Promise) {
    if (synchronized(stateLock) { activeListener } == null && !NimQChatHub.hasClient()) {
      promise.resolve(false)
      return
    }
    Thread({
      try {
        promise.resolve(NimQChatHub.subscribe(serverId))
      } catch (_: Throwable) {
        promise.resolve(false)
      }
    }, "nim-qchat-sub").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun subscribeBatch(serverIds: ReadableArray, promise: Promise) {
    if (synchronized(stateLock) { activeListener } == null && !NimQChatHub.hasClient()) {
      promise.resolve(false)
      return
    }
    val ids = ArrayList<String>(serverIds.size())
    for (i in 0 until serverIds.size()) {
      val s = serverIds.getString(i)?.trim().orEmpty()
      if (s.isNotEmpty()) ids.add(s)
    }
    if (ids.isEmpty()) {
      promise.resolve(false)
      return
    }
    Thread({
      try {
        promise.resolve(NimQChatHub.subscribeBatch(ids))
      } catch (_: Throwable) {
        promise.resolve(false)
      }
    }, "nim-qchat-sub-batch").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun send(serverId: String, channelId: String, text: String, extJson: String, promise: Promise) {
    if (!NimQChatHub.hasClient()) {
      promise.reject("E_STATE", "成员房间尚未连接")
      return
    }
    Thread({
      try {
        val msgIdClient = NimQChatHub.sendText(serverId, channelId, text, extJson)
        promise.resolve(msgIdClient)
      } catch (t: Throwable) {
        promise.reject("E_SEND", t)
      }
    }, "nim-qchat-send").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun sendCustom(serverId: String, channelId: String, attachment: String, extJson: String, promise: Promise) {
    if (!NimQChatHub.hasClient()) {
      promise.reject("E_STATE", "成员房间尚未连接")
      return
    }
    Thread({
      try { promise.resolve(NimQChatHub.sendCustom(serverId, channelId, attachment, extJson)) }
      catch (t: Throwable) { promise.reject("E_SEND", t) }
    }, "nim-qchat-sticker").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun getHistoryMessages(
    serverId: String,
    channelId: String,
    beginTime: Double,
    endTime: Double,
    excludeMsgId: String?,
    limit: Int,
    reverse: Boolean,
    promise: Promise,
  ) {
    if (!NimQChatHub.hasClient()) {
      promise.reject("E_STATE", "成员房间尚未连接")
      return
    }
    if (!beginTime.isFinite() || !endTime.isFinite() || beginTime < 0.0 || endTime < 0.0 ||
      beginTime > MAX_SAFE_JS_INTEGER || endTime > MAX_SAFE_JS_INTEGER ||
      beginTime % 1.0 != 0.0 || endTime % 1.0 != 0.0
    ) {
      promise.reject("E_PARAM", "成员房间历史查询参数无效")
      return
    }
    val beginMs = beginTime.toLong()
    val endMs = endTime.toLong()
    if (endMs != 0L && beginMs > endMs) {
      promise.reject("E_PARAM", "成员房间历史查询参数无效")
      return
    }
    val safeLimit = limit.coerceIn(1, 100)
    rpcExecutor.execute {
      val result = runCatching {
        NimQChatHub.getHistoryMessages(
          serverId = serverId,
          channelId = channelId,
          beginTime = beginMs,
          endTime = endMs,
          excludeMsgId = excludeMsgId,
          limit = safeLimit,
          reverse = reverse,
        )
      }
      result.onSuccess { messages ->
        val arr = Arguments.createArray()
        for (m in messages) {
          arr.pushMap(messageToMap(m))
        }
        runCatching { promise.resolve(arr) }
      }.onFailure { t ->
        val code = if (t is IllegalArgumentException) "E_PARAM" else "E_HISTORY"
        runCatching { promise.reject(code, t) }
      }
    }
  }

  @ReactMethod
  fun getRTCChannelOnlineMembers(serverId: String, channelId: String, promise: Promise) {
    if (!NimQChatHub.hasClient()) {
      promise.reject("E_STATE", "成员房间尚未连接")
      return
    }
    rpcExecutor.execute {
      val result = runCatching { NimQChatHub.getRTCChannelOnlineMembers(serverId, channelId) }
      result.onSuccess { members ->
        val arr = Arguments.createArray()
        for (m in members) {
          arr.pushMap(
            Arguments.createMap().apply {
              putString("serverId", m.serverId)
              putString("accid", m.accid)
              putString("nick", m.nick)
              putString("avatar", m.avatar)
              putString("custom", m.custom)
              putInt("type", m.type)
              putDouble("joinTime", m.joinTime.toDouble())
              putBoolean("valid", m.valid)
            },
          )
        }
        runCatching { promise.resolve(arr) }
      }.onFailure { t ->
        runCatching { promise.reject("E_RTC_MEMBERS", t) }
      }
    }
  }

  @ReactMethod
  fun status(promise: Promise) {
    val hasListener: Boolean
    val qchatStateCopy: String
    val nimStateCopy: String
    synchronized(stateLock) {
      hasListener = activeListener != null
      qchatStateCopy = lastQChatState
      nimStateCopy = lastNimState
    }
    val hasClient = NimQChatHub.hasClient()
    val isQChatConnected = NimQChatHub.isQChatConnected()
    val isNimConnected = NimQChatHub.isNimConnected()
    val states = NimQChatHub.getStates()
    promise.resolve(Arguments.createMap().apply {
      putString("state", if (!hasListener || !hasClient) "disconnected" else qchatStateCopy.ifBlank { states.first })
      putString("nimState", if (!hasListener || !hasClient) "disconnected" else nimStateCopy.ifBlank { states.second })
      putBoolean("connected", isQChatConnected)
      putBoolean("nimConnected", isNimConnected)
    })
  }

  @ReactMethod
  fun disconnect() {
    val emitQChat: Boolean
    val emitNim: Boolean
    synchronized(stateLock) {
      emitQChat = lastQChatState != "disconnected"
      emitNim = lastNimState != "disconnected"
    }
    disconnectInternal()
    if (emitQChat) {
      emit("PocketNimQChat:status", Arguments.createMap().apply {
        putString("state", "disconnected")
        putString("detail", "")
      })
    }
    if (emitNim) {
      emit("PocketNimQChat:nimStatus", Arguments.createMap().apply {
        putString("state", "disconnected")
        putString("detail", "")
      })
    }
  }

  private fun disconnectInternal() {
    val oldListener: ClientListener?
    val oldPromise: Promise?
    synchronized(stateLock) {
      sessionGeneration += 1
      lastQChatState = "disconnected"
      lastNimState = "disconnected"
      oldListener = activeListener
      activeListener = null
      oldPromise = connectPromise
      connectPromise = null
    }
    if (oldListener != null) {
      NimQChatHub.detachForeground(oldListener)
    }
    oldPromise?.reject("E_CANCELLED", "已断开")
  }

  override fun invalidate() {
    disconnectInternal()
    try { rpcExecutor.shutdownNow() } catch (_: Throwable) {}
    super.invalidate()
  }

  companion object {
    private const val MAX_SAFE_JS_INTEGER = 9007199254740991.0
  }
}
