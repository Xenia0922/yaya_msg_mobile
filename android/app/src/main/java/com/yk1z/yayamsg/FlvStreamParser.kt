package com.yk1z.yayamsg

import java.io.EOFException
import java.io.InputStream

/**
 * Pure-Kotlin FLV audio demuxer and ISO 14496-3 AudioSpecificConfig parser.
 *
 * Used by the On-Mic recording service and single-connection stream hub so both
 * recording and ExoPlayer playback share clean FLV tag boundaries without
 * launching a second upstream connection or spawning an external remux binary.
 */
internal object FlvStreamParser {
  const val TAG_TYPE_AUDIO = 8
  const val TAG_TYPE_VIDEO = 9
  const val TAG_TYPE_SCRIPT = 18

  const val SOUND_FORMAT_MP3 = 2
  const val SOUND_FORMAT_AAC = 10

  const val AAC_PACKET_TYPE_SEQUENCE_HEADER = 0
  const val AAC_PACKET_TYPE_RAW = 1

  private const val FLV_HEADER_SIZE = 9
  private const val TAG_HEADER_SIZE = 11
  private const val PREV_TAG_SIZE_BYTES = 4
  private const val MAX_TAG_PAYLOAD_BYTES = 8 * 1024 * 1024

  private val ASC_SAMPLE_RATES = intArrayOf(
    96_000,
    88_200,
    64_000,
    48_000,
    44_100,
    32_000,
    24_000,
    22_050,
    16_000,
    12_000,
    11_025,
    8_000,
    7_350,
  )

  private val FLV_MP3_SAMPLE_RATES = intArrayOf(5_512, 11_025, 22_050, 44_100)

  private val CHANNEL_COUNTS = intArrayOf(0, 1, 2, 3, 4, 5, 6, 8)

  /** Canonical audio-only FLV header + PreviousTagSize0(0), safe to feed FlvExtractor. */
  val AUDIO_ONLY_FLV_PREAMBLE: ByteArray = byteArrayOf(
    'F'.code.toByte(),
    'L'.code.toByte(),
    'V'.code.toByte(),
    0x01,
    0x04, // audio present, video absent
    0x00,
    0x00,
    0x00,
    0x09, // header length = 9
    0x00,
    0x00,
    0x00,
    0x00, // PreviousTagSize0 = 0
  )

  data class AacConfig(
    val audioObjectType: Int,
    val sampleRate: Int,
    val channelCount: Int,
    val codecs: String,
    val rawBytes: ByteArray,
    val frameSamples: Int,
  ) {
    fun sameStreamFormat(other: AacConfig?): Boolean {
      if (other == null) return false
      return audioObjectType == other.audioObjectType &&
        sampleRate == other.sampleRate &&
        channelCount == other.channelCount
    }
  }

  sealed class ParsedTag {
    abstract val rawTagBytes: ByteArray
    abstract val timestampMs: Long

    data class Script(
      override val rawTagBytes: ByteArray,
      override val timestampMs: Long,
      val payload: ByteArray,
    ) : ParsedTag()

    data class AacSequenceHeader(
      override val rawTagBytes: ByteArray,
      override val timestampMs: Long,
      val config: AacConfig,
    ) : ParsedTag()

    data class AacFrame(
      override val rawTagBytes: ByteArray,
      override val timestampMs: Long,
      val frameBytes: ByteArray,
    ) : ParsedTag()

    data class Mp3Frame(
      override val rawTagBytes: ByteArray,
      override val timestampMs: Long,
      val sampleRate: Int,
      val channelCount: Int,
      val frameBytes: ByteArray,
    ) : ParsedTag()

    data class OtherAudio(
      override val rawTagBytes: ByteArray,
      override val timestampMs: Long,
      val soundFormat: Int,
      val payload: ByteArray,
    ) : ParsedTag()

    data class Video(
      override val rawTagBytes: ByteArray,
      override val timestampMs: Long,
    ) : ParsedTag()
  }

