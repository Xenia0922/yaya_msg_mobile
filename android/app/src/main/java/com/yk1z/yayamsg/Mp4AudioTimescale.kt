package com.yk1z.yayamsg

import android.util.Log
import java.io.File
import java.io.RandomAccessFile
import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * Normalizes the audio track time scale of an MP4 produced by Media3 [Mp4Muxer]/[MediaMuxer].
 *
 * Both Android muxers write AAC audio with a fixed 48 kHz media timescale even when the AAC
 * stream is 44.1 kHz.  A 1024-sample AAC access unit is 1114.56 ticks at 48 kHz, which the muxer
 * rounds to 1115 ticks; over a 30-minute replay this accumulates to roughly 0.5–0.8 seconds of
 * audio drift.  The MP4 sample table (`stts`) is rewritten in the source sample-rate timescale
 * (1024 ticks/frame), without changing any box sizes or chunk offsets.
 */
internal object Mp4AudioTimescale {
  private const val TAG = "HlsAudioTimescale"
  private const val MAX_STTS_ENTRIES = 1_000_000

  private data class Box(
    val type: String,
    val offset: Long,
    val size: Long,
    val header: Long,
  ) {
    val payload: Long get() = offset + header
    val end: Long get() = offset + size
  }

  private data class ElstMediaTimePatch(
    val offset: Long,
    val is64Bit: Boolean,
    val newMediaTime: Long,
  )

  fun normalize(file: File, sampleRate: Int): Boolean {
    if (sampleRate <= 0 || !file.isFile) return false
    return try {
      RandomAccessFile(file, "rw").use { raf ->
        val moov = findBox(raf, 0L, raf.length(), "moov") ?: return false
        var changed = false
        for (trak in findBoxes(raf, moov.payload, moov.end, "trak")) {
          val mdia = findBox(raf, trak.payload, trak.end, "mdia") ?: continue
          val hdlr = findBox(raf, mdia.payload, mdia.end, "hdlr") ?: continue
          if (hdlr.end - hdlr.payload < 12L) continue
          raf.seek(hdlr.payload + 8L)
          val handler = readFourCC(raf)
          if (handler != "soun") continue

          val mdhd = findBox(raf, mdia.payload, mdia.end, "mdhd") ?: continue
          val minf = findBox(raf, mdia.payload, mdia.end, "minf") ?: continue
          val stbl = findBox(raf, minf.payload, minf.end, "stbl") ?: continue
          val stts = findBox(raf, stbl.payload, stbl.end, "stts") ?: continue

          if (mdhd.end - mdhd.payload < 4L) continue
          raf.seek(mdhd.payload)
          val version = raf.readUnsignedByte()
          if (version != 0 && version != 1) continue
          val minMdhdPayload = if (version == 1) 32L else 20L
          if (mdhd.end - mdhd.payload < minMdhdPayload) continue

          val timescaleOffset = mdhd.payload + if (version == 1) 20L else 12L
          raf.seek(timescaleOffset)
          val oldTimescale = readUInt32(raf)
          if (oldTimescale <= 0L || oldTimescale == sampleRate.toLong()) continue

          if (stts.end - stts.payload < 8L) continue
          raf.seek(stts.payload)
          val sttsVersion = raf.readUnsignedByte()
          raf.skipBytes(3)
          val entryCount = readUInt32(raf)
          if (
            sttsVersion != 0 ||
            entryCount <= 0L ||
            entryCount > MAX_STTS_ENTRIES ||
            stts.payload + 8L + entryCount * 8L > stts.end
          ) {
            continue
          }

          // Inspect optional edts -> elst before any write; positive media_time is expressed in the
          // track media timescale and must scale with mdhd.timescale (empty edits -1 and 0 stay intact).
          val elstPatches = readElstPatches(raf, trak, oldTimescale, sampleRate) ?: continue

          raf.seek(stts.payload + 8L)
          val entries = ArrayList<Pair<Long, Long>>(entryCount.toInt())
          val frameTicks = (1024.0 * oldTimescale / sampleRate.toDouble()).roundToLong()
          var newDuration = 0L
          for (i in 0 until entryCount.toInt()) {
            val count = readUInt32(raf)
            val delta = readUInt32(raf)
            val newDelta = if (abs(delta - frameTicks) <= 1L) {
              1024L
            } else {
              (delta.toDouble() * sampleRate.toDouble() / oldTimescale.toDouble()).roundToLong()
                .coerceAtLeast(1L)
            }
            entries.add(count to newDelta)
            newDuration += count * newDelta
          }

          raf.seek(stts.payload + 8L)
          for ((count, delta) in entries) {
            writeUInt32(raf, count)
            writeUInt32(raf, delta)
          }

          for (patch in elstPatches) {
            raf.seek(patch.offset)
            if (patch.is64Bit) {
              raf.writeLong(patch.newMediaTime)
            } else {
              raf.writeInt(patch.newMediaTime.toInt())
            }
          }

          raf.seek(timescaleOffset)
          writeUInt32(raf, sampleRate.toLong())
          val durationOffset = timescaleOffset + 4L
          if (version == 1) {
            raf.seek(durationOffset)
            raf.writeLong(newDuration)
          } else {
            raf.seek(durationOffset)
            writeUInt32(raf, newDuration.coerceAtMost(0xFFFF_FFFFL))
          }
          changed = true
        }
        if (changed) logInfo("normalized audio timescale to $sampleRate Hz")
        changed
      }
    } catch (t: Throwable) {
      logWarn("audio timescale normalization skipped: ${t.message}")
      false
    }
  }

