package com.yk1z.yayamsg.nim

import android.os.Handler
import android.os.Looper
import java.util.concurrent.CopyOnWriteArraySet

object NimGlobalFeedHub {
  const val GLOBAL_FEED_ROOM_ID = "59260116"
  private const val HEARTBEAT_FOREGROUND_MS = 15_000L
  private const val HEARTBEAT_BACKGROUND_MS = 40_000L

  private val lock = Any()
  private val main = Handler(Looper.getMainLooper())
  private val listeners = CopyOnWriteArraySet<NimChatroomClient.Listener>()

  @Volatile private var client: NimChatroomClient? = null
  private var currentAppKey: String = ""
  private var currentAccount: String = ""
  private var currentToken: String = ""

  @Volatile var lastStatus: String = "disconnected"
    private set
  @Volatile var lastDetail: String? = null
    private set

  private var foregroundActive: Boolean = false
  private var backgroundActive: Boolean = false
  private var latestHistoryInFlight: Boolean = false
  private val latestHistoryWaiters = mutableListOf<(Boolean, List<NimChatroomMessage>, String?) -> Unit>()

  private class HubListener : NimChatroomClient.Listener {
    @Volatile var owner: NimChatroomClient? = null

    override fun onStatus(state: String, detail: String?) {
      val currentOwner = owner ?: return
      synchronized(lock) {
        if (currentOwner !== client) return
        lastStatus = state
        lastDetail = detail
      }
      for (l in listeners) {
        runCatching { l.onStatus(state, detail) }
      }
    }

    override fun onMessage(message: NimChatroomMessage) {
      val currentOwner = owner ?: return
      if (currentOwner !== synchronized(lock) { client }) return
      for (l in listeners) {
        runCatching { l.onMessage(message) }
      }
    }

    override fun onOnlineCount(count: Int) {
      val currentOwner = owner ?: return
      if (currentOwner !== synchronized(lock) { client }) return
      for (l in listeners) {
        runCatching { l.onOnlineCount(count) }
      }
    }

    override fun onSendResult(idClient: String, ok: Boolean, detail: String?) {
      val currentOwner = owner ?: return
      if (currentOwner !== synchronized(lock) { client }) return
      for (l in listeners) {
        runCatching { l.onSendResult(idClient, ok, detail) }
      }
    }
  }

  private fun isReusableState(state: String): Boolean {
    return state == "connected" || state == "connecting" || state == "reconnecting"
  }

  fun attachForeground(
    appKey: String,
    account: String,
    token: String,
    listener: NimChatroomClient.Listener,
  ) {
    listeners.add(listener)
    val oldClient: NimChatroomClient?
    val newClient: NimChatroomClient?
    val reusedClient: NimChatroomClient?
    val reusedState: Pair<String, String?>?

    synchronized(lock) {
      foregroundActive = true
      val existing = client
      val sameCredentials =
        existing != null &&
          currentAppKey == appKey &&
          currentAccount == account &&
          currentToken == token
      if (sameCredentials && isReusableState(lastStatus)) {
        existing!!.heartbeatIntervalMs = HEARTBEAT_FOREGROUND_MS
        oldClient = null
        newClient = null
        reusedClient = existing
        reusedState = lastStatus to lastDetail
      } else {
        oldClient = existing
        val hubListener = HubListener()
        val created = NimChatroomClient(
          appKey = appKey,
          account = account,
          token = token,
          roomId = GLOBAL_FEED_ROOM_ID,
          listener = hubListener,
          autoReconnect = true,
          pollOnlineCount = false,
        )
        hubListener.owner = created
        created.heartbeatIntervalMs = HEARTBEAT_FOREGROUND_MS
        client = created
        currentAppKey = appKey
        currentAccount = account
        currentToken = token
        lastStatus = "connecting"
        lastDetail = null
        newClient = created
        reusedClient = null
        reusedState = null
      }
    }

    if (reusedClient != null && reusedState != null) {
      if (!reusedClient.isConnected()) {
        reusedClient.nudgeReconnect(resetBackoff = true)
        main.post {
          if (listeners.contains(listener)) {
            runCatching { listener.onStatus(reusedState.first, reusedState.second) }
          }
        }
        return
      }
      // 复用后台长连接时若距上次收包已超过 25s，先在后台线程探活；
      // 若底层套接字已半开失效，直接触发重连并等待新 13/2 回包，避免前台刚一连接就往死 socket 发 13/9 超时。
      if (reusedState.first == "connected" && reusedClient.lastRxAgeMs() > 25_000L) {
        Thread({
          val alive = reusedClient.probeAlive(staleThresholdMs = 60_000L)
          if (alive) {
            main.post {
              if (listeners.contains(listener)) {
                val cur = synchronized(lock) { if (client === reusedClient) lastStatus to lastDetail else null }
                if (cur != null) {
                  runCatching { listener.onStatus(cur.first, cur.second) }
                }
              }
            }
          }
        }, "nim-global-feed-probe").apply {
          isDaemon = true
          start()
        }
        return
      }
      main.post {
        if (listeners.contains(listener)) {
          runCatching { listener.onStatus(reusedState.first, reusedState.second) }
        }
      }
      return
    }

    oldClient?.stopAsync()
    newClient?.start()
  }

  fun detachForeground(listener: NimChatroomClient.Listener) {
    listeners.remove(listener)
    val toStop: NimChatroomClient?
    synchronized(lock) {
      foregroundActive = false
      val active = client
      if (backgroundActive && active != null) {
        active.heartbeatIntervalMs = HEARTBEAT_BACKGROUND_MS
        toStop = null
      } else {
        toStop = active
        client = null
        currentAppKey = ""
        currentAccount = ""
        currentToken = ""
        lastStatus = "disconnected"
        lastDetail = null
      }
    }
    toStop?.stopAsync()
  }