  private class BitReader(private val data: ByteArray) {
    private var bytePos = 0
    private var bitOffset = 0

    fun bitsLeft(): Int = (data.size - bytePos) * 8 - bitOffset

    fun readBits(count: Int): Int {
      if (count <= 0) return 0
      if (count > 31 || bitsLeft() < count) throw IllegalArgumentException("Truncated AudioSpecificConfig")
      var value = 0
      var remaining = count
      while (remaining > 0) {
        val currentByte = data[bytePos].toInt() and 0xFF
        val availableInByte = 8 - bitOffset
        val take = minOf(remaining, availableInByte)
        val shift = availableInByte - take
        val mask = (1 shl take) - 1
        value = (value shl take) or ((currentByte ushr shift) and mask)
        bitOffset += take
        if (bitOffset == 8) {
          bitOffset = 0
          bytePos++
        }
        remaining -= take
      }
      return value
    }
  }

  fun parseAacAudioSpecificConfig(raw: ByteArray): AacConfig? {
    if (raw.size < 2) return null
    return try {
      val reader = BitReader(raw)
      var aot = readAudioObjectType(reader)
      val sampleRate = readSamplingFrequency(reader) ?: return null
      val channelCfg = reader.readBits(4)
      val channels = resolveChannels(channelCfg) ?: return null

      var outSampleRate = sampleRate
      var outAot = aot
      // SBR / PS extensions signal doubled output frequency when parsed cleanly.
      if ((aot == 5 || aot == 29) && reader.bitsLeft() >= 9) {
        val extSampleRate = readSamplingFrequency(reader)
        val coreAot = readAudioObjectType(reader)
        if (extSampleRate != null && extSampleRate > 0) {
          outSampleRate = extSampleRate
          if (coreAot == 22 && reader.bitsLeft() >= 4) {
            reader.readBits(4)
          }
          outAot = aot
        }
      }

      val isSbr = outAot == 5 || outAot == 29
      AacConfig(
        audioObjectType = outAot,
        sampleRate = outSampleRate,
        channelCount = channels,
        codecs = "mp4a.40.$outAot",
        rawBytes = raw.copyOf(),
        frameSamples = if (isSbr && outSampleRate > sampleRate) 2048 else 1024,
      )
    } catch (_: Throwable) {
      null
    }
  }

  private fun readAudioObjectType(reader: BitReader): Int {
    val first = reader.readBits(5)
    return if (first == 31) 32 + reader.readBits(6) else first
  }

  private fun readSamplingFrequency(reader: BitReader): Int? {
    val idx = reader.readBits(4)
    return when {
      idx == 15 -> if (reader.bitsLeft() >= 24) reader.readBits(24).takeIf { it > 0 } else null
      idx in ASC_SAMPLE_RATES.indices -> ASC_SAMPLE_RATES[idx]
      else -> null
    }
  }

  private fun resolveChannels(channelCfg: Int): Int? = when {
    channelCfg in 1 until CHANNEL_COUNTS.size -> CHANNEL_COUNTS[channelCfg]
    else -> null
  }

  /** Build canonical FLV file header bytes (`F L V 1 flags offset(9) prevTagSize0(0)`). */
  fun buildFlvPreamble(hasAudio: Boolean = true, hasVideo: Boolean = false): ByteArray {
    val flags = (if (hasAudio) 0x04 else 0) or (if (hasVideo) 0x01 else 0)
    return AUDIO_ONLY_FLV_PREAMBLE.copyOf().apply { this[4] = flags.toByte() }
  }

