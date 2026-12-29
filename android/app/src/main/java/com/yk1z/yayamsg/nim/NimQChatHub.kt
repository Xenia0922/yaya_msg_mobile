package com.yk1z.yayamsg.nim

import android.os.Handler
import android.os.Looper
import java.util.concurrent.CopyOnWriteArraySet

object NimQChatHub {
  private const val HEARTBEAT_FOREGROUND_MS = 15_000L
  private const val HEARTBEAT_BACKGROUND_MS = 40_000L

  private val lock = Any()
  private val main = Handler(Looper.getMainLooper())
  private val listeners = CopyOnWriteArraySet<NimQChatClient.Listener>()

  @Volatile private var client: NimQChatClient? = null
  private var currentAppKey: String = ""
  private var currentAccount: String = ""
  private var currentToken: String = ""

  @Volatile var lastQChatState: String = "disconnected"
    private set
  @Volatile var lastNimState: String = "disconnected"
    private set
  @Volatile var lastQChatDetail: String? = null
    private set
  @Volatile var lastNimDetail: String? = null
    private set

  private var foregroundActive: Boolean = false
  private var backgroundActive: Boolean = false
  private val foregroundServerIds = LinkedHashSet<String>()
  private val backgroundServerIds = LinkedHashSet<String>()
  private val desiredServerIds = LinkedHashSet<String>()

  private class HubListener : NimQChatClient.Listener {
    @Volatile var owner: NimQChatClient? = null

    override fun onStatus(state: String, detail: String?) {
      val currentOwner = owner ?: return
      val resubIds: List<String>
      synchronized(lock) {
        if (currentOwner !== client) return
        lastQChatState = state
        lastQChatDetail = detail
        resubIds = if (state == "connected") {
          (backgroundServerIds + foregroundServerIds + desiredServerIds).filter { it.isNotBlank() }.distinct()
        } else {
          emptyList()
        }
      }
      if (resubIds.isNotEmpty()) {
        Thread({
          try {
            if (currentOwner === synchronized(lock) { client } && currentOwner.isQChatConnected()) {
              currentOwner.subscribeServers(resubIds)
            }
          } catch (_: Throwable) {
          }
        }, "nim-hub-resub").also { it.isDaemon = true; it.start() }
      }
      for (l in listeners) {
        runCatching { l.onStatus(state, detail) }
      }
    }

    override fun onNimStatus(state: String, detail: String?) {
      val currentOwner = owner ?: return
      synchronized(lock) {
        if (currentOwner !== client) return
        lastNimState = state
        lastNimDetail = detail
      }
      for (l in listeners) {
        runCatching { l.onNimStatus(state, detail) }
      }
    }

    override fun onNimKicked(clientType: Int, detail: String?) {
      val currentOwner = owner ?: return
      if (currentOwner !== synchronized(lock) { client }) return
      for (l in listeners) {
        runCatching { l.onNimKicked(clientType, detail) }
      }
    }

    override fun onMessage(message: NimQChatMessage) {
      val currentOwner = owner ?: return
      if (currentOwner !== synchronized(lock) { client }) return
      for (l in listeners) {
        runCatching { l.onMessage(message) }
      }
    }

    override fun onCustomNotification(notification: NimCustomNotification) {
      val currentOwner = owner ?: return
      if (currentOwner !== synchronized(lock) { client }) return
      for (l in listeners) {
        runCatching { l.onCustomNotification(notification) }
      }
    }
  }

  private fun isReusableState(state: String): Boolean {
    return state == "connected" || state == "connecting" || state == "reconnecting"
  }

  fun removeListener(listener: NimQChatClient.Listener) {
    listeners.remove(listener)
  }

