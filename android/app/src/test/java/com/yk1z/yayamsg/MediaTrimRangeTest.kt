package com.yk1z.yayamsg

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaTrimRangeTest {
  @Test
  fun resolveClampsAndComputesMicroseconds() {
    val result = MediaTrimRange.resolve(-250.0, 18500.0, 12000L)
    assertEquals(0L, result.startMs)
    assertEquals(12000L, result.endMs)
    assertEquals(0L, result.startUs)
    assertEquals(12_000_000L, result.endUs)
    assertEquals(12000L, result.durationMs)
  }

  @Test(expected = IllegalArgumentException::class)
  fun resolveRejectsShortClip() {
    MediaTrimRange.resolve(5000.0, 5300.0, 30000L)
  }

  @Test(expected = IllegalArgumentException::class)
  fun resolveRejectsNonFiniteInput() {
    MediaTrimRange.resolve(Double.NaN, 5000.0, 10000L)
  }

  @Test
  fun buildClipFileNameSanitizesAndFormatsClock() {
    val name = MediaTrimRange.buildClipFileName("  2026-01-01/公演:高亮?.mp4 ", 65_000L, 3_665_000L)
    assertEquals("2026-01-01_公演_高亮_clip_01m05s-01h01m05s.mp4", name)
    assertTrue(name.endsWith(".mp4"))
  }
}
