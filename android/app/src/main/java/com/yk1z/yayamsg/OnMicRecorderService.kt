package com.yk1z.yayamsg

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.google.android.exoplayer2.ext.rtmp.RtmpDataSource
import com.google.android.exoplayer2.upstream.DataSpec
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Background foreground-service recorder for Pocket48 member on-mic voice channels.
 *
 * Pulls a single upstream FLV/RTMP audio connection, fans FLV tags to [OnMicStreamHub] for any
 * active [LiveExoView] listeners, and writes crash-resilient fragmented `.m4a` audio to disk.
 */
class OnMicRecorderService : Service() {

  companion object {
    private const val TAG = "OnMicRecorderService"
    private const val CHANNEL_ID = "yaya_onmic_record"
    private const val NOTIFICATION_ID = 2026

    const val ACTION_START = "com.yk1z.yayamsg.action.ONMIC_REC_START"
    const val ACTION_STOP = "com.yk1z.yayamsg.action.ONMIC_REC_STOP"

    private const val USER_AGENT = "PocketFans201807/7.0.41 (iPhone; iOS 16.3.1; Scale/2.00)"
    private const val MAX_CONSECUTIVE_RECONNECTS = 14

    @Volatile
    private var activeRunner: SessionRunner? = null
    private val controlLock = Any()

    private fun tempRootDir(context: Context): File = File(context.filesDir, "onmic_rec_tmp")
    private fun downloadsDir(context: Context): File = File(context.filesDir, "downloads")

    fun startRecording(context: Context, params: ReadableMap): Map<String, Any?> {
      val sessionId = if (params.hasKey("sessionId") && !params.isNull("sessionId")) params.getString("sessionId")?.trim().orEmpty() else ""
      val url = if (params.hasKey("url") && !params.isNull("url")) params.getString("url")?.trim().orEmpty() else ""
      val memberId = if (params.hasKey("memberId") && !params.isNull("memberId")) params.getString("memberId")?.trim().orEmpty() else ""
      val memberName = (if (params.hasKey("memberName") && !params.isNull("memberName")) params.getString("memberName")?.trim().orEmpty() else "").ifEmpty { "成员" }
      val avatar = if (params.hasKey("avatar") && !params.isNull("avatar")) params.getString("avatar")?.trim().orEmpty() else ""
      val mode = if (params.hasKey("mode") && !params.isNull("mode") && params.getString("mode") == "small") "small" else "big"
      val startedAt = if (params.hasKey("startedAt") && !params.isNull("startedAt")) params.getDouble("startedAt").toLong() else System.currentTimeMillis()

      if (sessionId.isEmpty() || url.isEmpty()) {
        throw IllegalArgumentException("无效的录制参数")
      }
      val lower = url.lowercase(Locale.US)
      if (!lower.startsWith("rtmp://") && !lower.startsWith("rtmps://") && !lower.startsWith("http://") && !lower.startsWith("https://")) {
        throw IllegalArgumentException("暂不支持该上麦流协议")
      }
      if (lower.contains(".m3u8")) {
        throw IllegalArgumentException("当前流为 HLS（m3u8），暂仅支持 RTMP/FLV 上麦直录")
      }

      synchronized(controlLock) {
        activeRunner?.let { existing ->
          existing.requestStop("replaced")
          activeRunner = null
        }
        val intent = Intent(context, OnMicRecorderService::class.java).apply {
          action = ACTION_START
          putExtra("sessionId", sessionId)
          putExtra("url", url)
          putExtra("memberId", memberId)
          putExtra("memberName", memberName)
          putExtra("avatar", avatar)
          putExtra("mode", mode)
          putExtra("startedAt", startedAt)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      }
      return mapOf(
        "sessionId" to sessionId,
        "status" to "connecting",
        "memberId" to memberId,
        "memberName" to memberName,
        "mode" to mode,
        "startedAt" to startedAt,
      )
    }

    fun stopRecording(context: Context, reason: String = "user"): Boolean {
      val runner = synchronized(controlLock) { activeRunner }
      if (runner == null) {
        try {
          context.stopService(Intent(context, OnMicRecorderService::class.java))
        } catch (_: Throwable) {
        }
        return false
      }
      runner.requestStop(reason)
      return true
    }

    fun updateStreamUrl(sessionId: String, newUrl: String) {
      val runner = synchronized(controlLock) { activeRunner } ?: return
      if (runner.sessionId == sessionId) {
        runner.supplyRefreshedUrl(newUrl)
      }
    }

    fun getCurrentState(): WritableMap {
      val runner = synchronized(controlLock) { activeRunner }
      return if (runner != null) {
        runner.snapshotMap()
      } else {
        Arguments.createMap().apply {
          putString("status", "idle")
          putString("sessionId", "")
          putString("memberId", "")
          putString("memberName", "")
          putString("avatar", "")
          putString("mode", "big")
          putDouble("startedAt", 0.0)
          putDouble("elapsedMs", 0.0)
          putDouble("bytesWritten", 0.0)
          putInt("reconnectCount", 0)
        }
      }
    }

    /**
     * Scans `onmic_rec_tmp/` for any orphaned `.fmp4.m4a` / `.mp3` left behind by an abrupt
     * process kill (making sure active session files are skipped), finalizes them cleanly into
     * `downloads/`, and returns descriptors so JS can surface them in DownloadScreen.
     */
    fun recoverOrphanedRecordings(context: Context): WritableArray {
      val out = Arguments.createArray()
      val activeId = synchronized(controlLock) { activeRunner?.sessionId.orEmpty() }
      val root = tempRootDir(context)
      if (!root.exists()) return out

      val metaFiles = root.listFiles { f -> f.isFile && f.name.endsWith(".meta.json") } ?: emptyArray()
      for (metaFile in metaFiles) {
        val sessionId = metaFile.name.removeSuffix(".meta.json")
        if (sessionId.isEmpty() || sessionId == activeId) continue
        try {
          val json = JSONObject(metaFile.readText(Charsets.UTF_8))
          val stem = json.optString("fileStem", "")
          val memberId = json.optString("memberId", "")
          val memberName = json.optString("memberName", "成员")
          val avatar = json.optString("avatar", "")
          val mode = json.optString("mode", "big")
          val startedAt = json.optLong("startedAt", metaFile.lastModified())

          val candidates = (root.listFiles { f ->
            f.isFile && stem.isNotEmpty() && f.name.startsWith("${stem}_p") &&
              (f.name.endsWith(".fmp4.m4a") || f.name.endsWith(".mp3"))
          } ?: emptyArray()).sortedBy { it.name }

          if (candidates.isEmpty()) {
            metaFile.delete()
            continue
          }

          val savedFiles = Arguments.createArray()
          val dlRoot = downloadsDir(context)
          dlRoot.mkdirs()

          candidates.forEachIndexed { idx, partFile ->
            if (partFile.length() < 4096L) {
              partFile.delete()
              return@forEachIndexed
            }
            val ext = if (partFile.name.endsWith(".mp3")) ".mp3" else ".m4a"
            val suffix = if (candidates.size > 1) "_p${idx + 1}" else ""
            val targetName = buildCleanFileName(memberName, mode, startedAt, suffix, ext)
            val targetFile = File(dlRoot, "onmic_${sessionId}${suffix}$ext")
            val finalized = OnMicAudioMuxer.AudioRemuxer.finalizeToDownloads(partFile, targetFile, ext)
            if (finalized.exists() && finalized.length() > 0L) {
              val durSec = probeLocalDurationSec(finalized)
              val fileMap = Arguments.createMap().apply {
                putString("localUri", Uri.fromFile(finalized).toString())
                putString("name", targetName)
                putDouble("sizeBytes", finalized.length().toDouble())
                putDouble("durationSec", durSec)
              }
              savedFiles.pushMap(fileMap)
            }
          }
          metaFile.delete()
          if (savedFiles.size() > 0) {
            out.pushMap(Arguments.createMap().apply {
              putString("sessionId", sessionId)
              putString("memberId", memberId)
              putString("memberName", memberName)
              putString("avatar", avatar)
              putString("mode", mode)
              putDouble("startedAt", startedAt.toDouble())
              putBoolean("recovered", true)
              putArray("files", savedFiles)
            })
          }
        } catch (e: Throwable) {
          Log.w(TAG, "Recovery skipped for ${metaFile.name}: ${e.message}")
        }
      }
      return out
    }

    private fun buildCleanFileName(
      memberName: String,
      mode: String,
      startedAtMs: Long,
      suffix: String,
      ext: String,
    ): String {
      val cal = java.util.Calendar.getInstance().apply { timeInMillis = startedAtMs }
      val stamp = String.format(
        Locale.US,
        "%04d%02d%02d_%02d%02d%02d",
        cal.get(java.util.Calendar.YEAR),
        cal.get(java.util.Calendar.MONTH) + 1,
        cal.get(java.util.Calendar.DAY_OF_MONTH),
        cal.get(java.util.Calendar.HOUR_OF_DAY),
        cal.get(java.util.Calendar.MINUTE),
        cal.get(java.util.Calendar.SECOND),
      )
      val safeMember = memberName.replace(Regex("[\\\\/:*?\"<>|#%{}^~\\[\\]`\\s]+"), "_").take(36).ifEmpty { "成员" }
      val roomLabel = if (mode == "small") "小房间" else "大房间"
      return "${safeMember}_上麦_${roomLabel}_${stamp}${suffix}${ext}"
    }

    private fun probeLocalDurationSec(file: File): Double {
      val retriever = android.media.MediaMetadataRetriever()
      return try {
        retriever.setDataSource(file.absolutePath)
        val msStr = retriever.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)
        val ms = msStr?.toLongOrNull() ?: 0L
        if (ms > 0L) ms / 1000.0 else 0.0
      } catch (_: Throwable) {
        0.0
      } finally {
        try {
          retriever.release()
        } catch (_: Throwable) {
        }
      }
    }

    private fun formatElapsed(ms: Long): String {
      val totalSec = (ms / 1000L).coerceAtLeast(0L)
      val h = totalSec / 3600L
      val m = (totalSec % 3600L) / 60L
      val s = totalSec % 60L
      return if (h > 0L) {
        String.format(Locale.US, "%d:%02d:%02d", h, m, s)
      } else {
        String.format(Locale.US, "%02d:%02d", m, s)
      }
    }

    private fun formatBytes(bytes: Long): String {
      return when {
        bytes >= 1024L * 1024L * 1024L -> String.format(Locale.US, "%.1f GB", bytes / (1024.0 * 1024.0 * 1024.0))
        bytes >= 1024L * 1024L -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
        bytes >= 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
        else -> "$bytes B"
      }
    }
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private var wakeLock: PowerManager.WakeLock? = null
  private val okHttpClient = OkHttpClient.Builder()
    .connectTimeout(12, TimeUnit.SECONDS)
    .readTimeout(20, TimeUnit.SECONDS)
    .build()

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
    val pm = getSystemService(POWER_SERVICE) as? PowerManager
    if (pm != null) {
      wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "yaya:onmic_record").apply {
        setReferenceCounted(false)
      }
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      if (!stopRecording(this, "notification")) {
        stopSelf()
      }
      return START_NOT_STICKY
    }
    if (intent == null || intent.action != ACTION_START) {
      if (activeRunner == null) stopSelf()
      return START_NOT_STICKY
    }