  fun attachForeground(
    appKey: String,
    account: String,
    token: String,
    listener: NimQChatClient.Listener,
  ) {
    listeners.add(listener)
    val oldClient: NimQChatClient?
    val newClient: NimQChatClient?
    val reusedState: Pair<String, String?>?
    val reusedNimState: Pair<String, String?>?
    val reusedClient: NimQChatClient?
    val resubIds: List<String>

    synchronized(lock) {
      foregroundActive = true
      val existing = client
      val sameCredentials =
        existing != null &&
          currentAppKey == appKey &&
          currentAccount == account &&
          currentToken == token
      if (sameCredentials && (isReusableState(lastQChatState) || lastNimState == "connected")) {
        existing!!.setHeartbeatIntervalMs(HEARTBEAT_FOREGROUND_MS)
        oldClient = null
        newClient = null
        reusedClient = existing
        reusedState = lastQChatState to lastQChatDetail
        reusedNimState = lastNimState to lastNimDetail
        resubIds = emptyList()
      } else {
        oldClient = existing
        val hubListener = HubListener()
        val created = NimQChatClient(appKey, account, token, hubListener)
        hubListener.owner = created
        created.setHeartbeatIntervalMs(HEARTBEAT_FOREGROUND_MS)
        client = created
        if (currentAppKey != appKey || currentAccount != account || currentToken != token) {
          desiredServerIds.clear()
        }
        currentAppKey = appKey
        currentAccount = account
        currentToken = token
        lastQChatState = "connecting"
        lastNimState = "connecting"
        lastQChatDetail = null
        lastNimDetail = null
        newClient = created
        reusedClient = null
        reusedState = null
        reusedNimState = null
        resubIds = (backgroundServerIds + desiredServerIds).distinct()
      }
    }

    if (reusedClient != null && reusedState != null && reusedNimState != null) {
      val nimAliveNow = reusedClient.isNimConnected()
      if (reusedState.first != "connected" || !nimAliveNow) {
        reusedClient.nudgeReconnect(resetBackoff = true, forceAfterKick = true)
      }
      if (reusedState.first == "connected") {
        val pendingDesired = synchronized(lock) { desiredServerIds.toList() }
        if (pendingDesired.isNotEmpty()) {
          Thread({
            try {
              if (reusedClient === synchronized(lock) { client } && reusedClient.isQChatConnected()) {
                reusedClient.subscribeServers(pendingDesired)
              }
            } catch (_: Throwable) {
            }
          }, "nim-hub-fg-resub").also { it.isDaemon = true; it.start() }
        }
      }
      val replayNimState =
        if (reusedNimState.first == "connected" && !nimAliveNow) {
          "reconnecting" to reusedNimState.second
        } else if (reusedNimState.first != "connected" && nimAliveNow) {
          "connected" to null
        } else {
          reusedNimState
        }
      main.post {
        if (listeners.contains(listener)) {
          runCatching { listener.onNimStatus(replayNimState.first, replayNimState.second) }
          runCatching { listener.onStatus(reusedState.first, reusedState.second) }
        }
      }
      return
    }

    oldClient?.destroy()
    newClient?.connect()
    if (resubIds.isNotEmpty() && newClient != null) {
      // Actual subscription happens in HubListener.onStatus("connected") once connected.
      // Nothing extra needed here.
    }
  }

  fun detachForeground(listener: NimQChatClient.Listener) {
    listeners.remove(listener)
    val toDestroy: NimQChatClient?
    synchronized(lock) {
      foregroundActive = false
      foregroundServerIds.clear()
      val active = client
      if (backgroundActive && active != null) {
        active.setHeartbeatIntervalMs(HEARTBEAT_BACKGROUND_MS)
        toDestroy = null
      } else {
        toDestroy = active
        client = null
        currentAppKey = ""
        currentAccount = ""
        currentToken = ""
        desiredServerIds.clear()
        lastQChatState = "disconnected"
        lastNimState = "disconnected"
        lastQChatDetail = null
        lastNimDetail = null
      }
    }
    toDestroy?.destroy()
  }

