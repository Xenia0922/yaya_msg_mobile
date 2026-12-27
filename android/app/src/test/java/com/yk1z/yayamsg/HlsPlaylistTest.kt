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
  fun `clip window keeps byte ranges and media sequence and excludes both adjacent segments`() {
    val playlist = HlsPlaylist.parseMediaPlaylist("https://example.com/index.m3u8", listOf(
      "#EXTM3U", "#EXT-X-MEDIA-SEQUENCE:50", "#EXT-X-MAP:URI=\"init.mp4\"",
      "#EXTINF:1.125,", "#EXT-X-BYTERANGE:100@0", "part.mp4",
      "#EXT-X-DISCONTINUITY", "#EXTINF:2.5,", "#EXT-X-BYTERANGE:80", "part.mp4",
      "#EXTINF:4,", "#EXT-X-BYTERANGE:200", "part.mp4",
    ))
    val window = HlsPlaylist.clipWindow(playlist, 1125.0, 3625.0)
    assertEquals(1125.0, window.offsetMs, 0.001)
    assertEquals(playlist.initUrl, window.playlist.initUrl)
    assertFalse(window.playlist.hasMidDiscontinuity)
    assertEquals(2.5, window.playlist.totalDurationSec, 0.0001)
    val seg = window.playlist.segments.single()
    assertEquals(0, seg.index)
    assertEquals(51L, seg.sequence)
    assertEquals(HlsPlaylist.ByteRange(80, 100), seg.byteRange)
  }

  @Test
  fun `clip window covers partial segments including across discontinuities`() {
    val playlist = HlsPlaylist.parseMediaPlaylist("https://example.com/index.m3u8", listOf(
      "#EXTM3U", "#EXTINF:2,", "a.ts", "#EXTINF:3,", "b.ts",
      "#EXT-X-DISCONTINUITY", "#EXTINF:4,", "c.ts",
    ))
    val window = HlsPlaylist.clipWindow(playlist, 4900.0, 12000.0)
    assertEquals(2000.0, window.offsetMs, 0.001)
    assertEquals(listOf(0, 1), window.playlist.segments.map { it.index })
    assertEquals(listOf(1L, 2L), window.playlist.segments.map { it.sequence })
    assertTrue(window.playlist.hasMidDiscontinuity)
    assertEquals(7.0, window.playlist.totalDurationSec, 0.0001)
    for ((start, end) in listOf(-1.0 to 600.0, 9000.0 to 10000.0, 3000.0 to 3000.0, Double.NaN to 4000.0)) {
      assertTrue(runCatching { HlsPlaylist.clipWindow(playlist, start, end) }.isFailure)
    }
  }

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

  @Test
  fun `looksLikeMpegTsBytes rejects G-prefixed non-TS payloads`() {
    val httpGet = "GET /index.m3u8 HTTP/1.1\r\nHost: example.com\r\n".padEnd(400, ' ').toByteArray(Charsets.US_ASCII)
    assertEquals('G'.code.toByte(), httpGet[0])
    assertFalse(HlsPlaylist.looksLikeMpegTsBytes(httpGet))

    val gifHeader = "GIF89a".padEnd(400, 'x').toByteArray(Charsets.US_ASCII)
    assertEquals('G'.code.toByte(), gifHeader[0])
    assertFalse(HlsPlaylist.looksLikeMpegTsBytes(gifHeader))
  }

  @Test
  fun `parseMediaPlaylist resets prevByteRangeEnd when segment URI changes`() {
    val parsed = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/vod/list.m3u8",
      listOf(
        "#EXTM3U",
        "#EXTINF:2.0,",
        "#EXT-X-BYTERANGE:100@0",
        "partA.mp4",
        "#EXTINF:2.0,",
        "#EXT-X-BYTERANGE:80",
        "partB.mp4",
        "#EXTINF:2.0,",
        "#EXT-X-BYTERANGE:50",
        "partB.mp4",
      ),
    )
    assertEquals(3, parsed.segments.size)
    assertEquals(HlsPlaylist.ByteRange(100L, 0L), parsed.segments[0].byteRange)
    assertEquals(HlsPlaylist.ByteRange(80L, 0L), parsed.segments[1].byteRange)
    assertEquals(HlsPlaylist.ByteRange(50L, 80L), parsed.segments[2].byteRange)
  }

  @Test
  fun `computeResumeFingerprint detects AES key URI change while ignoring token params`() {
    val k1 = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/vod/list.m3u8",
      listOf(
        "#EXTM3U",
        """#EXT-X-KEY:METHOD=AES-128,URI="keys/v1.key?token=a",IV=0x00000000000000000000000000000001""",
        "#EXTINF:4.0,",
        "seg0.ts",
      ),
    )
    val k1RotatedToken = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/vod/list.m3u8",
      listOf(
        "#EXTM3U",
        """#EXT-X-KEY:METHOD=AES-128,URI="keys/v1.key?token=b",IV=0x00000000000000000000000000000001""",
        "#EXTINF:4.0,",
        "seg0.ts",
      ),
    )
    val k2 = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/vod/list.m3u8",
      listOf(
        "#EXTM3U",
        """#EXT-X-KEY:METHOD=AES-128,URI="keys/v2.key?token=b",IV=0x00000000000000000000000000000001""",
        "#EXTINF:4.0,",
        "seg0.ts",
      ),
    )
    assertEquals(
      HlsPlaylist.computeResumeFingerprint(k1),
      HlsPlaylist.computeResumeFingerprint(k1RotatedToken),
    )
    assertNotEquals(
      HlsPlaylist.computeResumeFingerprint(k1),
      HlsPlaylist.computeResumeFingerprint(k2),
    )
  }

  @Test
  fun `clipWindow skips zero-duration EXTINF segments safely and rejects all-zero playlists`() {
    val playlist = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/vod/list.m3u8",
      listOf(
        "#EXTM3U",
        "#EXTINF:0,",
        "empty0.ts",
        "#EXTINF:2.0,",
        "a.ts",
        "#EXT-X-DISCONTINUITY",
        "#EXTINF:0.0,",
        "empty1.ts",
        "#EXTINF:3.0,",
        "b.ts",
      ),
    )
    val window = HlsPlaylist.clipWindow(playlist, 0.0, 5000.0)
    assertEquals(listOf("a.ts", "b.ts"), window.playlist.segments.map { it.url.substringAfterLast('/') })
    assertTrue(window.playlist.segments[1].discontinuityBefore)
    assertTrue(window.playlist.hasMidDiscontinuity)
    assertEquals(5.0, window.playlist.totalDurationSec, 0.001)

    val allZero = HlsPlaylist.parseMediaPlaylist(
      "https://cdn.example.com/vod/zero.m3u8",
      listOf("#EXTM3U", "#EXTINF:0,", "empty.ts"),
    )
    assertTrue(runCatching { HlsPlaylist.clipWindow(allZero, 0.0, 1000.0) }.isFailure)
  }
}
