package com.yk1z.yayamsg

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.io.RandomAccessFile

class Mp4AudioTimescaleTest {
  @get:Rule
  val tempFolder = TemporaryFolder()

  private fun box(type: String, payload: ByteArray): ByteArray {
    val out = ByteArrayOutputStream(8 + payload.size)
    val data = DataOutputStream(out)
    data.writeInt(8 + payload.size)
    data.write(type.toByteArray(Charsets.US_ASCII), 0, 4)
    data.write(payload)
    data.flush()
    return out.toByteArray()
  }

  private fun fullBox(type: String, version: Int, flags: Int = 0, body: (DataOutputStream) -> Unit): ByteArray {
    val bodyOut = ByteArrayOutputStream()
    val data = DataOutputStream(bodyOut)
    data.writeByte(version and 0xFF)
    data.writeByte((flags ushr 16) and 0xFF)
    data.writeByte((flags ushr 8) and 0xFF)
    data.writeByte(flags and 0xFF)
    body(data)
    data.flush()
    return box(type, bodyOut.toByteArray())
  }

  private fun mdhdBox(version: Int, timescale: Long, duration: Long): ByteArray =
    fullBox("mdhd", version) { d ->
      if (version == 1) {
        d.writeLong(0L)
        d.writeLong(0L)
        d.writeInt(timescale.toInt())
        d.writeLong(duration)
      } else {
        d.writeInt(0)
        d.writeInt(0)
        d.writeInt(timescale.toInt())
        d.writeInt(duration.toInt())
      }
      d.writeShort(0x55C4)
      d.writeShort(0)
    }

  private fun hdlrBox(handler: String): ByteArray =
    fullBox("hdlr", 0) { d ->
      d.writeInt(0)
      d.write(handler.toByteArray(Charsets.US_ASCII), 0, 4)
      d.writeInt(0)
      d.writeInt(0)
      d.writeInt(0)
    }

  private fun sttsBox(entries: List<Pair<Int, Int>>, claimedCount: Int = entries.size): ByteArray =
    fullBox("stts", 0) { d ->
      d.writeInt(claimedCount)
      for ((count, delta) in entries) {
        d.writeInt(count)
        d.writeInt(delta)
      }
    }

  private data class ElstRow(
    val segmentDuration: Long,
    val mediaTime: Long,
    val rateInt: Int = 1,
    val rateFrac: Int = 0,
  )

  private fun elstBox(version: Int, rows: List<ElstRow>): ByteArray =
    fullBox("elst", version) { d ->
      d.writeInt(rows.size)
      for (row in rows) {
        if (version == 1) {
          d.writeLong(row.segmentDuration)
          d.writeLong(row.mediaTime)
        } else {
          d.writeInt(row.segmentDuration.toInt())
          d.writeInt(row.mediaTime.toInt())
        }
        d.writeShort(row.rateInt)
        d.writeShort(row.rateFrac)
      }
    }

  private fun concat(vararg chunks: ByteArray): ByteArray {
    val out = ByteArrayOutputStream()
    for (c in chunks) out.write(c)
    return out.toByteArray()
  }

  private fun buildTrack(
    handler: String,
    mdhdVersion: Int,
    timescale: Long,
    duration: Long,
    stts: ByteArray,
    edts: ByteArray = ByteArray(0),
    trailingStblBoxes: ByteArray = ByteArray(0),
  ): ByteArray {
    val stbl = box("stbl", concat(stts, trailingStblBoxes))
    val minf = box("minf", stbl)
    val mdia = box("mdia", concat(mdhdBox(mdhdVersion, timescale, duration), hdlrBox(handler), minf))
    return box("trak", concat(edts, mdia))
  }

  private fun writeTempMp4(name: String, vararg traks: ByteArray): File {
    val ftyp = box("ftyp", "isom".toByteArray(Charsets.US_ASCII))
    val moov = box("moov", concat(*traks))
    val file = tempFolder.newFile(name)
    file.writeBytes(concat(ftyp, moov))
    return file
  }

  private fun readIntAt(file: File, offset: Long): Int =
    RandomAccessFile(file, "r").use { raf ->
      raf.seek(offset)
      raf.readInt()
    }

  private fun readLongAt(file: File, offset: Long): Long =
    RandomAccessFile(file, "r").use { raf ->
      raf.seek(offset)
      raf.readLong()
    }

  private fun findByteSequenceOffset(haystack: ByteArray, needle: String): Long {
    val target = needle.toByteArray(Charsets.US_ASCII)
    for (i in 0..(haystack.size - target.size)) {
      var matched = true
      for (j in target.indices) {
        if (haystack[i + j] != target[j]) {
          matched = false
          break
        }
      }
      if (matched) return i.toLong()
    }
    return -1L
  }

