package com.yk1z.yayamsg.nim

import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.BufferedInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.min

class NimCommonlinkSession(
  private val host: String,
  private val port: Int,
  private val loginPacket: ByteArray,
  private val loginServiceId: Int,
  private val loginCommandId: Int,
  private val tag: String,
  private val onConnected: () -> Unit,
  private val onPacket: (NimProtocol.Packet) -> Unit,
  private val onStatus: (state: String, detail: String?) -> Unit,
  private val embedLoginInHandshake: Boolean = true,
  private val endpoints: List<Pair<String, Int>> = listOf(host to port),
  private val loginPacketProvider: (() -> ByteArray)? = null,
  private val onLoginError: ((resultCode: Int) -> Boolean)? = null,
  private val onSyncPacket: ((NimProtocol.Packet) -> Unit)? = null,
) {

  companion object {
    private const val MAX_FRAME_SIZE = 16 * 1024 * 1024
    private const val MAX_BUFFER_SIZE = 32 * 1024 * 1024
    private const val MIN_HEARTBEAT_TIMEOUT_MS = 90_000L
  }

  private data class PendingKey(val serviceId: Int, val commandId: Int, val serial: Int)

  class Pending(val deadline: Long, val resolve: (NimProtocol.Packet) -> Unit, val reject: (Throwable) -> Unit)

  private val main = Handler(Looper.getMainLooper())
  private val lock = Any()
  private val destroyed = AtomicBoolean(false)

  @Volatile private var stopped = true
  @Volatile private var loggedIn = false
  @Volatile private var attemptHadSession = false
  @Volatile private var sessionConnectedAt: Long = 0L
  @Volatile private var lastRxAt: Long = 0L
  @Volatile var heartbeatIntervalMs: Long = 15_000L
  private var serial = 1
  @Volatile private var socket: Socket? = null
  @Volatile private var output: OutputStream? = null
  @Volatile private var encryptor: NimProtocol.Rc4Stream? = null
  private var decryptor: NimProtocol.Rc4Stream? = null
  private val pending = mutableMapOf<PendingKey, Pending>()
  @Volatile private var worker: Thread? = null
  private var reconnectAttempt = 0
  @Volatile private var resetBackoffOnWake = false
  @Volatile private var sleepingInBackoff = false
  @Volatile private var fastRetryRequested = false
  @Volatile private var kickBackoffMs: Long = 0L
  @Volatile private var kickBackoffUntilMs: Long = 0L

  fun applyKickBackoff(delayMs: Long) {
    val clamped = delayMs.coerceAtLeast(1_000L)
    fastRetryRequested = false
    kickBackoffMs = maxOf(kickBackoffMs, clamped)
    kickBackoffUntilMs = maxOf(kickBackoffUntilMs, System.currentTimeMillis() + clamped)
  }

  fun requestFastRetry() {
    fastRetryRequested = true
  }

  fun forceClose() {
    val currentSocket = synchronized(lock) { socket }
    try { currentSocket?.close() } catch (_: Throwable) {}
  }

  fun lastRxAgeMs(): Long =
    if (lastRxAt > 0L) (System.currentTimeMillis() - lastRxAt).coerceAtLeast(0L) else Long.MAX_VALUE

  fun probeAlive(staleThresholdMs: Long = 90_000L): Boolean {
    if (destroyed.get() || stopped || !loggedIn) return false
    if (lastRxAgeMs() > staleThresholdMs) {
      forceClose()
      return false
    }
    return try {
      synchronized(lock) {
        if (destroyed.get() || stopped || !loggedIn) return false
        val sock = socket ?: return false
        val out = output ?: return false
        val enc = encryptor ?: return false
        if (sock.isClosed) return false
        out.write(enc.apply(NimProtocol.makePacket(1, 2, nextSerial())))
        out.flush()
      }
      true
    } catch (_: Throwable) {
      forceClose()
      false
    }
  }

  private fun post(block: () -> Unit) = main.post(block)

  private fun nextSerial(): Int {
    val value = serial
    serial = if (value >= 32767) 1 else value + 1
    return value
  }

  val connected: Boolean
    get() = !destroyed.get() && !stopped && loggedIn && output != null && encryptor != null && socket?.isClosed != true

  fun connect() {
    if (destroyed.get()) return
    synchronized(lock) {
      if (destroyed.get() || !stopped) return
      stopped = false
      reconnectAttempt = 0
      resetBackoffOnWake = false
      worker = Thread({ runLoop() }, "nim-session-$tag").also { it.isDaemon = true; it.start() }
    }
  }

  fun nudgeReconnect(resetBackoff: Boolean = false, forceAfterKick: Boolean = false) {
    if (destroyed.get() || stopped || loggedIn) return
    if (forceAfterKick) {
      kickBackoffUntilMs = 0L
      kickBackoffMs = 0L
    } else if (System.currentTimeMillis() < kickBackoffUntilMs) {
      return
    }
    if (resetBackoff) {
      resetBackoffOnWake = true
    }
    // 仅在退避休眠期唤醒线程，避免打断正在进行的 TCP/TLS/登录握手导致 "thread interrupted"
    if (!sleepingInBackoff) return
    val w = worker ?: return
    try {
      w.interrupt()
    } catch (_: Throwable) {}
  }

  fun destroy() {
    val w: Thread?
    val currentSocket: Socket?
    synchronized(lock) {
      destroyed.set(true)
      stopped = true
      loggedIn = false
      w = worker
      worker = null
      // Clear references under lock; close the socket outside lock so a blocking out.write() unblocks immediately.
      currentSocket = socket
      socket = null
      output = null
      encryptor = null
    }
    try { currentSocket?.close() } catch (_: Throwable) {}
    try { w?.interrupt() } catch (_: Throwable) {}
    rejectPending(IllegalStateException("云信连接已关闭"))
  }

  fun request(serviceId: Int, commandId: Int, body: ByteArray, timeoutMs: Long = 12_000): NimProtocol.Packet {
    val sock: Socket
    val out: OutputStream
    val enc: NimProtocol.Rc4Stream
    val packetSerial: Int
    val packet: ByteArray
    val key: PendingKey
    synchronized(lock) {
      if (destroyed.get() || stopped || !loggedIn) throw IllegalStateException("云信尚未登录完成")
      sock = socket ?: throw IllegalStateException("云信连接尚未就绪")
      if (sock.isClosed) throw IllegalStateException("云信连接尚未就绪")
      out = output ?: throw IllegalStateException("云信连接尚未就绪")
      enc = encryptor ?: throw IllegalStateException("云信连接尚未就绪")
      packetSerial = nextSerial()
      packet = NimProtocol.makePacket(serviceId, commandId, packetSerial, body)
      key = PendingKey(serviceId, commandId, packetSerial)
    }
    val block = java.util.concurrent.CountDownLatch(1)
    var result: NimProtocol.Packet? = null
    var failure: Throwable? = null
    synchronized(lock) {
      if (destroyed.get() || stopped || !loggedIn || socket !== sock || sock.isClosed) {
        throw IllegalStateException("云信尚未登录完成")
      }
      pending[key] = Pending(
        System.currentTimeMillis() + timeoutMs,
        { p -> result = p; block.countDown() },
        { e -> failure = e; block.countDown() },
      )
    }
    try {
      synchronized(lock) {
        if (destroyed.get() || stopped || !loggedIn || socket !== sock || sock.isClosed || output !== out || encryptor !== enc) {
          throw IllegalStateException("$tag 连接已断开")
        }
        out.write(enc.apply(packet))
        out.flush()
      }
    } catch (t: Throwable) {
      synchronized(lock) { pending.remove(key) }
      throw t
    }
    if (!block.await(timeoutMs + 500, java.util.concurrent.TimeUnit.MILLISECONDS)) {
      synchronized(lock) { pending.remove(key) }
      throw IllegalStateException("$tag 请求超时（$serviceId/$commandId）")
    }
    failure?.let { throw it }
    return result ?: throw IllegalStateException("$tag 请求无应答（$serviceId/$commandId）")
  }

  fun writeRaw(packet: ByteArray) {
    synchronized(lock) {
      if (destroyed.get() || stopped || !loggedIn) return
      val sock = socket ?: return
      if (sock.isClosed) return
      val out = output ?: return
      val enc = encryptor ?: return
      if (socket !== sock || output !== out || encryptor !== enc) return
      out.write(enc.apply(packet))
      out.flush()
    }
  }

  private fun rejectPending(error: Throwable) {
    val snapshot: List<Pending>
    synchronized(lock) {
      snapshot = pending.values.toList()
      pending.clear()
    }
    snapshot.forEach { it.reject(error) }
  }

  private fun buildTargets(): List<Pair<String, Int>> {
    val raw = endpoints.ifEmpty { listOf(host to port) }.distinct()
    val ordered = ArrayList<Pair<String, Int>>(raw.size * 2)
    val seen = HashSet<String>()
    fun addUnique(h: String, p: Int) {
      val key = "$h:$p"
      if (h.isNotEmpty() && p in 1..65535 && seen.add(key)) ordered.add(h to p)
    }
    for ((epHost, epPort) in raw) {
      val sysIps = try {
        InetAddress.getAllByName(epHost).mapNotNull { it.hostAddress }.filter { it.isNotBlank() }
      } catch (_: Throwable) {
        emptyList()
      }
      val firstSysIp = sysIps.firstOrNull().orEmpty()
      val validSysIps = sysIps.filter { !NimProtocol.isSyntheticOrBogonIpv4(it) }
      if (firstSysIp.isNotEmpty() && !NimProtocol.isSyntheticOrBogonIpv4(firstSysIp)) {
        // System DNS already returned valid public IP(s); skip serial DoH HTTPS queries.
        addUnique(epHost, epPort)
      } else if (validSysIps.isNotEmpty()) {
        for (ip in validSysIps) {
          addUnique(ip, epPort)
        }
      } else {
        val realIp = NimProtocol.resolveRealIpv4(epHost)
        if (!realIp.isNullOrEmpty()) {
          Log.i("NimCommonlink", "[$tag] DNS $epHost sys=$firstSysIp -> DoH real=$realIp")
          addUnique(realIp, epPort)
        }
        addUnique(epHost, epPort)
      }
    }
    return ordered
  }

  private fun runLoop() {
    while (!stopped && !destroyed.get()) {
      val targets = buildTargets()
      var roundError: Throwable? = null
      var hadSession = false
      for ((idx, target) in targets.withIndex()) {
        if (stopped || destroyed.get()) break
        loggedIn = false
        attemptHadSession = false
        try {
          if (idx == 0) post { onStatus("connecting", null) }
          val established = openConnection(target.first, target.second)
          if (established) hadSession = true
          roundError = null
          break
        } catch (t: Throwable) {
          val wasLoggedIn = attemptHadSession
          loggedIn = false
          attemptHadSession = false
          roundError = t
          if (stopped || destroyed.get()) break
          if (wasLoggedIn) {
            hadSession = true
            break
          }
          if (fastRetryRequested || kickBackoffMs > 0L) {
            break
          }
          Log.w("NimCommonlink", "[$tag] candidate ${target.first}:${target.second} failed: ${t.message}")
        }
      }
      if (stopped || destroyed.get()) break
      loggedIn = false
      val fastRetry = fastRetryRequested
      fastRetryRequested = false
      val pendingKickDelay = kickBackoffMs
      kickBackoffMs = 0L
      val sessionDurationMs = if (sessionConnectedAt > 0L) System.currentTimeMillis() - sessionConnectedAt else 0L
      sessionConnectedAt = 0L
      roundError?.let { t ->
        post { onStatus("error", "$tag: ${t.message ?: t.javaClass.simpleName}") }
      }
      rejectPending(IllegalStateException("$tag 连接已断开"))
      post { onStatus("reconnecting", roundError?.message) }
      if (fastRetry) {
        reconnectAttempt = 0
      } else if (hadSession && sessionDurationMs >= 15_000L && pendingKickDelay <= 0L) {
        reconnectAttempt = 0
      }
      val baseDelay = if (fastRetry) 400L else min(30_000L, 1000L * (1 shl min(reconnectAttempt, 5)))
      val delay = if (pendingKickDelay > 0L) maxOf(baseDelay, pendingKickDelay) else baseDelay
      if (pendingKickDelay > 0L) {
        kickBackoffUntilMs = maxOf(kickBackoffUntilMs, System.currentTimeMillis() + delay)
      }
      if (!fastRetry) reconnectAttempt += 1
      sleepingInBackoff = true
      try {
        Thread.sleep(delay)
      } catch (_: InterruptedException) {
        if (stopped || destroyed.get()) break
        if (resetBackoffOnWake) {
          resetBackoffOnWake = false
          reconnectAttempt = 0
        }
        continue
      } finally {
        sleepingInBackoff = false
        if (System.currentTimeMillis() >= kickBackoffUntilMs) {
          kickBackoffUntilMs = 0L
        }
      }
    }
    post { onStatus("disconnected", null) }
  }

  private fun openConnection(targetHost: String, targetPort: Int): Boolean {
    val rc4Key = ByteArray(16).also { java.security.SecureRandom().nextBytes(it) }
    val activeLoginPacket = loginPacketProvider?.invoke() ?: loginPacket
    val handshake = makeHandshake(rc4Key, activeLoginPacket)
    encryptor = NimProtocol.Rc4Stream(rc4Key)
    decryptor = NimProtocol.Rc4Stream(rc4Key)
    var becameLoggedIn = false

    val sock = Socket()
    try {
      sock.tcpNoDelay = true
      sock.keepAlive = true
      sock.connect(InetSocketAddress(targetHost, targetPort), 12_000)
      sock.soTimeout = 1_000
      if (stopped || destroyed.get()) return false
      lastRxAt = System.currentTimeMillis()
      Log.i("NimCommonlink", "[$tag] tcp connected $targetHost:$targetPort (${sock.remoteSocketAddress})")
      val out: OutputStream = synchronized(lock) {
        if (stopped || destroyed.get()) return false
        socket = sock
        sock.getOutputStream().also { output = it }
      }
      out.write(handshake)
      out.flush()
      Log.i("NimCommonlink", "[$tag] handshake sent (${handshake.size}B)")

      val input = BufferedInputStream(sock.getInputStream())
      var buffer = ByteArray(0)
      var loginSent = false
      var totalRead = 0L
      val chunk = ByteArray(8192)
      var lastHeartbeat = System.currentTimeMillis()
      var currentSoTimeout = 1_000

      while (!stopped && !destroyed.get()) {
        val now = System.currentTimeMillis()
        val hbInterval = heartbeatIntervalMs.coerceAtLeast(10_000L)
        val hbTimeoutMs = maxOf(hbInterval * 3L, MIN_HEARTBEAT_TIMEOUT_MS)
        if (loggedIn && lastRxAt > 0L && now - lastRxAt > hbTimeoutMs) {
          Log.w("NimCommonlink", "[$tag] heartbeat timeout (${now - lastRxAt}ms > ${hbTimeoutMs}ms), closing socket")
          try { sock.close() } catch (_: Throwable) {}
          throw IOException("$tag 心跳超时，强制重连")
        }
        if (loggedIn && now - lastHeartbeat >= hbInterval) {
          lastHeartbeat = now
          synchronized(lock) {
            val enc = encryptor
            if (destroyed.get() || stopped || socket !== sock || sock.isClosed || enc == null) {
              throw IOException("$tag 连接已关闭")
            }
            out.write(enc.apply(NimProtocol.makePacket(1, 2, nextSerial())))
            out.flush()
          }
        }
        var earliestPendingMs = Long.MAX_VALUE
        synchronized(lock) {
          val iterator = pending.entries.iterator()
          while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.value.deadline < now) {
              iterator.remove()
              entry.value.reject(IllegalStateException("$tag 请求超时"))
            } else {
              val rem = entry.value.deadline - now
              if (rem < earliestPendingMs) earliestPendingMs = rem
            }
          }
        }

        val desiredTimeout = if (!loggedIn) {
          1_000
        } else {
          var nextWakeMs = (lastHeartbeat + hbInterval - now).coerceAtLeast(500L)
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
        if (read < 0) {
          Log.w("NimCommonlink", "[$tag] EOF read=-1 totalRead=$totalRead loginSent=$loginSent loggedIn=$loggedIn buf=${buffer.size}")
          throw IllegalStateException("$tag 连接已断开")
        }
        if (read == 0) continue
        lastRxAt = System.currentTimeMillis()
        totalRead += read
        if (read > MAX_BUFFER_SIZE || buffer.size > MAX_BUFFER_SIZE - read) {
          throw IOException("$tag 接收缓冲区溢出（${buffer.size.toLong() + read.toLong()}B）")
        }
        buffer = NimProtocol.concat(buffer, decryptor!!.apply(chunk.copyOfRange(0, read)))

        while (true) {
          val length = NimProtocol.readVarint(buffer, 0, buffer.size) ?: break
          if (length.value < 5 || length.value > MAX_FRAME_SIZE) {
            throw IOException("$tag 非法帧长度：${length.value}")
          }
          val frameSize = length.size + length.value
          if (frameSize <= 0 || frameSize > MAX_BUFFER_SIZE) {
            throw IOException("$tag 非法帧总大小：$frameSize")
          }
          if (buffer.size < frameSize) break
          val raw = buffer.copyOfRange(0, frameSize)
          buffer = buffer.copyOfRange(frameSize, buffer.size)
          var packet = NimProtocol.decodePacket(raw) ?: continue

          if (packet.serviceId == 4 && packet.commandId in intArrayOf(1, 2, 10, 11) && packet.body.size > 8) {
            packet = NimProtocol.decodePacket(packet.body.copyOfRange(8, packet.body.size), embedded = true) ?: continue
          }
          Log.i("NimCommonlink", "[$tag] rx ${packet.serviceId}/${packet.commandId} code=${packet.resultCode} serial=${packet.serial} len=${packet.body.size}")

          when {
            packet.serviceId == 1 && packet.commandId == 1 -> {
              if (packet.resultCode != 200) throw IllegalStateException("$tag 握手失败：${packet.resultCode}")
              if (!loginSent) {
                loginSent = true
                synchronized(lock) {
                  val enc = encryptor
                  if (destroyed.get() || stopped || socket !== sock || sock.isClosed || enc == null) {
                    throw IOException("$tag 连接已关闭")
                  }
                  out.write(enc.apply(activeLoginPacket))
                  out.flush()
                }
              }
            }
            packet.serviceId == loginServiceId && packet.commandId == loginCommandId -> {
              if (packet.resultCode != 200) {
                val switched = try {
                  onLoginError?.invoke(packet.resultCode) == true
                } catch (_: Throwable) {
                  false
                }
                if (switched) {
                  fastRetryRequested = true
                }
                throw IllegalStateException("$tag 登录失败：${packet.resultCode}")
              }
              if (!loggedIn) {
                loggedIn = true
                attemptHadSession = true
                becameLoggedIn = true
                sessionConnectedAt = System.currentTimeMillis()
                kickBackoffUntilMs = 0L

                post { onConnected() }
              }
            }
            else -> {
              val key = PendingKey(packet.serviceId, packet.commandId, packet.serial)
              val waiting = synchronized(lock) { pending.remove(key) }
              if (waiting != null) {
                waiting.resolve(packet)
                continue
              }
              try { onSyncPacket?.invoke(packet) } catch (_: Throwable) {}
              post { onPacket(packet) }
            }
          }
        }
      }
    } finally {
      loggedIn = false
      try { sock.close() } catch (_: Throwable) {}
      synchronized(lock) {
        if (socket === sock) {
          socket = null
          output = null
          encryptor = null
        }
      }
    }
    return becameLoggedIn
  }

  private fun makeHandshake(rc4Key: ByteArray, activeLoginPacket: ByteArray): ByteArray {
    val payload = if (embedLoginInHandshake) {
      NimProtocol.concat(NimProtocol.encodeBytes(rc4Key), activeLoginPacket)
    } else {
      NimProtocol.encodeBytes(rc4Key)
    }
    val body = NimProtocol.concat(
      NimProtocol.littleEndianInt32(NimProtocol.rsaKeyVersion()),
      NimProtocol.encryptHandshakePayload(payload),
    )
    return NimProtocol.makePacket(1, 1, 0, body)
  }
}
