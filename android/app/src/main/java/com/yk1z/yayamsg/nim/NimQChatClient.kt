package com.yk1z.yayamsg.nim

import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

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
  }

  private val main = Handler(Looper.getMainLooper())
  private val stateLock = Any()
  private val subscribedServerIds = mutableSetOf<Long>()
  private val activeSubscribedServerIds = mutableSetOf<Long>()
  private val deviceId = UUID.randomUUID().toString()
  private var nimSession: NimCommonlinkSession? = null
  private var qchatSession: NimCommonlinkSession? = null
  private var qchatLinkSeq: Long = 0L

  @Volatile private var stopped = true
  @Volatile private var destroyed = false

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
    }

    Thread({ bootstrap() }, "nim-qchat-boot").also { it.isDaemon = true; it.start() }
  }

  private fun bootstrap() {
    try {
      post { listener.onStatus("connecting", null) }
      val address = requestNimAddress()
      val sessionBox = arrayOfNulls<NimCommonlinkSession>(1)
      val session = NimCommonlinkSession(
        host = address.first,
        port = address.second,
        loginPacket = makeNimLoginPacket(deviceId),
        loginServiceId = NIM_LOGIN_SERVICE_ID,
        loginCommandId = NIM_LOGIN_COMMAND_ID,
        tag = "NIM",
        onConnected = {
          val active = synchronized(stateLock) { !destroyed && !stopped && nimSession === sessionBox[0] }
          if (active) {
            post { listener.onNimStatus("connected", null) }
            startQChat()
          }
        },
        onPacket = { packet ->
          val active = synchronized(stateLock) { !destroyed && !stopped && nimSession === sessionBox[0] }
          if (active) handleNimPacket(packet)
        },
        onStatus = { state, detail ->
          val active = synchronized(stateLock) { !destroyed && !stopped && nimSession === sessionBox[0] }
          if (active) {
            post { listener.onNimStatus(state, detail) }
            if (state == "error" || state == "reconnecting") post { listener.onStatus(state, detail) }
          }
        },
      )
      sessionBox[0] = session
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
    } catch (t: Throwable) {
      if (!stopped && !destroyed) {
        post { listener.onStatus("error", t.message ?: t.javaClass.simpleName) }
      }
    }
  }

  private fun startQChat() {
    if (stopped || destroyed) return
    val linkSeq = synchronized(stateLock) {
      qchatLinkSeq += 1
      qchatLinkSeq
    }
    Thread({ startQChatBlocking(linkSeq) }, "nim-qchat-link").also { it.isDaemon = true; it.start() }
  }

  private fun isLatestLink(linkSeq: Long): Boolean {
    return !stopped && !destroyed && synchronized(stateLock) { qchatLinkSeq == linkSeq }
  }

  private fun startQChatBlocking(linkSeq: Long) {
    if (!isLatestLink(linkSeq)) return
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
        val hasNim = synchronized(stateLock) { nimSession != null }
        if (isLatestLink(linkSeq) && hasNim) {
          // 保持重连状态，等 NimCommonlinkSession 自动重连后通过 onConnected 再次触发 startQChat
          post { listener.onStatus("reconnecting", "QChat: ${transient.message ?: "等待云信主连接重连"}") }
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
      )
      qchatBox[0] = qchat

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
    } catch (t: Throwable) {
      if (isLatestLink(linkSeq)) {
        val hasNim = synchronized(stateLock) { nimSession != null }
        if (isTransientNimError(t) && hasNim) {
          post { listener.onStatus("reconnecting", "QChat: ${t.message ?: t.javaClass.simpleName}") }
        } else {
          post { listener.onStatus("error", "QChat: ${t.message ?: t.javaClass.simpleName}") }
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
    val response = session.request(QCHAT_LOGIN_SERVICE_ID, 10, NimProtocol.encodeProperties(properties), 12_000)
    if (response.resultCode != 200) {
      throw IllegalStateException("房间消息发送失败（${response.resultCode}）")
    }
    return msgIdClient
  }

  fun destroy() {
    val qchat: NimCommonlinkSession?
    val nim: NimCommonlinkSession?
    val wasStopped: Boolean
    synchronized(stateLock) {
      wasStopped = stopped
      stopped = true
      destroyed = true
      qchat = qchatSession
      nim = nimSession
      qchatSession = null
      nimSession = null
    }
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

  private fun handleNimPacket(packet: NimProtocol.Packet) {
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
        3 to 1,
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
        6 to 1,
        8 to deviceId,
        9 to NimProtocol.ANDROID_SDK_VERSION,
        10 to 1,
        11 to NimProtocol.ANDROID_USER_AGENT,
        14 to NimProtocol.ANDROID_SDK_HUMAN_VERSION,

        32 to NimProtocol.ANDROID_PACKAGE_NAME,
      )
    )
  )

  private fun requestNimAddress(): Pair<String, Int> {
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
    val link = try {
      JSONObject(text).optJSONObject("common")?.optJSONArray("link")?.optString(0) ?: ""
    } catch (_: Throwable) {
      ""
    }
    if (link.isEmpty()) throw IllegalStateException("云信没有返回 NIM 连接地址")
    return parseAddress(link)
  }

  private fun parseAddress(value: String): Pair<String, Int> {
    val separator = value.lastIndexOf(':')
    val host = value.substring(0, separator.coerceAtLeast(0)).trim('[', ']')
    val port = value.substring(separator + 1).toIntOrNull() ?: 0
    if (host.isEmpty() || port !in 1..65535) throw IllegalStateException("云信返回的连接地址无效：$value")
    return host to port
  }

  private fun normalizeMessage(body: ByteArray): NimQChatMessage {
    val properties = NimProtocol.decodeProperties(body)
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
    private const val QCHAT_SUBSCRIBE_SERVICE_ID = 25
    private const val QCHAT_RTC_ONLINE_MEMBERS_COMMAND_ID = 4
    private const val QCHAT_SUBSCRIBE_ALL_COMMAND_ID = 7
    private const val QCHAT_SUBSCRIBE_BATCH_SIZE = 10
  }
}
