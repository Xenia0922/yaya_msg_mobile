package com.yk1z.yayamsg.nim

import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.min

data class NimChatroomMessage(
  val uuid: String,

  val msgType: Int,
  val text: String,
  val fromNick: String,
  val fromAvatar: String,
  val fromAccount: String,
  val time: Long,
  val remoteExtension: JSONObject,

  val raw: Map<Int, String>,
  val customRaw: String = "",
)

class NimChatroomClient(
  private val appKey: String,
  private val account: String,
  private val token: String,
  private val roomId: String,
  private val listener: Listener,

  private val lbsUrl: String = "https://lbs.netease.im/lbs/chat.jsp",
  private val autoReconnect: Boolean = true,
  private val pollOnlineCount: Boolean = true,
) {

  interface Listener {

    fun onStatus(state: String, detail: String?)
    fun onMessage(message: NimChatroomMessage)
    fun onOnlineCount(count: Int)

    fun onSendResult(idClient: String, ok: Boolean, detail: String?)
  }

  private val main = Handler(Looper.getMainLooper())
  private val lock = Any()
  private val destroyed = AtomicBoolean(false)

  @Volatile private var stopped = true
  @Volatile private var connected = false
  @Volatile private var lastRxAt: Long = 0L
  @Volatile var heartbeatIntervalMs: Long = 15_000L

  // sendText() 可能从任意线程调用，心跳/在线人数刷新/收消息 ACK 来自 worker 线程，
  // 因此 serial 必须原子自增，避免多个并发发送拿到同一个 serial 导致回包错配。
  private val serial = AtomicInteger(1)
  private var reconnectAttempt = 0
  @Volatile private var resetBackoffOnWake = false
  @Volatile private var sleepingInBackoff = false
  @Volatile private var probeForcedReconnect = false
  private var reconnectAt = 0L
  @Volatile private var socket: Socket? = null
  private var output: OutputStream? = null
  private var encryptor: NimProtocol.Rc4Stream? = null
  private var decryptor: NimProtocol.Rc4Stream? = null

  // pending 的所有读写都必须持有 lock；sendText / 心跳超时清理 / 回包匹配 / stop 都遵守这一约定。
  private val pending = mutableMapOf<Int, PendingSend>()
  private val pendingHistory = mutableMapOf<Int, PendingHistory>()
  private var worker: Thread? = null

  @Volatile private var workerGeneration = 0

  private class PendingSend(val idClient: String, val deadline: Long)
  private class PendingHistory(
    val deadline: Long,
    val callback: (Boolean, List<NimChatroomMessage>, String?) -> Unit,
    var timeoutRunnable: Runnable? = null,
  )

  private fun post(block: () -> Unit) {
    main.post(block)
  }

  private fun nextSerial(): Int {
    while (true) {
      val value = serial.get()
      val next = if (value >= 32767) 1 else value + 1
      if (serial.compareAndSet(value, next)) return value
    }
  }

  fun start() {
    if (destroyed.get()) return
    var generation = 0
    synchronized(lock) {
      if (destroyed.get() || !stopped) return
      stopped = false
      reconnectAttempt = 0
      resetBackoffOnWake = false
      workerGeneration += 1
      generation = workerGeneration
    }
    worker = Thread({ runLoop(generation) }, "nim-chatroom").also { it.isDaemon = true; it.start() }
  }

  fun stop() {
    destroyed.set(true)
    stopped = true
    connected = false
    val currentSocket = socket
    socket = null
    try { currentSocket?.close() } catch (_: Throwable) {}
    var oldWorker: Thread? = null
    var abandoned: List<PendingSend> = emptyList()
    var abandonedHistory: List<PendingHistory> = emptyList()
    synchronized(lock) {
      workerGeneration += 1
      output = null
      oldWorker = worker
      worker = null
      abandoned = pending.values.toList()
      pending.clear()
      abandonedHistory = pendingHistory.values.toList()
      pendingHistory.clear()
    }

    if (oldWorker != null && oldWorker !== Thread.currentThread()) {
      try { oldWorker.interrupt() } catch (_: Throwable) {}
      try { oldWorker.join(2_000) } catch (_: InterruptedException) {}
    }

    for (p in abandoned) {
      post { listener.onSendResult(p.idClient, false, "聊天室已断开") }
    }
    for (h in abandonedHistory) {
      h.timeoutRunnable?.let { main.removeCallbacks(it) }
      h.timeoutRunnable = null
      post { h.callback(false, emptyList(), "聊天室已断开") }
    }
    post { listener.onStatus("disconnected", null) }
  }

  fun isConnected(): Boolean = !destroyed.get() && !stopped && connected

  fun lastRxAgeMs(): Long =
    if (lastRxAt > 0L) (System.currentTimeMillis() - lastRxAt).coerceAtLeast(0L) else Long.MAX_VALUE

  fun probeAlive(staleThresholdMs: Long = 90_000L): Boolean {
    if (destroyed.get() || stopped || !connected) {
      nudgeReconnect(resetBackoff = true)
      return false
    }
    if (lastRxAgeMs() > staleThresholdMs) {
      probeForcedReconnect = true
      resetBackoffOnWake = true
      try { synchronized(lock) { socket }?.close() } catch (_: Throwable) {}
      return false
    }
    var sock: Socket? = null
    return try {
      synchronized(lock) {
        sock = socket
        val out = output
        val enc = encryptor
        if (destroyed.get() || stopped || !connected || sock == null || out == null || enc == null || sock!!.isClosed) {
          return false
        }
        out.write(enc.apply(NimProtocol.makePacket(1, 2, nextSerial())))
        out.flush()
      }
      true
    } catch (_: Throwable) {
      probeForcedReconnect = true
      resetBackoffOnWake = true
      try { sock?.close() } catch (_: Throwable) {}
      false
    }
  }

  fun nudgeReconnect(resetBackoff: Boolean = false) {
    if (!destroyed.get() && !stopped && !connected) {
      if (resetBackoff) {
        resetBackoffOnWake = true
      }
      if (!sleepingInBackoff) return
      synchronized(lock) { worker }?.interrupt()
    }
  }

  /**
   * 非阻塞停止：在后台守护线程里执行 [stop]（stop 内部会 join worker，最长 2 秒）。
   * 主线程 / React Native 主队列上应使用这个版本，避免 ANR。
   */
  fun stopAsync() {
    Thread({ stop() }, "nim-chatroom-stop").also {
      it.isDaemon = true
      it.start()
    }
  }

  fun sendText(text: String, custom: JSONObject, beforeWrite: ((String) -> Unit)? = null): String {
    if (!connected) throw IllegalStateException("聊天室尚未连接")
    val content = text.trim()
    require(content.isNotEmpty()) { "弹幕内容不能为空" }
    require(content.length <= 100) { "弹幕最多 100 个字符" }

    // output/encryptor 都在 lock 内读取：stop() 可能从其它线程把连接置空。
    val (out, enc) = synchronized(lock) {
      val o = output ?: throw IllegalStateException("聊天室尚未连接")
      val e = encryptor ?: throw IllegalStateException("聊天室尚未连接")
      o to e
    }

    val idClient = UUID.randomUUID().toString().replace("-", "")
    val body = NimProtocol.encodeProperties(
      mapOf(
        1 to idClient,
        2 to 0,
        3 to content,
        4 to custom.toString(),
        5 to 0,
        13 to content,
        20 to System.currentTimeMillis(),
        21 to account,
        22 to roomId,
        23 to 3,
      )
    )
    val packet = NimProtocol.makePacket(13, 6, nextSerial(), body)
    val packetSerial = serialOf(packet)
    synchronized(lock) {
      pending[packetSerial] = PendingSend(idClient, System.currentTimeMillis() + 12_000)
      try {
        beforeWrite?.invoke(idClient)
        out.write(enc.apply(packet))
        out.flush()
      } catch (t: Throwable) {
        pending.remove(packetSerial)
        throw t
      }
    }
    return idClient
  }

  fun fetchHistory(
    limit: Int = 30,
    anchorTime: Long = 0L,
    callback: (Boolean, List<NimChatroomMessage>, String?) -> Unit,
  ) {
    val safeLimit = limit.coerceIn(1, 100)
    val safeTime = if (anchorTime > 0L) anchorTime else System.currentTimeMillis() + 60_000L
    val body = NimProtocol.concat(
      NimProtocol.littleEndianInt64(safeTime),
      NimProtocol.littleEndianInt32(safeLimit),
      byteArrayOf(0),
    )

    var reqSerial = 0
    var timeoutRunnable: Runnable? = null
    var writeError: String? = null
    synchronized(lock) {
      val out = output
      val enc = encryptor
      if (destroyed.get() || stopped || !connected || out == null || enc == null) {
        post { callback(false, emptyList(), "聊天室尚未连接") }
        return
      }
      reqSerial = nextSerial()
      val packet = NimProtocol.makePacket(13, 9, reqSerial, body)
      val pendingEntry = PendingHistory(System.currentTimeMillis() + HISTORY_TIMEOUT_MS, callback)
      val scheduled = Runnable {
        val expired = synchronized(lock) {
          val cur = pendingHistory[reqSerial]
          if (cur === pendingEntry) {
            pendingHistory.remove(reqSerial)
            cur
          } else {
            null
          }
        }
        if (expired != null) {
          expired.timeoutRunnable = null
          // 13/9 超时后异步探活，若底层已是半开死连接则立即断链自愈，避免卡死。
          Thread({ probeAlive(staleThresholdMs = 30_000L) }, "nim-chatroom-probe").apply {
            isDaemon = true
            start()
          }
          expired.callback(false, emptyList(), "拉取聊天室历史超时")
        }
      }
      pendingEntry.timeoutRunnable = scheduled
      timeoutRunnable = scheduled
      pendingHistory[reqSerial] = pendingEntry
      try {
        out.write(enc.apply(packet))
        out.flush()
      } catch (t: Throwable) {
        pendingHistory.remove(reqSerial)
        pendingEntry.timeoutRunnable = null
        timeoutRunnable = null
        writeError = t.message ?: "拉取聊天室历史消息失败"
      }
    }
    if (writeError != null) {
      post { callback(false, emptyList(), writeError) }
      return
    }
    timeoutRunnable?.let { main.postDelayed(it, HISTORY_TIMEOUT_MS + 300L) }
  }

  private fun serialOf(packet: ByteArray): Int {
    val len = NimProtocol.readVarint(packet, 0, packet.size) ?: return 0
    val offset = len.size
    if (offset + 4 > packet.size) return 0
    return (packet[offset + 2].toInt() and 0xff) or ((packet[offset + 3].toInt() and 0xff) shl 8)
  }

  private fun runLoop(generation: Int) {
    while (!stopped && !destroyed.get() && generation == workerGeneration) {
      try {
        post { listener.onStatus("connecting", null) }
        openConnection(generation)

      } catch (t: Throwable) {
        val wasProbeClose = probeForcedReconnect
        probeForcedReconnect = false
        if (!wasProbeClose && !stopped && !destroyed.get() && generation == workerGeneration) {
          post { listener.onStatus("error", t.message ?: t.javaClass.simpleName) }
        }
      }
      if (generation == workerGeneration) connected = false
      if (!autoReconnect || stopped || destroyed.get() || generation != workerGeneration) break
      post { listener.onStatus("reconnecting", null) }
      if (resetBackoffOnWake) {
        resetBackoffOnWake = false
        reconnectAttempt = 0
        continue
      }
      val delay = min(30_000L, 1000L * (1 shl min(reconnectAttempt, 5)))
      reconnectAttempt += 1
      sleepingInBackoff = true
      try {
        Thread.sleep(delay)
      } catch (_: InterruptedException) {
        if (stopped || destroyed.get() || generation != workerGeneration) break
        if (resetBackoffOnWake) {
          resetBackoffOnWake = false
          reconnectAttempt = 0
        }
        continue
      } finally {
        sleepingInBackoff = false
      }
    }
    if (generation == workerGeneration) post { listener.onStatus("disconnected", null) }
  }

  private fun openConnection(generation: Int) {
    val (rawHost, port) = requestAddress()
    val host = try {
      val resolved = InetAddress.getByName(rawHost).hostAddress ?: rawHost
      if (NimProtocol.isSyntheticOrBogonIpv4(resolved)) {
        NimProtocol.resolveRealIpv4(rawHost) ?: rawHost
      } else {
        resolved
      }
    } catch (_: Throwable) {
      NimProtocol.resolveRealIpv4(rawHost) ?: rawHost
    }
    val deviceId = UUID.randomUUID().toString()
    val rc4Key = ByteArray(16).also { java.security.SecureRandom().nextBytes(it) }
    val enterPacket = makeEnterPacket(deviceId)
    val handshake = makeHandshake(rc4Key, enterPacket)
    val localEncryptor = NimProtocol.Rc4Stream(rc4Key)
    val localDecryptor = NimProtocol.Rc4Stream(rc4Key)

    val sock = Socket()
    try {
      sock.tcpNoDelay = true
      sock.keepAlive = true
      sock.connect(InetSocketAddress(host, port), 20_000)
      sock.soTimeout = 1_000
      if (stopped || destroyed.get() || generation != workerGeneration) {
        return
      }
      lastRxAt = System.currentTimeMillis()
      val out: OutputStream = synchronized(lock) {
        if (stopped || destroyed.get() || generation != workerGeneration) {
          return
        }
        socket = sock
        encryptor = localEncryptor
        decryptor = localDecryptor
        sock.getOutputStream().also { output = it }
      }
      out.write(handshake)
      out.flush()

      val input = BufferedInputStream(sock.getInputStream())
      var buffer = ByteArray(0)
      var enterSent = false
      val chunk = ByteArray(8192)
      reconnectAt = System.currentTimeMillis()
      var lastHeartbeat = System.currentTimeMillis()

      var lastOnlineRequest = 0L
      var currentSoTimeout = 1_000

      while (!stopped && !destroyed.get() && generation == workerGeneration) {

        val now = System.currentTimeMillis()
        val hbInterval = heartbeatIntervalMs.coerceAtLeast(10_000L)
        val hbTimeoutMs = maxOf(hbInterval * 3L, MIN_HEARTBEAT_TIMEOUT_MS)
        if (connected && lastRxAt > 0L && now - lastRxAt > hbTimeoutMs) {
          try { sock.close() } catch (_: Throwable) {}
          throw IOException("聊天室心跳超时（${now - lastRxAt}ms > ${hbTimeoutMs}ms），强制重连")
        }
        if (now - lastHeartbeat >= hbInterval) {
          lastHeartbeat = now
          synchronized(lock) {
            val enc = encryptor ?: throw IOException("聊天室连接已关闭")
            out.write(enc.apply(NimProtocol.makePacket(1, 2, nextSerial())))
            out.flush()
          }
        }

        if (pollOnlineCount && connected && now - lastOnlineRequest >= ONLINE_REFRESH_MS) {
          lastOnlineRequest = now
          synchronized(lock) {
            val enc = encryptor ?: throw IOException("聊天室连接已关闭")
            out.write(enc.apply(NimProtocol.makePacket(13, 13, nextSerial())))
            out.flush()
          }
        }

        var earliestPendingMs = Long.MAX_VALUE
        synchronized(lock) {
          val iterator = pending.entries.iterator()
          while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.value.deadline < now) {
              val idClient = entry.value.idClient
              iterator.remove()
              post { listener.onSendResult(idClient, false, "发送弹幕超时") }
            } else {
              val rem = entry.value.deadline - now
              if (rem < earliestPendingMs) earliestPendingMs = rem
            }
          }
          val historyIter = pendingHistory.entries.iterator()
          while (historyIter.hasNext()) {
            val entry = historyIter.next()
            if (entry.value.deadline < now) {
              val item = entry.value
              item.timeoutRunnable?.let { main.removeCallbacks(it) }
              item.timeoutRunnable = null
              val cb = item.callback
              historyIter.remove()
              post { cb(false, emptyList(), "拉取聊天室历史超时") }
            } else {
              val rem = entry.value.deadline - now
              if (rem < earliestPendingMs) earliestPendingMs = rem
            }
          }
        }

        val desiredTimeout = if (!connected) {
          1_000
        } else {
          var nextWakeMs = (lastHeartbeat + hbInterval - now).coerceAtLeast(500L)
          if (pollOnlineCount) {
            val nextOnlineMs = (lastOnlineRequest + ONLINE_REFRESH_MS - now).coerceAtLeast(500L)
            if (nextOnlineMs < nextWakeMs) nextWakeMs = nextOnlineMs
          }
          if (lastRxAt > 0L) {
            val nextHbTimeoutMs = (lastRxAt + hbTimeoutMs - now).coerceAtLeast(500L)
            if (nextHbTimeoutMs < nextWakeMs) nextWakeMs = nextHbTimeoutMs
          }
          if (earliestPendingMs < Long.MAX_VALUE) {
            val pendingWake = earliestPendingMs.coerceIn(500L, 2_000L)
            if (pendingWake < nextWakeMs) nextWakeMs = pendingWake
          }
          nextWakeMs.coerceIn(500L, 60_000L).toInt()
        }
        if (desiredTimeout != currentSoTimeout) {
          try {
            sock.soTimeout = desiredTimeout
            currentSoTimeout = desiredTimeout
          } catch (_: Throwable) {}
        }

        val read = try {
          input.read(chunk)
        } catch (_: java.net.SocketTimeoutException) {
          0
        }
        if (read < 0) throw IllegalStateException("聊天室连接已断开")
        if (read == 0) continue
        lastRxAt = System.currentTimeMillis()
        if (read > MAX_BUFFER_SIZE || buffer.size > MAX_BUFFER_SIZE - read) {
          throw IOException("聊天室接收缓冲区溢出（${buffer.size.toLong() + read.toLong()}B）")
        }
        val decrypted = decryptor!!.apply(chunk.copyOfRange(0, read))
        buffer = NimProtocol.concat(buffer, decrypted)

        while (true) {
          val length = NimProtocol.readVarint(buffer, 0, buffer.size) ?: break
          if (length.value < 5 || length.value > MAX_FRAME_SIZE) {
            throw IOException("聊天室非法帧长度：${length.value}")
          }
          val frameSize = length.size + length.value
          if (frameSize <= 0 || frameSize > MAX_BUFFER_SIZE) {
            throw IOException("聊天室非法帧总大小：$frameSize")
          }
          if (buffer.size < frameSize) break
          val raw = buffer.copyOfRange(0, frameSize)
          buffer = buffer.copyOfRange(frameSize, buffer.size)
          var packet = NimProtocol.decodePacket(raw) ?: continue

          if (packet.serviceId == 4 && packet.commandId in intArrayOf(1, 2, 10, 11) && packet.body.size > 8) {
            val embedded = NimProtocol.decodePacket(packet.body.copyOfRange(8, packet.body.size), embedded = true) ?: continue
            packet = embedded
          }

          when {
            packet.serviceId == 1 && packet.commandId == 1 -> {
              if (packet.resultCode != 200) throw IllegalStateException("聊天室握手失败：${packet.resultCode}")
              if (!enterSent) {
                enterSent = true
                synchronized(lock) {
                  val enc = encryptor ?: throw IOException("聊天室连接已关闭")
                  out.write(enc.apply(enterPacket))
                  out.flush()
                }
              }
            }
            packet.serviceId == 13 && packet.commandId == 2 -> {
              if (packet.resultCode != 200) throw IllegalStateException("进入直播聊天室失败：${packet.resultCode}")
              if (!connected) {
                connected = true
                reconnectAttempt = 0
                post { listener.onStatus("connected", null) }
              }
            }
            packet.serviceId == 13 && (packet.commandId == 3 || packet.commandId == 4) -> {
              throw IllegalStateException("聊天室连接被踢出或已关闭（13/${packet.commandId}）")
            }
            packet.serviceId == 13 && packet.commandId == 7 -> handleMessage(packet.body, out)
            packet.serviceId == 13 && packet.commandId == 6 -> handleSendResult(packet)
            packet.serviceId == 13 && packet.commandId == 9 -> handleHistoryResult(packet)
            packet.serviceId == 13 && packet.commandId == 13 -> handleOnlineCount(packet)
          }
        }
      }
    } finally {
      try { sock.close() } catch (_: Throwable) {}
      val droppedSends: List<PendingSend>
      val droppedHistory: List<PendingHistory>
      synchronized(lock) {
        if (socket === sock) {
          socket = null
          output = null
          encryptor = null
          decryptor = null
        }
        if (generation == workerGeneration) {
          connected = false
          droppedSends = pending.values.toList()
          pending.clear()
          droppedHistory = pendingHistory.values.toList()
          pendingHistory.clear()
        } else {
          droppedSends = emptyList()
          droppedHistory = emptyList()
        }
      }
      for (p in droppedSends) {
        post { listener.onSendResult(p.idClient, false, "聊天室连接已断开") }
      }
      for (h in droppedHistory) {
        h.timeoutRunnable?.let { main.removeCallbacks(it) }
        h.timeoutRunnable = null
        post { h.callback(false, emptyList(), "聊天室连接已断开") }
      }
    }
  }

  private fun makeEnterPacket(deviceId: String): ByteArray {
    val login = NimProtocol.encodeProperties(
      mapOf(
        1 to appKey,
        2 to account,
        3 to deviceId,
        5 to roomId,
        8 to 1,
      )
    )
    val authentication = NimProtocol.encodeProperties(
      mapOf(
        3 to 1,
        4 to NimProtocol.APP_VERSION_FIELD,
        6 to NimProtocol.ANDROID_SDK_VERSION,
        9 to 1,
        13 to deviceId,
        18 to appKey,
        19 to account,

        25 to NimProtocol.ANDROID_PACKAGE_NAME,
        1000 to token,
      )
    )
    val body = NimProtocol.concat(byteArrayOf(2), login, authentication)
    return NimProtocol.makePacket(13, 2, nextSerial(), body)
  }

  private fun makeHandshake(key: ByteArray, enterPacket: ByteArray): ByteArray {
    val payload = NimProtocol.concat(NimProtocol.encodeBytes(key), enterPacket)
    val body = NimProtocol.concat(
      NimProtocol.littleEndianInt32(NimProtocol.rsaKeyVersion()),
      NimProtocol.encryptHandshakePayload(payload),
    )
    return NimProtocol.makePacket(1, 1, 0, body)
  }

  private fun decodeChatroomMessage(properties: Map<Int, String>): NimChatroomMessage {
    val msgType = (properties[2] ?: "-1").toIntOrNull() ?: -1
    val attachment = properties[3] ?: ""
    val custom = properties[4] ?: ""
    val ext = try {
      if (custom.isBlank()) JSONObject() else JSONObject(custom)
    } catch (_: Throwable) {
      JSONObject()
    }
    return NimChatroomMessage(
      uuid = properties[1] ?: "",
      msgType = msgType,
      text = if (msgType == 0) attachment else (properties[13] ?: ""),
      fromNick = properties[7] ?: "",
      fromAvatar = properties[8] ?: "",
      fromAccount = properties[21] ?: "",
      time = (properties[20] ?: "").toLongOrNull() ?: 0L,
      remoteExtension = ext,
      raw = properties,
      customRaw = custom,
    )
  }

  private fun handleMessage(body: ByteArray, out: OutputStream) {
    val properties = NimProtocol.decodeProperties(body)
    val message = decodeChatroomMessage(properties)
    post { listener.onMessage(message) }

    if (properties[38] == "1" && message.uuid.isNotEmpty()) {
      val ack = NimProtocol.makePacket(
        13,
        35,
        nextSerial(),
        NimProtocol.encodeProperties(mapOf(1 to message.uuid, 2 to roomId)),
      )
      synchronized(lock) {
        val enc = encryptor ?: throw IOException("聊天室连接已关闭")
        out.write(enc.apply(ack))
        out.flush()
      }
    }
  }

  private fun handleHistoryResult(packet: NimProtocol.Packet) {
    val entry = synchronized(lock) { pendingHistory.remove(packet.serial) } ?: return
    entry.timeoutRunnable?.let { main.removeCallbacks(it) }
    entry.timeoutRunnable = null
    if (packet.resultCode != 200) {
      post { entry.callback(false, emptyList(), "code=${packet.resultCode}") }
      return
    }
    val list = try {
      NimProtocol.decodePropertyList(packet.body).map { decodeChatroomMessage(it) }
    } catch (_: Throwable) {
      emptyList()
    }
    post { entry.callback(true, list, null) }
  }

  private fun handleSendResult(packet: NimProtocol.Packet) {
    val properties = NimProtocol.decodeProperties(packet.body)
    val idClient = properties[1] ?: ""
    var pendingSend: PendingSend? = null
    synchronized(lock) {
      val entry = pending.entries.firstOrNull { it.key == packet.serial }
      if (entry != null) {
        pendingSend = entry.value
        pending.remove(entry.key)
      }
    }
    val ok = packet.resultCode == 200
    val resolvedClient = pendingSend?.idClient ?: idClient
    post { listener.onSendResult(resolvedClient, ok, if (ok) null else "code=${packet.resultCode}") }
  }

  private fun handleOnlineCount(packet: NimProtocol.Packet) {
    if (packet.resultCode != 200) return
    val count = extractOnlineMemberNum(packet.body)
    if (count != null) post { listener.onOnlineCount(count) }
  }

  private fun requestAddress(): Pair<String, Int> {
    val url = URL(
      "$lbsUrl?k=$appKey&id=$account&rid=$roomId" +
        "&v=${NimProtocol.ANDROID_SDK_VERSION}&tp=1&dt=0&nt=2"
    )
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
      JSONObject(text).optJSONArray("link")?.optString(0) ?: ""
    } catch (_: Throwable) {
      ""
    }
    val separator = link.lastIndexOf(':')
    val host = link.substring(0, separator.coerceAtLeast(0)).trim('[', ']')
    val port = link.substring(separator + 1).toIntOrNull() ?: 0
    if (host.isEmpty() || port !in 1..65535) throw IllegalStateException("云信没有返回有效的聊天室地址")
    return host to port
  }
}

