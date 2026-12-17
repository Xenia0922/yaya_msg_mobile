package com.yk1z.yayamsg

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioPtsTimelineTest {
  private val sampleRate = 44_100
  private val frameStepUs = 23_219L

  @Test
  fun `frame step is 1024 samples at the configured sample rate`() {
    assertEquals(frameStepUs, AudioPtsTimeline.frameStepUs(sampleRate))
    assertEquals(21_333L, AudioPtsTimeline.frameStepUs(48_000))
    // Missing/invalid sample rate falls back to 44100 Hz.
    assertEquals(frameStepUs, AudioPtsTimeline.frameStepUs(0))
    assertEquals(frameStepUs, AudioPtsTimeline.frameStepUs(-1))
  }

  @Test
  fun `first frame keeps its source PTS so audio and video share one base`() {
    assertEquals(1_234_567L, AudioPtsTimeline.nextPtsUs(-1L, 1_234_567L, sampleRate))
    assertEquals(0L, AudioPtsTimeline.nextPtsUs(Long.MIN_VALUE, 0L, sampleRate))
  }

  @Test
  fun `continuous frames advance by exactly one frame step`() {
    var previous = AudioPtsTimeline.nextPtsUs(-1L, 0L, sampleRate)
    repeat(999) {
      val next = AudioPtsTimeline.nextPtsUs(previous, previous, sampleRate)
      assertEquals(frameStepUs, next - previous)
      previous = next
    }
    assertEquals(999L * frameStepUs, previous)
  }

  @Test
  fun `1000 continuous frames do not accumulate the old 1ms collision drift`() {
    // Simulates MediaExtractor timestamps that collide/backtrack at ADTS packet boundaries
    // because of microsecond and 1/90000s rounding. The old remuxer bumped every collision
    // by 1 ms, so 1000 frames could gain up to ~1 s of audio timeline drift.
    var previous = -1L
    var first = 0L
    var last = 0L
    repeat(1_000) { index ->
      val sourcePtsUs = if (index % 3 == 0) {
        // Duplicate/backwards source timestamp, exactly the case the old +1ms patch hit.
        (index / 3).toLong() * frameStepUs - (index % 2)
      } else {
        index.toLong() * frameStepUs + (index % 2)
      }
      val out = AudioPtsTimeline.nextPtsUs(previous, sourcePtsUs, sampleRate)
      if (index == 0) first = out
      if (index > 0) {
        assertTrue("PTS must increase strictly at frame $index", out > previous)
      }
      previous = out
      last = out
    }
    assertEquals(999L * frameStepUs, last - first)
  }

  @Test
  fun `1000 duplicate source timestamps do not add 1ms per frame`() {
    // Worst case the old code hit: every source timestamp equals 0, so each frame was bumped
    // by +1 ms and 1000 frames drifted by ~1 s. The fixed-step clock stays on the audio cadence.
    var previous = -1L
    repeat(1_000) {
      previous = AudioPtsTimeline.nextPtsUs(previous, 0L, sampleRate)
    }
    assertEquals(999L * frameStepUs, previous)
  }

  @Test
  fun `encoder clock skew does not create false gaps`() {
    // Real streams often have encoder timestamps a few microseconds per frame slower than the
    // AAC sample clock. With output-vs-source gap detection that skew accumulates until
    // 1.5 frames looks like a discontinuity and audio jumps; source-to-source gap detection
    // must keep every frame on the fixed step.
    val skewedSourceStepUs = 23_229L
    var previousOutput = -1L
    var previousSource = -1L
    var output = 0L
    repeat(5_000) { index ->
      val sourcePtsUs = index.toLong() * skewedSourceStepUs
      output = AudioPtsTimeline.nextPtsUs(previousOutput, previousSource, sourcePtsUs, sampleRate)
      assertTrue("PTS must increase strictly at frame $index", output > previousOutput)
      previousOutput = output
      previousSource = sourcePtsUs
    }
    assertEquals(4_999L * frameStepUs, output)
  }

  @Test
  fun `a real source gap keeps the source timestamp`() {
    val previous = 1_000_000L
    val gapUs = frameStepUs * 5L
    assertEquals(previous + gapUs, AudioPtsTimeline.nextPtsUs(previous, previous, previous + gapUs, sampleRate))
  }

  @Test
  fun `a late source gap never rewinds the written timeline`() {
    // The source jumped forward, but the written timeline is already ahead of the new source
    // PTS because of long-term clock skew: the output must still move forward one frame.
    val previousOutput = 10_000_000L
    val previousSource = 9_000_000L
    val output = AudioPtsTimeline.nextPtsUs(previousOutput, previousSource, 9_500_000L, sampleRate)
    assertTrue(output > previousOutput)
    assertEquals(previousOutput + frameStepUs, output)
  }

  @Test
  fun `77546 AAC frames at 44100 Hz span about 1800 point 6 seconds`() {
    val totalUs = AacAdts.framePtsUs(rawPtsUs = 0L, frameIndex = 77_546, sampleRate = sampleRate)
    assertEquals(1_800_614_603L, totalUs)
    assertEquals(1800.6146, totalUs / 1_000_000.0, 0.0001)
    // The old "+1ms per collision" timeline ended near 1801.2 s; a healthy audio timeline
    // must stay close to 77546 * 1024 / 44100 s of real audio content.
    assertTrue("audio timeline must not inflate to 1801.2s", totalUs < 1_801_000_000L)
  }
}