  /** Build a complete FLV tag packet `[11B header][payload][4B PreviousTagSize]`. */
  fun buildFlvTagBytes(tagType: Int, timestampMs: Long, payload: ByteArray): ByteArray {
    val dataSize = payload.size
    val prevTagSize = TAG_HEADER_SIZE + dataSize
    val out = ByteArray(prevTagSize + PREV_TAG_SIZE_BYTES)
    out[0] = (tagType and 0x1F).toByte()
    out[1] = ((dataSize ushr 16) and 0xFF).toByte()
    out[2] = ((dataSize ushr 8) and 0xFF).toByte()
    out[3] = (dataSize and 0xFF).toByte()
    out[4] = ((timestampMs ushr 16) and 0xFF).toByte()
    out[5] = ((timestampMs ushr 8) and 0xFF).toByte()
    out[6] = (timestampMs and 0xFF).toByte()
    out[7] = ((timestampMs ushr 24) and 0xFF).toByte()
    // bytes 8..10 = StreamID (always 0)
    System.arraycopy(payload, 0, out, TAG_HEADER_SIZE, dataSize)
    val ptsOff = prevTagSize
    out[ptsOff] = ((prevTagSize ushr 24) and 0xFF).toByte()
    out[ptsOff + 1] = ((prevTagSize ushr 16) and 0xFF).toByte()
    out[ptsOff + 2] = ((prevTagSize ushr 8) and 0xFF).toByte()
    out[ptsOff + 3] = (prevTagSize and 0xFF).toByte()
    return out
  }

  /**
   * Streams and parses FLV tags from [input] until EOF or [shouldStop] returns true.
   *
   * @return number of tags read in this connection.
   */
  fun readStream(
    input: InputStream,
    shouldStop: () -> Boolean = { false },
    onPreamble: (ByteArray) -> Unit = {},
    onTag: (ParsedTag) -> Unit,
  ): Long {
    val header = ByteArray(FLV_HEADER_SIZE)
    readExact(input, header, 0, FLV_HEADER_SIZE, allowCleanEofAtStart = false)
    if (header[0] != 'F'.code.toByte() || header[1] != 'L'.code.toByte() || header[2] != 'V'.code.toByte()) {
      throw IllegalStateException("无效 FLV 头：非 FLV 流")
    }
    val dataOffset =
      ((header[5].toInt() and 0xFF) shl 24) or
        ((header[6].toInt() and 0xFF) shl 16) or
        ((header[7].toInt() and 0xFF) shl 8) or
        (header[8].toInt() and 0xFF)
    if (dataOffset > FLV_HEADER_SIZE) {
      val extra = ByteArray(dataOffset - FLV_HEADER_SIZE)
      readExact(input, extra, 0, extra.size, allowCleanEofAtStart = false)
    }
    val prevSize0 = ByteArray(PREV_TAG_SIZE_BYTES)
    readExact(input, prevSize0, 0, PREV_TAG_SIZE_BYTES, allowCleanEofAtStart = false)

    onPreamble(AUDIO_ONLY_FLV_PREAMBLE.copyOf())

    var tagsRead = 0L
    val tagHeader = ByteArray(TAG_HEADER_SIZE)
    val prevTagTrailer = ByteArray(PREV_TAG_SIZE_BYTES)

    while (!shouldStop()) {
      val gotHeader = readExactOrCleanEof(input, tagHeader, TAG_HEADER_SIZE)
      if (!gotHeader) break

      val tagType = tagHeader[0].toInt() and 0x1F
      val dataSize =
        ((tagHeader[1].toInt() and 0xFF) shl 16) or
          ((tagHeader[2].toInt() and 0xFF) shl 8) or
          (tagHeader[3].toInt() and 0xFF)
      if (dataSize < 0 || dataSize > MAX_TAG_PAYLOAD_BYTES) {
        throw IllegalStateException("异常 FLV Tag 大小: $dataSize")
      }
      val timestampMs =
        (((tagHeader[7].toLong() and 0xFF) shl 24) or
          ((tagHeader[4].toLong() and 0xFF) shl 16) or
          ((tagHeader[5].toLong() and 0xFF) shl 8) or
          (tagHeader[6].toLong() and 0xFF)) and 0xFFFFFFFFL

      val payload = ByteArray(dataSize)
      if (dataSize > 0) {
        readExact(input, payload, 0, dataSize, allowCleanEofAtStart = false)
      }
      readExact(input, prevTagTrailer, 0, PREV_TAG_SIZE_BYTES, allowCleanEofAtStart = false)

      tagsRead++
      if (dataSize == 0) continue

      val parsed = parseTagPayload(tagHeader, payload, prevTagTrailer, tagType, timestampMs)
      if (parsed != null) onTag(parsed)
    }
    return tagsRead
  }