  fun attachBackground(
    appKey: String,
    account: String,
    token: String,
    listener: NimChatroomClient.Listener,
  ) {
    listeners.add(listener)
    val oldClient: NimChatroomClient?
    val newClient: NimChatroomClient?
    val reusedClient: NimChatroomClient?
    val reusedState: Pair<String, String?>?

    synchronized(lock) {
      backgroundActive = true
      val existing = client
      val sameCredentials =
        existing != null &&
          currentAppKey == appKey &&
          currentAccount == account &&
          currentToken == token
      if (sameCredentials && isReusableState(lastStatus)) {
        existing!!.heartbeatIntervalMs =
          if (foregroundActive) HEARTBEAT_FOREGROUND_MS else HEARTBEAT_BACKGROUND_MS
        oldClient = null
        newClient = null
        reusedClient = existing
        reusedState = lastStatus to lastDetail
      } else {
        oldClient = existing
        val hubListener = HubListener()
        val created = NimChatroomClient(
          appKey = appKey,
          account = account,
          token = token,
          roomId = GLOBAL_FEED_ROOM_ID,
          listener = hubListener,
          autoReconnect = true,
          pollOnlineCount = false,
        )
        hubListener.owner = created
        created.heartbeatIntervalMs =
          if (foregroundActive) HEARTBEAT_FOREGROUND_MS else HEARTBEAT_BACKGROUND_MS
        client = created
        currentAppKey = appKey
        currentAccount = account
        currentToken = token
        lastStatus = "connecting"
        lastDetail = null
        newClient = created
        reusedClient = null
        reusedState = null
      }
    }

    if (reusedClient != null && reusedState != null) {
      if (!reusedClient.isConnected()) {
        reusedClient.nudgeReconnect(resetBackoff = false)
      }
      main.post {
        if (listeners.contains(listener)) {
          runCatching { listener.onStatus(reusedState.first, reusedState.second) }
        }
      }
      return
    }

    oldClient?.stopAsync()
    newClient?.start()
  }

  fun detachBackground(listener: NimChatroomClient.Listener) {
    listeners.remove(listener)
    val toStop: NimChatroomClient?
    synchronized(lock) {
      backgroundActive = false
      val active = client
      if (foregroundActive && active != null) {
        active.heartbeatIntervalMs = HEARTBEAT_FOREGROUND_MS
        toStop = null
      } else {
        toStop = active
        client = null
        currentAppKey = ""
        currentAccount = ""
        currentToken = ""
        lastStatus = "disconnected"
        lastDetail = null
      }
    }
    toStop?.stopAsync()
  }

  fun fetchHistory(
    limit: Int = 30,
    anchorTime: Long = System.currentTimeMillis() + 60_000L,
    callback: (Boolean, List<NimChatroomMessage>, String?) -> Unit,
  ) {
    val active = synchronized(lock) { client }
    if (active == null) {
      main.post { callback(false, emptyList(), "聊天室尚未连接") }
      return
    }
    val now = System.currentTimeMillis()
    val isLatestQuery = anchorTime <= 0L || anchorTime >= now - 5_000L
    if (isLatestQuery) {
      val shouldDispatch: Boolean
      synchronized(lock) {
        latestHistoryWaiters.add(callback)
        if (latestHistoryInFlight) {
          shouldDispatch = false
        } else {
          latestHistoryInFlight = true
          shouldDispatch = true
        }
      }
      if (!shouldDispatch) return
      active.fetchHistory(limit = limit.coerceIn(1, 100), anchorTime = anchorTime) { ok, list, err ->
        val waiters = synchronized(lock) {
          latestHistoryInFlight = false
          val copy = latestHistoryWaiters.toList()
          latestHistoryWaiters.clear()
          copy
        }
        for (waiter in waiters) {
          runCatching { waiter(ok, list, err) }
        }
      }
      return
    }
    active.fetchHistory(limit = limit, anchorTime = anchorTime, callback = callback)
  }

  fun isConnected(): Boolean = synchronized(lock) { client?.isConnected() == true }

  fun lastRxAgeMs(): Long = synchronized(lock) { client?.lastRxAgeMs() ?: Long.MAX_VALUE }

  fun probeAlive(staleThresholdMs: Long = 90_000L): Boolean {
    val active = synchronized(lock) { client } ?: return false
    return active.probeAlive(staleThresholdMs)
  }

  fun nudgeReconnect(resetBackoff: Boolean = false) {
    val active: NimChatroomClient?
    var created: NimChatroomClient? = null
    synchronized(lock) {
      val existing = client
      if (existing != null) {
        active = existing
      } else if (
        (foregroundActive || backgroundActive) &&
          currentAppKey.isNotBlank() &&
          currentAccount.isNotBlank() &&
          currentToken.isNotBlank()
      ) {
        val hubListener = HubListener()
        val next = NimChatroomClient(
          appKey = currentAppKey,
          account = currentAccount,
          token = currentToken,
          roomId = GLOBAL_FEED_ROOM_ID,
          listener = hubListener,
          autoReconnect = true,
          pollOnlineCount = false,
        )
        hubListener.owner = next
        next.heartbeatIntervalMs =
          if (foregroundActive) HEARTBEAT_FOREGROUND_MS else HEARTBEAT_BACKGROUND_MS
        client = next
        lastStatus = "connecting"
        lastDetail = null
        created = next
        active = null
      } else {
        active = null
      }
    }
    if (created != null) {
      created!!.start()
      return
    }
    if (active != null && !active.isConnected()) {
      active.nudgeReconnect(resetBackoff)
    }
  }
}
