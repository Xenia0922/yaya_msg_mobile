package com.yk1z.yayamsg

import android.content.ContentValues
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max

class MediaTrimModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private class CancelledException : IOException("切片导出已取消")

  private class ActiveJob(
    val id: Long,
    val cancelled: AtomicBoolean = AtomicBoolean(false),
    @Volatile var thread: Thread? = null,
    @Volatile var outputCanonicalPath: String? = null,
  )

  private data class BufferedVideoSample(
    val bytes: ByteArray,
    val sampleTimeUs: Long,
    val flags: Int,
  )

  companion object {
    private const val INITIAL_BUFFER_CAP = 512 * 1024
    private const val MAX_BUFFER_CAP = 8 * 1024 * 1024
    private const val BFRAME_SCAN_MAX_FRAMES = 30
    private const val BFRAME_SCAN_MAX_BYTES = 16 * 1024 * 1024
    private const val MIN_PRUNE_AGE_MS = 5L * 60L * 1000L
  }

  private val localExecutor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "yaya-media-trim-local").apply { isDaemon = true }
  }

  private val remoteExecutor = ThreadPoolExecutor(
    0,
    2,
    30L,
    TimeUnit.SECONDS,
    LinkedBlockingQueue(4),
  ) { runnable ->
    Thread(runnable, "yaya-media-trim-remote").apply { isDaemon = true }
  }

  private val activeJobs = ConcurrentHashMap<Long, ActiveJob>()
  private val jobSeq = AtomicLong(0L)

  override fun getName(): String = "MediaTrim"

  override fun invalidate() {
    cancelClip()
    runCatching { localExecutor.shutdownNow() }
    runCatching { remoteExecutor.shutdownNow() }
    super.invalidate()
  }

  private fun checkCancelled(job: ActiveJob) {
    if (job.cancelled.get() || Thread.currentThread().isInterrupted) {
      throw CancelledException()
    }
  }

  @ReactMethod
  fun cancelClip() {
    for (job in activeJobs.values) {
      job.cancelled.set(true)
      job.thread?.interrupt()
    }
  }

  @ReactMethod
  fun deletePublicClip(uri: String, promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      promise.resolve(false)
      return
    }
    val clean = uri.trim()
    val parsed = runCatching { Uri.parse(clean) }.getOrNull()
    val downloadsRoot = MediaStore.Downloads.EXTERNAL_CONTENT_URI.toString() + "/"
    if (parsed == null ||
      parsed.scheme?.lowercase(Locale.US) != "content" ||
      parsed.authority != MediaStore.AUTHORITY ||
      !clean.startsWith(downloadsRoot)
    ) {
      promise.reject("E_PARAM", "仅允许删除应用创建的下载目录切片")
      return
    }
    try {
      val resolver = reactApplicationContext.contentResolver
      val allowedPrefix = "${Environment.DIRECTORY_DOWNLOADS}/牙牙消息"
      val ownedByApp = resolver.query(
        parsed,
        arrayOf(
          MediaStore.Downloads.OWNER_PACKAGE_NAME,
          MediaStore.Downloads.RELATIVE_PATH,
        ),
        null,
        null,
        null,
      )?.use { cursor ->
        if (!cursor.moveToFirst()) return@use false
        val ownerIdx = cursor.getColumnIndex(MediaStore.Downloads.OWNER_PACKAGE_NAME)
        val relIdx = cursor.getColumnIndex(MediaStore.Downloads.RELATIVE_PATH)
        val owner = if (ownerIdx >= 0 && !cursor.isNull(ownerIdx)) cursor.getString(ownerIdx) else null
        val rel = if (relIdx >= 0 && !cursor.isNull(relIdx)) cursor.getString(relIdx) else ""
        owner == reactApplicationContext.packageName && rel.startsWith(allowedPrefix)
      } ?: false
      if (!ownedByApp) {
        promise.reject("E_PARAM", "仅允许删除应用创建的下载目录切片")
        return
      }
      val deleted = resolver.delete(parsed, null, null)
      promise.resolve(deleted > 0)
    } catch (e: Throwable) {
      promise.reject("E_DELETE", e.message ?: "删除公共目录切片失败", e)
    }
  }

  @ReactMethod
  fun trimMp4(
    sourceUri: String,
    startMs: Double,
    endMs: Double,
    displayName: String,
    promise: Promise,
  ) {
    prepareClip(sourceUri, startMs, endMs, displayName, null, false, promise)
  }

  @ReactMethod
  fun prepareClip(
    sourceUri: String,
    startMs: Double,
    endMs: Double,
    displayName: String,
    headers: ReadableMap?,
    audioOnly: Boolean,
    promise: Promise,
  ) {
    val mediaHeaders = mutableMapOf<String, String>()
    headers?.toHashMap()?.forEach { (key, value) ->
      if (value is String && !key.equals("Range", true) && !key.equals("Accept-Encoding", true)) {
        mediaHeaders[key] = value
      }
    }
    val parsedScheme = runCatching { Uri.parse(sourceUri.trim()).scheme?.lowercase(Locale.US) }.getOrNull()
    val isRemote = parsedScheme == "http" || parsedScheme == "https"
    val job = ActiveJob(id = jobSeq.incrementAndGet())
    activeJobs[job.id] = job
    val targetExecutor = if (isRemote) remoteExecutor else localExecutor
    try {
      targetExecutor.execute {
        job.thread = Thread.currentThread()
        try {
          checkCancelled(job)
          val result = performTrim(sourceUri, startMs, endMs, displayName, mediaHeaders, audioOnly, job)
          if (job.cancelled.get() || Thread.currentThread().isInterrupted) {
            throw CancelledException()
          }
          promise.resolve(result)
        } catch (e: CancelledException) {
          promise.reject("E_CANCELLED", "切片导出已取消", e)
        } catch (e: Throwable) {
          if (job.cancelled.get() || Thread.currentThread().isInterrupted) {
            promise.reject("E_CANCELLED", "切片导出已取消", e)
          } else {
            promise.reject("MEDIA_TRIM_ERR", e.message ?: "视频无损切片失败", e)
          }
        } finally {
          job.thread = null
          activeJobs.remove(job.id)
          // Clear interrupt flag on pooled daemon worker thread so subsequent jobs start clean.
          Thread.interrupted()
        }
      }
    } catch (e: RejectedExecutionException) {
      activeJobs.remove(job.id)
      promise.reject("MEDIA_TRIM_ERR", "当前切片任务过多，请稍后重试", e)
    }
  }

  private fun readSampleGrowing(
    extractor: MediaExtractor,
    current: ByteBuffer,
  ): Pair<ByteBuffer, Int> {
    var buf = current
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val hint = extractor.sampleSize
      if (hint > buf.capacity().toLong() && hint <= MAX_BUFFER_CAP.toLong()) {
        val grown = minOf(MAX_BUFFER_CAP, max(buf.capacity() * 2, hint.toInt() + 64 * 1024))
        buf = ByteBuffer.allocateDirect(grown)
      }
    }
    buf.clear()
    return try {
      val sz = extractor.readSampleData(buf, 0)
      buf to sz
    } catch (capEx: IllegalArgumentException) {
      if (buf.capacity() >= MAX_BUFFER_CAP) throw capEx
      val grown = minOf(MAX_BUFFER_CAP, buf.capacity() * 2)
      buf = ByteBuffer.allocateDirect(grown)
      buf.clear()
      val sz = extractor.readSampleData(buf, 0)
      buf to sz
    }
  }

  private fun ensureCapacity(current: ByteBuffer, needed: Int): ByteBuffer {
    if (current.capacity() >= needed) return current
    val grown = minOf(MAX_BUFFER_CAP, max(current.capacity() * 2, needed))
    return ByteBuffer.allocateDirect(grown)
  }

  private fun performTrim(
    sourceUri: String,
    startMs: Double,
    endMs: Double,
    displayName: String,
    headers: Map<String, String>,
    audioOnly: Boolean,
    job: ActiveJob,
  ) = run {
    val clean = sourceUri.trim()
    if (clean.isEmpty()) throw IllegalArgumentException("源视频路径为空")
    checkCancelled(job)

    val extractor = MediaExtractor()
    var pfd: ParcelFileDescriptor? = null
    var canonicalSourceFile: File? = null
    try {
      val parsed = Uri.parse(clean)
      val scheme = parsed.scheme?.lowercase(Locale.US)
      if (scheme == "https" || scheme == "http") {
        require(!parsed.host.isNullOrBlank() && parsed.userInfo == null) { "录播地址无效" }
        try {
          extractor.setDataSource(clean, headers)
        } catch (_: Exception) {
          checkCancelled(job)
          throw IllegalArgumentException("无法读取在线录播，请下载后再试")
        }
      } else if (scheme == "content") {
        pfd = reactApplicationContext.contentResolver.openFileDescriptor(parsed, "r")
          ?: throw IllegalArgumentException("无法读取系统下载目录文件")
        extractor.setDataSource(pfd.fileDescriptor)
      } else {
        val rawPath = if (scheme == "file") parsed.path ?: "" else clean
        val file = File(rawPath).canonicalFile
        val allowedRoots = listOf(
          reactApplicationContext.filesDir.canonicalFile,
          reactApplicationContext.cacheDir.canonicalFile,
        )
        val inside = allowedRoots.any { root ->
          val rootPath = root.path
          file.path == rootPath || file.path.startsWith(rootPath + File.separator)
        }
        if (!inside) throw SecurityException("视频路径不在应用沙盒内")
        if (!file.exists() || !file.isFile || file.length() <= 0L) {
          throw IllegalArgumentException("源视频文件不存在")
        }
        canonicalSourceFile = file
        extractor.setDataSource(file.absolutePath)
      }
      checkCancelled(job)

      var videoTrack = -1
      var audioTrack = -1
      var videoFormat: MediaFormat? = null
      var audioFormat: MediaFormat? = null
      var maxDurUs = -1L

      for (i in 0 until extractor.trackCount) {
        checkCancelled(job)
        val fmt = extractor.getTrackFormat(i)
        val mime = fmt.getString(MediaFormat.KEY_MIME) ?: ""
        if (audioOnly && !mime.startsWith("audio/")) continue
        if (fmt.containsKey(MediaFormat.KEY_DURATION)) {
          val dur = fmt.getLong(MediaFormat.KEY_DURATION)
          if (dur > maxDurUs) maxDurUs = dur
        }
        if (videoTrack < 0 && mime.startsWith("video/")) {
          videoTrack = i
          videoFormat = fmt
        } else if (audioTrack < 0 && mime.startsWith("audio/")) {
          audioTrack = i
          audioFormat = fmt
        }
      }

      if (audioOnly && audioTrack < 0) throw IllegalStateException("未找到录播音轨")
      if (videoTrack < 0 && audioTrack < 0) {
        throw IllegalStateException("文件中未找到可切片的视频或音频轨道")
      }

      val mediaDurMs = if (maxDurUs > 0L) maxDurUs / 1000L else -1L
      require(mediaDurMs <= 0L || startMs < mediaDurMs) { "切片起点超出录播时长" }
      val range = MediaTrimRange.resolve(startMs, endMs, mediaDurMs)
      val folder = if (audioOnly) "asr_clips" else "trims"
      val trimsDir = File(reactApplicationContext.cacheDir, folder).apply { mkdirs() }
      val srcCanonicalPath = canonicalSourceFile?.canonicalPath
      val outFile = if (audioOnly) {
        File.createTempFile("voice_", ".m4a", trimsDir)
      } else {
        val baseName = MediaTrimRange.buildClipFileName(displayName, range.startMs, range.endMs)
        var candidate = File(trimsDir, baseName)
        val candCanonical = candidate.canonicalPath
        if (activeJobs.values.any { it !== job && it.outputCanonicalPath == candCanonical }) {
          val stem = baseName.removeSuffix(".mp4")
          candidate = File(trimsDir, "${stem}_${job.id}.mp4")
        }
        if (srcCanonicalPath != null) {
          require(candidate.canonicalPath != srcCanonicalPath) { "源文件和目标文件不能相同" }
        }
        if (candidate.exists()) candidate.delete()
        candidate
      }
      job.outputCanonicalPath = runCatching { outFile.canonicalPath }.getOrNull()
      val fileName = outFile.name

      var bufferCap = INITIAL_BUFFER_CAP
      listOfNotNull(videoFormat, audioFormat).forEach { fmt ->
        if (fmt.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
          bufferCap = minOf(MAX_BUFFER_CAP, max(bufferCap, fmt.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE)))
        }
      }

      var muxer: MediaMuxer? = null
      var muxerStarted = false
      var samplesWritten = 0
      var videoSamplesWritten = 0
      var lastWrittenPtsUs = 0L

      try {
        checkCancelled(job)
        val activeMuxer = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        muxer = activeMuxer
        if (videoFormat != null && videoFormat.containsKey(MediaFormat.KEY_ROTATION)) {
          val rawRot = videoFormat.getInteger(MediaFormat.KEY_ROTATION)
          val normRot = ((rawRot % 360) + 360) % 360
          if (normRot == 0 || normRot == 90 || normRot == 180 || normRot == 270) {
            activeMuxer.setOrientationHint(normRot)
          }
        }
        val outVideoTrack = if (videoFormat != null) activeMuxer.addTrack(videoFormat) else -1
        val outAudioTrack = if (audioFormat != null) activeMuxer.addTrack(audioFormat) else -1
        activeMuxer.start()
        muxerStarted = true

        var buffer = ByteBuffer.allocateDirect(bufferCap)
        val info = MediaCodec.BufferInfo()
        var baseUs = range.startUs

        if (videoTrack >= 0 && outVideoTrack >= 0) {
          extractor.selectTrack(videoTrack)
          extractor.seekTo(range.startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)

          val initialGop = ArrayList<BufferedVideoSample>(BFRAME_SCAN_MAX_FRAMES)
          var initialGopBytes = 0
          var minFirstPtsUs = Long.MAX_VALUE
          var baseResolved = false

          fun writeVideoSample(bytes: ByteBuffer, size: Int, sampleTimeUs: Long, flags: Int) {
            val pts = max(0L, sampleTimeUs - baseUs)
            info.offset = 0
            info.size = size
            info.presentationTimeUs = pts
            info.flags = flags
            bytes.position(0)
            bytes.limit(size)
            activeMuxer.writeSampleData(outVideoTrack, bytes, info)
            samplesWritten += 1
            videoSamplesWritten += 1
            if (pts > lastWrittenPtsUs) lastWrittenPtsUs = pts
          }

          fun flushInitialGop() {
            if (baseResolved) return
            if (initialGop.isEmpty()) {
              baseResolved = true
              return
            }
            baseUs = max(0L, minFirstPtsUs)
            baseResolved = true
            for (sample in initialGop) {
              checkCancelled(job)
              buffer = ensureCapacity(buffer, sample.bytes.size)
              buffer.clear()
              buffer.put(sample.bytes)
              writeVideoSample(buffer, sample.bytes.size, sample.sampleTimeUs, sample.flags)
            }
            initialGop.clear()
          }

          while (true) {
            checkCancelled(job)
            val (nextBuf, size) = readSampleGrowing(extractor, buffer)
            buffer = nextBuf
            if (size < 0) break
            val sampleTime = extractor.sampleTime
            if (sampleTime < 0L || sampleTime > range.endUs) break
            val flags = mapExtractorFlags(extractor.sampleFlags)
            if (!baseResolved) {
              if (sampleTime < minFirstPtsUs) minFirstPtsUs = sampleTime
              val arr = ByteArray(size)
              buffer.position(0)
              buffer.get(arr, 0, size)
              initialGop.add(BufferedVideoSample(arr, sampleTime, flags))
              initialGopBytes += size
              if (initialGop.size >= BFRAME_SCAN_MAX_FRAMES || initialGopBytes >= BFRAME_SCAN_MAX_BYTES) {
                flushInitialGop()
              }
            } else {
              writeVideoSample(buffer, size, sampleTime, flags)
            }
            if (!extractor.advance()) break
          }
          flushInitialGop()
          extractor.unselectTrack(videoTrack)
          if (!audioOnly && videoSamplesWritten <= 0) {
            throw IllegalStateException("所选时间段内未包含有效视频帧")
          }
        }

        if (audioTrack >= 0 && outAudioTrack >= 0) {
          extractor.selectTrack(audioTrack)
          extractor.seekTo(baseUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
          var lastAudioPts = -1L

          while (true) {
            checkCancelled(job)
            val (nextBuf, size) = readSampleGrowing(extractor, buffer)
            buffer = nextBuf
            if (size < 0) break
            val sampleTime = extractor.sampleTime
            if (sampleTime < 0L || sampleTime > range.endUs) break
            if (sampleTime >= baseUs) {
              var pts = sampleTime - baseUs
              if (lastAudioPts >= 0L && pts <= lastAudioPts) {
                pts = lastAudioPts + 1L
              }
              lastAudioPts = pts
              info.offset = 0
              info.size = size
              info.presentationTimeUs = pts
              info.flags = mapExtractorFlags(extractor.sampleFlags)
              buffer.position(0)
              buffer.limit(size)
              activeMuxer.writeSampleData(outAudioTrack, buffer, info)
              samplesWritten += 1
              if (pts > lastWrittenPtsUs) lastWrittenPtsUs = pts
            }
            if (!extractor.advance()) break
          }
          extractor.unselectTrack(audioTrack)
        }

        if (samplesWritten <= 0) {
          throw IllegalStateException("所选时间段内未包含有效媒体帧")
        }
        checkCancelled(job)
        activeMuxer.stop()
        muxerStarted = false
      } catch (t: Throwable) {
        if (muxerStarted) {
          runCatching { muxer?.stop() }
        }
        runCatching { outFile.delete() }
        throw t
      } finally {
        runCatching { muxer?.release() }
      }

      checkCancelled(job)
      val publicUri = if (audioOnly) "" else exportClipToDownloads(outFile, fileName, job)
      checkCancelled(job)
      if (audioOnly) {
        pruneOldTrims(trimsDir, exclude = outFile, maxFiles = 16, maxTotalBytes = 100L * 1024L * 1024L)
      } else {
        pruneOldTrims(trimsDir, exclude = outFile, maxFiles = 8, maxTotalBytes = 500L * 1024L * 1024L)
      }
      val actualDurationMs = if (lastWrittenPtsUs > 0L) lastWrittenPtsUs / 1000L else range.durationMs

      Arguments.createMap().apply {
        putString("cacheUri", Uri.fromFile(outFile).toString())
        putString("publicUri", publicUri)
        putString("fileName", fileName)
        putDouble("durationMs", actualDurationMs.toDouble())
        putDouble("sizeBytes", outFile.length().toDouble())
      }
    } finally {
      runCatching { extractor.release() }
      runCatching { pfd?.close() }
    }
  }

  private fun pruneOldTrims(
    dir: File,
    exclude: File? = null,
    maxFiles: Int = 8,
    maxTotalBytes: Long = 500L * 1024L * 1024L,
    minAgeMs: Long = MIN_PRUNE_AGE_MS,
  ) {
    val now = System.currentTimeMillis()
    val excludeCanonical = runCatching { exclude?.canonicalPath }.getOrNull()
    val files = dir.listFiles()?.filter { it.isFile }?.sortedBy { it.lastModified() }
      ?: return
    var remainingCount = files.size
    var totalBytes = files.sumOf { it.length().coerceAtLeast(0L) }
    for (candidate in files) {
      if (remainingCount <= maxFiles && totalBytes <= maxTotalBytes) break
      val candCanonical = runCatching { candidate.canonicalPath }.getOrNull()
      if (excludeCanonical != null && candCanonical == excludeCanonical) continue
      if (now - candidate.lastModified() < minAgeMs) continue
      val len = candidate.length().coerceAtLeast(0L)
      if (candidate.delete()) {
        remainingCount -= 1
        totalBytes = (totalBytes - len).coerceAtLeast(0L)
      }
    }
  }

  private fun mapExtractorFlags(sampleFlags: Int): Int {
    var flags = 0
    if ((sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
      flags = flags or MediaCodec.BUFFER_FLAG_KEY_FRAME
    }
    @Suppress("DEPRECATION")
    if ((sampleFlags and MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME) != 0) {
      flags = flags or MediaCodec.BUFFER_FLAG_PARTIAL_FRAME
    }
    return flags
  }

  private fun exportClipToDownloads(srcFile: File, fileName: String, job: ActiveJob): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return ""
    checkCancelled(job)
    return try {
      val resolver = reactApplicationContext.contentResolver
      val values = ContentValues().apply {
        put(MediaStore.Downloads.DISPLAY_NAME, fileName)
        put(MediaStore.Downloads.MIME_TYPE, "video/mp4")
        put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/牙牙消息")
        put(MediaStore.Downloads.IS_PENDING, 1)
      }
      val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return ""
      try {
        resolver.openOutputStream(uri)?.use { out ->
          FileInputStream(srcFile).use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              checkCancelled(job)
              val read = input.read(buf)
              if (read <= 0) break
              out.write(buf, 0, read)
            }
          }
        } ?: throw IllegalStateException("openOutputStream failed")
        checkCancelled(job)
        val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
        uri.toString()
      } catch (cancelEx: CancelledException) {
        runCatching { resolver.delete(uri, null, null) }
        throw cancelEx
      } catch (_: Throwable) {
        runCatching { resolver.delete(uri, null, null) }
        ""
      }
    } catch (cancelEx: CancelledException) {
      throw cancelEx
    } catch (_: Throwable) {
      ""
    }
  }
}
