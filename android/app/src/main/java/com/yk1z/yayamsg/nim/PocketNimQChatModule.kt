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
  @Volatile private var client: NimQChatClient? = null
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

  private inner class ClientListener : NimQChatClient.Listener {
    @Volatile var owner: NimQChatClient? = null

    override fun onStatus(state: String, detail: String?) {
      val currentOwner = owner ?: return
      val pendingPromise: Promise?
      val shouldEmit: Boolean
      var normalizedState = state
      synchronized(stateLock) {
        // 旧客户端在 destroy() 后异步排进主线程的回调一律丢弃，绝不误杀新一轮 connectPromise。
        if (currentOwner !== client) return
        val previousState = lastQChatState
        if (
          state == "error" &&
            connectPromise != null &&
            transientErrorCount < 2 &&
            isTransientDisconnectDuringConnect(detail)
        ) {
          // 建连过程中短暂抖动会被底层 runLoop 自动重连，最多容忍两次，不提前按错误踢爆正在等待的 connectPromise。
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
          // 连接过程中真实断开也必须 reject，否则 JS 的 connect() 会永久 pending。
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
      val currentOwner = owner ?: return
      val shouldEmit: Boolean
      synchronized(stateLock) {
        if (currentOwner !== client) return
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
      val currentOwner = owner ?: return
      if (currentOwner !== client) return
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
      val currentOwner = owner ?: return
      if (currentOwner !== client) return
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
      emit("PocketNimQChat:message", Arguments.createMap().apply {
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
      })
    }
  }

  @ReactMethod
  fun connect(appKey: String, account: String, token: String, promise: Promise) {
    try {
      if (appKey.isBlank() || account.isBlank() || token.isBlank()) {
        promise.reject("E_PARAM", "缺少 appKey/account/token")
        return
      }
      val oldClient: NimQChatClient?
      val oldPromise: Promise?
      val next: NimQChatClient
      synchronized(stateLock) {
        oldClient = client
        oldPromise = connectPromise
        val nextListener = ClientListener()
        next = NimQChatClient(appKey, account, token, nextListener)
        nextListener.owner = next
        client = next
        connectPromise = promise
        transientErrorCount = 0
        lastQChatState = "connecting"
        lastNimState = "connecting"
      }
      oldClient?.destroy()
      oldPromise?.reject("E_CANCELLED", "已重连")
      next.connect()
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
    val active = synchronized(stateLock) { client }
    if (active == null) {
      promise.resolve(false)
      return
    }
    Thread({
      try {
        promise.resolve(active.subscribeServer(serverId))
      } catch (_: Throwable) {
        promise.resolve(false)
      }
    }, "nim-qchat-sub").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun subscribeBatch(serverIds: ReadableArray, promise: Promise) {
    val active = synchronized(stateLock) { client }
    if (active == null) {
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
        promise.resolve(active.subscribeServers(ids))
      } catch (_: Throwable) {
        promise.resolve(false)
      }
    }, "nim-qchat-sub-batch").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun send(serverId: String, channelId: String, text: String, extJson: String, promise: Promise) {
    val active = synchronized(stateLock) { client }
    if (active == null) {
      promise.reject("E_STATE", "成员房间尚未连接")
      return
    }

    Thread({
      try {
        val msgIdClient = active.sendText(serverId, channelId, text, extJson)
        promise.resolve(msgIdClient)
      } catch (t: Throwable) {
        promise.reject("E_SEND", t)
      }
    }, "nim-qchat-send").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun sendCustom(serverId: String, channelId: String, attachment: String, extJson: String, promise: Promise) {
    val active = synchronized(stateLock) { client }
    if (active == null) { promise.reject("E_STATE", "成员房间尚未连接"); return }
    Thread({
      try { promise.resolve(active.sendCustom(serverId, channelId, attachment, extJson)) }
      catch (t: Throwable) { promise.reject("E_SEND", t) }
    }, "nim-qchat-sticker").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun getRTCChannelOnlineMembers(serverId: String, channelId: String, promise: Promise) {
    val active = synchronized(stateLock) { client }
    if (active == null) {
      promise.reject("E_STATE", "成员房间尚未连接")
      return
    }
    rpcExecutor.execute {
      val result = runCatching { active.getRTCChannelOnlineMembers(serverId, channelId) }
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
    val active: NimQChatClient?
    val qchatStateCopy: String
    val nimStateCopy: String
    synchronized(stateLock) {
      active = client
      qchatStateCopy = lastQChatState
      nimStateCopy = lastNimState
    }
    val isQChatConnected = active?.isQChatConnected() == true
    val isNimConnected = active?.isNimConnected() == true
    promise.resolve(Arguments.createMap().apply {
      putString("state", if (active == null) "disconnected" else qchatStateCopy)
      putString("nimState", if (active == null) "disconnected" else nimStateCopy)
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
    val oldClient: NimQChatClient?
    val oldPromise: Promise?
    synchronized(stateLock) {
      lastQChatState = "disconnected"
      lastNimState = "disconnected"
      oldClient = client
      client = null
      oldPromise = connectPromise
      connectPromise = null
    }
    oldClient?.destroy()
    oldPromise?.reject("E_CANCELLED", "已断开")
  }

  override fun invalidate() {
    disconnectInternal()
    try { rpcExecutor.shutdownNow() } catch (_: Throwable) {}
    super.invalidate()
  }
}
