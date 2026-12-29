package com.yk1z.yayamsg.nim

import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlin.math.min

data class NimQChatMessage(
  val serverId: String,
  val channelId: String,
  val fromAccount: String,
  val fromClientType: Int,
  val fromNick: String,
  val time: Long,

  val type: Int,
  val body: String,
  val attachment: String,
  val ext: String,
  val msgIdClient: String,
  val msgIdServer: String,
)

data class NimCustomNotification(
  val type: Int,
  val fromAccount: String,
  val toAccount: String,
  val content: String,
  val idServer: String,
)

data class NimQChatRtcOnlineMember(
  val serverId: String,
  val accid: String,
  val nick: String,
  val avatar: String,
  val custom: String,
  val type: Int,
  val joinTime: Long,
  val valid: Boolean,
)

class NimQChatClient(
  private val appKey: String,
  private val account: String,
  private val token: String,
  private val listener: Listener,
  private val lbsUrl: String = "https://lbs.netease.im/lbs/conf.jsp",
) {

  interface Listener {
    fun onStatus(state: String, detail: String?)
    fun onMessage(message: NimQChatMessage)
    fun onCustomNotification(notification: NimCustomNotification) {}
    fun onNimStatus(state: String, detail: String?) {}
    fun onNimKicked(clientType: Int, detail: String?) {}
  }

  private val main = Handler(Looper.getMainLooper())
  private val stateLock = Any()
  private val subscribedServerIds = mutableSetOf<Long>()
  private val activeSubscribedServerIds = mutableSetOf<Long>()
  private val deviceId = UUID.randomUUID().toString()
  private var nimSession: NimCommonlinkSession? = null
  private var qchatSession: NimCommonlinkSession? = null
  private var bootThread: Thread? = null
  private var qchatLinkThread: Thread? = null
  private var qchatLinkSeq: Long = 0L

  @Volatile private var stopped = true
  @Volatile private var destroyed = false
  @Volatile private var heartbeatIntervalMs: Long = 15_000L
  private var nimClientType: Int = 1
  private var lastKickSwitchAt: Long = 0L
  private var lastKickBackoffMs: Long = 60_000L
  private var nimKickStreak: Int = 0
  private val rejectedClientTypes = mutableSetOf<Int>()
  private val kickedClientTypes = mutableSetOf<Int>()
  @Volatile private var resetBootBackoff = false
  @Volatile private var resetQChatLinkBackoff = false
  @Volatile private var bootSleeping = false
  @Volatile private var linkSleeping = false

  fun setHeartbeatIntervalMs(ms: Long) {
    val clamped = ms.coerceAtLeast(10_000L)
    heartbeatIntervalMs = clamped
    synchronized(stateLock) {
      nimSession?.heartbeatIntervalMs = clamped
      qchatSession?.heartbeatIntervalMs = clamped
    }
  }

  private fun currentClientType(): Int = synchronized(stateLock) { nimClientType }

  private fun handleLoginError(code: Int): Boolean {
    if (code != 417 && code != 403 && code != 415) return false
    val now = System.currentTimeMillis()
    synchronized(stateLock) {
      val currentType = nimClientType
      if (code == 417) {
        if (now - lastKickSwitchAt > 900_000L) {
          kickedClientTypes.clear()
          nimKickStreak = 0
        }
        if (nimKickStreak > 0) {
          Log.w(
            "NimCommonlink",
            "[NIM/QChat] 登录返回 417（clientType=$currentType，streak=$nimKickStreak），近期已被踢线，跳过快速重试",
          )
          return false
        }
        lastKickSwitchAt = now
        kickedClientTypes.add(currentType)
      } else {
        rejectedClientTypes.add(currentType)
      }
      val nextType = CLIENT_TYPE_CANDIDATES.firstOrNull {
        it != currentType && it !in rejectedClientTypes && it !in kickedClientTypes
      } ?: return false
      Log.w(
        "NimCommonlink",
        "[NIM/QChat] 登录返回 $code（clientType=$currentType），自动切换 clientType=$nextType 重试",
      )
      nimClientType = nextType
      return true
    }
  }

  private fun handleSyncNimPacket(packet: NimProtocol.Packet, session: NimCommonlinkSession?) {
    if (packet.serviceId != 2 || packet.commandId != 5) return
    val now = System.currentTimeMillis()
    val currentType: Int
    val backoffMs: Long
    var notifyKicked = false
    synchronized(stateLock) {
      if (now - lastKickSwitchAt < 1_500L) {
        currentType = nimClientType
        backoffMs = lastKickBackoffMs
        session?.applyKickBackoff(backoffMs)
      } else {
        if (now - lastKickSwitchAt > 900_000L) {
          kickedClientTypes.clear()
          nimKickStreak = 0
        }
        lastKickSwitchAt = now
        currentType = nimClientType
        kickedClientTypes.add(currentType)
        val untried = CLIENT_TYPE_CANDIDATES.firstOrNull {
          it != currentType && it !in rejectedClientTypes && it !in kickedClientTypes
        }
        if (untried != null) {
          nimClientType = untried
        }
        nimKickStreak += 1
        backoffMs = min(600_000L, 60_000L * (1L shl min(nimKickStreak - 1, 4)))
        lastKickBackoffMs = backoffMs
        notifyKicked = true
        Log.w(
          "NimCommonlink",
          "[NIM/QChat] 收到云信 2/5 异端登录踢线（clientType=$currentType，nextType=$nimClientType，streak=$nimKickStreak），退避 ${backoffMs / 1000}s",
        )
        session?.applyKickBackoff(backoffMs)
      }
    }
    session?.forceClose()
    if (notifyKicked) {
      post {
        listener.onNimKicked(
          currentType,
          "收到云信 2/5 异端登录踢线（clientType=$currentType），退避 ${backoffMs / 1000}s",
        )
      }
    }
  }

  fun nudgeReconnect(resetBackoff: Boolean = false, forceAfterKick: Boolean = false) {
    if (stopped || destroyed) return
    val nim: NimCommonlinkSession?
    val qchat: NimCommonlinkSession?
    val boot: Thread?
    val link: Thread?
    var needRestartBoot = false
    var needRestartLink = false
    synchronized(stateLock) {
      nim = nimSession
      qchat = qchatSession
      boot = bootThread
      link = qchatLinkThread
      if (nim == null && (boot == null || !boot.isAlive)) {
        needRestartBoot = true
      } else if (nim != null && nim.connected && qchat == null && (link == null || !link.isAlive)) {
        needRestartLink = true
      }
    }
    if (nim == null) {
      if (resetBackoff) resetBootBackoff = true
      if (needRestartBoot) {
        synchronized(stateLock) {
          if (!stopped && !destroyed && nimSession == null && (bootThread == null || !bootThread!!.isAlive)) {
            val t = Thread({ bootstrap() }, "nim-qchat-boot").also { it.isDaemon = true }
            bootThread = t
            t.start()
          }
        }
      } else if (bootSleeping) {
        try { boot?.interrupt() } catch (_: Throwable) {}
      }
      return
    }
    if (!nim.connected) {
      nim.nudgeReconnect(resetBackoff, forceAfterKick)
    } else if (qchat == null) {
      if (resetBackoff) resetQChatLinkBackoff = true
      if (needRestartLink) {
        startQChat()
      } else if (linkSleeping) {
        try { link?.interrupt() } catch (_: Throwable) {}
      }
    } else {
      qchat.nudgeReconnect(resetBackoff, forceAfterKick)
    }
  }

  private fun post(block: () -> Unit) {
    // destroy() 之后 session 线程可能还会补发 disconnected/error，必须丢弃，避免覆盖新一轮连接状态。
    if (destroyed) return
    main.post(block)
  }

  private fun isTransientNimError(t: Throwable): Boolean {
    val msg = t.message.orEmpty()
    if (
      msg.contains("云信连接尚未就绪") ||
        msg.contains("云信尚未登录完成") ||
        msg.contains("连接已断开") ||
        msg.contains("连接已关闭") ||
        msg.contains("已断开") ||
        msg.contains("超时")
    ) {
      return true
    }
    return t is java.net.SocketException ||
      t is java.net.SocketTimeoutException ||
      t is java.io.EOFException
  }

  fun connect() {
    synchronized(stateLock) {
      if (!stopped) return
      stopped = false
      destroyed = false
      resetBootBackoff = false
      resetQChatLinkBackoff = false
      val t = Thread({ bootstrap() }, "nim-qchat-boot").also { it.isDaemon = true }
      bootThread = t
      t.start()
    }
  }

  private fun bootstrap() {
    var attempt = 0
    while (!stopped && !destroyed) {
      try {
        post { listener.onStatus("connecting", null) }
        val addresses = requestNimAddresses()
        val primary = addresses[0]
        val sessionBox = arrayOfNulls<NimCommonlinkSession>(1)
        val session = NimCommonlinkSession(
          host = primary.first,
          port = primary.second,
          loginPacket = makeNimLoginPacket(deviceId),
          loginServiceId = NIM_LOGIN_SERVICE_ID,
          loginCommandId = NIM_LOGIN_COMMAND_ID,
          tag = "NIM",
          onConnected = {
            var qchatAlive = false
            val active = synchronized(stateLock) {
              qchatAlive = qchatSession?.connected == true
              !destroyed && !stopped && nimSession === sessionBox[0]
            }
            if (active) {
              post { listener.onNimStatus("connected", null) }
              if (!qchatAlive) startQChat()
            }
          },
          onPacket = { packet ->
            val active = synchronized(stateLock) { !destroyed && !stopped && nimSession === sessionBox[0] }
            if (active) handleNimPacket(packet)
          },
          onStatus = { state, detail ->
            var qchatAlive = false
            val active = synchronized(stateLock) {
              qchatAlive = qchatSession?.connected == true
              !destroyed && !stopped && nimSession === sessionBox[0]
            }
            if (active) {
              post { listener.onNimStatus(state, detail) }
              if (!qchatAlive && (state == "error" || state == "reconnecting")) {
                post { listener.onStatus(state, detail) }
              }
            }
          },
          endpoints = addresses,
          loginPacketProvider = { makeNimLoginPacket(deviceId) },
          onLoginError = { code -> handleLoginError(code) },
          onSyncPacket = { packet -> handleSyncNimPacket(packet, sessionBox[0]) },
        )
        sessionBox[0] = session
        session.heartbeatIntervalMs = heartbeatIntervalMs
        val oldNim: NimCommonlinkSession?
        synchronized(stateLock) {
          if (stopped || destroyed) return
          oldNim = nimSession
          nimSession = session
        }
        if (oldNim != null && oldNim !== session) {
          try { oldNim.destroy() } catch (_: Throwable) {}
        }
        session.connect()
        return
      } catch (t: Throwable) {
        if (stopped || destroyed) return
        val errMsg = t.message ?: t.javaClass.simpleName
        post { listener.onStatus("error", errMsg) }
        post { listener.onStatus("reconnecting", errMsg) }
        val delay = min(30_000L, 1_500L * (1 shl min(attempt, 4)))
        attempt += 1
        bootSleeping = true
        try {
          Thread.sleep(delay)
        } catch (_: InterruptedException) {
          if (stopped || destroyed) return
          if (resetBootBackoff) {
            resetBootBackoff = false
            attempt = 0
          }
        } finally {
          bootSleeping = false
        }
      }
    }
  }

  private fun startQChat() {
    if (stopped || destroyed) return
    val linkSeq: Long
    val prevLink: Thread?
    val nextThread: Thread
    synchronized(stateLock) {
      if (stopped || destroyed) return
      qchatLinkSeq += 1
      linkSeq = qchatLinkSeq
      prevLink = qchatLinkThread
      nextThread = Thread({ startQChatBlocking(linkSeq) }, "nim-qchat-link").also { it.isDaemon = true }
      qchatLinkThread = nextThread
    }
    try { prevLink?.interrupt() } catch (_: Throwable) {}
    nextThread.start()
  }

  private fun isLatestLink(linkSeq: Long): Boolean {
    return !stopped && !destroyed && synchronized(stateLock) { qchatLinkSeq == linkSeq }
  }

  private fun startQChatBlocking(linkSeq: Long) {
    var retryRound = 0
    while (isLatestLink(linkSeq)) {
      try {
        var addresses: List<String>? = null
        var lastTransient: Throwable? = null

        for (attempt in 0 until 4) {
          if (!isLatestLink(linkSeq)) return

          // 等待 nimSession 处于真实可写状态，避免刚过 2/2 握手或瞬断重连时立即炸出「云信连接尚未就绪」
          var session = synchronized(stateLock) { nimSession }
          var waitElapsedMs = 0L
          while (isLatestLink(linkSeq) && session != null && !session.connected && waitElapsedMs < 2_000L) {
            Thread.sleep(200L)
            waitElapsedMs += 200L
            session = synchronized(stateLock) { nimSession }
          }
          if (!isLatestLink(linkSeq)) return
          if (session == null || !session.connected) {
            lastTransient = IllegalStateException("云信连接尚未就绪")
            break
          }

          try {
            val response = session.request(24, 1, NimProtocol.encodeProperties(mapOf(1 to 0)), 15_000)
            if (!isLatestLink(linkSeq)) return
            if (response.resultCode != 200) {
              throw IllegalStateException("获取 QChat 地址失败（${response.resultCode}）")
            }
            addresses = decodeStringArray(response.body)
            Log.i("NimCommonlink", "[QChat] 24/1 code=${response.resultCode} addrs=$addresses")
            lastTransient = null
            break
          } catch (t: Throwable) {
            if (!isLatestLink(linkSeq)) return
            if (isTransientNimError(t) && attempt < 3) {
              lastTransient = t
              Thread.sleep(350L * (attempt + 1))
              continue
            }
            throw t
          }
        }

        if (addresses == null) {
          val transient = lastTransient ?: IllegalStateException("云信连接尚未就绪")
          val nimStillConnected = synchronized(stateLock) { nimSession?.connected == true }
          if (!nimStillConnected) {
            // 等待 NimCommonlinkSession 自动重连后通过 onConnected 再次触发 startQChat
            if (isLatestLink(linkSeq)) {
              post { listener.onStatus("reconnecting", "QChat: ${transient.message ?: "等待云信主连接重连"}") }
            }
            return
          }
          throw transient
        }

        if (addresses.isEmpty()) throw IllegalStateException("云信没有返回 QChat 连接地址")
        val parsedEndpoints = addresses.mapNotNull { runCatching { parseAddress(it) }.getOrNull() }
        if (parsedEndpoints.isEmpty()) throw IllegalStateException("云信返回的 QChat 连接地址无效")
        val (host, port) = parsedEndpoints[0]
        val qchatBox = arrayOfNulls<NimCommonlinkSession>(1)
        val qchat = NimCommonlinkSession(
          host = host,
          port = port,
          loginPacket = makeQChatLoginPacket(deviceId),
          loginServiceId = QCHAT_LOGIN_SERVICE_ID,
          loginCommandId = QCHAT_LOGIN_COMMAND_ID,
          tag = "QChat",
          onConnected = {
            val active = synchronized(stateLock) { !destroyed && !stopped && qchatSession === qchatBox[0] }
            if (!active) return@NimCommonlinkSession
            val sids = synchronized(subscribedServerIds) {
              activeSubscribedServerIds.clear()
              subscribedServerIds.toList()
            }
            if (sids.isNotEmpty() && !stopped) {
              Thread({
                try {
                  val activeQ = synchronized(stateLock) { qchatSession }
                  if (activeQ === qchatBox[0] && activeQ != null && activeQ.connected && !stopped) {
                    sendSubscribe(activeQ, sids)
                  }
                } catch (_: Throwable) {
                }
              }, "nim-qchat-resub").also { it.isDaemon = true; it.start() }
            }
            post { listener.onStatus("connected", null) }
          },
          onPacket = { packet ->
            val active = synchronized(stateLock) { !destroyed && !stopped && qchatSession === qchatBox[0] }
            if (active && packet.serviceId == QCHAT_LOGIN_SERVICE_ID && packet.commandId == QCHAT_MSG_COMMAND_ID && packet.body.isNotEmpty()) {
              try {
                post { listener.onMessage(normalizeMessage(packet.body)) }
              } catch (_: Throwable) {
              }
            }
          },
          onStatus = { state, detail ->
            val active = synchronized(stateLock) { !destroyed && !stopped && qchatSession === qchatBox[0] }
            if (active) post { listener.onStatus(state, detail) }
          },
          embedLoginInHandshake = false,
          endpoints = parsedEndpoints,
          loginPacketProvider = { makeQChatLoginPacket(deviceId) },
          onLoginError = { code -> handleLoginError(code) },
          onSyncPacket = { packet ->
            if (packet.serviceId == 2 && packet.commandId == 5) {
              handleSyncNimPacket(packet, qchatBox[0])
            }
          },
        )
        qchatBox[0] = qchat
        qchat.heartbeatIntervalMs = heartbeatIntervalMs

        val oldQChat: NimCommonlinkSession?
        synchronized(stateLock) {
          if (!isLatestLink(linkSeq)) return
          oldQChat = qchatSession
          qchatSession = qchat
        }
        if (oldQChat != null && oldQChat !== qchat) {
          try { oldQChat.destroy() } catch (_: Throwable) {
          }
        }
        qchat.connect()
        return
      } catch (t: Throwable) {
        if (!isLatestLink(linkSeq)) return
        val errDetail = "QChat: ${t.message ?: t.javaClass.simpleName}"
        val nimStillConnected = synchronized(stateLock) { nimSession?.connected == true }
        if (!nimStillConnected) {
          post { listener.onStatus("reconnecting", errDetail) }
          return
        }
        post { listener.onStatus("error", errDetail) }
        post { listener.onStatus("reconnecting", errDetail) }
        val delay = min(30_000L, 2_000L * (1 shl min(retryRound, 4)))
        retryRound += 1
        linkSleeping = true
        try {
          Thread.sleep(delay)
        } catch (_: InterruptedException) {
          if (!isLatestLink(linkSeq)) return
          if (resetQChatLinkBackoff) {
            resetQChatLinkBackoff = false
            retryRound = 0
          }
        } finally {
          linkSleeping = false
        }
      }
    }
  }

  fun subscribeServer(serverId: String): Boolean {
    return subscribeServers(listOf(serverId))
  }

  fun subscribeServers(serverIds: List<String>): Boolean {
    val validIds = serverIds.mapNotNull { it.trim().toLongOrNull() }.filter { it > 0L }.distinct()
    if (validIds.isEmpty()) return false
    val toSend: List<Long>
    synchronized(subscribedServerIds) {
      for (sid in validIds) subscribedServerIds.add(sid)
      toSend = validIds.filter { it !in activeSubscribedServerIds }
    }
    val session = synchronized(stateLock) { qchatSession }
    if (toSend.isEmpty()) return !stopped && session != null && session.connected
    if (stopped || session == null || !session.connected) return false
    return try {
      sendSubscribe(session, toSend)
    } catch (_: Throwable) {
      false
    }
  }

  private fun sendSubscribePacket(session: NimCommonlinkSession, serverIds: List<Long>): Int {
    if (serverIds.isEmpty()) return 0
    val bodyParts = ArrayList<ByteArray>(2 + serverIds.size)

    bodyParts.add(NimProtocol.littleEndianInt32(1))
    bodyParts.add(NimProtocol.encodeVarint(serverIds.size.toLong()))
    for (sid in serverIds) {
      bodyParts.add(NimProtocol.littleEndianInt64(sid))
    }
    val body = NimProtocol.concat(*bodyParts.toTypedArray())
    val response = session.request(QCHAT_SUBSCRIBE_SERVICE_ID, QCHAT_SUBSCRIBE_ALL_COMMAND_ID, body, 10_000)
    Log.i("NimCommonlink", "[QChat] 25/7 subscribe count=${serverIds.size} code=${response.resultCode}")
    return response.resultCode
  }

  private fun sendSubscribe(session: NimCommonlinkSession, serverIds: List<Long>): Boolean {
    if (serverIds.isEmpty()) return false
    var anyOk = false
    for (chunk in serverIds.chunked(QCHAT_SUBSCRIBE_BATCH_SIZE)) {
      if (stopped || !session.connected) break
      val code = sendSubscribePacket(session, chunk)
      if (code == 200 || code == 0) {
        synchronized(subscribedServerIds) {
          activeSubscribedServerIds.addAll(chunk)
        }
        anyOk = true
      } else if (code == 414 && chunk.size > 1) {
        for (sid in chunk) {
          if (stopped || !session.connected) break
          val singleCode = sendSubscribePacket(session, listOf(sid))
          if (singleCode == 200 || singleCode == 0) {
            synchronized(subscribedServerIds) {
              activeSubscribedServerIds.add(sid)
            }
            anyOk = true
          } else if (singleCode == 414) {
            synchronized(subscribedServerIds) {
              subscribedServerIds.remove(sid)
              activeSubscribedServerIds.remove(sid)
            }
            Log.w("NimCommonlink", "[QChat] 25/7 reject sid=$sid code=414")
          }
        }
      } else if (code == 414 && chunk.size == 1) {
        val sid = chunk[0]
        synchronized(subscribedServerIds) {
          subscribedServerIds.remove(sid)
          activeSubscribedServerIds.remove(sid)
        }
        Log.w("NimCommonlink", "[QChat] 25/7 reject sid=$sid code=414")
      }
    }
    return anyOk
  }

  fun sendText(serverId: String, channelId: String, text: String, extJson: String): String {
    return sendMessage(serverId, channelId, text, extJson, null)
  }

  fun sendCustom(serverId: String, channelId: String, attachment: String, extJson: String): String {
    return sendMessage(serverId, channelId, "", extJson, attachment)
  }

  fun getRTCChannelOnlineMembers(serverId: String, channelId: String): List<NimQChatRtcOnlineMember> {
    val session = synchronized(stateLock) { qchatSession }
      ?: throw IllegalStateException("成员房间尚未连接")
    if (!session.connected) throw IllegalStateException("成员房间尚未连接")
    val sid = serverId.trim().toLongOrNull() ?: throw IllegalArgumentException("无效的 serverId")
    val cid = channelId.trim().toLongOrNull() ?: throw IllegalArgumentException("无效的 channelId")
    val body = NimProtocol.encodeProperties(mapOf(1 to sid.toString(), 2 to cid.toString()))
    val response = session.request(
      QCHAT_SUBSCRIBE_SERVICE_ID,
      QCHAT_RTC_ONLINE_MEMBERS_COMMAND_ID,
      body,
      10_000,
    )
    if (response.resultCode != 200) {
      throw IllegalStateException("获取语音频道在线成员失败（${response.resultCode}）")
    }
    val propsList = NimProtocol.decodePropertyList(response.body)
    return propsList.mapNotNull { props ->
      val accid = props[3].orEmpty().trim()
      if (accid.isEmpty()) return@mapNotNull null
      val validRaw = props[10]
      val valid = if (validRaw.isNullOrEmpty()) true else (validRaw.toIntOrNull() ?: 1) != 0
      NimQChatRtcOnlineMember(
        serverId = props[1] ?: serverId,
        accid = accid,
        nick = props[4] ?: "",
        avatar = props[5] ?: "",
        custom = props[6] ?: "",
        type = (props[7] ?: "0").toIntOrNull() ?: 0,
        joinTime = (props[8] ?: "0").toLongOrNull() ?: 0L,
        valid = valid,
      )
    }
  }

  private fun isValidPositiveId(raw: String): Boolean {
    return POSITIVE_ID_RE.matches(raw) && (raw.toLongOrNull()?.let { it > 0L } == true)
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
    val session = synchronized(stateLock) { qchatSession }
      ?: throw IllegalStateException("成员房间尚未连接")
    if (stopped || destroyed || !session.connected) {
      throw IllegalStateException("成员房间尚未连接")
    }
    val sid = serverId.trim()
    val cid = channelId.trim()
    val excl = excludeMsgId?.trim().orEmpty()
    val hasExclude = excl.isNotEmpty() && excl != "0"
    if (!isValidPositiveId(sid) || !isValidPositiveId(cid)) {
      throw IllegalArgumentException("成员房间历史查询参数无效")
    }
    if (hasExclude && !isValidPositiveId(excl)) {
      throw IllegalArgumentException("成员房间历史查询参数无效")
    }
    if (beginTime < 0L || endTime < 0L || (endTime != 0L && beginTime > endTime)) {
      throw IllegalArgumentException("成员房间历史查询参数无效")
    }
    val safeLimit = limit.coerceIn(1, 100)
    val properties = mutableMapOf<Int, Any?>(
      1 to sid,
      2 to cid,
      3 to beginTime,
      4 to endTime,
      6 to safeLimit,
      7 to if (reverse) 1 else 0,
    )
    if (hasExclude) {
      properties[5] = excl
    }
    val response = session.request(
      QCHAT_LOGIN_SERVICE_ID,
      QCHAT_HISTORY_COMMAND_ID,
      NimProtocol.encodeProperties(properties),
      12_000,
    )
    if (response.resultCode != 200 && response.resultCode != 0) {
      throw IllegalStateException("读取成员房间历史消息失败（${response.resultCode}）")
    }
    if (response.body.isEmpty()) return emptyList()
    return NimProtocol.decodePropertyList(response.body)
      .map { normalizeMessageProperties(it) }
      .filter { it.serverId.isNotEmpty() && it.channelId.isNotEmpty() }
  }

  private fun applyServerJoin(session: NimCommonlinkSession, serverId: Long): Int {
    val body = NimProtocol.concat(
      NimProtocol.littleEndianInt64(serverId),
      NimProtocol.encodeBytes("申请加入服务器"),
      NimProtocol.encodeProperties(emptyMap()),
    )
    val response = session.request(
      QCHAT_LOGIN_SERVICE_ID,
      QCHAT_APPLY_SERVER_JOIN_COMMAND_ID,
      body,
      10_000,
    )
    Log.i("NimCommonlink", "[QChat] 24/39 applyServerJoin sid=$serverId code=${response.resultCode}")
    return response.resultCode
  }

  private fun formatSendError(code: Int): String {
    return when (code) {
      403 -> "房间消息发送失败（403：无发言权限，可能未加入该成员圈组或在该房间被禁言/拉黑）"
      404 -> "房间消息发送失败（404：房间或频道不存在）"
      408 -> "房间消息发送失败（408：发送超时，请重试）"
      414 -> "房间消息发送失败（414：消息参数异常）"
      415 -> "房间消息发送失败（415：网络连接异常）"
      416 -> "房间消息发送失败（416：发言过于频繁，请稍后再试）"
      else -> "房间消息发送失败（$code）"
    }
  }

  private fun sendMessage(serverId: String, channelId: String, text: String, extJson: String, attachment: String?): String {
    val session = synchronized(stateLock) { qchatSession } ?: throw IllegalStateException("成员房间尚未连接")
    if (stopped || destroyed || !session.connected) throw IllegalStateException("成员房间尚未连接")
    val content = text.trim()
    require(content.isNotEmpty() || !attachment.isNullOrBlank()) { "消息内容不能为空" }
    val msgIdClient = UUID.randomUUID().toString().replace("-", "")
    val properties = mutableMapOf<Int, Any?>(
      1 to serverId,
      2 to channelId,
      3 to account,
      9 to if (attachment == null) 0 else 100,
      12 to (extJson ?: ""),
      13 to msgIdClient,
      20 to 0,
      21 to "QChat",
      100 to 1,
      101 to 1,
      102 to 1,
      103 to 1,
      105 to 1,
    )
    if (content.isNotEmpty()) properties[10] = content
    if (!attachment.isNullOrBlank()) properties[11] = attachment
    val encoded = NimProtocol.encodeProperties(properties)
    var response = session.request(QCHAT_LOGIN_SERVICE_ID, 10, encoded, 12_000)
    if (response.resultCode == 403) {
      val sidLong = serverId.trim().toLongOrNull()
      if (sidLong != null && sidLong > 0L) {
        val joinCode = try {
          applyServerJoin(session, sidLong)
        } catch (_: Throwable) {
          -1
        }
        if (joinCode == 200 || joinCode == 0) {
          response = session.request(QCHAT_LOGIN_SERVICE_ID, 10, encoded, 12_000)
        }
      }
    }
    if (response.resultCode != 200) {
      throw IllegalStateException(formatSendError(response.resultCode))
    }
    return msgIdClient
  }

  fun destroy() {
    val qchat: NimCommonlinkSession?
    val nim: NimCommonlinkSession?
    val boot: Thread?
    val link: Thread?
    val wasStopped: Boolean
    synchronized(stateLock) {
      wasStopped = stopped
      stopped = true
      destroyed = true
      qchat = qchatSession
      nim = nimSession
      boot = bootThread
      link = qchatLinkThread
      qchatSession = null
      nimSession = null
      bootThread = null
      qchatLinkThread = null
    }
    try { boot?.interrupt() } catch (_: Throwable) {}
    try { link?.interrupt() } catch (_: Throwable) {}
    synchronized(subscribedServerIds) {
      subscribedServerIds.clear()
      activeSubscribedServerIds.clear()
    }
    qchat?.destroy()
    nim?.destroy()
    // 只有本次真正从运行态结束时才补一次终态；已 stopped 时不重复发。
    if (!wasStopped) {
      main.post { listener.onNimStatus("disconnected", null) }
      main.post { listener.onStatus("disconnected", null) }
    }
  }

  fun isNimConnected(): Boolean =
    !stopped && !destroyed && (synchronized(stateLock) { nimSession }?.connected == true)

  fun isQChatConnected(): Boolean =
    !stopped && !destroyed && (synchronized(stateLock) { qchatSession }?.connected == true)

  fun probeAlive(staleThresholdMs: Long = 90_000L): Boolean {
    if (stopped || destroyed) return false
    val qchat = synchronized(stateLock) { qchatSession }
    return qchat != null && qchat.connected && qchat.probeAlive(staleThresholdMs)
  }

  private fun handleNimPacket(packet: NimProtocol.Packet) {
    if (packet.serviceId == 2 && packet.commandId == 5) return
    if (
      packet.serviceId == NIM_NOTIFY_SERVICE_ID &&
        packet.commandId == NIM_NOTIFY_CUSTOM_COMMAND_ID &&
        packet.body.isNotEmpty()
    ) {
      try {
        val properties = NimProtocol.decodeProperties(packet.body)
        val type = (properties[1] ?: "0").toIntOrNull() ?: 0
        if (type !in intArrayOf(100, 101, 103)) return
        val content = properties[5] ?: ""
        if (content.isEmpty()) return
        val notification = NimCustomNotification(
          type = type,
          fromAccount = properties[3] ?: "",
          toAccount = properties[2] ?: "",
          content = content,
          idServer = properties[6] ?: "",
        )
        post { listener.onCustomNotification(notification) }
      } catch (t: Throwable) {
        Log.w("NimCommonlink", "[NIM] decode custom notification failed: ${t.message}")
      }
    }
  }

  private fun makeNimLoginPacket(deviceId: String): ByteArray = NimProtocol.makePacket(
    2, 2, 1,
    NimProtocol.encodeProperties(
      mapOf(
        3 to currentClientType(),
        4 to NimProtocol.APP_VERSION_FIELD,
        6 to NimProtocol.ANDROID_SDK_VERSION,
        8 to 1,
        9 to 1,
        13 to deviceId,
        18 to appKey,
        19 to account,
        25 to NimProtocol.ANDROID_PACKAGE_NAME,
        40 to NimProtocol.ANDROID_SDK_HUMAN_VERSION,
        42 to NimProtocol.ANDROID_USER_AGENT,
        1000 to token,
      )
    )
  )

  private fun makeQChatLoginPacket(deviceId: String): ByteArray = NimProtocol.makePacket(
    24, 2, 1,
    NimProtocol.encodeProperties(
      mapOf(
        1 to appKey,
        2 to account,
        3 to 0,
        4 to token,
        6 to currentClientType(),
        8 to deviceId,
        9 to NimProtocol.ANDROID_SDK_VERSION,
        10 to 1,
        11 to NimProtocol.ANDROID_USER_AGENT,
        14 to NimProtocol.ANDROID_SDK_HUMAN_VERSION,

        32 to NimProtocol.ANDROID_PACKAGE_NAME,
      )
    )
  )

  private fun requestNimAddresses(): List<Pair<String, Int>> {
    val url = URL("$lbsUrl?k=$appKey&id=$account&v=${NimProtocol.ANDROID_SDK_VERSION}&tp=1&dt=0")
    val connection = (url.openConnection() as HttpURLConnection).apply {
      connectTimeout = 15_000
      readTimeout = 15_000
      requestMethod = "GET"
    }
    val text = try {
      connection.inputStream.bufferedReader().use { it.readText() }
    } finally {
      try { connection.disconnect() } catch (_: Throwable) {}
    }
    val parsed = mutableListOf<Pair<String, Int>>()
    try {
      val arr = JSONObject(text).optJSONObject("common")?.optJSONArray("link")
      if (arr != null) {
        for (i in 0 until arr.length()) {
          val raw = arr.optString(i, "").trim()
          if (raw.isEmpty()) continue
          runCatching { parseAddress(raw) }.getOrNull()?.let { parsed.add(it) }
        }
      }
    } catch (_: Throwable) {
    }
    if (parsed.isEmpty()) throw IllegalStateException("云信没有返回 NIM 连接地址")
    return parsed.distinct()
  }

  private fun parseAddress(value: String): Pair<String, Int> {
    val separator = value.lastIndexOf(':')
    val host = value.substring(0, separator.coerceAtLeast(0)).trim('[', ']')
    val port = value.substring(separator + 1).toIntOrNull() ?: 0
    if (host.isEmpty() || port !in 1..65535) throw IllegalStateException("云信返回的连接地址无效：$value")
    return host to port
  }

  private fun normalizeMessage(body: ByteArray): NimQChatMessage {
    return normalizeMessageProperties(NimProtocol.decodeProperties(body))
  }

  private fun normalizeMessageProperties(properties: Map<Int, String>): NimQChatMessage {
    return NimQChatMessage(
      serverId = properties[1] ?: "",
      channelId = properties[2] ?: "",
      fromAccount = properties[3] ?: "",
      fromClientType = (properties[4] ?: "0").toIntOrNull() ?: 0,
      fromNick = properties[6] ?: "",
      time = (properties[7] ?: "0").toLongOrNull() ?: 0L,
      type = (properties[9] ?: "0").toIntOrNull() ?: 0,
      body = properties[10] ?: "",
      attachment = properties[11] ?: "",
      ext = properties[12] ?: "",
      msgIdClient = properties[13] ?: "",
      msgIdServer = properties[14] ?: "",
    )
  }

  private fun decodeStringArray(buffer: ByteArray): List<String> {
    val out = mutableListOf<String>()
    val count = NimProtocol.readVarint(buffer, 0, buffer.size) ?: return out
    var offset = count.size
    for (i in 0 until count.value) {
      val len = NimProtocol.readVarint(buffer, offset, buffer.size) ?: break
      offset += len.size
      if (offset + len.value > buffer.size) break
      out.add(String(buffer, offset, len.value, Charsets.UTF_8))
      offset += len.value
    }
    return out
  }

  companion object {
    private const val NIM_LOGIN_SERVICE_ID = 2
    private const val NIM_LOGIN_COMMAND_ID = 2
    private const val NIM_NOTIFY_SERVICE_ID = 7
    private const val NIM_NOTIFY_CUSTOM_COMMAND_ID = 3
    private const val QCHAT_LOGIN_SERVICE_ID = 24
    private const val QCHAT_LOGIN_COMMAND_ID = 2
    private const val QCHAT_MSG_COMMAND_ID = 11
    private const val QCHAT_HISTORY_COMMAND_ID = 16
    private const val QCHAT_APPLY_SERVER_JOIN_COMMAND_ID = 39
    private const val QCHAT_SUBSCRIBE_SERVICE_ID = 25
    private const val QCHAT_RTC_ONLINE_MEMBERS_COMMAND_ID = 4
    private const val QCHAT_SUBSCRIBE_ALL_COMMAND_ID = 7
    private const val QCHAT_SUBSCRIBE_BATCH_SIZE = 10
    private val CLIENT_TYPE_CANDIDATES = listOf(2, 1, 16, 4, 32)
    private val POSITIVE_ID_RE = Regex("^[1-9]\\d{0,18}$")
  }
}
