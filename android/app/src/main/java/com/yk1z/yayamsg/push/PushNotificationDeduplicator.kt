package com.yk1z.yayamsg.push

import java.util.Locale
import kotlin.math.abs

/**
 * 统一的跨通道（GlobalFeed 59260116 / QChat / Catch-up / LiveStartPoller）消息与开播提醒去重器。
 * 纯 Kotlin 实现（无 Android 框架依赖），便于 JVM 单元测试覆盖边界条件。
 */
internal class PushNotificationDeduplicator(
  private val maxEntries: Int = MAX_SEMANTIC_KEYS,
) {
  companion object {
    const val MAX_SEMANTIC_KEYS = 400
    const val SEMANTIC_DEDUPE_TTL_MS = 30L * 60L * 1000L
    const val CROSS_SOURCE_MSG_TIME_SKEW_MS = 120_000L
    const val SAME_SOURCE_ECHO_SKEW_MS = 5_000L
    const val LIVE_ROOM_DEDUPE_WINDOW_MS = 10L * 60L * 1000L

    private val MULTI_WS_RE = Regex("\\s+")

    fun normalizeSemanticKind(msgKind: String, preview: String): String {
      val k = msgKind.trim().lowercase(Locale.US)
      if (k in setOf("image", "audio", "video", "emoji", "flip", "live")) {
        return k
      }
      val p = preview.trim()
      return when {
        p == "[图片]" || p == "[图片消息]" -> "image"
        p == "[语音]" || p == "[语音消息]" -> "audio"
        p == "[视频]" || p == "[视频消息]" -> "video"
        p == "[表情]" || p == "[表情消息]" -> "emoji"
        p.startsWith("[翻牌") -> "flip"
        p.startsWith("[开播") || p.startsWith("[直播") -> "live"
        else -> "text"
      }
    }

    fun normalizeSemanticPreview(kind: String, raw: String): String {
      val cleanKind = normalizeSemanticKind(kind, raw)
      return when (cleanKind) {
        "image" -> "[图片]"
        "audio" -> "[语音]"
        "video" -> "[视频]"
        "emoji" -> "[表情]"
        "flip" -> "[翻牌回复]"
        "live" -> "[开播提醒]"
        else -> raw.trim().replace(MULTI_WS_RE, " ").take(32)
      }
    }

    /**
     * 判断该房间成员的开播提醒是否已由 LiveStartPoller 覆盖。
     * 若已覆盖，则房间内系统自动发出的 [直播消息] / LIVEPUSH 卡片不再重复弹房间通知，
     * 避免「开播提醒 + GlobalFeed 直播消息 + QChat LIVEPUSH」连弹 2~3 次。
     */
    fun isLiveCoveredByLivePoller(config: PushConfig, watched: WatchedRoom): Boolean {
      if (!config.liveNotifyEnabled) return false
      return when (config.liveNotifyScope.trim().lowercase(Locale.US)) {
        "all" -> true
        "watched" -> true
        else -> {
          val followed = config.followedUserIds.map { it.trim() }.filter { it.isNotEmpty() }.toSet()
          val owner = watched.ownerId.trim()
          val member = watched.memberId.trim()
          (owner.isNotEmpty() && owner in followed) ||
            (member.isNotEmpty() && member in followed)
        }
      }
    }
  }

  private data class Entry(
    val source: String,
    val recordedAtMs: Long,
    val msgTimeMs: Long,
  )

  private val entriesByKey = LinkedHashMap<String, MutableList<Entry>>()
  private var totalEntries = 0
  private val liveAlertByServer = LinkedHashMap<String, Long>()
  private val liveAlertByMember = LinkedHashMap<String, Long>()

  fun clear() {
    entriesByKey.clear()
    totalEntries = 0
    liveAlertByServer.clear()
    liveAlertByMember.clear()
  }

  /**
   * 记录 LiveStartPoller 已为某成员弹出开播提醒，用于兜底防重复。
   */
  fun recordLivePollerNotified(memberId: String, nowMs: Long = System.currentTimeMillis()) {
    val cleanMember = memberId.trim()
    if (cleanMember.isEmpty()) return
    liveAlertByMember.remove(cleanMember)
    liveAlertByMember[cleanMember] = nowMs
    while (liveAlertByMember.size > 120) {
      val first = liveAlertByMember.entries.iterator().next().key
      liveAlertByMember.remove(first)
    }
  }

  fun wasLivePollerRecentlyNotified(
    ownerId: String,
    memberId: String,
    nowMs: Long = System.currentTimeMillis(),
  ): Boolean {
    for (candidate in arrayOf(ownerId.trim(), memberId.trim())) {
      if (candidate.isEmpty()) continue
      val prev = liveAlertByMember[candidate] ?: continue
      if (nowMs - prev <= LIVE_ROOM_DEDUPE_WINDOW_MS) {
        return true
      }
    }
    return false
  }

  /**
   * 登记并判断一条房间消息是否应该弹出通知。
   * 返回 true 表示首次出现（允许弹窗），false 表示重复消息（应静默丢弃）。
   */
  fun shouldNotifyRoomMessage(
    serverId: String,
    isSmallRoom: Boolean,
    isOwner: Boolean,
    senderId: String,
    msgKind: String,
    snippet: String,
    msgTimeMs: Long,
    source: String,
    isCatchUp: Boolean,
    nowMs: Long = System.currentTimeMillis(),
  ): Boolean {
    val cleanServer = serverId.trim()
    val cleanKind = normalizeSemanticKind(msgKind, snippet)
    val cleanPreview = normalizeSemanticPreview(cleanKind, snippet)
    if (cleanServer.isEmpty() || cleanPreview.isEmpty()) return true

    // 直播房间卡片（GlobalFeed [直播消息] / QChat LIVEPUSH）按房间维度 10 分钟强去重
    if (cleanKind == "live") {
      val prevLiveAt = liveAlertByServer[cleanServer]
      if (prevLiveAt != null && nowMs - prevLiveAt <= LIVE_ROOM_DEDUPE_WINDOW_MS) {
        return false
      }
      liveAlertByServer.remove(cleanServer)
      liveAlertByServer[cleanServer] = nowMs
      while (liveAlertByServer.size > 120) {
        val first = liveAlertByServer.entries.iterator().next().key
        liveAlertByServer.remove(first)
      }
      return true
    }

    val roomScopeKey = "$cleanServer:${if (isSmallRoom) "small" else "big"}"
    val senderKey = if (isOwner) "owner" else senderId.trim().ifBlank { cleanServer }
    val baseKey = "$roomScopeKey|$senderKey|$cleanKind|$cleanPreview"
    val effectiveTime = if (msgTimeMs > 0L) msgTimeMs else nowMs
    val cleanSource = source.trim().lowercase(Locale.US)

    val bucket = entriesByKey[baseKey]
    if (bucket != null) {
      val it = bucket.iterator()
      while (it.hasNext()) {
        val prev = it.next()
        if (nowMs - prev.recordedAtMs > SEMANTIC_DEDUPE_TTL_MS) {
          it.remove()
          totalEntries = (totalEntries - 1).coerceAtLeast(0)
          continue
        }
        val timeDiff = abs(effectiveTime - prev.msgTimeMs)
        val crossSourceOrCatchUp = isCatchUp || prev.source != cleanSource
        if (crossSourceOrCatchUp && timeDiff <= CROSS_SOURCE_MSG_TIME_SKEW_MS) {
          return false
        }
        if (!crossSourceOrCatchUp && timeDiff <= SAME_SOURCE_ECHO_SKEW_MS) {
          return false
        }
      }
      if (bucket.isEmpty()) {
        entriesByKey.remove(baseKey)
      }
    }

    val target = entriesByKey.remove(baseKey) ?: ArrayList(2)
    target.add(Entry(source = cleanSource, recordedAtMs = nowMs, msgTimeMs = effectiveTime))
    entriesByKey[baseKey] = target
    totalEntries += 1

    while (totalEntries > maxEntries && entriesByKey.isNotEmpty()) {
      val oldestEntry = entriesByKey.entries.iterator().next()
      val oldestList = oldestEntry.value
      if (oldestList.size <= 1) {
        entriesByKey.remove(oldestEntry.key)
        totalEntries = (totalEntries - oldestList.size).coerceAtLeast(0)
      } else {
        oldestList.removeAt(0)
        totalEntries = (totalEntries - 1).coerceAtLeast(0)
      }
    }

    return true
  }
}