  fun attachBackground(
    appKey: String,
    account: String,
    token: String,
    serverIds: Collection<String>,
    listener: NimQChatClient.Listener,
  ) {
    val cleanIds = serverIds.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    listeners.add(listener)
    val oldClient: NimQChatClient?
    val newClient: NimQChatClient?
    val existingToSub: NimQChatClient?
    val existingSubIds: List<String>
    val replayState: Pair<String, String?>?
    val replayNimState: Pair<String, String?>?

    synchronized(lock) {
      backgroundActive = true
      backgroundServerIds.clear()
      backgroundServerIds.addAll(cleanIds)
      val existing = client
      val sameCredentials =
        existing != null &&
          currentAppKey == appKey &&
          currentAccount == account &&
          currentToken == token
      if (sameCredentials && isReusableState(lastQChatState)) {
        val interval = if (foregroundActive) HEARTBEAT_FOREGROUND_MS else HEARTBEAT_BACKGROUND_MS
        existing!!.setHeartbeatIntervalMs(interval)
        oldClient = null
        newClient = null
        existingToSub = existing
        existingSubIds = (cleanIds + desiredServerIds).distinct()
        replayState = lastQChatState to lastQChatDetail
        replayNimState = lastNimState to lastNimDetail
      } else {
        oldClient = existing
        val hubListener = HubListener()
        val created = NimQChatClient(appKey, account, token, hubListener)
        hubListener.owner = created
        val interval = if (foregroundActive) HEARTBEAT_FOREGROUND_MS else HEARTBEAT_BACKGROUND_MS
        created.setHeartbeatIntervalMs(interval)
        client = created
        if (currentAppKey != appKey || currentAccount != account || currentToken != token) {
          desiredServerIds.clear()
        }
        currentAppKey = appKey
        currentAccount = account
        currentToken = token
        lastQChatState = "connecting"
        lastNimState = "connecting"
        lastQChatDetail = null
        lastNimDetail = null
        newClient = created
        existingToSub = null
        existingSubIds = emptyList()
        replayState = null
        replayNimState = null
      }
    }

    if (existingToSub != null && replayState != null && replayNimState != null) {
      if (!existingToSub.isQChatConnected()) {
        existingToSub.nudgeReconnect(resetBackoff = true)
      }
      main.post {
        if (listeners.contains(listener)) {
          runCatching { listener.onNimStatus(replayNimState.first, replayNimState.second) }
          runCatching { listener.onStatus(replayState.first, replayState.second) }
        }
      }
      if (existingSubIds.isNotEmpty() && existingToSub.isQChatConnected()) {
        Thread({
          try {
            existingToSub.subscribeServers(existingSubIds)
          } catch (_: Throwable) {
          }
        }, "nim-hub-bg-sub").also { it.isDaemon = true; it.start() }
      }
      return
    }

    oldClient?.destroy()
    newClient?.connect()
  }

  fun updateBackgroundServerIds(serverIds: Collection<String>) {
    val cleanIds = serverIds.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    val newlyAdded: List<String>
    val active: NimQChatClient?
    synchronized(lock) {
      newlyAdded = cleanIds.filter { it !in backgroundServerIds }
      backgroundServerIds.clear()
      backgroundServerIds.addAll(cleanIds)
      active = client
    }
    if (newlyAdded.isNotEmpty() && active != null && active.isQChatConnected()) {
      Thread({
        try {
          active.subscribeServers(newlyAdded)
        } catch (_: Throwable) {
        }
      }, "nim-hub-bg-update").also { it.isDaemon = true; it.start() }
    }
  }

  fun detachBackground(listener: NimQChatClient.Listener) {
    listeners.remove(listener)
    val toDestroy: NimQChatClient?
    synchronized(lock) {
      backgroundActive = false
      backgroundServerIds.clear()
      if (foregroundActive) {
        client?.setHeartbeatIntervalMs(HEARTBEAT_FOREGROUND_MS)
        toDestroy = null
      } else {
        toDestroy = client
        client = null
        currentAppKey = ""
        currentAccount = ""
        currentToken = ""
        desiredServerIds.clear()
        lastQChatState = "disconnected"
        lastNimState = "disconnected"
        lastQChatDetail = null
        lastNimDetail = null
      }
    }
    toDestroy?.destroy()
  }

