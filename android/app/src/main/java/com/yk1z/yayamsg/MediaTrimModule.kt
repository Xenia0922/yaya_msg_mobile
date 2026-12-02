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
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import kotlin.math.max

class MediaTrimModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "yaya-media-trim").apply { isDaemon = true }
  }

  override fun getName(): String = "MediaTrim"

  @ReactMethod
  fun trimMp4(
    sourceUri: String,
    startMs: Double,
    endMs: Double,
    displayName: String,
    promise: Promise,
  ) {
    executor.execute {
      try {
        val result = performTrim(sourceUri, startMs, endMs, displayName)
        promise.resolve(result)
      } catch (e: Throwable) {
        promise.reject("MEDIA_TRIM_ERR", e.message ?: "视频无损切片失败", e)
      }
    }
  }

  private fun performTrim(
    sourceUri: String,
    startMs: Double,
    endMs: Double,
    displayName: String,
  ) = run {
    val clean = sourceUri.trim()
    if (clean.isEmpty()) throw IllegalArgumentException("源视频路径为空")

    val extractor = MediaExtractor()
    var pfd: ParcelFileDescriptor? = null
    try {
      val parsed = Uri.parse(clean)
      if (parsed.scheme == "content") {
        pfd = reactApplicationContext.contentResolver.openFileDescriptor(parsed, "r")
          ?: throw IllegalArgumentException("无法读取系统下载目录文件")
        extractor.setDataSource(pfd.fileDescriptor)
      } else {
        val rawPath = if (parsed.scheme == "file") parsed.path ?: "" else clean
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
        extractor.setDataSource(file.absolutePath)
      }

      var videoTrack = -1
      var audioTrack = -1
      var videoFormat: MediaFormat? = null
      var audioFormat: MediaFormat? = null
      var maxDurUs = -1L

      for (i in 0 until extractor.trackCount) {
        val fmt = extractor.getTrackFormat(i)
        val mime = fmt.getString(MediaFormat.KEY_MIME) ?: ""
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

      if (videoTrack < 0 && audioTrack < 0) {
        throw IllegalStateException("文件中未找到可切片的视频或音频轨道")
      }

      val mediaDurMs = if (maxDurUs > 0L) maxDurUs / 1000L else -1L
      val range = MediaTrimRange.resolve(startMs, endMs, mediaDurMs)
      val trimsDir = File(reactApplicationContext.cacheDir, "trims").apply { mkdirs() }
      pruneOldTrims(trimsDir)
      val fileName = MediaTrimRange.buildClipFileName(displayName, range.startMs, range.endMs)
      val outFile = File(trimsDir, fileName)
      if (outFile.exists()) outFile.delete()

      var bufferCap = 512 * 1024
      listOfNotNull(videoFormat, audioFormat).forEach { fmt ->
        if (fmt.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
          bufferCap = max(bufferCap, fmt.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE))
        }
      }

      var muxer: MediaMuxer? = null
      var muxerStarted = false
      var samplesWritten = 0
      var lastWrittenPtsUs = 0L

      try {
        muxer = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        if (videoFormat != null && videoFormat.containsKey(MediaFormat.KEY_ROTATION)) {
          muxer.setOrientationHint(videoFormat.getInteger(MediaFormat.KEY_ROTATION))
        }
        val outVideoTrack = if (videoFormat != null) muxer.addTrack(videoFormat) else -1
        val outAudioTrack = if (audioFormat != null) muxer.addTrack(audioFormat) else -1
        muxer.start()
        muxerStarted = true

        val buffer = ByteBuffer.allocateDirect(bufferCap)
        val info = MediaCodec.BufferInfo()
        var baseUs = range.startUs

        if (videoTrack >= 0 && outVideoTrack >= 0) {
          extractor.selectTrack(videoTrack)
          extractor.seekTo(range.startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
          var foundFirst = false

          while (true) {
            info.offset = 0
            info.size = extractor.readSampleData(buffer, 0)
            if (info.size < 0) break
            val sampleTime = extractor.sampleTime
            if (sampleTime < 0L || sampleTime > range.endUs) break
            if (!foundFirst) {
              baseUs = max(0L, sampleTime)
              foundFirst = true
            }
            val pts = max(0L, sampleTime - baseUs)
            info.presentationTimeUs = pts
            info.flags = mapExtractorFlags(extractor.sampleFlags)
            buffer.position(0)
            buffer.limit(info.size)
            muxer.writeSampleData(outVideoTrack, buffer, info)
            samplesWritten += 1
            if (pts > lastWrittenPtsUs) lastWrittenPtsUs = pts
            if (!extractor.advance()) break
          }
          extractor.unselectTrack(videoTrack)
        }

        if (audioTrack >= 0 && outAudioTrack >= 0) {
          extractor.selectTrack(audioTrack)
          extractor.seekTo(baseUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
          var lastAudioPts = -1L

          while (true) {
            info.offset = 0
            info.size = extractor.readSampleData(buffer, 0)
            if (info.size < 0) break
            val sampleTime = extractor.sampleTime
            if (sampleTime < 0L || sampleTime > range.endUs) break
            if (sampleTime >= baseUs) {
              var pts = sampleTime - baseUs
              if (pts < lastAudioPts) pts = lastAudioPts
              lastAudioPts = pts
              info.presentationTimeUs = pts
              info.flags = mapExtractorFlags(extractor.sampleFlags)
              buffer.position(0)
              buffer.limit(info.size)
              muxer.writeSampleData(outAudioTrack, buffer, info)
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
        muxer.stop()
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

      val publicUri = exportClipToDownloads(outFile, fileName)
      val actualDurationMs = max(range.durationMs, lastWrittenPtsUs / 1000L)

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
    maxFiles: Int = 5,
    maxTotalBytes: Long = 250L * 1024L * 1024L,
  ) {
    val files = dir.listFiles()?.filter { it.isFile }?.sortedBy { it.lastModified() }?.toMutableList()
      ?: return
    var totalBytes = files.sumOf { it.length().coerceAtLeast(0L) }
    while (files.size > maxFiles || totalBytes > maxTotalBytes) {
      val oldest = files.removeFirstOrNull() ?: break
      val len = oldest.length().coerceAtLeast(0L)
      if (oldest.delete()) {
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

  private fun exportClipToDownloads(srcFile: File, fileName: String): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return ""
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
              val read = input.read(buf)
              if (read <= 0) break
              out.write(buf, 0, read)
            }
          }
        } ?: throw IllegalStateException("openOutputStream failed")
        val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
        uri.toString()
      } catch (_: Throwable) {
        runCatching { resolver.delete(uri, null, null) }
        ""
      }
    } catch (_: Throwable) {
      ""
    }
  }
}