  /** Reads and validates optional edts/elst patches; returns null when elst is malformed. */
  private fun readElstPatches(
    raf: RandomAccessFile,
    trak: Box,
    oldTimescale: Long,
    sampleRate: Int,
  ): List<ElstMediaTimePatch>? {
    val edts = findBox(raf, trak.payload, trak.end, "edts") ?: return emptyList()
    val elst = findBox(raf, edts.payload, edts.end, "elst") ?: return emptyList()
    if (elst.end - elst.payload < 8L) return null
    raf.seek(elst.payload)
    val elstVersion = raf.readUnsignedByte()
    if (elstVersion != 0 && elstVersion != 1) return null
    raf.skipBytes(3)
    val elstCount = readUInt32(raf)
    if (elstCount > MAX_STTS_ENTRIES) return null
    val entrySize = if (elstVersion == 1) 20L else 12L
    if (elst.payload + 8L + elstCount * entrySize > elst.end) return null

    val patches = ArrayList<ElstMediaTimePatch>()
    for (i in 0 until elstCount.toInt()) {
      val entryOffset = elst.payload + 8L + i.toLong() * entrySize
      if (elstVersion == 1) {
        val mediaTimeOffset = entryOffset + 8L
        raf.seek(mediaTimeOffset)
        val mediaTime = raf.readLong()
        if (mediaTime > 0L) {
          val scaled = (mediaTime.toDouble() * sampleRate.toDouble() / oldTimescale.toDouble())
            .roundToLong()
            .coerceAtLeast(1L)
          patches.add(ElstMediaTimePatch(mediaTimeOffset, is64Bit = true, newMediaTime = scaled))
        }
      } else {
        val mediaTimeOffset = entryOffset + 4L
        raf.seek(mediaTimeOffset)
        val mediaTime = raf.readInt().toLong()
        if (mediaTime > 0L) {
          val scaled = (mediaTime.toDouble() * sampleRate.toDouble() / oldTimescale.toDouble())
            .roundToLong()
            .coerceIn(1L, Int.MAX_VALUE.toLong())
          patches.add(ElstMediaTimePatch(mediaTimeOffset, is64Bit = false, newMediaTime = scaled))
        }
      }
    }
    return patches
  }

  private fun logInfo(msg: String) {
    try {
      Log.i(TAG, msg)
    } catch (_: Throwable) {
    }
  }

  private fun logWarn(msg: String) {
    try {
      Log.w(TAG, msg)
    } catch (_: Throwable) {
    }
  }

  private fun findBox(raf: RandomAccessFile, start: Long, end: Long, type: String): Box? =
    findBoxes(raf, start, end, type).firstOrNull()

  private fun findBoxes(raf: RandomAccessFile, start: Long, end: Long, type: String): List<Box> {
    val out = ArrayList<Box>()
    var pos = start
    while (pos + 8L <= end) {
      raf.seek(pos)
      val size32 = readUInt32(raf)
      val boxType = readFourCC(raf)
      val header: Long
      val size: Long
      when {
        size32 == 1L -> {
          size = raf.readLong()
          header = 16L
        }
        size32 == 0L -> {
          size = end - pos
          header = 8L
        }
        else -> {
          size = size32
          header = 8L
        }
      }
      if (size < header || pos + size > end) break
      val box = Box(boxType, pos, size, header)
      if (boxType == type) out.add(box)
      pos += size
    }
    return out
  }

  private fun readFourCC(raf: RandomAccessFile): String {
    val bytes = ByteArray(4)
    raf.readFully(bytes)
    return String(bytes, Charsets.US_ASCII)
  }

  private fun readUInt32(raf: RandomAccessFile): Long =
    raf.readInt().toLong() and 0xFFFF_FFFFL

  private fun writeUInt32(raf: RandomAccessFile, value: Long) {
    raf.writeInt((value and 0xFFFF_FFFFL).toInt())
  }
}
