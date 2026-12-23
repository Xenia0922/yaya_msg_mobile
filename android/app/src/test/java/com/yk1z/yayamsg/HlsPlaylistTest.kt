package com.yk1z.yayamsg

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

class HlsPlaylistTest {
  @Test
  fun `selectMasterVariantUrl chooses highest bandwidth and resolves relative URL`() {
    val lines = listOf(
      "#EXTM3U",
      "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=480x854",
      "low/index.m3u8",
      "#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1080x1920",
      "../high/index.m3u8?token=xyz",
    )

    val chosen = HlsPlaylist.selectMasterVariantUrl(
      "https://cychengyuan-vod.48.cn/live/room1/master.m3u8",
      lines,
    )

    assertEquals("https://cychengyuan-vod.48.cn/live/high/index.m3u8?token=xyz", chosen)
  }

  @Test
  fun `selectMasterVariantUrl rejects separated EXT-X-MEDIA audio stream cleanly`() {
    val lines = listOf(
      "#EXTM3U",
      """#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="Audio",URI="audio/main.m3u8"""",
      """#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO="aac"""",
      "video/main.m3u8",
    )

    val err = try {
      HlsPlaylist.selectMasterVariantUrl("https://cdn.example.com/master.m3u8", lines)
      null
    } catch (e: IllegalStateException) {
      e
    }

    assertNotNull(err)
    assertTrue(err!!.message!!.contains("EXT-X-MEDIA"))
  }

  @Test
  fun `selectMasterVariantUrl allows closed-captions EXT-X-MEDIA without URI`() {
    val lines = listOf(
      "#EXTM3U",
      """#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="CC"""",
      """#EXT-X-STREAM-INF:BANDWIDTH=1500000""",
      "stream.m3u8",
    )

    val chosen = HlsPlaylist.selectMasterVariantUrl("https://cdn.example.com/master.m3u8", lines)
    assertEquals("https://cdn.example.com/stream.m3u8", chosen)
  }

  @Test
  fun `parseMediaPlaylist handles map, byterange chaining, AES-128 key and sequence`() {
    val lines = listOf(
      "#EXTM3U",
      "#EXT-X-MEDIA-SEQUENCE:42",
      """#EXT-X-MAP:URI="init.mp4",BYTERANGE="700@0"""",
      """#EXT-X-KEY:METHOD=AES-128,URI="keys/k.key",IV=0x0000000000000000000000000000002A""",
      "#EXTINF:4.5,",
      "#EXT-X-BYTERANGE:1024@700",
      "media.mp4",
      "#EXTINF:5.0,",
      "#EXT-X-BYTERANGE:2048",
      "media.mp4",
      "#EXT-X-KEY:METHOD=NONE",
      "#EXTINF:2.5,",
      "plain.ts",
    )

    val parsed = HlsPlaylist.parseMediaPlaylist("https://cdn.example.com/vod/list.m3u8", lines)

    assertEquals("https://cdn.example.com/vod/init.mp4", parsed.initUrl)
    assertEquals(HlsPlaylist.ByteRange(700L, 0L), parsed.initByteRange)
    assertEquals(3, parsed.segments.size)
    assertEquals(12.0, parsed.totalDurationSec, 0.001)

    val s0 = parsed.segments[0]
    assertEquals(42L, s0.sequence)
    assertEquals(HlsPlaylist.ByteRange(1024L, 700L), s0.byteRange)
    assertEquals("AES-128", s0.key?.method)
    assertEquals("https://cdn.example.com/vod/keys/k.key", s0.key?.uri)

    val s1 = parsed.segments[1]
    assertEquals(43L, s1.sequence)
    assertEquals(HlsPlaylist.ByteRange(2048L, 1724L), s1.byteRange)

    val s2 = parsed.segments[2]
    assertEquals(44L, s2.sequence)
    assertNull(s2.key)
    assertEquals("https://cdn.example.com/vod/plain.ts", s2.url)
  }

  @Test
  fun `parseMediaPlaylist gives clear error for SAMPLE-AES DRM streams`() {
    val lines = listOf(
      "#EXTM3U",
      """#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="skd://key"""",
      "#EXTINF:4.0,",
      "seg0.ts",
    )

    val err = try {
      HlsPlaylist.parseMediaPlaylist("https://cdn.example.com/drm.m3u8", lines)
      null
    } catch (e: IllegalStateException) {
      e
    }

    assertNotNull(err)
    assertTrue(err!!.message!!.contains("SAMPLE-AES-CTR"))
  }

  @Test
  fun `decryptAes128 decrypts both explicit IV and implicit sequence IV`() {
    val key = ByteArray(16) { (it + 1).toByte() }
    val plain = "Pocket48-HLS-AudioVideo-Segment".toByteArray(Charsets.UTF_8)

    val explicitIv = ByteArray(16) { (0xA0 + it).toByte() }
    val cipherExplicit = Cipher.getInstance("AES/CBC/PKCS5Padding")
    cipherExplicit.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(explicitIv))
    val encryptedExplicit = cipherExplicit.doFinal(plain)
    val explicitHex = explicitIv.joinToString("") { "%02x".format(it) }

    assertArrayEquals(plain, HlsPlaylist.decryptAes128(encryptedExplicit, key, explicitHex, 9L))