  fun subscribe(serverId: String): Boolean {
    val trimmed = serverId.trim()
    if (trimmed.isEmpty()) return false
    val active = synchronized(lock) {
      if (foregroundActive) {
        foregroundServerIds.add(trimmed)
      } else {
        desiredServerIds.add(trimmed)
      }
      client
    } ?: return false
    return active.subscribeServer(trimmed)
  }

  fun subscribeBatch(serverIds: List<String>): Boolean {
    val clean = serverIds.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    if (clean.isEmpty()) return false
    val active = synchronized(lock) {
      if (foregroundActive) {
        foregroundServerIds.addAll(clean)
      } else {
        desiredServerIds.addAll(clean)
      }
      client
    } ?: return false
    return active.subscribeServers(clean)
  }

  fun sendText(serverId: String, channelId: String, text: String, extJson: String): String {
    val active = synchronized(lock) { client }
      ?: throw IllegalStateException("成员房间尚未连接")
    return active.sendText(serverId, channelId, text, extJson)
  }

  fun sendCustom(serverId: String, channelId: String, attachment: String, extJson: String): String {
    val active = synchronized(lock) { client }
      ?: throw IllegalStateException("成员房间尚未连接")
    return active.sendCustom(serverId, channelId, attachment, extJson)
  }

  fun getRTCChannelOnlineMembers(serverId: String, channelId: String): List<NimQChatRtcOnlineMember> {
    val active = synchronized(lock) { client }
      ?: throw IllegalStateException("成员房间尚未连接")
    return active.getRTCChannelOnlineMembers(serverId, channelId)
  }

  fun getHistoryMessages(
    serverId: String,
    channelId: String,
    beginTime: Long = 0L,
    endTime: Long = 0L,
    excludeMsgId: String? = null,
    limit: Int = 100,
    reverse: Boolean = false,
  ): List<NimQChatMessage> {
    val active = synchronized(lock) { client }
      ?: throw IllegalStateException("成员房间尚未连接")
    return active.getHistoryMessages(serverId, channelId, beginTime, endTime, excludeMsgId, limit, reverse)
  }

  fun isQChatConnected(): Boolean = synchronized(lock) { client?.isQChatConnected() == true }

  fun probeAlive(staleThresholdMs: Long = 90_000L): Boolean =
    synchronized(lock) { client?.probeAlive(staleThresholdMs) == true }

  fun isNimConnected(): Boolean = synchronized(lock) { client?.isNimConnected() == true }

  fun hasClient(): Boolean = synchronized(lock) { client != null }

  fun getStates(): Pair<String, String> = synchronized(lock) {
    if (client == null) "disconnected" to "disconnected" else lastQChatState to lastNimState
  }

  fun nudgeReconnect(resetBackoff: Boolean = false, forceAfterKick: Boolean = false) {
    val active: NimQChatClient?
    var created: NimQChatClient? = null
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
        val next = NimQChatClient(currentAppKey, currentAccount, currentToken, hubListener)
        hubListener.owner = next
        next.setHeartbeatIntervalMs(
          if (foregroundActive) HEARTBEAT_FOREGROUND_MS else HEARTBEAT_BACKGROUND_MS,
        )
        client = next
        lastQChatState = "connecting"
        lastNimState = "connecting"
        lastQChatDetail = null
        lastNimDetail = null
        created = next
        active = null
      } else {
        active = null
      }
    }
    if (created != null) {
      created!!.connect()
      return
    }
    active?.nudgeReconnect(resetBackoff, forceAfterKick)
  }
}
