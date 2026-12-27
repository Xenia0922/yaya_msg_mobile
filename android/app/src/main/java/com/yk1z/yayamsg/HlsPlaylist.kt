package com.yk1z.yayamsg

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URI
import java.security.MessageDigest
import java.util.Locale
import kotlin.math.roundToLong
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

internal object HlsPlaylist {
  data class ByteRange(val length: Long, val offset: Long)

  data class KeySpec(
    val method: String,
    val uri: String? = null,
    val ivHex: String? = null,
  )

  data class SegmentSpec(
    val index: Int,
    val sequence: Long,
    val url: String,
    val byteRange: ByteRange?,
    val key: KeySpec?,
    val durationSec: Double,
    val discontinuityBefore: Boolean = false,
    val mapUrl: String? = null,
    val mapByteRange: ByteRange? = null,
    val mapKey: KeySpec? = null,
  )

  data class MediaPlaylist(
    val initUrl: String?,
    val initByteRange: ByteRange?,
    val segments: List<SegmentSpec>,
    val totalDurationSec: Double,
    val hasMidDiscontinuity: Boolean = false,
    val initKey: KeySpec? = null,
  )

  data class ClipWindow(val playlist: MediaPlaylist, val offsetMs: Double)

  // [startMs, endMs) is relative to the original playlist. Only the local file index
  // changes; the media sequence, byte range and init map belong to the source.
  fun clipWindow(source: MediaPlaylist, startMs: Double, endMs: Double): ClipWindow {
    require(startMs.isFinite() && endMs.isFinite() && startMs >= 0 && endMs > startMs) {
      "切片起止时间无效"
    }
    val startUs = (startMs * 1000).roundToLong()
    val endUs = (endMs * 1000).roundToLong()
    var cursorUs = 0L
    var offsetUs = 0L
    var hasValidDuration = false
    var pendingDisc = false
    val selected = ArrayList<SegmentSpec>()
    for (seg in source.segments) {
      if (cursorUs >= endUs) break
      require(seg.durationSec.isFinite() && seg.durationSec >= 0.0) { "分片缺少有效时长" }
      if (seg.durationSec == 0.0) {
        if (seg.discontinuityBefore) pendingDisc = true
        continue
      }
      hasValidDuration = true
      val nextUs = cursorUs + (seg.durationSec * 1_000_000).roundToLong()
      if (nextUs > startUs) {
        if (selected.isEmpty()) offsetUs = cursorUs
        selected.add(
          seg.copy(
            index = selected.size,
            discontinuityBefore = seg.discontinuityBefore || pendingDisc,
          ),
        )
      }
      pendingDisc = false
      cursorUs = nextUs
    }
    require(hasValidDuration) { "分片缺少有效时长" }
    require(selected.isNotEmpty()) { "切片起点超出录播时长" }
    val distinctMaps = selected
      .filter { !it.mapUrl.isNullOrBlank() }
      .map { it.mapUrl to it.mapByteRange }
      .distinct()
    if (distinctMaps.size > 1) {
      throw IllegalStateException("该切片跨越了多个不同的 fMP4 初始化分片（EXT-X-MAP），暂不支持直接裁剪")
    }
    val firstMapSeg = selected.firstOrNull { !it.mapUrl.isNullOrBlank() }
    val clip = source.copy(
      initUrl = firstMapSeg?.mapUrl ?: source.initUrl,
      initByteRange = firstMapSeg?.mapByteRange ?: source.initByteRange,
      initKey = firstMapSeg?.mapKey ?: source.initKey,
      segments = selected,
      totalDurationSec = (cursorUs - offsetUs) / 1_000_000.0,
      hasMidDiscontinuity = selected.any { it.index > 0 && it.discontinuityBefore },
    )
    return ClipWindow(clip, offsetUs / 1000.0)
  }

  private data class MasterVariant(
    val bandwidth: Long,
    val audioGroup: String?,
    val url: String,
  )