  private fun parseTagPayload(
    tagHeader: ByteArray,
    payload: ByteArray,
    prevTagTrailer: ByteArray,
    tagType: Int,
    timestampMs: Long,
  ): ParsedTag? {
    fun assembleRaw(): ByteArray {
      val raw = ByteArray(TAG_HEADER_SIZE + payload.size + PREV_TAG_SIZE_BYTES)
      System.arraycopy(tagHeader, 0, raw, 0, TAG_HEADER_SIZE)
      System.arraycopy(payload, 0, raw, TAG_HEADER_SIZE, payload.size)
      System.arraycopy(prevTagTrailer, 0, raw, TAG_HEADER_SIZE + payload.size, PREV_TAG_SIZE_BYTES)
      return raw
    }

    return when (tagType) {
      TAG_TYPE_SCRIPT -> ParsedTag.Script(assembleRaw(), timestampMs, payload)
      TAG_TYPE_VIDEO -> ParsedTag.Video(ByteArray(0), timestampMs)
      TAG_TYPE_AUDIO -> {
        val headerByte = payload[0].toInt() and 0xFF
        val soundFormat = (headerByte ushr 4) and 0x0F
        when (soundFormat) {
          SOUND_FORMAT_AAC -> {
            if (payload.size < 2) return null
            val packetType = payload[1].toInt() and 0xFF
            val body = payload.copyOfRange(2, payload.size)
            when (packetType) {
              AAC_PACKET_TYPE_SEQUENCE_HEADER -> {
                val cfg = parseAacAudioSpecificConfig(body) ?: return null
                ParsedTag.AacSequenceHeader(assembleRaw(), timestampMs, cfg)
              }
              AAC_PACKET_TYPE_RAW -> {
                if (body.isEmpty()) return null
                ParsedTag.AacFrame(assembleRaw(), timestampMs, body)
              }
              else -> null
            }
          }
          SOUND_FORMAT_MP3 -> {
            if (payload.size < 2) return null
            val rateIdx = (headerByte ushr 2) and 0x03
            val channels = if ((headerByte and 0x01) != 0) 2 else 1
            ParsedTag.Mp3Frame(
              rawTagBytes = assembleRaw(),
              timestampMs = timestampMs,
              sampleRate = FLV_MP3_SAMPLE_RATES[rateIdx],
              channelCount = channels,
              frameBytes = payload.copyOfRange(1, payload.size),
            )
          }
          else -> {
            val body = if (payload.size > 1) payload.copyOfRange(1, payload.size) else ByteArray(0)
            ParsedTag.OtherAudio(assembleRaw(), timestampMs, soundFormat, body)
          }
        }
      }
      else -> null
    }
  }

  private fun readExactOrCleanEof(input: InputStream, dest: ByteArray, length: Int): Boolean {
    var offset = 0
    while (offset < length) {
      val n = input.read(dest, offset, length - offset)
      if (n < 0) {
        if (offset == 0) return false
        throw EOFException("Unexpected EOF after $offset/$length bytes")
      }
      offset += n
    }
    return true
  }

  private fun readExact(
    input: InputStream,
    dest: ByteArray,
    offsetStart: Int,
    length: Int,
    allowCleanEofAtStart: Boolean,
  ) {
    var offset = 0
    while (offset < length) {
      val n = input.read(dest, offsetStart + offset, length - offset)
      if (n < 0) {
        if (allowCleanEofAtStart && offset == 0) throw EOFException("Clean EOF")
        throw EOFException("Unexpected EOF after $offset/$length bytes")
      }
      offset += n
    }
  }
}