    val sessionId = intent.getStringExtra("sessionId")?.trim().orEmpty()
    val url = intent.getStringExtra("url")?.trim().orEmpty()
    val memberId = intent.getStringExtra("memberId")?.trim().orEmpty()
    val memberName = intent.getStringExtra("memberName")?.trim().orEmpty().ifEmpty { "成员" }
    val avatar = intent.getStringExtra("avatar")?.trim().orEmpty()
    val mode = if (intent.getStringExtra("mode") == "small") "small" else "big"
    val startedAt = intent.getLongExtra("startedAt", System.currentTimeMillis())

    if (sessionId.isEmpty() || url.isEmpty()) {
      stopSelf()
      return START_NOT_STICKY
    }

    val placeholder = buildNotification(memberName, mode, "connecting", 0L, 0L)
    try {
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(NOTIFICATION_ID, placeholder, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
      } else {
        startForeground(NOTIFICATION_ID, placeholder)
      }
    } catch (e: Throwable) {
      Log.e(TAG, "startForeground failed", e)
      OnMicRecorderModule.emitError(sessionId, "前台保活服务启动失败：${e.message}")
      stopSelf()
      return START_NOT_STICKY
    }

    try {
      wakeLock?.acquire(60 * 60 * 1000L)
    } catch (_: Throwable) {
    }

