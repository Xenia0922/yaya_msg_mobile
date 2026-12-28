package com.yk1z.yayamsg.nim

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONObject
import java.util.concurrent.Executors

class PocketNimChatroomModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private class ChannelSlot(val key: String) {
    @Volatile var client: NimChatroomClient? = null
    @Volatile var roomId: String = ""
    @Volatile var lastStatus: String = "idle"
    @Volatile var lastStatusDetail: String? = null
    @Volatile var connectPromise: Promise? = null
    @Volatile var usesGlobalFeedHub: Boolean = false
    @Volatile var hubListener: NimChatroomClient.Listener? = null

    @Volatile var pendingClient: NimChatroomClient? = null
    @Volatile var pendingRoomId: String = ""
    @Volatile var switchPromise: Promise? = null
    @Volatile var switchTimeout: Runnable? = null

    val sendPromises = mutableMapOf<String, Promise>()
    val sendLock = Any()
  }

  private inner class SlotListener(private val slot: ChannelSlot, private val roomId: String) : NimChatroomClient.Listener {
    @Volatile var owner: NimChatroomClient? = null

    override fun onStatus(state: String, detail: String?) {
      val currentOwner = owner ?: return
      val isPending: Boolean
      val isCurrent: Boolean
      synchronized(channelsLock) {
        isPending = currentOwner === slot.pendingClient
        isCurrent = currentOwner === slot.client
      }
      if (isPending) {
        handlePendingStatus(currentOwner, state, detail)
        return
      }
      if (!isCurrent) return

      when (state) {
        "connected" -> {
          val p = synchronized(channelsLock) {
            if (slot.client !== currentOwner) null
            else slot.connectPromise.also { slot.connectPromise = null }
          }
          p?.resolve(true)
        }
        "error" -> {
          val p = synchronized(channelsLock) {
            if (slot.client !== currentOwner) null
            else slot.connectPromise.also { slot.connectPromise = null }
          }
          p?.reject("E_CONNECT", detail ?: "聊天室连接失败")
        }
        "disconnected" -> {
          val p = synchronized(channelsLock) {
            if (slot.client !== currentOwner) null
            else slot.connectPromise.also { slot.connectPromise = null }
          }
          p?.reject("E_CONNECT", detail ?: "聊天室已断开")
        }
      }
      emitSlotStatus(slot, state, detail, roomId)
    }

    override fun onMessage(message: NimChatroomMessage) {
      val currentOwner = owner ?: return
      val isCurrent = synchronized(channelsLock) { currentOwner === slot.client }
      if (!isCurrent) return
      emitMessageForSlot(slot, message, roomId)
    }

    override fun onOnlineCount(count: Int) {
      val currentOwner = owner ?: return
      val isCurrent = synchronized(channelsLock) { currentOwner === slot.client && slot.key == DEFAULT_CHANNEL }
      if (!isCurrent) return
      emit("PocketNimChatroom:online", Arguments.createMap().apply { putString("roomId", roomId); putInt("count", count) })
    }

    override fun onSendResult(idClient: String, ok: Boolean, detail: String?) {
      val promise = synchronized(slot.sendLock) { slot.sendPromises.remove(idClient) }
      if (ok) promise?.resolve(idClient) else promise?.reject("E_SEND", detail ?: "发送弹幕失败")
      if (slot.key == DEFAULT_CHANNEL) {
        emit("PocketNimChatroom:sendResult", Arguments.createMap().apply {
          putString("idClient", idClient)
          putBoolean("ok", ok)
          putString("detail", detail ?: "")
        })
      }
    }
  }

  private val channels = mutableMapOf<String, ChannelSlot>()
  private val channelsLock = Any()
  private val mainHandler = Handler(Looper.getMainLooper())

  // NimChatroomClient.stop() 会 join 连接线程（最长 2 秒），绝不能在 mainHandler / RN 主队列上直接调用。
  // 所有 stop 都串行投递到这条守护线程，既避免 ANR，也避免多个客户端同时收尾互相拖慢。
  private val teardownExecutor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "nim-chatroom-teardown").also { it.isDaemon = true }
  }
  private val ioExecutor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "nim-chatroom-io").also { it.isDaemon = true }
  }

  private fun stopClientAsync(client: NimChatroomClient?) {
    val target = client ?: return
    try {
      teardownExecutor.execute {
        try {
          target.stop()
        } catch (_: Throwable) {
        }
      }
    } catch (_: Throwable) {
      // executor 已 shutdown（模块销毁后）时兜底，绝不在调用线程同步 stop。
      try { target.stopAsync() } catch (_: Throwable) {}
    }
  }

  override fun getName(): String = "PocketNimChatroom"

  private fun getOrCreateSlot(rawKey: String): ChannelSlot {
    val key = rawKey.trim().ifEmpty { DEFAULT_CHANNEL }
    return synchronized(channelsLock) {
      channels.getOrPut(key) { ChannelSlot(key) }
    }
  }

  private fun emit(event: String, payload: Any?) {
    try {
      if (!reactContext.hasActiveReactInstance()) return
      reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, payload)
    } catch (_: Throwable) {
    }
  }

  private fun emitMessageForSlot(slot: ChannelSlot, message: NimChatroomMessage, roomId: String) {
    if (slot.key == DEFAULT_CHANNEL) {
      val payload: WritableMap = Arguments.createMap().apply {
        putString("roomId", roomId)
        putString("uuid", message.uuid)
        putInt("msgType", message.msgType)
        putString("text", message.text)
        putString("fromNick", message.fromNick)
        putString("fromAvatar", message.fromAvatar)
        putString("fromAccount", message.fromAccount)
        putDouble("time", message.time.toDouble())
        putString("ext", message.remoteExtension.toString())
      }
      emit("PocketNimChatroom:message", payload)
    } else {
      val payload: WritableMap = Arguments.createMap().apply {
        putString("channelKey", slot.key)
        putString("roomId", roomId)
        putString("uuid", message.uuid)
        putInt("msgType", message.msgType)
        putString("text", message.text)
        putString("fromNick", message.fromNick)
        putString("fromAvatar", message.fromAvatar)
        putString("fromAccount", message.fromAccount)
        putDouble("time", message.time.toDouble())
        putString("ext", message.remoteExtension.toString())
        putString("customRaw", message.customRaw)
      }
      emit("PocketNimChatroom:channelMessage", payload)
    }
  }

  private fun emitSlotStatus(slot: ChannelSlot, state: String, detail: String?, roomId: String) {
    synchronized(channelsLock) {
      if (slot.roomId != roomId) return
      slot.lastStatus = state
      slot.lastStatusDetail = detail
    }
    emitSlotStatusEvent(slot, state, detail, roomId)
  }

  private fun emitSlotStatusEvent(slot: ChannelSlot, state: String, detail: String?, roomId: String = slot.roomId) {
    if (slot.key == DEFAULT_CHANNEL) {
      emit("PocketNimChatroom:status", Arguments.createMap().apply {
        putString("roomId", roomId)
        putString("state", state)
        putString("detail", detail ?: "")
      })
    } else {
      emit("PocketNimChatroom:channelStatus", Arguments.createMap().apply {
        putString("channelKey", slot.key)
        putString("roomId", roomId)
        putString("state", state)
        putString("detail", detail ?: "")
      })
    }
  }

  private fun handlePendingStatus(pendingOwner: NimChatroomClient, state: String, detail: String?) {
    when (state) {
      "connected" -> {
        var targetSlot: ChannelSlot? = null
        var previousClient: NimChatroomClient? = null
        var supersededConnectPromise: Promise? = null
        var switchPromise: Promise? = null
        var timeoutRunnable: Runnable? = null
        synchronized(channelsLock) {
          val slot = channels.values.firstOrNull { it.pendingClient === pendingOwner } ?: return
          targetSlot = slot
          previousClient = slot.client
          supersededConnectPromise = slot.connectPromise
          switchPromise = slot.switchPromise
          timeoutRunnable = slot.switchTimeout
          slot.pendingClient = null
          slot.connectPromise = null
          slot.switchPromise = null
          slot.switchTimeout = null
          slot.client = pendingOwner
          slot.roomId = slot.pendingRoomId
          slot.pendingRoomId = ""
          slot.lastStatus = "connected"
          slot.lastStatusDetail = ""
        }
        timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        supersededConnectPromise?.reject("E_CANCELLED", "已切换到新房间")
        // 旧 client 的 stop() 会 join 线程，必须丢到 teardown 线程，不能在 mainHandler 上阻塞。
        stopClientAsync(previousClient)
        val activeSlot = targetSlot
        if (activeSlot != null) {
          val shouldEmit = synchronized(channelsLock) { activeSlot.client === pendingOwner }
          if (shouldEmit) emitSlotStatusEvent(activeSlot, "connected", "")
        }
        switchPromise?.resolve(true)
      }
      "error", "disconnected" -> {
        var targetSlot: ChannelSlot? = null
        var switchPromise: Promise? = null
        var timeoutRunnable: Runnable? = null
        var shouldEmitFailure = false
        val fallbackMsg = if (state == "error") "切换成员聊天室失败" else "成员聊天室连接中断"
        val resolvedDetail = detail?.takeIf { it.isNotBlank() } ?: fallbackMsg
        val nextState = if (state == "error") "error" else "disconnected"
        synchronized(channelsLock) {
          val slot = channels.values.firstOrNull { it.pendingClient === pendingOwner } ?: return
          targetSlot = slot
          switchPromise = slot.switchPromise
          timeoutRunnable = slot.switchTimeout
          slot.pendingClient = null
          slot.switchPromise = null
          slot.switchTimeout = null
          slot.pendingRoomId = ""
          val oldStillRunning = slot.client?.isConnected() == true
          if (!oldStillRunning) {
            slot.lastStatus = nextState
            slot.lastStatusDetail = resolvedDetail
            shouldEmitFailure = true
          }
        }
        timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        stopClientAsync(pendingOwner)
        if (shouldEmitFailure) {
          targetSlot?.let { emitSlotStatusEvent(it, nextState, resolvedDetail) }
        }
        switchPromise?.reject("E_SWITCH", resolvedDetail)
      }
      else -> {}
    }
  }

  @ReactMethod
  fun connect(appKey: String, account: String, token: String, roomId: String, promise: Promise) {
    connectInternal(DEFAULT_CHANNEL, appKey, account, token, roomId, autoReconnect = true, promise = promise)
  }

  @ReactMethod
  fun connectChannel(
    channelKey: String,
    appKey: String,
    account: String,
    token: String,
    roomId: String,
    promise: Promise,
  ) {
    val key = channelKey.trim()
    if (key.isEmpty() || key == DEFAULT_CHANNEL) {
      promise.reject("E_PARAM", "无效的聊天室通道标识")
      return
    }
    connectInternal(key, appKey, account, token, roomId, autoReconnect = false, promise = promise)
  }

  @ReactMethod
  fun connectChannelAuto(
    channelKey: String,
    appKey: String,
    account: String,
    token: String,
    roomId: String,
    autoReconnect: Boolean,
    promise: Promise,
  ) {
    val key = channelKey.trim()
    if (key.isEmpty() || key == DEFAULT_CHANNEL) {
      promise.reject("E_PARAM", "无效的聊天室通道标识")
      return
    }
    connectInternal(key, appKey, account, token, roomId, autoReconnect = autoReconnect, promise = promise)
  }

  @ReactMethod
  fun fetchChannelHistory(channelKey: String, limit: Int, anchorTime: Double, promise: Promise) {
    val key = channelKey.trim().ifEmpty { DEFAULT_CHANNEL }
    val usesHub: Boolean
    val active: NimChatroomClient?
    val roomIdSnapshot: String
    synchronized(channelsLock) {
      val slot = channels[key]
      usesHub = slot?.usesGlobalFeedHub == true
      active = slot?.client
      roomIdSnapshot = slot?.roomId.orEmpty()
    }
    if (!usesHub && active == null) {
      promise.reject("E_STATE", "聊天室通道尚未连接")
      return
    }
    val safeAnchor =
      if (anchorTime > 0.0) anchorTime.toLong() else System.currentTimeMillis() + 60_000L
    ioExecutor.execute {
      try {
        val callback: (Boolean, List<NimChatroomMessage>, String?) -> Unit = { ok, list, err ->
          if (!ok) {
            runCatching { promise.reject("E_HISTORY", err ?: "拉取聊天室历史失败") }
          } else {
            val arr = Arguments.createArray()
            for (message in list) {
              arr.pushMap(
                Arguments.createMap().apply {
                  putString("channelKey", key)
                  putString("roomId", roomIdSnapshot)
                  putString("uuid", message.uuid)
                  putInt("msgType", message.msgType)
                  putString("text", message.text)
                  putString("fromNick", message.fromNick)
                  putString("fromAvatar", message.fromAvatar)
                  putString("fromAccount", message.fromAccount)
                  putDouble("time", message.time.toDouble())
                  putString("ext", message.remoteExtension.toString())
                  putString("customRaw", message.customRaw)
                },
              )
            }
            runCatching { promise.resolve(arr) }
          }
        }
        if (usesHub) {
          NimGlobalFeedHub.fetchHistory(limit = limit.coerceIn(1, 100), anchorTime = safeAnchor, callback = callback)
        } else {
          active!!.fetchHistory(limit = limit.coerceIn(1, 100), anchorTime = safeAnchor, callback = callback)
        }
      } catch (t: Throwable) {
        runCatching { promise.reject("E_HISTORY", t.message ?: "拉取聊天室历史失败") }
      }
    }
  }

  private fun connectInternal(
    channelKey: String,
    appKey: String,
    account: String,
    token: String,
    roomId: String,
    autoReconnect: Boolean,
    promise: Promise,
  ) {
    val slot = getOrCreateSlot(channelKey)
    var created: NimChatroomClient? = null
    var createdHubListener: NimChatroomClient.Listener? = null
    try {
      if (appKey.isBlank() || account.isBlank() || token.isBlank() || !roomId.matches(Regex("^\\d{1,32}$"))) {
        promise.reject("E_PARAM", "缺少有效的 appKey/account/token/roomId")
        return
      }
      if (roomId == NimGlobalFeedHub.GLOBAL_FEED_ROOM_ID) {
        val hubListener = object : NimChatroomClient.Listener {
          override fun onStatus(state: String, detail: String?) {
            val activeHub = synchronized(channelsLock) { slot.hubListener === this && slot.usesGlobalFeedHub }
            if (!activeHub) return
            when (state) {
              "connected" -> {
                val p = synchronized(channelsLock) {
                  if (slot.hubListener !== this) null
                  else slot.connectPromise.also { slot.connectPromise = null }
                }
                p?.resolve(true)
              }
              "error" -> {
                val p = synchronized(channelsLock) {
                  if (slot.hubListener !== this) null
                  else slot.connectPromise.also { slot.connectPromise = null }
                }
                p?.reject("E_CONNECT", detail ?: "聊天室连接失败")
              }
              "disconnected" -> {
                val p = synchronized(channelsLock) {
                  if (slot.hubListener !== this) null
                  else slot.connectPromise.also { slot.connectPromise = null }
                }
                p?.reject("E_CONNECT", detail ?: "聊天室已断开")
              }
            }
            emitSlotStatus(slot, state, detail, roomId)
          }

          override fun onMessage(message: NimChatroomMessage) {
            val activeHub = synchronized(channelsLock) { slot.hubListener === this && slot.usesGlobalFeedHub }
            if (!activeHub) return
            emitMessageForSlot(slot, message, roomId)
          }

          override fun onOnlineCount(count: Int) {
            val activeHub = synchronized(channelsLock) {
              slot.hubListener === this && slot.usesGlobalFeedHub && slot.key == DEFAULT_CHANNEL
            }
            if (!activeHub) return
            emit("PocketNimChatroom:online", Arguments.createMap().apply { putString("roomId", roomId); putInt("count", count) })
          }

          override fun onSendResult(idClient: String, ok: Boolean, detail: String?) {
            val activeHub = synchronized(channelsLock) { slot.hubListener === this && slot.usesGlobalFeedHub }
            if (!activeHub) return
            val p = synchronized(slot.sendLock) { slot.sendPromises.remove(idClient) }
            if (ok) p?.resolve(idClient) else p?.reject("E_SEND", detail ?: "发送弹幕失败")
            if (slot.key == DEFAULT_CHANNEL) {
              emit("PocketNimChatroom:sendResult", Arguments.createMap().apply {
                putString("idClient", idClient)
                putBoolean("ok", ok)
                putString("detail", detail ?: "")
              })
            }
          }
        }
        createdHubListener = hubListener
        val oldClient: NimChatroomClient?
        val oldPendingClient: NimChatroomClient?
        val oldHubListener: NimChatroomClient.Listener?
        val oldUsesHub: Boolean
        val oldConnect: Promise?
        val oldSwitch: Promise?
        val timeout: Runnable?
        synchronized(channelsLock) {
          oldClient = slot.client
          oldPendingClient = slot.pendingClient
          oldHubListener = slot.hubListener
          oldUsesHub = slot.usesGlobalFeedHub
          oldConnect = slot.connectPromise
          oldSwitch = slot.switchPromise
          timeout = slot.switchTimeout
          slot.pendingClient = null
          slot.pendingRoomId = ""
          slot.switchPromise = null
          slot.switchTimeout = null
          slot.usesGlobalFeedHub = true
          slot.hubListener = hubListener
          slot.client = null
          slot.roomId = roomId
          slot.connectPromise = promise
          slot.lastStatus = "connecting"
          slot.lastStatusDetail = null
        }
        timeout?.let { mainHandler.removeCallbacks(it) }
        if (oldUsesHub && oldHubListener != null) {
          NimGlobalFeedHub.detachForeground(oldHubListener)
        }
        stopClientAsync(oldPendingClient)
        stopClientAsync(oldClient)
        oldConnect?.reject("E_CANCELLED", "已重连")
        oldSwitch?.reject("E_CANCELLED", "已断开")
        val pendingSends = synchronized(slot.sendLock) {
          val list = slot.sendPromises.values.toList()
          slot.sendPromises.clear()
          list
        }
        for (p in pendingSends) p.reject("E_CANCELLED", "已断开")
        val stillActiveHub = synchronized(channelsLock) {
          slot.hubListener === hubListener && slot.usesGlobalFeedHub
        }
        if (stillActiveHub) {
          NimGlobalFeedHub.attachForeground(appKey, account, token, hubListener)
        }
        return
      }
      val listener = SlotListener(slot, roomId)
      val next = NimChatroomClient(
        appKey,
        account,
        token,
        roomId,
        listener,
        autoReconnect = autoReconnect,
        pollOnlineCount = (channelKey == DEFAULT_CHANNEL),
      )
      created = next
      listener.owner = next
      val oldClient: NimChatroomClient?
      val oldPendingClient: NimChatroomClient?
      val oldHubListener: NimChatroomClient.Listener?
      val oldUsesHub: Boolean
      val oldConnect: Promise?
      val oldSwitch: Promise?
      val timeout: Runnable?
      synchronized(channelsLock) {
        oldClient = slot.client
        oldPendingClient = slot.pendingClient
        oldHubListener = slot.hubListener
        oldUsesHub = slot.usesGlobalFeedHub
        oldConnect = slot.connectPromise
        oldSwitch = slot.switchPromise
        timeout = slot.switchTimeout
        slot.pendingClient = null
        slot.pendingRoomId = ""
        slot.switchPromise = null
        slot.switchTimeout = null
        slot.usesGlobalFeedHub = false
        slot.hubListener = null
        slot.client = next
        slot.roomId = roomId
        slot.connectPromise = promise
        slot.lastStatus = "connecting"
        slot.lastStatusDetail = null
      }
      timeout?.let { mainHandler.removeCallbacks(it) }
      if (oldUsesHub && oldHubListener != null) {
        NimGlobalFeedHub.detachForeground(oldHubListener)
      }
      stopClientAsync(oldPendingClient)
      stopClientAsync(oldClient)
      oldConnect?.reject("E_CANCELLED", "已重连")
      oldSwitch?.reject("E_CANCELLED", "已断开")
      val pendingSends = synchronized(slot.sendLock) {
        val list = slot.sendPromises.values.toList()
        slot.sendPromises.clear()
        list
      }
      for (p in pendingSends) p.reject("E_CANCELLED", "已断开")
      next.start()
    } catch (t: Throwable) {
      val failed = created
      val failedHubListener = createdHubListener
      var rolledBack = false
      synchronized(channelsLock) {
        // start() 失败时必须把刚写入 slot 的 client/roomId 回滚，避免留下“已连接”的空壳。
        if (failed != null && slot.client === failed) {
          slot.client = null
          slot.roomId = ""
          rolledBack = true
        }
        if (failedHubListener != null && slot.hubListener === failedHubListener) {
          slot.hubListener = null
          slot.usesGlobalFeedHub = false
          slot.roomId = ""
          rolledBack = true
        }
        if (slot.connectPromise === promise) slot.connectPromise = null
        if (rolledBack) {
          slot.lastStatus = "error"
          slot.lastStatusDetail = t.message ?: t.javaClass.simpleName
        }
      }
      if (failedHubListener != null) {
        NimGlobalFeedHub.detachForeground(failedHubListener)
      }
      stopClientAsync(failed)
      if (rolledBack) emitSlotStatusEvent(slot, "error", t.message ?: t.javaClass.simpleName)
      promise.reject("E_CONNECT", t)
    }
  }

  @ReactMethod
  fun switchChannelRoom(
    channelKey: String,
    appKey: String,
    account: String,
    token: String,
    nextRoomId: String,
    promise: Promise,
  ) {
    val key = channelKey.trim()
    if (key.isEmpty() || key == DEFAULT_CHANNEL) {
      promise.reject("E_PARAM", "无效的聊天室通道标识")
      return
    }
    if (appKey.isBlank() || account.isBlank() || token.isBlank() || !nextRoomId.matches(Regex("^\\d{1,32}$"))) {
      promise.reject("E_PARAM", "口袋入场响应没有返回有效的成员聊天室")
      return
    }
    val slot = getOrCreateSlot(key)
    val listener = SlotListener(slot, nextRoomId)
    val nextClient = NimChatroomClient(
      appKey,
      account,
      token,
      nextRoomId,
      listener,
      autoReconnect = false,
      pollOnlineCount = false,
    )
    listener.owner = nextClient

    val timeoutRunnable = Runnable {
      var rejectPromise: Promise? = null
      var targetSlot: ChannelSlot? = null
      var shouldEmitFailure = false
      synchronized(channelsLock) {
        if (slot.pendingClient === nextClient) {
          rejectPromise = slot.switchPromise
          targetSlot = slot
          slot.pendingClient = null
          slot.switchPromise = null
          slot.switchTimeout = null
          slot.pendingRoomId = ""
          if (slot.client?.isConnected() != true) {
            slot.lastStatus = "error"
            slot.lastStatusDetail = SWITCH_TIMEOUT_MESSAGE
            shouldEmitFailure = true
          }
        }
      }
      if (targetSlot != null) {
        stopClientAsync(nextClient)
        if (shouldEmitFailure) {
          emitSlotStatusEvent(targetSlot!!, "error", SWITCH_TIMEOUT_MESSAGE)
        }
      }
      rejectPromise?.reject("E_TIMEOUT", SWITCH_TIMEOUT_MESSAGE)
    }

    synchronized(channelsLock) {
      if (slot.pendingClient != null) {
        promise.reject("E_BUSY", "正在连接成员聊天室，请稍候")
        return
      }
      slot.pendingClient = nextClient
      slot.pendingRoomId = nextRoomId
      slot.switchPromise = promise
      slot.switchTimeout = timeoutRunnable
    }
    mainHandler.postDelayed(timeoutRunnable, SWITCH_ROOM_TIMEOUT_MS)
    try {
      nextClient.start()
    } catch (t: Throwable) {
      mainHandler.removeCallbacks(timeoutRunnable)
      val detail = t.message ?: t.javaClass.simpleName
      var targetSlot: ChannelSlot? = null
      var shouldEmitFailure = false
      synchronized(channelsLock) {
        if (slot.pendingClient === nextClient) {
          targetSlot = slot
          slot.pendingClient = null
          slot.switchPromise = null
          slot.switchTimeout = null
          slot.pendingRoomId = ""
          if (slot.client?.isConnected() != true) {
            slot.lastStatus = "error"
            slot.lastStatusDetail = detail
            shouldEmitFailure = true
          }
        }
      }
      stopClientAsync(nextClient)
      if (shouldEmitFailure) {
        targetSlot?.let { emitSlotStatusEvent(it, "error", detail) }
      }
      promise.reject("E_SWITCH", t)
    }
  }

  @ReactMethod
  fun send(text: String, customJson: String, promise: Promise) {
    val slot: ChannelSlot?
    val active: NimChatroomClient?
    synchronized(channelsLock) {
      slot = channels[DEFAULT_CHANNEL]
      active = slot?.client
    }
    if (slot == null || active == null) {
      promise.reject("E_STATE", "聊天室尚未连接")
      return
    }
    var registeredId: String? = null
    try {
      val custom = try {
        if (customJson.isBlank()) JSONObject() else JSONObject(customJson)
      } catch (_: Throwable) {
        JSONObject()
      }

      active.sendText(text, custom) { id ->
        registeredId = id
        synchronized(slot.sendLock) { slot.sendPromises[id] = promise }
      }
    } catch (t: Throwable) {
      val id = registeredId
      val shouldReject = id == null || synchronized(slot.sendLock) { slot.sendPromises.remove(id) } != null
      if (shouldReject) {
        promise.reject("E_SEND", t)
      }
    }
  }

  @ReactMethod
  fun disconnect() {
    val slot = synchronized(channelsLock) { channels[DEFAULT_CHANNEL] } ?: return
    disconnectSlot(slot, emitDisconnected = true)
  }

  @ReactMethod
  fun disconnectChannel(channelKey: String) {
    val key = channelKey.trim()
    if (key.isEmpty() || key == DEFAULT_CHANNEL) return
    val slot = synchronized(channelsLock) { channels[key] } ?: return
    disconnectSlot(slot, emitDisconnected = true)
  }

  @ReactMethod
  fun status(promise: Promise) {
    val (state, detail) = synchronized(channelsLock) {
      val slot = channels[DEFAULT_CHANNEL]
      (slot?.lastStatus ?: "idle") to (slot?.lastStatusDetail ?: "")
    }
    promise.resolve(Arguments.createMap().apply {
      putString("state", state)
      putString("detail", detail)
      putBoolean("connected", state == "connected")
    })
  }

  @ReactMethod
  fun channelStatus(channelKey: String, promise: Promise) {
    val key = channelKey.trim().ifEmpty { DEFAULT_CHANNEL }
    val (state, detail) = synchronized(channelsLock) {
      val slot = channels[key]
      (slot?.lastStatus ?: "idle") to (slot?.lastStatusDetail ?: "")
    }
    promise.resolve(Arguments.createMap().apply {
      putString("state", state)
      putString("detail", detail)
      putBoolean("connected", state == "connected")
    })
  }

  private fun disconnectSlot(slot: ChannelSlot, emitDisconnected: Boolean) {
    val oldRoomId: String
    val oldClient: NimChatroomClient?
    val pendingClient: NimChatroomClient?
    val oldHubListener: NimChatroomClient.Listener?
    val oldUsesHub: Boolean
    val oldConnect: Promise?
    val oldSwitch: Promise?
    val timeout: Runnable?
    var shouldEmitDisconnected = false
    synchronized(channelsLock) {
      oldRoomId = slot.roomId
      oldClient = slot.client
      pendingClient = slot.pendingClient
      oldHubListener = slot.hubListener
      oldUsesHub = slot.usesGlobalFeedHub
      oldConnect = slot.connectPromise
      oldSwitch = slot.switchPromise
      timeout = slot.switchTimeout
      slot.client = null
      slot.pendingClient = null
      slot.hubListener = null
      slot.usesGlobalFeedHub = false
      slot.roomId = ""
      slot.pendingRoomId = ""
      slot.connectPromise = null
      slot.switchPromise = null
      slot.switchTimeout = null
      // 状态与 client/room 在同一把锁内一起更新，避免 disconnect 后还残留 connected。
      slot.lastStatus = "disconnected"
      slot.lastStatusDetail = null
      shouldEmitDisconnected = emitDisconnected
    }
    timeout?.let { mainHandler.removeCallbacks(it) }
    if (oldUsesHub && oldHubListener != null) {
      NimGlobalFeedHub.detachForeground(oldHubListener)
    }
    // stop() 会 join 连接线程（最长 2 秒），必须放到 teardown 线程，不能阻塞 RN 主队列。
    stopClientAsync(pendingClient)
    stopClientAsync(oldClient)
    oldConnect?.reject("E_CANCELLED", "已断开")
    oldSwitch?.reject("E_CANCELLED", "已断开")
    val pendingSends = synchronized(slot.sendLock) {
      val list = slot.sendPromises.values.toList()
      slot.sendPromises.clear()
      list
    }
    for (promise in pendingSends) promise.reject("E_CANCELLED", "已断开")
    if (shouldEmitDisconnected) {
      emitSlotStatusEvent(slot, "disconnected", null, oldRoomId)
    }
  }

  override fun invalidate() {
    val snapshot = synchronized(channelsLock) { channels.values.toList() }
    for (slot in snapshot) {
      disconnectSlot(slot, emitDisconnected = false)
    }
    // 不阻塞等待队列跑完；守护线程会继续把已排队的 stop 执行完，随后自行退出。
    try { teardownExecutor.shutdown() } catch (_: Throwable) {}
    try { ioExecutor.shutdown() } catch (_: Throwable) {}
    super.invalidate()
  }

  companion object {
    private const val DEFAULT_CHANNEL = "live"
    private const val SWITCH_ROOM_TIMEOUT_MS = 15_000L
    private const val SWITCH_TIMEOUT_MESSAGE = "连接成员聊天室超时"
  }
}
