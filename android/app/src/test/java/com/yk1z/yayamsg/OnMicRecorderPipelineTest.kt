package com.yk1z.yayamsg

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class OnMicRecorderPipelineTest {

  private fun buildMinimalAacLcAsc(freqIndex: Int = 4, channels: Int = 2): ByteArray {
    // audioObjectType = 2 (5 bits: 00010), freqIndex (4 bits), channelConfig (4 bits), 000 (3 bits)
    val b0 = ((2 shl 3) or ((freqIndex ushr 1) and 0x07)).toByte()
    val b1 = (((freqIndex and 0x01) shl 7) or ((channels and 0x0F) shl 3)).toByte()
    return byteArrayOf(b0, b1)
  }

  private fun buildAdtsFrame(freqIndex: Int, channelCfg: Int, payload: ByteArray): ByteArray {
    val frameLen = 7 + payload.size
    val hdr = ByteArray(7)
    hdr[0] = 0xFF.toByte()
    hdr[1] = 0xF1.toByte() // MPEG-4 ADTS, protection_absent = 1
    hdr[2] = (((1 shl 6) or ((freqIndex and 0x0F) shl 2) or ((channelCfg ushr 2) and 0x01))).toByte()
    hdr[3] = ((((channelCfg and 0x03) shl 6) or ((frameLen ushr 11) and 0x03))).toByte()
    hdr[4] = ((frameLen ushr 3) and 0xFF).toByte()
    hdr[5] = ((((frameLen and 0x07) shl 5) or 0x1F)).toByte()
    hdr[6] = 0xFC.toByte()
    return hdr + payload
  }

  private fun buildSyntheticFlvAacStream(
    frameCount: Int,
    stepMs: Long = 23L,
    startTsMs: Long = 0L,
    asc: ByteArray = buildMinimalAacLcAsc(freqIndex = 4, channels = 2),
  ): ByteArray {
    val out = ByteArrayOutputStream()
    out.write(FlvStreamParser.buildFlvPreamble(hasAudio = true, hasVideo = false))
    // Optional script metadata tag
    out.write(FlvStreamParser.buildFlvTagBytes(FlvStreamParser.TAG_TYPE_SCRIPT, startTsMs, byteArrayOf(0x02, 0x00, 0x02, 0x6F, 0x6E)))
    // AAC sequence header tag
    val seqPayload = byteArrayOf(0xAF.toByte(), 0x00) + asc
    out.write(FlvStreamParser.buildFlvTagBytes(FlvStreamParser.TAG_TYPE_AUDIO, startTsMs, seqPayload))

    // AAC raw access units (plus a stray video tag that should be skipped for pure-audio playback preamble)
    for (i in 0 until frameCount) {
      if (i == 1) {
        out.write(FlvStreamParser.buildFlvTagBytes(FlvStreamParser.TAG_TYPE_VIDEO, startTsMs + 10L, byteArrayOf(0x17, 0x00, 0x00, 0x00)))
      }
      val fakePayload = byteArrayOf(0xAF.toByte(), 0x01, 0x21, 0x10, (i and 0x7F).toByte(), 0x04, 0x00)
      out.write(
        FlvStreamParser.buildFlvTagBytes(
          FlvStreamParser.TAG_TYPE_AUDIO,
          startTsMs + i * stepMs,
          fakePayload,
        ),
      )
    }
    return out.toByteArray()
  }

  @Test
  fun `parseAacAudioSpecificConfig extracts AAC-LC and SBR configs accurately`() {
    val asc44kStereo = buildMinimalAacLcAsc(freqIndex = 4, channels = 2)
    val cfg = FlvStreamParser.parseAacAudioSpecificConfig(asc44kStereo)
    assertNotNull(cfg)
    assertEquals(2, cfg!!.audioObjectType)
    assertEquals(44_100, cfg.sampleRate)
    assertEquals(2, cfg.channelCount)
    assertEquals("mp4a.40.2", cfg.codecs)
    assertEquals(1024, cfg.frameSamples)

    val asc48kMono = buildMinimalAacLcAsc(freqIndex = 3, channels = 1)
    val cfg2 = FlvStreamParser.parseAacAudioSpecificConfig(asc48kMono)
    assertNotNull(cfg2)
    assertEquals(48_000, cfg2!!.sampleRate)
    assertEquals(1, cfg2.channelCount)
    assertTrue(cfg.sameStreamFormat(FlvStreamParser.parseAacAudioSpecificConfig(asc44kStereo)))
    assertFalse(cfg.sameStreamFormat(cfg2))

    // SBR HE-AAC: AOT=5 (00101), baseFreq=6 (24kHz -> 0110), ch=1 (0001), extFreq=3 (48kHz -> 0011), coreAOT=2 (00010)
    // bits: 00101 0110 0001 0011 00010 + pad(00) => 24 bits -> 0x2B 0x09 0x88 (actually 00101011 00001001 10001000)
    val sbrAsc = byteArrayOf(0x2B, 0x09, 0x88.toByte())
    val sbrCfg = FlvStreamParser.parseAacAudioSpecificConfig(sbrAsc)
    assertNotNull(sbrCfg)
    assertEquals(5, sbrCfg!!.audioObjectType)
    assertEquals(48_000, sbrCfg.sampleRate)
    assertEquals(1, sbrCfg.channelCount)
    assertEquals(2048, sbrCfg.frameSamples)

    assertNull(FlvStreamParser.parseAacAudioSpecificConfig(byteArrayOf(0x00)))
  }

  @Test
  fun `FlvStreamParser demuxes FLV AAC frames and matches AacAdts raw access unit payloads`() {
    val flvBytes = buildSyntheticFlvAacStream(frameCount = 12, stepMs = 23L, startTsMs = 1500L)
    val clock = AudioTimelineClock(nominalFrameDurationUs = 23_219L)

    var scriptCount = 0
    var videoCount = 0
    var seqCfg: FlvStreamParser.AacConfig? = null
    val extractedFrames = ArrayList<Pair<Long, ByteArray>>()

    FlvStreamParser.readStream(ByteArrayInputStream(flvBytes)) { tag ->
      when (tag) {
        is FlvStreamParser.ParsedTag.Script -> scriptCount++
        is FlvStreamParser.ParsedTag.Video -> videoCount++
        is FlvStreamParser.ParsedTag.AacSequenceHeader -> seqCfg = tag.config
        is FlvStreamParser.ParsedTag.AacFrame -> {
          val pts = clock.nextPtsUs(tag.timestampMs)
          extractedFrames.add(pts to tag.frameBytes)
        }
        else -> Unit
      }
    }

    assertEquals(1, scriptCount)
    assertEquals(1, videoCount)
    assertNotNull(seqCfg)
    assertEquals(44_100, seqCfg!!.sampleRate)
    assertEquals(12, extractedFrames.size)

    // Verify extracted raw AAC payloads round-trip cleanly with AacAdts (same format expected by Media3 Mp4Muxer/FragmentedMp4Muxer)
    val firstRaw = extractedFrames[0].second
    val adtsWrapped = buildAdtsFrame(freqIndex = 4, channelCfg = 2, payload = firstRaw)
    val parsedAdts = AacAdts.split(adtsWrapped)
    assertNotNull(parsedAdts)
    assertEquals(44_100, parsedAdts!!.sampleRate)
    assertArrayEquals(firstRaw, parsedAdts.frames[0].payload)
    assertTrue(extractedFrames.last().first > extractedFrames.first().first)
  }

  @Test
  fun `FlvStreamParser parses MP3 tags and rejects truncated FLV cleanly`() {
    val out = ByteArrayOutputStream()
    out.write(FlvStreamParser.buildFlvPreamble(hasAudio = true, hasVideo = false))
    // soundFormat=2 (MP3), rate=3 (44100Hz), size=1, stereo=1 -> 0x2F
    val mp3Tag = FlvStreamParser.buildFlvTagBytes(FlvStreamParser.TAG_TYPE_AUDIO, 50L, byteArrayOf(0x2F, 0xFF.toByte(), 0xFB.toByte(), 0x90.toByte()))
    out.write(mp3Tag)

    var mp3Rate = 0
    var mp3Channels = 0
    FlvStreamParser.readStream(ByteArrayInputStream(out.toByteArray())) { tag ->
      if (tag is FlvStreamParser.ParsedTag.Mp3Frame) {
        mp3Rate = tag.sampleRate
        mp3Channels = tag.channelCount
      }
    }
    assertEquals(44_100, mp3Rate)
    assertEquals(2, mp3Channels)

    var threw = false
    try {
      FlvStreamParser.readStream(ByteArrayInputStream("NOT_FLV_STREAM".toByteArray())) {}
    } catch (_: IllegalStateException) {
      threw = true
    }
    assertTrue(threw)

    val truncated = out.toByteArray().copyOfRange(0, out.size() - 2)
    var eofThrew = false
    try {
      FlvStreamParser.readStream(ByteArrayInputStream(truncated)) {}
    } catch (_: EOFException) {
      eofThrew = true
    }
    assertTrue(eofThrew)
  }

  @Test
  fun `AudioTimelineClock stays monotonic across duplicate timestamps, huge gaps, and stream reconnects`() {
    val clock = AudioTimelineClock(nominalFrameDurationUs = 23_219L, maxSingleGapUs = 2_000_000L)
    val pts = ArrayList<Long>()
    pts += clock.nextPtsUs(1000)
    pts += clock.nextPtsUs(1023)
    pts += clock.nextPtsUs(1023) // duplicate ms jitter
    pts += clock.nextPtsUs(1046)
    clock.onReconnect()
    pts += clock.nextPtsUs(0) // CDN reset timestamps to 0 on reconnect
    pts += clock.nextPtsUs(23)
    pts += clock.nextPtsUs(46)
    pts += clock.nextPtsUs(60_046) // sudden 60s jump must be re-anchored without 60s single-sample distortion

    for (i in 1 until pts.size) {
      assertTrue("PTS must increase strictly: $pts", pts[i] > pts[i - 1])
    }
    assertEquals(0L, pts[0])
    assertEquals(23_000L, pts[1])
    assertTrue("Expected smooth reconnect offset near 46ms + 23ms, got ${pts[4]}", pts[4] > pts[3])
    assertEquals(pts[4] + 23_000L, pts[5])
    assertEquals(pts[6] + 23_219L, pts[7])
  }

  @Test
  fun `OnMicStreamHub replays preamble and AAC sequence header to late-joining playback subscriber`() {
    val hub = OnMicStreamHub()
    val url = "rtmp://live.example.com/live/room123"
    hub.beginFeed("s1", url, "member1", "big")
    hub.setPreamble(FlvStreamParser.AUDIO_ONLY_FLV_PREAMBLE)

    val asc = buildMinimalAacLcAsc(freqIndex = 4, channels = 2)
    val seqTag = FlvStreamParser.buildFlvTagBytes(FlvStreamParser.TAG_TYPE_AUDIO, 0L, byteArrayOf(0xAF.toByte(), 0x00) + asc)
    hub.publishSequenceHeader(seqTag)

    val liveTag1 = FlvStreamParser.buildFlvTagBytes(FlvStreamParser.TAG_TYPE_AUDIO, 23L, byteArrayOf(0xAF.toByte(), 0x01, 0x11, 0x22))
    hub.publishLiveTag(liveTag1)

    // Subscriber joins AFTER liveTag1 -> must still immediately receive FLV preamble + seqTag + any subsequent liveTag2
    val sub = hub.openSubscriberForUrl(url)
    assertNotNull(sub)

    val liveTag2 = FlvStreamParser.buildFlvTagBytes(FlvStreamParser.TAG_TYPE_AUDIO, 46L, byteArrayOf(0xAF.toByte(), 0x01, 0x33, 0x44))
    hub.publishLiveTag(liveTag2)

    val readOut = ByteArrayOutputStream()
    val buf = ByteArray(1024)
    val doneSignal = CountDownLatch(1)
    val readerThread = Thread {
      try {
        while (true) {
          val n = sub!!.read(buf, 0, buf.size)
          if (n < 0) break
          if (n > 0) readOut.write(buf, 0, n)
        }
      } finally {
        doneSignal.countDown()
      }
    }
    readerThread.start()
    Thread.sleep(60)
    hub.endFeed("s1")
    assertTrue(doneSignal.await(3, TimeUnit.SECONDS))
    sub!!.close()

    val expectedStart = FlvStreamParser.AUDIO_ONLY_FLV_PREAMBLE + seqTag + liveTag2
    val actual = readOut.toByteArray()
    assertTrue("Expected replayed preamble+seqTag+liveTag2 (${expectedStart.size} bytes), got ${actual.size}", actual.size >= expectedStart.size)
    assertArrayEquals(expectedStart.copyOfRange(0, expectedStart.size), actual.copyOfRange(0, expectedStart.size))
  }
}
