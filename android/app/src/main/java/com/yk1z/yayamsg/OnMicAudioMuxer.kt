package com.yk1z.yayamsg

import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.muxer.BufferInfo
import androidx.media3.muxer.FragmentedMp4Muxer
import androidx.media3.muxer.Mp4Muxer
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer

/**
 * Crash-resilient audio recording writer backed by Media3 [FragmentedMp4Muxer] during live capture,
 * with fast lossless remux to a standard seekable `.m4a` (`Mp4Muxer`) upon finalization.
 *
 * Also handles rare non-AAC FLV audio formats (such as MP3) by falling back to raw `.mp3` frame capture.
 */
@OptIn(UnstableApi::class)
internal class OnMicAudioMuxer(
  private val sessionDir: File,
  private val fileStem: String,
) {
  companion object {
    private const val TAG = "OnMicAudioMuxer"
    private const val FRAGMENT_DURATION_MS = 2_000L
  }

  sealed class Mode {
    object None : Mode()
    data class AacFmp4(
      val config: FlvStreamParser.AacConfig,
      val file: File,
      val stream: FileOutputStream,
      val muxer: FragmentedMp4Muxer,
      val trackId: Int,
      val clock: AudioTimelineClock,
    ) : Mode()

    data class Mp3Raw(
      val file: File,
      val stream: FileOutputStream,
      val clock: AudioTimelineClock,
    ) : Mode()
  }

  data class PartRecord(
    val tempFile: File,
    val ext: String,
    val durationMs: Long,
  )

  private var mode: Mode = Mode.None
  private var partIndex = 0
  private val completedParts = ArrayList<PartRecord>()

  @Volatile
  var totalBytesWritten: Long = 0L
    private set

  @Volatile
  var totalDurationMs: Long = 0L
    private set

  private var completedDurationMs: Long = 0L

  fun onReconnect() {
    when (val cur = mode) {
      is Mode.AacFmp4 -> cur.clock.onReconnect()
      is Mode.Mp3Raw -> cur.clock.onReconnect()
      Mode.None -> Unit
    }
  }

  fun onAacSequenceHeader(config: FlvStreamParser.AacConfig) {
    val cur = mode
    if (cur is Mode.AacFmp4 && cur.config.sameStreamFormat(config)) {
      return
    }
    rotatePart()

    partIndex += 1
    sessionDir.mkdirs()
    val partFile = File(sessionDir, "${fileStem}_p${partIndex}.fmp4.m4a")
    val fos = FileOutputStream(partFile)
    try {
      val fmp4 = FragmentedMp4Muxer.Builder(fos)
        .setFragmentDurationMs(FRAGMENT_DURATION_MS)
        .setSampleCopyingEnabled(true)
        .build()
      val fmt = Format.Builder()
        .setSampleMimeType(MimeTypes.AUDIO_AAC)
        .setCodecs(config.codecs)
        .setChannelCount(config.channelCount)
        .setSampleRate(config.sampleRate)
        .setInitializationData(listOf(config.rawBytes))
        .build()
      val trackId = fmp4.addTrack(fmt)
      val nominalFrameUs = (config.frameSamples.toLong() * 1_000_000L) / config.sampleRate.coerceAtLeast(8_000)
      mode = Mode.AacFmp4(
        config = config,
        file = partFile,
        stream = fos,
        muxer = fmp4,
        trackId = trackId,
        clock = AudioTimelineClock(nominalFrameDurationUs = nominalFrameUs),
      )
    } catch (e: Throwable) {
      try {
        fos.close()
      } catch (_: Throwable) {
      }
      partFile.delete()
      throw e
    }
  }

  fun writeAacFrame(frameBytes: ByteArray, timestampMs: Long) {
    val cur = mode
    if (cur !is Mode.AacFmp4 || frameBytes.isEmpty()) return
    val ptsUs = cur.clock.nextPtsUs(timestampMs)
    cur.muxer.writeSampleData(
      cur.trackId,
      ByteBuffer.wrap(frameBytes),
      BufferInfo(ptsUs, frameBytes.size, C.BUFFER_FLAG_KEY_FRAME),
    )
    totalBytesWritten = sumBytesWritten()
    totalDurationMs = completedDurationMs + (cur.clock.currentDurationUs / 1_000L)
  }

  fun writeMp3Frame(frameBytes: ByteArray, sampleRate: Int, timestampMs: Long) {
    if (frameBytes.isEmpty()) return
    if (mode !is Mode.Mp3Raw) {
      rotatePart()
      partIndex += 1
      sessionDir.mkdirs()
      val partFile = File(sessionDir, "${fileStem}_p${partIndex}.mp3")
      val fos = FileOutputStream(partFile)
      val nominalFrameUs = (1152L * 1_000_000L) / sampleRate.coerceAtLeast(8_000)
      mode = Mode.Mp3Raw(
        file = partFile,
        stream = fos,
        clock = AudioTimelineClock(nominalFrameDurationUs = nominalFrameUs),
      )
    }
    val cur = mode as Mode.Mp3Raw
    cur.clock.nextPtsUs(timestampMs)
    cur.stream.write(frameBytes)
    totalBytesWritten = sumBytesWritten()
    totalDurationMs = completedDurationMs + (cur.clock.currentDurationUs / 1_000L)
  }

  private fun rotatePart() {
    when (val cur = mode) {
      is Mode.AacFmp4 -> {
        val partDurMs = cur.clock.currentDurationUs / 1_000L
        try {
          cur.muxer.close()
        } catch (e: Throwable) {
          Log.w(TAG, "fMP4 close warning: ${e.message}")
        }
        try {
          cur.stream.close()
        } catch (_: Throwable) {
        }
        if (cur.file.exists() && cur.file.length() > 0L && partDurMs > 0L) {
          completedDurationMs += partDurMs
          completedParts.add(PartRecord(cur.file, ".m4a", partDurMs))
        } else {
          cur.file.delete()
        }
      }
      is Mode.Mp3Raw -> {
        val partDurMs = cur.clock.currentDurationUs / 1_000L
        try {
          cur.stream.flush()
          cur.stream.close()
        } catch (_: Throwable) {
        }
        if (cur.file.exists() && cur.file.length() > 0L) {
          completedDurationMs += partDurMs
          completedParts.add(PartRecord(cur.file, ".mp3", partDurMs))
        } else {
          cur.file.delete()
        }
      }
      Mode.None -> Unit
    }
    mode = Mode.None
  }

  private fun sumBytesWritten(): Long {
    var total = 0L
    for (p in completedParts) total += p.tempFile.length()
    when (val cur = mode) {
      is Mode.AacFmp4 -> total += cur.file.length()
      is Mode.Mp3Raw -> total += cur.file.length()
      Mode.None -> Unit
    }
    return total
  }

  fun finishParts(): List<PartRecord> {
    rotatePart()
    return completedParts.toList()
  }

  /**
   * Remuxes an fMP4 AAC temp recording into a standard fast-start `.m4a` (`moov` with exact duration).
   * Falls back to copying/renaming the fragmented `.m4a` directly if the device's [MediaExtractor]
   * fails to read fragments, guaranteeing recorded audio is never discarded.
   */
  object AudioRemuxer {
    fun finalizeToDownloads(
      tempFile: File,
      targetFile: File,
      ext: String,
    ): File {
      targetFile.parentFile?.mkdirs()
      if (ext == ".mp3" || !tempFile.name.endsWith(".fmp4.m4a")) {
        if (!tempFile.renameTo(targetFile)) {
          tempFile.copyTo(targetFile, overwrite = true)
          tempFile.delete()
        }
        return targetFile
      }
      return try {
        remuxFmp4WithMedia3(tempFile, targetFile)
        tempFile.delete()
        targetFile
      } catch (primaryEx: Throwable) {
        Log.w(TAG, "Media3 remux fallback for ${tempFile.name}: ${primaryEx.message}")
        try {
          if (targetFile.exists()) targetFile.delete()
          remuxFmp4WithLegacyMuxer(tempFile, targetFile)
          tempFile.delete()
          targetFile
        } catch (legacyEx: Throwable) {
          Log.w(TAG, "Keep fMP4 directly for ${tempFile.name}: ${legacyEx.message}")
          if (targetFile.exists()) targetFile.delete()
          if (!tempFile.renameTo(targetFile)) {
            tempFile.copyTo(targetFile, overwrite = true)
            tempFile.delete()
          }
          targetFile
        }
      }
    }

    private fun remuxFmp4WithMedia3(inputFmp4: File, outputM4a: File) {
      val extractor = MediaExtractor()
      var outStream: FileOutputStream? = null
      var muxer: Mp4Muxer? = null
      try {
        extractor.setDataSource(inputFmp4.absolutePath)
        val trackCount = extractor.trackCount
        if (trackCount <= 0) throw IllegalStateException("No audio track found in fMP4")

        outStream = FileOutputStream(outputM4a)
        muxer = Mp4Muxer.Builder(outStream)
          .setSampleCopyingEnabled(true)
          .setAttemptStreamableOutputEnabled(true)
          .build()

        var srcTrack = -1
        var dstTrack = -1
        var maxBuf = 256 * 1024

        for (i in 0 until trackCount) {
          val fmt = extractor.getTrackFormat(i)
          val mime = fmt.getString(MediaFormat.KEY_MIME) ?: ""
          if (!mime.startsWith("audio/")) continue
          val sampleRate = if (fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE) else 44_100
          val channels = if (fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT) else 2
          val csd0 = fmt.getByteBuffer("csd-0")
          val initList = if (csd0 != null) {
            val dup = csd0.duplicate()
            val arr = ByteArray(dup.remaining())
            dup.get(arr)
            listOf(arr)
          } else {
            emptyList()
          }
          val media3Fmt = Format.Builder()
            .setSampleMimeType(mime)
            .setSampleRate(sampleRate)
            .setChannelCount(channels)
            .setInitializationData(initList)
            .build()
          dstTrack = muxer.addTrack(media3Fmt)
          srcTrack = i
          extractor.selectTrack(i)
          if (fmt.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
            val req = fmt.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE)
            if (req > maxBuf) maxBuf = req
          }
          break
        }
        if (srcTrack < 0 || dstTrack < 0) throw IllegalStateException("No audio track selected")

        var buf = ByteBuffer.allocateDirect(maxBuf)
        var lastPts = -1L
        var written = 0L
        while (true) {
          val trackIdx = extractor.sampleTrackIndex
          if (trackIdx < 0) break
          if (trackIdx != srcTrack) {
            extractor.advance()
            continue
          }
          buf.clear()
          val sampleSize = extractor.readSampleData(buf, 0)
          if (sampleSize < 0) break
          if (sampleSize > 0) {
            var pts = extractor.sampleTime.coerceAtLeast(0L)
            if (lastPts >= 0L && pts <= lastPts) pts = lastPts + 1_000L
            lastPts = pts
            buf.position(0)
            buf.limit(sampleSize)
            muxer.writeSampleData(dstTrack, buf, BufferInfo(pts, sampleSize, C.BUFFER_FLAG_KEY_FRAME))
            written++
          }
          extractor.advance()
        }
        if (written == 0L) throw IllegalStateException("Zero samples written")
      } finally {
        try {
          muxer?.close()
        } catch (_: Throwable) {
        }
        try {
          outStream?.close()
        } catch (_: Throwable) {
        }
        try {
          extractor.release()
        } catch (_: Throwable) {
        }
      }
    }

    private fun remuxFmp4WithLegacyMuxer(inputFmp4: File, outputM4a: File) {
      val extractor = MediaExtractor()
      var muxer: MediaMuxer? = null
      var started = false
      try {
        extractor.setDataSource(inputFmp4.absolutePath)
        val newMuxer = MediaMuxer(outputM4a.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        muxer = newMuxer
        var srcTrack = -1
        var dstTrack = -1
        for (i in 0 until extractor.trackCount) {
          val fmt = extractor.getTrackFormat(i)
          val mime = fmt.getString(MediaFormat.KEY_MIME) ?: ""
          if (!mime.startsWith("audio/")) continue
          dstTrack = newMuxer.addTrack(fmt)
          srcTrack = i
          extractor.selectTrack(i)
          break
        }
        if (srcTrack < 0 || dstTrack < 0) throw IllegalStateException("No audio track for legacy remux")
        newMuxer.start()
        started = true
        val buf = ByteBuffer.allocateDirect(256 * 1024)
        val info = MediaCodec.BufferInfo()
        var lastPts = -1L
        var written = 0L
        while (true) {
          val trackIdx = extractor.sampleTrackIndex
          if (trackIdx < 0) break
          if (trackIdx != srcTrack) {
            extractor.advance()
            continue
          }
          buf.clear()
          val size = extractor.readSampleData(buf, 0)
          if (size < 0) break
          if (size > 0) {
            var pts = extractor.sampleTime.coerceAtLeast(0L)
            if (lastPts >= 0L && pts <= lastPts) pts = lastPts + 1_000L
            lastPts = pts
            info.set(0, size, pts, MediaCodec.BUFFER_FLAG_KEY_FRAME)
            buf.position(0)
            buf.limit(size)
            newMuxer.writeSampleData(dstTrack, buf, info)
            written++
          }
          extractor.advance()
        }
        if (written == 0L) throw IllegalStateException("Zero samples written")
      } finally {
        try {
          if (started) muxer?.stop()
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
}
