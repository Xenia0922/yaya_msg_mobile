package com.yk1z.yayamsg

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.util.MediaFormatUtil
import androidx.media3.common.util.UnstableApi
import androidx.media3.muxer.BufferInfo as Media3BufferInfo
import androidx.media3.muxer.Mp4Muxer
import androidx.media3.muxer.MuxerUtil
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class HlsDownloaderModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  companion object {
    private const val TAG = "HlsDownloader"
    private const val NAME = "HlsDownloader"
    private const val EVENT_PROGRESS = "HlsDownloadProgress"
    private const val SEGMENT_WORKERS = 4
    private const val MAX_PLAYLIST_DEPTH = 4
    private const val MIN_PROGRESS_INTERVAL_MS = 220L
    private const val RESOLVE_PEEK_BYTES = 4096L
    private const val MAX_PLAYLIST_TEXT_BYTES = 8L * 1024 * 1024
    private const val MAX_SEGMENT_BYTES = 64L * 1024L * 1024L
    private const val WAKE_LOCK_TAG = "yaya:HlsDownloadWakeLock"
    private const val WAKE_LOCK_TIMEOUT_MS = 2L * 60L * 60L * 1000L
  }

  private data class OriginTag(val scheme: String, val host: String, val port: Int)

  private data class TaskControl(
    val runId: Long,
    val cancelled: AtomicBoolean = AtomicBoolean(false),
    val paused: AtomicBoolean = AtomicBoolean(false),
    val failed: AtomicBoolean = AtomicBoolean(false),
    val calls: CopyOnWriteArrayList<Call> = CopyOnWriteArrayList(),
  ) {
    fun abortCalls() {
      for (c in calls) {
        try {
          c.cancel()
        } catch (_: Throwable) {
        }
      }
    }

    fun cancelAll() {
      cancelled.set(true)
      abortCalls()
    }

    fun pauseAll() {
      paused.set(true)
      abortCalls()
    }

    fun failAll() {
      failed.set(true)
      abortCalls()
    }
  }

  private sealed class ResolvedStream {
    data class Hls(val playlist: HlsPlaylist.MediaPlaylist) : ResolvedStream()

    /**
     * A direct (non-playlist) response whose body has not been consumed yet.
     * Ownership of [response] and [call] is transferred to the downloader, which must stream and
     * close them; the resolver intentionally does not close this response in its own `finally`.
     */
    class DirectBinary(
      val response: Response,
      val contentType: String,
      val call: Call,
    ) : ResolvedStream()
  }

  private val client: OkHttpClient = OkHttpClient.Builder()
    .followRedirects(true)
    .followSslRedirects(true)
    .addNetworkInterceptor { chain ->
      val req = chain.request()
      val origin = req.tag(OriginTag::class.java)
      if (origin != null) {
        val cur = req.url
        if (cur.scheme != origin.scheme || cur.host != origin.host || cur.port != origin.port) {
          val cleaned = req.newBuilder()
            .removeHeader("Authorization")
            .removeHeader("Cookie")
            .removeHeader("Proxy-Authorization")
            .build()
          return@addNetworkInterceptor chain.proceed(cleaned)
        }
      }
      chain.proceed(req)
    }
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(35, TimeUnit.SECONDS)
    .writeTimeout(30, TimeUnit.SECONDS)
    .connectionPool(ConnectionPool(6, 45, TimeUnit.SECONDS))
    .build()

  private val taskPool = Executors.newCachedThreadPool()
  private val activeTasks = ConcurrentHashMap<String, TaskControl>()
  private val lastPausedWorkDir = ConcurrentHashMap<String, File>()
  private val runSeq = AtomicLong(0L)
  private val destCommitLock = Any()
  private val wakeLockLock = Any()
  private var downloadWakeLock: PowerManager.WakeLock? = null

  override fun getName(): String = NAME

  private fun ensureWakeLockLocked(): PowerManager.WakeLock? {
    val existing = downloadWakeLock
    if (existing != null) return existing
    val pm = try {
      reactApplicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
    } catch (_: Throwable) {
      null
    } ?: return null
    return try {
      pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
        setReferenceCounted(false)
        downloadWakeLock = this
      }
    } catch (e: Throwable) {
      Log.w(TAG, "Failed to create download WakeLock: ${e.message}")
      null
    }
  }

  private fun updateWakeLockForActiveTasks(refresh: Boolean = false) {
    synchronized(wakeLockLock) {
      try {
        if (activeTasks.isNotEmpty()) {
          val wl = ensureWakeLockLocked() ?: return
          if (refresh || !wl.isHeld) {
            wl.acquire(WAKE_LOCK_TIMEOUT_MS)
          }
        } else {
          val wl = downloadWakeLock
          if (wl != null && wl.isHeld) {
            wl.release()
          }
        }
      } catch (e: Throwable) {
        Log.w(TAG, "Failed to update download WakeLock: ${e.message}")
      }
    }
  }

  private fun releaseWakeLockForce() {
    synchronized(wakeLockLock) {
      try {
        val wl = downloadWakeLock
        if (wl != null && wl.isHeld) {
          wl.release()
        }
      } catch (e: Throwable) {
        Log.w(TAG, "Failed to release download WakeLock: ${e.message}")
      }
    }
  }

  private fun tryStartActivity(intent: Intent) {
    val activity = reactApplicationContext.currentActivity
    if (activity != null && !activity.isFinishing && !activity.isDestroyed) {
      activity.startActivity(intent)
      return
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    reactApplicationContext.startActivity(intent)
  }

  override fun invalidate() {
    // Called on the native modules thread when the React instance goes away. Call.cancel() and
    // ExecutorService.shutdownNow() are thread-safe and do not block, so this stays main-thread safe.
    val controls = activeTasks.values.toList()
    activeTasks.clear()
    lastPausedWorkDir.clear()
    releaseWakeLockForce()
    for (control in controls) {
      try {
        control.cancelAll()
      } catch (_: Throwable) {
      }
    }
    try {
      taskPool.shutdownNow()
    } catch (_: Throwable) {
    }
    try {
      client.connectionPool.evictAll()
    } catch (_: Throwable) {
    }
    super.invalidate()
  }

  @ReactMethod
  fun addListener(eventName: String) {
  }

  @ReactMethod
  fun removeListeners(count: Double) {
  }

  private fun workDirForTask(taskId: String): File {
    val safeId = taskId.trim().replace(Regex("[^A-Za-z0-9._-]"), "_")
    return File(reactApplicationContext.cacheDir, "hls_dl_$safeId")
  }

  private fun workDirForRun(taskId: String, runId: Long): File {
    val safeId = taskId.trim().replace(Regex("[^A-Za-z0-9._-]"), "_")
    return File(reactApplicationContext.cacheDir, "hls_dl_${safeId}_r$runId")
  }

  private fun deleteDestIfActive(taskId: String, control: TaskControl, destFile: File) {
    synchronized(destCommitLock) {
      if (activeTasks[taskId] === control) {
        destFile.delete()
      }
    }
  }

  private fun commitStagedFile(taskId: String, control: TaskControl, staged: File, dest: File) {
    if (!staged.isFile || staged.length() <= 0L) {
      throw IllegalStateException("输出文件为空")
    }
    synchronized(destCommitLock) {
      if (control.paused.get()) throw PausedException()
      if (control.cancelled.get() || Thread.currentThread().isInterrupted || activeTasks[taskId] !== control) {
        throw CancelledException()
      }
      if (dest.exists()) dest.delete()
      if (!staged.renameTo(dest)) {
        staged.inputStream().use { inp ->
          FileOutputStream(dest).use { out -> inp.copyTo(out) }
        }
        staged.delete()
      }
    }
  }

  @ReactMethod
  fun pauseDownload(taskId: String) {
    activeTasks[taskId]?.pauseAll()
  }

  @ReactMethod
  fun cleanupTask(taskId: String) {
    val cleanId = taskId.trim()
    if (cleanId.isEmpty()) return
    val existing = activeTasks[cleanId]
    existing?.cancelAll()
    val pausedDir = synchronized(destCommitLock) { lastPausedWorkDir.remove(cleanId) }
    val safeId = cleanId.replace(Regex("[^A-Za-z0-9._-]"), "_")
    val runPrefix = "hls_dl_${safeId}_r"
    try {
      taskPool.execute {
        try {
          pausedDir?.deleteRecursively()
          val cur = activeTasks[cleanId]
          if (cur == null || cur === existing) {
            workDirForTask(cleanId).deleteRecursively()
          }
          val activeRunDirName = cur?.let { "hls_dl_${safeId}_r${it.runId}" }
          reactApplicationContext.cacheDir.listFiles()?.forEach { f ->
            if (f.isDirectory && f.name.startsWith(runPrefix)) {
              val suffix = f.name.removePrefix(runPrefix)
              if (suffix.isNotEmpty() && suffix.all { it.isDigit() } && f.name != activeRunDirName) {
                f.deleteRecursively()
              }
            }
          }
        } catch (_: Throwable) {
        }
      }
    } catch (_: java.util.concurrent.RejectedExecutionException) {
    }
  }

  @ReactMethod
  fun isIgnoringBatteryOptimizations(promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
      promise.resolve(true)
      return
    }
    try {
      val pm = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
      val ignored = pm?.isIgnoringBatteryOptimizations(reactApplicationContext.packageName) == true
      promise.resolve(ignored)
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun requestIgnoreBatteryOptimizations(promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
      promise.resolve("already_ignored")
      return
    }
    val pkg = reactApplicationContext.packageName
    try {
      val pm = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
      if (pm?.isIgnoringBatteryOptimizations(pkg) == true) {
        promise.resolve("already_ignored")
        return
      }
    } catch (_: Throwable) {
    }

    try {
      val intent = Intent(
        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
        Uri.parse("package:$pkg"),
      )
      tryStartActivity(intent)
      promise.resolve("prompted")
      return
    } catch (e: ActivityNotFoundException) {
      Log.w(TAG, "Direct battery whitelist prompt unavailable: ${e.message}")
    } catch (e: SecurityException) {
      Log.w(TAG, "Direct battery whitelist prompt denied: ${e.message}")
    } catch (e: Throwable) {
      Log.w(TAG, "Direct battery whitelist prompt failed: ${e.message}")
    }

    try {
      val settingsIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
      tryStartActivity(settingsIntent)
      promise.resolve("settings")
      return
    } catch (_: Throwable) {
    }

    try {
      val detailsIntent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.parse("package:$pkg"),
      )
      tryStartActivity(detailsIntent)
      promise.resolve("settings")
    } catch (_: Throwable) {
      promise.resolve("unavailable")
    }
  }

  @ReactMethod
  fun openAppBatterySettings(promise: Promise) {
    try {
      val pkg = reactApplicationContext.packageName
      val intent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.parse("package:$pkg"),
      )
      tryStartActivity(intent)
      promise.resolve(true)
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun cancelDownload(taskId: String) {
    activeTasks[taskId]?.cancelAll()
  }

  @ReactMethod
  fun downloadToMp4(
    taskId: String,
    url: String,
    destPath: String,
    headers: ReadableMap?,
    promise: Promise,
  ) {
    download(taskId, url, destPath, headers, null, promise)
  }

  @ReactMethod
  fun downloadRange(
    taskId: String,
    url: String,
    destPath: String,
    headers: ReadableMap?,
    startMs: Double,
    endMs: Double,
    promise: Promise,
  ) {
    download(taskId, url, destPath, headers, startMs to endMs, promise)
  }

  private fun download(
    taskId: String,
    url: String,
    destPath: String,
    headers: ReadableMap?,
    clip: Pair<Double, Double>?,
    promise: Promise,
  ) {
    val cleanId = taskId.trim()
    val cleanUrl = url.trim()
    if (cleanId.isEmpty() || cleanUrl.isEmpty()) {
      promise.reject("HLS_INVALID_ARGS", "无效的下载任务参数")
      return
    }
    val destFile = try {
      resolveTargetFile(destPath)
    } catch (e: Throwable) {
      promise.reject("HLS_INVALID_PATH", e.message ?: "无效的保存路径", e)
      return
    }

    val headerMap = extractHeaders(headers)
    val control = TaskControl(runId = runSeq.incrementAndGet())
    val replaced = activeTasks.put(cleanId, control)
    replaced?.cancelAll()
    updateWakeLockForActiveTasks(refresh = true)

    try {
      taskPool.execute {
      val workDir = synchronized(destCommitLock) {
        if (replaced == null && activeTasks[cleanId] === control) {
          val prev = lastPausedWorkDir.remove(cleanId)
          if (prev != null && prev.isDirectory) prev else workDirForRun(cleanId, control.runId)
        } else {
          workDirForRun(cleanId, control.runId)
        }
      }
      var lastEmitMs = 0L
      var shouldCleanupWorkDir = true

      fun emitProgress(
        progress: Double,
        downloadedBytes: Long,
        totalBytes: Long,
        completedSegments: Int,
        totalSegments: Int,
        stage: String,
        force: Boolean = false,
      ) {
        if (control.cancelled.get() || control.paused.get()) return
        val now = System.currentTimeMillis()
        if (!force && now - lastEmitMs < MIN_PROGRESS_INTERVAL_MS) return
        lastEmitMs = now
        try {
          val map = Arguments.createMap().apply {
            putString("id", cleanId)
            putDouble("progress", progress.coerceIn(0.0, 1.0))
            putDouble("downloadedBytes", downloadedBytes.toDouble())
            putDouble("totalBytes", totalBytes.toDouble())
            putInt("completedSegments", completedSegments)
            putInt("totalSegments", totalSegments)
            putString("stage", stage)
          }
          reactApplicationContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(EVENT_PROGRESS, map)
        } catch (_: Throwable) {
        }
      }

      try {
        destFile.parentFile?.mkdirs()
        workDir.mkdirs()

        emitProgress(0.0, 0L, 0L, 0, 0, "parsing", force = true)
        val resolved = resolvePlaylistOrDirect(cleanUrl, headerMap, control, 0, cleanUrl)

        if (resolved is ResolvedStream.DirectBinary) {
          workDir.deleteRecursively()
          val stageFile = File(destFile.parentFile, "${destFile.name}.dl.tmp.${control.runId}")
          try {
            resolved.response.use { res ->
              if (clip != null) throw IOException("切片地址返回了完整视频，请使用直链切片")
              checkNotCancelled(control)
              if (!res.isSuccessful) throw IOException("下载失败: HTTP ${res.code}")
              streamResponseToFile(res, stageFile, control) { written, total ->
                val p = if (total > 0) written.toDouble() / total.toDouble() else 0.0
                emitProgress(p, written, total, 0, 0, "downloading")
              }
            }
            commitStagedFile(cleanId, control, stageFile, destFile)
          } finally {
            control.calls.remove(resolved.call)
            if (stageFile.exists()) stageFile.delete()
          }
          val map = Arguments.createMap().apply {
            putString("uri", Uri.fromFile(destFile).toString())
            putDouble("sizeBytes", destFile.length().toDouble())
            putString("ext", inferExtFromFileOrMime(destFile, resolved.contentType))
          }
          promise.resolve(map)
          return@execute
        }

        val original = (resolved as ResolvedStream.Hls).playlist
        val window = clip?.let { HlsPlaylist.clipWindow(original, it.first, it.second) }
        val playlist = window?.playlist ?: original
        checkNotCancelled(control)
        val totalSegments = playlist.segments.size
        if (totalSegments <= 0) throw IllegalStateException("播放列表没有可下载的视频分片")

        // Verify playlist fingerprint so completed segments can be resumed safely without mixing streams.
        val fingerprint = HlsPlaylist.computeResumeFingerprint(playlist)
        val metaFile = File(workDir, ".resume_meta")
        val metaMatches = try {
          metaFile.isFile && metaFile.readText() == fingerprint
        } catch (_: Throwable) {
          false
        }
        if (!metaMatches) {
          checkNotCancelled(control)
          workDir.deleteRecursively()
          workDir.mkdirs()
          metaFile.writeText(fingerprint)
        } else {
          workDir.listFiles()?.forEach { f ->
            if (f.name.endsWith(".part") || f.name == "combined.tmp") {
              f.delete()
            }
          }
        }

        val keyCache = ConcurrentHashMap<String, ByteArray>()

        // Optional fMP4 init segment (reused across pause/retry when present & non-empty)
        var initFile: File? = null
        if (!playlist.initUrl.isNullOrBlank()) {
          val target = File(workDir, "init.bin")
          if (!target.isFile || target.length() <= 0L) {
            downloadSegmentWithRetry(
              playlist.initUrl,
              playlist.initByteRange,
              target,
              headerMap,
              control,
              playlist.initKey,
              playlist.segments.firstOrNull()?.sequence ?: 0L,
              keyCache,
              cleanUrl,
            )
          }
          initFile = target
        }

        val downloadedBytes = AtomicLong(0L)
        val completedCount = AtomicInteger(0)
        val segFiles = Array<File?>(totalSegments) { null }
        val pendingSegments = ArrayList<HlsPlaylist.SegmentSpec>()

        for (seg in playlist.segments) {
          val segFile = File(workDir, String.format(Locale.US, "seg_%06d.bin", seg.index))
          if (segFile.isFile && segFile.length() > 0L) {
            segFiles[seg.index] = segFile
            downloadedBytes.addAndGet(segFile.length())
            completedCount.incrementAndGet()
          } else {
            pendingSegments.add(seg)
          }
        }

        val preDone = completedCount.get()
        if (preDone > 0) {
          val preBytes = downloadedBytes.get()
          val estTotal = (preBytes.toDouble() / preDone.toDouble() * totalSegments.toDouble()).toLong()
          val p = (preDone.toDouble() / totalSegments.toDouble()) * 0.90
          emitProgress(p, preBytes, estTotal, preDone, totalSegments, "downloading", force = true)
        }

        if (pendingSegments.isNotEmpty()) {
          val workers = Executors.newFixedThreadPool(SEGMENT_WORKERS)
          try {
            val ecs = ExecutorCompletionService<Int>(workers)
            for (seg in pendingSegments) {
              ecs.submit {
                checkNotCancelled(control)
                val segFile = File(workDir, String.format(Locale.US, "seg_%06d.bin", seg.index))
                val bytesWritten = downloadSegmentWithRetry(
                  seg.url,
                  seg.byteRange,
                  segFile,
                  headerMap,
                  control,
                  seg.key,
                  seg.sequence,
                  keyCache,
                  cleanUrl,
                )
                segFiles[seg.index] = segFile
                val totalSoFar = downloadedBytes.addAndGet(bytesWritten)
                val doneSegs = completedCount.incrementAndGet()
                val estTotal = if (doneSegs > 0) {
                  (totalSoFar.toDouble() / doneSegs.toDouble() * totalSegments.toDouble()).toLong()
                } else {
                  0L
                }
                val p = (doneSegs.toDouble() / totalSegments.toDouble()) * 0.90
                emitProgress(p, totalSoFar, estTotal, doneSegs, totalSegments, "downloading")
                seg.index
              }
            }

            for (i in 0 until pendingSegments.size) {
              checkNotCancelled(control)
              val fut = ecs.take()
              fut.get()
            }
          } catch (workerErr: Throwable) {
            if (!control.paused.get() && !control.cancelled.get()) {
              control.failAll()
            }
            throw workerErr
          } finally {
            workers.shutdownNow()
          }
        }

        checkNotCancelled(control)
        val totalSegBytes = downloadedBytes.get()
        val isFmp4 = initFile != null && initFile.isFile
        val isFirstSegTs = !isFmp4 && totalSegments > 0 && segFiles[0]?.let { looksLikeMpegTs(it) } == true
        val useSegmentedRemux = isFirstSegTs && totalSegments > 1 && (
          playlist.hasMidDiscontinuity || shouldUseSegmentedRemuxForMissingAudio(segFiles, control)
        )

        val tempMp4 = File(destFile.parentFile, "${destFile.name}.mux.tmp.${control.runId}")
        var finalFile = destFile
        var finalExt = ".mp4"
        var droppedLeadUs = 0L
        val combinedFile = File(workDir, "combined.tmp")

        if (useSegmentedRemux) {
          emitProgress(0.93, totalSegBytes, totalSegBytes, totalSegments, totalSegments, "remuxing", force = true)
          try {
            if (tempMp4.exists()) tempMp4.delete()
            droppedLeadUs = remuxSegmentedTsToMp4(playlist.segments, segFiles, tempMp4, playlist.totalDurationSec, control) { muxFraction ->
              val p = 0.93 + muxFraction.coerceIn(0.0, 1.0) * 0.06
              emitProgress(p, totalSegBytes, totalSegBytes, totalSegments, totalSegments, "remuxing")
            }
            if (!tempMp4.isFile || tempMp4.length() <= 0L) {
              throw IllegalStateException("MP4 封装结果为空")
            }
            commitStagedFile(cleanId, control, tempMp4, destFile)
            finalFile = destFile
            finalExt = ".mp4"
          } catch (muxError: Throwable) {
            tempMp4.delete()
            if (control.cancelled.get() || control.paused.get() || muxError is CancelledException || activeTasks[cleanId] !== control) throw muxError
            if (clip != null) {
              throw IOException("该录播分片暂不支持直接裁剪，请先下载后再试", muxError)
            }
            Log.w(TAG, "Segmented MP4 remux failed, combining and falling back to TS: ${muxError.message}", muxError)
            emitProgress(0.94, totalSegBytes, totalSegBytes, totalSegments, totalSegments, "combining", force = true)
            combineSegmentsToFile(initFile, segFiles, combinedFile, control)
            if (looksLikeMpegTs(combinedFile)) {
              val fallbackPath = if (destFile.name.endsWith(".mp4", ignoreCase = true)) {
                File(destFile.parentFile, destFile.name.dropLast(4) + ".ts")
              } else {
                File(destFile.parentFile, destFile.name + ".ts")
              }
              val fallbackStage = File(fallbackPath.parentFile, "${fallbackPath.name}.tmp.${control.runId}")
              try {
                if (!combinedFile.renameTo(fallbackStage)) {
                  combinedFile.inputStream().use { inp ->
                    FileOutputStream(fallbackStage).use { out -> inp.copyTo(out) }
                  }
                }
                commitStagedFile(cleanId, control, fallbackStage, fallbackPath)
              } finally {
                if (fallbackStage.exists()) fallbackStage.delete()
              }
              finalFile = fallbackPath
              finalExt = ".ts"
            } else {
              throw muxError
            }
          } finally {
            for (i in 0 until totalSegments) {
              try { segFiles[i]?.delete() } catch (_: Throwable) {}
            }
            try { initFile?.delete() } catch (_: Throwable) {}
          }
        } else {
          emitProgress(0.91, totalSegBytes, totalSegBytes, totalSegments, totalSegments, "combining", force = true)
          combineSegmentsToFile(initFile, segFiles, combinedFile, control)

          if (!combinedFile.isFile || combinedFile.length() <= 0L) {
            throw IllegalStateException("合并录播分片后文件为空")
          }

          checkNotCancelled(control)
          emitProgress(0.93, totalSegBytes, totalSegBytes, totalSegments, totalSegments, "remuxing", force = true)

          try {
            if (tempMp4.exists()) tempMp4.delete()
            droppedLeadUs = remuxToMp4(combinedFile, tempMp4, playlist.totalDurationSec, control) { muxFraction ->
              val p = 0.93 + muxFraction.coerceIn(0.0, 1.0) * 0.06
              emitProgress(p, totalSegBytes, totalSegBytes, totalSegments, totalSegments, "remuxing")
            }
            if (!tempMp4.isFile || tempMp4.length() <= 0L) {
              throw IllegalStateException("MP4 封装结果为空")
            }
            commitStagedFile(cleanId, control, tempMp4, destFile)
            finalFile = destFile
            finalExt = ".mp4"
          } catch (muxError: Throwable) {
            tempMp4.delete()
            if (control.cancelled.get() || control.paused.get() || muxError is CancelledException || activeTasks[cleanId] !== control) throw muxError
            if (clip != null) {
              throw IOException("该录播分片暂不支持直接裁剪，请先下载后再试", muxError)
            }
            if (looksLikeMpegTs(combinedFile)) {
              Log.w(TAG, "MP4 remux failed, falling back to TS: ${muxError.message}", muxError)
              val fallbackPath = if (destFile.name.endsWith(".mp4", ignoreCase = true)) {
                File(destFile.parentFile, destFile.name.dropLast(4) + ".ts")
              } else {
                File(destFile.parentFile, destFile.name + ".ts")
              }
              val fallbackStage = File(fallbackPath.parentFile, "${fallbackPath.name}.tmp.${control.runId}")
              try {
                if (!combinedFile.renameTo(fallbackStage)) {
                  combinedFile.inputStream().use { inp ->
                    FileOutputStream(fallbackStage).use { out -> inp.copyTo(out) }
                  }
                }
                commitStagedFile(cleanId, control, fallbackStage, fallbackPath)
              } finally {
                if (fallbackStage.exists()) fallbackStage.delete()
              }
              finalFile = fallbackPath
              finalExt = ".ts"
            } else {
              throw muxError
            }
          }
        }

        emitProgress(
          1.0,
          finalFile.length(),
          finalFile.length(),
          totalSegments,
          totalSegments,
          "done",
          force = true,
        )

        val result = Arguments.createMap().apply {
          putString("uri", Uri.fromFile(finalFile).toString())
          putDouble("sizeBytes", finalFile.length().toDouble())
          putString("ext", finalExt)
          if (window != null) putDouble("offsetMs", window.offsetMs + droppedLeadUs / 1000.0)
        }
        promise.resolve(result)
      } catch (pauseEx: PausedException) {
        shouldCleanupWorkDir = false
        promise.reject("EPAUSED", pauseEx.message ?: "下载已暂停", pauseEx)
      } catch (cancelEx: CancelledException) {
        deleteDestIfActive(cleanId, control, destFile)
        promise.reject("ECANCEL", cancelEx.message ?: "下载已取消", cancelEx)
      } catch (e: Throwable) {
        if (control.paused.get()) {
          shouldCleanupWorkDir = false
          promise.reject("EPAUSED", "下载已暂停", e)
        } else {
          deleteDestIfActive(cleanId, control, destFile)
          if (control.cancelled.get()) {
            promise.reject("ECANCEL", "下载已取消", e)
          } else {
            val hasResumeMeta = File(workDir, ".resume_meta").isFile
            if (hasResumeMeta && clip == null) shouldCleanupWorkDir = false
            Log.w(TAG, "HLS download failed: ${e.message}", e)
            promise.reject("HLS_DOWNLOAD_FAILED", e.message ?: "录播下载失败", e)
          }
        }
      } finally {
        val wasActive = activeTasks.remove(cleanId, control)
        updateWakeLockForActiveTasks(refresh = false)
        var shouldDeleteNow = shouldCleanupWorkDir
        var oldPausedToDelete: File? = null
        if (!shouldCleanupWorkDir) {
          synchronized(destCommitLock) {
            if (wasActive && activeTasks[cleanId] == null) {
              val old = lastPausedWorkDir.put(cleanId, workDir)
              if (old != null && old != workDir) {
                oldPausedToDelete = old
              }
            } else {
              shouldDeleteNow = true
            }
          }
        }
        try {
          oldPausedToDelete?.deleteRecursively()
        } catch (_: Throwable) {
        }
        if (shouldDeleteNow) {
          try {
            workDir.deleteRecursively()
          } catch (_: Throwable) {
          }
        }
      }
    }
    } catch (e: RejectedExecutionException) {
      activeTasks.remove(cleanId, control)
      updateWakeLockForActiveTasks(refresh = false)
      promise.reject("HLS_DOWNLOAD_FAILED", "下载器已关闭，请重试", e)
    }
  }

  private class CancelledException(message: String = "下载已取消") : IOException(message)
  private class PausedException(message: String = "下载已暂停") : IOException(message)
  private class TaskFailedException(message: String = "同任务其他分片下载失败") : IOException(message)
  private class NonRetryableHttpException(val code: Int, message: String) : IOException(message)

  private fun checkNotCancelled(control: TaskControl) {
    if (control.paused.get()) {
      throw PausedException()
    }
    if (control.cancelled.get() || Thread.currentThread().isInterrupted) {
      throw CancelledException()
    }
    if (control.failed.get()) {
      throw TaskFailedException()
    }
  }

  private fun resolveTargetFile(rawPath: String): File {
    val clean = rawPath.trim()
    val parsed = Uri.parse(clean)
    val file = when (parsed.scheme) {
      "file" -> File(parsed.path ?: throw IllegalArgumentException("目标路径无效"))
      null -> File(clean)
      else -> throw IllegalArgumentException("不支持的保存路径格式")
    }.canonicalFile
    val allowedRoots = listOf(
      reactApplicationContext.filesDir.canonicalFile,
      reactApplicationContext.cacheDir.canonicalFile,
    )
    val allowed = allowedRoots.any { root ->
      file.path == root.path || file.path.startsWith(root.path + File.separator)
    }
    if (!allowed) throw SecurityException("不允许写入 App 私有目录之外的路径")
    return file
  }

  private fun extractHeaders(headers: ReadableMap?): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    if (headers == null) return out
    val it = headers.keySetIterator()
    while (it.hasNextKey()) {
      val k = it.nextKey()
      val v = try {
        headers.getString(k)
      } catch (_: Throwable) {
        null
      }
      if (!k.isNullOrBlank() && !v.isNullOrBlank()) {
        out[k] = v
      }
    }
    return out
  }

  private fun isSameOrigin(urlA: String, urlB: String): Boolean {
    val a = urlA.toHttpUrlOrNull() ?: return false
    val b = urlB.toHttpUrlOrNull() ?: return false
    return a.scheme == b.scheme && a.host == b.host && a.port == b.port
  }

  private fun headersForTarget(
    originUrl: String,
    targetUrl: String,
    headers: Map<String, String>,
  ): Map<String, String> {
    if (headers.isEmpty() || isSameOrigin(originUrl, targetUrl)) return headers
    return headers.filterKeys { k ->
      !k.equals("Authorization", ignoreCase = true) &&
        !k.equals("Cookie", ignoreCase = true) &&
        !k.equals("Proxy-Authorization", ignoreCase = true)
    }
  }

  private fun buildRequest(
    url: String,
    headers: Map<String, String>,
    range: HlsPlaylist.ByteRange? = null,
    originUrl: String = url,
  ): Request {
    val b = Request.Builder().url(url)
    originUrl.toHttpUrlOrNull()?.let { parsed ->
      b.tag(OriginTag::class.java, OriginTag(parsed.scheme, parsed.host, parsed.port))
    }
    for ((k, v) in headersForTarget(originUrl, url, headers)) {
      b.header(k, v)
    }
    if (range != null && range.length > 0) {
      val end = range.offset + range.length - 1L
      b.header("Range", "bytes=${range.offset}-$end")
    }
    return b.build()
  }

  private fun resolvePlaylistOrDirect(
    url: String,
    headers: Map<String, String>,
    control: TaskControl,
    depth: Int,
    originUrl: String = url,
  ): ResolvedStream {
    if (depth > MAX_PLAYLIST_DEPTH) {
      throw IllegalStateException("HLS 播放列表重定向层级过多")
    }
    checkNotCancelled(control)
    val call = client.newCall(buildRequest(url, headers, null, originUrl))
    control.calls.add(call)
    var response: Response? = null
    var handedOff = false
    try {
      val res = call.execute()
      response = res
      checkNotCancelled(control)
      if (!res.isSuccessful) {
        if (res.code == 478) {
          throw NonRetryableHttpException(478, "官方服务器该录播源已失效 (HTTP 478)")
        }
        throw IOException("获取播放列表失败: HTTP ${res.code}")
      }
      val finalUrl = res.request.url.toString()
      val contentType = (res.header("Content-Type") ?: "").lowercase(Locale.US)
      // Peek only the first bytes: a direct video response can be hundreds of MB and must never
      // be read into memory here. It is streamed exactly once in downloadToMp4.
      val peek = res.body?.let { res.peekBody(RESOLVE_PEEK_BYTES).bytes() } ?: ByteArray(0)
      if (peek.isEmpty()) {
        throw IOException("播放列表响应为空")
      }

      val isExplicitVideo =
        contentType.startsWith("video/") && !contentType.contains("mpegurl") && !contentType.contains("mp2t")
      val isMpegUrlType = contentType.contains("mpegurl") || contentType.contains("m3u8")
      val finalPath = res.request.url.encodedPath.lowercase(Locale.US)
      val isM3u8Path = finalPath.endsWith(".m3u8") || finalPath.endsWith(".m3u")
      val peekText = peek.toString(Charsets.UTF_8).removePrefix("\uFEFF").trimStart()
      val startsLikeHls = peekText.startsWith("#EXTM3U") ||
        peekText.startsWith("#EXTINF") ||
        peekText.startsWith("#EXT-X-") ||
        peekText.contains("#EXTM3U")
      val contentLength = res.body?.contentLength() ?: -1L
      val isLikelyBinary =
        isExplicitVideo ||
          HlsPlaylist.looksLikeMp4Header(peek) ||
          (!isMpegUrlType && !isM3u8Path && !startsLikeHls &&
            (contentLength < 0L || contentLength > MAX_PLAYLIST_TEXT_BYTES ||
              (!contentType.startsWith("text/") && !peekText.startsWith("<"))))
      if (isLikelyBinary) {
        // Transfer ownership of the unconsumed response to the caller; it streams and closes it.
        handedOff = true
        return ResolvedStream.DirectBinary(res, contentType, call)
      }
      if (contentLength > MAX_PLAYLIST_TEXT_BYTES) {
        throw IOException("播放列表响应过大，无法作为 m3u8 解析")
      }

      val text = res.body?.string()?.removePrefix("\uFEFF") ?: ""
      val lines = text.split(Regex("\r?\n"))
      if (!HlsPlaylist.hasPlaylistTag(lines)) {
        if (contentType.contains("text/html") || text.trimStart().startsWith("<")) {
          throw IOException("播放地址已失效或返回网页内容，无法下载")
        }
        throw IllegalStateException("不是有效的 m3u8 播放列表")
      }

      val bestVariantUrl = HlsPlaylist.selectMasterVariantUrl(finalUrl, lines)
      if (bestVariantUrl != null) {
        try {
          res.close()
        } catch (_: Throwable) {
        }
        return resolvePlaylistOrDirect(bestVariantUrl, headers, control, depth + 1, originUrl)
      }

      return ResolvedStream.Hls(HlsPlaylist.parseMediaPlaylist(finalUrl, lines))
    } finally {
      if (!handedOff) {
        try {
          response?.close()
        } catch (_: Throwable) {
        }
        control.calls.remove(call)
      }
    }
  }

  /**
   * Streams [response]'s body straight to [destFile]. The response stays owned by the caller
   * (which tracks/removes its [Call] and closes the response).
   */
  private fun streamResponseToFile(
    response: Response,
    destFile: File,
    control: TaskControl,
    onBytes: (Long, Long) -> Unit,
  ) {
    checkNotCancelled(control)
    val body = response.body ?: throw IOException("响应体为空")
    val expected = body.contentLength()
    var written = 0L
    body.byteStream().use { inp ->
      FileOutputStream(destFile).use { out ->
        val buf = ByteArray(64 * 1024)
        while (true) {
          checkNotCancelled(control)
          val read = inp.read(buf)
          if (read <= 0) break
          out.write(buf, 0, read)
          written += read
          onBytes(written, expected)
        }
      }
    }
  }

  private fun readByteRangePayload(
    inp: java.io.InputStream,
    skipBytes: Long,
    length: Int,
    control: TaskControl,
  ): ByteArray {
    val scratch = ByteArray(64 * 1024)
    var toSkip = skipBytes
    while (toSkip > 0L) {
      checkNotCancelled(control)
      val chunk = minOf(toSkip, scratch.size.toLong()).toInt()
      val r = inp.read(scratch, 0, chunk)
      if (r < 0) throw IOException("分片偏移量超出响应长度")
      toSkip -= r.toLong()
    }
    val out = ByteArray(length)
    var offset = 0
    while (offset < length) {
      checkNotCancelled(control)
      val r = inp.read(out, offset, length - offset)
      if (r < 0) throw IOException("分片响应提前结束")
      offset += r
    }
    return out
  }

  private fun readBoundedBytes(
    inp: java.io.InputStream,
    maxBytes: Long,
    control: TaskControl,
  ): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buf = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
      checkNotCancelled(control)
      val r = inp.read(buf)
      if (r < 0) break
      if (r == 0) continue
      total += r.toLong()
      if (total > maxBytes) throw IOException("分片响应过大")
      out.write(buf, 0, r)
    }
    return out.toByteArray()
  }

  private fun downloadSegmentWithRetry(
    url: String,
    byteRange: HlsPlaylist.ByteRange?,
    outFile: File,
    headers: Map<String, String>,
    control: TaskControl,
    keySpec: HlsPlaylist.KeySpec?,
    sequence: Long,
    keyCache: Map<String, ByteArray>,
    originUrl: String,
  ): Long {
    var attempt = 0
    var lastError: Throwable? = null
    while (attempt < 3) {
      checkNotCancelled(control)
      try {
        return downloadSegmentOnce(url, byteRange, outFile, headers, control, keySpec, sequence, keyCache, originUrl)
      } catch (pauseEx: PausedException) {
        throw pauseEx
      } catch (cancelEx: CancelledException) {
        throw cancelEx
      } catch (failedEx: TaskFailedException) {
        throw failedEx
      } catch (nonRetryEx: NonRetryableHttpException) {
        outFile.delete()
        File(outFile.parentFile, "${outFile.name}.part").delete()
        throw nonRetryEx
      } catch (e: Throwable) {
        lastError = e
        outFile.delete()
        File(outFile.parentFile, "${outFile.name}.part").delete()
        attempt++
        if (attempt < 3) {
          try {
            Thread.sleep((250L * attempt))
          } catch (_: InterruptedException) {
            throw CancelledException()
          }
        }
      }
    }
    throw lastError ?: IOException("分片下载失败: $url")
  }

  private fun downloadSegmentOnce(
    url: String,
    byteRange: HlsPlaylist.ByteRange?,
    outFile: File,
    headers: Map<String, String>,
    control: TaskControl,
    keySpec: HlsPlaylist.KeySpec?,
    sequence: Long,
    keyCache: Map<String, ByteArray>,
    originUrl: String,
  ): Long {
    checkNotCancelled(control)
    val call = client.newCall(buildRequest(url, headers, byteRange, originUrl))
    control.calls.add(call)
    val rawBytes: ByteArray
    try {
      call.execute().use { res ->
        checkNotCancelled(control)
        if (!res.isSuccessful) {
          when (res.code) {
            478 -> throw NonRetryableHttpException(478, "官方服务器该录播分片已失效 (HTTP 478)")
            404, 410 -> throw NonRetryableHttpException(res.code, "官方服务器未找到该录播分片 (HTTP ${res.code})")
            else -> throw IOException("分片请求失败: HTTP ${res.code}")
          }
        }
        val ct = (res.header("Content-Type") ?: "").lowercase(Locale.US)
        if (ct.contains("text/html")) {
          throw IOException("分片返回异常网页内容，可能地址已过期")
        }
        val body = res.body ?: throw IOException("分片响应体为空")
        if (byteRange != null && byteRange.length > 0L) {
          if (byteRange.offset < 0L) throw IOException("分片偏移量无效")
          if (byteRange.length > MAX_SEGMENT_BYTES) {
            throw IOException("分片字节范围过大: ${byteRange.length}")
          }
          val skipBytes: Long
          var abortTrailing = false
          if (res.code == 206) {
            val contentRange = res.header("Content-Range")
            if (!contentRange.isNullOrBlank()) {
              val m = Regex("""^bytes\s+(\d+)-(\d+)/(\d+|\*)$""", RegexOption.IGNORE_CASE).find(contentRange.trim())
                ?: throw IOException("分片 Content-Range 格式无效")
              val crStart = m.groupValues[1].toLongOrNull() ?: throw IOException("分片 Content-Range 起点无效")
              val crEnd = m.groupValues[2].toLongOrNull() ?: throw IOException("分片 Content-Range 终点无效")
              val reqEnd = byteRange.offset + byteRange.length - 1L
              if (crEnd < crStart || crStart > byteRange.offset || crEnd < reqEnd) {
                throw IOException("分片 Content-Range 与请求范围不符")
              }
              skipBytes = byteRange.offset - crStart
              abortTrailing = crEnd > reqEnd
            } else {
              skipBytes = 0L
            }
          } else if (res.code == 200) {
            skipBytes = byteRange.offset
            abortTrailing = true
          } else {
            throw IOException("不支持的分片响应状态: HTTP ${res.code}")
          }
          rawBytes = body.byteStream().use { inp ->
            readByteRangePayload(inp, skipBytes, byteRange.length.toInt(), control)
          }
          if (abortTrailing) {
            call.cancel()
          }
        } else {
          val cl = body.contentLength()
          if (cl > MAX_SEGMENT_BYTES) {
            throw IOException("分片响应过大")
          }
          rawBytes = body.byteStream().use { inp ->
            readBoundedBytes(inp, MAX_SEGMENT_BYTES, control)
          }
        }
      }
    } finally {
      control.calls.remove(call)
    }

    val payload = if (keySpec != null && keySpec.method == "AES-128" && !keySpec.uri.isNullOrBlank()) {
      val keyBytes = getAesKey(keySpec.uri, headers, control, keyCache, originUrl)
      HlsPlaylist.decryptAes128(rawBytes, keyBytes, keySpec.ivHex, sequence)
    } else {
      rawBytes
    }

    // Write via .part + atomic rename so crash mid-write never leaves a truncated segment on resume.
    val partFile = File(outFile.parentFile, "${outFile.name}.part")
    FileOutputStream(partFile).use { out ->
      out.write(payload)
      out.flush()
    }
    if (outFile.exists()) outFile.delete()
    if (!partFile.renameTo(outFile)) {
      FileOutputStream(outFile).use { out ->
        out.write(payload)
        out.flush()
      }
      partFile.delete()
    }
    return payload.size.toLong()
  }

  private fun getAesKey(
    keyUri: String,
    headers: Map<String, String>,
    control: TaskControl,
    keyCache: Map<String, ByteArray>,
    originUrl: String,
  ): ByteArray {
    keyCache[keyUri]?.let { return it }
    synchronized(keyCache) {
      keyCache[keyUri]?.let { return it }
      checkNotCancelled(control)
      val call = client.newCall(buildRequest(keyUri, headers, null, originUrl))
      control.calls.add(call)
      try {
        call.execute().use { res ->
          if (!res.isSuccessful) throw IOException("获取解密密钥失败: HTTP ${res.code}")
          val bytes = res.body?.bytes() ?: throw IOException("解密密钥为空")
          if (bytes.size != 16) throw IOException("解密密钥长度异常: ${bytes.size}")
          if (keyCache is ConcurrentHashMap) {
            keyCache[keyUri] = bytes
          }
          return bytes
        }
      } finally {
        control.calls.remove(call)
      }
    }
  }

  private fun copyStream(
    inp: java.io.InputStream,
    out: FileOutputStream,
    buf: ByteArray,
    control: TaskControl,
  ) {
    while (true) {
      checkNotCancelled(control)
      val r = inp.read(buf)
      if (r <= 0) break
      out.write(buf, 0, r)
    }
  }

  private fun combineSegmentsToFile(
    initFile: File?,
    segFiles: Array<File?>,
    combinedFile: File,
    control: TaskControl,
  ) {
    FileOutputStream(combinedFile).use { out ->
      val buf = ByteArray(64 * 1024)
      if (initFile != null && initFile.isFile) {
        initFile.inputStream().use { inp ->
          copyStream(inp, out, buf, control)
        }
        initFile.delete()
      }
      for (i in segFiles.indices) {
        checkNotCancelled(control)
        val sf = segFiles[i] ?: throw IllegalStateException("缺少分片 #$i")
        sf.inputStream().use { inp ->
          copyStream(inp, out, buf, control)
        }
        sf.delete()
      }
    }
  }

  private fun probeTrackPresence(file: File): Pair<Boolean, Boolean> {
    val extractor = MediaExtractor()
    return try {
      extractor.setDataSource(file.absolutePath)
      var hasVideo = false
      var hasAudio = false
      for (i in 0 until extractor.trackCount) {
        val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME) ?: continue
        if (mime.startsWith("video/")) hasVideo = true
        else if (mime.startsWith("audio/")) hasAudio = true
      }
      hasVideo to hasAudio
    } catch (_: Throwable) {
      false to false
    } finally {
      try {
        extractor.release()
      } catch (_: Throwable) {
      }
    }
  }

  private fun shouldUseSegmentedRemuxForMissingAudio(
    segFiles: Array<File?>,
    control: TaskControl,
  ): Boolean {
    if (segFiles.size <= 1) return false
    val first = segFiles[0] ?: return false
    val firstLayout = probeTrackPresence(first)
    if (!firstLayout.first && !firstLayout.second) return false
    // Sample later segments so any mid-recording track layout change (e.g., missing/added audio
    // or video) routes through segmented remux instead of silently dropping tracks after segment 0.
    val candidateIndices = LinkedHashSet<Int>()
    candidateIndices.add(1)
    candidateIndices.add(segFiles.size / 4)
    candidateIndices.add(segFiles.size / 2)
    candidateIndices.add((segFiles.size * 3) / 4)
    candidateIndices.add(segFiles.size - 1)
    for (idx in candidateIndices) {
      if (idx <= 0 || idx >= segFiles.size) continue
      checkNotCancelled(control)
      val sf = segFiles[idx] ?: continue
      val layout = probeTrackPresence(sf)
      if ((layout.first || layout.second) && layout != firstLayout) return true
    }
    return false
  }

  private fun looksLikeMpegTs(file: File): Boolean {
    if (!file.isFile || file.length() < 377) return false
    val buf = ByteArray(512)
    val n = file.inputStream().use { it.read(buf) }
    return HlsPlaylist.looksLikeMpegTsBytes(buf, n)
  }

  private fun inferExtFromFileOrMime(file: File, contentType: String): String {
    if (contentType.contains("mp2t")) return ".ts"
    if (file.name.endsWith(".ts", ignoreCase = true)) return ".ts"
    return ".mp4"
  }

  private data class BufferedSample(
    val trackIndex: Int,
    val bytes: ByteArray,
    val rawPtsUs: Long,
    val codecFlags: Int,
  )

  private fun byteBufferToArray(buf: ByteBuffer?): ByteArray? {
    if (buf == null || !buf.hasRemaining()) return null
    val copy = buf.duplicate()
    val out = ByteArray(copy.remaining())
    copy.get(out)
    return out
  }

  private fun splitAnnexBNals(data: ByteArray): List<ByteArray> {
    val nals = ArrayList<ByteArray>()
    val n = data.size
    var i = 0
    var nalStart = -1

    fun startCodeLenAt(pos: Int): Int {
      if (pos + 2 >= n || data[pos] != 0.toByte() || data[pos + 1] != 0.toByte()) return 0
      if (data[pos + 2] == 1.toByte()) return 3
      if (pos + 3 < n && data[pos + 2] == 0.toByte() && data[pos + 3] == 1.toByte()) return 4
      return 0
    }

    while (i < n) {
      val scLen = startCodeLenAt(i)
      if (scLen > 0) {
        if (nalStart >= 0 && i > nalStart) {
          nals.add(data.copyOfRange(nalStart, i))
        }
        i += scLen
        nalStart = i
      } else {
        i++
      }
    }
    if (nalStart >= 0 && n > nalStart) {
      nals.add(data.copyOfRange(nalStart, n))
    }
    return nals
  }

  private fun withStartCode(nal: ByteArray): ByteArray {
    val out = ByteArray(nal.size + 4)
    out[0] = 0
    out[1] = 0
    out[2] = 0
    out[3] = 1
    System.arraycopy(nal, 0, out, 4, nal.size)
    return out
  }

  private fun findAvcSpsPpsInData(data: ByteArray): Pair<ByteArray?, ByteArray?> {
    var sps: ByteArray? = null
    var pps: ByteArray? = null
    for (nal in splitAnnexBNals(data)) {
      if (nal.isEmpty()) continue
      val nalType = nal[0].toInt() and 0x1F
      if (nalType == 7 && sps == null) sps = nal
      else if (nalType == 8 && pps == null) pps = nal
      if (sps != null && pps != null) break
    }
    return Pair(sps, pps)
  }

  private fun prepareAvcFormatForMedia3(
    format: MediaFormat,
    inputFile: File,
    srcTrackIndex: Int,
  ): MediaFormat {
    val mime = format.getString(MediaFormat.KEY_MIME) ?: ""
    if (mime != MediaFormat.MIMETYPE_VIDEO_AVC) return format

    var sps: ByteArray? = null
    var pps: ByteArray? = null
    for (key in arrayOf("csd-0", "csd-1", "csd-2")) {
      if (!format.containsKey(key)) continue
      val raw = byteBufferToArray(format.getByteBuffer(key)) ?: continue
      val nals = splitAnnexBNals(raw)
      if (nals.isEmpty() && raw.isNotEmpty()) {
        val nalType = raw[0].toInt() and 0x1F
        if (nalType == 7 && sps == null) sps = raw
        else if (nalType == 8 && pps == null) pps = raw
      } else {
        for (nal in nals) {
          if (nal.isEmpty()) continue
          val nalType = nal[0].toInt() and 0x1F
          if (nalType == 7 && sps == null) sps = nal
          else if (nalType == 8 && pps == null) pps = nal
        }
      }
    }

    if (sps == null || pps == null) {
      val probe = MediaExtractor()
      try {
        probe.setDataSource(inputFile.absolutePath)
        probe.selectTrack(srcTrackIndex)
        val probeBuf = ByteBuffer.allocateDirect(512 * 1024)
        for (attempt in 0 until 240) {
          probeBuf.clear()
          val sz = probe.readSampleData(probeBuf, 0)
          if (sz <= 0) break
          val flags = probe.sampleFlags
          if ((flags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0 || attempt < 16) {
            val arr = ByteArray(sz)
            probeBuf.position(0)
            probeBuf.get(arr, 0, sz)
            val (foundSps, foundPps) = findAvcSpsPpsInData(arr)
            if (sps == null && foundSps != null) sps = foundSps
            if (pps == null && foundPps != null) pps = foundPps
            if (sps != null && pps != null) break
          }
          if (!probe.advance()) break
        }
      } catch (_: Throwable) {
      } finally {
        try { probe.release() } catch (_: Throwable) {}
      }
    }

    if (sps != null && pps != null) {
      format.setByteBuffer("csd-0", ByteBuffer.wrap(withStartCode(sps)))
      format.setByteBuffer("csd-1", ByteBuffer.wrap(withStartCode(pps)))
    }
    return format
  }

  private data class DiscoveredTracks(
    val videoFormat: MediaFormat?,
    val videoFile: File?,
    val videoSrcTrackIndex: Int,
    val audioFormat: MediaFormat?,
    val audioSampleRate: Int,
    val isAudioAac: Boolean,
    val maxInputSize: Int,
  )

  private fun discoverTracksAcrossSegments(
    segFiles: Array<File?>,
    control: TaskControl,
  ): DiscoveredTracks {
    var videoFormat: MediaFormat? = null
    var videoFile: File? = null
    var videoSrcTrackIndex = -1
    var audioFormat: MediaFormat? = null
    var audioSampleRate = AacAdts.DEFAULT_SAMPLE_RATE
    var isAudioAac = false
    var maxInputSize = 1024 * 1024

    for (sf in segFiles) {
      checkNotCancelled(control)
      if (sf == null || !sf.isFile || sf.length() <= 0L) continue
      val extractor = MediaExtractor()
      try {
        extractor.setDataSource(sf.absolutePath)
        for (i in 0 until extractor.trackCount) {
          val format = extractor.getTrackFormat(i)
          val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
          if (videoFormat == null && mime.startsWith("video/")) {
            videoFormat = format
            videoFile = sf
            videoSrcTrackIndex = i
            if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
              maxInputSize = maxOf(maxInputSize, format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE))
            }
          } else if (audioFormat == null && mime.startsWith("audio/")) {
            audioFormat = format
            isAudioAac = mime == MediaFormat.MIMETYPE_AUDIO_AAC
            audioSampleRate = if (format.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
              format.getInteger(MediaFormat.KEY_SAMPLE_RATE).takeIf { it > 0 } ?: AacAdts.DEFAULT_SAMPLE_RATE
            } else {
              AacAdts.DEFAULT_SAMPLE_RATE
            }
            if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
              maxInputSize = maxOf(maxInputSize, format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE))
            }
          }
        }
      } catch (e: Throwable) {
        Log.w(TAG, "Track discovery failed on ${sf.name}: ${e.message}")
      } finally {
        try { extractor.release() } catch (_: Throwable) {}
      }
      if (videoFormat != null && audioFormat != null) break
    }
    return DiscoveredTracks(
      videoFormat = videoFormat,
      videoFile = videoFile,
      videoSrcTrackIndex = videoSrcTrackIndex,
      audioFormat = audioFormat,
      audioSampleRate = audioSampleRate,
      isAudioAac = isAudioAac,
      maxInputSize = maxInputSize,
    )
  }

  private fun remuxSegmentedTsToMp4(
    segments: List<HlsPlaylist.SegmentSpec>,
    segFiles: Array<File?>,
    outputMp4: File,
    hintDurationSec: Double,
    control: TaskControl,
    onProgress: (Double) -> Unit,
  ): Long {
    val droppedLeadUs = try {
      remuxSegmentedWithMedia3(segments, segFiles, outputMp4, hintDurationSec, control, onProgress)
    } catch (media3Err: Throwable) {
      if (control.cancelled.get() || control.paused.get()) throw media3Err
      Log.w(TAG, "Media3 segmented Mp4Muxer failed, falling back to legacy MediaMuxer: ${media3Err.message}")
      if (outputMp4.exists()) outputMp4.delete()
      remuxSegmentedWithLegacyMediaMuxer(segments, segFiles, outputMp4, hintDurationSec, control, onProgress)
    }
    val sampleRate = probeAudioSampleRate(outputMp4)
    if (sampleRate > 0) {
      Mp4AudioTimescale.normalize(outputMp4, sampleRate)
    }
    return droppedLeadUs
  }

  @OptIn(UnstableApi::class)
  private fun remuxSegmentedWithMedia3(
    segments: List<HlsPlaylist.SegmentSpec>,
    segFiles: Array<File?>,
    outputMp4: File,
    hintDurationSec: Double,
    control: TaskControl,
    onProgress: (Double) -> Unit,
  ): Long {
    val tracks = discoverTracksAcrossSegments(segFiles, control)
    if (tracks.videoFormat == null && tracks.audioFormat == null) {
      throw IllegalStateException("未在录播分片中检测到音视频轨道")
    }

    var outStream: FileOutputStream? = null
    var muxer: Mp4Muxer? = null
    try {
      outStream = FileOutputStream(outputMp4)
      val activeMuxer = Mp4Muxer.Builder(outStream)
        .setSampleCopyingEnabled(true)
        .setAttemptStreamableOutputEnabled(true)
        .build()
      muxer = activeMuxer

      val muxVideoTrack = tracks.videoFormat?.let { rawVideo ->
        val srcFile = tracks.videoFile ?: return@let null
        try {
          val prepared = prepareAvcFormatForMedia3(rawVideo, srcFile, tracks.videoSrcTrackIndex)
          activeMuxer.addTrack(MediaFormatUtil.createFormatFromMediaFormat(prepared))
        } catch (e: Throwable) {
          Log.w(TAG, "Skip segmented video track: ${e.message}")
          null
        }
      }
      val muxAudioTrack = tracks.audioFormat?.let { rawAudio ->
        try {
          activeMuxer.addTrack(MediaFormatUtil.createFormatFromMediaFormat(rawAudio))
        } catch (e: Throwable) {
          Log.w(TAG, "Skip segmented audio track: ${e.message}")
          null
        }
      }
      if (muxVideoTrack == null && muxAudioTrack == null) {
        throw IllegalStateException("没有可封装为 MP4 的音视频轨道")
      }

      val codecInfo = MediaCodec.BufferInfo()
      val trackLastWrittenPts = HashMap<Int, Long>()
      val droppedLeadUs = remuxSegmentsCore(
        segments = segments,
        segFiles = segFiles,
        muxVideoTrack = muxVideoTrack,
        muxAudioTrack = muxAudioTrack,
        audioSampleRate = tracks.audioSampleRate,
        isAudioAac = tracks.isAudioAac,
        initialBufferSize = tracks.maxInputSize,
        requiresDirectBuffer = false,
        hintDurationSec = hintDurationSec,
        control = control,
        onProgress = onProgress,
        writeSample = { muxTrack, sampleBytes, sampleLen, ptsUs, codecFlags, _ ->
          codecInfo.set(0, sampleLen, ptsUs, codecFlags)
          val m3Info: Media3BufferInfo = MuxerUtil.getMuxerBufferInfoFromMediaCodecBufferInfo(codecInfo)
          sampleBytes.position(0)
          sampleBytes.limit(sampleLen)
          try {
            activeMuxer.writeSampleData(muxTrack, sampleBytes, m3Info)
            val prev = trackLastWrittenPts[muxTrack] ?: -1L
            if (ptsUs > prev) trackLastWrittenPts[muxTrack] = ptsUs
            ptsUs
          } catch (writeEx: Throwable) {
            val prev = trackLastWrittenPts[muxTrack] ?: ptsUs
            val bumpedPts = maxOf(prev + 1L, ptsUs + 1L)
            codecInfo.presentationTimeUs = bumpedPts
            val retryInfo: Media3BufferInfo = MuxerUtil.getMuxerBufferInfoFromMediaCodecBufferInfo(codecInfo)
            try {
              sampleBytes.position(0)
              sampleBytes.limit(sampleLen)
              activeMuxer.writeSampleData(muxTrack, sampleBytes, retryInfo)
              trackLastWrittenPts[muxTrack] = bumpedPts
              bumpedPts
            } catch (_: Throwable) {
              Log.w(TAG, "Drop malformed Media3 segmented sample on track $muxTrack: ${writeEx.message}")
              -1L
            }
          }
        },
      )

      activeMuxer.close()
      muxer = null
      outStream.close()
      outStream = null
      return droppedLeadUs
    } finally {
      try { muxer?.close() } catch (_: Throwable) {}
      try { outStream?.close() } catch (_: Throwable) {}
    }
  }

  private fun remuxSegmentedWithLegacyMediaMuxer(
    segments: List<HlsPlaylist.SegmentSpec>,
    segFiles: Array<File?>,
    outputMp4: File,
    hintDurationSec: Double,
    control: TaskControl,
    onProgress: (Double) -> Unit,
  ): Long {
    val tracks = discoverTracksAcrossSegments(segFiles, control)
    if (tracks.videoFormat == null && tracks.audioFormat == null) {
      throw IllegalStateException("未在录播分片中检测到音视频轨道")
    }

    var muxer: MediaMuxer? = null
    var muxerStarted = false
    try {
      val activeMuxer = MediaMuxer(outputMp4.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      muxer = activeMuxer

      val muxVideoTrack = tracks.videoFormat?.let {
        try {
          activeMuxer.addTrack(it)
        } catch (e: Throwable) {
          Log.w(TAG, "Skip legacy segmented video track: ${e.message}")
          null
        }
      }
      val muxAudioTrack = tracks.audioFormat?.let {
        try {
          activeMuxer.addTrack(it)
        } catch (e: Throwable) {
          Log.w(TAG, "Skip legacy segmented audio track: ${e.message}")
          null
        }
      }
      if (muxVideoTrack == null && muxAudioTrack == null) {
        throw IllegalStateException("没有可封装为 MP4 的音视频轨道")
      }

      activeMuxer.start()
      muxerStarted = true

      val info = MediaCodec.BufferInfo()
      val trackLastWrittenPts = HashMap<Int, Long>()
      return remuxSegmentsCore(
        segments = segments,
        segFiles = segFiles,
        muxVideoTrack = muxVideoTrack,
        muxAudioTrack = muxAudioTrack,
        audioSampleRate = tracks.audioSampleRate,
        isAudioAac = tracks.isAudioAac,
        initialBufferSize = tracks.maxInputSize,
        requiresDirectBuffer = true,
        hintDurationSec = hintDurationSec,
        control = control,
        onProgress = onProgress,
        writeSample = { muxTrack, sampleBytes, sampleLen, ptsUs, codecFlags, _ ->
          info.set(0, sampleLen, ptsUs, codecFlags)
          sampleBytes.position(0)
          sampleBytes.limit(sampleLen)
          try {
            activeMuxer.writeSampleData(muxTrack, sampleBytes, info)
            val prev = trackLastWrittenPts[muxTrack] ?: -1L
            if (ptsUs > prev) trackLastWrittenPts[muxTrack] = ptsUs
            ptsUs
          } catch (writeEx: Throwable) {
            val prev = trackLastWrittenPts[muxTrack] ?: ptsUs
            val bumpedPts = maxOf(prev + 1L, ptsUs + 1L)
            info.presentationTimeUs = bumpedPts
            try {
              sampleBytes.position(0)
              sampleBytes.limit(sampleLen)
              activeMuxer.writeSampleData(muxTrack, sampleBytes, info)
              trackLastWrittenPts[muxTrack] = bumpedPts
              bumpedPts
            } catch (_: Throwable) {
              Log.w(TAG, "Drop malformed segmented sample on track $muxTrack: ${writeEx.message}")
              -1L
            }
          }
        },
      )
    } finally {
      try { if (muxerStarted) muxer?.stop() } catch (_: Throwable) {}
      try { muxer?.release() } catch (_: Throwable) {}
    }
  }

  /**
   * Remuxes individual MPEG-TS segments onto one unified presentation timeline.
   * Handles both `#EXT-X-DISCONTINUITY` PTS resets and video-only (missing-audio) segments by
   * advancing the shared timeline offset by the segment's observed media span (or declared
   * `#EXTINF` duration when empty) so subsequent audio never drifts early.
   */
  private fun remuxSegmentsCore(
    segments: List<HlsPlaylist.SegmentSpec>,
    segFiles: Array<File?>,
    muxVideoTrack: Int?,
    muxAudioTrack: Int?,
    audioSampleRate: Int,
    isAudioAac: Boolean,
    initialBufferSize: Int,
    requiresDirectBuffer: Boolean,
    hintDurationSec: Double,
    control: TaskControl,
    onProgress: (Double) -> Unit,
    writeSample: (
      muxTrack: Int,
      sampleBytes: ByteBuffer,
      sampleLen: Int,
      ptsUs: Long,
      codecFlags: Int,
      isVideo: Boolean,
    ) -> Long,
  ): Long {
    val maxDurationUs = if (hintDurationSec > 0.0) (hintDurationSec * 1_000_000.0).toLong() else 0L
    var buffer = ByteBuffer.allocateDirect(initialBufferSize.coerceAtLeast(1024 * 1024))
    var timelineOffsetUs = 0L
    var clockAnchorShiftUs: Long? = null
    var prevSegMaxRawPtsUs = -1L
    var lastAudioOutPtsUs = -1L
    var lastAudioSourcePtsUs = -1L
    var seenVideoKeyframe = (muxVideoTrack == null)
    var preKeyDroppedSpanUs = 0L
    var droppedLeadUs = 0L
    var totalSamples = 0L

    for (segIndex in segments.indices) {
      checkNotCancelled(control)
      val seg = segments[segIndex]
      val sf = segFiles.getOrNull(segIndex)
      if (sf == null || !sf.isFile || sf.length() <= 0L) {
        timelineOffsetUs = HlsPlaylist.nextDiscontinuityOffsetUs(timelineOffsetUs, 0L, seg.durationSec, 0L)
        clockAnchorShiftUs = null
        prevSegMaxRawPtsUs = -1L
        continue
      }

      val extractor = MediaExtractor()
      try {
        extractor.setDataSource(sf.absolutePath)
        var localVideoTrack = -1
        var localAudioTrack = -1
        for (i in 0 until extractor.trackCount) {
          val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME) ?: continue
          if (localVideoTrack < 0 && muxVideoTrack != null && mime.startsWith("video/")) {
            localVideoTrack = i
            extractor.selectTrack(i)
          } else if (localAudioTrack < 0 && muxAudioTrack != null && mime.startsWith("audio/")) {
            localAudioTrack = i
            extractor.selectTrack(i)
          }
        }
        if (localVideoTrack < 0 && localAudioTrack < 0) {
          timelineOffsetUs = HlsPlaylist.nextDiscontinuityOffsetUs(timelineOffsetUs, 0L, seg.durationSec, 0L)
          clockAnchorShiftUs = null
          prevSegMaxRawPtsUs = -1L
          continue
        }

        val segHasVideo = localVideoTrack >= 0
        val firstSampleTime = extractor.sampleTime
        val continuous = segIndex > 0 &&
          !seg.discontinuityBefore &&
          clockAnchorShiftUs != null &&
          HlsPlaylist.isContinuousClockTransition(firstSampleTime, prevSegMaxRawPtsUs)

        var activeShiftUs: Long? = if (continuous) clockAnchorShiftUs else null
        var segMinRawPtsUs = Long.MAX_VALUE
        var segMaxRawPtsUs = -1L
        var segMaxVideoOutPtsUs = -1L
        var segMaxOutPtsUs = -1L
        var segVideoCount = 0L
        var segAudioCount = 0L
        var segMinPreKeyVideoPtsUs = Long.MAX_VALUE
        val lastRawPtsByTrack = HashMap<Int, Long>(2)
        val preKeyAudioQueue = ArrayList<BufferedSample>(32)

        fun emitSingle(
          isVideo: Boolean,
          muxTrack: Int,
          sampleBytes: ByteBuffer,
          sampleLen: Int,
          rawPts: Long,
          codecFlags: Int,
        ) {
          val shift = activeShiftUs ?: (timelineOffsetUs - rawPts).also { activeShiftUs = it }
          var outPts = (rawPts + shift).coerceAtLeast(timelineOffsetUs)
          if (!isVideo) {
            val sourceOutPts = outPts
            outPts = AudioPtsTimeline.nextPtsUs(
              previousOutputPtsUs = lastAudioOutPtsUs,
              previousSourcePtsUs = lastAudioSourcePtsUs,
              sourcePtsUs = sourceOutPts,
              sampleRate = audioSampleRate,
            )
            val writtenPts = writeSample(muxTrack, sampleBytes, sampleLen, outPts, codecFlags, false)
            if (writtenPts >= 0L) {
              lastAudioOutPtsUs = writtenPts
              lastAudioSourcePtsUs = sourceOutPts
              if (writtenPts > segMaxOutPtsUs) segMaxOutPtsUs = writtenPts
              segAudioCount++
              totalSamples++
            }
          } else {
            val writtenPts = writeSample(muxTrack, sampleBytes, sampleLen, outPts, codecFlags, true)
            if (writtenPts >= 0L) {
              if (writtenPts > segMaxVideoOutPtsUs) segMaxVideoOutPtsUs = writtenPts
              if (writtenPts > segMaxOutPtsUs) segMaxOutPtsUs = writtenPts
              segVideoCount++
              totalSamples++
            }
          }
        }

        fun emitPrepared(
          isVideo: Boolean,
          muxTrack: Int,
          sampleBytes: ByteBuffer,
          sampleLen: Int,
          rawPts: Long,
          codecFlags: Int,
        ) {
          if (!isVideo && isAudioAac && sampleLen > 0) {
            val data = ByteArray(sampleLen)
            sampleBytes.position(0)
            sampleBytes.limit(sampleLen)
            sampleBytes.get(data, 0, sampleLen)
            val parsed = AacAdts.split(data)
            if (parsed != null && parsed.frames.isNotEmpty()) {
              parsed.frames.forEachIndexed { frameIndex, frame ->
                val framePts = AacAdts.framePtsUs(rawPts, frameIndex, audioSampleRate)
                val frameBuf = if (requiresDirectBuffer) {
                  ByteBuffer.allocateDirect(frame.payload.size).apply {
                    put(frame.payload)
                    flip()
                  }
                } else {
                  ByteBuffer.wrap(frame.payload)
                }
                emitSingle(false, muxTrack, frameBuf, frame.payload.size, framePts, codecFlags)
              }
              return
            }
          }
          emitSingle(isVideo, muxTrack, sampleBytes, sampleLen, rawPts, codecFlags)
        }

        while (true) {
          val sampleTrack = extractor.sampleTrackIndex
          if (sampleTrack < 0) break

          var sampleSize: Int
          try {
            buffer.clear()
            sampleSize = extractor.readSampleData(buffer, 0)
          } catch (capEx: IllegalArgumentException) {
            if (buffer.capacity() < 8 * 1024 * 1024) {
              buffer = ByteBuffer.allocateDirect((buffer.capacity() * 2).coerceAtMost(8 * 1024 * 1024))
              buffer.clear()
              sampleSize = extractor.readSampleData(buffer, 0)
            } else {
              throw capEx
            }
          }
          if (sampleSize < 0) break

          val isVideo = sampleTrack == localVideoTrack
          val muxTrack = if (isVideo) muxVideoTrack else if (sampleTrack == localAudioTrack) muxAudioTrack else null
          if (muxTrack != null && sampleSize > 0) {
            val st = extractor.sampleTime
            val rawPts = if (st >= 0L) {
              st
            } else {
              val prev = lastRawPtsByTrack[sampleTrack]
              if (prev != null) prev + (if (isVideo) 33_333L else 21_333L) else -1L
            }
            if (rawPts >= 0L) {
              lastRawPtsByTrack[sampleTrack] = rawPts
              if (rawPts < segMinRawPtsUs) segMinRawPtsUs = rawPts
              if (rawPts > segMaxRawPtsUs) segMaxRawPtsUs = rawPts

              val sampleFlags = extractor.sampleFlags
              val codecFlags =
                if ((sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0

              if (!seenVideoKeyframe && segHasVideo) {
                if (isVideo) {
                  if (rawPts < segMinPreKeyVideoPtsUs) segMinPreKeyVideoPtsUs = rawPts
                  if ((sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
                    seenVideoKeyframe = true
                    val keptAudio = preKeyAudioQueue.filter { it.rawPtsUs >= rawPts - 60_000L }
                    val minAudioPts = keptAudio.minOfOrNull { it.rawPtsUs } ?: rawPts
                    val keptStartUs = minOf(rawPts, minAudioPts)
                    val segLeadDropped = if (segMinPreKeyVideoPtsUs != Long.MAX_VALUE) {
                      (keptStartUs - segMinPreKeyVideoPtsUs).coerceAtLeast(0L)
                    } else {
                      0L
                    }
                    droppedLeadUs = preKeyDroppedSpanUs + segLeadDropped
                    if (activeShiftUs == null) {
                      activeShiftUs = timelineOffsetUs - keptStartUs
                    }
                    for (queued in keptAudio) {
                      val qBuf = if (requiresDirectBuffer) {
                        ByteBuffer.allocateDirect(queued.bytes.size).apply {
                          put(queued.bytes)
                          flip()
                        }
                      } else {
                        ByteBuffer.wrap(queued.bytes)
                      }
                      emitPrepared(false, muxAudioTrack!!, qBuf, queued.bytes.size, queued.rawPtsUs, queued.codecFlags)
                    }
                    preKeyAudioQueue.clear()
                    emitPrepared(true, muxTrack, buffer, sampleSize, rawPts, codecFlags)
                  }
                } else {
                  val arr = ByteArray(sampleSize)
                  buffer.position(0)
                  buffer.get(arr, 0, sampleSize)
                  preKeyAudioQueue.add(BufferedSample(sampleTrack, arr, rawPts, codecFlags))
                  if (preKeyAudioQueue.size > 160) {
                    preKeyAudioQueue.removeAt(0)
                  }
                }
              } else {
                emitPrepared(isVideo, muxTrack, buffer, sampleSize, rawPts, codecFlags)
              }
            }
          }
          extractor.advance()
        }

        // Flush any buffered audio if this segment ended without a video keyframe.
        if (!seenVideoKeyframe && preKeyAudioQueue.isNotEmpty() && muxAudioTrack != null) {
          for (queued in preKeyAudioQueue) {
            val qBuf = if (requiresDirectBuffer) {
              ByteBuffer.allocateDirect(queued.bytes.size).apply {
                put(queued.bytes)
                flip()
              }
            } else {
              ByteBuffer.wrap(queued.bytes)
            }
            emitPrepared(false, muxAudioTrack, qBuf, queued.bytes.size, queued.rawPtsUs, queued.codecFlags)
          }
          preKeyAudioQueue.clear()
        }

        val segStepUs = when {
          segVideoCount > 0L -> 33_333L
          segAudioCount > 0L -> AudioPtsTimeline.frameStepUs(audioSampleRate)
          else -> 0L
        }
        val observedSpanUs = if (segMinRawPtsUs != Long.MAX_VALUE && segMaxRawPtsUs >= segMinRawPtsUs) {
          segMaxRawPtsUs - segMinRawPtsUs
        } else {
          0L
        }
        if (!seenVideoKeyframe && segHasVideo) {
          preKeyDroppedSpanUs += if (observedSpanUs > 0L) {
            observedSpanUs
          } else if (seg.durationSec.isFinite() && seg.durationSec > 0.0) {
            (seg.durationSec * 1_000_000.0).toLong()
          } else {
            0L
          }
        }

        val segAnchorOutPtsUs = if (segVideoCount > 0L && segMaxVideoOutPtsUs >= 0L) {
          segMaxVideoOutPtsUs
        } else {
          segMaxOutPtsUs
        }
        if (segAnchorOutPtsUs >= 0L) {
          timelineOffsetUs = segAnchorOutPtsUs + segStepUs
          clockAnchorShiftUs = activeShiftUs
          prevSegMaxRawPtsUs = segMaxRawPtsUs
        } else {
          timelineOffsetUs = HlsPlaylist.nextDiscontinuityOffsetUs(
            currentOffsetUs = timelineOffsetUs,
            observedSpanUs = observedSpanUs,
            declaredDurationSec = seg.durationSec,
            frameStepUs = segStepUs,
          )
          clockAnchorShiftUs = null
          prevSegMaxRawPtsUs = -1L
        }
      } finally {
        try { extractor.release() } catch (_: Throwable) {}
      }

      if (maxDurationUs > 0L) {
        onProgress((timelineOffsetUs.toDouble() / maxDurationUs.toDouble()).coerceIn(0.0, 1.0))
      } else {
        onProgress(((segIndex + 1).toDouble() / segments.size.toDouble()).coerceIn(0.0, 1.0))
      }
    }

    if (totalSamples == 0L) {
      throw IllegalStateException("未写入任何音视频帧")
    }
    return droppedLeadUs
  }

  private fun remuxToMp4(
    inputFile: File,
    outputMp4: File,
    hintDurationSec: Double,
    control: TaskControl,
    onProgress: (Double) -> Unit,
  ): Long {
    val droppedLeadUs = try {
      remuxWithMedia3(inputFile, outputMp4, hintDurationSec, control, onProgress)
    } catch (media3Err: Throwable) {
      if (control.cancelled.get() || control.paused.get()) throw media3Err
      Log.w(TAG, "Media3 Mp4Muxer remux failed, falling back to legacy MediaMuxer: ${media3Err.message}")
      if (outputMp4.exists()) outputMp4.delete()
      remuxWithLegacyMediaMuxer(inputFile, outputMp4, hintDurationSec, control, onProgress)
    }
    // Media3/MediaMuxer both hard-code a 48 kHz audio media timescale. Rewrite the audio stts
    // in the real sample-rate timescale so 44.1 kHz AAC frames stay 1024 samples instead of
    // accumulating a rounded 1115/48 kHz tick per frame (A/V drift on long replays).
    val sampleRate = probeAudioSampleRate(outputMp4)
    if (sampleRate > 0) {
      Mp4AudioTimescale.normalize(outputMp4, sampleRate)
    }
    return droppedLeadUs
  }

  private fun probeAudioSampleRate(file: File): Int {
    val extractor = MediaExtractor()
    return try {
      extractor.setDataSource(file.absolutePath)
      for (i in 0 until extractor.trackCount) {
        val format = extractor.getTrackFormat(i)
        val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
        if (mime.startsWith("audio/") && format.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
          return format.getInteger(MediaFormat.KEY_SAMPLE_RATE).takeIf { it > 0 } ?: 0
        }
      }
      0
    } catch (_: Throwable) {
      0
    } finally {
      try {
        extractor.release()
      } catch (_: Throwable) {
      }
    }
  }

  @OptIn(UnstableApi::class)
  private fun remuxWithMedia3(
    inputFile: File,
    outputMp4: File,
    hintDurationSec: Double,
    control: TaskControl,
    onProgress: (Double) -> Unit,
  ): Long {
    val extractor = MediaExtractor()
    var outStream: FileOutputStream? = null
    var muxer: Mp4Muxer? = null
    try {
      extractor.setDataSource(inputFile.absolutePath)
      val trackCount = extractor.trackCount
      if (trackCount <= 0) throw IllegalStateException("未在录播流中检测到音视频轨道")

      outStream = FileOutputStream(outputMp4)
      muxer = Mp4Muxer.Builder(outStream)
        .setSampleCopyingEnabled(true)
        .setAttemptStreamableOutputEnabled(true)
        .build()

      val trackMap = HashMap<Int, Int>()
      val isVideoSrc = HashMap<Int, Boolean>()
      val isAacSrc = HashMap<Int, Boolean>()
      val audioSampleRates = HashMap<Int, Int>()
      var maxDurationUs = if (hintDurationSec > 0) (hintDurationSec * 1_000_000.0).toLong() else 0L
      var bufferSize = 1024 * 1024

      for (i in 0 until trackCount) {
        val rawFormat = extractor.getTrackFormat(i)
        val mime = rawFormat.getString(MediaFormat.KEY_MIME) ?: ""
        if (!mime.startsWith("video/") && !mime.startsWith("audio/")) continue
        try {
          val prepared = prepareAvcFormatForMedia3(rawFormat, inputFile, i)
          val media3Format: Format = MediaFormatUtil.createFormatFromMediaFormat(prepared)
          val dstIndex = muxer.addTrack(media3Format)
          trackMap[i] = dstIndex
          isVideoSrc[i] = mime.startsWith("video/")
          isAacSrc[i] = mime == MediaFormat.MIMETYPE_AUDIO_AAC
          if (mime.startsWith("audio/")) {
            audioSampleRates[i] = if (rawFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
              rawFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE).takeIf { it > 0 } ?: AacAdts.DEFAULT_SAMPLE_RATE
            } else {
              AacAdts.DEFAULT_SAMPLE_RATE
            }
          }
          extractor.selectTrack(i)
          if (rawFormat.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
            val reqSize = rawFormat.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE)
            if (reqSize > bufferSize) bufferSize = reqSize
          }
          if (rawFormat.containsKey(MediaFormat.KEY_DURATION)) {
            val d = rawFormat.getLong(MediaFormat.KEY_DURATION)
            if (d > maxDurationUs) maxDurationUs = d
          }
        } catch (trackEx: Throwable) {
          Log.w(TAG, "Skip track $i ($mime): ${trackEx.message}")
        }
      }

      if (trackMap.isEmpty()) throw IllegalStateException("没有可封装为 MP4 的音视频轨道")

      val hasVideoTrack = trackMap.keys.any { isVideoSrc[it] == true }
      var buffer = ByteBuffer.allocateDirect(bufferSize.coerceAtLeast(1024 * 1024))
      val codecInfo = MediaCodec.BufferInfo()
      val ptsOffsetUs = HashMap<Int, Long>()
      val trackMaxPtsUs = HashMap<Int, Long>()
      val trackEpoch = HashMap<Int, Int>()
      val epochAnchorRawUs = HashMap<Int, Long>()
      val epochShiftUs = HashMap<Int, Long>()
      val lastRawPtsUs = HashMap<Int, Long>()
      val lastAudioOutPtsUs = HashMap<Int, Long>()
      val lastAudioSourcePtsUs = HashMap<Int, Long>()
      val preKeyAudioQueue = ArrayList<BufferedSample>(32)

      var seenVideoKeyframe = !hasVideoTrack
      var minPreKeyVideoPtsUs = Long.MAX_VALUE
      var droppedLeadUs = 0L
      var basePtsUs: Long? = null
      var globalMaxPtsUs = 0L
      var sampleCount = 0L
      var iterCount = 0L

      fun writeSingleSample(
        srcTrack: Int,
        muxTrack: Int,
        sampleBytes: ByteBuffer,
        sampleLen: Int,
        rawPts: Long,
        codecFlags: Int,
      ) {
        val isVideo = isVideoSrc[srcTrack] == true
        val stepUs = if (isVideo) 33_333L else 21_333L
        val curOffset = ptsOffsetUs[muxTrack] ?: 0L
        val prevTrackMax = trackMaxPtsUs[muxTrack] ?: -1L

        val activeOffset = if (prevTrackMax >= 0L && rawPts + curOffset < prevTrackMax - 2_000_000L) {
          val nextEpoch = (trackEpoch[muxTrack] ?: 0) + 1
          trackEpoch[muxTrack] = nextEpoch
          val existingShift = epochShiftUs[nextEpoch]
          val anchorRaw = epochAnchorRawUs[nextEpoch]
          val computed = if (
            existingShift != null &&
            anchorRaw != null &&
            kotlin.math.abs(rawPts - anchorRaw) < 5_000_000L
          ) {
            existingShift
          } else {
            val nextBase = maxOf(globalMaxPtsUs, prevTrackMax) + stepUs
            val shift = nextBase - rawPts
            epochAnchorRawUs[nextEpoch] = rawPts
            epochShiftUs[nextEpoch] = shift
            shift
          }
          ptsOffsetUs[muxTrack] = computed
          computed
        } else {
          curOffset
        }

        val continuousPts = (rawPts + activeOffset).coerceAtLeast(0L)
        if (continuousPts > prevTrackMax) trackMaxPtsUs[muxTrack] = continuousPts
        if (continuousPts > globalMaxPtsUs) globalMaxPtsUs = continuousPts

        val origin = basePtsUs ?: continuousPts.also { basePtsUs = it }
        var relPts = (continuousPts - origin).coerceAtLeast(0L)
        if (!isVideo) {
          // AAC frames are 1024 samples each: advance by a fixed sample-rate-derived step
          // instead of adding 1 ms on every timestamp-rounding collision (which accumulated
          // into ~0.57 s of A/V drift over a 30-minute recording). The first frame keeps its
          // source PTS so audio and video share the same base PTS.
          val audioSampleRate = audioSampleRates[srcTrack] ?: AacAdts.DEFAULT_SAMPLE_RATE
          val sourceRelPts = relPts
          relPts = AudioPtsTimeline.nextPtsUs(
            previousOutputPtsUs = lastAudioOutPtsUs[muxTrack] ?: -1L,
            previousSourcePtsUs = lastAudioSourcePtsUs[muxTrack] ?: -1L,
            sourcePtsUs = sourceRelPts,
            sampleRate = audioSampleRate,
          )
          lastAudioOutPtsUs[muxTrack] = relPts
          lastAudioSourcePtsUs[muxTrack] = sourceRelPts
        }

        codecInfo.set(0, sampleLen, relPts, codecFlags)
        val m3Info: Media3BufferInfo = MuxerUtil.getMuxerBufferInfoFromMediaCodecBufferInfo(codecInfo)
        sampleBytes.position(0)
        sampleBytes.limit(sampleLen)
        muxer!!.writeSampleData(muxTrack, sampleBytes, m3Info)
        sampleCount++
      }

      /**
       * Splits ADTS AAC samples into one raw AAC access unit per MP4 sample. MediaExtractor can
       * return a single TS audio sample containing many ADTS frames; writing it as one MP4 sample
       * makes ExoPlayer see a timestamp jump after the first frame (stuck at 0:00).
       */
      fun writePreparedSample(
        srcTrack: Int,
        muxTrack: Int,
        sampleBytes: ByteBuffer,
        sampleLen: Int,
        rawPts: Long,
        codecFlags: Int,
      ) {
        if (isAacSrc[srcTrack] == true && sampleLen > 0) {
          val data = ByteArray(sampleLen)
          sampleBytes.position(0)
          sampleBytes.limit(sampleLen)
          sampleBytes.get(data, 0, sampleLen)
          val parsed = AacAdts.split(data)
          if (parsed != null) {
            val sampleRate = audioSampleRates[srcTrack]?.takeIf { it > 0 } ?: AacAdts.DEFAULT_SAMPLE_RATE
            parsed.frames.forEachIndexed { frameIndex, frame ->
              val framePts = AacAdts.framePtsUs(rawPts, frameIndex, sampleRate)
              writeSingleSample(
                srcTrack,
                muxTrack,
                ByteBuffer.wrap(frame.payload),
                frame.payload.size,
                framePts,
                codecFlags,
              )
            }
            return
          }
        }
        writeSingleSample(srcTrack, muxTrack, sampleBytes, sampleLen, rawPts, codecFlags)
      }

      while (true) {
        if ((iterCount and 0xFFL) == 0L) {
          checkNotCancelled(control)
          if (maxDurationUs > 0 && basePtsUs != null) {
            val relCur = (globalMaxPtsUs - (basePtsUs ?: 0L)).coerceAtLeast(0L)
            onProgress((relCur.toDouble() / maxDurationUs.toDouble()).coerceIn(0.0, 1.0))
          }
        }
        iterCount++

        val sampleTrack = extractor.sampleTrackIndex
        if (sampleTrack < 0) break

        var sampleSize: Int
        try {
          buffer.clear()
          sampleSize = extractor.readSampleData(buffer, 0)
        } catch (capEx: IllegalArgumentException) {
          if (buffer.capacity() < 8 * 1024 * 1024) {
            buffer = ByteBuffer.allocateDirect((buffer.capacity() * 2).coerceAtMost(8 * 1024 * 1024))
            buffer.clear()
            sampleSize = extractor.readSampleData(buffer, 0)
          } else {
            throw capEx
          }
        }
        if (sampleSize < 0) break

        val muxTrack = trackMap[sampleTrack]
        if (muxTrack != null && sampleSize > 0) {
          val isVideo = isVideoSrc[sampleTrack] == true
          val sampleTime = extractor.sampleTime
          val rawPts = if (sampleTime >= 0L) {
            sampleTime
          } else {
            val prev = lastRawPtsUs[sampleTrack]
            if (prev != null) prev + (if (isVideo) 33_333L else 21_333L) else -1L
          }
          if (rawPts >= 0L) {
            lastRawPtsUs[sampleTrack] = rawPts
            val sampleFlags = extractor.sampleFlags
            val codecFlags =
              if ((sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0

            if (!seenVideoKeyframe) {
              if (isVideo) {
                if (rawPts < minPreKeyVideoPtsUs) minPreKeyVideoPtsUs = rawPts
                if ((sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
                  seenVideoKeyframe = true
                  val keptAudio = preKeyAudioQueue.filter { it.rawPtsUs >= rawPts - 60_000L }
                  val minAudioPts = keptAudio.minOfOrNull { it.rawPtsUs } ?: rawPts
                  val keptStartUs = minOf(rawPts, minAudioPts)
                  basePtsUs = keptStartUs
                  if (minPreKeyVideoPtsUs != Long.MAX_VALUE) {
                    droppedLeadUs = (keptStartUs - minPreKeyVideoPtsUs).coerceAtLeast(0L)
                  }
                  for (queued in keptAudio) {
                    val qMux = trackMap[queued.trackIndex] ?: continue
                    val qBuf = ByteBuffer.wrap(queued.bytes)
                    writePreparedSample(
                      queued.trackIndex,
                      qMux,
                      qBuf,
                      queued.bytes.size,
                      queued.rawPtsUs,
                      queued.codecFlags,
                    )
                  }
                  preKeyAudioQueue.clear()
                  writePreparedSample(sampleTrack, muxTrack, buffer, sampleSize, rawPts, codecFlags)
                }
              } else {
                val arr = ByteArray(sampleSize)
                buffer.position(0)
                buffer.get(arr, 0, sampleSize)
                preKeyAudioQueue.add(BufferedSample(sampleTrack, arr, rawPts, codecFlags))
                if (preKeyAudioQueue.size > 160) {
                  preKeyAudioQueue.removeAt(0)
                }
              }
            } else {
              writePreparedSample(sampleTrack, muxTrack, buffer, sampleSize, rawPts, codecFlags)
            }
          }
        }
        extractor.advance()
      }

      if (sampleCount == 0L) throw IllegalStateException("未写入任何音视频帧")
      muxer?.close()
      muxer = null
      outStream?.close()
      outStream = null
      return droppedLeadUs
    } finally {
      try { muxer?.close() } catch (_: Throwable) {}
      try { outStream?.close() } catch (_: Throwable) {}
      try { extractor.release() } catch (_: Throwable) {}
    }
  }

  private fun remuxWithLegacyMediaMuxer(
    inputFile: File,
    outputMp4: File,
    hintDurationSec: Double,
    control: TaskControl,
    onProgress: (Double) -> Unit,
  ): Long {
    val extractor = MediaExtractor()
    var muxer: MediaMuxer? = null
    var muxerStarted = false
    try {
      extractor.setDataSource(inputFile.absolutePath)
      val trackCount = extractor.trackCount
      if (trackCount <= 0) throw IllegalStateException("未在录播流中检测到音视频轨道")

      val newMuxer = MediaMuxer(outputMp4.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      muxer = newMuxer
      val activeMuxer: MediaMuxer = newMuxer
      val trackMap = HashMap<Int, Int>()
      val isVideoSrc = HashMap<Int, Boolean>()
      val isAacSrc = HashMap<Int, Boolean>()
      val audioSampleRates = HashMap<Int, Int>()
      var maxDurationUs = if (hintDurationSec > 0) (hintDurationSec * 1_000_000.0).toLong() else 0L
      var bufferSize = 1024 * 1024

      for (i in 0 until trackCount) {
        val format = extractor.getTrackFormat(i)
        val mime = format.getString(MediaFormat.KEY_MIME) ?: ""
        if (!mime.startsWith("video/") && !mime.startsWith("audio/")) continue
        try {
          val dstIndex = activeMuxer.addTrack(format)
          trackMap[i] = dstIndex
          isVideoSrc[i] = mime.startsWith("video/")
          isAacSrc[i] = mime == MediaFormat.MIMETYPE_AUDIO_AAC
          if (mime.startsWith("audio/")) {
            audioSampleRates[i] = if (format.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
              format.getInteger(MediaFormat.KEY_SAMPLE_RATE).takeIf { it > 0 } ?: AacAdts.DEFAULT_SAMPLE_RATE
            } else {
              AacAdts.DEFAULT_SAMPLE_RATE
            }
          }
          extractor.selectTrack(i)
          if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
            val reqSize = format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE)
            if (reqSize > bufferSize) bufferSize = reqSize
          }
          if (format.containsKey(MediaFormat.KEY_DURATION)) {
            val d = format.getLong(MediaFormat.KEY_DURATION)
            if (d > maxDurationUs) maxDurationUs = d
          }
        } catch (trackEx: Throwable) {
          Log.w(TAG, "Skip track $i ($mime): ${trackEx.message}")
        }
      }

      if (trackMap.isEmpty()) throw IllegalStateException("没有可封装为 MP4 的音视频轨道")

      var buffer = ByteBuffer.allocateDirect(bufferSize.coerceAtLeast(1024 * 1024))
      val info = MediaCodec.BufferInfo()
      val ptsOffsetUs = HashMap<Int, Long>()
      val maxPtsUs = HashMap<Int, Long>()
      val lastRawPtsUs = HashMap<Int, Long>()
      val lastAudioOutPtsUs = HashMap<Int, Long>()
      val lastAudioSourcePtsUs = HashMap<Int, Long>()
      var basePtsUs: Long? = null
      var sampleCount = 0L

      fun writeSingleSample(
        srcTrack: Int,
        muxTrack: Int,
        sampleBytes: ByteBuffer,
        sampleLen: Int,
        rawPts: Long,
        codecFlags: Int,
      ) {
        val isVideo = isVideoSrc[srcTrack] == true
        val curOffset = ptsOffsetUs[muxTrack] ?: 0L
        val prevMax = maxPtsUs[muxTrack] ?: -1L
        val activeOffset = if (prevMax >= 0L && rawPts + curOffset < prevMax - 2_000_000L) {
          val nextOff = prevMax + (if (isVideo) 33_333L else 21_333L) - rawPts
          ptsOffsetUs[muxTrack] = nextOff
          nextOff
        } else {
          curOffset
        }

        val adjPts = (rawPts + activeOffset).coerceAtLeast(0L)
        if (adjPts > prevMax) maxPtsUs[muxTrack] = adjPts
        val origin = basePtsUs ?: adjPts.also { basePtsUs = it }
        var relPts = (adjPts - origin).coerceAtLeast(0L)
        if (!isVideo) {
          // AAC frames are 1024 samples each: advance by a fixed sample-rate-derived step
          // instead of adding 1 ms on every timestamp-rounding collision (which accumulated
          // into ~0.57 s of A/V drift over a 30-minute recording). The first frame keeps its
          // source PTS so audio and video share the same base PTS.
          val audioSampleRate = audioSampleRates[srcTrack] ?: AacAdts.DEFAULT_SAMPLE_RATE
          val sourceRelPts = relPts
          relPts = AudioPtsTimeline.nextPtsUs(
            previousOutputPtsUs = lastAudioOutPtsUs[muxTrack] ?: -1L,
            previousSourcePtsUs = lastAudioSourcePtsUs[muxTrack] ?: -1L,
            sourcePtsUs = sourceRelPts,
            sampleRate = audioSampleRate,
          )
          lastAudioOutPtsUs[muxTrack] = relPts
          lastAudioSourcePtsUs[muxTrack] = sourceRelPts
        }

        info.set(0, sampleLen, relPts, codecFlags)
        sampleBytes.position(0)
        sampleBytes.limit(sampleLen)
        try {
          activeMuxer.writeSampleData(muxTrack, sampleBytes, info)
          sampleCount++
        } catch (writeEx: Throwable) {
          val bumpedPts = ((prevMax - origin) + 1L).coerceAtLeast(relPts + 1L)
          info.presentationTimeUs = bumpedPts
          if (bumpedPts + origin > prevMax) maxPtsUs[muxTrack] = bumpedPts + origin
          try {
            sampleBytes.position(0)
            sampleBytes.limit(sampleLen)
            activeMuxer.writeSampleData(muxTrack, sampleBytes, info)
            sampleCount++
            // Keep the audio clock in sync with the retried (bumped) timestamp so the next
            // fixed-step frame stays strictly increasing.
            if (!isVideo) lastAudioOutPtsUs[muxTrack] = info.presentationTimeUs
          } catch (_: Throwable) {
            Log.w(TAG, "Drop malformed sample on track $muxTrack: ${writeEx.message}")
          }
        }
      }

      fun writePreparedSample(
        srcTrack: Int,
        muxTrack: Int,
        sampleBytes: ByteBuffer,
        sampleLen: Int,
        rawPts: Long,
        codecFlags: Int,
      ) {
        if (isAacSrc[srcTrack] == true && sampleLen > 0) {
          val data = ByteArray(sampleLen)
          sampleBytes.position(0)
          sampleBytes.limit(sampleLen)
          sampleBytes.get(data, 0, sampleLen)
          val parsed = AacAdts.split(data)
          if (parsed != null) {
            val sampleRate = audioSampleRates[srcTrack]?.takeIf { it > 0 } ?: AacAdts.DEFAULT_SAMPLE_RATE
            parsed.frames.forEachIndexed { frameIndex, frame ->
              val framePts = AacAdts.framePtsUs(rawPts, frameIndex, sampleRate)
              // MediaMuxer requires a direct ByteBuffer; ADTS payload is tiny (<= 8191 bytes).
              val frameBytes = ByteBuffer.allocateDirect(frame.payload.size)
              frameBytes.put(frame.payload)
              frameBytes.flip()
              writeSingleSample(srcTrack, muxTrack, frameBytes, frame.payload.size, framePts, codecFlags)
            }
            return
          }
        }
        writeSingleSample(srcTrack, muxTrack, sampleBytes, sampleLen, rawPts, codecFlags)
      }

      activeMuxer.start()
      muxerStarted = true

      while (true) {
        if ((sampleCount and 0xFFL) == 0L) {
          checkNotCancelled(control)
          if (maxDurationUs > 0) {
            val curPts = (maxPtsUs.values.maxOrNull() ?: 0L) - (basePtsUs ?: 0L)
            onProgress((curPts.toDouble() / maxDurationUs.toDouble()).coerceIn(0.0, 1.0))
          }
        }

        val sampleTrack = extractor.sampleTrackIndex
        if (sampleTrack < 0) break

        var sampleSize: Int
        try {
          buffer.clear()
          sampleSize = extractor.readSampleData(buffer, 0)
        } catch (capEx: IllegalArgumentException) {
          if (buffer.capacity() < 8 * 1024 * 1024) {
            buffer = ByteBuffer.allocateDirect((buffer.capacity() * 2).coerceAtMost(8 * 1024 * 1024))
            buffer.clear()
            sampleSize = extractor.readSampleData(buffer, 0)
          } else {
            throw capEx
          }
        }
        if (sampleSize < 0) break

        val muxTrack = trackMap[sampleTrack]
        if (muxTrack != null && sampleSize > 0) {
          val isVideo = isVideoSrc[sampleTrack] == true
          val st = extractor.sampleTime
          val rawPts = if (st >= 0L) {
            st
          } else {
            val prev = lastRawPtsUs[sampleTrack]
            if (prev != null) prev + (if (isVideo) 33_333L else 21_333L) else -1L
          }
          if (rawPts >= 0L) {
            lastRawPtsUs[sampleTrack] = rawPts
            val sampleFlags = extractor.sampleFlags
            var codecFlags = 0
            if ((sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
              codecFlags = codecFlags or MediaCodec.BUFFER_FLAG_KEY_FRAME
            }
            writePreparedSample(sampleTrack, muxTrack, buffer, sampleSize, rawPts, codecFlags)
          }
        }
        extractor.advance()
      }

      if (sampleCount == 0L) throw IllegalStateException("未写入任何音视频帧")
      return 0L
    } finally {
      try {
        if (muxerStarted) muxer?.stop()
      } catch (_: Throwable) {
      }
      try {
        muxer?.release()
      } catch (_: Throwable) {
      }
      try {
        extractor.release()
      } catch (_: Throwable) {
      }
    }
  }
}
