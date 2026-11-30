package com.yk1z.yayamsg

/**
 * Produces strictly monotonic presentation timestamps (microseconds) across a single
 * recording session, even when upstream reconnects reset FLV timestamps back to 0 or
 * transient network buffering yields burst duplicate timestamps.
 */
internal class AudioTimelineClock(
  nominalFrameDurationUs: Long = 23_219L,
  private val maxSingleGapUs: Long = 2_000_000L,
) {
  private val frameDurationUs: Long = nominalFrameDurationUs.coerceAtLeast(5_000L)
  private val minStepUs: Long = maxOf(1_000L, frameDurationUs / 2L)

  private var initialized = false
  private var awaitingReconnectAnchor = false
  private var rawBaseUs = 0L
  private var sessionOffsetUs = 0L
  private var lastRawUs = -1L
  private var lastOutUs = -1L

  val currentDurationUs: Long
    get() = if (lastOutUs >= 0L) lastOutUs + frameDurationUs else 0L

  fun onReconnect() {
    if (initialized) {
      awaitingReconnectAnchor = true
    }
  }

  fun nextPtsUs(rawTimestampMs: Long): Long {
    val rawUs = rawTimestampMs.coerceAtLeast(0L) * 1_000L
    if (!initialized) {
      initialized = true
      awaitingReconnectAnchor = false
      rawBaseUs = rawUs
      sessionOffsetUs = 0L
      lastRawUs = rawUs
      lastOutUs = 0L
      return 0L
    }

    // Re-anchor cleanly after reconnects, timestamp wrap/reset backwards, or abnormally huge gaps.
    val backwardsReset = rawUs < lastRawUs - 500_000L
    val hugeForwardJump = (rawUs - lastRawUs) > maxSingleGapUs
    if (awaitingReconnectAnchor || backwardsReset || hugeForwardJump) {
      rawBaseUs = rawUs
      sessionOffsetUs = lastOutUs + frameDurationUs
      awaitingReconnectAnchor = false
    }

    lastRawUs = rawUs
    val candidate = sessionOffsetUs + (rawUs - rawBaseUs)
    val out = if (candidate <= lastOutUs) lastOutUs + minStepUs else candidate
    lastOutUs = out
    return out
  }
}