    val runner = SessionRunner(
      sessionId = sessionId,
      initialUrl = url,
      memberId = memberId,
      memberName = memberName,
      avatar = avatar,
      mode = mode,
      startedAt = startedAt,
    )
    synchronized(controlLock) {
      activeRunner?.requestStop("replaced")
      activeRunner = runner
    }
    runner.start()
    return START_NOT_STICKY
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(NOTIFICATION_SERVICE) as? NotificationManager ?: return
      if (nm.getNotificationChannel(CHANNEL_ID) == null) {
        val ch = NotificationChannel(CHANNEL_ID, "上麦录制", NotificationManager.IMPORTANCE_LOW).apply {
          description = "后台持续录制成员上麦音频时显示进度与停止入口"
          setSound(null, null)
          enableVibration(false)
        }
        nm.createNotificationChannel(ch)
      }
    }
  }

  private fun buildNotification(
    memberName: String,
    mode: String,
    status: String,
    elapsedMs: Long,
    bytesWritten: Long,
  ): Notification {
    ensureChannel()
    val roomLabel = if (mode == "small") "小房间" else "大房间"
    val title = "正在录制 · $memberName（$roomLabel）"
    val detail = when (status) {
      "connecting" -> "正在连接上麦音频流…"
      "reconnecting" -> "网络重连恢复中 · ${formatElapsed(elapsedMs)} · ${formatBytes(bytesWritten)}"
      "finalizing" -> "正在封装保存音频…"
      else -> "${formatElapsed(elapsedMs)} · ${formatBytes(bytesWritten)}"
    }

    val openIntent = packageManager.getLaunchIntentForPackage(packageName)
    val contentPi = if (openIntent != null) {
      PendingIntent.getActivity(this, 0, openIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    } else null

    val stopIntent = Intent(this, OnMicRecorderService::class.java).setAction(ACTION_STOP)
    val stopPi = PendingIntent.getService(
      this,
      1,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    builder.setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(detail)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .addAction(android.R.drawable.ic_media_pause, "停止并保存", stopPi)
    if (contentPi != null) builder.setContentIntent(contentPi)
    return builder.build()
  }

  private fun updateNotification(
    memberName: String,
    mode: String,
    status: String,
    elapsedMs: Long,
    bytesWritten: Long,
  ) {
    val nm = getSystemService(NOTIFICATION_SERVICE) as? NotificationManager ?: return
    try {
      nm.notify(NOTIFICATION_ID, buildNotification(memberName, mode, status, elapsedMs, bytesWritten))
    } catch (_: Throwable) {
    }
  }

  private fun releaseForegroundAndWakeLock() {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (_: Throwable) {
    }
    try {
      (getSystemService(NOTIFICATION_SERVICE) as? NotificationManager)?.cancel(NOTIFICATION_ID)
    } catch (_: Throwable) {
    }
    if (wakeLock?.isHeld == true) {
      try {
        wakeLock?.release()
      } catch (_: Throwable) {
      }
    }
  }

  override fun onDestroy() {
    val runner = synchronized(controlLock) {
      val current = activeRunner
      activeRunner = null
      current
    }
    if (runner != null && !runner.isFinished()) {
      runner.markDeferServiceCleanup()
      runner.requestStop("service_destroyed")
    }
    // Never block the main thread waiting on IO/remux or skip releasing foreground/WakeLock.
    // The worker thread finalizes .m4a parts asynchronously on its own thread.
    releaseForegroundAndWakeLock()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private inner class SessionRunner(
    val sessionId: String,
    initialUrl: String,
    val memberId: String,
    val memberName: String,
    val avatar: String,
    val mode: String,
    val startedAt: Long,
  ) {
    private val appContext = this@OnMicRecorderService.applicationContext
    private val fileStem = "rec_${sessionId.replace(Regex("[^A-Za-z0-9_-]"), "_")}"
    private val metaFile = File(tempRootDir(appContext), "$sessionId.meta.json")
    private val audioMuxer = OnMicAudioMuxer(tempRootDir(appContext), fileStem)
    private val stopRequested = AtomicBoolean(false)
    private val stopReason = AtomicReference("")
    private val latestUrl = AtomicReference(initialUrl)
    private val activeHttpCall = AtomicReference<Call?>(null)
    private val activeRtmpInput = AtomicReference<RtmpInputStream?>(null)
    private val finishedLatch = CountDownLatch(1)
    private val deferServiceCleanup = AtomicBoolean(false)

    fun isFinished(): Boolean = finishedLatch.count == 0L

    fun markDeferServiceCleanup() {
      deferServiceCleanup.set(true)
    }

    fun awaitFinish(timeoutMs: Long): Boolean = try {
      finishedLatch.await(timeoutMs, TimeUnit.MILLISECONDS)
    } catch (_: InterruptedException) {
      false
    }

    @Volatile
    private var refreshLatch: CountDownLatch? = null
    @Volatile
    private var refreshedUrlResult: String? = null
    @Volatile
    private var currentStatus = "connecting"
    @Volatile
    private var reconnectCount = 0
    @Volatile
    private var workerThread: Thread? = null

    fun start() {
      writeMetaFile()
      emitState()
      val t = Thread(::runLoop, "OnMicRec-$sessionId")
      workerThread = t
      t.start()
    }

    fun requestStop(reason: String) {
      if (stopRequested.compareAndSet(false, true)) {
        stopReason.set(reason)
        OnMicStreamHub.shared.notifyStopping(sessionId)
        // HTTP: OkHttp Call.cancel() closes the socket and unblocks an in-flight body read.
        activeHttpCall.getAndSet(null)?.cancel()
        // RTMP: RtmpInputStream.read() can block in native librtmp indefinitely. Closing the
        // wrapper from this thread tears down the RTMP client and makes the blocked read return.
        // RtmpInputStream.closeQuietly() is idempotent, so the reader's own finally can safely
        // call it again without a double close of the native handle.
        activeRtmpInput.getAndSet(null)?.closeQuietly()
        refreshLatch?.countDown()
        // Wake a worker parked in backoff sleep / latch await so the runner exits promptly.
        workerThread?.interrupt()
      }
    }

    fun supplyRefreshedUrl(url: String) {
      val clean = url.trim()
      refreshedUrlResult = clean
      if (clean.isNotEmpty()) {
        latestUrl.set(clean)
        OnMicStreamHub.shared.addUrlAlias(sessionId, clean)
      }
      refreshLatch?.countDown()
    }

    fun snapshotMap(): WritableMap = Arguments.createMap().apply {
      putString("status", currentStatus)
      putString("sessionId", sessionId)
      putString("memberId", memberId)
      putString("memberName", memberName)
      putString("avatar", avatar)
      putString("mode", mode)
      putDouble("startedAt", startedAt.toDouble())
      putDouble("elapsedMs", audioMuxer.totalDurationMs.toDouble())
      putDouble("bytesWritten", audioMuxer.totalBytesWritten.toDouble())
      putInt("reconnectCount", reconnectCount)
    }

    private fun emitState() {
      OnMicRecorderModule.emitState(snapshotMap())
      val bytes = audioMuxer.totalBytesWritten
      val elapsed = audioMuxer.totalDurationMs
      val st = currentStatus
      mainHandler.post {
        updateNotification(memberName, mode, st, elapsed, bytes)
      }
    }

    private fun writeMetaFile() {
      try {
        tempRootDir(appContext).mkdirs()
        val obj = JSONObject().apply {
          put("sessionId", sessionId)
          put("fileStem", fileStem)
          put("memberId", memberId)
          put("memberName", memberName)
          put("avatar", avatar)
          put("mode", mode)
          put("startedAt", startedAt)
        }
        metaFile.writeText(obj.toString(), Charsets.UTF_8)
      } catch (_: Throwable) {
      }
    }

    private fun runLoop() {
      val hub = OnMicStreamHub.shared
      var lastEmitMs = 0L
      var lastWakeRenewMs = System.currentTimeMillis()
      var consecutiveMisses = 0
      var emptyConfirmCount = 0

      try {
        while (!stopRequested.get()) {
          val url = latestUrl.get().trim()
          if (url.isEmpty()) break

          hub.beginFeed(sessionId, url, memberId, mode)
          var tagsThisConn = 0L
          try {
            val lower = url.lowercase(Locale.US)
            // MP3 has no FLV sequence header; the first parsed MP3 frame is enough to declare
            // the hub feed playable (format lives in the FLV audio tag header itself).
            var mp3ConfigPublished = false
            val streamReader: (InputStream) -> Unit = { input ->
              FlvStreamParser.readStream(
                input = input,
                shouldStop = { stopRequested.get() },
                onPreamble = { preamble ->
                  hub.setPreamble(preamble)
                },
                onTag = { tag ->
                  tagsThisConn++
                  consecutiveMisses = 0
                  emptyConfirmCount = 0
                  if (currentStatus != "recording") {
                    currentStatus = "recording"
                    emitState()
                  }
                  when (tag) {
                    is FlvStreamParser.ParsedTag.Script -> hub.publishScriptTag(tag.rawTagBytes)
                    is FlvStreamParser.ParsedTag.AacSequenceHeader -> {
                      audioMuxer.onAacSequenceHeader(tag.config)
                      hub.publishSequenceHeader(tag.rawTagBytes)
                    }
                    is FlvStreamParser.ParsedTag.AacFrame -> {
                      audioMuxer.writeAacFrame(tag.frameBytes, tag.timestampMs)
                      hub.publishLiveTag(tag.rawTagBytes)
                    }
                    is FlvStreamParser.ParsedTag.Mp3Frame -> {
                      if (!mp3ConfigPublished) {
                        // Flip OnMicStreamHub.feedReady so LiveExoView attaches HubDataSource
                        // instead of opening a second RTMP/HTTP connection for MP3 streams.
                        mp3ConfigPublished = hub.publishAudioConfig()
                      }
                      audioMuxer.writeMp3Frame(tag.frameBytes, tag.sampleRate, tag.timestampMs)
                      hub.publishLiveTag(tag.rawTagBytes)
                    }
                    else -> Unit
                  }

                  val now = System.currentTimeMillis()
                  if (now - lastEmitMs >= 500L) {
                    lastEmitMs = now
                    emitState()
                    if (now - lastWakeRenewMs >= 60_000L) {
                      lastWakeRenewMs = now
                      mainHandler.post {
                        if (!stopRequested.get()) {
                          try {
                            wakeLock?.acquire(60 * 60 * 1000L)
                          } catch (_: Throwable) {
                          }
                        }
                      }
                    }
                  }
                },
              )
            }

            if (lower.startsWith("rtmp://") || lower.startsWith("rtmps://")) {
              if (stopRequested.get()) break
              val dataSource = RtmpDataSource()
              val rtmpInput = RtmpInputStream(dataSource, stopRequested)
              // Publish before blocking open() so requestStop() can close/interrupt a stuck
              // RTMP handshake or native RtmpClient.read().
              activeRtmpInput.set(rtmpInput)
              try {
                if (stopRequested.get()) break
                dataSource.open(DataSpec(Uri.parse(url)))
                if (stopRequested.get()) break
                streamReader(rtmpInput)
              } finally {
                activeRtmpInput.compareAndSet(rtmpInput, null)
                // Idempotent: requestStop() may already have closed it to interrupt open()/read().
                rtmpInput.closeQuietly()
              }
            } else {
              val req = Request.Builder()
                .url(url)
                .header("User-Agent", USER_AGENT)
                .header("Referer", "https://h5.48.cn/")
                .header("Origin", "https://h5.48.cn")
                .build()
              val call = okHttpClient.newCall(req)
              activeHttpCall.set(call)
              try {
                val resp = call.execute()
                resp.use { r ->
                  if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
                  val body = r.body ?: throw IOException("Empty FLV response body")
                  streamReader(body.byteStream())
                }
              } finally {
                activeHttpCall.compareAndSet(call, null)
              }
            }

            if (stopRequested.get()) break
          } catch (ioe: Throwable) {
            activeHttpCall.set(null)
            if (stopRequested.get()) break
            Log.w(TAG, "Stream interrupted ($tagsThisConn tags): ${ioe.message}")
          }

          if (stopRequested.get()) break

          consecutiveMisses += 1
          if (consecutiveMisses > MAX_CONSECUTIVE_RECONNECTS) {
            stopReason.compareAndSet("", "stream_lost")
            break
          }

          audioMuxer.onReconnect()
          currentStatus = "reconnecting"
          reconnectCount += 1
          emitState()

          // Ask JS to refresh latest voice channel URL (distinguishes temporary drop vs mic-off).
          val latch = CountDownLatch(1)
          refreshedUrlResult = null
          refreshLatch = latch
          OnMicRecorderModule.emitNeedRefreshUrl(sessionId, memberId, mode)
          latch.await(4500L, TimeUnit.MILLISECONDS)
          refreshLatch = null

          if (stopRequested.get()) break

          val reply = refreshedUrlResult
          if (reply != null && reply.isEmpty()) {
            emptyConfirmCount += 1
            if (emptyConfirmCount >= 2 || audioMuxer.totalBytesWritten > 0L) {
              // Server confirmed voice room is no longer live -> wrap up cleanly.
              stopReason.compareAndSet("", "stream_ended")
              break
            }
          }

          val backoffMs = minOf(3500L, 900L * consecutiveMisses)
          Thread.sleep(backoffMs)
        }
      } finally {
        try {
          hub.notifyStopping(sessionId)
        } catch (_: Throwable) {
        }
        try {
          hub.endFeed(sessionId)
        } catch (_: Throwable) {
        }

        activeHttpCall.set(null)
        activeRtmpInput.set(null)

        val reason = stopReason.get().ifEmpty { "user" }
        val replaced = reason == "replaced"
        val finalizedFiles = Arguments.createArray()

        currentStatus = "finalizing"
        try {
          emitState()
        } catch (_: Throwable) {
        }

        var recordedParts: List<OnMicAudioMuxer.PartRecord> = emptyList()
        try {
          val parts = audioMuxer.finishParts()
          recordedParts = parts
          val dlRoot = downloadsDir(appContext)

          if (!replaced) {
            parts.forEachIndexed { idx, part ->
              try {
                if (part.tempFile.exists() && part.tempFile.length() > 1024L) {
                  val suffix = if (parts.size > 1) "_p${idx + 1}" else ""
                  val cleanName = buildCleanFileName(memberName, mode, startedAt, suffix, part.ext)
                  val dest = File(dlRoot, "onmic_${sessionId}${suffix}${part.ext}")
                  val outFile = OnMicAudioMuxer.AudioRemuxer.finalizeToDownloads(part.tempFile, dest, part.ext)
                  if (outFile.exists() && outFile.length() > 0L) {
                    val probedSec = probeLocalDurationSec(outFile)
                    val finalSec = if (probedSec > 0.2) probedSec else (part.durationMs / 1000.0)
                    finalizedFiles.pushMap(Arguments.createMap().apply {
                      putString("localUri", Uri.fromFile(outFile).toString())
                      putString("name", cleanName)
                      putDouble("sizeBytes", outFile.length().toDouble())
                      putDouble("durationSec", finalSec)
                    })
                  }
                } else {
                  part.tempFile.delete()
                }
              } catch (partError: Throwable) {
                Log.w(TAG, "Finalize part failed (${part.tempFile.name}): ${partError.message}")
                try {
                  part.tempFile.delete()
                } catch (_: Throwable) {
                }
              }
            }
          } else {
            for (p in parts) p.tempFile.delete()
          }
        } catch (finishError: Throwable) {
          Log.e(TAG, "Finalize failed for $sessionId", finishError)
        } finally {
          // Always drop this recording's temp parts + meta file, even if finalization failed.
          // The finished downloads are already owned by the Downloads screen at this point.
          try {
            metaFile.delete()
          } catch (_: Throwable) {
          }
          for (part in recordedParts) {
            try {
              part.tempFile.delete()
            } catch (_: Throwable) {
            }
          }

          if (!replaced) {
            try {
              OnMicRecorderModule.emitFinished(Arguments.createMap().apply {
                putString("sessionId", sessionId)
                putString("memberId", memberId)
                putString("memberName", memberName)
                putString("avatar", avatar)
                putString("mode", mode)
                putDouble("startedAt", startedAt.toDouble())
                putString("reason", reason)
                putArray("files", finalizedFiles)
              })
            } catch (_: Throwable) {
            }
          }

          val wasMine = synchronized(controlLock) {
            if (activeRunner === this@SessionRunner) {
              activeRunner = null
              true
            } else {
              false
            }
          }
          if (wasMine) {
            try {
              if (wakeLock?.isHeld == true) wakeLock?.release()
            } catch (_: Throwable) {
            }
            mainHandler.post {
              try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                  stopForeground(STOP_FOREGROUND_REMOVE)
                } else {
                  @Suppress("DEPRECATION")
                  stopForeground(true)
                }
              } catch (_: Throwable) {
              }
              try {
                (getSystemService(NOTIFICATION_SERVICE) as? NotificationManager)?.cancel(NOTIFICATION_ID)
              } catch (_: Throwable) {
              }
              try {
                stopSelf()
              } catch (_: Throwable) {
              }
            }
          }
          workerThread = null
          finishedLatch.countDown()
        }
      }
    }
  }

  private class RtmpInputStream(
    private val dataSource: RtmpDataSource,
    private val stopRequested: AtomicBoolean,
  ) : InputStream() {
    private val oneByte = ByteArray(1)
    private val closed = AtomicBoolean(false)

    /**
     * Closes the underlying RtmpDataSource exactly once. Safe to call concurrently from
     * requestStop() (caller thread) and the worker thread's finally block: the CAS guarantees a
     * single native close, and closing while RtmpClient.read() is blocked is what unblocks it.
     */
    fun closeQuietly() {
      if (!closed.compareAndSet(false, true)) return
      try {
        dataSource.close()
      } catch (_: Throwable) {
      }
    }

    override fun close() {
      closeQuietly()
    }

    private fun isInactive(): Boolean = closed.get() || stopRequested.get()

    override fun read(): Int {
      val n = read(oneByte, 0, 1)
      return if (n <= 0) -1 else (oneByte[0].toInt() and 0xFF)
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
      if (isInactive()) return -1
      if (len == 0) return 0
      while (!isInactive()) {
        val n = try {
          dataSource.read(b, off, len)
        } catch (readError: Throwable) {
          // A concurrent close may surface as IOException/IllegalStateException from the
          // native RTMP layer; treat it as a clean stop instead of a reconnect.
          if (isInactive()) return -1
          throw readError
        }
        if (isInactive()) return -1
        if (n != 0) return n
        try {
          Thread.sleep(5L)
        } catch (_: InterruptedException) {
          return -1
        }
      }
      return -1
    }
  }
}
