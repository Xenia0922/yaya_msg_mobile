package com.yk1z.yayamsg

/**
 * AAC ADTS (ISO/IEC 13818-7) frame splitter.
 *
 * MediaExtractor may return a single sample for MPEG-TS audio that actually contains many
 * concatenated ADTS frames. MP4 stores raw AAC access units without ADTS headers, so the
 * remuxer uses this parser to split one ADTS sample into one payload per ADTS frame.
 *
 * The parser is deliberately strict: if the buffer does not start with a valid ADTS sync word
 * or any frame length is invalid/truncated, [split] returns null so the caller can keep the
 * previous single-sample behaviour instead of writing corrupt data.
 */
object AacAdts {
  /** Every AAC access unit decodes 1024 PCM samples (ISO/IEC 14496-3). */
  const val FRAME_SAMPLES = 1024

  /** Used when MediaFormat does not expose KEY_SAMPLE_RATE. */
  const val DEFAULT_SAMPLE_RATE = 44_100

  const val MICROS_PER_SECOND = 1_000_000L

  private const val MIN_HEADER_LENGTH = 7
  private const val CRC_LENGTH = 2

  /** ISO/IEC 13818-7 sampling_frequency_index table (indices 0..12; 13..15 are reserved). */
  private val SAMPLE_RATES = intArrayOf(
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

  /** One ADTS frame with its ADTS header (and optional CRC / block table) removed. */
  data class Frame(val payload: ByteArray)

  /**
   * Presentation timestamp of [frameIndex] inside one ADTS sample, in microseconds.
   * Every AAC frame carries 1024 samples, so consecutive frames advance by 1024 / sampleRate.
   */
  fun framePtsUs(rawPtsUs: Long, frameIndex: Int, sampleRate: Int): Long {
    val rate = if (sampleRate > 0) sampleRate else DEFAULT_SAMPLE_RATE
    return rawPtsUs + frameIndex.toLong() * FRAME_SAMPLES * MICROS_PER_SECOND / rate
  }

  data class Parsed(
    /** Payload of every ADTS frame in the source buffer, in stream order. */
    val frames: List<Frame>,
    /** Sampling rate from the first frame's sampling_frequency_index. */
    val sampleRate: Int,
    val samplingFrequencyIndex: Int,
    val channelConfiguration: Int,
    /** ADTS profile field: MPEG-4 AudioObjectType - 1 (AAC LC = 1). */
    val profile: Int,
    /** ADTS number_of_raw_data_blocks_in_frame; 0 for the usual one-access-unit frame. */
    val numberOfRawDataBlocks: Int,
  ) {
    val frameCount: Int get() = frames.size
  }

  /**
   * Splits [data] into ADTS frame payloads.
   *
   * @return parsed frames, or null when [data] is not a complete, valid ADTS buffer.
   */
  fun split(data: ByteArray): Parsed? {
    if (data.size < MIN_HEADER_LENGTH) return null
    val frames = ArrayList<Frame>()
    var offset = 0
    var sampleRate = 0
    var samplingFrequencyIndex = -1
    var channelConfiguration = 0
    var profile = 0
    var numberOfRawDataBlocks = 0

    while (offset < data.size) {
      if (offset + MIN_HEADER_LENGTH > data.size) return null
      val b0 = data[offset].toInt() and 0xFF
      val b1 = data[offset + 1].toInt() and 0xFF
      // syncword is 12 bits of 1; the two layer bits in b1 must be 0 for ADTS.
      if (b0 != 0xFF || (b1 and 0xF0) != 0xF0 || (b1 and 0x06) != 0) return null

      val protectionAbsent = (b1 and 0x01) != 0
      val b2 = data[offset + 2].toInt() and 0xFF
      val b3 = data[offset + 3].toInt() and 0xFF
      val b4 = data[offset + 4].toInt() and 0xFF
      val b5 = data[offset + 5].toInt() and 0xFF
      val b6 = data[offset + 6].toInt() and 0xFF

      val frameProfile = (b2 shr 6) and 0x03
      val freqIndex = (b2 shr 2) and 0x0F
      if (freqIndex >= SAMPLE_RATES.size) return null
      val channelConfig = ((b2 and 0x01) shl 2) or ((b3 shr 6) and 0x03)
      val frameLength = ((b3 and 0x03) shl 11) or (b4 shl 3) or ((b5 shr 5) and 0x07)
      val rawDataBlocks = b6 and 0x03

      // 7-byte fixed header, plus 2-byte CRC when protection_absent == 0. Multi-block frames
      // additionally carry `number_of_raw_data_blocks_in_frame` 16-bit block positions after
      // the CRC area — the CRC itself is not repeated here.
      var headerLength = MIN_HEADER_LENGTH + if (protectionAbsent) 0 else CRC_LENGTH
      if (rawDataBlocks > 0) {
        headerLength += rawDataBlocks * 2
      }
      if (frameLength <= headerLength || offset + frameLength > data.size) return null

      frames.add(Frame(data.copyOfRange(offset + headerLength, offset + frameLength)))
      if (frames.size == 1) {
        sampleRate = SAMPLE_RATES[freqIndex]
        samplingFrequencyIndex = freqIndex
        channelConfiguration = channelConfig
        profile = frameProfile
        numberOfRawDataBlocks = rawDataBlocks
      }
      offset += frameLength
    }

    if (frames.isEmpty()) return null
    return Parsed(
      frames = frames,
      sampleRate = sampleRate,
      samplingFrequencyIndex = samplingFrequencyIndex,
      channelConfiguration = channelConfiguration,
      profile = profile,
      numberOfRawDataBlocks = numberOfRawDataBlocks,
    )
  }
}
