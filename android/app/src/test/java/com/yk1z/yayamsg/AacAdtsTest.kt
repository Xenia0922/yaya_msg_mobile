package com.yk1z.yayamsg

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class AacAdtsTest {
  private fun buildFrame(
    payload: ByteArray,
    sampleRateIndex: Int = 4, // 44100 Hz
    channelConfiguration: Int = 2,
    profile: Int = 1, // ADTS profile 1 = AAC LC
    protectionAbsent: Boolean = true,
    numberOfRawDataBlocks: Int = 0,
  ): ByteArray {
    val headerLength = if (protectionAbsent) 7 else 9
    val frameLength = headerLength + payload.size
    require(frameLength <= 0x1FFF) { "ADTS frame_length is a 13-bit field" }
    val out = ByteArray(frameLength)
    out[0] = 0xFF.toByte()
    out[1] = (0xF0 or (if (protectionAbsent) 0x01 else 0x00)).toByte()
    out[2] = (
      ((profile and 0x03) shl 6) or
        ((sampleRateIndex and 0x0F) shl 2) or
        ((channelConfiguration shr 2) and 0x01)
      ).toByte()
    out[3] = (
      ((channelConfiguration and 0x03) shl 6) or
        ((frameLength shr 11) and 0x03)
      ).toByte()
    out[4] = ((frameLength shr 3) and 0xFF).toByte()
    out[5] = (((frameLength and 0x07) shl 5) or 0x1F).toByte()
    out[6] = (0xFC or (numberOfRawDataBlocks and 0x03)).toByte()
    payload.copyInto(out, headerLength)
    return out
  }

  @Test
  fun `single ADTS frame yields one raw payload`() {
    val payload = byteArrayOf(1, 2, 3, 4, 5)
    val parsed = AacAdts.split(buildFrame(payload))

    assertNotNull(parsed)
    assertEquals(1, parsed!!.frameCount)
    assertArrayEquals(payload, parsed.frames[0].payload)
    assertEquals(44_100, parsed.sampleRate)
    assertEquals(4, parsed.samplingFrequencyIndex)
    assertEquals(2, parsed.channelConfiguration)
    assertEquals(1, parsed.profile)
    assertEquals(0, parsed.numberOfRawDataBlocks)
  }

  @Test
  fun `multiple concatenated frames are split in order`() {
    val payloads = listOf(
      byteArrayOf(0x11, 0x12),
      ByteArray(300) { it.toByte() },
      byteArrayOf(0x21),
    )
    var data = ByteArray(0)
    for (payload in payloads) {
      data += buildFrame(payload)
    }

    val parsed = AacAdts.split(data)

    assertNotNull(parsed)
    assertEquals(3, parsed!!.frameCount)
    payloads.forEachIndexed { index, payload ->
      assertArrayEquals(payload, parsed.frames[index].payload)
    }
  }

  @Test
  fun `protection absent zero uses 9 byte header with CRC`() {
    val payload = ByteArray(16) { (it + 1).toByte() }
    val frame = buildFrame(payload, protectionAbsent = false)

    val parsed = AacAdts.split(frame)

    assertNotNull(parsed)
    assertEquals(1, parsed!!.frameCount)
    assertArrayEquals(payload, parsed.frames[0].payload)
  }

  @Test
  fun `13-bit frame length is parsed across byte boundaries`() {
    val payload = ByteArray(3_000) { (it * 31).toByte() }
    val frame = buildFrame(payload)
    val declaredLength =
      ((frame[3].toInt() and 0x03) shl 11) or
        ((frame[4].toInt() and 0xFF) shl 3) or
        ((frame[5].toInt() and 0xE0) shr 5)
    assertEquals(3_007, declaredLength)

    val parsed = AacAdts.split(frame)

    assertNotNull(parsed)
    assertEquals(1, parsed!!.frameCount)
    assertEquals(3_000, parsed.frames[0].payload.size)
    assertArrayEquals(payload, parsed.frames[0].payload)
  }

  @Test
  fun `non ADTS data returns null`() {
    assertNull(AacAdts.split(ByteArray(0)))
    assertNull(AacAdts.split(byteArrayOf(0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06)))
    assertNull(AacAdts.split(ByteArray(64) { 0x55 }))
  }

  @Test
  fun `truncated ADTS frame returns null`() {
    val frame = buildFrame(ByteArray(32) { it.toByte() })

    assertNull(AacAdts.split(frame.copyOfRange(0, frame.size - 1)))
  }

  @Test
  fun `zero frame length returns null`() {
    val frame = buildFrame(byteArrayOf(1, 2, 3))
    frame[3] = (frame[3].toInt() and 0xFC).toByte()
    frame[4] = 0
    frame[5] = (frame[5].toInt() and 0x1F).toByte()

    assertNull(AacAdts.split(frame))
  }

  @Test
  fun `sampling frequency index maps to sample rate`() {
    val parsed = AacAdts.split(buildFrame(byteArrayOf(9), sampleRateIndex = 7))

    assertNotNull(parsed)
    assertEquals(22_050, parsed!!.sampleRate)
  }

  @Test
  fun `frame PTS advances 1024 samples per ADTS frame`() {
    val base = 1_000_000L
    assertEquals(base, AacAdts.framePtsUs(base, 0, 44_100))
    assertEquals(base + 23_219L, AacAdts.framePtsUs(base, 1, 44_100))
    assertEquals(base + 185_759L, AacAdts.framePtsUs(base, 8, 44_100))
    // Missing/zero sample rate falls back to 44100.
    assertEquals(base + 23_219L, AacAdts.framePtsUs(base, 1, 0))
  }
}