fun extractOnlineMemberNum(buffer: ByteArray, depth: Int = 0): Int? {
  if (buffer.isEmpty() || depth > 4) return null
  val properties = try {
    val out = mutableMapOf<Int, ByteArray>()
    val count = NimProtocol.readVarint(buffer, 0, buffer.size) ?: return null
    if (count.value > 1024) return null
    var offset = count.size
    for (i in 0 until count.value) {
      val key = NimProtocol.readVarint(buffer, offset, buffer.size) ?: return null
      offset += key.size
      val len = NimProtocol.readVarint(buffer, offset, buffer.size) ?: return null
      offset += len.size
      if (offset + len.value > buffer.size) return null
      out[key.value] = buffer.copyOfRange(offset, offset + len.value)
      offset += len.value
    }
    out
  } catch (_: Throwable) {
    return null
  }
  properties[101]?.let { value ->
    val text = String(value, Charsets.UTF_8).trim()
    if (text.matches(Regex("^\\d{1,10}$"))) text.toIntOrNull()?.let { return it }
  }
  for ((_, value) in properties) {
    extractOnlineMemberNum(value, depth + 1)?.let { return it }
  }
  return null
}

private const val ONLINE_REFRESH_MS = 10_000L
private const val HISTORY_TIMEOUT_MS = 12_000L
private const val MAX_FRAME_SIZE = 16 * 1024 * 1024
private const val MAX_BUFFER_SIZE = 32 * 1024 * 1024
private const val MIN_HEARTBEAT_TIMEOUT_MS = 90_000L