    val seq = 258L // 0x0102
    val seqIv = ByteArray(16).also {
      it[14] = 0x01
      it[15] = 0x02
    }
    val cipherSeq = Cipher.getInstance("AES/CBC/PKCS5Padding")
    cipherSeq.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(seqIv))
    val encryptedSeq = cipherSeq.doFinal(plain)

    assertArrayEquals(plain, HlsPlaylist.decryptAes128(encryptedSeq, key, null, seq))
  }

  @Test
  fun `computeResumeFingerprint ignores expiring token query params but detects segment changes`() {
    val a = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/live/list.m3u8?token=first",
      listOf("#EXTM3U", "#EXTINF:4.0,", "seg_000.ts?token=abc", "#EXTINF:4.0,", "seg_001.ts?token=abc"),
    )
    val b = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/live/list.m3u8?token=second",
      listOf("#EXTM3U", "#EXTINF:4.0,", "seg_000.ts?token=xyz", "#EXTINF:4.0,", "seg_001.ts?token=xyz"),
    )
    val c = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/live/list.m3u8?token=second",
      listOf(
        "#EXTM3U",
        "#EXTINF:4.0,",
        "seg_000.ts?token=xyz",
        "#EXTINF:4.0,",
        "seg_001.ts?token=xyz",
        "#EXTINF:4.0,",
        "seg_002.ts?token=xyz",
      ),
    )

    assertEquals(HlsPlaylist.computeResumeFingerprint(a), HlsPlaylist.computeResumeFingerprint(b))
    assertNotEquals(HlsPlaylist.computeResumeFingerprint(a), HlsPlaylist.computeResumeFingerprint(c))
  }

  @Test
  fun `header sniffers distinguish MP4 and MPEG-TS accurately`() {
    assertTrue(HlsPlaylist.looksLikeMp4Header(byteArrayOf(0, 0, 0, 20, 'f'.code.toByte(), 't'.code.toByte(), 'y'.code.toByte(), 'p'.code.toByte())))
    assertFalse(HlsPlaylist.looksLikeMp4Header(byteArrayOf(0x47, 0, 0, 0, 0, 0, 0, 0)))

    val tsBytes = ByteArray(400)
    tsBytes[0] = 0x47
    tsBytes[188] = 0x47
    assertTrue(HlsPlaylist.looksLikeMpegTsBytes(tsBytes))
    assertFalse(HlsPlaylist.looksLikeMpegTsBytes(ByteArray(400) { 0x11 }))
  }

  @Test
  fun `parseMediaPlaylist records EXT-X-DISCONTINUITY and distinguishes mid-stream discontinuity`() {
    val leadingOnly = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/vod/list.m3u8",
      listOf(
        "#EXTM3U",
        "#EXT-X-DISCONTINUITY",
        "#EXTINF:4.0,",
        "seg0.ts",
        "#EXTINF:4.0,",
        "seg1.ts",
      ),
    )
    assertFalse(leadingOnly.hasMidDiscontinuity)
    assertTrue(leadingOnly.segments[0].discontinuityBefore)
    assertFalse(leadingOnly.segments[1].discontinuityBefore)

    val midDisc = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/vod/list.m3u8",
      listOf(
        "#EXTM3U",
        "#EXTINF:4.0,",
        "seg0.ts",
        "#EXTINF:10.0,",
        "seg1_no_audio.ts",
        "#EXT-X-DISCONTINUITY",
        "#EXTINF:4.0,",
        "seg2_resumed.ts",
      ),
    )
    assertTrue(midDisc.hasMidDiscontinuity)
    assertFalse(midDisc.segments[0].discontinuityBefore)
    assertFalse(midDisc.segments[1].discontinuityBefore)
    assertTrue(midDisc.segments[2].discontinuityBefore)

    val groups = HlsPlaylist.splitDiscontinuityGroups(midDisc.segments)
    assertEquals(2, groups.size)
    assertEquals(listOf("seg0.ts", "seg1_no_audio.ts"), groups[0].map { it.url.substringAfterLast('/') })
    assertEquals(listOf("seg2_resumed.ts"), groups[1].map { it.url.substringAfterLast('/') })
  }

  @Test
  fun `timeline offset helpers advance across video-only segments and detect clock resets`() {
    // Video-only segment with 10s of video (observed span 9.967s + 33.333ms step) advances clock by 10s.
    assertEquals(
      14_000_000L,
      HlsPlaylist.nextDiscontinuityOffsetUs(
        currentOffsetUs = 4_000_000L,
        observedSpanUs = 9_966_667L,
        declaredDurationSec = 10.0,
        frameStepUs = 33_333L,
      ),
    )

    // Truncated segment uses observed span rather than inflating a fake gap from EXTINF.
    assertEquals(
      6_300_000L,
      HlsPlaylist.nextDiscontinuityOffsetUs(
        currentOffsetUs = 4_000_000L,
        observedSpanUs = 2_266_667L,
        declaredDurationSec = 10.0,
        frameStepUs = 33_333L,
      ),
    )

    // Empty/corrupt segment falls back to declared EXTINF duration.
    assertEquals(
      9_500_000L,
      HlsPlaylist.nextDiscontinuityOffsetUs(
        currentOffsetUs = 4_000_000L,
        observedSpanUs = 0L,
        declaredDurationSec = 5.5,
        frameStepUs = 33_333L,
      ),
    )

    // Continuous clock transition vs PTS reset to 0 vs large jump.
    assertTrue(HlsPlaylist.isContinuousClockTransition(firstRawPtsUs = 4_000_000L, prevMaxRawPtsUs = 3_966_667L))
    assertFalse(HlsPlaylist.isContinuousClockTransition(firstRawPtsUs = 0L, prevMaxRawPtsUs = 3_966_667L))
    assertFalse(HlsPlaylist.isContinuousClockTransition(firstRawPtsUs = 30_000_000L, prevMaxRawPtsUs = 3_966_667L))
  }
}
