package com.yk1z.yayamsg

import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToLong

data class TrimRangeResult(
  val startMs: Long,
  val endMs: Long,
  val startUs: Long,
  val endUs: Long,
  val durationMs: Long,
)

object MediaTrimRange {
  const val MIN_DURATION_MS = 500L

  fun resolve(
    rawStartMs: Double,
    rawEndMs: Double,
    mediaDurationMs: Long = -1L,
  ): TrimRangeResult {
    if (!rawStartMs.isFinite() || !rawEndMs.isFinite()) {
      throw IllegalArgumentException("切片起止时间无效")
    }
    var startMs = max(0L, rawStartMs.roundToLong())
    var endMs = max(0L, rawEndMs.roundToLong())
    if (mediaDurationMs > 0L) {
      if (endMs > mediaDurationMs) endMs = mediaDurationMs
      val maxStart = max(0L, mediaDurationMs - MIN_DURATION_MS)
      if (startMs > maxStart) startMs = maxStart
    }
    val durationMs = endMs - startMs
    if (durationMs < MIN_DURATION_MS) {
      throw IllegalArgumentException("切片时长不能少于 0.5 秒")
    }
    return TrimRangeResult(
      startMs = startMs,
      endMs = endMs,
      startUs = startMs * 1000L,
      endUs = endMs * 1000L,
      durationMs = durationMs,
    )
  }

  fun formatClockTag(ms: Long): String {
    val totalSec = max(0L, ms / 1000L)
    val h = totalSec / 3600L
    val m = (totalSec % 3600L) / 60L
    val s = totalSec % 60L
    return if (h > 0L) {
      String.format(Locale.US, "%02dh%02dm%02ds", h, m, s)
    } else {
      String.format(Locale.US, "%02dm%02ds", m, s)
    }
  }

  fun buildClipFileName(displayName: String, startMs: Long, endMs: Long): String {
    val cleaned = displayName
      .trim()
      .replace(Regex("""\.mp4$""", RegexOption.IGNORE_CASE), "")
      .replace(Regex("""[\\/:*?"<>|\r\n\t]+"""), "_")
      .replace(Regex("""\s+"""), " ")
      .trim(' ', '.', '_')
      .ifEmpty { "clip" }
      .take(48)
    return "${cleaned}_clip_${formatClockTag(startMs)}-${formatClockTag(endMs)}.mp4"
  }
}