  @Test
  fun `normalizes 48kHz audio stts and preserves sibling video track`() {
    val audioTrak = buildTrack(
      handler = "soun",
      mdhdVersion = 0,
      timescale = 48_000L,
      duration = 48_000L,
      stts = sttsBox(listOf(5 to 1114, 10 to 1115, 1 to 24_000)),
    )
    val videoTrak = buildTrack(
      handler = "vide",
      mdhdVersion = 0,
      timescale = 90_000L,
      duration = 270_000L,
      stts = sttsBox(listOf(90 to 3000)),
    )
    val mp4 = writeTempMp4("norm_v0.mp4", videoTrak, audioTrak)

    assertTrue(Mp4AudioTimescale.normalize(mp4, 44_100))

    val bytes = mp4.readBytes()
    val videoOffset = findByteSequenceOffset(bytes, "vide")
    assertTrue(videoOffset > 0)
    // First mdhd/stts belong to video and must stay untouched.
    val videoMdhdStart = findByteSequenceOffset(bytes, "mdhd")
    assertEquals(90_000, readIntAt(mp4, videoMdhdStart + 16L))
    assertEquals(270_000, readIntAt(mp4, videoMdhdStart + 20L))

    // Second mdhd & second stts belong to audio.
    val secondMdhd = bytes.let {
      val first = findByteSequenceOffset(it, "mdhd").toInt() + 4
      first + findByteSequenceOffset(it.copyOfRange(first, it.size), "mdhd")
    }
    assertEquals(44_100, readIntAt(mp4, secondMdhd + 16L))
    // 5*1024 + 10*1024 + 1*22050 = 37410
    assertEquals(37_410, readIntAt(mp4, secondMdhd + 20L))

    val secondStts = bytes.let {
      val first = findByteSequenceOffset(it, "stts").toInt() + 4
      first + findByteSequenceOffset(it.copyOfRange(first, it.size), "stts")
    }
    assertEquals(5, readIntAt(mp4, secondStts + 12L))
    assertEquals(1024, readIntAt(mp4, secondStts + 16L))
    assertEquals(10, readIntAt(mp4, secondStts + 20L))
    assertEquals(1024, readIntAt(mp4, secondStts + 24L))
    assertEquals(1, readIntAt(mp4, secondStts + 28L))
    assertEquals(22_050, readIntAt(mp4, secondStts + 32L))
  }

  @Test
  fun `supports mdhd version 1 and scales positive elst media time only`() {
    val edtsV0 = box(
      "edts",
      elstBox(
        version = 0,
        rows = listOf(
          ElstRow(segmentDuration = 1000L, mediaTime = -1L),
          ElstRow(segmentDuration = 2000L, mediaTime = 0L),
          ElstRow(segmentDuration = 3000L, mediaTime = 4800L),
        ),
      ),
    )
    val audioTrakV1 = buildTrack(
      handler = "soun",
      mdhdVersion = 1,
      timescale = 48_000L,
      duration = 96_000L,
      stts = sttsBox(listOf(4 to 1115)),
      edts = edtsV0,
    )
    val mp4 = writeTempMp4("norm_v1_elst0.mp4", audioTrakV1)

    assertTrue(Mp4AudioTimescale.normalize(mp4, 44_100))

    val bytes = mp4.readBytes()
    val mdhdOff = findByteSequenceOffset(bytes, "mdhd")
    assertEquals(44_100, readIntAt(mp4, mdhdOff + 24L))
    assertEquals(4_096L, readLongAt(mp4, mdhdOff + 28L))

    val elstOff = findByteSequenceOffset(bytes, "elst")
    // Row 0: segmentDuration untouched, mediaTime == -1 untouched
    assertEquals(1000, readIntAt(mp4, elstOff + 12L))
    assertEquals(-1, readIntAt(mp4, elstOff + 16L))
    // Row 1: mediaTime == 0 untouched
    assertEquals(2000, readIntAt(mp4, elstOff + 24L))
    assertEquals(0, readIntAt(mp4, elstOff + 28L))
    // Row 2: segmentDuration untouched, mediaTime 4800 * 44100 / 48000 = 4410
    assertEquals(3000, readIntAt(mp4, elstOff + 36L))
    assertEquals(4410, readIntAt(mp4, elstOff + 40L))
  }

  @Test
  fun `scales positive 64-bit elst v1 media time`() {
    val edtsV1 = box(
      "edts",
      elstBox(
        version = 1,
        rows = listOf(ElstRow(segmentDuration = 5000L, mediaTime = 96_000L)),
      ),
    )
    val audioTrak = buildTrack(
      handler = "soun",
      mdhdVersion = 0,
      timescale = 48_000L,
      duration = 48_000L,
      stts = sttsBox(listOf(2 to 1115)),
      edts = edtsV1,
    )
    val mp4 = writeTempMp4("elst_v1.mp4", audioTrak)

    assertTrue(Mp4AudioTimescale.normalize(mp4, 44_100))

    val bytes = mp4.readBytes()
    val elstOff = findByteSequenceOffset(bytes, "elst")
    assertEquals(5000L, readLongAt(mp4, elstOff + 12L))
    assertEquals(88_200L, readLongAt(mp4, elstOff + 20L))
  }

  @Test
  fun `skips already normalized track without modifying bytes`() {
    val audioTrak = buildTrack(
      handler = "soun",
      mdhdVersion = 0,
      timescale = 44_100L,
      duration = 10_240L,
      stts = sttsBox(listOf(10 to 1024)),
    )
    val mp4 = writeTempMp4("already_44100.mp4", audioTrak)
    val original = mp4.readBytes()

    assertFalse(Mp4AudioTimescale.normalize(mp4, 44_100))
    assertArrayEquals(original, mp4.readBytes())
  }

  @Test
  fun `rejects truncated stts whose entryCount exceeds box size without corrupting next box`() {
    val sentinelStsz = fullBox("stsz", 0) { d ->
      d.writeInt(0)
      d.writeInt(1)
      d.writeInt(0x12345678)
    }
    // Claims 5 entries while only 1 entry (8 bytes) exists inside stts box.
    val malformedStts = sttsBox(listOf(1 to 1115), claimedCount = 5)
    val audioTrak = buildTrack(
      handler = "soun",
      mdhdVersion = 0,
      timescale = 48_000L,
      duration = 48_000L,
      stts = malformedStts,
      trailingStblBoxes = sentinelStsz,
    )
    val mp4 = writeTempMp4("truncated_stts.mp4", audioTrak)
    val original = mp4.readBytes()

    assertFalse(Mp4AudioTimescale.normalize(mp4, 44_100))
    assertArrayEquals(original, mp4.readBytes())
  }
}