  private data class SeparateAudioMedia(
    val groupId: String?,
    val uri: String,
  )

  private val EPHEMERAL_QUERY_PARAMS = setOf(
    "token",
    "sign",
    "sig",
    "auth_key",
    "expires",
    "exp",
    "ts",
    "t",
    "st",
    "hmac",
  )

  fun hasPlaylistTag(lines: List<String>): Boolean = lines.any {
    val t = it.trim()
    t.startsWith("#EXTM3U") || t.startsWith("#EXTINF") || t.startsWith("#EXT-X-STREAM-INF")
  }

  /**
   * Resolves a master playlist's highest-bandwidth variant URL if [lines] represents a master
   * playlist; returns null when [lines] is a media playlist.
   * Rejects streams requiring separated audio (`#EXT-X-MEDIA:TYPE=AUDIO,URI=...`) clearly rather
   * than silently producing a silent video.
   */
  fun selectMasterVariantUrl(baseUrl: String, lines: List<String>): String? {
    val variants = ArrayList<MasterVariant>()
    val separateAudios = ArrayList<SeparateAudioMedia>()
    var pendingBandwidth = -1L
    var pendingAudioGroup: String? = null
    var expectingVariantUri = false

    for (rawLine in lines) {
      val line = rawLine.trim()
      if (line.isEmpty()) continue
      if (line.startsWith("#EXT-X-MEDIA:")) {
        val attrs = line.substringAfter(':')
        val type = Regex("""TYPE=([^,\s]+)""").find(attrs)?.groupValues?.get(1)?.uppercase(Locale.US)
        val uri = Regex("""URI="([^"]+)"""").find(attrs)?.groupValues?.get(1)?.trim()
        val groupId = Regex("""GROUP-ID="([^"]+)"""").find(attrs)?.groupValues?.get(1)?.trim()
        if (type == "AUDIO" && !uri.isNullOrEmpty()) {
          separateAudios.add(SeparateAudioMedia(groupId = groupId, uri = uri))
        }
      } else if (line.startsWith("#EXT-X-STREAM-INF:")) {
        val attrs = line.substringAfter(':')
        val bwMatch = Regex("""BANDWIDTH=(\d+)""").find(attrs)
          ?: Regex("""AVERAGE-BANDWIDTH=(\d+)""").find(attrs)
        pendingBandwidth = bwMatch?.groupValues?.get(1)?.toLongOrNull() ?: 0L
        pendingAudioGroup = Regex("""AUDIO="([^"]+)"""").find(attrs)?.groupValues?.get(1)?.trim()
        expectingVariantUri = true
      } else if (expectingVariantUri && !line.startsWith("#")) {
        variants.add(
          MasterVariant(
            bandwidth = pendingBandwidth,
            audioGroup = pendingAudioGroup,
            url = resolveUri(baseUrl, line),
          ),
        )
        expectingVariantUri = false
        pendingBandwidth = -1L
        pendingAudioGroup = null
      } else if (!line.startsWith("#") && expectingVariantUri) {
        expectingVariantUri = false
      }
    }

    if (variants.isEmpty()) {
      if (separateAudios.isNotEmpty()) {
        throw IllegalStateException("该 m3u8 为独立音轨播放列表（EXT-X-MEDIA），暂不支持直接合并下载")
      }
      return null
    }

    val best = variants.maxByOrNull { it.bandwidth }!!
    if (separateAudios.isNotEmpty()) {
      val usesSeparateAudio = best.audioGroup == null ||
        separateAudios.any { it.groupId == best.audioGroup }
      if (usesSeparateAudio) {
        throw IllegalStateException("该 m3u8 为音视频分离流（EXT-X-MEDIA），暂不支持直接合并下载")
      }
    }
    return best.url
  }

  fun parseMediaPlaylist(baseUrl: String, lines: List<String>): MediaPlaylist {
    var mediaSequence = 0L
    var currentKey: KeySpec? = null
    var pendingDuration = 0.0
    var pendingByteRangeRaw: String? = null
    var pendingDiscontinuity = false
    var hasMidDiscontinuity = false
    var prevByteRangeUrl: String? = null
    var prevByteRangeEnd = 0L
    var initUrl: String? = null
    var initByteRange: ByteRange? = null
    var initKey: KeySpec? = null
    var currentMapUrl: String? = null
    var currentMapByteRange: ByteRange? = null
    var currentMapKey: KeySpec? = null
    var totalDuration = 0.0
    val segments = ArrayList<SegmentSpec>()

    for (rawLine in lines) {
      val line = rawLine.trim()
      if (line.isEmpty()) continue
      when {
        line.startsWith("#EXT-X-MEDIA-SEQUENCE:") -> {
          mediaSequence = line.substringAfter(':').trim().toLongOrNull() ?: 0L
        }
        line.startsWith("#EXT-X-MAP:") -> {
          val attrs = line.substringAfter(':')
          val uri = Regex("""URI="([^"]+)"""").find(attrs)?.groupValues?.get(1)
          if (!uri.isNullOrBlank()) {
            val resolvedMapUrl = resolveUri(baseUrl, uri)
            val br = Regex("""BYTERANGE="([^"]+)"""").find(attrs)?.groupValues?.get(1)
            val resolvedMapRange = br?.let { parseByteRangeValue(it, 0L)?.first }
            currentMapUrl = resolvedMapUrl
            currentMapByteRange = resolvedMapRange
            currentMapKey = currentKey
            if (initUrl == null) {
              initUrl = resolvedMapUrl
              initByteRange = resolvedMapRange
              initKey = currentKey
            }
          }
        }
        line.startsWith("#EXT-X-KEY:") -> {
          val attrs = line.substringAfter(':')
          val method = Regex("""METHOD=([^,\s]+)""").find(attrs)?.groupValues?.get(1)?.uppercase(Locale.US)
            ?: "NONE"
          when {
            method == "NONE" -> {
              currentKey = null
            }
            method == "AES-128" -> {
              val uri = Regex("""URI="([^"]+)"""").find(attrs)?.groupValues?.get(1)
                ?: throw IllegalStateException("HLS 加密密钥缺少 URI")
              val iv = Regex("""IV=0[xX]([0-9a-fA-F]+)""").find(attrs)?.groupValues?.get(1)
              currentKey = KeySpec(method = method, uri = resolveUri(baseUrl, uri), ivHex = iv)
            }
            method.startsWith("SAMPLE-AES") -> {
              throw IllegalStateException("该录播使用了 $method DRM 加密，暂不支持直接下载")
            }
            else -> {
              throw IllegalStateException("暂不支持加密方式为 $method 的录播下载")
            }
          }
        }
        line.startsWith("#EXTINF:") -> {
          val durStr = line.substringAfter(':').substringBefore(',').trim()
          pendingDuration = durStr.toDoubleOrNull()?.coerceAtLeast(0.0) ?: 0.0
        }
        line.startsWith("#EXT-X-BYTERANGE:") -> {
          pendingByteRangeRaw = line.substringAfter(':').trim()
        }
        line == "#EXT-X-DISCONTINUITY" -> {
          pendingDiscontinuity = true
        }
        line.startsWith("#") -> {
          // ignore other HLS tags (#EXT-X-ENDLIST, etc.)
        }
        else -> {
          val idx = segments.size
          val seq = mediaSequence + idx.toLong()
          val discBefore = pendingDiscontinuity
          if (discBefore && idx > 0) {
            hasMidDiscontinuity = true
          }
          val resolvedUrl = resolveUri(baseUrl, line)
          val segByteRange = pendingByteRangeRaw?.let { raw ->
            val defaultOffset = if (prevByteRangeUrl == resolvedUrl) prevByteRangeEnd else 0L
            val parsed = parseByteRangeValue(raw, defaultOffset)
            if (parsed != null) {
              prevByteRangeUrl = resolvedUrl
              prevByteRangeEnd = parsed.second
              parsed.first
            } else {
              null
            }
          } ?: run {
            prevByteRangeUrl = null
            prevByteRangeEnd = 0L
            null
          }
          segments.add(
            SegmentSpec(
              index = idx,
              sequence = seq,
              url = resolvedUrl,
              byteRange = segByteRange,
              key = currentKey,
              durationSec = pendingDuration,
              discontinuityBefore = discBefore,
              mapUrl = currentMapUrl,
              mapByteRange = currentMapByteRange,
              mapKey = currentMapKey,
            ),
          )
          totalDuration += pendingDuration
          pendingDuration = 0.0
          pendingByteRangeRaw = null
          pendingDiscontinuity = false
        }
      }
    }

    return MediaPlaylist(
      initUrl = initUrl,
      initByteRange = initByteRange,
      segments = segments,
      totalDurationSec = totalDuration,
      hasMidDiscontinuity = hasMidDiscontinuity,
      initKey = initKey,
    )
  }

  /**
   * Splits segments into contiguous groups separated by `#EXT-X-DISCONTINUITY` markers
   * (a leading discontinuity before segment 0 stays attached to the first group).
   */
  fun splitDiscontinuityGroups(segments: List<SegmentSpec>): List<List<SegmentSpec>> {
    if (segments.isEmpty()) return emptyList()
    val groups = ArrayList<MutableList<SegmentSpec>>()
    for (seg in segments) {
      if (groups.isEmpty() || seg.discontinuityBefore) {
        groups.add(ArrayList())
      }
      groups.last().add(seg)
    }
    return groups
  }

  /**
   * Computes the unified timeline offset (microseconds) at which the next discontinuity segment
   * should start. Prefers the observed media span (which advances across video-only segments
   * lacking audio tracks) and falls back to the declared `#EXTINF` duration when no usable
   * timestamps were extracted.
   */
  fun nextDiscontinuityOffsetUs(
    currentOffsetUs: Long,
    observedSpanUs: Long,
    declaredDurationSec: Double,
    frameStepUs: Long,
  ): Long {
    val safeCurrent = currentOffsetUs.coerceAtLeast(0L)
    val safeStep = frameStepUs.coerceAtLeast(0L)
    val declaredUs = if (declaredDurationSec.isFinite() && declaredDurationSec > 0.0) {
      (declaredDurationSec * 1_000_000.0).toLong()
    } else {
      0L
    }
    val advanceUs = when {
      observedSpanUs > 0L -> observedSpanUs + safeStep
      declaredUs > 0L -> maxOf(declaredUs, safeStep)
      else -> safeStep
    }
    return safeCurrent + advanceUs
  }

  /**
   * Returns true when a subsequent segment's first raw PTS appears to continue on the same
   * MPEG-TS clock as the previous segment rather than resetting or jumping across a gap.
   */
  fun isContinuousClockTransition(
    firstRawPtsUs: Long,
    prevMaxRawPtsUs: Long,
    maxForwardGapUs: Long = 15_000_000L,
    maxBackwardJitterUs: Long = 500_000L,
  ): Boolean {
    if (prevMaxRawPtsUs < 0L || firstRawPtsUs < 0L) return false
    return firstRawPtsUs >= prevMaxRawPtsUs - maxBackwardJitterUs &&
      firstRawPtsUs <= prevMaxRawPtsUs + maxForwardGapUs
  }

  fun parseByteRangeValue(raw: String, defaultOffset: Long): Pair<ByteRange, Long>? {
    val parts = raw.trim().split('@')
    val length = parts.getOrNull(0)?.trim()?.toLongOrNull() ?: return null
    if (length <= 0) return null
    val offset = parts.getOrNull(1)?.trim()?.toLongOrNull() ?: defaultOffset
    return ByteRange(length, offset) to (offset + length)
  }

  fun resolveUri(baseUrl: String, ref: String): String {
    val cleanRef = ref.trim()
    if (cleanRef.startsWith("http://", ignoreCase = true) ||
      cleanRef.startsWith("https://", ignoreCase = true)
    ) {
      return cleanRef
    }
    baseUrl.toHttpUrlOrNull()?.resolve(cleanRef)?.toString()?.let { return it }
    return try {
      URI(baseUrl).resolve(cleanRef).toString()
    } catch (_: Throwable) {
      cleanRef
    }
  }

  fun decryptAes128(
    encrypted: ByteArray,
    key: ByteArray,
    ivHex: String?,
    sequence: Long,
  ): ByteArray {
    val ivBytes = ByteArray(16)
    if (!ivHex.isNullOrBlank()) {
      val padded = ivHex.takeLast(32).padStart(32, '0')
      for (i in 0 until 16) {
        ivBytes[i] = padded.substring(i * 2, i * 2 + 2).toInt(16).toByte()
      }
    } else {
      var seq = sequence
      for (i in 15 downTo 8) {
        ivBytes[i] = (seq and 0xFF).toByte()
        seq = seq ushr 8
      }
    }
    val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
    cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(ivBytes))
    return cipher.doFinal(encrypted)
  }

  fun looksLikeMp4Header(bytes: ByteArray): Boolean {
    if (bytes.size < 8) return false
    return bytes[4] == 'f'.code.toByte() &&
      bytes[5] == 't'.code.toByte() &&
      bytes[6] == 'y'.code.toByte() &&
      bytes[7] == 'p'.code.toByte()
  }

  fun looksLikeMpegTsBytes(bytes: ByteArray, count: Int = bytes.size): Boolean {
    val n = minOf(bytes.size, count)
    if (n < 189) return false
    for (i in 0 until (n - 188)) {
      if (bytes[i] == 0x47.toByte() && bytes[i + 188] == 0x47.toByte()) {
        return true
      }
    }
    return false
  }

  private fun normalizeUrlForFingerprint(rawUrl: String): String {
    val parsed = rawUrl.toHttpUrlOrNull() ?: return rawUrl.substringBefore('#')
    val builder = parsed.newBuilder().fragment(null)
    for (param in parsed.queryParameterNames) {
      if (param.lowercase(Locale.US) in EPHEMERAL_QUERY_PARAMS) {
        builder.removeAllQueryParameters(param)
      }
    }
    return builder.build().toString()
  }

  fun computeResumeFingerprint(playlist: MediaPlaylist): String {
    val digest = MessageDigest.getInstance("SHA-256")
    fun addLine(s: String) {
      digest.update(s.toByteArray(Charsets.UTF_8))
      digest.update('\n'.code.toByte())
    }
    addLine("v1")
    val initKeyStr = playlist.initKey?.let { "${it.method}:${it.uri?.let { u -> normalizeUrlForFingerprint(u) } ?: ""}:${it.ivHex ?: ""}" } ?: ""
    addLine("init:${playlist.initUrl?.let { normalizeUrlForFingerprint(it) } ?: ""}:${playlist.initByteRange?.length ?: 0}:${playlist.initByteRange?.offset ?: 0}:$initKeyStr")
    addLine("count:${playlist.segments.size}")
    for (seg in playlist.segments) {
      val range = seg.byteRange?.let { "${it.length}@${it.offset}" } ?: ""
      val key = seg.key?.let { "${it.method}:${it.uri?.let { u -> normalizeUrlForFingerprint(u) } ?: ""}:${it.ivHex ?: ""}" } ?: ""
      addLine("${seg.index}|${seg.sequence}|${normalizeUrlForFingerprint(seg.url)}|$range|$key")
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }
}
